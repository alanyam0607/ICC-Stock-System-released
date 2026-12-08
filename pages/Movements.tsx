import React, { useState, useMemo } from 'react';
import { 
  History, Search, Download, Calendar, ArrowUpRight, ArrowDownRight, 
  User as UserIcon, Tag, MapPin, ClipboardList, XCircle, Trash2, AlertTriangle,
  Clock, MessageSquare, Hash, Link2, Scale
} from 'lucide-react';
import { StockMovement, InventoryItem, User, UserRole, Branch, Stock } from '../types';
import { CustomSelect, CustomDatePicker } from '../components/UI';
import { supabase, handleSupabaseError } from '../supabase';
import { StockReconciliationModal } from '../components/StockReconciliationModal';
import { verifyPortalPassword } from '../lib/portalSessionClient';
import { canViewStockMovements } from '../lib/stockMovementAccess';

interface MovementsProps {
  movements: StockMovement[];
  setMovements?: React.Dispatch<React.SetStateAction<StockMovement[]>>;
  items: InventoryItem[];
  user: User;
  notify: (msg: string, type?: 'success' | 'error' | 'info') => void;
  showModal: (config: any) => void;
  branches: Branch[];
  stocks?: Stock[];
  setStocks?: React.Dispatch<React.SetStateAction<Stock[]>> | ((newStocks: Stock[] | ((prev: Stock[]) => Stock[])) => void);
  branch?: Branch;
}

const parseDateString = (str: string) => {
  if (!str) return new Date(0);
  
  // 處理 ISO 格式 (YYYY-MM-DDTHH:mm:ss.sssZ)
  if (str.includes('-') && (str.includes('T') || str.includes(':'))) {
    const d = new Date(str);
    return isNaN(d.getTime()) ? new Date(0) : d;
  }
  
  // 處理純日期 ISO 格式 (YYYY-MM-DD)
  if (str.includes('-')) {
    const parts = str.split('-');
    if (parts.length === 3) {
      if (parts[0].length === 4) { // YYYY-MM-DD
        return new Date(parseInt(parts[0]), parseInt(parts[1]) - 1, parseInt(parts[2]));
      }
    }
  }

  // 處理舊格式 (DD/MM/YYYY HH:mm:ss)
  const parts = str.split(' ');
  const datePart = parts[0];
  const timePart = parts[1];
  
  const dParts = datePart.split('/');
  if (dParts.length === 3) {
    const d = parseInt(dParts[0]);
    const m = parseInt(dParts[1]);
    const y = parseInt(dParts[2]);
    const date = new Date(y, m - 1, d);
    
    if (timePart) {
      const tParts = timePart.split(':');
      if (tParts.length >= 2) {
        date.setHours(parseInt(tParts[0]));
        date.setMinutes(parseInt(tParts[1]));
        if (tParts[2]) date.setSeconds(parseInt(tParts[2]));
      }
    }
    return date;
  }
  return new Date(0);
};

const formatDateDisplay = (dateStr: string) => {
  if (!dateStr) return { date: '-', time: '' };
  
  // 預先檢查是否已經是正確格式且不含 T/Z
  if (dateStr.includes('/') && dateStr.includes(':') && !dateStr.includes('T')) {
    const parts = dateStr.split(' ');
    return { date: parts[0], time: parts[1] || '' };
  }

  const d = parseDateString(dateStr);
  if (d.getTime() === 0) {
    const parts = dateStr.split(' ');
    return { date: parts[0] || '-', time: parts[1] || '' };
  }

  const day = String(d.getDate()).padStart(2, '0');
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const year = d.getFullYear();
  const hours = String(d.getHours()).padStart(2, '0');
  const minutes = String(d.getMinutes()).padStart(2, '0');
  const seconds = String(d.getSeconds()).padStart(2, '0');

  return {
    date: `${day}/${month}/${year}`,
    time: `${hours}:${minutes}:${seconds}`
  };
};

// 輔助函數：從備註中提取單號並返回乾淨的備註
const extractReferenceId = (note?: string) => {
  if (!note) return { refId: null, cleanNote: '' };
  
  // 匹配 (INV-xxxx), INV-xxxx, (#MAT-xxxx), (MAT-xxxx) 等格式
  const refPattern = /\((INV-[\w-]+)\)|(INV-[\w-]+)|\((#?[\w-]+)\)|(#[\w-]+)/i;
  const match = note.match(refPattern);
  
  if (match) {
    const refId = match[1] || match[2] || match[3] || match[4];
    const cleanNote = note.replace(refPattern, '').replace(/\(\s*\)/g, '').trim();
    return { refId: refId.startsWith('#') ? refId.substring(1) : refId, cleanNote };
  }
  
  return { refId: null, cleanNote: note };
};

const isIdMatchHelper = (id1: any, id2: any): boolean => {
  if (!id1 || !id2) return false;
  const s1 = String(id1).toLowerCase().trim().replace(/^item-/, '').replace(/^branch-/, '');
  const s2 = String(id2).toLowerCase().trim().replace(/^item-/, '').replace(/^branch-/, '');
  return s1 === s2;
};

const MovementsWorkspace: React.FC<MovementsProps> = ({
  movements, setMovements, items, user, notify, showModal, branches, stocks = [], setStocks, branch 
}) => {
  const [searchTerm, setSearchTerm] = useState('');
  const [typeFilter, setTypeFilter] = useState('All');
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');
  const [branchFilter, setBranchFilter] = useState(user.role === UserRole.MASTER ? 'All' : user.branchId);
  const [currentPage, setCurrentPage] = useState(1);
  const [isReconcileOpen, setIsReconcileOpen] = useState(false);
  const itemsPerPage = 50;

  const isMaster = user.role === UserRole.MASTER;
  const currentBranchObj = branch || branches.find(b => isIdMatchHelper(b.id, user.branchId)) || branches[0] || { id: 'main', name: '總校' };

  // 計算目前範圍的差異品項數
  const quickDiscrepancyCount = useMemo(() => {
    if (!stocks || stocks.length === 0) return 0;
    const targetBranches = (isMaster && branchFilter === 'All') 
      ? branches 
      : [branches.find(b => isIdMatchHelper(b.id, branchFilter)) || currentBranchObj];
    
    let count = 0;
    targetBranches.forEach(b => {
      items.forEach(item => {
        if (['Account', 'Certificate', 'Non-Stock', 'Exam'].includes(item.category)) return;
        const sQty = stocks.find(s => isIdMatchHelper(s.branchId, b.id) && isIdMatchHelper(s.itemId, item.id))?.quantity || 0;
        const mSum = movements
          .filter(m => isIdMatchHelper(m.branchId, b.id) && isIdMatchHelper(m.itemId, item.id))
          .reduce((acc, m) => acc + (Number(m.change) || 0), 0);
        if (sQty !== mSum) count++;
      });
    });
    return count;
  }, [stocks, movements, items, isMaster, branchFilter, branches, currentBranchObj]);

  const filteredMovements = useMemo(() => {
    setCurrentPage(1); // Reset to first page when filters change
    return movements
      .filter(m => {
        const targetBranch = user.role === UserRole.MASTER ? branchFilter : user.branchId;
        if (targetBranch !== 'All' && m.branchId !== targetBranch) return false;
        const mDate = parseDateString(m.date);
        if (startDate) { const sDate = parseDateString(startDate); if (mDate < sDate) return false; }
        if (endDate) { const eDate = parseDateString(endDate); if (mDate > eDate) return false; }
        if (typeFilter !== 'All' && m.type !== typeFilter) return false;
        const item = items.find(i => i.id === m.itemId);
        return item?.name.toLowerCase().includes(searchTerm.toLowerCase()) || 
               m.note?.toLowerCase().includes(searchTerm.toLowerCase()) ||
               m.operator.toLowerCase().includes(searchTerm.toLowerCase());
      })
      .sort((a, b) => {
        const timeA = parseDateString(a.date).getTime();
        const timeB = parseDateString(b.date).getTime();
        return timeB - timeA;
      });
  }, [movements, items, user, searchTerm, typeFilter, branchFilter, startDate, endDate]);

  const totalPages = Math.ceil(filteredMovements.length / itemsPerPage);
  const paginatedMovements = useMemo(() => {
    const startIndex = (currentPage - 1) * itemsPerPage;
    return filteredMovements.slice(startIndex, startIndex + itemsPerPage);
  }, [filteredMovements, currentPage]);

  const handleDeleteRecord = (mId: string) => {
    if (!isMaster) return;
    showModal({
      title: "確認刪除紀錄",
      message: "此操作將永久移除該條異動紀錄，且無法撤銷。確定繼續？",
      confirmLabel: "確認移除",
      onConfirm: async () => {
        const { error } = await supabase.from('stock_movements').delete().eq('id', mId);
        if (!handleSupabaseError(error, notify)) {
          if (setMovements) setMovements(prev => prev.filter(m => m.id !== mId));
          notify("紀錄已刪除", "success");
        }
      }
    });
  };

  const handleClearAllRecords = () => {
    if (!isMaster) return;
    showModal({
      title: "⚠️ 危險操作：清空所有紀錄",
      message: "您即將清空整個系統的所有歷史異動紀錄。這通常用於新學期重置。請輸入 Master 密碼以確認：",
      inputType: 'password',
      confirmLabel: "徹底清空",
      onConfirm: async (password: string) => {
        let verified = false;
        try { verified = await verifyPortalPassword(password); }
        catch (err: any) { notify(err?.message || '密碼驗證服務暫時無法連線，請稍後重試', 'error'); return false; }
        if (!verified) {
          notify("驗證失敗，操作已取消", "error");
          return;
        }
        const { error } = await supabase.from('stock_movements').delete().neq('id', '0');
        if (!handleSupabaseError(error, notify)) {
          if (setMovements) setMovements([]);
          notify("所有歷史紀錄已徹底清空", "success");
        }
      }
    });
  };

  const handleExportCSV = () => {
    if (filteredMovements.length === 0) return;
    const headers = ["日期", "項目", "分校", "關聯單號", "類型", "變動量", "操作人", "備註"];
    const rows = filteredMovements.map(m => {
      const { refId } = extractReferenceId(m.note);
      const { date, time } = formatDateDisplay(m.date);
      return [
        `${date} ${time}`, items.find(i => i.id === m.itemId)?.name || "未知", 
        branches.find(b => b.id === m.branchId)?.name || "未知", 
        refId || "N/A",
        m.type, m.change, m.operator, `"${m.note || ''}"`
      ].join(",");
    });
    const blob = new Blob(["\uFEFF" + [headers.join(","), ...rows].join("\n")], { type: 'text/csv;charset=utf-8;' });
    const link = document.createElement("a");
    link.href = URL.createObjectURL(blob);
    link.download = `ICanCode_Movements_${new Date().getTime()}.csv`;
    link.click();
    notify("異動流水帳匯出成功", "success");
  };

  const getTypeStyle = (type: string) => {
    switch(type) {
      case 'Restock': return 'bg-brand-teal/10 text-brand-teal border-brand-teal/20';
      case 'Sale': return 'bg-brand-blue/10 text-brand-blue border-brand-blue/20';
      case 'Stocktake': return 'bg-brand-yellow/10 text-brand-yellow border-brand-yellow/20';
      default: return 'bg-gray-100 text-gray-500 border-gray-200';
    }
  };

  return (
    <div className="space-y-6 animate-in fade-in duration-700 pb-20">
      <div className="bg-white dark:bg-dark-card p-6 md:p-8 rounded-[2.5rem] border-2 dark:border-dark-border shadow-xl space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-6">
          <div className="flex items-center space-x-4">
            <div className="p-3 bg-brand-blue/10 rounded-2xl text-brand-blue shadow-inner"><History className="w-7 h-7" /></div>
            <div>
              <h2 className="text-lg font-black text-gray-900 dark:text-gray-100 leading-none tracking-tight">變動流水帳</h2>
              <p className="text-[10px] text-gray-500 dark:text-gray-400 font-black uppercase tracking-[0.15em] mt-1.5">追蹤所有物資進出紀錄</p>
            </div>
          </div>
          <div className="flex flex-wrap items-center space-x-2 w-full sm:w-auto">
            <button 
              onClick={() => setIsReconcileOpen(true)} 
              className="flex-1 sm:flex-none px-4 py-2.5 bg-brand-blue/10 hover:bg-brand-blue text-brand-blue hover:text-white rounded-xl text-[10px] font-black transition-all flex items-center justify-center space-x-2 shadow-sm border border-brand-blue/20 active:scale-95 uppercase tracking-widest"
              title="將流水帳加減累計數與實體庫存總數核對並雙向對齊"
            >
              <Scale className="w-3.5 h-3.5" />
              <span>流水與庫存對帳</span>
              {quickDiscrepancyCount > 0 && (
                <span className="px-1.5 py-0.2 bg-amber-500 text-white rounded-full text-[9px] font-black">
                  {quickDiscrepancyCount}
                </span>
              )}
            </button>
            {isMaster && (
              <button onClick={handleClearAllRecords} className="flex-1 sm:flex-none px-4 py-2.5 bg-brand-pink/10 text-brand-pink rounded-xl text-[10px] font-black hover:bg-brand-pink hover:text-white transition-all flex items-center justify-center space-x-2 shadow-sm border border-brand-pink/20">
                <AlertTriangle className="w-3.5 h-3.5" />
                <span className="uppercase tracking-widest">清空</span>
              </button>
            )}
            <button onClick={handleExportCSV} className="flex-1 sm:flex-none px-4 py-2.5 bg-gray-900 dark:bg-gray-100 dark:text-gray-900 text-white rounded-xl text-[10px] font-black hover:bg-brand-teal hover:text-white transition-all flex items-center justify-center space-x-2 shadow-lg active:scale-95 uppercase tracking-widest">
              <Download className="w-3.5 h-3.5" />
              <span>匯出</span>
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-4 pt-6 border-t-2 dark:border-dark-border">
          <div className="relative">
            <label className="block text-[11px] font-black uppercase tracking-[0.1em] text-gray-500 dark:text-gray-400 mb-2.5 ml-1">搜尋項目/備註</label>
            <div className="relative h-[50px]">
              <Search className="absolute left-5 top-1/2 -translate-y-1/2 w-5 h-5 text-gray-400 dark:text-gray-600" />
              <input 
                type="text" 
                placeholder="關鍵字..." 
                className="w-full h-full pl-14 pr-5 py-3.5 bg-gray-50 dark:bg-dark-bg/50 border-2 border-gray-100 dark:border-dark-border rounded-2xl text-sm focus:ring-4 focus:ring-brand-blue/10 focus:border-brand-blue outline-none transition-all font-bold dark:text-gray-100 shadow-sm hover-lift" 
                value={searchTerm} 
                onChange={(e) => setSearchTerm(e.target.value)} 
              />
            </div>
          </div>
          <CustomSelect label="變動類型" options={[{ value: 'All', label: '全部類型' }, { value: 'Restock', label: '進貨' }, { value: 'Transfer In', label: '轉入' }, { value: 'Transfer Out', label: '轉出' }, { value: 'Sale', label: '銷售' }, { value: 'Stocktake', label: '盤點修正' }]} value={typeFilter} onChange={setTypeFilter} />
          {user.role === UserRole.MASTER && <CustomSelect label="篩選校區" options={[{ value: 'All', label: '全港校區' }, ...branches.map(b => ({ value: b.id, label: b.name }))]} value={branchFilter} onChange={setBranchFilter} />}
          <CustomDatePicker label="起始日期" value={startDate} onChange={setStartDate} />
          <CustomDatePicker label="結束日期" value={endDate} onChange={setEndDate} />
        </div>
      </div>

      {/* Desktop Table View */}
      <div className="hidden lg:block bg-white dark:bg-dark-card rounded-[3rem] border-2 dark:border-dark-border shadow-2xl overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left">
            <thead className="bg-gray-50/50 dark:bg-dark-bg/40 text-gray-500 dark:text-gray-400 text-[10px] uppercase tracking-widest border-b-2 dark:border-dark-border">
              <tr>
                <th className="px-8 py-3 font-black">時間</th>
                <th className="px-8 py-3 font-black">品項描述與備註</th>
                <th className="px-8 py-3 font-black text-center">關聯單號</th>
                {user.role === UserRole.MASTER && <th className="px-8 py-3 font-black">分校</th>}
                <th className="px-8 py-3 font-black text-center">變動量</th>
                <th className="px-8 py-3 font-black text-right">操作人</th>
              </tr>
            </thead>
            <tbody className="divide-y-2 divide-gray-100 dark:divide-dark-border">
              {paginatedMovements.map((m) => {
                const { refId, cleanNote } = extractReferenceId(m.note);
                return (
                  <tr key={m.id} className="hover:bg-gray-50/30 dark:hover:bg-dark-bg/30 transition-colors group">
                    <td className="px-8 py-4 text-[10px] text-gray-500 dark:text-gray-400 font-bold tabular-nums leading-snug">
                      {formatDateDisplay(m.date).date} <br/> 
                      <span className="opacity-50">{formatDateDisplay(m.date).time}</span>
                    </td>
                    <td className="px-8 py-4">
                      <p className="font-black text-gray-900 dark:text-gray-100 text-sm leading-tight">{items.find(i => i.id === m.itemId)?.name || "已刪除品項"}</p>
                      <div className="flex flex-wrap items-center gap-2 mt-1.5">
                        <p className={`text-[9px] font-black uppercase tracking-wider px-2 py-0.5 rounded border inline-block shrink-0 ${getTypeStyle(m.type)}`}>{m.type}</p>
                        {cleanNote && (
                          <p className="text-[10px] text-gray-400 font-bold italic truncate max-w-[250px]">
                            「{cleanNote}」
                          </p>
                        )}
                      </div>
                    </td>
                    <td className="px-8 py-4 text-center">
                      {refId ? (
                        <div className="inline-flex items-center gap-1.5 px-3 py-1 bg-brand-blue/5 border border-brand-blue/20 rounded-xl text-[10px] font-black text-brand-blue uppercase font-mono shadow-sm">
                          <Hash className="w-2.5 h-2.5" />
                          {refId}
                        </div>
                      ) : (
                        <span className="text-[10px] font-black text-gray-300 uppercase tracking-widest">N/A</span>
                      )}
                    </td>
                    {user.role === UserRole.MASTER && (
                      <td className="px-8 py-4 text-[10px] font-black text-gray-400 uppercase tracking-tighter">
                        {branches.find(b => b.id === m.branchId)?.name}
                      </td>
                    )}
                    <td className="px-8 py-4 text-center">
                      <span className={`text-xl font-black tabular-nums ${m.change > 0 ? 'text-brand-teal' : 'text-brand-pink'}`}>
                        {m.change > 0 ? `+${m.change}` : m.change}
                      </span>
                    </td>
                    <td className="px-8 py-4 text-right leading-tight">
                      <div className="flex items-center justify-end space-x-4">
                        <p className="text-xs font-black text-gray-800 dark:text-gray-200 uppercase">{m.operator}</p>
                        {isMaster && (
                          <button onClick={() => handleDeleteRecord(m.id)} className="p-2 text-gray-300 hover:text-red-500 transition-colors opacity-0 group-hover:opacity-100">
                            <Trash2 className="w-4 h-4" />
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      {/* Mobile Card View */}
      <div className="lg:hidden space-y-4">
        {paginatedMovements.map((m) => {
          const { refId, cleanNote } = extractReferenceId(m.note);
          return (
            <div key={m.id} className="bg-white dark:bg-dark-card rounded-[2rem] border-2 dark:border-dark-border shadow-lg p-5 animate-in slide-in-from-bottom-4 duration-300">
              <div className="flex justify-between items-start mb-4">
                <span className={`px-2.5 py-1 rounded-lg text-[9px] font-black uppercase tracking-widest border ${getTypeStyle(m.type)}`}>
                  {m.type === 'Restock' ? '進貨' : m.type === 'Sale' ? '銷售' : m.type === 'Stocktake' ? '修正' : m.type}
                </span>
                <div className="flex items-center space-x-1.5 text-gray-400">
                  <Clock className="w-3.5 h-3.5" />
                  <span className="text-[10px] font-black tabular-nums">
                    {formatDateDisplay(m.date).date} {formatDateDisplay(m.date).time}
                  </span>
                </div>
              </div>

              <div className="flex justify-between items-center mb-4">
                <div className="flex-1 mr-4 min-w-0">
                  <h3 className="font-black text-gray-900 dark:text-gray-100 text-base leading-tight truncate">
                    {items.find(i => i.id === m.itemId)?.name || "已刪除品項"}
                  </h3>
                  
                  <div className="flex items-center gap-2 mt-1.5">
                    {refId ? (
                      <div className="flex items-center gap-1 text-brand-blue animate-in slide-in-from-left-2">
                        <Hash className="w-3 h-3" />
                        <span className="text-[10px] font-black uppercase tracking-wider font-mono">{refId}</span>
                      </div>
                    ) : (
                      <span className="text-[9px] font-black text-gray-300 uppercase tracking-widest">No Ref ID</span>
                    )}
                  </div>

                  {cleanNote && (
                    <div className="flex items-center space-x-1.5 text-gray-400 mt-2">
                      <MessageSquare className="w-3 h-3 shrink-0" />
                      <span className="text-[10px] font-bold italic line-clamp-1">{cleanNote}</span>
                    </div>
                  )}

                  {isMaster && (
                    <div className="flex items-center space-x-1 text-brand-teal mt-2">
                      <MapPin className="w-3 h-3" />
                      <span className="text-[10px] font-black uppercase tracking-tighter">{branches.find(b => b.id === m.branchId)?.name}</span>
                    </div>
                  )}
                </div>
                <div className={`text-3xl font-black tabular-nums tracking-tighter ${m.change > 0 ? 'text-brand-teal' : 'text-brand-pink'}`}>
                  {m.change > 0 ? `+${m.change}` : m.change}
                </div>
              </div>

              <div className="pt-4 border-t dark:border-dark-border flex items-center justify-between">
                <div className="flex items-center space-x-4">
                  <div className="flex items-center space-x-1.5 text-gray-500">
                    <UserIcon className="w-3.5 h-3.5" />
                    <span className="text-[10px] font-black uppercase">{m.operator}</span>
                  </div>
                </div>
                {isMaster && (
                  <button 
                    onClick={() => handleDeleteRecord(m.id)} 
                    className="p-2.5 bg-red-50 dark:bg-red-900/20 text-red-500 rounded-xl active:scale-90 transition-all"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                )}
              </div>
            </div>
          );
        })}
      </div>

      {totalPages > 1 && (
        <div className="flex items-center justify-center space-x-2 mt-8">
          <button 
            disabled={currentPage === 1}
            onClick={() => setCurrentPage(prev => prev - 1)}
            className="px-4 py-2 bg-white dark:bg-dark-card border-2 dark:border-dark-border rounded-xl text-xs font-black disabled:opacity-30 transition-all hover:bg-gray-50"
          >
            上一頁
          </button>
          <div className="px-4 py-2 bg-gray-900 dark:bg-gray-100 text-white dark:text-gray-900 rounded-xl text-[10px] font-black uppercase tracking-widest">
            第 {currentPage} 頁 / 共 {totalPages} 頁
          </div>
          <button 
            disabled={currentPage === totalPages}
            onClick={() => setCurrentPage(prev => prev + 1)}
            className="px-4 py-2 bg-white dark:bg-dark-card border-2 dark:border-dark-border rounded-xl text-xs font-black disabled:opacity-30 transition-all hover:bg-gray-50"
          >
            下一頁
          </button>
        </div>
      )}

      {filteredMovements.length === 0 && (
        <div className="py-24 text-center bg-white dark:bg-dark-card rounded-[3rem] border-2 border-dashed border-gray-100 dark:border-dark-border">
          <ClipboardList className="w-16 h-16 mx-auto mb-4 text-gray-100 dark:text-gray-800" />
          <p className="font-black italic text-gray-300 dark:text-gray-700 uppercase tracking-[0.2em] text-sm">目前的篩選條件下暫無異動紀錄</p>
        </div>
      )}

      {/* 庫存與流水帳核對彈窗 */}
      <StockReconciliationModal
        isOpen={isReconcileOpen}
        onClose={() => setIsReconcileOpen(false)}
        stocks={stocks}
        setStocks={setStocks}
        movements={movements}
        setMovements={setMovements}
        items={items}
        branches={branches}
        currentBranch={currentBranchObj}
        user={user}
        notify={notify}
        showModal={showModal}
      />
    </div>
  );
};

const Movements: React.FC<MovementsProps> = (props) => {
  if (!canViewStockMovements(props.user)) return <div role="alert">只有校長及分校管理員可查看庫存流水帳。</div>;
  return <MovementsWorkspace {...props} />;
};

export default Movements;
