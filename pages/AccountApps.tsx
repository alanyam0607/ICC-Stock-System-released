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
  FileText
} from 'lucide-react';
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

  const examItems = useMemo(() => items.filter(i => i.category === 'Exam'), [items]);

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
        confirmedQty: 1,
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
          showModal({
            title: "⚠️ 雲端遞交失敗",
            message: "系統無法將資料送達總校雲端資料庫（可能伺服器暫時閒置或網路中斷）。\n\n系統已完整保留您輸入的申請清單，絕不會只存於本機偽造成功。\n\n請檢查連線後，直接再次點擊「確認遞交」重試！",
            confirmLabel: "明白並保留清單"
          });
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
    const currentRefId = refInput[appId]?.trim();
    if (!currentRefId) { notify("處理申請必須輸入「參考單號」", "error"); return; }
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
    const updatedApp = { ...app, items: confirmedItems, status: 'Pending Payment' as const, referenceId: currentRefId };
    const { error } = await supabase.from('applications').update(toDBApplication(updatedApp)).eq('id', appId);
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
      const isMissing = app.items.some((_, idx) => !appCreds[idx]?.u?.trim() || !appCreds[idx]?.p?.trim());
      if (isMissing) { notify("請完整輸入所有學員的帳號與密碼", "error"); return; }
      const finalItems = app.items.map((item, idx) => ({ ...item, accountUser: appCreds[idx].u.trim(), accountPass: appCreds[idx].p.trim() }));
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

  const handleExportCSV = () => {
    if (displayApps.length === 0) return;
    const isCert = activeSubTab === 'Certificate';
    const isExam = activeSubTab === 'Exam';
    let headers: string[] = [];
    if (isCert) headers = ["申請日期", "單號", "分校", "項目名稱", "學生姓名", "年份", "完成日期", "領取日期", "實體版", "狀態", "參考單號"];
    else if (isExam) headers = ["申請日期", "單號", "分校", "課程名稱", "學生英文名", "CODING ADVENTURE 帳號", "考試日期", "狀態", "參考單號"];
    else headers = ["申請日期", "單號", "分校", "項目名稱", "學生姓名", "生效日期", "領取日期", "帳號", "密碼", "狀態", "參考單號"];
    const rows = displayApps.flatMap(app => {
      const branchName = branches.find(b => b.id === app.fromBranchId)?.name || "未知";
      return app.items.map(item => {
        const itemName = item.courseName || items.find(i => i.id === item.itemId)?.name || "未知";
        let rowData: any[] = [formatDateDMY(app.createdAt), app.id, branchName, itemName, item.studentName];
        if (isCert) {
          const compDate = parseDateString(item.metaDate || "");
          const expDate = parseDateString(item.expectedDate || "");
          const year = compDate.getTime() !== 0 ? compDate.getFullYear().toString() : "";
          const formattedCompDate = compDate.getTime() !== 0 ? `${compDate.getDate()} ${MONTHS_SHORT[compDate.getMonth()]}` : "";
          const formattedExpDate = (expDate.getTime() !== 0) ? `${MONTHS_SHORT[expDate.getMonth()]} ${expDate.getDate()} ${expDate.getFullYear()}` : (item.expectedDate === "未定" ? "未定" : "");
          rowData.push(year, formattedCompDate, formattedExpDate, item.isPhysical ? "是" : "否");
        } else if (isExam) {
          rowData.push(item.accountUser || "", item.metaDate || "", getStatusLabel(app.status, app.type));
        } else {
          rowData.push(item.metaDate || "", item.expectedDate || "未定", item.accountUser || "", item.accountPass || "");
        }
        if (!isExam) rowData.push(getStatusLabel(app.status, app.type));
        rowData.push(app.referenceId || "");
        return rowData.map(val => `"${val}"`).join(",");
      });
    });
    const blob = new Blob(["\uFEFF" + [headers.join(","), ...rows].join("\n")], { type: 'text/csv;charset=utf-8;' });
    const link = document.createElement("a");
    link.href = URL.createObjectURL(blob);
    link.download = `ICanCode_${activeSubTab}_${new Date().getTime()}.csv`;
    link.click();
    notify("CSV 匯出成功", "success");
  };

  const filteredApps = useMemo(() => {
    return applications
      .filter(a => {
        if (a.type !== activeSubTab) return false;
        if (isMain && selectedBranchFilter !== 'All') return a.fromBranchId === selectedBranchFilter;
        return isMain || a.fromBranchId === branch.id;
      })
      .sort((a, b) => parseDateString(b.createdAt).getTime() - parseDateString(a.createdAt).getTime());
  }, [applications, isMain, branch.id, activeSubTab, selectedBranchFilter]);

  const displayApps = useMemo(() => {
    return filteredApps.filter(app => {
      if (activeHistoryStatus === 'ongoing') return ['Pending', 'Pending Payment'].includes(app.status);
      if (activeHistoryStatus === 'pending_shipment') return app.status === 'Partially Confirmed';
      if (activeHistoryStatus === 'completed') return ['Shipped', 'Confirmed', 'Completed'].includes(app.status);
      return false;
    });
  }, [filteredApps, activeHistoryStatus]);

  return (
    <div className="space-y-6 animate-in fade-in duration-700">
      <div className="flex bg-white dark:bg-dark-card rounded-2xl border-2 dark:border-dark-border shadow-md p-1.5 transition-all">
        <button onClick={() => { setActiveSubTab('Certificate'); setSelectedItemId(''); }} className={`flex-1 py-3 font-black text-xs flex items-center justify-center space-x-2 rounded-xl transition-all ${activeSubTab === 'Certificate' ? 'bg-brand-pink text-white shadow-lg' : 'text-gray-400 hover:bg-gray-50'}`}><Award className="w-4 h-4" /><span>證書申請</span></button>
        <button onClick={() => { setActiveSubTab('Account'); setSelectedItemId(''); }} className={`flex-1 py-3 font-black text-xs flex items-center justify-center space-x-2 rounded-xl transition-all ${activeSubTab === 'Account' ? 'bg-brand-blue text-white shadow-lg' : 'text-gray-400 hover:bg-gray-50'}`}><Smartphone className="w-4 h-4" /><span>帳戶申請</span></button>
        <button onClick={() => { setActiveSubTab('Exam'); setSelectedItemId(''); }} className={`flex-1 py-3 font-black text-xs flex items-center justify-center space-x-2 rounded-xl transition-all ${activeSubTab === 'Exam' ? 'bg-brand-teal text-white shadow-lg' : 'text-gray-400 hover:bg-gray-50'}`}><PenTool className="w-4 h-4" /><span>考試報名</span></button>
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
              <div key={idx} className={`bg-white dark:bg-dark-card p-4 rounded-xl border-2 transition-all group flex items-center justify-between shadow-sm border-gray-100 dark:border-dark-border ${themeBorderHover}`}>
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
             {isMain && <div className="min-w-[200px]"><CustomSelect placeholder="篩選分校" options={[{ value: 'All', label: '所有分校' }, ...branches.map(b => ({ value: b.id, label: b.name }))]} value={selectedBranchFilter} onChange={setSelectedBranchFilter} /></div>}
             <div className="flex items-center bg-gray-100 dark:bg-dark-bg p-1.5 rounded-2xl">
                <button onClick={() => setActiveHistoryStatus('ongoing')} className={`px-5 py-2 rounded-xl text-[10px] font-black uppercase tracking-widest transition-all ${activeHistoryStatus === 'ongoing' ? 'bg-white dark:bg-dark-card text-brand-blue shadow-md' : 'text-gray-400'}`}>處理中</button>
                <button onClick={() => setActiveHistoryStatus('pending_shipment')} className={`px-5 py-2 rounded-xl text-[10px] font-black uppercase tracking-widest transition-all ${activeHistoryStatus === 'pending_shipment' ? 'bg-white dark:bg-dark-card text-brand-yellow shadow-md' : 'text-gray-400'}`}>{activeSubTab === 'Exam' ? '待發送' : '待發送'}</button>
                <button onClick={() => setActiveHistoryStatus('completed')} className={`px-5 py-2 rounded-xl text-[10px] font-black uppercase tracking-widest transition-all ${activeHistoryStatus === 'completed' ? 'bg-white dark:bg-dark-card text-brand-teal shadow-md' : 'text-gray-400'}`}>{activeSubTab === 'Exam' ? '已登記' : '已發送'}</button>
             </div>
             <button onClick={handleExportCSV} className="h-[48px] px-6 bg-gray-900 dark:bg-gray-100 dark:text-gray-900 text-white rounded-xl text-xs font-black hover:bg-brand-teal hover:text-white transition-all flex items-center justify-center shadow-lg active:scale-95 uppercase tracking-widest"><Download className="w-4 h-4 mr-2" /><span>匯出</span></button>
          </div>
        </div>

        <div className="space-y-5">
          {displayApps.map(app => (
            <div key={app.id} className="border-2 border-gray-100 dark:border-dark-border rounded-[2.5rem] p-6 hover:bg-gray-50/50 dark:hover:bg-dark-bg/10 hover:border-brand-blue/30 transition-all shadow-sm">
              <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 mb-6 pb-6 border-b-2 dark:border-dark-border">
                <div className="flex flex-wrap items-center gap-3"><span className={`px-3 py-1 rounded-full text-[9px] font-black uppercase tracking-[0.15em] ${getStatusStyle(app.status)}`}>{getStatusLabel(app.status, app.type)}</span><span className="text-xs font-black text-gray-400 tracking-widest">#{app.id}</span>{app.referenceId && (<span className="flex items-center gap-1.5 px-2.5 py-1 bg-gray-50 dark:bg-dark-bg border dark:border-dark-border rounded-lg text-[9px] font-black text-brand-blue uppercase tracking-wider animate-in zoom-in"><Hash className="w-2.5 h-2.5" />參考單號: {app.referenceId}</span>)}<span className="text-sm font-black text-gray-600 dark:text-gray-400 ml-1">{branches.find(b => b.id === app.fromBranchId)?.name}</span></div>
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
                  {isMain && app.status === 'Pending' && (
                    <div className="flex items-center gap-2">
                      <input type="text" placeholder="參考單號" className={`px-3 py-2 bg-white dark:bg-dark-bg border-2 rounded-lg text-xs font-black outline-none w-28 shadow-inner transition-colors ${!refInput[app.id]?.trim() ? 'border-brand-pink/30 focus:border-brand-pink' : 'border-gray-100 dark:border-dark-border focus:border-brand-blue'}`} value={refInput[app.id] || ''} onChange={(e) => setRefInput({...refInput, [app.id]: e.target.value})} />
                      <button onClick={() => handleProcessConfirmation(app.id)} className={`px-4 py-2 text-white rounded-lg text-xs font-black shadow-md active:scale-95 transition-all ${themeColor === 'brand-pink' ? 'bg-brand-pink' : themeColor === 'brand-blue' ? 'bg-brand-blue' : themeColor === 'brand-teal' ? 'bg-brand-teal' : ''} hover:brightness-110`}>核准需求</button>
                    </div>
                  )}
                  {isMain && app.status === 'Pending Payment' && (
                    <button onClick={() => handleMarkAsPaid(app.id)} className="px-5 py-2 bg-brand-pink text-white rounded-lg text-xs font-black shadow-md flex items-center space-x-2 hover:brightness-110 transition-all active:scale-95"><CreditCard className="w-3.5 h-3.5" /><span>確認已收款</span></button>
                  )}
                  {isMain && app.status === 'Partially Confirmed' && (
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
                  const isInputtingCreds = isMain && app.status === 'Partially Confirmed' && app.type === 'Account';
                  const isVisibleCreds = ['Shipped', 'Confirmed', 'Completed'].includes(app.status);
                  const isSelected = isPending ? (confirmQty[app.id]?.[idx] !== 0) : true;
                  const itemKey = `${app.id}-${idx}`;
                  
                  return (
                    <div key={idx} onClick={() => isPending && toggleItemSelection(app.id, idx, item.requestedQty)} className={`p-4 rounded-xl border-2 flex flex-col justify-between transition-all duration-300 relative overflow-hidden group hover:border-${themeColor}/40 ${isSelected ? `bg-white dark:bg-dark-card border-gray-50 dark:border-dark-border shadow-sm` : 'bg-gray-50 opacity-50 grayscale border-transparent'}`}>
                      <div className="flex flex-col flex-1 mt-1">
                        <div className="flex items-center justify-between mb-1">
                          <p className="font-black text-gray-900 dark:text-gray-100 text-xs leading-tight">{item.studentName}</p>
                          <div className="flex items-center space-x-1">
                            {(app.type === 'Account' || app.type === 'Exam') && (isInputtingCreds || isVisibleCreds) && (
                               <button onClick={(e) => { e.stopPropagation(); setShowPasswords(prev => ({...prev, [itemKey]: !prev[itemKey]})); }} className="p-1 hover:bg-brand-blue/10 rounded text-gray-300 hover:text-brand-blue transition-colors">{showPasswords[itemKey] ? <EyeOff className="w-3 h-3" /> : <Eye className="w-3 h-3" />}</button>
                            )}
                          </div>
                        </div>
                        <p className={`text-[9px] font-black uppercase mb-3 ${isSelected ? `text-${themeColor}` : 'text-gray-400'}`}>{item.courseName || items.find(i => i.id === item.itemId)?.name || '已登記'} {item.isPhysical && "(實體版)"}</p>
                        {(app.type === 'Account' || app.type === 'Exam') && (
                          <div className="mb-3 p-2.5 bg-gray-50 dark:bg-dark-bg/50 rounded-lg border dark:border-dark-border space-y-1.5 transition-colors">
                             <div className="flex items-center space-x-2"><UserIcon className="w-3 h-3 text-brand-blue" />{isInputtingCreds ? (<input type="text" placeholder="帳號" className="bg-transparent border-b border-gray-200 outline-none text-[10px] font-black w-full" value={accCredentials[app.id]?.[idx]?.u || ''} onClick={(e) => e.stopPropagation()} onChange={(e) => setAccCredentials(prev => ({ ...prev, [app.id]: { ...(prev[app.id] || {}), [idx]: { ...(prev[app.id]?.[idx] || {p:''}), u: e.target.value } } }))} />) : (<span className="text-[10px] font-black dark:text-gray-300 truncate">{item.accountUser || '未提供'}</span>)}</div>
                             {(app.type === 'Account' || (app.type === 'Exam' && item.accountPass)) && (<div className="flex items-center space-x-2"><Lock className="w-3 h-3 text-brand-teal" />{isInputtingCreds ? (<input type={showPasswords[itemKey] ? "text" : "password"} placeholder="密碼" className="bg-transparent border-b border-gray-200 outline-none text-[10px] font-black w-full" value={accCredentials[app.id]?.[idx]?.p || ''} onClick={(e) => e.stopPropagation()} onChange={(e) => setAccCredentials(prev => ({ ...prev, [app.id]: { ...(prev[app.id] || {}), [idx]: { ...(prev[app.id]?.[idx] || {u:''}), p: e.target.value } } }))} />) : (<span className="text-[10px] font-black dark:text-gray-300">{showPasswords[itemKey] ? (item.accountPass || 'N/A') : '••••••••'}</span>)}</div>)}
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
    </div>
  );
};

export default AccountApps;
