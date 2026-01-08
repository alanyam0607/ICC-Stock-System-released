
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
  AlertCircle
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
  
  // 新增申請 State
  const [selectedItemId, setSelectedItemId] = useState('');
  const [studentName, setStudentName] = useState('');
  const [metaDate, setMetaDate] = useState('');
  const [expectedDate, setExpectedDate] = useState('');
  const [qty, setQty] = useState(1);
  const [isPhysical, setIsPhysical] = useState(false);
  const [requestBasket, setRequestBasket] = useState<ApplicationItem[]>([]);
  
  // 處理過程 State
  const [confirmQty, setConfirmQty] = useState<Record<string, Record<number, number>>>({});
  const [refInput, setRefInput] = useState<Record<string, string>>({});
  const [accCredentials, setAccCredentials] = useState<Record<string, Record<number, { u: string, p: string }>>>({});
  const [showPasswords, setShowPasswords] = useState<Record<string, boolean>>({});

  const filteredItems = items.filter(i => i.category === activeSubTab);
  const isMaster = user.role === UserRole.MASTER;
  const isMain = branch.id === 'main';

  // Fix: Defined themeColor based on active sub tab for consistent styling
  const themeColor = activeSubTab === 'Certificate' ? 'brand-pink' : 'brand-blue';

  // Fix: Implemented toggleItemSelection to handle item approval/rejection during processing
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
    if (!selectedItemId || !studentName.trim() || !metaDate) {
      notify("請填寫所有必填欄位", "error");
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
    
    notify(`已將 ${studentName} 加入申請清單`, "info");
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

    showModal({
      title: `確認遞交${activeSubTab === 'Certificate' ? '證書' : '帳戶'}申請`,
      message: `您即將遞交 ${requestBasket.length} 筆紀錄至總校核准。請確認資料無誤。`,
      confirmLabel: "確認遞交",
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
          notify("申請已成功提交", "success");
        }
      }
    });
  };

  const handleProcessConfirmation = async (appId: string) => {
    const app = applications.find(a => a.id === appId);
    if (!app) return;
    const currentRefId = refInput[appId]?.trim();
    if (!currentRefId) { notify("處理申請必須輸入參考單號", "error"); return; }
    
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

    const updatedApp = { ...app, items: confirmedItems, status: 'Pending Payment' as const, referenceId: currentRefId };
    const { error } = await supabase.from('applications').update(updatedApp).eq('id', appId);
    
    if (!handleSupabaseError(error, notify)) {
      setApplications(prev => {
        const updatedList = prev.map(a => a.id === appId ? updatedApp : a);
        if (remainingItems.length > 0) {
          const splitApp: ApplicationRequest = { ...app, id: `${app.id}-SPLIT-${Date.now().toString().slice(-4)}`, status: 'Pending', items: remainingItems };
          supabase.from('applications').insert([splitApp]);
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
      message: `確認申請單 #${appId} 已完成付款？確認後即可進入憑證發送階段。`,
      confirmLabel: "已確認入帳",
      onConfirm: async () => {
        const { error } = await supabase.from('applications').update({ status: 'Partially Confirmed' }).eq('id', appId);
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

    const shippedAt = `${new Date().toLocaleDateString('en-GB')} ${new Date().toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}`;
    let finalItems = [...app.items];

    if (app.type === 'Account') {
      const appCreds = accCredentials[appId] || {};
      const isMissing = app.items.some((_, idx) => !appCreds[idx]?.u?.trim() || !appCreds[idx]?.p?.trim());
      if (isMissing) {
        notify("請完整輸入所有學生的帳號與密碼", "error");
        return;
      }
      finalItems = app.items.map((item, idx) => ({
        ...item,
        accountUser: appCreds[idx].u.trim(),
        accountPass: appCreds[idx].p.trim()
      }));
    }
    
    const { error } = await supabase.from('applications').update({ status: 'Shipped', shippedAt, items: finalItems }).eq('id', app.id);
    if (!handleSupabaseError(error, notify)) {
      setApplications(prev => prev.map(a => a.id === app.id ? { ...a, status: 'Shipped', shippedAt, items: finalItems } : a));
      notify(`發送成功，分校已可查閱相關資訊`, "success");
      setAccCredentials(prev => { const next = {...prev}; delete next[appId]; return next; });
    }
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
    return filteredApps.filter(app => activeHistoryStatus === 'completed' ? (app.status === 'Completed' || app.status === 'Confirmed') : (app.status !== 'Completed' && app.status !== 'Confirmed'));
  }, [filteredApps, activeHistoryStatus]);

  const getStatusLabel = (status: string) => {
    switch (status) {
      case 'Pending': return '待核准';
      case 'Pending Payment': return '待付款';
      case 'Partially Confirmed': return '已付款 (待發送)';
      case 'Shipped': return '已發送';
      case 'Confirmed': return '已接收';
      case 'Completed': return '已結案';
      default: return status;
    }
  };

  const getStatusStyle = (status: string) => {
    switch (status) {
      case 'Pending': return 'bg-brand-yellow/10 text-brand-yellow';
      case 'Pending Payment': return 'bg-brand-pink/10 text-brand-pink';
      case 'Partially Confirmed': return 'bg-brand-teal/10 text-brand-teal';
      case 'Shipped': return 'bg-brand-blue/10 text-brand-blue';
      case 'Completed': case 'Confirmed': return 'bg-green-100 text-green-700';
      default: return 'bg-gray-100 text-gray-400';
    }
  };

  return (
    <div className="space-y-6 animate-in fade-in duration-700">
      {/* 類別切換 */}
      <div className="flex bg-white dark:bg-dark-card rounded-2xl border-2 dark:border-dark-border shadow-md p-1.5">
        <button onClick={() => setActiveSubTab('Certificate')} className={`flex-1 py-3 font-black text-xs flex items-center justify-center space-x-2 rounded-xl transition-all ${activeSubTab === 'Certificate' ? 'bg-brand-pink text-white shadow-lg' : 'text-gray-400 hover:bg-gray-50'}`}><Award className="w-4 h-4" /><span>證書申請</span></button>
        <button onClick={() => setActiveSubTab('Account')} className={`flex-1 py-3 font-black text-xs flex items-center justify-center space-x-2 rounded-xl transition-all ${activeSubTab === 'Account' ? 'bg-brand-blue text-white shadow-lg' : 'text-gray-400 hover:bg-gray-50'}`}><Smartphone className="w-4 h-4" /><span>帳戶申請</span></button>
      </div>

      {/* 新增申請 (僅分校/非總校視角顯示) */}
      {!isMain && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-8">
          <div className="bg-white dark:bg-dark-card p-8 rounded-[2.5rem] border-2 dark:border-dark-border shadow-xl space-y-5">
            <div className="flex items-center space-x-4 mb-2">
              <div className={`p-3 rounded-2xl text-white shadow-lg ${activeSubTab === 'Certificate' ? 'bg-brand-pink' : 'bg-brand-blue'}`}><Plus className="w-6 h-6" /></div>
              <h2 className="text-lg font-black text-gray-900 dark:text-gray-100">新增需求</h2>
            </div>
            <div className="space-y-4">
              <CustomSelect label="選擇項目" options={filteredItems.map(i => ({ value: i.id, label: i.name }))} value={selectedItemId} onChange={setSelectedItemId} />
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="space-y-1.5">
                  <label className="text-[10px] font-black uppercase text-gray-400 ml-1">學生姓名</label>
                  <input type="text" className="w-full px-4 py-3 bg-gray-50 dark:bg-dark-bg border-2 border-gray-100 dark:border-dark-border rounded-xl text-sm font-bold outline-none" placeholder="學生姓名" value={studentName} onChange={(e) => setStudentName(e.target.value)} />
                </div>
                <CustomDatePicker label={activeSubTab === 'Certificate' ? "完成日期" : "生效日期"} value={metaDate} onChange={setMetaDate} />
                <div className="sm:col-span-2">
                  <CustomDatePicker label="預計領取日期" value={expectedDate} onChange={setExpectedDate} />
                </div>
              </div>
              {activeSubTab === 'Certificate' && (
                <div className="flex items-center space-x-3 p-4 bg-brand-pink/5 rounded-2xl border-2 border-brand-pink/20">
                  <input type="checkbox" id="physical-toggle" className="w-5 h-5 accent-brand-pink rounded-md" checked={isPhysical} onChange={(e) => setIsPhysical(e.target.checked)} />
                  <label htmlFor="physical-toggle" className="text-sm font-black text-brand-pink select-none">需要列印「實體版」證書</label>
                </div>
              )}
              <button onClick={addToRequestBasket} className={`w-full py-3 text-white rounded-xl font-black text-sm shadow-lg active:scale-95 ${activeSubTab === 'Certificate' ? 'bg-brand-pink' : 'bg-brand-blue'}`}>加入清單</button>
            </div>
          </div>
          <div className="bg-gray-50/50 dark:bg-dark-bg/20 p-8 rounded-[3rem] border-2 border-dashed border-gray-200 flex flex-col min-h-[350px] shadow-inner">
            <div className="flex-1 space-y-2 mb-6 overflow-y-auto max-h-[250px] custom-scrollbar">
              {requestBasket.map((item, idx) => (
                <div key={idx} className="bg-white dark:bg-dark-card p-4 rounded-xl border-2 border-gray-100 flex items-center justify-between shadow-sm animate-in slide-in-from-right">
                  <div><p className="font-black text-gray-800 text-sm">{item.studentName}</p><p className="text-[9px] font-black text-gray-400">{items.find(i => i.id === item.itemId)?.name}</p></div>
                  <button onClick={() => removeFromRequestBasket(idx)} className="text-gray-300 hover:text-red-500"><Trash2 className="w-4 h-4" /></button>
                </div>
              ))}
            </div>
            <button onClick={handleSubmitApplication} disabled={requestBasket.length === 0} className={`w-full py-4 text-white rounded-2xl font-black shadow-xl ${requestBasket.length === 0 ? 'bg-gray-300' : 'bg-gray-900'}`}>正式提交申請</button>
          </div>
        </div>
      )}

      {/* 歷史紀錄 */}
      <div className="bg-white dark:bg-dark-card p-8 rounded-[3rem] border-2 dark:border-dark-border shadow-2xl">
        <div className="flex flex-col md:flex-row md:items-center justify-between mb-8 gap-6">
          <h2 className="text-lg font-black text-gray-900 dark:text-gray-100 flex items-center space-x-3 tracking-tight">
            <CheckCircle className={`w-6 h-6 ${activeSubTab === 'Certificate' ? 'text-brand-pink' : 'text-brand-blue'}`} />
            <span>歷史紀錄追蹤</span>
          </h2>
          <div className="flex flex-wrap items-center gap-3">
             {isMain && (
               <div className="relative min-w-[160px]">
                 <Filter className="absolute left-3 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-gray-400" />
                 <select className="w-full pl-9 pr-3 py-2 bg-gray-50 dark:bg-dark-bg border dark:border-dark-border rounded-xl text-[10px] font-black uppercase tracking-widest outline-none appearance-none" value={selectedBranchFilter} onChange={(e) => setSelectedBranchFilter(e.target.value)}>
                   <option value="All">所有分校</option>
                   {branches.map(b => <option key={b.id} value={b.id}>{b.name}</option>)}
                 </select>
               </div>
             )}
             <div className="flex bg-gray-100 dark:bg-dark-bg p-1 rounded-xl border dark:border-dark-border">
                <button onClick={() => setActiveHistoryStatus('ongoing')} className={`px-4 py-2 rounded-lg text-[10px] font-black uppercase tracking-widest transition-all ${activeHistoryStatus === 'ongoing' ? 'bg-white text-brand-blue shadow-sm' : 'text-gray-400'}`}>處理中</button>
                <button onClick={() => setActiveHistoryStatus('completed')} className={`px-4 py-2 rounded-lg text-[10px] font-black uppercase tracking-widest transition-all ${activeHistoryStatus === 'completed' ? 'bg-white text-green-600 shadow-sm' : 'text-gray-400'}`}>已結案</button>
             </div>
          </div>
        </div>

        <div className="space-y-6">
          {displayApps.map(app => (
            <div key={app.id} className="border-2 border-gray-100 dark:border-dark-border rounded-[2.5rem] p-6 hover:bg-gray-50/50 transition-all shadow-sm">
              <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 mb-6 pb-6 border-b-2 dark:border-dark-border">
                <div className="flex flex-wrap items-center gap-3">
                  <span className={`px-3 py-1 rounded-full text-[9px] font-black uppercase ${getStatusStyle(app.status)}`}>{getStatusLabel(app.status)}</span>
                  <span className="text-xs font-black text-gray-400 tracking-widest">#{app.id}</span>
                  <span className="text-sm font-black text-gray-600 dark:text-gray-400">{branches.find(b => b.id === app.fromBranchId)?.name}</span>
                </div>
                <div className="flex items-center space-x-2">
                  {isMain && app.status === 'Pending' && (
                    <div className="flex items-center gap-3">
                      <input type="text" placeholder="輸入參考單號" className="px-4 py-2 bg-white border-2 border-gray-100 rounded-xl text-xs font-black w-32 shadow-inner" value={refInput[app.id] || ''} onChange={(e) => setRefInput({...refInput, [app.id]: e.target.value})} />
                      <button onClick={() => handleProcessConfirmation(app.id)} className="px-6 py-2 bg-gray-900 text-white rounded-xl text-xs font-black shadow-lg" disabled={!refInput[app.id]?.trim()}>核准項目</button>
                    </div>
                  )}
                  {isMain && app.status === 'Pending Payment' && (
                    <button onClick={() => handleMarkAsPaid(app.id)} className="px-5 py-2 bg-brand-pink text-white rounded-xl text-xs font-black shadow-lg flex items-center space-x-2">
                      <CreditCard className="w-4 h-4" />
                      <span>確認已收款</span>
                    </button>
                  )}
                  {isMain && app.status === 'Partially Confirmed' && (
                    <button onClick={() => handleShip(app.id)} className="px-5 py-2 bg-brand-teal text-white rounded-xl text-xs font-black shadow-lg flex items-center space-x-2">
                      <Send className="w-4 h-4" />
                      <span>發送憑證/帳戶</span>
                    </button>
                  )}
                </div>
              </div>
              
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4">
                {app.items.map((item, idx) => {
                  const isPending = isMain && app.status === 'Pending';
                  const isInputtingCreds = isMain && app.status === 'Partially Confirmed' && app.type === 'Account';
                  const isVisibleCreds = app.status === 'Shipped' || app.status === 'Confirmed' || app.status === 'Completed';
                  const isSelected = isPending ? (confirmQty[app.id]?.[idx] !== 0) : true;
                  const itemKey = `${app.id}-${idx}`;
                  
                  return (
                    <div key={idx} onClick={() => isPending && toggleItemSelection(app.id, idx, item.requestedQty)} className={`p-5 rounded-3xl border-2 flex flex-col justify-between transition-all duration-300 relative overflow-hidden ${isSelected ? `bg-white dark:bg-dark-card border-${themeColor} shadow-md` : 'bg-gray-50 opacity-50 grayscale'}`}>
                      <div className="flex flex-col flex-1">
                        <div className="flex items-center justify-between mb-1">
                          <p className="font-black text-gray-900 dark:text-gray-100 text-sm leading-tight">{item.studentName}</p>
                          {(isInputtingCreds || isVisibleCreds) && (
                            <button onClick={(e) => { e.stopPropagation(); setShowPasswords(prev => ({...prev, [itemKey]: !prev[itemKey]})); }} className="p-1 hover:bg-brand-blue/10 rounded text-gray-300 hover:text-brand-blue transition-colors">
                              {showPasswords[itemKey] ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                            </button>
                          )}
                        </div>
                        <p className={`text-[10px] font-bold ${isSelected ? `text-${themeColor}` : 'text-gray-500'} mb-3`}>
                          {items.find(i => i.id === item.itemId)?.name} {item.isPhysical && "(實體)"}
                        </p>
                        
                        {/* 憑證區域 */}
                        {app.type === 'Account' && (isInputtingCreds || isVisibleCreds) && (
                          <div className="mb-4 p-3 bg-gray-50 dark:bg-dark-bg/50 rounded-2xl border dark:border-dark-border space-y-2">
                             <div className="flex items-center space-x-2">
                               <UserIcon className="w-3 h-3 text-brand-blue" />
                               {isInputtingCreds ? (
                                 <input type="text" placeholder="登入帳號" className="bg-transparent border-b border-gray-200 outline-none text-[10px] font-black w-full" value={accCredentials[app.id]?.[idx]?.u || ''} onClick={(e) => e.stopPropagation()} onChange={(e) => setAccCredentials(prev => ({ ...prev, [app.id]: { ...(prev[app.id] || {}), [idx]: { ...(prev[app.id]?.[idx] || {p:''}), u: e.target.value } } }))} />
                               ) : (
                                 <span className="text-[10px] font-black dark:text-gray-300 truncate">{item.accountUser}</span>
                               )}
                             </div>
                             <div className="flex items-center space-x-2">
                               <Lock className="w-3 h-3 text-brand-teal" />
                               {isInputtingCreds ? (
                                 <input type={showPasswords[itemKey] ? "text" : "password"} placeholder="登入密碼" className="bg-transparent border-b border-gray-200 outline-none text-[10px] font-black w-full" value={accCredentials[app.id]?.[idx]?.p || ''} onClick={(e) => e.stopPropagation()} onChange={(e) => setAccCredentials(prev => ({ ...prev, [app.id]: { ...(prev[app.id] || {}), [idx]: { ...(prev[app.id]?.[idx] || {u:''}), p: e.target.value } } }))} />
                               ) : (
                                 <span className="text-[10px] font-black dark:text-gray-300">
                                   {showPasswords[itemKey] ? item.accountPass : '••••••••'}
                                 </span>
                               )}
                             </div>
                          </div>
                        )}

                        <div className="space-y-1 pt-2 border-t dark:border-dark-border/50">
                          <div className="flex items-center text-[9px] font-bold text-gray-400"><Calendar className="w-3 h-3 mr-1.5" /><span>預計: {item.expectedDate || '未設定'}</span></div>
                          <div className="flex items-center text-[9px] font-bold text-gray-400"><Clock className="w-3 h-3 mr-1.5" /><span>遞交: {app.createdAt.split(' ')[0]}</span></div>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          ))}
          {displayApps.length === 0 && <div className="py-24 text-center text-gray-300 italic font-black text-sm uppercase tracking-widest border-2 border-dashed border-gray-100 rounded-[2rem]">目前暫無申請紀錄</div>}
        </div>
      </div>
    </div>
  );
};

export default AccountApps;
