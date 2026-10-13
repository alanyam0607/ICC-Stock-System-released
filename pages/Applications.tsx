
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
  AlertTriangle,
  FileText,
  Edit3,
  X,
  Layers,
  CreditCard,
  Package,
  Hash,
  BarChartBig,
  ChevronUp,
  RotateCcw,
  Save,
  FileDown,
  Printer,
  Check,
  Phone,
  User as UserIcon,
  Calculator,
  Copy,
  Loader2,
  Sparkles
} from 'lucide-react';
import { 
  BarChart, 
  Bar, 
  XAxis, 
  YAxis, 
  CartesianGrid, 
  Tooltip, 
  ResponsiveContainer, 
  Cell 
} from 'recharts';
import jsPDF from 'jspdf';
import autoTable from 'jspdf-autotable';
import html2canvas from 'html2canvas';
import { Stock, Branch, User, ApplicationRequest, InventoryItem, ApplicationItem, UserRole, StockMovement } from '../types';
import { BRANCHES, APP_LOGO } from '../constants';
import { CustomSelect } from '../components/UI';
import { supabase, handleSupabaseError, toDBApplication, getNowTimestamp, submitApplicationWithServerRetry, updateApplicationWithServerRetry } from '../supabase';

interface PendingRequestItem {
  itemId: string;
  name: string;
  qty: number;
  isNonStock?: boolean;
}

interface ApplicationsProps {
  stocks: Stock[];
  setStocks: React.Dispatch<React.SetStateAction<Stock[]>>;
  branch: Branch;
  applications: ApplicationRequest[];
  setApplications: React.Dispatch<React.SetStateAction<ApplicationRequest[]>>;
  partsApps?: ApplicationRequest[];
  setPartsApps?: React.Dispatch<React.SetStateAction<ApplicationRequest[]>>;
  notify: (msg: string, type?: 'success' | 'error' | 'info') => void;
  showModal: (config: any) => void;
  items: InventoryItem[];
  user: User;
  branches: Branch[];
  recordMovement: (m: Omit<StockMovement, 'id' | 'date' | 'operator'>) => void;
}

// X 軸自定義渲染
const CustomAxisTick = (props: any) => {
  const { x, y, payload } = props;
  const isDark = document.documentElement.classList.contains('dark');
  if (!payload.value || payload.value === '__spacer__') return null;
  
  const parts = payload.value.split('|');
  if (parts.length < 3) return null;
  const [subName, mainProject, isDisplayCenter] = parts;

  return (
    <g transform={`translate(${x},${y})`}>
      <text x={0} y={12} textAnchor="middle" fill={isDark ? "#94a3b8" : "#64748b"} fontSize={10} fontStyle="italic" fontWeight={900} className="tracking-tight">{subName}</text>
      {isDisplayCenter === 'true' && (
        <text x={0} y={28} textAnchor="middle" fill={isDark ? "#f8fafc" : "#1e293b"} fontSize={10} fontWeight={900} className="uppercase tracking-[0.05em]">{mainProject}</text>
      )}
    </g>
  );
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

const formatDateDMY = (str: string) => {
  if (!str) return '---';
  const d = parseDateString(str);
  if (d.getTime() === 0) return str.split(' ')[0] || str;
  const day = d.getDate().toString().padStart(2, '0');
  const month = (d.getMonth() + 1).toString().padStart(2, '0');
  const year = d.getFullYear();
  return `${day}/${month}/${year}`;
};

const formatDisplayDate = (date: Date | string) => {
  if (!date) return '';
  const d = typeof date === 'string' ? new Date(date) : date;
  if (isNaN(d.getTime())) return String(date);
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const day = String(d.getDate()).padStart(2, '0');
  const month = months[d.getMonth()];
  const year = d.getFullYear();
  return `${day} ${month}, ${year}`;
};

const Applications: React.FC<ApplicationsProps> = ({ 
  stocks, setStocks, branch, applications, setApplications, partsApps, setPartsApps, notify, showModal, items, user, branches, recordMovement
}) => {
  const [showInventoryPreview, setShowInventoryPreview] = useState(false);
  const isDark = document.documentElement.classList.contains('dark');
  
  const appItems = useMemo(() => 
    items
      .filter(i => !['Account', 'Non-Stock', 'Part', 'Exam', 'Certificate'].includes(i.category))
      .sort((a, b) => (a.sortOrder ?? 999) - (b.sortOrder ?? 999)),
    [items]
  );
  
  const nonStockTemplateItems = useMemo(() => 
    items
      .filter(i => i.category === 'Non-Stock')
      .sort((a, b) => (a.sortOrder ?? 999) - (b.sortOrder ?? 999)),
    [items]
  );
  
  const [selectedItem, setSelectedItem] = useState(appItems[0]?.id || '');
  const [qty, setQty] = useState(1);
  const [selectedNonStockItem, setSelectedNonStockItem] = useState(nonStockTemplateItems[0]?.id || '');
  const [nonStockQty, setNonStockQty] = useState(1);
  const [requestBasket, setRequestBasket] = useState<PendingRequestItem[]>([]);
  const [deliveryMethod, setDeliveryMethod] = useState<'GOGOVAN' | '順豐到付'>('GOGOVAN');
  const [recipientName, setRecipientName] = useState<string>('');
  const [recipientPhone, setRecipientPhone] = useState<string>('');
  
  const [confirmQty, setConfirmQty] = useState<Record<string, Record<string, number>>>({});
  const [refInput, setRefInput] = useState<Record<string, string>>({});
  
  const [activeHistoryStatus, setActiveHistoryStatus] = useState<'ongoing' | 'pending_shipment' | 'completed'>('ongoing');
  const [selectedBranchFilter, setSelectedBranchFilter] = useState('All');
  const [selectedAppIds, setSelectedAppIds] = useState<string[]>([]);
  const [showProjectedAnalysis, setShowProjectedAnalysis] = useState(false);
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

  const isMaster = user.role === UserRole.MASTER;
  const isMain = branch.id === 'main';

  const chartData = useMemo(() => {
    const COLORS = ['#01abd5', '#ffda00', '#ee88a2', '#14afad', '#6366f1'];
    const branchStocks = stocks.filter(s => s.branchId === branch.id);
    
    const coreItems = appItems
      .filter(i => {
        if (i.category === 'Textbook' || i.category === 'Workbook') return false;
        if (i.name && /workbook/i.test(i.name)) return false;
        return true;
      })
      .map(item => {
        const stock = branchStocks.find(s => s.itemId === item.id);
        const fullName = item.name;
        let subName = fullName;
        let mainProject = item.category || 'General';
        
        const splitKeywords = ['Level', 'Kit', 'Set', 'Pack', '1', '2', '3', '4', '5'];
        const firstSpaceIdx = fullName.indexOf(' ');
        
        if (firstSpaceIdx !== -1) {
          const potentialMain = fullName.substring(0, firstSpaceIdx).trim();
          const potentialSub = fullName.substring(firstSpaceIdx + 1).trim();
          if (splitKeywords.some(k => potentialSub.includes(k))) {
            mainProject = potentialMain;
            subName = potentialSub.replace(/Level\s*/i, '').trim();
          }
        }
        
        return {
          id: item.id,
          name: item.name,
          mainProject,
          subName,
          qty: stock?.quantity || 0
        };
      })
      .filter(d => d.qty > 0 || showInventoryPreview);

    coreItems.sort((a, b) => a.mainProject.localeCompare(b.mainProject));

    const finalData: any[] = [];
    const projects = Array.from(new Set(coreItems.map(p => p.mainProject)));
    
    projects.forEach((proj, projIdx) => {
      const group = coreItems.filter(p => p.mainProject === proj);
      const midIdx = Math.floor((group.length - 1) / 2);
      
      group.forEach((item, i) => {
        finalData.push({
          ...item,
          displayKey: `${item.subName}|${item.mainProject}|${i === midIdx}`,
          fill: COLORS[projIdx % COLORS.length]
        });
      });
      
      if (projIdx < projects.length - 1) {
        finalData.push({ id: `spacer-${projIdx}`, qty: 0, displayKey: `__spacer__`, isSpacer: true });
      }
    });

    return finalData;
  }, [stocks, branch.id, appItems, showInventoryPreview]);

  const projectedResults = useMemo(() => {
    if (selectedAppIds.length === 0) return [];
    const selectedApps = [...applications, ...(partsApps || [])].filter(a => selectedAppIds.includes(a.id));
    const hqBranchId = 'main';
    
    // Aggregate required quantities
    const requiredQtys: Record<string, number> = {};
    selectedApps.forEach(app => {
      app.items.forEach(item => {
        if (item.isNonStock) return;
        requiredQtys[item.itemId] = (requiredQtys[item.itemId] || 0) + (item.confirmedQty || item.requestedQty || 0);
      });
    });

    return Object.entries(requiredQtys).map(([itemId, reqQty]) => {
      const item = items.find(i => i.id === itemId);
      const isPart = item?.category === 'Part';
      const rawName = item?.name || itemId;
      const displayName = (isPart && item?.series) ? `${item.series}: ${rawName}` : rawName;
      const currentStock = stocks.find(s => s.branchId === (isMain ? hqBranchId : branch.id) && s.itemId === itemId)?.quantity || 0;
      const projected = isMain ? (currentStock - reqQty) : (currentStock + reqQty);
      return {
        id: itemId,
        name: displayName,
        current: currentStock,
        required: reqQty,
        projected: projected,
        isWarning: isMain && projected < 0
      };
    }).sort((a, b) => isMain ? (a.projected - b.projected) : (b.projected - a.projected));
  }, [selectedAppIds, applications, partsApps, stocks, isMain, branch.id, items]);

  const addToRequestBasket = (isNonStock: boolean = false) => {
    if (isNonStock) {
      if (!selectedNonStockItem || nonStockQty <= 0) return;
      const itemTemplate = items.find(i => i.id === selectedNonStockItem);
      if (!itemTemplate) return;
      setRequestBasket(prev => [...prev, { itemId: itemTemplate.id, name: itemTemplate.name, qty: nonStockQty, isNonStock: true }]);
      notify(`加入非庫存項目：${itemTemplate.name}`, "info");
      setNonStockQty(1);
    } else {
      if (qty <= 0) return;
      const item = items.find(i => i.id === selectedItem);
      if (!item) return;
      setRequestBasket(prev => [...prev, { itemId: selectedItem, name: item.name, qty: qty, isNonStock: false }]);
      notify(`加入清單：${item.name}`, "info");
      setQty(1);
    }
  };

  const removeFromRequestBasket = (index: number) => {
    setRequestBasket(prev => prev.filter((_, i) => i !== index));
  };

  const handleSubmitApplication = () => {
    if (requestBasket.length === 0) return;

    if (deliveryMethod === '順豐到付') {
      if (!recipientName.trim()) {
        notify("請輸入順豐到付之收件人姓名", "error");
        return;
      }
      if (!recipientPhone.trim()) {
        notify("請輸入順豐到付之收件人聯絡電話", "error");
        return;
      }
    }

    const summaryList = requestBasket.map(bi => `• ${bi.name} x${bi.qty} ${bi.isNonStock ? '[非庫存]' : ''}`).join('\n');
    const deliveryDetailText = deliveryMethod === '順豐到付'
      ? `\n🚚 配送方式：順豐到付\n👤 收件人：${recipientName.trim()}\n📞 收件電話：${recipientPhone.trim()}`
      : `\n🚚 配送方式：GOGOVAN`;

    showModal({
      title: "確認遞交補貨申請至總校",
      message: `您即將遞交以下補貨清單予總校雲端伺服器，請核對物資數量與配送資料：\n\n${summaryList}\n${deliveryDetailText}\n\n確認無誤後請點擊遞交。`,
      confirmLabel: "確認無誤並遞交至雲端",
      onConfirm: async () => {
        const createdAt = getNowTimestamp();
        const trimmedRecipientName = recipientName.trim();
        const trimmedRecipientPhone = recipientPhone.trim();
        const newApp: ApplicationRequest = {
          id: `MAT-${Date.now().toString().slice(-6)}`,
          fromBranchId: branch.id,
          toBranchId: 'main',
          status: 'Pending',
          type: 'Material',
          deliveryMethod: deliveryMethod,
          recipientName: deliveryMethod === '順豐到付' ? trimmedRecipientName : undefined,
          recipientPhone: deliveryMethod === '順豐到付' ? trimmedRecipientPhone : undefined,
          deliveryContact: deliveryMethod === '順豐到付' ? trimmedRecipientName : undefined,
          deliveryPhone: deliveryMethod === '順豐到付' ? trimmedRecipientPhone : undefined,
          items: requestBasket.map(bi => ({ 
            itemId: bi.itemId, 
            requestedQty: bi.qty, 
            confirmedQty: 0,
            isNonStock: bi.isNonStock,
            customName: bi.isNonStock ? bi.name : undefined
          })),
          createdAt
        };
        const { success, queued, error } = await submitApplicationWithServerRetry(newApp);
        if (success) {
          setApplications(prev => [newApp, ...prev]);
          setRequestBasket([]);
          if (queued) {
            notify("⚠️ 伺服器暫時未連線：申請單已安全暫存，系統正自動重新連線並提交！", "info");
          } else {
            notify("補貨申請已成功提交至總校伺服器！", "success");
          }
        } else {
          handleSupabaseError(error, notify);
          showModal({
            title: "⚠️ 雲端遞交失敗",
            message: "系統無法將補貨申請送達總校雲端資料庫（可能伺服器暫時閒置或網路中斷）。\n\n系統已完整保留您剛才選取的物資清單，絕不會只存於本機偽造成功。\n\n請檢查連線後，直接再次點擊「確認遞交」重試！",
            confirmLabel: "明白並保留清單"
          });
        }
      }
    });
  };

  const handleAddNonStockItems = (appId: string) => {
    const app = applications.find(a => a.id === appId);
    if (!app || !isMaster) return;
    showModal({
      title: `追加非監管項目 #${appId}`,
      message: "您可以為此申請單追加非監管項目：",
      fields: [
        { id: 'itemId', label: '選擇非監管項目', type: 'select', options: nonStockTemplateItems.map(i => ({ value: i.id, label: i.name })), placeholder: '選擇項目...' },
        { id: 'itemQty', label: '追加數量', type: 'number', placeholder: '10' }
      ],
      confirmLabel: "確認追加",
      onConfirm: async (vals: any) => {
        const { itemId, itemQty } = vals;
        const qtyNum = parseInt(itemQty);
        const itemTemplate = items.find(i => i.id === itemId);
        if (!itemTemplate || isNaN(qtyNum)) return;
        const newItem: ApplicationItem = {
          itemId: itemTemplate.id, requestedQty: qtyNum, confirmedQty: 0, isNonStock: true, customName: itemTemplate.name
        };
        const updatedItems = [...app.items, newItem];
        const { error } = await supabase.from('applications').update(toDBApplication({ items: updatedItems })).eq('id', appId);
        if (!handleSupabaseError(error, notify)) {
          setApplications(prev => prev.map(a => a.id === appId ? { ...a, items: updatedItems } : a));
          notify("項目已成功追加", "success");
        }
      }
    });
  };

  const handleDeleteApplication = (appId: string) => {
    const app = applications.find(a => a.id === appId) || (partsApps || []).find(a => a.id === appId);
    if (!app) return;

    // 開放權限：Master 或 該分校自己且狀態為 Pending
    const canDelete = isMaster || (!isMain && app.fromBranchId === branch.id && app.status === 'Pending');
    if (!canDelete) return;

    showModal({
      title: "刪除紀錄確認",
      message: isMaster ? `您確定要永久移除單號 #${appId} 的歷史紀錄嗎？` : `您確定要撤回並刪除此筆待核准的申請嗎（單號 #${appId}）？`,
      confirmLabel: "確認刪除",
      onConfirm: async () => {
        const { error } = await supabase.from('applications').delete().eq('id', appId);
        if (!handleSupabaseError(error, notify)) {
          setApplications(prev => prev.filter(a => a.id !== appId));
          if (setPartsApps) setPartsApps(prev => prev.filter(a => a.id !== appId));
          notify("紀錄已刪除", "info");
        }
      }
    });
  };

  const handleProcessConfirmation = async (appId: string) => {
    const app = applications.find(a => a.id === appId);
    if (!app) return;
    const currentRefId = refInput[appId]?.trim();
    if (!currentRefId) { notify("處理申請必須輸入「參考單號」", "error"); return; }
    const currentConfirms = confirmQty[appId] || {};
    const confirmedItems: ApplicationItem[] = [];
    const remainingItems: ApplicationItem[] = [];
    app.items.forEach(item => {
      const cQty = currentConfirms[item.itemId] ?? 0;
      const finalCQty = item.isNonStock ? (currentConfirms[item.itemId] ?? item.requestedQty) : cQty;
      if (finalCQty > 0) confirmedItems.push({ ...item, confirmedQty: finalCQty, requestedQty: finalCQty });
      if (item.requestedQty - finalCQty > 0) {
        remainingItems.push({ ...item, requestedQty: item.requestedQty - finalCQty, confirmedQty: 0 });
      }
    });
    if (confirmedItems.length === 0) { notify("請選擇至少一項物資的核准數量", "error"); return; }
    
    const { error } = await supabase.from('applications').update(toDBApplication({ 
      items: confirmedItems, 
      status: 'Pending Payment', 
      referenceId: currentRefId 
    })).eq('id', appId);

    if (!handleSupabaseError(error, notify)) {
      const updatedApp = { ...app, items: confirmedItems, status: 'Pending Payment' as const, referenceId: currentRefId };
      setApplications(prev => {
        const updatedList = prev.map(a => a.id === appId ? updatedApp : a);
        if (remainingItems.length > 0) {
          const newId = `MAT-SPLIT-${Date.now().toString().slice(-4)}`;
          const splitApp: ApplicationRequest = { ...app, id: newId, status: 'Pending', items: remainingItems, referenceId: undefined };
          supabase.from('applications').insert([toDBApplication(splitApp)]).then(({ error: insertError }) => {
            if (insertError) handleSupabaseError(insertError, notify);
          });
          return [splitApp, ...updatedList];
        }
        return updatedList;
      });
      notify("核准完成，請等待分校付款或財務確認", "success");
      setConfirmQty(prev => { const next = { ...prev }; delete next[appId]; return next; });
      setRefInput(prev => { const next = { ...prev }; delete next[appId]; return next; });
    }
  };

  const handleMarkAsPaid = async (appId: string) => {
    const app = applications.find(a => a.id === appId);
    if (!app) return;
    showModal({
      title: "確認已付款",
      message: `確認該補貨申請單 #${appId} 已完成付款程序？確認後即可進行發貨。`,
      confirmLabel: "確認已收款",
      onConfirm: async () => {
        const { error } = await supabase.from('applications').update(toDBApplication({ status: 'Partially Confirmed' })).eq('id', appId);
        if (!handleSupabaseError(error, notify)) {
          setApplications(prev => prev.map(a => a.id === appId ? { ...a, status: 'Partially Confirmed' } : a));
          notify("已標記為已付款", "success");
        }
      }
    });
  };

  const executeShip = async (
    app: ApplicationRequest, 
    shipItems: ApplicationItem[], 
    remainingItems: ApplicationItem[],
    extraTrackingNumber?: string
  ) => {
    const shippedAt = getNowTimestamp();
    const finalTrackingNumber = extraTrackingNumber !== undefined ? extraTrackingNumber : app.trackingNumber;
    
    // 更新當前申請單為已發貨，並只保留本次發貨的項目
    const shipPayload: any = { 
      status: 'Shipped', 
      shippedAt: shippedAt,
      items: shipItems 
    };
    if (finalTrackingNumber !== undefined) {
      shipPayload.trackingNumber = finalTrackingNumber;
      shipPayload.tracking_number = finalTrackingNumber;
    }

    const { error } = await supabase.from('applications').update(toDBApplication(shipPayload)).eq('id', app.id);

    if (!handleSupabaseError(error, notify)) {
      const stockUpdates: any[] = [];
      const fromBranchName = branches.find(b => b.id === app.fromBranchId)?.name || app.fromBranchId;
      const fromBranchNorm = String(app.fromBranchId).toLowerCase().trim();
      const toBranchNorm = String(app.toBranchId).toLowerCase().trim();
      const itemIdsNorm = shipItems.filter(i => !i.isNonStock).map(i => String(i.itemId).toLowerCase().trim());

      // 核心修復：發貨前查詢 Supabase 最新庫存，杜絕 React state 閉包過期導致並行連點發貨時相互覆蓋
      let dbStockMap = new Map<string, any>();
      if (itemIdsNorm.length > 0) {
        const { data: dbStocks } = await supabase
          .from('stocks')
          .select('*')
          .in('branch_id', [fromBranchNorm, toBranchNorm])
          .in('item_id', itemIdsNorm);
        (dbStocks || []).forEach((s: any) => {
          dbStockMap.set(`${String(s.branch_id).toLowerCase().trim()}:::${String(s.item_id).toLowerCase().trim()}`, s);
        });
      }

      const next = [...stocks];

      shipItems.forEach(item => {
        if (item.isNonStock) return;
        const qtyToMove = item.confirmedQty;
        const normItemId = String(item.itemId).toLowerCase().trim();

        // 1. 扣除總校庫存 (以資料庫最新庫存為基數)
        const toKey = `${toBranchNorm}:::${normItemId}`;
        const existingToDb = dbStockMap.get(toKey);
        const toLocalIdx = next.findIndex(s => String(s.branchId).toLowerCase().trim() === toBranchNorm && String(s.itemId).toLowerCase().trim() === normItemId);
        const baseToQty = existingToDb !== undefined ? Number(existingToDb.quantity) || 0 : (toLocalIdx !== -1 ? next[toLocalIdx].quantity : 0);
        const newToQty = baseToQty - qtyToMove;

        dbStockMap.set(toKey, { ...(existingToDb || {}), branch_id: toBranchNorm, item_id: normItemId, quantity: newToQty });
        if (toLocalIdx !== -1) {
          next[toLocalIdx] = { ...next[toLocalIdx], quantity: newToQty };
        } else {
          next.push({ branchId: toBranchNorm, itemId: normItemId, quantity: newToQty, minThreshold: 10, isThresholdEnabled: true });
        }
        stockUpdates.push({ branch_id: toBranchNorm, item_id: normItemId, quantity: newToQty });

        // 2. 增加分校庫存 (以資料庫最新庫存為基數)
        const fromKey = `${fromBranchNorm}:::${normItemId}`;
        const existingFromDb = dbStockMap.get(fromKey);
        const fromLocalIdx = next.findIndex(s => String(s.branchId).toLowerCase().trim() === fromBranchNorm && String(s.itemId).toLowerCase().trim() === normItemId);
        const baseFromQty = existingFromDb !== undefined ? Number(existingFromDb.quantity) || 0 : (fromLocalIdx !== -1 ? next[fromLocalIdx].quantity : 0);
        const newFromQty = baseFromQty + qtyToMove;

        dbStockMap.set(fromKey, { ...(existingFromDb || {}), branch_id: fromBranchNorm, item_id: normItemId, quantity: newFromQty });
        if (fromLocalIdx !== -1) {
          next[fromLocalIdx] = { ...next[fromLocalIdx], quantity: newFromQty };
        } else {
          next.push({ branchId: fromBranchNorm, itemId: normItemId, quantity: newFromQty, minThreshold: 10, isThresholdEnabled: true });
        }
        stockUpdates.push({ branch_id: fromBranchNorm, item_id: normItemId, quantity: newFromQty });

        // 3. 記錄流水帳
        recordMovement({
          branchId: app.toBranchId, itemId: item.itemId, type: 'Transfer Out', change: -qtyToMove,
          resultQty: newToQty,
          note: `補貨發貨至 ${fromBranchName} (#${app.id})`
        });
        recordMovement({
          branchId: app.fromBranchId, itemId: item.itemId, type: 'Transfer In', change: qtyToMove,
          resultQty: newFromQty,
          note: `收到總校補貨 (#${app.id})`
        });
      });

      // 同步至資料庫
      if (stockUpdates.length > 0) {
        supabase.from('stocks').upsert(stockUpdates, { onConflict: 'branch_id,item_id' }).then(({ error: stockError }) => {
          if (stockError) handleSupabaseError(stockError, notify);
        });
      }

      setStocks(next);
      
      // 處理剩餘項目
      if (remainingItems.length > 0) {
        const newId = `MAT-PART-${Date.now().toString().slice(-4)}`;
        const splitApp: ApplicationRequest = { 
          ...app, 
          id: newId, 
          status: 'Partially Confirmed', 
          items: remainingItems,
          createdAt: app.createdAt 
        };
        supabase.from('applications').insert([toDBApplication(splitApp)]).then(({ error: insertError }) => {
          if (insertError) handleSupabaseError(insertError, notify);
        });
        setApplications(prev => [splitApp, ...prev.map(a => a.id === app.id ? { 
          ...a, 
          status: 'Shipped', 
          shippedAt, 
          items: shipItems,
          ...(finalTrackingNumber !== undefined ? { trackingNumber: finalTrackingNumber, sfTrackingNo: finalTrackingNumber } : {})
        } : a)]);
      } else {
        setApplications(prev => prev.map(a => a.id === app.id ? { 
          ...a, 
          status: 'Shipped', 
          shippedAt, 
          items: shipItems,
          ...(finalTrackingNumber !== undefined ? { trackingNumber: finalTrackingNumber, sfTrackingNo: finalTrackingNumber } : {})
        } : a));
      }
      
      notify("發貨完成並已同步雲端庫存", "success");
      setConfirmQty(prev => { const next = { ...prev }; delete next[app.id]; return next; });
    }
  };

  const handleShip = async (appId: string) => {
    const app = applications.find(a => a.id === appId) || (partsApps || []).find(a => a.id === appId);
    if (!app) return;

    const isSF = app.deliveryMethod === '順豐到付';

    if (app.type === 'Part') {
      const doPartShip = async (trackingNo?: string) => {
        const shippedAt = getNowTimestamp();
        const updateData: any = { 
          status: 'Shipped', 
          shippedAt: shippedAt 
        };
        if (trackingNo !== undefined) {
          updateData.trackingNumber = trackingNo;
          updateData.tracking_number = trackingNo;
        }
        const { error } = await supabase.from('applications').update(toDBApplication(updateData)).eq('id', app.id);

        if (!handleSupabaseError(error, notify)) {
          if (setPartsApps) {
            setPartsApps(prev => prev.map(a => a.id === app.id ? { 
              ...a, 
              status: 'Shipped', 
              shippedAt,
              ...(trackingNo !== undefined ? { trackingNumber: trackingNo, sfTrackingNo: trackingNo } : {})
            } : a));
          }
          notify("零件與配件發貨成功", "success");
        }
      };

      if (isSF) {
        showModal({
          title: "📦 順豐到付發貨確認",
          message: `此零件訂單為「順豐到付」配送。\n收件人：${app.recipientName || app.deliveryContact || '未填寫'} (電話: ${app.recipientPhone || app.deliveryPhone || '未填寫'})\n\n請輸入順豐運單單號：`,
          fields: [
            {
              id: 'trackingNumber',
              label: '順豐單號 (SF Express Tracking No.)',
              type: 'text',
              placeholder: '例如：SF1234567890',
              defaultValue: app.trackingNumber || app.sfTrackingNo || '',
              required: false
            }
          ],
          confirmLabel: "確認發貨並記錄單號",
          onConfirm: async (vals: any) => {
            const inputTracking = (vals?.trackingNumber || '').trim();
            await doPartShip(inputTracking || undefined);
          }
        });
        return;
      }

      await doPartShip();
      return;
    }
    
    const currentConfirms = confirmQty[appId] || {};
    const shipItems: ApplicationItem[] = [];
    const remainingItems: ApplicationItem[] = [];
    
    app.items.forEach(item => {
      const sQty = currentConfirms[item.itemId] ?? item.confirmedQty;
      if (sQty > 0) {
        shipItems.push({ ...item, confirmedQty: sQty, requestedQty: sQty });
      }
      if (item.confirmedQty - sQty > 0) {
        remainingItems.push({ ...item, confirmedQty: item.confirmedQty - sQty, requestedQty: item.confirmedQty - sQty });
      }
    });

    if (shipItems.length === 0) {
      notify("請選擇至少一項物資的發貨數量", "error");
      return;
    }

    const itemsGoingNegative: string[] = [];
    shipItems.forEach(item => {
      if (item.isNonStock) return; 
      const currentStock = stocks.find(s => s.branchId === app.toBranchId && s.itemId === item.itemId)?.quantity || 0;
      if (currentStock < item.confirmedQty) {
        const itemName = items.find(i => i.id === item.itemId)?.name || item.itemId;
        itemsGoingNegative.push(`${itemName} (現有: ${currentStock}, 需扣除: ${item.confirmedQty})`);
      }
    });

    const proceedWithShip = (extraTracking?: string) => {
      if (itemsGoingNegative.length > 0) {
        showModal({
          title: "⚠️ 總校庫存不足警告",
          message: `以下項目發貨後，總校庫存將變為負數，是否仍要強制發貨？\n\n${itemsGoingNegative.join('\n')}`,
          confirmLabel: "確認並強制發貨",
          onConfirm: () => executeShip(app, shipItems, remainingItems, extraTracking)
        });
      } else {
        executeShip(app, shipItems, remainingItems, extraTracking);
      }
    };

    if (isSF) {
      showModal({
        title: "📦 順豐到付發貨確認",
        message: `此筆補貨申請為「順豐到付」配送。\n收件人：${app.recipientName || app.deliveryContact || '未填寫'} (電話: ${app.recipientPhone || app.deliveryPhone || '未填寫'})\n\n請輸入順豐運單單號，發貨後將自動同步至分校端供即時查詢：`,
        fields: [
          {
            id: 'trackingNumber',
            label: '順豐單號 (SF Express Tracking No.)',
            type: 'text',
            placeholder: '例如：SF1234567890 / 612345678901',
            defaultValue: app.trackingNumber || app.sfTrackingNo || '',
            required: false
          }
        ],
        confirmLabel: "確認發貨並記錄單號",
        onConfirm: async (vals: any) => {
          const inputTracking = (vals?.trackingNumber || '').trim();
          proceedWithShip(inputTracking || undefined);
        }
      });
      return;
    }

    proceedWithShip();
  };

  const handleRollbackStatus = (app: ApplicationRequest) => {
    if (!isMaster) return;

    if (app.type === 'Part') {
      const targetStatus: ApplicationRequest['status'] = app.status === 'Partially Confirmed' ? 'Pending Payment' : 'Pending';
      const msg = app.status === 'Partially Confirmed' ? "將狀態從「待發貨」回溯至「待付款」。" : "確定要將此零件申請單退回到「待處理」狀態嗎？單號紀錄將被清除。";
      
      showModal({
        title: "退回上一個階段",
        message: `您確定要將零件申請單 #${app.id} 執行回溯嗎？\n\n${msg}`,
        confirmLabel: "確認執行回溯",
        onConfirm: async () => {
          const { error } = await supabase.from('applications').update(toDBApplication({ status: targetStatus, referenceId: targetStatus === 'Pending' ? null : app.referenceId })).eq('id', app.id);
          if (!handleSupabaseError(error, notify)) {
            if (setPartsApps) {
              setPartsApps(prev => prev.map(a => a.id === app.id ? { ...a, status: targetStatus, referenceId: targetStatus === 'Pending' ? null : a.referenceId } : a));
            }
            notify("零件申請已成功回溯", "success");
          }
        }
      });
      return;
    }
    
    let prevStatus: ApplicationRequest['status'];
    let message = "";
    let requiresStockReversal = false;

    if (app.status === 'Pending Payment') {
      prevStatus = 'Pending';
      message = "將狀態從「待付款」回溯至「待核准」。";
    } else if (app.status === 'Partially Confirmed') {
      prevStatus = 'Pending Payment';
      message = "將狀態從「待發貨」回溯至「待付款」。";
    } else if (app.status === 'Shipped') {
      prevStatus = 'Partially Confirmed';
      message = "將狀態從「已發貨」回溯至「待發貨」。\n\n⚠️ 重要：此操作將會執行「庫存逆向沖銷」，扣除分校已收物資並歸還總校庫存。";
      requiresStockReversal = true;
    } else {
      return;
    }

    showModal({
      title: "退回上一個階段",
      message: `您確定要將申請單 #${app.id} 執行回溯嗎？\n\n${message}`,
      confirmLabel: "確認執行回溯",
      onConfirm: async () => {
        const dbUpdate: any = { status: prevStatus };
        if (prevStatus === 'Pending') {
          dbUpdate.referenceId = null; 
        }
        if (app.status === 'Shipped') {
          dbUpdate.shippedAt = null;
        }

        const { error } = await supabase.from('applications').update(toDBApplication(dbUpdate)).eq('id', app.id);
        
        if (!handleSupabaseError(error, notify)) {
          const localUpdate: any = { status: prevStatus };
          if (prevStatus === 'Pending') localUpdate.referenceId = null;
          if (app.status === 'Shipped') localUpdate.shippedAt = null;

          if (requiresStockReversal) {
            const stockUpdates: any[] = [];
            const fromBranchNorm = String(app.fromBranchId).toLowerCase().trim();
            const toBranchNorm = String(app.toBranchId).toLowerCase().trim();
            const itemIdsNorm = app.items.filter(i => !i.isNonStock).map(i => String(i.itemId).toLowerCase().trim());

            // 核心修復：退回發貨前查詢 Supabase 最新庫存，杜絕 React state 閉包過期導致並行操作覆蓋
            let dbStockMap = new Map<string, any>();
            if (itemIdsNorm.length > 0) {
              const { data: dbStocks } = await supabase
                .from('stocks')
                .select('*')
                .in('branch_id', [fromBranchNorm, toBranchNorm])
                .in('item_id', itemIdsNorm);
              (dbStocks || []).forEach((s: any) => {
                dbStockMap.set(`${String(s.branch_id).toLowerCase().trim()}:::${String(s.item_id).toLowerCase().trim()}`, s);
              });
            }

            const next = [...stocks];
            
            app.items.forEach(item => {
              if (item.isNonStock) return;
              const qty = item.confirmedQty || 0;
              const normItemId = String(item.itemId).toLowerCase().trim();

              // 總校回補 (以資料庫最新庫存為基數)
              const toKey = `${toBranchNorm}:::${normItemId}`;
              const existingToDb = dbStockMap.get(toKey);
              const toLocalIdx = next.findIndex(s => String(s.branchId).toLowerCase().trim() === toBranchNorm && String(s.itemId).toLowerCase().trim() === normItemId);
              const baseToQty = existingToDb !== undefined ? Number(existingToDb.quantity) || 0 : (toLocalIdx !== -1 ? next[toLocalIdx].quantity : 0);
              const newToQty = baseToQty + qty;

              dbStockMap.set(toKey, { ...(existingToDb || {}), branch_id: toBranchNorm, item_id: normItemId, quantity: newToQty });
              if (toLocalIdx !== -1) {
                next[toLocalIdx] = { ...next[toLocalIdx], quantity: newToQty };
              } else {
                next.push({ branchId: toBranchNorm, itemId: normItemId, quantity: newToQty, minThreshold: 10, isThresholdEnabled: true });
              }
              stockUpdates.push({ branch_id: toBranchNorm, item_id: normItemId, quantity: newToQty });

              // 分校扣除 (以資料庫最新庫存為基數)
              const fromKey = `${fromBranchNorm}:::${normItemId}`;
              const existingFromDb = dbStockMap.get(fromKey);
              const fromLocalIdx = next.findIndex(s => String(s.branchId).toLowerCase().trim() === fromBranchNorm && String(s.itemId).toLowerCase().trim() === normItemId);
              const baseFromQty = existingFromDb !== undefined ? Number(existingFromDb.quantity) || 0 : (fromLocalIdx !== -1 ? next[fromLocalIdx].quantity : 0);
              const newFromQty = baseFromQty - qty;

              dbStockMap.set(fromKey, { ...(existingFromDb || {}), branch_id: fromBranchNorm, item_id: normItemId, quantity: newFromQty });
              if (fromLocalIdx !== -1) {
                next[fromLocalIdx] = { ...next[fromLocalIdx], quantity: newFromQty };
              } else {
                next.push({ branchId: fromBranchNorm, itemId: normItemId, quantity: newFromQty, minThreshold: 10, isThresholdEnabled: true });
              }
              stockUpdates.push({ branch_id: fromBranchNorm, item_id: normItemId, quantity: newFromQty });

              recordMovement({
                branchId: app.toBranchId, itemId: item.itemId, type: 'Recovery', change: qty,
                resultQty: newToQty,
                note: `[退回發貨] 沖銷總校庫存回庫 (#${app.id})`
              });
              recordMovement({
                branchId: app.fromBranchId, itemId: item.itemId, type: 'Transfer Out', change: -qty,
                resultQty: newFromQty,
                note: `[退回發貨] 扣除分校庫存沖銷 (#${app.id})`
              });
            });

            // 同步至資料庫
            if (stockUpdates.length > 0) {
              supabase.from('stocks').upsert(stockUpdates, { onConflict: 'branch_id,item_id' }).then(({ error: stockError }) => {
                if (stockError) handleSupabaseError(stockError, notify);
              });
            }

            setStocks(next);
          }
          
          setApplications(prev => prev.map(a => a.id === app.id ? { ...a, ...localUpdate } : a));
          notify(`申請單 #${app.id} 已回溯完成`, "info");
        }
      }
    });
  };
  const handleEditDeliveryInfoForApps = (apps: ApplicationRequest[]) => {
    if ((!isMaster && !isMain) || apps.length === 0) return;
    
    const firstApp = apps[0];
    const branchName = branches.find(b => b.id === firstApp.fromBranchId)?.name || "該分校";

    showModal({
      title: "📦 設定發貨與物流資訊",
      message: `請輸入發送至「${branchName}」的物流詳情與發貨進度 (${apps.length} 個批次)，分校將能即時查看。`,
      fields: [
        { 
          id: 'deliveryMethod', 
          label: '物流配送方式', 
          type: 'select', 
          options: [
            { value: 'GOGOVAN', label: '🚚 GOGOVAN' },
            { value: '順豐到付', label: '📦 順豐到付' }
          ], 
          defaultValue: firstApp.deliveryMethod || 'GOGOVAN' 
        },
        { 
          id: 'trackingNumber', 
          label: '順豐單號 (若為順豐到付)', 
          type: 'text', 
          placeholder: '例如：SF1234567890', 
          defaultValue: firstApp.trackingNumber || firstApp.sfTrackingNo || '', 
          required: false 
        },
        { 
          id: 'deliveryDate', 
          label: '預計發貨日期', 
          type: 'date', 
          defaultValue: firstApp.deliveryDate || new Date().toISOString().split('T')[0],
          required: false 
        },
        { 
          id: 'deliveryTime', 
          label: '預計發貨時間', 
          type: 'time', 
          defaultValue: firstApp.deliveryTime || '14:00',
          required: false 
        },
        { 
          id: 'deliveryContact', 
          label: '收件人 / 聯絡人姓名', 
          type: 'text', 
          placeholder: '例如：陳校長 / 司機陳先生', 
          defaultValue: firstApp.recipientName || firstApp.deliveryContact || '',
          required: false 
        },
        { 
          id: 'deliveryPhone', 
          label: '收件人 / 聯絡電話', 
          type: 'text', 
          placeholder: '例如：98765432', 
          defaultValue: firstApp.recipientPhone || firstApp.deliveryPhone || '',
          required: false 
        }
      ],
      confirmLabel: "保存發貨資訊",
      onConfirm: async (vals: any) => {
        const updateData: any = {
          delivery_method: vals.deliveryMethod,
          tracking_number: vals.trackingNumber?.trim() || null,
          delivery_date: vals.deliveryDate || null,
          delivery_time: vals.deliveryTime || null,
          delivery_contact: vals.deliveryContact?.trim() || null,
          delivery_phone: vals.deliveryPhone?.trim() || null,
          recipient_name: vals.deliveryContact?.trim() || null,
          recipient_phone: vals.deliveryPhone?.trim() || null
        };

        const appIds = apps.map(a => a.id);
        const { error } = await supabase.from('applications').update(toDBApplication(updateData)).in('id', appIds);
        
        if (!handleSupabaseError(error, notify)) {
          const mappedUpdate = {
            deliveryMethod: vals.deliveryMethod,
            trackingNumber: vals.trackingNumber?.trim() || undefined,
            sfTrackingNo: vals.trackingNumber?.trim() || undefined,
            deliveryDate: vals.deliveryDate || undefined,
            deliveryTime: vals.deliveryTime || undefined,
            deliveryContact: vals.deliveryContact?.trim() || undefined,
            deliveryPhone: vals.deliveryPhone?.trim() || undefined,
            recipientName: vals.deliveryContact?.trim() || undefined,
            recipientPhone: vals.deliveryPhone?.trim() || undefined
          };
          setApplications(prev => prev.map(a => appIds.includes(a.id) ? { ...a, ...mappedUpdate } : a));
          if (setPartsApps) {
            setPartsApps(prev => prev.map(a => appIds.includes(a.id) ? { ...a, ...mappedUpdate } : a));
          }
          notify(`已更新 ${apps.length} 個批次的發貨與物流資訊`, "success");
          return true;
        }
        return false;
      }
    });
  };

  const getStatusLabel = (status: string) => {
    switch (status) {
      case 'Pending': return '待核准';
      case 'Pending Payment': return '待付款';
      case 'Partially Confirmed': return '待發貨';
      case 'Shipped': return '已發貨';
      case 'Confirmed': return '已接收';
      case 'Completed': return '已結案';
      default: return status;
    }
  };

  const generatePacklistPDF = async () => {
    if (selectedAppIds.length === 0) return;
    
    const selectedApps = [...applications, ...(partsApps || [])].filter(a => selectedAppIds.includes(a.id));
    if (selectedApps.length === 0) return;

    // Group by branch
    const branchIds = Array.from(new Set(selectedApps.map(a => a.fromBranchId)));
    
    notify("正在準備 PDF...", "info");

    for (const branchId of branchIds) {
      const branchApps = selectedApps.filter(a => a.fromBranchId === branchId);
      const branchName = branches.find(b => b.id === branchId)?.name || branchId;
      const refIds = Array.from(new Set(branchApps.map(a => a.referenceId).filter(Boolean))).join(', ') || branchApps.map(a => a.id).join(', ');
      
        const deliveryApp = branchApps.find(a => a.deliveryDate || a.deliveryMethod || a.trackingNumber) || branchApps[0];
        const hasDeliveryDetails = Boolean(deliveryApp.deliveryDate || deliveryApp.deliveryMethod || deliveryApp.trackingNumber || deliveryApp.recipientName || deliveryApp.deliveryContact);
        const deliveryInfoHtml = hasDeliveryDetails ? `
          <div style="margin-top: 20px; padding-top: 15px; border-top: 1px dashed #cbd5e1;">
            <p style="margin: 0 0 5px 0; color: #64748b; font-size: 10px; font-weight: 900; text-transform: uppercase;">預計發貨與物流資訊 / Delivery & Logistics</p>
            <div style="display: flex; gap: 20px; flex-wrap: wrap;">
              ${deliveryApp.deliveryMethod ? `<p style="margin: 0; font-size: 13px; color: #1e293b;"><b>物流方式:</b> ${deliveryApp.deliveryMethod}</p>` : ''}
              ${deliveryApp.trackingNumber ? `<p style="margin: 0; font-size: 13px; color: #1e293b;"><b>順豐單號:</b> ${deliveryApp.trackingNumber}</p>` : ''}
              ${deliveryApp.deliveryDate ? `<p style="margin: 0; font-size: 13px; color: #1e293b;"><b>發貨日期:</b> ${formatDisplayDate(deliveryApp.deliveryDate)} ${deliveryApp.deliveryTime || ''}</p>` : ''}
              ${deliveryApp.recipientName || deliveryApp.deliveryContact ? `<p style="margin: 0; font-size: 13px; color: #1e293b;"><b>收件人:</b> ${deliveryApp.recipientName || deliveryApp.deliveryContact}</p>` : ''}
              ${deliveryApp.recipientPhone || deliveryApp.deliveryPhone ? `<p style="margin: 0; font-size: 13px; color: #1e293b;"><b>收件電話:</b> ${deliveryApp.recipientPhone || deliveryApp.deliveryPhone}</p>` : ''}
            </div>
          </div>
        ` : '';
      
      const aggregatedItemsList: { name: string, qty: number }[] = [];
      const aggregatedItemsMap: Record<string, { name: string, qty: number }> = {};
      
      branchApps.forEach(app => {
        app.items.forEach(item => {
          const cQty = confirmQty[app.id]?.[item.itemId] ?? item.confirmedQty;
          if (cQty <= 0) return;
          
          const itemObj = items.find(i => i.id === item.itemId);
          const isPart = app.type === 'Part' || itemObj?.category === 'Part';
          const rawName = item.isNonStock ? item.customName : (itemObj?.name || item.itemId);
          const itemName = (isPart && itemObj?.series) ? `${itemObj.series}: ${rawName}` : rawName;
          
          if (aggregatedItemsMap[item.itemId]) {
            aggregatedItemsMap[item.itemId].qty += cQty;
          } else {
            aggregatedItemsMap[item.itemId] = { name: itemName || 'Unknown', qty: cQty };
          }
        });
      });
      
      Object.values(aggregatedItemsMap).forEach(item => aggregatedItemsList.push(item));

      const itemsPerPage = 8;
      const totalPages = Math.ceil(aggregatedItemsList.length / itemsPerPage) || 1;
      const pdf = new jsPDF('p', 'mm', 'a4');

      for (let pageNum = 0; pageNum < totalPages; pageNum++) {
        if (pageNum > 0) pdf.addPage();
        
        const startIdx = pageNum * itemsPerPage;
        const pageItems = aggregatedItemsList.slice(startIdx, startIdx + itemsPerPage);
        
        const container = document.createElement('div');
        container.style.width = '850px';
        container.style.height = '1200px'; // Fixed height to match A4 aspect ratio better
        container.style.padding = '50px';
        container.style.background = 'white';
        container.style.position = 'absolute';
        container.style.left = '-9999px';
        container.style.top = '0';
        container.style.display = 'flex';
        container.style.flexDirection = 'column';
        container.style.fontFamily = '"PingFang TC", "Heiti TC", "Microsoft JhengHei", sans-serif';

        const itemsHtml = pageItems.map((item, index) => `
          <tr style="border-bottom: 1px solid #e2e8f0; color: #1e293b;">
            <td style="padding: 14px 12px; text-align: center; border: 1px solid #e2e8f0;">${startIdx + index + 1}</td>
            <td style="padding: 14px 12px; border: 1px solid #e2e8f0; font-size: 15px;">${item.name}</td>
            <td style="padding: 14px 12px; text-align: center; font-weight: bold; border: 1px solid #e2e8f0; font-size: 16px;">${item.qty}</td>
            <td style="padding: 14px 12px; text-align: center; border: 1px solid #e2e8f0;">
              <div style="width: 20px; height: 20px; border: 2px solid #cbd5e1; margin: 0 auto;"></div>
            </td>
            <td style="padding: 14px 12px; border: 1px solid #e2e8f0;"></td>
          </tr>
        `).join('');

        const isLastPage = pageNum === totalPages - 1;

        container.innerHTML = `
          <div style="flex: 1; display: flex; flex-direction: column; border: 1px solid #e2e8f0; border-radius: 12px; padding: 30px; position: relative;">
            <!-- Header -->
            <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 30px; border-bottom: 3px solid #01abd5; padding-bottom: 20px;">
              <div>
                <h1 style="color: #01abd5; margin: 0; font-size: 36px; font-weight: 900;">ICanCode</h1>
                <p style="margin: 5px 0 0 0; color: #64748b; font-size: 14px; font-weight: bold; letter-spacing: 2px;">EDUCATION PORTAL</p>
              </div>
              <div style="text-align: right;">
                <h2 style="margin: 0; font-size: 26px; font-weight: 900; color: #1e293b;">PACKLIST / 發貨單</h2>
                <p style="margin: 5px 0 0 0; color: #94a3b8; font-size: 16px; font-weight: bold;">${formatDisplayDate(new Date())}</p>
                <p style="margin: 2px 0 0 0; color: #94a3b8; font-size: 13px;">Page ${pageNum + 1} of ${totalPages}</p>
              </div>
            </div>

            <!-- Info Box -->
            <div style="display: flex; justify-content: space-between; margin-bottom: 30px; background: #f8fafc; padding: 25px; border-radius: 16px; border: 1px solid #e2e8f0;">
              <div style="max-width: 65%;">
                <p style="margin: 0 0 8px 0; color: #64748b; font-size: 11px; font-weight: 900; text-transform: uppercase; letter-spacing: 1px;">收貨分校 / Recipient Branch</p>
                <p style="margin: 0; font-size: 20px; font-weight: 900; color: #0f172a;">${branchName}</p>
                <p style="margin: 20px 0 8px 0; color: #64748b; font-size: 11px; font-weight: 900; text-transform: uppercase; letter-spacing: 1px;">參考單號 / Ref IDs</p>
                <p style="margin: 0; font-size: 13px; color: #475569; line-height: 1.5; word-break: break-all;">${refIds}</p>
                ${deliveryInfoHtml}
              </div>
              <div style="text-align: right;">
                <p style="margin: 0 0 8px 0; color: #64748b; font-size: 11px; font-weight: 900; text-transform: uppercase; letter-spacing: 1px;">單號 / Reference</p>
                <p style="margin: 0; font-size: 16px; font-weight: bold; color: #0f172a;">#PL-${new Date().getTime().toString().slice(-6)}</p>
              </div>
            </div>

            <!-- Table -->
            <div style="flex: 1;">
              <table style="width: 100%; border-collapse: collapse; border: 1px solid #e2e8f0;">
                <thead>
                  <tr style="background: #01abd5; color: white;">
                    <th style="padding: 14px; text-align: center; border: 1px solid #01abd5; width: 50px;">#</th>
                    <th style="padding: 14px; text-align: left; border: 1px solid #01abd5;">項目名稱 / Item Name</th>
                    <th style="padding: 14px; text-align: center; border: 1px solid #01abd5; width: 80px;">數量 / Qty</th>
                    <th style="padding: 14px; text-align: center; border: 1px solid #01abd5; width: 100px;">已裝箱 / Packed</th>
                    <th style="padding: 14px; text-align: left; border: 1px solid #01abd5; width: 150px;">備註 / Remarks</th>
                  </tr>
                </thead>
                <tbody>
                  ${itemsHtml}
                </tbody>
              </table>
            </div>

            <!-- Footer / Signatures -->
            <div style="margin-top: auto; padding-top: 20px;">
              ${isLastPage ? `
              <div style="display: flex; justify-content: space-between; margin-bottom: 30px;">
                <div style="width: 280px;">
                  <div style="border-bottom: 2px solid #1e293b; height: 60px;"></div>
                  <p style="margin: 12px 0 0 0; color: #1e293b; font-size: 13px; font-weight: 900; text-align: center;">總校簽署 / HQ Signature</p>
                </div>
                <div style="width: 280px;">
                  <div style="border-bottom: 2px solid #1e293b; height: 60px;"></div>
                  <p style="margin: 12px 0 0 0; color: #1e293b; font-size: 13px; font-weight: 900; text-align: center;">分校簽收 / Branch Signature</p>
                </div>
              </div>
              ` : `
              <div style="text-align: center; padding: 15px; color: #94a3b8; font-style: italic; font-size: 14px;">
                (續下頁 / Continued on next page)
              </div>
              `}

              <div style="text-align: center; border-top: 2px solid #f1f5f9; padding-top: 15px; padding-bottom: 5px;">
                <p style="margin: 0; color: #94a3b8; font-size: 12px; font-weight: bold;">© 2026 ICanCode Limited. All rights reserved.</p>
              </div>
            </div>
          </div>
        `;

        document.body.appendChild(container);
        
        try {
          const canvas = await html2canvas(container, {
            scale: 2,
            useCORS: true,
            logging: false,
            backgroundColor: '#ffffff',
            width: 850,
            height: 1200
          });
          
          const imgData = canvas.toDataURL('image/png');
          const pdfWidth = pdf.internal.pageSize.getWidth();
          const pdfHeight = pdf.internal.pageSize.getHeight();
          
          // Calculate dimensions to fit A4 perfectly with margins
          const margin = 10;
          const targetWidth = pdfWidth - (margin * 2);
          const targetHeight = (canvas.height * targetWidth) / canvas.width;
          
          // If height still exceeds page, scale down
          let finalWidth = targetWidth;
          let finalHeight = targetHeight;
          if (finalHeight > (pdfHeight - margin * 2)) {
            finalHeight = pdfHeight - margin * 2;
            finalWidth = (canvas.width * finalHeight) / canvas.height;
          }

          const xPos = (pdfWidth - finalWidth) / 2;
          const yPos = (pdfHeight - finalHeight) / 2;
          
          pdf.addImage(imgData, 'PNG', xPos, yPos, finalWidth, finalHeight);
        } catch (error) {
          console.error("PDF Page Generation Error:", error);
        } finally {
          document.body.removeChild(container);
        }
      }
      
      pdf.save(`Packlist_${branchName}_${new Date().getTime()}.pdf`);
    }

    notify("Packlist PDF 已生成", "success");
    setSelectedAppIds([]);
  };

  const handleProjectedStock = () => {
    if (selectedAppIds.length === 0) return;
    setShowProjectedAnalysis(true);
  };

  const toggleAppSelection = (appId: string) => {
    setSelectedAppIds(prev => 
      prev.includes(appId) ? prev.filter(id => id !== appId) : [...prev, appId]
    );
  };

  const handleExportCSV = () => {
    if (displayApps.length === 0) return;
    const headers = ["申請日期", "單號", "分校", "項目名稱", "類型", "申請數量", "核准數量", "狀態", "參考單號", "物流方式", "收件人", "收件電話", "順豐單號"];
    const rows = displayApps.flatMap(app => {
      const branchName = branches.find(b => b.id === app.fromBranchId)?.name || "未知";
      const recName = app.recipientName || app.deliveryContact || "";
      const recPhone = app.recipientPhone || app.deliveryPhone || "";
      const trackNo = app.trackingNumber || app.sfTrackingNo || "";
      const method = app.deliveryMethod || "";
      return app.items.map(item => {
        const itemObj = items.find(i => i.id === item.itemId);
        const isPart = app.type === 'Part' || itemObj?.category === 'Part';
        const rawName = item.isNonStock ? item.customName : (itemObj?.name || "未知");
        const itemName = (isPart && itemObj?.series) ? `${itemObj.series}: ${rawName}` : rawName;
        return [
          formatDateDMY(app.createdAt), app.id, branchName, itemName, 
          item.isNonStock ? "非庫存" : (isPart ? "零件" : "標準教材"),
          item.requestedQty, item.confirmedQty || 0, getStatusLabel(app.status), app.referenceId || "",
          method, recName, recPhone, trackNo
        ].map(val => `"${val}"`).join(",");
      });
    });
    const blob = new Blob(["\uFEFF" + [headers.join(","), ...rows].join("\n")], { type: 'text/csv;charset=utf-8;' });
    const link = document.createElement("a");
    link.href = URL.createObjectURL(blob);
    link.download = `ICanCode_Replenishment_${new Date().getTime()}.csv`;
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

  const filteredPartsApps = useMemo(() => {
    if (!partsApps) return [];
    return partsApps
      .filter(a => {
        if (a.type !== 'Part') return false;
        if (isMain) {
          if (selectedBranchFilter !== 'All') return a.fromBranchId === selectedBranchFilter;
          return true;
        }
        return a.fromBranchId === branch.id;
      })
      .sort((a, b) => parseDateString(b.createdAt).getTime() - parseDateString(a.createdAt).getTime());
  }, [partsApps, isMain, branch.id, selectedBranchFilter]);

  const displayApps = useMemo(() => {
    if (activeHistoryStatus === 'pending_shipment') {
      const matPending = filteredApps.filter(app => app.status === 'Partially Confirmed');
      const partPending = filteredPartsApps.filter(app => app.status === 'Partially Confirmed');
      return [...matPending, ...partPending].sort((a, b) => parseDateString(b.createdAt).getTime() - parseDateString(a.createdAt).getTime());
    }
    return filteredApps.filter(app => {
      if (activeHistoryStatus === 'ongoing') return ['Pending', 'Pending Payment'].includes(app.status);
      if (activeHistoryStatus === 'completed') return ['Shipped', 'Confirmed', 'Completed'].includes(app.status);
      return false;
    });
  }, [filteredApps, filteredPartsApps, activeHistoryStatus]);

  // 待確認收款的補貨申請
  const pendingPaymentApps = useMemo(() => {
    return filteredApps.filter(app => app.status === 'Pending Payment');
  }, [filteredApps]);

  // Master / Main 一鍵確認所有待付款補貨申請已收款
  const handleBatchMarkAsPaid = () => {
    if (pendingPaymentApps.length === 0) {
      notify("目前沒有待確認收款的申請單", "info");
      return;
    }

    const count = pendingPaymentApps.length;
    const branchScopeDesc = selectedBranchFilter !== 'All' 
      ? `【${branches.find(b => b.id === selectedBranchFilter)?.name || ''}】` 
      : '全部分校';

    showModal({
      title: "一鍵確認已收款",
      message: `確定要一鍵將${branchScopeDesc}共 ${count} 筆「待付款」補貨申請單確認已完成收款嗎？\n\n• 確認收款後，狀態將全數轉為「待發貨」\n• 可立即前往「待發貨」分頁進行發貨程序`,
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
            notify(`🎉 已成功一鍵確認全部 ${count} 筆申請單已收款，狀態已轉為「待發貨」！`, "success");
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

  const getStatusStyle = (status: string) => {
    switch (status) {
      case 'Pending': return 'bg-brand-blue/10 text-brand-blue';
      case 'Pending Payment': return 'bg-brand-pink/10 text-brand-pink';
      case 'Partially Confirmed': return 'bg-brand-yellow/10 text-brand-yellow';
      case 'Shipped': return 'bg-brand-teal/10 text-brand-teal';
      default: return 'bg-gray-100 text-gray-400';
    }
  };

  return (
    <div className="space-y-6 animate-in fade-in duration-700 relative">
      {/* 核心物資現量分佈圖 - 現在對所有角色可見 (包含總校) */}
      <div className="bg-white dark:bg-dark-card rounded-[2.5rem] border-2 dark:border-dark-border shadow-xl overflow-hidden transition-all duration-500">
        <button onClick={() => setShowInventoryPreview(!showInventoryPreview)} className="w-full px-8 py-5 flex items-center justify-between hover:bg-gray-50 dark:hover:bg-dark-bg/30 transition-colors">
          <div className="flex items-center space-x-3">
            <div className="p-2 bg-brand-blue/10 text-brand-blue rounded-xl shadow-inner">
              <BarChartBig className="w-5 h-5" />
            </div>
            <span className="font-black text-sm text-gray-900 dark:text-gray-100 uppercase tracking-widest">
              {branch.name} 核心物資現量分佈
            </span>
          </div>
          <div className="flex items-center space-x-2 text-gray-400">
            <span className="text-[10px] font-black uppercase">{showInventoryPreview ? '隱藏分析' : '顯示分析'}</span>
            {showInventoryPreview ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
          </div>
        </button>
        {showInventoryPreview && (
          <div className="px-8 pb-8 pt-2 animate-in slide-in-from-top-2 duration-500">
            <div className="h-[240px] w-full">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={chartData} barSize={32} margin={{ top: 10, right: 10, left: -20, bottom: 45 }}>
                  <CartesianGrid strokeDasharray="3 3" vertical={false} stroke={isDark ? "#334155" : "#f1f5f9"} />
                  <XAxis dataKey="displayKey" axisLine={false} tickLine={false} tick={<CustomAxisTick />} interval={0} />
                  <YAxis axisLine={false} tickLine={false} tick={{fontSize: 10, fontWeight: 900, fill: '#94a3b8'}} />
                  <Tooltip cursor={{fill: isDark ? 'rgba(255,255,255,0.05)' : 'rgba(0,0,0,0.02)'}} contentStyle={{ backgroundColor: isDark ? '#1e293b' : '#fff', borderRadius: '12px', border: isDark ? '2px solid #334155' : '2px solid #f1f5f9', fontWeight: 900, fontSize: '11px' }} labelStyle={{ display: 'none' }} />
                  <Bar dataKey="qty" radius={[8, 8, 0, 0]}>{chartData.map((entry, index) => <Cell key={`cell-${index}`} fill={entry.isSpacer ? 'transparent' : entry.fill} fillOpacity={0.9} />)}</Bar>
                </BarChart>
              </ResponsiveContainer>
            </div>
            <p className="text-[9px] text-center text-gray-400 font-bold uppercase tracking-widest mt-6">提示：僅顯示核心硬體與套件，不包含 Workbook、帳號、考試及非監管項目</p>
          </div>
        )}
      </div>

      {/* 補貨申請表單 - 僅限分校顯示 */}
      {!isMain && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-8">
          <div className="bg-white dark:bg-dark-card p-8 rounded-[2.5rem] border-2 dark:border-dark-border shadow-xl space-y-5 transition-all">
            <div className="flex items-center space-x-4 mb-2"><div className="p-3 bg-brand-blue/10 rounded-2xl text-brand-blue shadow-inner"><Box className="w-6 h-6" /></div><div><h2 className="text-lg font-black text-gray-900 dark:text-gray-100 leading-none">補貨申請</h2><p className="text-[10px] text-gray-500 dark:text-gray-400 font-black uppercase tracking-widest mt-1.5">向總校提交教材需求</p></div></div>
            <div className="space-y-6">
              <div className="p-5 bg-gray-50 dark:bg-dark-bg/50 rounded-2xl border-2 dark:border-dark-border space-y-4">
                <p className="text-[10px] font-black uppercase text-gray-400 tracking-widest flex items-center"><Layers className="w-3 h-3 mr-2 text-brand-blue" />標準教材選擇</p>
                <CustomSelect placeholder="選擇物資項目..." options={appItems.map(i => { const s = stocks.find(st => st.branchId === branch.id && st.itemId === i.id); const qty = s ? s.quantity : 0; return { value: i.id, label: `${i.name} (現存: ${qty})` }; })} value={selectedItem} onChange={setSelectedItem} />
                <div className="flex items-center gap-3"><input type="number" className="flex-1 px-4 py-3 bg-white dark:bg-dark-bg border-2 border-gray-100 dark:border-dark-border rounded-xl font-black text-sm outline-none focus:border-brand-blue" value={qty} onFocus={(e) => e.target.select()} onChange={(e) => setQty(parseInt(e.target.value) || 0)} /><button onClick={() => addToRequestBasket(false)} className="px-6 py-3 bg-gray-900 dark:bg-gray-100 dark:text-gray-900 text-white rounded-xl font-black text-xs hover:bg-brand-blue hover:text-white transition-all shadow-md active:scale-95">加入清單</button></div>
              </div>
              <div className="p-5 bg-brand-teal/5 rounded-2xl border-2 border-brand-teal/20 space-y-4">
                <p className="text-[10px] font-black uppercase text-brand-teal tracking-widest flex items-center"><FileText className="w-3 h-3 mr-2" />非監管項目 (由總校維護)</p>
                <CustomSelect placeholder="選擇非庫存項目..." options={nonStockTemplateItems.map(i => ({ value: i.id, label: i.name }))} value={selectedNonStockItem} onChange={setSelectedNonStockItem} />
                <div className="flex items-center gap-3"><input type="number" className="flex-1 px-4 py-3 bg-white dark:bg-dark-bg border-2 border-brand-teal/10 rounded-xl font-black text-sm outline-none focus:border-brand-teal" value={nonStockQty} onFocus={(e) => e.target.select()} onChange={(e) => setNonStockQty(parseInt(e.target.value) || 0)} /><button onClick={() => addToRequestBasket(true)} className="px-6 py-3 bg-brand-teal text-white rounded-xl font-black text-xs shadow-md transition-all">追加項目</button></div>
              </div>
            </div>
          </div>
          <div className="bg-gray-50/50 dark:bg-dark-bg/20 p-8 rounded-[3rem] border-2 border-dashed border-gray-200 dark:border-dark-border flex flex-col min-h-[350px] shadow-inner">
            <h3 className="text-xs font-black text-gray-900 dark:text-gray-100 mb-6 flex items-center space-x-2.5 uppercase tracking-widest"><PackageCheck className="w-4 h-4 text-brand-teal" /><span>待提交 ({requestBasket.length})</span></h3>
            <div className="flex-1 space-y-2 mb-10 overflow-y-auto max-h-[300px] pr-1 custom-scrollbar">
              {requestBasket.map((bi, idx) => (
                <div key={idx} className={`p-4 rounded-xl border-2 flex items-center justify-between shadow-sm animate-in slide-in-from-right duration-300 transition-all ${bi.isNonStock ? 'bg-brand-teal/5 border-brand-teal/20' : 'bg-white dark:bg-dark-card border-gray-100 dark:border-dark-border'}`}>
                  <div><span className="text-xs font-black text-gray-700 dark:text-gray-300">{bi.name} x{bi.qty}</span>{bi.isNonStock && <p className="text-[8px] font-black text-brand-teal uppercase tracking-tighter mt-0.5">非庫存</p>}</div>
                  <div className="flex items-center space-x-2">
                    <button onClick={() => removeFromRequestBasket(idx)} className="text-gray-300 hover:text-red-500 transition-all p-1"><Trash2 className="w-4 h-4" /></button>
                  </div>
                </div>
              ))}
              {requestBasket.length === 0 && <div className="h-full flex flex-col items-center justify-center text-gray-300 dark:text-gray-700 opacity-20"><ShoppingCart className="w-12 h-12 mb-2" /><p className="font-black italic text-sm">清單目前為空</p></div>}
            </div>

            {/* 物流配送方式選擇 */}
            <div className="mb-4 pt-3 border-t-2 border-dashed border-gray-200 dark:border-dark-border space-y-3 shrink-0">
              <div className="flex items-center justify-between">
                <label className="text-[11px] font-black uppercase text-gray-500 dark:text-gray-400 tracking-wider flex items-center gap-1.5">
                  <Truck className="w-3.5 h-3.5 text-brand-blue" />
                  <span>配送物流方式</span>
                </label>
                <span className="text-[10px] text-gray-400 font-bold">由分校指定</span>
              </div>

              <div className="grid grid-cols-2 gap-2.5">
                <button
                  type="button"
                  onClick={() => setDeliveryMethod('GOGOVAN')}
                  className={`p-2.5 rounded-2xl border-2 flex items-center justify-center gap-2 font-black text-xs transition-all active:scale-95 ${
                    deliveryMethod === 'GOGOVAN'
                      ? 'bg-brand-blue/10 border-brand-blue text-brand-blue shadow-sm ring-1 ring-brand-blue'
                      : 'bg-white dark:bg-dark-card border-gray-200 dark:border-dark-border text-gray-500 hover:border-gray-300'
                  }`}
                >
                  <Truck className="w-4 h-4" />
                  <span>GOGOVAN</span>
                </button>
                <button
                  type="button"
                  onClick={() => setDeliveryMethod('順豐到付')}
                  className={`p-2.5 rounded-2xl border-2 flex items-center justify-center gap-2 font-black text-xs transition-all active:scale-95 ${
                    deliveryMethod === '順豐到付'
                      ? 'bg-amber-500/10 border-amber-500 text-amber-600 dark:text-amber-400 shadow-sm ring-1 ring-amber-500'
                      : 'bg-white dark:bg-dark-card border-gray-200 dark:border-dark-border text-gray-500 hover:border-gray-300'
                  }`}
                >
                  <Package className="w-4 h-4" />
                  <span>順豐到付</span>
                </button>
              </div>

              {deliveryMethod === '順豐到付' && (
                <div className="p-3.5 bg-amber-500/5 rounded-2xl border-2 border-amber-500/20 space-y-2.5 animate-in fade-in slide-in-from-top-2 duration-200">
                  <div className="flex items-center gap-1.5 text-amber-700 dark:text-amber-400 text-[10px] font-black uppercase tracking-wider">
                    <Sparkles className="w-3.5 h-3.5 text-amber-500 shrink-0" />
                    <span>順豐到付收件資料（必填）</span>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    <div>
                      <label className="text-[9px] font-black text-gray-500 dark:text-gray-400 block mb-0.5">
                        收件人姓名 <span className="text-red-500">*</span>
                      </label>
                      <div className="relative">
                        <UserIcon className="w-3 h-3 text-gray-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                        <input
                          type="text"
                          placeholder="例如：陳校長 / 櫃檯"
                          value={recipientName}
                          onChange={(e) => setRecipientName(e.target.value)}
                          className="w-full pl-7 pr-2.5 py-1.5 bg-white dark:bg-dark-bg border-2 border-amber-500/30 rounded-xl text-xs font-bold text-gray-800 dark:text-gray-200 outline-none focus:border-amber-500 transition-all"
                        />
                      </div>
                    </div>
                    <div>
                      <label className="text-[9px] font-black text-gray-500 dark:text-gray-400 block mb-0.5">
                        收件人電話 <span className="text-red-500">*</span>
                      </label>
                      <div className="relative">
                        <Phone className="w-3 h-3 text-gray-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                        <input
                          type="tel"
                          placeholder="例如：91234567"
                          value={recipientPhone}
                          onChange={(e) => setRecipientPhone(e.target.value)}
                          className="w-full pl-7 pr-2.5 py-1.5 bg-white dark:bg-dark-bg border-2 border-amber-500/30 rounded-xl text-xs font-bold text-gray-800 dark:text-gray-200 outline-none focus:border-amber-500 transition-all"
                        />
                      </div>
                    </div>
                  </div>
                  <p className="text-[8px] text-amber-700/70 dark:text-amber-400/70 font-bold leading-tight">
                    * 順豐運費將於到件時由分校直接支付，總校發貨時會填寫順豐單號供追蹤。
                  </p>
                </div>
              )}
            </div>

            <button onClick={handleSubmitApplication} disabled={requestBasket.length === 0} className="w-full py-4 bg-brand-blue text-white rounded-2xl font-black text-base shadow-xl disabled:opacity-30 flex items-center justify-center space-x-2 transition-all active:scale-95 mt-2"><Send className="w-5 h-5" /><span>正式提交申請</span></button>
          </div>
        </div>
      )}

      <div className="bg-white dark:bg-dark-card p-8 rounded-[3rem] border-2 dark:border-dark-border shadow-2xl relative">
        <div className="flex flex-col md:flex-row md:items-center justify-between mb-8 gap-6">
          <h2 className="text-lg font-black text-gray-900 dark:text-gray-100 flex items-center space-x-3 tracking-tight"><Truck className="w-6 h-6 text-brand-teal" /><span>進度與紀錄追蹤</span></h2>
          <div className="flex flex-wrap items-center gap-4">
             {isMain && (<div className="min-w-[200px]"><CustomSelect placeholder="篩選分校" options={[{ value: 'All', label: '所有分校紀錄' }, ...branches.map(b => ({ value: b.id, label: b.name }))]} value={selectedBranchFilter} onChange={setSelectedBranchFilter} /></div>)}
             <div className="flex items-center bg-gray-100 dark:bg-dark-bg p-1.5 rounded-2xl">
                <button onClick={() => setActiveHistoryStatus('ongoing')} className={`px-5 py-2.5 rounded-xl text-[10px] font-black uppercase tracking-widest transition-all flex items-center gap-2 ${activeHistoryStatus === 'ongoing' ? 'bg-white dark:bg-dark-card text-brand-blue shadow-md' : 'text-gray-400'}`}>
                  <span>正在處理</span>
                  {filteredApps.filter(a => ['Pending', 'Pending Payment'].includes(a.status)).length > 0 && (
                    <span className={`w-4 h-4 rounded-full flex items-center justify-center text-[8px] ${activeHistoryStatus === 'ongoing' ? 'bg-brand-blue text-white' : 'bg-gray-200 text-gray-400'}`}>
                      {filteredApps.filter(a => ['Pending', 'Pending Payment'].includes(a.status)).length}
                    </span>
                  )}
                </button>
                <button onClick={() => setActiveHistoryStatus('pending_shipment')} className={`px-5 py-2.5 rounded-xl text-[10px] font-black uppercase tracking-widest transition-all flex items-center gap-2 ${activeHistoryStatus === 'pending_shipment' ? 'bg-white dark:bg-dark-card text-brand-yellow shadow-md' : 'text-gray-400'}`}>
                  <span>待發貨</span>
                  {(filteredApps.filter(a => a.status === 'Partially Confirmed').length + filteredPartsApps.filter(a => a.status === 'Partially Confirmed').length) > 0 && (
                    <span className={`w-4 h-4 rounded-full flex items-center justify-center text-[8px] ${activeHistoryStatus === 'pending_shipment' ? 'bg-brand-yellow text-gray-900 font-black' : 'bg-gray-200 text-gray-400'}`}>
                      {filteredApps.filter(a => a.status === 'Partially Confirmed').length + filteredPartsApps.filter(a => a.status === 'Partially Confirmed').length}
                    </span>
                  )}
                </button>
                <button onClick={() => setActiveHistoryStatus('completed')} className={`px-5 py-2.5 rounded-xl text-[10px] font-black uppercase tracking-widest transition-all ${activeHistoryStatus === 'completed' ? 'bg-white dark:bg-dark-card text-brand-teal shadow-md' : 'text-gray-400'}`}>已完成</button>
             </div>
             {(isMaster || isMain) && activeHistoryStatus === 'ongoing' && pendingPaymentApps.length > 0 && (
               <button 
                 onClick={handleBatchMarkAsPaid} 
                 disabled={isBatchPaying}
                 className="h-[48px] px-5 bg-gradient-to-r from-brand-pink to-rose-600 hover:from-brand-pink/90 hover:to-rose-700 text-white rounded-xl text-xs font-black hover:brightness-110 transition-all flex items-center justify-center shadow-lg shadow-brand-pink/20 active:scale-95 gap-2 disabled:opacity-50"
                 title="一鍵確認所有待付款的申請已收款"
               >
                 {isBatchPaying ? (
                   <Loader2 className="w-4 h-4 animate-spin" />
                 ) : (
                   <CreditCard className="w-4 h-4 text-white" />
                 )}
                 <span>一鍵確認已收款 ({pendingPaymentApps.length})</span>
               </button>
             )}
             {isMain && (<button onClick={handleExportCSV} className="h-[48px] px-6 bg-gray-900 dark:bg-gray-100 dark:text-gray-900 text-white rounded-xl text-xs font-black hover:bg-brand-teal hover:text-white transition-all flex items-center justify-center shadow-lg active:scale-95"><Download className="w-4 h-4 mr-2" /><span>匯出</span></button>)}
             {activeHistoryStatus === 'pending_shipment' && (
               <div className="flex items-center gap-2">
                 <button 
                   onClick={handleProjectedStock} 
                   disabled={selectedAppIds.length === 0}
                   className="h-[48px] px-6 bg-gray-900 dark:bg-gray-100 dark:text-gray-900 text-white rounded-xl text-xs font-black hover:bg-brand-blue hover:text-white transition-all flex items-center justify-center shadow-lg active:scale-95 disabled:opacity-30"
                 >
                   <Calculator className="w-4 h-4 mr-2" />
                   <span>庫存預算</span>
                 </button>
                 {isMain && (
                   <button 
                     onClick={generatePacklistPDF} 
                     disabled={selectedAppIds.length === 0}
                     className="h-[48px] px-6 bg-brand-blue text-white rounded-xl text-xs font-black hover:opacity-90 transition-all flex items-center justify-center shadow-lg active:scale-95 disabled:opacity-30"
                   >
                     <Printer className="w-4 h-4 mr-2" />
                     <span>生成 Packlist ({selectedAppIds.length})</span>
                   </button>
                 )}
               </div>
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
                  <span>待確認收款申請：</span>
                  <span className="px-2 py-0.5 rounded-full bg-rose-200 dark:bg-rose-900 text-rose-800 dark:text-rose-200 text-[10px] font-black">{pendingPaymentApps.length} 筆</span>
                  <span className="text-[10px] text-rose-600 dark:text-rose-400 font-bold">（涵蓋 {pendingPaymentApps.reduce((acc, a) => acc + a.items.length, 0)} 種物資項目）</span>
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

        <div className="space-y-12">
          {(() => {
            const branchGroups: Record<string, ApplicationRequest[]> = {};
            displayApps.forEach(app => {
              if (!branchGroups[app.fromBranchId]) branchGroups[app.fromBranchId] = [];
              branchGroups[app.fromBranchId].push(app);
            });

            const sortedBranchIds = Object.keys(branchGroups).sort((a, b) => {
              const nameA = branches.find(br => br.id === a)?.name || '';
              const nameB = branches.find(br => br.id === b)?.name || '';
              return nameA.localeCompare(nameB);
            });

            if (sortedBranchIds.length === 0) {
              return <div className="py-24 text-center border-2 border-dashed border-gray-100 dark:border-dark-border rounded-[2.8rem] flex flex-col items-center justify-center text-gray-300"><Package className="w-12 h-12 mb-3 opacity-20" /><p className="italic font-black text-sm uppercase tracking-widest">目前該分類下暫無紀錄</p></div>;
            }

            return sortedBranchIds.map(branchId => {
              const branchApps = branchGroups[branchId];
              const branchName = branches.find(b => b.id === branchId)?.name || "未知分校";

              return (
                <div key={branchId} className="space-y-6">
                  {((isMain && selectedBranchFilter === 'All') || activeHistoryStatus === 'pending_shipment') && (
                    <div className="flex items-center gap-4 mb-6">
                      <div className="h-px flex-1 bg-brand-teal/20"></div>
                      <div className="flex items-center gap-2 flex-wrap justify-center">
                        <h3 className="px-6 py-2 bg-brand-teal/5 border-2 border-brand-teal/20 rounded-2xl text-xs font-black text-brand-teal uppercase tracking-[0.3em] shadow-sm">
                          {branchName} ({branchApps.length} 批次)
                        </h3>
                        {activeHistoryStatus === 'pending_shipment' && (
                          <button 
                            onClick={() => {
                              const branchAppIds = branchApps.map(a => a.id);
                              const allSelected = branchAppIds.every(id => selectedAppIds.includes(id));
                              if (allSelected) {
                                setSelectedAppIds(prev => prev.filter(id => !branchAppIds.includes(id)));
                              } else {
                                setSelectedAppIds(prev => {
                                  const next = [...prev];
                                  branchAppIds.forEach(id => {
                                    if (!next.includes(id)) next.push(id);
                                  });
                                  return next;
                                });
                              }
                            }}
                            className={`flex items-center gap-1.5 px-3 py-1.5 rounded-xl border-2 text-[10px] font-black transition-all shadow-sm ${
                              branchApps.every(a => selectedAppIds.includes(a.id))
                                ? 'bg-brand-blue border-brand-blue text-white shadow-brand-blue/10'
                                : branchApps.some(a => selectedAppIds.includes(a.id))
                                ? 'bg-brand-blue/10 border-brand-blue/30 text-brand-blue'
                                : 'bg-white dark:bg-dark-card border-gray-100 dark:border-dark-border text-gray-500 dark:text-gray-400 hover:bg-gray-50 dark:hover:bg-dark-bg'
                            }`}
                            title="快速選擇/取消全選分校訂單"
                          >
                            <span className="w-3.5 h-3.5 rounded border flex items-center justify-center bg-white text-brand-blue shrink-0">
                              {branchApps.every(a => selectedAppIds.includes(a.id)) ? (
                                <Check className="w-2.5 h-2.5 stroke-[3]" />
                              ) : branchApps.some(a => selectedAppIds.includes(a.id)) ? (
                                <div className="w-1.5 h-1.5 bg-brand-blue rounded-sm" />
                              ) : null}
                            </span>
                            <span>全選分校</span>
                          </button>
                        )}
                        {activeHistoryStatus === 'pending_shipment' && isMaster && (
                          <button 
                            onClick={() => handleEditDeliveryInfoForApps(branchApps.filter(a => selectedAppIds.includes(a.id)).length > 0 ? branchApps.filter(a => selectedAppIds.includes(a.id)) : branchApps)} 
                            className="p-2 bg-brand-blue/10 text-brand-blue rounded-xl hover:bg-brand-blue hover:text-white transition-all shadow-sm border border-brand-blue/20"
                            title="批次設定發貨資訊"
                          >
                            <Edit3 className="w-4 h-4" />
                          </button>
                        )}
                      </div>
                      <div className="h-px flex-1 bg-brand-teal/20"></div>
                    </div>
                  )}
                  <div className="space-y-5">
                    {branchApps.map(app => (
                      <div key={app.id} className={`border-2 rounded-[2rem] p-5 hover:bg-gray-50/50 dark:hover:bg-dark-bg/20 transition-all animate-in slide-in-from-bottom-2 ${selectedAppIds.includes(app.id) ? 'border-brand-blue bg-brand-blue/5' : 'border-gray-100 dark:border-dark-border'}`}>
                        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 mb-5 pb-5 border-b-2 dark:border-dark-border">
                          <div className="flex flex-wrap items-center gap-2.5">
                            {activeHistoryStatus === 'pending_shipment' && (
                              <button 
                                onClick={() => toggleAppSelection(app.id)}
                                className={`w-6 h-6 rounded-lg border-2 flex items-center justify-center transition-all ${selectedAppIds.includes(app.id) ? 'bg-brand-blue border-brand-blue text-white' : 'border-gray-300 dark:border-dark-border'}`}
                              >
                                {selectedAppIds.includes(app.id) && <Check className="w-4 h-4" />}
                              </button>
                            )}
                            <span className={`px-3 py-1 rounded-full text-[9px] font-black uppercase tracking-[0.15em] ${getStatusStyle(app.status)}`}>{getStatusLabel(app.status)}</span>
                            {app.type === 'Part' && (
                              <span className="px-2.5 py-1 bg-amber-500/10 text-amber-700 dark:text-amber-300 border border-amber-500/20 rounded-full text-[9px] font-black uppercase tracking-wider">
                                零件訂單
                              </span>
                            )}
                            <span className="text-xs font-black text-gray-400 dark:text-gray-500 tracking-widest uppercase">#{app.id}</span>
                            {app.referenceId && (
                              <span className="flex items-center gap-1.5 px-2.5 py-1 bg-gray-50 dark:bg-dark-bg border dark:border-dark-border rounded-lg text-[9px] font-black text-brand-blue uppercase tracking-wider animate-in zoom-in">
                                <Hash className="w-2.5 h-2.5" />
                                參考單號: {app.referenceId}
                              </span>
                            )}
                            {app.deliveryMethod === '順豐到付' ? (
                              <span className="flex items-center gap-1 px-2.5 py-1 bg-amber-500/10 text-amber-700 dark:text-amber-300 border border-amber-500/20 rounded-full text-[9px] font-black uppercase tracking-wider">
                                <Package className="w-3 h-3 text-amber-500" />
                                <span>順豐到付</span>
                              </span>
                            ) : app.deliveryMethod === 'GOGOVAN' ? (
                              <span className="flex items-center gap-1 px-2.5 py-1 bg-blue-500/10 text-blue-700 dark:text-blue-300 border border-blue-500/20 rounded-full text-[9px] font-black uppercase tracking-wider">
                                <Truck className="w-3 h-3 text-brand-blue" />
                                <span>GOGOVAN</span>
                              </span>
                            ) : null}
                            <span className="text-sm font-black text-gray-600 dark:text-gray-400 ml-1">
                              {branches.find(b => b.id === app.fromBranchId)?.name}
                            </span>
                          </div>
                          <div className="flex items-center space-x-2">
                            {isMaster && app.status !== 'Pending' && (
                              <button onClick={() => handleRollbackStatus(app)} className="p-2 text-gray-300 hover:text-brand-yellow transition-all hover:rotate-[-45deg]" title="退回到上一個階段">
                                <RotateCcw className="w-4 h-4" />
                              </button>
                            )}
                            {isMaster && app.status === 'Pending' && (
                              <button onClick={() => handleAddNonStockItems(app.id)} className="p-2 text-gray-400 hover:text-brand-teal transition-all" title="追加非監管項目">
                                <Plus className="w-4 h-4" />
                              </button>
                            )}
                            {(isMaster || (!isMain && app.fromBranchId === branch.id && app.status === 'Pending')) && (
                              <button onClick={() => handleDeleteApplication(app.id)} className="p-2 text-gray-300 hover:text-red-500 transition-colors" title="刪除紀錄">
                                <Trash2 className="w-4 h-4" />
                              </button>
                            )}
                            {isMain && app.status === 'Pending' && (
                              <div className="flex items-center gap-2">
                                <input 
                                  type="text" 
                                  placeholder="參考單號" 
                                  className={`px-3 py-2 bg-white dark:bg-dark-bg border-2 rounded-lg text-xs font-black outline-none w-28 shadow-inner transition-colors ${!refInput[app.id]?.trim() ? 'border-brand-pink/30 focus:border-brand-pink' : 'border-gray-100 dark:border-dark-border focus:border-brand-blue'}`} 
                                  value={refInput[app.id] || ''} 
                                  onChange={(e) => setRefInput({...refInput, [app.id]: e.target.value})} 
                                />
                                <button onClick={() => handleProcessConfirmation(app.id)} className="px-4 py-2 bg-gray-900 dark:bg-gray-100 dark:text-gray-900 text-white rounded-lg text-xs font-black hover:bg-brand-blue hover:text-white transition-all shadow-md active:scale-95">
                                  核准
                                </button>
                              </div>
                            )}
                            {(isMaster || isMain) && app.status === 'Pending Payment' && (
                              <button onClick={() => handleMarkAsPaid(app.id)} className="px-5 py-2 bg-brand-pink text-white rounded-lg text-xs font-black focus:ring-4 focus:ring-brand-pink/10 outline-none shadow-md active:scale-95 transition-all flex items-center space-x-2">
                                <CreditCard className="w-3.5 h-3.5" />
                                <span>確認已付款</span>
                              </button>
                            )}
                            {isMain && app.status === 'Partially Confirmed' && (
                              <div className="flex items-center gap-2">
                                {(isMaster || isMain) && (
                                  <button 
                                    onClick={() => handleEditDeliveryInfoForApps([app])} 
                                    className="px-4 py-2 bg-brand-blue/10 text-brand-blue rounded-lg text-xs font-black hover:bg-brand-blue hover:text-white transition-all flex items-center space-x-2"
                                    title="設定發貨資訊"
                                  >
                                    <Edit3 className="w-3.5 h-3.5" />
                                    <span>{app.deliveryDate || app.trackingNumber ? '修改發貨資訊' : '設定發貨資訊'}</span>
                                  </button>
                                )}
                                <button onClick={() => handleShip(app.id)} className="px-5 py-2 bg-brand-teal text-white rounded-lg text-xs font-black hover:opacity-90 shadow-md active:scale-95 transition-all flex items-center space-x-2">
                                  <Send className="w-3.5 h-3.5" />
                                  <span>確認發貨</span>
                                </button>
                              </div>
                            )}
                          </div>
                        </div>

                        {/* 發貨與物流資訊顯示區 */}
                        {(app.deliveryDate || app.deliveryContact || app.deliveryMethod || app.trackingNumber) && (
                          <div className="mb-5 p-4 bg-brand-blue/5 border-2 border-brand-blue/10 rounded-2xl flex flex-wrap items-center gap-4 sm:gap-6 animate-in fade-in slide-in-from-left-2">
                            <div className="flex items-center space-x-2">
                              <div className="p-1.5 bg-brand-blue/10 text-brand-blue rounded-lg">
                                <Truck className="w-3.5 h-3.5" />
                              </div>
                              <span className="text-[10px] font-black text-gray-400 uppercase tracking-widest">物流與發貨</span>
                            </div>

                            {app.deliveryMethod && (
                              <div className="flex items-center space-x-2">
                                <span className={`px-2.5 py-1 rounded-xl text-xs font-black flex items-center gap-1.5 shadow-sm ${
                                  app.deliveryMethod === '順豐到付' 
                                    ? 'bg-amber-50 dark:bg-amber-950/40 text-amber-700 dark:text-amber-300 border border-amber-500/20' 
                                    : 'bg-blue-50 dark:bg-blue-950/40 text-brand-blue border border-brand-blue/20'
                                }`}>
                                  {app.deliveryMethod === '順豐到付' ? <Package className="w-3.5 h-3.5 text-amber-500" /> : <Truck className="w-3.5 h-3.5 text-brand-blue" />}
                                  <span>{app.deliveryMethod}</span>
                                </span>
                              </div>
                            )}

                            {app.trackingNumber && (
                              <div className="flex items-center space-x-2 bg-white dark:bg-dark-bg px-3 py-1.5 rounded-xl border-2 border-amber-500/30 shadow-sm">
                                <span className="text-[10px] font-black text-amber-600 dark:text-amber-400 uppercase tracking-wider flex items-center gap-1">
                                  <Package className="w-3 h-3" />
                                  <span>順豐單號:</span>
                                </span>
                                <span className="text-xs font-black font-mono text-gray-900 dark:text-gray-100 select-all">
                                  {app.trackingNumber}
                                </span>
                                <button
                                  type="button"
                                  onClick={() => fallbackCopyText(app.trackingNumber!, `sf_${app.id}`)}
                                  className="p-1 text-gray-400 hover:text-brand-blue transition-colors"
                                  title="複製順豐單號"
                                >
                                  {copiedKey === `sf_${app.id}` ? <Check className="w-3.5 h-3.5 text-green-500" /> : <Copy className="w-3.5 h-3.5" />}
                                </button>
                                <a
                                  href={`https://htm.sf-express.com/hk/tc/dynamic_function/waybill/#search/bill-number/${encodeURIComponent(app.trackingNumber)}`}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="text-[10px] font-black text-brand-blue hover:underline ml-1"
                                  title="前往順豐官網查詢物流狀態"
                                >
                                  查件 ↗
                                </a>
                              </div>
                            )}

                            {app.deliveryDate && (
                              <div className="flex items-center space-x-2">
                                <Calendar className="w-3.5 h-3.5 text-brand-blue" />
                                <span className="text-xs font-black text-gray-700 dark:text-gray-300">
                                  {formatDisplayDate(app.deliveryDate)} {app.deliveryTime && `@ ${app.deliveryTime}`}
                                </span>
                              </div>
                            )}

                            {(app.recipientName || app.deliveryContact) && (
                              <div className="flex items-center space-x-2">
                                <UserIcon className="w-3.5 h-3.5 text-brand-blue" />
                                <span className="text-xs font-black text-gray-700 dark:text-gray-300">
                                  收件: {app.recipientName || app.deliveryContact}
                                </span>
                              </div>
                            )}

                            {(app.recipientPhone || app.deliveryPhone) && (
                              <div className="flex items-center space-x-2">
                                <Phone className="w-3.5 h-3.5 text-brand-blue" />
                                <a href={`tel:${app.recipientPhone || app.deliveryPhone}`} className="text-xs font-black text-brand-blue hover:underline">
                                  {app.recipientPhone || app.deliveryPhone}
                                </a>
                              </div>
                            )}
                          </div>
                        )}

                        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-3">
                          {app.items.map((item, idx) => {
                            const itemObj = items.find(i => i.id === item.itemId);
                            const isPart = app.type === 'Part' || itemObj?.category === 'Part';
                            const rawName = item.isNonStock ? item.customName : itemObj?.name;
                            const itemName = rawName || item.itemId || '未知項目';
                            const partDisplayName = (isPart && itemObj?.series) ? `${itemObj.series}: ${itemName}` : itemName;
                            const copyName = isPart ? (itemObj?.name || itemName) : itemName;
                            const itemKey = `${app.id}_${item.itemId || idx}_${idx}`;
                            const isCopied = copiedKey === itemKey;

                            return (
                              <div key={idx} className={`p-4 rounded-xl border-2 flex items-center justify-between shadow-sm group transition-all ${item.isNonStock ? 'bg-brand-teal/5 border-brand-teal/10' : 'bg-white dark:bg-dark-bg border-gray-50 dark:border-dark-border hover:border-brand-blue/30'}`}>
                                <div className="flex flex-col min-w-0 flex-1 mr-2">
                                  <div className="flex items-center gap-1.5 min-w-0">
                                    <span className="text-xs font-bold text-gray-700 dark:text-gray-300 truncate" title={partDisplayName}>
                                      {partDisplayName}
                                    </span>
                                    <button 
                                      type="button"
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        handleCopyFranchiseCostName(copyName, itemKey);
                                      }}
                                      className={`p-1 rounded-md transition-all shrink-0 ${
                                        isCopied 
                                          ? 'bg-green-100 text-green-600 dark:bg-green-900/30 dark:text-green-400' 
                                          : 'text-gray-400 hover:text-brand-blue hover:bg-gray-100 dark:hover:bg-dark-card opacity-80 group-hover:opacity-100'
                                      }`}
                                      title={`點擊複製「${copyName} 加盟商成本價」`}
                                    >
                                      {isCopied ? <Check className="w-3.5 h-3.5 stroke-[2.5]" /> : <Copy className="w-3.5 h-3.5" />}
                                    </button>
                                  </div>
                                  <p className="text-[8px] font-black uppercase mt-0.5 tracking-tighter">
                                    <span className={item.isNonStock ? "text-brand-teal" : isPart ? "text-amber-600 dark:text-amber-400" : "text-gray-400"}>
                                      {item.isNonStock ? "非庫存 • " : isPart ? "零件 • " : ""}申請數量: {item.requestedQty}
                                    </span>
                                  </p>
                                </div>
                                <span className="text-lg font-black text-brand-blue shrink-0 tabular-nums ml-2">
                                  {isMain && (app.status === 'Pending' || app.status === 'Partially Confirmed') ? (
                                    <input 
                                      type="number" 
                                      className="w-14 p-1 bg-gray-50 dark:bg-dark-card border-2 border-brand-blue rounded-lg text-center text-sm font-black focus:ring-4 focus:ring-brand-blue/10 outline-none" 
                                      max={app.status === 'Pending' ? item.requestedQty : item.confirmedQty} 
                                      min={0} 
                                      value={confirmQty[app.id]?.[item.itemId] ?? (app.status === 'Partially Confirmed' ? item.confirmedQty : 0)} 
                                      onFocus={(e) => e.target.select()} 
                                      onChange={(e) => setConfirmQty(prev => ({ 
                                        ...prev, 
                                        [app.id]: { 
                                          ...(prev[app.id] || {}), 
                                          [item.itemId]: Math.min(app.status === 'Pending' ? item.requestedQty : item.confirmedQty, parseInt(e.target.value) || 0) 
                                        } 
                                      }))} 
                                    />
                                  ) : (item.confirmedQty || item.requestedQty)}
                                </span>
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              );
            });
          })()}
        </div>
      </div>

      {showProjectedAnalysis && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
          {/* Backdrop */}
          <div 
            className="absolute inset-0 bg-black/60 backdrop-blur-md transition-opacity" 
            onClick={() => setShowProjectedAnalysis(false)}
          />
          
          {/* Modal Content */}
          <div className="bg-white dark:bg-dark-card w-full max-w-4xl rounded-[2.5rem] border-2 dark:border-dark-border shadow-2xl p-8 relative overflow-hidden animate-in zoom-in duration-300 max-h-[90vh] flex flex-col z-10">
            {/* Header */}
            <div className="flex justify-between items-start mb-6 shrink-0">
              <div>
                <h3 className="text-xl font-black text-gray-900 dark:text-gray-100 flex items-center gap-2">
                  <Calculator className="w-6 h-6 text-brand-blue" />
                  <span>{isMain ? '總校庫存變動預算分析' : '本校預計收貨與庫存預算分析'}</span>
                </h3>
                <p className="text-[10px] text-gray-500 dark:text-gray-400 font-black uppercase tracking-widest mt-1">
                  目前分校：{branch.name} • 已選擇 {selectedAppIds.length} 筆待發貨申請單
                </p>
              </div>
              <button 
                onClick={() => setShowProjectedAnalysis(false)}
                className="p-2 text-gray-400 hover:text-gray-600 dark:hover:text-gray-200 hover:bg-gray-100 dark:hover:bg-dark-bg rounded-xl transition-all"
              >
                <X className="w-6 h-6" />
              </button>
            </div>

            {/* Scroll Container */}
            <div className="flex-1 overflow-y-auto pr-2 space-y-8 custom-scrollbar">
              
              {/* Top: Projected results split into clean layout */}
              <div>
                <h4 className="text-xs font-black text-gray-400 dark:text-gray-500 uppercase tracking-widest mb-3">
                  {isMain ? '總校庫存預期變動（出庫扣除）' : '本校庫存預期變動（入庫增加）'}
                </h4>
                
                {projectedResults.length > 0 ? (
                  <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                    {projectedResults.map((res, idx) => (
                      <div 
                        key={idx} 
                        className={`p-4 rounded-2xl border-2 transition-all ${
                          res.isWarning 
                            ? 'bg-red-50 border-red-100 dark:bg-red-900/10 dark:border-red-900/20' 
                            : 'bg-gray-50 border-gray-100 dark:bg-dark-bg/40 dark:border-dark-border'
                        }`}
                      >
                        <div className="flex justify-between items-start mb-2 gap-2 min-w-0">
                          <span className="text-xs font-black text-gray-900 dark:text-gray-100 truncate" title={res.name}>
                            {res.name}
                          </span>
                          {res.isWarning && <AlertTriangle className="w-4 h-4 text-red-500 animate-pulse shrink-0" />}
                        </div>
                        <div className="grid grid-cols-3 gap-2 text-center">
                          <div>
                            <p className="text-[9px] font-black text-gray-400 uppercase tracking-tighter">
                              {isMain ? '總校現有' : '本校現有'}
                            </p>
                            <p className="text-xs font-black text-gray-700 dark:text-gray-300">{res.current}</p>
                          </div>
                          <div>
                            <p className={`text-[9px] font-black uppercase tracking-tighter ${isMain ? 'text-brand-pink' : 'text-brand-teal'}`}>
                              {isMain ? '需扣除' : '預計新增'}
                            </p>
                            <p className={`text-xs font-black ${isMain ? 'text-brand-pink' : 'text-brand-teal'}`}>
                              {isMain ? `-${res.required}` : `+${res.required}`}
                            </p>
                          </div>
                          <div>
                            <p className="text-[9px] font-black text-gray-400 uppercase tracking-tighter">
                              {isMain ? '預計剩餘' : '預計新量'}
                            </p>
                            <p className={`text-xs font-black ${res.isWarning ? 'text-red-500' : 'text-brand-blue'}`}>
                              {res.projected}
                            </p>
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="py-10 text-center text-gray-400 italic font-bold border-2 border-dashed dark:border-dark-border rounded-2xl">
                    所選申請單中沒有標準庫存項目
                  </div>
                )}
              </div>

              {/* Bottom: Own branch's entire stock level chart */}
              <div className="bg-gray-50/50 dark:bg-dark-bg/20 border-2 dark:border-dark-border p-6 rounded-3xl space-y-4">
                <div className="flex items-center justify-between">
                  <div className="flex items-center space-x-2">
                    <div className="p-1.5 bg-brand-blue/10 text-brand-blue rounded-lg">
                      <BarChartBig className="w-4 h-4" />
                    </div>
                    <span className="text-xs font-black text-gray-900 dark:text-gray-100 uppercase tracking-wider">
                      {branch.name} 全校核心物資存量分佈（自己校整個庫存存量圖）
                    </span>
                  </div>
                  <span className="text-[9px] font-black text-gray-400 uppercase tracking-wider">
                    實時庫存分佈
                  </span>
                </div>

                <div className="h-[220px] w-full">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={chartData} barSize={24} margin={{ top: 10, right: 10, left: -20, bottom: 40 }}>
                      <CartesianGrid strokeDasharray="3 3" vertical={false} stroke={isDark ? "#334155" : "#f1f5f9"} />
                      <XAxis dataKey="displayKey" axisLine={false} tickLine={false} tick={<CustomAxisTick />} interval={0} />
                      <YAxis axisLine={false} tickLine={false} tick={{fontSize: 9, fontWeight: 900, fill: '#94a3b8'}} />
                      <Tooltip cursor={{fill: isDark ? 'rgba(255,255,255,0.05)' : 'rgba(0,0,0,0.02)'}} contentStyle={{ backgroundColor: isDark ? '#1e293b' : '#fff', borderRadius: '12px', border: isDark ? '2px solid #334155' : '2px solid #f1f5f9', fontWeight: 900, fontSize: '10px' }} labelStyle={{ display: 'none' }} />
                      <Bar dataKey="qty" radius={[6, 6, 0, 0]}>
                        {chartData.map((entry, index) => {
                          const isProjectedItem = projectedResults.some(res => res.id === entry.id);
                          return (
                            <Cell 
                              key={`cell-${index}`} 
                              fill={entry.isSpacer ? 'transparent' : entry.fill} 
                              fillOpacity={isProjectedItem ? 1.0 : 0.4}
                              stroke={isProjectedItem ? (isDark ? '#60a5fa' : '#3b82f6') : 'none'}
                              strokeWidth={isProjectedItem ? 2 : 0}
                            />
                          );
                        })}
                      </Bar>
                    </BarChart>
                  </ResponsiveContainer>
                </div>
                <p className="text-[8px] text-center text-gray-400 font-bold uppercase tracking-widest">
                  提示：高亮顯示的柱子代表本次庫存預算中包含變動的項目，其餘則為本校其他物資的目前存量
                </p>
              </div>

            </div>

            {/* Footer */}
            <div className="mt-6 pt-4 border-t-2 dark:border-dark-border flex justify-end shrink-0">
              <button
                type="button"
                onClick={() => setShowProjectedAnalysis(false)}
                className="px-6 py-3 bg-gray-100 dark:bg-dark-bg hover:bg-gray-200 dark:hover:bg-dark-border rounded-xl text-xs font-black text-gray-600 dark:text-gray-300 transition-all uppercase tracking-widest"
              >
                關閉
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default Applications;
