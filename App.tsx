
import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { createPortalLoadCoordinator } from './lib/portalLoadCoordinator';
import { runRequestBatch } from './lib/requestBatch';
import { readCompleteTable } from './lib/completeTableRead';
import { scopeStockMovementQuery, type StockMovementViewer } from './lib/stockMovementAccess';
import { getPortalDataPlan, type PortalDataTable } from './lib/portalDataPlan';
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
  WifiOff,
  CloudLightning,
  UserCheck,
  Monitor,
  Megaphone,
  KeyRound,
  Laptop,
  Library,
  BookOpen,
  FolderArchive,
  Calendar,
  CalendarDays,
  ShieldCheck,
  Upload,
  ExternalLink,
  Eye,
  Mail,
  FileCheck,
  Receipt
} from 'lucide-react';
import { User, UserRole, Branch, BranchType, Stock, ApplicationRequest, InventoryItem, StockMovement, DistributionRecord, Competition, CompetitionRegistration } from './types';
import { APP_LOGO } from './constants';
import { supabase, handleSupabaseError, getNowTimestamp, toDBRecord, fetchAllSupabaseRows, parseDateTimeToTimestamp } from './supabase';
import { changePortalPassword, clearLegacyPortalIdentity, logoutPortalSession, mapPortalUser, restorePortalSession } from './lib/portalSessionClient';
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
import Attendance from './pages/Attendance';
import CertSplitter from './pages/CertSplitter';
import SchoolCourses from './pages/SchoolCourses';
import PublicCourseView from './pages/PublicCourseView';
import TutorShifts from './pages/TutorShifts';
import PayrollAudit from './pages/PayrollAudit';
import ExpenseClaims from './pages/ExpenseClaims';
import AgentConnections from './pages/AgentConnections';
import Login from './pages/Login';
import TutorRegister from './pages/TutorRegister';

import DemoAssets from './pages/DemoAssets';
import { ResourceLibrary } from './pages/ResourceLibrary';
import { TutorTraining } from './pages/TutorTraining';
import { Notification, NotificationToast, CustomModal, ModalConfig } from './components/UI';
import { SyncStatusBanner } from './components/SyncStatusBanner';
import { getSyncQueue } from './syncQueue';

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
  
  // Normalize type to ensure filtering works correctly
  let type = a.type || a.application_type || a.applicationtype;
  if (!type && a.id) {
    // Heuristic: infer type from ID prefix if missing
    if (a.id.startsWith('CERT-')) type = 'Certificate';
    else if (a.id.startsWith('ACC-')) type = 'Account';
    else if (a.id.startsWith('EXAM-')) type = 'Exam';
    else if (a.id.startsWith('MAT-')) type = 'Material';
    else if (a.id.startsWith('TQUK-')) type = 'TQUK';
    else if (a.id.startsWith('PART-')) type = 'Part';
  }
  
  if (type) {
    const t = type.toLowerCase();
    if (t === 'certificate') type = 'Certificate';
    else if (t === 'account') type = 'Account';
    else if (t === 'exam') type = 'Exam';
    else if (t === 'material') type = 'Material';
    else if (t === 'tquk') type = 'TQUK';
    else if (t === 'part') type = 'Part';
  }

  return {
    ...a,
    fromBranchId: a.from_branch_id || a.frombranchid || a.fromBranchId,
    toBranchId: a.to_branch_id || a.tobranchid || a.toBranchId,
    createdAt: a.created_at || a.createdat || a.createdAt,
    shippedAt: a.shipped_at || a.shippedat || a.shippedAt,
    referenceId: a.reference_id || a.referenceid || a.referenceId,
    deliveryDate: a.delivery_date || a.deliverydate || a.deliveryDate,
    deliveryTime: a.delivery_time || a.deliverytime || a.deliveryTime,
    deliveryContact: a.delivery_contact || a.deliverycontact || a.deliveryContact || a.recipient_name || a.recipientName,
    deliveryPhone: a.delivery_phone || a.deliveryphone || a.deliveryPhone || a.recipient_phone || a.recipientPhone,
    deliveryMethod: a.delivery_method || a.deliverymethod || a.deliveryMethod,
    recipientName: a.recipient_name || a.recipientname || a.recipientName || a.delivery_contact || a.deliveryContact,
    recipientPhone: a.recipient_phone || a.recipientphone || a.recipientPhone || a.delivery_phone || a.deliveryPhone,
    trackingNumber: a.tracking_number || a.trackingnumber || a.trackingNumber || a.sf_tracking_no || a.sftrackingno,
    sfTrackingNo: a.tracking_number || a.trackingnumber || a.trackingNumber || a.sf_tracking_no || a.sftrackingno,
    type: type,
    status: a.status || a.application_status || a.applicationstatus,
    items: a.items || a.application_items || []
  };
};

const mapMovement = (m: any): StockMovement => {
  if (!m) return m;
  return {
    ...m,
    branchId: m.branch_id || m.branchid || m.branchId,
    itemId: m.item_id || m.itemid || m.itemId,
    resultQty: m.result_qty !== undefined ? Number(m.result_qty) : (m.resultQty !== undefined ? Number(m.resultQty) : Number(m.resultqty))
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

const mapCompetition = (c: any): Competition => {
  const customData = c.custom_fields || {};
  const isOldArray = Array.isArray(customData);
  
  return {
    id: c.id,
    title: c.title,
    openDate: isOldArray ? c.deadline : (customData.open_date || c.deadline),
    deadline: c.deadline,
    fee: Number(c.fee),
    quota: Number(c.quota),
    customFields: isOldArray ? customData : (customData.fields || []),
    prefix: isOldArray ? undefined : customData.prefix,
    isShared: isOldArray ? undefined : customData.is_shared,
    sharedCompetitionIds: isOldArray ? [] : (customData.shared_competition_ids || customData.sharedCompetitionIds || []),
    numberingType: isOldArray ? 'sequential' : (customData.numbering_type || customData.numberingType || 'sequential'),
    isArchived: isOldArray ? false : (customData.is_archived || false),
    createdAt: c.created_at
  };
};

const mapRegistration = (r: any): CompetitionRegistration => {
  const fieldData = r.field_data || {};
  return {
    id: r.id,
    competitionId: r.competition_id,
    branchId: r.branch_id,
    studentName: r.student_name,
    fieldData: fieldData.values || fieldData,
    status: r.status,
    referenceId: r.reference_id,
    competitionNumber: fieldData.competition_number,
    createdAt: r.created_at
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
          key={`star-bg-${star.id}`} 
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

  const [publicCourseId, setPublicCourseId] = useState<string | null>(() => {
    try {
      const params = new URLSearchParams(window.location.search);
      return params.get('public_course') || params.get('school_course') || params.get('share_course') || null;
    } catch (e) {
      return null;
    }
  });

  const [tutorInviteParams, setTutorInviteParams] = useState<{
    branchId: string;
    role: string;
    token: string;
    exp: string | null;
  } | null>(() => {
    try {
      const params = new URLSearchParams(window.location.search);
      const action = params.get('action');
      const isRegister = action === 'tutor_register' || params.get('tutor_register') === 'true' || params.get('register') === 'tutor';
      if (isRegister) {
        return {
          branchId: params.get('branch') || params.get('branchId') || '',
          role: params.get('role') || 'tutor',
          token: params.get('token') || '',
          exp: params.get('exp') || null
        };
      }
      return null;
    } catch (e) {
      return null;
    }
  });

  const [isLoading, setIsLoading] = useState(true);
  const [isSyncing, setIsSyncing] = useState(false); 
  const [pendingSyncCount, setPendingSyncCount] = useState<number>(() => {
    return getSyncQueue().filter(q => q.status === 'pending' || q.status === 'submitting').length;
  });
  const [branches, setBranches] = useState<Branch[]>([]);
  const [users, setUsers] = useState<User[]>([]);
  const [announcement, setAnnouncement] = useState<string>('系統正在初始化公告內容...');
  
  const [currentUser, setCurrentUser] = useState<User | null>(null);
  const [viewingBranchId, setViewingBranchId] = useState<string | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [sessionError, setSessionError] = useState<string | null>(null);
  const [logoutUnconfirmed, setLogoutUnconfirmed] = useState(false);
  const authVersionRef = useRef(0);
  const authRequestRef = useRef<AbortController | null>(null);

  const [activeTab, setActiveTab] = useState('dashboard');
  const [isSidebarOpen, setIsSidebarOpen] = useState(false);
  const [isBranchMenuOpen, setIsBranchMenuOpen] = useState(false);
  const [deferredPrompt, setDeferredPrompt] = useState<any>(null);
  const [showInstallBtn, setShowInstallBtn] = useState(false);

  useEffect(() => {
    const handleBeforeInstallPrompt = (e: any) => {
      e.preventDefault();
      setDeferredPrompt(e);
      setShowInstallBtn(true);
    };

    window.addEventListener('beforeinstallprompt', handleBeforeInstallPrompt);

    return () => {
      window.removeEventListener('beforeinstallprompt', handleBeforeInstallPrompt);
    };
  }, []);

  // 舊版待核對紀錄數量，不會自動重送
  useEffect(() => {
    const handleQueueChange = (e: any) => {
      if (typeof e.detail?.pendingCount === 'number') {
        setPendingSyncCount(e.detail.pendingCount);
      } else {
        const q = getSyncQueue();
        setPendingSyncCount(q.filter(item => item.status === 'pending' || item.status === 'submitting').length);
      }
    };

    const handleAllSyncDone = () => {
      setPendingSyncCount(0);
    };

    window.addEventListener('icc-sync-queue-updated', handleQueueChange);
    window.addEventListener('icc-sync-all-complete', handleAllSyncDone);
    
    return () => {
      window.removeEventListener('icc-sync-queue-updated', handleQueueChange);
      window.removeEventListener('icc-sync-all-complete', handleAllSyncDone);
    };
  }, []);

  const handleInstallClick = async () => {
    if (!deferredPrompt) return;
    deferredPrompt.prompt();
    const { outcome } = await deferredPrompt.userChoice;
    setDeferredPrompt(null);
    setShowInstallBtn(false);
  };

  const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent) && !(window as any).MSStream;
  const isStandalone = window.matchMedia('(display-mode: standalone)').matches || (window.navigator as any).standalone;

  const showIOSInstallInstructions = () => {
    showModal({
      title: "📲 安裝至主畫面 (iOS)",
      message: "請按照以下步驟將此系統安裝至您的 iPhone/iPad：\n\n1. 點擊瀏覽器底部的「分享」圖示 (方框加箭頭)\n2. 向下滑動並選擇「加入主畫面」\n3. 點擊右上角的「新增」即可完成！",
      confirmLabel: "我明白了",
      hideCancel: true,
      onConfirm: () => true
    });
  };

  const branchMenuRef = useRef<HTMLDivElement>(null);
  const [items, setItems] = useState<InventoryItem[]>([]);
  const [stocks, setStocks] = useState<Stock[]>([]);
  const [applications, setApplications] = useState<ApplicationRequest[]>([]);
  const [certAccountApps, setCertAccountApps] = useState<ApplicationRequest[]>([]);
  const [tqukApps, setTqukApps] = useState<ApplicationRequest[]>([]);
  const [partsApps, setPartsApps] = useState<ApplicationRequest[]>([]);
  const [movements, setMovements] = useState<StockMovement[]>([]);
  const [distributionRecords, setDistributionRecords] = useState<DistributionRecord[]>([]);
  const [attendanceLogs, setAttendanceLogs] = useState<any[]>([]);

  const [competitions, setCompetitions] = useState<Competition[]>([]);
  const [registrations, setRegistrations] = useState<CompetitionRegistration[]>([]);

  const [notifications, setNotifications] = useState<Notification[]>([]);
  const [modalConfig, setModalConfig] = useState<ModalConfig | null>(null);
  const [demoAssetsOverdueCount, setDemoAssetsOverdueCount] = useState(0);

  const [isScrcModalOpen, setIsScrcModalOpen] = useState(false);
  const [scrcUploading, setScrcUploading] = useState(false);

  const compressImage = (file: File, maxWidth = 1200, quality = 0.8): Promise<string> => {
    return new Promise((resolve, reject) => {
      if (!file.type || !file.type.startsWith('image/')) {
        reject(new Error('請選擇有效的圖片檔案 (JPEG/PNG/WebP)'));
        return;
      }
      const reader = new FileReader();
      reader.onload = (e) => {
        const img = new Image();
        img.onload = () => {
          let width = img.width;
          let height = img.height;
          if (width > maxWidth || height > maxWidth) {
            if (width > height) {
              height = Math.round((height * maxWidth) / width);
              width = maxWidth;
            } else {
              width = Math.round((width * maxWidth) / height);
              height = maxWidth;
            }
          }
          const canvas = document.createElement('canvas');
          canvas.width = width;
          canvas.height = height;
          const ctx = canvas.getContext('2d');
          if (!ctx) {
            resolve(e.target?.result as string);
            return;
          }
          ctx.drawImage(img, 0, 0, width, height);
          const compressedDataUrl = canvas.toDataURL('image/jpeg', quality);
          resolve(compressedDataUrl);
        };
        img.onerror = () => {
          reject(new Error('無法讀取圖片內容，請更換圖片'));
        };
        img.src = e.target?.result as string;
      };
      reader.onerror = () => {
        reject(new Error('檔案讀取失敗'));
      };
      reader.readAsDataURL(file);
    });
  };

  const dataURLtoBlob = (dataurl: string): Blob => {
    const arr = dataurl.split(',');
    const mimeMatch = arr[0].match(/:(.*?);/);
    const mime = mimeMatch ? mimeMatch[1] : 'image/jpeg';
    const bstr = atob(arr[1]);
    let n = bstr.length;
    const u8arr = new Uint8Array(n);
    while (n--) {
      u8arr[n] = bstr.charCodeAt(n);
    }
    return new Blob([u8arr], { type: mime });
  };

  const handleScrcUpload = async (file: File) => {
    if (!file) return;
    const apiKey = import.meta.env.VITE_IMGBB_API_KEY;
    if (!apiKey) {
      addNotification('上傳失敗：系統未設定 ImgBB API Key（請在環境變數配置 VITE_IMGBB_API_KEY）', 'error');
      return;
    }

    setScrcUploading(true);
    try {
      addNotification('正在處理並上傳 SCRC 圖片...', 'info');
      // 1. Client-side canvas compression
      const compressedDataUrl = await compressImage(file, 1200, 0.8);
      const blob = dataURLtoBlob(compressedDataUrl);

      // 2. Upload to ImgBB
      const formData = new FormData();
      formData.append('image', blob, file.name || 'scrc.jpg');

      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 12000);

      let res: Response;
      try {
        res = await fetch(`https://api.imgbb.com/1/upload?key=${apiKey}`, {
          method: 'POST',
          body: formData,
          signal: controller.signal
        });
      } catch (fetchErr: any) {
        if (fetchErr.name === 'AbortError') {
          throw new Error('網路連線超時，ImgBB 上傳失敗（請檢查網路連線）');
        }
        throw new Error('無法連線至 ImgBB 伺服器：' + (fetchErr.message || '網路連線失敗'));
      } finally {
        clearTimeout(timeoutId);
      }

      if (!res.ok) {
        let errText = '';
        try {
          const errData = await res.json();
          errText = errData.error?.message || '';
        } catch {}
        throw new Error(`ImgBB 上傳失敗 (HTTP ${res.status}${errText ? ': ' + errText : ''})`);
      }

      const data = await res.json();
      if (!data.success || !data.data?.url) {
        throw new Error('ImgBB 上傳失敗：' + (data.error?.message || '未取得圖片網址'));
      }

      const newUrl = data.data.url;

      // 3. Save ImgBB URL to Supabase
      if (currentUser) {
        const { error } = await supabase
          .from('users')
          .update({ scrc_url: newUrl })
          .eq('id', currentUser.id);

        if (error) {
          console.warn('Supabase scrc_url update error:', error);
          throw new Error('圖片已傳至 ImgBB，但更新用戶資料庫失敗：' + error.message);
        }

        if (currentUserRef.current?.id !== currentUser.id) return;
        setCurrentUser(prev => prev?.id === currentUser.id ? { ...prev, scrcUrl: newUrl, scrc_url: newUrl } : prev);
        setUsers(prev => prev.map(u => u.id === currentUser.id ? { ...u, scrcUrl: newUrl, scrc_url: newUrl } : u));
        addNotification('SCRC 性罪行紀錄證明上傳成功！', 'success');
      }
    } catch (err: any) {
      console.error('SCRC Upload failed:', err);
      addNotification('上傳失敗：' + (err.message || '請確認圖片格式或網路連線後重試'), 'error');
    } finally {
      setScrcUploading(false);
      const inputEl = document.getElementById('scrc_imgbb_file_input') as HTMLInputElement;
      if (inputEl) inputEl.value = '';
    }
  };

  const [userEmailInput, setUserEmailInput] = useState<string>('');

  useEffect(() => {
    if (currentUser) {
      setUserEmailInput(currentUser.email || '');
    }
  }, [currentUser]);

  const handleUpdateUserEmail = async (emailInput: string) => {
    if (!currentUser) return false;
    const cleanEmail = emailInput.trim();
    if (cleanEmail && !cleanEmail.includes('@')) {
      addNotification('請輸入有效的 Email 地址（需包含 @）', 'error');
      return false;
    }

    try {
      const { error } = await supabase
        .from('users')
        .update({ email: cleanEmail })
        .eq('id', currentUser.id);

      if (error) throw error;

      if (currentUserRef.current?.id !== currentUser.id) return false;
      setCurrentUser(prev => prev?.id === currentUser.id ? { ...prev, email: cleanEmail } : prev);
      setUsers(prev => prev.map(u => u.id === currentUser.id ? { ...u, email: cleanEmail } : u));
      addNotification('個人 Email 電子郵箱已成功更新！', 'success');
      return true;
    } catch (err: any) {
      console.error('Failed to update email:', err);
      addNotification('Email 更新失敗：' + (err.message || '請重試'), 'error');
      return false;
    }
  };

  const calculateDemoAssetsOverdue = useCallback(() => {
    try {
      const stored = localStorage.getItem('ic_demo_assets_v1');
      if (stored) {
        const parsedAssets = JSON.parse(stored);
        if (Array.isArray(parsedAssets)) {
          // Filter to match currently viewed branch if relevant (or all overdue if user wants branch filtering)
          // To match the user request "在中心教具與電腦管理會如其他一樣，有紅色數字氣泡作提醒", 
          // let's count overdue items belonging to the current branch.
          const branchIdToFilter = (currentUser?.role === UserRole.MASTER && viewingBranchId) 
            ? viewingBranchId 
            : currentUser?.branchId;

          const count = parsedAssets.filter((a: any) => {
            // Check branch filter logic if needed
            if (branchIdToFilter && a.branchId !== branchIdToFilter) return false;

            const dateStr = a.expectedReturnDate || a.expected_return_date;
            if (!dateStr) return false;
            
            const parts = dateStr.split('/');
            if (parts.length === 3) {
              const d = parseInt(parts[0], 10);
              const m = parseInt(parts[1], 10);
              const y = parseInt(parts[2], 10);
              const expectedDate = new Date(y, m - 1, d, 23, 59, 59);
              return expectedDate < new Date();
            }
            return false;
          }).length;
          setDemoAssetsOverdueCount(count);
          return;
        }
      }
      setDemoAssetsOverdueCount(0);
    } catch (e) {
      console.error('Failed to parse assets for overdue count:', e);
      setDemoAssetsOverdueCount(0);
    }
  }, [currentUser, viewingBranchId]);

  useEffect(() => {
    calculateDemoAssetsOverdue();
    window.addEventListener('demo-assets-updated', calculateDemoAssetsOverdue);
    return () => {
      window.removeEventListener('demo-assets-updated', calculateDemoAssetsOverdue);
    };
  }, [calculateDemoAssetsOverdue]);

  const [tqukPreFill, setTqukPreFill] = useState<{ 
    studentName: string; 
    courseName: string;
    enLastName?: string;
    enFirstName?: string;
    dob?: string;
    parentPhone?: string;
  } | null>(null);

  const competitionsRef = useRef<Competition[]>([]);
  const registrationsRef = useRef<CompetitionRegistration[]>([]);
  const currentUserRef = useRef<User | null>(null);

  useEffect(() => {
    competitionsRef.current = competitions;
  }, [competitions]);

  useEffect(() => {
    registrationsRef.current = registrations;
  }, [registrations]);

  useEffect(() => {
    currentUserRef.current = currentUser;
  }, [currentUser]);

  const wakeLockRef = useRef<any>(null);

  const requestWakeLock = useCallback(async () => {
    if ('wakeLock' in navigator && currentUser?.role === UserRole.TERMINAL) {
      try {
        wakeLockRef.current = await (navigator as any).wakeLock.request('screen');
        console.log('Terminal Wake Lock is active');
      } catch (err) {
        console.error(`${err.name}, ${err.message}`);
      }
    }
  }, [currentUser]);

  useEffect(() => {
    if (currentUser?.role === UserRole.TERMINAL) {
      requestWakeLock();
      const handleVisibilityChange = () => {
        if (wakeLockRef.current !== null && document.visibilityState === 'visible') {
          requestWakeLock();
        }
      };
      document.addEventListener('visibilitychange', handleVisibilityChange);
      return () => document.removeEventListener('visibilitychange', handleVisibilityChange);
    }
  }, [currentUser, requestWakeLock]);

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

  const loadCoordinator = useRef(createPortalLoadCoordinator());
  const [dataLoadError, setDataLoadError] = useState<string | null>(null);
  const [readyScopeKey, setReadyScopeKey] = useState<string | null>(null);
  const readyScopeRef = useRef<string | null>(null);
  const dataScopeKey = JSON.stringify([currentUser?.id ?? null, currentUser?.role ?? null,
    currentUser?.branchId, viewingBranchId, activeTab, publicCourseId, Boolean(tutorInviteParams), authReady, Boolean(currentUser?.requiresPasswordChange)]);
  const dataScopeRef = useRef<{ key: string; tables: PortalDataTable[]; movementViewer: StockMovementViewer }>({ key: '', tables: [], movementViewer: null });
  dataScopeRef.current = { key: dataScopeKey, movementViewer: currentUser, tables: !authReady || currentUser?.requiresPasswordChange ? [] : getPortalDataPlan({
    role: currentUser?.role, activeTab, publicCourse: Boolean(publicCourseId),
    tutorInvite: Boolean(tutorInviteParams), branchType: currentBranch?.type,
  }) };

  const loadData = useCallback((isManual = false, followUp = false) => {
    if (isManual && Date.now() < loadCoordinator.current.retryAt()) {
      addNotification('連線暫時繁忙，請稍後再試。系統已保留上次成功讀取的資料。', 'info');
    }
    const scope = dataScopeRef.current;
    if (!scope.tables.length) return Promise.resolve();
    return loadCoordinator.current.run(async (isActive, manualRequested, signal) => {
    const isCurrent = () => isActive() && dataScopeRef.current.key === scope.key;
    if (!isCurrent()) return;
    setIsSyncing(true);
    setIsLoading(readyScopeRef.current !== scope.key);

    try {
      // Read each table once with complete pages; never publish a failed partial snapshot.
      const read = async (result: PromiseLike<{ data: any; error: any }>) => {
        const value = await result;
        if (value.error) throw value.error;
        return value;
      };
      const results = await runRequestBatch(scope.tables.map(table => (batchSignal: AbortSignal) => read(
          table === 'announcements'
            ? supabase.from(table).select('content').eq('id', 'latest').abortSignal(batchSignal).maybeSingle()
            : readCompleteTable(supabase, table, table === 'stock_movements'
              ? query => scopeStockMovementQuery(query, scope.movementViewer) : '*', undefined, batchSignal)
        )), { signal });
      const byTable = Object.fromEntries(scope.tables.map((table, index) => [table, results[index]]));
      const { branches: bRes, users: uRes, inventory_items: iRes, applications: appsRes,
        distribution_records: distRes, stock_movements: movRes, competitions: compRes,
        competition_registrations: regRes, attendance_logs: attRes,
        announcements: annRes, stocks: sRes } = byTable;
      if (!isCurrent()) return;

      if (bRes?.data) setBranches(bRes.data);
      if (uRes?.data) {
        const mappedUsers = uRes.data.map(mapPortalUser);
        setUsers(mappedUsers);
        
        // Update currentUser if it exists to reflect latest fullName/tutorId
        setCurrentUser(prev => {
          if (!prev) return null;
          const latest = mappedUsers.find(u => u.id === prev.id);
          if (latest) {
            // Only update if data actually changed to avoid infinite loops
            const updated = { ...latest, requiresPasswordChange: prev.requiresPasswordChange };
            if (JSON.stringify(updated) === JSON.stringify(prev)) return prev;
            return updated;
          }
          return prev;
        });
      }
      if (annRes) setAnnouncement(annRes.data?.content ?? '');
      
      const inventoryItems = iRes?.data || [];
      if (iRes?.data) {
        setItems(inventoryItems.map((i: any) => ({ 
          ...i, 
          sortOrder: i.sort_order ?? 999, 
          unitPrice: Number(i.unit_price || 0), 
          series: i.series || '通用',
          pictureUrl: i.picture_url,
          linkedTqukCourse: i.linked_tquk_course
        })).sort((a: any, b: any) => (a.sortOrder ?? 999) - (b.sortOrder ?? 999)));
      }

      if (sRes?.data) {
        const aggregatedMap = new Map<string, Stock>();
        sRes.data.forEach((s: any) => {
          const key = JSON.stringify([s.branch_id ?? s.branchId, s.item_id ?? s.itemId]);
          const currentQty = Number(s.quantity);
          const existing = aggregatedMap.get(key);
          if (existing) {
            existing.quantity += currentQty;
          } else {
            aggregatedMap.set(key, { 
              branchId: s.branch_id || s.branchId, 
              itemId: s.item_id || s.itemId, 
              quantity: currentQty, 
              minThreshold: Number(s.min_threshold ?? s.minThreshold ?? 10), 
              isThresholdEnabled: s.is_threshold_enabled ?? s.isThresholdEnabled ?? true 
            });
          }
        });
        setStocks(Array.from(aggregatedMap.values()));
      }

      if (appsRes?.data) {
        const mappedApps = appsRes.data.map(mapApplication).sort((a, b) => 
          parseDateTimeToTimestamp(b.createdAt) - parseDateTimeToTimestamp(a.createdAt)
        );
        setApplications(mappedApps.filter(a => a.type === 'Material'));
        setCertAccountApps(mappedApps.filter(a => ['Certificate', 'Account', 'Exam'].includes(a.type)));
        setTqukApps(mappedApps.filter(a => a.type === 'TQUK'));
        setPartsApps(mappedApps.filter(a => a.type === 'Part'));
      }
      if (distRes?.data) {
        setDistributionRecords(distRes.data.map(mapDistribution).sort((a, b) => 
          parseDateTimeToTimestamp(b.createdAt) - parseDateTimeToTimestamp(a.createdAt)
        ));
      }
      if (movRes?.data) {
        setMovements(movRes.data.map(mapMovement).sort((a, b) => 
          parseDateTimeToTimestamp(b.date) - parseDateTimeToTimestamp(a.date)
        ));
      }
      if (compRes?.data) {
        setCompetitions(compRes.data.map(mapCompetition).sort((a, b) => 
          parseDateTimeToTimestamp(b.createdAt) - parseDateTimeToTimestamp(a.createdAt)
        ));
      }
      if (regRes?.data) {
        setRegistrations(regRes.data.map(mapRegistration).sort((a, b) => 
          parseDateTimeToTimestamp(b.createdAt) - parseDateTimeToTimestamp(a.createdAt)
        ));
      }
      if (attRes?.data) {
        setAttendanceLogs([...attRes.data].sort((a, b) => 
          parseDateTimeToTimestamp(b.timestamp) - parseDateTimeToTimestamp(a.timestamp)
        ));
      }

      readyScopeRef.current = scope.key;
      setReadyScopeKey(scope.key);
      setDataLoadError(null);
      if (manualRequested()) {
        window.dispatchEvent(new CustomEvent('icc-page-refresh'));
        addNotification("已讀取本頁基本資料；頁面內容正在更新", "info");
      }
      // stocks already includes every item ID, with or without the item- prefix.
      // Re-reading it in 20-item batches duplicated requests and overwrote newer events.
    } catch (err) {
      if (isCurrent()) {
        console.error('Error loading data:', err);
        setDataLoadError('未能完整更新資料，已保留上次成功讀取的內容。請稍後重試。');
        addNotification("雲端數據連接失敗，請稍後重試", "error");
      }
      throw err;
    } finally {
      if (isCurrent()) {
        setIsLoading(false);
        setIsSyncing(false);
      }
    }
    }, { manual: isManual, followUp });
  }, [addNotification]);

  // Only the active page is read. Changing scope cancels late responses from the
  // previous page without removing a server-failure cooldown.
  useEffect(() => {
    loadCoordinator.current.invalidate({ preserveCooldown: true, resetSuccessThrottle: true });
    setIsLoading(false);
    setIsSyncing(false);
    if (Date.now() < loadCoordinator.current.retryAt()) {
      setDataLoadError('雲端暫時繁忙，請稍後按「重新載入」。未完整讀取前不會顯示本頁資料。');
    }
    void loadData();
    return () => loadCoordinator.current.invalidate({ preserveCooldown: true, resetSuccessThrottle: true });
  }, [dataScopeKey, loadData]);

  useEffect(() => {
    let refreshTimer: ReturnType<typeof setTimeout> | null = null;
    const handleWrite = (event: Event) => {
      const table = (event as CustomEvent<{ table: PortalDataTable }>).detail?.table;
      if (!table || !dataScopeRef.current.tables.includes(table)) return;
      // A response started before this write must never replace confirmed state.
      loadCoordinator.current.invalidate({ preserveCooldown: true });
      setIsSyncing(false);
      setIsLoading(false);
      if (refreshTimer !== null) clearTimeout(refreshTimer);
      refreshTimer = setTimeout(() => { refreshTimer = null; void loadData(false, true); }, 250);
    };
    const handleVisible = () => {
      if (document.visibilityState === 'visible' && currentUserRef.current) void loadData();
    };
    const handleOnline = () => {
      if (document.visibilityState === 'visible' && currentUserRef.current) void loadData();
    };
    window.addEventListener('icc-cloud-write-complete', handleWrite);
    document.addEventListener('visibilitychange', handleVisible);
    window.addEventListener('online', handleOnline);
    return () => {
      if (refreshTimer !== null) clearTimeout(refreshTimer);
      window.removeEventListener('icc-cloud-write-complete', handleWrite);
      document.removeEventListener('visibilitychange', handleVisible);
      window.removeEventListener('online', handleOnline);
    };
  }, [loadData]);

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
    const newMovementPayload = toDBRecord({
      id: `MOV-${Date.now()}-${Math.random().toString(36).substr(2, 5)}`,
      date: getNowTimestamp(),
      operator: currentUser.username,
      branch_id: movement.branchId,
      item_id: movement.itemId,
      type: movement.type,
      change: movement.change,
      result_qty: movement.resultQty,
      note: movement.note
    });
    const { error } = await supabase.from('stock_movements').insert([newMovementPayload]);
    if (error) handleSupabaseError(error, addNotification);
  }, [currentUser, addNotification]);

  const recordMovements = useCallback(async (movementsToRecord: Omit<StockMovement, 'id' | 'date' | 'operator'>[]) => {
    if (!currentUser || movementsToRecord.length === 0) return;
    const timestamp = getNowTimestamp();
    const payloads = movementsToRecord.map(m => toDBRecord({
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

  const clearAuthenticatedData = useCallback(() => {
    loadCoordinator.current.invalidate();
    readyScopeRef.current = null;
    setReadyScopeKey(null);
    setDataLoadError(null);
    setIsSyncing(false);
    setIsLoading(false);
    currentUserRef.current = null;
    setCurrentUser(null);
    setViewingBranchId(null);
    setUsers([]);
    setItems([]); setStocks([]); setApplications([]); setCertAccountApps([]);
    setTqukApps([]); setPartsApps([]); setMovements([]); setDistributionRecords([]);
    setAttendanceLogs([]); setCompetitions([]); setRegistrations([]);
    setTqukPreFill(null); setDemoAssetsOverdueCount(0);
    setModalConfig(null); setIsScrcModalOpen(false); setIsSidebarOpen(false);
    clearLegacyPortalIdentity();
    if (wakeLockRef.current) {
      void wakeLockRef.current.release().catch(() => {});
      wakeLockRef.current = null;
    }
  }, []);

  const acceptPortalUser = useCallback((user: User) => {
    currentUserRef.current = user;
    setCurrentUser(user);
    setViewingBranchId(user.branchId);
    setSessionError(null);
    setLogoutUnconfirmed(false);
    setAuthReady(true);
  }, []);

  useEffect(() => {
    clearLegacyPortalIdentity();
    const version = ++authVersionRef.current;
    const request = new AbortController();
    authRequestRef.current = request;
    void restorePortalSession(request.signal).then(user => {
      if (request.signal.aborted || version !== authVersionRef.current) return;
      if (user) acceptPortalUser(user);
      else setAuthReady(true);
    }).catch(error => {
      if (request.signal.aborted || version !== authVersionRef.current) return;
      setSessionError(error instanceof Error ? error.message : '未能確認登入狀態，請重新登入。');
      setAuthReady(true);
    });
    return () => {
      request.abort();
      ++authVersionRef.current;
      authRequestRef.current?.abort();
    };
  }, [acceptPortalUser]);

  useEffect(() => {
    const handleSessionExpired = () => {
      // A delayed or repeated 401 after local logout must not disturb Login.
      if (!currentUserRef.current) return;
      ++authVersionRef.current;
      authRequestRef.current?.abort();
      clearAuthenticatedData();
      setLogoutUnconfirmed(false);
      setSessionError('登入已失效，可能已逾時或帳戶資料已變更。請重新登入。');
      setAuthReady(true);
    };
    window.addEventListener('icc-portal-session-expired', handleSessionExpired);
    return () => window.removeEventListener('icc-portal-session-expired', handleSessionExpired);
  }, [clearAuthenticatedData]);

  const openPasswordChange = useCallback((user: User, required = false) => {
    let saving = false;
    const version = authVersionRef.current;
    showModal({
      title: required ? '🔐 安全性提醒：修改預設密碼' : '🔐 修改個人登入密碼',
      message: required ? '請驗證目前密碼並設定新的個人密碼，完成後即可使用系統。' : '請設定您的新密碼，新密碼將於伺服器確認後生效：',
      fields: [
        { id: 'oldPassword', label: '目前的密碼', type: 'password', placeholder: '驗證身分' },
        { id: 'newPassword', label: '設定新密碼', type: 'password', placeholder: '至少 4 個字元' },
        { id: 'confirmPassword', label: '再次輸入新密碼', type: 'password', placeholder: '確認新密碼' },
      ],
      confirmLabel: required ? '更新密碼並登入' : '儲存新密碼',
      onConfirm: async (vals: any) => {
        if (saving || version !== authVersionRef.current || currentUserRef.current?.id !== user.id) return false;
        const { oldPassword, newPassword, confirmPassword } = vals;
        if (!oldPassword || !newPassword || newPassword.trim().length < 4 || new TextEncoder().encode(newPassword.trim()).length > 72) {
          addNotification('請輸入目前密碼；新密碼至少 4 個字元，且不超過 72 UTF-8 位元組。', 'error');
          return false;
        }
        if (newPassword.trim().toLowerCase() === 'icancode') {
          addNotification('新密碼不得使用預設密碼', 'error');
          return false;
        }
        if (newPassword !== confirmPassword) {
          addNotification('兩次輸入的新密碼不一致', 'error');
          return false;
        }
        saving = true;
        const request = new AbortController();
        authRequestRef.current = request;
        try {
          const updatedUser = await changePortalPassword({ oldPassword, newPassword: newPassword.trim() }, request.signal);
          if (request.signal.aborted || version !== authVersionRef.current || currentUserRef.current?.id !== user.id) return false;
          if (updatedUser.id !== user.id || updatedUser.requiresPasswordChange) throw new Error('伺服器尚未確認密碼更新，請重試。');
          acceptPortalUser(updatedUser);
          addNotification('密碼已成功修改', 'success');
          return true;
        } catch (error) {
          if (!request.signal.aborted && version === authVersionRef.current) addNotification(error instanceof Error ? error.message : '密碼未能更新，請重試。', 'error');
          return false;
        } finally {
          saving = false;
        }
      },
    });
  }, [acceptPortalUser, addNotification, showModal]);

  useEffect(() => {
    if (currentUser?.requiresPasswordChange) openPasswordChange(currentUser, true);
  }, [currentUser?.id, currentUser?.requiresPasswordChange, openPasswordChange]);

  const handleManualPasswordChange = () => {
    if (currentUser) openPasswordChange(currentUser, Boolean(currentUser.requiresPasswordChange));
  };

  const handleLogin = (user: User) => {
    ++authVersionRef.current;
    authRequestRef.current?.abort();
    clearAuthenticatedData();
    acceptPortalUser(user);
    if (!user.requiresPasswordChange) addNotification(`${user.username}，歡迎回來`, 'success');
  };

  const handleLogout = async () => {
    const version = ++authVersionRef.current;
    authRequestRef.current?.abort();
    clearAuthenticatedData();
    setAuthReady(false);
    setSessionError(null);
    const request = new AbortController();
    authRequestRef.current = request;
    try {
      await logoutPortalSession(request.signal);
      if (request.signal.aborted || version !== authVersionRef.current) return;
      setLogoutUnconfirmed(false);
      addNotification('已成功登出系統', 'info');
    } catch {
      if (request.signal.aborted || version !== authVersionRef.current) return;
      setLogoutUnconfirmed(true);
      setSessionError('本頁已清除登入資料，但伺服器尚未確認登出。請重試登出，尤其在共用裝置上。');
    } finally {
      if (!request.signal.aborted && version === authVersionRef.current) setAuthReady(true);
    }
  };

  const navGroups: NavigationGroup[] = [
    {
      category: '主要監控',
      items: [
        { name: '儀表板', id: 'dashboard', icon: LayoutDashboard, roles: [UserRole.MASTER, UserRole.ADMIN, UserRole.TUTOR, UserRole.TERMINAL] },
        { name: '員工簽到', id: 'attendance', icon: UserCheck, roles: [UserRole.TERMINAL, UserRole.TUTOR, UserRole.ADMIN, UserRole.MASTER, UserRole.TRAINEE] },
        { name: '實時庫存', id: 'inventory', icon: Package, roles: [UserRole.MASTER, UserRole.ADMIN, UserRole.TUTOR, UserRole.TERMINAL] },
        { name: '教學資源庫', id: 'resourceLibrary', icon: Library, roles: [UserRole.MASTER, UserRole.ADMIN, UserRole.TUTOR, UserRole.TERMINAL] },
        { name: '導師培訓中心', id: 'tutorTraining', icon: BookOpen, roles: [UserRole.MASTER, UserRole.ADMIN, UserRole.TUTOR, UserRole.TRAINEE] },
        { name: '導師報更與排班', id: 'tutorShifts', icon: CalendarDays, roles: [UserRole.MASTER, UserRole.ADMIN, UserRole.TUTOR, UserRole.TRAINEE] },
        { name: '到校課程管理', id: 'schoolCourses', icon: Calendar, roles: [UserRole.MASTER, UserRole.ADMIN, UserRole.TUTOR, UserRole.TRAINEE], allowedBranchTypes: [BranchType.MAIN], allowedBranchIds: ['main', 'fortress-hill'] },
      ]
    },
    {
      category: '物流與銷售',
      items: [
        { name: '進貨與調配', id: 'transfer', icon: ArrowLeftRight, roles: [UserRole.MASTER, UserRole.ADMIN], allowedBranchTypes: [BranchType.MAIN, BranchType.WAREHOUSE], allowedBranchIds: ['fortress-hill'] },
        { name: '教材銷售', id: 'sales', icon: ShoppingCart, roles: [UserRole.MASTER, UserRole.ADMIN], excludeBranchTypes: [BranchType.WAREHOUSE] },
        { name: '教材派發', id: 'distribution', icon: Send, roles: [UserRole.MASTER, UserRole.ADMIN, UserRole.TUTOR, UserRole.TERMINAL], excludeBranchTypes: [BranchType.WAREHOUSE] },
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
        { name: '中心教具與電腦管理', id: 'demoAssets', icon: Laptop, roles: [UserRole.MASTER, UserRole.ADMIN, UserRole.TUTOR, UserRole.TERMINAL], excludeBranchTypes: [BranchType.WAREHOUSE] },
        { name: '電子單據費用報銷', id: 'expenseClaims', icon: Receipt, roles: [UserRole.MASTER, UserRole.ADMIN, UserRole.TUTOR, UserRole.TRAINEE] },
      ]
    },
    {
      category: '數據管理',
      items: [
        { name: '定期盤點', id: 'stocktake', icon: ClipboardCheck, roles: [UserRole.MASTER, UserRole.ADMIN] },
        { name: '變動流水帳', id: 'movements', icon: History, roles: [UserRole.MASTER, UserRole.ADMIN] },
        { name: '物資主控', id: 'itemManagement', icon: Settings, roles: [UserRole.MASTER] },
        { name: '權限與分校', id: 'userManagement', icon: Users, roles: [UserRole.MASTER, UserRole.ADMIN] },
        { name: '月度薪資與打卡審計', id: 'payrollAudit', icon: FileCheck, roles: [UserRole.MASTER, UserRole.ADMIN, UserRole.TUTOR, UserRole.TRAINEE] },
        { name: '電子證書拆分打包', id: 'certSplitter', icon: FolderArchive, roles: [UserRole.MASTER], allowedBranchIds: ['main'] },
        { name: '我的 AI Agent（Beta）', id: 'agentConnections', icon: KeyRound, roles: [UserRole.MASTER, UserRole.ADMIN, UserRole.TUTOR, UserRole.TRAINEE] },
      ]
    }
  ];

  useEffect(() => {
    if (!currentUser) return;
    
    const currentBranchInfo = branches.find(b => b.id === (viewingBranchId || currentUser.branchId));
    const currentBranchType = currentBranchInfo?.type || BranchType.BRANCH;
    const currentBranchId = currentBranchInfo?.id || '';

    let isAllowed = false;
    let fallbackTab = '';

    for (const group of navGroups) {
      for (const item of group.items) {
        const hasRole = item.roles.includes(currentUser.role);
        const isTypeAllowed = !item.allowedBranchTypes || item.allowedBranchTypes.includes(currentBranchType);
        const isIdAllowed = !item.allowedBranchIds || item.allowedBranchIds.includes(currentBranchId);
        const isTypeExcluded = item.excludeBranchTypes && item.excludeBranchTypes.includes(currentBranchType);
        
        let itemAllowed = hasRole && (isTypeAllowed || isIdAllowed) && !isTypeExcluded;
        if (item.id === 'schoolCourses') {
          const isMaster = currentUser.role === UserRole.MASTER;
          const uBranchId = (currentUser.branchId || '').toLowerCase();
          const currBId = (currentBranchId || '').toLowerCase();
          const userBranch = branches.find(b => b.id === currentUser.branchId);
          const uBranchName = userBranch?.name || '';
          const isFortressHill = uBranchId === 'fortress-hill' || uBranchId === 'fortress_hill' || uBranchId === 'fh' || currBId === 'fortress-hill' || uBranchName.includes('炮台山');
          const isHQUser = isMaster || currentUser.branchId === 'main' || currBId === 'main' || currentBranchType === BranchType.MAIN || isFortressHill;
          itemAllowed = hasRole && isHQUser;
        } else if (item.id === 'expenseClaims') {
          itemAllowed = hasRole;
        }
        if (itemAllowed) {
          if (!fallbackTab) {
            fallbackTab = item.id;
          }
          if (item.id === activeTab) {
            isAllowed = true;
          }
        }
      }
    }

    if (!isAllowed && fallbackTab) {
      setActiveTab(fallbackTab);
    }
  }, [currentUser, activeTab, branches, viewingBranchId]);

  const renderTabContent = () => {
    if (!currentUser || !currentBranch) return null;
    const props = {
      stocks, setStocks, branch: currentBranch, user: currentUser, items, notify: addNotification, showModal, recordMovement, recordMovements, movements, setMovements, distributionRecords, setDistributionRecords, branches, users, setUsers, setBranches, setItems,
      competitions, setCompetitions, registrations, setRegistrations, applications, attendanceLogs, setAttendanceLogs, announcement, setAnnouncement
    };
    switch (activeTab) {
      case 'dashboard': return <Dashboard stocks={stocks} branch={currentBranch} user={currentUser} records={[]} movements={movements} items={items} applications={[...applications, ...certAccountApps, ...tqukApps, ...partsApps]} distributionRecords={distributionRecords} announcement={announcement} setAnnouncement={setAnnouncement} notify={addNotification} showModal={showModal} />;
      case 'inventory': return <Inventory {...props} />;
      case 'attendance': return <Attendance {...props} logs={attendanceLogs} setLogs={setAttendanceLogs} />;
      case 'transfer': return <Transfer {...props} />;
      case 'sales': return <Sales {...props} />;
      case 'distribution': return <Distribution {...props} applications={[...applications, ...certAccountApps, ...tqukApps, ...partsApps]} />;
      case 'applications': return <Applications {...props} applications={applications} setApplications={setApplications} partsApps={partsApps} setPartsApps={setPartsApps} />;
      case 'competitions': return <CompetitionApps {...props} isRealtimeActive={false} />;
      case 'accountApps': return <AccountApps {...props} applications={certAccountApps} setApplications={setCertAccountApps} onTqukPreFill={(data) => { setTqukPreFill(data); setActiveTab('tqukApps'); }} />;
      case 'tqukApps': return <TQUKApps {...props} applications={tqukApps} setApplications={setTqukApps} preFillData={tqukPreFill} onClearPreFill={() => setTqukPreFill(null)} />;
      case 'partsApp': return <PartsApps {...props} applications={partsApps} setApplications={setPartsApps} />;
      case 'demoAssets': return <DemoAssets {...props} />;
      case 'resourceLibrary': return <ResourceLibrary user={currentUser} notify={addNotification} showModal={showModal} branches={branches} />;
      case 'tutorTraining': return <TutorTraining user={currentUser} users={users} notify={addNotification} showModal={showModal} branches={branches} />;
      case 'tutorShifts': return <TutorShifts user={currentUser} users={users} branches={branches} notify={addNotification} showModal={showModal} />;
      case 'schoolCourses': return <SchoolCourses user={currentUser} users={users} branches={branches} notify={addNotification} showModal={showModal} />;
      case 'stocktake': return <Stocktake {...props} />;
      case 'movements': return <Movements {...props} />;
      case 'itemManagement': return <ItemManagement {...props} />;
      case 'userManagement': return <UserManagement {...props} />;
      case 'payrollAudit': return <PayrollAudit user={currentUser} users={users} branches={branches} notify={addNotification} showModal={showModal} />;
      case 'expenseClaims': return <ExpenseClaims currentUser={currentUser} users={users} branches={branches} addNotification={addNotification} showModal={showModal} />;
      case 'agentConnections': return <AgentConnections key={currentUser.id} user={currentUser} notify={addNotification} />;
      case 'certSplitter': return <CertSplitter user={currentUser} notify={addNotification} />;
      default: return <Dashboard {...props} records={[]} applications={[]} announcement={announcement} setAnnouncement={setAnnouncement} notify={addNotification} showModal={showModal} />;
    }
  };

  const isTerminalMode = currentUser?.role === UserRole.TERMINAL;

  return (
    <div className={`min-h-screen flex flex-col md:flex-row transition-colors duration-500 ${isDarkMode ? 'bg-dark-bg text-gray-100' : 'bg-gray-50 text-gray-900'}`}>
      <StarBackground />
      {dataLoadError && (
        <div role="alert" className="fixed bottom-4 left-4 right-4 z-[100] flex items-center justify-between gap-4 rounded-2xl border border-amber-300 bg-amber-50 p-4 text-amber-950 shadow-lg">
          <span>{dataLoadError}</span>
          <button type="button" disabled={isSyncing} onClick={() => loadData(true)} className="shrink-0 rounded-xl border border-amber-400 px-4 py-2 font-bold">重新載入</button>
        </div>
      )}
      {/* 判斷是否為學校負責人免登入監察連結、新導師註冊連結，或顯示登入介面 */}
      {publicCourseId ? (
        <div className="flex-1">
          <PublicCourseView
            courseId={publicCourseId}
            onGoToLogin={() => {
              window.history.replaceState({}, '', window.location.pathname);
              setPublicCourseId(null);
            }}
          />
        </div>
      ) : tutorInviteParams ? (
        <div className="flex-1 flex items-center justify-center p-4">
          <TutorRegister
            inviteParams={tutorInviteParams}
            branches={branches}
            users={users}
            setUsers={setUsers}
            isDarkMode={isDarkMode}
            setIsDarkMode={setIsDarkMode}
            notify={addNotification}
            currentUser={currentUser}
            onRegisterSuccess={() => {
              void handleLogout();
              window.history.replaceState({}, '', window.location.pathname);
              setTutorInviteParams(null);
              addNotification('註冊已完成，請使用新帳戶登入。', 'success');
            }}
            onBackToLogin={() => {
              window.history.replaceState({}, '', window.location.pathname);
              setTutorInviteParams(null);
            }}
          />
        </div>
      ) : !authReady ? (
        <div role="status" className="flex-1 flex items-center justify-center gap-3 p-6"><RefreshCw className="h-5 w-5 animate-spin" />正在確認登入狀態…</div>
      ) : !currentUser ? (
        <div className="flex-1 flex flex-col items-center justify-center gap-4 p-4">
          {sessionError && <div role="alert" className="max-w-md rounded-2xl border border-amber-300 bg-amber-50 p-4 text-sm text-amber-950">{sessionError}{logoutUnconfirmed && <button type="button" className="ml-3 underline font-bold" onClick={() => void handleLogout()}>重試登出</button>}</div>}
          <Login onLogin={handleLogin} isDarkMode={isDarkMode} setIsDarkMode={setIsDarkMode} />
        </div>
      ) : currentUser.requiresPasswordChange ? (
        <div className="flex-1 flex flex-col items-center justify-center gap-4 p-6 text-center">
          <Lock className="h-10 w-10 text-brand-blue" />
          <h1 className="text-xl font-bold">請先修改預設密碼</h1>
          <p>更新密碼後才會載入帳戶及業務資料。</p>
          <button type="button" className="rounded-xl bg-brand-blue px-5 py-3 font-bold text-white" onClick={handleManualPasswordChange}>設定新密碼</button>
          <button type="button" className="px-5 py-3 underline" onClick={() => void handleLogout()}>登出</button>
        </div>
      ) : (
        <>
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
                  const isTypeAllowed = !item.allowedBranchTypes || item.allowedBranchTypes.includes(currentBranch?.type || BranchType.BRANCH);
                  const isIdAllowed = !item.allowedBranchIds || item.allowedBranchIds.includes(currentBranch?.id || '');
                  const isTypeExcluded = item.excludeBranchTypes && item.excludeBranchTypes.includes(currentBranch?.type || BranchType.BRANCH);
                  let allowed = hasRole && (isTypeAllowed || isIdAllowed) && !isTypeExcluded;
                  if (item.id === 'schoolCourses') {
                    const isMaster = currentUser.role === UserRole.MASTER;
                    const uBranchId = (currentUser.branchId || '').toLowerCase();
                    const currBId = (currentBranch?.id || '').toLowerCase();
                    const userBranch = branches.find(b => b.id === currentUser.branchId);
                    const uBranchName = userBranch?.name || '';
                    const isFortressHill = uBranchId === 'fortress-hill' || uBranchId === 'fortress_hill' || uBranchId === 'fh' || currBId === 'fortress-hill' || uBranchName.includes('炮台山');
                    const isHQUser = isMaster || currentUser.branchId === 'main' || currBId === 'main' || currentBranch?.type === BranchType.MAIN || isFortressHill;
                    allowed = hasRole && isHQUser;
                  } else if (item.id === 'expenseClaims') {
                    allowed = hasRole;
                  }
                  return allowed;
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
                                       item.id === 'competitions' ? pendingCounts.competitions : 
                                       item.id === 'demoAssets' ? demoAssetsOverdueCount : 0);
                        return (
                          <button key={item.id} onClick={() => { setActiveTab(item.id); setIsSidebarOpen(false); }} className={`w-full flex items-center justify-between px-4 py-3 rounded-2xl transition-all font-bold text-sm ${isActive ? 'bg-brand-blue text-white shadow-lg shadow-brand-blue/20 translate-x-2' : 'text-gray-500 dark:text-gray-400 hover:bg-gray-100 dark:hover:bg-dark-bg/50 hover:translate-x-1'}`}>
                            <div className="flex items-center space-x-3"><Icon className="w-5 h-5" /><span>{item.name}</span></div>
                            {readyScopeKey === dataScopeKey && count > 0 && (['applications', 'accountApps', 'tqukApps', 'partsApp'].includes(item.id) ? dataScopeRef.current.tables.includes('applications') : item.id === 'distribution' ? dataScopeRef.current.tables.includes('distribution_records') : item.id === 'competitions' ? dataScopeRef.current.tables.includes('competition_registrations') : false) && <span className={`min-w-[20px] h-5 px-1.5 flex items-center justify-center rounded-full text-[10px] font-black ${isActive ? 'bg-white text-brand-blue' : 'bg-brand-pink text-white'}`}>{count}</span>}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                );
              })}
            </nav>
            <div className="p-4 mt-auto border-t dark:border-dark-border space-y-1">
              <div className="flex items-center space-x-3 p-3.5 bg-gray-50 dark:bg-dark-bg/30 rounded-2xl mb-3 shadow-sm border dark:border-dark-border">
                <div className="w-10 h-10 rounded-xl bg-brand-blue text-white flex items-center justify-center font-black shadow-inner flex-shrink-0">
                  {isTerminalMode ? <Monitor className="w-5 h-5" /> : (currentUser.fullName || currentUser.username)[0].toUpperCase()}
                </div>
                <div className="flex-1 min-w-0">
                  <p className="text-sm font-black truncate">{currentUser.fullName || currentUser.username}</p>
                  <p className="text-[10px] font-bold text-gray-400 uppercase tracking-tight">{branches.find(b => b.id === currentUser.branchId)?.name}</p>
                  {!isTerminalMode && currentUser.role !== UserRole.MASTER && currentUser.role !== UserRole.ADMIN && (() => {
                    const hasScrc = !!(currentUser.scrcUrl || currentUser.scrc_url);
                    const hasEmail = !!(currentUser.email && currentUser.email.trim().includes('@'));
                    const isComplete = hasScrc && hasEmail;

                    return (
                      <button
                        type="button"
                        onClick={() => setIsScrcModalOpen(true)}
                        className={`mt-1.5 w-full inline-flex items-center justify-between gap-1 text-[10px] font-extrabold px-2 py-1 rounded-lg border transition-all ${
                          isComplete
                            ? 'bg-emerald-600 hover:bg-emerald-700 text-white border-emerald-500 shadow-sm shadow-emerald-600/20'
                            : 'bg-amber-50 hover:bg-amber-100 text-amber-800 border-amber-300 dark:bg-amber-950/50 dark:text-amber-300 dark:border-amber-700'
                        }`}
                        title={isComplete ? "SCRC 證明與 Email 已全部設定完成 (點擊修改)" : "點擊上傳 SCRC 或填寫 Email"}
                      >
                        <div className="flex items-center gap-1 truncate">
                          {isComplete ? (
                            <Check className="w-3.5 h-3.5 text-white stroke-[3] shrink-0" />
                          ) : (
                            <ShieldCheck className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400 shrink-0" />
                          )}
                          <span className="truncate">
                            {isComplete
                              ? 'SCRC & Email 已完成'
                              : !hasScrc && !hasEmail
                              ? '需上傳 SCRC & 填 Email'
                              : !hasScrc
                              ? '需上傳 SCRC 證明'
                              : '需填寫個人 Email'}
                          </span>
                        </div>
                        {isComplete ? (
                          <span className="bg-emerald-700 text-white font-black px-1 rounded text-[9px]">✓</span>
                        ) : (
                          <span className="text-[9px] text-amber-600 dark:text-amber-400 font-bold shrink-0">未完成</span>
                        )}
                      </button>
                    );
                  })()}
                </div>
              </div>
              
              <div className="grid grid-cols-2 gap-2">
                {!isStandalone && (showInstallBtn || isIOS) && (
                  <button 
                    onClick={isIOS ? showIOSInstallInstructions : handleInstallClick} 
                    className="col-span-2 flex items-center justify-center space-x-2 py-3 bg-brand-blue/10 text-brand-blue font-black text-[10px] uppercase tracking-widest hover:bg-brand-blue hover:text-white rounded-xl transition-all border border-brand-blue/20 mb-2"
                  >
                    <Smartphone className="w-4 h-4" />
                    <span>安裝至主畫面</span>
                  </button>
                )}
                {!isTerminalMode && (() => {
                  const hasScrc = !!(currentUser.scrcUrl || currentUser.scrc_url);
                  const hasEmail = !!(currentUser.email && currentUser.email.trim().includes('@'));
                  const isComplete = hasScrc && hasEmail;

                  return (
                    <button 
                      onClick={() => setIsScrcModalOpen(true)} 
                      className={`flex items-center justify-center space-x-1 py-3 px-1.5 rounded-xl transition-all border font-black text-[10px] ${
                        isComplete
                          ? 'bg-emerald-600 hover:bg-emerald-700 text-white border-emerald-500 shadow-md shadow-emerald-600/20'
                          : 'bg-gray-100 dark:bg-dark-bg text-gray-500 hover:text-brand-blue border-gray-200 dark:border-dark-border'
                      }`}
                      title="管理 SCRC 性罪行紀錄證明與個人 Email"
                    >
                      {isComplete ? (
                        <Check className="w-3.5 h-3.5 text-white stroke-[3]" />
                      ) : (
                        <Mail className="w-3.5 h-3.5" />
                      )}
                      <span className="truncate">
                        {isComplete ? 'SCRC & Email ✓' : 'SCRC / Email'}
                      </span>
                    </button>
                  );
                })()}
                {!isTerminalMode && (
                  <button onClick={handleManualPasswordChange} className="flex items-center justify-center space-x-1.5 py-3 bg-gray-100 dark:bg-dark-bg text-gray-500 hover:text-brand-blue rounded-xl transition-all border dark:border-dark-border group">
                    <KeyRound className="w-3.5 h-3.5 group-hover:rotate-12 transition-transform" />
                    <span className="font-black text-[10px] uppercase tracking-tighter">改密碼</span>
                  </button>
                )}
                <button onClick={handleLogout} className={`flex items-center justify-center space-x-1.5 py-3 font-black text-[10px] uppercase tracking-tighter rounded-xl transition-all ${isTerminalMode ? 'col-span-2 text-gray-300 hover:text-red-500' : 'text-red-500 hover:bg-red-900/10'}`}>
                  <LogOut className="w-3.5 h-3.5" />
                  <span>{isTerminalMode ? '退出終端' : '登出'}</span>
                </button>
              </div>
            </div>
          </div>
          <main className="flex-1 md:ml-72 overflow-y-auto p-4 md:p-8 lg:p-12 relative z-10 custom-scrollbar">
            <header className="relative z-30 flex flex-col md:flex-row md:items-center justify-between mb-8 md:mb-12 gap-6">
              <div>
                <h1 className="text-3xl md:text-4xl font-black tracking-tight mb-2 dark:text-gray-100">{navGroups.flatMap(g => g.items).find(i => i.id === activeTab)?.name || '儀表板'}</h1>
                <div className="flex items-center space-x-3 text-sm font-bold text-gray-400">
                  <MapPin className="w-4 h-4 text-brand-teal" />
                  <span>{currentBranch?.name}</span>
                  <span className="opacity-30">•</span>
                  <span className="uppercase tracking-widest">{isTerminalMode ? '終端模式' : currentUser.role}</span>
                  {isTerminalMode && (
                    <div className="flex items-center space-x-1.5 ml-2 px-2 py-0.5 bg-brand-blue/10 text-brand-blue rounded-md text-[9px] border border-brand-blue/20">
                      <Zap className="w-3 h-3 animate-pulse" />
                      <span>螢幕常亮中</span>
                    </div>
                  )}
                </div>
              </div>
              <div className="flex items-center space-x-3 bg-white/50 dark:bg-dark-card/50 backdrop-blur-md p-1.5 rounded-2xl border dark:border-dark-border shadow-sm">
                <div className="flex items-center px-3 py-1.5 border-r dark:border-dark-border">
                  <div className={`flex items-center space-x-1.5 text-[10px] font-black ${dataLoadError ? 'text-amber-600' : 'text-brand-teal'}`} title="開啟頁面或按重新整理時讀取資料；儲存須經雲端確認">
                    {isSyncing ? <RefreshCw className="w-3.5 h-3.5 animate-spin" /> : <Database className="w-3.5 h-3.5" />}
                    <span>{isSyncing ? '讀取本頁資料…' : dataLoadError ? '未能更新' : '按需讀取'}</span>
                  </div>
                </div>
                {currentUser.role === UserRole.MASTER && (
                  <div className="relative" ref={branchMenuRef}>
                    <button onClick={() => setIsBranchMenuOpen(!isBranchMenuOpen)} className={`p-2.5 rounded-xl transition-all flex items-center space-x-2 ${isBranchMenuOpen ? 'bg-brand-blue text-white shadow-lg' : 'hover:bg-gray-100 dark:hover:bg-dark-bg'}`}>
                      <Database className={`w-5 h-5 ${isBranchMenuOpen ? 'text-white' : 'text-brand-blue'}`} /><span className="text-xs font-black">切換視角</span><ChevronDown className={`w-4 h-4 transition-transform duration-300 ${isBranchMenuOpen ? 'rotate-180' : 'text-gray-400'}`} />
                    </button>
                    {isBranchMenuOpen && (
                      <div className="absolute right-0 top-full mt-2 w-56 bg-white dark:bg-dark-card border dark:border-dark-border rounded-2xl shadow-2xl z-50 p-2 max-h-80 overflow-y-auto custom-scrollbar animate-in fade-in slide-in-from-top-2">
                        {branches.map(b => (<button key={b.id} onClick={() => { setViewingBranchId(b.id); setIsBranchMenuOpen(false); }} className={`w-full text-left px-4 py-3 rounded-xl text-xs font-bold hover:bg-brand-blue/10 transition-all ${viewingBranchId === b.id ? 'bg-brand-blue text-white' : 'text-gray-600 dark:text-gray-300'}`}>{b.name}</button>))}
                      </div>
                    )}
                  </div>
                )}
                <button onClick={() => loadData(true)} className="p-2.5 rounded-xl hover:bg-gray-100 dark:hover:bg-dark-bg transition-all text-brand-teal"><RefreshCw className={`w-5 h-5 ${isSyncing ? 'animate-spin' : ''}`} /></button>
                <button onClick={() => setIsDarkMode(!isDarkMode)} className="p-2.5 rounded-xl hover:bg-gray-100 dark:hover:bg-dark-bg transition-all">{isDarkMode ? <Sun className="w-5 h-5 text-brand-yellow" /> : <Moon className="w-5 h-5 text-brand-blue" />}</button>
                <button onClick={() => setIsSidebarOpen(true)} className="md:hidden p-2.5 bg-white dark:bg-dark-card rounded-xl border dark:border-dark-border shadow-sm"><Menu className="w-6 h-6 text-gray-400" /></button>
              </div>
            </header>

            {pendingSyncCount > 0 && (
              <div role="status" className="mb-6 rounded-2xl border border-amber-400/50 bg-amber-100/50 p-4 text-sm text-amber-900 dark:text-amber-200">
                舊版有 {pendingSyncCount} 筆本機紀錄尚未確認雲端結果，請從下方狀態列匯出並核對。系統不會自動重送，也不會當成已儲存。
              </div>
            )}

            {isLoading ? <div className="flex items-center justify-center h-64"><div className="w-12 h-12 border-4 border-brand-blue/20 border-t-brand-blue rounded-full animate-spin" /></div> : readyScopeKey === dataScopeKey ? renderTabContent() : <p className="p-6 text-center">資料尚未完整載入，請稍後按「重新載入」。</p>}
          </main>
        </>
      )}
      
      {/* 全域 UI 元件放置於此，確保不受 conditional return 影響 */}
      <div className="fixed bottom-8 right-8 z-[200] flex flex-col items-end pointer-events-none">
        {notifications.map((n, idx) => (
          <NotificationToast key={`toast-${n.id || idx}-${idx}`} notification={n} onClose={closeNotification} />
        ))}
      </div>
      {modalConfig && <CustomModal config={modalConfig} />}

      {/* SCRC Upload & View / Email Modal */}
      {isScrcModalOpen && currentUser && (
        <div className="fixed inset-0 z-[150] flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm animate-in fade-in duration-200">
          <div className="bg-white dark:bg-dark-card rounded-3xl max-w-lg w-full p-6 shadow-2xl border dark:border-dark-border space-y-5 relative max-h-[90vh] overflow-y-auto custom-scrollbar">
            <button 
              type="button"
              onClick={() => setIsScrcModalOpen(false)}
              className="absolute top-4 right-4 p-2 text-gray-400 hover:text-gray-600 dark:hover:text-gray-200 rounded-full hover:bg-gray-100 dark:hover:bg-dark-bg transition-all"
            >
              <X className="w-5 h-5" />
            </button>

            <div className="flex items-center gap-3 border-b dark:border-dark-border pb-4">
              <div className="p-3 bg-emerald-50 dark:bg-emerald-950/50 text-emerald-600 rounded-2xl border border-emerald-100 dark:border-emerald-800">
                <ShieldCheck className="w-6 h-6" />
              </div>
              <div>
                <h3 className="font-black text-lg text-gray-900 dark:text-gray-100">SCRC 證明與個人 Email 設定</h3>
                <p className="text-xs text-gray-400 font-bold mt-0.5">
                  {currentUser.fullName || currentUser.username} ({currentUser.tutorId ? `導師編號: ${currentUser.tutorId}` : currentUser.role})
                </p>
              </div>
            </div>

            {/* Overall Status Banner */}
            {(() => {
              const hasScrc = !!(currentUser.scrcUrl || currentUser.scrc_url);
              const hasEmail = !!(currentUser.email && currentUser.email.trim().includes('@'));
              const isComplete = hasScrc && hasEmail;

              return (
                <div className={`p-4 rounded-2xl border flex items-center justify-between text-xs font-bold transition-all ${
                  isComplete
                    ? 'bg-emerald-50 dark:bg-emerald-950/40 border-emerald-300 dark:border-emerald-800 text-emerald-900 dark:text-emerald-200 shadow-sm'
                    : 'bg-amber-50 dark:bg-amber-950/40 border-amber-300 dark:border-amber-800 text-amber-900 dark:text-amber-200'
                }`}>
                  <div className="flex items-center gap-2.5">
                    {isComplete ? (
                      <Check className="w-6 h-6 text-emerald-600 dark:text-emerald-400 shrink-0 stroke-[3]" />
                    ) : (
                      <AlertTriangle className="w-6 h-6 text-amber-600 dark:text-amber-400 shrink-0" />
                    )}
                    <div>
                      <p className="font-black text-sm">
                        {isComplete ? 'SCRC 證明與 Email 已全部完成！' : '資料設定尚未完整'}
                      </p>
                      <p className="text-[11px] opacity-80 mt-0.5">
                        SCRC 狀態：{hasScrc ? '已上傳 ✓' : '未上傳 ❌'} ｜ 電子郵箱：{hasEmail ? '已填寫 ✓' : '未填寫 ❌'}
                      </p>
                    </div>
                  </div>
                  {isComplete && (
                    <span className="bg-emerald-600 text-white font-black px-2.5 py-1 rounded-lg text-xs flex items-center gap-1 shadow-sm shrink-0">
                      <span>已完成</span>
                      <Check className="w-3.5 h-3.5 stroke-[3]" />
                    </span>
                  )}
                </div>
              );
            })()}

            {/* Email Edit Section */}
            <div className="bg-gray-50 dark:bg-dark-bg/40 p-4 rounded-2xl border border-gray-200 dark:border-dark-border space-y-3">
              <div className="flex items-center justify-between">
                <label className="font-black text-xs text-gray-900 dark:text-gray-100 flex items-center gap-1.5">
                  <Mail className="w-4 h-4 text-brand-blue" />
                  <span>電子郵箱 (Email)</span>
                </label>
                {currentUser.email && currentUser.email.includes('@') && (
                  <span className="text-[10px] bg-emerald-100 text-emerald-800 dark:bg-emerald-950/80 dark:text-emerald-300 font-extrabold px-2 py-0.5 rounded-full flex items-center gap-1">
                    <Check className="w-3 h-3 stroke-[3]" />
                    已設置
                  </span>
                )}
              </div>
              <p className="text-[11px] text-gray-400 font-medium">
                用於接收 Master/Admin 發送的班表與重要排班郵件通知
              </p>
              <div className="flex gap-2">
                <input
                  type="email"
                  value={userEmailInput}
                  onChange={(e) => setUserEmailInput(e.target.value)}
                  placeholder="輸入你的 Email 地址，例如 tutor@icancode.app"
                  className="flex-1 p-2.5 bg-white dark:bg-dark-card border border-gray-200 dark:border-dark-border rounded-xl text-xs font-bold outline-none focus:ring-2 focus:ring-brand-blue"
                />
                <button
                  type="button"
                  onClick={() => handleUpdateUserEmail(userEmailInput)}
                  className="px-4 py-2.5 bg-brand-blue hover:bg-blue-600 text-white font-black text-xs rounded-xl shadow-md transition-all flex items-center gap-1 shrink-0"
                >
                  <span>儲存 Email</span>
                </button>
              </div>
            </div>

            {/* SCRC Image Upload Section */}
            <div className="space-y-4 pt-1 border-t dark:border-dark-border">
              <h4 className="font-black text-xs text-gray-900 dark:text-gray-100 flex items-center gap-1.5">
                <ShieldCheck className="w-4 h-4 text-emerald-600" />
                <span>SCRC 性罪行紀錄證明文件圖片</span>
              </h4>
              <p className="text-sm text-gray-600 dark:text-gray-300">持有你任教課程公開連結的人可查看 SCRC 原件。如不同意公開，請先聯絡校務處。</p>

              {currentUser.scrcUrl ? (
                <div className="space-y-3">
                  <div className="relative rounded-2xl overflow-hidden border-2 border-emerald-200 dark:border-emerald-900 bg-gray-900/5">
                    <img 
                      src={currentUser.scrcUrl} 
                      alt="SCRC Document" 
                      className="w-full max-h-64 object-contain mx-auto bg-black/5" 
                    />
                    <a
                      href={currentUser.scrcUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="absolute top-3 right-3 bg-black/70 hover:bg-black text-white p-2 rounded-xl text-xs font-bold flex items-center gap-1 backdrop-blur-md transition-all shadow-lg"
                    >
                      <ExternalLink className="w-3.5 h-3.5" />
                      <span>檢視原圖</span>
                    </a>
                  </div>
                  <p className="text-xs text-emerald-600 dark:text-emerald-400 font-bold flex items-center gap-1.5">
                    <Check className="w-4 h-4 stroke-[3]" />
                    <span>已提供 SCRC 文件，查核結果及有效期須另行核對。</span>
                  </p>
                </div>
              ) : (
                <div className="p-6 border-2 border-dashed border-gray-200 dark:border-dark-border rounded-2xl text-center bg-gray-50/50 dark:bg-dark-bg/30 space-y-2">
                  <ShieldCheck className="w-10 h-10 text-gray-300 mx-auto" />
                  <p className="text-xs font-black text-gray-700 dark:text-gray-300">尚未上傳 SCRC 性罪行紀錄證明</p>
                  <p className="text-[11px] text-gray-400 font-medium">請上傳您的 SCRC 查核紀錄證明清晰圖片 (JPEG/PNG)</p>
                </div>
              )}

              <div className="pt-1">
                <input
                  type="file"
                  id="scrc_imgbb_file_input"
                  accept="image/*"
                  className="hidden"
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    if (file) handleScrcUpload(file);
                  }}
                />
                <button
                  type="button"
                  disabled={scrcUploading}
                  onClick={() => document.getElementById('scrc_imgbb_file_input')?.click()}
                  className="w-full py-3 bg-brand-blue hover:bg-blue-600 text-white rounded-2xl font-black text-xs transition-all shadow-md flex items-center justify-center gap-2 disabled:opacity-50"
                >
                  {scrcUploading ? (
                    <>
                      <RefreshCw className="w-4 h-4 animate-spin" />
                      <span>正在壓縮並上傳圖片...</span>
                    </>
                  ) : (
                    <>
                      <Upload className="w-4 h-4" />
                      <span>{currentUser.scrcUrl ? '重新上傳 / 更新 SCRC 圖片' : '選擇圖片並上傳 SCRC'}</span>
                    </>
                  )}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* 舊版未確認紀錄核對狀態列 */}
      <SyncStatusBanner />
    </div>
  );
};

export default App;
