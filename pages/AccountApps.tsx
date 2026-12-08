import React, { useState, useMemo } from 'react';
import { 
  Smartphone, 
  Award, 
  CheckCircle, 
  Plus, 
  Trash2, 
  Send, 
  Calendar,
  UserCheck,
  Download,
  Archive,
  Filter,
  ChevronDown,
  Check,
  Square,
  CheckSquare,
  Clock,
  CreditCard,
  User as UserIcon,
  Key,
  Eye, 
  EyeOff,
  Lock,
  AlertCircle,
  AlertTriangle,
  Layers,
  FileCheck,
  LayoutGrid,
  ClipboardList,
  Hash,
  PenTool,
  GraduationCap,
  Edit3,
  Edit2,
  RotateCcw,
  Wrench,
  FileText,
  FileSpreadsheet,
  SlidersHorizontal,
  Sparkles,
  Loader2,
  X
} from 'lucide-react';
import * as XLSX from 'xlsx';
import { Stock, Branch, User, ApplicationRequest, InventoryItem, ApplicationItem, UserRole, DistributionRecord } from '../types';
import { CustomSelect, CustomDatePicker } from '../components/UI';
import { supabase, handleSupabaseError, toDBApplication, getNowTimestamp, toDBRecord, submitApplicationWithServerRetry, updateApplicationWithServerRetry } from '../supabase';

interface AccountAppsProps {
  stocks: Stock[];
  setStocks: React.Dispatch<React.SetStateAction<Stock[]>>;
  branch: Branch;
  user: User;
  applications: ApplicationRequest[];
  setApplications: React.Dispatch<React.SetStateAction<ApplicationRequest[]>>;
  notify: (msg: string, type?: 'success' | 'error' | 'info') => void;
  showModal: (config: any) => void;
  items: InventoryItem[];
  distributionRecords: DistributionRecord[];
  setDistributionRecords: React.Dispatch<React.SetStateAction<DistributionRecord[]>>;
  branches: Branch[];
  onTqukPreFill?: (data: { 
    studentName: string; 
    courseName: string;
    enLastName?: string;
    enFirstName?: string;
    dob?: string;
    parentPhone?: string;
  }) => void;
}

const MONTHS_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

const parseDateString = (str: string) => {
  if (!str) return new Date(0);
  // 處理 ISO 格式 (YYYY-MM-DD)
  if (str.includes('-')) {
    const d = new Date(str);
    return isNaN(d.getTime()) ? new Date(0) : d;
  }
  // 處理舊格式 (DD/MM/YYYY)
  const parts = str.split(' ')[0].split('/');
  if (parts.length === 3) {
    const d = parseInt(parts[0]);
    const m = parseInt(parts[1]);
    const y = parseInt(parts[2]);
    return new Date(y, m - 1, d);
  }
  return new Date(0);
};

const formatDateDMY = (str: string) => {
  if (!str) return '---';
  const d = parseDateString(str);
  if (d.getTime() === 0) return str.split(' ')[0] || str;
  const day = d.getDate().toString().padStart(2, '0');
  const month = (d.getMonth() + 1).toString().padStart(2, '0');
  const year = d.getFullYear();
  return `${day}/${month}/${year}`;
};

const AccountApps: React.FC<AccountAppsProps> = ({ 
  stocks, setStocks, branch, user, applications, setApplications, notify, showModal, items, distributionRecords, setDistributionRecords, branches, onTqukPreFill
}) => {
  const [activeSubTab, setActiveSubTab] = useState<'Certificate' | 'Account' | 'Exam'>('Certificate');
  const [selectedBranchFilter, setSelectedBranchFilter] = useState('All');
  const [activeHistoryStatus, setActiveHistoryStatus] = useState<'ongoing' | 'pending_shipment' | 'completed'>('ongoing');
  
  const [selectedItemId, setSelectedItemId] = useState('');
  const [studentName, setStudentName] = useState('');
  const [studentEnName, setStudentEnName] = useState('');
  const [adventureAccount, setAdventureAccount] = useState('');
  const [metaDate, setMetaDate] = useState('');
  const [expectedDate, setExpectedDate] = useState('');
  const [qty, setQty] = useState(1);
  const [isPhysical, setIsPhysical] = useState(false);
  const [requestBasket, setRequestBasket] = useState<ApplicationItem[]>([]);
  
  const [confirmQty, setConfirmQty] = useState<Record<string, Record<number, number>>>({});
  const [refInput, setRefInput] = useState<Record<string, string>>({});
  const [accCredentials, setAccCredentials] = useState<Record<string, Record<number, { u: string, p: string }>>>({});
  const [showPasswords, setShowPasswords] = useState<Record<string, boolean>>({});
  const [isBatchApproving, setIsBatchApproving] = useState(false);
  const [isBatchPaying, setIsBatchPaying] = useState(false);
  const [isBatchShipping, setIsBatchShipping] = useState(false);

  // Excel 匯出篩選狀態
  const [showExportModal, setShowExportModal] = useState(false);
  const [exportFilterPhysical, setExportFilterPhysical] = useState<boolean>(true); // 實體版
  const [exportFilterNonPhysical, setExportFilterNonPhysical] = useState<boolean>(true); // 非實體版
  const [exportFilterRobotic, setExportFilterRobotic] = useState<boolean>(true); // Robotic Engineering 系列 (字體為 Robotic Engineering)
  const [exportFilterNonRobotic, setExportFilterNonRobotic] = useState<boolean>(true); // 非 Robotic Engineering 系列
  const [exportScope, setExportScope] = useState<'current' | 'all'>('current'); // 當前分頁 vs 全部狀態

  const examItems = useMemo(() => items.filter(i => i.category === 'Exam'), [items]);

  /**
   * 判斷證書是否屬於 Robotic Engineering 系列（字體為 Robotic Engineering）
   */
  const isRoboticEngineeringItem = (item: ApplicationItem): boolean => {
    const matchedItem = items.find(i => i.id === item.itemId);
    const name = (item.courseName || matchedItem?.name || item.customName || '').toLowerCase();
    const series = (matchedItem?.series || '').toLowerCase();
    const linked = (matchedItem?.linkedTqukCourse || '').toLowerCase();
    
    return (
      name.includes('robotic') ||
      name.includes('robotics') ||
      name.includes('機械人') ||
      name.includes('機器人') ||
      series.includes('robotic') ||
      series.includes('robotics') ||
      linked.includes('robotic') ||
      linked.includes('robotics')
    );
  };

  /**
   * 智慧 ID 偵測：確保寫入 distribution_records 的 item_id 絕對存在於資料庫中。
   */
  const getSafeItemId = (preferredId: string, category: string) => {
    if (items.some(i => i.id === preferredId)) return preferredId;
    
    if (category === 'Exam') {
      const anyExam = items.find(i => i.category === 'Exam');
      if (anyExam) return anyExam.id;
    }

    const fallback = items.find(i => i.category === category);
    if (fallback) return fallback.id;

    if (items.length > 0) return items[0].id;
    return preferredId; 
  };

  const getStatusLabel = (status: string, type?: string) => {
    if (type === 'Exam' || activeSubTab === 'Exam') {
      switch (status) {
        case 'Pending': return '總校登記中';
        case 'Pending Payment': return '待付款';
        case 'Partially Confirmed': return '待處理';
        case 'Shipped': return '已登記';
        case 'Confirmed': case 'Completed': return '已考試';
        default: return status;
      }
    }
    switch (status) {
      case 'Pending': return '待核准';
      case 'Pending Payment': return '待付款';
      case 'Partially Confirmed': return '處理中';
      case 'Shipped': return '已發送';
      case 'Confirmed': return '已領取';
      case 'Completed': return '已結案';
      default: return status;
    }
  };

  const getStatusStyle = (status: string) => {
    switch (status) {
      case 'Pending': return 'bg-brand-blue/10 text-brand-blue';
      case 'Pending Payment': return 'bg-brand-pink/10 text-brand-pink';
      case 'Partially Confirmed': return 'bg-brand-yellow/10 text-brand-yellow';
      case 'Shipped': return 'bg-brand-teal/10 text-brand-teal';
      case 'Confirmed': return 'bg-green-500/10 text-green-500';
      case 'Completed': return 'bg-gray-100 text-gray-400';
      default: return 'bg-gray-100 text-gray-400';
    }
  };

  const filteredItems = items.filter(i => i.category === activeSubTab);
  const isMaster = user.role === UserRole.MASTER;
  const isMain = branch.id === 'main';
  const isAdmin = user.role === UserRole.ADMIN;
  const canManageShipment = isMaster || isMain || isAdmin;

  // 判斷是否為純電子證書申請（無任何紙本實體證書項目）
  const isElectronicCertApp = (app: ApplicationRequest) => {
    return app.type === 'Certificate' && !app.items.some(item => Boolean(item.isPhysical));
  };

  const themeColor = activeSubTab === 'Certificate' ? 'brand-pink' : activeSubTab === 'Account' ? 'brand-blue' : 'brand-teal';
  const themeBorderHover = activeSubTab === 'Certificate' ? 'hover:border-brand-pink/30' : activeSubTab === 'Account' ? 'hover:border-brand-blue/30' : 'hover:border-brand-teal/30';

  const toggleItemSelection = (appId: string, itemIdx: number, requestedQty: number) => {
    setConfirmQty(prev => {
      const appConfirms = prev[appId] || {};
      const currentVal = appConfirms[itemIdx] === undefined ? requestedQty : appConfirms[itemIdx];
      return {
        ...prev,
        [appId]: {
          ...appConfirms,
          [itemIdx]: currentVal === 0 ? requestedQty : 0
        }
      };
    });
  };

  const addToRequestBasket = () => {
    let newItem: ApplicationItem;
    
    if (activeSubTab === 'Exam') {
      if (!selectedItemId || !studentEnName.trim() || !adventureAccount.trim() || !metaDate) {
        notify("請填寫所有登記資料並選擇課程", "error");
        return;
      }
      
      const examItem = examItems.find(i => i.id === selectedItemId);
      if (!examItem) return;

      newItem = {
        itemId: examItem.id, 
        requestedQty: 1,
        confirmedQty: 0,
        studentName: studentEnName.trim(), 
        courseName: examItem.name,
        accountUser: adventureAccount.trim(),
        metaDate: metaDate, 
        expectedDate: 'N/A'
      };
    } else {
      if (!selectedItemId || !studentName.trim() || !metaDate || !expectedDate) {
        notify("請填寫所有必填欄位（包含預計領取日期）", "error");
        return;
      }
      const item = items.find(i => i.id === selectedItemId);
      if (!item) return;

      newItem = {
        itemId: selectedItemId,
        requestedQty: qty,
        confirmedQty: 0,
        studentName: studentName.trim(),
        metaDate: metaDate,
        isPhysical: activeSubTab === 'Certificate' ? isPhysical : false,
        expectedDate: expectedDate
      };
    }

    setRequestBasket(prev => [...prev, newItem]);
    notify(`已加入清單`, "info");
    
    setStudentName('');
    setStudentEnName('');
    setAdventureAccount('');
    setMetaDate('');
    setExpectedDate('');
    setQty(1);
    setIsPhysical(false);
  };

  const removeFromRequestBasket = (index: number) => {
    setRequestBasket(prev => prev.filter((_, i) => i !== index));
  };

  const handleSubmitApplication = () => {
    if (requestBasket.length === 0) return;
    const typeLabel = activeSubTab === 'Certificate' ? '證書' : activeSubTab === 'Account' ? '帳戶' : '考試報名';
    showModal({
      title: `確認遞交${typeLabel}申請至總校`,
      message: `您即將遞交 ${requestBasket.length} 筆紀錄至總校雲端伺服器。請確認資料無誤。`,
      confirmLabel: "確認遞交至雲端",
      onConfirm: async () => {
        const createdAt = getNowTimestamp();
        const typeMap = { Certificate: 'Certificate', Account: 'Account', Exam: 'Exam' };
        const newApp: ApplicationRequest = {
          id: `${activeSubTab === 'Certificate' ? 'CERT' : activeSubTab === 'Account' ? 'ACC' : 'EXAM'}-${Date.now().toString().slice(-6)}`,
          fromBranchId: branch.id,
          toBranchId: 'main',
          status: 'Pending',
          type: typeMap[activeSubTab] as any,
          items: requestBasket,
          createdAt
        };
        const { success, error } = await submitApplicationWithServerRetry(newApp);
        if (success) {
          setApplications(prev => [newApp, ...prev]);
          setRequestBasket([]);
            notify(`${typeLabel}申請已成功提交至總校伺服器！`, "success");

          // TQUK 聯動邏輯 (申請時觸發)
          if (activeSubTab === 'Certificate' && onTqukPreFill) {
            const linkedItem = newApp.items.find(si => {
              const info = items.find(i => i.id === si.itemId);
              return info?.linkedTqukCourse;
            });

            if (linkedItem) {
              const info = items.find(i => i.id === linkedItem.itemId);
              // 使用 setTimeout 避免被父 Modal 的 setModalConfig(null) 覆蓋
              setTimeout(() => {
                showModal({
                  title: "TQUK 課程聯動提示",
                  message: `學生「${linkedItem.studentName}」已達至可以登記 TQUK 課程「${info?.linkedTqukCourse}」，需要同時進行登記嗎？`,
                  confirmLabel: "立即前往登記",
                  cancelLabel: "稍後處理",
                  onConfirm: () => {
                    onTqukPreFill({
                      studentName: linkedItem.studentName || '',
                      enLastName: linkedItem.enLastName || '',
                      enFirstName: linkedItem.enFirstName || '',
                      dob: linkedItem.dob || '',
                      courseName: info?.linkedTqukCourse || ''
                    });
                  }
                });
              }, 300);
            }
          }
        } else {
          handleSupabaseError(error, notify);
          notify('伺服器未確認儲存，已保留輸入。請先重新讀取紀錄，核對是否已提交，再決定重試。', 'error');
          return false;
        }
      }
    });
  };

  const executeDistributionForApp = async (appId: string, itemsToProcess: ApplicationItem[]) => {
    const app = applications.find(a => a.id === appId);
    if (!app) return;

    const timestamp = getNowTimestamp();
    
    const sanitizedItems = itemsToProcess.map(item => ({
      ...item,
      itemId: getSafeItemId(item.itemId, app.type)
    }));

    const distRecordsForDB = sanitizedItems.map(item => ({
      id: `DIST-${Date.now()}-${Math.random().toString(36).substr(2, 4)}`,
      studentName: item.studentName,
      orderId: app.id,
      item_id: item.itemId,
      branch_id: app.fromBranchId,
      qty: item.confirmedQty || item.requestedQty || 1,
      status: 'Pending',
      created_at: timestamp,
      application_id: app.id,
      remarks: app.type === 'Exam' ? `考試課程: ${item.courseName}` : undefined,
      expected_date: (app.type === 'Exam') ? item.metaDate : (item.expectedDate && item.expectedDate !== '' ? item.expectedDate : '未定'),
      account_user: item.accountUser,
      account_pass: item.accountPass
    }));

    const { error: distError } = await supabase.from('distribution_records').insert(distRecordsForDB.map(toDBRecord));
    if (handleSupabaseError(distError, notify)) return;

    if (app.status === 'Shipped') {
      notify(app.type === 'Exam' ? "已將考試學員名單發送至派發中心" : "已成功發送到派發中心", "success");
      return;
    }

    // 修復：將 shipped_at 改為 shippedAt
    const { error: appError } = await supabase.from('applications').update(toDBApplication({ 
      status: 'Shipped',
      shippedAt: timestamp, 
      items: sanitizedItems 
    })).eq('id', appId);

    if (!handleSupabaseError(appError, notify)) {
      setApplications(prev => prev.map(a => a.id === appId ? { ...a, status: 'Shipped', shippedAt: timestamp, items: sanitizedItems } : a));
      notify(app.type === 'Exam' ? "已完成考試登記並發送至派發中心" : "已成功發送到派發中心", "success");

      // TQUK 聯動邏輯
      if (app.type === 'Certificate' && onTqukPreFill) {
        const linkedItem = sanitizedItems.find(si => {
          const info = items.find(i => i.id === si.itemId);
          return info?.linkedTqukCourse;
        });

        if (linkedItem) {
          const info = items.find(i => i.id === linkedItem.itemId);
          // 使用 setTimeout 避免被父 Modal 的 setModalConfig(null) 覆蓋
          setTimeout(() => {
            showModal({
              title: "TQUK 課程聯動提示",
              message: `學生「${linkedItem.studentName}」已達至可以登記 TQUK 課程「${info?.linkedTqukCourse}」，需要同時進行登記嗎？`,
              confirmLabel: "立即前往登記",
              cancelLabel: "稍後處理",
              onConfirm: () => {
                onTqukPreFill({
                  studentName: linkedItem.studentName || '',
                  enLastName: linkedItem.enLastName || '',
                  enFirstName: linkedItem.enFirstName || '',
                  dob: linkedItem.dob || '',
                  courseName: info?.linkedTqukCourse || ''
                });
              }
            });
          }, 300);
        }
      }
    }
  };

  const handleSendExamToDistribution = (appId: string) => {
    const app = applications.find(a => a.id === appId);
    if (!app || app.type !== 'Exam') return;

    showModal({
      title: "發送到派發中心",
      message: `確定要將考試報名 #${appId} 的學員名單發送到「教材派發」頁面，以便導師記錄報名完成？`,
      confirmLabel: "確認發送",
      onConfirm: () => executeDistributionForApp(appId, app.items)
    });
  };

  const handleProcessConfirmation = async (appId: string) => {
    const app = applications.find(a => a.id === appId);
    if (!app) return;
    const isElectronicCert = isElectronicCertApp(app);
    const currentRefId = refInput[appId]?.trim();
    if (!isElectronicCert && !currentRefId) { notify("處理申請必須輸入「參考單號」", "error"); return; }
    const currentConfirms = confirmQty[appId] || {};
    const confirmedItems: ApplicationItem[] = [];
    const remainingItems: ApplicationItem[] = [];
    app.items.forEach((item, idx) => {
      const cQty = currentConfirms[idx] ?? (app.type === 'Exam' ? 1 : item.requestedQty);
      if (cQty > 0) confirmedItems.push({ ...item, confirmedQty: cQty });
      if (item.requestedQty - cQty > 0) {
        remainingItems.push({ ...item, requestedQty: item.requestedQty - cQty, confirmedQty: 0 });
      }
    });
    if (confirmedItems.length === 0) { notify("請至少選取一個項目進行核准", "error"); return; }
    const updatedApp = { ...app, items: confirmedItems, status: 'Pending Payment' as const, referenceId: currentRefId || undefined };
    const { error } = await supabase.from('applications').update(toDBApplication({
      items: confirmedItems,
      status: 'Pending Payment',
      ...(currentRefId ? { referenceId: currentRefId } : {})
    })).eq('id', appId);
    if (!handleSupabaseError(error, notify)) {
      setApplications(prev => {
        const updatedList = prev.map(a => a.id === appId ? updatedApp : a);
        if (remainingItems.length > 0) {
          const newId = `${app.id}-SPLIT-${Date.now().toString().slice(-4)}`;
          const splitApp: ApplicationRequest = { ...app, id: newId, status: 'Pending', items: remainingItems, referenceId: undefined };
          supabase.from('applications').insert([toDBApplication(splitApp)]).then(({ error: insertError }) => {
            if (insertError) handleSupabaseError(insertError, notify);
          });
          return [splitApp, ...updatedList];
        }
        return updatedList;
      });
      notify("已核准項目，狀態轉為「待付款」", "success");
    }
  };

  const handleMarkAsPaid = async (appId: string) => {
    const app = applications.find(a => a.id === appId);
    if (!app) return;
    showModal({
      title: "確認已收到款項",
      message: `確認申請單 #${appId} 已完成付款？確認後即可進入處理階段。`,
      confirmLabel: "已確認入帳",
      onConfirm: async () => {
        const { error } = await supabase.from('applications').update(toDBApplication({ status: 'Partially Confirmed' })).eq('id', appId);
        if (!handleSupabaseError(error, notify)) {
          setApplications(prev => prev.map(a => a.id === appId ? { ...a, status: 'Partially Confirmed' } : a));
          notify("已標記為已付款", "success");
        }
      }
    });
  };

  const handleShip = async (appId: string) => {
    const app = applications.find(a => a.id === appId);
    if (!app) return;
    
    if (app.type === 'Account') {
      const appCreds = accCredentials[appId] || {};
      const finalItems = app.items.map((item, idx) => {
        const u = appCreds[idx]?.u?.trim() || item.accountUser?.trim() || `std_${(item.studentName || "user").replace(/\s+/g, "").slice(0, 8)}_${Math.floor(100 + Math.random() * 900)}`;
        const p = appCreds[idx]?.p?.trim() || item.accountPass?.trim() || `Robo${Math.floor(1000 + Math.random() * 9000)}!`;
        return { ...item, accountUser: u, accountPass: p };
      });
      executeDistributionForApp(appId, finalItems);
    } else {
      executeDistributionForApp(appId, app.items);
    }
  };

  const handleDeleteApplication = (appId: string) => {
    const app = applications.find(a => a.id === appId);
    if (!app) return;

    const canDelete = isMaster || (!isMain && app.fromBranchId === branch.id && app.status === 'Pending');
    if (!canDelete) return;

    showModal({
      title: "刪除申請紀錄確認",
      message: isMaster ? `您確定要永久移除單號 #${appId} 的申請紀錄嗎？` : `您確定要撤回並刪除此筆待核准的申請紀錄嗎（單號 #${appId}）？`,
      confirmLabel: "確認刪除",
      onConfirm: async () => {
        const { error } = await supabase.from('applications').delete().eq('id', appId);
        if (!handleSupabaseError(error, notify)) {
          setApplications(prev => prev.filter(a => a.id !== appId));
          notify("申請紀錄已刪除", "info");
        }
      }
    });
  };

  const handleRollbackStatus = (app: ApplicationRequest) => {
    if (!isMaster) return;
    
    let prevStatus: ApplicationRequest['status'];
    let message = "";

    if (app.status === 'Pending Payment') {
      prevStatus = 'Pending';
      message = "將狀態從「待付款」回溯至「待核准」。參考單號將被清除。";
    } else if (app.status === 'Partially Confirmed') {
      prevStatus = 'Pending Payment';
      message = "將狀態從「待處理」回溯至「待付款」。";
    } else if (app.status === 'Shipped') {
      prevStatus = 'Partially Confirmed';
      message = "將狀態從「已完成」回溯至「待處理」。\n\n⚠️ 注意：已生成的派發紀錄需手動於派發中心處理。";
    } else {
      return;
    }

    showModal({
      title: "退回上一個階段",
      message: `您確定要將申請單 #${app.id} 執行回溯嗎？\n\n${message}`,
      confirmLabel: "確認回溯",
      onConfirm: async () => {
        const updateData: any = { status: prevStatus };
        if (prevStatus === 'Pending') {
          updateData.referenceId = null; 
        }
        if (app.status === 'Shipped') {
          // 修復：將 shipped_at 改為 shippedAt
          updateData.shippedAt = null;
        }

        const { error } = await supabase.from('applications').update(toDBApplication(updateData)).eq('id', app.id);
        
        if (!handleSupabaseError(error, notify)) {
          setApplications(prev => prev.map(a => a.id === app.id ? { ...a, ...updateData } : a));
          notify(`申請單 #${app.id} 已回溯完成`, "info");
        }
      }
    });
  };

  const filteredApps = useMemo(() => {
    return applications
      .filter(a => {
        if (a.type !== activeSubTab) return false;
        if ((isMaster || isMain) && selectedBranchFilter !== 'All') return a.fromBranchId === selectedBranchFilter;
        return (isMaster || isMain) || a.fromBranchId === branch.id;
      })
      .sort((a, b) => parseDateString(b.createdAt).getTime() - parseDateString(a.createdAt).getTime());
  }, [applications, isMaster, isMain, branch.id, activeSubTab, selectedBranchFilter]);

  const displayApps = useMemo(() => {
    return filteredApps.filter(app => {
      if (activeHistoryStatus === 'ongoing') return ['Pending', 'Pending Payment'].includes(app.status);
      if (activeHistoryStatus === 'pending_shipment') return app.status === 'Partially Confirmed';
      if (activeHistoryStatus === 'completed') return ['Shipped', 'Confirmed', 'Completed'].includes(app.status);
      return false;
    });
  }, [filteredApps, activeHistoryStatus]);

  // 待核准的純電子證書申請（依照當前分校篩選範圍）
  const pendingElectronicCertApps = useMemo(() => {
    if (activeSubTab !== 'Certificate') return [];
    return filteredApps.filter(app => app.status === 'Pending' && isElectronicCertApp(app));
  }, [activeSubTab, filteredApps]);

  // Master 一鍵核准所有電子證書申請
  const handleBatchApproveElectronicCerts = () => {
    if (pendingElectronicCertApps.length === 0) {
      notify("目前沒有待核准的電子證書申請", "info");
      return;
    }

    const count = pendingElectronicCertApps.length;
    const totalStudents = pendingElectronicCertApps.reduce((acc, app) => acc + app.items.length, 0);
    const branchScopeDesc = selectedBranchFilter !== 'All' 
      ? `【${branches.find(b => b.id === selectedBranchFilter)?.name || ''}】` 
      : '全部分校';

    showModal({
      title: "一鍵核准所有電子證書",
      message: `確定要一鍵核准${branchScopeDesc}共 ${count} 筆待處理的電子證書申請（涵蓋 ${totalStudents} 位學員）嗎？\n\n• 電子證書無需輸入單號\n• 核准後狀態將直接轉為「待付款」\n• 分校可立即進行付款確認與對帳`,
      confirmLabel: `確認一鍵核准 (${count} 筆)`,
      onConfirm: async () => {
        setIsBatchApproving(true);
        try {
          const updatedApps: ApplicationRequest[] = [];
          
          for (const app of pendingElectronicCertApps) {
            const confirmedItems = app.items.map(item => ({
              ...item,
              confirmedQty: item.requestedQty
            }));
            const updatedApp: ApplicationRequest = {
              ...app,
              items: confirmedItems,
              status: 'Pending Payment' as const,
              referenceId: refInput[app.id]?.trim() || undefined
            };
            
            const { error } = await supabase.from('applications').update(toDBApplication({
              items: confirmedItems,
              status: 'Pending Payment',
              ...(refInput[app.id]?.trim() ? { referenceId: refInput[app.id]?.trim() } : {})
            })).eq('id', app.id);
            if (error) {
              console.warn(`[Batch Approve Cert] Failed to update app #${app.id}:`, error);
            } else {
              updatedApps.push(updatedApp);
            }
          }

          if (updatedApps.length > 0) {
            setApplications(prev => {
              const updatedMap = new Map(updatedApps.map(a => [a.id, a]));
              return prev.map(a => updatedMap.get(a.id) || a);
            });
          }

          if (updatedApps.length === count) {
            notify(`🎉 已成功一鍵核准全部 ${count} 筆電子證書申請，已轉為「待付款」！`, "success");
          } else if (updatedApps.length > 0) {
            notify(`已成功核准 ${updatedApps.length} 筆電子證書，${count - updatedApps.length} 筆更新失敗，請稍後重試`, "warning");
          } else {
            notify("批次核准失敗，請檢查網絡連線或稍後再試", "error");
          }
        } catch (err: any) {
          notify(`核准過程發生錯誤: ${err?.message || '請稍後重試'}`, "error");
        } finally {
          setIsBatchApproving(false);
        }
      }
    });
  };

  // 待確認收款的申請（依照當前子分頁及分校篩選範圍）
  const pendingPaymentApps = useMemo(() => {
    return filteredApps.filter(app => app.status === 'Pending Payment');
  }, [filteredApps]);

  // Master / Main 一鍵確認所有待付款申請已收款
  const handleBatchMarkAsPaid = () => {
    if (pendingPaymentApps.length === 0) {
      notify("目前沒有待確認收款的申請", "info");
      return;
    }

    const count = pendingPaymentApps.length;
    const totalStudents = pendingPaymentApps.reduce((acc, app) => acc + app.items.length, 0);
    const branchScopeDesc = selectedBranchFilter !== 'All' 
      ? `【${branches.find(b => b.id === selectedBranchFilter)?.name || ''}】` 
      : '全部分校';
    const typeLabel = activeSubTab === 'Certificate' ? '證書' : activeSubTab === 'Account' ? '帳號' : '考試報名';

    showModal({
      title: "一鍵確認已收款",
      message: `確定要一鍵將${branchScopeDesc}共 ${count} 筆「待付款」的${typeLabel}申請（涵蓋 ${totalStudents} 位學員/項目）確認已完成收款嗎？\n\n• 確認收款後，狀態將全數轉為「待發送」\n• 可立即前往「待發送」分頁進行發送憑證或完成登記`,
      confirmLabel: `確認全數已收款 (${count} 筆)`,
      onConfirm: async () => {
        setIsBatchPaying(true);
        try {
          const updatedApps: ApplicationRequest[] = [];
          
          for (const app of pendingPaymentApps) {
            const updatedApp: ApplicationRequest = {
              ...app,
              status: 'Partially Confirmed' as const
            };
            
            const { error } = await supabase.from('applications').update(toDBApplication({ status: 'Partially Confirmed' })).eq('id', app.id);
            if (error) {
              console.warn(`[Batch Mark Paid] Failed to update app #${app.id}:`, error);
            } else {
              updatedApps.push(updatedApp);
            }
          }

          if (updatedApps.length > 0) {
            setApplications(prev => {
              const updatedMap = new Map(updatedApps.map(a => [a.id, a]));
              return prev.map(a => updatedMap.get(a.id) || a);
            });
          }

          if (updatedApps.length === count) {
            notify(`🎉 已成功一鍵確認全部 ${count} 筆申請已收款，狀態已轉為「待發送」！`, "success");
          } else if (updatedApps.length > 0) {
            notify(`已成功確認 ${updatedApps.length} 筆收款，${count - updatedApps.length} 筆更新失敗，請稍後重試`, "warning");
          } else {
            notify("批次確認收款失敗，請檢查網絡連線或稍後再試", "error");
          }
        } catch (err: any) {
          notify(`確認收款過程發生錯誤: ${err?.message || '請稍後重試'}`, "error");
        } finally {
          setIsBatchPaying(false);
        }
      }
    });
  };

  // 待發送的申請（依照當前子分頁及分校篩選範圍，狀態為 Partially Confirmed）
  const pendingShipmentApps = useMemo(() => {
    return filteredApps.filter(app => app.status === 'Partially Confirmed');
  }, [filteredApps]);

  // 全部分類中所有待發送的申請（證書 + 帳戶 + 考試）
  const allPendingShipmentApps = useMemo(() => {
    return applications.filter(a => {
      if (!['Certificate', 'Account', 'Exam'].includes(a.type)) return false;
      if ((isMaster || isMain) && selectedBranchFilter !== 'All') return a.fromBranchId === selectedBranchFilter && a.status === 'Partially Confirmed';
      return ((isMaster || isMain) || a.fromBranchId === branch.id) && a.status === 'Partially Confirmed';
    });
  }, [applications, isMaster, isMain, branch.id, selectedBranchFilter]);

  // 一鍵發送待發送申請至派發中心
  const handleBatchShip = (shipAllCategories = false) => {
    const targetApps = shipAllCategories ? allPendingShipmentApps : pendingShipmentApps;
    if (targetApps.length === 0) {
      notify("目前沒有待發送的申請", "info");
      return;
    }

    const count = targetApps.length;
    const totalStudents = targetApps.reduce((acc, app) => acc + app.items.length, 0);
    const branchScopeDesc = selectedBranchFilter !== 'All' 
      ? `【${branches.find(b => b.id === selectedBranchFilter)?.name || '' }】` 
      : '全部分校';
    const typeLabel = shipAllCategories ? '證書、帳戶與考試' : (activeSubTab === 'Certificate' ? '證書' : activeSubTab === 'Account' ? '帳戶' : '考試登記');

    // 檢查是否有未填寫帳密的帳戶學員
    const hasMissingCreds = targetApps.some(app => 
      app.type === 'Account' && app.items.some((item, idx) => {
        const u = accCredentials[app.id]?.[idx]?.u?.trim() || item.accountUser?.trim();
        const p = accCredentials[app.id]?.[idx]?.p?.trim() || item.accountPass?.trim();
        return !u || !p;
      })
    );

    const credsHint = hasMissingCreds 
      ? '\n\n💡 提示：檢測到部分帳戶學員尚未填寫帳號或密碼，系統將於發送時自動指派預設帳號與安全密碼，確保學員可即時順利啟用！'
      : '';

    showModal({
      title: `一鍵發送全部${typeLabel}`,
      message: `確定要一鍵將${branchScopeDesc}共 ${count} 筆「待發送」的${typeLabel}申請（涵蓋 ${totalStudents} 位學員/項目）全數發送至派發中心嗎？\n\n• 發送後狀態將直接轉為「已發送」\n• 系統將自動為每位學員建立派發紀錄，分校可即時於教材派發頁面檢視${credsHint}`,
      confirmLabel: `確認一鍵發送 (${count} 筆)`,
      onConfirm: async () => {
        setIsBatchShipping(true);
        try {
          const timestamp = getNowTimestamp();
          const updatedApps: ApplicationRequest[] = [];
          const allDistRecordsForDB: any[] = [];
          const tqukCandidates: { studentName: string; enLastName?: string; enFirstName?: string; dob?: string; courseName: string }[] = [];

          for (let appIdx = 0; appIdx < targetApps.length; appIdx++) {
            const app = targetApps[appIdx];
            let itemsToProcess = app.items;

            if (app.type === 'Account') {
              const appCreds = accCredentials[app.id] || {};
              itemsToProcess = app.items.map((item, idx) => {
                const existingU = appCreds[idx]?.u?.trim() || item.accountUser?.trim();
                const existingP = appCreds[idx]?.p?.trim() || item.accountPass?.trim();
                const defaultUser = existingU || `std_${(item.studentName || 'user').replace(/\s+/g, '').slice(0, 8)}_${Math.floor(100 + Math.random() * 900)}`;
                const defaultPass = existingP || `Robo${Math.floor(1000 + Math.random() * 9000)}!`;
                return {
                  ...item,
                  accountUser: defaultUser,
                  accountPass: defaultPass
                };
              });
            }

            const sanitizedItems = itemsToProcess.map(item => ({
              ...item,
              itemId: getSafeItemId(item.itemId, app.type)
            }));

            // 為每位學員建立派發紀錄
            sanitizedItems.forEach((item, itemIdx) => {
              allDistRecordsForDB.push({
                id: `DIST-${Date.now()}-${appIdx}-${itemIdx}-${Math.random().toString(36).substr(2, 4)}`,
                studentName: item.studentName,
                orderId: app.id,
                item_id: item.itemId,
                branch_id: app.fromBranchId,
                qty: item.confirmedQty || item.requestedQty || 1,
                status: 'Pending',
                created_at: timestamp,
                application_id: app.id,
                remarks: app.type === 'Exam' ? `考試課程: ${item.courseName}` : undefined,
                expected_date: (app.type === 'Exam') ? item.metaDate : (item.expectedDate && item.expectedDate !== '' ? item.expectedDate : '未定'),
                account_user: item.accountUser,
                account_pass: item.accountPass
              });

              // TQUK 聯動檢查
              if (app.type === 'Certificate') {
                const info = items.find(i => i.id === item.itemId);
                if (info?.linkedTqukCourse) {
                  tqukCandidates.push({
                    studentName: item.studentName || '',
                    enLastName: item.enLastName || '',
                    enFirstName: item.enFirstName || '',
                    dob: item.dob || '',
                    courseName: info.linkedTqukCourse
                  });
                }
              }
            });

            const updatedApp: ApplicationRequest = {
              ...app,
              status: 'Shipped' as const,
              shippedAt: timestamp,
              items: sanitizedItems
            };

            const { error: appErr } = await supabase.from('applications').update(toDBApplication({
              status: 'Shipped',
              shippedAt: timestamp,
              items: sanitizedItems
            })).eq('id', app.id);

            if (appErr) {
              console.warn(`[Batch Ship] Failed to update app #${app.id}:`, appErr);
            } else {
              updatedApps.push(updatedApp);
            }
          }

          // 批次寫入派發中心紀錄
          if (allDistRecordsForDB.length > 0) {
            const { error: distError } = await supabase.from('distribution_records').insert(allDistRecordsForDB.map(toDBRecord));
            if (distError) {
              console.warn('[Batch Ship] Distribution insert warning:', distError);
            } else {
              const mappedNewDistRecords: DistributionRecord[] = allDistRecordsForDB.map(d => ({
                id: d.id,
                studentName: d.studentName,
                orderId: d.orderId,
                itemId: d.item_id,
                branchId: d.branch_id,
                qty: d.qty,
                status: 'Pending',
                createdAt: d.created_at,
                applicationId: d.application_id,
                remarks: d.remarks,
                expectedDate: d.expected_date,
                accountUser: d.account_user,
                accountPass: d.account_pass
              }));
              setDistributionRecords(prev => [...mappedNewDistRecords, ...prev]);
              window.dispatchEvent(new CustomEvent('distribution-records-updated', { detail: mappedNewDistRecords }));
            }
          }

          if (updatedApps.length > 0) {
            setApplications(prev => {
              const updatedMap = new Map(updatedApps.map(a => [a.id, a]));
              return prev.map(a => updatedMap.get(a.id) || a);
            });
            window.dispatchEvent(new CustomEvent('applications-updated', { detail: updatedApps }));
          }

          if (updatedApps.length === count) {
            notify(`🎉 已成功一鍵發送全部 ${count} 筆${typeLabel}申請至派發中心！`, 'success');
          } else if (updatedApps.length > 0) {
            notify(`已成功發送 ${updatedApps.length} 筆${typeLabel}，${count - updatedApps.length} 筆發送失敗，請稍後重試`, 'warning');
          } else {
            notify('批次發送失敗，請檢查網絡連線或稍後再試', 'error');
          }

          if (tqukCandidates.length > 0 && onTqukPreFill) {
            setTimeout(() => {
              showModal({
                title: 'TQUK 課程聯動提示',
                message: `本次發送的證書中有 ${tqukCandidates.length} 位學員可登記 TQUK 課程（如「${tqukCandidates[0].studentName} - ${tqukCandidates[0].courseName}」等）。需要前往登記嗎？`,
                confirmLabel: '立即前往登記第一位',
                cancelLabel: '稍後手動處理',
                onConfirm: () => {
                  onTqukPreFill(tqukCandidates[0]);
                }
              });
            }, 500);
          }
        } catch (err: any) {
          notify(`一鍵發送過程發生錯誤: ${err?.message || '請稍後重試'}`, 'error');
        } finally {
          setIsBatchShipping(false);
        }
      }
    });
  };

  // 即時計算證書匯出統計數據
  const exportPreviewStats = useMemo(() => {
    if (activeSubTab !== 'Certificate') return { total: 0, physical: 0, nonPhysical: 0, robotic: 0, nonRobotic: 0, matching: 0 };
    const targetApps = exportScope === 'all' ? filteredApps : displayApps;
    let total = 0;
    let physical = 0;
    let nonPhysical = 0;
    let robotic = 0;
    let nonRobotic = 0;
    let matching = 0;

    targetApps.forEach(app => {
      app.items.forEach(item => {
        total++;
        const isPhys = Boolean(item.isPhysical);
        if (isPhys) physical++;
        else nonPhysical++;

        const isRobo = isRoboticEngineeringItem(item);
        if (isRobo) robotic++;
        else nonRobotic++;

        const physPass = (isPhys && exportFilterPhysical) || (!isPhys && exportFilterNonPhysical);
        const roboPass = (isRobo && exportFilterRobotic) || (!isRobo && exportFilterNonRobotic);

        if (physPass && roboPass) {
          matching++;
        }
      });
    });

    return { total, physical, nonPhysical, robotic, nonRobotic, matching };
  }, [activeSubTab, exportScope, filteredApps, displayApps, exportFilterPhysical, exportFilterNonPhysical, exportFilterRobotic, exportFilterNonRobotic, items]);

  // 匯出證書申請為 Excel (.xlsx)
  const executeExportCertExcel = () => {
    const targetApps = exportScope === 'all' ? filteredApps : displayApps;
    if (targetApps.length === 0) {
      notify("目前無符合範圍的申請紀錄可供匯出", "warning");
      return;
    }

    const headers = [
      "申請日期", 
      "單號", 
      "分校", 
      "項目名稱", 
      "學生姓名", 
      "年份", 
      "完成日期", 
      "領取日期", 
      "版本類型", 
      "證書系列/字體", 
      "狀態", 
      "參考單號"
    ];

    const rows: any[][] = [];

    targetApps.forEach(app => {
      const branchName = branches.find(b => b.id === app.fromBranchId)?.name || "未知";
      app.items.forEach(item => {
        const isPhys = Boolean(item.isPhysical);
        if (isPhys && !exportFilterPhysical) return;
        if (!isPhys && !exportFilterNonPhysical) return;

        const isRobo = isRoboticEngineeringItem(item);
        if (isRobo && !exportFilterRobotic) return;
        if (!isRobo && !exportFilterNonRobotic) return;

        const itemName = item.courseName || items.find(i => i.id === item.itemId)?.name || "未知";
        const compDate = parseDateString(item.metaDate || "");
        const expDate = parseDateString(item.expectedDate || "");
        const year = compDate.getTime() !== 0 ? compDate.getFullYear().toString() : "";
        const formattedCompDate = compDate.getTime() !== 0 ? `${compDate.getDate()} ${MONTHS_SHORT[compDate.getMonth()]}` : (item.metaDate || "");
        const formattedExpDate = (expDate.getTime() !== 0) ? `${MONTHS_SHORT[expDate.getMonth()]} ${expDate.getDate()} ${expDate.getFullYear()}` : (item.expectedDate || "未定");

        rows.push([
          formatDateDMY(app.createdAt),
          app.id,
          branchName,
          itemName,
          item.studentName || "",
          year,
          formattedCompDate,
          formattedExpDate,
          isPhys ? "實體版" : "非實體版 (電子版)",
          isRobo ? "Robotic Engineering" : "標準/其他",
          getStatusLabel(app.status, app.type),
          app.referenceId || "---"
        ]);
      });
    });

    if (rows.length === 0) {
      notify("無符合篩選條件的證書項目可供匯出，請調整篩選勾選項目", "warning");
      return;
    }

    const wb = XLSX.utils.book_new();
    const ws = XLSX.utils.aoa_to_sheet([headers, ...rows]);

    // 自動計算欄寬
    const colWidths = headers.map((h, i) => {
      let maxLen = h.length * 2.2;
      rows.forEach(r => {
        const cell = r[i] ? String(r[i]) : "";
        const len = cell.length * 1.4;
        if (len > maxLen) maxLen = len;
      });
      return { wch: Math.min(Math.max(Math.round(maxLen), 12), 40) };
    });
    ws['!cols'] = colWidths;

    XLSX.utils.book_append_sheet(wb, ws, "證書申請名單");

    const statusText = exportScope === 'all' ? '全部' : (activeHistoryStatus === 'ongoing' ? '處理中' : activeHistoryStatus === 'pending_shipment' ? '待發送' : '已發送');
    const fileName = `ICanCode_證書申請清單_${statusText}_${new Date().toISOString().split('T')[0]}.xlsx`;

    XLSX.writeFile(wb, fileName);
    setShowExportModal(false);
    notify(`已成功匯出 ${rows.length} 筆證書明細至 Excel (${fileName})`, "success");
  };

  // 匯出帳戶或考試為 Excel (.xlsx)
  const executeExportNonCertExcel = () => {
    if (displayApps.length === 0) {
      notify("目前無可匯出的申請紀錄", "warning");
      return;
    }

    const isExam = activeSubTab === 'Exam';
    let headers: string[] = [];
    if (isExam) {
      headers = ["申請日期", "單號", "分校", "課程名稱", "學生英文名", "CODING ADVENTURE 帳號", "考試日期", "狀態", "參考單號"];
    } else {
      headers = ["申請日期", "單號", "分校", "項目名稱", "學生姓名", "生效日期", "領取日期", "帳號", "密碼", "狀態", "參考單號"];
    }

    const rows = displayApps.flatMap(app => {
      const branchName = branches.find(b => b.id === app.fromBranchId)?.name || "未知";
      return app.items.map(item => {
        const itemName = item.courseName || items.find(i => i.id === item.itemId)?.name || "未知";
        if (isExam) {
          return [
            formatDateDMY(app.createdAt),
            app.id,
            branchName,
            itemName,
            item.studentName || "",
            item.accountUser || "",
            item.metaDate || "",
            getStatusLabel(app.status, app.type),
            app.referenceId || "---"
          ];
        } else {
          return [
            formatDateDMY(app.createdAt),
            app.id,
            branchName,
            itemName,
            item.studentName || "",
            item.metaDate || "",
            item.expectedDate || "未定",
            item.accountUser || "",
            item.accountPass || "",
            getStatusLabel(app.status, app.type),
            app.referenceId || "---"
          ];
        }
      });
    });

    const wb = XLSX.utils.book_new();
    const ws = XLSX.utils.aoa_to_sheet([headers, ...rows]);
    const colWidths = headers.map((h, i) => {
      let maxLen = h.length * 2.2;
      rows.forEach(r => {
        const cell = r[i] ? String(r[i]) : "";
        const len = cell.length * 1.4;
        if (len > maxLen) maxLen = len;
      });
      return { wch: Math.min(Math.max(Math.round(maxLen), 12), 40) };
    });
    ws['!cols'] = colWidths;

    const sheetName = isExam ? "考試報名清單" : "編程帳戶清單";
    XLSX.utils.book_append_sheet(wb, ws, sheetName);

    const statusText = activeHistoryStatus === 'ongoing' ? '處理中' : activeHistoryStatus === 'pending_shipment' ? '待發送' : '已發送';
    const fileName = `ICanCode_${activeSubTab === 'Account' ? '編程帳戶申請' : '考試報名'}_${statusText}_${new Date().toISOString().split('T')[0]}.xlsx`;

    XLSX.writeFile(wb, fileName);
    notify(`已成功匯出 ${rows.length} 筆資料至 Excel！`, "success");
  };

  const handleExportClick = () => {
    if (activeSubTab === 'Certificate') {
      setShowExportModal(true);
    } else {
      executeExportNonCertExcel();
    }
  };

  return (
    <div className="space-y-6 animate-in fade-in duration-700">
      <div className="flex bg-white dark:bg-dark-card rounded-2xl border-2 dark:border-dark-border shadow-md p-1.5 transition-all">
        <button onClick={() => { if (activeSubTab !== 'Certificate') { setActiveSubTab('Certificate'); setSelectedItemId(''); setRequestBasket([]); } }} className={`flex-1 py-3 font-black text-xs flex items-center justify-center space-x-2 rounded-xl transition-all ${activeSubTab === 'Certificate' ? 'bg-brand-pink text-white shadow-lg' : 'text-gray-400 hover:bg-gray-50'}`}><Award className="w-4 h-4" /><span>證書申請</span></button>
        <button onClick={() => { if (activeSubTab !== 'Account') { setActiveSubTab('Account'); setSelectedItemId(''); setRequestBasket([]); } }} className={`flex-1 py-3 font-black text-xs flex items-center justify-center space-x-2 rounded-xl transition-all ${activeSubTab === 'Account' ? 'bg-brand-blue text-white shadow-lg' : 'text-gray-400 hover:bg-gray-50'}`}><Smartphone className="w-4 h-4" /><span>帳戶申請</span></button>
        <button onClick={() => { if (activeSubTab !== 'Exam') { setActiveSubTab('Exam'); setSelectedItemId(''); setRequestBasket([]); } }} className={`flex-1 py-3 font-black text-xs flex items-center justify-center space-x-2 rounded-xl transition-all ${activeSubTab === 'Exam' ? 'bg-brand-teal text-white shadow-lg' : 'text-gray-400 hover:bg-gray-50'}`}><PenTool className="w-4 h-4" /><span>考試報名</span></button>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-8">
        <div className={`bg-white dark:bg-dark-card p-8 rounded-[2.5rem] border-2 shadow-xl space-y-5 transition-all dark:border-dark-border`}>
          <div className="flex items-center space-x-4 mb-2">
            <div className={`p-3 rounded-2xl text-white shadow-lg transition-colors ${activeSubTab === 'Certificate' ? 'bg-brand-pink' : activeSubTab === 'Account' ? 'bg-brand-blue' : 'bg-brand-teal'}`}><Plus className="w-6 h-6" /></div>
            <div>
              <h2 className="text-lg font-black text-gray-900 dark:text-gray-100">{activeSubTab === 'Exam' ? '新考試報名登記' : `新增${activeSubTab === 'Certificate' ? '證書' : '帳戶'}需求`}</h2>
              <p className="text-[10px] text-gray-400 font-bold uppercase tracking-widest mt-1">提交資料至總校處理中心</p>
            </div>
          </div>
          <div className="space-y-4">
            <CustomSelect label="選擇報考課程/項目 *" options={(activeSubTab === 'Exam' ? examItems : filteredItems).map(i => ({ value: i.id, label: i.name }))} value={selectedItemId} onChange={setSelectedItemId} />
            
            {activeSubTab === 'Exam' ? (
              <>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                   <div className="space-y-1.5">
                     <label className="text-[10px] font-black uppercase text-gray-400 ml-1">學生英文名 *</label>
                     <input type="text" className="w-full px-4 py-3 bg-gray-50 dark:bg-dark-bg border-2 border-gray-100 dark:border-dark-border rounded-xl text-sm font-bold outline-none focus:border-brand-teal transition-colors uppercase" placeholder="CHAN TAI MAN" value={studentEnName} onChange={(e) => setStudentEnName(e.target.value.toUpperCase())} />
                   </div>
                   <div className="space-y-1.5">
                     <label className="text-[10px] font-black uppercase text-gray-400 ml-1">CODING ADVENTURE 帳號 *</label>
                     <input type="text" className="w-full px-4 py-3 bg-gray-50 dark:bg-dark-bg border-2 border-gray-100 dark:border-dark-border rounded-xl text-sm font-bold outline-none focus:border-brand-teal transition-colors" placeholder="Username" value={adventureAccount} onChange={(e) => setAdventureAccount(e.target.value)} />
                   </div>
                   <div className="sm:col-span-2">
                     <CustomDatePicker label="考試日期 *" value={metaDate} onChange={setMetaDate} />
                   </div>
                </div>
              </>
            ) : (
              <>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div className="space-y-1.5">
                    <label className="text-[10px] font-black uppercase text-gray-400 ml-1">學生姓名 *</label>
                    <input type="text" className="w-full px-4 py-3 bg-gray-50 dark:bg-dark-bg border-2 border-gray-100 dark:border-dark-border rounded-xl text-sm font-bold outline-none focus:border-brand-blue transition-colors" placeholder="學生姓名" value={studentName} onChange={(e) => setStudentName(e.target.value)} />
                  </div>
                  <CustomDatePicker label={`${activeSubTab === 'Certificate' ? "完成日期" : "生效日期"} *`} value={metaDate} onChange={setMetaDate} />
                  <div className="sm:col-span-2">
                    <CustomDatePicker label="預計領取日期 *" value={expectedDate} onChange={setExpectedDate} />
                  </div>
                </div>
                {activeSubTab === 'Certificate' && (
                  <div className="flex items-center space-x-3 p-4 bg-brand-pink/5 rounded-2xl border-2 border-brand-pink/20">
                    <input type="checkbox" id="physical-toggle" className="w-5 h-5 accent-brand-pink rounded-md" checked={isPhysical} onChange={(e) => setIsPhysical(e.target.checked)} />
                    <label htmlFor="physical-toggle" className="text-sm font-black text-brand-pink select-none">需要列印「實體版」證書</label>
                  </div>
                )}
              </>
            )}
            <button onClick={addToRequestBasket} className={`w-full py-3.5 text-white rounded-xl font-black text-sm shadow-lg active:scale-95 transition-all hover:brightness-110 ${activeSubTab === 'Certificate' ? 'bg-brand-pink shadow-brand-pink/20' : activeSubTab === 'Account' ? 'bg-brand-blue shadow-brand-blue/20' : 'bg-brand-teal shadow-brand-teal/20'}`}>加入登記清單</button>
          </div>
        </div>
        
        <div className="bg-gray-50/50 dark:bg-dark-bg/20 p-8 rounded-[3rem] border-2 border-dashed border-gray-200 dark:border-dark-border flex flex-col min-h-[350px] shadow-inner">
          <h3 className="text-xs font-black text-gray-900 dark:text-gray-100 mb-6 flex items-center space-x-2.5 uppercase tracking-widest"><Layers className={`w-4 h-4 ${activeSubTab === 'Certificate' ? 'text-brand-pink' : activeSubTab === 'Account' ? 'text-brand-blue' : 'text-brand-teal'}`} /><span>待提交清單 ({requestBasket.length})</span></h3>
          <div className="flex-1 space-y-3 mb-10 overflow-y-auto max-h-[300px] pr-1 custom-scrollbar">
            {requestBasket.map((item, idx) => (
              <div key={`basket-item-${item.studentName}-${item.itemId || item.courseName}-${idx}`} className={`bg-white dark:bg-dark-card p-4 rounded-xl border-2 transition-all group flex items-center justify-between shadow-sm border-gray-100 dark:border-dark-border ${themeBorderHover}`}>
                <div className="flex-1">
                  <p className="font-black text-gray-900 dark:text-gray-100 text-xs">{activeSubTab === 'Exam' ? item.studentName : item.studentName}</p>
                  <p className={`text-[9px] font-black uppercase mt-0.5 ${activeSubTab === 'Certificate' ? 'text-brand-pink' : activeSubTab === 'Account' ? 'text-brand-blue' : 'text-brand-teal'}`}>{item.courseName || items.find(i => i.id === item.itemId)?.name || '已登記'} {item.isPhysical && "(實體版)"}</p>
                </div>
                <div className="flex items-center space-x-2">
                   <button onClick={() => removeFromRequestBasket(idx)} className="text-gray-300 hover:text-red-500 transition-colors p-1"><Trash2 className="w-4 h-4" /></button>
                </div>
              </div>
            ))}
            {requestBasket.length === 0 && <div className="h-full flex flex-col items-center justify-center text-gray-300 dark:text-gray-700 opacity-20"><ClipboardList className="w-16 h-16 mb-2" /><p className="font-black italic text-sm uppercase tracking-widest">目前清單為空</p></div>}
          </div>
          <button onClick={handleSubmitApplication} disabled={requestBasket.length === 0} className="w-full py-4 bg-gray-900 dark:bg-gray-100 dark:text-gray-900 text-white rounded-2xl font-black text-base shadow-xl disabled:opacity-30 hover:bg-brand-teal hover:text-white transition-all flex items-center justify-center space-x-2 active:scale-95 mt-2"><Send className="w-5 h-5" /><span>正式提交申請</span></button>
        </div>
      </div>

      <div className="bg-white dark:bg-dark-card p-8 rounded-[3rem] border-2 dark:border-dark-border shadow-2xl">
        <div className="flex flex-col md:flex-row md:items-center justify-between mb-8 gap-6">
          <h2 className="text-lg font-black text-gray-900 dark:text-gray-100 flex items-center space-x-3 tracking-tight"><CheckCircle className={`w-6 h-6 ${activeSubTab === 'Certificate' ? 'text-brand-pink' : activeSubTab === 'Account' ? 'text-brand-blue' : 'text-brand-teal'}`} /><span>{activeSubTab === 'Exam' ? '考試報名進度' : '進度與發送管理'}</span></h2>
          <div className="flex flex-wrap items-center gap-4">
             {(isMaster || isMain) && <div className="min-w-[200px]"><CustomSelect placeholder="篩選分校" options={[{ value: 'All', label: '所有分校' }, ...branches.map(b => ({ value: b.id, label: b.name }))]} value={selectedBranchFilter} onChange={setSelectedBranchFilter} /></div>}
             <div className="flex items-center bg-gray-100 dark:bg-dark-bg p-1.5 rounded-2xl">
                <button onClick={() => setActiveHistoryStatus('ongoing')} className={`px-5 py-2 rounded-xl text-[10px] font-black uppercase tracking-widest transition-all ${activeHistoryStatus === 'ongoing' ? 'bg-white dark:bg-dark-card text-brand-blue shadow-md' : 'text-gray-400'}`}>處理中</button>
                <button onClick={() => setActiveHistoryStatus('pending_shipment')} className={`px-5 py-2 rounded-xl text-[10px] font-black uppercase tracking-widest transition-all flex items-center gap-1.5 ${activeHistoryStatus === 'pending_shipment' ? 'bg-white dark:bg-dark-card text-brand-yellow shadow-md' : 'text-gray-400'}`}>
  <span>待發送</span>
  {pendingShipmentApps.length > 0 && (
    <span className="px-1.5 py-0.5 rounded-full bg-amber-500 text-white text-[9px] font-black">
      {pendingShipmentApps.length}
    </span>
  )}
</button>
                <button onClick={() => setActiveHistoryStatus('completed')} className={`px-5 py-2 rounded-xl text-[10px] font-black uppercase tracking-widest transition-all ${activeHistoryStatus === 'completed' ? 'bg-white dark:bg-dark-card text-brand-teal shadow-md' : 'text-gray-400'}`}>{activeSubTab === 'Exam' ? '已登記' : '已發送'}</button>
             </div>
             {(isMaster || isMain) && activeSubTab === 'Certificate' && activeHistoryStatus === 'ongoing' && pendingElectronicCertApps.length > 0 && (
               <button 
                 onClick={handleBatchApproveElectronicCerts} 
                 disabled={isBatchApproving}
                 className="h-[48px] px-5 bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-700 hover:to-teal-700 text-white rounded-xl text-xs font-black hover:brightness-110 transition-all flex items-center justify-center shadow-lg shadow-emerald-500/20 active:scale-95 gap-2 disabled:opacity-50"
                 title="一鍵核准所有待處理的純電子證書申請"
               >
                 {isBatchApproving ? (
                   <Loader2 className="w-4 h-4 animate-spin" />
                 ) : (
                   <Sparkles className="w-4 h-4 text-emerald-200 animate-pulse" />
                 )}
                 <span>一鍵核准電子證書 ({pendingElectronicCertApps.length})</span>
               </button>
             )}
             {(isMaster || isMain) && activeHistoryStatus === 'ongoing' && pendingPaymentApps.length > 0 && (
               <button 
                 onClick={handleBatchMarkAsPaid} 
                 disabled={isBatchPaying}
                 className="h-[48px] px-5 bg-gradient-to-r from-brand-pink to-rose-600 hover:from-brand-pink/90 hover:to-rose-700 text-white rounded-xl text-xs font-black hover:brightness-110 transition-all flex items-center justify-center shadow-lg shadow-brand-pink/20 active:scale-95 gap-2 disabled:opacity-50"
                 title="一鍵確認所有待付款的申請已收款"
               >
                 {isBatchPaying ? (
                   <Loader2 className="w-4 h-4 animate-spin" />
                 ) : (
                   <CreditCard className="w-4 h-4 text-white" />
                 )}
                 <span>一鍵確認已收款 ({pendingPaymentApps.length})</span>
               </button>
             )}
             {(isMaster || isMain) && activeHistoryStatus === 'pending_shipment' && pendingShipmentApps.length > 0 && (
               <button 
                 onClick={handleBatchShip} 
                 disabled={isBatchShipping}
                 className="h-[48px] px-5 bg-gradient-to-r from-brand-teal to-emerald-600 hover:from-brand-teal/90 hover:to-emerald-700 text-white rounded-xl text-xs font-black hover:brightness-110 transition-all flex items-center justify-center shadow-lg shadow-brand-teal/20 active:scale-95 gap-2 disabled:opacity-50"
                 title={`一鍵發送所有待發送的${activeSubTab === 'Certificate' ? '證書' : activeSubTab === 'Account' ? '帳戶' : '考試登記'}至派發中心`}
               >
                 {isBatchShipping ? (
                   <Loader2 className="w-4 h-4 animate-spin" />
                 ) : (
                   <Send className="w-4 h-4 text-white" />
                 )}
                 <span>一鍵發送全部 ({pendingShipmentApps.length})</span>
               </button>
             )}
             <button 
               onClick={handleExportClick} 
               className="h-[48px] px-6 bg-gray-900 dark:bg-gray-100 dark:text-gray-900 text-white rounded-xl text-xs font-black hover:bg-emerald-600 hover:text-white dark:hover:bg-emerald-600 dark:hover:text-white transition-all flex items-center justify-center shadow-lg active:scale-95 uppercase tracking-widest gap-2"
               title="匯出 Excel (.xlsx)"
             >
               <FileSpreadsheet className="w-4 h-4 text-emerald-400 dark:text-emerald-600 group-hover:text-white" />
               <span>匯出 Excel</span>
             </button>
          </div>
        </div>

        {(isMaster || isMain) && activeSubTab === 'Certificate' && activeHistoryStatus === 'ongoing' && pendingElectronicCertApps.length > 0 && (
          <div className="mb-6 p-4 rounded-2xl bg-emerald-50 dark:bg-emerald-950/30 border-2 border-emerald-200 dark:border-emerald-800 flex flex-col sm:flex-row sm:items-center justify-between gap-4 shadow-sm animate-in fade-in slide-in-from-top-2">
            <div className="flex items-center space-x-3.5">
              <div className="w-10 h-10 rounded-xl bg-emerald-100 dark:bg-emerald-900/50 flex items-center justify-center text-emerald-600 dark:text-emerald-300 shrink-0">
                <Award className="w-5 h-5" />
              </div>
              <div>
                <p className="text-xs font-black text-emerald-900 dark:text-emerald-200 flex items-center gap-2">
                  <span>待核准純電子證書：</span>
                  <span className="px-2 py-0.5 rounded-full bg-emerald-200 dark:bg-emerald-900 text-emerald-800 dark:text-emerald-200 text-[10px] font-black">{pendingElectronicCertApps.length} 筆</span>
                  <span className="text-[10px] text-emerald-600 dark:text-emerald-400 font-bold">（免單號）</span>
                </p>
                <p className="text-[10px] text-emerald-700/80 dark:text-emerald-400/80 font-bold mt-0.5">
                  Master 可直接一鍵批次通過所有電子證書申請，全數轉為「待付款」，免逐張輸入單號。
                </p>
              </div>
            </div>
            <button
              onClick={handleBatchApproveElectronicCerts}
              disabled={isBatchApproving}
              className="px-5 py-2.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-xs font-black shadow-md shadow-emerald-600/20 active:scale-95 transition-all flex items-center justify-center gap-1.5 self-start sm:self-auto disabled:opacity-50 whitespace-nowrap"
            >
              {isBatchApproving ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Sparkles className="w-3.5 h-3.5" />
              )}
              <span>一鍵核准全部電子證書 ({pendingElectronicCertApps.length} 筆)</span>
            </button>
          </div>
        )}

        {(isMaster || isMain) && activeHistoryStatus === 'ongoing' && pendingPaymentApps.length > 0 && (
          <div className="mb-6 p-4 rounded-2xl bg-rose-50 dark:bg-rose-950/30 border-2 border-rose-200 dark:border-rose-800 flex flex-col sm:flex-row sm:items-center justify-between gap-4 shadow-sm animate-in fade-in slide-in-from-top-2">
            <div className="flex items-center space-x-3.5">
              <div className="w-10 h-10 rounded-xl bg-rose-100 dark:bg-rose-900/50 flex items-center justify-center text-brand-pink shrink-0">
                <CreditCard className="w-5 h-5" />
              </div>
              <div>
                <p className="text-xs font-black text-rose-900 dark:text-rose-200 flex items-center gap-2">
                  <span>待確認收款申請：</span>
                  <span className="px-2 py-0.5 rounded-full bg-rose-200 dark:bg-rose-900 text-rose-800 dark:text-rose-200 text-[10px] font-black">{pendingPaymentApps.length} 筆</span>
                  <span className="text-[10px] text-rose-600 dark:text-rose-400 font-bold">（涵蓋 {pendingPaymentApps.reduce((acc, a) => acc + a.items.length, 0)} 位學員/項目）</span>
                </p>
                <p className="text-[10px] text-rose-700/80 dark:text-rose-400/80 font-bold mt-0.5">
                  Master 可直接一鍵批次標記已收款，全數轉為「待發送」，免逐張點擊確認。
                </p>
              </div>
            </div>
            <button
              onClick={handleBatchMarkAsPaid}
              disabled={isBatchPaying}
              className="px-5 py-2.5 bg-brand-pink hover:bg-rose-600 text-white rounded-xl text-xs font-black shadow-md shadow-brand-pink/20 active:scale-95 transition-all flex items-center justify-center gap-1.5 self-start sm:self-auto disabled:opacity-50 whitespace-nowrap"
            >
              {isBatchPaying ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <CheckCircle className="w-3.5 h-3.5" />
              )}
              <span>一鍵確認已收款 ({pendingPaymentApps.length} 筆)</span>
            </button>
          </div>
        )}

        {activeHistoryStatus === 'pending_shipment' && pendingShipmentApps.length > 0 && (
          <div className="mb-6 p-4 rounded-2xl bg-teal-50 dark:bg-teal-950/30 border-2 border-teal-200 dark:border-teal-800 flex flex-col sm:flex-row sm:items-center justify-between gap-4 shadow-sm animate-in fade-in slide-in-from-top-2">
            <div className="flex items-center space-x-3.5">
              <div className="w-10 h-10 rounded-xl bg-teal-100 dark:bg-teal-900/50 flex items-center justify-center text-brand-teal shrink-0">
                <Send className="w-5 h-5" />
              </div>
              <div>
                <p className="text-xs font-black text-teal-900 dark:text-teal-200 flex items-center gap-2">
                  <span>待發送{activeSubTab === 'Certificate' ? '證書' : activeSubTab === 'Account' ? '帳戶' : '考試登記'}申請：</span>
                  <span className="px-2 py-0.5 rounded-full bg-teal-200 dark:bg-teal-900 text-teal-800 dark:text-teal-200 text-[10px] font-black">{pendingShipmentApps.length} 筆</span>
                  <span className="text-[10px] text-teal-600 dark:text-teal-400 font-bold">（涵蓋 {pendingShipmentApps.reduce((acc, a) => acc + a.items.length, 0)} 位學員/項目）</span>
                </p>
                <p className="text-[10px] text-teal-700/80 dark:text-teal-400/80 font-bold mt-0.5">
                  可直接一鍵批次發送所有待發送申請，全數轉為「已發送」，並自動建立派發中心紀錄。
                </p>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                onClick={() => handleBatchShip(false)}
                disabled={isBatchShipping}
                className="px-5 py-2.5 bg-brand-teal hover:bg-teal-600 text-white rounded-xl text-xs font-black shadow-md shadow-brand-teal/20 active:scale-95 transition-all flex items-center justify-center gap-1.5 self-start sm:self-auto disabled:opacity-50 whitespace-nowrap"
              >
                {isBatchShipping ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Send className="w-3.5 h-3.5 text-white" />
                )}
                <span>一鍵發送全部 ({pendingShipmentApps.length} 筆)</span>
              </button>
              {allPendingShipmentApps.length > pendingShipmentApps.length && (
                <button
                  onClick={() => handleBatchShip(true)}
                  disabled={isBatchShipping}
                  className="px-4 py-2.5 bg-indigo-600 hover:bg-indigo-700 text-white rounded-xl text-xs font-black shadow-md shadow-indigo-600/20 active:scale-95 transition-all flex items-center justify-center gap-1.5 whitespace-nowrap"
                  title="一鍵發送包含證書、帳戶及考試的所有待發送項目"
                >
                  <Sparkles className="w-3.5 h-3.5 text-white" />
                  <span>發送全部分類 ({allPendingShipmentApps.length} 筆)</span>
                </button>
              )}
            </div>
          </div>
        )}

        <div className="space-y-5">
          {displayApps.map(app => (
            <div key={app.id} className="border-2 border-gray-100 dark:border-dark-border rounded-[2.5rem] p-6 hover:bg-gray-50/50 dark:hover:bg-dark-bg/10 hover:border-brand-blue/30 transition-all shadow-sm">
              <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 mb-6 pb-6 border-b-2 dark:border-dark-border">
                <div className="flex flex-wrap items-center gap-3">
                  <span className={`px-3 py-1 rounded-full text-[9px] font-black uppercase tracking-[0.15em] ${getStatusStyle(app.status)}`}>{getStatusLabel(app.status, app.type)}</span>
                  <span className="text-xs font-black text-gray-400 tracking-widest">#{app.id}</span>
                  {app.referenceId && app.referenceId !== '電子證書' ? (
                    <span className="flex items-center gap-1.5 px-2.5 py-1 bg-gray-50 dark:bg-dark-bg border dark:border-dark-border rounded-lg text-[9px] font-black text-brand-blue uppercase tracking-wider animate-in zoom-in">
                      <Hash className="w-2.5 h-2.5" />參考單號: {app.referenceId}
                    </span>
                  ) : isElectronicCertApp(app) ? (
                    <span className="flex items-center gap-1.5 px-2.5 py-1 bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800 rounded-lg text-[9px] font-black text-emerald-600 dark:text-emerald-400 uppercase tracking-wider animate-in zoom-in">
                      <Award className="w-2.5 h-2.5" />電子證書 (免單號)
                    </span>
                  ) : null}
                  <span className="text-sm font-black text-gray-600 dark:text-gray-400 ml-1">{branches.find(b => b.id === app.fromBranchId)?.name}</span>
                </div>
                <div className="flex items-center space-x-3">
                  {isMaster && app.status !== 'Pending' && (
                    <button onClick={() => handleRollbackStatus(app)} className="p-2 text-gray-300 hover:text-brand-yellow transition-all hover:rotate-[-45deg]" title="退回到上一個階段">
                      <RotateCcw className="w-4 h-4" />
                    </button>
                  )}
                  {(isMaster || (!isMain && app.fromBranchId === branch.id && app.status === 'Pending')) && (
                    <button onClick={() => handleDeleteApplication(app.id)} className="p-2 text-gray-300 hover:text-red-500 transition-colors" title="刪除紀錄">
                      <Trash2 className="w-4 h-4" />
                    </button>
                  )}
                  {(isMaster || isMain) && app.status === 'Pending' && (
                    <div className="flex items-center gap-2">
                      {isElectronicCertApp(app) ? (
                        <span className="hidden sm:inline-flex items-center gap-1.5 px-3 py-2 bg-emerald-50 dark:bg-emerald-950/40 text-emerald-600 dark:text-emerald-400 border border-emerald-200 dark:border-emerald-800 rounded-lg text-xs font-black select-none">
                          <Award className="w-3.5 h-3.5 text-emerald-500" />
                          <span>電子證書（免單號）</span>
                        </span>
                      ) : (
                        <input 
                          type="text" 
                          placeholder="參考單號" 
                          className={`px-3 py-2 bg-white dark:bg-dark-bg border-2 rounded-lg text-xs font-black outline-none w-28 shadow-inner transition-colors ${!refInput[app.id]?.trim() ? 'border-brand-pink/30 focus:border-brand-pink' : 'border-gray-100 dark:border-dark-border focus:border-brand-blue'}`} 
                          value={refInput[app.id] || ''} 
                          onChange={(e) => setRefInput({...refInput, [app.id]: e.target.value})} 
                        />
                      )}
                      <button onClick={() => handleProcessConfirmation(app.id)} className={`px-4 py-2 text-white rounded-lg text-xs font-black shadow-md active:scale-95 transition-all ${themeColor === 'brand-pink' ? 'bg-brand-pink' : themeColor === 'brand-blue' ? 'bg-brand-blue' : themeColor === 'brand-teal' ? 'bg-brand-teal' : ''} hover:brightness-110`}>核准需求</button>
                    </div>
                  )}
                  {(isMaster || isMain) && app.status === 'Pending Payment' && (
                    <button onClick={() => handleMarkAsPaid(app.id)} className="px-5 py-2 bg-brand-pink text-white rounded-lg text-xs font-black shadow-md flex items-center space-x-2 hover:brightness-110 transition-all active:scale-95"><CreditCard className="w-3.5 h-3.5" /><span>確認已收款</span></button>
                  )}
                  {(canManageShipment || app.fromBranchId === branch.id) && app.status === 'Partially Confirmed' && (
                    <button onClick={() => handleShip(app.id)} className="px-5 py-2 bg-brand-teal text-white rounded-lg text-xs font-black shadow-md flex items-center space-x-2 hover:brightness-110 transition-all flex items-center justify-center min-w-[120px]"><Send className="w-3.5 h-3.5 mr-2" /><span>{app.type === 'Exam' ? '確認完成登記' : '發送憑證/帳戶'}</span></button>
                  )}
                  {!isMain && app.type === 'Exam' && app.status === 'Shipped' && (
                    distributionRecords.some(d => d.application_id === app.id) ? (
                      <span className="flex items-center gap-1.5 px-4 py-2 bg-brand-teal/10 border border-brand-teal/20 text-brand-teal rounded-xl text-[10px] font-black uppercase animate-in zoom-in">
                        <CheckCircle className="w-3.5 h-3.5" />
                        已發送至派發
                      </span>
                    ) : (
                      <button onClick={() => handleSendExamToDistribution(app.id)} className="px-5 py-2 bg-brand-teal text-white rounded-lg text-xs font-black shadow-md flex items-center space-x-2 hover:brightness-110 transition-all active:scale-95">
                        <Send className="w-3.5 h-3.5" />
                        <span>送到派發中心</span>
                      </button>
                    )
                  )}
                </div>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-3">
                {app.items.map((item, idx) => {
                  const isPending = isMain && app.status === 'Pending';
                  const isInputtingCreds = (canManageShipment || app.fromBranchId === branch.id) && app.status === 'Partially Confirmed' && app.type === 'Account';
                  const isVisibleCreds = ['Shipped', 'Confirmed', 'Completed'].includes(app.status);
                  const isSelected = isPending ? (confirmQty[app.id]?.[idx] !== 0) : true;
                  const itemKey = `${app.id}-${idx}`;
                  
                  return (
                    <div key={itemKey} onClick={() => isPending && toggleItemSelection(app.id, idx, item.requestedQty)} className={`p-4 rounded-xl border-2 flex flex-col justify-between transition-all duration-300 relative overflow-hidden group hover:border-${themeColor}/40 ${isSelected ? `bg-white dark:bg-dark-card border-gray-50 dark:border-dark-border shadow-sm` : 'bg-gray-50 opacity-50 grayscale border-transparent'}`}>
                      <div className="flex flex-col flex-1 mt-1">
                        <div className="flex items-center justify-between mb-1">
                          <p className="font-black text-gray-900 dark:text-gray-100 text-xs leading-tight">{item.studentName}</p>
                          <div className="flex items-center space-x-1">
                            {(app.type === 'Account' || app.type === 'Exam') && (isInputtingCreds || isVisibleCreds) && (
                               <button onClick={(e) => { e.stopPropagation(); setShowPasswords(prev => ({...prev, [itemKey]: !prev[itemKey]})); }} className="p-1 hover:bg-brand-blue/10 rounded text-gray-300 hover:text-brand-blue transition-colors">{showPasswords[itemKey] ? <EyeOff className="w-3 h-3" /> : <Eye className="w-3 h-3" />}</button>
                            )}
                          </div>
                        </div>
                        <p className={`text-[9px] font-black uppercase mb-3 ${isSelected ? `text-${themeColor}` : 'text-gray-400'}`}>{item.courseName || items.find(i => i.id === item.itemId)?.name || '已登記'} {app.type === 'Certificate' ? (item.isPhysical ? "(實體版)" : "(電子版)") : (item.isPhysical && "(實體版)")}</p>
                        {(app.type === 'Account' || app.type === 'Exam') && (
                          <div className="mb-3 p-2.5 bg-gray-50 dark:bg-dark-bg/50 rounded-lg border dark:border-dark-border space-y-1.5 transition-colors">
                             <div className="flex items-center space-x-2"><UserIcon className="w-3 h-3 text-brand-blue" />{isInputtingCreds ? (<input type="text" placeholder={item.accountUser || "帳號"} className="bg-transparent border-b border-gray-200 outline-none text-[10px] font-black w-full" value={accCredentials[app.id]?.[idx]?.u || ''} onClick={(e) => e.stopPropagation()} onChange={(e) => setAccCredentials(prev => ({ ...prev, [app.id]: { ...(prev[app.id] || {}), [idx]: { ...(prev[app.id]?.[idx] || {p:''}), u: e.target.value } } }))} />) : (<span className="text-[10px] font-black dark:text-gray-300 truncate">{item.accountUser || '未提供'}</span>)}</div>
                             {(app.type === 'Account' || (app.type === 'Exam' && item.accountPass)) && (<div className="flex items-center space-x-2"><Lock className="w-3 h-3 text-brand-teal" />{isInputtingCreds ? (<input type={showPasswords[itemKey] ? "text" : "password"} placeholder={item.accountPass ? "已儲存密碼" : "密碼"} className="bg-transparent border-b border-gray-200 outline-none text-[10px] font-black w-full" value={accCredentials[app.id]?.[idx]?.p || ''} onClick={(e) => e.stopPropagation()} onChange={(e) => setAccCredentials(prev => ({ ...prev, [app.id]: { ...(prev[app.id] || {}), [idx]: { ...(prev[app.id]?.[idx] || {u:''}), p: e.target.value } } }))} />) : (<span className="text-[10px] font-black dark:text-gray-300">{showPasswords[itemKey] ? (item.accountPass || 'N/A') : '••••••••'}</span>)}</div>)}
                          </div>
                        )}
                        <div className="space-y-0.5 pt-2 border-t dark:border-dark-border/50">
                          <div className="flex items-center text-[8px] font-black text-brand-teal uppercase"><CheckCircle className="w-2.5 h-2.5 mr-1.5" /><span>{app.type === 'Certificate' ? '完成' : app.type === 'Account' ? '生效' : '考試'}: {item.metaDate}</span></div>
                          {app.type !== 'Exam' && (<div className="flex items-center text-[8px] font-black text-gray-400 uppercase"><Calendar className="w-2.5 h-2.5 mr-1.5" /><span>領取: {item.expectedDate || '未定'}</span></div>)}
                          <div className="flex items-center text-[8px] font-black text-gray-400 uppercase"><Clock className="w-2.5 h-2.5 mr-1.5" /><span>提交: {formatDateDMY(app.createdAt)}</span></div>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          ))}
          {displayApps.length === 0 && <div className="py-24 text-center border-2 border-dashed border-gray-100 dark:border-dark-border rounded-[3rem] flex flex-col items-center justify-center text-gray-300"><ClipboardList className="w-12 h-12 mb-3 opacity-20" /><p className="italic font-black text-sm uppercase tracking-widest">目前該分類下暫無紀錄</p></div>}
        </div>
      </div>

      {/* 證書 Excel 匯出篩選彈窗 */}
      {showExportModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm animate-in fade-in duration-200">
          <div className="bg-white dark:bg-dark-card border-2 border-gray-100 dark:border-dark-border rounded-[2.5rem] p-7 md:p-8 max-w-xl w-full shadow-2xl relative space-y-6 animate-in zoom-in-95 duration-200">
            {/* Header */}
            <div className="flex items-start justify-between pb-4 border-b dark:border-dark-border">
              <div className="flex items-center space-x-3.5">
                <div className="p-3 bg-emerald-500/10 dark:bg-emerald-500/20 text-emerald-600 dark:text-emerald-400 rounded-2xl border border-emerald-500/20 shadow-sm">
                  <FileSpreadsheet className="w-6 h-6" />
                </div>
                <div>
                  <h3 className="text-lg font-black text-gray-900 dark:text-gray-100 tracking-tight">匯出 Excel 證書清單</h3>
                  <p className="text-xs text-gray-500 dark:text-gray-400 font-bold mt-0.5">自訂勾選篩選「實體版 / 非實體版」與「Robotic Engineering 系列」</p>
                </div>
              </div>
              <button 
                onClick={() => setShowExportModal(false)}
                className="p-2 text-gray-400 hover:text-gray-600 dark:hover:text-gray-200 hover:bg-gray-100 dark:hover:bg-dark-bg rounded-xl transition-all"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* 篩選群組 1：實體類型 */}
            <div className="space-y-2.5">
              <label className="text-[11px] font-black uppercase tracking-wider text-gray-400 flex items-center gap-1.5">
                <SlidersHorizontal className="w-3.5 h-3.5 text-brand-pink" />
                <span>1. 實體版本篩選</span>
              </label>
              <div className="grid grid-cols-2 gap-3">
                <div 
                  onClick={() => setExportFilterPhysical(!exportFilterPhysical)}
                  className={`p-3.5 rounded-2xl border-2 cursor-pointer transition-all flex items-center justify-between select-none ${
                    exportFilterPhysical 
                      ? 'border-brand-pink bg-brand-pink/5 text-gray-900 dark:text-white shadow-sm' 
                      : 'border-gray-200 dark:border-dark-border bg-gray-50/50 dark:bg-dark-bg/30 text-gray-400 opacity-60'
                  }`}
                >
                  <div className="flex items-center space-x-2.5">
                    {exportFilterPhysical ? <CheckSquare className="w-5 h-5 text-brand-pink shrink-0" /> : <Square className="w-5 h-5 text-gray-300 dark:text-gray-600 shrink-0" />}
                    <div>
                      <p className="text-xs font-black">實體版</p>
                      <p className="text-[10px] text-gray-400 font-bold">紙本實體證書</p>
                    </div>
                  </div>
                  <span className="text-[10px] font-black px-2 py-0.5 rounded-lg bg-brand-pink/10 text-brand-pink">
                    {exportPreviewStats.physical} 筆
                  </span>
                </div>

                <div 
                  onClick={() => setExportFilterNonPhysical(!exportFilterNonPhysical)}
                  className={`p-3.5 rounded-2xl border-2 cursor-pointer transition-all flex items-center justify-between select-none ${
                    exportFilterNonPhysical 
                      ? 'border-brand-blue bg-brand-blue/5 text-gray-900 dark:text-white shadow-sm' 
                      : 'border-gray-200 dark:border-dark-border bg-gray-50/50 dark:bg-dark-bg/30 text-gray-400 opacity-60'
                  }`}
                >
                  <div className="flex items-center space-x-2.5">
                    {exportFilterNonPhysical ? <CheckSquare className="w-5 h-5 text-brand-blue shrink-0" /> : <Square className="w-5 h-5 text-gray-300 dark:text-gray-600 shrink-0" />}
                    <div>
                      <p className="text-xs font-black">非實體版</p>
                      <p className="text-[10px] text-gray-400 font-bold">電子版 / 軟體版</p>
                    </div>
                  </div>
                  <span className="text-[10px] font-black px-2 py-0.5 rounded-lg bg-brand-blue/10 text-brand-blue">
                    {exportPreviewStats.nonPhysical} 筆
                  </span>
                </div>
              </div>
            </div>

            {/* 篩選群組 2：Robotic 系列 vs 非 Robotic */}
            <div className="space-y-2.5">
              <label className="text-[11px] font-black uppercase tracking-wider text-gray-400 flex items-center gap-1.5">
                <SlidersHorizontal className="w-3.5 h-3.5 text-brand-teal" />
                <span>2. 課程系列與字體篩選</span>
              </label>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div 
                  onClick={() => setExportFilterRobotic(!exportFilterRobotic)}
                  className={`p-3.5 rounded-2xl border-2 cursor-pointer transition-all flex items-center justify-between select-none ${
                    exportFilterRobotic 
                      ? 'border-brand-teal bg-brand-teal/5 text-gray-900 dark:text-white shadow-sm' 
                      : 'border-gray-200 dark:border-dark-border bg-gray-50/50 dark:bg-dark-bg/30 text-gray-400 opacity-60'
                  }`}
                >
                  <div className="flex items-center space-x-2.5">
                    {exportFilterRobotic ? <CheckSquare className="w-5 h-5 text-brand-teal shrink-0" /> : <Square className="w-5 h-5 text-gray-300 dark:text-gray-600 shrink-0" />}
                    <div>
                      <p className="text-xs font-black">Robotic Engineering 系列</p>
                      <p className="text-[10px] text-gray-400 font-bold">字體為 Robotic Engineering</p>
                    </div>
                  </div>
                  <span className="text-[10px] font-black px-2 py-0.5 rounded-lg bg-brand-teal/10 text-brand-teal shrink-0">
                    {exportPreviewStats.robotic} 筆
                  </span>
                </div>

                <div 
                  onClick={() => setExportFilterNonRobotic(!exportFilterNonRobotic)}
                  className={`p-3.5 rounded-2xl border-2 cursor-pointer transition-all flex items-center justify-between select-none ${
                    exportFilterNonRobotic 
                      ? 'border-indigo-500 bg-indigo-500/5 text-gray-900 dark:text-white shadow-sm' 
                      : 'border-gray-200 dark:border-dark-border bg-gray-50/50 dark:bg-dark-bg/30 text-gray-400 opacity-60'
                  }`}
                >
                  <div className="flex items-center space-x-2.5">
                    {exportFilterNonRobotic ? <CheckSquare className="w-5 h-5 text-indigo-500 shrink-0" /> : <Square className="w-5 h-5 text-gray-300 dark:text-gray-600 shrink-0" />}
                    <div>
                      <p className="text-xs font-black">非 Robotic Engineering</p>
                      <p className="text-[10px] text-gray-400 font-bold">一般標準編程 / AI 系列</p>
                    </div>
                  </div>
                  <span className="text-[10px] font-black px-2 py-0.5 rounded-lg bg-indigo-500/10 text-indigo-500 shrink-0">
                    {exportPreviewStats.nonRobotic} 筆
                  </span>
                </div>
              </div>
            </div>

            {/* 快捷按鈕 */}
            <div className="space-y-2">
              <span className="text-[10px] font-black uppercase tracking-wider text-gray-400 block">快捷選項：</span>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setExportFilterPhysical(true);
                    setExportFilterNonPhysical(true);
                    setExportFilterRobotic(true);
                    setExportFilterNonRobotic(true);
                  }}
                  className="px-3 py-1.5 bg-gray-100 dark:bg-dark-bg hover:bg-gray-200 text-gray-700 dark:text-gray-300 rounded-xl text-[11px] font-black transition-all"
                >
                  全選
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setExportFilterPhysical(true);
                    setExportFilterNonPhysical(false);
                  }}
                  className="px-3 py-1.5 bg-gray-100 dark:bg-dark-bg hover:bg-brand-pink/10 text-gray-700 dark:text-gray-300 hover:text-brand-pink rounded-xl text-[11px] font-black transition-all"
                >
                  僅實體版
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setExportFilterPhysical(false);
                    setExportFilterNonPhysical(true);
                  }}
                  className="px-3 py-1.5 bg-gray-100 dark:bg-dark-bg hover:bg-brand-blue/10 text-gray-700 dark:text-gray-300 hover:text-brand-blue rounded-xl text-[11px] font-black transition-all"
                >
                  僅非實體版
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setExportFilterRobotic(true);
                    setExportFilterNonRobotic(false);
                  }}
                  className="px-3 py-1.5 bg-gray-100 dark:bg-dark-bg hover:bg-brand-teal/10 text-gray-700 dark:text-gray-300 hover:text-brand-teal rounded-xl text-[11px] font-black transition-all"
                >
                  僅 Robotic 系列
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setExportFilterRobotic(false);
                    setExportFilterNonRobotic(true);
                  }}
                  className="px-3 py-1.5 bg-gray-100 dark:bg-dark-bg hover:bg-indigo-500/10 text-gray-700 dark:text-gray-300 hover:text-indigo-500 rounded-xl text-[11px] font-black transition-all"
                >
                  僅非 Robotic 系列
                </button>
              </div>
            </div>

            {/* 匯出範圍選擇 */}
            <div className="p-3.5 bg-gray-50 dark:bg-dark-bg/50 rounded-2xl border dark:border-dark-border flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <p className="text-xs font-black text-gray-800 dark:text-gray-200">匯出範圍</p>
                <p className="text-[10px] text-gray-400 font-bold">選擇匯出當前分頁或全部歷史狀態</p>
              </div>
              <div className="flex items-center bg-gray-200 dark:bg-dark-bg p-1 rounded-xl">
                <button
                  type="button"
                  onClick={() => setExportScope('current')}
                  className={`px-3 py-1.5 rounded-lg text-[10px] font-black transition-all ${
                    exportScope === 'current' ? 'bg-white dark:bg-dark-card text-brand-blue shadow-sm' : 'text-gray-500'
                  }`}
                >
                  當前分頁 ({activeHistoryStatus === 'ongoing' ? '處理中' : activeHistoryStatus === 'pending_shipment' ? '待發送' : '已發送'})
                </button>
                <button
                  type="button"
                  onClick={() => setExportScope('all')}
                  className={`px-3 py-1.5 rounded-lg text-[10px] font-black transition-all ${
                    exportScope === 'all' ? 'bg-white dark:bg-dark-card text-brand-blue shadow-sm' : 'text-gray-500'
                  }`}
                >
                  全部狀態
                </button>
              </div>
            </div>

            {/* 即時符合筆數預覽 */}
            <div className={`p-4 rounded-2xl border-2 flex items-center justify-between transition-all ${
              exportPreviewStats.matching > 0 
                ? 'bg-emerald-50/70 dark:bg-emerald-950/20 border-emerald-200 dark:border-emerald-800/40 text-emerald-800 dark:text-emerald-200' 
                : 'bg-amber-50 dark:bg-amber-950/20 border-amber-200 dark:border-amber-800/40 text-amber-800 dark:text-amber-200'
            }`}>
              <div className="flex items-center space-x-2.5">
                <Sparkles className="w-5 h-5 text-emerald-500 shrink-0" />
                <div>
                  <p className="text-xs font-black">
                    預計匯出: <span className="text-base font-black text-emerald-600 dark:text-emerald-400">{exportPreviewStats.matching}</span> 筆證書項目
                  </p>
                  <p className="text-[10px] opacity-75 font-bold">
                    {exportPreviewStats.matching > 0 
                      ? '點擊下方按鈕即可生成 .xlsx 格式 Excel 試算表' 
                      : '目前勾選條件無符合項目，請至少保留一項有效勾選'}
                  </p>
                </div>
              </div>
            </div>

            {/* Modal Actions */}
            <div className="flex items-center space-x-3 pt-2">
              <button
                type="button"
                onClick={() => setShowExportModal(false)}
                className="flex-1 py-3.5 border-2 border-gray-200 dark:border-dark-border text-gray-600 dark:text-gray-400 rounded-2xl font-black text-xs hover:bg-gray-50 dark:hover:bg-dark-bg transition-all uppercase tracking-wider"
              >
                取消
              </button>
              <button
                type="button"
                onClick={executeExportCertExcel}
                disabled={exportPreviewStats.matching === 0}
                className="flex-2 py-3.5 bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 text-white rounded-2xl font-black text-xs shadow-xl hover:shadow-emerald-600/30 transition-all flex items-center justify-center space-x-2 active:scale-95 uppercase tracking-wider"
              >
                <Download className="w-4 h-4" />
                <span>確認匯出 Excel (.xlsx)</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default AccountApps;
