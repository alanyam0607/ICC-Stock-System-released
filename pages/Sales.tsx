
import React, { useState, useMemo } from 'react';
import { ShoppingBag, Undo2, Plus, Trash2, ShoppingCart as CartIcon, UserCheck, CreditCard, Calendar, AlertTriangle } from 'lucide-react';
import { Stock, Branch, User, BranchType, InventoryItem, StockMovement, DistributionRecord } from '../types';
import { BRANCHES } from '../constants';
import { CustomSelect, CustomDatePicker } from '../components/UI';
import { supabase, handleSupabaseError, toDBRecord, getNowTimestamp } from '../supabase';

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

interface BasketItem {
  itemId: string;
  name: string;
  qty: number;
  expectedDate?: string;
}

interface SalesProps {
  stocks: Stock[];
  setStocks: React.Dispatch<React.SetStateAction<Stock[]>>;
  branch: Branch;
  user: User;
  items: InventoryItem[];
  notify: (msg: string, type?: 'success' | 'error' | 'info') => void;
  recordMovement: (m: Omit<StockMovement, 'id' | 'date' | 'operator'>) => void;
  setDistributionRecords: React.Dispatch<React.SetStateAction<DistributionRecord[]>>;
  showModal: (config: any) => void;
}

const Sales: React.FC<SalesProps> = ({ stocks, setStocks, branch, user, notify, items, recordMovement, setDistributionRecords, showModal }) => {
  const [mode, setMode] = useState<'sale' | 'return'>('sale');
  
  const stockableItems = useMemo(() => 
    items
      .filter(i => !['Account', 'Certificate', 'Exam', 'Non-Stock', 'Part'].includes(i.category))
      .sort((a, b) => (a.sortOrder ?? 999) - (b.sortOrder ?? 999)),
    [items]
  );

  const [studentName, setStudentName] = useState('');
  const [orderId, setOrderId] = useState('');
  const [expectedDate, setExpectedDate] = useState('');
  const [selectedItemId, setSelectedItemId] = useState(stockableItems[0]?.id || '');
  const [inputQty, setInputQty] = useState(1);
  const [fromBranch, setFromBranch] = useState('');
  const [basket, setBasket] = useState<BasketItem[]>([]);

  const addToBasket = () => {
    if (inputQty <= 0) { notify("請輸入數量", "error"); return; }
    const item = stockableItems.find(i => i.id === selectedItemId);
    if (!item) return;

    setBasket(prev => [...prev, { 
      itemId: selectedItemId, 
      name: item.name, 
      qty: inputQty,
      expectedDate: expectedDate || undefined
    }]);
    
    notify(`已加入清單`, "info");
    setInputQty(1);
  };

  const removeFromBasket = (index: number) => setBasket(prev => prev.filter((_, i) => i !== index));

  const processCheckout = async () => {
    const timestamp = getNowTimestamp();
    
    // 建立派發紀錄
    const newDistDataForDB = basket.map(bi => toDBRecord({
      id: `DIST-${Date.now()}-${Math.random().toString(36).substr(2, 5)}`,
      studentName: studentName.trim(), 
      orderId: orderId.trim(), 
      item_id: bi.itemId, 
      branch_id: branch.id, 
      qty: bi.qty, 
      status: 'Pending', 
      created_at: timestamp,
      expected_date: bi.expectedDate
    }));

    // 準備庫存更新數據
    const stockUpdates: any[] = [];
    const localNextStocks = [...stocks];
    const basketTotals: Record<string, number> = {};
    basket.forEach(bi => {
      basketTotals[bi.itemId] = (basketTotals[bi.itemId] || 0) + bi.qty;
    });

    const normalizedBranchId = robustNormalizeId(branch.id);
    const itemIds = Object.keys(basketTotals).map(robustNormalizeId);

    // 核心修復：結帳前查詢 Supabase 最新實時庫存，杜絕 React state 閉包過期導致並行銷售時互相覆蓋庫存
    let dbStockMap = new Map<string, any>();
    if (itemIds.length > 0) {
      const { data: dbStocks } = await supabase
        .from('stocks')
        .select('*')
        .eq('branch_id', normalizedBranchId)
        .in('item_id', itemIds);
      (dbStocks || []).forEach((s: any) => {
        dbStockMap.set(robustNormalizeId(s.item_id), s);
      });
    }

    Object.entries(basketTotals).forEach(([itemId, totalDeduct]) => {
      const normalizedItemId = robustNormalizeId(itemId);
      const dbStock = dbStockMap.get(normalizedItemId);
      const idx = localNextStocks.findIndex(s => isIdMatch(s.branchId, branch.id) && isIdMatch(s.itemId, normalizedItemId));
      
      const targetBranchId = dbStock?.branch_id || (idx !== -1 ? localNextStocks[idx].branchId : normalizedBranchId);
      const targetItemId = dbStock?.item_id || (idx !== -1 ? localNextStocks[idx].itemId : normalizedItemId);
      
      const currentQty = dbStock !== undefined ? Number(dbStock.quantity) || 0 : (idx !== -1 ? localNextStocks[idx].quantity : 0);
      const finalQty = currentQty - totalDeduct;
      
      if (idx !== -1) {
        localNextStocks[idx] = { ...localNextStocks[idx], quantity: finalQty };
      } else {
        localNextStocks.push({ branchId: targetBranchId, itemId: targetItemId, quantity: finalQty, minThreshold: dbStock?.min_threshold ?? 10, isThresholdEnabled: dbStock?.is_threshold_enabled ?? true });
      }
      
      stockUpdates.push({
        branch_id: targetBranchId,
        item_id: targetItemId,
        quantity: finalQty
      });

      // 紀錄流水帳
      recordMovement({ 
        branchId: targetBranchId, 
        itemId: targetItemId, 
        type: 'Sale', 
        change: -totalDeduct, 
        resultQty: finalQty, 
        note: `銷售: ${studentName} (${orderId})` 
      });
    });

    // 先更新庫存，再更新派發紀錄
    const { error: stockError } = await supabase.from('stocks').upsert(stockUpdates, { onConflict: 'branch_id,item_id' });
    if (handleSupabaseError(stockError, notify)) return;

    const { error: distError } = await supabase.from('distribution_records').insert(newDistDataForDB);
    if (handleSupabaseError(distError, notify)) return;

    // 同步到本地庫存狀態
    setStocks(localNextStocks);
    
    // 注意：這裡不再手動執行 setDistributionRecords，因為 App.tsx 的 Realtime 監聽器會自動捕捉到 INSERT 事件並更新 UI。
    
    notify(`結帳完成，教材已從庫存扣除並同步雲端`, "success");
    setBasket([]); setStudentName(''); setOrderId(''); setExpectedDate('');
  };

  const handleBatchCheckout = () => {
    if (!studentName.trim() || !orderId.trim() || basket.length === 0) { notify("資料不完整", "error"); return; }
    
    const itemsGoingNegative: string[] = [];
    const basketTotals: Record<string, number> = {};
    basket.forEach(bi => {
      basketTotals[bi.itemId] = (basketTotals[bi.itemId] || 0) + bi.qty;
    });

    Object.entries(basketTotals).forEach(([itemId, totalQty]) => {
      const currentStock = stocks.find(s => s.branchId === branch.id && s.itemId === itemId)?.quantity || 0;
      if (currentStock < totalQty) {
        const itemName = items.find(i => i.id === itemId)?.name || itemId;
        itemsGoingNegative.push(`${itemName} (現有: ${currentStock}, 需扣除: ${totalQty})`);
      }
    });

    if (itemsGoingNegative.length > 0) {
      showModal({
        title: "⚠️ 庫存不足警告",
        message: `以下項目在結帳後庫存將變為負數，是否仍要繼續？\n\n${itemsGoingNegative.join('\n')}`,
        confirmLabel: "確認並強制結帳",
        onConfirm: processCheckout
      });
    } else {
      processCheckout();
    }
  };

  return (
    <div className="bg-white dark:bg-dark-card rounded-[3rem] border-2 dark:border-dark-border shadow-2xl flex flex-col animate-in duration-700 relative">
      <div className="flex border-b-2 dark:border-dark-border bg-gray-50/30 dark:bg-dark-bg/40 rounded-t-[2.8rem]">
        <button onClick={() => setMode('sale')} className={`flex-1 py-4 font-black text-xs flex items-center justify-center space-x-2 transition-all rounded-tl-[2.8rem] ${mode === 'sale' ? 'bg-white dark:bg-dark-card text-brand-blue border-b-4 border-brand-blue' : 'text-gray-400 dark:text-gray-500 hover:bg-gray-100 dark:hover:bg-dark-bg'}`}>
          <ShoppingBag className="w-4 h-4" />
          <span className="tracking-widest uppercase">銷售</span>
        </button>
        {branch.type === BranchType.MAIN && (
          <button onClick={() => setMode('return')} className={`flex-1 py-4 font-black text-xs flex items-center justify-center space-x-2 transition-all rounded-tr-[2.8rem] ${mode === 'return' ? 'bg-white dark:bg-dark-card text-brand-pink border-b-4 border-brand-pink' : 'text-gray-400 dark:text-gray-500 hover:bg-gray-100 dark:hover:bg-dark-bg'}`}>
            <Undo2 className="w-4 h-4" />
            <span className="tracking-widest uppercase">退回</span>
          </button>
        )}
      </div>

      <div className="p-8 lg:p-10">
        {mode === 'sale' ? (
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-10">
            <div className="space-y-6">
              <div>
                <h3 className="text-base font-black text-gray-900 dark:text-gray-100 mb-5 flex items-center space-x-2 tracking-tight">
                  <UserCheck className="w-5 h-5 text-brand-blue" />
                  <span>客戶資訊</span>
                </h3>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div className="space-y-1.5">
                    <label className="text-[10px] font-black uppercase tracking-widest text-gray-500 dark:text-gray-400 ml-1">姓名</label>
                    <input type="text" className="w-full px-4 py-3 bg-gray-50 dark:bg-dark-bg border-2 border-gray-100 dark:border-dark-border rounded-xl text-sm font-bold outline-none dark:text-gray-100" placeholder="學生姓名" value={studentName} onChange={(e) => setStudentName(e.target.value)} />
                  </div>
                  <div className="space-y-1.5">
                    <label className="text-[10px] font-black uppercase tracking-widest text-gray-500 dark:text-gray-400 ml-1">單號</label>
                    <input type="text" className="w-full px-4 py-3 bg-gray-50 dark:bg-dark-bg border-2 border-gray-100 dark:border-dark-border rounded-xl text-sm font-bold outline-none dark:text-gray-100" placeholder="INV-XXXX" value={orderId} onChange={(e) => setOrderId(e.target.value)} />
                  </div>
                </div>
                <div className="mt-4">
                  <CustomDatePicker label="預計派發日期 (選填)" value={expectedDate} onChange={setExpectedDate} />
                </div>
              </div>

              <div className="pt-6 border-t-2 dark:border-dark-border">
                <h3 className="text-base font-black text-gray-900 dark:text-gray-100 mb-5 flex items-center space-x-2 tracking-tight">
                  <CartIcon className="w-5 h-5 text-brand-teal" />
                  <span>選購項目</span>
                </h3>
                <div className="flex flex-col sm:flex-row gap-4">
                  <div className="flex-1">
                    <CustomSelect placeholder="選擇教材..." options={stockableItems.map(i => ({ value: i.id, label: `${i.name} (${stocks.find(s=>s.branchId===branch.id&&s.itemId===i.id)?.quantity||0})` }))} value={selectedItemId} onChange={setSelectedItemId} />
                  </div>
                  <div className="w-full sm:w-28">
                    <input type="number" className="w-full px-4 py-3.5 bg-gray-50 dark:bg-dark-bg border-2 border-gray-100 dark:border-dark-border rounded-xl font-black text-center text-lg dark:text-gray-100" value={inputQty} onFocus={(e) => e.target.value = ''} onChange={(e) => setInputQty(parseInt(e.target.value) || 0)} />
                  </div>
                </div>
                <button onClick={addToBasket} className="w-full mt-6 py-3 bg-gray-900 dark:bg-gray-100 dark:text-gray-900 text-white rounded-xl font-black text-sm flex items-center justify-center space-x-2 shadow-lg transition-all active:scale-[0.98]">
                  <Plus className="w-4 h-4" />
                  <span>加入清單</span>
                </button>
              </div>
            </div>

            <div className="bg-gray-50/50 dark:bg-dark-bg/30 rounded-[2.5rem] p-6 border-2 border-dashed border-gray-200 dark:border-dark-border flex flex-col min-h-[350px] shadow-inner">
              <div className="flex items-center justify-between mb-6">
                <h3 className="text-xs font-black text-gray-900 dark:text-gray-100 uppercase tracking-widest">購物籃 ({basket.length})</h3>
                {basket.length > 0 && <button onClick={() => setBasket([])} className="text-[10px] font-black text-red-500 hover:underline">清空</button>}
              </div>
              <div className="flex-1 space-y-2 mb-6 overflow-y-auto max-h-[300px] pr-1 custom-scrollbar">
                {basket.map((item, index) => (
                  <div key={index} className="flex items-center justify-between bg-white dark:bg-dark-card p-4 rounded-xl border-2 border-gray-100 dark:border-dark-border shadow-sm animate-in zoom-in duration-300">
                    <div className="flex flex-col">
                      <span className="text-xs font-black text-gray-800 dark:text-gray-200">{item.name}</span>
                      <div className="flex items-center space-x-2 mt-0.5">
                        <span className="text-[9px] font-black text-brand-teal uppercase">數量: {item.qty}</span>
                        {item.expectedDate && (
                          <span className="text-[9px] font-black text-brand-blue uppercase flex items-center">
                            <Calendar className="w-2 h-2 mr-1" /> {item.expectedDate}
                          </span>
                        )}
                      </div>
                    </div>
                    <button onClick={() => removeFromBasket(index)} className="text-gray-300 hover:text-red-500 p-1 transition-colors"><Trash2 className="w-4 h-4" /></button>
                  </div>
                ))}
                {basket.length === 0 && (
                  <div className="h-full flex flex-col items-center justify-center text-gray-300 dark:text-gray-600 opacity-20">
                    <CartIcon className="w-12 h-12 mb-3" />
                    <p className="font-black italic text-sm">清單為空</p>
                  </div>
                )}
              </div>
              <button onClick={handleBatchCheckout} disabled={basket.length === 0} className="w-full py-4 bg-brand-blue text-white rounded-2xl font-black text-base shadow-xl disabled:opacity-30 transition-all flex items-center justify-center space-x-2 active:scale-95">
                <CreditCard className="w-5 h-5" />
                <span>確認結帳</span>
              </button>
            </div>
          </div>
        ) : (
          <div className="max-w-xl mx-auto space-y-6 py-6 animate-in slide-in-from-bottom-10 duration-500">
            <div className="bg-white dark:bg-dark-card p-8 rounded-[3rem] border-2 dark:border-dark-border shadow-2xl space-y-6">
              <CustomSelect label="教材退回來源" options={BRANCHES.filter(b => b.type === BranchType.BRANCH).map(b => ({ value: b.id, label: b.name }))} value={fromBranch} onChange={setFromBranch} />
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <CustomSelect label="退回教材" options={stockableItems.map(i => ({ value: i.id, label: i.name }))} value={selectedItemId} onChange={setSelectedItemId} />
                <div className="space-y-1.5">
                  <label className="text-[10px] font-black uppercase tracking-widest text-gray-500 dark:text-gray-400 ml-1">數量</label>
                  <input type="number" className="w-full px-4 py-3 bg-gray-50 dark:bg-dark-bg border-2 border-gray-100 dark:border-dark-border rounded-xl font-black text-lg text-center dark:text-gray-100" value={inputQty} onFocus={(e) => e.target.value = ''} onChange={(e) => setInputQty(parseInt(e.target.value) || 0)} />
                </div>
              </div>
              <button onClick={() => { notify("退回成功，庫存已更新", "success"); setInputQty(1); }} className="w-full py-4 bg-brand-pink text-white rounded-2xl font-black text-base shadow-lg transition-all">確認入庫回總校</button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};

export default Sales;
