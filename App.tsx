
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
  Globe,
  Building2,
  Check,
  Key,
  Lock,
  ShieldAlert,
  Wrench,
  GraduationCap,
  Wifi,
  RefreshCw
} from 'lucide-react';
import { 
  User, 
  UserRole, 
  Branch,
  BranchType, 
  Stock, 
  ApplicationRequest, 
  StocktakeRecord, 
  InventoryItem, 
  StockMovement, 
  DistributionRecord 
} from './types';
import { ITEMS as INITIAL_ITEMS, APP_LOGO, BRANCHES as INITIAL_BRANCHES } from './constants';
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
import Login from './pages/Login';
import ExternalForm from './pages/ExternalForm';
import { Notification, NotificationToast, CustomModal, ModalConfig } from './components/UI';

interface NavigationItem {
  name: string;
  id: string;
  icon: any;
  roles: UserRole[];
  allowedBranchTypes?: BranchType[];
  excludeBranchTypes?: BranchType[];
  allowedBranchIds?: string[];
}

interface NavigationGroup {
  category: string;
  items: NavigationItem[];
}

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
  const [movements, setMovements] = useState<StockMovement[]>([]);
  const [distributionRecords, setDistributionRecords] = useState<DistributionRecord[]>([]);

  const [notifications, setNotifications] = useState<Notification[]>([]);
  const [modalConfig, setModalConfig] = useState<ModalConfig | null>(null);

  const pendingCounts = useMemo(() => {
    if (!currentUser) return { applications: 0, accountApps: 0, tqukApps: 0 };
    const isMainOrMaster = currentUser.role === UserRole.MASTER || currentUser.branchId === 'main';

    const filterFn = (a: ApplicationRequest, isTquk = false) => {
      const isMine = isMainOrMaster || a.fromBranchId === currentUser.branchId;
      if (!isMine) return false;
      if (isTquk) return a.status !== 'Completed';
      if (a.type === 'Material') return !['Shipped', 'Completed'].includes(a.status);
      return !['Completed', 'Confirmed'].includes(a.status);
    };

    return {
      applications: applications.filter(a => filterFn(a)).length,
      accountApps: certAccountApps.filter(a => filterFn(a)).length,
      tqukApps: tqukApps.filter(a => filterFn(a, true)).length
    };
  }, [applications, certAccountApps, tqukApps, currentUser]);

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
      onConfirm: (val) => {
        config.onConfirm(val);
        setModalConfig(null);
      }
    });
  }, []);

  const loadData = useCallback(async (isManual = false) => {
    if (isManual) setIsSyncing(true);
    else setIsLoading(true);

    try {
      let { data: bData } = await supabase.from('branches').select('*');
      if (!bData || bData.length === 0) {
        setBranches(INITIAL_BRANCHES);
        await supabase.from('branches').insert(INITIAL_BRANCHES);
        bData = INITIAL_BRANCHES;
      } else {
        setBranches(bData);
      }

      let { data: uData } = await supabase.from('users').select('*');
      if (!uData || uData.length === 0) {
        const masterUser = { id: 'master-01', username: 'master', password: 'icancode', role: UserRole.MASTER, branchId: 'main' };
        await supabase.from('users').insert([masterUser]);
        uData = [masterUser];
      }
      setUsers(uData);

      const { data: iData } = await supabase.from('inventory_items').select('*');
      if (iData && iData.length > 0) {
        setItems(iData.map(i => ({
          ...i,
          sortOrder: i.sort_order ?? 999 
        })).sort((a,b) => (a.sortOrder ?? 999) - (b.sortOrder ?? 999)));
      } else {
        await supabase.from('inventory_items').insert(INITIAL_ITEMS);
        setItems(INITIAL_ITEMS);
      }

      const { data: sData = [] } = await supabase.from('stocks').select('*');
      if (sData) {
        setStocks(sData.map(s => ({
          branchId: s.branchId,
          itemId: s.itemId,
          quantity: s.quantity,
          minThreshold: s.min_threshold ?? 10,
          isThresholdEnabled: s.is_threshold_enabled ?? true
        })));
      }

      const { data: movData = [] } = await supabase.from('stock_movements').select('*').order('date', { ascending: false });
      if (movData) setMovements(movData);

      const { data: appsData = [] } = await supabase.from('applications').select('*');
      if (appsData) {
        setApplications(appsData.filter(a => a.type === 'Material'));
        setCertAccountApps(appsData.filter(a => a.type === 'Certificate' || a.type === 'Account'));
        setTqukApps(appsData.filter(a => a.type === 'TQUK'));
      }

      const { data: distData = [] } = await supabase.from('distribution_records').select('*').order('createdAt', { ascending: false });
      if (distData) {
        setDistributionRecords(distData.map(d => ({
          ...d,
          expectedDate: d.expected_date
        })));
      }

      if (isManual) addNotification("已同步雲端最新數據", "success");

    } catch (err) {
      console.error('Initial load error:', err);
      addNotification("雲端連線不穩定，請手動重試", "error");
    } finally {
      setIsLoading(false);
      setIsSyncing(false);
    }
  }, [addNotification]);

  useEffect(() => {
    if (!currentUser) return;

    const channel = supabase
      .channel('realtime-sync')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'inventory_items' }, (payload) => {
        const newItem = payload.new as any;
        if (payload.eventType === 'UPDATE' || payload.eventType === 'INSERT') {
          setItems(prev => {
            const mapped = { ...newItem, sortOrder: newItem.sort_order ?? 999 };
            const exists = prev.find(i => i.id === mapped.id);
            const newList = exists ? prev.map(i => i.id === mapped.id ? mapped : i) : [...prev, mapped];
            return newList.sort((a,b) => (a.sortOrder ?? 999) - (b.sortOrder ?? 999));
          });
        } else if (payload.eventType === 'DELETE') {
          setItems(prev => prev.filter(i => i.id !== (payload.old as any).id));
        }
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'distribution_records' }, (payload) => {
        const newRecord = payload.new as any;
        if (payload.eventType === 'INSERT') {
          setDistributionRecords(prev => {
            if (prev.find(r => r.id === newRecord.id)) return prev;
            return [{ ...newRecord, expectedDate: newRecord.expected_date }, ...prev];
          });
          if (newRecord.branchId === currentUser.branchId) {
            addNotification(`[實時通知] 收到派發任務：${newRecord.studentName}`, "info");
          }
        } else if (payload.eventType === 'UPDATE') {
          setDistributionRecords(prev => prev.map(r => r.id === newRecord.id ? { ...newRecord, expectedDate: newRecord.expected_date } : r));
        }
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'applications' }, (payload) => {
        const newApp = payload.new as ApplicationRequest;
        const oldApp = payload.old as any;
        
        if (payload.eventType === 'INSERT' || payload.eventType === 'UPDATE') {
          const updater = (prev: ApplicationRequest[]) => {
            const exists = prev.find(a => a.id === newApp.id);
            if (exists) return prev.map(a => a.id === newApp.id ? newApp : a);
            return [newApp, ...prev];
          };

          if (newApp.type === 'Material') setApplications(updater);
          else if (newApp.type === 'TQUK') setTqukApps(updater);
          else setCertAccountApps(updater);

          if (payload.eventType === 'INSERT' && (currentUser.role === UserRole.MASTER || newApp.toBranchId === currentUser.branchId)) {
            const branchName = branches.find(b => b.id === newApp.fromBranchId)?.name || '分校';
            addNotification(`[實時通知] 收到來自 ${branchName} 的新申請 (#${newApp.id})`, "info");
          }
        } else if (payload.eventType === 'DELETE') {
          const filter = (prev: ApplicationRequest[]) => prev.filter(a => a.id !== oldApp.id);
          setApplications(filter);
          setTqukApps(filter);
          setCertAccountApps(filter);
        }
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'stocks' }, (payload) => {
        const newStock = payload.new as any;
        if (payload.eventType === 'UPDATE' || payload.eventType === 'INSERT') {
          setStocks(prev => {
            const mapped = {
              branchId: newStock.branchId,
              itemId: newStock.itemId,
              quantity: newStock.quantity,
              minThreshold: newStock.min_threshold,
              isThresholdEnabled: newStock.is_threshold_enabled
            };
            const exists = prev.find(s => s.branchId === mapped.branchId && s.itemId === mapped.itemId);
            if (exists) return prev.map(s => (s.branchId === mapped.branchId && s.itemId === mapped.itemId) ? mapped : s);
            return [...prev, mapped];
          });
        }
      })
      .subscribe((status) => {
        setIsRealtimeActive(status === 'SUBSCRIBED');
      });

    return () => {
      supabase.removeChannel(channel);
    };
  }, [currentUser, branches, addNotification]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  const handleChangePassword = useCallback(() => {
    if (!currentUser) return;
    showModal({
      title: "修改登入密碼",
      message: "請設定您的新密碼（至少 6 位），修改後下次登入需使用新密碼：",
      fields: [
        { id: 'oldPwd', label: '目前密碼', type: 'password', placeholder: '輸入目前密碼' },
        { id: 'newPwd', label: '新密碼', type: 'password', placeholder: '輸入新密碼' },
        { id: 'confirmPwd', label: '確認新密碼', type: 'password', placeholder: '再次輸入新密碼' },
      ],
      confirmLabel: '確認修改',
      onConfirm: async (vals: Record<string, string>) => {
        const { oldPwd, newPwd, confirmPwd } = vals;
        if (oldPwd !== currentUser.password) return addNotification("目前密碼錯誤", "error");
        if (!newPwd || newPwd.length < 4) return addNotification("新密碼長度不足", "error");
        if (newPwd !== confirmPwd) return addNotification("兩次輸入的新密碼不一致", "error");
        if (newPwd === 'icancode') return addNotification("不可使用預設密碼", "error");

        const { error } = await supabase.from('users').update({ password: newPwd }).eq('id', currentUser.id);
        if (!handleSupabaseError(error, addNotification)) {
          setCurrentUser({ ...currentUser, password: newPwd });
          addNotification("密碼修改成功", "success");
        }
      }
    });
  }, [currentUser, showModal, addNotification]);

  const handleLogoutRequest = useCallback(() => {
    showModal({
      title: "確認登出系統",
      message: "您確定要結束目前的作業並登出嗎？未儲存的輸入可能會遺失。",
      confirmLabel: "確認登出",
      onConfirm: () => {
        setCurrentUser(null);
        addNotification("已安全登出", "info");
      }
    });
  }, [showModal, addNotification]);

  useEffect(() => {
    if (currentUser && currentUser.password === 'icancode') {
      const timer = setTimeout(() => {
        showModal({
          title: "⚠️ 安全警告：請立即修改密碼",
          message: "您的帳號目前仍在使用初始預設密碼「icancode」，基於安全理由，請先修改密碼後才能繼續使用系統。",
          fields: [
            { id: 'newPwd', label: '新密碼', type: 'password', placeholder: '輸入新密碼' },
            { id: 'confirmPwd', label: '確認新密碼', type: 'password', placeholder: '再次輸入新密碼' },
          ],
          hideCancel: true,
          confirmLabel: '確認修改',
          onConfirm: async (vals: Record<string, string>) => {
            const { newPwd, confirmPwd } = vals;
            if (!newPwd || newPwd.length < 4) { addNotification("密碼長度不足", "error"); return; }
            if (newPwd !== confirmPwd) { addNotification("密碼不一致", "error"); return; }
            if (newPwd === 'icancode') { addNotification("不可使用預設密碼", "error"); return; }

            const { error } = await supabase.from('users').update({ password: newPwd }).eq('id', currentUser.id);
            if (!handleSupabaseError(error, addNotification)) {
              setCurrentUser({ ...currentUser, password: newPwd });
              addNotification("密碼已更新，請記住您的新密碼", "success");
            }
          }
        });
      }, 500);
      return () => clearTimeout(timer);
    }
  }, [currentUser, showModal, addNotification]);

  useEffect(() => {
    if (isDarkMode) {
      document.documentElement.classList.add('theme-transition');
      document.documentElement.classList.add('dark');
      localStorage.setItem('theme', 'dark');
    } else {
      document.documentElement.classList.remove('dark');
      localStorage.setItem('theme', 'light');
    }
  }, [isDarkMode]);

  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (branchMenuRef.current && !branchMenuRef.current.contains(event.target as Node)) {
        setIsBranchMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  const recordMovement = useCallback(async (movement: Omit<StockMovement, 'id' | 'date' | 'operator'>) => {
    if (!currentUser) return;
    const newMovement: StockMovement = {
      ...movement,
      id: `MOV-${Date.now()}-${Math.random().toString(36).substr(2, 5)}`,
      date: formatDateTime(new Date()),
      operator: currentUser.username
    };
    setMovements(prev => [newMovement, ...prev]);
    const { error } = await supabase.from('stock_movements').insert([newMovement]);
    handleSupabaseError(error, addNotification);
  }, [currentUser, addNotification]);

  const updateStocksAndSync = useCallback(async (newStocks: Stock[] | ((prev: Stock[]) => Stock[])) => {
    setStocks(prev => {
      const next = typeof newStocks === 'function' ? newStocks(prev) : newStocks;
      const syncToDB = async () => {
        const dbPayload = next.map(s => ({
          branchId: s.branchId,
          itemId: s.itemId,
          quantity: s.quantity,
          min_threshold: s.minThreshold ?? 10,
          is_threshold_enabled: s.isThresholdEnabled ?? true
        }));
        const { error } = await supabase.from('stocks').upsert(dbPayload);
        handleSupabaseError(error, addNotification);
      };
      syncToDB();
      return next;
    });
  }, [addNotification]);

  const currentBranch = useMemo(() => {
    const targetId = (currentUser?.role === UserRole.MASTER && viewingBranchId) ? viewingBranchId : currentUser?.branchId;
    return branches.find(b => b.id === targetId) || branches[0];
  }, [branches, currentUser, viewingBranchId]);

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
        { 
          name: '進貨與調配', 
          id: 'transfer', 
          icon: ArrowLeftRight, 
          roles: [UserRole.MASTER, UserRole.ADMIN, UserRole.TUTOR],
          allowedBranchTypes: [BranchType.MAIN, BranchType.WAREHOUSE],
          allowedBranchIds: ['fortress-hill']
        },
        { 
          name: '教材銷售', 
          id: 'sales', 
          icon: ShoppingCart, 
          roles: [UserRole.MASTER, UserRole.ADMIN],
          excludeBranchTypes: [BranchType.WAREHOUSE] 
        },
        { 
          name: '教材派發', 
          id: 'distribution', 
          icon: Send, 
          roles: [UserRole.MASTER, UserRole.ADMIN, UserRole.TUTOR],
          excludeBranchTypes: [BranchType.WAREHOUSE] 
        },
      ]
    },
    {
      category: '行政申請',
      items: [
        { 
          name: '補貨申請', 
          id: 'applications', 
          icon: ClipboardCheck, 
          roles: [UserRole.MASTER, UserRole.ADMIN],
          excludeBranchTypes: [BranchType.WAREHOUSE] 
        },
        { 
          name: '證書與帳戶', 
          id: 'accountApps', 
          icon: Smartphone, 
          roles: [UserRole.MASTER, UserRole.ADMIN],
          excludeBranchTypes: [BranchType.WAREHOUSE] 
        },
        { 
          name: 'TQUK 課程登記', 
          id: 'tqukApps', 
          icon: GraduationCap, 
          roles: [UserRole.MASTER, UserRole.ADMIN],
          excludeBranchTypes: [BranchType.WAREHOUSE] 
        },
        { 
          name: '零件申請', 
          id: 'partsApp', 
          icon: Wrench, 
          roles: [UserRole.MASTER, UserRole.ADMIN, UserRole.TUTOR],
          excludeBranchTypes: [BranchType.WAREHOUSE] 
        },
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
      stocks,
      setStocks: updateStocksAndSync,
      branch: currentBranch,
      user: currentUser,
      items,
      notify: addNotification,
      showModal,
      recordMovement,
      movements,
      setMovements,
      distributionRecords,
      setDistributionRecords,
      branches,
      users,
      setUsers,
      setBranches,
      setItems
    };

    switch (activeTab) {
      case 'dashboard': return <Dashboard stocks={stocks} branch={currentBranch} user={currentUser} records={[]} movements={movements} items={items} applications={[...applications, ...certAccountApps, ...tqukApps]} distributionRecords={distributionRecords} />;
      case 'inventory': return <Inventory {...props} />;
      case 'transfer': return <Transfer {...props} />;
      case 'sales': return <Sales {...props} />;
      case 'distribution': return (
        <Distribution 
          {...props} 
          applications={[...applications, ...certAccountApps, ...tqukApps]} 
          setApplications={setApplications}
          setCertAccountApps={setCertAccountApps}
          setTqukApps={setTqukApps}
        />
      );
      case 'applications': return <Applications {...props} applications={applications} setApplications={setApplications} />;
      case 'accountApps': return <AccountApps {...props} applications={certAccountApps} setApplications={setCertAccountApps} />;
      case 'tqukApps': return <TQUKApps {...props} applications={tqukApps} setApplications={setTqukApps} />;
      case 'partsApp': return <ExternalForm url="https://forms.gle/JJWyC6aEn2pp9q2n6" title="零件與配件申請" description="ICanCode 分校零件補充專用表單" />;
      case 'stocktake': return <Stocktake {...props} />;
      case 'movements': return <Movements {...props} />;
      case 'itemManagement': return <ItemManagement {...props} />;
      case 'userManagement': return <UserManagement {...props} />;
      default: return <Dashboard stocks={stocks} branch={currentBranch} user={currentUser} records={[]} movements={movements} items={items} applications={[...applications, ...certAccountApps, ...tqukApps]} distributionRecords={distributionRecords} />;
    }
  };

  if (!currentUser) {
    return (
      <div className={`min-h-screen flex items-center justify-center p-4 transition-colors duration-500 ${isDarkMode ? 'bg-dark-bg' : 'bg-gray-50'}`}>
        <StarBackground />
        <Login 
          users={users} 
          onLogin={(u) => { 
            setCurrentUser(u); 
            setViewingBranchId(u.branchId); 
          }} 
          isDarkMode={isDarkMode} 
          setIsDarkMode={setIsDarkMode} 
        />
      </div>
    );
  }

  return (
    <div className={`min-h-screen flex flex-col md:flex-row transition-colors duration-500 ${isDarkMode ? 'bg-dark-bg text-gray-100' : 'bg-gray-50 text-gray-900'}`}>
      <StarBackground />
      
      {isSidebarOpen && (
        <div 
          className="fixed inset-0 bg-black/60 backdrop-blur-md z-40 md:hidden animate-in fade-in duration-300"
          onClick={() => setIsSidebarOpen(false)}
        />
      )}

      <div className="md:hidden flex items-center justify-between p-4 bg-white/10 backdrop-blur-md border-b dark:border-dark-border relative z-20">
        <div className="flex items-center space-x-3">
          <img src={APP_LOGO} alt="Logo" className={`h-8 ${isDarkMode ? 'brightness-0 invert' : ''}`} />
          <span className="text-xs font-black uppercase tracking-[0.3em] text-brand-blue" >Portal</span>
        </div>
        <button 
          onClick={() => setIsSidebarOpen(!isSidebarOpen)} 
          className="p-2 bg-white/5 dark:bg-dark-card/30 rounded-xl transition-all active:scale-90"
        >
          {isSidebarOpen ? <X className="animate-in spin-in-90 duration-300" /> : <Menu className="animate-in zoom-in duration-300" />}
        </button>
      </div>

      <div className={`
        fixed inset-y-0 left-0 z-50 transform md:translate-x-0 transition-transform duration-300 ease-[cubic-bezier(0.4,0,0.2,1)]
        ${isSidebarOpen ? 'translate-x-0' : '-translate-x-full'}
        w-72 bg-white/80 dark:bg-dark-card/80 backdrop-blur-xl border-r dark:border-dark-border flex flex-col
      `}>
        <div className="p-8 hidden md:block">
          <img src={APP_LOGO} alt="Logo" className={`h-12 mb-2 ${isDarkMode ? 'brightness-0 invert' : ''}`} />
          <p className="text-[10px] text-gray-400 font-black uppercase tracking-[0.3em]">Portal</p>
        </div>

        <nav className="flex-1 overflow-y-auto px-4 py-4 space-y-8 custom-scrollbar">
          {navGroups.map((group, gIdx) => {
            const visibleItems = group.items.filter(item => {
              const hasRole = item.roles.includes(currentUser.role);
              const isTypeAllowed = !item.allowedBranchTypes || item.allowedBranchTypes.includes(currentBranch.type);
              const isIdAllowed = !item.allowedBranchIds || item.allowedBranchIds.includes(currentBranch.id);
              const meetsWhitelist = (isTypeAllowed || isIdAllowed);
              const isTypeExcluded = item.excludeBranchTypes && item.excludeBranchTypes.includes(currentBranch.type);
              return hasRole && meetsWhitelist && !isTypeExcluded;
            });
            
            if (visibleItems.length === 0) return null;
            
            return (
              <div key={group.category} className={isSidebarOpen ? "animate-in fade-in slide-in-from-left-4" : ""} style={isSidebarOpen ? { animationDelay: `${gIdx * 100}ms` } : {}}>
                <h3 className="text-[10px] font-black text-gray-400 uppercase tracking-widest mb-4 ml-4">{group.category}</h3>
                <div className="space-y-1">
                  {visibleItems.map((item) => {
                    const Icon = item.icon;
                    const isActive = activeTab === item.id;
                    
                    let count = 0;
                    if (item.id === 'applications') count = pendingCounts.applications;
                    if (item.id === 'accountApps') count = pendingCounts.accountApps;
                    if (item.id === 'tqukApps') count = pendingCounts.tqukApps;

                    return (
                      <button
                        key={item.id}
                        onClick={() => { setActiveTab(item.id); setIsSidebarOpen(false); }}
                        className={`
                          w-full flex items-center justify-between px-4 py-3 rounded-2xl transition-all font-bold text-sm
                          ${isActive 
                            ? 'bg-brand-blue text-white shadow-lg shadow-brand-blue/20 translate-x-2' 
                            : 'text-gray-500 hover:bg-gray-100 dark:hover:bg-dark-bg/50 hover:translate-x-1'
                          }
                        `}
                      >
                        <div className="flex items-center space-x-3">
                          <Icon className="w-5 h-5" />
                          <span>{item.name}</span>
                        </div>
                        {count > 0 && (
                          <span className={`
                            min-w-[20px] h-5 px-1.5 flex items-center justify-center rounded-full text-[10px] font-black animate-in zoom-in
                            ${isActive ? 'bg-white text-brand-blue' : 'bg-brand-pink text-white'}
                          `}>
                            {count}
                          </span>
                        )}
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
            <div className="w-10 h-10 rounded-xl bg-brand-blue text-white flex items-center justify-center font-black shadow-inner">
              {currentUser.username[0].toUpperCase()}
            </div>
            <div className="flex-1 min-w-0">
              <p className="text-sm font-black truncate">{currentUser.username}</p>
              <p className="text-[10px] font-bold text-gray-400 uppercase tracking-tight">{branches.find(b => b.id === currentUser.branchId)?.name}</p>
            </div>
          </div>
          
          <button 
            onClick={handleChangePassword} 
            className="w-full flex items-center justify-center space-x-2 py-3 text-brand-blue font-black text-xs uppercase tracking-widest hover:bg-brand-blue/5 dark:hover:bg-brand-blue/10 rounded-xl transition-all active:scale-95"
            title="修改個人登入密碼"
          >
            <Lock className="w-4 h-4" />
            <span>修改登入密碼</span>
          </button>

          <button onClick={handleLogoutRequest} className="w-full flex items-center justify-center space-x-2 py-3 text-red-500 font-black text-xs uppercase tracking-widest hover:bg-red-50 dark:hover:bg-red-900/10 rounded-xl transition-all active:scale-95">
            <LogOut className="w-4 h-4" />
            <span>登出系統</span>
          </button>
        </div>
      </div>

      <main className="flex-1 md:ml-72 overflow-y-auto p-4 md:p-8 lg:p-12 relative z-10 custom-scrollbar">
        <header className="relative z-30 flex flex-col md:flex-row md:items-center justify-between mb-8 md:mb-12 gap-6 animate-in slide-in-from-top-4 duration-500">
          <div>
            <h1 className="text-3xl md:text-4xl font-black tracking-tight mb-2">
              {navGroups.flatMap(g => g.items).find(i => i.id === activeTab)?.name || '儀表板'}
            </h1>
            <div className="flex items-center space-x-3 text-sm font-bold text-gray-400">
              <MapPin className="w-4 h-4 text-brand-teal" />
              <span>{currentBranch.name}</span>
              <span className="opacity-30">•</span>
              <span className="uppercase tracking-widest">{currentUser.role}</span>
            </div>
          </div>
          
          <div className="flex items-center space-x-3 bg-white/50 dark:bg-dark-card/50 backdrop-blur-md p-1.5 rounded-2xl border dark:border-dark-border shadow-sm">
            {/* 手動同步按鈕 */}
            <button 
              onClick={() => loadData(true)} 
              disabled={isSyncing}
              className={`p-2.5 rounded-xl hover:bg-gray-100 dark:hover:bg-dark-bg transition-all active:scale-90 ${isSyncing ? 'opacity-50' : ''}`}
              title="同步雲端數據"
            >
              <RefreshCw className={`w-5 h-5 text-brand-teal ${isSyncing ? 'animate-spin' : ''}`} />
            </button>

            <button onClick={() => setIsDarkMode(!isDarkMode)} className="p-2.5 rounded-xl hover:bg-gray-100 dark:hover:bg-dark-bg transition-all active:scale-90">
              {isDarkMode ? <Sun className="w-5 h-5 text-brand-yellow" /> : <Moon className="w-5 h-5 text-brand-blue" />}
            </button>
            <div className="w-px h-6 bg-gray-200 dark:bg-dark-border mx-1" />
            
            <div className="relative" ref={branchMenuRef}>
              <button 
                onClick={() => {
                  if (currentUser.role === UserRole.MASTER) {
                    setIsBranchMenuOpen(!isBranchMenuOpen);
                  }
                }}
                className={`
                  flex items-center space-x-2 px-4 py-2 rounded-xl transition-all outline-none
                  ${currentUser.role === UserRole.MASTER ? 'hover:bg-brand-blue/10 cursor-pointer group' : 'cursor-default'}
                  ${isBranchMenuOpen ? 'bg-brand-blue/10 ring-1 ring-brand-blue/30' : ''}
                `}
              >
                <div className={`w-2 h-2 rounded-full ${isRealtimeActive ? 'bg-green-500 animate-pulse shadow-[0_0_8px_rgba(34,197,94,0.6)]' : 'bg-brand-pink animate-pulse'}`} />
                <span className="text-[10px] font-black uppercase tracking-[0.2em] whitespace-nowrap">
                  {isRealtimeActive ? '系統實時同步中' : '系統正在連線'}
                </span>
                {currentUser.role === UserRole.MASTER && (
                  <ChevronDown className={`w-3 h-3 text-gray-400 transition-transform duration-300 ${isBranchMenuOpen ? 'rotate-180 text-brand-blue' : 'group-hover:text-brand-blue'}`} />
                )}
              </button>

              {isBranchMenuOpen && currentUser.role === UserRole.MASTER && (
                <div className="absolute top-full right-0 mt-3 w-64 glass-morphism bg-white/95 dark:bg-slate-900/95 border dark:border-dark-border shadow-2xl rounded-[2rem] p-3 overflow-hidden animate-in fade-in slide-in-from-top-2 z-[100]">
                  <div className="px-3 py-2 mb-2 border-b dark:border-dark-border/50">
                    <p className="text-[10px] font-black text-gray-400 uppercase tracking-widest">切換分校視角</p>
                  </div>
                  <div className="max-h-64 overflow-y-auto custom-scrollbar space-y-1">
                    {branches.map(b => (
                      <button 
                        key={b.id}
                        onClick={() => { 
                          setViewingBranchId(b.id); 
                          setIsBranchMenuOpen(false); 
                          
                          const currentNavItems = navGroups.flatMap(g => g.items);
                          const targetNavItem = currentNavItems.find(i => i.id === activeTab);
                          if (targetNavItem) {
                             const isTypeAllowed = !targetNavItem.allowedBranchTypes || targetNavItem.allowedBranchTypes.includes(b.type);
                             const isIdAllowed = !targetNavItem.allowedBranchIds || targetNavItem.allowedBranchIds.includes(b.id);
                             const isExcluded = targetNavItem.excludeBranchTypes && targetNavItem.excludeBranchTypes.includes(b.type);
                             
                             if (isExcluded || !(isTypeAllowed || isIdAllowed)) {
                               setActiveTab('dashboard');
                             }
                          }
                          addNotification(`已切換至 ${b.name} 視角`, 'info');
                        }}
                        className={`
                          w-full flex items-center justify-between px-4 py-3 rounded-xl transition-all group
                          ${viewingBranchId === b.id 
                            ? 'bg-brand-blue text-white shadow-lg shadow-brand-blue/20' 
                            : 'hover:bg-brand-blue/10 text-gray-600 dark:text-gray-300'
                          }
                        `}
                      >
                        <div className="flex items-center space-x-3">
                          <Building2 className={`w-4 h-4 ${viewingBranchId === b.id ? 'text-white' : 'text-brand-blue opacity-50'}`} />
                          <span className="text-xs font-black">{b.name}</span>
                        </div>
                        {viewingBranchId === b.id && <Check className="w-4 h-4" />}
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>
          </div>
        </header>

        {isLoading ? (
          <div className="flex items-center justify-center h-64">
             <div className="w-12 h-12 border-4 border-brand-blue/20 border-t-brand-blue rounded-full animate-spin" />
          </div>
        ) : (
          renderTabContent()
        )}
      </main>

      <div className="fixed bottom-8 right-8 z-[100] flex flex-col items-end pointer-events-none">
        {notifications.map(n => (
          <NotificationToast key={n.id} notification={n} onClose={closeNotification} />
        ))}
      </div>

      {modalConfig && <CustomModal config={modalConfig} />}
    </div>
  );
};

export default App;
