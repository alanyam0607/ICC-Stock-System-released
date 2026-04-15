
import React, { useState, useMemo, useEffect } from 'react';
import { 
  ClipboardCheck, 
  History, 
  Save, 
  Box, 
  TrendingDown, 
  Terminal, 
  Copy, 
  ChevronRight, 
  ArrowLeft, 
  FileText, 
  Download, 
  Calendar, 
  UserPlus, 
  Trash2,
  Plus,
  Minus,
  CheckCircle2
} from 'lucide-react';
import { Stock, Branch, StocktakeRecord, InventoryItem, UserRole, User, DistributionRecord } from '../types';
import { supabase, handleSupabaseError, getNowTimestamp, toDBRecord } from '../supabase';

// 輔助函數：標準化 ID 以處理空格或大小寫不一致
const robustNormalizeId = (id: any): string => {
  if (id === null || id === undefined || id === '') return '';
  return String(id).toLowerCase().trim();
};

// 輔助函數：彈性比對 ID，處理可能的前綴不一致
const isIdMatch = (id1: any, id2: any): boolean => {
  const n1 = robustNormalizeId(id1);
  const n2 = robustNormalizeId(id2);
  if (n1 === n2) return true;
  if (!n1 || !n2) return false;
  
  const s1 = n1.replace(/^item-/, '').replace(/^branch-/, '');
  const s2 = n2.replace(/^item-/, '').replace(/^branch-/, '');
  return s1 === s2 && s1 !== '';
};

interface StocktakeProps {
  stocks: Stock[];
  setStocks: React.Dispatch<React.SetStateAction<Stock[]>>;
  branch: Branch;
  user: User;
  notify: (msg: string, type?: 'success' | 'error' | 'info') => void;
  items: InventoryItem[];
  showModal: (config: any) => void;
  setDistributionRecords: React.Dispatch<React.SetStateAction<DistributionRecord[]>>;
  loadData?: (isManual?: boolean) => Promise<void>;
}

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

const Stocktake: React.FC<StocktakeProps> = ({ stocks, setStocks, branch, user, notify, items, showModal, setDistributionRecords, loadData }) => {
  const [activeTab, setActiveTab] = useState<'process' | 'history'>('process');
  const [selectedSessionId, setSelectedSessionId] = useState<string | null>(null);
  const [counts, setCounts] = useState<Record<string, number>>({});
  const [records, setRecords] = useState<StocktakeRecord[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [dbErrorStatus, setDbErrorStatus] = useState<null | 'table_missing' | 'column_missing'>(null);

  const isMaster = user.role === UserRole.MASTER;

  const fetchRecords = async () => {
    setIsLoading(true);
    const { data, error } = await supabase
      .from('stocktake_records')
      .select('*')
      .eq('branchId', branch.id)
      .order('date', { ascending: false });
    
    if (error) {
      if (error.code === 'PGRST204') setDbErrorStatus('column_missing');
      else if (error.code === 'PGRST205') setDbErrorStatus('table_missing');
      else handleSupabaseError(error, notify);
      setRecords([]);
    } else {
      setDbErrorStatus(null);
      setRecords(data || []);
    }
    setIsLoading(false);
  };

  useEffect(() => {
    fetchRecords();
  }, [branch.id]);

  const getItemSortOrder = (itemId: string) => {
    return items.find(i => i.id === itemId)?.sortOrder ?? 999;
  };

  const currentBranchStocks = useMemo(() => {
    return stocks
      .filter(s => {
        const item = items.find(i => i.id === s.itemId);
        return s.branchId === branch.id && item && !['Account', 'Certificate', 'Exam', 'Textbook', 'Non-Stock', 'Part'].includes(item.category);
      })
      .sort((a, b) => getItemSortOrder(a.itemId) - getItemSortOrder(b.itemId));
  }, [stocks, branch.id, items]);

  const varianceSummary = useMemo(() => {
    const summary: Record<string, { cumulative: number; recovery: number; lastMonth: number }> = {};
    const sortedRecords = [...records].sort((a, b) => parseDateString(a.date).getTime() - parseDateString(b.date).getTime());
    
    sortedRecords.forEach(r => {
      if (!summary[r.itemId]) summary[r.itemId] = { cumulative: 0, recovery: 0, lastMonth: 0 };
      summary[r.itemId].cumulative += (r.monthlyVariance + r.recoveryAmount); 
      summary[r.itemId].recovery += r.recoveryAmount;
      summary[r.itemId].lastMonth = r.monthlyVariance;
    });
    
    return summary;
  }, [records]);

  const sessionSummaries = useMemo(() => {
    const sessions: Record<string, { id: string; date: string; itemCount: number; totalVariance: number; records: StocktakeRecord[] }> = {};
    records.forEach(r => {
      if (!sessions[r.sessionId]) {
        sessions[r.sessionId] = { id: r.sessionId, date: r.date, itemCount: 0, totalVariance: 0, records: [] };
      }
      sessions[r.sessionId].itemCount++;
      sessions[r.sessionId].totalVariance += r.monthlyVariance;
      sessions[r.sessionId].records.push(r);
    });
    return Object.values(sessions).sort((a, b) => parseDateString(b.date).getTime() - parseDateString(a.date).getTime());
  }, [records]);

  const handleStocktake = async () => {
    const sessionId = `SES-${Date.now().toString().slice(-6)}`;
    const now = new Date();
    const date = getNowTimestamp();
    
    const newRecords: StocktakeRecord[] = currentBranchStocks.map(stock => {
      const actualQty = counts[stock.itemId] ?? stock.quantity;
      const variance = actualQty - stock.quantity;
      return { 
        id: `ST-${Date.now()}-${stock.itemId}`, 
        sessionId, 
        branchId: branch.id, 
        itemId: stock.itemId, 
        date, 
        recordedQty: stock.quantity, 
        actualQty, 
        monthlyVariance: variance, 
        cumulativeVariance: (varianceSummary[stock.itemId]?.cumulative || 0) + variance, 
        recoveryAmount: 0 
      };
    });

    const stockUpdates: any[] = [];
    const nextStocks = stocks.map(s => {
      const sBranchId = robustNormalizeId(s.branchId);
      const sItemId = robustNormalizeId(s.itemId);
      const bId = robustNormalizeId(branch.id);
      
      if (isIdMatch(sBranchId, bId) && counts[s.itemId] !== undefined) {
        const newQty = counts[s.itemId];
        stockUpdates.push({ branch_id: robustNormalizeId(s.branchId), item_id: robustNormalizeId(s.itemId), quantity: newQty });
        return { ...s, quantity: newQty };
      }
      return s;
    });

    if (!dbErrorStatus) {
      const { error } = await supabase.from('stocktake_records').insert(newRecords.map(toDBRecord));
      if (error) handleSupabaseError(error, notify);
      else {
        setRecords(prev => [...newRecords, ...prev]);
        // 同步庫存至資料庫
        if (stockUpdates.length > 0) {
          const { error: stockError } = await supabase.from('stocks').upsert(stockUpdates, { onConflict: 'branch_id,item_id' });
          if (stockError) handleSupabaseError(stockError, notify);
        }
      }
    }

    setStocks(nextStocks);
    setCounts({});
    
    // 強制重新讀取所有庫存以確保同步 (回應用戶要求)
    if (loadData) await loadData(false);
    
    if (dbErrorStatus) notify("盤點現量已校準，但因資料庫結構不相容，歷史紀錄未能存檔。", "info");
    else {
      notify("盤點完成：庫存與差異紀錄已同步。", "success");
      setActiveTab('history');
      setSelectedSessionId(sessionId);
    }
  };

  const updateCount = (itemId: string, val: number) => {
    setCounts(prev => ({ ...prev, [itemId]: Math.max(0, val) }));
  };

  const handleRecovery = (item: InventoryItem, record: StocktakeRecord) => {
    if (dbErrorStatus) {
      notify("補回功能需要資料庫結構相容，請先完成系統初始化指令。", "error");
      return;
    }
    showModal({
      title: "補錄門市銷售資料",
      message: `針對「${item.name}」，請輸入漏記銷售資訊。`,
      fields: [
        { id: 'studentName', label: '學生姓名', type: 'text' as const, placeholder: '輸入學生名稱' },
        { id: 'orderId', label: '訂單編號', type: 'text' as const, placeholder: '例如: INV-1234' },
        { id: 'qty', label: '補錄數量', type: 'number' as const, placeholder: '漏記數量' },
      ],
      confirmLabel: "確認補錄",
      onConfirm: async (vals: any) => {
        const { studentName, orderId, qty } = vals;
        const recoveryQty = parseInt(qty);
        if (!studentName?.trim() || !orderId?.trim() || isNaN(recoveryQty) || recoveryQty <= 0) {
          return notify("資料不完整", "error");
        }
        const now = new Date();
        const timestamp = getNowTimestamp();
        const distRecordPayload = {
          id: `DIST-REC-${Date.now()}`,
          studentName: studentName.trim(),
          orderId: orderId.trim(),
          itemId: item.id,
          branchId: branch.id,
          qty: recoveryQty,
          status: 'Distributed',
          createdAt: timestamp,
          distributedAt: timestamp,
          operator: user.username,
          expected_date: '未定'
        };
        const { error: distError } = await supabase.from('distribution_records').insert([toDBRecord(distRecordPayload)]);
        if (handleSupabaseError(distError, notify)) return;
        
        const updatedRecord = { 
          ...record, 
          recoveryAmount: record.recoveryAmount + recoveryQty,
          cumulativeVariance: record.cumulativeVariance + recoveryQty 
        };
        const { error: recError } = await supabase.from('stocktake_records').update({ 
          recoveryAmount: updatedRecord.recoveryAmount,
          cumulativeVariance: updatedRecord.cumulativeVariance
        }).eq('id', record.id);
        
        if (!handleSupabaseError(recError, notify)) {
          setRecords(prev => prev.map(r => r.id === record.id ? updatedRecord : r));
          setDistributionRecords(prev => [{ ...distRecordPayload, expectedDate: distRecordPayload.expected_date } as DistributionRecord, ...prev]);
          notify(`成功補錄，「${studentName}」差異已抵銷 ${recoveryQty} 份。`, "success");
        }
      }
    });
  };

  const handleDeleteSession = (sessionId: string) => {
    if (!isMaster) return;
    showModal({
      title: "確認刪除盤點報表",
      message: `您確定要永久移除盤點批次 #${sessionId} 嗎？此操作不可撤銷。`,
      confirmLabel: "確認刪除",
      onConfirm: async () => {
        const { error } = await supabase
          .from('stocktake_records')
          .delete()
          .eq('sessionId', sessionId);
        
        if (!handleSupabaseError(error, notify)) {
          setRecords(prev => prev.filter(r => r.sessionId !== sessionId));
          if (selectedSessionId === sessionId) setSelectedSessionId(null);
          notify(`報表 #${sessionId} 已成功刪除`, "info");
        }
      }
    });
  };

  const handleExportSessionCSV = (sessionId: string) => {
    const sessionData = sessionSummaries.find(s => s.id === sessionId);
    if (!sessionData) return;

    const headers = ["物資品項", "SKU", "系統庫存", "實盤數量", "盤點差異", "累積差異", "補錄數量"];
    const rows = sessionData.records
      .sort((a, b) => getItemSortOrder(a.itemId) - getItemSortOrder(b.itemId))
      .map(r => {
        const item = items.find(i => i.id === r.itemId);
        return [
          `"${item?.name || '未知'}"`,
          `"${item?.sku || ''}"`,
          r.recordedQty,
          r.actualQty,
          r.monthlyVariance,
          r.cumulativeVariance,
          r.recoveryAmount
        ].join(",");
      });

    const csvContent = "\uFEFF" + [headers.join(","), ...rows].join("\n");
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const link = document.createElement("a");
    link.href = URL.createObjectURL(blob);
    link.download = `ICanCode_Stocktake_${sessionId}_${branch.name}.csv`;
    link.click();
    notify("報表匯出成功", "success");
  };

  const fullSqlCode = `-- ⚠️ 緊急修復：修正 0 庫存轉貨失敗問題
-- 1. 清理可能存在的重複數據 (保留物理上最新的行)
DELETE FROM public.stocks a USING public.stocks b
WHERE a.ctid < b.ctid 
  AND a.branch_id = b.branch_id 
  AND a.item_id = b.item_id;

-- 2. 核心修正：強制添加物理唯一索引，確保 upsert 運作正常
DO $$ 
BEGIN 
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'stocks_branch_item_unique') THEN
        ALTER TABLE public.stocks ADD CONSTRAINT stocks_branch_item_unique UNIQUE (branch_id, item_id);
    END IF;
END $$;

-- 3. 核心修復：執行「全域零基準初始化」
-- 為所有校區建立缺失的品項紀錄（設為 0），確保取貨時 upsert 有既有行可供更新
INSERT INTO public.stocks (branch_id, item_id, quantity, min_threshold, is_threshold_enabled)
SELECT b.id, i.id, 0, 10, true
FROM public.branches b
CROSS JOIN public.inventory_items i
WHERE i.category NOT IN ('Account', 'Certificate', 'Exam', 'Textbook', 'Part', 'Non-Stock')
ON CONFLICT (branch_id, item_id) DO NOTHING;

-- 4. 基礎表結構建立 (確保盤點紀錄表正確)
CREATE TABLE IF NOT EXISTS public.stocktake_records (
    id TEXT PRIMARY KEY,
    "sessionId" TEXT NOT NULL,
    "branchId" TEXT NOT NULL,
    "itemId" TEXT NOT NULL,
    date TEXT NOT NULL,
    "recordedQty" INTEGER NOT NULL,
    "actualQty" INTEGER NOT NULL,
    "monthlyVariance" INTEGER NOT NULL,
    "cumulativeVariance" INTEGER NOT NULL,
    "recoveryAmount" INTEGER DEFAULT 0
);

-- 5. 確保派發紀錄表與 TQUK 日期表存在
DO $$ 
BEGIN 
    IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='distribution_records' AND column_name='expected_date') THEN
        ALTER TABLE public.distribution_records ADD COLUMN expected_date TEXT;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM information_schema.tables WHERE table_name='tquk_exam_dates') THEN
        CREATE TABLE IF NOT EXISTS public.tquk_exam_dates (date_str TEXT PRIMARY KEY, created_at TIMESTAMPTZ DEFAULT NOW());
    END IF;
END $$;`;

  return (
    <div className="space-y-6 animate-in fade-in duration-700">
      <div className="flex bg-white dark:bg-dark-card rounded-3xl border-2 dark:border-dark-border shadow-md p-1.5">
        <button onClick={() => { setActiveTab('process'); setSelectedSessionId(null); }} className={`flex-1 py-3 font-black text-xs flex items-center justify-center space-x-2 rounded-2xl transition-all ${activeTab === 'process' ? 'bg-brand-blue text-white shadow-lg' : 'text-gray-400 dark:text-gray-500 hover:bg-gray-50'}`}>
          <ClipboardCheck className="w-4 h-4" /><span>執行盤點</span>
        </button>
        <button onClick={() => setActiveTab('history')} className={`flex-1 py-3 font-black text-xs flex items-center justify-center space-x-2 rounded-2xl transition-all ${activeTab === 'history' ? 'bg-brand-group dark:bg-gray-100 dark:text-gray-900 text-white shadow-lg' : 'text-gray-400 dark:text-gray-500 hover:bg-gray-50'}`}>
          <History className="w-4 h-4" /><span>歷史報表</span>
        </button>
      </div>

      {dbErrorStatus && activeTab !== 'process' && (
        <div className="bg-brand-yellow/10 border-2 border-brand-yellow/30 p-8 rounded-[3rem] space-y-4 animate-in zoom-in">
          <div className="flex items-center space-x-4">
            <div className="p-3 bg-brand-yellow text-gray-900 rounded-2xl shadow-lg"><Terminal className="w-6 h-6" /></div>
            <div>
              <h3 className="text-lg font-black text-gray-900 dark:text-brand-yellow leading-none">同步修正指令集</h3>
              <p className="text-xs text-gray-600 dark:text-gray-400 font-bold mt-2">請於 Supabase SQL Editor 執行以下代碼，這將解決數據回彈與 0 庫存問題。</p>
            </div>
          </div>
          <div className="bg-gray-900 rounded-2xl p-5 relative group">
            <button onClick={() => { navigator.clipboard.writeText(fullSqlCode); notify("SQL 已複製", "success"); }} className="absolute top-4 right-4 p-2 bg-white/10 hover:bg-white/20 rounded-lg text-white transition-all opacity-0 group-hover:opacity-100"><Copy className="w-4 h-4" /></button>
            <code className="text-[10px] font-mono text-brand-teal capitalize leading-relaxed whitespace-pre">{fullSqlCode}</code>
          </div>
        </div>
      )}
      
      {activeTab === 'process' && (
        <div className="space-y-6">
          <div className="bg-white dark:bg-dark-card p-6 md:p-8 rounded-[2.5rem] md:rounded-[3rem] border-2 dark:border-dark-border shadow-2xl flex flex-col md:flex-row md:items-center justify-between gap-6">
            <div className="flex items-center space-x-4">
              <div className="p-3 bg-brand-blue/10 rounded-2xl text-brand-blue shadow-inner"><ClipboardCheck className="w-7 h-7" /></div>
              <div>
                <h2 className="text-lg font-black text-gray-900 dark:text-gray-100 leading-none">盤點核對中</h2>
                <p className="text-[10px] text-gray-500 dark:text-gray-400 font-black uppercase tracking-widest mt-1.5">{branch.name}</p>
              </div>
            </div>
            <button onClick={handleStocktake} className="w-full md:w-auto px-8 py-4 bg-gray-900 dark:bg-gray-100 dark:text-gray-900 text-white rounded-2xl font-black text-sm hover:bg-brand-blue hover:text-white transition-all flex items-center justify-center gap-2 shadow-xl active:scale-95">
              <Save className="w-5 h-5" />
              <span>提交盤點結果</span>
            </button>
          </div>

          <div className="hidden lg:block bg-white dark:bg-dark-card rounded-[3rem] border-2 dark:border-dark-border overflow-hidden shadow-xl">
            <div className="grid grid-cols-12 gap-4 px-10 py-4 text-[10px] font-black text-gray-500 dark:text-gray-400 uppercase tracking-widest border-b-2 dark:border-dark-border bg-gray-50/50 dark:bg-dark-bg/40">
              <div className="col-span-5">教材/物資品項</div>
              <div className="col-span-2 text-center">目前系統存量</div>
              <div className="col-span-3 text-center">累積差異數</div>
              <div className="col-span-2 text-center">實盤數量輸入</div>
            </div>
            <div className="divide-y-2 divide-gray-100 dark:divide-dark-border max-h-[600px] overflow-y-auto custom-scrollbar">
              {currentBranchStocks.map(s => {
                const item = items.find(i => i.id === s.itemId);
                const stats = varianceSummary[s.itemId] || { cumulative: 0, recovery: 0 };
                return (
                  <div key={s.itemId} className="grid grid-cols-12 gap-4 items-center px-10 py-5 group hover:bg-gray-50/50 dark:hover:bg-dark-bg/30 transition-all">
                    <div className="col-span-5 flex items-center space-x-4">
                      <div className="w-10 h-10 rounded-xl bg-gray-100 dark:bg-dark-bg flex items-center justify-center text-gray-400 group-hover:bg-brand-blue group-hover:text-white transition-all shadow-inner">
                        <Box className="w-5 h-5" />
                      </div>
                      <div>
                        <span className="font-black text-gray-800 dark:text-gray-100 text-sm block leading-tight">{item?.name}</span>
                        <span className="text-[9px] font-mono text-gray-400 uppercase mt-1 block">{item?.sku}</span>
                      </div>
                    </div>
                    <div className="col-span-2 text-center font-black text-gray-400 text-xl tabular-nums">{s.quantity}</div>
                    <div className="col-span-3 text-center">
                       <span className={`px-4 py-1.5 rounded-full text-xs font-black ${stats.cumulative < 0 ? 'bg-brand-pink/10 text-brand-pink border border-brand-pink/20' : 'text-gray-300'}`}>
                         {stats.cumulative === 0 ? '--' : stats.cumulative > 0 ? `+${stats.cumulative}` : stats.cumulative}
                       </span>
                    </div>
                    <div className="col-span-2 flex justify-center">
                      <input 
                        type="number" 
                        className="w-24 px-3 py-2 bg-white dark:bg-dark-bg border-2 border-transparent focus:border-brand-blue rounded-xl text-center font-black text-2xl outline-none transition-all dark:text-gray-100" 
                        placeholder={s.quantity.toString()}
                        value={counts[s.itemId] ?? ''} 
                        onFocus={(e) => e.target.select()} 
                        onChange={(e) => updateCount(s.itemId, parseInt(e.target.value))} 
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          <div className="lg:hidden space-y-4">
            {currentBranchStocks.map(s => {
              const item = items.find(i => i.id === s.itemId);
              const stats = varianceSummary[s.itemId] || { cumulative: 0, recovery: 0 };
              const currentVal = counts[s.itemId] ?? s.quantity;
              const diff = currentVal - s.quantity;
              const hasChanged = counts[s.itemId] !== undefined;

              return (
                <div key={s.itemId} className={`bg-white dark:bg-dark-card p-6 rounded-[2.5rem] border-2 transition-all shadow-lg ${hasChanged ? 'border-brand-blue ring-4 ring-brand-blue/5' : 'dark:border-dark-border'}`}>
                  <div className="flex justify-between items-start mb-4">
                    <div className="flex items-center space-x-3">
                      <div className={`p-2 rounded-xl ${hasChanged ? 'bg-brand-blue text-white' : 'bg-gray-100 dark:bg-dark-bg text-gray-400'}`}>
                        <Box className="w-5 h-5" />
                      </div>
                      <div>
                        <h3 className="font-black text-gray-900 dark:text-gray-100 text-sm leading-tight">{item?.name}</h3>
                        <p className="text-[9px] font-mono text-gray-400 uppercase tracking-widest">{item?.sku}</p>
                      </div>
                    </div>
                    {diff !== 0 && (
                      <span className={`px-3 py-1 rounded-lg text-[10px] font-black uppercase tracking-widest animate-in zoom-in ${diff > 0 ? 'bg-brand-teal text-white' : 'bg-brand-pink text-white'}`}>
                        差異 {diff > 0 ? `+${diff}` : diff}
                      </span>
                    )}
                  </div>

                  <div className="grid grid-cols-2 gap-4 mb-6">
                    <div className="bg-gray-50 dark:bg-dark-bg/50 p-3 rounded-2xl border dark:border-dark-border">
                      <p className="text-[8px] font-black text-gray-400 uppercase tracking-widest mb-1">系統現量</p>
                      <p className="text-xl font-black text-gray-600 dark:text-gray-400 tabular-nums">{s.quantity}</p>
                    </div>
                    <div className="bg-gray-50 dark:bg-dark-bg/50 p-3 rounded-2xl border dark:border-dark-border">
                      <p className="text-[8px] font-black text-gray-400 uppercase tracking-widest mb-1">累積差異數</p>
                      <p className={`text-xl font-black tabular-nums ${stats.cumulative < 0 ? 'text-brand-pink' : 'text-gray-300'}`}>
                        {stats.cumulative === 0 ? '0' : stats.cumulative}
                      </p>
                    </div>
                  </div>

                  <div className="flex items-center justify-between bg-gray-100 dark:bg-dark-bg p-2 rounded-3xl border dark:border-dark-border">
                    <button 
                      onClick={() => updateCount(s.itemId, currentVal - 1)}
                      className="w-14 h-14 flex items-center justify-center bg-white dark:bg-dark-card text-gray-900 dark:text-gray-100 rounded-2xl shadow-sm active:scale-90 transition-all border dark:border-dark-border"
                    >
                      <Minus className="w-6 h-6" />
                    </button>
                    
                    <div className="flex-1 px-4 text-center">
                      <input 
                        type="number" 
                        className="w-full bg-transparent text-center font-black text-3xl outline-none text-brand-blue"
                        value={counts[s.itemId] ?? ''} 
                        placeholder={s.quantity.toString()}
                        onFocus={(e) => e.target.select()} 
                        onChange={(e) => updateCount(s.itemId, parseInt(e.target.value))} 
                      />
                      <p className="text-[8px] font-black text-gray-400 uppercase mt-1">實盤輸入</p>
                    </div>

                    <button 
                      onClick={() => updateCount(s.itemId, currentVal + 1)}
                      className="w-14 h-14 flex items-center justify-center bg-brand-blue text-white rounded-2xl shadow-lg active:scale-90 transition-all"
                    >
                      <Plus className="w-6 h-6" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {activeTab === 'history' && !dbErrorStatus && (
        <div className="space-y-6 animate-in slide-in-from-bottom-4">
          {!selectedSessionId ? (
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
              {sessionSummaries.map(session => {
                const missingItems = session.records.filter(r => (r.monthlyVariance + r.recoveryAmount) < 0);
                return (
                  <div 
                    key={session.id}
                    className="bg-white dark:bg-dark-card p-6 rounded-[2.5rem] border-2 dark:border-dark-border shadow-xl text-left hover:border-brand-blue transition-all group flex flex-col h-full relative"
                  >
                    <div className="flex justify-between items-start mb-6">
                      <div className="p-3 bg-gray-900 dark:bg-gray-100 text-white dark:text-gray-900 rounded-2xl group-hover:bg-brand-blue group-hover:text-white transition-all">
                        <FileText className="w-6 h-6" />
                      </div>
                      <div className="flex items-center space-x-2">
                        <span className="text-[10px] font-black uppercase tracking-widest text-gray-400">#{session.id}</span>
                        {isMaster && (
                          <button 
                            onClick={(e) => { e.stopPropagation(); handleDeleteSession(session.id); }}
                            className="p-1.5 bg-red-50 dark:bg-red-900/20 text-red-400 hover:text-red-600 rounded-lg transition-colors"
                            title="刪除此報表"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                    </div>
                    <div className="flex-1 cursor-pointer" onClick={() => setSelectedSessionId(session.id)}>
                      <h3 className="font-black text-gray-900 dark:text-gray-100 text-lg leading-tight mb-2 flex items-center">
                        <Calendar className="w-4 h-4 mr-2 text-brand-teal" />
                        {session.date.split(' ')[0]}
                      </h3>
                      
                      <div className="mt-4 p-4 bg-gray-50 dark:bg-dark-bg/50 rounded-2xl border dark:border-dark-border">
                        <p className="text-[9px] font-black text-gray-400 uppercase tracking-widest mb-2 flex items-center">
                          <TrendingDown className="w-3 h-3 mr-1 text-brand-pink" /> 缺失教材快覽
                        </p>
                        <div className="space-y-1.5">
                          {missingItems.length > 0 ? missingItems.slice(0, 3).map(mi => {
                            const netVariance = mi.monthlyVariance + mi.recoveryAmount;
                            return (
                              <div key={mi.id} className="flex justify-between text-[11px] font-black">
                                <span className="text-gray-600 dark:text-gray-300 truncate mr-2">{items.find(i=>i.id===mi.itemId)?.name}</span>
                                <span className="text-brand-pink tabular-nums">{netVariance}</span>
                              </div>
                            );
                          }) : (
                            <p className="text-[10px] font-black text-brand-teal italic">此批次庫存無缺失（已追平）</p>
                          )}
                          {missingItems.length > 3 && <p className="text-[9px] text-gray-400 font-bold">...等共 {missingItems.length} 項</p>}
                        </div>
                      </div>
                    </div>
                    <button 
                      onClick={() => setSelectedSessionId(session.id)}
                      className="mt-6 pt-4 border-t dark:border-dark-border flex items-center justify-between w-full"
                    >
                       <span className="text-[10px] font-black text-brand-blue uppercase tracking-widest">查看完整數據</span>
                       <ChevronRight className="w-4 h-4 text-brand-blue group-hover:translate-x-1 transition-transform" />
                    </button>
                  </div>
                );
              })}
            </div>
          ) : (
            <div className="bg-white dark:bg-dark-card rounded-[3rem] border-2 dark:border-dark-border shadow-2xl overflow-hidden animate-in zoom-in-95">
              <div className="p-8 border-b-2 dark:border-dark-border flex flex-col md:flex-row md:items-center justify-between gap-6">
                <div className="flex items-center space-x-4">
                  <button onClick={() => setSelectedSessionId(null)} className="p-3 bg-gray-100 dark:bg-dark-bg text-gray-500 rounded-2xl hover:bg-brand-blue hover:text-white transition-all"><ArrowLeft className="w-6 h-6" /></button>
                  <div>
                    <h2 className="text-lg font-black text-gray-900 dark:text-gray-100">盤點詳情報表</h2>
                    <p className="text-[10px] font-black text-gray-400 uppercase tracking-widest mt-1">批次: {selectedSessionId} • 盤點日期: {sessionSummaries.find(s=>s.id===selectedSessionId)?.date}</p>
                  </div>
                </div>
                <div className="flex items-center space-x-3">
                  {isMaster && (
                    <button 
                      onClick={() => handleDeleteSession(selectedSessionId!)}
                      className="px-6 py-3 bg-red-50 dark:bg-red-900/20 text-red-500 rounded-2xl font-black text-xs flex items-center space-x-2 shadow-sm hover:bg-red-500 hover:text-white transition-all"
                    >
                      <Trash2 className="w-4 h-4" />
                      <span>刪除報表</span>
                    </button>
                  )}
                  <button onClick={() => handleExportSessionCSV(selectedSessionId!)} className="px-6 py-3 bg-gray-900 dark:bg-gray-100 dark:text-gray-900 text-white rounded-2xl font-black text-xs flex items-center space-x-2 shadow-lg hover:bg-brand-teal hover:text-white transition-all"><Download className="w-4 h-4" /><span>匯出 CSV</span></button>
                </div>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left">
                  <thead className="bg-gray-50/50 dark:bg-dark-bg/40 text-[10px] font-black text-gray-400 uppercase tracking-widest border-b-2 dark:border-dark-border">
                    <tr>
                      <th className="px-10 py-4">物資品項</th>
                      <th className="px-10 py-4 text-center">系統庫存</th>
                      <th className="px-10 py-4 text-center">實盤</th>
                      <th className="px-10 py-4 text-center">本次盤點差異數</th>
                      <th className="px-10 py-4 text-center">累積差異數</th>
                      <th className="px-10 py-4 text-right">補錄狀態</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y-2 divide-gray-100 dark:divide-dark-border">
                    {sessionSummaries.find(s => s.id === selectedSessionId)?.records
                      .sort((a, b) => getItemSortOrder(a.itemId) - getItemSortOrder(b.itemId))
                      .map(r => {
                      const item = items.find(i => i.id === r.itemId);
                      return (
                        <tr key={r.id} className="hover:bg-gray-50/50 dark:hover:bg-dark-bg/30 transition-colors group">
                          <td className="px-10 py-5">
                             <p className="text-sm font-black text-gray-900 dark:text-gray-100 leading-tight">{item?.name}</p>
                             <p className="text-[9px] font-black text-gray-400 uppercase mt-1">{item?.sku}</p>
                          </td>
                          <td className="px-10 py-5 text-center text-xs font-black text-gray-400 tabular-nums">{r.recordedQty}</td>
                          <td className="px-10 py-5 text-center"><span className="text-base font-black text-gray-900 dark:text-gray-100 tabular-nums">{r.actualQty}</span></td>
                          <td className="px-10 py-5 text-center font-black">
                             <span className={`text-base tabular-nums ${r.monthlyVariance > 0 ? 'text-brand-teal' : r.monthlyVariance < 0 ? 'text-brand-pink' : 'text-gray-200'}`}>{r.monthlyVariance > 0 ? `+${r.monthlyVariance}` : r.monthlyVariance}</span>
                          </td>
                          <td className="px-10 py-5 text-center font-black">
                             <span className={`text-sm tabular-nums ${r.cumulativeVariance < 0 ? 'text-brand-pink' : 'text-gray-300'}`}>
                               {r.cumulativeVariance === 0 ? '--' : r.cumulativeVariance > 0 ? `+${r.cumulativeVariance}` : r.cumulativeVariance}
                             </span>
                          </td>
                          <td className="px-10 py-5 text-right">
                             {r.recoveryAmount > 0 ? (
                               <span className="px-3 py-1 bg-brand-teal/10 text-brand-teal text-[10px] font-black rounded-lg uppercase border border-brand-teal/20">已補錄 +{r.recoveryAmount}</span>
                             ) : r.monthlyVariance < 0 ? (
                               <button onClick={() => handleRecovery(item!, r)} className="p-2 text-gray-300 hover:text-brand-teal transition-all" title="補錄此筆銷售"><UserPlus className="w-5 h-5" /></button>
                             ) : <span className="text-[10px] font-black text-gray-200 uppercase">無異常</span>}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
};

export default Stocktake;
