
import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { 
  LayoutDashboard, 
  Package, 
  ArrowLeftRight, 
  ShoppingCart, 
  ClipboardCheck, 
  Users, 
  Menu, 
  X,
  LogOut,
  ChevronDown,
  MapPin,
  History,
  Send,
  Settings,
  Smartphone,
  Sun,
  Moon,
  Building2,
  Check,
  Lock,
  RefreshCw,
  Database,
  GraduationCap,
  Wrench,
  Zap,
  AlertTriangle,
  Trophy,
  Radio,
  Wifi,
  WifiOff
} from 'lucide-react';
import { 
  User, 
  UserRole, 
  Branch,
  BranchType, 
  Stock, 
  ApplicationRequest, 
  InventoryItem, 
  StockMovement, 
  DistributionRecord,
  Competition,
  CompetitionRegistration
} from './types';
import { APP_LOGO } from './constants';
import { supabase, handleSupabaseError } from './supabase';
import Dashboard from './pages/Dashboard';
import Inventory from './pages/Inventory';
import Transfer from './pages/Transfer';
import Sales from './pages/Sales';
import Stocktake from './pages/Stocktake';
import UserManagement from './pages/UserManagement';
import Applications from './pages/Applications';
import AccountApps from './pages/AccountApps';
import TQUKApps from './pages/TQUKApps';
import Movements from './pages/Movements';
import Distribution from './pages/Distribution';
import ItemManagement from './pages/ItemManagement';
import PartsApps from './pages/PartsApps';
import CompetitionApps from './pages/CompetitionApps';
import Login from './pages/Login';
import { Notification, NotificationToast, CustomModal, ModalConfig } from './components/UI';

interface NavigationItem {
  name: string;
  id: string;
  icon: any;
  roles: UserRole[];
  allowedBranchTypes?: BranchType[];
  allowedBranchIds?: string[];
  excludeBranchTypes?: BranchType[];
}

interface NavigationGroup {
  category: string;
  items: NavigationItem[];
}

const mapApplication = (a: any): ApplicationRequest => {
  if (!a) return a;
  return {
    ...a,
    fromBranchId: a.from_branch_id || a.frombranchid || a.fromBranchId,
    toBranchId: a.to_branch_id || a.tobranchid || a.toBranchId,
    createdAt: a.created_at || a.createdat || a.createdAt,
    shippedAt: a.shipped_at || a.shippedat || a.shippedAt,
    referenceId: a.reference_id || a.referenceid || a.referenceId
  };
};

const mapMovement = (m: any): StockMovement => {
  if (!m) return m;
  return {
    ...m,
    branchId: m.branch_id || m.branchid || m.branchId,
    itemId: m.item_id || m.itemid || m.itemId,
    resultQty: m.result_qty !== undefined ? m.result_qty : (m.resultQty !== undefined ? m.resultQty : m.resultqty)
  };
};

const mapDistribution = (d: any): DistributionRecord => {
  return {
    ...d,
    branchId: d.branch_id || d.branchid || d.branchId,
    itemId: d.item_id || d.itemid || d.itemId,
    expectedDate: d.expected_date || d.expectedDate,
    accountUser: d.account_user || d.accountUser,
    accountPass: d.account_pass || d.accountPass,
    createdAt: d.created_at || d.createdAt,
    distributedAt: d.distributed_at || d.distributedAt,
    remarks: d.remarks
  };
};

const mapCompetition = (c: any): Competition => ({
  id: c.id,
  title: c.title,
  deadline: c.deadline,
  fee: Number(c.fee),
  quota: Number(c.quota),
  customFields: c.custom_fields || [],
  createdAt: c.created_at
});

const mapRegistration = (r: any): CompetitionRegistration => ({
  id: r.id,
  competitionId: r.competition_id,
  branchId: r.branch_id,
  studentName: r.student_name,
  fieldData: r.field_data || {},
  status: r.status,
  referenceId: r.reference_id,
  createdAt: r.created_at
});

const StarBackground: React.FC = () => {
  const stars = useMemo(() => {
    return Array.from({ length: 40 }).map((_, i) => ({
      id: i,
      size: Math.random() * 2 + 1,
      top: Math.random() * 100 + '%',
      left: Math.random() * 100 + '%',
      delay: Math.random() * 5 + 's',
      duration: Math.random() * 10 + 10 + 's',
      color: ['#01abd5', '#ffda00', '#ee88a2', '#14afad'][Math.floor(Math.random() * 4)]
    }));
  }, []);

  return (
    <div className="fixed inset-0 pointer-events-none overflow-hidden z-0">
      <style>{`
        @keyframes drift {
          from { transform: translateY(0) translateX(0); }
          to { transform: translateY(-100px) translateX(50px); }
        }
        @keyframes blink {
          0%, 100% { opacity: 0.1; transform: scale(1); }
          50% { opacity: 0.6; transform: scale(1.2); }
        }
        .star {
          position: absolute;
          border-radius: 50%;
          filter: blur(0.5px);
        }
      `}</style>
      {stars.map(star => (
        <div 
          key={star.id} 
          className="star"
          style={{
            width: star.size + 'px',
            height: star.size + 'px',
            top: star.top,
            left: star.left,
            backgroundColor: star.color,
            animation: `drift ${star.duration} infinite linear, blink 4s ${star.delay} infinite ease-in-out`,
            boxShadow: `0 0 ${star.size * 2}px ${star.color}`
          }}
        />
      ))}
    </div>
  );
};

const formatDateTime = (date: Date) => {
  return `${date.toLocaleDateString('en-GB')} ${date.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}`;
};

const App: React.FC = () => {
  const [isDarkMode, setIsDarkMode] = useState(() => {
    const saved = localStorage.getItem('theme');
    return saved === 'dark' || (!saved && window.matchMedia('(prefers-color-scheme: dark)').matches);
  });

  const [isLoading, setIsLoading] = useState(true);
  const [isSyncing, setIsSyncing] = useState(false); 
  const [isRealtimeActive, setIsRealtimeActive] = useState(false);
  const [isSystemUpdating, setIsSystemUpdating] = useState(false); 
  const [branches, setBranches] = useState<Branch[]>([]);
  const [users, setUsers] = useState<User[]>([]);
  
  // 初始化時讀取本地會話
  const [currentUser, setCurrentUser] = useState<User | null>(() => {
    const savedUser = localStorage.getItem('user_session');
    if (savedUser) {
      try {
        return JSON.parse(savedUser);
      } catch (e) {
        return null;
      }
    }
    return null;
  });

  const [viewingBranchId, setViewingBranchId] = useState<string | null>(() => {
    const savedUser = localStorage.getItem('user_session');
    if (savedUser) {
      try {
        const u = JSON.parse(savedUser);
        return u.branchId;
      } catch (e) {
        return null;
      }
    }
    return null;
  });

  const [activeTab, setActiveTab] = useState('dashboard');
  const [isSidebarOpen, setIsSidebarOpen] = useState(false);
  const [isBranchMenuOpen, setIsBranchMenuOpen] = useState(false);

  const branchMenuRef = useRef<HTMLDivElement>(null);
  const [items, setItems] = useState<InventoryItem[]>([]);
  const [stocks, setStocks] = useState<Stock[]>([]);
  const [applications, setApplications] = useState<ApplicationRequest[]>([]);
  const [certAccountApps, setCertAccountApps] = useState<ApplicationRequest[]>([]);
  const [tqukApps, setTqukApps] = useState<ApplicationRequest[]>([]);
  const [partsApps, setPartsApps] = useState<ApplicationRequest[]>([]);
  const [movements, setMovements] = useState<StockMovement[]>([]);
  const [distributionRecords, setDistributionRecords] = useState<DistributionRecord[]>([]);

  // 比賽數據
  const [competitions, setCompetitions] = useState<Competition[]>([]);
  const [registrations, setRegistrations] = useState<CompetitionRegistration[]>([]);

  const [notifications, setNotifications] = useState<Notification[]>([]);
  const [modalConfig, setModalConfig] = useState<ModalConfig | null>(null);
  
  const realtimeChannelRef = useRef<any>(null);

  const currentBranch = useMemo(() => {
    if (branches.length === 0) return null;
    const targetId = (currentUser?.role === UserRole.MASTER && viewingBranchId) ? viewingBranchId : currentUser?.branchId;
    return branches.find(b => b.id === targetId) || branches[0];
  }, [branches, currentUser, viewingBranchId]);

  const pendingCounts = useMemo(() => {
    if (!currentUser || !currentBranch) return { applications: 0, accountApps: 0, tqukApps: 0, distributions: 0, partsApps: 0, competitions: 0 };
    const isMainOrMaster = currentUser.role === UserRole.MASTER || currentUser.branchId === 'main';

    const filterFn = (a: ApplicationRequest, isTquk = false) => {
      const isMine = isMainOrMaster || a.fromBranchId === currentUser.branchId;
      if (!isMine) return false;
      if (isTquk) return a.status !== 'Completed';
      if (a.type === 'Material') return !['Shipped', 'Completed'].includes(a.status);
      return !['Shipped', 'Confirmed', 'Completed'].includes(a.status);
    };

    const compCount = currentUser.role === UserRole.MASTER 
      ? registrations.filter(r => r.status === 'Pending').length
      : registrations.filter(r => r.branchId === currentUser.branchId && r.status === 'Pending Payment').length;

    return {
      applications: applications.filter(a => filterFn(a)).length,
      accountApps: certAccountApps.filter(a => filterFn(a)).length,
      tqukApps: tqukApps.filter(a => filterFn(a, true)).length,
      partsApps: partsApps.filter(a => filterFn(a)).length,
      distributions: distributionRecords.filter(r => r.branchId === currentBranch.id && r.status === 'Pending').length,
      competitions: compCount
    };
  }, [applications, certAccountApps, tqukApps, partsApps, distributionRecords, registrations, currentUser, currentBranch]);

  const addNotification = useCallback((message: string, type: Notification['type'] = 'info') => {
    const id = Math.random().toString(36).substr(2, 9);
    setNotifications(prev => [...prev, { id, message, type }]);
  }, []);

  const closeNotification = useCallback((id: string) => {
    setNotifications(prev => prev.filter(n => n.id !== id));
  }, []);

  const showModal = useCallback((config: Omit<ModalConfig, 'onCancel'>) => {
    setModalConfig({
      ...config,
      onCancel: () => setModalConfig(null),
      onConfirm: async (val) => {
        const result = await config.onConfirm(val);
        if (result !== false) {
          setModalConfig(null);
        }
      }
    });
  }, []);

  const loadData = useCallback(async (isManual = false) => {
    if (isManual) setIsSyncing(true);
    else setIsLoading(true);

    try {
      const results = await Promise.all([
        supabase.from('branches').select('*'),
        supabase.from('users').select('*'),
        supabase.from('inventory_items').select('*'),
        supabase.from('stocks').select('*'),
        supabase.from('applications').select('*'),
        supabase.from('distribution_records').select('*'),
        supabase.from('stock_movements').select('*').order('date', { ascending: false }).limit(300),
        supabase.from('competitions').select('*'),
        supabase.from('competition_registrations').select('*')
      ]);

      for (const res of results) {
        if (res.error) {
          handleSupabaseError(res.error, addNotification);
          setIsLoading(false);
          setIsSyncing(false);
          return;
        }
      }

      const [bRes, uRes, iRes, sRes, appsRes, distRes, movRes, compRes, regRes] = results;

      if (bRes.data) setBranches(bRes.data);
      if (uRes.data) setUsers(uRes.data);
      if (iRes.data) {
        setItems(iRes.data.map(i => ({ 
          ...i, 
          sortOrder: i.sort_order ?? 999, 
          unitPrice: i.unit_price || 0, 
          series: i.series || '通用',
          pictureUrl: i.picture_url // 關鍵修復：映射圖片連結
        })).sort((a,b) => (a.sortOrder ?? 999) - (b.sortOrder ?? 999)));
      }
      if (sRes.data) setStocks(sRes.data.map(s => ({ branchId: s.branch_id, itemId: s.item_id, quantity: s.quantity, minThreshold: s.min_threshold ?? 10, isThresholdEnabled: s.is_threshold_enabled ?? true })));
      if (appsRes.data) {
        const mappedApps = appsRes.data.map(mapApplication);
        setApplications(mappedApps.filter(a => a.type === 'Material'));
        setCertAccountApps(mappedApps.filter(a => ['Certificate', 'Account', 'Exam'].includes(a.type)));
        setTqukApps(mappedApps.filter(a => a.type === 'TQUK'));
        setPartsApps(mappedApps.filter(a => a.type === 'Part'));
      }
      if (distRes.data) setDistributionRecords(distRes.data.map(mapDistribution));
      if (movRes.data) setMovements(movRes.data.map(mapMovement));
      if (compRes.data) setCompetitions(compRes.data.map(mapCompetition));
      if (regRes.data) setRegistrations(regRes.data.map(mapRegistration));

      if (isManual) addNotification("數據已同步至最新狀態", "success");
    } catch (err) {
      addNotification("雲端數據連接失敗", "error");
    } finally {
      setIsLoading(false);
      setIsSyncing(false);
    }
  }, [addNotification]);

  const setupRealtime = useCallback(() => {
    if (realtimeChannelRef.current) {
      supabase.removeChannel(realtimeChannelRef.current);
    }
    
    console.log("正在啟動 ICanCode 全域實時同步服務...");

    const channel = supabase.channel('icc-core-sync')
      .on('broadcast', { event: 'FORCE_UPDATE' }, () => {
        setIsSystemUpdating(true);
        setTimeout(() => window.location.reload(), 2000);
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'stocks' }, (payload) => {
        const newStockData = payload.new || payload.old;
        if (!newStockData) return;

        const mappedStock: Stock = {
          branchId: newStockData.branch_id,
          itemId: newStockData.item_id,
          quantity: newStockData.quantity,
          minThreshold: newStockData.min_threshold,
          isThresholdEnabled: newStockData.is_threshold_enabled
        };

        if (payload.eventType === 'INSERT' || payload.eventType === 'UPDATE') {
          setStocks(prev => {
            const index = prev.findIndex(s => s.branchId === mappedStock.branchId && s.itemId === mappedStock.itemId);
            if (index !== -1) {
              const next = [...prev];
              next[index] = { ...next[index], ...mappedStock };
              return next;
            }
            return [...prev, mappedStock];
          });
        }
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'applications' }, (payload) => {
        const mapped = mapApplication(payload.new || payload.old);
        if (payload.eventType === 'INSERT') {
          if (mapped.type === 'Material') setApplications(prev => [mapped, ...prev]);
          else if (mapped.type === 'TQUK') setTqukApps(prev => [mapped, ...prev]);
          else if (mapped.type === 'Part') setPartsApps(prev => [mapped, ...prev]);
          else setCertAccountApps(prev => [mapped, ...prev]);
        }
        if (payload.eventType === 'UPDATE') {
          const updater = (prev: ApplicationRequest[]) => prev.map(a => a.id === mapped.id ? mapped : a);
          if (mapped.type === 'Material') setApplications(updater);
          else if (mapped.type === 'TQUK') setTqukApps(updater);
          else if (mapped.type === 'Part') setPartsApps(updater);
          else setCertAccountApps(updater);
        }
        if (payload.eventType === 'DELETE') {
          const id = payload.old.id;
          setApplications(prev => prev.filter(a => a.id !== id));
          setTqukApps(prev => prev.filter(a => a.id !== id));
          setPartsApps(prev => prev.filter(a => a.id !== id));
          setCertAccountApps(prev => prev.filter(a => a.id !== id));
        }
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'distribution_records' }, (payload) => {
        if (payload.eventType === 'INSERT') setDistributionRecords(prev => [mapDistribution(payload.new), ...prev]);
        if (payload.eventType === 'UPDATE') setDistributionRecords(prev => prev.map(r => r.id === payload.new.id ? mapDistribution(payload.new) : r));
        if (payload.eventType === 'DELETE') setDistributionRecords(prev => prev.filter(r => r.id === payload.old.id));
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'competitions' }, (payload) => {
        if (payload.eventType === 'INSERT') setCompetitions(prev => [...prev, mapCompetition(payload.new)]);
        if (payload.eventType === 'UPDATE') setCompetitions(prev => prev.map(c => c.id === payload.new.id ? mapCompetition(payload.new) : c));
        if (payload.eventType === 'DELETE') setCompetitions(prev => prev.filter(c => c.id === payload.old.id));
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'competition_registrations' }, (payload) => {
        if (payload.eventType === 'INSERT') setRegistrations(prev => [mapRegistration(payload.new), ...prev]);
        if (payload.eventType === 'UPDATE') setRegistrations(prev => prev.map(r => r.id === payload.new.id ? mapRegistration(payload.new) : r));
        if (payload.eventType === 'DELETE') setRegistrations(prev => prev.filter(r => r.id === payload.old.id));
      })
      .subscribe((status) => {
        console.log(`[Supabase Realtime] 連線狀態: ${status}`);
        setIsRealtimeActive(status === 'SUBSCRIBED');
        if (status === 'CLOSED' || status === 'CHANNEL_ERROR') {
          setTimeout(() => setupRealtime(), 5000);
        }
      });
    
    realtimeChannelRef.current = channel;
  }, []);

  const broadcastPushUpdate = () => {
    if (!realtimeChannelRef.current) return;
    showModal({
      title: "推送全港同步更新",
      message: "此操作將發送雲端廣播信號，強制所有分校瀏覽器重新載入並獲取最新數據。確定執行？",
      confirmLabel: "立即發送廣播",
      onConfirm: async () => {
        await realtimeChannelRef.current.send({
          type: 'broadcast',
          event: 'FORCE_UPDATE'
        });
        addNotification("同步廣播已發出", "success");
      }
    });
  };

  useEffect(() => {
    loadData();
    if (currentUser) {
      setupRealtime();
    }
    return () => {
      if (realtimeChannelRef.current) {
        supabase.removeChannel(realtimeChannelRef.current);
      }
    };
  }, [loadData, currentUser, setupRealtime]);

  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (branchMenuRef.current && !branchMenuRef.current.contains(event.target as Node)) {
        setIsBranchMenuOpen(false);
      }
    };
    if (isBranchMenuOpen) {
      document.addEventListener('mousedown', handleClickOutside);
    }
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [isBranchMenuOpen]);

  useEffect(() => {
    if (isDarkMode) {
      document.documentElement.classList.add('dark');
      localStorage.setItem('theme', 'dark');
    } else {
      document.documentElement.classList.remove('dark');
      localStorage.setItem('theme', 'light');
    }
  }, [isDarkMode]);

  const recordMovement = useCallback(async (movement: Omit<StockMovement, 'id' | 'date' | 'operator'>) => {
    if (!currentUser) return;
    const newMovementPayload = {
      id: `MOV-${Date.now()}-${Math.random().toString(36).substr(2, 5)}`,
      date: formatDateTime(new Date()),
      operator: currentUser.username,
      branch_id: movement.branchId,
      item_id: movement.itemId,
      type: movement.type,
      change: movement.change,
      result_qty: movement.resultQty,
      note: movement.note
    };
    const { error } = await supabase.from('stock_movements').insert([newMovementPayload]);
    if (error) handleSupabaseError(error, addNotification);
  }, [currentUser, addNotification]);

  /**
   * 批次紀錄流水帳，優化效能
   */
  const recordMovements = useCallback(async (movementsToRecord: Omit<StockMovement, 'id' | 'date' | 'operator'>[]) => {
    if (!currentUser || movementsToRecord.length === 0) return;
    const timestamp = formatDateTime(new Date());
    const payloads = movementsToRecord.map(m => ({
      id: `MOV-${Date.now()}-${Math.random().toString(36).substr(2, 8)}`,
      date: timestamp,
      operator: currentUser.username,
      branch_id: m.branchId,
      item_id: m.itemId,
      type: m.type,
      change: m.change,
      result_qty: m.resultQty,
      note: m.note
    }));
    const { error } = await supabase.from('stock_movements').insert(payloads);
    if (error) handleSupabaseError(error, addNotification);
  }, [currentUser, addNotification]);

  const handleLogin = (user: User) => {
    setCurrentUser(user);
    setViewingBranchId(user.branchId);
    // 持久化會話
    localStorage.setItem('user_session', JSON.stringify(user));
    addNotification(`${user.username}，歡迎回來 ICanCode Portal`, "success");
  };

  const handleLogout = () => {
    setCurrentUser(null);
    setViewingBranchId(null);
    localStorage.removeItem('user_session');
    addNotification("已成功登出系統", "info");
  };

  const navGroups: NavigationGroup[] = [
    {
      category: '主要監控',
      items: [
        { name: '儀表板', id: 'dashboard', icon: LayoutDashboard, roles: [UserRole.MASTER, UserRole.ADMIN, UserRole.TUTOR] },
        { name: '實時庫存', id: 'inventory', icon: Package, roles: [UserRole.MASTER, UserRole.ADMIN, UserRole.TUTOR] },
      ]
    },
    {
      category: '物流與銷售',
      items: [
        { name: '進貨與調配', id: 'transfer', icon: ArrowLeftRight, roles: [UserRole.MASTER, UserRole.ADMIN], allowedBranchTypes: [BranchType.MAIN, BranchType.WAREHOUSE], allowedBranchIds: ['fortress-hill'] },
        { name: '教材銷售', id: 'sales', icon: ShoppingCart, roles: [UserRole.MASTER, UserRole.ADMIN], excludeBranchTypes: [BranchType.WAREHOUSE] },
        { name: '教材派發', id: 'distribution', icon: Send, roles: [UserRole.MASTER, UserRole.ADMIN, UserRole.TUTOR], excludeBranchTypes: [BranchType.WAREHOUSE] },
      ]
    },
    {
      category: '行政與比賽',
      items: [
        { name: '補貨申請', id: 'applications', icon: ClipboardCheck, roles: [UserRole.MASTER, UserRole.ADMIN], excludeBranchTypes: [BranchType.WAREHOUSE] },
        { name: '證書與帳戶', id: 'accountApps', icon: Smartphone, roles: [UserRole.MASTER, UserRole.ADMIN], excludeBranchTypes: [BranchType.WAREHOUSE] },
        { name: '零件與配件', id: 'partsApp', icon: Wrench, roles: [UserRole.MASTER, UserRole.ADMIN], excludeBranchTypes: [BranchType.WAREHOUSE] },
        { name: 'TQUK 課程登記', id: 'tqukApps', icon: GraduationCap, roles: [UserRole.MASTER, UserRole.ADMIN], excludeBranchTypes: [BranchType.WAREHOUSE] },
        { name: '比賽報名', id: 'competitions', icon: Trophy, roles: [UserRole.MASTER, UserRole.ADMIN], excludeBranchTypes: [BranchType.WAREHOUSE] },
      ]
    },
    {
      category: '數據管理',
      items: [
        { name: '定期盤點', id: 'stocktake', icon: ClipboardCheck, roles: [UserRole.MASTER, UserRole.ADMIN] },
        { name: '變動流水帳', id: 'movements', icon: History, roles: [UserRole.MASTER, UserRole.ADMIN] },
        { name: '物資主控', id: 'itemManagement', icon: Settings, roles: [UserRole.MASTER] },
        { name: '權限與分校', id: 'userManagement', icon: Users, roles: [UserRole.MASTER, UserRole.ADMIN] },
      ]
    }
  ];

  const renderTabContent = () => {
    if (!currentUser || !currentBranch) return null;
    const props = {
      stocks, setStocks, branch: currentBranch, user: currentUser, items, notify: addNotification, showModal, recordMovement, recordMovements, movements, setMovements, distributionRecords, setDistributionRecords, branches, users, setUsers, setBranches, setItems,
      competitions, setCompetitions, registrations, setRegistrations
    };
    switch (activeTab) {
      case 'dashboard': return <Dashboard stocks={stocks} branch={currentBranch} user={currentUser} records={[]} movements={movements} items={items} applications={[...applications, ...certAccountApps, ...tqukApps, ...partsApps]} distributionRecords={distributionRecords} />;
      case 'inventory': return <Inventory {...props} />;
      case 'transfer': return <Transfer {...props} />;
      case 'sales': return <Sales {...props} />;
      case 'distribution': return <Distribution {...props} applications={[...applications, ...certAccountApps, ...tqukApps, ...partsApps]} />;
      case 'applications': return <Applications {...props} applications={applications} setApplications={setApplications} />;
      case 'competitions': return <CompetitionApps {...props} />;
      case 'accountApps': return <AccountApps {...props} applications={certAccountApps} setApplications={setCertAccountApps} />;
      case 'tqukApps': return <TQUKApps {...props} applications={tqukApps} setApplications={setTqukApps} />;
      case 'partsApp': return <PartsApps {...props} applications={partsApps} setApplications={setPartsApps} />;
      case 'stocktake': return <Stocktake {...props} />;
      case 'movements': return <Movements {...props} />;
      case 'itemManagement': return <ItemManagement {...props} />;
      case 'userManagement': return <UserManagement {...props} />;
      default: return <Dashboard {...props} records={[]} applications={[]} />;
    }
  };

  if (!currentUser) {
    return (
      <div className={`min-h-screen flex items-center justify-center p-4 transition-colors duration-500 ${isDarkMode ? 'bg-dark-bg' : 'bg-gray-50'}`}>
        <StarBackground />
        <Login users={users} onLogin={handleLogin} isDarkMode={isDarkMode} setIsDarkMode={setIsDarkMode} />
      </div>
    );
  }

  // 守護邏輯：如果數據還在載入且 branches 是空的，顯示載入中
  if (isLoading && branches.length === 0) {
    return (
      <div className={`min-h-screen flex items-center justify-center p-4 transition-colors duration-500 ${isDarkMode ? 'bg-dark-bg' : 'bg-gray-50'}`}>
        <StarBackground />
        <div className="flex flex-col items-center space-y-4">
          <RefreshCw className="w-12 h-12 animate-spin text-brand-blue" />
          <p className="font-black text-gray-400 uppercase tracking-widest text-xs">正在初始化雲端連線...</p>
        </div>
      </div>
    );
  }

  // 額外檢查：如果 currentUser 存在但 currentBranch 因為數據未到位而為 null
  if (!currentBranch) {
    return (
      <div className={`min-h-screen flex items-center justify-center p-4 transition-colors duration-500 ${isDarkMode ? 'bg-dark-bg' : 'bg-gray-50'}`}>
        <StarBackground />
        <div className="flex flex-col items-center space-y-4">
          <AlertTriangle className="w-12 h-12 text-brand-yellow" />
          <p className="font-black text-gray-400 uppercase tracking-widest text-xs">分校數據異常，請嘗試重新載入</p>
          <button onClick={() => window.location.reload()} className="px-6 py-2 bg-brand-blue text-white rounded-xl font-black text-xs uppercase tracking-widest">刷新頁面</button>
        </div>
      </div>
    );
  }

  return (
    <div className={`min-h-screen flex flex-col md:flex-row transition-colors duration-500 ${isDarkMode ? 'bg-dark-bg text-gray-100' : 'bg-gray-50 text-gray-900'}`}>
      <StarBackground />
      {isSystemUpdating && (
        <div className="fixed inset-0 z-[1000] bg-black/80 backdrop-blur-2xl flex flex-col items-center justify-center text-white p-8">
          <RefreshCw className="w-16 h-16 animate-spin text-brand-blue mb-6" />
          <h2 className="text-3xl font-black mb-2 tracking-tight">系統正在同步更新...</h2>
          <p className="text-gray-400 font-bold uppercase tracking-widest text-center">總校廣播：正在重新獲取全港最新數據</p>
        </div>
      )}

      {isSidebarOpen && <div className="fixed inset-0 bg-black/60 backdrop-blur-md z-40 md:hidden" onClick={() => setIsSidebarOpen(false)} />}
      <div className={`fixed inset-y-0 left-0 z-50 transform md:translate-x-0 transition-transform duration-300 w-72 bg-white dark:bg-dark-card border-r dark:border-dark-border flex flex-col ${isSidebarOpen ? 'translate-x-0' : '-translate-x-full'}`}>
        <div className="p-8 flex items-center justify-between md:block">
          <img src={APP_LOGO} alt="Logo" className={`h-12 ${isDarkMode ? 'brightness-0 invert' : ''}`} />
          <button onClick={() => setIsSidebarOpen(false)} className="md:hidden p-2 text-gray-400 hover:text-gray-600 transition-colors"><X className="w-6 h-6" /></button>
        </div>
        <nav className="flex-1 overflow-y-auto px-4 py-4 space-y-8 custom-scrollbar">
          {navGroups.map((group) => {
            const visibleItems = group.items.filter(item => {
              const hasRole = item.roles.includes(currentUser.role);
              const isTypeAllowed = !item.allowedBranchTypes || item.allowedBranchTypes.includes(currentBranch.type);
              const isIdAllowed = !item.allowedBranchIds || item.allowedBranchIds.includes(currentBranch.id);
              const isTypeExcluded = item.excludeBranchTypes && item.excludeBranchTypes.includes(currentBranch.type);
              return hasRole && (isTypeAllowed || isIdAllowed) && !isTypeExcluded;
            });
            if (visibleItems.length === 0) return null;
            return (
              <div key={group.category}>
                <h3 className="text-[10px] font-black text-gray-400 dark:text-gray-500 uppercase tracking-widest mb-4 ml-4">{group.category}</h3>
                <div className="space-y-1">
                  {visibleItems.map((item) => {
                    const Icon = item.icon;
                    const isActive = activeTab === item.id;
                    const count = (item.id === 'applications' ? pendingCounts.applications : 
                                   item.id === 'accountApps' ? pendingCounts.accountApps : 
                                   item.id === 'tqukApps' ? pendingCounts.tqukApps : 
                                   item.id === 'partsApp' ? pendingCounts.partsApps : 
                                   item.id === 'distribution' ? pendingCounts.distributions : 
                                   item.id === 'competitions' ? pendingCounts.competitions : 0);
                    return (
                      <button key={item.id} onClick={() => { setActiveTab(item.id); setIsSidebarOpen(false); }} className={`w-full flex items-center justify-between px-4 py-3 rounded-2xl transition-all font-bold text-sm ${isActive ? 'bg-brand-blue text-white shadow-lg shadow-brand-blue/20 translate-x-2' : 'text-gray-500 dark:text-gray-400 hover:bg-gray-100 dark:hover:bg-dark-bg/50 hover:translate-x-1'}`}>
                        <div className="flex items-center space-x-3"><Icon className="w-5 h-5" /><span>{item.name}</span></div>
                        {count > 0 && <span className={`min-w-[20px] h-5 px-1.5 flex items-center justify-center rounded-full text-[10px] font-black ${isActive ? 'bg-white text-brand-blue' : 'bg-brand-pink text-white'}`}>{count}</span>}
                      </button>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </nav>
        <div className="p-4 mt-auto border-t dark:border-dark-border space-y-1">
          {currentUser.role === UserRole.MASTER && (
            <button 
              onClick={broadcastPushUpdate} 
              className="w-full flex items-center justify-center space-x-2 py-3 mb-2 bg-brand-pink/10 text-brand-pink font-black text-[10px] uppercase tracking-widest hover:bg-brand-pink hover:text-white rounded-xl transition-all border border-brand-pink/20"
            >
              <Radio className="w-4 h-4 animate-pulse" />
              <span>分校推送更新</span>
            </button>
          )}

          <div className="flex items-center space-x-3 p-4 bg-gray-50 dark:bg-dark-bg/30 rounded-2xl mb-3 shadow-sm border dark:border-dark-border">
            <div className="w-10 h-10 rounded-xl bg-brand-blue text-white flex items-center justify-center font-black shadow-inner">{currentUser.username[0].toUpperCase()}</div>
            <div className="flex-1 min-w-0"><p className="text-sm font-black truncate">{currentUser.username}</p><p className="text-[10px] font-bold text-gray-400 uppercase tracking-tight">{branches.find(b => b.id === currentUser.branchId)?.name}</p></div>
          </div>
          <button onClick={handleLogout} className="w-full flex items-center justify-center space-x-2 py-3 text-red-500 font-black text-xs uppercase tracking-widest hover:bg-red-900/10 rounded-xl transition-all"><LogOut className="w-4 h-4" /><span>登出系統</span></button>
        </div>
      </div>
      <main className="flex-1 md:ml-72 overflow-y-auto p-4 md:p-8 lg:p-12 relative z-10 custom-scrollbar">
        <header className="relative z-30 flex flex-col md:flex-row md:items-center justify-between mb-8 md:mb-12 gap-6 animate-in slide-in-from-top-4 duration-500">
          <div>
            <h1 className="text-3xl md:text-4xl font-black tracking-tight mb-2 dark:text-gray-100">{navGroups.flatMap(g => g.items).find(i => i.id === activeTab)?.name || '儀表板'}</h1>
            <div className="flex items-center space-x-3 text-sm font-bold text-gray-400"><MapPin className="w-4 h-4 text-brand-teal" /><span>{currentBranch.name}</span><span className="opacity-30">•</span><span className="uppercase tracking-widest">{currentUser.role}</span></div>
          </div>
          <div className="flex items-center space-x-3 bg-white/50 dark:bg-dark-card/50 backdrop-blur-md p-1.5 rounded-2xl border dark:border-dark-border shadow-sm">
            <div className="flex items-center px-4 py-2 space-x-2 border-r dark:border-dark-border">
              {isRealtimeActive ? (
                <div className="flex items-center space-x-2 text-green-500">
                  <Wifi className="w-4 h-4 animate-pulse" />
                  <span className="text-[10px] font-black uppercase tracking-widest">雲端連線中</span>
                </div>
              ) : (
                <div className="flex items-center space-x-2 text-red-500">
                  <WifiOff className="w-4 h-4" />
                  <span className="text-[10px] font-black uppercase tracking-widest">本地模式</span>
                </div>
              )}
            </div>

            {currentUser.role === UserRole.MASTER && (
              <div className="relative" ref={branchMenuRef}>
                <button 
                  onClick={() => setIsBranchMenuOpen(!isBranchMenuOpen)}
                  className={`p-2.5 rounded-xl transition-all flex items-center space-x-2 ${isBranchMenuOpen ? 'bg-brand-blue text-white shadow-lg' : 'hover:bg-gray-100 dark:hover:bg-dark-bg'}`}
                >
                  <Database className={`w-5 h-5 ${isBranchMenuOpen ? 'text-white' : 'text-brand-blue'}`} />
                  <span className="text-xs font-black">切換視角</span>
                  <ChevronDown className={`w-4 h-4 transition-transform duration-300 ${isBranchMenuOpen ? 'rotate-180' : 'text-gray-400'}`} />
                </button>
                {isBranchMenuOpen && (
                  <div className="absolute right-0 top-full mt-2 w-56 bg-white dark:bg-dark-card border dark:border-dark-border rounded-2xl shadow-2xl z-50 p-2 max-h-80 overflow-y-auto custom-scrollbar animate-in fade-in slide-in-from-top-2">
                    {branches.map(b => (
                      <button 
                        key={b.id} 
                        onClick={() => {
                          setViewingBranchId(b.id);
                          setIsBranchMenuOpen(false);
                        }} 
                        className={`w-full text-left px-4 py-3 rounded-xl text-xs font-bold hover:bg-brand-blue/10 transition-all ${viewingBranchId === b.id ? 'bg-brand-blue text-white' : 'text-gray-600 dark:text-gray-300'}`}
                      >
                        {b.name}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}
            <button onClick={() => loadData(true)} className="p-2.5 rounded-xl hover:bg-gray-100 dark:hover:bg-dark-bg transition-all text-brand-teal"><RefreshCw className={`w-5 h-5 ${isSyncing ? 'animate-spin' : ''}`} /></button>
            <button onClick={() => setIsDarkMode(!isDarkMode)} className="p-2.5 rounded-xl hover:bg-gray-100 dark:hover:bg-dark-bg transition-all">{isDarkMode ? <Sun className="w-5 h-5 text-brand-yellow" /> : <Moon className="w-5 h-5 text-brand-blue" />}</button>
            <button onClick={() => setIsSidebarOpen(true)} className="md:hidden p-2.5 bg-white dark:bg-dark-card rounded-xl border dark:border-dark-border shadow-sm"><Menu className="w-6 h-6 text-gray-400" /></button>
          </div>
        </header>
        {isLoading ? <div className="flex items-center justify-center h-64"><div className="w-12 h-12 border-4 border-brand-blue/20 border-t-brand-blue rounded-full animate-spin" /></div> : renderTabContent()}
      </main>
      <div className="fixed bottom-8 right-8 z-[100] flex flex-col items-end pointer-events-none">{notifications.map(n => <NotificationToast key={n.id} notification={n} onClose={closeNotification} />)}</div>
      {modalConfig && <CustomModal config={modalConfig} />}
    </div>
  );
};

export default App;
