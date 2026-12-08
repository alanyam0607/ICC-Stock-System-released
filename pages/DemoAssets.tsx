import React, { useState, useEffect, useRef, useMemo, useCallback } from 'react';
import * as XLSX from 'xlsx';
import { Html5Qrcode, Html5QrcodeSupportedFormats } from 'html5-qrcode';
import { 
  Laptop, 
  Search, 
  Plus, 
  Trash2, 
  Database, 
  RefreshCw, 
  Download, 
  Upload, 
  CheckCircle, 
  Clock, 
  AlertTriangle, 
  X, 
  Edit, 
  MapPin, 
  QrCode, 
  Layers, 
  ChevronDown, 
  Package, 
  Eye, 
  Cpu, 
  ShieldCheck, 
  Camera, 
  History, 
  Settings, 
  ClipboardList,
  AlertCircle,
  FileSpreadsheet,
  Calendar,
  Printer,
  Loader2
} from 'lucide-react';
import { QRCodeSVG } from 'qrcode.react';
import { Branch, User, UserRole, InventoryItem, Stock, StockMovement } from '../types';
import { CustomSelect, CustomDatePicker } from '../components/UI';
import { supabase, handleSupabaseError, getNowTimestamp, fetchAllSupabaseRows, safeSupabaseInsert, safeSupabaseUpdate, safeSupabaseDelete } from '../supabase';

// ----------------------------------------------------------------------
// Interfaces & Types
// ----------------------------------------------------------------------

export interface DemoAsset {
  id: string;             // UUID or independent custom asset code
  code: string;           // 獨立編號 (例如: NB-001 或 DM-001)
  name: string;           // 名稱 (教材demo對應教材名稱，電腦自動使用型號或自訂)
  type: 'kit' | 'laptop'; // kit: 教材demo, laptop: 電腦
  brand?: string;         // 電腦品牌
  model?: string;         // 電腦型號
  serialNumber?: string;  // 電腦序號
  status: 'available' | 'unavailable' | 'unknown'; // 狀態: 可用 / 不可用 / 未知
  notes?: string;         // 故障備註（如零件不齊全，電腦螢幕損壞等）
  branchId: string;       // 分校編號
  currentLocation: string;// 行蹤/現時位置
  updatedAt: string;      // 最後更新時間
  updatedBy: string;      // 最後更新操作人
  expectedReturnDate?: string; // 預計收回日期 (DD/MM/YYYY)
  qrCode?: string;        // 專屬 QR Code (選填，若未填則預設為獨立指定編號)
}

export interface DemoAssetLog {
  id: string;
  assetId: string;
  code: string;
  fromLocation: string;
  toLocation: string;
  fromStatus: 'available' | 'unavailable' | 'unknown';
  toStatus: 'available' | 'unavailable' | 'unknown';
  notes: string;
  operator: string;
  timestamp: string;
}

interface DemoAssetsProps {
  branch: Branch;
  user: User;
  items: InventoryItem[];
  notify: (msg: string, type: 'success' | 'error' | 'info' | 'warning') => void;
  showModal: (config: any) => void;
  stocks?: Stock[];
  setStocks?: React.Dispatch<React.SetStateAction<Stock[]>>;
  recordMovement?: (m: Omit<StockMovement, 'id' | 'date' | 'operator'>) => Promise<void>;
  branches?: Branch[];
}

// ----------------------------------------------------------------------
// Field Mapping (Safe mapping covering both camelCase & snake_case)
// ----------------------------------------------------------------------

const mapAssetFromDB = (row: any): DemoAsset => {
  return {
    id: row.id || '',
    code: row.code || row.asset_code || '',
    name: row.name || '',
    type: row.type || 'kit',
    brand: row.brand || '',
    model: row.model || '',
    serialNumber: row.serial_number || row.serialNumber || '',
    status: row.status || 'available',
    notes: row.notes || '',
    branchId: row.branch_id || row.branchId || '',
    currentLocation: row.current_location || row.currentLocation || '',
    updatedAt: row.updated_at || row.updatedAt || '',
    updatedBy: row.updated_by || row.updatedBy || '',
    expectedReturnDate: row.expected_return_date || row.expectedReturnDate || '',
    qrCode: row.qr_code || row.qrCode || ''
  };
};

const mapAssetToDB = (asset: DemoAsset) => {
  return {
    id: asset.id,
    code: asset.code,
    name: asset.name,
    type: asset.type,
    brand: asset.brand || null,
    model: asset.model || null,
    serial_number: asset.serialNumber || null,
    status: asset.status,
    notes: asset.notes || null,
    branch_id: asset.branchId,
    current_location: asset.currentLocation,
    updated_at: asset.updatedAt,
    updated_by: asset.updatedBy,
    expected_return_date: asset.expectedReturnDate || null,
    qr_code: asset.qrCode || null
  };
};

// Simple synthesize audio beep function for scanner success
const playBeep = () => {
  try {
    const ctx = new (window.AudioContext || (window as any).webkitAudioContext)();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.type = 'sine';
    osc.frequency.setValueAtTime(880, ctx.currentTime); // A5 note (clean beep)
    gain.gain.setValueAtTime(0.1, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.01, ctx.currentTime + 0.15);
    osc.start(ctx.currentTime);
    osc.stop(ctx.currentTime + 0.15);
  } catch (e) {
    // Audio context may be blocked by play policy, safe to fail silently
  }
};

const isAssetOverdue = (dateStr?: string | null): boolean => {
  if (!dateStr) return false;
  const parts = dateStr.split('/');
  if (parts.length === 3) {
    const d = parseInt(parts[0], 10);
    const m = parseInt(parts[1], 10);
    const y = parseInt(parts[2], 10);
    const expectedDate = new Date(y, m - 1, d, 23, 59, 59);
    return expectedDate < new Date();
  }
  return false;
};

const LOCAL_STORAGE_KEY = 'ic_demo_assets_v1';

export default function DemoAssets({ branch, user, items, notify, showModal, stocks, setStocks, recordMovement, branches }: DemoAssetsProps) {
  // ----------------------------------------------------------------------
  // Local & Cloud State
  // ----------------------------------------------------------------------
  const [assets, setAssets] = useState<DemoAsset[]>([]);
  const [loading, setLoading] = useState(false);
  const addBusyRef = useRef(false);
  const mutationBusyRef = useRef(false);
  const addNeedsReviewRef = useRef(false);
  const stockConvertedRef = useRef(false);
  const [activeTab, setActiveTab] = useState<'list' | 'batchUpdate' | 'importExport' | 'historyLogs' | 'expectedReturn'>('list');

  // New fields for Expected Return Dates
  const [formExpectedReturnDate, setFormExpectedReturnDate] = useState('');
  const [editExpectedReturnDate, setEditExpectedReturnDate] = useState('');
  const [batchExpectedReturnDate, setBatchExpectedReturnDate] = useState('');
  const [selectedReturnIds, setSelectedReturnIds] = useState<string[]>([]);

  // Filter only physical teaching materials/kits (non-Account/Certificate/Exam/Non-Stock/Part)
  const materialItems = useMemo(() => {
    return items.filter(i => !['Account', 'Certificate', 'Exam', 'Non-Stock', 'Part'].includes(i.category));
  }, [items]);

  // Directory filter states
  const [search, setSearch] = useState('');
  const [typeFilter, setTypeFilter] = useState<'all' | 'kit' | 'laptop'>('all');
  const [statusFilter, setStatusFilter] = useState<'all' | 'available' | 'unavailable' | 'unknown'>('all');
  const [sortBy, setSortBy] = useState<string>('code_asc');

  // Single dynamic form state
  const [formType, setFormType] = useState<'kit' | 'laptop'>('kit');
  const [formCode, setFormCode] = useState('');
  const [formName, setFormName] = useState('');
  const [formKitItemId, setFormKitItemId] = useState('');
  const [formBrand, setFormBrand] = useState('');
  const [formModel, setFormModel] = useState('');
  const [formSerialNumber, setFormSerialNumber] = useState('');
  const [formStatus, setFormStatus] = useState<'available' | 'unavailable' | 'unknown'>('available');
  const [formNotes, setFormNotes] = useState('');
  
  // Core selected view branch state for "中心教具與電腦管理"
  const ASSETS_BRANCHES = useMemo(() => [
    { id: 'fortress-hill', name: '炮台山分校（FORTRESS-HILL）', shortName: '炮台山分校' },
    { id: 'main', name: '總校（MAIN）', shortName: '總校/總部' },
    { id: 'kwai-chung-wh', name: '葵涌中央倉庫（KWAI-CHUNG-WH WAREHOUSE）', shortName: '葵涌中央倉庫' }
  ], []);

  const [selectedViewBranchId, setSelectedViewBranchId] = useState<string>(() => {
    const currentNorm = (branch.id || '').toLowerCase();
    if (['fortress-hill', 'fortress_hill'].includes(currentNorm)) return 'fortress-hill';
    if (['main'].includes(currentNorm)) return 'main';
    if (['kwai-chung', 'kwai_chung', 'kwai-chung-wh', 'kwai-chung-wh-warehouse'].includes(currentNorm)) return 'kwai-chung-wh';
    return branch.id || 'main';
  });

  const currentBranchName = useMemo(() => {
    const selectedBranch = ASSETS_BRANCHES.find(b => b.id === selectedViewBranchId);
    return selectedBranch ? selectedBranch.shortName : branch.name;
  }, [selectedViewBranchId, ASSETS_BRANCHES, branch.name]);

  const isAssetForSelectedBranch = useCallback((assetBranchId: string) => {
    const a = (assetBranchId || '').toLowerCase();
    const v = selectedViewBranchId.toLowerCase();
    
    if (v === 'fortress-hill') {
      return a === 'fortress-hill' || a === 'fortress_hill';
    }
    if (v === 'main') {
      return a === 'main';
    }
    if (v === 'kwai-chung-wh' || v === 'kwai-chung') {
      return a === 'kwai-chung' || a === 'kwai_chung' || a === 'kwai-chung-wh' || a === 'kwai-chung-wh-warehouse';
    }
    return a === v;
  }, [selectedViewBranchId]);

  const [formLocationSelect, setFormLocationSelect] = useState(branch.name);
  const [formLocationCustom, setFormLocationCustom] = useState('');
  const [isAdding, setIsAdding] = useState(false);
  const [formConvertFromStock, setFormConvertFromStock] = useState(false);

  // Quick edit modal states
  const [editingAsset, setEditingAsset] = useState<DemoAsset | null>(null);
  const [editLocationSelect, setEditLocationSelect] = useState('');
  const [editLocationCustom, setEditLocationCustom] = useState('');

  // QR Code integration states
  const [formQrCode, setFormQrCode] = useState('');
  const [editQrCode, setEditQrCode] = useState('');
  const [viewingQrAsset, setViewingQrAsset] = useState<DemoAsset | null>(null);

  // Mail Merge Export States
  const [showMailMergeHelp, setShowMailMergeHelp] = useState(false);
  const [exportingAssetsList, setExportingAssetsList] = useState<DemoAsset[]>([]);

  // Location history states
  const [logs, setLogs] = useState<DemoAssetLog[]>([]);
  const [logSearch, setLogSearch] = useState('');
  const [selectedHistoryAsset, setSelectedHistoryAsset] = useState<DemoAsset | null>(null);

  // Excel Excel Import Progress States
  const [importProgress, setImportProgress] = useState<{
    step: 'idle' | 'reading' | 'validating' | 'db_assets' | 'db_logs' | 'completed' | 'failed';
    currentStepText: string;
    percent: number;
    totalRows: number;
    validRows: number;
    duplicates: number;
    errorMessage?: string;
  } | null>(null);

  // Sync edit location states with editingAsset
  useEffect(() => {
    if (editingAsset) {
      const loc = editingAsset.currentLocation || '';
      const allBranchNames = (branches || []).map(b => b.name);
      if (allBranchNames.includes(loc)) {
        setEditLocationSelect(loc);
        setEditLocationCustom('');
      } else {
        setEditLocationSelect('other');
        setEditLocationCustom(loc);
      }
      setEditExpectedReturnDate(editingAsset.expectedReturnDate || '');
      setEditQrCode(editingAsset.qrCode || '');
    } else {
      setEditLocationSelect('');
      setEditLocationCustom('');
      setEditExpectedReturnDate('');
      setEditQrCode('');
    }
  }, [editingAsset, branches]);

  // Sync creation form location select with selected view branch
  useEffect(() => {
    setFormLocationSelect(currentBranchName);
    setFormLocationCustom('');
    setBatchNewLocation(currentBranchName);
  }, [selectedViewBranchId, currentBranchName]);

  // Batch loc update states
  const [batchCodesInput, setBatchCodesInput] = useState('');
  const [batchNewLocation, setBatchNewLocation] = useState(currentBranchName);
  const [batchLocationPreset, setBatchLocationPreset] = useState('');
  const [batchStatusUpdate, setBatchStatusUpdate] = useState<'none' | 'available' | 'unavailable' | 'unknown'>('none');
  const [batchNotesUpdate, setBatchNotesUpdate] = useState('');

  // Scanner states
  const [scanning, setScanning] = useState(false);
  const [cameras, setCameras] = useState<any[]>([]);
  const [selectedCameraId, setSelectedCameraId] = useState('');
  const [scannedCodes, setScannedCodes] = useState<string[]>([]);
  const html5QrcodeRef = useRef<Html5Qrcode | null>(null);

  const isMaster = user.role === UserRole.MASTER;

  // ----------------------------------------------------------------------
  // Cloud reads; failed requests retain only the current confirmed view
  // ----------------------------------------------------------------------
  const LOCAL_STORAGE_LOGS_KEY = 'ic_demo_asset_logs_v1';

  const saveLocalStorageLogs = (data: DemoAssetLog[]) => {
    try {
      localStorage.setItem(LOCAL_STORAGE_LOGS_KEY, JSON.stringify(data));
    } catch (e) {
      console.error('Local storage logs failure:', e);
    }
  };

  const loadLogs = async () => {
    try {
      const { data, error } = await fetchAllSupabaseRows('demo_asset_logs');

      if (error) throw error;
      if (data) {
        const mappedLogs: DemoAssetLog[] = data.map(row => ({
          id: row.id,
          assetId: row.asset_id || row.assetId || '',
          code: row.code || row.asset_code || '',
          fromLocation: row.from_location || row.fromLocation || '',
          toLocation: row.to_location || row.toLocation || '',
          fromStatus: row.from_status || row.fromStatus || 'available',
          toStatus: row.to_status || row.toStatus || 'available',
          notes: row.notes || '',
          operator: row.operator || '',
          timestamp: row.timestamp || ''
        }));
        setLogs(mappedLogs);
        saveLocalStorageLogs(mappedLogs);
      }
    } catch (err) {
      notify('未能讀取資產日誌，已保留上次畫面，請稍後重新整理。', 'error');
    }
  };

  const recordAssetLog = async (newLogFields: Omit<DemoAssetLog, 'id' | 'timestamp'>) => {
    const newLog: DemoAssetLog = {
      id: crypto.randomUUID(),
      timestamp: getNowTimestamp(),
      ...newLogFields
    };

    try {
      const { error } = await safeSupabaseInsert('demo_asset_logs', [{
        id: newLog.id,
        asset_id: newLog.assetId,
        code: newLog.code,
        from_location: newLog.fromLocation,
        to_location: newLog.toLocation,
        from_status: newLog.fromStatus,
        to_status: newLog.toStatus,
        notes: newLog.notes,
        operator: newLog.operator,
        timestamp: newLog.timestamp
      }]);
      if (error) throw error;
      setLogs(previous => [newLog, ...previous]);
      return true;
    } catch (error) {
      handleSupabaseError(error, notify);
      notify('資產變更日誌未獲確認，請核對已完成的步驟；不要重複提交。', 'error');
      return false;
    }
  };

  const saveLocalStorageAssets = (data: DemoAsset[]) => {
    try {
      localStorage.setItem(LOCAL_STORAGE_KEY, JSON.stringify(data));
    } catch (e) {
      console.error('Local storage failure:', e);
    }
  };

  const loadAssets = async (showLoadingTip = false) => {
    if (showLoadingTip) setLoading(true);
    try {
      // 嘗試從 Supabase 的 demo_assets 表拉取資料 (完整跨頁)
      const { data, error } = await fetchAllSupabaseRows('demo_assets');

      if (error) throw error;
      if (data) {
        setAssets(data.map(mapAssetFromDB));
        // 同步更新本地備份
        saveLocalStorageAssets(data.map(mapAssetFromDB));
      }
    } catch (err: any) {
      notify('未能讀取資產資料，已保留上次畫面，請稍後重新整理。', 'error');
    } finally {
      if (showLoadingTip) setLoading(false);
    }
  };

  useEffect(() => {
    loadAssets(true);
    loadLogs();
    setSelectedReturnIds([]);

    const handleRefresh = () => { void loadAssets(false); void loadLogs(); };
    window.addEventListener('icc-page-refresh', handleRefresh);
    return () => window.removeEventListener('icc-page-refresh', handleRefresh);
  }, [branch.id]);

  useEffect(() => {
    setSelectedReturnIds([]);
  }, [activeTab]);

  // Publish changes only after a confirmed cloud write
  const persistAssetAction = async (
    updatedAllAssets: DemoAsset[],
    actionToPerform: () => any
  ) => {
    try {
      const { error } = await actionToPerform();
      if (error) throw error;
      setAssets(updatedAllAssets);
      saveLocalStorageAssets(updatedAllAssets);
      window.dispatchEvent(new CustomEvent('demo-assets-updated'));
      return true;
    } catch (error) {
      handleSupabaseError(error, notify);
      notify('資產變更未獲雲端確認，輸入已保留；請核對原紀錄再操作。', 'error');
      return false;
    }
  };

  // ----------------------------------------------------------------------
  // Asset Management CRUD
  // ----------------------------------------------------------------------
  const performAddAsset = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!formCode.trim()) {
      notify('請輸入資產獨立編號', 'error');
      return;
    }

    const cleanCode = formCode.trim().toUpperCase();
    
    // 檢查是否有重覆編號
    const isDuplicate = assets.some(a => a.code.toUpperCase() === cleanCode && isAssetForSelectedBranch(a.branchId));
    if (isDuplicate) {
      notify(`資產編號 ${cleanCode} 在此校已存在，請使用不同編號`, 'error');
      return;
    }

    let finalName = formName.trim();
    if (formType === 'kit') {
      if (!formKitItemId) {
        notify('請選擇對應的庫存教材套件', 'error');
        return;
      }
      const matchedItem = items.find(i => i.id === formKitItemId);
      finalName = matchedItem ? `${matchedItem.name} (教材Demo)` : '教材Demo教具';
    } else {
      finalName = `${formBrand.trim()} ${formModel.trim()}`.trim() || '自訂電腦';
    }

    const finalLocation = formLocationSelect === 'other' ? formLocationCustom.trim() : formLocationSelect;
    if (!finalLocation) {
      notify('請選擇或輸入現時所在地點', 'error');
      return;
    }

    // 處理庫存轉 Demo 扣減庫存
    if (formType === 'kit' && formConvertFromStock) {
      const currentStock = stocks?.find(s => s.branchId === selectedViewBranchId && s.itemId === formKitItemId);
      const currentQty = currentStock ? currentStock.quantity : 0;
      if (currentQty < 1) {
        notify(`該教材在此校量不足 (目前存量: ${currentQty})，無法完成庫存轉 Demo 扣減`, 'error');
        return;
      }

      const finalQty = currentQty - 1;

      // 1. 更新資料庫 stocks 表
      const { data: changedStock, error: stockError } = await supabase
        .from('stocks').update({ quantity: finalQty })
        .eq('branch_id', selectedViewBranchId).eq('item_id', formKitItemId)
        .eq('quantity', currentQty).select('quantity');
      if (stockError || !changedStock || changedStock.length !== 1) {
        addNeedsReviewRef.current = true;
        notify('未能確認庫存扣減，或庫存已被其他操作修改。請重新整理核對後再操作，勿重複扣貨。', 'error');
        return;
      }
      stockConvertedRef.current = true;

      // A stock deduction and its ledger are separate legacy transactions.
      // Stop visibly on a partial failure; never report the entire conversion as saved.
      const movementResult = await safeSupabaseInsert('stock_movements', [{
        id: `MOV-${crypto.randomUUID()}`, date: getNowTimestamp(),
        operator: user.username, branch_id: selectedViewBranchId,
        item_id: formKitItemId, type: 'Distribution', change: -1,
        result_qty: finalQty, note: `庫存轉 Demo: 資產外編 ${cleanCode}`,
      }]);
      if (movementResult.error) throw movementResult.error;

      // 3. 同步記憶體內的 stocks 狀態
      if (setStocks && stocks) {
        const nextStocks = stocks.map(s => {
          if (s.branchId === selectedViewBranchId && s.itemId === formKitItemId) {
            return { ...s, quantity: finalQty };
          }
          return s;
        });
        const exists = stocks.some(s => s.branchId === selectedViewBranchId && s.itemId === formKitItemId);
        if (!exists) {
          nextStocks.push({ branchId: selectedViewBranchId, itemId: formKitItemId, quantity: finalQty });
        }
        setStocks(nextStocks);
      }
    }

    const newAsset: DemoAsset = {
      id: crypto.randomUUID(),
      code: cleanCode,
      name: finalName,
      type: formType,
      brand: formType === 'laptop' ? formBrand.trim() : undefined,
      model: formType === 'laptop' ? formModel.trim() : undefined,
      serialNumber: formType === 'laptop' ? formSerialNumber.trim() : undefined,
      status: (finalLocation === '未知' || finalLocation === 'unknown') ? 'unknown' : formStatus,
      notes: formNotes.trim(),
      branchId: selectedViewBranchId,
      currentLocation: finalLocation,
      updatedAt: getNowTimestamp(),
      updatedBy: user.fullName || user.username,
      expectedReturnDate: formExpectedReturnDate || undefined,
      qrCode: formQrCode.trim() || cleanCode
    };

    const newAllAssets = [newAsset, ...assets];
    if (!await persistAssetAction(newAllAssets, () =>
      safeSupabaseInsert('demo_assets', [mapAssetToDB(newAsset)])
    )) {
      addNeedsReviewRef.current = true;
      if (stockConvertedRef.current) notify('庫存已扣減，但資產登記未確認；請交管理員核對，勿再次扣貨。', 'error');
      return;
    }

    const logged = await recordAssetLog({
      assetId: newAsset.id,
      code: newAsset.code,
      fromLocation: '(新註冊資產)',
      toLocation: newAsset.currentLocation,
      fromStatus: 'available',
      toStatus: newAsset.status,
      notes: '初次登記資產（已配置專屬 QR 二維碼）。' + (newAsset.notes ? ` 備註: ${newAsset.notes}` : ''),
      operator: user.fullName || user.username
    });

    if (!logged) { addNeedsReviewRef.current = true; return; }
    stockConvertedRef.current = false;
    notify(`資產 ${cleanCode} 新增成功${formConvertFromStock ? '（已順利扣除一件現存庫存）' : ''}`, 'success');
    
    // Reset Form
    setFormCode('');
    setFormName('');
    setFormKitItemId('');
    setFormConvertFromStock(false);
    setFormBrand('');
    setFormModel('');
    setFormSerialNumber('');
    setFormNotes('');
    setFormQrCode('');
    setFormLocationSelect(branch.name);
    setFormLocationCustom('');
    setFormStatus('available');
    setFormExpectedReturnDate('');
    setIsAdding(false);
  };

  const handleAddAsset = async (event: React.FormEvent) => {
    event.preventDefault();
    if (addBusyRef.current || mutationBusyRef.current) return;
    if (addNeedsReviewRef.current) {
      notify('上次提交有未確認或部分完成步驟，請重新整理核對資產與庫存，勿再次提交。', 'error');
      return;
    }
    addBusyRef.current = true;
    try { await performAddAsset(event); }
    catch (error) {
      addNeedsReviewRef.current = true;
      handleSupabaseError(error, notify);
      if (stockConvertedRef.current) notify('庫存已扣減，後續步驟未完成；請管理員核對，勿重複提交。', 'error');
    } finally { addBusyRef.current = false; }
  };

  const handleDeleteAsset = (id: string, code: string) => {
    showModal({
      title: '確定刪除資產？',
      message: `此動作將永久移除資產紀錄 [${code}]，本校無法回復，是否繼續？`,
      confirmLabel: '確認刪除',
      onConfirm: async () => {
        const filtered = assets.filter(a => a.id !== id);
        if (!await persistAssetAction(filtered, () =>
          safeSupabaseDelete('demo_assets', 'id', id)
        )) return false;
        notify(`資產 [${code}] 已刪除`, 'success');
      }
    });
  };

  const runAssetMutation = async (action: () => Promise<any>) => {
    if (mutationBusyRef.current || addBusyRef.current) return false;
    mutationBusyRef.current = true;
    try { return await action(); }
    catch (error) { handleSupabaseError(error, notify); return false; }
    finally { mutationBusyRef.current = false; }
  };
  const handleUpdateAssetInline = (asset: DemoAsset) => runAssetMutation(() => performUpdateAssetInline(asset));
  const handleBatchReturnSelected = () => runAssetMutation(performBatchReturnSelected);
  const executeBatchLocationUpdate = () => runAssetMutation(performBatchLocationUpdate);

  const performUpdateAssetInline = async (updated: DemoAsset) => {
    const oldAsset = assets.find(a => a.id === updated.id);
    const oldLoc = oldAsset ? oldAsset.currentLocation : '';
    const oldStatus = oldAsset ? oldAsset.status : 'available';

    const isUnknownLoc = updated.currentLocation === '未知' || updated.currentLocation === 'unknown';
    const resolvedStatus = isUnknownLoc ? 'unknown' : updated.status;
    const finalAsset = { ...updated, status: resolvedStatus, updatedBy: user.fullName || user.username, updatedAt: getNowTimestamp() };

    const updatedList = assets.map(a => a.id === finalAsset.id ? finalAsset : a);
    if (!await persistAssetAction(updatedList, () =>
      safeSupabaseUpdate('demo_assets', mapAssetToDB(finalAsset), 'id', finalAsset.id)
    )) return false;
    // Log update action if there is indeed any change
    if (oldLoc !== finalAsset.currentLocation || oldStatus !== finalAsset.status || oldAsset?.notes !== finalAsset.notes || oldAsset?.name !== finalAsset.name) {
      if (!await recordAssetLog({
        assetId: finalAsset.id,
        code: finalAsset.code,
        fromLocation: oldLoc || '(新設立/未記錄)',
        toLocation: finalAsset.currentLocation,
        fromStatus: oldStatus,
        toStatus: finalAsset.status,
        notes: (finalAsset.notes || '').trim() || '日常資產資訊與行蹤修改',
        operator: user.fullName || user.username
      })) return false;
    }

    notify('資產更新成功', 'success');
    setEditingAsset(null);
    return true;
  };

  const performBatchReturnSelected = async () => {
    if (selectedReturnIds.length === 0) {
      notify('請先勾選要收回的資產項目', 'error');
      return;
    }

    const selectedAssets = assets.filter(a => selectedReturnIds.includes(a.id));
    if (selectedAssets.length === 0) {
      notify('選取的資產不存在或已失效', 'error');
      return;
    }

    setLoading(true);
    try {
      const nowTs = getNowTimestamp();
      const operatorName = user.fullName || user.username;

      const updatedAssetsMap = new Map<string, DemoAsset>();
      const logsToRecord: Omit<DemoAssetLog, 'id' | 'timestamp'>[] = [];

      selectedAssets.forEach(asset => {
        const updatedAsset: DemoAsset = {
          ...asset,
          currentLocation: branch.name, // 收回應回到本分校
          expectedReturnDate: '', // 清空預計收回日期
          updatedAt: nowTs,
          updatedBy: operatorName
        };
        updatedAssetsMap.set(asset.id, updatedAsset);

        logsToRecord.push({
          assetId: asset.id,
          code: asset.code,
          fromLocation: asset.currentLocation || '(未記錄)',
          toLocation: branch.name,
          fromStatus: asset.status,
          toStatus: asset.status,
          notes: '個別勾選並點收收回至分校',
          operator: operatorName
        });
      });

      for (const asset of selectedAssets) {
        const updated = updatedAssetsMap.get(asset.id)!;
        const result = await safeSupabaseUpdate('demo_assets', mapAssetToDB(updated), 'id', asset.id);
        if (result.error) throw result.error;
        setAssets(previous => previous.map(row => row.id === asset.id ? updated : row));
        const log = logsToRecord.find(row => row.assetId === asset.id)!;
        if (!await recordAssetLog(log)) throw new Error('資產已更新，但日誌未確認。');
      }

      notify(`已成功將勾選選取的 ${selectedAssets.length} 項物資點收收回至本分校（${branch.name}）！`, 'success');
      setSelectedReturnIds([]); // 清空勾選
      
      // 觸發自定義事件更新外層
      window.dispatchEvent(new CustomEvent('demo-assets-updated'));
    } catch (e: any) {
      console.error('Batch return failed:', e);
      notify('批量點收未全部完成，請重新整理核對已完成項目；不要直接重送整批。', 'error');
    } finally {
      setLoading(false);
    }
  };

  // ----------------------------------------------------------------------
  // Barcode Camera Scanner Management (html5-qrcode)
  // ----------------------------------------------------------------------
  const startCameraScanner = async () => {
    try {
      const devices = await Html5Qrcode.getCameras();
      if (!devices || devices.length === 0) {
        notify('未偵測到任何相機裝置', 'error');
        return;
      }

      setCameras(devices);
      // 偏向使用後置(環境)相機
      const backCam = devices.find(d => 
        d.label.toLowerCase().includes('back') || 
        d.label.toLowerCase().includes('environment') || 
        d.label.toLowerCase().includes('後置')
      );
      const activeId = backCam ? backCam.id : devices[0].id;
      setSelectedCameraId(activeId);
      setScanning(true);

      // 延時等待DOM節點完成渲染後掛載 Html5Qrcode
      setTimeout(() => {
        const scanner = new Html5Qrcode('scanner-view-element', {
          formatsToSupport: [
            Html5QrcodeSupportedFormats.QR_CODE
          ],
          verbose: false
        });
        html5QrcodeRef.current = scanner;
        
        scanner.start(
          activeId,
          {
            fps: 24, // 提高幀率使動態偵測更加迅速
            qrbox: (width, height) => {
              // 針對 QR Code 二維碼最佳化的正方形掃描框 (約 65% 的螢幕短邊)，最大 250px
              const scanSize = Math.min(width, height) * 0.65;
              const boxWidth = Math.min(scanSize, 250);
              return { width: boxWidth, height: boxWidth };
            },
            experimentalFeatures: {
              useBarCodeDetectorIfSupported: true // 啟用瀏覽器原生快速硬體解碼支援（Shape Detection API）
            },
            videoConstraints: {
              deviceId: activeId,
              width: { min: 640, ideal: 1280, max: 1920 },
              height: { min: 480, ideal: 720, max: 1080 }
            }
          } as any,
          (decodedText) => {
            handleOnScanned(decodedText);
          },
          () => {
            // 忽略靜默對焦警報
          }
        ).catch(err => {
          console.error('Html5Qrcode scanner failed to initialize:', err);
          notify('啟動相機失败，請檢查網頁相機權限。', 'error');
          setScanning(false);
        });
      }, 300);

    } catch (e) {
      console.error(e);
      notify('相機授權失敗。請確認是否開啟網頁鏡頭存取權。', 'error');
    }
  };

  const stopCameraScanner = async () => {
    if (html5QrcodeRef.current && html5QrcodeRef.current.isScanning) {
      try {
        await html5QrcodeRef.current.stop();
      } catch (err) {
        console.error(err);
      }
    }
    setScanning(false);
    html5QrcodeRef.current = null;
  };

  const handleOnScanned = (scannedVal: string) => {
    const cleanCode = scannedVal.trim().toUpperCase();
    if (!cleanCode) return;

    // 播放音效
    playBeep();

    setScannedCodes(prev => {
      if (prev.includes(cleanCode)) {
        notify(`已重複掃描資產: ${cleanCode}`, 'warning');
        return prev;
      }
      notify(`掃描成功: ${cleanCode}`, 'success');
      return [...prev, cleanCode];
    });
  };

  const changeCamera = async (deviceId: string) => {
    setSelectedCameraId(deviceId);
    if (html5QrcodeRef.current) {
      await html5QrcodeRef.current.stop();
      html5QrcodeRef.current.start(
        deviceId,
        {
          fps: 24,
          qrbox: (w, h) => {
            const scanSize = Math.min(w, h) * 0.65;
            const boxWidth = Math.min(scanSize, 250);
            return { width: boxWidth, height: boxWidth };
          },
          experimentalFeatures: {
            useBarCodeDetectorIfSupported: true
          },
          videoConstraints: {
            deviceId: deviceId,
            width: { min: 640, ideal: 1280, max: 1920 },
            height: { min: 480, ideal: 720, max: 1080 }
          }
        } as any,
        (decodedText) => handleOnScanned(decodedText),
        () => {}
      );
    }
  };

  useEffect(() => {
    return () => {
      // Cleanup scanner on unmount
      if (html5QrcodeRef.current && html5QrcodeRef.current.isScanning) {
        html5QrcodeRef.current.stop().catch(console.error);
      }
    };
  }, []);

  // ----------------------------------------------------------------------
  // Batch updates workflow
  // ----------------------------------------------------------------------
  const performBatchLocationUpdate = async () => {
    // 彙整 textarea 中的輸入 + 掃描所得的資產
    const textCodes = batchCodesInput
      .split(/[\s,，\n]+/) // 兼容 空白、引號、逗號、換行分割
      .map(c => c.trim().toUpperCase())
      .filter(Boolean);

    const mergedCodes = Array.from(new Set([...textCodes, ...scannedCodes]));

    if (mergedCodes.length === 0) {
      notify('請輸入或掃描至少一個資產/電腦編號', 'error');
      return;
    }

    if (!batchNewLocation.trim()) {
      notify('請輸入或選擇新的現時行蹤/位置', 'error');
      return;
    }

    // 只更新屬於當前切換校區的資產
    const targetAssets = assets.filter(a => 
      isAssetForSelectedBranch(a.branchId) && 
      (mergedCodes.includes(a.code.toUpperCase()) || 
       (a.serialNumber && mergedCodes.includes(a.serialNumber.toUpperCase())) ||
       (a.qrCode && mergedCodes.includes(a.qrCode.toUpperCase())))
    );

    if (targetAssets.length === 0) {
      notify('在此校區資料庫中找不到相符合的資產編號或 Serial Number', 'error');
      return;
    }

    const updatedTime = getNowTimestamp();
    const updatedOperator = user.fullName || user.username;

    const isUnknownLoc = batchNewLocation.trim() === '未知' || batchNewLocation.trim() === 'unknown';

    const updatedFullList = assets.map(a => {
      const match = targetAssets.find(t => t.id === a.id);
      if (match) {
        const updatedObj: DemoAsset = {
          ...a,
          currentLocation: batchNewLocation.trim(),
          updatedAt: updatedTime,
          updatedBy: updatedOperator
        };
        if (isUnknownLoc) {
          updatedObj.status = 'unknown';
        } else if (batchStatusUpdate !== 'none') {
          updatedObj.status = batchStatusUpdate;
        }
        if (batchNotesUpdate.trim()) {
          updatedObj.notes = batchNotesUpdate.trim();
        }
        if (batchExpectedReturnDate) {
          updatedObj.expectedReturnDate = batchExpectedReturnDate;
        }
        return updatedObj;
      }
      return a;
    });

    try {
    // Submit each mutation once, and stop at the first unconfirmed result.
    for (const tgt of targetAssets) {
      const payload: Partial<DemoAsset> = {
        currentLocation: batchNewLocation.trim(),
        updatedAt: updatedTime,
        updatedBy: updatedOperator
      };
      if (isUnknownLoc) {
        payload.status = 'unknown';
      } else if (batchStatusUpdate !== 'none') {
        payload.status = batchStatusUpdate;
      }
      if (batchNotesUpdate.trim()) {
        payload.notes = batchNotesUpdate.trim();
      }
      if (batchExpectedReturnDate) {
        payload.expectedReturnDate = batchExpectedReturnDate;
      }

      const result = await safeSupabaseUpdate('demo_assets', mapAssetToDB({ ...tgt, ...payload } as DemoAsset), 'id', tgt.id);
      if (result.error) throw result.error;
      setAssets(previous => previous.map(row => row.id === tgt.id ? { ...tgt, ...payload } : row));

      if (!await recordAssetLog({
        assetId: tgt.id,
        code: tgt.code,
        fromLocation: tgt.currentLocation || '(未記錄)',
        toLocation: batchNewLocation.trim(),
        fromStatus: tgt.status,
        toStatus: isUnknownLoc ? 'unknown' : (batchStatusUpdate !== 'none' ? batchStatusUpdate : tgt.status),
        notes: `批次修改更動。` + (batchNotesUpdate.trim() ? `備註: ${batchNotesUpdate.trim()}` : ''),
        operator: updatedOperator
      })) throw new Error('資產已更新，但日誌未確認。');
    }

    } catch (error) {
      handleSupabaseError(error, notify);
      notify('批次修改未全部完成，輸入已保留。請先重新整理核對已完成項目。', 'error');
      return;
    }

    setAssets(updatedFullList);
    saveLocalStorageAssets(updatedFullList);

    notify(`成功更新 ${targetAssets.length} 項資產之行蹤與狀態!`, 'success');

    // 成功重置
    setBatchCodesInput('');
    setScannedCodes([]);
    setBatchNotesUpdate('');
    setBatchExpectedReturnDate('');
    if (scanning) {
      await stopCameraScanner();
    }
  };

  // ----------------------------------------------------------------------
  // Import & Export Excel Flow
  // ----------------------------------------------------------------------
  const downloadImportTemplate = () => {
    const wb = XLSX.utils.book_new();
    
    // 說明分頁 (Instructions)
    const instructionHeaders = ['資料欄位', '是否必填', '填寫說明與範例'];
    const instructionRows = [
      ['資產類型', '必填', '填寫 "kit" (教材Demo) 或 "laptop" (電腦)'],
      ['資產編號', '必填', '唯一獨立編號，例如: DM-001, NB-102 等'],
      ['教具名稱 / 電腦品牌', '必填', '如果是教具,輸入套件名(如: AI智慧積木); 如果是電腦,輸入品牌(如: LENOVO)'],
      ['電腦型號', '電腦必填', '如果是電腦,請輸入型號(如: ThinkPad E14); 教材教具欄位留空'],
      ['電腦 Serial Number', '選填', '電腦序號 / 條碼碼，教具欄位可留空'],
      ['資產狀態', '必填', '填寫 "可用" 或 "不可用" (預設為可用)'],
      ['現時位置', '選填', '現存位置或行蹤 (例如: 沙田分校 / 借出中 - 某某中學)'],
      ['異常故障備註', '選填', '例如: "零件不齊", "螢幕損壞" 等細節備註']
    ];
    const instructionsWS = XLSX.utils.aoa_to_sheet([instructionHeaders, ...instructionRows]);

    // 實體資料填寫分頁 (Demo Assets Templates)
    const templateHeaders = [
      '資產類型 (kit / laptop)*',
      '資產編號 (例如: DM-001)*',
      '名稱或電腦品牌*',
      '型號 (電腦專用)',
      'Serial Number (電腦專用)',
      '資產狀態 (可用 / 不可用)*',
      '現時位置',
      '備註'
    ];
    const sampleRows = [
      ['kit', 'DM-001', 'Scratch編程感應教具盒', '', '', '可用', currentBranchName, '教具零件完整'],
      ['laptop', 'NB-001', 'ASUS', 'VivoBook Pro 15', 'KLA89201L00B', '不可用', '維修中心', '主機螢幕破裂']
    ];
    const templateWS = XLSX.utils.aoa_to_sheet([templateHeaders, ...sampleRows]);

    XLSX.utils.book_append_sheet(wb, instructionsWS, '填寫說明');
    XLSX.utils.book_append_sheet(wb, templateWS, '批次導入範本表');
    
    XLSX.writeFile(wb, `Center_Demo_Assets_Template_${selectedViewBranchId}.xlsx`);
    notify('導入範本下載成功', 'success');
  };

  const handleExcelImport = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    setImportProgress({
      step: 'reading',
      currentStepText: '正在讀取 Excel 活頁簿檔案...',
      percent: 15,
      totalRows: 0,
      validRows: 0,
      duplicates: 0
    });

    const reader = new FileReader();
    reader.onload = async (evt) => {
      try {
        await new Promise(resolve => setTimeout(resolve, 400));
        const bstr = evt.target?.result;
        const wb = XLSX.read(bstr, { type: 'binary' });
        
        // 默認读取第二張分頁 (範本表) 或第一張
        const sheetName = wb.SheetNames.find(n => n.includes('範本') || n.includes('template')) || wb.SheetNames[0];
        const ws = wb.Sheets[sheetName];
        const dataArr: any[] = XLSX.utils.sheet_to_json(ws, { header: 1 });

        if (dataArr.length <= 1) {
          setImportProgress(prev => prev ? { ...prev, step: 'failed', errorMessage: 'Excel 活頁簿中未偵測到任何有效的資產數據列。' } : null);
          notify('Excel中未偵測到資產資料列', 'error');
          return;
        }

        // Headers 是第 1 行
        const rows = dataArr.slice(1);
        const totalRowsCount = rows.filter(r => r && r.length > 0 && r[0]).length;

        setImportProgress({
          step: 'validating',
          currentStepText: `進行欄位有效性審查與排重處理... (共偵測到 ${totalRowsCount} 筆項目)`,
          percent: 35,
          totalRows: totalRowsCount,
          validRows: 0,
          duplicates: 0
        });
        await new Promise(resolve => setTimeout(resolve, 450));

        let importedCount = 0;
        let duplicateCount = 0;
        
        const newAssetsToPersist: DemoAsset[] = [];
        const currentBranchCodeSet = new Set(assets.filter(a => isAssetForSelectedBranch(a.branchId)).map(a => a.code.toUpperCase()));

        for (const row of rows) {
          if (!row || row.length === 0 || !row[0]) continue; // 略過空白列

          const typeRaw = String(row[0]).trim().toLowerCase();
          const type: 'kit' | 'laptop' = (typeRaw === 'laptop' || typeRaw === '電腦') ? 'laptop' : 'kit';
          const code = String(row[1] || '').trim().toUpperCase();
          const nameOrBrand = String(row[2] || '').trim();
          const model = row[3] ? String(row[3]).trim() : '';
          const sn = row[4] ? String(row[4]).trim() : '';
          const loc = row[6] ? String(row[6]).trim() : currentBranchName;
          const statusRaw = String(row[5] || '可用').trim();
          const status: 'available' | 'unavailable' | 'unknown' = (loc === '未知' || loc === 'unknown') ? 'unknown' : (statusRaw === '不可用' || statusRaw === 'unavailable' || statusRaw === '損壞') ? 'unavailable' : (statusRaw === '未知' || statusRaw === 'unknown') ? 'unknown' : 'available';
          const notes = row[7] ? String(row[7]).trim() : '';

          if (!code) continue; // 必須要有獨立編號

          if (currentBranchCodeSet.has(code)) {
            duplicateCount++;
            continue; // 略過重複編號
          }

          const resolvedName = type === 'kit' ? nameOrBrand : `${nameOrBrand} ${model}`.trim() || '電腦';

          const newAsset: DemoAsset = {
            id: crypto.randomUUID(),
            code,
            name: resolvedName,
            type,
            brand: type === 'laptop' ? nameOrBrand : undefined,
            model: type === 'laptop' ? model : undefined,
            serialNumber: type === 'laptop' ? sn : undefined,
            status,
            notes,
            branchId: selectedViewBranchId,
            currentLocation: loc || currentBranchName,
            updatedAt: getNowTimestamp(),
            updatedBy: user.fullName || user.username
          };

          newAssetsToPersist.push(newAsset);
          currentBranchCodeSet.add(code);
          importedCount++;
        }

        if (newAssetsToPersist.length > 0) {
          // 下一步寫入 Data block
          setImportProgress({
            step: 'db_assets',
            currentStepText: `正在安全寫入雲端防護層主資料庫 (${importedCount} 筆資產)...`,
            percent: 65,
            totalRows: totalRowsCount,
            validRows: importedCount,
            duplicates: duplicateCount
          });
          await new Promise(resolve => setTimeout(resolve, 500));

          // 核心：一鍵批次大量插入，避免 individual loop 造成超時！
          const mappedDBAssets = newAssetsToPersist.map(mapAssetToDB);
          const { error: assetDbErr } = await safeSupabaseInsert('demo_assets', mappedDBAssets);
          
          if (assetDbErr) {
            console.error('Core batch assets insert error:', assetDbErr);
            throw new Error(`雲端資產資料庫寫入失敗: ${assetDbErr.message || assetDbErr.details}`);
          }

          // 下一步寫入 Logs block
          setImportProgress({
            step: 'db_logs',
            currentStepText: `正在批次登載所有新資產行蹤軌跡日誌...`,
            percent: 85,
            totalRows: totalRowsCount,
            validRows: importedCount,
            duplicates: duplicateCount
          });
          await new Promise(resolve => setTimeout(resolve, 450));

          const logPayloads = newAssetsToPersist.map(newA => ({
            id: crypto.randomUUID(),
            asset_id: newA.id,
            code: newA.code,
            from_location: '(Excel 批次導入)',
            to_location: newA.currentLocation,
            from_status: 'available',
            to_status: newA.status,
            notes: '透過 Excel 匯入建立。' + (newA.notes ? ` 備註: ${newA.notes}` : ''),
            operator: user.fullName || user.username,
            timestamp: getNowTimestamp()
          }));

          const { error: logsDbErr } = await safeSupabaseInsert('demo_asset_logs', logPayloads);
          if (logsDbErr) {
            await loadAssets(false);
            throw new Error('資產已新增，但匯入日誌未確認；請核對，勿重新匯入同一批資料。');
          }

          // 讀取刷新
          const mergedAll = [...newAssetsToPersist, ...assets];
          setAssets(mergedAll);
          saveLocalStorageAssets(mergedAll);

          // 觸發自定義事件更新外層
          window.dispatchEvent(new CustomEvent('demo-assets-updated'));

          setImportProgress({
            step: 'completed',
            currentStepText: '批次資料庫導入成功！所有資料同步完畢。',
            percent: 100,
            totalRows: totalRowsCount,
            validRows: importedCount,
            duplicates: duplicateCount
          });

          notify(`導入完成! 成功新增 ${importedCount} 筆資產。 ${duplicateCount > 0 ? `略過 ${duplicateCount} 筆重複編號。` : ''}`, 'success');
        } else {
          setImportProgress({
            step: 'completed',
            currentStepText: '未填寫任何全新編號資產或全部與現有編號重複。',
            percent: 100,
            totalRows: totalRowsCount,
            validRows: 0,
            duplicates: duplicateCount
          });
          notify(`未新增任何項目。${duplicateCount > 0 ? `有 ${duplicateCount} 筆重複編號項目被跳過。` : ''}`, 'warning');
        }

      } catch (err: any) {
        console.error(err);
        setImportProgress(prev => prev ? { 
          ...prev, 
          step: 'failed', 
          errorMessage: err.message || '無效的 Excel 欄位格式或連線中斷。' 
        } : null);
        notify(err.message || '無法解析 Excel 檔案，請確保檔案格式正確。', 'error');
      }
    };
    reader.readAsBinaryString(file);
    // 重設 input
    e.target.value = '';
  };

  const exportCurrentAssetsToExcel = () => {
    const branchAssets = assets.filter(a => isAssetForSelectedBranch(a.branchId));
    if (branchAssets.length === 0) {
      notify('目前沒有資產紀錄可供導出', 'warning');
      return;
    }

    const headers = ['資產類型', '獨立資產編號', '名稱', '電腦品牌', '電腦型號', 'Serial Number', '資產狀態', '現時行蹤/位置', '最後更新時間', '更新人員', '異常與備註'];
    const rows = branchAssets.map(a => [
      a.type === 'kit' ? '教材Demo' : '電腦',
      a.code,
      a.name,
      a.brand || '--',
      a.model || '--',
      a.serialNumber || '--',
      a.status === 'available' ? '可用' : '不可用',
      a.currentLocation,
      a.updatedAt ? new Date(a.updatedAt).toLocaleString('zh-HK') : '--',
      a.updatedBy || '--',
      a.notes || '--'
    ]);

    const wb = XLSX.utils.book_new();
    const ws = XLSX.utils.aoa_to_sheet([headers, ...rows]);
    XLSX.utils.book_append_sheet(wb, ws, '分校教具與電腦目錄');
    XLSX.writeFile(wb, `Demo_Assets_Report_${selectedViewBranchId}_${new Date().toISOString().split('T')[0]}.xlsx`);
    notify('報告導出成功 (Excel)', 'success');
  };

  // ----------------------------------------------------------------------
  // Filter & Search computation
  // ----------------------------------------------------------------------
  const filteredAssets = useMemo(() => {
    let result = assets.filter(a => isAssetForSelectedBranch(a.branchId));

    // Type filter
    if (typeFilter !== 'all') {
      result = result.filter(a => a.type === typeFilter);
    }

    // Status filter
    if (statusFilter !== 'all') {
      result = result.filter(a => a.status === statusFilter);
    }

    // Search input
    if (search.trim()) {
      const q = search.trim().toLowerCase();
      result = result.filter(a => 
        a.code.toLowerCase().includes(q) ||
        a.name.toLowerCase().includes(q) ||
        (a.brand && a.brand.toLowerCase().includes(q)) ||
        (a.model && a.model.toLowerCase().includes(q)) ||
        (a.serialNumber && a.serialNumber.toLowerCase().includes(q)) ||
        a.currentLocation.toLowerCase().includes(q) ||
        (a.notes && a.notes.toLowerCase().includes(q))
      );
    }

    // Sort result
    result.sort((a, b) => {
      switch (sortBy) {
        case 'code_asc':
          return a.code.localeCompare(b.code, 'zh-HK', { numeric: true });
        case 'code_desc':
          return b.code.localeCompare(a.code, 'zh-HK', { numeric: true });
        case 'name_asc':
          return (a.name || '').localeCompare(b.name || '', 'zh-HK');
        case 'name_desc':
          return (b.name || '').localeCompare(a.name || '', 'zh-HK');
        case 'location_asc':
          return (a.currentLocation || '').localeCompare(b.currentLocation || '', 'zh-HK');
        case 'location_desc':
          return (b.currentLocation || '').localeCompare(a.currentLocation || '', 'zh-HK');
        case 'updated_desc':
          return new Date(b.updatedAt || 0).getTime() - new Date(a.updatedAt || 0).getTime();
        case 'updated_asc':
          return new Date(a.updatedAt || 0).getTime() - new Date(b.updatedAt || 0).getTime();
        case 'status_asc':
          return (a.status || '').localeCompare(b.status || '');
        case 'status_desc':
          return (b.status || '').localeCompare(a.status || '');
        default:
          return 0;
      }
    });

    return result;
  }, [assets, search, typeFilter, statusFilter, sortBy, selectedViewBranchId, isAssetForSelectedBranch]);

  const filteredKits = useMemo(() => {
    return filteredAssets.filter(a => a.type === 'kit');
  }, [filteredAssets]);

  const filteredLaptops = useMemo(() => {
    return filteredAssets.filter(a => a.type === 'laptop');
  }, [filteredAssets]);

  // Aggregate stats
  const stats = useMemo(() => {
    const list = assets.filter(a => isAssetForSelectedBranch(a.branchId));
    return {
      kits: list.filter(a => a.type === 'kit').length,
      laptops: list.filter(a => a.type === 'laptop').length,
      broken: list.filter(a => a.status === 'unavailable').length,
      available: list.filter(a => a.status === 'available').length,
      unknown: list.filter(a => a.status === 'unknown').length
    };
  }, [assets, selectedViewBranchId, isAssetForSelectedBranch]);

  const overdueCount = useMemo(() => {
    return assets.filter(a => {
      if (!isAssetForSelectedBranch(a.branchId)) return false;
      return a.expectedReturnDate ? isAssetOverdue(a.expectedReturnDate) : false;
    }).length;
  }, [assets, selectedViewBranchId, isAssetForSelectedBranch]);

  const handlePrintQr = () => {
    const printContent = document.getElementById("printable-qr-sticker-area");
    if (!printContent || !viewingQrAsset) return;
    const windowUrl = 'about:blank';
    const uniqueName = new Date().getTime();
    const printWindow = window.open(windowUrl, uniqueName.toString(), 'left=100,top=100,width=800,height=800');
    if (!printWindow) {
      notify("無法開啟列印視窗，請確認瀏覽器未封鎖彈出視窗", "error");
      return;
    }
    
    const svgHTML = printContent.querySelector("svg")?.outerHTML || '';

    printWindow.document.write(`
      <html>
        <head>
          <title>列印資產標籤 R0100 0913A - ${viewingQrAsset?.code}</title>
          <style>
            @page {
              size: 90mm 130mm;
              margin: 0mm;
            }
            @media print {
              body {
                -webkit-print-color-adjust: exact;
                print-color-adjust: exact;
                background-color: white !important;
                margin: 0 !important;
                padding: 0 !important;
              }
            }
            body {
              font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
              margin: 0;
              padding: 0;
              background-color: white;
              display: flex;
              align-items: center;
              justify-content: center;
              height: 100vh;
            }
            .sticker {
              width: 90mm;
              height: 130mm;
              padding: 6mm;
              box-sizing: border-box;
              display: flex;
              flex-direction: column;
              justify-content: space-between;
              align-items: stretch;
              background-color: white;
              position: relative;
            }
            .sticker-header {
              font-size: 15px;
              font-weight: 900;
              color: black;
              letter-spacing: 0.5px;
              text-align: center;
              margin-top: 2px;
              text-transform: uppercase;
            }
            .sticker-sub-header {
              font-size: 9px;
              font-weight: bold;
              color: #444;
              letter-spacing: 0.5px;
              text-align: center;
              margin-top: 1px;
            }
            .divider {
              border-top: 2.5px solid black;
              margin: 5px 0 8px 0;
            }
            .middle-box {
              display: flex;
              flex-direction: row;
              align-items: center;
              gap: 4mm;
              flex: 1;
            }
            .qr-svg-holder {
              flex-shrink: 0;
              display: flex;
              align-items: center;
              justify-content: center;
              border: 1.5px solid #000;
              padding: 4px;
              border-radius: 8px;
              background: #fff;
            }
            .qr-svg-holder svg {
              width: 32mm !important;
              height: 32mm !important;
              display: block;
            }
            .info-details {
              flex: 1;
              display: flex;
              flex-direction: column;
              gap: 4px;
              text-align: left;
            }
            .asset-code-badge {
              background-color: black;
              color: white;
              font-size: 14px;
              font-weight: 900;
              font-family: monospace;
              padding: 3px 6px;
              border-radius: 6px;
              text-align: center;
              margin-bottom: 5px;
              display: inline-block;
              letter-spacing: 0.5px;
            }
            .detail-row {
              font-size: 10px;
              color: #222;
              line-height: 1.35;
              font-weight: bold;
              white-space: nowrap;
              overflow: hidden;
              text-overflow: ellipsis;
              max-width: 44mm;
            }
            .label-heading {
              font-weight: 900;
              color: black;
              margin-right: 3px;
            }
            .footer-note {
              border-top: 1.5px solid black;
              font-size: 8px;
              font-weight: 800;
              color: #333;
              text-align: center;
              padding-top: 5px;
              margin-bottom: 2px;
              letter-spacing: 0.5px;
            }
          </style>
        </head>
        <body onload="window.print(); window.close();">
          <div class="sticker">
            <div>
              <div class="sticker-header">ICanCode Limited 資產標籤</div>
              <div class="sticker-sub-header">COMPUTER & MATERIAL ASSET TAG (R0100 0913A)</div>
              <div class="divider"></div>
            </div>
            
            <div class="middle-box">
              <div class="qr-svg-holder">
                ${svgHTML}
              </div>
              <div class="info-details">
                <div>
                  <span class="asset-code-badge">${viewingQrAsset.code}</span>
                </div>
                <div class="detail-row">
                  <span class="label-heading">名稱:</span>
                  ${viewingQrAsset.name}
                </div>
                <div class="detail-row">
                  <span class="label-heading">類型:</span>
                  ${viewingQrAsset.type === 'kit' ? '💡 教材 Demo' : '💻 電腦/平板'}
                </div>
                ${viewingQrAsset.brand ? `
                <div class="detail-row">
                  <span class="label-heading">品牌:</span>
                  ${viewingQrAsset.brand}
                </div>` : ''}
                ${viewingQrAsset.model ? `
                <div class="detail-row">
                  <span class="label-heading">型號:</span>
                  ${viewingQrAsset.model}
                </div>` : ''}
                ${viewingQrAsset.serialNumber ? `
                <div class="detail-row">
                  <span class="label-heading">S/N 序號:</span>
                  ${viewingQrAsset.serialNumber}
                </div>` : ''}
                <div class="detail-row">
                  <span class="label-heading">地點:</span>
                  ${viewingQrAsset.currentLocation}
                </div>
              </div>
            </div>

            <div class="footer-note">
              手機相機掃描 QR Code 可進行即時行蹤盤點
            </div>
          </div>
        </body>
      </html>
    `);
    printWindow.document.close();
  };

  const handlePrintAllQrR0100 = (assetsToPrint: DemoAsset[]) => {
    if (assetsToPrint.length === 0) {
      notify("目前清單中沒有任何資產項目可以列印標籤", "warning");
      return;
    }
    const windowUrl = 'about:blank';
    const uniqueName = new Date().getTime();
    const printWindow = window.open(windowUrl, uniqueName.toString(), 'left=100,top=100,width=850,height=850');
    if (!printWindow) {
      notify("無法開啟列印視窗，請確認瀏覽器未封鎖彈出視窗", "error");
      return;
    }

    // 將資產每 4 個切分成一頁（2x2 結構，共 4 格）
    const pages: DemoAsset[][] = [];
    for (let i = 0; i < assetsToPrint.length; i += 4) {
      pages.push(assetsToPrint.slice(i, i + 4));
    }

    let pagesHtml = '';
    pages.forEach((pageAssets, pIdx) => {
      pagesHtml += `<div class="a4-page">`;
      pageAssets.forEach(asset => {
        const hiddenQR = document.getElementById(`hidden-qr-${asset.id}`);
        const svgHTML = hiddenQR?.querySelector("svg")?.outerHTML || '';
        
        pagesHtml += `
          <div class="sticker">
            <div>
              <div class="sticker-header">ICanCode Limited 資產標籤</div>
              <div class="sticker-sub-header">COMPUTER & MATERIAL ASSET TAG (R0100 0913A)</div>
              <div class="divider"></div>
            </div>
            
            <div class="middle-box">
              <div class="qr-svg-holder">
                ${svgHTML || `<div style="font-size:10px;width:32mm;height:32mm;display:flex;align-items:center;justify-content:center;border:1px solid #ccc;">[QR CODE]</div>`}
              </div>
              <div class="info-details">
                <div>
                  <span class="asset-code-badge">${asset.code}</span>
                </div>
                <div class="detail-row" title="${asset.name}">
                  <span class="label-heading">名稱:</span>
                  ${asset.name}
                </div>
                <div class="detail-row">
                  <span class="label-heading">類型:</span>
                  ${asset.type === 'kit' ? '💡 教材 Demo' : '💻 電腦/平板'}
                </div>
                ${asset.brand ? `
                <div class="detail-row" title="${asset.brand}">
                  <span class="label-heading">品牌:</span>
                  ${asset.brand}
                </div>` : ''}
                ${asset.model ? `
                <div class="detail-row" title="${asset.model}">
                  <span class="label-heading">型號:</span>
                  ${asset.model}
                </div>` : ''}
                ${asset.serialNumber ? `
                <div class="detail-row" title="${asset.serialNumber}">
                  <span class="label-heading">S/N 序號:</span>
                  ${asset.serialNumber}
                </div>` : ''}
                <div class="detail-row" title="${asset.currentLocation}">
                  <span class="label-heading">地點:</span>
                  ${asset.currentLocation}
                </div>
              </div>
            </div>

            <div class="footer-note">
              手機相機掃描 QR Code 可進行即時行蹤盤點
            </div>
          </div>
        `;
      });

      // 補足不滿 4 格的空白格子，以維持 2x2 格局一致
      for (let fillerIdx = pageAssets.length; fillerIdx < 4; fillerIdx++) {
        pagesHtml += `<div class="sticker-placeholder"></div>`;
      }
      
      pagesHtml += `</div>`;
    });

    printWindow.document.write(`
      <html>
        <head>
          <title>批次列印資產標籤 - 共 ${assetsToPrint.length} 筆 (R0100 0913A 編排)</title>
          <style>
            @page {
              size: A4 portrait;
              margin: 0mm;
            }
            @media print {
              body {
                -webkit-print-color-adjust: exact;
                print-color-adjust: exact;
                background-color: white !important;
                margin: 0 !important;
                padding: 0 !important;
              }
              .a4-page {
                page-break-after: always;
                break-after: page;
                box-shadow: none !important;
              }
              .sticker {
                border: none !important;
              }
            }
            body {
              font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
              margin: 0;
              padding: 0;
              background-color: #f0f0f0;
              display: flex;
              flex-direction: column;
              align-items: center;
              justify-content: flex-start;
              gap: 10mm;
              padding-top: 10mm;
              padding-bottom: 10mm;
            }
            @media print {
              body {
                background-color: white;
                gap: 0;
                padding-top: 0;
                padding-bottom: 0;
              }
            }
            .a4-page {
              width: 210mm;
              height: 297mm;
              box-sizing: border-box;
              padding-top: 18.5mm;
              padding-bottom: 18.5mm;
              padding-left: 15mm;
              padding-right: 15mm;
              display: grid;
              grid-template-columns: 90mm 90mm;
              grid-template-rows: 130mm 130mm;
              column-gap: 0px;
              row-gap: 0px;
              background-color: white;
              box-shadow: 0 4px 10px rgba(0,0,0,0.15);
              page-break-after: always;
              break-after: page;
            }
            .sticker {
              width: 90mm;
              height: 130mm;
              padding: 6mm;
              box-sizing: border-box;
              display: flex;
              flex-direction: column;
              justify-content: space-between;
              align-items: stretch;
              background-color: white;
              position: relative;
              border: 1px dashed #ddd; /* 預覽用虛線 */
            }
            .sticker-placeholder {
              width: 90mm;
              height: 130mm;
              box-sizing: border-box;
              background-color: transparent;
            }
            .sticker-header {
              font-size: 15px;
              font-weight: 900;
              color: black;
              letter-spacing: 0.5px;
              text-align: center;
              margin-top: 2px;
              text-transform: uppercase;
            }
            .sticker-sub-header {
              font-size: 9px;
              font-weight: bold;
              color: #444;
              letter-spacing: 0.5px;
              text-align: center;
              margin-top: 1px;
            }
            .divider {
              border-top: 2.5px solid black;
              margin: 5px 0 8px 0;
            }
            .middle-box {
              display: flex;
              flex-direction: row;
              align-items: center;
              gap: 4mm;
              flex: 1;
            }
            .qr-svg-holder {
              flex-shrink: 0;
              display: flex;
              align-items: center;
              justify-content: center;
              border: 1.5px solid #000;
              padding: 4px;
              border-radius: 8px;
              background: #fff;
            }
            .qr-svg-holder svg {
              width: 32mm !important;
              height: 32mm !important;
              display: block;
            }
            .info-details {
              flex: 1;
              display: flex;
              flex-direction: column;
              gap: 4px;
              text-align: left;
            }
            .asset-code-badge {
              background-color: black;
              color: white;
              font-size: 14px;
              font-weight: 900;
              font-family: monospace;
              padding: 3px 6px;
              border-radius: 6px;
              text-align: center;
              margin-bottom: 5px;
              display: inline-block;
              letter-spacing: 0.5px;
            }
            .detail-row {
              font-size: 10px;
              color: #222;
              line-height: 1.35;
              font-weight: bold;
              white-space: nowrap;
              overflow: hidden;
              text-overflow: ellipsis;
              max-width: 44mm;
            }
            .label-heading {
              font-weight: 900;
              color: black;
              margin-right: 3px;
            }
            .footer-note {
              border-top: 1.5px solid black;
              font-size: 8px;
              font-weight: 800;
              color: #333;
              text-align: center;
              padding-top: 5px;
              margin-bottom: 2px;
              letter-spacing: 0.5px;
            }
          </style>
        </head>
        <body onload="window.print(); window.close();">
          ${pagesHtml}
        </body>
      </html>
    `);
    printWindow.document.close();
  };

  const handleExportMailMergeCSV = (assetsToExport: DemoAsset[]) => {
    if (assetsToExport.length === 0) {
      notify("目前清單中沒有任何資產項目可以導出", "warning");
      return;
    }

    // Prepare CSV data
    const headers = [
      "獨立編號_Code_",
      "名稱_Name_",
      "類型_Type_",
      "品牌_Brand_",
      "型號_Model_",
      "序號_SerialNumber_",
      "地點_Location_",
      "目前狀態_Status_",
      "故障備註_Notes_",
      "QR碼資料_QR_Data_",
      "QR碼圖片網址_QR_Code_Image_Url_"
    ];

    const rows = assetsToExport.map(asset => {
      const typeStr = asset.type === 'kit' ? '💡 教材 Demo' : '💻 電腦/平板';
      let statusStr = '可用';
      if (asset.status === 'unavailable') statusStr = '不可用';
      else if (asset.status === 'unknown') statusStr = '未知';

      const qrData = asset.qrCode || asset.code;
      const qrImageUrl = `https://api.qrserver.com/v1/create-qr-code/?size=200x200&data=${encodeURIComponent(qrData)}`;

      // Escape quotes for CSV values
      const escapeCSV = (val: string) => {
        if (val === null || val === undefined) return '';
        const str = String(val);
        if (str.includes(',') || str.includes('"') || str.includes('\n') || str.includes('\r')) {
          return `"${str.replace(/"/g, '""')}"`;
        }
        return str;
      };

      return [
        escapeCSV(asset.code),
        escapeCSV(asset.name),
        escapeCSV(typeStr),
        escapeCSV(asset.brand || ''),
        escapeCSV(asset.model || ''),
        escapeCSV(asset.serialNumber || ''),
        escapeCSV(asset.currentLocation || ''),
        escapeCSV(statusStr),
        escapeCSV(asset.notes || ''),
        escapeCSV(qrData),
        escapeCSV(qrImageUrl)
      ].join(',');
    });

    const csvContent = "\uFEFF" + [headers.join(','), ...rows].join('\n');
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.setAttribute("href", url);
    link.setAttribute("download", `ICanCode_Assets_MailMerge_${new Date().toISOString().slice(0, 10)}.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);

    setExportingAssetsList(assetsToExport);
    setShowMailMergeHelp(true);
    notify(`成功導出 ${assetsToExport.length} 筆資產資料庫！已為您開啟 Word 標籤合併列印教學`, "success");
  };

  return (
    <div className="space-y-6" id="demo_assets_root_page">
      {/* ---------------------------------------------------------------------- */}
      {/* HEADER SECTION WITH ACTIVE DATABASE SELECTOR */}
      {/* ---------------------------------------------------------------------- */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 bg-white dark:bg-dark-card p-6 rounded-3xl border dark:border-dark-border shadow-sm">
        <div className="space-y-1">
          <h2 className="text-xl font-black text-gray-900 dark:text-gray-100 font-sans tracking-tight flex items-center gap-2">
            <span>中心教具與電腦管理</span>
            <span className="px-2.5 py-1 rounded-full text-[10px] font-black uppercase tracking-wider bg-brand-blue/10 text-brand-blue animate-pulse">
              REAL-TIME SYNCED
            </span>
          </h2>
          <p className="text-xs text-gray-400 font-semibold font-sans">
            集中管理全港中心教材備用 Demo 與手提電腦/平板之最新在庫流向與外借日誌
          </p>
        </div>

        {/* Segmented Selector for Master; non-Master stays scoped to own branch */}
        {isMaster ? (
          <div className="flex flex-col sm:flex-row bg-gray-100/80 dark:bg-dark-bg p-1 rounded-2xl border dark:border-dark-border gap-1 max-w-full">
            {ASSETS_BRANCHES.map((b) => {
              const isActive = selectedViewBranchId === b.id;
              return (
                <button
                  key={b.id}
                  id={`db_switch_btn_${b.id}`}
                  onClick={() => {
                    setSelectedViewBranchId(b.id);
                    notify(`已切換至 ${b.name} 資料庫`, 'success');
                  }}
                  className={`flex items-center justify-center gap-1.5 px-4 py-2.5 rounded-xl text-xs font-black transition-all whitespace-nowrap ${
                    isActive
                      ? 'bg-brand-blue text-white shadow-md shadow-brand-blue/15 scale-102 font-bold'
                      : 'text-gray-500 hover:text-gray-800 dark:hover:text-gray-300'
                  }`}
                >
                  <div className={`w-2 h-2 rounded-full ${isActive ? 'bg-white animate-pulse' : 'bg-gray-300 dark:bg-gray-600'}`}></div>
                  <span>{b.name}</span>
                </button>
              );
            })}
          </div>
        ) : (
          <div className="inline-flex items-center gap-2 px-4 py-2.5 rounded-2xl bg-brand-blue/10 text-brand-blue text-xs font-black border border-brand-blue/20">
            <div className="w-2 h-2 rounded-full bg-brand-blue animate-pulse"></div>
            <span>{branch.name}</span>
          </div>
        )}
      </div>
      {/* ---------------------------------------------------------------------- */}
      {/* TOP STATS CARDS (Bento Style) */}
      {/* ---------------------------------------------------------------------- */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div id="stat_kits_card" className="bg-white dark:bg-dark-card p-6 rounded-3xl border dark:border-dark-border shadow-sm flex items-center justify-between group hover:scale-[1.02] transition-all">
          <div className="space-y-1">
            <p className="text-xs font-black text-gray-400 dark:text-gray-500 uppercase tracking-widest">教材教具 Demo</p>
            <p className="text-3xl font-black text-brand-blue tracking-tight">{stats.kits} <span className="text-xs font-bold text-gray-400">盒</span></p>
          </div>
          <div className="w-12 h-12 rounded-2xl bg-brand-blue/10 flex items-center justify-center text-brand-blue group-hover:scale-110 transition-transform">
            <Package className="w-6 h-6" />
          </div>
        </div>

        <div id="stat_laptops_card" className="bg-white dark:bg-dark-card p-6 rounded-3xl border dark:border-dark-border shadow-sm flex items-center justify-between group hover:scale-[1.02] transition-all">
          <div className="space-y-1">
            <p className="text-xs font-black text-gray-400 dark:text-gray-500 uppercase tracking-widest">平板與手提電腦</p>
            <p className="text-3xl font-black text-brand-teal tracking-tight">{stats.laptops} <span className="text-xs font-bold text-gray-400">部</span></p>
          </div>
          <div className="w-12 h-12 rounded-2xl bg-brand-teal/10 flex items-center justify-center text-brand-teal group-hover:scale-110 transition-transform">
            <Laptop className="w-6 h-6" />
          </div>
        </div>

        <div id="stat_available_card" className="bg-white dark:bg-dark-card p-6 rounded-3xl border dark:border-dark-border shadow-sm flex items-center justify-between group hover:scale-[1.02] transition-all">
          <div className="space-y-1">
            <p className="text-xs font-black text-gray-400 dark:text-gray-500 uppercase tracking-widest">妥善率 (可用營運中)</p>
            <p className="text-3xl font-black text-green-500 tracking-tight">
              {stats.available} <span className="text-xs font-bold text-gray-400">/ {stats.kits + stats.laptops}</span>
            </p>
          </div>
          <div className="w-12 h-12 rounded-2xl bg-green-500/10 flex items-center justify-center text-green-500 group-hover:scale-110 transition-transform">
            <ShieldCheck className="w-6 h-6" />
          </div>
        </div>

        <div id="stat_broken_card" className="bg-white dark:bg-dark-card p-6 rounded-3xl border dark:border-dark-border shadow-sm flex items-center justify-between group hover:scale-[1.02] transition-all">
          <div className="space-y-1">
            <p className="text-xs font-black text-gray-400 dark:text-gray-500 uppercase tracking-widest">損害(不可用) / 未知</p>
            <p className="text-3xl font-black text-brand-pink tracking-tight">
              {stats.broken} <span className="text-xs font-bold text-gray-400">損害</span>
              {stats.unknown > 0 && (
                <span className="text-lg font-black text-amber-500 ml-2">/ {stats.unknown} 未知</span>
              )}
            </p>
          </div>
          <div className="w-12 h-12 rounded-2xl bg-brand-pink/10 flex items-center justify-center text-brand-pink group-hover:scale-110 transition-transform">
            <AlertTriangle className="w-6 h-6 animate-pulse" />
          </div>
        </div>
      </div>

      {/* ---------------------------------------------------------------------- */}
      {/* TABS SELECTOR */}
      {/* ---------------------------------------------------------------------- */}
      <div className="flex flex-wrap gap-1.5 bg-white/50 dark:bg-dark-card/50 backdrop-blur-md p-1.5 rounded-2xl border dark:border-dark-border shadow-sm max-w-fit">
        <button 
          id="tab_list_btn"
          onClick={() => setActiveTab('list')} 
          className={`flex items-center gap-2 px-6 py-3 rounded-xl text-xs font-black tracking-widest uppercase transition-all ${activeTab === 'list' ? 'bg-brand-blue text-white shadow-md shadow-brand-blue/20' : 'text-gray-400 hover:text-gray-600 dark:hover:text-gray-200'}`}
        >
          <ClipboardList className="w-4 h-4" />
          <span>教具電腦清冊</span>
        </button>

        <button 
          id="tab_batch_btn"
          onClick={() => setActiveTab('batchUpdate')} 
          className={`flex items-center gap-2 px-6 py-3 rounded-xl text-xs font-black tracking-widest uppercase transition-all ${activeTab === 'batchUpdate' ? 'bg-brand-blue text-white shadow-md shadow-brand-blue/20' : 'text-gray-400 hover:text-gray-600 dark:hover:text-gray-200'}`}
        >
          <QrCode className="w-4 h-4" />
          <span>批量行蹤更新</span>
        </button>

        <button 
          id="tab_history_logs_btn"
          onClick={() => setActiveTab('historyLogs')} 
          className={`flex items-center gap-2 px-6 py-3 rounded-xl text-xs font-black tracking-widest uppercase transition-all ${activeTab === 'historyLogs' ? 'bg-brand-blue text-white shadow-md shadow-brand-blue/20' : 'text-gray-400 hover:text-gray-600 dark:hover:text-gray-200'}`}
        >
          <History className="w-4 h-4" />
          <span>行蹤更新紀錄</span>
        </button>

        <button 
          id="tab_expected_return_btn"
          onClick={() => setActiveTab('expectedReturn')} 
          className={`flex items-center gap-2 px-6 py-3 rounded-xl text-xs font-black tracking-widest uppercase transition-all ${activeTab === 'expectedReturn' ? 'bg-brand-blue text-white shadow-md shadow-brand-blue/20' : 'text-gray-400 hover:text-gray-600 dark:hover:text-gray-200'}`}
        >
          <Calendar className="w-4 h-4" />
          <span>預計收回物資</span>
          {overdueCount > 0 && (
            <span className="ml-1 px-1.5 py-0.5 bg-brand-pink text-white rounded-full text-[9px] font-black animate-pulse">
              {overdueCount}
            </span>
          )}
        </button>

        <button 
          id="tab_excel_btn"
          onClick={() => setActiveTab('importExport')} 
          className={`flex items-center gap-2 px-6 py-3 rounded-xl text-xs font-black tracking-widest uppercase transition-all ${activeTab === 'importExport' ? 'bg-brand-blue text-white shadow-md shadow-brand-blue/20' : 'text-gray-400 hover:text-gray-600 dark:hover:text-gray-200'}`}
        >
          <FileSpreadsheet className="w-4 h-4" />
          <span>批量匯入匯出</span>
        </button>
      </div>

      {/* ---------------------------------------------------------------------- */}
      {/* TAB SUB-CONTENT 1: DIRECTORY LIST */}
      {/* ---------------------------------------------------------------------- */}
      {activeTab === 'list' && (
        <div className="space-y-6" id="view_asset_directory">
          {/* SEARCH & FILTER GROUP */}
          <div className="flex flex-col lg:flex-row gap-4 items-center justify-between">
            <div className="flex flex-wrap items-center gap-3 w-full lg:w-auto">
              <div className="relative min-w-[250px] flex-1 lg:flex-none">
                <Search className="absolute left-4 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-400" />
                <input 
                  id="asset_search_input"
                  type="text" 
                  placeholder="搜尋編號,型號,序號,位置,備註..." 
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  className="w-full pl-11 pr-4 py-3 bg-white dark:bg-dark-card border dark:border-dark-border rounded-2xl text-xs focus:ring-2 focus:ring-brand-blue focus:border-brand-blue transition-all"
                />
              </div>

              <div className="min-w-[150px]">
                <CustomSelect 
                  value={typeFilter} 
                  onChange={(val) => setTypeFilter(val as any)} 
                  options={[
                    { value: 'all', label: '所有資產類型' },
                    { value: 'kit', label: '僅教材 Demo' },
                    { value: 'laptop', label: '僅電腦/平板' }
                  ]}
                />
              </div>

              <div className="min-w-[150px]">
                <CustomSelect 
                  value={statusFilter} 
                  onChange={(val) => setStatusFilter(val as any)} 
                  options={[
                    { value: 'all', label: '所有資產狀態' },
                    { value: 'available', label: '狀態: 可用' },
                    { value: 'unavailable', label: '狀態: 故障損壞' },
                    { value: 'unknown', label: '狀態: 未知' }
                  ]}
                />
              </div>

              <div className="min-w-[180px]">
                <CustomSelect 
                  value={sortBy} 
                  onChange={(val) => setSortBy(val)} 
                  options={[
                    { value: 'code_asc', label: '排序: 獨立編號 (小 → 大)' },
                    { value: 'code_desc', label: '排序: 獨立編號 (大 → 小)' },
                    { value: 'name_asc', label: '排序: 名稱 (A → Z)' },
                    { value: 'name_desc', label: '排序: 名稱 (Z → A)' },
                    { value: 'location_asc', label: '排序: 所在地點 (A → Z)' },
                    { value: 'location_desc', label: '排序: 所在地點 (Z → A)' },
                    { value: 'updated_desc', label: '排序: 更新時間 (新 → 舊)' },
                    { value: 'updated_asc', label: '排序: 更新時間 (舊 → 新)' },
                    { value: 'status_asc', label: '排序: 狀態 (可用優先)' },
                    { value: 'status_desc', label: '排序: 狀態 (不可用優先)' }
                  ]}
                />
              </div>
            </div>

            <div className="flex items-center gap-3 w-full lg:w-auto justify-end">
              <button 
                id="refresh_data_btn"
                onClick={() => loadAssets(true)} 
                className="p-3 text-brand-teal hover:bg-gray-100 dark:hover:bg-dark-card rounded-2xl hover:scale-105 transition-all border dark:border-dark-border"
                title="重新整理庫存資料"
              >
                <RefreshCw className={`w-5 h-5 ${loading ? 'animate-spin' : ''}`} />
              </button>

              <button 
                id="export_all_mailmerge_csv_btn"
                onClick={() => handleExportMailMergeCSV(filteredAssets)} 
                className="flex items-center gap-2 px-5 py-3.5 bg-brand-teal text-white rounded-2xl text-xs font-black shadow-lg shadow-brand-teal/20 hover:scale-105 active:scale-95 transition-all whitespace-nowrap"
                title="導出目前篩選的資產為 Excel/CSV 檔案，供 Word 合併列印標籤與動態二維碼"
              >
                <FileSpreadsheet className="w-4 h-4" />
                <span>導出標籤資料庫</span>
              </button>
              
              <button 
                id="trigger_add_assets_btn"
                onClick={() => setIsAdding(!isAdding)} 
                className="flex items-center gap-2 px-5 py-3.5 bg-brand-blue text-white rounded-2xl text-xs font-black shadow-lg shadow-brand-blue/20 hover:scale-105 active:scale-95 transition-all whitespace-nowrap"
              >
                {isAdding ? <X className="w-4 h-4" /> : <Plus className="w-4 h-4" />}
                <span>{isAdding ? '關閉新增' : '手動新增資產'}</span>
              </button>
            </div>
          </div>

          {/* ASSETS FORM BLOCK (Collapsible) */}
          {isAdding && (
            <div id="inline_add_asset_container" className="bg-white dark:bg-dark-card p-6 rounded-3xl border z-20 dark:border-dark-border shadow-xl space-y-4 animate-in fade-in slide-in-from-top-4 duration-300">
              <div className="flex items-center justify-between border-b pb-4 dark:border-dark-border">
                <h3 className="text-sm font-black text-gray-800 dark:text-gray-100 flex items-center gap-2">
                  <Plus className="w-4 h-4 text-brand-blue" />
                  <span>新增資產或電腦登記</span>
                </h3>
                <div className="flex bg-gray-100 dark:bg-dark-bg p-1 rounded-xl">
                  <button 
                    id="form_select_kit"
                    type="button"
                    onClick={() => setFormType('kit')} 
                    className={`px-4 py-1.5 rounded-lg text-xs font-black transition-all ${formType === 'kit' ? 'bg-white dark:bg-dark-bg text-brand-blue shadow-sm' : 'text-gray-400 hover:text-gray-600'}`}
                  >
                    教材 Demo
                  </button>
                  <button 
                    id="form_select_laptop"
                    type="button"
                    onClick={() => setFormType('laptop')} 
                    className={`px-4 py-1.5 rounded-lg text-xs font-black transition-all ${formType === 'laptop' ? 'bg-white dark:bg-dark-bg text-brand-blue shadow-sm' : 'text-gray-400 hover:text-gray-600'}`}
                  >
                    電腦/平板
                  </button>
                </div>
              </div>

              <form onSubmit={handleAddAsset} className="grid grid-cols-1 md:grid-cols-3 gap-4" id="add_asset_form">
                <div>
                  <label className="block text-xs font-black text-gray-500 mb-2">獨立指定編號碼 (不重複)*</label>
                  <input 
                    id="form_code_input"
                    type="text" 
                    placeholder={formType === 'kit' ? '例如: DM-001' : '例如: NB-001'}
                    value={formCode}
                    onChange={(e) => setFormCode(e.target.value)}
                    className="w-full px-4 py-2.5 bg-gray-50 dark:bg-dark-bg border dark:border-dark-border rounded-xl text-xs focus:ring-1 focus:ring-brand-blue"
                    required
                  />
                </div>

                {formType === 'kit' ? (
                  <>
                    <div className="md:col-span-1">
                      <label className="block text-xs font-black text-gray-500 mb-2">選擇對應的庫存教材套件*</label>
                      <CustomSelect 
                        value={formKitItemId}
                        onChange={(val) => {
                          setFormKitItemId(val);
                          const matched = items.find(i => i.id === val);
                          if (matched) setFormName(matched.name);
                        }}
                        options={[
                          { value: '', label: '請選擇一個教材種類...' },
                          ...materialItems.map(i => ({ value: i.id, label: i.name }))
                        ]}
                      />
                    </div>
                    <div className="flex items-center pt-6 pl-1 md:col-span-1">
                      <label className="relative flex items-center cursor-pointer select-none">
                        <input
                          id="form_convert_stock_checkbox"
                          type="checkbox"
                          checked={formConvertFromStock}
                          onChange={(e) => setFormConvertFromStock(e.target.checked)}
                          className="sr-only peer"
                        />
                        <div className="w-5 h-5 bg-gray-50 dark:bg-dark-bg border dark:border-dark-border rounded-lg peer-checked:bg-brand-blue peer-checked:border-brand-blue transition-all flex items-center justify-center">
                          <svg className="w-3.5 h-3.5 text-white opacity-0 peer-checked:opacity-100 transition-opacity" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="3" d="M5 13l4 4L19 7" />
                          </svg>
                        </div>
                        <span className="ml-2.5 text-xs font-black text-gray-700 dark:text-gray-300">庫存轉 Demo</span>
                      </label>
                    </div>
                  </>
                ) : (
                  <>
                    <div>
                      <label className="block text-xs font-black text-gray-500 mb-2">電腦品牌 / 廠商*</label>
                      <input 
                        id="form_brand_input"
                        type="text" 
                        placeholder="例如: ASUS / LENOVO / HP"
                        value={formBrand}
                        onChange={(e) => setFormBrand(e.target.value)}
                        className="w-full px-4 py-2.5 bg-gray-50 dark:bg-dark-bg border dark:border-dark-border rounded-xl text-xs focus:ring-1 focus:ring-brand-blue"
                        required
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-black text-gray-500 mb-2">型號 (Model Specifications)*</label>
                      <input 
                        id="form_model_input"
                        type="text" 
                        placeholder="例如: ThinkPad E14 Gen 4"
                        value={formModel}
                        onChange={(e) => setFormModel(e.target.value)}
                        className="w-full px-4 py-2.5 bg-gray-50 dark:bg-dark-bg border dark:border-dark-border rounded-xl text-xs focus:ring-1 focus:ring-brand-blue"
                        required
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-black text-gray-500 mb-2">機器 Serial Number (S/N 序號)</label>
                      <input 
                        id="form_sn_input"
                        type="text" 
                        placeholder="可用於手機相機掃描行蹤"
                        value={formSerialNumber}
                        onChange={(e) => setFormSerialNumber(e.target.value)}
                        className="w-full px-4 py-2.5 bg-gray-50 dark:bg-dark-bg border dark:border-dark-border rounded-xl text-xs focus:ring-1 focus:ring-brand-blue"
                      />
                    </div>
                  </>
                )}

                <div>
                  <label className="block text-xs font-black text-gray-500 mb-2">初始存放位置 / 現時所在地點</label>
                  <CustomSelect 
                    id="form_location_select"
                    value={formLocationSelect} 
                    onChange={(val) => setFormLocationSelect(val)}
                    options={[
                      ...(branches || []).map(b => ({ value: b.name, label: b.name })),
                      { value: 'other', label: '其他 (請在下方輸入)' }
                    ]}
                  />
                  {formLocationSelect === 'other' && (
                    <div className="mt-2 text-left animate-in slide-in-from-top-1 duration-200">
                      <input 
                        id="form_location_custom_input"
                        type="text" 
                        placeholder="請輸入自訂所在地點"
                        value={formLocationCustom}
                        onChange={(e) => setFormLocationCustom(e.target.value)}
                        className="w-full mt-1.5 px-4 py-2.5 bg-gray-50 dark:bg-dark-bg border dark:border-dark-border rounded-xl text-xs focus:ring-1 focus:ring-brand-blue"
                        required
                      />
                    </div>
                  )}
                </div>

                <div>
                  <label className="block text-xs font-black text-gray-500 mb-2">資產可用狀態</label>
                  <CustomSelect 
                    value={formStatus} 
                    onChange={(val) => setFormStatus(val as any)}
                    options={[
                      { value: 'available', label: '可用 (狀態良好)' },
                      { value: 'unavailable', label: '不可用 (故障/毀損)' },
                      { value: 'unknown', label: '未知 (不詳)' }
                    ]}
                  />
                </div>

                <div>
                  <CustomDatePicker 
                    label="預計收回日期 (選填)"
                    value={formExpectedReturnDate}
                    onChange={setFormExpectedReturnDate}
                  />
                </div>

                <div>
                  <label className="block text-xs font-black text-gray-500 mb-2">專屬 QR Code (選填，留空與編號碼相同)</label>
                  <input
                    id="form_qr_code_input"
                    type="text"
                    placeholder="例如: QR-NB-001 (可不填)"
                    value={formQrCode}
                    onChange={(e) => setFormQrCode(e.target.value)}
                    className="w-full px-4 py-2.5 bg-gray-50 dark:bg-dark-bg border dark:border-dark-border rounded-xl text-xs focus:ring-1 focus:ring-brand-blue"
                  />
                </div>

                <div className="md:col-span-3">
                  <label className="block text-xs font-black text-gray-500 mb-2">異常備註 / 損壞故障說明 (選填)</label>
                  <input 
                    id="form_notes_input"
                    type="text" 
                    placeholder="例如：少了一顆馬達 / 缺少連線傳輸線 / 螢幕故障閃爍等..."
                    value={formNotes}
                    onChange={(e) => setFormNotes(e.target.value)}
                    className="w-full px-4 py-2.5 bg-gray-50 dark:bg-dark-bg border dark:border-dark-border rounded-xl text-xs focus:ring-1 focus:ring-brand-blue"
                  />
                </div>

                <div className="md:col-span-3 flex justify-end gap-3 mt-2">
                  <button 
                    id="form_cancel_btn"
                    type="button" 
                    onClick={() => setIsAdding(false)} 
                    className="px-5 py-2.5 bg-gray-100 hover:bg-gray-200 dark:bg-dark-bg text-gray-500 dark:text-gray-300 rounded-xl text-xs font-bold"
                  >
                    取消
                  </button>
                  <button 
                    id="form_submit_btn"
                    type="submit" 
                    className="px-6 py-2.5 bg-brand-blue hover:bg-brand-blue/95 text-white rounded-xl text-xs font-black flex items-center gap-2 shadow-md shadow-brand-blue/10"
                  >
                    <Plus className="w-4 h-4" />
                    <span>確認建立資產</span>
                  </button>
                </div>
              </form>
            </div>
          )}

          {/* ASSETS LIST TABS/TABLES SPLIT BY TYPE */}
          <div className="space-y-8" id="asset_catalogue_split_sections">
            {/* 1. KITS SECTION */}
            {(typeFilter === 'all' || typeFilter === 'kit') && (
              <div className="space-y-3.5" id="kits_section_container">
                <div className="flex items-center justify-between">
                  <span className="inline-flex items-center gap-2 px-3.5 py-1.5 bg-brand-blue/10 text-brand-blue text-xs font-black rounded-xl border border-brand-blue/25">
                    <Package className="w-4 h-4" />
                    <span>教材教具 Demo 清冊 ({filteredKits.length} 盒)</span>
                  </span>
                </div>
                
                <div className="bg-white dark:bg-dark-card rounded-3xl border dark:border-dark-border shadow-md overflow-hidden">
                  <div className="overflow-x-auto custom-scrollbar">
                    <table className="w-full text-left border-collapse" id="assets_kits_table">
                      <thead>
                        <tr className="bg-gray-50 dark:bg-dark-bg/50 text-[10px] font-black text-gray-400 dark:text-gray-500 uppercase tracking-widest border-b dark:border-dark-border">
                          <th className="px-6 py-4">獨立編號</th>
                          <th className="px-6 py-4">教具名稱</th>
                          <th className="px-6 py-4">現時行蹤/位置</th>
                          <th className="px-6 py-4 text-center">狀態</th>
                          <th className="px-6 py-4">備註</th>
                          <th className="px-6 py-4">更新時間與人員</th>
                          <th className="px-6 py-4 text-right">管理操作</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y dark:divide-dark-border text-xs">
                        {filteredKits.length === 0 ? (
                          <tr>
                            <td colSpan={7} className="px-6 py-12 text-center text-gray-400">
                              <div className="flex flex-col items-center justify-center space-y-2">
                                <Package className="w-8 h-8 opacity-40 animate-pulse text-brand-blue" />
                                <p className="font-bold text-gray-400">在此校找不到任何相符的教材教具紀錄</p>
                              </div>
                            </td>
                          </tr>
                        ) : (
                          filteredKits.map((asset) => (
                            <tr 
                              key={asset.id} 
                              className="hover:bg-gray-50/50 dark:hover:bg-dark-bg/30 transition-colors"
                              id={`asset_row_${asset.code}`}
                            >
                              {/* 獨立編號 */}
                              <td className="px-6 py-5.5 font-mono font-bold text-gray-900 dark:text-gray-100">
                                <button
                                  type="button"
                                  onClick={() => setViewingQrAsset(asset)}
                                  className="inline-flex items-center gap-1.5 px-2.5 py-1 bg-gray-100 hover:bg-gray-200 dark:bg-dark-bg hover:dark:bg-dark-bg/85 rounded-lg text-[11px] border dark:border-dark-border transition-all"
                                  title="點擊查看或列印 QR Code 標籤"
                                >
                                  <QrCode className="w-3.5 h-3.5 text-gray-400" />
                                  <span>{asset.code}</span>
                                </button>
                              </td>
                              {/* 教具名稱 */}
                              <td className="px-6 py-5.5">
                                <p className="font-semibold text-gray-800 dark:text-gray-200">{asset.name}</p>
                              </td>
                              {/* 行蹤位置 */}
                              <td className="px-6 py-5.5">
                                <div className="flex items-center gap-1.5 text-gray-700 dark:text-gray-300 font-bold">
                                  <MapPin className="w-3.5 h-3.5 text-brand-teal" />
                                  <span>{asset.currentLocation}</span>
                                </div>
                              </td>
                              {/* 狀態 */}
                              <td className="px-6 py-5.5 text-center">
                                {asset.status === 'available' ? (
                                  <span className="inline-flex items-center gap-1 px-2.5 py-0.5 text-[10px] font-black bg-green-500/10 text-green-500 rounded-full border border-green-500/15">
                                    <span className="w-1.5 h-1.5 rounded-full bg-green-500" />
                                    可用
                                  </span>
                                ) : asset.status === 'unavailable' ? (
                                  <span className="inline-flex items-center gap-1 px-2.5 py-0.5 text-[10px] font-black bg-brand-pink/10 text-brand-pink rounded-full border border-brand-pink/15">
                                    <span className="w-1.5 h-1.5 rounded-full bg-brand-pink animate-pulse" />
                                    不可用
                                  </span>
                                ) : (
                                  <span className="inline-flex items-center gap-1 px-2.5 py-0.5 text-[10px] font-black bg-amber-500/10 text-amber-600 rounded-full border border-amber-500/15">
                                    <span className="w-1.5 h-1.5 rounded-full bg-amber-500" />
                                    未知
                                  </span>
                                )}
                              </td>
                              {/* 備註 */}
                              <td className="px-6 py-5.5 text-gray-600 dark:text-gray-300 font-medium max-w-[180px] truncate" title={asset.notes || ''}>
                                {asset.notes || <span className="text-gray-300 dark:text-gray-500">--</span>}
                              </td>
                              {/* 更新時間與人員 */}
                              <td className="px-6 py-5.5 text-gray-400 text-[11px] font-medium">
                                <div className="space-y-0.5">
                                  <div className="flex items-center gap-1">
                                    <Clock className="w-3 h-3 text-gray-400" />
                                    <span>{asset.updatedAt ? new Date(asset.updatedAt).toLocaleDateString('zh-HK') : '--'}</span>
                                  </div>
                                  <p className="text-gray-500 text-[10px]">人員: {asset.updatedBy || '--'}</p>
                                </div>
                              </td>
                              {/* 行動 */}
                              <td className="px-6 py-5.5 text-right">
                                <div className="flex items-center justify-end space-x-1">
                                  <button 
                                    id={`qr_kit_btn_${asset.code}`}
                                    onClick={() => setViewingQrAsset(asset)}
                                    className="p-1.5 text-gray-400 hover:text-brand-teal rounded-lg hover:bg-gray-100 dark:hover:bg-dark-bg transition-colors"
                                    title="查看與列印專屬 QR Code"
                                  >
                                    <QrCode className="w-4 h-4 text-brand-teal" />
                                  </button>
                                  <button 
                                    id={`history_kit_btn_${asset.code}`}
                                    onClick={() => setSelectedHistoryAsset(asset)}
                                    className="p-1.5 text-gray-400 hover:text-brand-teal rounded-lg hover:bg-gray-100 dark:hover:bg-dark-bg transition-colors"
                                    title="行蹤更新紀錄"
                                  >
                                    <History className="w-4 h-4" />
                                  </button>
                                  <button 
                                    id={`edit_kit_btn_${asset.code}`}
                                    onClick={() => setEditingAsset(asset)}
                                    className="p-1.5 text-gray-400 hover:text-brand-blue rounded-lg hover:bg-gray-100 dark:hover:bg-dark-bg transition-colors"
                                    title="快速修改"
                                  >
                                    <Edit className="w-4 h-4" />
                                  </button>
                                  {isMaster && (
                                    <button 
                                      id={`delete_kit_btn_${asset.code}`}
                                      onClick={() => handleDeleteAsset(asset.id, asset.code)}
                                      className="p-1.5 text-gray-400 hover:text-red-500 rounded-lg hover:bg-red-500/5 transition-colors"
                                      title="永久刪除"
                                    >
                                      <Trash2 className="w-4 h-4" />
                                    </button>
                                  )}
                                </div>
                              </td>
                            </tr>
                          ))
                        )}
                      </tbody>
                    </table>
                  </div>
                </div>
              </div>
            )}

            {/* 2. LAPTOPS SECTION */}
            {(typeFilter === 'all' || typeFilter === 'laptop') && (
              <div className="space-y-3.5" id="laptops_section_container">
                <div className="flex items-center justify-between">
                  <span className="inline-flex items-center gap-2 px-3.5 py-1.5 bg-brand-teal/10 text-brand-teal text-xs font-black rounded-xl border border-brand-teal/25">
                    <Laptop className="w-4 h-4" />
                    <span>手提電腦 / 平板 營運清冊 ({filteredLaptops.length} 部)</span>
                  </span>
                </div>
                
                <div className="bg-white dark:bg-dark-card rounded-3xl border dark:border-dark-border shadow-md overflow-hidden">
                  <div className="overflow-x-auto custom-scrollbar">
                    <table className="w-full text-left border-collapse" id="assets_laptops_table">
                      <thead>
                        <tr className="bg-gray-50 dark:bg-dark-bg/50 text-[10px] font-black text-gray-400 dark:text-gray-500 uppercase tracking-widest border-b dark:border-dark-border">
                          <th className="px-6 py-4">獨立編號</th>
                          <th className="px-6 py-4">品牌</th>
                          <th className="px-6 py-4">結構型號</th>
                          <th className="px-6 py-4">S/N 序號</th>
                          <th className="px-6 py-4">現時行蹤/位置</th>
                          <th className="px-6 py-4 text-center">狀態</th>
                          <th className="px-6 py-4">備註</th>
                          <th className="px-6 py-4">更新時間與人員</th>
                          <th className="px-6 py-4 text-right">管理操作</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y dark:divide-dark-border text-xs">
                        {filteredLaptops.length === 0 ? (
                          <tr>
                            <td colSpan={9} className="px-6 py-12 text-center text-gray-400">
                              <div className="flex flex-col items-center justify-center space-y-2">
                                <Laptop className="w-8 h-8 opacity-40 animate-pulse text-brand-teal" />
                                <p className="font-bold text-gray-400">在此校找不到任何相符的電腦或平板紀錄</p>
                              </div>
                            </td>
                          </tr>
                        ) : (
                          filteredLaptops.map((asset) => (
                            <tr 
                              key={asset.id} 
                              className="hover:bg-gray-50/50 dark:hover:bg-dark-bg/30 transition-colors"
                              id={`asset_row_${asset.code}`}
                            >
                              {/* 獨立編號 */}
                              <td className="px-6 py-5.5 font-mono font-bold text-gray-900 dark:text-gray-100">
                                <button
                                  type="button"
                                  onClick={() => setViewingQrAsset(asset)}
                                  className="inline-flex items-center gap-1.5 px-2.5 py-1 bg-gray-100 hover:bg-gray-200 dark:bg-dark-bg hover:dark:bg-dark-bg/85 rounded-lg text-[11px] border dark:border-dark-border transition-all"
                                  title="點擊查看或列印 QR Code 標籤"
                                >
                                  <QrCode className="w-3.5 h-3.5 text-gray-400" />
                                  <span>{asset.code}</span>
                                </button>
                              </td>
                              {/* 品牌 */}
                              <td className="px-6 py-5.5 font-bold text-gray-800 dark:text-gray-200">
                                {asset.brand || '--'}
                              </td>
                              {/* 型號 */}
                              <td className="px-6 py-5.5 text-gray-700 dark:text-gray-300">
                                {asset.model || '--'}
                              </td>
                              {/* 序號 */}
                              <td className="px-6 py-5.5 font-mono font-bold text-brand-blue">
                                {asset.serialNumber || '--'}
                              </td>
                              {/* 行蹤位置 */}
                              <td className="px-6 py-5.5">
                                <div className="flex items-center gap-1.5 text-gray-700 dark:text-gray-300 font-bold">
                                  <MapPin className="w-3.5 h-3.5 text-brand-teal" />
                                  <span>{asset.currentLocation}</span>
                                </div>
                              </td>
                              {/* 狀態 */}
                              <td className="px-6 py-5.5 text-center">
                                {asset.status === 'available' ? (
                                  <span className="inline-flex items-center gap-1 px-2.5 py-0.5 text-[10px] font-black bg-green-500/10 text-green-500 rounded-full border border-green-500/15">
                                    <span className="w-1.5 h-1.5 rounded-full bg-green-500" />
                                    可用
                                  </span>
                                ) : asset.status === 'unavailable' ? (
                                  <span className="inline-flex items-center gap-1 px-2.5 py-0.5 text-[10px] font-black bg-brand-pink/10 text-brand-pink rounded-full border border-brand-pink/15">
                                    <span className="w-1.5 h-1.5 rounded-full bg-brand-pink animate-pulse" />
                                    不可用
                                  </span>
                                ) : (
                                  <span className="inline-flex items-center gap-1 px-2.5 py-0.5 text-[10px] font-black bg-amber-500/10 text-amber-600 rounded-full border border-amber-500/15">
                                    <span className="w-1.5 h-1.5 rounded-full bg-amber-500" />
                                    未知
                                  </span>
                                )}
                              </td>
                              {/* 備註 */}
                              <td className="px-6 py-5.5 text-gray-600 dark:text-gray-300 font-medium max-w-[180px] truncate" title={asset.notes || ''}>
                                {asset.notes || <span className="text-gray-300 dark:text-gray-500">--</span>}
                              </td>
                              {/* 更新時間與人員 */}
                              <td className="px-6 py-5.5 text-gray-400 text-[11px] font-medium">
                                <div className="space-y-0.5">
                                  <div className="flex items-center gap-1">
                                    <Clock className="w-3 h-3 text-gray-400" />
                                    <span>{asset.updatedAt ? new Date(asset.updatedAt).toLocaleDateString('zh-HK') : '--'}</span>
                                  </div>
                                  <p className="text-gray-500 text-[10px]">人員: {asset.updatedBy || '--'}</p>
                                </div>
                              </td>
                              {/* 行動 */}
                              <td className="px-6 py-5.5 text-right">
                                <div className="flex items-center justify-end space-x-1">
                                  <button 
                                    id={`qr_laptop_btn_${asset.code}`}
                                    onClick={() => setViewingQrAsset(asset)}
                                    className="p-1.5 text-gray-400 hover:text-brand-teal rounded-lg hover:bg-gray-100 dark:hover:bg-dark-bg transition-colors"
                                    title="查看與列印專屬 QR Code"
                                  >
                                    <QrCode className="w-4 h-4 text-brand-teal" />
                                  </button>
                                  <button 
                                    id={`history_laptop_btn_${asset.code}`}
                                    onClick={() => setSelectedHistoryAsset(asset)}
                                    className="p-1.5 text-gray-400 hover:text-brand-teal rounded-lg hover:bg-gray-100 dark:hover:bg-dark-bg transition-colors"
                                    title="行蹤更新紀錄"
                                  >
                                    <History className="w-4 h-4" />
                                  </button>
                                  <button 
                                    id={`edit_laptop_btn_${asset.code}`}
                                    onClick={() => setEditingAsset(asset)}
                                    className="p-1.5 text-gray-400 hover:text-brand-blue rounded-lg hover:bg-gray-100 dark:hover:bg-dark-bg transition-colors"
                                    title="快速修改"
                                  >
                                    <Edit className="w-4 h-4" />
                                  </button>
                                  {isMaster && (
                                    <button 
                                      id={`delete_laptop_btn_${asset.code}`}
                                      onClick={() => handleDeleteAsset(asset.id, asset.code)}
                                      className="p-1.5 text-gray-400 hover:text-red-500 rounded-lg hover:bg-red-500/5 transition-colors"
                                      title="永久刪除"
                                    >
                                      <Trash2 className="w-4 h-4" />
                                    </button>
                                  )}
                                </div>
                              </td>
                            </tr>
                          ))
                        )}
                      </tbody>
                    </table>
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* ---------------------------------------------------------------------- */}
      {/* TAB SUB-CONTENT 2: BATCH UPDATE LOCATIONS WITH BARCODE CAMERA */}
      {/* ---------------------------------------------------------------------- */}
      {activeTab === 'batchUpdate' && (
        <div className="space-y-6">
          {/* Banner to view logs */}
          <div className="bg-brand-blue/5 border border-brand-blue/10 rounded-3xl p-5 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 text-left">
            <div className="flex items-start gap-4">
              <div className="w-10 h-10 rounded-2xl bg-brand-blue/10 text-brand-blue flex items-center justify-center shrink-0">
                <History className="w-5.5 h-5.5" />
              </div>
              <div className="space-y-1">
                <h4 className="text-xs font-black text-gray-800 dark:text-gray-100">批量更動和歷史行蹤追蹤</h4>
                <p className="text-[11px] text-gray-500 font-medium">中心教具在分校、儲存庫、甚至是外部活動間的調撥與最新可用狀況變更，均有更動紀錄進行保存。</p>
              </div>
            </div>
            <button
              id="goto_history_from_batch_btn"
              onClick={() => setActiveTab('historyLogs')}
              className="px-5 py-2.5 bg-brand-blue hover:bg-brand-blue/90 text-white rounded-xl text-xs font-black transition-all flex items-center gap-1.5 self-end sm:self-auto shadow-lg shadow-brand-blue/15"
            >
              <span>翻查歷史行蹤變更紀錄 ➔</span>
            </button>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 font-sans" id="batch_update_panel">
          {/* CAMERA DISPLAYER ROW (Left column) */}
          <div className="lg:col-span-6 bg-white dark:bg-dark-card p-6 rounded-3xl border dark:border-dark-border shadow-md space-y-4">
            <div className="flex items-center justify-between border-b pb-4 dark:border-dark-border">
              <div className="space-y-0.5">
                <h3 className="text-sm font-black text-gray-800 dark:text-gray-100 flex items-center gap-2">
                  <Camera className="w-4 h-4 text-brand-teal" />
                  <span>手機相機 QR 二維碼掃描</span>
                </h3>
                <p className="text-xs text-gray-400">使用手機鏡頭快速掃描資產專屬 QR Code 二維碼。</p>
              </div>

              {!scanning ? (
                <button 
                  id="scanner_start_btn"
                  onClick={startCameraScanner} 
                  className="flex items-center gap-1.5 px-4 py-2 bg-brand-teal text-white rounded-xl text-xs font-black shadow-lg shadow-brand-teal/10 hover:scale-105 active:scale-95 transition-all"
                >
                  <Camera className="w-4 h-4" />
                  <span>啟用相機掃描</span>
                </button>
              ) : (
                <button 
                  id="scanner_stop_btn"
                  onClick={stopCameraScanner} 
                  className="flex items-center gap-1.5 px-4 py-2 bg-red-500 text-white rounded-xl text-xs font-black hover:scale-105 active:scale-95 transition-all"
                >
                  <X className="w-4 h-4" />
                  <span>關閉相機</span>
                </button>
              )}
            </div>

            {scanning && (
              <div className="space-y-4 animate-in fade-in duration-300" id="scanner_display_viewport">
                {/* 鏡頭切換選擇器 */}
                {cameras.length > 1 && (
                  <div className="flex items-center gap-2 bg-gray-50 dark:bg-dark-bg p-3 rounded-2xl border dark:border-dark-border">
                    <span className="text-xs font-black text-gray-400">切換鏡頭:</span>
                    <select 
                      id="scanner_camera_select"
                      value={selectedCameraId}
                      onChange={(e) => changeCamera(e.target.value)}
                      className="flex-1 text-xs bg-transparent focus:outline-none focus:ring-0 dark:text-gray-100"
                    >
                      {cameras.map((c) => (
                        <option key={c.id} value={c.id}>{c.label || `Camera ${c.id}`}</option>
                      ))}
                    </select>
                  </div>
                )}

                {/* 相機預覽外框 */}
                <div className="relative aspect-video rounded-3xl bg-black border-4 border-dashed border-brand-teal overflow-hidden flex items-center justify-center">
                  <div id="scanner-view-element" className="w-full h-full object-cover"></div>
                  {/* 紅色雷射瞄準線特效 */}
                  <div className="absolute inset-x-0 top-1/2 -translate-y-1/2 h-0.5 bg-red-500 shadow-md shadow-red-500/80 animate-pulse pointer-events-none z-10" />
                </div>
              </div>
            )}

            {/* 掃描快取資料 */}
            <div className="space-y-3" id="scanned_results_block">
              <div className="flex items-center justify-between">
                <h4 className="text-xs font-black text-gray-400">已掃描成功的資產清單 ({scannedCodes.length})</h4>
                {scannedCodes.length > 0 && (
                  <button 
                    id="clear_scanned_btn"
                    onClick={() => setScannedCodes([])} 
                    className="text-[10px] font-bold text-red-500 hover:underline"
                  >
                    全部清除
                  </button>
                )}
              </div>

              {scannedCodes.length === 0 ? (
                <div className="p-8 text-center text-gray-300 dark:text-gray-600 border border-dashed rounded-2xl">
                  <QrCode className="w-8 h-8 mx-auto mb-1 opacity-40" />
                  <p className="text-xs font-bold">等待掃描專屬 QR Code...</p>
                </div>
              ) : (
                <div className="flex flex-wrap gap-2 max-h-48 overflow-y-auto p-2 border rounded-2xl dark:border-dark-border bg-gray-50/50 dark:bg-dark-bg/25">
                  {scannedCodes.map((cd, index) => (
                    <span 
                      key={`${cd}-${index}`} 
                      className="inline-flex items-center gap-1 px-3 py-1.5 bg-brand-teal/10 text-brand-teal border border-brand-teal/20 font-bold rounded-xl text-xs font-mono"
                    >
                      {cd}
                      <button onClick={() => setScannedCodes(prev => prev.filter(p => p !== cd))} className="text-brand-teal hover:text-red-500">
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </span>
                  ))}
                </div>
              )}
            </div>
          </div>

          {/* BATCH ACTION CONTROLLER (Right column) */}
          <div className="lg:col-span-6 bg-white dark:bg-dark-card p-6 rounded-3xl border dark:border-dark-border shadow-md space-y-5">
            <h3 className="text-sm font-black text-gray-800 dark:text-gray-100 flex items-center gap-2 border-b pb-4 dark:border-dark-border">
              <History className="w-4 h-4 text-brand-blue" />
              <span>進行批量行蹤變更設定</span>
            </h3>

            {/* TEXTAREA INPUT */}
            <div className="space-y-2">
              <label className="block text-xs font-black text-gray-500">方法 1: 批量手動輸入資產編號 / 電腦編號碼</label>
              <textarea 
                id="batch_codes_textarea"
                rows={4}
                placeholder="在此輸入需要一併搬運的教具 DM-XXX 或電腦 NB-XXX。多個編號時，請使用逗號、逗點或換行隔開。例如:&#10;DM-001, DM-002&#10;NB-005"
                value={batchCodesInput}
                onChange={(e) => setBatchCodesInput(e.target.value)}
                className="w-full px-4 py-3 bg-gray-50 dark:bg-dark-bg border dark:border-dark-border rounded-2xl text-xs font-mono focus:ring-1 focus:ring-brand-blue"
              />
            </div>

            {/* DESTINATION SETTING */}
            <div className="space-y-3 p-4 bg-gray-50 dark:bg-dark-bg/40 rounded-2xl border dark:border-dark-border">
              <h4 className="text-xs font-black text-gray-500">現時行蹤與目的地指派*</h4>
              
              <div className="space-y-2">
                <input 
                  id="batch_location_input"
                  type="text" 
                  placeholder="輸入目的地：例如「培正中學」、「講師陳老師借出」、「維修中心」、「總部」"
                  value={batchNewLocation}
                  onChange={(e) => {
                    setBatchNewLocation(e.target.value);
                    setBatchLocationPreset('');
                  }}
                  className="w-full px-4 py-2.5 bg-white dark:bg-dark-card border dark:border-dark-border rounded-xl text-xs focus:ring-1 focus:ring-brand-blue"
                  required
                />
              </div>

              {/* QUICK PRESETS */}
              <div className="space-y-2">
                <p className="text-[10px] font-black text-gray-400 uppercase tracking-widest">快速預設目的地</p>
                <div className="flex flex-wrap gap-1.5">
                  {[branch.name, '總校/總部', '維修保養中', '到校課程 - 展示用途', '教師/司機借出', '報廢/退役'].map((p) => (
                    <button 
                      key={p}
                      id={`preset_btn_${p}`}
                      type="button" 
                      onClick={() => {
                        setBatchNewLocation(p);
                        setBatchLocationPreset(p);
                      }}
                      className={`px-3 py-1.5 rounded-lg text-[11px] font-bold transition-all border ${batchNewLocation === p ? 'bg-brand-blue text-white border-brand-blue' : 'bg-white dark:bg-dark-card text-gray-500 hover:text-gray-850 dark:border-dark-border'}`}
                    >
                      {p === branch.name ? '本分校' : p}
                    </button>
                  ))}
                </div>

                {/* Branch Selection Dropdown */}
                {branches && branches.length > 0 && (
                  <div className="flex items-center gap-2 mt-1 w-full pt-1">
                    <span className="text-[10px] font-black text-gray-400 uppercase tracking-widest whitespace-nowrap">分校快速指派:</span>
                    <select
                      id="batch_branch_select"
                      value={(branches.map(b => b.name).includes(batchNewLocation)) ? batchNewLocation : ""}
                      onChange={(e) => {
                        const val = e.target.value;
                        if (val) {
                          setBatchNewLocation(val);
                          setBatchLocationPreset(val);
                        }
                      }}
                      className="px-2.5 py-1.5 bg-white dark:bg-dark-card border dark:border-dark-border rounded-lg text-[11px] font-bold text-gray-750 dark:text-gray-300 focus:outline-none focus:ring-1 focus:ring-brand-blue flex-1"
                    >
                      <option value="">-- 選擇分校 --</option>
                      {branches.map((b) => (
                        <option key={b.id} value={b.name}>
                          {b.name}
                        </option>
                      ))}
                    </select>
                  </div>
                )}
              </div>

              {/* EXPECTED RETURN DATE FOR BATCH (Optional) */}
              <div className="pt-2">
                <CustomDatePicker 
                  label="預計收回日期" 
                  value={batchExpectedReturnDate} 
                  onChange={setBatchExpectedReturnDate} 
                />
              </div>
            </div>

            {/* ADVANCED STATUS BATCH CHANGE (Collapsible) */}
            <div className="space-y-3 p-4 bg-yellow-50/50 dark:bg-yellow-900/10 rounded-2xl border border-yellow-200/45 dark:border-yellow-900/20">
              <h4 className="text-xs font-black text-yellow-600 dark:text-yellow-400 flex items-center gap-1.5">
                <AlertTriangle className="w-4 h-4" />
                <span>批量修改資產狀態 (選填)</span>
              </h4>
              <div className="grid grid-cols-3 gap-3">
                <button 
                  id="batch_status_available"
                  type="button"
                  onClick={() => setBatchStatusUpdate(batchStatusUpdate === 'available' ? 'none' : 'available')}
                  className={`py-2 text-xs font-black rounded-lg border text-center transition-all ${batchStatusUpdate === 'available' ? 'bg-green-500 text-white border-green-500 shadow-md' : 'bg-white dark:bg-dark-card text-gray-500 hover:text-gray-700 dark:border-dark-border'}`}
                >
                  設定為「可用」
                </button>
                <button 
                  id="batch_status_unavailable"
                  type="button"
                  onClick={() => setBatchStatusUpdate(batchStatusUpdate === 'unavailable' ? 'none' : 'unavailable')}
                  className={`py-2 text-xs font-black rounded-lg border text-center transition-all ${batchStatusUpdate === 'unavailable' ? 'bg-brand-pink text-white border-brand-pink shadow-md' : 'bg-white dark:bg-dark-card text-gray-500 hover:text-gray-700 dark:border-dark-border'}`}
                >
                  設定為「不可用」
                </button>
                <button 
                  id="batch_status_unknown"
                  type="button"
                  onClick={() => setBatchStatusUpdate(batchStatusUpdate === 'unknown' ? 'none' : 'unknown')}
                  className={`py-2 text-xs font-black rounded-lg border text-center transition-all ${batchStatusUpdate === 'unknown' ? 'bg-amber-500 text-white border-amber-500 shadow-md' : 'bg-white dark:bg-dark-card text-gray-500 hover:text-gray-700 dark:border-dark-border'}`}
                >
                  設定為「未知」
                </button>
              </div>

              {batchStatusUpdate !== 'none' && (
                <div className="space-y-1 mt-2">
                  <label className="block text-[10px] font-black text-gray-400">異常備註說明</label>
                  <input 
                    id="batch_notes_input"
                    type="text" 
                    placeholder="若設定為不可用，請說明損壞或缺少原因..."
                    value={batchNotesUpdate}
                    onChange={(e) => setBatchNotesUpdate(e.target.value)}
                    className="w-full px-3 py-2 bg-white dark:bg-dark-card border dark:border-dark-border rounded-lg text-xs"
                  />
                </div>
              )}
            </div>

            {/* ACTIONS FOOTER */}
            <div className="flex justify-end pt-3">
              <button 
                id="execute_batch_btn"
                onClick={executeBatchLocationUpdate} 
                className="w-full py-3 bg-brand-blue hover:bg-brand-blue/95 text-white rounded-2xl text-xs font-black flex items-center justify-center gap-2 shadow-xl shadow-brand-blue/25 hover:scale-[1.01] active:scale-[0.99] transition-all"
              >
                <CheckCircle className="w-4.5 h-4.5" />
                <span>一鍵確認批量更新 ({Array.from(new Set([...batchCodesInput.split(/[\s,，\n]+/).filter(Boolean), ...scannedCodes])).length} 項變更)</span>
              </button>
            </div>
          </div>
        </div>
      </div>
      )}

      {/* ---------------------------------------------------------------------- */}
      {/* TAB SUB-CONTENT 3: BATCH EXCEL EXPORT & IMPORT */}
      {/* ---------------------------------------------------------------------- */}
      {activeTab === 'importExport' && (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-6" id="bulk_excel_panel">
          {/* UPLOAD PANEL */}
          <div className="bg-white dark:bg-dark-card p-6 rounded-3xl border dark:border-dark-border shadow-md space-y-6">
            <div className="space-y-1 border-b pb-4 dark:border-dark-border">
              <h3 className="text-sm font-black text-gray-800 dark:text-gray-100 flex items-center gap-2">
                <Upload className="w-4.5 h-4.5 text-brand-blue" />
                <span>批量 Excel 數據庫導入</span>
              </h3>
              <p className="text-xs text-gray-400">管理員可直接填寫 Excel 表格一次性灌入所有現有教具與電腦資產數據，防止手動新建繁瑣。</p>
            </div>

            {/* TEMPLATE DOWNS */}
            <div className="p-5 bg-brand-blue/5 border border-brand-blue/15 rounded-2xl flex items-center gap-4">
              <div className="w-12 h-12 bg-white dark:bg-dark-bg text-brand-blue border dark:border-dark-border rounded-xl flex items-center justify-center shadow-sm">
                <Download className="w-6 h-6" />
              </div>
              <div className="flex-1 space-y-1">
                <h4 className="text-xs font-black text-brand-blue">第 1 步：下載標準 Excel 格式範本</h4>
                <p className="text-[11px] text-gray-500 font-medium">包含教材 Demo、電腦 Laptop 欄位驗證和正確寫法教學範例。</p>
              </div>
              <button 
                id="dowload_template_btn"
                onClick={downloadImportTemplate} 
                className="px-4 py-2.5 bg-brand-blue hover:bg-brand-blue/95 text-white font-black text-xs rounded-xl transition-all"
              >
                下載範本
              </button>
            </div>

            {/* EXCEL PARSER */}
            <div className="space-y-4">
              {importProgress ? (
                <div id="excel-import-progress-panel" className="bg-gray-50/70 dark:bg-dark-bg/30 border dark:border-dark-border rounded-3xl p-6 space-y-5 relative animate-in fade-in zoom-in-95 duration-200">
                  <div className="flex items-center justify-between border-b pb-3 dark:border-dark-border">
                    <div className="flex items-center gap-2">
                      {importProgress.step === 'completed' ? (
                        <CheckCircle className="w-5 h-5 text-green-500" />
                      ) : importProgress.step === 'failed' ? (
                        <AlertTriangle className="w-5 h-5 text-brand-pink" />
                      ) : (
                        <Loader2 className="w-5 h-5 text-brand-blue animate-spin" />
                      )}
                      <span className="text-xs font-black text-gray-800 dark:text-gray-100">
                        {importProgress.step === 'completed' ? '導入完成' : importProgress.step === 'failed' ? '導入失敗' : '智慧資料匯入引擎運作中...'}
                      </span>
                    </div>
                    <span className="text-xs font-black text-brand-blue">{importProgress.percent}%</span>
                  </div>

                  {/* Progress Bar */}
                  <div className="w-full bg-gray-200 dark:bg-dark-bg rounded-full h-2.5 overflow-hidden">
                    <div 
                      className={`h-full transition-all duration-300 ${
                        importProgress.step === 'completed' ? 'bg-green-500' :
                        importProgress.step === 'failed' ? 'bg-red-500 animate-pulse' :
                        'bg-brand-blue'
                      }`}
                      style={{ width: `${importProgress.percent}%` }}
                    />
                  </div>

                  {/* Status/Step Messages */}
                  <div className="space-y-3 py-1">
                    <p className="text-xs font-bold text-gray-600 dark:text-gray-300 flex items-center gap-2">
                      {importProgress.step !== 'completed' && importProgress.step !== 'failed' && (
                        <Loader2 className="w-3.5 h-3.5 text-gray-400 animate-spin" />
                      )}
                      <span>{importProgress.currentStepText}</span>
                    </p>

                    {/* Step Breakdown */}
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-2 text-[11px] font-semibold text-gray-500 dark:text-gray-400 mt-2 bg-white/70 dark:bg-dark-card/30 p-3 rounded-xl border dark:border-dark-border">
                      <div className="flex items-center gap-2">
                        <span className={`w-2 h-2 rounded-full ${
                          ['reading', 'validating', 'db_assets', 'db_logs', 'completed'].includes(importProgress.step) ? 'bg-green-500' : 'bg-gray-300'
                        }`} />
                        <span>1. 讀取 Excel 檔案</span>
                      </div>
                      <div className="flex items-center gap-2">
                        <span className={`w-2 h-2 rounded-full ${
                          ['validating', 'db_assets', 'db_logs', 'completed'].includes(importProgress.step) ? 'bg-green-500' : 'bg-gray-300'
                        }`} />
                        <span>2. 資料有效性與防重篩選</span>
                      </div>
                      <div className="flex items-center gap-2">
                        <span className={`w-2 h-2 rounded-full ${
                          ['db_assets', 'db_logs', 'completed'].includes(importProgress.step) ? 'bg-green-500' : 'bg-gray-300'
                        }`} />
                        <span>3. 寫入雲端防護層主資料庫</span>
                      </div>
                      <div className="flex items-center gap-2">
                        <span className={`w-2 h-2 rounded-full ${
                          ['db_logs', 'completed'].includes(importProgress.step) ? 'bg-green-500' : 'bg-gray-300'
                        }`} />
                        <span>4. 同步與安全登載行蹤日誌</span>
                      </div>
                    </div>

                    {/* Statistics or Errors */}
                    {importProgress.step === 'completed' && (
                      <div className="p-3 bg-green-50/50 dark:bg-green-950/20 border border-green-200/40 rounded-xl space-y-1 animate-in slide-in-from-top-1">
                        <p className="text-xs font-black text-green-700 dark:text-green-400">📊 導入結果統計報告：</p>
                        <div className="grid grid-cols-3 gap-2 text-[10px] text-green-600 dark:text-green-300 font-bold">
                          <div>試算表總列數: <span className="font-extrabold text-sm">{importProgress.totalRows}</span></div>
                          <div>成功導入: <span className="font-extrabold text-sm text-green-700 dark:text-green-400">{importProgress.validRows}</span> 筆</div>
                          <div>重複跳過: <span className="font-extrabold text-sm">{importProgress.duplicates}</span> 筆</div>
                        </div>
                      </div>
                    )}

                    {importProgress.step === 'failed' && (
                      <div className="p-3 bg-red-50/60 dark:bg-red-950/20 border border-red-200/30 rounded-xl space-y-1 animate-in slide-in-from-top-1 text-xs">
                        <p className="font-black text-red-700 dark:text-red-400">❌ 導入過程遭系統駁回：</p>
                        <p className="font-medium text-red-600/90 dark:text-red-300/90">{importProgress.errorMessage}</p>
                      </div>
                    )}
                  </div>

                  <div className="flex justify-end pt-2 border-t dark:border-dark-border gap-2">
                    {/* Clear/Reset button */}
                    {(importProgress.step === 'completed' || importProgress.step === 'failed') && (
                      <button 
                        id="clear_import_progress_btn"
                        onClick={() => {
                          setImportProgress(null);
                          // Click directory tab to view changes
                          setActiveTab('list');
                        }}
                        className="px-4 py-2 bg-brand-blue hover:bg-brand-blue/95 text-white rounded-xl text-xs font-black transition-all shadow-md cursor-pointer"
                      >
                        {importProgress.step === 'completed' ? '返回並查看所有資產' : '關閉並重新嘗試'}
                      </button>
                    )}
                  </div>
                </div>
              ) : (
                <div className="border-2 border-dashed border-gray-200 dark:border-dark-border hover:border-brand-blue rounded-3xl p-8 text-center bg-gray-50/20 dark:bg-dark-bg/10 relative transition-all">
                  <input 
                    id="excel_file_uploader"
                    type="file" 
                    accept=".xlsx, .xls"
                    onChange={handleExcelImport}
                    className="absolute inset-0 w-full h-full opacity-0 cursor-pointer"
                  />
                  <div className="space-y-2 pointer-events-none">
                    <div className="w-12 h-12 bg-gray-100 dark:bg-dark-bg rounded-full flex items-center justify-center mx-auto text-gray-400">
                      <FileSpreadsheet className="w-6 h-6" />
                    </div>
                    <p className="text-xs font-black text-gray-700 dark:text-gray-200">點擊此處或拖入填妥的 Excel 進度表檔案</p>
                    <p className="text-[10px] text-gray-400">僅支援標準 Excel 工作表 (.xlsx 或 .xls 檔案格式)</p>
                  </div>
                </div>
              )}
            </div>

            <div className="p-4 bg-yellow-50/60 dark:bg-yellow-950/10 rounded-2xl border border-yellow-205/30 text-[11px] text-yellow-700 dark:text-yellow-400 space-y-1 font-medium">
              <p className="font-bold flex items-center gap-1"><AlertCircle className="w-3.5 h-3.5" /> 數據重合覆蓋保護須知：</p>
              <ul className="list-disc list-inside space-y-0.5 opacity-90">
                <li>「獨立編號 (例如: DM-001)」是系統辨識的唯一主鍵，若分校內已有同名編號則會被系統自動跳過，不進行覆蓋。</li>
                <li>導入資產將自動掛載在當前切換的「{branch.name}」視窗下運作。</li>
              </ul>
            </div>
          </div>

          {/* REPORT EXPORT PANEL */}
          <div className="bg-white dark:bg-dark-card p-6 rounded-3xl border dark:border-dark-border shadow-md space-y-6 flex flex-col justify-between">
            <div className="space-y-6">
              <div className="space-y-1 border-b pb-4 dark:border-dark-border">
                <h3 className="text-sm font-black text-gray-800 dark:text-gray-100 flex items-center gap-2">
                  <Download className="w-4.5 h-4.5 text-brand-teal" />
                  <span>分校清單報表與數據導出</span>
                </h3>
                <p className="text-xs text-gray-400">提供完整資產目錄匯出功能、供盤點紀錄及追蹤行蹤存擋。</p>
              </div>

              <div className="p-5 bg-brand-teal/5 border border-brand-teal/15 rounded-2xl flex items-center gap-4">
                <div className="w-12 h-12 bg-white dark:bg-dark-bg text-brand-teal border dark:border-dark-border rounded-xl flex items-center justify-center shadow-sm">
                  <FileSpreadsheet className="w-6 h-6" />
                </div>
                <div className="flex-1 space-y-1">
                  <h4 className="text-xs font-black text-brand-teal">導出當前庫存 Excel 報告</h4>
                  <p className="text-[11px] text-gray-500 font-medium">一鍵下載當前校區共 {assets.filter(a => isAssetForSelectedBranch(a.branchId)).length} 項資產與電腦的最新狀態、行蹤與備註時間表。</p>
                </div>
              </div>
            </div>

            <div className="pt-6">
              <button 
                id="export_excel_action_btn"
                onClick={exportCurrentAssetsToExcel} 
                className="w-full py-3.5 bg-gray-900 hover:bg-black dark:bg-gray-100 dark:text-gray-900 text-white rounded-2xl text-xs font-black flex items-center justify-center gap-2 shadow-lg transition-all"
              >
                <Download className="w-4 h-4" />
                <span>匯出分校 Demo 目錄 (Excel)</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ---------------------------------------------------------------------- */}
      {/* TAB SUB-CONTENT 4: DETAILED HISTORY LOGS */}
      {/* ---------------------------------------------------------------------- */}
      {activeTab === 'historyLogs' && (
        <div className="space-y-6 animate-in fade-in duration-200" id="history_logs_panel">
          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 bg-white dark:bg-dark-card p-6 rounded-3xl border dark:border-dark-border shadow-sm">
            <div className="space-y-1 text-left">
              <span className="inline-flex items-center gap-1.5 px-3 py-1 bg-brand-teal/10 text-brand-teal text-[10px] font-black rounded-lg border border-brand-teal/15 uppercase tracking-wider">
                <History className="w-3.5 h-3.5" />
                <span>系統安全與追蹤日誌</span>
              </span>
              <h3 className="text-base font-black text-gray-800 dark:text-gray-100">全中心教具與電腦行蹤變更日誌</h3>
              <p className="text-xs text-gray-400">完整追蹤不論是單一修改、批次更新、或是 Excel 批次導入時所產生的資產位置更動與可用狀態履歷紀錄。</p>
            </div>
            
            {/* Search Input */}
            <div className="relative min-w-[300px] w-full lg:w-auto">
              <Search className="absolute left-4 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-400" />
              <input 
                id="log_search_input"
                type="text" 
                placeholder="搜尋代號, 地點, 操作人員, 備註原因..." 
                value={logSearch}
                onChange={(e) => setLogSearch(e.target.value)}
                className="w-full pl-11 pr-10 py-3 bg-white dark:bg-dark-card border dark:border-dark-border rounded-2xl text-xs focus:ring-2 focus:ring-brand-blue focus:border-brand-blue transition-all"
              />
              {logSearch && (
                <button 
                  onClick={() => setLogSearch('')} 
                  className="absolute right-4 top-1/2 -translate-y-1/2 text-gray-405 hover:text-gray-750 dark:hover:text-gray-200"
                >
                  <X className="w-4 h-4" />
                </button>
              )}
            </div>
          </div>

          {/* Table list of logs */}
          <div className="bg-white dark:bg-dark-card rounded-3xl border dark:border-dark-border shadow-md overflow-hidden text-left">
            <div className="px-6 py-5 border-b dark:border-dark-border flex items-center justify-between bg-gray-50/50 dark:bg-dark-card/50">
              <div>
                <h4 className="text-xs font-black text-gray-800 dark:text-gray-100 tracking-wider">異動記錄明細流向</h4>
                <p className="text-[10px] text-gray-400">依更新時間倒序排列，新事件置頂。</p>
              </div>
              <span className="text-[11px] font-bold text-brand-teal bg-brand-teal/10 px-2.5 py-1 rounded-lg border border-brand-teal/15">
                系統總計：{logs.length} 筆更動紀錄
              </span>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-xs text-left">
                <thead className="bg-gray-50/30 dark:bg-dark-bg/20 text-gray-400 font-bold border-b dark:border-dark-border uppercase text-[10px] tracking-wider">
                  <tr>
                    <th className="px-6 py-4">異動時間</th>
                    <th className="px-6 py-4">資產代號與名稱</th>
                    <th className="px-6 py-4">所在地更動軌跡</th>
                    <th className="px-6 py-4 text-center">可用狀況變更</th>
                    <th className="px-6 py-4">說明備註</th>
                    <th className="px-6 py-4">操作人員</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100 dark:divide-dark-border">
                  {(() => {
                    const filteredLogs = logs
                      .filter(log => {
                        if (!logSearch.trim()) return true;
                        const s = logSearch.toLowerCase();
                        return (
                          (log.code || '').toLowerCase().includes(s) ||
                          (log.fromLocation || '').toLowerCase().includes(s) ||
                          (log.toLocation || '').toLowerCase().includes(s) ||
                          (log.operator || '').toLowerCase().includes(s) ||
                          (log.notes || '').toLowerCase().includes(s)
                        );
                      })
                      .sort((a, b) => (b.timestamp || '').localeCompare(a.timestamp || ''));

                    if (filteredLogs.length === 0) {
                      return (
                        <tr>
                          <td colSpan={6} className="px-6 py-16 text-center">
                            <div className="w-12 h-12 bg-gray-50 dark:bg-dark-bg text-gray-400 rounded-full flex items-center justify-center mx-auto mb-3">
                              <History className="w-6 h-6" />
                            </div>
                            <p className="text-xs font-bold text-gray-500">沒有符合搜尋關鍵字的行蹤變更紀錄</p>
                            {logSearch && (
                              <button 
                                onClick={() => setLogSearch('')}
                                className="mt-2 text-[11px] text-brand-blue font-black hover:underline"
                              >
                                回到所有記錄
                              </button>
                            )}
                          </td>
                        </tr>
                      );
                    }

                    return filteredLogs.map((log) => {
                      const assocAsset = assets.find(a => a.code === log.code || a.id === log.assetId);

                      return (
                        <tr key={log.id} className="hover:bg-gray-50/50 dark:hover:bg-dark-bg/10 transition-colors">
                          <td className="px-6 py-4 text-gray-400 font-mono whitespace-nowrap text-[11px]">
                            {log.timestamp ? new Date(log.timestamp).toLocaleString('zh-HK') : '--'}
                          </td>
                          <td className="px-6 py-4">
                            <div className="space-y-0.5">
                              <button
                                onClick={() => {
                                  setSearch(log.code);
                                  setTypeFilter('all');
                                  setActiveTab('list');
                                }}
                                className="font-mono font-black text-brand-blue hover:underline text-left text-xs"
                                title="點擊回到教具清冊中查看此資產"
                              >
                                {log.code || '--'}
                              </button>
                              {assocAsset ? (
                                <p className="text-[11px] text-gray-500 font-semibold truncate max-w-[200px]">
                                  {assocAsset.name}
                                </p>
                              ) : (
                                <p className="text-[11px] text-gray-400 italic">
                                  項目已被移除或為歷史註冊
                                </p>
                              )}
                            </div>
                          </td>
                          <td className="px-6 py-4">
                            <div className="flex items-center gap-1.5 font-bold">
                              <span className="text-gray-400 bg-gray-50 dark:bg-dark-bg px-2 py-0.5 rounded border dark:border-dark-border text-[11px]">
                                {log.fromLocation || '新註冊'}
                              </span>
                              <span className="text-brand-teal">➔</span>
                              <span className="text-brand-teal bg-brand-teal/5 px-2 py-0.5 rounded border border-brand-teal/15 text-[11px]">
                                {log.toLocation || '--'}
                              </span>
                            </div>
                          </td>
                          <td className="px-6 py-4 text-center whitespace-nowrap">
                            {log.fromStatus === log.toStatus ? (
                              <span className={`px-2 py-0.5 rounded-full text-[9px] font-black ${
                                log.toStatus === 'available' ? 'bg-green-500/10 text-green-500 border border-green-500/15' : 'bg-red-500/10 text-red-500 border border-red-500/15'
                              }`}>
                                {log.toStatus === 'available' ? '可用' : '不可用'}
                              </span>
                            ) : (
                              <div className="flex items-center justify-center gap-1">
                                <span className={`px-1.5 py-0.5 rounded-full text-[8px] font-medium ${
                                  log.fromStatus === 'available' ? 'bg-green-500/10 text-green-500 border border-green-500/15' : 'bg-red-500/10 text-red-500 border border-red-500/15'
                                }`}>{log.fromStatus === 'available' ? '可用' : '不可用'}</span>
                                <span className="text-gray-300">➔</span>
                                <span className={`px-1.5 py-0.5 rounded-full text-[8px] font-black ${
                                  log.toStatus === 'available' ? 'bg-green-500/10 text-green-500 border border-green-500/15' : 'bg-red-500/10 text-red-500 border border-red-500/15'
                                }`}>{log.toStatus === 'available' ? '可用' : '不可用'}</span>
                              </div>
                            )}
                          </td>
                          <td className="px-6 py-4">
                            <p className="text-gray-600 dark:text-gray-300 max-w-[320px] break-words">
                              {log.notes || '--'}
                            </p>
                          </td>
                          <td className="px-6 py-4 font-semibold text-gray-500 whitespace-nowrap">
                            {log.operator || '--'}
                          </td>
                        </tr>
                      );
                    });
                  })()}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* ---------------------------------------------------------------------- */}
      {/* TAB SUB-CONTENT 5: EXPECTED RETURN LIST */}
      {/* ---------------------------------------------------------------------- */}
      {activeTab === 'expectedReturn' && (
        <div className="space-y-6 animate-in fade-in duration-200" id="expected_return_panel">
          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 bg-white dark:bg-dark-card p-6 rounded-3xl border dark:border-dark-border shadow-sm">
            <div className="space-y-1 text-left">
              <span className="inline-flex items-center gap-1.5 px-3 py-1 bg-amber-500/10 text-amber-500 text-[10px] font-black rounded-lg border border-amber-500/15 uppercase tracking-wider">
                <Clock className="w-3.5 h-3.5 animate-pulse" />
                <span>預計收回物資項目追蹤</span>
              </span>
              <h3 className="text-base font-black text-gray-800 dark:text-gray-100 font-sans">預計收回教具與電腦清冊</h3>
              <p className="text-xs text-gray-400 font-sans">列出所有已設定「預計收回日期」的資產項目。已到期項目將會特別以紅色標註，並在系統選單中顯示計數氣泡提醒。</p>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div className="bg-white dark:bg-dark-card p-5 rounded-3xl border dark:border-dark-border shadow-sm text-left flex items-center justify-between">
              <div>
                <p className="text-[10px] font-black text-gray-400 uppercase tracking-widest font-sans">待收回總數</p>
                <h4 className="text-2xl font-black mt-1 text-brand-blue font-mono">
                  {assets.filter(a => !!a.expectedReturnDate && isAssetForSelectedBranch(a.branchId)).length} 件
                </h4>
              </div>
              <div className="w-10 h-10 rounded-2xl bg-brand-blue/10 flex items-center justify-center text-brand-blue">
                <ClipboardList className="w-5 h-5" />
              </div>
            </div>

            <div className="bg-white dark:bg-dark-card p-5 rounded-3xl border dark:border-dark-border shadow-sm text-left flex items-center justify-between">
              <div>
                <p className="text-[10px] font-black text-gray-400 uppercase tracking-widest font-sans">已逾期 (紅色氣泡提醒)</p>
                <h4 className="text-2xl font-black mt-1 text-brand-pink font-mono">
                  {overdueCount} 件
                </h4>
              </div>
              <div className="w-10 h-10 rounded-2xl bg-brand-pink/10 flex items-center justify-center text-brand-pink">
                <AlertCircle className="w-5 h-5 animate-pulse" />
              </div>
            </div>

            <div className="bg-white dark:bg-dark-card p-5 rounded-3xl border dark:border-dark-border shadow-sm text-left flex items-center justify-between">
              <div>
                <p className="text-[10px] font-black text-gray-400 uppercase tracking-widest font-sans">即將到期 (正常安全)</p>
                <h4 className="text-2xl font-black mt-1 text-green-500 font-mono">
                  {assets.filter(a => !!a.expectedReturnDate && isAssetForSelectedBranch(a.branchId) && !isAssetOverdue(a.expectedReturnDate)).length} 件
                </h4>
              </div>
              <div className="w-10 h-10 rounded-2xl bg-green-500/10 flex items-center justify-center text-green-500">
                <CheckCircle className="w-5 h-5" />
              </div>
            </div>
          </div>

          <div className="bg-white dark:bg-dark-card rounded-3xl border dark:border-dark-border shadow-md overflow-hidden text-left font-sans">
            <div className="px-6 py-5 border-b dark:border-dark-border flex flex-col sm:flex-row sm:items-center justify-between gap-4 bg-gray-50/50 dark:bg-dark-card/50">
              <div>
                <h4 className="text-xs font-black text-gray-800 dark:text-gray-100 uppercase tracking-wider font-sans">預計收回物資詳細列表</h4>
                <p className="text-[10px] text-gray-400 font-sans">請在此勾選欲點收之個別機台項目進行快速批量歸還，或點擊右側快捷鍵單獨點收。</p>
              </div>
            </div>

            {/* BATCH ACTION CONTROLLER BAR (Conditional on checking elements) */}
            {(() => {
              const returnList = assets.filter(a => !!a.expectedReturnDate && isAssetForSelectedBranch(a.branchId));
              const selectedCount = selectedReturnIds.filter(id => returnList.some(item => item.id === id)).length;
              if (selectedCount > 0) {
                return (
                  <div className="mx-6 mt-4 p-4.5 bg-brand-blue/5 border border-brand-blue/20 rounded-2xl flex flex-col sm:flex-row sm:items-center justify-between gap-3 animate-in slide-in-from-top-2 duration-200">
                    <div className="flex items-center gap-3">
                      <div className="w-9 h-9 rounded-xl bg-brand-blue/10 flex items-center justify-center text-brand-blue text-xs font-black font-mono">
                        {selectedCount}
                      </div>
                      <div className="text-left">
                        <p className="text-xs font-black text-gray-800 dark:text-gray-100 font-sans">已勾選 {selectedCount} 項特定借出資產（個別選取）</p>
                        <p className="text-[10px] text-gray-400 font-sans">準備將已選取的機台/教材一併進行歸還並將其預計收回日期清空。</p>
                      </div>
                    </div>
                    <div className="flex items-center gap-2">
                      <button
                        onClick={() => setSelectedReturnIds([])}
                        className="px-4 py-2 bg-gray-100 hover:bg-gray-200 dark:bg-dark-bg/60 dark:hover:bg-dark-bg text-gray-500 hover:text-gray-755 dark:text-gray-300 text-xs font-bold rounded-xl transition-all font-sans"
                      >
                        取消選取
                      </button>
                      <button
                        onClick={handleBatchReturnSelected}
                        className="px-5 py-2 bg-brand-blue hover:bg-brand-blue/95 text-white text-xs font-black rounded-xl shadow-lg shadow-brand-blue/20 hover:scale-[1.01] active:scale-[0.99] transition-all flex items-center gap-1.5 font-sans"
                      >
                        <CheckCircle className="w-4 h-4" />
                        <span>點收收回已選物資 ➔</span>
                      </button>
                    </div>
                  </div>
                );
              }
              return null;
            })()}

            <div className="overflow-x-auto">
              <table className="w-full text-xs text-left">
                <thead className="bg-gray-50/30 dark:bg-dark-bg/20 text-gray-400 font-bold border-b dark:border-dark-border uppercase text-[10px] tracking-wider font-sans">
                  <tr>
                    <th className="px-6 py-4 text-center w-[60px]" style={{ width: '60px' }}>
                      {(() => {
                        const returnList = assets.filter(a => !!a.expectedReturnDate && isAssetForSelectedBranch(a.branchId));
                        if (returnList.length > 0) {
                          const isAllSelected = returnList.every(a => selectedReturnIds.includes(a.id));
                          return (
                            <label className="relative inline-flex items-center justify-center cursor-pointer select-none">
                              <input
                                type="checkbox"
                                checked={isAllSelected}
                                onChange={(e) => {
                                  if (e.target.checked) {
                                    setSelectedReturnIds(returnList.map(a => a.id));
                                  } else {
                                    setSelectedReturnIds([]);
                                  }
                                }}
                                className="sr-only peer"
                              />
                              <div className="w-4.5 h-4.5 bg-white dark:bg-dark-bg border dark:border-dark-border rounded-lg peer-checked:bg-brand-blue peer-checked:border-brand-blue transition-all flex items-center justify-center shadow-xs">
                                <svg className="w-3 h-3 text-white opacity-0 peer-checked:opacity-100 transition-opacity" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="3" d="M5 13l4 4L19 7" />
                                </svg>
                              </div>
                            </label>
                          );
                        }
                        return null;
                      })()}
                    </th>
                    <th className="px-6 py-4 font-sans">資產代號</th>
                    <th className="px-6 py-4 font-sans max-w-[200px]">資產名稱與種類</th>
                    <th className="px-6 py-4 font-sans">現時行蹤與位置</th>
                    <th className="px-6 py-4 font-sans">預計收回日期</th>
                    <th className="px-6 py-4 text-center font-sans">剩餘天數 / 狀態</th>
                    <th className="px-6 py-4 text-right font-sans">快捷操作</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100 dark:divide-dark-border">
                  {(() => {
                    const returnList = assets.filter(a => !!a.expectedReturnDate && isAssetForSelectedBranch(a.branchId));
                    if (returnList.length === 0) {
                      return (
                        <tr>
                          <td colSpan={7} className="px-6 py-16 text-center">
                            <div className="w-12 h-12 bg-gray-50 dark:bg-dark-bg text-gray-400 rounded-full flex items-center justify-center mx-auto mb-3">
                              <Clock className="w-6 h-6" />
                            </div>
                            <p className="text-xs font-bold text-gray-400 font-sans">目前沒有設定任何預計收回日期之教具/電腦資產</p>
                          </td>
                        </tr>
                      );
                    }

                    return returnList.map((asset) => {
                      const isOverdue = isAssetOverdue(asset.expectedReturnDate);
                      const isChecked = selectedReturnIds.includes(asset.id);
                      // Calculate days remaining
                      let daysText = '';
                      if (asset.expectedReturnDate) {
                        const parts = asset.expectedReturnDate.split('/');
                        if (parts.length === 3) {
                          const d = parseInt(parts[0], 10);
                          const m = parseInt(parts[1], 10);
                          const y = parseInt(parts[2], 10);
                          const expectedDate = new Date(y, m - 1, d);
                          const today = new Date();
                          today.setHours(0,0,0,0);
                          expectedDate.setHours(0,0,0,0);
                          const diffTime = expectedDate.getTime() - today.getTime();
                          const diffDays = Math.ceil(diffTime / (1000 * 60 * 60 * 24));
                          if (diffDays < 0) {
                            daysText = `已逾期 ${Math.abs(diffDays)} 天`;
                          } else if (diffDays === 0) {
                            daysText = '今天到期';
                          } else {
                            daysText = `剩餘 ${diffDays} 天`;
                          }
                        }
                      }

                      return (
                        <tr key={asset.id} className={`hover:bg-gray-50/50 dark:hover:bg-dark-bg/10 transition-colors ${isChecked ? 'bg-brand-blue/5' : ''}`}>
                          {/* Checkbox selector column */}
                          <td className="px-6 py-4 text-center">
                            <label className="relative inline-flex items-center justify-center cursor-pointer select-none">
                              <input
                                type="checkbox"
                                checked={isChecked}
                                onChange={(e) => {
                                  if (e.target.checked) {
                                    setSelectedReturnIds(prev => [...prev, asset.id]);
                                  } else {
                                    setSelectedReturnIds(prev => prev.filter(tid => tid !== asset.id));
                                  }
                                }}
                                className="sr-only peer"
                              />
                              <div className="w-4.5 h-4.5 bg-white dark:bg-dark-bg border dark:border-dark-border rounded-lg peer-checked:bg-brand-blue peer-checked:border-brand-blue transition-all flex items-center justify-center shadow-xs">
                                <svg className="w-3 h-3 text-white opacity-0 peer-checked:opacity-100 transition-opacity" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="3" d="M5 13l4 4L19 7" />
                                </svg>
                              </div>
                            </label>
                          </td>
                          <td className="px-6 py-4 font-mono font-black text-brand-blue">
                            {asset.code}
                          </td>
                          <td className="px-6 py-4 font-bold text-gray-800 dark:text-gray-200">
                            <div className="space-y-0.5">
                              <span className="font-sans text-xs">{asset.name}</span>
                              <p className="text-[10px] text-gray-400 font-medium font-sans">
                                {asset.type === 'kit' ? '🏫 教材套件 Demo' : '💻 電腦/平板'}
                              </p>
                            </div>
                          </td>
                          <td className="px-6 py-4 font-bold">
                            <span className="inline-flex items-center gap-1 bg-gray-50 dark:bg-dark-bg text-gray-655 dark:text-gray-300 px-2 py-0.5 rounded border dark:border-dark-border text-[11px] font-sans font-medium">
                              <MapPin className="w-3.5 h-3.5 text-gray-400" />
                              {asset.currentLocation}
                            </span>
                          </td>
                          <td className="px-6 py-4 font-mono font-semibold text-gray-400 whitespace-nowrap">
                            {asset.expectedReturnDate}
                          </td>
                          <td className="px-6 py-4 text-center whitespace-nowrap">
                            {isOverdue ? (
                              <span className="inline-flex items-center gap-1.5 px-2.5 py-1 bg-brand-pink/10 text-brand-pink rounded-full text-[10px] font-black border border-brand-pink/25 font-sans">
                                <AlertCircle className="w-3 h-3 animate-pulse" />
                                {daysText}
                              </span>
                            ) : (
                              <span className="inline-flex items-center gap-1.5 px-2.5 py-1 bg-green-500/10 text-green-500 rounded-full text-[10px] font-black border border-green-500/15 font-sans">
                                <CheckCircle className="w-3 h-3" />
                                {daysText}
                              </span>
                            )}
                          </td>
                          <td className="px-6 py-4 text-right whitespace-nowrap space-x-2 font-sans">
                            <button
                              onClick={() => {
                                setEditingAsset(asset);
                              }}
                              className="px-3 py-1.5 bg-gray-50 hover:bg-gray-100 dark:bg-dark-bg/50 border dark:border-dark-border rounded-lg text-[11px] font-bold text-gray-500 hover:text-gray-700 dark:text-gray-300 transition-all hover:scale-[1.02] active:scale-[0.98] font-sans"
                            >
                              詳細修改
                            </button>
                            <button
                              onClick={async () => {
                                // 一鍵快速收回
                                const updatedAsset: DemoAsset = {
                                  ...asset,
                                  currentLocation: branch.name, // 收回應回到本分校
                                  expectedReturnDate: '', // 清空預計收回日期
                                  updatedAt: getNowTimestamp(),
                                  updatedBy: user.fullName || user.username
                                };
                                if (!await handleUpdateAssetInline(updatedAsset)) return;
                                notify(`資產 [${asset.code}] 已成功快速點收歸還至本分校（${branch.name}）！`, 'success');
                              }}
                              className="px-3 py-1.5 bg-brand-blue hover:bg-brand-blue/90 text-white rounded-lg text-[11px] font-bold shadow-md shadow-brand-blue/10 transition-all hover:scale-[1.02] active:scale-[0.98] font-sans"
                            >
                              快速點收回校 ➔
                            </button>
                          </td>
                        </tr>
                      );
                    });
                  })()}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* ---------------------------------------------------------------------- */}
      {/* DIALOG 4: QUICK EDIT MODAL ASSET */}
      {/* ---------------------------------------------------------------------- */}
      {editingAsset && (
        <div id="quick_edit_asset_modal" className="fixed inset-0 z-[200] flex items-center justify-center p-4">
          <div className="fixed inset-0 bg-black/60 backdrop-blur-sm" onClick={() => setEditingAsset(null)} />
          <div className="bg-white dark:bg-dark-card rounded-3xl border dark:border-dark-border shadow-2xl z-10 w-full max-w-lg p-6 relative animate-in fade-in zoom-in-95 duration-200">
            <button 
              id="close_edit_modal_btn"
              onClick={() => setEditingAsset(null)} 
              className="absolute right-6 top-6 text-gray-400 hover:text-gray-600 dark:hover:text-gray-200"
            >
              <X className="w-6 h-6" />
            </button>

            <h3 className="text-sm font-black text-gray-800 dark:text-gray-100 flex items-center gap-2 border-b pb-4 mb-4 dark:border-dark-border">
              <Edit className="w-4.5 h-4.5 text-brand-blue" />
              <span>修改資產資訊 [ {editingAsset.code} ]</span>
            </h3>

            <div className="space-y-4">
              <div>
                <label className="block text-xs font-black text-gray-400 mb-1">資產名稱 / 品牌規格</label>
                <input 
                  id="edit_modal_name_input"
                  type="text" 
                  value={editingAsset.name} 
                  onChange={(e) => setEditingAsset({ ...editingAsset, name: e.target.value })}
                  className="w-full px-4 py-2.5 bg-gray-50 dark:bg-dark-bg border dark:border-dark-border rounded-xl text-xs"
                />
              </div>

              {editingAsset.type === 'laptop' && (
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-black text-gray-400 mb-1">電腦型號</label>
                    <input 
                      id="edit_modal_model_input"
                      type="text" 
                      value={editingAsset.model || ''} 
                      onChange={(e) => setEditingAsset({ ...editingAsset, model: e.target.value })}
                      className="w-full px-4 py-2.5 bg-gray-50 dark:bg-dark-bg border dark:border-dark-border rounded-xl text-xs"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-black text-gray-400 mb-1">Serial Number</label>
                    <input 
                      id="edit_modal_sn_input"
                      type="text" 
                      value={editingAsset.serialNumber || ''} 
                      onChange={(e) => setEditingAsset({ ...editingAsset, serialNumber: e.target.value })}
                      className="w-full px-4 py-2.5 bg-gray-50 dark:bg-dark-bg border dark:border-dark-border rounded-xl text-xs"
                    />
                  </div>
                </div>
              )}

              <div>
                <label className="block text-xs font-black text-gray-400 mb-1">現時行蹤/位置*</label>
                <CustomSelect 
                  value={editLocationSelect} 
                  onChange={(val) => setEditLocationSelect(val)}
                  options={[
                    ...(branches || []).map(b => ({ value: b.name, label: b.name })),
                    { value: 'other', label: '其他' }
                  ]}
                />
                {editLocationSelect === 'other' && (
                  <div className="mt-2 text-left animate-in slide-in-from-top-1 duration-200">
                    <input 
                      id="edit_modal_custom_location_input"
                      type="text" 
                      placeholder="請輸入其他地點名稱"
                      value={editLocationCustom} 
                      onChange={(e) => setEditLocationCustom(e.target.value)}
                      className="w-full mt-1.5 px-4 py-2.5 bg-gray-50 dark:bg-dark-bg border dark:border-dark-border rounded-xl text-xs"
                      required
                    />
                  </div>
                )}
              </div>

              <div>
                <label className="block text-xs font-black text-gray-400 mb-1">資產狀態</label>
                <CustomSelect 
                  value={editingAsset.status} 
                  onChange={(val) => setEditingAsset({ ...editingAsset, status: val as any })}
                  options={[
                    { value: 'available', label: '狀態: 可用正常' },
                    { value: 'unavailable', label: '狀態: 損壞/不可用' },
                    { value: 'unknown', label: '狀態: 未知' }
                  ]}
                />
              </div>

              <div>
                <CustomDatePicker 
                  label="預計收回日期 (選填)"
                  value={editExpectedReturnDate}
                  onChange={setEditExpectedReturnDate}
                />
              </div>

              <div>
                <label className="block text-xs font-black text-gray-400 mb-1">專屬 QR Code (選填，留空與編號碼相同)</label>
                <input 
                  id="edit_modal_qr_code_input"
                  type="text"
                  value={editQrCode}
                  onChange={(e) => setEditQrCode(e.target.value)}
                  placeholder="可在此手動指定專屬 QR 二維碼標籤內容"
                  className="w-full px-4 py-2.5 bg-gray-50 dark:bg-dark-bg border dark:border-dark-border rounded-xl text-xs"
                />
              </div>

              <div>
                <label className="block text-xs font-black text-gray-400 mb-1">故障及異常備註</label>
                <textarea 
                  id="edit_modal_notes_textarea"
                  rows={2}
                  value={editingAsset.notes || ''} 
                  onChange={(e) => setEditingAsset({ ...editingAsset, notes: e.target.value })}
                  placeholder="說明零件不全或故障細節..."
                  className="w-full px-4 py-2.5 bg-gray-50 dark:bg-dark-bg border dark:border-dark-border rounded-xl text-xs"
                />
              </div>
            </div>

            <div className="flex justify-end gap-3 mt-6 border-t pt-4 dark:border-dark-border">
              <button 
                id="edit_modal_cancel_btn"
                onClick={() => setEditingAsset(null)} 
                className="px-5 py-2 sm:py-2.5 bg-gray-100 hover:bg-gray-200 dark:bg-dark-bg text-gray-500 rounded-xl text-xs font-bold"
              >
                取消
              </button>
              <button 
                id="edit_modal_save_btn"
                onClick={() => {
                  const finalLocation = editLocationSelect === 'other' ? editLocationCustom.trim() : editLocationSelect;
                  if (!finalLocation) {
                    notify('請選擇或輸入現時所在地點', 'error');
                    return;
                  }
                  handleUpdateAssetInline({
                    ...editingAsset,
                    currentLocation: finalLocation,
                    expectedReturnDate: editExpectedReturnDate || '',
                    qrCode: editQrCode.trim() || editingAsset.code,
                    updatedAt: getNowTimestamp(),
                    updatedBy: user.fullName || user.username
                  });
                }}
                className="px-6 py-2 sm:py-2.5 bg-brand-blue hover:bg-brand-blue/95 text-white rounded-xl text-xs font-black"
              >
                確認儲存變更
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ---------------------------------------------------------------------- */}
      {/* DIALOG 5: LOCATION UPDATE HISTORY MODAL */}
      {/* ---------------------------------------------------------------------- */}
      {selectedHistoryAsset && (
        <div id="location_history_modal" className="fixed inset-0 z-[200] flex items-center justify-center p-4">
          <div className="fixed inset-0 bg-black/60 backdrop-blur-sm" onClick={() => setSelectedHistoryAsset(null)} />
          <div className="bg-white dark:bg-dark-card rounded-3xl border dark:border-dark-border shadow-2xl z-10 w-full max-w-2xl p-6 relative flex flex-col max-h-[90vh] animate-in fade-in zoom-in-95 duration-200">
            <button 
              id="close_history_modal_btn"
              onClick={() => setSelectedHistoryAsset(null)} 
              className="absolute right-6 top-6 text-gray-400 hover:text-gray-600 dark:hover:text-gray-200"
            >
              <X className="w-6 h-6" />
            </button>

            <div className="border-b pb-4 mb-4 dark:border-dark-border text-left">
              <span className="inline-flex items-center gap-1.5 px-2.5 py-1 bg-brand-teal/10 text-brand-teal text-[10px] font-black rounded-lg border border-brand-teal/20 mb-2">
                <History className="w-3.5 h-3.5" />
                <span>行蹤更新日誌</span>
              </span>
              <h3 className="text-base font-black text-gray-800 dark:text-gray-100 flex items-center gap-2">
                <span>{selectedHistoryAsset.name}</span>
                <span className="text-xs font-semibold px-2 py-0.5 bg-gray-100 dark:bg-dark-bg text-gray-500 rounded-lg">
                  代號: {selectedHistoryAsset.code}
                </span>
              </h3>
              {selectedHistoryAsset.type === 'laptop' && (
                <p className="text-xs text-gray-400 mt-1">
                  電腦規格：{selectedHistoryAsset.brand || '--'} / {selectedHistoryAsset.model || '--'} (序號: {selectedHistoryAsset.serialNumber || '--'})
                </p>
              )}
            </div>

            <div className="flex-1 overflow-y-auto pr-1 custom-scrollbar space-y-4 mb-4 text-left">
              {logs.filter(log => log.assetId === selectedHistoryAsset.id || log.code === selectedHistoryAsset.code).length === 0 ? (
                <div className="text-center py-12 space-y-2">
                  <div className="w-12 h-12 bg-gray-100 dark:bg-dark-bg text-gray-400 rounded-full flex items-center justify-center mx-auto">
                    <History className="w-6 h-6" />
                  </div>
                  <p className="text-xs font-bold text-gray-500">暫無行蹤更新歷史紀錄</p>
                  <p className="text-[10px] text-gray-400">若有變更此資產的地點、可用狀態或相關備註，更動紀錄將會詳實顯示於此。</p>
                </div>
              ) : (
                <div className="relative border-l border-gray-150 dark:border-dark-border pl-6 ml-3 space-y-6 py-2">
                  {logs
                    .filter(log => log.assetId === selectedHistoryAsset.id || log.code === selectedHistoryAsset.code)
                    .map((log, index) => (
                      <div key={log.id || index} className="relative group">
                        {/* Timeline dot */}
                        <span className="absolute -left-[31px] top-1.5 w-3.5 h-3.5 rounded-full border-2 bg-white dark:bg-dark-card border-brand-teal group-hover:scale-110 transition-transform flex items-center justify-center">
                          <span className="w-1.5 h-1.5 rounded-full bg-brand-teal" />
                        </span>

                        <div className="space-y-2">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex items-center gap-2 text-xs font-bold">
                              <span className="text-gray-400 dark:text-gray-500">所在地更動:</span>
                              <span className="text-gray-800 dark:text-gray-200 bg-gray-50 dark:bg-dark-bg px-2 py-0.5 rounded-lg border dark:border-dark-border">
                                {log.fromLocation || '未知'}
                              </span>
                              <span className="text-brand-teal">➔</span>
                              <span className="text-brand-teal bg-brand-teal/5 px-2 py-0.5 rounded-lg border border-brand-teal/15 font-black">
                                {log.toLocation || '未知'}
                              </span>
                            </div>
                            <span className="text-[10px] text-gray-400 font-medium">
                              {log.timestamp ? new Date(log.timestamp).toLocaleString('zh-HK') : '--'}
                            </span>
                          </div>

                          <div className="flex flex-wrap items-center gap-3 text-[11px] text-gray-500">
                            <span className="flex items-center gap-1 font-semibold text-gray-600 dark:text-gray-400">
                              <Clock className="w-3.5 h-3.5" />
                              操作人員: {log.operator || '--'}
                            </span>

                            <div className="flex items-center gap-1.5">
                              <span className="text-gray-400 font-medium">可用狀況:</span>
                              {log.fromStatus === log.toStatus ? (
                                <span className={`px-2 py-0.5 rounded-full text-[9px] font-black ${
                                  log.toStatus === 'available' ? 'bg-green-500/10 text-green-500 border border-green-500/15' : 'bg-red-500/10 text-red-500 border border-red-500/15'
                                }`}>
                                  {log.toStatus === 'available' ? '可用' : '不可用'} (未變更)
                                </span>
                              ) : (
                                <span className="flex items-center gap-1">
                                  <span className={`px-2 py-0.5 rounded-full text-[9px] font-medium ${
                                    log.fromStatus === 'available' ? 'bg-green-500/10 text-green-500 border border-green-500/15' : 'bg-red-500/10 text-red-500 border border-red-500/15'
                                  }`}>{log.fromStatus === 'available' ? '可用' : '不可用'}</span>
                                  <span className="text-gray-300">➔</span>
                                  <span className={`px-2 py-0.5 rounded-full text-[9px] font-black ${
                                    log.toStatus === 'available' ? 'bg-green-500/10 text-green-500 border border-green-500/15' : 'bg-red-500/10 text-red-500 border border-red-500/15'
                                  }`}>{log.toStatus === 'available' ? '可用' : '不可用'}</span>
                                </span>
                              )}
                            </div>
                          </div>

                          {log.notes && (
                            <p className="text-xs text-gray-500 bg-gray-50 dark:bg-dark-bg/40 p-2.5 rounded-xl border dark:border-dark-border italic">
                              "{log.notes}"
                            </p>
                          )}
                        </div>
                      </div>
                    ))}
                </div>
              )}
            </div>

            <div className="flex justify-end pt-4 border-t dark:border-dark-border">
              <button 
                id="close_history_modal_bottom_btn"
                onClick={() => setSelectedHistoryAsset(null)} 
                className="px-6 py-2.5 bg-gray-900 hover:bg-black dark:bg-gray-100 dark:text-gray-900 text-white rounded-xl text-xs font-black transition-all shadow-md"
              >
                關閉視窗
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ---------------------------------------------------------------------- */}
      {/* DIALOG 6: QR CODE STICKER DETAIL & PRINTER MODAL */}
      {/* ---------------------------------------------------------------------- */}
      {viewingQrAsset && (
        <div id="qr_sticker_viewer_modal" className="fixed inset-0 z-[200] flex items-center justify-center p-4">
          <div className="fixed inset-0 bg-black/60 backdrop-blur-sm px-4" onClick={() => setViewingQrAsset(null)} />
          <div className="bg-white dark:bg-dark-card rounded-3xl border dark:border-dark-border shadow-2xl z-10 w-full max-w-sm p-6 relative flex flex-col items-center animate-in fade-in zoom-in-95 duration-200">
            <button 
              id="close_qr_modal_btn"
              onClick={() => setViewingQrAsset(null)} 
              className="absolute right-6 top-6 text-gray-400 hover:text-gray-600 dark:hover:text-gray-200"
            >
              <X className="w-5 h-5" />
            </button>

            {/* Sticker Preview Label */}
            <div className="text-center w-full mt-4">
              <span className="inline-flex items-center gap-1 px-2.5 py-1 bg-brand-teal/10 text-brand-teal text-[10px] font-black rounded-lg border border-brand-teal/20 mb-4">
                <QrCode className="w-3.5 h-3.5" />
                <span>專屬 QR Code 資產標籤</span>
              </span>
              
              {/* Outer printable layout wrapper */}
              <div 
                id="printable-qr-sticker-area" 
                className="mx-auto border-4 border-double border-gray-400 dark:border-dark-border p-5 rounded-2xl bg-white text-black max-w-[280px] shadow-sm flex flex-col items-center"
              >
                <div className="text-[12px] font-extrabold tracking-widest text-center border-b-2 border-black pb-1.5 w-full text-black uppercase">
                  ICanCode Limited 資產標籤
                </div>
                
                <div className="my-4 bg-white p-2 border rounded-xl shadow-inner flex items-center justify-center">
                  <QRCodeSVG 
                    value={viewingQrAsset.qrCode || viewingQrAsset.code} 
                    size={140}
                    level="H"
                    includeMargin={false}
                  />
                </div>

                <div className="space-y-1 text-center w-full text-black">
                  <div className="inline-block px-3 py-1 bg-black text-white font-mono font-black text-sm rounded shadow">
                    {viewingQrAsset.code}
                  </div>
                  <p className="text-[11px] font-bold mt-1 text-gray-700 truncate max-w-full" title={viewingQrAsset.name}>
                    {viewingQrAsset.name}
                  </p>
                  <p className="text-[9px] font-medium text-gray-500 font-mono">
                    二維碼內容: {viewingQrAsset.qrCode || viewingQrAsset.code}
                  </p>
                  {viewingQrAsset.currentLocation && (
                    <p className="text-[9px] font-black text-brand-teal bg-brand-teal/5 border border-brand-teal/10 rounded px-1.5 py-0.5 inline-block">
                      目前地點: {viewingQrAsset.currentLocation}
                    </p>
                  )}
                </div>
              </div>

              <p className="text-[10px] text-gray-400 dark:text-gray-500 mt-4 leading-relaxed font-sans px-4">
                請印製此貼紙並貼在該台電腦、教具或物件機身上。手機相機掃描二維碼時能即時在後台讀取。
              </p>
            </div>

            {/* Print and Close controls */}
            <div className="grid grid-cols-2 gap-3 mt-6 border-t pt-4 dark:border-dark-border w-full">
              <button 
                id="print_qr_sticker_btn"
                onClick={handlePrintQr}
                className="flex items-center justify-center gap-1.5 px-4 py-2.5 bg-brand-teal hover:bg-brand-teal/90 text-white rounded-xl text-xs font-black shadow-lg shadow-brand-teal/15 transition-all text-center"
              >
                <Printer className="w-4 h-4" />
                <span>立即列印標籤</span>
              </button>
              <button 
                id="close_qr_viewer_btn"
                onClick={() => setViewingQrAsset(null)} 
                className="px-4 py-2.5 bg-gray-100 hover:bg-gray-200 dark:bg-dark-bg text-gray-800 dark:text-gray-200 rounded-xl text-xs font-bold text-center"
              >
                關閉視窗
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ---------------------------------------------------------------------- */}
      {/* DIALOG 7: WORD MAIL MERGE INSTRUCTIONS MODAL (OPTION A) */}
      {/* ---------------------------------------------------------------------- */}
      {showMailMergeHelp && (
        <div id="mail_merge_help_modal" className="fixed inset-0 z-[200] flex items-center justify-center p-4">
          <div className="fixed inset-0 bg-black/60 backdrop-blur-sm px-4" onClick={() => setShowMailMergeHelp(false)} />
          <div className="bg-white dark:bg-dark-card rounded-3xl border dark:border-dark-border shadow-2xl z-10 w-full max-w-2xl p-6 relative flex flex-col animate-in fade-in zoom-in-95 duration-200 max-h-[90vh] overflow-y-auto">
            <button 
              id="close_mail_merge_help_btn"
              onClick={() => setShowMailMergeHelp(false)} 
              className="absolute right-6 top-6 text-gray-400 hover:text-gray-600 dark:hover:text-gray-200"
            >
              <X className="w-5 h-5" />
            </button>

            <div className="flex items-center gap-2 border-b pb-4 mb-4 dark:border-dark-border">
              <FileSpreadsheet className="w-5 h-5 text-brand-teal" />
              <h3 className="text-sm font-black text-gray-800 dark:text-gray-100">
                Word 合併列印及 QR Code 產生指引 (核心方案 A)
              </h3>
            </div>

            <div className="space-y-4 text-xs text-gray-600 dark:text-gray-300">
              <div className="p-3 bg-brand-teal/5 border border-brand-teal/15 rounded-2xl flex items-start gap-2.5">
                <CheckCircle className="w-4 h-4 text-brand-teal mt-0.5 flex-shrink-0" />
                <div>
                  <p className="font-extrabold text-brand-teal">CSV 設備資料庫已下載完成！</p>
                  <p className="mt-0.5 text-gray-500">
                    已將目前篩選的 <strong>{exportingAssetsList.length} 筆</strong> 設備資產匯出至您的電腦。
                    以下是能讓您在 Microsoft Word 進行 <strong>合併列印 (Mail Merge)</strong> 並印出對應二維碼（QR Code）的兩條最佳通道：
                  </p>
                </div>
              </div>

              <div className="space-y-2">
                <h4 className="font-black text-gray-800 dark:text-gray-200">
                  ⚡ 通道 A1: Word 原生二維碼欄位 (推薦 Microsoft Office 365 / 2013 或更新版本)
                </h4>
                <p className="leading-relaxed">
                  Microsoft Word 2013 以上內建原生條碼引擎，可免除任何圖片插入的繁縟設定，直接讀取您剛才下載的表格內容：
                </p>
                <ol className="list-decimal pl-5 space-y-1.5 leading-relaxed">
                  <li>在 Word 中點選選單的「<strong>郵件</strong>」&gt;「<strong>啟動合併列印</strong>」&gt;「<strong>標籤</strong>」，並設定好貼紙尺寸（例如 R0100 0913A）。</li>
                  <li>點選「<strong>選取收件者</strong>」&gt;「<strong>使用現有清單</strong>」，選擇您剛下載的 CSV 文件。</li>
                  <li>在您要放置 QR Code 的貼紙區域，按下快速鍵 <kbd className="px-1.5 py-0.5 bg-gray-100 dark:bg-dark-bg border dark:border-dark-border rounded text-[10px] font-mono shadow-sm">Ctrl + F9</kbd> 插入一組功能變數大括號（請勿手動打大括號 <code>{`{}`}</code>）：</li>
                  <div className="mt-1 p-2 bg-gray-50 dark:bg-dark-bg rounded text-[11px] font-mono border dark:border-dark-border overflow-x-auto text-brand-blue font-semibold">
                    {`{ DISPLAYBARCODE "http://ican.code/verify?code=" & MERGEFIELD 獨立編號_Code_ QR \\q 3 }`}
                  </div>
                  <p className="text-[10px] text-gray-400">
                    （備註：也可以直接讀取 <code>QR碼資料_QR_Data_</code> 欄位：<code>{`{ DISPLAYBARCODE MERGEFIELD QR碼資料_QR_Data_ QR \\q 3 }`}</code>）
                  </p>
                  <li>點選 Word 選單的「<strong>預覽結果</strong>」並按下 <kbd className="px-1.5 py-0.5 bg-gray-100 dark:bg-dark-bg border dark:border-dark-border rounded text-[10px] font-mono shadow-sm">Alt + F9</kbd> 切換網頁功能變數視圖，再按 <kbd className="px-1.5 py-0.5 bg-gray-100 dark:bg-dark-bg border dark:border-dark-border rounded text-[10px] font-mono shadow-sm">F9</kbd> 更新，即可看到即時繪製出的實體 QR 碼向量。</li>
                </ol>
              </div>

              <div className="border-t dark:border-dark-border pt-4 space-y-2">
                <h4 className="font-black text-gray-800 dark:text-gray-200">
                  ⚡ 通道 A2: Word 動態外部圖片載入 (相容性最廣，適合所有作業系統)
                </h4>
                <p className="leading-relaxed">
                  若您是 Mac 使用者或舊版 Office 使用者，此技術利用了我們在 CSV 為您託管的 Web 二維碼 API 圖片 URL 欄位：
                </p>
                <ol className="list-decimal pl-5 space-y-1.5 leading-relaxed">
                  <li>連接好您剛下載的 CSV 檔案後，在要插入 QR Code 的貼紙格中，按 <kbd className="px-1.5 py-0.5 bg-gray-100 dark:bg-dark-bg border dark:border-dark-border rounded text-[10px] font-mono shadow-sm">Ctrl + F9</kbd> 插入大括號。</li>
                  <li>在括號內設定 <code>INCLUDEPICTURE</code> 連入我們的 API 雲端生成欄位：
                    <div className="mt-1 p-2 bg-gray-50 dark:bg-dark-bg rounded text-[11px] font-mono border dark:border-dark-border overflow-x-auto text-brand-teal font-semibold">
                      {`INCLUDEPICTURE "{ MERGEFIELD QR碼圖片網址_QR_Code_Image_Url_ }" \\d`}
                    </div>
                  </li>
                  <li>在 Word 中切換至「<strong>預覽結果</strong>」，按下全選 <kbd className="px-1.5 py-0.5 bg-gray-100 dark:bg-dark-bg border dark:border-dark-border rounded text-[10px] font-mono shadow-sm">Ctrl + A</kbd> 後再按一下 <kbd className="px-1.5 py-0.5 bg-gray-100 dark:bg-dark-bg border dark:border-dark-border rounded text-[10px] font-mono shadow-sm">F9</kbd> 更新。Word 將自動呼叫 web API 載入對應二維碼圖片。</li>
                </ol>
              </div>

              <div className="border-t dark:border-dark-border pt-4 flex flex-col gap-1 text-[10px] text-gray-400">
                <p>💡 匯出的文檔包含 <code>獨立編號_Code_</code>, <code>名稱_Name_</code>, <code>類型_Type_</code>, <code>品牌_Brand_</code>, <code>型號_Model_</code>, <code>序號_SerialNumber_</code>, <code>地點_Location_</code>, <code>目前狀態_Status_</code>, <code>故障備註_Notes_</code>, <code>QR碼資料_QR_Data_</code> 以及 <code>QR碼圖片網址_QR_Code_Image_Url_</code> 等 11 個標準大欄位，與貼紙內容完全一致。</p>
              </div>
            </div>

            <div className="flex gap-3 mt-6 border-t pt-4 dark:border-dark-border w-full justify-end">
              <button 
                id="re_download_csv_btn"
                onClick={() => {
                  setShowMailMergeHelp(false);
                  handleExportMailMergeCSV(exportingAssetsList);
                }}
                className="px-4 py-2.5 bg-gray-100 hover:bg-gray-200 dark:bg-dark-bg text-gray-800 dark:text-gray-200 rounded-xl text-xs font-bold"
              >
                重新下載資料
              </button>
              <button 
                id="close_mail_merge_help_ok"
                onClick={() => setShowMailMergeHelp(false)} 
                className="px-6 py-2.5 bg-brand-teal hover:bg-brand-teal/90 text-white rounded-xl text-xs font-black shadow-lg shadow-brand-teal/15 transition-all animate-pulse"
              >
                好的，我已複製語法！
              </button>
            </div>
          </div>
        </div>
      )}
      {/* Hidden batch QR label container for R0100 0913A PDF generations */}
      <div id="hidden-printable-batch-area" style={{ display: 'none' }} className="hidden">
        {assets.map(asset => (
          <div key={asset.id} id={`hidden-qr-${asset.id}`}>
            <QRCodeSVG value={asset.qrCode || asset.code} size={150} level="H" includeMargin={false} />
          </div>
        ))}
      </div>
    </div>
  );
}
