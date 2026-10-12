
import React, { useState, useMemo, useRef } from 'react';
import { 
  Wrench, 
  Search, 
  Plus, 
  Trash2, 
  Send, 
  ShoppingCart, 
  Layers, 
  Upload, 
  FileDown, 
  Database, 
  RefreshCw, 
  Download, 
  CheckCircle, 
  Clock, 
  CreditCard, 
  Hash, 
  Trash,
  Tag,
  DollarSign,
  Package,
  Image as ImageIcon,
  AlertTriangle,
  Eye,
  EyeOff,
  ChevronDown,
  ChevronUp,
  Receipt,
  X,
  Edit,
  Copy,
  Check,
  Loader2
} from 'lucide-react';
import { Branch, User, ApplicationRequest, InventoryItem, ApplicationItem, UserRole, StockMovement, Stock } from '../types';
import { CustomSelect } from '../components/UI';
import { supabase, handleSupabaseError, toDBApplication, getNowTimestamp, submitApplicationWithServerRetry, updateApplicationWithServerRetry } from '../supabase';

// 輔助函數：格式化顯示 SKU (隱藏唯一性後綴)
const formatSku = (sku: string) => sku ? sku.split(':::')[0] : '';

/**
 * 健壯的 CSV 行解析器
 */
const parseCSVRow = (text: string) => {
  const result = [];
  let current = '';
  let inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (char === '"') {
      inQuotes = !inQuotes;
    } else if (char === ',' && !inQuotes) {
      result.push(current.trim());
      current = '';
    } else {
      current += char;
    }
  }
  result.push(current.trim());
  return result.map(c => c.replace(/^"|"$/g, '').trim());
};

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

const mapApplication = (a: any): ApplicationRequest => {
  if (!a) return a;
  return {
    ...a,
    fromBranchId: a.fromBranchId || a.from_branch_id || a.frombranchid,
    toBranchId: a.toBranchId || a.to_branch_id || a.tobranchid,
    createdAt: a.createdAt || a.created_at || a.createdat,
    shippedAt: a.shippedAt || a.shipped_at || a.shippedat,
    referenceId: a.referenceId || a.reference_id || a.referenceid
  };
};

const getStatusLabel = (status: string) => {
  switch (status) {
    case 'Pending': return '待處理';
    case 'Pending Payment': return '待付款';
    case 'Partially Confirmed': return '待發貨';
    case 'Shipped': return '已發貨';
    default: return status;
  }
};

interface PartsAppsProps {
  branch: Branch;
  user: User;
  applications: ApplicationRequest[];
  setApplications: React.Dispatch<React.SetStateAction<ApplicationRequest[]>>;
  items: InventoryItem[];
  setItems: React.Dispatch<React.SetStateAction<InventoryItem[]>>;
  notify: (msg: string, type?: 'success' | 'error' | 'info') => void;
  showModal: (config: any) => void;
  branches: Branch[];
}

const PartsApps: React.FC<PartsAppsProps> = ({ 
  branch, user, applications, setApplications, items, setItems, notify, showModal, branches 
}) => {
  const [searchTerm, setSearchTerm] = useState('');
  const [activeHistoryStatus, setActiveHistoryStatus] = useState<'ongoing' | 'completed'>('ongoing');
  const [selectedBranchFilter, setSelectedBranchFilter] = useState('All');
  const [isImporting, setIsImporting] = useState(false);
  const [showCatalog, setShowCatalog] = useState(false); // 總校專用：是否顯示零件清單
  const fileInputRef = useRef<HTMLInputElement>(null);

  const [requestBasket, setRequestBasket] = useState<{itemId: string, qty: number}[]>([]);
  const [refInput, setRefInput] = useState<Record<string, string>>({});
  const [confirmQty, setConfirmQty] = useState<Record<string, Record<string, number>>>({});
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [isBatchPaying, setIsBatchPaying] = useState(false);

  const fallbackCopyText = (text: string, keyId: string) => {
    try {
      const textArea = document.createElement('textarea');
      textArea.value = text;
      textArea.style.position = 'fixed';
      textArea.style.left = '-9999px';
      document.body.appendChild(textArea);
      textArea.select();
      document.execCommand('copy');
      document.body.removeChild(textArea);
      setCopiedKey(keyId);
      setTimeout(() => setCopiedKey(null), 2000);
      notify(`已複製：「${text}」`, 'success');
    } catch (err) {
      notify('複製失敗，請手動複製', 'error');
    }
  };

  const handleCopyFranchiseCostName = (itemName: string, keyId: string) => {
    const textToCopy = `${(itemName || '').trim()} 加盟商成本價`;
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(textToCopy).then(() => {
        setCopiedKey(keyId);
        setTimeout(() => setCopiedKey(null), 2000);
        notify(`已複製：「${textToCopy}」`, 'success');
      }).catch(() => {
        fallbackCopyText(textToCopy, keyId);
      });
    } else {
      fallbackCopyText(textToCopy, keyId);
    }
  };

  // --- 新增 / 編輯零件 Modal 相關狀態 ---
  const [isPartModalOpen, setIsPartModalOpen] = useState(false);
  const [modalMode, setModalMode] = useState<'add' | 'edit'>('add');
  const [isSavingPart, setIsSavingPart] = useState(false);
  
  const [partForm, setPartForm] = useState({
    id: '',
    name: '',
    skuCode: '',
    skuSuffix: '',
    series: '',
    unitPrice: 0,
    pictureUrl: '',
    sortOrder: 0
  });

  // ImgBB 上傳狀態
  const [isUploadingFormImg, setIsUploadingFormImg] = useState(false);
  const [uploadFormProgress, setUploadFormProgress] = useState('');

  const handleOpenAddPartModal = () => {
    setModalMode('add');
    setPartForm({
      id: '',
      name: '',
      skuCode: '',
      skuSuffix: '',
      series: activeSeries !== '通用零件' ? activeSeries : '',
      unitPrice: 0,
      pictureUrl: '',
      sortOrder: partItems.length + 1
    });
    setIsPartModalOpen(true);
  };

  const handleOpenEditPartModal = (part: InventoryItem) => {
    setModalMode('edit');
    const skuParts = part.sku ? part.sku.split(':::') : ['', ''];
    setPartForm({
      id: part.id,
      name: part.name,
      skuCode: skuParts[0],
      skuSuffix: skuParts[1] || '',
      series: part.series || '通用零件',
      unitPrice: part.unitPrice ?? 0,
      pictureUrl: part.pictureUrl || '',
      sortOrder: part.sortOrder ?? 0
    });
    setIsPartModalOpen(true);
  };

  const handlePartImgBBUpload = async (file: File) => {
    if (!file) return;
    if (!file.type.startsWith('image/')) {
      notify("請上傳有效的圖片檔案", "error");
      return;
    }

    const apiKey = import.meta.env.VITE_IMGBB_API_KEY;
    if (!apiKey) {
      notify("系統尚未設定 ImgBB API Key（請在環境變數或後台 Settings 中配置 VITE_IMGBB_API_KEY）", "error");
      return;
    }

    setIsUploadingFormImg(true);
    setUploadFormProgress('讀取中...');

    try {
      const formData = new FormData();
      formData.append('image', file);
      setUploadFormProgress('傳送至 ImgBB...');
      
      const response = await fetch(`https://api.imgbb.com/1/upload?key=${apiKey}`, {
        method: 'POST',
        body: formData,
      });

      if (!response.ok) {
        throw new Error(`上傳失敗: ${response.statusText}`);
      }

      const resJson = await response.json();
      if (resJson && resJson.success && resJson.data && resJson.data.url) {
        setPartForm(prev => ({ ...prev, pictureUrl: resJson.data.url }));
        notify("圖片上傳 ImgBB 成功！", "success");
      } else {
        throw new Error(resJson?.error?.message || "無法解析 ImgBB 伺服器回應");
      }
    } catch (err: any) {
      console.error(err);
      notify(`圖片上傳失敗: ${err.message || err}`, "error");
    } finally {
      setIsUploadingFormImg(false);
      setUploadFormProgress('');
    }
  };

  const handleSavePart = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!partForm.name.trim()) {
      notify("請輸入零件名稱", "error");
      return;
    }
    if (!partForm.skuCode.trim()) {
      notify("請輸入零件編號", "error");
      return;
    }

    setIsSavingPart(true);

    try {
      const finalSuffix = partForm.skuSuffix || Math.random().toString(36).substr(2, 4);
      const finalSku = `${partForm.skuCode.trim()}:::${finalSuffix}`;
      const finalId = modalMode === 'add' ? `part-${Date.now()}-${Math.random().toString(36).substr(2, 4)}` : partForm.id;
      
      const payload = {
        name: partForm.name.trim(),
        sku: finalSku,
        category: 'Part',
        series: partForm.series.trim() || '通用零件',
        picture_url: partForm.pictureUrl.trim() || null,
        unit_price: parseFloat(partForm.unitPrice.toString()) || 0,
        sort_order: partForm.sortOrder || 999
      };

      if (modalMode === 'add') {
        const { error: insertErr } = await supabase.from('inventory_items').insert([{ id: finalId, ...payload }]);
        if (insertErr) throw insertErr;

        const initialStocks = branches.map(b => ({
          branch_id: b.id,
          item_id: finalId,
          quantity: 0,
          min_threshold: 10,
          is_threshold_enabled: true
        }));
        const { error: stockErr } = await supabase.from('stocks').insert(initialStocks);
        if (stockErr) {
          console.error("Initialized stocks warning:", stockErr);
        }

        const addedItem: InventoryItem = {
          id: finalId,
          name: payload.name,
          sku: payload.sku,
          category: 'Part',
          series: payload.series,
          pictureUrl: payload.picture_url || undefined,
          unitPrice: payload.unit_price,
          sortOrder: payload.sort_order
        };
        setItems(prev => [...prev, addedItem].sort((a,b) => (a.sortOrder ?? 999) - (b.sortOrder ?? 999)));
        
        setActiveSeries(payload.series);
        notify("新增零件成功，並已初始化所有分校的庫存！", "success");
      } else {
        const { error: updateErr } = await supabase.from('inventory_items').update(payload).eq('id', finalId);
        if (updateErr) throw updateErr;

        setItems(prev => prev.map(item => {
          if (item.id === finalId) {
            return {
              ...item,
              name: payload.name,
              sku: payload.sku,
              series: payload.series,
              pictureUrl: payload.picture_url || undefined,
              unitPrice: payload.unit_price,
              sortOrder: payload.sort_order
            };
          }
          return item;
        }).sort((a,b) => (a.sortOrder ?? 999) - (b.sortOrder ?? 999)));

        notify("編輯零件成功！", "success");
      }

      setIsPartModalOpen(false);
    } catch (err: any) {
      console.error(err);
      handleSupabaseError(err, notify);
    } finally {
      setIsSavingPart(false);
    }
  };

  const handleDeletePart = (part: InventoryItem) => {
    showModal({
      title: "⚠️ 確定要永久刪除此零件嗎？",
      message: `您即將永久刪除「${part.name}」。此動作將連同所有分校的對應庫存記錄一併移除，請確認沒有任何未結案申請單在使用此零件。`,
      confirmLabel: "確認刪除",
      onConfirm: async () => {
        try {
          await supabase.from('stocks').delete().eq('item_id', part.id);
          const { error } = await supabase.from('inventory_items').delete().eq('id', part.id);
          if (error) throw error;

          setItems(prev => prev.filter(i => i.id !== part.id));
          notify("零件已成功移除！", "success");
        } catch (err: any) {
          console.error(err);
          handleSupabaseError(err, notify);
        }
      }
    });
  };

  const isMain = branch.id === 'main';
  const isMaster = user.role === UserRole.MASTER;
  const isAdmin = user.role === UserRole.ADMIN;

  const partItems = useMemo(() => items.filter(i => i.category === 'Part'), [items]);
  const seriesList = useMemo(() => Array.from(new Set(partItems.map(p => p.series || '通用零件'))).sort(), [partItems]);
  const [activeSeries, setActiveSeries] = useState(seriesList[0] || '通用零件');

  const displayedParts = useMemo(() => {
    return partItems
      .filter(p => (p.series || '通用零件') === activeSeries && 
        (p.name.toLowerCase().includes(searchTerm.toLowerCase()) || p.sku.toLowerCase().includes(searchTerm.toLowerCase()))
      )
      .sort((a, b) => (a.sortOrder ?? 999) - (b.sortOrder ?? 999));
  }, [partItems, activeSeries, searchTerm]);

  const handleImageError = (e: React.SyntheticEvent<HTMLImageElement, Event>) => {
    e.currentTarget.style.display = 'none';
    const parent = e.currentTarget.parentElement;
    if (parent) {
      const placeholder = document.createElement('div');
      placeholder.className = "flex items-center justify-center w-full h-full text-gray-200";
      placeholder.innerHTML = '<svg xmlns="http://www.w3.org/2000/svg" width="48" height="48" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="lucide lucide-image"><rect width="18" height="18" x="3" y="3" rx="2" ry="2"/><circle cx="9" cy="9" r="2"/><path d="m21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21"/></svg>';
      parent.appendChild(placeholder);
    }
  };

  const addToBasket = (itemId: string) => {
    if (isMain) return; 
    setRequestBasket(prev => {
      const exists = prev.find(i => i.itemId === itemId);
      if (exists) return prev.map(i => i.itemId === itemId ? { ...i, qty: i.qty + 1 } : i);
      return [...prev, { itemId, qty: 1 }];
    });
    notify("已加入申請清單", "info");
  };

  const updateBasketQty = (itemId: string, qty: number) => {
    if (qty <= 0) {
      setRequestBasket(prev => prev.filter(i => i.itemId !== itemId));
    } else {
      setRequestBasket(prev => prev.map(i => i.itemId === itemId ? { ...i, qty } : i));
    }
  };

  const handleSubmitApplication = () => {
    if (requestBasket.length === 0) return;
    showModal({
      title: "確認遞交零件申請至總校",
      message: `您即將遞交 ${requestBasket.length} 項零件需求至總校雲端伺服器。確認後將發送至總校進行審核。`,
      confirmLabel: "正式提交至雲端",
      onConfirm: async () => {
        const createdAt = getNowTimestamp();
        
        const newApp: any = {
          id: `PART-${Date.now().toString().slice(-6)}`,
          fromBranchId: branch.id,
          toBranchId: 'main',
          status: 'Pending',
          type: 'Part',
          items: requestBasket.map(b => ({
            itemId: b.itemId,
            requestedQty: b.qty,
            confirmedQty: 0
          })),
          createdAt: createdAt
        };

        const { success, queued, error } = await submitApplicationWithServerRetry(newApp);
        if (success) {
          setApplications(prev => [mapApplication(newApp), ...prev]);
          setRequestBasket([]);
          if (queued) {
            notify("⚠️ 伺服器暫時未連線：零件申請已安全暫存，系統正自動重新連線並提交！", "info");
          } else {
            notify("零件申請已成功提交至總校伺服器！", "success");
          }
        } else {
          handleSupabaseError(error, notify);
          showModal({
            title: "⚠️ 雲端遞交失敗",
            message: "系統無法將零件申請送達總校雲端資料庫（可能伺服器暫時閒置或網路中斷）。\n\n系統已完整保留您剛才選取的零件清單，絕不會只存於本機偽造成功。\n\n請檢查連線後，直接再次點擊「正式提交」重試！",
            confirmLabel: "明白並保留清單"
          });
        }
      }
    });
  };

  const downloadTemplate = () => {
    const headers = ["Series", "Part Picture", "Part Name / Code", "Code", "Price"];
    const exampleRow = ["Aikrio", "https://irp-cdn.multiscreensite.com/cdddcfe3/dms3rep/multi/logo.svg", "M2 Screw, 5mm", "P-SCR-01", "0.5"];
    const csvContent = "\uFEFF" + [headers.join(","), ...[exampleRow.join(",")]].join("\n");
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const link = document.createElement("a");
    link.href = URL.createObjectURL(blob);
    link.download = "ICanCode_Parts_Template.csv";
    link.click();
    notify("匯入範本已下載", "success");
  };

  const handleImportCSV = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = async (event) => {
      const text = event.target?.result as string;
      if (!text) return;
      setIsImporting(true);
      
      const lines = text.split(/\r?\n/).filter(line => line.trim() !== '');
      const rows = lines.slice(1); 
      const itemsToImport: any[] = [];
      let errorRows = 0;

      rows.forEach((row, idx) => {
        const cols = parseCSVRow(row);
        if (cols.length < 4) { errorRows++; return; }

        const [series, pic, name, code, price] = cols;
        if (!code || !name) { errorRows++; return; }
        
        const cleanPrice = parseFloat(price?.replace(/[^0-9.]/g, '') || '0') || 0;
        const uniqueSuffix = Math.random().toString(36).substr(2, 4);
        itemsToImport.push({
          id: `part-${Date.now()}-${idx}-${uniqueSuffix}`,
          name: name,
          sku: `${code}:::${uniqueSuffix}`,
          category: 'Part',
          series: series || '通用零件',
          picture_url: pic,
          unit_price: cleanPrice,
          sort_order: idx 
        });
      });

      if (itemsToImport.length === 0) {
        notify(`解析失敗：無有效數據。`, "error");
        setIsImporting(false);
        return;
      }

      showModal({
        title: "⚠️ 零件庫數據同步確認",
        message: `解析結果統計：\n• CSV 總行數：${rows.length} 行\n• 預計匯入：${itemsToImport.length} 項零件\n\n注意：此操作將「清空現有零件庫」並以新數據取代。確定繼續？`,
        confirmLabel: "徹底重置並匯入",
        onConfirm: async () => {
          try {
            const partIdsResult = await supabase.from('inventory_items').select('id').eq('category', 'Part');
            const partIds = (partIdsResult.data || []).map(i => i.id);

            if (partIds.length > 0) {
              await supabase.from('stocks').delete().in('item_id', partIds);
              await supabase.from('inventory_items').delete().eq('category', 'Part');
            }

            const BATCH_SIZE = 100;
            for (let i = 0; i < itemsToImport.length; i += BATCH_SIZE) {
              const batch = itemsToImport.slice(i, i + BATCH_SIZE);
              const { error } = await supabase.from('inventory_items').insert(batch);
              if (error) throw error;
            }

            const { data: allNewItems } = await supabase.from('inventory_items').select('id').eq('category', 'Part');
            if (allNewItems) {
              const initialStocks: any[] = [];
              branches.forEach(b => {
                allNewItems.forEach(ni => {
                  initialStocks.push({
                    branch_id: b.id, item_id: ni.id, quantity: 0, min_threshold: 10, is_threshold_enabled: true
                  });
                });
              });
              for (let i = 0; i < initialStocks.length; i += 500) {
                await supabase.from('stocks').insert(initialStocks.slice(i, i + 500));
              }
            }

            const { data: refreshedItems } = await supabase.from('inventory_items').select('*');
            if (refreshedItems) {
              setItems(refreshedItems.map(i => ({
                id: i.id, name: i.name, sku: i.sku, category: i.category,
                series: i.series, pictureUrl: i.picture_url, unitPrice: i.unit_price, sortOrder: i.sort_order
              })).sort((a,b) => (a.sortOrder ?? 999) - (b.sortOrder ?? 999)));
            }

            notify(`零件庫已成功重置，共匯入 ${itemsToImport.length} 項零件。`, "success");
            if (itemsToImport[0]) setActiveSeries(itemsToImport[0].series);

          } catch (err: any) {
            handleSupabaseError(err, notify);
          } finally {
            setIsImporting(false);
          }
        },
        onCancel: () => setIsImporting(false)
      });
    };
    reader.readAsText(file);
    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  const handleProcessConfirmation = async (appId: string) => {
    const app = applications.find(a => a.id === appId);
    if (!app) return;
    const currentRefId = refInput[appId]?.trim();
    if (!currentRefId) { notify("請輸入參考單號", "error"); return; }
    
    const currentConfirms = confirmQty[appId] || {};
    const confirmedItems: ApplicationItem[] = [];
    app.items.forEach(item => {
      const cQty = currentConfirms[item.itemId] ?? item.requestedQty;
      if (cQty > 0) confirmedItems.push({ ...item, confirmedQty: cQty });
    });

    const { error } = await supabase.from('applications').update(toDBApplication({ 
      items: confirmedItems, 
      status: 'Pending Payment', 
      referenceId: currentRefId 
    })).eq('id', appId);

    if (!handleSupabaseError(error, notify)) {
      setApplications(prev => prev.map(a => a.id === appId ? { ...a, items: confirmedItems, status: 'Pending Payment', referenceId: currentRefId } : a));
      notify("零件申請核准", "success");
    }
  };

  const handleMarkAsPaid = async (appId: string) => {
    const { error } = await supabase.from('applications').update(toDBApplication({ status: 'Partially Confirmed' })).eq('id', appId);
    if (!handleSupabaseError(error, notify)) {
      setApplications(prev => prev.map(a => a.id === appId ? { ...a, status: 'Partially Confirmed' } : a));
      notify("付款已確認", "success");
    }
  };

  const handleShip = async (appId: string) => {
    const shippedAt = getNowTimestamp();
    
    const { error } = await supabase.from('applications').update(toDBApplication({ 
      status: 'Shipped', 
      shippedAt: shippedAt 
    })).eq('id', appId);

    if (!handleSupabaseError(error, notify)) {
      setApplications(prev => prev.map(a => a.id === appId ? { ...a, status: 'Shipped', shippedAt } : a));
      notify("零件已發貨", "success");
    }
  };

  const handleRollback = async (appId: string) => {
    if (!isMaster) return;
    const app = applications.find(a => a.id === appId);
    if (!app) return;

    let targetStatus: string = 'Pending';
    let updatePayload: any = { status: 'Pending', referenceId: null };
    let message = "確定要將此申請單退回到「待處理」狀態嗎？單號紀錄將被清除。";

    // 如果是從 Partially Confirmed 退回，可以退到 Pending Payment
    if (app.status === 'Partially Confirmed') {
      targetStatus = 'Pending Payment';
      updatePayload = { status: 'Pending Payment' };
      message = "確定要將此申請單退回到「待付款」狀態嗎？";
    }

    showModal({
      title: "狀態回退確認",
      message: message,
      confirmLabel: "確認回退",
      onConfirm: async () => {
        const { error } = await supabase.from('applications').update(toDBApplication(updatePayload)).eq('id', appId);
        if (!handleSupabaseError(error, notify)) {
          setApplications(prev => prev.map(a => a.id === appId ? { ...a, ...updatePayload } : a));
          notify("狀態已成功回退", "success");
        }
      }
    });
  };

  const handleDeleteApplication = (appId: string) => {
    if (!isMaster) return;
    showModal({
      title: "安全刪除確認",
      message: `您確定要永久移除零件申請單 #${appId} 嗎？此操作將會從雲端資料庫徹底刪除該筆歷史紀錄。`,
      confirmLabel: "徹底刪除",
      onConfirm: async () => {
        const { error } = await supabase.from('applications').delete().eq('id', appId);
        if (!handleSupabaseError(error, notify)) {
          setApplications(prev => prev.filter(a => a.id !== appId));
          notify(`申請單 #${appId} 已刪除`, "info");
        }
      }
    });
  };

  // 輔助函數：計算單筆申請的總金額
  const calculateAppTotal = (app: ApplicationRequest) => {
    return app.items.reduce((sum, item) => {
      const part = items.find(i => i.id === item.itemId);
      const qty = (isMain && app.status === 'Pending') 
        ? (confirmQty[app.id]?.[item.itemId] ?? item.requestedQty) 
        : (item.confirmedQty || item.requestedQty);
      return sum + (qty * (part?.unitPrice || 0));
    }, 0);
  };

  const displayApps = useMemo(() => {
    return applications
      .filter(a => {
        if (a.type !== 'Part') return false;
        if (isMain && selectedBranchFilter !== 'All') return a.fromBranchId === selectedBranchFilter;
        if (!isMain && a.fromBranchId !== branch.id) return false;
        if (activeHistoryStatus === 'ongoing') return !['Shipped', 'Completed'].includes(a.status);
        return ['Shipped', 'Completed'].includes(a.status);
      })
      .sort((a, b) => parseDateString(b.createdAt).getTime() - parseDateString(a.createdAt).getTime());
  }, [applications, activeHistoryStatus, isMain, selectedBranchFilter, branch.id]);

  // 待確認收款的零件申請
  const pendingPaymentApps = useMemo(() => {
    return applications.filter(a => {
      if (a.type !== 'Part') return false;
      if (isMain && selectedBranchFilter !== 'All') return a.fromBranchId === selectedBranchFilter;
      if (!isMain && a.fromBranchId !== branch.id) return false;
      return a.status === 'Pending Payment';
    });
  }, [applications, isMain, selectedBranchFilter, branch.id]);

  // Master / Main 一鍵確認所有待付款零件申請已收款
  const handleBatchMarkAsPaid = () => {
    if (pendingPaymentApps.length === 0) {
      notify("目前沒有待確認收款的零件申請單", "info");
      return;
    }

    const count = pendingPaymentApps.length;
    const branchScopeDesc = selectedBranchFilter !== 'All' 
      ? `【${branches.find(b => b.id === selectedBranchFilter)?.name || ''}】` 
      : '全部分校';

    showModal({
      title: "一鍵確認已收款",
      message: `確定要一鍵將${branchScopeDesc}共 ${count} 筆「待付款」零件申請單確認已完成收款嗎？\n\n• 確認收款後，狀態將全數轉為「待發貨」`,
      confirmLabel: `確認全數已收款 (${count} 筆)`,
      onConfirm: async () => {
        setIsBatchPaying(true);
        try {
          const updatedApps: ApplicationRequest[] = [];
          for (const app of pendingPaymentApps) {
            const updatedApp = { ...app, status: 'Partially Confirmed' as const };
            const { error } = await supabase.from('applications').update(toDBApplication({ status: 'Partially Confirmed' })).eq('id', app.id);
            if (error) {
              console.warn(`[Batch Mark Paid] Failed for app #${app.id}:`, error);
            } else {
              updatedApps.push(updatedApp);
            }
          }

          if (updatedApps.length > 0) {
            setApplications(prev => {
              const updatedMap = new Map(updatedApps.map(a => [a.id, a]));
              return prev.map(a => updatedMap.get(a.id) || a);
            });
          }

          if (updatedApps.length === count) {
            notify(`🎉 已成功一鍵確認全部 ${count} 筆零件申請單已收款，狀態已轉為「待發貨」！`, "success");
          } else if (updatedApps.length > 0) {
            notify(`已成功確認 ${updatedApps.length} 筆收款，${count - updatedApps.length} 筆更新失敗，請稍後重試`, "warning");
          } else {
            notify("批次確認收款失敗，請檢查網絡連線或稍後再試", "error");
          }
        } catch (err: any) {
          notify(`確認收款過程發生錯誤: ${err?.message || '請稍後重試'}`, "error");
        } finally {
          setIsBatchPaying(false);
        }
      }
    });
  };

  return (
    <div className="space-y-8 animate-in fade-in duration-700">
      {/* 總校管理工具列 (Admin 與 Master 均可見) */}
      {(isMaster || (isMain && isAdmin)) && (
        <div className="bg-white dark:bg-dark-card p-6 rounded-[2.5rem] border-2 border-brand-blue/20 shadow-xl flex flex-col md:flex-row md:items-center justify-between gap-6">
          <div className="flex items-center space-x-4">
            <div className="p-3 bg-brand-blue/10 rounded-2xl text-brand-blue shadow-inner shrink-0"><Database className="w-6 h-6" /></div>
            <div><h3 className="text-sm font-black text-gray-900 dark:text-gray-100 uppercase tracking-widest leading-none mb-2">零件庫管理工具</h3><p className="text-[10px] font-black text-gray-400 uppercase tracking-[0.15em]">管理零件清單與瀏覽圖鑑</p></div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
             {isMain && (
               <button 
                onClick={() => setShowCatalog(!showCatalog)} 
                className={`px-5 py-3 border-2 rounded-xl text-[10px] font-black uppercase transition-all flex items-center gap-2 ${showCatalog ? 'bg-brand-blue border-brand-blue text-white shadow-lg' : 'bg-white dark:bg-dark-bg border-gray-100 dark:border-dark-border text-gray-500 hover:border-brand-blue hover:text-brand-blue'}`}
               >
                 {showCatalog ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                 <span>{showCatalog ? '隱藏零件清單' : '顯示零件圖鑑'}</span>
               </button>
             )}
             {(isMaster || (isMain && isAdmin)) && (
               <button 
                onClick={handleOpenAddPartModal} 
                className="px-5 py-3 bg-brand-teal text-white rounded-xl text-[10px] font-black uppercase shadow-lg shadow-brand-teal/20 hover:brightness-110 transition-all flex items-center gap-2"
               >
                 <Plus className="w-4 h-4" />
                 <span>新增零件</span>
               </button>
             )}
             {isMaster && (
               <>
                <button onClick={downloadTemplate} className="px-5 py-3 bg-gray-50 dark:bg-dark-bg border dark:border-dark-border text-gray-600 dark:text-gray-400 rounded-xl text-[10px] font-black uppercase hover:border-brand-blue hover:text-brand-blue transition-all flex items-center gap-2"><FileDown className="w-4 h-4" /><span>下載範本</span></button>
                <button onClick={() => fileInputRef.current?.click()} disabled={isImporting} className="px-6 py-3 bg-brand-blue text-white rounded-xl text-[10px] font-black uppercase shadow-lg shadow-brand-blue/20 hover:brightness-110 transition-all flex items-center gap-2">{isImporting ? <RefreshCw className="w-4 h-4 animate-spin" /> : <Upload className="w-4 h-4" />}<span>{isImporting ? '同步中' : '匯入 CSV'}</span></button>
                <input type="file" ref={fileInputRef} className="hidden" accept=".csv" onChange={handleImportCSV} />
               </>
             )}
          </div>
        </div>
      )}

      {/* 零件清單區域 (分校帳號或總校開啟圖鑑時顯示) */}
      {(!isMain || showCatalog) && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 animate-in slide-in-from-top-4 duration-500">
          <div className={`${isMain ? 'lg:col-span-12' : 'lg:col-span-8'} flex flex-col space-y-6`}>
            <div className="bg-white/50 dark:bg-dark-card/50 backdrop-blur-md p-4 rounded-[2rem] border-2 dark:border-dark-border shadow-lg flex flex-col md:flex-row md:items-center justify-between gap-4">
              <div className="flex flex-wrap gap-2">
                {seriesList.length > 0 ? seriesList.map(series => (
                  <button key={series} onClick={() => setActiveSeries(series)} className={`px-5 py-2.5 rounded-xl text-[10px] font-black uppercase tracking-widest transition-all ${activeSeries === series ? 'bg-brand-blue text-white shadow-lg' : 'bg-gray-100 dark:bg-dark-bg text-gray-400 hover:text-brand-blue'}`}>
                    {series}
                  </button>
                )) : (
                  <div className="px-4 py-2 text-gray-300 text-[10px] font-black italic">尚無零件資料</div>
                )}
              </div>
              <div className="relative">
                <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-400" />
                <input type="text" placeholder="快速搜尋零件..." className="pl-9 pr-4 py-2 bg-white dark:bg-dark-bg border-2 border-gray-100 dark:border-dark-border rounded-xl text-xs font-bold outline-none focus:border-brand-blue transition-all" value={searchTerm} onChange={(e) => setSearchTerm(e.target.value)} />
              </div>
            </div>

            <div className={`grid grid-cols-2 sm:grid-cols-3 ${isMain ? 'xl:grid-cols-6 lg:grid-cols-4' : 'xl:grid-cols-4'} gap-4`}>
              {displayedParts.map(part => (
                <div key={part.id} className="bg-white dark:bg-dark-card rounded-[2rem] border-2 dark:border-dark-border shadow-md overflow-hidden group hover:border-brand-blue/50 transition-all flex flex-col hover-lift">
                  <div className="aspect-square bg-gray-50 dark:bg-dark-bg relative overflow-hidden flex items-center justify-center border-b dark:border-dark-border">
                    {part.pictureUrl ? (
                      <img 
                        src={part.pictureUrl} 
                        alt={part.name} 
                        className="w-full h-full object-contain group-hover:scale-110 transition-transform duration-500 p-4" 
                        referrerPolicy="no-referrer"
                        onError={handleImageError}
                      />
                    ) : (
                      <ImageIcon className="w-12 h-12 text-gray-200" />
                    )}
                    <div className="absolute bottom-2 right-2 bg-white/90 dark:bg-dark-card/90 px-2 py-1 rounded-lg text-[9px] font-black text-brand-blue shadow-sm border dark:border-dark-border">#{formatSku(part.sku)}</div>
                  </div>
                  <div className="p-4 flex-1 flex flex-col justify-between space-y-3">
                    <div>
                      <h4 className="font-black text-xs text-gray-900 dark:text-gray-100 line-clamp-2 leading-tight h-8">{part.name}</h4>
                      <p className="text-[10px] font-bold text-gray-400 mt-1 uppercase tracking-tighter">{part.series}</p>
                    </div>
                    <div className="flex items-center justify-between mt-auto w-full gap-2 font-black">
                      <div className="flex items-center text-brand-teal">
                        <DollarSign className="w-3 h-3" />
                        <span className="text-sm font-black">{part.unitPrice ?? 0}</span>
                      </div>
                      {!isMain && (
                        <button onClick={() => addToBasket(part.id)} className="p-2.5 bg-brand-blue text-white rounded-xl hover:bg-gray-900 dark:hover:bg-gray-100 dark:hover:text-gray-900 transition-all active:scale-90 shadow-md" title="加入申請車"><Plus className="w-4 h-4" /></button>
                      )}
                      {isMain && (isMaster || isAdmin) && (
                        <div className="flex items-center gap-1.5">
                          <button 
                            onClick={() => handleOpenEditPartModal(part)} 
                            className="p-2 bg-brand-blue/10 text-brand-blue hover:bg-brand-blue hover:text-white rounded-xl transition-all active:scale-95 shadow-sm"
                            title="編輯零件資料"
                          >
                            <Edit className="w-3.5 h-3.5" />
                          </button>
                          <button 
                            onClick={() => handleDeletePart(part)} 
                            className="p-2 bg-rose-50 text-white hover:bg-rose-600 rounded-xl transition-all active:scale-95 shadow-sm"
                            title="刪除零件"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </div>

          {!isMain && (
            <div className="lg:col-span-4 bg-gray-50/50 dark:bg-dark-bg/20 p-8 rounded-[3rem] border-2 border-dashed border-gray-200 dark:border-dark-border flex flex-col min-h-[450px] shadow-inner">
              <div className="flex items-center justify-between mb-6">
                <h3 className="text-xs font-black text-gray-900 dark:text-gray-100 flex items-center space-x-2.5 uppercase tracking-widest"><ShoppingCart className="w-4 h-4 text-brand-blue" /><span>零件申請車 ({requestBasket.length})</span></h3>
                {requestBasket.length > 0 && <button onClick={() => setRequestBasket([])} className="text-[10px] font-black text-red-500 hover:underline">清空</button>}
              </div>
              <div className="flex-1 space-y-3 mb-8 overflow-y-auto max-h-[400px] pr-2 custom-scrollbar">
                {requestBasket.map(item => {
                  const part = items.find(i => i.id === item.itemId);
                  return (
                    <div key={item.itemId} className="bg-white dark:bg-dark-card p-4 rounded-2xl border-2 border-gray-100 dark:border-dark-border flex items-center gap-3 shadow-sm group animate-in slide-in-from-right">
                      <div className="w-12 h-12 rounded-xl bg-gray-50 dark:bg-dark-bg shrink-0 border dark:border-dark-border p-1 flex items-center justify-center">
                        {part?.pictureUrl ? (
                          <img 
                            src={part.pictureUrl} 
                            className="w-full h-full object-contain" 
                            referrerPolicy="no-referrer"
                            onError={handleImageError}
                          />
                        ) : (
                          <ImageIcon className="w-full h-full text-gray-200" />
                        )}
                      </div>
                      <div className="flex-1 min-w-0">
                        <p className="font-black text-[11px] text-gray-800 dark:text-gray-200 truncate leading-none mb-1" title={part ? (part.series ? `${part.series}: ${part.name}` : part.name) : '未知零件'}>
                          {part ? (part.series ? `${part.series}: ${part.name}` : part.name) : '未知零件'}
                        </p>
                        <p className="text-[9px] font-bold text-gray-400 uppercase tracking-tighter">價格: ${part?.unitPrice ?? 0}</p>
                      </div>
                      <div className="flex items-center space-x-2">
                        <input type="number" className="w-12 py-1.5 bg-gray-50 dark:bg-dark-bg border dark:border-dark-border rounded-lg text-center font-black text-xs" value={item.qty} onChange={(e) => updateBasketQty(item.itemId, parseInt(e.target.value) || 0)} />
                        <button onClick={() => updateBasketQty(item.itemId, 0)} className="text-gray-300 hover:text-brand-pink transition-colors"><Trash2 className="w-4 h-4" /></button>
                      </div>
                    </div>
                  );
                })}
                {requestBasket.length === 0 && <div className="h-full flex flex-col items-center justify-center text-gray-300 dark:text-gray-700 opacity-20"><ShoppingCart className="w-16 h-16 mb-2" /><p className="font-black italic text-sm">請從左側挑選零件</p></div>}
              </div>
              <div className="pt-4 border-t-2 border-dashed dark:border-dark-border mb-6">
                <div className="flex justify-between items-center mb-2">
                  <span className="text-[10px] font-black text-gray-400 uppercase">總品項數量</span>
                  <span className="text-sm font-black text-gray-900 dark:text-gray-100">{requestBasket.reduce((sum, i) => sum + i.qty, 0)}</span>
                </div>
                <div className="flex justify-between items-center">
                  <span className="text-[10px] font-black text-brand-blue uppercase">預計總金額</span>
                  <span className="text-base font-black text-brand-blue">$ {requestBasket.reduce((sum, i) => sum + (i.qty * (items.find(p=>p.id===i.itemId)?.unitPrice ?? 0)), 0).toFixed(1)}</span>
                </div>
              </div>
              <button onClick={handleSubmitApplication} disabled={requestBasket.length === 0} className="w-full py-4 bg-brand-blue text-white rounded-2xl font-black text-base shadow-xl disabled:opacity-30 hover:brightness-110 transition-all flex items-center justify-center space-x-2 active:scale-95"><Send className="w-5 h-5" /><span>正式遞交零件申請單</span></button>
            </div>
          )}
        </div>
      )}

      {/* 申請進度追蹤 (總校分校皆可見) */}
      <div className="bg-white dark:bg-dark-card p-8 rounded-[3rem] border-2 dark:border-dark-border shadow-2xl">
        <div className="flex flex-col md:flex-row md:items-center justify-between mb-8 gap-6">
          <h2 className="text-lg font-black text-gray-900 dark:text-gray-100 flex items-center space-x-3 tracking-tight leading-none"><Layers className="w-6 h-6 text-brand-teal" /><span>零件申請進度追蹤</span></h2>
          <div className="flex flex-wrap items-center gap-4">
             {isMain && <div className="min-w-[200px]"><CustomSelect placeholder="篩選分校" options={[{ value: 'All', label: '所有分校' }, ...branches.map(b => ({ value: b.id, label: b.name }))]} value={selectedBranchFilter} onChange={setSelectedBranchFilter} /></div>}
             <div className="flex items-center bg-gray-100 dark:bg-dark-bg p-1.5 rounded-2xl">
                <button onClick={() => setActiveHistoryStatus('ongoing')} className={`px-5 py-2 rounded-xl text-[10px] font-black uppercase tracking-widest transition-all ${activeHistoryStatus === 'ongoing' ? 'bg-white dark:bg-dark-card text-brand-blue shadow-md' : 'text-gray-400'}`}>處理中</button>
                <button onClick={() => setActiveHistoryStatus('completed')} className={`px-5 py-2 rounded-xl text-[10px] font-black uppercase tracking-widest transition-all ${activeHistoryStatus === 'completed' ? 'bg-white dark:bg-dark-card text-brand-teal shadow-md' : 'text-gray-400'}`}>已結案</button>
             </div>
             {(isMaster || isMain) && activeHistoryStatus === 'ongoing' && pendingPaymentApps.length > 0 && (
               <button 
                 onClick={handleBatchMarkAsPaid} 
                 disabled={isBatchPaying}
                 className="h-[48px] px-5 bg-gradient-to-r from-brand-pink to-rose-600 hover:from-brand-pink/90 hover:to-rose-700 text-white rounded-xl text-xs font-black hover:brightness-110 transition-all flex items-center justify-center shadow-lg shadow-brand-pink/20 active:scale-95 gap-2 disabled:opacity-50"
                 title="一鍵確認所有待付款的零件申請已收款"
               >
                 {isBatchPaying ? (
                   <Loader2 className="w-4 h-4 animate-spin" />
                 ) : (
                   <CreditCard className="w-4 h-4 text-white" />
                 )}
                 <span>一鍵確認已收款 ({pendingPaymentApps.length})</span>
               </button>
             )}
          </div>
        </div>

        {(isMaster || isMain) && activeHistoryStatus === 'ongoing' && pendingPaymentApps.length > 0 && (
          <div className="mb-6 p-4 rounded-2xl bg-rose-50 dark:bg-rose-950/30 border-2 border-rose-200 dark:border-rose-800 flex flex-col sm:flex-row sm:items-center justify-between gap-4 shadow-sm animate-in fade-in slide-in-from-top-2">
            <div className="flex items-center space-x-3.5">
              <div className="w-10 h-10 rounded-xl bg-rose-100 dark:bg-rose-900/50 flex items-center justify-center text-brand-pink shrink-0">
                <CreditCard className="w-5 h-5" />
              </div>
              <div>
                <p className="text-xs font-black text-rose-900 dark:text-rose-200 flex items-center gap-2">
                  <span>待確認收款零件申請：</span>
                  <span className="px-2 py-0.5 rounded-full bg-rose-200 dark:bg-rose-900 text-rose-800 dark:text-rose-200 text-[10px] font-black">{pendingPaymentApps.length} 筆</span>
                  <span className="text-[10px] text-rose-600 dark:text-rose-400 font-bold">（涵蓋 {pendingPaymentApps.reduce((acc, a) => acc + a.items.length, 0)} 種零件）</span>
                </p>
                <p className="text-[10px] text-rose-700/80 dark:text-rose-400/80 font-bold mt-0.5">
                  Master 可直接一鍵批次標記已收款，全數轉為「待發貨」，免逐張點擊確認。
                </p>
              </div>
            </div>
            <button
              onClick={handleBatchMarkAsPaid}
              disabled={isBatchPaying}
              className="px-5 py-2.5 bg-brand-pink hover:bg-rose-600 text-white rounded-xl text-xs font-black shadow-md shadow-brand-pink/20 active:scale-95 transition-all flex items-center justify-center gap-1.5 self-start sm:self-auto disabled:opacity-50 whitespace-nowrap"
            >
              {isBatchPaying ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <CheckCircle className="w-3.5 h-3.5" />
              )}
              <span>一鍵確認已收款 ({pendingPaymentApps.length} 筆)</span>
            </button>
          </div>
        )}

        <div className="space-y-6">
          {displayApps.map(app => {
            const appTotal = calculateAppTotal(app);
            return (
              <div key={app.id} className="border-2 border-gray-100 dark:border-dark-border rounded-[2.5rem] p-6 hover:bg-gray-50/50 dark:hover:bg-dark-bg/10 hover:border-brand-blue/30 transition-all shadow-sm">
                <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 mb-6 pb-6 border-b-2 dark:border-dark-border">
                  <div className="flex flex-wrap items-center gap-3">
                    <span className={`px-3 py-1 rounded-full text-[9px] font-black uppercase tracking-[0.15em] ${app.status === 'Shipped' ? 'bg-brand-teal/10 text-brand-teal' : app.status === 'Pending Payment' ? 'bg-brand-pink/10 text-brand-pink' : 'bg-brand-blue/10 text-brand-blue'}`}>{getStatusLabel(app.status)}</span>
                    <span className="text-xs font-black text-gray-400 tracking-widest">#{app.id}</span>
                    {app.referenceId && <span className="flex items-center gap-1.5 px-2.5 py-1 bg-gray-50 dark:bg-dark-bg border dark:border-dark-border rounded-lg text-[9px] font-black text-brand-blue uppercase tracking-wider animate-in zoom-in"><Hash className="w-2.5 h-2.5" />單號: {app.referenceId}</span>}
                    <span className="text-sm font-black text-gray-600 dark:text-gray-400 ml-1">{branches.find(b => b.id === app.fromBranchId)?.name}</span>
                    
                    {/* 總校看到的全單總額標籤 */}
                    {isMain && (
                      <span className="flex items-center gap-1.5 px-3 py-1 bg-brand-teal text-white rounded-lg text-[10px] font-black uppercase tracking-wider animate-in fade-in">
                        <Receipt className="w-3 h-3" />
                        總金額: ${appTotal.toFixed(1)}
                      </span>
                    )}
                  </div>
                  <div className="flex items-center space-x-3">
                    <div className="flex items-center space-x-1">
                      {/* Master 回退與刪除按鈕 */}
                      {isMaster && (
                        <>
                          {(app.status === 'Pending Payment' || app.status === 'Partially Confirmed') && (
                            <button 
                              onClick={() => handleRollback(app.id)}
                              className="p-2 text-gray-300 hover:text-brand-blue transition-all hover:scale-110"
                              title="回退狀態"
                            >
                              <RefreshCw className="w-5 h-5" />
                            </button>
                          )}
                          <button 
                            onClick={() => handleDeleteApplication(app.id)}
                            className="p-2 text-gray-300 hover:text-red-500 transition-all hover:scale-110"
                            title="永久刪除紀錄"
                          >
                            <Trash2 className="w-5 h-5" />
                          </button>
                        </>
                      )}
                    </div>

                    {(isMaster || isMain) && app.status === 'Pending' && (
                      <div className="flex items-center gap-2">
                        <input type="text" placeholder="輸入單號" className="px-3 py-2 bg-gray-50 dark:bg-dark-bg border dark:border-dark-border rounded-lg text-xs font-black outline-none w-28" value={refInput[app.id] || ''} onChange={(e) => setRefInput({...refInput, [app.id]: e.target.value})} />
                        <button onClick={() => handleProcessConfirmation(app.id)} className="px-5 py-2 bg-brand-blue text-white rounded-xl text-xs font-black shadow-lg hover:brightness-110 transition-all active:scale-95">核准需求</button>
                      </div>
                    )}
                    {(isMaster || isMain) && app.status === 'Pending Payment' && (
                      <button onClick={() => handleMarkAsPaid(app.id)} className="px-5 py-2 bg-brand-pink text-white rounded-lg text-xs font-black shadow-lg hover:brightness-110 transition-all active:scale-95 flex items-center gap-2"><CreditCard className="w-3.5 h-3.5" /><span>確認收款</span></button>
                    )}
                    {(isMaster || isMain) && app.status === 'Partially Confirmed' && (
                      <button onClick={() => handleShip(app.id)} className="px-5 py-2 bg-brand-teal text-white rounded-lg text-xs font-black shadow-lg hover:brightness-110 transition-all flex items-center gap-2"><Send className="w-3.5 h-3.5" /><span>確認發貨</span></button>
                    )}
                  </div>
                </div>
                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4">
                  {app.items.map((item, idx) => {
                    const part = items.find(i => i.id === item.itemId);
                    const partDisplayName = part ? (part.series ? `${part.series}: ${part.name}` : part.name) : (item.itemId || '未知零件');
                    const partCostName = part ? part.name : (item.itemId || '零件');
                    const itemKey = `${app.id}_${item.itemId || idx}_${idx}`;
                    const isCopied = copiedKey === itemKey;
                    const qty = (isMain && app.status === 'Pending') 
                      ? (confirmQty[app.id]?.[item.itemId] ?? item.requestedQty) 
                      : (item.confirmedQty || item.requestedQty);
                    const subtotal = qty * (part?.unitPrice || 0);

                    return (
                      <div key={idx} className="bg-white dark:bg-dark-card p-4 rounded-3xl border-2 dark:border-dark-border flex flex-col gap-3 shadow-sm hover:border-brand-blue/30 transition-all">
                        <div className="flex items-center gap-3">
                          <div className="w-10 h-10 rounded-xl bg-gray-50 dark:bg-dark-bg shrink-0 border dark:border-dark-border p-1 flex items-center justify-center">
                            {part?.pictureUrl ? (
                              <img 
                                src={part.pictureUrl} 
                                className="w-full h-full object-contain" 
                                referrerPolicy="no-referrer"
                                onError={handleImageError}
                              />
                            ) : (
                              <ImageIcon className="w-full h-full text-gray-200" />
                            )}
                          </div>
                          <div className="flex-1 min-w-0">
                            <div className="flex items-center gap-1.5 min-w-0 mb-0.5">
                              <p className="font-black text-[11px] text-gray-800 dark:text-gray-200 truncate" title={partDisplayName}>
                                {partDisplayName}
                              </p>
                              <button 
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  handleCopyFranchiseCostName(partCostName, itemKey);
                                }}
                                className={`p-1 rounded-md transition-all shrink-0 ${
                                  isCopied 
                                    ? 'bg-green-100 text-green-600 dark:bg-green-900/30 dark:text-green-400' 
                                    : 'text-gray-400 hover:text-brand-blue hover:bg-gray-100 dark:hover:bg-dark-card opacity-80'
                                }`}
                                title={`點擊複製「${partCostName} 加盟商成本價」`}
                              >
                                {isCopied ? <Check className="w-3.5 h-3.5 stroke-[2.5]" /> : <Copy className="w-3.5 h-3.5" />}
                              </button>
                            </div>
                            <div className="flex flex-col">
                              <p className="text-[9px] font-black text-brand-blue uppercase tracking-tighter">
                                {isMain && app.status === 'Pending' ? (
                                  <span className="flex items-center gap-1.5">數量: <input type="number" className="w-10 bg-gray-50 dark:bg-dark-bg border rounded px-1" value={confirmQty[app.id]?.[item.itemId] ?? item.requestedQty} onChange={(e) => setConfirmQty({...confirmQty, [app.id]: {...(confirmQty[app.id]||{}), [item.itemId]: parseInt(e.target.value) || 0}})} /></span>
                                ) : `數量: ${qty}`}
                              </p>
                              
                              {/* 總校看到的明細 */}
                              {isMain && (
                                <div className="mt-1 flex items-center justify-between border-t border-gray-50 dark:border-dark-border/50 pt-1">
                                  <span className="text-[8px] font-bold text-gray-400 uppercase">單價: ${part?.unitPrice || 0}</span>
                                  <span className="text-[9px] font-black text-brand-teal">小計: ${subtotal.toFixed(1)}</span>
                                </div>
                              )}
                            </div>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            );
          })}
          {displayApps.length === 0 && <div className="py-24 text-center text-gray-300 italic font-black text-sm uppercase tracking-widest border-2 border-dashed border-gray-100 dark:border-dark-border rounded-[2.8rem]">目前暫無零件申請紀錄</div>}
        </div>
      </div>

      {/* 零件新增 / 編輯 Modal */}
      {isPartModalOpen && (
        <div className="fixed inset-0 bg-gray-900/40 dark:bg-black/60 backdrop-blur-sm z-50 flex items-center justify-center p-4 overflow-y-auto">
          <div className="bg-white dark:bg-dark-card rounded-[2.5rem] border-2 border-brand-blue/20 dark:border-dark-border w-full max-w-lg overflow-hidden shadow-2xl animate-in zoom-in-95 duration-200 my-8">
            {/* Header */}
            <div className="p-6 border-b dark:border-dark-border flex items-center justify-between bg-gray-50/50 dark:bg-dark-bg/10">
              <h3 className="text-sm font-black text-gray-900 dark:text-gray-100 uppercase tracking-widest flex items-center gap-2">
                <Wrench className="w-5 h-5 text-brand-teal animate-pulse" />
                <span>{modalMode === 'add' ? '新增零件資料' : '編輯零件資料'}</span>
              </h3>
              <button 
                type="button"
                onClick={() => setIsPartModalOpen(false)}
                className="p-1 rounded-full text-gray-400 hover:text-gray-600 dark:hover:text-gray-200 transition-colors"
                title="關閉"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Form */}
            <form onSubmit={handleSavePart} className="p-6 space-y-4">
              {/* Name */}
              <div className="space-y-1">
                <label className="text-[10px] font-black text-gray-400 uppercase tracking-wider block">零件中文名稱</label>
                <input 
                  type="text" 
                  value={partForm.name}
                  onChange={(e) => setPartForm({ ...partForm, name: e.target.value })}
                  placeholder="例如: 智能雙軸舵機, 5mm 沉頭螺絲"
                  className="w-full px-4 py-2.5 bg-gray-50 border dark:border-dark-border dark:bg-dark-bg/50 rounded-xl text-xs font-semibold outline-none focus:border-brand-blue dark:text-gray-100 placeholder-gray-400"
                  required
                />
              </div>

              {/* Grid 1: SKU & Price */}
              <div className="grid grid-cols-2 gap-4">
                <div className="space-y-1">
                  <label className="text-[10px] font-black text-gray-400 uppercase tracking-wider block">零件編號 (SKU Code)</label>
                  <input 
                    type="text" 
                    value={partForm.skuCode}
                    onChange={(e) => setPartForm({ ...partForm, skuCode: e.target.value })}
                    placeholder="例如: P-MTR-01"
                    className="w-full px-4 py-2.5 bg-gray-50 border dark:border-dark-border dark:bg-dark-bg/50 rounded-xl text-xs font-semibold outline-none focus:border-brand-blue dark:text-gray-100 placeholder-gray-400"
                    required
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-[10px] font-black text-gray-400 uppercase tracking-wider block">單一售價 (Price HKD)</label>
                  <input 
                    type="number" 
                    step="0.01"
                    min="0"
                    value={partForm.unitPrice}
                    onChange={(e) => setPartForm({ ...partForm, unitPrice: parseFloat(e.target.value) || 0 })}
                    placeholder="0.0"
                    className="w-full px-4 py-2.5 bg-gray-50 border dark:border-dark-border dark:bg-dark-bg/50 rounded-xl text-xs font-semibold outline-none focus:border-brand-blue dark:text-gray-100 placeholder-gray-400"
                    required
                  />
                </div>
              </div>

              {/* Series (Grouping) */}
              <div className="space-y-1">
                <label className="text-[10px] font-black text-gray-400 uppercase tracking-wider block">所屬系列 / 分類</label>
                <input 
                  type="text" 
                  value={partForm.series}
                  onChange={(e) => setPartForm({ ...partForm, series: e.target.value })}
                  placeholder="例如: Aikrio, 結構件, 電子配件"
                  className="w-full px-4 py-2.5 bg-gray-50 border dark:border-dark-border dark:bg-dark-bg/50 rounded-xl text-xs font-semibold outline-none focus:border-brand-blue dark:text-gray-100 placeholder-gray-400"
                  required
                />
                
                {/* Series Pills Suggestions */}
                {seriesList.length > 0 && (
                  <div className="pt-1.5">
                    <span className="text-[8px] font-black text-gray-400 uppercase tracking-wider block mb-1">現有系列 (點擊快速套用)：</span>
                    <div className="flex flex-wrap gap-1">
                      {seriesList.map(s => (
                        <button
                          key={s}
                          type="button"
                          onClick={() => setPartForm({ ...partForm, series: s })}
                          className="px-2 py-0.5 bg-gray-100 dark:bg-dark-bg text-gray-500 hover:text-brand-blue text-[8px] font-black uppercase rounded-md transition-colors"
                        >
                          {s}
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </div>

              {/* Image URL & Drag-to-upload widget */}
              <div className="space-y-2 pt-1 font-black">
                <label className="text-[10px] font-black text-gray-400 uppercase tracking-wider block">零件配圖 (ImgBB API 上傳支援)</label>
                
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  {/* Left: Input URL */}
                  <div className="space-y-1">
                    <span className="text-[8px] text-gray-400 font-black block uppercase tracking-wider">1. 現有圖片網址</span>
                    <input 
                      type="text" 
                      value={partForm.pictureUrl}
                      onChange={(e) => setPartForm({ ...partForm, pictureUrl: e.target.value })}
                      placeholder="https://i.ibb.co/..."
                      className="w-full px-3 py-2 bg-gray-50 border dark:border-dark-border dark:bg-dark-bg/50 rounded-xl text-[10px] font-semibold outline-none focus:border-brand-blue dark:text-gray-100 placeholder-gray-400"
                    />
                  </div>

                  {/* Right: Drag and Drop to Upload */}
                  <div className="space-y-1">
                    <span className="text-[8px] text-gray-400 font-black block uppercase tracking-wider">2. 上傳新圖檔</span>
                    <div 
                      onDragOver={(e) => { e.preventDefault(); e.stopPropagation(); }}
                      onDrop={async (e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        const file = e.dataTransfer.files?.[0];
                        if (file) await handlePartImgBBUpload(file);
                      }}
                      onClick={() => document.getElementById('part_modal_imgbb_input')?.click()}
                      className="border-2 border-dashed border-gray-100 dark:border-dark-border/60 hover:border-brand-teal hover:bg-gray-50/20 rounded-xl p-2.5 flex flex-col items-center justify-center cursor-pointer transition-all text-center min-h-[66px] bg-gray-50 dark:bg-dark-bg/30"
                    >
                      <input 
                        type="file" 
                        id="part_modal_imgbb_input"
                        accept="image/*"
                        className="hidden"
                        onChange={async (e) => {
                          const file = e.target.files?.[0];
                          if (file) await handlePartImgBBUpload(file);
                        }}
                      />
                      {isUploadingFormImg ? (
                        <div className="flex flex-col items-center gap-1">
                          <span className="w-3.5 h-3.5 border-2 border-brand-teal border-t-transparent rounded-full animate-spin"></span>
                          <span className="text-[8px] font-black text-gray-500">{uploadFormProgress || '上傳中...'}</span>
                        </div>
                      ) : (
                        <div className="flex flex-col items-center gap-0.5">
                          <ImageIcon className="w-4 h-4 text-gray-400" />
                          <span className="text-[8px] font-black text-gray-500">拖放或點擊上傳</span>
                        </div>
                      )}
                    </div>
                  </div>
                </div>

                {/* Picture Preview */}
                {partForm.pictureUrl && (
                  <div className="relative mt-2 p-1.5 border dark:border-dark-border bg-gray-50 dark:bg-dark-bg/20 rounded-xl max-w-sm overflow-hidden flex items-center gap-3">
                    <img 
                      src={partForm.pictureUrl} 
                      alt="零件預覽" 
                      className="w-10 h-10 object-contain rounded-lg border dark:border-dark-border p-1 bg-white shrink-0" 
                      referrerPolicy="no-referrer"
                      onError={handleImageError}
                    />
                    <div className="flex-1 min-w-0 pr-8">
                      <p className="text-[9px] font-black text-emerald-600 dark:text-emerald-400 flex items-center gap-0.5">
                        <CheckCircle className="w-3 h-3" /> 圖片預覽正常
                      </p>
                      <p className="text-[8px] text-gray-400 truncate font-mono">{partForm.pictureUrl}</p>
                    </div>
                    <button
                      type="button"
                      onClick={() => setPartForm({ ...partForm, pictureUrl: '' })}
                      className="absolute right-2 top-1/2 -translate-y-1/2 p-1 text-gray-400 hover:text-rose-500 transition-colors"
                      title="清除配圖"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                )}
              </div>

              {/* Footer Actions */}
              <div className="pt-4 border-t dark:border-dark-border flex items-center justify-end gap-2.5">
                <button
                  type="button"
                  onClick={() => setIsPartModalOpen(false)}
                  className="px-5 py-2.5 bg-gray-100 hover:bg-gray-200 dark:bg-dark-bg/40 dark:hover:bg-dark-bg/80 border dark:border-dark-border text-gray-500 dark:text-gray-400 rounded-xl text-[10px] font-black uppercase transition-all"
                >
                  取消
                </button>
                <button
                  type="submit"
                  disabled={isSavingPart || isUploadingFormImg}
                  className="px-6 py-2.5 bg-brand-blue text-white rounded-xl text-[10px] font-black uppercase shadow-lg shadow-brand-blue/20 hover:brightness-110 disabled:opacity-50 transition-all flex items-center gap-1.5"
                >
                  {isSavingPart ? (
                    <>
                      <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                      <span>正在儲存</span>
                    </>
                  ) : (
                    <span>確認儲存</span>
                  )}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};

export default PartsApps;
