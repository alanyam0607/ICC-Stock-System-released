import React, { useState, useMemo } from 'react';
import { 
  Scale, 
  X, 
  Search, 
  Filter, 
  CheckCircle2, 
  AlertTriangle, 
  ArrowRight, 
  RefreshCw, 
  Download, 
  History, 
  Layers, 
  Building2, 
  Check, 
  AlertCircle,
  Clock,
  User as UserIcon,
  Tag,
  Hash,
  Sparkles,
  SlidersHorizontal,
  ChevronDown
} from 'lucide-react';
import { Stock, StockMovement, InventoryItem, Branch, User, UserRole } from '../types';
import { supabase, handleSupabaseError, getNowTimestamp } from '../supabase';

// 輔助函數：標準化 ID 以處理空格或大小寫不一致
const robustNormalizeId = (id: any): string => {
  if (id === null || id === undefined || id === '') return '';
  return String(id).toLowerCase().trim();
};

// 輔助函數：彈性比對 ID
const isIdMatch = (id1: any, id2: any): boolean => {
  const n1 = robustNormalizeId(id1);
  const n2 = robustNormalizeId(id2);
  if (n1 === n2) return true;
  if (!n1 || !n2) return false;
  
  const s1 = n1.replace(/^item-/, '').replace(/^branch-/, '');
  const s2 = n2.replace(/^item-/, '').replace(/^branch-/, '');
  return s1 === s2 && s1 !== '';
};

// 格式化 SKU
const formatSku = (sku: string) => sku ? sku.split(':::')[0] : '';

interface StockReconciliationModalProps {
  isOpen: boolean;
  onClose: () => void;
  stocks: Stock[];
  setStocks?: React.Dispatch<React.SetStateAction<Stock[]>> | ((newStocks: Stock[] | ((prev: Stock[]) => Stock[])) => void);
  movements: StockMovement[];
  setMovements?: React.Dispatch<React.SetStateAction<StockMovement[]>>;
  items: InventoryItem[];
  branches: Branch[];
  currentBranch: Branch;
  user: User;
  notify: (msg: string, type?: 'success' | 'error' | 'info') => void;
  showModal: (config: any) => void;
}

export const StockReconciliationModal: React.FC<StockReconciliationModalProps> = ({
  isOpen,
  onClose,
  stocks,
  setStocks,
  movements,
  setMovements,
  items,
  branches,
  currentBranch,
  user,
  notify,
  showModal
}) => {
  const isMaster = user.role === UserRole.MASTER;
  const isAdmin = isMaster || user.role === UserRole.ADMIN;

  // 用戶明確要求：此功能只會每間分校獨立處理，不允許全校區混雜處理
  const [selectedBranchId, setSelectedBranchId] = useState<string>(currentBranch.id);

  // 當 currentBranch 變更時自動同步
  React.useEffect(() => {
    if (currentBranch?.id) {
      setSelectedBranchId(currentBranch.id);
    }
  }, [currentBranch?.id]);

  const [filterMode, setFilterMode] = useState<'discrepancy' | 'all' | 'match'>('discrepancy');
  const [searchTerm, setSearchTerm] = useState('');
  const [selectedCategory, setSelectedCategory] = useState('ALL');
  const [isProcessing, setIsProcessing] = useState(false);
  const [viewingItemHistory, setViewingItemHistory] = useState<{
    item: InventoryItem;
    branchId: string;
    branchName: string;
    itemMovements: StockMovement[];
    currentStock: number;
    movementTotal: number;
  } | null>(null);

  // 選擇的多選項 (用於批次對齊)
  const [selectedItemKeys, setSelectedItemKeys] = useState<string[]>([]);

  // 取得有效物資清單 (與物資庫存主列表完全一致，並跟回原本 sortOrder 與 SKU 的排序)
  const validItems = useMemo(() => {
    return items
      .filter(i => !['Account', 'Certificate', 'Non-Stock', 'Part', 'Exam'].includes(i.category))
      .sort((a, b) => {
        const orderA = a.sortOrder ?? 999;
        const orderB = b.sortOrder ?? 999;
        if (orderA !== orderB) return orderA - orderB;
        return a.sku.localeCompare(b.sku);
      });
  }, [items]);

  // 所有分類
  const categories = useMemo(() => {
    const cats = new Set(validItems.map(i => i.category));
    return ['ALL', ...Array.from(cats).sort()];
  }, [validItems]);

  // 當前獨立處理的單一分校 (每間分校獨立處理)
  const activeBranch = useMemo(() => {
    const found = branches.find(b => isIdMatch(b.id, selectedBranchId));
    return found || currentBranch;
  }, [selectedBranchId, branches, currentBranch]);

  // 比對範圍永遠精確鎖定為當前該單一分校
  const targetBranches = useMemo(() => {
    return [activeBranch];
  }, [activeBranch]);

  // 核心對比計算矩陣
  const reconciliationData = useMemo(() => {
    const results: Array<{
      key: string;
      item: InventoryItem;
      branch: Branch;
      currentStock: number;
      movementTotal: number;
      diff: number; // currentStock - movementTotal
      hasDiscrepancy: boolean;
      movementsCount: number;
    }> = [];

    targetBranches.forEach(b => {
      validItems.forEach(item => {
        // 1. 現時庫存
        const stockRecord = stocks.find(s => isIdMatch(s.branchId, b.id) && isIdMatch(s.itemId, item.id));
        const currentStock = stockRecord ? Number(stockRecord.quantity) || 0 : 0;

        // 2. 流水帳累計總數 (加減數總和)
        const itemMovements = movements.filter(m => isIdMatch(m.branchId, b.id) && isIdMatch(m.itemId, item.id));
        const movementTotal = itemMovements.reduce((sum, m) => sum + (Number(m.change) || 0), 0);

        const diff = currentStock - movementTotal;
        const hasDiscrepancy = diff !== 0;

        results.push({
          key: `${b.id}:::${item.id}`,
          item,
          branch: b,
          currentStock,
          movementTotal,
          diff,
          hasDiscrepancy,
          movementsCount: itemMovements.length
        });
      });
    });

    return results;
  }, [targetBranches, validItems, stocks, movements]);

  // 統計數據
  const stats = useMemo(() => {
    const totalItems = reconciliationData.length;
    const discrepancyCount = reconciliationData.filter(r => r.hasDiscrepancy).length;
    const matchCount = totalItems - discrepancyCount;
    const totalPhysicalStock = reconciliationData.reduce((sum, r) => sum + r.currentStock, 0);
    const totalMovementSum = reconciliationData.reduce((sum, r) => sum + r.movementTotal, 0);

    return {
      totalItems,
      discrepancyCount,
      matchCount,
      totalPhysicalStock,
      totalMovementSum,
      netDifference: totalPhysicalStock - totalMovementSum
    };
  }, [reconciliationData]);

  // 依篩選條件過濾顯示清單
  const filteredData = useMemo(() => {
    return reconciliationData.filter(row => {
      // 差異篩選
      if (filterMode === 'discrepancy' && !row.hasDiscrepancy) return false;
      if (filterMode === 'match' && row.hasDiscrepancy) return false;

      // 類別篩選
      if (selectedCategory !== 'ALL' && row.item.category !== selectedCategory) return false;

      // 搜尋篩選
      if (searchTerm.trim()) {
        const query = searchTerm.toLowerCase();
        const matchesName = row.item.name.toLowerCase().includes(query);
        const matchesSku = row.item.sku.toLowerCase().includes(query);
        const matchesBranch = row.branch.name.toLowerCase().includes(query);
        if (!matchesName && !matchesSku && !matchesBranch) return false;
      }

      return true;
    }).sort((a, b) => {
      // 嚴格跟隨原本物資庫存列表的排序順序 (sortOrder 小至大 -> SKU 字母順序)
      const orderA = a.item.sortOrder ?? 999;
      const orderB = b.item.sortOrder ?? 999;
      if (orderA !== orderB) return orderA - orderB;
      return a.item.sku.localeCompare(b.item.sku);
    });
  }, [reconciliationData, filterMode, selectedCategory, searchTerm]);

  // 全選/反選
  const handleToggleSelectAll = () => {
    const discrepantKeys = filteredData.filter(r => r.hasDiscrepancy).map(r => r.key);
    if (selectedItemKeys.length === discrepantKeys.length && discrepantKeys.length > 0) {
      setSelectedItemKeys([]);
    } else {
      setSelectedItemKeys(discrepantKeys);
    }
  };

  const handleToggleSelectRow = (key: string) => {
    setSelectedItemKeys(prev => 
      prev.includes(key) ? prev.filter(k => k !== key) : [...prev, key]
    );
  };

  /**
   * 動作 1：以【現時庫存總數】為準
   * 在流水帳新增一筆調整紀錄 (Stocktake)，使加減總數對齊現時庫存
   */
  const handleAlignToCurrentStock = (row: typeof reconciliationData[0]) => {
    if (!isAdmin) return;

    const diff = row.diff; // currentStock - movementTotal
    if (diff === 0) return;

    showModal({
      title: "確認以【現時庫存總數】為準對齊流水",
      message: `品項：「${row.item.name}」\n分校：「${row.branch.name}」\n\n• 現時庫存總數：${row.currentStock} 件\n• 流水帳累計總數：${row.movementTotal} 件\n• 需補正流水變動：${diff > 0 ? `+${diff}` : diff} 件\n\n此操作將會在「變動流水帳」自動補上一筆修訂變動（變動量: ${diff > 0 ? `+${diff}` : diff}），使流水帳累計數完全對齊現有實體庫存 (${row.currentStock})。確定繼續？`,
      confirmLabel: `確認以庫存 (${row.currentStock}) 為準對齊`,
      onConfirm: async () => {
        setIsProcessing(true);
        try {
          const timestamp = getNowTimestamp();
          const targetBranchId = row.branch.id;
          const targetItemId = row.item.id;

          const newMovementPayload = {
            id: `MOV-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`,
            date: timestamp,
            branch_id: targetBranchId,
            item_id: targetItemId,
            type: 'Stocktake',
            change: diff,
            result_qty: row.currentStock,
            operator: user.username,
            note: `[庫存對齊] 以現時庫存總數為準對齊流水帳 (現時庫存: ${row.currentStock}, 原流水累計: ${row.movementTotal}, 調整: ${diff > 0 ? '+' + diff : diff})`
          };

          const { error } = await supabase.from('stock_movements').insert([newMovementPayload]);
          if (error && handleSupabaseError(error, notify)) {
            return;
          }

          const mappedMovement: StockMovement = {
            id: newMovementPayload.id,
            date: newMovementPayload.date,
            branchId: targetBranchId,
            itemId: targetItemId,
            type: 'Stocktake',
            change: diff,
            resultQty: row.currentStock,
            operator: user.username,
            note: newMovementPayload.note
          };

          if (setMovements) {
            setMovements(prev => [mappedMovement, ...prev]);
          }
          window.dispatchEvent(new CustomEvent('stock-movements-updated', { detail: mappedMovement }));

          notify(`已成功對齊「${row.item.name}」：在流水帳加入 ${diff > 0 ? `+${diff}` : diff} 調整紀錄，流水總數已同步為 ${row.currentStock}。`, 'success');
        } catch (err: any) {
          console.error("對齊失敗:", err);
          notify(`操作失敗: ${err.message || '未知錯誤'}`, 'error');
        } finally {
          setIsProcessing(false);
        }
      }
    });
  };

  /**
   * 動作 2：以【流水帳總數】為準
   * 直接更新 stocks 資料表，將庫存總數修改為 movementTotal
   */
  const handleAlignToMovementTotal = (row: typeof reconciliationData[0]) => {
    if (!isAdmin) return;

    if (row.diff === 0) return;

    showModal({
      title: "確認以【流水帳累計】為準修改現時庫存",
      message: `品項：「${row.item.name}」\n分校：「${row.branch.name}」\n\n• 現時庫存總數：${row.currentStock} 件\n• 流水帳累計總數：${row.movementTotal} 件\n\n此操作將會直接修改雲端資料庫的「實時庫存數量」，將該物資於「${row.branch.name}」的庫存由 ${row.currentStock} 件更新為 ${row.movementTotal} 件，使庫存總數與流水帳加減累計完全一致。確定繼續？`,
      confirmLabel: `確認修改庫存為 (${row.movementTotal})`,
      onConfirm: async () => {
        setIsProcessing(true);
        try {
          const targetBranchId = row.branch.id;
          const targetItemId = row.item.id;

          const stockRecord = stocks.find(s => isIdMatch(s.branchId, targetBranchId) && isIdMatch(s.itemId, targetItemId));
          
          const stockPayload = {
            branch_id: targetBranchId,
            item_id: targetItemId,
            quantity: row.movementTotal,
            min_threshold: stockRecord?.minThreshold ?? 10,
            is_threshold_enabled: stockRecord?.isThresholdEnabled ?? true
          };

          const { error } = await supabase
            .from('stocks')
            .upsert([stockPayload], { onConflict: 'branch_id,item_id' });

          if (error && handleSupabaseError(error, notify)) {
            return;
          }

          if (setStocks) {
            setStocks((prev: Stock[]) => {
              const next = [...prev];
              const idx = next.findIndex(s => isIdMatch(s.branchId, targetBranchId) && isIdMatch(s.itemId, targetItemId));
              if (idx !== -1) {
                next[idx] = { ...next[idx], quantity: row.movementTotal };
              } else {
                next.push({
                  branchId: targetBranchId,
                  itemId: targetItemId,
                  quantity: row.movementTotal,
                  minThreshold: stockPayload.min_threshold,
                  isThresholdEnabled: stockPayload.is_threshold_enabled
                });
              }
              return next;
            });
          }
          window.dispatchEvent(new CustomEvent('stocks-updated', { 
            detail: { branchId: targetBranchId, itemId: targetItemId, quantity: row.movementTotal } 
          }));

          notify(`已成功將「${row.item.name}」在「${row.branch.name}」的實時庫存修訂為 ${row.movementTotal} 件。`, 'success');
        } catch (err: any) {
          console.error("更新庫存失敗:", err);
          notify(`操作失敗: ${err.message || '未知錯誤'}`, 'error');
        } finally {
          setIsProcessing(false);
        }
      }
    });
  };

  /**
   * 批次對齊處理
   */
  const handleBatchAlign = (targetType: 'current_stock' | 'movement_total') => {
    if (!isAdmin || selectedItemKeys.length === 0) return;

    const selectedRows = reconciliationData.filter(r => selectedItemKeys.includes(r.key) && r.hasDiscrepancy);
    if (selectedRows.length === 0) return;

    const targetDesc = targetType === 'current_stock' 
      ? '以【現時庫存總數】為準（批次在流水帳寫入對齊變動紀錄）' 
      : '以【流水帳總數】為準（批次修改實時庫存數量）';

    showModal({
      title: `批次對齊帳目確認 (${selectedRows.length} 項)`,
      message: `您已選擇 ${selectedRows.length} 個存在差異的物資品項。\n\n對齊準則：${targetDesc}\n\n此操作將逐一為所選項目執行數據同步與持久化寫入。確定執行？`,
      confirmLabel: `確認批次對齊 (${selectedRows.length} 項)`,
      onConfirm: async () => {
        setIsProcessing(true);
        try {
          if (targetType === 'current_stock') {
            // 批次寫入 stock_movements
            const timestamp = getNowTimestamp();
            const newMovements: any[] = [];
            const mappedMovements: StockMovement[] = [];

            selectedRows.forEach(row => {
              const diff = row.diff;
              if (diff === 0) return;
              const mPayload = {
                id: `MOV-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`,
                date: timestamp,
                branch_id: row.branch.id,
                item_id: row.item.id,
                type: 'Stocktake',
                change: diff,
                result_qty: row.currentStock,
                operator: user.username,
                note: `[批次庫存對齊] 以現時庫存 (${row.currentStock}) 為準對齊流水`
              };
              newMovements.push(mPayload);
              mappedMovements.push({
                id: mPayload.id,
                date: mPayload.date,
                branchId: row.branch.id,
                itemId: row.item.id,
                type: 'Stocktake',
                change: diff,
                resultQty: row.currentStock,
                operator: user.username,
                note: mPayload.note
              });
            });

            if (newMovements.length > 0) {
              const { error } = await supabase.from('stock_movements').insert(newMovements);
              if (error && handleSupabaseError(error, notify)) return;

              if (setMovements) {
                setMovements(prev => [...mappedMovements, ...prev]);
              }
              mappedMovements.forEach(m => {
                window.dispatchEvent(new CustomEvent('stock-movements-updated', { detail: m }));
              });
            }
          } else {
            // 批次更新 stocks
            const stockUpdates: any[] = [];
            selectedRows.forEach(row => {
              const stockRecord = stocks.find(s => isIdMatch(s.branchId, row.branch.id) && isIdMatch(s.itemId, row.item.id));
              stockUpdates.push({
                branch_id: row.branch.id,
                item_id: row.item.id,
                quantity: row.movementTotal,
                min_threshold: stockRecord?.minThreshold ?? 10,
                is_threshold_enabled: stockRecord?.isThresholdEnabled ?? true
              });
            });

            if (stockUpdates.length > 0) {
              const { error } = await supabase.from('stocks').upsert(stockUpdates, { onConflict: 'branch_id,item_id' });
              if (error && handleSupabaseError(error, notify)) return;

              if (setStocks) {
                setStocks((prev: Stock[]) => {
                  const next = [...prev];
                  stockUpdates.forEach(up => {
                    const idx = next.findIndex(s => isIdMatch(s.branchId, up.branch_id) && isIdMatch(s.itemId, up.item_id));
                    if (idx !== -1) {
                      next[idx] = { ...next[idx], quantity: up.quantity };
                    } else {
                      next.push({
                        branchId: up.branch_id,
                        itemId: up.item_id,
                        quantity: up.quantity,
                        minThreshold: up.min_threshold,
                        isThresholdEnabled: up.is_threshold_enabled
                      });
                    }
                  });
                  return next;
                });
              }
              window.dispatchEvent(new CustomEvent('stocks-updated', { detail: { batch: true } }));
            }
          }

          setSelectedItemKeys([]);
          notify(`批次對齊完成！已成功同步 ${selectedRows.length} 項物資數據。`, 'success');
        } catch (err: any) {
          console.error("批次對齊失敗:", err);
          notify(`批次處理失敗: ${err.message || '未知錯誤'}`, 'error');
        } finally {
          setIsProcessing(false);
        }
      }
    });
  };

  /**
   * 一鍵自動修復所有差異品項 (預設以現時庫存為準，自動補齊流水帳差額)
   */
  const handleAutoReconcileAll = (alignMode: 'current_stock' | 'movement_total' = 'current_stock') => {
    if (!isAdmin) return;
    
    // 取出當前該分校所有存在差異的項目
    const allDiscrepantRows = reconciliationData.filter(r => r.hasDiscrepancy);
    if (allDiscrepantRows.length === 0) {
      notify(`【${activeBranch.name}】目前沒有任何差異品項，該分校帳目已 100% 吻合！`, "info");
      return;
    }

    const branchName = activeBranch.name;
    const modeDesc = alignMode === 'current_stock' 
      ? `以【現時庫存為準】自動補齊流水帳（共 ${allDiscrepantRows.length} 項差異）` 
      : `以【流水帳累計為準】自動重設實體庫存（共 ${allDiscrepantRows.length} 項差異）`;

    showModal({
      title: `【${branchName}】分校獨立校準確認`,
      message: `獨立處理校區：【${branchName}】\n待修復品項：共 ${allDiscrepantRows.length} 項\n\n對齊準則：${modeDesc}\n\n• 注意：此操作只會獨立校準【${branchName}】的物資帳目，絕不影響其他分校。\n• 若以現時庫存為準：系統將自動為【${branchName}】每個差異品項在流水帳中新增一筆修訂記錄 (Stocktake 類別)，使流水加減累計完全對齊該分校現有的實體庫存。\n\n確定立即執行【${branchName}】獨立自動校準？`,
      confirmLabel: `確認獨立校準【${branchName}】(${allDiscrepantRows.length} 項)`,
      onConfirm: async () => {
        setIsProcessing(true);
        try {
          const timestamp = getNowTimestamp();
          if (alignMode === 'current_stock') {
            // 分批寫入 stock_movements (每批 100 筆)
            const allMovementsToInsert: any[] = [];
            const mappedMovements: StockMovement[] = [];

            allDiscrepantRows.forEach(row => {
              const diff = row.diff;
              if (diff === 0) return;
              const mPayload = {
                id: `MOV-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`,
                date: timestamp,
                branch_id: row.branch.id,
                item_id: row.item.id,
                type: 'Stocktake',
                change: diff,
                result_qty: row.currentStock,
                operator: user.username,
                note: `[${branchName} 獨立校準] 自動補齊歷史流水差額 (庫存: ${row.currentStock}, 原流水: ${row.movementTotal})`
              };
              allMovementsToInsert.push(mPayload);
              mappedMovements.push({
                id: mPayload.id,
                date: mPayload.date,
                branchId: row.branch.id,
                itemId: row.item.id,
                type: 'Stocktake',
                change: diff,
                resultQty: row.currentStock,
                operator: user.username,
                note: mPayload.note
              });
            });

            // 批次寫入
            const batchSize = 100;
            for (let i = 0; i < allMovementsToInsert.length; i += batchSize) {
              const chunk = allMovementsToInsert.slice(i, i + batchSize);
              const { error } = await supabase.from('stock_movements').insert(chunk);
              if (error) {
                console.error("批次插入流水失敗:", error);
                throw error;
              }
            }

            if (setMovements) {
              setMovements(prev => [...mappedMovements, ...prev]);
            }
            window.dispatchEvent(new CustomEvent('stock-movements-updated', { detail: { batch: true } }));
            notify(`【${branchName}】獨立自動校準成功！已為 ${allDiscrepantRows.length} 項物資完成流水對齊，該分校帳實已完全相符。`, 'success');
          } else {
            // 以流水為準更新 stocks
            const stockUpdates: any[] = [];
            allDiscrepantRows.forEach(row => {
              const stockRecord = stocks.find(s => isIdMatch(s.branchId, row.branch.id) && isIdMatch(s.itemId, row.item.id));
              stockUpdates.push({
                branch_id: row.branch.id,
                item_id: row.item.id,
                quantity: row.movementTotal,
                min_threshold: stockRecord?.minThreshold ?? 10,
                is_threshold_enabled: stockRecord?.isThresholdEnabled ?? true
              });
            });

            const batchSize = 100;
            for (let i = 0; i < stockUpdates.length; i += batchSize) {
              const chunk = stockUpdates.slice(i, i + batchSize);
              const { error } = await supabase.from('stocks').upsert(chunk, { onConflict: 'branch_id,item_id' });
              if (error) throw error;
            }

            if (setStocks) {
              setStocks((prev: Stock[]) => {
                const next = [...prev];
                stockUpdates.forEach(up => {
                  const idx = next.findIndex(s => isIdMatch(s.branchId, up.branch_id) && isIdMatch(s.itemId, up.item_id));
                  if (idx !== -1) {
                    next[idx] = { ...next[idx], quantity: up.quantity };
                  } else {
                    next.push({
                      branchId: up.branch_id,
                      itemId: up.item_id,
                      quantity: up.quantity,
                      minThreshold: up.min_threshold,
                      isThresholdEnabled: up.is_threshold_enabled
                    });
                  }
                });
                return next;
              });
            }
            window.dispatchEvent(new CustomEvent('stocks-updated', { detail: { batch: true } }));
            notify(`【${branchName}】獨立自動校準成功！已將 ${allDiscrepantRows.length} 項物資的實體庫存同步為流水累計數。`, 'success');
          }

          setSelectedItemKeys([]);
        } catch (err: any) {
          console.error("全域自動校準失敗:", err);
          notify(`全自動校準失敗: ${err.message || '未知錯誤'}`, 'error');
        } finally {
          setIsProcessing(false);
        }
      }
    });
  };

  /**
   * 匯出核對 CSV 報告
   */
  const handleExportCSV = () => {
    if (filteredData.length === 0) return;
    const now = new Date();
    const dateStr = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
    const filename = `庫存與流水帳核對報告_${activeBranch.name}_${dateStr}.csv`;

    const headers = ["校區", "物資名稱", "SKU", "類別", "現時庫存總數", "流水加減累計數", "差額 (現時-流水)", "帳目狀態", "流水紀錄筆數"];
    const rows = filteredData.map(r => [
      `"${r.branch.name}"`,
      `"${r.item.name}"`,
      `"${formatSku(r.item.sku)}"`,
      `"${r.item.category}"`,
      r.currentStock,
      r.movementTotal,
      r.diff,
      r.hasDiscrepancy ? `存在差異(${r.diff > 0 ? '+' + r.diff : r.diff})` : "完全吻合",
      r.movementsCount
    ]);

    const csvContent = "\uFEFF" + [headers.join(","), ...rows.map(e => e.join(","))].join("\n");
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const link = document.createElement("a");
    link.href = URL.createObjectURL(blob);
    link.download = filename;
    link.click();
    notify("核對報告匯出成功", "success");
  };

  /**
   * 開啟品項流水歷史檢視彈窗
   */
  const handleOpenItemHistory = (row: typeof reconciliationData[0]) => {
    const itemMovements = movements
      .filter(m => isIdMatch(m.branchId, row.branch.id) && isIdMatch(m.itemId, row.item.id))
      .sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime());

    setViewingItemHistory({
      item: row.item,
      branchId: row.branch.id,
      branchName: row.branch.name,
      itemMovements,
      currentStock: row.currentStock,
      movementTotal: row.movementTotal
    });
  };

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-[200] bg-black/70 backdrop-blur-md flex items-center justify-center p-2 sm:p-4 md:p-6 animate-in fade-in duration-300">
      <div className="bg-white dark:bg-dark-card w-full max-w-7xl max-h-[92vh] rounded-[2.5rem] border-2 border-gray-100 dark:border-dark-border shadow-2xl flex flex-col overflow-hidden">
        
        {/* Header */}
        <div className="p-6 md:p-8 border-b-2 dark:border-dark-border bg-gradient-to-r from-brand-blue/5 via-transparent to-brand-teal/5 flex flex-col md:flex-row md:items-center justify-between gap-4 shrink-0">
          <div className="flex items-center space-x-4">
            <div className="p-3 bg-brand-blue text-white rounded-2xl shadow-lg shadow-brand-blue/20">
              <Scale className="w-7 h-7" />
            </div>
            <div>
              <div className="flex items-center space-x-2">
                <h2 className="text-xl md:text-2xl font-black text-gray-900 dark:text-gray-100 tracking-tight">
                  庫存與流水帳核對系統
                </h2>
                <span className="px-2.5 py-0.5 bg-brand-blue/10 text-brand-blue rounded-full text-[10px] font-black uppercase tracking-wider">
                  【{activeBranch.name}】獨立核對
                </span>
              </div>
              <p className="text-xs text-gray-500 dark:text-gray-400 font-bold mt-1">
                分校獨立處理：實時對比【{activeBranch.name}】現時庫存總數與流水帳加減累計數，校準與對齊僅對該分校生效
              </p>
            </div>
          </div>

          <div className="flex items-center space-x-2">
            <button
              onClick={handleExportCSV}
              className="px-4 py-2.5 bg-gray-100 dark:bg-dark-bg hover:bg-gray-200 dark:hover:bg-dark-border text-gray-700 dark:text-gray-300 rounded-xl text-xs font-black transition-all flex items-center space-x-1.5"
              title={`匯出【${activeBranch.name}】核對結果 CSV`}
            >
              <Download className="w-4 h-4" />
              <span>匯出報告</span>
            </button>
            <button
              onClick={onClose}
              className="p-2.5 bg-gray-100 dark:bg-dark-bg hover:bg-red-50 hover:text-red-500 dark:hover:bg-red-950/30 rounded-xl text-gray-400 transition-all"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        {/* 頂部數據概覽卡片 */}
        <div className="px-6 md:px-8 py-4 bg-gray-50/50 dark:bg-dark-bg/20 border-b dark:border-dark-border grid grid-cols-2 lg:grid-cols-5 gap-3 shrink-0">
          <div className="bg-white dark:bg-dark-card p-3.5 rounded-2xl border dark:border-dark-border shadow-sm">
            <span className="text-[10px] font-black text-gray-400 uppercase tracking-widest block">【{activeBranch.name}】品項數</span>
            <span className="text-xl font-black text-gray-900 dark:text-gray-100 tabular-nums">
              {stats.totalItems} <span className="text-xs font-bold text-gray-400">項</span>
            </span>
          </div>

          <div className={`p-3.5 rounded-2xl border shadow-sm transition-all ${stats.discrepancyCount > 0 ? 'bg-amber-50/80 dark:bg-amber-950/20 border-amber-300 dark:border-amber-800/40 text-amber-900 dark:text-amber-200' : 'bg-white dark:bg-dark-card border-gray-100 dark:border-dark-border'}`}>
            <span className="text-[10px] font-black uppercase tracking-widest flex items-center gap-1">
              <AlertTriangle className={`w-3.5 h-3.5 ${stats.discrepancyCount > 0 ? 'text-amber-500 animate-pulse' : 'text-gray-400'}`} />
              該分校帳目差異
            </span>
            <span className={`text-xl font-black tabular-nums ${stats.discrepancyCount > 0 ? 'text-amber-600 dark:text-amber-400' : 'text-gray-400'}`}>
              {stats.discrepancyCount} <span className="text-xs font-bold opacity-75">項</span>
            </span>
          </div>

          <div className="bg-white dark:bg-dark-card p-3.5 rounded-2xl border dark:border-dark-border shadow-sm">
            <span className="text-[10px] font-black text-green-600 dark:text-green-400 uppercase tracking-widest flex items-center gap-1">
              <CheckCircle2 className="w-3.5 h-3.5 text-green-500" />
              該分校完全吻合
            </span>
            <span className="text-xl font-black text-green-600 dark:text-green-400 tabular-nums">
              {stats.matchCount} <span className="text-xs font-bold text-gray-400">項</span>
            </span>
          </div>

          <div className="bg-white dark:bg-dark-card p-3.5 rounded-2xl border dark:border-dark-border shadow-sm">
            <span className="text-[10px] font-black text-gray-400 uppercase tracking-widest block">【{activeBranch.name}】實體庫存</span>
            <span className="text-xl font-black text-brand-blue tabular-nums">
              {stats.totalPhysicalStock} <span className="text-xs font-bold text-gray-400">件</span>
            </span>
          </div>

          <div className="bg-white dark:bg-dark-card p-3.5 rounded-2xl border dark:border-dark-border shadow-sm">
            <span className="text-[10px] font-black text-gray-400 uppercase tracking-widest block">【{activeBranch.name}】流水累計</span>
            <div className="flex items-center gap-2">
              <span className="text-xl font-black text-brand-teal tabular-nums">
                {stats.totalMovementSum} <span className="text-xs font-bold text-gray-400">件</span>
              </span>
              {stats.netDifference !== 0 && (
                <span className={`text-[10px] font-black px-1.5 py-0.5 rounded-md ${stats.netDifference > 0 ? 'bg-amber-100 text-amber-700' : 'bg-blue-100 text-blue-700'}`}>
                  淨差 {stats.netDifference > 0 ? `+${stats.netDifference}` : stats.netDifference}
                </span>
              )}
            </div>
          </div>
        </div>

        {/* 說明 Banner */}
        <div className="px-6 md:px-8 py-3 bg-brand-blue/5 border-b border-brand-blue/10 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs font-bold text-gray-600 dark:text-gray-300 shrink-0">
          <div className="flex items-center space-x-2">
            <Sparkles className="w-4 h-4 text-brand-blue shrink-0" />
            <span>
              <strong>獨立對齊原則：</strong>
              若以「現時庫存為準」，流水帳將自動補入一筆變動記帳對齊；若以「流水帳為準」，將自動修改【{activeBranch.name}】庫存總數。
            </span>
          </div>
          {isAdmin && selectedItemKeys.length > 0 && (
            <div className="flex items-center space-x-2 shrink-0 animate-in fade-in">
              <span className="text-[11px] font-black text-brand-blue">
                已選取 {selectedItemKeys.length} 項物資
              </span>
              <button
                disabled={isProcessing}
                onClick={() => handleBatchAlign('current_stock')}
                className="px-3 py-1.5 bg-brand-blue text-white rounded-lg text-[10px] font-black hover:bg-brand-blue/90 transition-all shadow-sm disabled:opacity-50"
              >
                批次以庫存為準
              </button>
              <button
                disabled={isProcessing}
                onClick={() => handleBatchAlign('movement_total')}
                className="px-3 py-1.5 bg-brand-teal text-white rounded-lg text-[10px] font-black hover:bg-brand-teal/90 transition-all shadow-sm disabled:opacity-50"
              >
                批次以流水為準
              </button>
            </div>
          )}

          {isAdmin && selectedItemKeys.length === 0 && stats.discrepancyCount > 0 && (
            <div className="flex items-center space-x-2 shrink-0 animate-in fade-in">
              <span className="text-[11px] font-black text-amber-600 dark:text-amber-400">
                【{activeBranch.name}】有 {stats.discrepancyCount} 項差異
              </span>
              <button
                disabled={isProcessing}
                onClick={() => handleAutoReconcileAll('current_stock')}
                className="px-3.5 py-1.5 bg-gradient-to-r from-amber-500 to-amber-600 hover:from-amber-600 hover:to-amber-700 text-white rounded-xl text-[11px] font-black transition-all shadow-md shadow-amber-500/20 disabled:opacity-50 flex items-center space-x-1.5"
                title={`一鍵為【${activeBranch.name}】所有差異品項自動在流水帳補正差額，使流水完全對齊實體庫存`}
              >
                <Sparkles className="w-3.5 h-3.5" />
                <span>⚡ 一鍵校準【{activeBranch.name}】所有差異 (以庫存為準)</span>
              </button>
              <button
                disabled={isProcessing}
                onClick={() => handleAutoReconcileAll('movement_total')}
                className="px-3 py-1.5 bg-gray-100 hover:bg-gray-200 dark:bg-dark-card dark:hover:bg-dark-border text-gray-700 dark:text-gray-200 rounded-xl text-[10px] font-black transition-all disabled:opacity-50"
                title={`以流水帳加減累計數為準，重設【${activeBranch.name}】實體庫存數量`}
              >
                以流水重設庫存
              </button>
            </div>
          )}
        </div>

        {/* 篩選操作列 */}
        <div className="p-4 md:px-8 border-b dark:border-dark-border flex flex-wrap items-center justify-between gap-3 shrink-0 bg-white dark:bg-dark-card">
          <div className="flex flex-wrap items-center gap-2 flex-1 min-w-[280px]">
            {/* 分校獨立切換 */}
            {isMaster ? (
              <div className="flex items-center space-x-1.5 bg-gray-50 dark:bg-dark-bg px-3 py-1.5 rounded-xl border dark:border-dark-border">
                <Building2 className="w-3.5 h-3.5 text-brand-blue" />
                <span className="text-[10px] font-black text-gray-400 uppercase tracking-wider">分校獨立切換：</span>
                <select
                  value={activeBranch.id}
                  onChange={(e) => {
                    setSelectedBranchId(e.target.value);
                    setSelectedItemKeys([]);
                  }}
                  className="bg-transparent text-xs font-black text-gray-800 dark:text-gray-200 outline-none cursor-pointer"
                >
                  {branches.map(b => (
                    <option key={b.id} value={b.id}>{b.name}</option>
                  ))}
                </select>
              </div>
            ) : (
              <div className="flex items-center space-x-1.5 bg-brand-blue/5 px-3 py-1.5 rounded-xl border border-brand-blue/20">
                <Building2 className="w-3.5 h-3.5 text-brand-blue" />
                <span className="text-xs font-black text-brand-blue">
                  {activeBranch.name} (獨立核對)
                </span>
              </div>
            )}

            {/* 差異狀態標籤按鈕 */}
            <div className="flex items-center bg-gray-100 dark:bg-dark-bg p-1 rounded-xl border dark:border-dark-border">
              <button
                onClick={() => setFilterMode('discrepancy')}
                className={`px-3 py-1 rounded-lg text-xs font-black transition-all flex items-center space-x-1 ${
                  filterMode === 'discrepancy'
                    ? 'bg-amber-500 text-white shadow-sm'
                    : 'text-gray-500 hover:text-gray-800 dark:hover:text-gray-200'
                }`}
              >
                <span>僅看有差異</span>
                {stats.discrepancyCount > 0 && (
                  <span className={`px-1.5 py-0.2 rounded-full text-[10px] ${filterMode === 'discrepancy' ? 'bg-black/20 text-white' : 'bg-amber-100 text-amber-800'}`}>
                    {stats.discrepancyCount}
                  </span>
                )}
              </button>
              <button
                onClick={() => setFilterMode('all')}
                className={`px-3 py-1 rounded-lg text-xs font-black transition-all ${
                  filterMode === 'all'
                    ? 'bg-brand-blue text-white shadow-sm'
                    : 'text-gray-500 hover:text-gray-800 dark:hover:text-gray-200'
                }`}
              >
                全部品項
              </button>
              <button
                onClick={() => setFilterMode('match')}
                className={`px-3 py-1 rounded-lg text-xs font-black transition-all ${
                  filterMode === 'match'
                    ? 'bg-green-600 text-white shadow-sm'
                    : 'text-gray-500 hover:text-gray-800 dark:hover:text-gray-200'
                }`}
              >
                完全吻合 ({stats.matchCount})
              </button>
            </div>

            {/* 分類篩選 */}
            <select
              value={selectedCategory}
              onChange={(e) => setSelectedCategory(e.target.value)}
              className="px-3 py-1.5 bg-gray-50 dark:bg-dark-bg border dark:border-dark-border rounded-xl text-xs font-black text-gray-700 dark:text-gray-300 outline-none"
            >
              {categories.map(c => (
                <option key={c} value={c}>{c === 'ALL' ? '全部物資類別' : c}</option>
              ))}
            </select>
          </div>

          {/* 搜尋列 */}
          <div className="relative w-full sm:w-64">
            <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" />
            <input
              type="text"
              placeholder="搜尋物資或 SKU..."
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              className="w-full pl-9 pr-3 py-1.5 bg-gray-50 dark:bg-dark-bg border dark:border-dark-border rounded-xl text-xs font-bold dark:text-gray-200 outline-none focus:border-brand-blue"
            />
          </div>
        </div>

        {/* 核心比對表格區塊 */}
        <div className="flex-1 overflow-y-auto custom-scrollbar">
          {filteredData.length === 0 ? (
            <div className="py-24 text-center">
              <CheckCircle2 className="w-16 h-16 text-green-500/30 mx-auto mb-3" />
              <h3 className="text-base font-black text-gray-700 dark:text-gray-300">
                {filterMode === 'discrepancy' ? '太棒了！目前的條件下無任何帳目差異' : '無符合條件之品項'}
              </h3>
              <p className="text-xs text-gray-400 font-bold mt-1">
                {filterMode === 'discrepancy' ? '現時庫存總數與流水帳加減累計完全吻合' : '請嘗試變更搜尋關鍵字或分類篩選'}
              </p>
            </div>
          ) : (
            <table className="w-full text-left border-collapse">
              <thead className="sticky top-0 bg-gray-50 dark:bg-dark-bg text-gray-500 dark:text-gray-400 text-[10px] font-black uppercase tracking-wider border-b dark:border-dark-border z-10">
                <tr>
                  {isAdmin && (
                    <th className="px-4 py-3 text-center w-10">
                      <input
                        type="checkbox"
                        checked={selectedItemKeys.length > 0 && selectedItemKeys.length === filteredData.filter(r => r.hasDiscrepancy).length}
                        onChange={handleToggleSelectAll}
                        className="rounded accent-brand-blue cursor-pointer"
                        title="全選有差異品項"
                      />
                    </th>
                  )}
                  <th className="px-6 py-3">教材物資描述</th>
                  <th className="px-4 py-3 text-center">流水加減累計</th>
                  <th className="px-4 py-3 text-center">現時庫存總數</th>
                  <th className="px-4 py-3 text-center">差異對比 (庫存 - 流水)</th>
                  <th className="px-6 py-3 text-right">Admin 判定與對齊操作</th>
                </tr>
              </thead>
              <tbody className="divide-y dark:divide-dark-border text-xs">
                {filteredData.map((row) => {
                  const isSelected = selectedItemKeys.includes(row.key);

                  return (
                    <tr 
                      key={row.key} 
                      className={`transition-colors group hover:bg-gray-50/80 dark:hover:bg-dark-bg/40 ${
                        row.hasDiscrepancy ? 'bg-amber-50/20 dark:bg-amber-950/10' : ''
                      }`}
                    >
                      {/* Checkbox */}
                      {isAdmin && (
                        <td className="px-4 py-4 text-center">
                          {row.hasDiscrepancy ? (
                            <input
                              type="checkbox"
                              checked={isSelected}
                              onChange={() => handleToggleSelectRow(row.key)}
                              className="rounded accent-brand-blue cursor-pointer"
                            />
                          ) : (
                            <span className="text-gray-300">-</span>
                          )}
                        </td>
                      )}

                      {/* 物資描述 */}
                      <td className="px-6 py-4">
                        <div className="flex flex-col">
                          <span className="font-black text-gray-900 dark:text-gray-100 text-sm group-hover:text-brand-blue transition-colors">
                            {row.item.name}
                          </span>
                          <div className="flex items-center gap-2 mt-1">
                            <span className="text-[10px] font-mono font-bold text-gray-400 bg-gray-100 dark:bg-dark-bg px-2 py-0.5 rounded">
                              {formatSku(row.item.sku) || '無 SKU'}
                            </span>
                            <span className="text-[9px] font-black uppercase text-gray-400">
                              {row.item.category}
                            </span>
                          </div>
                        </div>
                      </td>

                      {/* 流水累計數 */}
                      <td className="px-4 py-4 text-center">
                        <div className="inline-flex flex-col items-center">
                          <span className="text-base font-black text-brand-teal tabular-nums">
                            {row.movementTotal}
                          </span>
                          <button
                            onClick={() => handleOpenItemHistory(row)}
                            className="text-[9px] font-bold text-gray-400 hover:text-brand-blue underline flex items-center gap-0.5 mt-0.5"
                            title="查看歷次加減流水紀錄"
                          >
                            <History className="w-2.5 h-2.5" />
                            {row.movementsCount} 筆流水
                          </button>
                        </div>
                      </td>

                      {/* 現時庫存數 */}
                      <td className="px-4 py-4 text-center">
                        <span className="text-base font-black text-brand-blue tabular-nums">
                          {row.currentStock}
                        </span>
                      </td>

                      {/* 差異對比標籤 */}
                      <td className="px-4 py-4 text-center">
                        {row.diff === 0 ? (
                          <span className="inline-flex items-center px-2.5 py-1 bg-green-100 dark:bg-green-900/30 text-green-700 dark:text-green-300 rounded-lg text-[11px] font-black">
                            <Check className="w-3 h-3 mr-1 stroke-[3px]" /> 吻合
                          </span>
                        ) : (
                          <span className={`inline-flex items-center px-2.5 py-1 rounded-lg text-[11px] font-black ${
                            row.diff > 0 
                              ? 'bg-amber-100 dark:bg-amber-900/30 text-amber-800 dark:text-amber-300 border border-amber-300 dark:border-amber-700' 
                              : 'bg-red-100 dark:bg-red-900/30 text-red-800 dark:text-red-300 border border-red-300 dark:border-red-700'
                          }`}>
                            <AlertCircle className="w-3 h-3 mr-1" />
                            {row.diff > 0 ? `庫存多 +${row.diff}` : `庫存少 ${row.diff}`}
                          </span>
                        )}
                      </td>

                      {/* Admin 決策與對齊操作按鈕 */}
                      <td className="px-6 py-4 text-right">
                        {row.hasDiscrepancy ? (
                          isAdmin ? (
                            <div className="inline-flex flex-wrap items-center justify-end gap-1.5">
                              {/* 按鈕 A: 以現時庫存為準 */}
                              <button
                                disabled={isProcessing}
                                onClick={() => handleAlignToCurrentStock(row)}
                                className="px-3 py-1.5 bg-brand-blue/10 hover:bg-brand-blue text-brand-blue hover:text-white rounded-xl text-[10px] font-black transition-all shadow-sm active:scale-95 disabled:opacity-50 flex items-center space-x-1"
                                title={`在流水帳補記 ${row.diff > 0 ? `+${row.diff}` : row.diff}，使流水總數齊平現有庫存 (${row.currentStock})`}
                              >
                                <span>以現時庫存 ({row.currentStock}) 為準</span>
                              </button>

                              {/* 按鈕 B: 以流水帳為準 */}
                              <button
                                disabled={isProcessing}
                                onClick={() => handleAlignToMovementTotal(row)}
                                className="px-3 py-1.5 bg-brand-teal/10 hover:bg-brand-teal text-brand-teal hover:text-white rounded-xl text-[10px] font-black transition-all shadow-sm active:scale-95 disabled:opacity-50 flex items-center space-x-1"
                                title={`直接修改庫存總數為 ${row.movementTotal}`}
                              >
                                <span>以流水帳 ({row.movementTotal}) 為準</span>
                              </button>
                            </div>
                          ) : (
                            <span className="text-[10px] font-bold text-gray-400">需 Admin 權限</span>
                          )
                        ) : (
                          <span className="text-[10px] font-bold text-gray-400">已對齊</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>

        {/* 流水明細檢視彈窗 (查看加減數細節) */}
        {viewingItemHistory && (
          <div className="fixed inset-0 z-[220] bg-black/60 backdrop-blur-sm flex items-center justify-center p-4 animate-in fade-in">
            <div className="bg-white dark:bg-dark-card w-full max-w-2xl max-h-[85vh] rounded-[2rem] border-2 dark:border-dark-border shadow-2xl flex flex-col overflow-hidden">
              <div className="p-6 border-b dark:border-dark-border flex items-center justify-between">
                <div>
                  <h3 className="text-base font-black text-gray-900 dark:text-gray-100 flex items-center gap-2">
                    <History className="w-5 h-5 text-brand-blue" />
                    流水變動明細：{viewingItemHistory.item.name}
                  </h3>
                  <p className="text-xs text-gray-400 font-bold mt-1">
                    校區：{viewingItemHistory.branchName} • 現時庫存: {viewingItemHistory.currentStock} 件 • 流水累計: {viewingItemHistory.movementTotal} 件
                  </p>
                </div>
                <button
                  onClick={() => setViewingItemHistory(null)}
                  className="p-2 text-gray-400 hover:text-gray-600 rounded-xl"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>

              <div className="p-4 bg-gray-50 dark:bg-dark-bg/40 border-b dark:border-dark-border flex items-center justify-between text-xs font-black">
                <span className="text-gray-500">歷次流水帳記錄 ({viewingItemHistory.itemMovements.length} 筆)</span>
                <span className="text-brand-teal">加減總計：{viewingItemHistory.movementTotal} 件</span>
              </div>

              <div className="flex-1 overflow-y-auto p-4 space-y-2 divide-y dark:divide-dark-border">
                {viewingItemHistory.itemMovements.length === 0 ? (
                  <div className="py-12 text-center text-gray-400 text-xs font-bold">
                    尚無此物資於該校區的流水變動紀錄
                  </div>
                ) : (
                  viewingItemHistory.itemMovements.map((m) => (
                    <div key={m.id} className="pt-2 flex items-center justify-between">
                      <div>
                        <div className="flex items-center gap-2">
                          <span className="text-xs font-bold text-gray-500 dark:text-gray-400 tabular-nums">
                            {m.date}
                          </span>
                          <span className="px-2 py-0.5 bg-gray-100 dark:bg-dark-bg rounded text-[10px] font-black text-gray-700 dark:text-gray-300">
                            {m.type}
                          </span>
                          <span className="text-[10px] font-bold text-gray-400">
                            由 {m.operator}
                          </span>
                        </div>
                        {m.note && (
                          <p className="text-[11px] text-gray-500 dark:text-gray-400 font-medium mt-0.5 line-clamp-1">
                            {m.note}
                          </p>
                        )}
                      </div>
                      <div className="text-right">
                        <span className={`text-base font-black tabular-nums ${
                          m.change > 0 ? 'text-brand-teal' : 'text-brand-pink'
                        }`}>
                          {m.change > 0 ? `+${m.change}` : m.change}
                        </span>
                        {m.resultQty !== undefined && (
                          <span className="text-[10px] text-gray-400 block">結餘: {m.resultQty}</span>
                        )}
                      </div>
                    </div>
                  ))
                )}
              </div>

              <div className="p-4 border-t dark:border-dark-border bg-gray-50 dark:bg-dark-bg flex justify-end">
                <button
                  onClick={() => setViewingItemHistory(null)}
                  className="px-5 py-2 bg-gray-900 dark:bg-gray-100 text-white dark:text-gray-900 rounded-xl text-xs font-black"
                >
                  關閉
                </button>
              </div>
            </div>
          </div>
        )}

      </div>
    </div>
  );
};
