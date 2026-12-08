
import React, { useState, useMemo, useEffect, useRef } from 'react';
import { 
  ClipboardCheck, 
  History, 
  Save, 
  Box, 
  TrendingDown, 
  TrendingUp,
  Terminal, 
  Copy, 
  ChevronRight, 
  ArrowLeft, 
  FileText, 
  Download, 
  Calendar, 
  CalendarDays,
  UserPlus, 
  Trash2,
  Plus,
  Minus,
  CheckCircle2,
  AlertTriangle,
  FileSpreadsheet,
  Printer,
  Search,
  Building2,
  Sparkles,
  RefreshCw,
  Check
} from 'lucide-react';
import * as XLSX from 'xlsx';
import jsPDF from 'jspdf';
import html2canvas from 'html2canvas';
import { Stock, Branch, BranchType, StocktakeRecord, InventoryItem, UserRole, User, DistributionRecord, StockMovement } from '../types';
import { supabase, handleSupabaseError, getNowTimestamp, toDBRecord, fetchAllSupabaseRows } from '../supabase';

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
  movements?: StockMovement[];
  recordMovements?: (movements: Omit<StockMovement, 'id' | 'date' | 'operator'>[]) => Promise<void>;
  branches?: Branch[];
}

const parseDateString = (str: string): Date => {
  if (!str) return new Date(0);
  
  // 處理 ISO 格式 (YYYY-MM-DDTHH:mm:ss.sssZ 或 YYYY-MM-DD)
  if (str.includes('-')) {
    const d = new Date(str);
    if (!isNaN(d.getTime())) return d;
  }
  
  // 處理舊格式 (DD/MM/YYYY HH:mm:ss 或 DD/MM/YYYY)
  const parts = str.split(' ');
  const datePart = parts[0];
  const timePart = parts[1];
  const dParts = datePart.split('/');
  if (dParts.length === 3) {
    const d = parseInt(dParts[0], 10);
    const m = parseInt(dParts[1], 10);
    const y = parseInt(dParts[2], 10);
    const dateObj = new Date(y, m - 1, d);
    if (timePart) {
      const tParts = timePart.split(':');
      if (tParts.length >= 2) {
        dateObj.setHours(parseInt(tParts[0], 10));
        dateObj.setMinutes(parseInt(tParts[1], 10));
        if (tParts[2]) dateObj.setSeconds(parseInt(tParts[2], 10));
      }
    }
    if (!isNaN(dateObj.getTime())) return dateObj;
  }
  return new Date(0);
};

const getCurrentMonthStr = () => {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  return `${y}-${m}`;
};

const getMonthKey = (dateStr: string) => {
  if (!dateStr) return '';
  const d = parseDateString(dateStr);
  if (d && !isNaN(d.getTime()) && d.getTime() > 0) {
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    return `${y}-${m}`;
  }
  if (dateStr.includes('-')) {
    const parts = dateStr.split(' ')[0].split('-');
    if (parts.length >= 2) return `${parts[0]}-${parts[1].padStart(2, '0')}`;
  }
  return '';
};

const Stocktake: React.FC<StocktakeProps> = ({ stocks, setStocks, branch, user, notify, items, showModal, setDistributionRecords, loadData, movements, recordMovements, branches = [] }) => {
  const [activeTab, setActiveTab] = useState<'process' | 'history' | 'report'>('process');
  const [selectedSessionId, setSelectedSessionId] = useState<string | null>(null);
  const [selectedMonth, setSelectedMonth] = useState<string>(getCurrentMonthStr());
  const [selectedReportBranchId, setSelectedReportBranchId] = useState<string>(branch.id);
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [categoryFilter, setCategoryFilter] = useState<string>('ALL');
  const [statusFilter, setStatusFilter] = useState<'ALL' | 'IN_STOCK' | 'LOW_STOCK' | 'OUT_OF_STOCK'>('ALL');
  const [isExportingPDF, setIsExportingPDF] = useState(false);
  const monthlyReportPdfRef = useRef<HTMLDivElement>(null);

  // Sync selected report branch with active branch when changed
  useEffect(() => {
    setSelectedReportBranchId(branch.id);
  }, [branch.id]);

  const [counts, setCounts] = useState<Record<string, number>>({});
  const [records, setRecords] = useState<StocktakeRecord[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [dbErrorStatus, setDbErrorStatus] = useState<null | 'table_missing' | 'column_missing'>(null);

  const isMaster = user.role === UserRole.MASTER;

  // 定義三大特定分校參考：總校、倉庫、炮台山
  const hqBranch = useMemo(() => {
    return branches.find(b => b.id === 'main' || b.type === BranchType.MAIN || b.name.includes('總校')) || { id: 'main', name: '總校', type: BranchType.MAIN };
  }, [branches]);

  const warehouseBranch = useMemo(() => {
    return branches.find(b => b.id === 'kwai-chung' || b.type === BranchType.WAREHOUSE || b.name.includes('倉庫')) || { id: 'kwai-chung', name: '葵涌中央倉庫', type: BranchType.WAREHOUSE };
  }, [branches]);

  const fortressBranch = useMemo(() => {
    return branches.find(b => b.id === 'fortress-hill' || b.name.includes('炮台山')) || { id: 'fortress-hill', name: '炮台山分校', type: BranchType.BRANCH };
  }, [branches]);

  // 目前報告所選的校區物件
  const activeReportBranch = useMemo(() => {
    return branches.find(b => b.id === selectedReportBranchId || isIdMatch(b.id, selectedReportBranchId)) || branch;
  }, [branches, selectedReportBranchId, branch]);

  // 判斷是否為「總校」報告 (需同時彙總總校、倉庫與炮台山，且不顯示單價、總估值、狀態)
  const isHQReport = useMemo(() => {
    const bId = robustNormalizeId(activeReportBranch.id);
    const bName = activeReportBranch.name || '';
    return bId === 'main' || activeReportBranch.type === BranchType.MAIN || bName.includes('總校');
  }, [activeReportBranch]);

  const fetchRecords = async (showLoading = true) => {
    if (showLoading) setIsLoading(true);
    const { data, error } = await fetchAllSupabaseRows('stocktake_records', q => 
      q.eq('branchId', branch.id).order('date', { ascending: false })
    );
    
    if (error) {
      if (error.code === 'PGRST204') setDbErrorStatus('column_missing');
      else if (error.code === 'PGRST205') setDbErrorStatus('table_missing');
      else if (showLoading) handleSupabaseError(error, notify);
      // Preserve the last confirmed view on read failure.
    } else {
      setDbErrorStatus(null);
      setRecords(data || []);
    }
    if (showLoading) setIsLoading(false);
  };

  useEffect(() => {
    fetchRecords(true);

    const handleUpdate = () => {
      fetchRecords(false);
    };

    window.addEventListener('stocktake-records-updated', handleUpdate);

    window.addEventListener('icc-page-refresh', handleUpdate);
    return () => {
      window.removeEventListener('stocktake-records-updated', handleUpdate);
      window.removeEventListener('icc-page-refresh', handleUpdate);
    };
  }, [branch.id]);

  const getItemSortOrder = (itemId: string) => {
    return items.find(i => i.id === itemId)?.sortOrder ?? 999;
  };

  const isExcludedStocktakeCategory = (category?: string) => {
    if (!category) return false;
    const clean = category.trim().toLowerCase();
    // 排除虛擬帳號、證書、考試科目、非庫存類、零件（保留 Textbook / 教材課本 等實體物資）
    return ['account', 'certificate', 'exam', 'non-stock', 'part'].includes(clean);
  };

  const currentBranchStocks = useMemo(() => {
    return stocks
      .filter(s => {
        const item = items.find(i => i.id === s.itemId);
        return s.branchId === branch.id && item && !isExcludedStocktakeCategory(item.category);
      })
      .sort((a, b) => getItemSortOrder(a.itemId) - getItemSortOrder(b.itemId));
  }, [stocks, branch.id, items]);

  const varianceSummary = useMemo(() => {
    const summary: Record<string, { cumulative: number; recovery: number; lastMonth: number }> = {};
    const sortedRecords = [...records].sort((a, b) => parseDateString(a.date).getTime() - parseDateString(a.date).getTime());
    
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

  // 可選月份清單
  const availableMonths = useMemo(() => {
    const monthsSet = new Set<string>();
    monthsSet.add(getCurrentMonthStr());
    
    // 加入過去 6 個月
    const now = new Date();
    for (let i = 1; i <= 6; i++) {
      const prevDate = new Date(now.getFullYear(), now.getMonth() - i, 1);
      const y = prevDate.getFullYear();
      const m = String(prevDate.getMonth() + 1).padStart(2, '0');
      monthsSet.add(`${y}-${m}`);
    }

    records.forEach(r => {
      const m = getMonthKey(r.date);
      if (m) monthsSet.add(m);
    });

    return Array.from(monthsSet).sort().reverse();
  }, [records]);

  // 解析所選月份之月末截數時間 (最後一天 23:59:59)
  const monthCutoffInfo = useMemo(() => {
    const parts = selectedMonth.split('-');
    const y = parseInt(parts[0], 10) || new Date().getFullYear();
    const m = parseInt(parts[1], 10) || (new Date().getMonth() + 1);
    
    // new Date(y, m, 0) 是該月份的最後一天
    const lastDayDate = new Date(y, m, 0);
    const lastDay = lastDayDate.getDate();
    const lastDayStr = String(lastDay).padStart(2, '0');
    const monthStr = String(m).padStart(2, '0');
    
    const cutoffDateTimeStr = `${y}-${monthStr}-${lastDayStr} 23:59:59`;
    const cutoffDateObj = new Date(y, m - 1, lastDay, 23, 59, 59, 999);
    const monthStartDateObj = new Date(y, m - 1, 1, 0, 0, 0, 0);

    return {
      year: y,
      month: m,
      lastDay,
      cutoffDateTimeStr,
      cutoffDateObj,
      monthStartDateObj
    };
  }, [selectedMonth]);

  // 計算指定月份截自最後一天 23:59 的庫存量數據 (Monthly Stock Balance as of Month-End 23:59)
  const monthlyReportData = useMemo(() => {
    const { cutoffDateObj, cutoffDateTimeStr, monthStartDateObj } = monthCutoffInfo;
    const now = new Date();

    // 輔助函式：計算指定分校與品項在 cutoffDateObj 時的結存量
    const getBranchMonthEndQty = (targetBranchId: string, itemId: string) => {
      const currentStockRecord = stocks.find(s => (s.branchId === targetBranchId || isIdMatch(s.branchId, targetBranchId)) && isIdMatch(s.itemId, itemId));
      const currentQty = currentStockRecord?.quantity ?? 0;
      let monthEndQty = currentQty;

      if (cutoffDateObj.getTime() < now.getTime()) {
        const afterMovements = (movements || []).filter(m => {
          const isBranch = m.branchId === targetBranchId || isIdMatch(m.branchId, targetBranchId);
          const isItem = m.itemId === itemId || isIdMatch(m.itemId, itemId);
          if (!isBranch || !isItem) return false;
          const mDate = parseDateString(m.date);
          return mDate.getTime() > cutoffDateObj.getTime();
        });
        const deltaAfter = afterMovements.reduce((sum, m) => sum + (Number(m.change) || 0), 0);
        monthEndQty = currentQty - deltaAfter;
      }
      return Math.max(0, monthEndQty);
    };

    // 輔助函式：計算指定分校（或多個分校）與品項在當月份內的入庫與出庫總量
    const getBranchMonthMovements = (branchIdOrIds: string | string[], itemId: string) => {
      const branchIds = Array.isArray(branchIdOrIds) ? branchIdOrIds : [branchIdOrIds];
      const monthMovements = (movements || []).filter(m => {
        const isBranch = branchIds.some(bId => m.branchId === bId || isIdMatch(m.branchId, bId));
        const isItem = m.itemId === itemId || isIdMatch(m.itemId, itemId);
        if (!isBranch || !isItem) return false;
        const mDate = parseDateString(m.date);
        return mDate.getTime() >= monthStartDateObj.getTime() && mDate.getTime() <= cutoffDateObj.getTime();
      });
      const inflow = monthMovements.filter(m => m.change > 0).reduce((sum, m) => sum + m.change, 0);
      const outflow = monthMovements.filter(m => m.change < 0).reduce((sum, m) => sum + Math.abs(m.change), 0);
      return { inflow, outflow };
    };

    // 篩選有效實體庫存物資品項（包含 Textbook 教材課本，排除虛擬帳號、證書、考試科目、非庫存類、零件）
    const branchItems = items
      .filter(i => !isExcludedStocktakeCategory(i.category))
      .sort((a, b) => (a.sortOrder ?? 999) - (b.sortOrder ?? 999));

    if (isHQReport) {
      // 總校報告：同時顯示「總校」、「倉庫」與「炮台山」的庫存，不需要顯示單價、總估值、狀態
      const list = branchItems.map(item => {
        const hqQty = getBranchMonthEndQty(hqBranch.id, item.id);
        const warehouseQty = getBranchMonthEndQty(warehouseBranch.id, item.id);
        const fortressQty = getBranchMonthEndQty(fortressBranch.id, item.id);
        const total3LocationsQty = hqQty + warehouseQty + fortressQty;

        const { inflow: monthInflow, outflow: monthOutflow } = getBranchMonthMovements(
          [hqBranch.id, warehouseBranch.id, fortressBranch.id],
          item.id
        );

        return {
          item,
          hqQty,
          warehouseQty,
          fortressQty,
          total3LocationsQty,
          monthEndQty: total3LocationsQty,
          monthInflow,
          monthOutflow,
          unitPrice: 0,
          totalValuation: 0,
          status: 'NORMAL' as const,
          minThreshold: 0
        };
      });

      const totalItems = list.length;
      const totalHqQty = list.reduce((sum, i) => sum + i.hqQty, 0);
      const totalWarehouseQty = list.reduce((sum, i) => sum + i.warehouseQty, 0);
      const totalFortressQty = list.reduce((sum, i) => sum + i.fortressQty, 0);
      const totalConsolidatedQty = list.reduce((sum, i) => sum + i.total3LocationsQty, 0);
      const totalMonthInflow = list.reduce((sum, i) => sum + i.monthInflow, 0);
      const totalMonthOutflow = list.reduce((sum, i) => sum + i.monthOutflow, 0);

      return {
        isHQReport: true,
        list,
        totalItems,
        totalHqQty,
        totalWarehouseQty,
        totalFortressQty,
        totalConsolidatedQty,
        totalMonthEndQty: totalConsolidatedQty,
        totalValuation: 0,
        inStockItemsCount: list.filter(i => i.total3LocationsQty > 0).length,
        outOfStockItemsCount: list.filter(i => i.total3LocationsQty === 0).length,
        lowStockItemsCount: 0,
        totalMonthInflow,
        totalMonthOutflow,
        cutoffDateTimeStr,
        reportBranchName: '總校 (含總校・倉庫・炮台山)'
      };
    } else {
      // 個別分校報告：顯示該分校庫存量、單價、總估值、存量狀態
      const targetBranchId = activeReportBranch.id;
      const list = branchItems.map(item => {
        const monthEndQty = getBranchMonthEndQty(targetBranchId, item.id);
        const currentStockRecord = stocks.find(s => (s.branchId === targetBranchId || isIdMatch(s.branchId, targetBranchId)) && isIdMatch(s.itemId, item.id));
        const minThreshold = currentStockRecord?.minThreshold ?? 5;
        const { inflow: monthInflow, outflow: monthOutflow } = getBranchMonthMovements(targetBranchId, item.id);

        const unitPrice = item.unitPrice ?? 0;
        const totalValuation = monthEndQty * unitPrice;

        let status: 'NORMAL' | 'LOW_STOCK' | 'OUT_OF_STOCK' = 'NORMAL';
        if (monthEndQty === 0) {
          status = 'OUT_OF_STOCK';
        } else if (monthEndQty <= minThreshold) {
          status = 'LOW_STOCK';
        }

        return {
          item,
          hqQty: 0,
          warehouseQty: 0,
          fortressQty: 0,
          total3LocationsQty: monthEndQty,
          monthEndQty,
          unitPrice,
          totalValuation,
          monthInflow,
          monthOutflow,
          minThreshold,
          status
        };
      });

      const totalItems = list.length;
      const totalMonthEndQty = list.reduce((sum, i) => sum + i.monthEndQty, 0);
      const totalValuation = list.reduce((sum, i) => sum + i.totalValuation, 0);
      const inStockItemsCount = list.filter(i => i.monthEndQty > 0).length;
      const outOfStockItemsCount = list.filter(i => i.monthEndQty === 0).length;
      const lowStockItemsCount = list.filter(i => i.status === 'LOW_STOCK').length;
      const totalMonthInflow = list.reduce((sum, i) => sum + i.monthInflow, 0);
      const totalMonthOutflow = list.reduce((sum, i) => sum + i.monthOutflow, 0);

      return {
        isHQReport: false,
        list,
        totalItems,
        totalHqQty: 0,
        totalWarehouseQty: 0,
        totalFortressQty: 0,
        totalConsolidatedQty: totalMonthEndQty,
        totalMonthEndQty,
        totalValuation,
        inStockItemsCount,
        outOfStockItemsCount,
        lowStockItemsCount,
        totalMonthInflow,
        totalMonthOutflow,
        cutoffDateTimeStr,
        reportBranchName: activeReportBranch.name
      };
    }
  }, [items, stocks, movements, monthCutoffInfo, isHQReport, hqBranch, warehouseBranch, fortressBranch, activeReportBranch]);

  // 篩選後供介面展示的清單
  const filteredReportList = useMemo(() => {
    return monthlyReportData.list.filter(entry => {
      // 搜尋關鍵字
      if (searchQuery.trim()) {
        const q = searchQuery.toLowerCase().trim();
        const nameMatch = entry.item.name.toLowerCase().includes(q);
        const skuMatch = entry.item.sku?.toLowerCase().includes(q);
        if (!nameMatch && !skuMatch) return false;
      }

      // 類別篩選
      if (categoryFilter !== 'ALL' && entry.item.category !== categoryFilter) {
        return false;
      }

      // 狀態篩選 (非總校模式下篩選狀態，總校模式下以在庫/零庫存篩選)
      if (!monthlyReportData.isHQReport) {
        if (statusFilter === 'IN_STOCK' && entry.monthEndQty <= 0) return false;
        if (statusFilter === 'LOW_STOCK' && entry.status !== 'LOW_STOCK') return false;
        if (statusFilter === 'OUT_OF_STOCK' && entry.monthEndQty !== 0) return false;
      } else {
        if (statusFilter === 'IN_STOCK' && entry.total3LocationsQty <= 0) return false;
        if (statusFilter === 'OUT_OF_STOCK' && entry.total3LocationsQty !== 0) return false;
      }

      return true;
    });
  }, [monthlyReportData.list, monthlyReportData.isHQReport, searchQuery, categoryFilter, statusFilter]);

  // A4 PDF 分頁排版計算結構：大幅提高版面利用率，盡最大可能將表格完整 Group 在同一版 (單頁 A4 內)，品項過多時才智慧分頁
  interface ReportPageConfig {
    pageIndex: number;
    items: typeof monthlyReportData.list;
    startIndex: number;
    isFirstPage: boolean;
    isLastPage: boolean;
    showSignatures: boolean;
    showKPI: boolean;
    showFullHeader: boolean;
    showTotalRow: boolean;
  }

  const paginatedReportPages = useMemo(() => {
    const list = monthlyReportData.list;
    const totalCount = list.length;

    // 1. 若資料量 ≤ 28 筆，透過緊湊排版將完整抬頭、KPI摘要、全量表格、總計行與三方簽署蓋印全部 Group 在同一張 A4 內
    if (totalCount <= 28) {
      return {
        pages: [{
          pageIndex: 1,
          items: list,
          startIndex: 0,
          isFirstPage: true,
          isLastPage: true,
          showSignatures: true,
          showKPI: true,
          showFullHeader: true,
          showTotalRow: true,
        }] as ReportPageConfig[],
        totalPages: 1
      };
    }

    // 2. 超過 28 筆時，依最大單頁容納量分流，確保每頁容納最多品項，避免過度分散
    const pages: ReportPageConfig[] = [];
    let currentIndex = 0;
    let pageNum = 1;

    // 第一頁：完整抬頭 + KPI 統計摘要 + 前 26 筆品項
    const firstPageCount = 26;
    pages.push({
      pageIndex: pageNum++,
      items: list.slice(0, firstPageCount),
      startIndex: 0,
      isFirstPage: true,
      isLastPage: false,
      showSignatures: false,
      showKPI: true,
      showFullHeader: true,
      showTotalRow: false,
    });
    currentIndex = firstPageCount;

    // 後續頁次（中繼頁與末頁）
    while (currentIndex < totalCount) {
      const remainingCount = totalCount - currentIndex;

      // 若剩餘筆數 ≤ 30 筆，作為末頁，完整容納剩餘品項 + 總計行 + 三方簽署蓋印
      if (remainingCount <= 30) {
        pages.push({
          pageIndex: pageNum++,
          items: list.slice(currentIndex),
          startIndex: currentIndex,
          isFirstPage: false,
          isLastPage: true,
          showSignatures: true,
          showKPI: false,
          showFullHeader: false,
          showTotalRow: true,
        });
        currentIndex = totalCount;
      } 
      // 若剩餘筆數介於 31 到 56 筆之間，均勻平分至兩頁，保證每頁飽滿
      else if (remainingCount <= 56) {
        const takeHalf = Math.ceil(remainingCount / 2);
        pages.push({
          pageIndex: pageNum++,
          items: list.slice(currentIndex, currentIndex + takeHalf),
          startIndex: currentIndex,
          isFirstPage: false,
          isLastPage: false,
          showSignatures: false,
          showKPI: false,
          showFullHeader: false,
          showTotalRow: false,
        });
        currentIndex += takeHalf;

        // 末頁容納剩餘項目 + 總計行 + 簽署蓋印
        pages.push({
          pageIndex: pageNum++,
          items: list.slice(currentIndex),
          startIndex: currentIndex,
          isFirstPage: false,
          isLastPage: true,
          showSignatures: true,
          showKPI: false,
          showFullHeader: false,
          showTotalRow: true,
        });
        currentIndex = totalCount;
      } 
      // 剩餘超過 56 筆時，中繼頁每頁容納 34 筆
      else {
        const takeChunk = 34;
        pages.push({
          pageIndex: pageNum++,
          items: list.slice(currentIndex, currentIndex + takeChunk),
          startIndex: currentIndex,
          isFirstPage: false,
          isLastPage: false,
          showSignatures: false,
          showKPI: false,
          showFullHeader: false,
          showTotalRow: false,
        });
        currentIndex += takeChunk;
      }
    }

    return {
      pages,
      totalPages: pages.length
    };
  }, [monthlyReportData.list]);

  // 所有品項類別
  const allCategories = useMemo(() => {
    const set = new Set<string>();
    items.forEach(i => {
      if (i.category && !isExcludedStocktakeCategory(i.category)) {
        set.add(i.category);
      }
    });
    return Array.from(set);
  }, [items]);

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

          // 核心修復：同步寫入 stock_movements 流水帳，確保盤點產生的差異記錄在流水帳中
          const movementsToLog: Omit<StockMovement, 'id' | 'date' | 'operator'>[] = [];
          newRecords.forEach(r => {
            if (r.monthlyVariance !== 0 && counts[r.itemId] !== undefined) {
              movementsToLog.push({
                branchId: robustNormalizeId(branch.id),
                itemId: robustNormalizeId(r.itemId),
                type: 'Stocktake',
                change: r.monthlyVariance,
                resultQty: r.actualQty,
                note: `盤點調整 (批次 #${sessionId})`
              });
            }
          });
          if (movementsToLog.length > 0 && recordMovements) {
            await recordMovements(movementsToLog);
          }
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
        const distRecordForDB = {
          id: `DIST-REC-${Date.now()}`,
          studentName: studentName.trim(),
          orderId: orderId.trim(),
          item_id: item.id,
          branch_id: branch.id,
          qty: recoveryQty,
          status: 'Distributed',
          created_at: timestamp,
          distributed_at: timestamp,
          operator: user.username,
          expected_date: '未定'
        };
        const distRecordPayload: DistributionRecord = {
          id: distRecordForDB.id,
          studentName: distRecordForDB.studentName,
          orderId: distRecordForDB.orderId,
          itemId: item.id,
          branchId: branch.id,
          qty: recoveryQty,
          status: 'Distributed',
          createdAt: timestamp,
          distributedAt: timestamp,
          operator: user.username,
          expectedDate: '未定'
        };
        const { error: distError } = await supabase.from('distribution_records').insert([toDBRecord(distRecordForDB)]);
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
          setDistributionRecords(prev => [distRecordPayload, ...prev]);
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

  // 匯出指定月份 Stock Report 至 Excel (XLSX) - 截自當月最後一天 23:59:59
  const handleExportMonthlyExcel = () => {
    try {
      const { isHQReport, list, totalItems, totalHqQty, totalWarehouseQty, totalFortressQty, totalConsolidatedQty, totalMonthEndQty, totalValuation, inStockItemsCount, outOfStockItemsCount, totalMonthInflow, totalMonthOutflow, cutoffDateTimeStr, reportBranchName } = monthlyReportData;

      const rows: any[][] = [];

      if (isHQReport) {
        // 總校報告：同時顯示總校、倉庫與炮台山的庫存，不需要顯示單價、總估值、狀態
        rows.push(["ICanCode Limited - 月度庫存結存報告 (總校・倉庫・炮台山 彙總)"]);
        rows.push(["報告月份:", selectedMonth, "", "截數基準時間:", cutoffDateTimeStr, "", "統計範圍:", "總校 + 葵涌中央倉庫 + 炮台山分校", "", "匯出日期:", new Date().toLocaleDateString('zh-HK')]);
        rows.push([
          "總品項數:", `${totalItems} 項`,
          "", "總校月末存量:", `${totalHqQty} 件`,
          "", "倉庫月末存量:", `${totalWarehouseQty} 件`,
          "", "炮台山月末存量:", `${totalFortressQty} 件`,
          "", "三區總存量:", `${totalConsolidatedQty} 件`
        ]);
        rows.push([]);

        // 表頭
        rows.push([
          "項次",
          "教材/物資品項名稱",
          "SKU",
          "物資類別",
          "總校庫存 (件)",
          "倉庫庫存 (件)",
          "炮台山庫存 (件)",
          "三區合計存量 (件)",
          "當月總入庫 (+)",
          "當月總出庫 (-)"
        ]);

        list.forEach((entry, idx) => {
          rows.push([
            idx + 1,
            entry.item.name,
            entry.item.sku || '',
            entry.item.category || '',
            entry.hqQty,
            entry.warehouseQty,
            entry.fortressQty,
            entry.total3LocationsQty,
            entry.monthInflow > 0 ? `+${entry.monthInflow}` : 0,
            entry.monthOutflow > 0 ? `-${entry.monthOutflow}` : 0
          ]);
        });

        // 總計行
        rows.push([]);
        rows.push([
          "總計 (TOTAL)",
          `共 ${totalItems} 項品項`,
          "",
          "",
          totalHqQty,
          totalWarehouseQty,
          totalFortressQty,
          totalConsolidatedQty,
          totalMonthInflow > 0 ? `+${totalMonthInflow}` : 0,
          totalMonthOutflow > 0 ? `-${totalMonthOutflow}` : 0
        ]);

        const wb = XLSX.utils.book_new();
        const ws = XLSX.utils.aoa_to_sheet(rows);

        // 設定欄寬
        ws['!cols'] = [
          { wch: 6 },  // 項次
          { wch: 34 }, // 名稱
          { wch: 14 }, // SKU
          { wch: 14 }, // 類別
          { wch: 16 }, // 總校庫存
          { wch: 16 }, // 倉庫庫存
          { wch: 16 }, // 炮台山庫存
          { wch: 18 }, // 三區合計
          { wch: 14 }, // 當月入庫
          { wch: 14 }  // 當月出庫
        ];

        XLSX.utils.book_append_sheet(wb, ws, `總校及倉庫炮台山_${selectedMonth}`);
        const fileName = `ICanCode_月度庫存結存報告_總校倉庫炮台山_${selectedMonth}.xlsx`;
        XLSX.writeFile(wb, fileName);
        notify(`已成功匯出【${selectedMonth}】總校、倉庫與炮台山月度庫存結存報告 Excel：${fileName}`, "success");
      } else {
        // 各分校報告：包含單價、總估值、存量狀態
        rows.push(["ICanCode Limited - 月度庫存結存報告 (Monthly Stock Balance Report)"]);
        rows.push(["報告月份:", selectedMonth, "", "截數基準時間:", cutoffDateTimeStr, "", "分校/校區:", reportBranchName, "", "匯出日期:", new Date().toLocaleDateString('zh-HK')]);
        rows.push([
          "總品項數:", `${totalItems} 項`,
          "", "月末庫存總量:", `${totalMonthEndQty} 件`,
          "", "月末庫存總估值:", `HK$ ${totalValuation.toLocaleString()}`,
          "", "充足品項:", `${inStockItemsCount} 項`,
          "", "零庫存:", `${outOfStockItemsCount} 項`
        ]);
        rows.push([]);

        // 表頭
        rows.push([
          "項次",
          "教材/物資品項名稱",
          "SKU",
          "物資類別",
          "截自月末 23:59 庫存量",
          "單價 (HKD)",
          "庫存總值 (HKD)",
          "存量狀態",
          "當月總入庫 (+)",
          "當月總出庫 (-)",
          "安全庫存下限"
        ]);

        list.forEach((entry, idx) => {
          let statusText = "存量充足";
          if (entry.status === 'OUT_OF_STOCK') statusText = "零庫存 (缺貨)";
          else if (entry.status === 'LOW_STOCK') statusText = `庫存偏低 (≤ ${entry.minThreshold})`;

          rows.push([
            idx + 1,
            entry.item.name,
            entry.item.sku || '',
            entry.item.category || '',
            entry.monthEndQty,
            entry.unitPrice,
            entry.totalValuation,
            statusText,
            entry.monthInflow > 0 ? `+${entry.monthInflow}` : 0,
            entry.monthOutflow > 0 ? `-${entry.monthOutflow}` : 0,
            entry.minThreshold
          ]);
        });

        // 總計行
        rows.push([]);
        rows.push([
          "總計 (TOTAL)",
          `共 ${totalItems} 項品項`,
          "",
          "",
          totalMonthEndQty,
          "",
          totalValuation,
          `正常 ${inStockItemsCount} / 缺貨 ${outOfStockItemsCount}`,
          totalMonthInflow > 0 ? `+${totalMonthInflow}` : 0,
          totalMonthOutflow > 0 ? `-${totalMonthOutflow}` : 0,
          ""
        ]);

        const wb = XLSX.utils.book_new();
        const ws = XLSX.utils.aoa_to_sheet(rows);

        // 設定欄寬
        ws['!cols'] = [
          { wch: 6 },
          { wch: 34 },
          { wch: 14 },
          { wch: 14 },
          { wch: 22 },
          { wch: 12 },
          { wch: 16 },
          { wch: 16 },
          { wch: 14 },
          { wch: 14 },
          { wch: 14 }
        ];

        XLSX.utils.book_append_sheet(wb, ws, `月末庫存_${selectedMonth}`);
        const fileName = `ICanCode_月度庫存結存報告_${reportBranchName}_${selectedMonth}.xlsx`;
        XLSX.writeFile(wb, fileName);
        notify(`已成功匯出【${selectedMonth}】${reportBranchName} 月度庫存結存報告 Excel：${fileName}`, "success");
      }
    } catch (err: any) {
      console.error('Excel export error:', err);
      notify('匯出 Excel 報告失敗：' + (err.message || '請稍後重試'), 'error');
    }
  };

  // 匯出指定月份 Stock Report 至 CSV - 截自當月最後一天 23:59:59
  const handleExportMonthlyCSV = () => {
    try {
      const { isHQReport, list, cutoffDateTimeStr, reportBranchName } = monthlyReportData;
      let csvContent = "";
      let fileName = "";

      if (isHQReport) {
        const headers = ["項次", "物資品項", "SKU", "類別", "總校庫存", "倉庫庫存", "炮台山庫存", "三區合計存量", "當月總入庫", "當月總出庫"];
        const rows = list.map((entry, idx) => {
          return [
            idx + 1,
            `"${entry.item.name.replace(/"/g, '""')}"`,
            `"${(entry.item.sku || '').replace(/"/g, '""')}"`,
            `"${(entry.item.category || '').replace(/"/g, '""')}"`,
            entry.hqQty,
            entry.warehouseQty,
            entry.fortressQty,
            entry.total3LocationsQty,
            entry.monthInflow,
            entry.monthOutflow
          ].join(",");
        });

        csvContent = "\uFEFF" + [
          `# ICanCode Limited - 月度庫存結存報告 (總校・倉庫・炮台山 彙總 - ${selectedMonth}) - 截數時間: ${cutoffDateTimeStr}`,
          headers.join(","),
          ...rows
        ].join("\n");
        fileName = `ICanCode_月度庫存結存報告_總校倉庫炮台山_${selectedMonth}.csv`;
      } else {
        const headers = ["項次", "物資品項", "SKU", "類別", `截自月末23:59庫存量`, "單價(HKD)", "庫存總值(HKD)", "存量狀態", "當月總入庫", "當月總出庫"];
        const rows = list.map((entry, idx) => {
          let statusText = "存量充足";
          if (entry.status === 'OUT_OF_STOCK') statusText = "零庫存";
          else if (entry.status === 'LOW_STOCK') statusText = "庫存偏低";

          return [
            idx + 1,
            `"${entry.item.name.replace(/"/g, '""')}"`,
            `"${(entry.item.sku || '').replace(/"/g, '""')}"`,
            `"${(entry.item.category || '').replace(/"/g, '""')}"`,
            entry.monthEndQty,
            entry.unitPrice,
            entry.totalValuation,
            `"${statusText}"`,
            entry.monthInflow,
            entry.monthOutflow
          ].join(",");
        });

        csvContent = "\uFEFF" + [
          `# ICanCode Limited - 月度庫存結存報告 (${selectedMonth}) - 分校: ${reportBranchName} - 截數時間: ${cutoffDateTimeStr}`,
          headers.join(","),
          ...rows
        ].join("\n");
        fileName = `ICanCode_月度庫存結存報告_${reportBranchName}_${selectedMonth}.csv`;
      }

      const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
      const link = document.createElement("a");
      link.href = URL.createObjectURL(blob);
      link.download = fileName;
      link.click();
      notify(`已成功匯出【${selectedMonth}】月度庫存結存報告 CSV`, "success");
    } catch (err: any) {
      console.error('CSV export error:', err);
      notify('匯出 CSV 報告失敗', 'error');
    }
  };

  // 匯出指定月份 Stock Report 至 PDF (A4 審計官方格式，支援自動分頁) - 截自當月最後一天 23:59:59
  const handleExportMonthlyPDF = async () => {
    setIsExportingPDF(true);
    notify(`正在繪製並生成【${selectedMonth}】月度庫存結存報告 A4 PDF（共 ${paginatedReportPages.totalPages} 頁）...`, 'info');

    await new Promise(r => setTimeout(r, 250));

    try {
      if (!monthlyReportPdfRef.current) {
        throw new Error('無法載入 PDF 模版容器');
      }

      const pageElements = monthlyReportPdfRef.current.querySelectorAll<HTMLElement>('.monthly-report-pdf-page');
      if (pageElements.length === 0) {
        throw new Error('無法載入報表分頁內容');
      }

      const pdf = new jsPDF({
        orientation: 'p',
        unit: 'mm',
        format: 'a4',
        compress: true
      });

      const pdfWidth = pdf.internal.pageSize.getWidth();
      const pdfHeight = pdf.internal.pageSize.getHeight();

      for (let i = 0; i < pageElements.length; i++) {
        if (i > 0) {
          pdf.addPage('a4', 'p');
        }

        const pageEl = pageElements[i];
        const canvas = await html2canvas(pageEl, {
          scale: 2,
          useCORS: true,
          logging: false,
          backgroundColor: '#ffffff',
          width: 794,
          height: 1123,
          windowWidth: 850
        });

        const imgData = canvas.toDataURL('image/png');
        pdf.addImage(imgData, 'PNG', 0, 0, pdfWidth, pdfHeight, undefined, 'FAST');
      }

      const fileName = monthlyReportData.isHQReport
        ? `ICanCode_月度庫存結存報告_總校倉庫炮台山_${selectedMonth}.pdf`
        : `ICanCode_月度庫存結存報告_${monthlyReportData.reportBranchName}_${selectedMonth}.pdf`;

      pdf.save(fileName);
      notify(`已成功匯出【${selectedMonth}】月度庫存結存報告 PDF（A4 格式，共 ${pageElements.length} 頁）：${fileName}`, 'success');
    } catch (err: any) {
      console.error('PDF export error:', err);
      notify('生成 PDF 報告失敗：' + (err.message || '請重試'), 'error');
    } finally {
      setIsExportingPDF(false);
    }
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
WHERE i.category NOT IN ('Account', 'Certificate', 'Exam', 'Part', 'Non-Stock')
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
      {/* 頂部頁籤選單 */}
      <div className="flex bg-white dark:bg-dark-card rounded-3xl border-2 dark:border-dark-border shadow-md p-1.5 gap-1.5">
        <button 
          onClick={() => { setActiveTab('process'); setSelectedSessionId(null); }} 
          className={`flex-1 py-3 font-black text-xs flex items-center justify-center space-x-2 rounded-2xl transition-all ${activeTab === 'process' ? 'bg-brand-blue text-white shadow-lg' : 'text-gray-400 dark:text-gray-500 hover:bg-gray-50'}`}
        >
          <ClipboardCheck className="w-4 h-4" /><span>執行盤點</span>
        </button>
        <button 
          onClick={() => { setActiveTab('history'); }} 
          className={`flex-1 py-3 font-black text-xs flex items-center justify-center space-x-2 rounded-2xl transition-all ${activeTab === 'history' ? 'bg-brand-group dark:bg-gray-100 dark:text-gray-900 text-white shadow-lg' : 'text-gray-400 dark:text-gray-500 hover:bg-gray-50'}`}
        >
          <History className="w-4 h-4" /><span>歷史批次</span>
        </button>
        <button 
          onClick={() => { setActiveTab('report'); setSelectedSessionId(null); }} 
          className={`flex-1 py-3 font-black text-xs flex items-center justify-center space-x-2 rounded-2xl transition-all ${activeTab === 'report' ? 'bg-brand-teal text-white shadow-lg' : 'text-gray-400 dark:text-gray-500 hover:bg-gray-50'}`}
        >
          <FileSpreadsheet className="w-4 h-4" /><span>月度庫存報告</span>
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
      
      {/* 頁籤 1：執行盤點 */}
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

      {/* 頁籤 2：歷史批次 */}
      {activeTab === 'history' && !dbErrorStatus && (
        <div className="space-y-6 animate-in slide-in-from-bottom-4">
          {/* 快捷月度報表導引橫幅 */}
          <div className="bg-gradient-to-r from-brand-teal/15 via-brand-blue/10 to-transparent border-2 border-brand-teal/30 p-5 rounded-[2.5rem] flex flex-col md:flex-row items-center justify-between gap-4 shadow-sm">
            <div className="flex items-center space-x-4">
              <div className="p-3 bg-brand-teal text-white rounded-2xl shadow-md">
                <FileSpreadsheet className="w-6 h-6" />
              </div>
              <div>
                <h3 className="text-sm font-black text-gray-900 dark:text-gray-100">需要整月的庫存與盤點彙總報表？</h3>
                <p className="text-xs text-gray-500 dark:text-gray-400 font-bold mt-0.5">點擊切換至月度庫存報告，即可挑選指定月份匯出完整 Excel / PDF Stock Report。</p>
              </div>
            </div>
            <button 
              onClick={() => { setActiveTab('report'); setSelectedSessionId(null); }}
              className="px-5 py-2.5 bg-brand-teal text-white rounded-xl font-black text-xs hover:bg-brand-teal/90 transition-all flex items-center space-x-1.5 shadow-md shrink-0 active:scale-95"
            >
              <span>切換至月度庫存報告</span>
              <ChevronRight className="w-4 h-4" />
            </button>
          </div>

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

      {/* 頁籤 3：月度庫存報告 (Stock Report) */}
      {activeTab === 'report' && !dbErrorStatus && (
        <div className="space-y-6 animate-in slide-in-from-bottom-4">
          {/* 月份與校區選擇與匯出工具列 */}
          <div className="bg-white dark:bg-dark-card p-6 md:p-8 rounded-[2.5rem] border-2 dark:border-dark-border shadow-xl space-y-6">
            <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-6">
              <div className="flex items-center space-x-4">
                <div className="p-3 bg-brand-teal/10 rounded-2xl text-brand-teal shadow-inner">
                  <FileSpreadsheet className="w-7 h-7" />
                </div>
                <div>
                  <h2 className="text-xl font-black text-gray-900 dark:text-gray-100 flex items-center gap-2">
                    <span>月度庫存報告 (Stock Report)</span>
                    {monthlyReportData.isHQReport && (
                      <span className="px-2.5 py-0.5 bg-brand-blue/10 text-brand-blue border border-brand-blue/20 rounded-lg text-xs font-black">
                        總校彙總 (含總校・倉庫・炮台山)
                      </span>
                    )}
                  </h2>
                  <p className="text-xs text-gray-500 dark:text-gray-400 font-bold mt-1">
                    匯出截自當月最後一天 23:59 之官方庫存結存量 • <span className="text-brand-teal font-extrabold">{monthlyReportData.reportBranchName}</span>
                  </p>
                </div>
              </div>

              {/* 匯出動作按鈕組 */}
              <div className="flex flex-wrap items-center gap-3">
                <button
                  onClick={handleExportMonthlyPDF}
                  disabled={isExportingPDF}
                  className="px-5 py-3 bg-brand-blue text-white rounded-2xl font-black text-xs flex items-center space-x-2 shadow-lg hover:bg-brand-blue/90 active:scale-95 transition-all disabled:opacity-50"
                  title="匯出 A4 正式審計 PDF 報告"
                >
                  <Printer className="w-4 h-4" />
                  <span>{isExportingPDF ? '生成中...' : '匯出 PDF 報告'}</span>
                </button>

                <button
                  onClick={handleExportMonthlyExcel}
                  className="px-5 py-3 bg-brand-teal text-white rounded-2xl font-black text-xs flex items-center space-x-2 shadow-lg hover:bg-brand-teal/90 active:scale-95 transition-all"
                  title="匯出 Excel (.xlsx) 試算表"
                >
                  <FileSpreadsheet className="w-4 h-4" />
                  <span>匯出 Excel (XLSX)</span>
                </button>

                <button
                  onClick={handleExportMonthlyCSV}
                  className="px-5 py-3 bg-gray-900 dark:bg-gray-100 dark:text-gray-900 text-white rounded-2xl font-black text-xs flex items-center space-x-2 shadow-md hover:bg-gray-800 transition-all"
                  title="匯出 CSV 格式"
                >
                  <Download className="w-4 h-4" />
                  <span>匯出 CSV</span>
                </button>
              </div>
            </div>

            {/* 月份與分校選擇區 */}
            <div className="pt-4 border-t dark:border-dark-border flex flex-col md:flex-row md:items-center justify-between gap-4">
              <div className="flex flex-wrap items-center gap-4">
                {/* 校區切換 (支援 Master/Admin 或多校區切換) */}
                {branches && branches.length > 0 && (
                  <div className="flex items-center gap-2">
                    <label className="text-xs font-black text-gray-500 dark:text-gray-400 uppercase tracking-wider flex items-center">
                      <Building2 className="w-4 h-4 mr-1 text-brand-blue" /> 報表校區：
                    </label>
                    <select
                      value={selectedReportBranchId}
                      onChange={(e) => setSelectedReportBranchId(e.target.value)}
                      className="px-3 py-2 bg-gray-50 dark:bg-dark-bg border-2 border-gray-200 dark:border-dark-border focus:border-brand-teal rounded-xl text-xs font-black outline-none transition-all dark:text-gray-100"
                    >
                      {branches.map(b => (
                        <option key={b.id} value={b.id}>
                          {b.id === 'main' || b.type === BranchType.MAIN || b.name.includes('總校')
                            ? `${b.name} (同時顯示總校・倉庫・炮台山)`
                            : b.name}
                        </option>
                      ))}
                    </select>
                  </div>
                )}

                <div className="flex items-center gap-2">
                  <label className="text-xs font-black text-gray-500 dark:text-gray-400 uppercase tracking-wider flex items-center">
                    <CalendarDays className="w-4 h-4 mr-1 text-brand-teal" /> 報告月份：
                  </label>
                  <input 
                    type="month"
                    value={selectedMonth}
                    onChange={(e) => setSelectedMonth(e.target.value)}
                    className="px-4 py-2 bg-gray-50 dark:bg-dark-bg border-2 border-gray-200 dark:border-dark-border focus:border-brand-teal rounded-xl text-sm font-black outline-none transition-all dark:text-gray-100"
                  />
                  <span className="px-3 py-1.5 bg-blue-50 dark:bg-blue-900/20 text-blue-700 dark:text-blue-300 rounded-xl text-xs font-black border border-blue-200 dark:border-blue-800">
                    截數：{monthCutoffInfo.cutoffDateTimeStr}
                  </span>
                </div>
              </div>

              {/* 快捷月份按鈕 */}
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-[10px] font-black text-gray-400 uppercase">快捷：</span>
                {availableMonths.slice(0, 4).map(m => (
                  <button
                    key={m}
                    onClick={() => setSelectedMonth(m)}
                    className={`px-3 py-1.5 rounded-xl text-xs font-black transition-all ${selectedMonth === m ? 'bg-brand-teal text-white shadow-sm' : 'bg-gray-100 dark:bg-dark-bg text-gray-600 dark:text-gray-400 hover:bg-gray-200'}`}
                  >
                    {m === getCurrentMonthStr() ? `${m} (本月)` : m}
                  </button>
                ))}
              </div>
            </div>
          </div>

          {/* 月度指標概覽 (KPI Summary Cards) */}
          {monthlyReportData.isHQReport ? (
            /* 總校模式 KPI：品項總數、總校存量、倉庫存量、炮台山存量、三區總存量、當月流動 (不顯示估值) */
            <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-4">
              <div className="bg-white dark:bg-dark-card p-5 rounded-3xl border-2 dark:border-dark-border shadow-md">
                <p className="text-[10px] font-black text-gray-400 uppercase tracking-wider">在庫品項總數</p>
                <div className="flex items-baseline space-x-1 mt-1">
                  <p className="text-2xl font-black text-gray-900 dark:text-gray-100 tabular-nums">
                    {monthlyReportData.totalItems}
                  </p>
                  <p className="text-xs font-bold text-gray-400">項</p>
                </div>
                <p className="text-[10px] text-gray-400 mt-1 font-bold">實體教材物資品項</p>
              </div>

              <div className="bg-white dark:bg-dark-card p-5 rounded-3xl border-2 dark:border-dark-border shadow-md">
                <p className="text-[10px] font-black text-brand-blue uppercase tracking-wider">總校月末存量</p>
                <p className="text-2xl font-black text-brand-blue mt-1 tabular-nums">
                  {monthlyReportData.totalHqQty} <span className="text-xs font-bold text-gray-400">件</span>
                </p>
                <p className="text-[10px] text-gray-400 mt-1 font-bold">九龍灣/主校區存量</p>
              </div>

              <div className="bg-white dark:bg-dark-card p-5 rounded-3xl border-2 dark:border-dark-border shadow-md">
                <p className="text-[10px] font-black text-indigo-500 uppercase tracking-wider">葵涌中央倉庫存量</p>
                <p className="text-2xl font-black text-indigo-600 dark:text-indigo-400 mt-1 tabular-nums">
                  {monthlyReportData.totalWarehouseQty} <span className="text-xs font-bold text-gray-400">件</span>
                </p>
                <p className="text-[10px] text-gray-400 mt-1 font-bold">中央庫存儲備</p>
              </div>

              <div className="bg-white dark:bg-dark-card p-5 rounded-3xl border-2 dark:border-dark-border shadow-md">
                <p className="text-[10px] font-black text-purple-500 uppercase tracking-wider">炮台山分校存量</p>
                <p className="text-2xl font-black text-purple-600 dark:text-purple-400 mt-1 tabular-nums">
                  {monthlyReportData.totalFortressQty} <span className="text-xs font-bold text-gray-400">件</span>
                </p>
                <p className="text-[10px] text-gray-400 mt-1 font-bold">炮台山校區存量</p>
              </div>

              <div className="bg-white dark:bg-dark-card p-5 rounded-3xl border-2 border-brand-teal/30 dark:border-brand-teal/30 shadow-md">
                <p className="text-[10px] font-black text-brand-teal uppercase tracking-wider">三區合計總存量</p>
                <p className="text-2xl font-black text-brand-teal mt-1 tabular-nums">
                  {monthlyReportData.totalConsolidatedQty} <span className="text-xs font-bold text-gray-400">件</span>
                </p>
                <p className="text-[10px] text-gray-400 mt-1 font-bold">總校+倉庫+炮台山</p>
              </div>

              <div className="bg-white dark:bg-dark-card p-5 rounded-3xl border-2 dark:border-dark-border shadow-md">
                <p className="text-[10px] font-black text-gray-400 uppercase tracking-wider">當月三區進出量</p>
                <div className="flex items-center space-x-2 mt-1">
                  <span className="text-base font-black text-brand-teal tabular-nums">+{monthlyReportData.totalMonthInflow}</span>
                  <span className="text-gray-300">/</span>
                  <span className="text-base font-black text-brand-pink tabular-nums">-{monthlyReportData.totalMonthOutflow}</span>
                </div>
                <p className="text-[10px] text-gray-400 mt-1 font-bold">當月入庫 / 出庫總計</p>
              </div>
            </div>
          ) : (
            /* 單一分校模式 KPI：品項總數、月末存量、總估值、存量充足、零庫存、偏低警示 */
            <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-4">
              <div className="bg-white dark:bg-dark-card p-5 rounded-3xl border-2 dark:border-dark-border shadow-md">
                <p className="text-[10px] font-black text-gray-400 uppercase tracking-wider">在庫品項總數</p>
                <div className="flex items-baseline space-x-1 mt-1">
                  <p className="text-2xl font-black text-gray-900 dark:text-gray-100 tabular-nums">
                    {monthlyReportData.totalItems}
                  </p>
                  <p className="text-xs font-bold text-gray-400">項</p>
                </div>
                <p className="text-[10px] text-gray-400 mt-1 font-bold">實體教材物資品項</p>
              </div>

              <div className="bg-white dark:bg-dark-card p-5 rounded-3xl border-2 dark:border-dark-border shadow-md">
                <p className="text-[10px] font-black text-gray-400 uppercase tracking-wider">月末庫存總存量</p>
                <p className="text-2xl font-black text-brand-blue mt-1 tabular-nums">
                  {monthlyReportData.totalMonthEndQty}
                </p>
                <p className="text-[10px] text-gray-400 mt-1 font-bold">截至當月 23:59 總件數</p>
              </div>

              <div className="bg-white dark:bg-dark-card p-5 rounded-3xl border-2 dark:border-dark-border shadow-md">
                <p className="text-[10px] font-black text-gray-400 uppercase tracking-wider">月末庫存總估值</p>
                <p className="text-2xl font-black text-emerald-600 dark:text-emerald-400 mt-1 tabular-nums text-ellipsis overflow-hidden whitespace-nowrap">
                  HK${monthlyReportData.totalValuation.toLocaleString()}
                </p>
                <p className="text-[10px] text-gray-400 mt-1 font-bold">資產價值總計</p>
              </div>

              <div className="bg-white dark:bg-dark-card p-5 rounded-3xl border-2 dark:border-dark-border shadow-md">
                <p className="text-[10px] font-black text-gray-400 uppercase tracking-wider">存量充足品項</p>
                <p className="text-2xl font-black text-brand-teal mt-1 tabular-nums">
                  {monthlyReportData.inStockItemsCount} <span className="text-xs font-bold text-gray-400">項</span>
                </p>
                <p className="text-[10px] text-gray-400 mt-1 font-bold">
                  佔比 {monthlyReportData.totalItems > 0 ? Math.round((monthlyReportData.inStockItemsCount / monthlyReportData.totalItems) * 100) : 100}%
                </p>
              </div>

              <div className="bg-white dark:bg-dark-card p-5 rounded-3xl border-2 dark:border-dark-border shadow-md">
                <p className="text-[10px] font-black text-gray-400 uppercase tracking-wider">零庫存 / 缺貨</p>
                <p className={`text-2xl font-black mt-1 tabular-nums ${monthlyReportData.outOfStockItemsCount > 0 ? 'text-brand-pink' : 'text-gray-400'}`}>
                  {monthlyReportData.outOfStockItemsCount} <span className="text-xs font-bold text-gray-400">項</span>
                </p>
                <p className="text-[10px] text-gray-400 mt-1 font-bold">需補貨品項</p>
              </div>

              <div className="bg-white dark:bg-dark-card p-5 rounded-3xl border-2 dark:border-dark-border shadow-md">
                <p className="text-[10px] font-black text-gray-400 uppercase tracking-wider">庫存偏低警示</p>
                <p className="text-2xl font-black text-brand-yellow mt-1 tabular-nums">
                  {monthlyReportData.lowStockItemsCount} <span className="text-xs font-bold text-gray-400">項</span>
                </p>
                <p className="text-[10px] text-gray-400 mt-1 font-bold">低於安全下限</p>
              </div>
            </div>
          )}

          {/* 搜尋與過濾列 */}
          <div className="bg-white dark:bg-dark-card p-5 rounded-3xl border-2 dark:border-dark-border shadow-md flex flex-col md:flex-row md:items-center justify-between gap-4">
            <div className="flex-1 flex items-center space-x-3">
              <div className="relative flex-1 max-w-md">
                <Search className="w-4 h-4 text-gray-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
                <input 
                  type="text"
                  placeholder="搜尋品項名稱或 SKU..."
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  className="w-full pl-9 pr-4 py-2.5 bg-gray-50 dark:bg-dark-bg border dark:border-dark-border rounded-xl text-xs font-bold outline-none focus:border-brand-teal transition-all dark:text-gray-100"
                />
              </div>

              <select
                value={categoryFilter}
                onChange={(e) => setCategoryFilter(e.target.value)}
                className="px-3 py-2.5 bg-gray-50 dark:bg-dark-bg border dark:border-dark-border rounded-xl text-xs font-bold outline-none focus:border-brand-teal dark:text-gray-100"
              >
                <option value="ALL">全部分類 ({allCategories.length})</option>
                {allCategories.map(cat => (
                  <option key={cat} value={cat}>{cat}</option>
                ))}
              </select>
            </div>

            {/* 狀態過濾 Pills */}
            <div className="flex flex-wrap items-center gap-1.5">
              {[
                { id: 'ALL', label: '全部' },
                { id: 'IN_STOCK', label: '有庫存' },
                ...(!monthlyReportData.isHQReport ? [{ id: 'LOW_STOCK', label: '庫存偏低' }] : []),
                { id: 'OUT_OF_STOCK', label: '零庫存' },
              ].map(tab => (
                <button
                  key={tab.id}
                  onClick={() => setStatusFilter(tab.id as any)}
                  className={`px-3 py-1.5 rounded-xl text-xs font-black transition-all ${statusFilter === tab.id ? 'bg-brand-teal text-white shadow-sm' : 'bg-gray-100 dark:bg-dark-bg text-gray-500 hover:bg-gray-200'}`}
                >
                  {tab.label}
                </button>
              ))}
            </div>
          </div>

          {/* 月度庫存明細表格 (Desktop) */}
          <div className="hidden lg:block bg-white dark:bg-dark-card rounded-[3rem] border-2 dark:border-dark-border overflow-hidden shadow-2xl">
            <div className="p-6 bg-gray-50/70 dark:bg-dark-bg/60 border-b-2 dark:border-dark-border flex items-center justify-between">
              <div className="flex items-center space-x-3">
                <span className="text-xs font-black text-gray-600 dark:text-gray-300">
                  【{selectedMonth}】月末庫存結存清冊 (共 {filteredReportList.length} 項品項)
                </span>
                {monthlyReportData.isHQReport && (
                  <span className="px-2.5 py-0.5 bg-blue-100 dark:bg-blue-900/30 text-blue-800 dark:text-blue-200 rounded-lg text-[10px] font-black">
                    總校・倉庫・炮台山 三區彙總模式
                  </span>
                )}
              </div>
              <span className="text-[10px] font-black text-gray-400 uppercase tracking-wider">
                校區：{monthlyReportData.reportBranchName} • 截數時間：{monthCutoffInfo.cutoffDateTimeStr}
              </span>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left">
                <thead className="bg-gray-50/50 dark:bg-dark-bg/40 text-[10px] font-black text-gray-400 uppercase tracking-widest border-b-2 dark:border-dark-border">
                  {monthlyReportData.isHQReport ? (
                    /* 總校模式表頭：不顯示單價、總估值、狀態 */
                    <tr>
                      <th className="px-6 py-4">項次</th>
                      <th className="px-6 py-4">教材/物資品項</th>
                      <th className="px-6 py-4">類別</th>
                      <th className="px-6 py-4 text-center text-brand-blue">總校庫存 (件)</th>
                      <th className="px-6 py-4 text-center text-indigo-600 dark:text-indigo-400">倉庫庫存 (件)</th>
                      <th className="px-6 py-4 text-center text-purple-600 dark:text-purple-400">炮台山庫存 (件)</th>
                      <th className="px-6 py-4 text-center text-brand-teal font-extrabold">三區合計存量 (件)</th>
                      <th className="px-6 py-4 text-center">當月入庫 (+)</th>
                      <th className="px-6 py-4 text-center">當月出庫 (-)</th>
                    </tr>
                  ) : (
                    /* 單一分校模式表頭：顯示單價、總估值、存量狀態 */
                    <tr>
                      <th className="px-6 py-4">項次</th>
                      <th className="px-6 py-4">教材/物資品項</th>
                      <th className="px-6 py-4">類別</th>
                      <th className="px-6 py-4 text-center">截自月末 23:59 庫存量</th>
                      <th className="px-6 py-4 text-center">單價 (HKD)</th>
                      <th className="px-6 py-4 text-center">庫存總值 (HKD)</th>
                      <th className="px-6 py-4 text-center">當月入庫 (+)</th>
                      <th className="px-6 py-4 text-center">當月出庫 (-)</th>
                      <th className="px-6 py-4 text-center">存量狀態</th>
                    </tr>
                  )}
                </thead>
                <tbody className="divide-y-2 divide-gray-100 dark:divide-dark-border">
                  {filteredReportList.map((entry, idx) => {
                    return (
                      <tr key={entry.item.id} className="hover:bg-gray-50/50 dark:hover:bg-dark-bg/30 transition-colors group">
                        <td className="px-6 py-4 text-xs font-mono font-bold text-gray-400">{idx + 1}</td>
                        <td className="px-6 py-4">
                          <div className="flex items-center space-x-3">
                            <div className="w-8 h-8 rounded-lg bg-gray-100 dark:bg-dark-bg flex items-center justify-center text-gray-400 group-hover:bg-brand-teal group-hover:text-white transition-all shadow-inner">
                              <Box className="w-4 h-4" />
                            </div>
                            <div>
                              <p className="text-sm font-black text-gray-900 dark:text-gray-100 leading-tight">{entry.item.name}</p>
                              <p className="text-[9px] font-mono text-gray-400 uppercase mt-0.5">{entry.item.sku}</p>
                            </div>
                          </div>
                        </td>
                        <td className="px-6 py-4">
                          <span className="px-2.5 py-1 bg-gray-100 dark:bg-dark-bg text-gray-600 dark:text-gray-300 text-[10px] font-black rounded-lg">
                            {entry.item.category}
                          </span>
                        </td>

                        {monthlyReportData.isHQReport ? (
                          /* 總校報告數據欄位：總校、倉庫、炮台山、三區合計、當月入庫、當月出庫 */
                          <>
                            <td className="px-6 py-4 text-center font-mono font-bold text-brand-blue">
                              {entry.hqQty}
                            </td>
                            <td className="px-6 py-4 text-center font-mono font-bold text-indigo-600 dark:text-indigo-400">
                              {entry.warehouseQty}
                            </td>
                            <td className="px-6 py-4 text-center font-mono font-bold text-purple-600 dark:text-purple-400">
                              {entry.fortressQty}
                            </td>
                            <td className="px-6 py-4 text-center font-mono font-black text-base text-gray-900 dark:text-gray-100">
                              <span className={`px-2.5 py-1 rounded-lg ${entry.total3LocationsQty === 0 ? 'bg-rose-50 text-rose-600 dark:bg-rose-900/30' : 'bg-brand-teal/10 text-brand-teal'}`}>
                                {entry.total3LocationsQty}
                              </span>
                            </td>
                            <td className="px-6 py-4 text-center font-black">
                              {entry.monthInflow > 0 ? (
                                <span className="text-xs text-brand-teal tabular-nums font-extrabold">+{entry.monthInflow}</span>
                              ) : (
                                <span className="text-xs text-gray-300">0</span>
                              )}
                            </td>
                            <td className="px-6 py-4 text-center font-black">
                              {entry.monthOutflow > 0 ? (
                                <span className="text-xs text-brand-pink tabular-nums font-extrabold">-{entry.monthOutflow}</span>
                              ) : (
                                <span className="text-xs text-gray-300">0</span>
                              )}
                            </td>
                          </>
                        ) : (
                          /* 單一分校報告數據欄位：月末庫存、單價、總估值、當月進出、狀態 */
                          <>
                            <td className="px-6 py-4 text-center">
                              <span className={`text-base font-black tabular-nums ${entry.monthEndQty === 0 ? 'text-brand-pink font-extrabold' : 'text-gray-900 dark:text-gray-100'}`}>
                                {entry.monthEndQty}
                              </span>
                            </td>
                            <td className="px-6 py-4 text-center font-mono text-xs text-gray-500 dark:text-gray-400">
                              HK${entry.unitPrice.toFixed(1)}
                            </td>
                            <td className="px-6 py-4 text-center font-mono font-bold text-xs text-emerald-600 dark:text-emerald-400">
                              HK${entry.totalValuation.toLocaleString()}
                            </td>
                            <td className="px-6 py-4 text-center font-black">
                              {entry.monthInflow > 0 ? (
                                <span className="text-xs text-brand-teal tabular-nums font-extrabold">+{entry.monthInflow}</span>
                              ) : (
                                <span className="text-xs text-gray-300">0</span>
                              )}
                            </td>
                            <td className="px-6 py-4 text-center font-black">
                              {entry.monthOutflow > 0 ? (
                                <span className="text-xs text-brand-pink tabular-nums font-extrabold">-{entry.monthOutflow}</span>
                              ) : (
                                <span className="text-xs text-gray-300">0</span>
                              )}
                            </td>
                            <td className="px-6 py-4 text-center">
                              {entry.status === 'OUT_OF_STOCK' ? (
                                <span className="px-2.5 py-1 bg-brand-pink/10 text-brand-pink text-[10px] font-black rounded-lg border border-brand-pink/20">
                                  零庫存 (缺貨)
                                </span>
                              ) : entry.status === 'LOW_STOCK' ? (
                                <span className="px-2.5 py-1 bg-amber-50 dark:bg-amber-900/20 text-amber-600 text-[10px] font-black rounded-lg border border-amber-200 dark:border-amber-800">
                                  庫存偏低 (≤{entry.minThreshold})
                                </span>
                              ) : (
                                <span className="px-2.5 py-1 bg-emerald-50 dark:bg-emerald-900/20 text-emerald-600 text-[10px] font-black rounded-lg border border-emerald-200 dark:border-emerald-800">
                                  ✓ 存量正常
                                </span>
                              )}
                            </td>
                          </>
                        )}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>

          {/* 月度庫存明細卡片 (Mobile) */}
          <div className="lg:hidden space-y-4">
            {filteredReportList.map(entry => {
              return (
                <div key={entry.item.id} className="bg-white dark:bg-dark-card p-5 rounded-3xl border-2 dark:border-dark-border shadow-md space-y-4">
                  <div className="flex justify-between items-start">
                    <div className="flex items-center space-x-3">
                      <div className="p-2.5 bg-gray-100 dark:bg-dark-bg text-gray-500 rounded-xl">
                        <Box className="w-5 h-5" />
                      </div>
                      <div>
                        <h3 className="font-black text-gray-900 dark:text-gray-100 text-sm">{entry.item.name}</h3>
                        <p className="text-[9px] font-mono text-gray-400 uppercase tracking-wider">{entry.item.sku}</p>
                      </div>
                    </div>
                    <div>
                      {!monthlyReportData.isHQReport && (
                        entry.status === 'OUT_OF_STOCK' ? (
                          <span className="px-2 py-1 bg-brand-pink/20 text-brand-pink text-[10px] font-black rounded-lg">缺貨</span>
                        ) : entry.status === 'LOW_STOCK' ? (
                          <span className="px-2 py-1 bg-amber-100 text-amber-700 text-[10px] font-black rounded-lg">偏低</span>
                        ) : (
                          <span className="px-2 py-1 bg-emerald-100 text-emerald-700 text-[10px] font-black rounded-lg">充足</span>
                        )
                      )}
                    </div>
                  </div>

                  {monthlyReportData.isHQReport ? (
                    <div className="grid grid-cols-4 gap-2 text-center">
                      <div className="bg-blue-50 dark:bg-blue-900/20 p-2 rounded-2xl border border-blue-200 dark:border-blue-800">
                        <p className="text-[8px] font-black text-brand-blue uppercase">總校</p>
                        <p className="text-sm font-black text-brand-blue tabular-nums">{entry.hqQty}</p>
                      </div>
                      <div className="bg-indigo-50 dark:bg-indigo-900/20 p-2 rounded-2xl border border-indigo-200 dark:border-indigo-800">
                        <p className="text-[8px] font-black text-indigo-600 uppercase">倉庫</p>
                        <p className="text-sm font-black text-indigo-600 tabular-nums">{entry.warehouseQty}</p>
                      </div>
                      <div className="bg-purple-50 dark:bg-purple-900/20 p-2 rounded-2xl border border-purple-200 dark:border-purple-800">
                        <p className="text-[8px] font-black text-purple-600 uppercase">炮台山</p>
                        <p className="text-sm font-black text-purple-600 tabular-nums">{entry.fortressQty}</p>
                      </div>
                      <div className="bg-teal-50 dark:bg-teal-900/20 p-2 rounded-2xl border border-teal-200 dark:border-teal-800">
                        <p className="text-[8px] font-black text-brand-teal uppercase">三區合計</p>
                        <p className="text-sm font-black text-brand-teal tabular-nums">{entry.total3LocationsQty}</p>
                      </div>
                    </div>
                  ) : (
                    <div className="grid grid-cols-3 gap-2 text-center">
                      <div className="bg-gray-50 dark:bg-dark-bg/50 p-2.5 rounded-2xl border dark:border-dark-border">
                        <p className="text-[8px] font-black text-gray-400 uppercase">月末存量</p>
                        <p className="text-base font-black text-gray-900 dark:text-gray-100 tabular-nums">{entry.monthEndQty}</p>
                      </div>
                      <div className="bg-gray-50 dark:bg-dark-bg/50 p-2.5 rounded-2xl border dark:border-dark-border">
                        <p className="text-[8px] font-black text-gray-400 uppercase">單價</p>
                        <p className="text-xs font-black text-gray-600 dark:text-gray-300 tabular-nums">HK${entry.unitPrice}</p>
                      </div>
                      <div className="bg-gray-50 dark:bg-dark-bg/50 p-2.5 rounded-2xl border dark:border-dark-border">
                        <p className="text-[8px] font-black text-gray-400 uppercase">總估值</p>
                        <p className="text-xs font-black text-emerald-600 dark:text-emerald-400 tabular-nums">HK${entry.totalValuation}</p>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* 隱藏式 A4 PDF 報告繪製容器 (專供 html2canvas + jsPDF 繪製，最大化單頁表格 Grouping 整合) */}
      <div style={{ position: 'fixed', left: '-9999px', top: '0', width: '820px' }}>
        <div ref={monthlyReportPdfRef} style={{ width: '794px', backgroundColor: '#f3f4f6' }}>
          {paginatedReportPages.pages.map((page) => (
            <div
              key={`pdf-page-${page.pageIndex}`}
              className="monthly-report-pdf-page bg-white text-gray-900 font-sans"
              style={{
                width: '794px',
                height: '1123px',
                maxHeight: '1123px',
                boxSizing: 'border-box',
                padding: '24px 28px',
                backgroundColor: '#ffffff',
                color: '#111827',
                display: 'flex',
                flexDirection: 'column',
                justifyContent: 'space-between',
                marginBottom: '20px',
                overflow: 'hidden',
                pageBreakAfter: 'always',
                breakAfter: 'page'
              }}
            >
              {/* 上半部：抬頭 + (KPI 摘要) + 資料表格 */}
              <div className="space-y-2 flex-1 flex flex-col min-h-0">
                {page.showFullHeader ? (
                  /* 完整首頁抬頭 */
                  <div className="border-b-2 border-gray-900 pb-2 flex justify-between items-end">
                    <div>
                      <div className="flex items-center space-x-2">
                        <span className="text-lg font-black text-gray-900 tracking-tight">ICanCode Limited</span>
                        <span className="text-[10px] px-1.5 py-0.5 bg-gray-900 text-white font-bold rounded">
                          {monthlyReportData.isHQReport ? 'CONSOLIDATED STOCK REPORT' : 'INVENTORY BALANCE'}
                        </span>
                      </div>
                      <h1 className="text-xl font-black text-gray-900 mt-0.5">
                        {monthlyReportData.isHQReport ? '月度庫存結存報告 (總校・倉庫・炮台山 彙總)' : '月度庫存結存報告'}
                      </h1>
                      <p className="text-[9px] font-bold text-gray-500 uppercase tracking-widest">
                        {monthlyReportData.isHQReport 
                          ? 'Official Monthly Stock Balance Statement (Consolidated: Main + Central Warehouse + Fortress Hill)'
                          : 'Official Monthly Stock Balance Statement (As of Month-End 23:59:59)'}
                      </p>
                    </div>
                    <div className="text-right text-[10px] font-bold text-gray-600 space-y-0.5">
                      <p><span className="text-gray-400">報告月份:</span> <strong className="text-gray-900">{selectedMonth}</strong></p>
                      <p><span className="text-gray-400">截數時間:</span> <strong className="text-gray-900">{monthCutoffInfo.cutoffDateTimeStr}</strong></p>
                      <p><span className="text-gray-400">統計校區:</span> <strong className="text-gray-900">{monthlyReportData.reportBranchName}</strong></p>
                      <p><span className="text-gray-400">列印日期:</span> {new Date().toLocaleDateString('zh-HK')}</p>
                      <p className="text-[8px] font-mono text-gray-400">REF: ST-BAL-{selectedMonth}-{monthlyReportData.isHQReport ? 'HQ-3LOC' : branch.id.slice(-4)}</p>
                    </div>
                  </div>
                ) : (
                  /* 簡約續頁抬頭 (Continuation Header) */
                  <div className="border-b-2 border-gray-900 pb-1.5 flex justify-between items-center text-xs">
                    <div className="flex items-center space-x-2">
                      <span className="font-black text-gray-900 text-sm tracking-tight">ICanCode Limited</span>
                      <span className="text-gray-300">|</span>
                      <span className="font-bold text-gray-800 text-xs">
                        {monthlyReportData.isHQReport ? '月度庫存結存報告 (總校・倉庫・炮台山 彙總)' : '月度庫存結存報告'}
                      </span>
                      <span className="px-1.5 py-0.2 bg-gray-100 text-gray-700 text-[9px] font-black rounded border border-gray-300">
                        續頁
                      </span>
                    </div>
                    <div className="text-right text-[9px] text-gray-500 font-mono space-x-2">
                      <span>月份: <strong className="text-gray-800">{selectedMonth}</strong></span>
                      <span>•</span>
                      <span>校區: <strong className="text-gray-800">{monthlyReportData.reportBranchName}</strong></span>
                      <span>•</span>
                      <span>截數: {monthCutoffInfo.cutoffDateTimeStr}</span>
                    </div>
                  </div>
                )}

                {/* 數據指標摘要 (KPI Summary Block) - 僅首頁顯示 */}
                {page.showKPI && (
                  monthlyReportData.isHQReport ? (
                    <div className="grid grid-cols-5 gap-2 bg-gray-50 p-2 rounded-lg border border-gray-300 text-center">
                      <div>
                        <p className="text-[8px] font-bold text-gray-500 uppercase">在庫品項種類</p>
                        <p className="text-xs font-black text-gray-900">{monthlyReportData.totalItems} 項</p>
                      </div>
                      <div>
                        <p className="text-[8px] font-bold text-gray-500 uppercase">總校月末存量</p>
                        <p className="text-xs font-black text-blue-700">{monthlyReportData.totalHqQty} 件</p>
                      </div>
                      <div>
                        <p className="text-[8px] font-bold text-gray-500 uppercase">倉庫月末存量</p>
                        <p className="text-xs font-black text-indigo-700">{monthlyReportData.totalWarehouseQty} 件</p>
                      </div>
                      <div>
                        <p className="text-[8px] font-bold text-gray-500 uppercase">炮台山存量</p>
                        <p className="text-xs font-black text-purple-700">{monthlyReportData.totalFortressQty} 件</p>
                      </div>
                      <div>
                        <p className="text-[8px] font-bold text-gray-500 uppercase">三區總存量</p>
                        <p className="text-sm font-black text-teal-700">{monthlyReportData.totalConsolidatedQty} 件</p>
                      </div>
                    </div>
                  ) : (
                    <div className="grid grid-cols-4 gap-2 bg-gray-50 p-2 rounded-lg border border-gray-300">
                      <div>
                        <p className="text-[8px] font-bold text-gray-500 uppercase">在庫品項種類</p>
                        <p className="text-xs font-black text-gray-900">{monthlyReportData.totalItems} 項</p>
                      </div>
                      <div>
                        <p className="text-[8px] font-bold text-gray-500 uppercase">月末庫存總存量</p>
                        <p className="text-xs font-black text-gray-900">{monthlyReportData.totalMonthEndQty} 件</p>
                      </div>
                      <div>
                        <p className="text-[8px] font-bold text-gray-500 uppercase">月末庫存總估值</p>
                        <p className="text-xs font-black text-emerald-700">HK$ {monthlyReportData.totalValuation.toLocaleString()}</p>
                      </div>
                      <div>
                        <p className="text-[8px] font-bold text-gray-500 uppercase">庫存充足率</p>
                        <p className="text-xs font-black text-gray-900">
                          {monthlyReportData.totalItems > 0 ? Math.round((monthlyReportData.inStockItemsCount / monthlyReportData.totalItems) * 100) : 100}%
                        </p>
                      </div>
                    </div>
                  )
                )}

                {/* 明細清單表格 */}
                <div className="flex-1">
                  <table className="w-full text-[8.5px] border-collapse border border-gray-300">
                    <thead>
                      {monthlyReportData.isHQReport ? (
                        <tr className="bg-gray-100 text-gray-700 font-black border-b border-gray-300">
                          <th className="p-1 border-r border-gray-300 text-center w-7">#</th>
                          <th className="p-1 border-r border-gray-300 text-left">教材/物資品項名稱</th>
                          <th className="p-1 border-r border-gray-300 text-left w-20">SKU</th>
                          <th className="p-1 border-r border-gray-300 text-center w-14">類別</th>
                          <th className="p-1 border-r border-gray-300 text-center w-14">總校庫存</th>
                          <th className="p-1 border-r border-gray-300 text-center w-14">倉庫庫存</th>
                          <th className="p-1 border-r border-gray-300 text-center w-14">炮台山庫存</th>
                          <th className="p-1 border-r border-gray-300 text-center w-16 font-extrabold text-teal-800">三區合計</th>
                          <th className="p-1 border-r border-gray-300 text-center w-12">當月入庫</th>
                          <th className="p-1 text-center w-12">當月出庫</th>
                        </tr>
                      ) : (
                        <tr className="bg-gray-100 text-gray-700 font-black border-b border-gray-300">
                          <th className="p-1 border-r border-gray-300 text-center w-7">#</th>
                          <th className="p-1 border-r border-gray-300 text-left">教材/物資品項名稱</th>
                          <th className="p-1 border-r border-gray-300 text-left w-20">SKU</th>
                          <th className="p-1 border-r border-gray-300 text-center w-14">類別</th>
                          <th className="p-1 border-r border-gray-300 text-center w-14">月末庫存量</th>
                          <th className="p-1 border-r border-gray-300 text-center w-14">單價 (HKD)</th>
                          <th className="p-1 border-r border-gray-300 text-center w-16">總估值 (HKD)</th>
                          <th className="p-1 border-r border-gray-300 text-center w-12">當月入庫</th>
                          <th className="p-1 border-r border-gray-300 text-center w-12">當月出庫</th>
                          <th className="p-1 text-center w-12">狀態</th>
                        </tr>
                      )}
                    </thead>
                    <tbody className="divide-y divide-gray-200">
                      {page.items.map((entry, idx) => {
                        const globalIndex = page.startIndex + idx + 1;
                        let statusLabel = "正常";
                        if (entry.status === 'OUT_OF_STOCK') statusLabel = "零庫存";
                        else if (entry.status === 'LOW_STOCK') statusLabel = "偏低";

                        return (
                          <tr key={entry.item.id} className={idx % 2 === 0 ? 'bg-white' : 'bg-gray-50/70'}>
                            <td className="p-1 border-r border-gray-300 text-center font-mono text-gray-500">{globalIndex}</td>
                            <td className="p-1 border-r border-gray-300 font-bold text-gray-900">{entry.item.name}</td>
                            <td className="p-1 border-r border-gray-300 font-mono text-[8px] text-gray-600">{entry.item.sku || '-'}</td>
                            <td className="p-1 border-r border-gray-300 text-center text-gray-600">{entry.item.category || '-'}</td>

                            {monthlyReportData.isHQReport ? (
                              <>
                                <td className="p-1 border-r border-gray-300 text-center font-mono text-blue-800 font-bold">{entry.hqQty}</td>
                                <td className="p-1 border-r border-gray-300 text-center font-mono text-indigo-800 font-bold">{entry.warehouseQty}</td>
                                <td className="p-1 border-r border-gray-300 text-center font-mono text-purple-800 font-bold">{entry.fortressQty}</td>
                                <td className="p-1 border-r border-gray-300 text-center font-mono font-black text-teal-800">{entry.total3LocationsQty}</td>
                                <td className="p-1 border-r border-gray-300 text-center font-mono text-gray-600">{entry.monthInflow > 0 ? `+${entry.monthInflow}` : '0'}</td>
                                <td className="p-1 text-center font-mono text-gray-600">{entry.monthOutflow > 0 ? `-${entry.monthOutflow}` : '0'}</td>
                              </>
                            ) : (
                              <>
                                <td className="p-1 border-r border-gray-300 text-center font-mono font-black text-gray-900">{entry.monthEndQty}</td>
                                <td className="p-1 border-r border-gray-300 text-center font-mono text-gray-600">HK${entry.unitPrice}</td>
                                <td className="p-1 border-r border-gray-300 text-center font-mono font-bold text-gray-900">HK${entry.totalValuation.toLocaleString()}</td>
                                <td className="p-1 border-r border-gray-300 text-center font-mono text-gray-600">{entry.monthInflow > 0 ? `+${entry.monthInflow}` : '0'}</td>
                                <td className="p-1 border-r border-gray-300 text-center font-mono text-gray-600">{entry.monthOutflow > 0 ? `-${entry.monthOutflow}` : '0'}</td>
                                <td className="p-1 text-center font-bold">
                                  <span className={entry.status === 'OUT_OF_STOCK' ? 'text-red-600' : entry.status === 'LOW_STOCK' ? 'text-amber-600' : 'text-emerald-700'}>
                                    {statusLabel}
                                  </span>
                                </td>
                              </>
                            )}
                          </tr>
                        );
                      })}
                    </tbody>
                    {page.showTotalRow && (
                      <tfoot>
                        {monthlyReportData.isHQReport ? (
                          <tr className="bg-gray-100 font-black border-t-2 border-gray-400 text-gray-900">
                            <td colSpan={4} className="p-1 border-r border-gray-300 text-right">三區總計 (TOTAL):</td>
                            <td className="p-1 border-r border-gray-300 text-center font-mono text-blue-800">{monthlyReportData.totalHqQty}</td>
                            <td className="p-1 border-r border-gray-300 text-center font-mono text-indigo-800">{monthlyReportData.totalWarehouseQty}</td>
                            <td className="p-1 border-r border-gray-300 text-center font-mono text-purple-800">{monthlyReportData.totalFortressQty}</td>
                            <td className="p-1 border-r border-gray-300 text-center font-mono text-teal-800 font-extrabold">{monthlyReportData.totalConsolidatedQty}</td>
                            <td className="p-1 border-r border-gray-300 text-center font-mono">+{monthlyReportData.totalMonthInflow}</td>
                            <td className="p-1 text-center font-mono">-{monthlyReportData.totalMonthOutflow}</td>
                          </tr>
                        ) : (
                          <tr className="bg-gray-100 font-black border-t-2 border-gray-400 text-gray-900">
                            <td colSpan={4} className="p-1 border-r border-gray-300 text-right">總計 (Total):</td>
                            <td className="p-1 border-r border-gray-300 text-center font-mono">{monthlyReportData.totalMonthEndQty}</td>
                            <td className="p-1 border-r border-gray-300 text-center font-mono">-</td>
                            <td className="p-1 border-r border-gray-300 text-center font-mono">HK${monthlyReportData.totalValuation.toLocaleString()}</td>
                            <td className="p-1 border-r border-gray-300 text-center font-mono">+{monthlyReportData.totalMonthInflow}</td>
                            <td className="p-1 border-r border-gray-300 text-center font-mono">-{monthlyReportData.totalMonthOutflow}</td>
                            <td className="p-1 text-center text-[8px]">正常 {monthlyReportData.inStockItemsCount} / 缺貨 {monthlyReportData.outOfStockItemsCount}</td>
                          </tr>
                        )}
                      </tfoot>
                    )}
                  </table>
                </div>
              </div>

              {/* 下半部：三方審批簽署核實欄位 + 頁尾頁碼 (保證置底且不溢出) */}
              <div className="space-y-1.5 pt-1.5">
                {page.showSignatures && (
                  <div className="pt-2 border-t-2 border-gray-300 grid grid-cols-3 gap-4 text-[10px]">
                    <div className="space-y-3">
                      <p className="font-black text-gray-800">1. 盤點/校區負責人簽署 (Branch Manager):</p>
                      <div className="border-b border-gray-400 pt-3"></div>
                      <p className="text-[8px] text-gray-500">負責人簽名 / 日期: _________________</p>
                    </div>
                    <div className="space-y-3">
                      <p className="font-black text-gray-800">2. 會計/財務審計核實 (Finance & Audit):</p>
                      <div className="border-b border-gray-400 pt-3"></div>
                      <p className="text-[8px] text-gray-500">會計審計簽名 / 日期: _____________</p>
                    </div>
                    <div className="space-y-3">
                      <p className="font-black text-gray-800">3. 總部行政中心蓋印 (HQ Stamp):</p>
                      <div className="border-b border-gray-400 pt-3"></div>
                      <p className="text-[8px] text-gray-500">ICanCode Limited 行政中心蓋印</p>
                    </div>
                  </div>
                )}

                {/* 頁尾頁碼與審計提示 */}
                <div className="flex justify-between items-center text-[8px] text-gray-400 font-mono border-t pt-1">
                  <span>
                    ICanCode Limited Portal • Monthly Stock Balance Report • As of {monthCutoffInfo.cutoffDateTimeStr}
                  </span>
                  <span className="font-bold text-gray-600 bg-gray-100 px-1.5 py-0.2 rounded">
                    第 {page.pageIndex} 頁 / 共 {paginatedReportPages.totalPages} 頁
                  </span>
                </div>
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
};

export default Stocktake;
