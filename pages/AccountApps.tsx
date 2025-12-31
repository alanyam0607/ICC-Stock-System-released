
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
  Clock
} from 'lucide-react';
import { Stock, Branch, User, ApplicationRequest, InventoryItem, ApplicationItem, UserRole, DistributionRecord } from '../types';
import { CustomSelect, CustomDatePicker } from '../components/UI';
import { supabase, handleSupabaseError } from '../supabase';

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
}

const parseDateString = (str: string) => {
  if (!str) return new Date(0);
  const parts = str.split(' ')[0].split('/');
  if (parts.length === 3) {
    const d = parseInt(parts[0]);
    const m = parseInt(parts[1]);
    const y = parseInt(parts[2]);
    return new Date(y, m - 1, d);
  }
  return new Date(0);
};

const AccountApps: React.FC<AccountAppsProps> = ({ 
  stocks, setStocks, branch, user, applications, setApplications, notify, showModal, items, distributionRecords, setDistributionRecords, branches
}) => {
  const [activeSubTab, setActiveSubTab] = useState<'Certificate' | 'Account'>('Certificate');
  const [activeHistoryStatus, setActiveHistoryStatus] = useState<'ongoing' | 'completed'>('ongoing');
  const [selectedBranchFilter, setSelectedBranchFilter] = useState('All');
  const [selectedItemId, setSelectedItemId] = useState('');
  const [studentName, setStudentName] = useState('');
  const [metaDate, setMetaDate] = useState('');
  const [expectedDate, setExpectedDate] = useState('');
  const [qty, setQty] = useState(1);
  const [isPhysical, setIsPhysical] = useState(false);

  const [requestBasket, setRequestBasket] = useState<ApplicationItem[]>([]);
  
  const [confirmQty, setConfirmQty] = useState<Record<string, Record<number, number>>>({});
  const [refInput, setRefInput] = useState<Record<string, string>>({});

  const filteredItems = items.filter(i => i.category === activeSubTab);
  const isMaster = user.role === UserRole.MASTER;
  const isMain = branch.id === 'main';

  const addToRequestBasket = () => {
    if (!selectedItemId || !studentName.trim() || !metaDate) {
      notify("請填寫所有欄位", "error");
      return;
    }
    const item = items.find(i => i.id === selectedItemId);
    if (!item) return;

    setRequestBasket(prev => [...prev, {
      itemId: selectedItemId,
      requestedQty: qty,
      confirmedQty: 0,
      studentName: studentName.trim(),
      metaDate: metaDate,
      isPhysical: activeSubTab === 'Certificate' ? isPhysical : false,
      expectedDate: expectedDate || undefined
    }]);
    
    notify(`已加入清單`, "info");
    setStudentName('');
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

    const summaryList = requestBasket.map(bi => {
      const itemName = items.find(i => i.id === bi.itemId)?.name || '未知';
      return `• ${bi.studentName} - ${itemName} (${bi.metaDate}${bi.isPhysical ? ', 實體版' : ''})`;
    }).join('\n');

    showModal({
      title: `確認遞交${activeSubTab === 'Certificate' ? '證書' : '帳戶'}申請`,
      message: `您即將遞交以下 ${requestBasket.length} 筆紀錄：\n\n${summaryList}\n\n請核對學生姓名與日期無誤後點擊遞交。`,
      confirmLabel: "確認無誤並遞交",
      onConfirm: async () => {
        const createdAt = `${new Date().toLocaleDateString('en-GB')} ${new Date().toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}`;

        const newApp: ApplicationRequest = {
          id: `${activeSubTab === 'Certificate' ? 'CERT' : 'ACC'}-${Date.now().toString().slice(-6)}`,
          fromBranchId: branch.id,
          toBranchId: 'main',
          status: 'Pending',
          type: activeSubTab as any,
          items: requestBasket,
          createdAt
        };

        const { error } = await supabase.from('applications').insert([newApp]);
        if (!handleSupabaseError(error, notify)) {
          setApplications(prev => [newApp, ...prev]);
          setRequestBasket([]);
          notify(isMain ? "內部處理單已建立" : "申請已提交至總校", "success");
        }
      }
    });
  };

  const handleDeleteApplication = (appId: string) => {
    // 修正：僅 Master 可執行刪除
    if (!isMaster) return;
    showModal({
      title: "刪除紀錄確認",
      message: `您確定要永久移除單號 #${appId} 的歷史紀錄嗎？`,
      confirmLabel: "確認刪除",
      onConfirm: async () => {
        const { error } = await supabase.from('applications').delete().eq('id', appId);
        if (!handleSupabaseError(error, notify)) {
          setApplications(prev => prev.filter(a => a.id !== appId));
          notify("紀錄已刪除", "info");
        }
      }
    });
  };

  const toggleItemSelection = (appId: string, idx: number, requestedQty: number) => {
    setConfirmQty(prev => {
      const appConfirms = { ...(prev[appId] || {}) };
      const current = appConfirms[idx] ?? requestedQty;
      appConfirms[idx] = current > 0 ? 0 : requestedQty;
      return { ...prev, [appId]: appConfirms };
    });
  };

  const handleProcessConfirmation = async (appId: string) => {
    const app = applications.find(a => a.id === appId);
    if (!app) return;
    const currentRefId = refInput[appId]?.trim();
    if (!currentRefId) { notify("必須輸入參考單號", "error"); return; }
    
    const currentConfirms = confirmQty[appId] || {};
    const confirmedItems: ApplicationItem[] = [];
    const remainingItems: ApplicationItem[] = [];

    app.items.forEach((item, idx) => {
      const cQty = currentConfirms[idx] ?? item.requestedQty;
      if (cQty > 0) confirmedItems.push({ ...item, confirmedQty: cQty });
      if (item.requestedQty - cQty > 0) {
        remainingItems.push({ ...item, requestedQty: item.requestedQty - cQty, confirmedQty: 0 });
      }
    });

    if (confirmedItems.length === 0) { notify("請至少選取一個項目進行核准", "error"); return; }

    const updatedApp = { ...app, items: confirmedItems, status: 'Partially Confirmed' as const, referenceId: currentRefId };
    const { error } = await supabase.from('applications').update(updatedApp).eq('id', appId);
    
    if (!handleSupabaseError(error, notify)) {
      setApplications(prev => {
        const updatedList = prev.map(a => a.id === appId ? updatedApp : a);
        if (remainingItems.length > 0) {
          const newApp: ApplicationRequest = { ...app, id: `${app.id}-SPLIT-${Date.now().toString().slice(-4)}`, status: 'Pending', items: remainingItems };
          supabase.from('applications').insert([newApp]);
          return [newApp, ...updatedList];
        }
        return updatedList;
      });
      notify("核准完成", "success");
      setConfirmQty(prev => { const next = { ...prev }; delete next[appId]; return next; });
      setRefInput(prev => { const next = { ...prev }; delete next[appId]; return next; });
    }
  };

  const handleShip = async (appId: string) => {
    const app = applications.find(a => a.id === appId);
    if (!app) return;
    const shippedAt = `${new Date().toLocaleDateString('en-GB')} ${new Date().toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}`;
    
    const { error } = await supabase.from('applications').update({ status: 'Shipped', shippedAt }).eq('id', app.id);
    if (!handleSupabaseError(error, notify)) {
      setApplications(prev => prev.map(a => a.id === app.id ? { ...a, status: 'Shipped', shippedAt } : a));
      notify("已確認發送（此類項目不調動庫存數值）", "success");
    }
  };

  const handleArrangeDistribution = async (appId: string) => {
    const app = applications.find(a => a.id === appId);
    if (!app || app.status !== 'Shipped') return;

    const newTasks: any[] = app.items.map(item => ({
      id: `DIST-${Date.now()}-${Math.random().toString(36).substr(2, 5)}`,
      studentName: item.studentName || '未知學生',
      orderId: app.referenceId || app.id,
      itemId: item.itemId,
      branchId: app.fromBranchId,
      qty: item.confirmedQty || item.requestedQty,
      status: 'Pending',
      createdAt: `${new Date().toLocaleDateString('en-GB')} ${new Date().toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}`,
      application_id: app.id,
      expected_date: item.expectedDate 
    }));

    const { error: distError } = await supabase.from('distribution_records').insert(newTasks);
    if (!handleSupabaseError(distError, notify)) {
      const { error: appUpdateError } = await supabase.from('applications').update({ status: 'Confirmed' }).eq('id', appId);
      if (!handleSupabaseError(appUpdateError, notify)) {
        setDistributionRecords(prev => [...newTasks.map(d => ({ ...d, expectedDate: d.expected_date })), ...prev]);
        setApplications(prev => prev.map(a => a.id === appId ? { ...a, status: 'Confirmed' } : a));
        notify(`已安排派發清單`, "success");
      }
    }
  };

  const handleExportCSV = () => {
    if (displayApps.length === 0) return;
    const headers = ["申請日期", "單號", "分校", "類型", "學生姓名", "完成日期", "項目名稱", "實體版", "狀態", "預計派發日期"];
    const rows = displayApps.flatMap(app => 
      app.items.map(item => [
        app.createdAt, app.id, branches.find(b => b.id === app.fromBranchId)?.name || "未知",
        app.type === 'Certificate' ? "證書" : "帳戶", item.studentName, item.metaDate,
        items.find(i => i.id === item.itemId)?.name || "未知", item.isPhysical ? "是" : "否", app.status, item.expectedDate || ""
      ].map(val => `"${val}"`).join(","))
    );
    const blob = new Blob(["\uFEFF" + [headers.join(","), ...rows].join("\n")], { type: 'text/csv;charset=utf-8;' });
    const link = document.createElement("a");
    link.href = URL.createObjectURL(blob);
    link.download = `ICanCode_Applications_${new Date().getTime()}.csv`;
    link.click();
    notify(`CSV 匯出成功`, "success");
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
    return filteredApps.filter(app => activeHistoryStatus === 'completed' ? app.status === 'Completed' : app.status !== 'Completed');
  }, [filteredApps, activeHistoryStatus]);

  const themeColor = activeSubTab === 'Certificate' ? 'brand-pink' : 'brand-blue';

  return (
    <div className="space-y-6 animate-in fade-in duration-700">
      <div className="flex bg-white dark:bg-dark-card rounded-2xl border-2 dark:border-dark-border shadow-md p-1.5">
        <button onClick={() => { setActiveSubTab('Certificate'); setRequestBasket([]); }} className={`flex-1 py-3 font-black text-xs flex items-center justify-center space-x-2 rounded-xl transition-all ${activeSubTab === 'Certificate' ? 'bg-brand-pink text-white shadow-lg' : 'text-gray-400 dark:text-gray-500 hover:bg-gray-100 dark:hover:bg-dark-bg'}`}><Award className="w-4 h-4" /><span>證書申請</span></button>
        <button onClick={() => { setActiveSubTab('Account'); setRequestBasket([]); }} className={`flex-1 py-3 font-black text-xs flex items-center justify-center space-x-2 rounded-xl transition-all ${activeSubTab === 'Account' ? 'bg-brand-blue text-white shadow-lg' : 'text-gray-400 dark:text-gray-500 hover:bg-gray-100 dark:hover:bg-dark-bg'}`}><Smartphone className="w-4 h-4" /><span>帳戶申請</span></button>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-8">
        <div className="bg-white dark:bg-dark-card p-8 rounded-[2.5rem] border-2 dark:border-dark-border shadow-xl space-y-5">
          <div className="flex items-center space-x-4 mb-2">
            <div className={`p-3 rounded-2xl text-white shadow-lg ${activeSubTab === 'Certificate' ? 'bg-brand-pink' : 'bg-brand-blue'}`}><Plus className="w-6 h-6" /></div>
            <div><h2 className="text-lg font-black text-gray-900 dark:text-gray-100 leading-none">新增需求</h2><p className="text-[10px] text-gray-500 dark:text-gray-400 font-black uppercase tracking-widest mt-1.5">不作庫存統計項目</p></div>
          </div>
          <div className="space-y-4">
            <CustomSelect label="選擇申請項目" placeholder="選擇類別..." options={filteredItems.map(i => ({ value: i.id, label: i.name }))} value={selectedItemId} onChange={setSelectedItemId} />
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="space-y-1.5">
                <label className="text-[10px] font-black uppercase tracking-widest text-gray-500 dark:text-gray-400 ml-1">學生姓名</label>
                <input type="text" className="w-full px-4 py-3 bg-gray-50 dark:bg-dark-bg border-2 border-gray-100 dark:border-dark-border rounded-xl text-sm font-bold outline-none dark:text-gray-100" placeholder="學生姓名" value={studentName} onChange={(e) => setStudentName(e.target.value)} />
              </div>
              <CustomDatePicker label={activeSubTab === 'Certificate' ? "完成日期" : "生效日期"} value={metaDate} onChange={setMetaDate} />
              <div className="sm:col-span-2">
                <CustomDatePicker label="預計派發日期" value={expectedDate} onChange={setExpectedDate} />
              </div>
            </div>
            {activeSubTab === 'Certificate' && (
              <div className="flex items-center space-x-3 p-4 bg-brand-pink/5 rounded-2xl border-2 border-brand-pink/20">
                <input type="checkbox" id="physical-toggle" className="w-5 h-5 accent-brand-pink rounded-md" checked={isPhysical} onChange={(e) => setIsPhysical(e.target.checked)} />
                <label htmlFor="physical-toggle" className="text-sm font-black text-brand-pink select-none">需要列印「實體版」</label>
              </div>
            )}
            <button onClick={addToRequestBasket} className={`w-full py-3 text-white rounded-xl font-black text-sm shadow-lg active:scale-95 ${activeSubTab === 'Certificate' ? 'bg-brand-pink' : 'bg-brand-blue'}`}>加入清單</button>
          </div>
        </div>
        <div className="bg-gray-50/50 dark:bg-dark-bg/20 p-8 rounded-[3rem] border-2 border-dashed border-gray-200 dark:border-dark-border flex flex-col min-h-[350px] shadow-inner">
          <div className="flex-1 space-y-2 mb-6 overflow-y-auto max-h-[250px] custom-scrollbar">
            {requestBasket.map((item, idx) => (
              <div key={idx} className="bg-white dark:bg-dark-card p-4 rounded-xl border-2 border-gray-100 dark:border-dark-border flex items-center justify-between shadow-sm">
                <div><p className="font-black text-gray-800 dark:text-gray-200 text-sm">{item.studentName} {item.isPhysical && "(實體)"}</p><p className="text-[9px] font-black text-gray-400">{items.find(i => i.id === item.itemId)?.name}</p></div>
                <button onClick={() => removeFromRequestBasket(idx)} className="text-gray-300 hover:text-red-500"><Trash2 className="w-4 h-4" /></button>
              </div>
            ))}
          </div>
          <button onClick={handleSubmitApplication} disabled={requestBasket.length === 0} className={`w-full py-4 text-white rounded-2xl font-black shadow-xl ${requestBasket.length === 0 ? 'bg-gray-300' : 'bg-gray-900 dark:bg-gray-100 dark:text-gray-900'}`}>確認提交申請</button>
        </div>
      </div>

      <div className="bg-white dark:bg-dark-card p-8 rounded-[3rem] border-2 dark:border-dark-border shadow-2xl relative">
        <div className="flex flex-col md:flex-row md:items-center justify-between mb-8 gap-6">
          <h2 className="text-lg font-black text-gray-900 dark:text-gray-100 flex items-center space-x-3 tracking-tight">
            <CheckCircle className={`w-6 h-6 ${activeSubTab === 'Certificate' ? 'text-brand-pink' : 'text-brand-blue'}`} />
            <span>歷史紀錄追蹤</span>
          </h2>
          <div className="flex flex-wrap items-center gap-3">
             {isMain && (
               <div className="flex items-center space-x-2 mr-2">
                 <div className="relative min-w-[160px]">
                   <Filter className="absolute left-3 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-gray-400" />
                   <select 
                     className="w-full pl-9 pr-3 py-2 bg-gray-50 dark:bg-dark-bg border dark:border-dark-border rounded-xl text-[10px] font-black uppercase tracking-widest outline-none appearance-none"
                     value={selectedBranchFilter}
                     onChange={(e) => setSelectedBranchFilter(e.target.value)}
                   >
                     <option value="All">所有分校</option>
                     {branches.map(b => <option key={b.id} value={b.id}>{b.name}</option>)}
                   </select>
                   <ChevronDown className="absolute right-3 top-1/2 -translate-y-1/2 w-3 h-3 text-gray-400 pointer-events-none" />
                 </div>
               </div>
             )}
             <div className="flex bg-gray-100 dark:bg-dark-bg p-1 rounded-xl border dark:border-dark-border">
                <button onClick={() => setActiveHistoryStatus('ongoing')} className={`px-4 py-2 rounded-lg text-[10px] font-black uppercase tracking-widest transition-all ${activeHistoryStatus === 'ongoing' ? 'bg-white dark:bg-dark-card text-brand-blue shadow-sm' : 'text-gray-400 hover:text-gray-600'}`}>處理中</button>
                <button onClick={() => setActiveHistoryStatus('completed')} className={`px-4 py-2 rounded-lg text-[10px] font-black uppercase tracking-widest transition-all ${activeHistoryStatus === 'completed' ? 'bg-white dark:bg-dark-card text-green-600 shadow-sm' : 'text-gray-400 hover:text-gray-600'}`}>已結案</button>
             </div>
             {isMain && <button onClick={handleExportCSV} className="px-5 py-2.5 bg-gray-900 dark:bg-gray-100 dark:text-gray-900 text-white rounded-xl text-xs font-black shadow-lg">匯出 CSV</button>}
          </div>
        </div>

        <div className="space-y-6">
          {displayApps.map(app => (
            <div key={app.id} className="border-2 border-gray-100 dark:border-dark-border rounded-[2.5rem] p-6 hover:bg-gray-50/50 dark:hover:bg-dark-bg/20 transition-all shadow-sm">
              <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 mb-6 pb-6 border-b-2 dark:border-dark-border">
                <div className="flex flex-wrap items-center gap-3">
                  <span className={`px-3 py-1 rounded-full text-[9px] font-black uppercase ${app.status === 'Shipped' ? 'bg-brand-blue/10 text-brand-blue' : app.status === 'Completed' ? 'bg-green-100 text-green-700' : 'bg-brand-yellow/10 text-brand-yellow'}`}>{app.status === 'Partially Confirmed' ? '已核准' : app.status}</span>
                  <div className="flex flex-col">
                    <span className="text-xs font-black text-gray-400 tracking-widest">#{app.id}</span>
                    <span className="text-[9px] font-black text-gray-300 uppercase tracking-widest">申請日期: {app.createdAt}</span>
                  </div>
                  <span className="text-sm font-black text-gray-600 dark:text-gray-400">{branches.find(b => b.id === app.fromBranchId)?.name}</span>
                </div>
                <div className="flex items-center space-x-2">
                  {/* 修正：僅 Master 可見刪除按鈕 */}
                  {isMaster && (
                    <button onClick={() => handleDeleteApplication(app.id)} className="p-2 text-gray-300 hover:text-red-500 transition-colors">
                      <Trash2 className="w-4 h-4" />
                    </button>
                  )}
                  {isMain && app.status === 'Pending' && (
                    <div className="flex items-center gap-3">
                      <div className="relative">
                        <input type="text" placeholder="輸入參考單號" className="px-4 py-2.5 bg-white dark:bg-dark-bg border-2 border-gray-100 dark:border-dark-border rounded-xl text-xs font-black w-32 shadow-inner focus:border-brand-blue outline-none transition-all" value={refInput[app.id] || ''} onChange={(e) => setRefInput({...refInput, [app.id]: e.target.value})} />
                      </div>
                      <button onClick={() => handleProcessConfirmation(app.id)} className="px-6 py-2.5 bg-gray-900 dark:bg-gray-100 dark:text-gray-900 text-white rounded-xl text-xs font-black shadow-lg hover:scale-105 active:scale-95 transition-all" disabled={!refInput[app.id]?.trim()}>核准選中項目</button>
                    </div>
                  )}
                  {isMain && app.status === 'Partially Confirmed' && <button onClick={() => handleShip(app.id)} className="px-5 py-2.5 bg-brand-teal text-white rounded-xl text-xs font-black shadow-lg hover:scale-105 transition-all">確認發送證書/帳戶</button>}
                  {app.fromBranchId === branch.id && app.status === 'Shipped' && <button onClick={() => handleArrangeDistribution(app.id)} className="px-4 py-2.5 bg-brand-blue text-white rounded-xl text-xs font-black flex items-center space-x-2 shadow-lg hover:scale-105 transition-all"><UserCheck className="w-4 h-4" /><span>安排學生領取</span></button>}
                </div>
              </div>
              
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4">
                {app.items.map((item, idx) => {
                  const isPending = isMain && app.status === 'Pending';
                  const isSelected = isPending ? (confirmQty[app.id]?.[idx] !== 0) : (item.confirmedQty > 0 || app.status !== 'Pending');
                  const fullItemName = items.find(i=>i.id===item.itemId)?.name || "未知項目";
                  
                  return (
                    <div 
                      key={idx} 
                      onClick={() => isPending && toggleItemSelection(app.id, idx, item.requestedQty)}
                      className={`
                        p-5 rounded-3xl border-2 flex flex-col justify-between transition-all duration-300 relative overflow-hidden group min-h-[160px]
                        ${isPending ? 'cursor-pointer hover:shadow-xl' : 'cursor-default'}
                        ${isSelected 
                          ? `bg-white dark:bg-dark-card border-${themeColor} shadow-md` 
                          : 'bg-gray-50/50 dark:bg-dark-bg/10 border-gray-100 dark:border-dark-border opacity-50 grayscale'
                        }
                      `}
                    >
                      {isPending && (
                        <div className={`absolute top-0 right-0 p-1.5 rounded-bl-xl transition-colors ${isSelected ? `bg-${themeColor} text-white` : 'bg-gray-100 text-gray-300'}`}>
                          {isSelected ? <Check className="w-3.5 h-3.5" /> : <Square className="w-3.5 h-3.5" />}
                        </div>
                      )}
                      
                      <div className="flex flex-col min-w-0 flex-1">
                        <p className="font-black text-gray-900 dark:text-gray-100 text-sm leading-tight mb-1">{item.studentName}</p>
                        <p className={`text-[10px] font-bold ${isSelected ? `text-${themeColor}` : 'text-gray-500'} mb-3`}>
                          {fullItemName} {item.isPhysical && "(實體)"}
                        </p>
                        
                        <div className="space-y-1.5 pt-2 border-t dark:border-dark-border/50">
                          <div className="flex items-center text-[9px] font-bold text-gray-400">
                             <Send className="w-2.5 h-2.5 mr-1.5 opacity-60" />
                             <span>遞交: {app.createdAt.split(' ')[0]}</span>
                          </div>
                          <div className="flex items-center text-[9px] font-bold text-gray-400">
                             <CheckCircle className="w-2.5 h-2.5 mr-1.5 text-green-500/60" />
                             <span>{activeSubTab === 'Certificate' ? '完成' : '生效'}: {item.metaDate}</span>
                          </div>
                          <div className="flex items-center text-[9px] font-bold text-gray-400">
                             <Calendar className="w-2.5 h-2.5 mr-1.5 text-brand-blue/60" />
                             <span>預計: {item.expectedDate || '未設定'}</span>
                          </div>
                        </div>
                      </div>

                      <div className="flex items-center justify-between mt-4">
                        <span className="text-[8px] font-black text-gray-300 uppercase tracking-widest bg-gray-50 dark:bg-dark-bg px-2 py-1 rounded-lg border dark:border-dark-border">
                          申請: {item.requestedQty}
                        </span>
                        
                        <div className="flex flex-col items-center shrink-0">
                          {isPending ? (
                            <div className={`w-7 h-7 rounded-full flex items-center justify-center transition-all ${isSelected ? `bg-${themeColor} text-white shadow-lg` : 'bg-gray-100 text-gray-300'}`}>
                              <Check className={`w-4 h-4 ${isSelected ? 'scale-100' : 'scale-0'}`} />
                            </div>
                          ) : (
                            <span className={`text-xl font-black tabular-nums ${isSelected ? `text-${themeColor}` : 'text-gray-200'}`}>
                              x{item.confirmedQty || item.requestedQty}
                            </span>
                          )}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          ))}
          {displayApps.length === 0 && <div className="py-24 text-center text-gray-300 italic font-black text-sm uppercase tracking-widest border-2 border-dashed border-gray-100 dark:border-dark-border rounded-[2rem]">目前無相關紀錄</div>}
        </div>
      </div>
    </div>
  );
};

export default AccountApps;
