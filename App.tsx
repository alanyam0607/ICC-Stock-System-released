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
  AlertTriangle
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
  DistributionRecord 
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
  const [currentUser, setCurrentUser] = useState<User | null>(null);
  const [viewingBranchId, setViewingBranchId] = useState<string | null>(null);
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

  const [notifications, setNotifications] = useState<Notification[]>([]);
  const [modalConfig, setModalConfig] = useState<ModalConfig | null>(null);
  
  const realtimeChannelRef = useRef<any>(null);
  const retryCountRef = useRef(0);

  const currentBranch = useMemo(() => {
    const targetId = (currentUser?.role === UserRole.MASTER && viewingBranchId) ? viewingBranchId : currentUser?.branchId;
    return branches.find(b => b.id === targetId) || branches[0];
  }, [branches, currentUser, viewingBranchId]);

  const pendingCounts = useMemo(() => {
    if (!currentUser || !currentBranch) return { applications: 0, accountApps: 0, tqukApps: 0, distributions: 0, partsApps: 0 };
    const isMainOrMaster = currentUser.role === UserRole.MASTER || currentUser.branchId === 'main';

    const filterFn = (a: ApplicationRequest, isTquk = false) => {
      const isMine = isMainOrMaster || a.fromBranchId === currentUser.branchId;
      if (!isMine) return false;
      
      if (isTquk) return a.status !== 'Completed';
      if (a.type === 'Material') return !['Shipped', 'Completed'].includes(a.status);
      return !['Shipped', 'Confirmed', 'Completed'].includes(a.status);
    };

    return {
      applications: applications.filter(a => filterFn(a)).length,
      accountApps: certAccountApps.filter(a => filterFn(a)).length,
      tqukApps: tqukApps.filter(a => filterFn(a, true)).length,
      partsApps: partsApps.filter(a => filterFn(a)).length,
      distributions: distributionRecords.filter(r => r.branchId === currentBranch.id && r.status === 'Pending').length
    };
  }, [applications, certAccountApps, tqukApps, partsApps, distributionRecords, currentUser, currentBranch]);

  const addNotification = useCallback((message: string, type: Notification['type'] = 'info') => {
    const id = Math.random().toString(36).substr(2, 9);
    setNotifications(prev => [...prev, { id, message, type }]);

    if (type === 'error' && navigator.clipboard) {
      navigator.clipboard.writeText(message).catch(e => {
        console.warn("Browser blocked auto-copy. Click the notification to copy instead.");
      });
    }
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
        supabase.from('stock_movements').select('*').order('date', { ascending: false }).limit(300)
      ]);

      for (const res of results) {
        if (res.error) {
          handleSupabaseError(res.error, addNotification);
          setIsLoading(false);
          setIsSyncing(false);
          return;
        }
      }

      const [bRes, uRes, iRes, sRes, appsRes, distRes, movRes] = results;

      if (bRes.data) setBranches(bRes.data);
      if (uRes.data) setUsers(uRes.data);
      if (iRes.data) {
        setItems(iRes.data.map(i => ({
          ...i,
          sortOrder: i.sort_order ?? 999,
          pictureUrl: i.picture_url || i.pictureUrl,
          unitPrice: i.unit_price ?? i.unitPrice ?? i.unitprice ?? 0,
          series: i.series || '通用'
        })).sort((a,b) => (a.sortOrder ?? 999) - (b.sortOrder ?? 999)));
      }
      if (sRes.data) {
        setStocks(sRes.data.map(s => ({
          branchId: s.branch_id || s.branchid || s.branchId,
          itemId: s.item_id || s.itemid || s.itemId,
          quantity: s.quantity,
          minThreshold: s.min_threshold ?? 10,
          isThresholdEnabled: s.is_threshold_enabled ?? true
        })));
      }
      if (appsRes.data) {
        const mappedApps = appsRes.data.map(mapApplication);
        setApplications(mappedApps.filter(a => a.type === 'Material'));
        setCertAccountApps(mappedApps.filter(a => ['Certificate', 'Account', 'Exam'].includes(a.type)));
        setTqukApps(mappedApps.filter(a => a.type === 'TQUK'));
        setPartsApps(mappedApps.filter(a => a.type === 'Part'));
      }
      if (distRes.data) {
        setDistributionRecords(distRes.data.map(mapDistribution));
      }
      if (movRes.data) {
        setMovements(movRes.data.map(mapMovement));
      }

      if (isManual) addNotification("數據已同步至最新狀態", "success");
    } catch (err: any) {
      console.error('Initial load error:', err);
      addNotification("雲端數據連接失敗，請檢查網絡連線", "error");
    } finally {
      setIsLoading(false);
      setIsSyncing(false);
    }
  }, [addNotification]);

  // 全局實時更新引擎升級版
  const setupRealtime = useCallback(() => {
    if (realtimeChannelRef.current) {
      supabase.removeChannel(realtimeChannelRef.current);
    }

    const handleUserChange = (payload: any) => {
      if (payload.eventType === 'INSERT' || payload.eventType === 'UPDATE') {
        const newUser = payload.new as User;
        setUsers(prev => {
          const exists = prev.find(u => u.id === newUser.id);
          return exists ? prev.map(u => u.id === newUser.id ? newUser : u) : [...prev, newUser];
        });
      } else if (payload.eventType === 'DELETE') {
        setUsers(prev => prev.filter(u => u.id !== (payload.old as any).id));
      }
    };

    const handleApplicationChange = (payload: any) => {
      if (!currentUser) return;
      const rawApp = payload.new as any;
      if (payload.eventType === 'INSERT' || payload.eventType === 'UPDATE') {
        const newApp = mapApplication(rawApp);
        const updateArray = (prev: ApplicationRequest[]) => {
          const exists = prev.find(a => a.id === newApp.id);
          if (exists) return prev.map(a => a.id === newApp.id ? newApp : a);
          return [newApp, ...prev].sort((a,b) => b.id.localeCompare(a.id));
        };

        if (newApp.type === 'Material') setApplications(updateArray);
        else if (newApp.type === 'TQUK') setTqukApps(updateArray);
        else if (newApp.type === 'Part') setPartsApps(updateArray);
        else if (['Certificate', 'Account', 'Exam'].includes(newApp.type)) setCertAccountApps(updateArray);

        if (payload.eventType === 'INSERT' && (currentUser.role === UserRole.MASTER || newApp.toBranchId === currentUser.branchId)) {
          addNotification(`[通知] 收到新申請單 #${newApp.id}`, "info");
        }
      } else if (payload.eventType === 'DELETE') {
        const oldApp = payload.old as any;
        const filterOut = (prev: ApplicationRequest[]) => prev.filter(a => a.id !== oldApp.id);
        setApplications(filterOut);
        setTqukApps(filterOut);
        setCertAccountApps(filterOut);
        setPartsApps(filterOut);
      }
    };

    const handleDistributionChange = (payload: any) => {
      if (!currentUser) return;
      const record = mapDistribution(payload.new);
      if (payload.eventType === 'INSERT' || payload.eventType === 'UPDATE') {
        setDistributionRecords(prev => {
          const exists = prev.find(r => r.id === record.id);
          return exists ? prev.map(r => r.id === record.id ? record : r) : [record, ...prev];
        });
      } else if (payload.eventType === 'DELETE') {
        setDistributionRecords(prev => prev.filter(r => r.id !== (payload.old as any).id));
      }
    };

    const handleMovementChange = (payload: any) => {
      if (!currentUser) return;
      const newMov = mapMovement(payload.new);
      setMovements(prev => {
        if (prev.find(m => m.id === newMov.id)) return prev;
        return [newMov, ...prev].slice(0, 300);
      });
    };

    const handleStockChange = (payload: any) => {
      if (!currentUser) return;
      const newStock = payload.new as any;
      if (payload.eventType === 'UPDATE' || payload.eventType === 'INSERT') {
        const mapped = {
          branchId: newStock.branch_id || newStock.branchid || newStock.branchId,
          itemId: newStock.item_id || newStock.itemid || newStock.itemId,
          quantity: newStock.quantity,
          minThreshold: newStock.min_threshold,
          isThresholdEnabled: newStock.is_threshold_enabled
        };
        setStocks(prev => {
          const exists = prev.find(s => s.branchId === mapped.branchId && s.itemId === mapped.itemId);
          return exists ? prev.map(s => (s.branchId === mapped.branchId && s.itemId === mapped.itemId) ? mapped : s) : [...prev, mapped];
        });
      }
    };

    const channel = supabase
      .channel('icc-realtime-hub')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'users' }, handleUserChange)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'applications' }, handleApplicationChange)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'distribution_records' }, handleDistributionChange)
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'stock_movements' }, handleMovementChange)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'stocks' }, handleStockChange)
      .on('broadcast', { event: 'SYSTEM_UPDATE' }, ({ payload }) => {
        setIsSystemUpdating(true);
        setTimeout(() => {
          window.location.reload();
        }, 3000);
      })
      .subscribe((status, err) => {
        console.log('Realtime Status Change:', status, err || '');
        const active = status === 'SUBSCRIBED';
        setIsRealtimeActive(active);
        
        if (active) {
          retryCountRef.current = 0;
        } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') {
          console.warn('Realtime subscription issue, attempting silent reconnect...');
          setTimeout(() => setupRealtime(), 5000);
        }
      });
    
    realtimeChannelRef.current = channel;
  }, [currentUser, addNotification]);

  // 【自動恢復機制優化】只有在成功登入且不是初始加載時才監控
  useEffect(() => {
    let recoveryTimer: any;
    if (currentUser && !isRealtimeActive && !isLoading) {
      // 如果 20 秒都連不上，且已經嘗試過手動重連（retryCountRef）才執行刷新
      recoveryTimer = setTimeout(() => {
        if (!isRealtimeActive) {
          console.log('Realtime interrupted for too long. Triggering system reload...');
          window.location.reload();
        }
      }, 20000); // 增加寬限期至 20 秒
    }
    return () => clearTimeout(recoveryTimer);
  }, [isRealtimeActive, currentUser, isLoading]);

  useEffect(() => {
    if (currentUser) {
      setupRealtime();
    }
    return () => {
      if (realtimeChannelRef.current) supabase.removeChannel(realtimeChannelRef.current);
    };
  }, [currentUser, setupRealtime]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  const handleGlobalUpdatePush = useCallback(() => {
    if (!realtimeChannelRef.current || currentUser?.role !== UserRole.MASTER) return;

    showModal({
      title: "🚀 推送系統即時更新",
      message: "此操作將強制「全港所有在線分校」即時重新整理頁面。確定執行？",
      confirmLabel: "立即全校更新",
      onConfirm: async () => {
        await realtimeChannelRef.current.send({
          type: 'broadcast',
          event: 'SYSTEM_UPDATE',
          payload: { pusher: currentUser.username, timestamp: Date.now() }
        });
        addNotification("更新指令已發送至全港校區", "success");
      }
    });
  }, [currentUser, showModal, addNotification]);

  const handleChangePassword = useCallback((isMandatory: boolean = false) => {
    if (!currentUser) return;
    showModal({
      title: isMandatory ? "🚨 系統安全提示" : "修改登入密碼",
      message: isMandatory ? "為了校區數據安全，初次登入必須修改預設密碼。" : "請設定您的新密碼：",
      fields: [
        { id: 'oldPwd', label: '目前密碼', type: 'password', placeholder: '輸入目前密碼' },
        { id: 'newPwd', label: '新密碼', type: 'password', placeholder: '輸入新密碼 (至少 4 位)' },
        { id: 'confirmPwd', label: '確認新密碼', type: 'password', placeholder: '再次輸入新密碼' },
      ],
      confirmLabel: '確認修改',
      hideCancel: isMandatory, 
      onConfirm: async (vals: Record<string, string>) => {
        const { oldPwd, newPwd, confirmPwd } = vals;
        if (oldPwd !== currentUser.password) { addNotification("目前密碼不正確", "error"); return false; }
        if (!newPwd || newPwd.length < 4) { addNotification("新密碼至少需 4 位", "error"); return false; }
        if (newPwd === 'icancode') { addNotification("不能使用預設密碼", "error"); return false; }
        if (newPwd !== confirmPwd) { addNotification("兩次輸入密碼不相符", "error"); return false; }

        const { error } = await supabase.from('users').update({ password: newPwd }).eq('id', currentUser.id);
        if (error) { handleSupabaseError(error, addNotification); return false; }

        setCurrentUser({ ...currentUser, password: newPwd });
        addNotification("密碼更新成功", "success");
        return true;
      }
    });
  }, [currentUser, showModal, addNotification]);

  useEffect(() => {
    if (currentUser && currentUser.password === 'icancode') {
      const timer = setTimeout(() => handleChangePassword(true), 1000);
      return () => clearTimeout(timer);
    }
  }, [currentUser?.id, handleChangePassword]);

  const handleLogoutRequest = useCallback(() => {
    showModal({
      title: "確認登出",
      message: "您確定要登出系統嗎？",
      confirmLabel: "確認登出",
      onConfirm: () => {
        setCurrentUser(null);
        addNotification("您已成功登出", "info");
      }
    });
  }, [showModal, addNotification]);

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

  const updateStocksAndSync = useCallback(async (newStocks: Stock[] | ((prev: Stock[]) => Stock[])) => {
    setStocks(prev => {
      const next = typeof newStocks === 'function' ? newStocks(prev) : newStocks;
      const syncToDB = async () => {
        const dbPayload = next.map(s => ({
          branch_id: s.branchId,
          item_id: s.itemId,
          quantity: s.quantity,
          min_threshold: s.minThreshold ?? 10,
          is_threshold_enabled: s.isThresholdEnabled ?? true
        }));
        const { error } = await supabase.from('stocks').upsert(dbPayload, { onConflict: 'branch_id,item_id' });
        if (error) handleSupabaseError(error, addNotification);
      };
      syncToDB();
      return next;
    });
  }, [addNotification]);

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
      category: '行政申請',
      items: [
        { name: '補貨申請', id: 'applications', icon: ClipboardCheck, roles: [UserRole.MASTER, UserRole.ADMIN], excludeBranchTypes: [BranchType.WAREHOUSE] },
        { name: '證書與帳戶', id: 'accountApps', icon: Smartphone, roles: [UserRole.MASTER, UserRole.ADMIN], excludeBranchTypes: [BranchType.WAREHOUSE] },
        { name: 'TQUK 課程登記', id: 'tqukApps', icon: GraduationCap, roles: [UserRole.MASTER, UserRole.ADMIN], excludeBranchTypes: [BranchType.WAREHOUSE] },
        { name: '零件與配件', id: 'partsApp', icon: Wrench, roles: [UserRole.MASTER, UserRole.ADMIN], excludeBranchTypes: [BranchType.WAREHOUSE] },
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
      stocks, setStocks: updateStocksAndSync, branch: currentBranch, user: currentUser, items, notify: addNotification, showModal, recordMovement, movements, setMovements, distributionRecords, setDistributionRecords, branches, users, setUsers, setBranches, setItems
    };
    switch (activeTab) {
      case 'dashboard': return <Dashboard stocks={stocks} branch={currentBranch} user={currentUser} records={[]} movements={movements} items={items} applications={[...applications, ...certAccountApps, ...tqukApps, ...partsApps]} distributionRecords={distributionRecords} />;
      case 'inventory': return <Inventory {...props} />;
      case 'transfer': return <Transfer {...props} />;
      case 'sales': return <Sales {...props} />;
      case 'distribution': return <Distribution {...props} applications={[...applications, ...certAccountApps, ...tqukApps, ...partsApps]} setApplications={setApplications} setCertAccountApps={setCertAccountApps} setTqukApps={setTqukApps} />;
      case 'applications': return <Applications {...props} applications={applications} setApplications={setApplications} />;
      case 'accountApps': return <AccountApps {...props} applications={certAccountApps} setApplications={setCertAccountApps} />;
      case 'tqukApps': return <TQUKApps {...props} applications={tqukApps} setApplications={setTqukApps} />;
      case 'partsApp': return <PartsApps {...props} applications={partsApps} setApplications={setPartsApps} />;
      case 'stocktake': return <Stocktake {...props} />;
      case 'movements': return <Movements {...props} />;
      case 'itemManagement': return <ItemManagement {...props} />;
      case 'userManagement': return <UserManagement {...props} />;
      default: return <Dashboard {...props} records={[]} applications={[...applications, ...certAccountApps, ...tqukApps, ...partsApps]} />;
    }
  };

  if (!currentUser) {
    return (
      <div className={`min-h-screen flex items-center justify-center p-4 transition-colors duration-500 ${isDarkMode ? 'bg-dark-bg' : 'bg-gray-50'}`}>
        <StarBackground />
        <Login users={users} onLogin={(u) => { setCurrentUser(u); setViewingBranchId(u.branchId); }} isDarkMode={isDarkMode} setIsDarkMode={setIsDarkMode} />
      </div>
    );
  }

  return (
    <div className={`min-h-screen flex flex-col md:flex-row transition-colors duration-500 ${isDarkMode ? 'bg-dark-bg text-gray-100' : 'bg-gray-50 text-gray-900'}`}>
      <StarBackground />
      {isSystemUpdating && (
        <div className="fixed inset-0 z-[1000] bg-gray-900/95 backdrop-blur-2xl flex flex-col items-center justify-center text-white p-8 text-center animate-in fade-in duration-500">
           <div className="w-24 h-24 bg-brand-blue/20 rounded-full flex items-center justify-center mb-8 animate-pulse">
              <Zap className="w-12 h-12 text-brand-blue animate-bounce" />
           </div>
           <h2 className="text-3xl font-black mb-4 tracking-tight">總校正在推送系統更新</h2>
           <p className="text-lg text-gray-400 font-bold max-w-md mx-auto mb-8">頁面將在 3 秒後自動重新整理...</p>
           <div className="flex items-center space-x-2 bg-white/10 px-4 py-2 rounded-xl">
              <RefreshCw className="w-4 h-4 animate-spin text-brand-teal" />
              <span className="text-xs font-black uppercase tracking-widest">正在載入最新資源檔</span>
           </div>
        </div>
      )}

      {isSidebarOpen && <div className="fixed inset-0 bg-black/60 backdrop-blur-md z-40 md:hidden" onClick={() => setIsSidebarOpen(false)} />}
      <div className={`fixed inset-y-0 left-0 z-50 transform md:translate-x-0 transition-transform duration-300 w-72 bg-white/80 dark:bg-dark-card/80 backdrop-blur-xl border-r dark:border-dark-border flex flex-col ${isSidebarOpen ? 'translate-x-0' : '-translate-x-full'}`}>
        <div className="p-8 flex items-center justify-between md:block">
          <img src={APP_LOGO} alt="Logo" className={`h-12 ${isDarkMode ? 'brightness-0 invert' : ''}`} />
          <button onClick={() => setIsSidebarOpen(false)} className="md:hidden p-2 text-gray-400 hover:text-gray-600 transition-colors"><X className="w-6 h-6" /></button>
          <p className="text-[10px] text-gray-400 font-black uppercase tracking-[0.3em] mt-2 hidden md:block">Portal</p>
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
                <h3 className="text-[10px] font-black text-gray-400 uppercase tracking-widest mb-4 ml-4">{group.category}</h3>
                <div className="space-y-1">
                  {visibleItems.map((item) => {
                    const Icon = item.icon;
                    const isActive = activeTab === item.id;
                    let count = 0;
                    if (item.id === 'applications') count = pendingCounts.applications;
                    if (item.id === 'accountApps') count = pendingCounts.accountApps;
                    if (item.id === 'tqukApps') count = pendingCounts.tqukApps;
                    if (item.id === 'partsApp') count = pendingCounts.partsApps;
                    if (item.id === 'distribution') count = pendingCounts.distributions;
                    return (
                      <button key={item.id} onClick={() => { setActiveTab(item.id); setIsSidebarOpen(false); }} className={`w-full flex items-center justify-between px-4 py-3 rounded-2xl transition-all font-bold text-sm ${isActive ? 'bg-brand-blue text-white shadow-lg shadow-brand-blue/20 translate-x-2' : 'text-gray-500 hover:bg-gray-100 dark:hover:bg-dark-bg/50 hover:translate-x-1'}`}>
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
          <div className="flex items-center space-x-3 p-4 bg-gray-50 dark:bg-dark-bg/30 rounded-2xl mb-3 shadow-sm">
            <div className="w-10 h-10 rounded-xl bg-brand-blue text-white flex items-center justify-center font-black shadow-inner">{currentUser.username[0].toUpperCase()}</div>
            <div className="flex-1 min-w-0"><p className="text-sm font-black truncate">{currentUser.username}</p><p className="text-[10px] font-bold text-gray-400 uppercase tracking-tight">{branches.find(b => b.id === currentUser.branchId)?.name}</p></div>
          </div>
          <button onClick={() => handleChangePassword(false)} className="w-full flex items-center justify-center space-x-2 py-3 text-brand-blue font-black text-xs uppercase tracking-widest hover:bg-brand-blue/5 dark:hover:bg-brand-blue/10 rounded-xl transition-all active:scale-95"><Lock className="w-4 h-4" /><span>修改登入密碼</span></button>
          <button onClick={handleLogoutRequest} className="w-full flex items-center justify-center space-x-2 py-3 text-red-500 font-black text-xs uppercase tracking-widest hover:bg-red-50 dark:hover:bg-red-900/10 rounded-xl transition-all active:scale-95"><LogOut className="w-4 h-4" /><span>登出系統</span></button>
        </div>
      </div>
      <main className="flex-1 md:ml-72 overflow-y-auto p-4 md:p-8 lg:p-12 relative z-10 custom-scrollbar">
        <header className="relative z-30 flex flex-col md:flex-row md:items-center justify-between mb-8 md:mb-12 gap-6 animate-in slide-in-from-top-4 duration-500">
          <div className="flex items-start justify-between w-full md:w-auto">
            <div>
              <h1 className="text-3xl md:text-4xl font-black tracking-tight mb-2">{navGroups.flatMap(g => g.items).find(i => i.id === activeTab)?.name || '儀表板'}</h1>
              <div className="flex items-center space-x-3 text-sm font-bold text-gray-400"><MapPin className="w-4 h-4 text-brand-teal" /><span>{currentBranch.name}</span><span className="opacity-30">•</span><span className="uppercase tracking-widest">{currentUser.role}</span></div>
            </div>
            <button onClick={() => setIsSidebarOpen(true)} className="md:hidden p-3 bg-white dark:bg-dark-card rounded-2xl border dark:border-dark-border shadow-sm text-gray-600 dark:text-gray-300 active:scale-95 transition-all"><Menu className="w-6 h-6" /></button>
          </div>
          <div className="flex items-center space-x-3 bg-white/50 dark:bg-dark-card/50 backdrop-blur-md p-1.5 rounded-2xl border dark:border-dark-border shadow-sm">
            <div 
              className="flex items-center px-4 py-2 space-x-2 cursor-pointer hover:bg-gray-100 dark:hover:bg-dark-bg rounded-xl transition-all"
              onClick={() => { setupRealtime(); addNotification("正在嘗試重新連線實時更新服務...", "info"); }}
              title="點擊以重新連接"
            >
              <div className={`w-2.5 h-2.5 rounded-full ${isRealtimeActive ? 'bg-green-500 animate-pulse shadow-[0_0_8px_rgba(34,197,94,0.6)]' : 'bg-red-500'}`} />
              <span className="text-[10px] font-black uppercase tracking-widest text-gray-500">{isRealtimeActive ? '連線正常' : '中斷'}</span>
            </div>
            <button onClick={() => loadData(true)} disabled={isSyncing} className={`p-2.5 rounded-xl hover:bg-gray-100 dark:hover:bg-dark-bg transition-all ${isSyncing ? 'opacity-50' : ''}`} title="重整數據"><RefreshCw className={`w-5 h-5 text-brand-teal ${isSyncing ? 'animate-spin' : ''}`} /></button>
            <button onClick={() => setIsDarkMode(!isDarkMode)} className="p-2.5 rounded-xl hover:bg-gray-100 dark:hover:bg-dark-bg transition-all" title="切換深淺模式">{isDarkMode ? <Sun className="w-5 h-5 text-brand-yellow" /> : <Moon className="w-5 h-5 text-brand-blue" />}</button>
            {currentUser.role === UserRole.MASTER && (
              <div className="flex items-center space-x-1.5 border-l dark:border-dark-border pl-1.5 ml-1.5">
                 <button onClick={handleGlobalUpdatePush} className="p-2.5 rounded-xl bg-red-50 dark:bg-red-900/20 text-red-500 hover:bg-red-500 hover:text-white transition-all shadow-sm" title="推送全校強制更新">
                    <Zap className="w-5 h-5" />
                 </button>
                 <div className="relative" ref={branchMenuRef}>
                  <button onClick={() => setIsBranchMenuOpen(!isBranchMenuOpen)} className={`flex items-center space-x-2 px-4 py-2 rounded-xl transition-all ${isBranchMenuOpen ? 'bg-brand-blue/10 ring-1 ring-brand-blue/30' : 'hover:bg-gray-100 dark:hover:bg-dark-bg'}`}><Database className="w-4 h-4 text-brand-blue" /><span className="text-[10px] font-black uppercase tracking-widest">切換分校</span><ChevronDown className={`w-3 h-3 transition-transform ${isBranchMenuOpen ? 'rotate-180' : ''}`} /></button>
                  {isBranchMenuOpen && (
                    <div className="absolute top-full right-0 mt-3 w-64 glass-morphism bg-white/95 dark:bg-slate-900/95 border dark:border-dark-border shadow-2xl rounded-[2rem] p-3 z-[100] animate-in fade-in slide-in-from-top-2">
                      <div className="max-h-64 overflow-y-auto custom-scrollbar space-y-1">
                        {branches.map(b => (
                          <button key={b.id} onClick={() => { setViewingBranchId(b.id); setIsBranchMenuOpen(false); addNotification(`切換至 ${b.name}`, 'info'); }} className={`w-full flex items-center justify-between px-4 py-3 rounded-xl transition-all ${viewingBranchId === b.id ? 'bg-brand-blue text-white' : 'hover:bg-brand-blue/10 text-gray-600 dark:text-gray-300'}`}><div className="flex items-center space-x-3"><Building2 className="w-4 h-4" /><span className="text-xs font-black">{b.name}</span></div>{viewingBranchId === b.id && <Check className="w-4 h-4" />}</button>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              </div>
            )}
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