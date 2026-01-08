
import React, { useState, useMemo } from 'react';
import { PackagePlus, Share2, Plus, Trash2, Layers, Send, Box, AlertTriangle } from 'lucide-react';
import { Stock, Branch, User, BranchType, StockMovement, InventoryItem } from '../types';
import { BRANCHES } from '../constants';
import { CustomSelect } from '../components/UI';

interface TransferProps {
  stocks: Stock[];
  setStocks: React.Dispatch<React.SetStateAction<Stock[]>>;
  branch: Branch;
  user: User;
  notify: (msg: string, type?: 'success' | 'error' | 'info') => void;
  recordMovement: (m: Omit<StockMovement, 'id' | 'date' | 'operator'>) => void;
  items: InventoryItem[];
  showModal: (config: any) => void;
}

const Transfer: React.FC<TransferProps> = ({ stocks, setStocks, branch, notify, recordMovement, items, showModal }) => {
  const [activeMode, setActiveMode] = useState<'restock' | 'transfer'>('transfer');
  
  const stockableItems = useMemo(() => 
    items.filter(i => !['Certificate', 'Account', 'Non-Stock'].includes(i.category)),
    [items]
  );

  const [selectedItem, setSelectedItem] = useState(stockableItems[0]?.id || '');
  const [targetBranch, setTargetBranch] = useState('');
  const [amount, setAmount] = useState(1);
  const [batchItems, setBatchItems] = useState<{itemId: string; name: string; qty: number;}[]>([]);

  // 權限檢查邏輯修正：確保倉庫校區必備進貨權限
  const canRestock = branch.type === BranchType.WAREHOUSE || 
                     branch.type === BranchType.MAIN || 
                     branch.id === 'fortress-hill';
  
  const mode = canRestock ? activeMode : 'transfer';

  const addToBatch = () => {
    if (amount <= 0) { notify("請輸入數量", "error"); return; }
    const item = stockableItems.find(i => i.id === selectedItem);
    if (!item) return;

    setBatchItems(prev => [...prev, { itemId: selectedItem, name: item.name, qty: amount }]);
    notify(`已加入: ${item.name}`, "info");
    setAmount(1);
  };

  const processBatchSubmit = () => {
    const targetName = BRANCHES.find(b => b.id === targetBranch)?.name;
    setStocks(prev => {
      let next = [...prev];
      batchItems.forEach(bi => {
        if (mode === 'restock') {
          next = next.map(s => (s.branchId === branch.id && s.itemId === bi.itemId) ? { ...s, quantity: s.quantity + bi.qty } : s);
          recordMovement({ branchId: branch.id, itemId: bi.itemId, type: 'Restock', change: bi.qty, resultQty: next.find(s => s.branchId === branch.id && s.itemId === bi.itemId)?.quantity || 0, note: "批量進貨" });
        } else {
          next = next.map(s => {
            if (s.branchId === branch.id && s.itemId === bi.itemId) return { ...s, quantity: s.quantity - bi.qty };
            if (s.branchId === targetBranch && s.itemId === bi.itemId) return { ...s, quantity: s.quantity + bi.qty };
            return s;
          });
          recordMovement({ branchId: branch.id, itemId: bi.itemId, type: 'Transfer Out', change: -bi.qty, resultQty: next.find(s => s.branchId === branch.id && s.itemId === bi.itemId)?.quantity || 0, note: `至 ${targetName}` });
          recordMovement({ branchId: targetBranch, itemId: bi.itemId, type: 'Transfer In', change: bi.qty, resultQty: next.find(s => s.branchId === targetBranch && s.itemId === bi.itemId)?.quantity || 0, note: `來自 ${branch.name}` });
        }
      });
      return next;
    });
    notify("提交成功", "success");
    setBatchItems([]); setTargetBranch('');
  };

  const handleBatchSubmit = () => {
    if (batchItems.length === 0) return;
    if (mode === 'transfer' && !targetBranch) { notify("請選擇目的地", "error"); return; }
    
    if (mode === 'transfer') {
      const itemsGoingNegative: string[] = [];
      const batchTotals: Record<string, number> = {};
      batchItems.forEach(bi => {
        batchTotals[bi.itemId] = (batchTotals[bi.itemId] || 0) + bi.qty;
      });

      Object.entries(batchTotals).forEach(([itemId, totalQty]) => {
        const currentStock = stocks.find(s => s.branchId === branch.id && s.itemId === itemId)?.quantity || 0;
        if (currentStock < totalQty) {
          const itemName = items.find(i => i.id === itemId)?.name || itemId;
          itemsGoingNegative.push(`${itemName} (現有: ${currentStock}, 需調出: ${totalQty})`);
        }
      });

      if (itemsGoingNegative.length > 0) {
        showModal({
          title: "⚠️ 庫存不足警告",
          message: `以下項目調出後，本校庫存將變為負數，是否仍要繼續？\n\n${itemsGoingNegative.join('\n')}`,
          confirmLabel: "確認並強制調配",
          onConfirm: processBatchSubmit
        });
      } else {
        processBatchSubmit();
      }
    } else {
      processBatchSubmit();
    }
  };

  return (
    <div className="space-y-6 animate-in fade-in duration-700">
      {canRestock && (
        <div className="flex bg-white dark:bg-dark-card rounded-2xl border-2 dark:border-dark-border shadow-md p-1.5">
          <button onClick={() => { setActiveMode('transfer'); setBatchItems([]); }} className={`flex-1 py-3 font-black text-xs flex items-center justify-center space-x-2 rounded-xl transition-all ${mode === 'transfer' ? 'bg-brand-blue text-white shadow-lg' : 'text-gray-400 dark:text-gray-500 hover:bg-gray-50 dark:hover:bg-dark-bg'}`}>
            <Share2 className="w-4 h-4" />
            <span className="uppercase tracking-widest">物流調配</span>
          </button>
          <button onClick={() => { setActiveMode('restock'); setBatchItems([]); }} className={`flex-1 py-3 font-black text-xs flex items-center justify-center space-x-2 rounded-xl transition-all ${mode === 'restock' ? 'bg-brand-teal text-white shadow-lg' : 'text-gray-400 dark:text-gray-500 hover:bg-gray-50 dark:hover:bg-dark-bg'}`}>
            <PackagePlus className="w-4 h-4" />
            <span className="uppercase tracking-widest">入庫進貨</span>
          </button>
        </div>
      )}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-8">
        <div className="lg:col-span-5 bg-white dark:bg-dark-card p-8 rounded-[2.5rem] border-2 dark:border-dark-border shadow-xl space-y-5 h-fit">
          <div className="flex items-center space-x-4 mb-2">
            <div className={`p-3 rounded-2xl shadow-inner ${mode === 'restock' ? 'bg-brand-teal/10 text-brand-teal' : 'bg-brand-blue/10 text-brand-blue'}`}>
              {mode === 'restock' ? <PackagePlus className="w-6 h-6" /> : <Share2 className="w-6 h-6" />}
            </div>
            <h2 className="text-lg font-black text-gray-900 dark:text-gray-100 tracking-tight">{mode === 'restock' ? '進貨與採購' : '庫存調配'}</h2>
          </div>
          
          {mode === 'transfer' && <CustomSelect placeholder="選擇目的地校區" options={BRANCHES.filter(b => b.id !== branch.id).map(b => ({ value: b.id, label: b.name }))} value={targetBranch} onChange={setTargetBranch} />}
          
          <CustomSelect label="物資項目" options={stockableItems.map(i => ({ value: i.id, label: `${i.name} (${stocks.find(s=>s.branchId===branch.id&&s.itemId===i.id)?.quantity||0})` }))} value={selectedItem} onChange={setSelectedItem} />
          
          <div className="space-y-1.5">
            <label className="text-[10px] font-black uppercase tracking-widest text-gray-400 dark:text-gray-500 ml-1">操作數量</label>
            <input type="number" className="w-full p-3 bg-gray-50 dark:bg-dark-bg border-2 border-gray-100 dark:border-dark-border rounded-xl font-black text-xl dark:text-gray-100 outline-none focus:ring-4 focus:ring-brand-blue/10" value={amount} onFocus={(e) => e.target.value = ''} onChange={(e) => setAmount(parseInt(e.target.value) || 0)} />
          </div>
          
          <button onClick={addToBatch} className="w-full py-3.5 bg-gray-900 dark:bg-gray-100 dark:text-gray-900 text-white rounded-xl font-black text-sm shadow-lg transition-all hover:bg-brand-blue hover:text-white flex items-center justify-center space-x-2 active:scale-95">
            <Plus className="w-4 h-4" />
            <span>加入清單</span>
          </button>
        </div>

        <div className="lg:col-span-7 bg-gray-50/50 dark:bg-dark-bg/20 p-8 rounded-[3rem] border-2 border-dashed border-gray-200 dark:border-dark-border flex flex-col min-h-[350px] shadow-inner">
          <h3 className="text-xs font-black text-gray-900 dark:text-gray-100 mb-6 flex items-center space-x-2 tracking-widest uppercase">
            <Layers className="w-4 h-4 text-brand-blue" />
            <span>待提交任務 ({batchItems.length})</span>
          </h3>
          <div className="flex-1 space-y-2 mb-6 overflow-y-auto max-h-[350px] pr-1 custom-scrollbar">
            {batchItems.map((bi, idx) => (
              <div key={idx} className="bg-white dark:bg-dark-card p-4 rounded-xl border-2 border-gray-100 dark:border-dark-border flex items-center justify-between shadow-sm animate-in slide-in-from-right duration-300">
                <div className="flex items-center space-x-3">
                  <div className="w-8 h-8 rounded-lg bg-brand-blue/10 text-brand-blue flex items-center justify-center font-black text-[10px]">{idx + 1}</div>
                  <div>
                    <p className="font-black text-gray-800 dark:text-gray-200 text-sm leading-tight mb-0.5">{bi.name}</p>
                    <p className="text-[9px] font-black text-brand-teal uppercase tracking-widest">數量: {bi.qty}</p>
                  </div>
                </div>
                <button onClick={() => setBatchItems(prev => prev.filter((_, i) => i !== idx))} className="text-gray-300 hover:text-red-500 transition-all p-1.5"><Trash2 className="w-4 h-4" /></button>
              </div>
            ))}
            {batchItems.length === 0 && (
              <div className="h-full flex flex-col items-center justify-center text-gray-300 dark:text-gray-700 opacity-20">
                <Box className="w-16 h-16 mb-2" />
                <p className="font-black italic text-sm uppercase tracking-widest">目前清單為空</p>
              </div>
            )}
          </div>
          <button onClick={handleBatchSubmit} disabled={batchItems.length === 0} className="w-full py-4 bg-brand-blue text-white rounded-2xl font-black text-base shadow-xl disabled:opacity-30 flex items-center justify-center space-x-2 transition-all active:scale-95">
            <Send className="w-5 h-5" />
            <span>確認提交</span>
          </button>
        </div>
      </div>
    </div>
  );
};

export default Transfer;
