
import React, { useState, useMemo } from 'react';
import { 
  ShoppingCart, 
  CheckCircle, 
  Truck, 
  PackageCheck, 
  Plus, 
  Trash2, 
  Send, 
  Clock, 
  Calendar, 
  Box, 
  Download, 
  Filter, 
  ChevronDown, 
  Archive,
  ArrowRight,
  AlertTriangle
} from 'lucide-react';
import { Stock, Branch, User, ApplicationRequest, InventoryItem, UserRole } from '../types';
import { BRANCHES } from '../constants';
import { CustomSelect } from '../components/UI';
import { supabase, handleSupabaseError } from '../supabase';

interface PendingRequestItem {
  itemId: string;
  name: string;
  qty: number;
}

interface ApplicationsProps {
  stocks: Stock[];
  setStocks: React.Dispatch<React.SetStateAction<Stock[]>>;
  branch: Branch;
  applications: ApplicationRequest[];
  setApplications: React.Dispatch<React.SetStateAction<ApplicationRequest[]>>;
  notify: (msg: string, type?: 'success' | 'error' | 'info') => void;
  showModal: (config: any) => void;
  items: InventoryItem[];
  user: User;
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

const Applications: React.FC<ApplicationsProps> = ({ 
  stocks, setStocks, branch, applications, setApplications, notify, showModal, items, user, branches 
}) => {
  const appItems = useMemo(() => 
    items.filter(i => !['Certificate', 'Account'].includes(i.category)),
    [items]
  );
  
  const [selectedItem, setSelectedItem] = useState(appItems[0]?.id || '');
  const [qty, setQty] = useState(1);
  const [requestBasket, setRequestBasket] = useState<PendingRequestItem[]>([]);
  const [confirmQty, setConfirmQty] = useState<Record<string, Record<string, number>>>({});
  const [refInput, setRefInput] = useState<Record<string, string>>({});
  
  const [activeHistoryStatus, setActiveHistoryStatus] = useState<'ongoing' | 'completed'>('ongoing');
  const [selectedBranchFilter, setSelectedBranchFilter] = useState('All');

  const isMaster = user.role === UserRole.MASTER;
  const isMain = branch.id === 'main';

  const addToRequestBasket = () => {
    if (qty <= 0) return;
    const item = items.find(i => i.id === selectedItem);
    if (!item) return;
    setRequestBasket(prev => [...prev, { itemId: selectedItem, name: item.name, qty: qty }]);
    notify(`加入清單：${item.name}`, "info");
    setQty(1);
  };

  const removeFromRequestBasket = (index: number) => {
    setRequestBasket(prev => prev.filter((_, i) => i !== index));
  };

  const handleSubmitApplication = () => {
    if (requestBasket.length === 0) return;

    const summaryList = requestBasket.map(bi => `• ${bi.name} x${bi.qty}`).join('\n');

    showModal({
      title: "確認遞交補貨申請",
      message: `您即將遞交以下補貨清單予總校，請核對數量：\n\n${summaryList}\n\n確認無誤後請點擊遞交。`,
      confirmLabel: "確認無誤並遞交",
      onConfirm: async () => {
        const createdAt = `${new Date().toLocaleDateString('en-GB')} ${new Date().toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}`;
        
        const newApp: ApplicationRequest = {
          id: `MAT-${Date.now().toString().slice(-6)}`,
          fromBranchId: branch.id,
          toBranchId: 'main',
          status: 'Pending',
          type: 'Material',
          items: requestBasket.map(bi => ({ itemId: bi.itemId, requestedQty: bi.qty, confirmedQty: 0 })),
          createdAt
        };

        const { error } = await supabase.from('applications').insert([newApp]);
        if (!handleSupabaseError(error, notify)) {
          setApplications(prev => [newApp, ...prev]);
          setRequestBasket([]);
          notify("申請已提交至總校", "success");
        }
      }
    });
  };

  const handleDeleteApplication = (appId: string) => {
    // 修正：僅限 Master 可以刪除
    if (!isMaster) return;
    showModal({
      title: "刪除紀錄確認",
      message: `您正嘗試刪除單號 #${appId}。此操作將從數據庫永久移除該紀錄，無法還原。`,
      confirmLabel: "確認刪除",
      onConfirm: async () => {
        const { error } = await supabase.from('applications').delete().eq('id', appId);
        if (!handleSupabaseError(error, notify)) {
          setApplications(prev => prev.filter(a => a.id !== appId));
          notify("紀錄已成功移除", "info");
        }
      }
    });
  };

  const handleProcessConfirmation = async (appId: string) => {
    const app = applications.find(a => a.id === appId);
    if (!app) return;
    const currentRefId = refInput[appId]?.trim();
    if (!currentRefId) { notify("必須輸入參考單號", "error"); return; }
    
    const currentConfirms = confirmQty[appId] || {};
    const confirmedItems: any[] = [];
    const remainingItems: any[] = [];
    
    app.items.forEach(item => {
      const cQty = currentConfirms[item.itemId] ?? 0;
      if (cQty > 0) confirmedItems.push({ ...item, confirmedQty: cQty, requestedQty: cQty });
      if (item.requestedQty - cQty > 0) {
        remainingItems.push({ ...item, requestedQty: item.requestedQty - cQty, confirmedQty: 0 });
      }
    });

    if (confirmedItems.length === 0) { notify("請選擇數量", "error"); return; }

    const updatedApp = { ...app, items: confirmedItems, status: 'Partially Confirmed' as const, referenceId: currentRefId };
    const { error } = await supabase.from('applications').update(updatedApp).eq('id', appId);
    
    if (!handleSupabaseError(error, notify)) {
      setApplications(prev => {
        const updatedList = prev.map(a => a.id === appId ? updatedApp : a);
        if (remainingItems.length > 0) {
          const newId = `MAT-SPLIT-${Date.now().toString().slice(-4)}`;
          const newApp: ApplicationRequest = { ...app, id: newId, status: 'Pending', items: remainingItems };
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

  const executeShip = async (app: ApplicationRequest) => {
    const shippedAt = `${new Date().toLocaleDateString('en-GB')} ${new Date().toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}`;
    const { error } = await supabase.from('applications').update({ status: 'Shipped', shippedAt }).eq('id', app.id);
    
    if (!handleSupabaseError(error, notify)) {
      setStocks(prev => prev.map(s => {
        const itemConfig = app.items.find(i => i.itemId === s.itemId);
        if (itemConfig) {
          if (s.branchId === app.toBranchId) return { ...s, quantity: s.quantity - itemConfig.confirmedQty };
          if (s.branchId === app.fromBranchId) return { ...s, quantity: s.quantity + itemConfig.confirmedQty };
        }
        return s;
      }));
      setApplications(prev => prev.map(a => a.id === app.id ? { ...a, status: 'Shipped', shippedAt } : a));
      notify("發貨完成", "success");
    }
  };

  const handleShip = async (appId: string) => {
    const app = applications.find(a => a.id === appId);
    if (!app) return;

    const itemsGoingNegative: string[] = [];
    app.items.forEach(item => {
      const currentStock = stocks.find(s => s.branchId === app.toBranchId && s.itemId === item.itemId)?.quantity || 0;
      if (currentStock < item.confirmedQty) {
        const itemName = items.find(i => i.id === item.itemId)?.name || item.itemId;
        itemsGoingNegative.push(`${itemName} (現有: ${currentStock}, 需扣除: ${item.confirmedQty})`);
      }
    });

    if (itemsGoingNegative.length > 0) {
      showModal({
        title: "⚠️ 總校庫存不足警告",
        message: `以下項目發貨後，總校庫存將變為負數，是否仍要強制發貨？\n\n${itemsGoingNegative.join('\n')}`,
        confirmLabel: "確認並強制發貨",
        onConfirm: () => executeShip(app)
      });
    } else {
      executeShip(app);
    }
  };

  const handleExportCSV = () => {
    if (displayApps.length === 0) return;
    const headers = ["申請日期", "單號", "分校", "項目名稱", "申請數量", "核准數量", "狀態", "參考單號"];
    const rows = displayApps.flatMap(app => {
      const branchName = branches.find(b => b.id === app.fromBranchId)?.name || "未知";
      const statusLabel = app.status === 'Pending' ? '待處理' : app.status === 'Partially Confirmed' ? '已核准' : '已發貨';
      return app.items.map(item => {
        const itemName = items.find(i => i.id === item.itemId)?.name || "未知";
        return [app.createdAt, app.id, branchName, itemName, item.requestedQty, item.confirmedQty || 0, statusLabel, app.referenceId || ""].map(val => `"${val}"`).join(",");
      });
    });
    const blob = new Blob(["\uFEFF" + [headers.join(","), ...rows].join("\n")], { type: 'text/csv;charset=utf-8;' });
    const link = document.createElement("a");
    link.href = URL.createObjectURL(blob);
    link.download = `ICanCode_Replenishment_${activeHistoryStatus === 'completed' ? 'Archive' : 'Ongoing'}_${new Date().getTime()}.csv`;
    link.click();
    notify(`CSV 匯出成功`, "success");
  };

  const filteredApps = useMemo(() => {
    return applications
      .filter(a => {
        if (a.type !== 'Material') return false;
        if (isMain) {
          if (selectedBranchFilter !== 'All') return a.fromBranchId === selectedBranchFilter;
          return true;
        }
        return a.fromBranchId === branch.id;
      })
      .sort((a, b) => parseDateString(b.createdAt).getTime() - parseDateString(a.createdAt).getTime());
  }, [applications, isMain, branch.id, selectedBranchFilter]);

  const displayApps = useMemo(() => {
    return filteredApps.filter(app => 
      activeHistoryStatus === 'completed' ? app.status === 'Shipped' : app.status !== 'Shipped'
    );
  }, [filteredApps, activeHistoryStatus]);

  return (
    <div className="space-y-6 animate-in fade-in duration-700 relative">
      {!isMain && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-8">
          <div className="bg-white dark:bg-dark-card p-8 rounded-[2.5rem] border-2 dark:border-dark-border shadow-xl space-y-5">
            <div className="flex items-center space-x-4 mb-2">
              <div className="p-3 bg-brand-blue/10 rounded-2xl text-brand-blue shadow-inner"><Box className="w-6 h-6" /></div>
              <div><h2 className="text-lg font-black text-gray-900 dark:text-gray-100 leading-none">補貨申請</h2><p className="text-[10px] text-gray-500 dark:text-gray-400 font-black uppercase tracking-widest mt-1.5">向總校提交教材需求</p></div>
            </div>
            <div className="space-y-4">
              <CustomSelect placeholder="選擇物資項目..." options={appItems.map(i => ({ value: i.id, label: i.name }))} value={selectedItem} onChange={setSelectedItem} />
              <div className="space-y-1.5"><label className="text-[10px] font-black uppercase tracking-widest text-gray-400 dark:text-gray-500 ml-1 block">申請數量</label><input type="number" className="w-full px-4 py-3 bg-gray-50 dark:bg-dark-bg border-2 border-gray-100 dark:border-dark-border rounded-xl font-black text-xl dark:text-gray-100 outline-none focus:ring-4 focus:ring-brand-blue/10" value={qty} onFocus={(e) => e.target.value = ''} onChange={(e) => setQty(parseInt(e.target.value) || 0)} /></div>
              <button onClick={addToRequestBasket} className="w-full py-3 bg-gray-900 dark:bg-gray-100 dark:text-gray-900 text-white rounded-xl font-black text-sm flex items-center justify-center space-x-2 transition-all hover:bg-brand-blue hover:text-white shadow-lg active:scale-95"><Plus className="w-4 h-4" /><span>加入清單</span></button>
            </div>
          </div>
          <div className="bg-gray-50/50 dark:bg-dark-bg/20 p-8 rounded-[3rem] border-2 border-dashed border-gray-200 dark:border-dark-border flex flex-col min-h-[300px] shadow-inner">
            <h3 className="text-xs font-black text-gray-900 dark:text-gray-100 mb-6 flex items-center space-x-2.5 uppercase tracking-widest"><PackageCheck className="w-4 h-4 text-brand-teal" /><span>待提交 ({requestBasket.length})</span></h3>
            <div className="flex-1 space-y-2 mb-6 overflow-y-auto max-h-[180px] pr-1 custom-scrollbar">
              {requestBasket.map((bi, idx) => (
                <div key={idx} className="bg-white dark:bg-dark-card p-3 px-4 rounded-xl border-2 border-gray-100 dark:border-dark-border flex items-center justify-between shadow-sm animate-in slide-in-from-right duration-300">
                  <span className="text-xs font-black text-gray-700 dark:text-gray-300 truncate">{bi.name} x{bi.qty}</span>
                  <button onClick={() => removeFromRequestBasket(idx)} className="text-gray-300 hover:text-red-500 transition-all p-1"><Trash2 className="w-4 h-4" /></button>
                </div>
              ))}
              {requestBasket.length === 0 && <div className="h-full flex flex-col items-center justify-center text-gray-300 dark:text-gray-700 opacity-20"><ShoppingCart className="w-12 h-12 mb-2" /><p className="font-black italic text-sm">空</p></div>}
            </div>
            <button onClick={handleSubmitApplication} disabled={requestBasket.length === 0} className="w-full py-4 bg-brand-blue text-white rounded-2xl font-black text-base shadow-xl disabled:opacity-30 flex items-center justify-center space-x-2 transition-all active:scale-95"><Send className="w-5 h-5" /><span>提交申請</span></button>
          </div>
        </div>
      )}

      <div className="bg-white dark:bg-dark-card p-8 rounded-[3rem] border-2 dark:border-dark-border shadow-2xl relative">
        <div className="flex flex-col md:flex-row md:items-center justify-between mb-8 gap-6">
          <h2 className="text-lg font-black text-gray-900 dark:text-gray-100 flex items-center space-x-3 tracking-tight">
            <Truck className="w-6 h-6 text-brand-teal" />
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
                     <option value="All">所有分校紀錄</option>
                     {branches.map(b => <option key={b.id} value={b.id}>{b.name}</option>)}
                   </select>
                   <ChevronDown className="absolute right-3 top-1/2 -translate-y-1/2 w-3 h-3 text-gray-400 pointer-events-none" />
                 </div>
               </div>
             )}

             <div className="flex bg-gray-100 dark:bg-dark-bg p-1 rounded-xl border dark:border-dark-border">
                <button 
                  onClick={() => setActiveHistoryStatus('ongoing')}
                  className={`px-4 py-2 rounded-lg text-[10px] font-black uppercase tracking-widest transition-all ${activeHistoryStatus === 'ongoing' ? 'bg-white dark:bg-dark-card text-brand-blue shadow-sm' : 'text-gray-400 hover:text-gray-600'}`}
                >
                  處理中
                </button>
                <button 
                  onClick={() => setActiveHistoryStatus('completed')}
                  className={`px-4 py-2 rounded-lg text-[10px] font-black uppercase tracking-widest transition-all ${activeHistoryStatus === 'completed' ? 'bg-white dark:bg-dark-card text-green-600 shadow-sm' : 'text-gray-400 hover:text-gray-600'}`}
                >
                  已完成
                </button>
             </div>
             
             {isMain && (
               <button 
                 onClick={handleExportCSV}
                 className="px-5 py-2.5 bg-gray-900 dark:bg-gray-100 dark:text-gray-900 text-white rounded-xl text-xs font-black hover:bg-brand-teal hover:text-white transition-all flex items-center justify-center shadow-lg active:scale-95"
               >
                 <Download className="w-4 h-4 mr-2" />
                 <span>匯出</span>
               </button>
             )}
          </div>
        </div>

        <div className="space-y-5">
          {displayApps.map(app => (
            <div key={app.id} className="border-2 border-gray-100 dark:border-dark-border rounded-[2rem] p-5 hover:bg-gray-50/50 dark:hover:bg-dark-bg/20 transition-all animate-in slide-in-from-bottom-2">
              <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 mb-5 pb-5 border-b-2 dark:border-dark-border">
                <div className="flex flex-wrap items-center gap-2.5">
                  <span className={`px-3 py-1 rounded-full text-[9px] font-black uppercase tracking-[0.15em] ${
                    app.status === 'Shipped' ? 'bg-green-100 text-green-700' : 
                    'bg-brand-yellow/10 text-brand-yellow'
                  }`}>
                    {app.status === 'Pending' ? '待處理' : app.status === 'Partially Confirmed' ? '已核准' : '已發貨'}
                  </span>
                  <span className="text-xs font-black text-gray-400 dark:text-gray-500 tracking-widest uppercase">#{app.id}</span>
                  <span className="text-sm font-black text-gray-600 dark:text-gray-400 ml-1">{branches.find(b => b.id === app.fromBranchId)?.name}</span>
                  {app.shippedAt && <span className="text-[10px] font-bold text-gray-400 ml-2 italic">發貨於: {app.shippedAt}</span>}
                </div>
                <div className="flex items-center space-x-2">
                  {/* 修正：僅 Master 可見刪除按鈕 */}
                  {isMaster && (
                    <button onClick={() => handleDeleteApplication(app.id)} className="p-2 text-gray-300 hover:text-red-500 transition-colors">
                      <Trash2 className="w-4 h-4" />
                    </button>
                  )}
                  {isMain && app.status === 'Pending' && (
                    <div className="flex items-center gap-2">
                      <input type="text" placeholder="參考單號" className="px-3 py-2 bg-white dark:bg-dark-bg border-2 border-gray-100 dark:border-dark-border rounded-lg text-xs font-black outline-none w-28 shadow-inner" value={refInput[app.id] || ''} onChange={(e) => setRefInput({...refInput, [app.id]: e.target.value})} />
                      <button onClick={() => handleProcessConfirmation(app.id)} className="px-4 py-2 bg-gray-900 dark:bg-gray-100 dark:text-gray-900 text-white rounded-lg text-xs font-black hover:bg-brand-blue hover:text-white transition-all shadow-md active:scale-95" disabled={!refInput[app.id]?.trim()}>核准</button>
                    </div>
                  )}
                  {isMain && app.status === 'Partially Confirmed' && (
                    <button onClick={() => handleShip(app.id)} className="px-5 py-2 bg-brand-teal text-white rounded-lg text-xs font-black hover:opacity-90 shadow-md active:scale-95 transition-all flex items-center space-x-2">
                      <Send className="w-3.5 h-3.5" />
                      <span>確認發貨</span>
                    </button>
                  )}
                </div>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-3">
                {app.items.map(item => (
                  <div key={item.itemId} className="bg-white dark:bg-dark-bg p-4 rounded-xl border-2 border-gray-50 dark:border-dark-border flex items-center justify-between shadow-sm group hover:border-brand-blue/30 transition-all">
                    <div className="flex flex-col">
                      <span className="text-xs font-bold text-gray-700 dark:text-gray-300 truncate mr-2">{items.find(i => i.id === item.itemId)?.name}</span>
                      <span className="text-[9px] font-black text-gray-400 mt-0.5">申請: {item.requestedQty}</span>
                    </div>
                    <span className="text-lg font-black text-brand-blue shrink-0 tabular-nums">
                      {isMain && app.status === 'Pending' ? (
                        <input type="number" className="w-14 p-1 bg-gray-50 dark:bg-dark-card border-2 border-brand-blue rounded-lg text-center text-sm font-black" max={item.requestedQty} min={0} value={confirmQty[app.id]?.[item.itemId] ?? 0} onFocus={(e) => e.target.select()} onChange={(e) => setConfirmQty(prev => ({ ...prev, [app.id]: { ...(prev[app.id] || {}), [item.itemId]: Math.min(item.requestedQty, parseInt(e.target.value) || 0) } }))} />
                      ) : (item.confirmedQty || item.requestedQty)}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
};

export default Applications;
