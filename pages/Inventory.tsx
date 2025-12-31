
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
  ChevronDown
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
      <div className="bg-white dark:bg-dark-card p-8 rounded-[3rem] border-2 dark:border-dark-border shadow-2xl space-y-8">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-6">
          <div className="flex items-center space-x-4">
            <div className="p-3 bg-brand-blue/10 rounded-2xl text-brand-blue shadow-inner"><Package className="w-7 h-7" /></div>
            <div>
              <h2 className="text-xl font-black text-gray-900 dark:text-gray-100 leading-none">實時庫存清單</h2>
              <p className="text-[10px] text-gray-500 dark:text-gray-400 font-black uppercase tracking-widest mt-2">{branch.name} • 現量監控</p>
            </div>
          </div>
          
          <div className="flex flex-wrap items-center gap-3">
            <button 
              onClick={handleExportCSV}
              className="px-5 py-3 bg-gray-900 dark:bg-gray-100 dark:text-gray-900 text-white rounded-2xl font-black text-xs flex items-center space-x-2 shadow-lg hover:bg-brand-teal hover:text-white transition-all active:scale-95"
            >
              <Download className="w-4 h-4" />
              <span>匯出報告</span>
            </button>
            
            {canModify && (
              <>
                <button 
                  onClick={toggleThresholdMode}
                  className={`px-5 py-3 rounded-2xl font-black text-xs flex items-center space-x-2 transition-all active:scale-95 ${isThresholdMode ? 'bg-brand-pink text-white shadow-lg' : 'bg-white dark:bg-dark-bg border-2 dark:border-dark-border text-gray-500 hover:border-brand-pink hover:text-brand-pink'}`}
                >
                  <Bell className="w-4 h-4" />
                  <span>預警設定</span>
                </button>
                <button 
                  onClick={toggleInitMode}
                  className={`px-5 py-3 rounded-2xl font-black text-xs flex items-center space-x-2 transition-all active:scale-95 ${isInitMode ? 'bg-brand-yellow text-gray-900 shadow-lg' : 'bg-white dark:bg-dark-bg border-2 dark:border-dark-border text-gray-500 hover:border-brand-yellow hover:text-brand-yellow'}`}
                >
                  <RotateCcw className="w-4 h-4" />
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

      <div className="bg-white dark:bg-dark-card rounded-[3rem] border-2 dark:border-dark-border shadow-2xl overflow-hidden animate-in slide-in-from-bottom-6 duration-700">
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
                            onChange={(e) => setTempValues({...tempValues, [item.id]: parseInt(e.target.value) || 0})}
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
                            onChange={(e) => setTempValues({...tempValues, [item.id]: parseInt(e.target.value) || 0})}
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
          {filteredItems.length === 0 && (
            <div className="py-32 text-center text-gray-300 italic font-black text-sm uppercase tracking-widest border-t-2 dark:border-dark-border">
              目前清單下暫無符合項目的紀錄
            </div>
          )}
        </div>
      </div>

      {(isInitMode || isThresholdMode) && (
        <div className="fixed bottom-10 left-1/2 -translate-x-1/2 z-[100] animate-in slide-in-from-bottom-10 duration-500">
          <div className="bg-gray-900 dark:bg-gray-100 text-white dark:text-gray-900 px-8 py-5 rounded-[2.5rem] shadow-2xl flex items-center space-x-8 border-4 border-white dark:border-dark-bg">
            <div className="flex items-center space-x-3">
              <div className={`p-2 rounded-xl ${isInitMode ? 'bg-brand-yellow text-gray-900' : 'bg-brand-pink text-white'}`}>
                {isInitMode ? <ShieldCheck className="w-5 h-5" /> : <Bell className="w-5 h-5" />}
              </div>
              <div>
                <p className="text-xs font-black uppercase tracking-widest leading-none">正在編輯模式中</p>
                <p className="text-[10px] font-bold opacity-60 mt-1">變更僅在點擊確認後生效並同步雲端</p>
              </div>
            </div>
            <div className="flex items-center space-x-3">
              <button 
                onClick={() => { setIsInitMode(false); setIsThresholdMode(false); }}
                className="px-6 py-2.5 rounded-xl font-black text-xs uppercase tracking-widest hover:bg-white/10 dark:hover:bg-black/5 transition-all"
              >
                放棄修改
              </button>
              <button 
                onClick={isInitMode ? handleInitSubmit : handleThresholdSubmit}
                className={`px-8 py-2.5 rounded-xl font-black text-xs uppercase tracking-widest shadow-lg hover:scale-105 active:scale-95 transition-all ${isInitMode ? 'bg-brand-yellow text-gray-900' : 'bg-brand-pink text-white'}`}
              >
                確認並保存變更
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default Inventory;
