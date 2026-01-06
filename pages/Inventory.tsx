
import React, { useState, useMemo } from 'react';
import { 
  Search, 
  Package, 
  Box,
  AlertCircle,
  ChevronRight,
  RotateCcw,
  ShieldCheck,
  Bell,
  BellOff,
  Download,
  Filter,
  ChevronDown,
  Plus,
  Minus,
  BookOpen,
  LayoutGrid
} from 'lucide-react';
import { Stock, Branch, User, InventoryItem, UserRole, StockMovement } from '../types';

interface InventoryProps {
  stocks: Stock[];
  setStocks: React.Dispatch<React.SetStateAction<Stock[]>>;
  branch: Branch;
  user: User;
  items: InventoryItem[];
  notify: (msg: string, type?: 'success' | 'error' | 'info') => void;
  showModal: (config: any) => void;
  recordMovement: (m: Omit<StockMovement, 'id' | 'date' | 'operator'>) => void;
}

const Inventory: React.FC<InventoryProps> = ({ 
  stocks, setStocks, branch, user, items, notify, showModal, recordMovement 
}) => {
  const [searchTerm, setSearchTerm] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('All');
  const [isInitMode, setIsInitMode] = useState(false);
  const [isThresholdMode, setIsThresholdMode] = useState(false);
  
  const [tempValues, setTempValues] = useState<Record<string, number>>({});
  const [tempEnabled, setTempEnabled] = useState<Record<string, boolean>>({});

  const isMaster = user.role === UserRole.MASTER;
  const canModify = isMaster || user.role === UserRole.ADMIN;

  const filteredItems = useMemo(() => {
    return items
      .filter(item => {
        if (['Certificate', 'Account'].includes(item.category)) return false;
        const matchesSearch = item.name.toLowerCase().includes(searchTerm.toLowerCase()) || 
                              item.sku.toLowerCase().includes(searchTerm.toLowerCase());
        const matchesCategory = categoryFilter === 'All' || item.category === categoryFilter;
        return matchesSearch && matchesCategory;
      })
      .sort((a, b) => {
        const orderA = a.sortOrder ?? 999;
        const orderB = b.sortOrder ?? 999;
        if (orderA !== orderB) return orderA - orderB;
        return a.sku.localeCompare(b.sku);
      });
  }, [items, searchTerm, categoryFilter]);

  const toggleInitMode = () => {
    if (isThresholdMode) setIsThresholdMode(false);
    if (!isInitMode) {
      const currentValues: Record<string, number> = {};
      filteredItems.forEach(item => {
        const s = stocks.find(s => s.branchId === branch.id && s.itemId === item.id);
        currentValues[item.id] = s?.quantity || 0;
      });
      setTempValues(currentValues);
    }
    setIsInitMode(!isInitMode);
  };

  const toggleThresholdMode = () => {
    if (isInitMode) setIsInitMode(false);
    if (!isThresholdMode) {
      const currentThresholds: Record<string, number> = {};
      const currentEnabled: Record<string, boolean> = {};
      filteredItems.forEach(item => {
        const s = stocks.find(s => s.branchId === branch.id && s.itemId === item.id);
        currentThresholds[item.id] = s?.minThreshold ?? 10;
        currentEnabled[item.id] = s?.isThresholdEnabled ?? true;
      });
      setTempValues(currentThresholds);
      setTempEnabled(currentEnabled);
    }
    setIsThresholdMode(!isThresholdMode);
  };

  const updateTempValue = (itemId: string, val: number) => {
    setTempValues(prev => ({ ...prev, [itemId]: Math.max(0, val) }));
  };

  const handleInitSubmit = () => {
    showModal({
      title: isMaster ? "校區庫存直接修訂" : "數據初始化驗證",
      message: isMaster ? "作為校長，您正嘗試直接修改校區庫存基準。此操作將同步至雲端並產生異動標記。請輸入個人密碼執行：" : "此操作將會「強制重置」目前校區的所有庫庫存數量。請確認後輸入密碼執行：",
      inputType: 'password',
      confirmLabel: '執行同步',
      onConfirm: (password: string) => {
        if (password === user.password) {
          setStocks(prev => {
            const next = prev.map(s => {
              if (s.branchId === branch.id && tempValues[s.itemId] !== undefined) {
                const newQty = tempValues[s.itemId];
                if (newQty !== s.quantity) {
                  recordMovement({
                    branchId: branch.id, itemId: s.itemId, type: 'Stocktake',
                    change: newQty - s.quantity, resultQty: newQty, note: isMaster ? "校長直接修訂" : "批量初始化"
                  });
                }
                return { ...s, quantity: newQty };
              }
              return s;
            });
            return next;
          });
          notify("庫存同步成功", "success");
          setIsInitMode(false);
        } else {
          notify("驗證碼錯誤", "error");
        }
      }
    });
  };

  const handleThresholdSubmit = () => {
    setStocks(prev => {
      const next = prev.map(s => {
        if (s.branchId === branch.id && tempValues[s.itemId] !== undefined) {
          return { 
            ...s, 
            minThreshold: tempValues[s.itemId],
            isThresholdEnabled: tempEnabled[s.itemId] ?? true
          };
        }
        return s;
      });
      return next;
    });
    notify("預警設定已更新並同步雲端", "success");
    setIsThresholdMode(false);
  };

  const handleExportCSV = () => {
    if (filteredItems.length === 0) return;
    const now = new Date();
    const dateStr = `${now.getFullYear()}-${(now.getMonth() + 1).toString().padStart(2, '0')}-${now.getDate().toString().padStart(2, '0')}`;
    const filename = `截時 （${dateStr}）的庫存報告.csv`;
    
    const headers = ["物資名稱", "SKU", "分類", "庫存量", "預警值", "預警狀態"];
    const rows = filteredItems.map(item => {
      const s = stocks.find(s => s.branchId === branch.id && s.itemId === item.id);
      const qty = s?.quantity || 0;
      const threshold = s?.minThreshold ?? 10;
      const enabled = s?.isThresholdEnabled ?? true;
      return [
        `"${item.name}"`,
        `"${item.sku}"`,
        `"${item.category}"`,
        qty,
        threshold,
        enabled ? "已啟用" : "已關閉"
      ].join(",");
    });
    
    const csvContent = "\uFEFF" + [headers.join(","), ...rows].join("\n");
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const link = document.createElement("a");
    link.href = URL.createObjectURL(blob);
    link.download = filename;
    link.click();
    notify(`庫存報告匯出成功`, "success");
  };

  const categories = useMemo(() => {
    const cats = new Set(items.map(i => i.category));
    cats.delete('Certificate');
    cats.delete('Account');
    return ['All', ...Array.from(cats)];
  }, [items]);

  return (
    <div className="space-y-6 animate-in fade-in duration-700">
      <div className="bg-white dark:bg-dark-card p-6 md:p-8 rounded-[2.5rem] md:rounded-[3rem] border-2 dark:border-dark-border shadow-2xl space-y-6 md:space-y-8">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-6">
          <div className="flex items-center space-x-4">
            <div className="p-3 bg-brand-blue/10 rounded-2xl text-brand-blue shadow-inner"><Package className="w-7 h-7" /></div>
            <div>
              <h2 className="text-lg md:text-xl font-black text-gray-900 dark:text-gray-100 leading-none">實時庫存清單</h2>
              <p className="text-[10px] text-gray-500 dark:text-gray-400 font-black uppercase tracking-widest mt-2">{branch.name} • 現量監控</p>
            </div>
          </div>
          
          <div className="grid grid-cols-2 sm:flex sm:flex-wrap items-center gap-2 md:gap-3">
            <button 
              onClick={handleExportCSV}
              className="px-4 py-3 bg-gray-900 dark:bg-gray-100 dark:text-gray-900 text-white rounded-2xl font-black text-[10px] md:text-xs flex items-center justify-center space-x-2 shadow-lg hover:bg-brand-teal hover:text-white transition-all active:scale-95"
            >
              <Download className="w-3.5 h-3.5" />
              <span>匯出報告</span>
            </button>
            
            {canModify && (
              <>
                <button 
                  onClick={toggleThresholdMode}
                  className={`px-4 py-3 rounded-2xl font-black text-[10px] md:text-xs flex items-center justify-center space-x-2 transition-all active:scale-95 ${isThresholdMode ? 'bg-brand-pink text-white shadow-lg' : 'bg-white dark:bg-dark-bg border-2 dark:border-dark-border text-gray-500 hover:border-brand-pink hover:text-brand-pink'}`}
                >
                  <Bell className="w-3.5 h-3.5" />
                  <span>預警設定</span>
                </button>
                <button 
                  onClick={toggleInitMode}
                  className={`col-span-2 sm:col-auto px-4 py-3 rounded-2xl font-black text-[10px] md:text-xs flex items-center justify-center space-x-2 transition-all active:scale-95 ${isInitMode ? 'bg-brand-yellow text-gray-900 shadow-lg' : 'bg-white dark:bg-dark-bg border-2 dark:border-dark-border text-gray-500 hover:border-brand-yellow hover:text-brand-yellow'}`}
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  <span>基準修訂</span>
                </button>
              </>
            )}
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          <div className="relative md:col-span-2">
            <Search className="absolute left-4 top-1/2 -translate-y-1/2 w-5 h-5 text-gray-300" />
            <input 
              type="text" 
              placeholder="搜尋名稱或 SKU..." 
              className="w-full pl-12 pr-5 py-3.5 bg-gray-50 dark:bg-dark-bg border-2 border-gray-100 dark:border-dark-border rounded-2xl text-sm font-bold outline-none focus:ring-4 focus:ring-brand-blue/5 transition-all shadow-inner dark:text-gray-100"
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
            />
          </div>
          <div className="relative">
            <Filter className="absolute left-4 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-300" />
            <select 
              className="w-full pl-11 pr-10 py-3.5 bg-gray-50 dark:bg-dark-bg border-2 border-gray-100 dark:border-dark-border rounded-2xl text-xs font-black uppercase tracking-widest outline-none appearance-none cursor-pointer dark:text-gray-100"
              value={categoryFilter}
              onChange={(e) => setCategoryFilter(e.target.value)}
            >
              {categories.map(c => <option key={c} value={c}>{c === 'All' ? '全部類別' : c}</option>)}
            </select>
            <ChevronDown className="absolute right-4 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-400 pointer-events-none" />
          </div>
        </div>
      </div>

      {/* Desktop Table View */}
      <div className="hidden lg:block bg-white dark:bg-dark-card rounded-[3rem] border-2 dark:border-dark-border shadow-2xl overflow-hidden animate-in slide-in-from-bottom-6 duration-700">
        <div className="overflow-x-auto">
          <table className="w-full text-left">
            <thead className="bg-gray-50/50 dark:bg-dark-bg/40 text-gray-500 dark:text-gray-400 text-[10px] font-black uppercase tracking-[0.2em] border-b-2 dark:border-dark-border">
              <tr>
                <th className="px-10 py-5">教材物資描述</th>
                <th className="px-10 py-5 text-center">狀態標籤</th>
                <th className="px-10 py-5 text-center">實時存量</th>
                <th className="px-10 py-5 text-right">校區預警</th>
              </tr>
            </thead>
            <tbody className="divide-y-2 divide-gray-100 dark:divide-dark-border">
              {filteredItems.map((item) => {
                const s = stocks.find(s => s.branchId === branch.id && s.itemId === item.id);
                const qty = s?.quantity || 0;
                const threshold = s?.minThreshold ?? 10;
                const isEnabled = s?.isThresholdEnabled ?? true;
                const isLow = isEnabled && qty < threshold;

                return (
                  <tr key={item.id} className="hover:bg-gray-50/30 dark:hover:bg-dark-bg/20 transition-all group">
                    <td className="px-10 py-6">
                      <div className="flex items-center space-x-4">
                        <div className={`w-12 h-12 rounded-2xl flex items-center justify-center shadow-inner transition-colors ${isLow ? 'bg-brand-pink/10 text-brand-pink' : 'bg-gray-100 dark:bg-dark-bg text-gray-400 group-hover:bg-brand-blue group-hover:text-white'}`}>
                          <Box className="w-6 h-6" />
                        </div>
                        <div>
                          <p className="font-black text-gray-900 dark:text-gray-100 text-base tracking-tight leading-tight">{item.name}</p>
                          <p className="text-[10px] font-black text-gray-400 uppercase tracking-widest mt-1">{item.sku}</p>
                        </div>
                      </div>
                    </td>
                    <td className="px-10 py-6 text-center">
                      <span className={`px-3 py-1.5 rounded-xl text-[9px] font-black uppercase tracking-widest ${isLow ? 'bg-brand-pink/10 text-brand-pink' : 'bg-brand-teal/10 text-brand-teal'}`}>
                        {isLow ? '庫存偏低' : '存量正常'}
                      </span>
                    </td>
                    <td className="px-10 py-6 text-center">
                      {isInitMode ? (
                        <div className="inline-flex items-center bg-gray-100 dark:bg-dark-bg rounded-xl border-2 border-brand-yellow/30 p-1">
                          <input 
                            type="number" 
                            className="w-16 bg-transparent text-center font-black text-lg outline-none dark:text-gray-100"
                            value={tempValues[item.id] ?? 0}
                            onChange={(e) => updateTempValue(item.id, parseInt(e.target.value) || 0)}
                          />
                        </div>
                      ) : (
                        <span className={`text-2xl font-black tabular-nums tracking-tighter ${isLow ? 'text-brand-pink' : 'text-gray-900 dark:text-gray-100'}`}>{qty}</span>
                      )}
                    </td>
                    <td className="px-10 py-6 text-right">
                      {isThresholdMode ? (
                        <div className="flex items-center justify-end space-x-3">
                           <button 
                            onClick={() => setTempEnabled({...tempEnabled, [item.id]: !tempEnabled[item.id]})}
                            className={`p-2 rounded-xl transition-all ${tempEnabled[item.id] ? 'bg-brand-blue text-white shadow-lg' : 'bg-gray-100 dark:bg-dark-bg text-gray-400'}`}
                           >
                             {tempEnabled[item.id] ? <Bell className="w-4 h-4" /> : <BellOff className="w-4 h-4" />}
                           </button>
                           <input 
                            type="number" 
                            className="w-16 p-2 bg-gray-50 dark:bg-dark-bg border-2 border-brand-pink/20 rounded-xl text-center font-black text-sm outline-none dark:text-gray-100"
                            value={tempValues[item.id] ?? 10}
                            onChange={(e) => updateTempValue(item.id, parseInt(e.target.value) || 0)}
                           />
                        </div>
                      ) : (
                        <div className="flex items-center justify-end space-x-2 text-gray-400">
                          {isEnabled ? (
                            <>
                              <AlertCircle className={`w-3.5 h-3.5 ${isLow ? 'text-brand-pink animate-pulse' : 'text-gray-300'}`} />
                              <span className="text-[10px] font-black uppercase tracking-widest">閾值: {threshold}</span>
                            </>
                          ) : (
                            <span className="text-[9px] font-black uppercase tracking-widest italic opacity-50">預警已關閉</span>
                          )}
                        </div>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      {/* Mobile Card View (優化觸控與資訊密度) */}
      <div className="lg:hidden space-y-4 px-1">
        {filteredItems.map((item) => {
          const s = stocks.find(s => s.branchId === branch.id && s.itemId === item.id);
          const qty = s?.quantity || 0;
          const threshold = s?.minThreshold ?? 10;
          const isEnabled = s?.isThresholdEnabled ?? true;
          const isLow = isEnabled && qty < threshold;
          const isEditing = isInitMode || isThresholdMode;
          const currentEditValue = tempValues[item.id] ?? (isInitMode ? qty : threshold);

          return (
            <div key={item.id} className={`bg-white dark:bg-dark-card rounded-[2.5rem] border-2 shadow-xl p-5 transition-all relative overflow-hidden group ${isLow && !isEditing ? 'border-brand-pink ring-4 ring-brand-pink/5' : isEditing ? 'border-brand-blue ring-4 ring-brand-blue/5' : 'dark:border-dark-border'}`}>
              <div className="flex justify-between items-start mb-4">
                <div className="flex items-center space-x-3">
                  <div className={`p-3 rounded-2xl shadow-inner ${isLow ? 'bg-brand-pink/10 text-brand-pink' : 'bg-gray-100 dark:bg-dark-bg text-gray-400'}`}>
                    {item.category === 'Equipment' ? <Package className="w-5 h-5" /> : <BookOpen className="w-5 h-5" />}
                  </div>
                  <div className="min-w-0">
                    <h3 className="font-black text-gray-900 dark:text-gray-100 text-sm leading-tight truncate pr-4">{item.name}</h3>
                    <p className="text-[9px] font-black text-gray-400 uppercase tracking-widest mt-0.5">{item.sku}</p>
                  </div>
                </div>
                {!isEditing && (
                  <span className={`px-2.5 py-1 rounded-lg text-[8px] font-black uppercase tracking-widest whitespace-nowrap shadow-sm ${isLow ? 'bg-brand-pink text-white' : 'bg-brand-teal text-white'}`}>
                    {isLow ? '低庫存' : '正常'}
                  </span>
                )}
                {isThresholdMode && (
                  <button 
                    onClick={() => setTempEnabled({...tempEnabled, [item.id]: !tempEnabled[item.id]})}
                    className={`p-2 rounded-xl shadow-md transition-all ${tempEnabled[item.id] ? 'bg-brand-blue text-white' : 'bg-gray-100 dark:bg-dark-bg text-gray-400'}`}
                  >
                    {tempEnabled[item.id] ? <Bell className="w-4 h-4" /> : <BellOff className="w-4 h-4" />}
                  </button>
                )}
              </div>

              {!isEditing ? (
                <div className="flex items-end justify-between mt-6">
                  <div className="space-y-1">
                    <p className="text-[9px] font-black text-gray-400 uppercase tracking-widest flex items-center">
                      <LayoutGrid className="w-2.5 h-2.5 mr-1" /> {item.category}
                    </p>
                    {isEnabled ? (
                      <p className={`text-[10px] font-black uppercase ${isLow ? 'text-brand-pink' : 'text-gray-400'}`}>
                        預警閾值: {threshold}
                      </p>
                    ) : (
                      <p className="text-[10px] font-black text-gray-300 uppercase italic">預警已關閉</p>
                    )}
                  </div>
                  <div className="text-right">
                    <p className="text-[9px] font-black text-gray-400 uppercase tracking-widest mb-1">目前存量</p>
                    <p className={`text-4xl font-black tabular-nums tracking-tighter ${isLow ? 'text-brand-pink' : 'text-gray-900 dark:text-gray-100'}`}>{qty}</p>
                  </div>
                </div>
              ) : (
                <div className="mt-4 space-y-3">
                   <p className="text-[10px] font-black text-gray-400 uppercase tracking-widest text-center">
                     {isInitMode ? '修訂基準現量' : '調整預警閾值'}
                   </p>
                   <div className="flex items-center justify-between bg-gray-50 dark:bg-dark-bg/50 p-2 rounded-3xl border-2 dark:border-dark-border">
                    <button 
                      onClick={() => updateTempValue(item.id, currentEditValue - 1)}
                      className="w-14 h-14 flex items-center justify-center bg-white dark:bg-dark-card text-gray-900 dark:text-gray-100 rounded-2xl shadow-md active:scale-90 transition-all border dark:border-dark-border"
                    >
                      <Minus className="w-6 h-6" />
                    </button>
                    
                    <div className="flex-1 px-4 text-center">
                      <input 
                        type="number" 
                        className="w-full bg-transparent text-center font-black text-3xl outline-none text-brand-blue"
                        value={currentEditValue} 
                        onChange={(e) => updateTempValue(item.id, parseInt(e.target.value) || 0)} 
                      />
                    </div>

                    <button 
                      onClick={() => updateTempValue(item.id, currentEditValue + 1)}
                      className="w-14 h-14 flex items-center justify-center bg-brand-blue text-white rounded-2xl shadow-lg active:scale-90 transition-all"
                    >
                      <Plus className="w-6 h-6" />
                    </button>
                  </div>
                </div>
              )}
            </div>
          );
        })}
        {filteredItems.length === 0 && (
          <div className="py-24 text-center text-gray-300 italic font-black text-sm uppercase tracking-widest border-2 border-dashed border-gray-100 dark:border-dark-border rounded-[2.5rem]">
            未找到符合的教材物資
          </div>
        )}
      </div>

      {(isInitMode || isThresholdMode) && (
        <div className="fixed bottom-10 left-1/2 -translate-x-1/2 z-[100] animate-in slide-in-from-bottom-10 duration-500 w-[90%] max-w-md">
          <div className="bg-gray-900 dark:bg-gray-100 text-white dark:text-gray-900 px-6 md:px-8 py-4 md:py-5 rounded-[2rem] md:rounded-[2.5rem] shadow-2xl flex flex-col md:flex-row items-center justify-between gap-4 border-4 border-white dark:border-dark-bg">
            <div className="flex items-center space-x-3">
              <div className={`p-2 rounded-xl ${isInitMode ? 'bg-brand-yellow text-gray-900' : 'bg-brand-pink text-white'}`}>
                {isInitMode ? <ShieldCheck className="w-5 h-5" /> : <Bell className="w-5 h-5" />}
              </div>
              <div className="hidden sm:block">
                <p className="text-xs font-black uppercase tracking-widest leading-none">正在編輯模式中</p>
                <p className="text-[10px] font-bold opacity-60 mt-1">請點擊按鈕保存變更</p>
              </div>
              <p className="sm:hidden text-[10px] font-black uppercase tracking-widest">正在修訂模式</p>
            </div>
            <div className="flex items-center space-x-2 w-full md:w-auto">
              <button 
                onClick={() => { setIsInitMode(false); setIsThresholdMode(false); }}
                className="flex-1 md:flex-none px-4 py-2.5 rounded-xl font-black text-[10px] uppercase tracking-widest hover:bg-white/10 dark:hover:bg-black/5 transition-all text-center"
              >
                放棄
              </button>
              <button 
                onClick={isInitMode ? handleInitSubmit : handleThresholdSubmit}
                className={`flex-1 md:flex-none px-6 py-2.5 rounded-xl font-black text-[10px] uppercase tracking-widest shadow-lg hover:scale-105 active:scale-95 transition-all text-center ${isInitMode ? 'bg-brand-yellow text-gray-900' : 'bg-brand-pink text-white'}`}
              >
                保存變更
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default Inventory;
