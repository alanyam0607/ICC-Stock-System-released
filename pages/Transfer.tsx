
import React, { useState, useMemo } from 'react';
import { 
  PackagePlus, 
  Share2, 
  Plus, 
  Trash2, 
  Layers, 
  Send, 
  Box, 
  AlertTriangle,
  ShoppingBag,
  Truck,
  RotateCcw,
  RefreshCw,
  Building2
} from 'lucide-react';
import { UserRole, Stock, Branch, User, BranchType, StockMovement, InventoryItem } from '../types';
import { CustomSelect } from '../components/UI';
import { supabase, handleSupabaseError } from '../supabase';

// 輔助函數：標準化 ID 以處理空格或大小寫不一致
const robustNormalizeId = (id: any): string => {
  if (id === null || id === undefined || id === '') return '';
  return String(id).toLowerCase().trim();
};

// 輔助函數：獲取規範化 ID（去除 item- 或 branch- 前綴）用於聚合比對
const getCanonicalId = (id: any): string => {
  return robustNormalizeId(id).replace(/^item-/, '').replace(/^branch-/, '');
};

// 輔助函數：彈性比對 ID，處理可能的前綴不一致
const isIdMatch = (id1: any, id2: any): boolean => {
  return getCanonicalId(id1) === getCanonicalId(id2) && getCanonicalId(id1) !== '';
};

interface TransferProps {
  stocks: Stock[];
  setStocks: React.Dispatch<React.SetStateAction<Stock[]>>;
  branch: Branch;
  user: User;
  notify: (msg: string, type?: 'success' | 'error' | 'info') => void;
  recordMovements: (movements: Omit<StockMovement, 'id' | 'date' | 'operator'>[]) => Promise<void>;
  items: InventoryItem[];
  showModal: (config: any) => void;
  branches: Branch[];
}

const Transfer: React.FC<TransferProps> = ({ stocks, setStocks, branch, user, notify, recordMovements, items, showModal, branches }) => {
  const [activeMode, setActiveMode] = useState<'transfer' | 'restock' | 'pickup' | 'return'>('transfer');
  const [isSubmitting, setIsSubmitting] = useState(false);
  
  const stockableItems = useMemo(() => 
    items
      .filter(i => !['Account', 'Certificate', 'Exam', 'Non-Stock', 'Part'].includes(i.category))
      .sort((a, b) => (a.sortOrder ?? 999) - (b.sortOrder ?? 999)),
    [items]
  );

  const warehouseBranch = useMemo(() => 
    branches.find(b => b.type === BranchType.WAREHOUSE) || branches.find(b => b.id === 'kwai-chung'),
    [branches]
  );
  const warehouseId = warehouseBranch?.id || 'kwai-chung';
  const warehouseName = warehouseBranch?.name || '葵涌中央倉庫';

  const [selectedItem, setSelectedItem] = useState(stockableItems[0]?.id || '');
  const [targetBranch, setTargetBranch] = useState('');
  const [sourceBranch, setSourceBranch] = useState(''); 
  const [restockTarget, setRestockTarget] = useState<'current' | 'warehouse'>('current');
  const [amount, setAmount] = useState(1);
  const [batchItems, setBatchItems] = useState<{itemId: string; name: string; qty: number; restockTo?: string}[]>([]);

  const isMainBranch = branch.id === 'main' || branch.type === BranchType.MAIN;
  const canRestockRaw = branch.type === BranchType.WAREHOUSE || 
                        branch.type === BranchType.MAIN || 
                        branch.id === 'fortress-hill';
  
  const mode = activeMode;

  const addToBatch = () => {
    if (amount <= 0) { notify("請輸入數量", "error"); return; }
    const item = stockableItems.find(i => i.id === selectedItem);
    if (!item) return;

    setBatchItems(prev => [...prev, { 
      itemId: selectedItem, 
      name: item.name, 
      qty: amount,
      restockTo: mode === 'restock' ? (restockTarget === 'warehouse' ? warehouseId : branch.id) : undefined
    }]);
    notify(`已加入: ${item.name}`, "info");
    setAmount(1);
  };

  const processBatchSubmit = async () => {
    // Home-only permissions must fail before any leg of a cross-branch write.
    if (user.role !== UserRole.MASTER && (mode !== 'restock' || branch.id !== user.branchId ||
      batchItems.some(item => (item.restockTo || branch.id) !== user.branchId))) {
      notify('跨校調配、取貨及退貨請由 Master 處理；管理員只可為所屬分校進貨。', 'error');
      return false;
    }
    if (isSubmitting) return;
    setIsSubmitting(true);

    const targetName = branches.find(b => b.id === targetBranch)?.name || '目的地';
    const sourceName = branches.find(b => b.id === sourceBranch)?.name || '來源分校';

    // 1. 建立一個本次異動的 Map
    const changedStocksMap = new Map<string, Stock>();
    const dbUpsertPayloads: any[] = [];
    const logs: Omit<StockMovement, 'id' | 'date' | 'operator'>[] = [];

    // 核心修復：預先抓取雲端最新實時庫存，防並發舊 state 閉包覆蓋
    const involvedBranches = new Set<string>();
    const involvedItems = new Set<string>();
    batchItems.forEach(bi => {
      involvedItems.add(robustNormalizeId(bi.itemId));
      if (mode === 'restock') involvedBranches.add(robustNormalizeId(bi.restockTo || branch.id));
      else if (mode === 'pickup') { involvedBranches.add(robustNormalizeId(warehouseId)); involvedBranches.add(robustNormalizeId(branch.id)); }
      else if (mode === 'return') { involvedBranches.add(robustNormalizeId(sourceBranch)); involvedBranches.add(robustNormalizeId(branch.id)); }
      else { involvedBranches.add(robustNormalizeId(branch.id)); involvedBranches.add(robustNormalizeId(targetBranch)); }
    });

    let dbStockMap = new Map<string, any>();
    if (involvedBranches.size > 0 && involvedItems.size > 0) {
      const { data: dbStocks } = await supabase
        .from('stocks')
        .select('*')
        .in('branch_id', Array.from(involvedBranches))
        .in('item_id', Array.from(involvedItems));
      (dbStocks || []).forEach((s: any) => {
        dbStockMap.set(`${robustNormalizeId(s.branch_id)}:::${robustNormalizeId(s.item_id)}`, s);
      });
    }

    const calculateAndUpdate = (bId: string, iId: string, change: number) => {
      const normalizedBId = robustNormalizeId(bId);
      const normalizedIId = robustNormalizeId(iId);
      
      const original = stocks.find(s => isIdMatch(s.branchId, normalizedBId) && isIdMatch(s.itemId, normalizedIId));
      const dbStock = dbStockMap.get(`${normalizedBId}:::${normalizedIId}`);
      
      const finalBId = dbStock?.branch_id || (original ? original.branchId : normalizedBId);
      const finalIId = dbStock?.item_id || (original ? original.itemId : normalizedIId);
      
      const key = `${getCanonicalId(finalBId)}_${getCanonicalId(finalIId)}`;
      const baseQty = dbStock !== undefined ? Number(dbStock.quantity) || 0 : (original?.quantity || 0);
      
      const current = changedStocksMap.get(key) || {
        branchId: finalBId,
        itemId: finalIId,
        quantity: baseQty,
        minThreshold: dbStock?.min_threshold ?? (original?.minThreshold || 10),
        isThresholdEnabled: dbStock?.is_threshold_enabled ?? (original?.isThresholdEnabled ?? true)
      };

      current.quantity += change;
      changedStocksMap.set(key, { ...current });

      const existingIdx = dbUpsertPayloads.findIndex(p => isIdMatch(p.branch_id, finalBId) && isIdMatch(p.item_id, finalIId));
      const payload = {
        branch_id: finalBId,
        item_id: finalIId,
        quantity: current.quantity,
        min_threshold: current.minThreshold,
        is_threshold_enabled: current.isThresholdEnabled
      };

      if (existingIdx > -1) dbUpsertPayloads[existingIdx] = payload;
      else dbUpsertPayloads.push(payload);

      return current.quantity;
    };

    try {
      batchItems.forEach(bi => {
        if (mode === 'restock') {
          const actualId = bi.restockTo || branch.id;
          const final = calculateAndUpdate(actualId, bi.itemId, bi.qty);
          logs.push({ branchId: actualId, itemId: bi.itemId, type: 'Restock', change: bi.qty, resultQty: final, note: `批量進貨入庫` });
        } 
        else if (mode === 'pickup') {
          const finalWH = calculateAndUpdate(warehouseId, bi.itemId, -bi.qty);
          const finalMain = calculateAndUpdate(branch.id, bi.itemId, bi.qty);
          logs.push({ branchId: warehouseId, itemId: bi.itemId, type: 'Transfer Out', change: -bi.qty, resultQty: finalWH, note: `發貨至總校` });
          logs.push({ branchId: branch.id, itemId: bi.itemId, type: 'Transfer In', change: bi.qty, resultQty: finalMain, note: `從倉庫取貨` });
        }
        else if (mode === 'return') {
          const finalSrc = calculateAndUpdate(sourceBranch, bi.itemId, -bi.qty);
          const finalMain = calculateAndUpdate(branch.id, bi.itemId, bi.qty);
          logs.push({ branchId: sourceBranch, itemId: bi.itemId, type: 'Transfer Out', change: -bi.qty, resultQty: finalSrc, note: `退貨至總校` });
          logs.push({ branchId: branch.id, itemId: bi.itemId, type: 'Transfer In', change: bi.qty, resultQty: finalMain, note: `接收分校退貨` });
        }
        else {
          const finalSrc = calculateAndUpdate(branch.id, bi.itemId, -bi.qty);
          const finalTar = calculateAndUpdate(targetBranch, bi.itemId, bi.qty);
          logs.push({ branchId: branch.id, itemId: bi.itemId, type: 'Transfer Out', change: -bi.qty, resultQty: finalSrc, note: `調配至 ${targetName}` });
          logs.push({ branchId: targetBranch, itemId: bi.itemId, type: 'Transfer In', change: bi.qty, resultQty: finalTar, note: `來自 ${branch.name} 調配` });
        }
      });

      // 1. 同步雲端 (upsert 會處理 INSERT 或 UPDATE)
      const { error: dbError } = await supabase
        .from('stocks')
        .upsert(dbUpsertPayloads, { onConflict: 'branch_id,item_id' });
      
      if (dbError) throw dbError;

      // 2. 紀錄流水
      await recordMovements(logs);

      // 3. 重要修復：合併更新 React 狀態，使用規範化 ID 比對
      setStocks(prev => {
        const next = [...prev];
        changedStocksMap.forEach((updatedStock) => {
          const canonKey = `${getCanonicalId(updatedStock.branchId)}_${getCanonicalId(updatedStock.itemId)}`;
          const idx = next.findIndex(s => 
            `${getCanonicalId(s.branchId)}_${getCanonicalId(s.itemId)}` === canonKey
          );
          if (idx > -1) {
            next[idx] = updatedStock;
          } else {
            next.push(updatedStock);
          }
        });
        return next;
      });
      
      notify("雲端同步成功：數據已更新", "success");
      setBatchItems([]); 
      setTargetBranch('');
      setSourceBranch('');
    } catch (err: any) {
      console.error("Critical submission error:", err);
      handleSupabaseError(err, notify);
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleBatchSubmit = () => {
    if (batchItems.length === 0 || isSubmitting) return;
    if (mode === 'transfer' && !targetBranch) { notify("請選擇目的地校區", "error"); return; }
    if (mode === 'return' && !sourceBranch) { notify("請選擇來源分校", "error"); return; }
    processBatchSubmit();
  };

  return (
    <div className="space-y-6 animate-in fade-in duration-700">
      <div className="flex bg-white dark:bg-dark-card rounded-2xl border-2 dark:border-dark-border shadow-md p-1.5 transition-all">
        <button 
          onClick={() => { setActiveMode('transfer'); setBatchItems([]); }} 
          className={`flex-1 py-3 font-black text-[10px] md:text-xs flex items-center justify-center space-x-2 rounded-xl transition-all ${mode === 'transfer' ? 'bg-brand-blue text-white shadow-lg' : 'text-gray-400 dark:text-gray-500 hover:bg-gray-50 dark:hover:bg-dark-bg'}`}
        >
          <Share2 className="w-4 h-4" />
          <span className="uppercase tracking-widest">物流調配</span>
        </button>

        {isMainBranch && (
          <button 
            onClick={() => { setActiveMode('pickup'); setBatchItems([]); }} 
            className={`flex-1 py-3 font-black text-[10px] md:text-xs flex items-center justify-center space-x-2 rounded-xl transition-all ${mode === 'pickup' ? 'bg-brand-yellow text-gray-900 shadow-lg' : 'text-gray-400 dark:text-gray-500 hover:bg-gray-50 dark:hover:bg-dark-bg'}`}
          >
            <ShoppingBag className="w-4 h-4" />
            <span className="uppercase tracking-widest">中央倉庫取貨</span>
          </button>
        )}

        {canRestockRaw && (
          <button 
            onClick={() => { setActiveMode(isMainBranch ? 'return' : 'restock'); setBatchItems([]); }} 
            className={`flex-1 py-3 font-black text-[10px] md:text-xs flex items-center justify-center space-x-2 rounded-xl transition-all ${mode === 'restock' || mode === 'return' ? 'bg-brand-teal text-white shadow-lg' : 'text-gray-400 dark:text-gray-500 hover:bg-gray-50 dark:hover:bg-dark-bg'}`}
          >
            {isMainBranch ? <RotateCcw className="w-4 h-4" /> : <PackagePlus className="w-4 h-4" />}
            <span className="uppercase tracking-widest">{isMainBranch ? '分校退貨' : '入庫進貨'}</span>
          </button>
        )}
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-8">
        <div className="lg:col-span-5 bg-white dark:bg-dark-card p-8 rounded-[2.5rem] border-2 dark:border-dark-border shadow-xl space-y-5 h-fit">
          <div className="flex items-center justify-between mb-2">
            <div className="flex items-center space-x-4">
              <div className={`p-3 rounded-2xl shadow-inner ${
                mode === 'restock' || mode === 'return' ? 'bg-brand-teal/10 text-brand-teal' : 
                mode === 'pickup' ? 'bg-brand-yellow/10 text-brand-yellow' : 
                'bg-brand-blue/10 text-brand-blue'
              }`}>
                {mode === 'restock' ? <PackagePlus className="w-6 h-6" /> : 
                 mode === 'return' ? <RotateCcw className="w-6 h-6" /> :
                 mode === 'pickup' ? <Truck className="w-6 h-6" /> : 
                 <Share2 className="w-6 h-6" />}
              </div>
              <div>
                <h2 className="text-lg font-black text-gray-900 dark:text-gray-100 tracking-tight">
                  {mode === 'restock' ? '進貨與採購' : 
                   mode === 'return' ? '分校物資退回' :
                   mode === 'pickup' ? `從${warehouseName}取貨` : '校區間調配'}
                </h2>
                {mode === 'pickup' && <p className="text-[10px] text-brand-yellow font-black uppercase tracking-widest">來源：{warehouseName} → 目標：{branch.name}</p>}
                {mode === 'return' && <p className="text-[10px] text-brand-teal font-black uppercase tracking-widest">來源：指定分校 → 目標：{branch.name}</p>}
              </div>
            </div>
          </div>

          {mode === 'restock' && isMainBranch && (
            <div className="bg-gray-50 dark:bg-dark-bg p-1.5 rounded-2xl border-2 dark:border-dark-border flex">
              <button onClick={() => setRestockTarget('current')} className={`flex-1 py-2 text-[10px] font-black uppercase tracking-widest rounded-xl transition-all ${restockTarget === 'current' ? 'bg-white dark:bg-dark-card text-brand-blue shadow-sm' : 'text-gray-400'}`}>入庫至本校</button>
              <button onClick={() => setRestockTarget('warehouse')} className={`flex-1 py-2 text-[10px] font-black uppercase tracking-widest rounded-xl transition-all ${restockTarget === 'warehouse' ? 'bg-white dark:bg-dark-card text-brand-teal shadow-sm' : 'text-gray-400'}`}>入庫至中央倉庫</button>
            </div>
          )}
          
          {mode === 'transfer' && (
            <CustomSelect 
              placeholder="選擇目的地校區" 
              options={branches.filter(b => b.id !== branch.id).map(b => ({ value: b.id, label: b.name }))} 
              value={targetBranch} 
              onChange={setTargetBranch} 
            />
          )}

          {mode === 'return' && (
            <CustomSelect 
              placeholder="選擇來源分校" 
              options={branches.filter(b => b.id !== branch.id && b.type !== BranchType.WAREHOUSE).map(b => ({ value: b.id, label: b.name }))} 
              value={sourceBranch} 
              onChange={setSourceBranch} 
            />
          )}
          
          <CustomSelect 
            label="選擇物資項目" 
            options={stockableItems.map(i => {
              if (mode === 'pickup') {
                const whQty = stocks.find(s => s.branchId === warehouseId && s.itemId === i.id)?.quantity || 0;
                const mainQty = stocks.find(s => s.branchId === branch.id && s.itemId === i.id)?.quantity || 0;
                return { value: i.id, label: `${i.name} (${warehouseName}: ${whQty} | ${branch.name}: ${mainQty})` };
              }
              
              let sourceId = branch.id;
              if (mode === 'return') sourceId = sourceBranch;
              else if (mode === 'restock' && restockTarget === 'warehouse') sourceId = warehouseId;
              
              const currentQty = stocks.find(s => s.branchId === sourceId && s.itemId === i.id)?.quantity || 0;
              return { value: i.id, label: `${i.name} (現量: ${currentQty})` };
            })} 
            value={selectedItem} 
            onChange={setSelectedItem} 
          />
          
          <div className="space-y-1.5">
            <label className="text-[10px] font-black uppercase tracking-widest text-gray-400 dark:text-gray-500 ml-1">操作數量</label>
            <input 
              type="number" 
              className="w-full p-3 bg-gray-50 dark:bg-dark-bg border-2 border-gray-100 dark:border-dark-border rounded-xl font-black text-xl dark:text-gray-100 outline-none focus:ring-4 focus:ring-brand-blue/10" 
              value={amount} 
              onFocus={(e) => e.target.value = ''} 
              onChange={(e) => setAmount(parseInt(e.target.value) || 0)} 
            />
          </div>
          
          <button 
            onClick={addToBatch} 
            className={`w-full py-3.5 rounded-xl font-black text-sm shadow-lg transition-all flex items-center justify-center space-x-2 active:scale-95 ${
              mode === 'pickup' ? 'bg-brand-yellow text-gray-900 hover:brightness-105' : 
              mode === 'return' ? 'bg-brand-teal text-white hover:brightness-105' :
              mode === 'restock' ? 'bg-brand-teal text-white hover:brightness-105' :
              'bg-gray-900 dark:bg-gray-100 dark:text-gray-900 text-white hover:bg-brand-blue hover:text-white'
            }`}
          >
            <Plus className="w-4 h-4" />
            <span>加入待提交清單</span>
          </button>
        </div>

        <div className="lg:col-span-7 bg-gray-50/50 dark:bg-dark-bg/20 p-8 rounded-[3rem] border-2 border-dashed border-gray-200 dark:border-dark-border flex flex-col min-h-[350px] shadow-inner">
          <h3 className="text-xs font-black text-gray-900 dark:text-gray-100 mb-6 flex items-center space-x-2 tracking-widest uppercase">
            <Layers className={`w-4 h-4 ${
              mode === 'pickup' ? 'text-brand-yellow' : 
              mode === 'return' ? 'text-brand-teal' :
              'text-brand-blue'
            }`} />
            <span>待提交任務 ({batchItems.length})</span>
          </h3>
          <div className="flex-1 space-y-2 mb-6 overflow-y-auto max-h-[350px] pr-1 custom-scrollbar">
            {batchItems.map((bi, idx) => {
               const targetName = bi.restockTo ? (branches.find(b=>b.id===bi.restockTo)?.name || '倉庫') : '';
               return (
                <div key={idx} className={`bg-white dark:bg-dark-card p-4 rounded-xl border-2 flex items-center justify-between shadow-sm animate-in slide-in-from-right duration-300 ${
                  mode === 'return' ? 'border-brand-teal/20' : 'border-gray-100 dark:border-dark-border'
                }`}>
                  <div className="flex items-center space-x-3">
                    <div className={`w-8 h-8 rounded-lg flex items-center justify-center font-black text-[10px] ${
                      mode === 'pickup' ? 'bg-brand-yellow text-gray-900' : 
                      mode === 'return' ? 'bg-brand-teal/10 text-brand-teal' :
                      'bg-brand-blue/10 text-brand-blue'
                    }`}>
                      {idx + 1}
                    </div>
                    <div>
                      <p className="font-black text-gray-800 dark:text-gray-200 text-sm leading-tight mb-0.5">{bi.name}</p>
                      <div className="flex items-center space-x-2">
                        <p className={`text-[9px] font-black uppercase tracking-widest ${
                          mode === 'pickup' ? 'text-brand-yellow' : 
                          mode === 'return' ? 'text-brand-teal' :
                          'text-brand-teal'
                        }`}>數量: {bi.qty}</p>
                        {bi.restockTo && <span className="text-[8px] font-black px-1.5 py-0.5 bg-gray-100 dark:bg-dark-bg rounded text-gray-400">目標: {targetName}</span>}
                      </div>
                    </div>
                  </div>
                  <button onClick={() => setBatchItems(prev => prev.filter((_, i) => i !== idx))} className="text-gray-300 hover:text-red-500 transition-all p-1.5"><Trash2 className="w-4 h-4" /></button>
                </div>
               );
            })}
            {batchItems.length === 0 && (
              <div className="h-full flex flex-col items-center justify-center text-gray-300 dark:text-gray-700 opacity-20">
                <Box className="w-16 h-16 mb-2" />
                <p className="font-black italic text-sm uppercase tracking-widest">目前清單為空</p>
              </div>
            )}
          </div>
          <button 
            onClick={handleBatchSubmit} 
            disabled={batchItems.length === 0 || isSubmitting} 
            className={`w-full py-4 rounded-2xl font-black text-base shadow-xl disabled:opacity-30 flex items-center justify-center space-x-2 transition-all active:scale-95 ${
              mode === 'pickup' ? 'bg-brand-yellow text-gray-900' : 
              mode === 'return' ? 'bg-brand-teal text-white' :
              'bg-brand-blue text-white'
            }`}
          >
            {isSubmitting ? <RefreshCw className="w-5 h-5 animate-spin" /> : <Send className="w-5 h-5" />}
            <span>{isSubmitting ? '同步雲端中...' : '確認提交'}</span>
          </button>
        </div>
      </div>
    </div>
  );
};

export default Transfer;
