
import React, { useState, useMemo, useRef, useEffect } from 'react';
import { 
  Search, 
  Package, 
  Box, 
  AlertCircle, 
  CheckCircle,
  ChevronRight, 
  RotateCcw, 
  ShieldCheck, 
  Bell, 
  BellOff, 
  Download, 
  Filter, 
  ChevronDown, 
  Plus, 
  Minus, 
  BookOpen, 
  LayoutGrid, 
  Check, 
  Square, 
  CheckSquare, 
  X,
  Globe,
  Layout,
  Layers,
  RefreshCw,
  Hash,
  Sparkles,
  Send,
  BrainCircuit,
  MessageSquareQuote,
  Lightbulb,
  ArrowRight,
  ClipboardList,
  CheckCircle2,
  TrendingUp,
  Truck,
  Activity,
  Gauge,
  Flame,
  LineChart,
  BarChartBig,
  Scale
} from 'lucide-react';
import { Stock, Branch, User, InventoryItem, UserRole, StockMovement, BranchType, ApplicationRequest } from '../types';
import { supabase, handleSupabaseError } from '../supabase';
import { StockReconciliationModal } from '../components/StockReconciliationModal';
import { verifyPassword } from '../authSecurity';
import { Type, GoogleGenAI } from "@google/genai";

// 輔助函數：格式化顯示 SKU (隱藏唯一性後綴)
const formatSku = (sku: string) => sku ? sku.split(':::')[0] : '';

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

// 庫存狀態選項
type StockStatus = 'Full' | 'Medium' | 'Empty';

const STATUS_LABELS: Record<StockStatus, { label: string, color: string, icon: string, desc: string }> = {
  Full: { label: '滿', color: 'bg-green-500', icon: '🟢', desc: '空間有限，應減緩進貨' },
  Medium: { label: '中等', color: 'bg-brand-yellow', icon: '🟡', desc: '存量穩定，可正常調度' },
  Empty: { label: '很空', color: 'bg-brand-pink', icon: '🔴', desc: '空間充足，建議大量進貨' }
};

// 實時數字閃爍組件
const StockNumber: React.FC<{ value: number; isLow?: boolean; isHighlight?: boolean }> = ({ value, isLow, isHighlight }) => {
  const [isAnimating, setIsAnimating] = useState(false);
  const prevValue = useRef(value);

  useEffect(() => {
    if (prevValue.current !== value) {
      setIsAnimating(true);
      const timer = setTimeout(() => setIsAnimating(false), 1000);
      prevValue.current = value;
      return () => clearTimeout(timer);
    }
  }, [value]);

  return (
    <span className={`
      font-black tabular-nums tracking-tighter transition-all duration-500
      ${isAnimating 
        ? 'text-brand-blue scale-125' 
        : (isLow ? 'text-brand-pink' : isHighlight ? 'text-brand-blue' : 'text-gray-900 dark:text-gray-100')
      }
    `}>
      {value}
    </span>
  );
};

interface AiAnalysisResult {
  summary: string;
  bestSellers: string[];
  replenishmentList: {
    itemName: string;
    suggestedQty: number;
    target: string; 
    reason: string;
    isBestSeller?: boolean;
  }[];
  tips: string[];
}

interface InventoryProps {
  stocks: Stock[];
  setStocks: (newStocks: Stock[] | ((prev: Stock[]) => Stock[])) => void;
  branch: Branch;
  user: User;
  items: InventoryItem[];
  notify: (msg: string, type?: 'success' | 'error' | 'info') => void;
  showModal: (config: any) => void;
  recordMovements: (movements: Omit<StockMovement, 'id' | 'date' | 'operator'>[]) => Promise<void>;
  branches: Branch[];
  applications: ApplicationRequest[]; 
  movements: StockMovement[];
  setMovements?: React.Dispatch<React.SetStateAction<StockMovement[]>>;
  loadData?: (isManual?: boolean) => Promise<void>;
}

const Inventory: React.FC<InventoryProps> = ({ 
  stocks, setStocks, branch, user, items, notify, showModal, recordMovements, branches, applications, movements, setMovements, loadData
}) => {
  const [searchTerm, setSearchTerm] = useState('');
  const [selectedCategories, setSelectedCategories] = useState<string[]>([]);
  const [isCatDropdownOpen, setIsCatDropdownOpen] = useState(false);
  const [isInitMode, setIsInitMode] = useState(false);
  const [isThresholdMode, setIsThresholdMode] = useState(false);
  const [showAllBranches, setShowAllBranches] = useState(false); 
  const [isSaving, setIsSaving] = useState(false);
  const [isReconcileOpen, setIsReconcileOpen] = useState(false);
  
  // Gemini 狀態
  const [aiPlanningText, setAiPlanningText] = useState('');
  const [aiResult, setAiResult] = useState<AiAnalysisResult | null>(null);
  const [isAiLoading, setIsAiLoading] = useState(false);
  const [showAiSection, setShowAiSection] = useState(false);
  
  // 體感庫存狀態
  const [localStockStatus, setLocalStockStatus] = useState<StockStatus>('Medium');
  const [warehouseStockStatus, setWarehouseStockStatus] = useState<StockStatus>('Medium');
  
  const [tempValues, setTempValues] = useState<Record<string, number>>({});
  const [tempEnabled, setTempEnabled] = useState<Record<string, boolean>>({});

  const dropdownRef = useRef<HTMLDivElement>(null);
  const isMaster = user.role === UserRole.MASTER;
  const canModify = isMaster || user.role === UserRole.ADMIN;
  const isMain = branch.id === 'main' || branch.type === BranchType.MAIN;

  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (dropdownRef.current && !dropdownRef.current.contains(event.target as Node)) {
        setIsCatDropdownOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  const categories = useMemo(() => {
    const cats = new Set(items.map(i => i.category));
    cats.delete('Account');
    cats.delete('Certificate');
    cats.delete('Non-Stock');
    cats.delete('Part'); 
    cats.delete('Exam');
    return Array.from(cats).sort();
  }, [items]);

  const toggleCategory = (cat: string) => {
    setSelectedCategories(prev => 
      prev.includes(cat) ? prev.filter(c => c !== cat) : [...prev, cat]
    );
  };

  const handleSelectAll = () => {
    setSelectedCategories(categories);
  };

  const sortedBranches = useMemo(() => {
    return [...branches].sort((a, b) => {
      const getPriority = (bObj: Branch) => {
        const id = bObj.id.toLowerCase();
        const name = bObj.name;
        if (id === 'main' || name.includes('總校')) return 1;
        if (id === 'kwai-chung' || id === 'kwai_chung' || name.includes('葵涌') || name.includes('倉庫')) return 2;
        if (id === 'fortress-hill' || id === 'fortress_hill' || name.includes('炮台山')) return 3;
        return 100;
      };
      const pA = getPriority(a);
      const pB = getPriority(b);
      if (pA !== pB) return pA - pB;
      return a.name.localeCompare(b.name, 'zh-HK');
    });
  }, [branches]);

  const filteredItems = useMemo(() => {
    return items
      .filter(item => {
        if (['Account', 'Certificate', 'Non-Stock', 'Part', 'Exam'].includes(item.category)) return false;
        const matchesSearch = item.name.toLowerCase().includes(searchTerm.toLowerCase()) || 
                              item.sku.toLowerCase().includes(searchTerm.toLowerCase());
        const matchesCategory = selectedCategories.length === 0 || selectedCategories.includes(item.category);
        return matchesSearch && matchesCategory;
      })
      .sort((a, b) => {
        const orderA = a.sortOrder ?? 999;
        const orderB = b.sortOrder ?? 999;
        if (orderA !== orderB) return orderA - orderB;
        return a.sku.localeCompare(b.sku);
      });
  }, [items, searchTerm, selectedCategories]);

  // Gemini 分析邏輯
  const handleAskGemini = async () => {
    if (!aiPlanningText.trim()) {
      notify("請先輸入您的營運規劃或當前情況描述", "error");
      return;
    }

    setIsAiLoading(true);
    setAiResult(null);

    try {
      let prompt = "";
      const statusMap = { Full: "已滿", Medium: "中等", Empty: "很空(急需補貨)" };

      if (isMain || isMaster) {
        const warehouseId = branches.find(b => b.type === BranchType.WAREHOUSE)?.id || 'kwai-chung';
        const mainBranch = branches.find(b => b.id === 'main' || b.name.includes('總校'));
        const mainId = mainBranch?.id || 'main';
        const thirtyDaysAgo = new Date();
        thirtyDaysAgo.setDate(thirtyDaysAgo.getDate() - 30);

        const flowContext = filteredItems.map(item => {
          const mainStock = stocks.find(s => isIdMatch(s.branchId, mainId) && isIdMatch(s.itemId, item.id))?.quantity || 0;
          const warehouseStock = stocks.find(s => isIdMatch(s.branchId, warehouseId) && isIdMatch(s.itemId, item.id))?.quantity || 0;
          
          const recentApps = applications.filter(a => a.type === 'Material' && a.status !== 'Pending' && new Date(a.createdAt.split(' ')[0].split('/').reverse().join('-')) >= thirtyDaysAgo);
          let branchFlowQty = 0;
          let branchFlowFreq = 0;
          recentApps.forEach(app => {
            const matchItem = app.items.find(ai => ai.itemId === item.id);
            if (matchItem) { branchFlowQty += (matchItem.confirmedQty || matchItem.requestedQty); branchFlowFreq += 1; }
          });

          const mainSales = movements.filter(m => m.branchId === mainId && m.type === 'Sale' && m.itemId === item.id && parseDateString(m.date) >= thirtyDaysAgo);
          const mainSalesQty = mainSales.reduce((sum, m) => sum + Math.abs(m.change), 0);

          return { 
            name: item.name, 
            mainStock, 
            warehouseStock, 
            branchFlowQty, 
            branchFlowFreq,
            mainSalesQty,
            totalOutFlow: branchFlowQty + mainSalesQty 
          };
        });

        prompt = `
          你是一位 ICanCode 首席供應鏈顧問，負責向韓國採購與分校間的物資調度。
          
          當前戰略數據（過去30天）：
          - 體感空間狀態：總校為「${statusMap[localStockStatus]}」，倉庫為「${statusMap[warehouseStockStatus]}」。
          - 物資流量數據：${JSON.stringify(flowContext)}
          - 營運規劃：${aiPlanningText}

          分析指南：
          1. 識別 Best Selling：哪些品項 branchFlowFreq 或 totalOutFlow 最顯著？
          2. 下單決策：若倉庫空間允許（非已滿）且流量大，應優先「向韓國採購至倉庫」。
          3. 撥配決策：若總校銷量高但存量低，或分校頻繁領取，應優先「從倉庫撥配至總校」。

          回覆格式 (JSON)：
          - summary: 現狀分析精要 (100字內)
          - bestSellers: 熱賣品項陣列
          - replenishmentList: 建議清單
          - tips: 建議陣列
        `;
      } else {
        const localContext = filteredItems.map(item => {
          const s = stocks.find(s => isIdMatch(s.branchId, branch.id) && isIdMatch(s.itemId, item.id));
          return { name: item.name, currentQty: s?.quantity || 0 };
        });
        prompt = `你是一位物流顧問。分析分校: ${branch.name}。庫存: ${JSON.stringify(localContext)}。規劃: ${aiPlanningText}。請給出補貨建議。回覆為JSON格式。`;
      }

      const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY! });
      const response = await ai.models.generateContent({
        model: "gemini-3-flash-preview",
        contents: prompt,
        config: {
          responseMimeType: "application/json",
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              summary: { type: Type.STRING },
              bestSellers: { type: Type.ARRAY, items: { type: Type.STRING } },
              replenishmentList: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    itemName: { type: Type.STRING },
                    suggestedQty: { type: Type.NUMBER },
                    target: { type: Type.STRING },
                    reason: { type: Type.STRING },
                    isBestSeller: { type: Type.BOOLEAN }
                  },
                  required: ["itemName", "suggestedQty", "target", "reason"]
                }
              },
              tips: { type: Type.ARRAY, items: { type: Type.STRING } }
            },
            required: ["summary", "replenishmentList", "tips"]
          }
        }
      });

      if (response.text) {
        const parsed = JSON.parse(response.text);
        setAiResult(parsed);
        notify("Gemini 趨勢分析完成", "success");
      } else {
        throw new Error("Empty response from AI");
      }
    } catch (err: any) {
      console.error("Gemini Error:", err);
      notify(`AI 分析連線失敗: ${err.message}`, "error");
    } finally {
      setIsAiLoading(false);
    }
  };

  const StatusSelector: React.FC<{ value: StockStatus, onChange: (s: StockStatus) => void, label: string }> = ({ value, onChange, label }) => (
    <div className="space-y-2">
      <p className="text-[10px] font-black text-gray-400 uppercase tracking-widest ml-1">{label}</p>
      <div className="flex bg-gray-100 dark:bg-dark-bg p-1 rounded-2xl border-2 dark:border-dark-border">
        {(['Full', 'Medium', 'Empty'] as StockStatus[]).map((s) => (
          <button
            key={s}
            onClick={() => onChange(s)}
            className={`flex-1 py-2 px-3 rounded-xl text-[10px] font-black transition-all flex flex-col items-center justify-center ${
              value === s 
                ? `${STATUS_LABELS[s].color} text-white shadow-lg scale-[1.02]` 
                : 'text-gray-400 hover:text-gray-600'
            }`}
          >
            <span className="mb-0.5">{STATUS_LABELS[s].icon} {STATUS_LABELS[s].label}</span>
          </button>
        ))}
      </div>
      {value && <p className="text-[9px] font-bold text-gray-400 text-center italic">{STATUS_LABELS[value].desc}</p>}
    </div>
  );

  const toggleInitMode = () => {
    if (isThresholdMode) setIsThresholdMode(false);
    if (!isInitMode) {
      const currentValues: Record<string, number> = {};
      filteredItems.forEach(item => {
        const s = stocks.find(s => isIdMatch(s.branchId, branch.id) && isIdMatch(s.itemId, item.id));
        currentValues[item.id] = s?.quantity || 0;
      });
      setTempValues(currentValues);
    }
    setIsInitMode(!isInitMode);
  };

  const toggleThresholdMode = () => {
    if (isInitMode) setIsInitMode(false);
    if (!isThresholdMode) {
      const currentThresholds: Record<string, number> = {};
      const currentEnabled: Record<string, boolean> = {};
      filteredItems.forEach(item => {
        const s = stocks.find(s => isIdMatch(s.branchId, branch.id) && isIdMatch(s.itemId, item.id));
        currentThresholds[item.id] = s?.minThreshold ?? 10;
        currentEnabled[item.id] = s?.isThresholdEnabled ?? true;
      });
      setTempValues(currentThresholds);
      setTempEnabled(currentEnabled);
    }
    setIsThresholdMode(!isThresholdMode);
  };

  const updateTempValue = (itemId: string, val: number) => {
    setTempValues(prev => ({ ...prev, [itemId]: Math.max(0, val) }));
  };

  const handleInitSubmit = () => {
    showModal({
      title: isMaster ? "校區庫存直接修訂" : "數據初始化驗證",
      message: isMaster ? "作為校長，您正嘗試直接修改校區庫存基準。請輸入個人密碼執行：" : "此操作將會「強制重置」目前校區的所有庫存數量。請確認後輸入密碼執行：",
      inputType: 'password',
      confirmLabel: '執行同步',
      onConfirm: async (password: string) => {
        if (verifyPassword(password, user.password)) {
          setIsSaving(true);
          try {
            const stockUpdates: any[] = [];
            const movementsToLog: any[] = [];
            const localNextStocks = [...stocks];
            Object.entries(tempValues).forEach(([itemId, newQty]) => {
              const normalizedItemId = robustNormalizeId(itemId);
              const stockIdx = localNextStocks.findIndex(s => isIdMatch(s.branchId, branch.id) && isIdMatch(s.itemId, normalizedItemId));
              const oldQty = stockIdx !== -1 ? localNextStocks[stockIdx].quantity : 0;
              if (newQty !== oldQty) {
                stockUpdates.push({ branch_id: robustNormalizeId(branch.id), item_id: normalizedItemId, quantity: newQty });
                movementsToLog.push({ branchId: robustNormalizeId(branch.id), itemId: normalizedItemId, type: 'Stocktake', change: (newQty as number) - oldQty, resultQty: newQty as number, note: isMaster ? "校長直接修訂" : "基準修訂" });
                if (stockIdx !== -1) localNextStocks[stockIdx] = { ...localNextStocks[stockIdx], quantity: newQty as number };
                else localNextStocks.push({ branchId: robustNormalizeId(branch.id), itemId: normalizedItemId, quantity: newQty as number, minThreshold: 10, isThresholdEnabled: true });
              }
            });
            if (stockUpdates.length > 0) {
              const { error: stockError } = await supabase.from('stocks').upsert(stockUpdates, { onConflict: 'branch_id,item_id' });
              if (handleSupabaseError(stockError, notify)) throw stockError;
              await recordMovements(movementsToLog);
            }
            setStocks(localNextStocks);
            notify("庫存同步成功", "success");
            setIsInitMode(false);
          } catch (e) { console.error(e); } finally { setIsSaving(false); }
        } else notify("驗證碼錯誤", "error");
      }
    });
  };

  const handleThresholdSubmit = async () => {
    setIsSaving(true);
    try {
      const stockUpdates: any[] = [];
      const localNextStocks = [...stocks];
      Object.entries(tempValues).forEach(([itemId, threshold]) => {
        const normalizedItemId = robustNormalizeId(itemId);
        const isEnabled = tempEnabled[itemId] ?? true;
        const stockIdx = localNextStocks.findIndex(s => isIdMatch(s.branchId, branch.id) && isIdMatch(s.itemId, normalizedItemId));
        const currentQty = stockIdx !== -1 ? localNextStocks[stockIdx].quantity : 0;
        stockUpdates.push({ branch_id: robustNormalizeId(branch.id), item_id: normalizedItemId, quantity: currentQty, min_threshold: threshold, is_threshold_enabled: isEnabled });
        if (stockIdx !== -1) localNextStocks[stockIdx] = { ...localNextStocks[stockIdx], minThreshold: threshold as number, isThresholdEnabled: isEnabled };
        else localNextStocks.push({ branchId: robustNormalizeId(branch.id), itemId: normalizedItemId, quantity: 0, minThreshold: threshold as number, isThresholdEnabled: isEnabled });
      });
      const { error: stockError } = await supabase.from('stocks').upsert(stockUpdates, { onConflict: 'branch_id,item_id' });
      if (handleSupabaseError(stockError, notify)) throw stockError;
      setStocks(localNextStocks);
      notify("預警設定已更新", "success");
      setIsThresholdMode(false);
    } catch (e) { console.error(e); } finally { setIsSaving(false); }
  };

  const handleExportCSV = () => {
    if (filteredItems.length === 0) return;
    const now = new Date();
    const dateStr = `${now.getFullYear()}-${(now.getMonth() + 1).toString().padStart(2, '0')}-${now.getDate().toString().padStart(2, '0')}`;
    const filename = showAllBranches ? `全港分校庫存矩陣_${dateStr}.csv` : `${branch.name}_庫存報告_${dateStr}.csv`;
    let csvContent = "\uFEFF";
    if (showAllBranches) {
      const headers = ["物資名稱", "SKU", "分類", ...sortedBranches.map(b => b.name), "全港總計"];
      const rows = filteredItems.map(item => {
        let total = 0;
        const branchQtys = sortedBranches.map(b => {
          const qty = stocks.find(s => isIdMatch(s.branchId, b.id) && isIdMatch(s.itemId, item.id))?.quantity || 0;
          total += qty;
          return qty;
        });
        return [`"${item.name}"`, `"${formatSku(item.sku)}"`, `"${item.category}"`, ...branchQtys, total].join(",");
      });
      csvContent += [headers.join(","), ...rows].join("\n");
    } else {
      const headers = ["物資名稱", "SKU", "分類", "庫存量", "預警值", "預警狀態"];
      const rows = filteredItems.map(item => {
        const s = stocks.find(s => isIdMatch(s.branchId, branch.id) && isIdMatch(s.itemId, item.id));
        const qty = s?.quantity || 0;
        const threshold = s?.minThreshold ?? 10;
        const enabled = s?.isThresholdEnabled ?? true;
        return [`"${item.name}"`, `"${formatSku(item.sku)}"`, `"${item.category}"`, qty, threshold, enabled ? "已啟用" : "已關閉"].join(",");
      });
      csvContent += [headers.join(","), ...rows].join("\n");
    }
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const link = document.createElement("a");
    link.href = URL.createObjectURL(blob);
    link.download = filename;
    link.click();
    notify(`報告匯出成功`, "success");
  };

  const parseDateString = (str: string) => {
    if (!str) return new Date(0);
    // 處理 ISO 格式 (YYYY-MM-DD)
    if (str.includes('-')) {
      const d = new Date(str);
      return isNaN(d.getTime()) ? new Date(0) : d;
    }
    const [datePart] = str.split(' ');
    const parts = datePart.split('/');
    if (parts.length === 3) {
      const [d, m, y] = parts.map(Number);
      return new Date(y, m - 1, d);
    }
    return new Date(0);
  };

  return (
    <div className="space-y-6 animate-in fade-in duration-700 pb-12">
      {/* Gemini AI 智能趨勢分析區塊 */}
      {canModify && !showAllBranches && (
        <div className="bg-white dark:bg-dark-card rounded-[2.5rem] md:rounded-[3rem] border-2 dark:border-dark-border shadow-2xl overflow-hidden transition-all duration-500">
          <button 
            onClick={() => setShowAiSection(!showAiSection)}
            className={`w-full px-8 py-5 flex items-center justify-between transition-colors ${showAiSection ? 'bg-gradient-to-r from-brand-blue/10 to-brand-teal/10' : 'hover:bg-gray-50 dark:hover:bg-dark-bg/30'}`}
          >
            <div className="flex items-center space-x-3">
              <div className="p-2 bg-gradient-to-br from-brand-blue to-brand-teal text-white rounded-xl shadow-lg animate-pulse">
                <BrainCircuit className="w-5 h-5" />
              </div>
              <div className="text-left">
                <span className="font-black text-sm text-gray-900 dark:text-gray-100 uppercase tracking-widest block">Gemini 數據流走勢顧問 (測試版)</span>
                <p className="text-[10px] font-bold text-brand-teal uppercase tracking-widest mt-0.5">{isMain ? '總校模式：分析 Best Selling 與物流流速' : '分校模式：針對本校需求分析'}</p>
              </div>
            </div>
            <div className="flex items-center space-x-2 text-gray-400">
              <span className="text-[10px] font-black uppercase">{showAiSection ? '收起分析' : '開始銷售走勢分析'}</span>
              <ChevronDown className={`w-4 h-4 transition-transform duration-500 ${showAiSection ? 'rotate-180' : ''}`} />
            </div>
          </button>

          {showAiSection && (
            <div className="p-8 border-t-2 dark:border-dark-border animate-in slide-in-from-top-4 duration-500 bg-gray-50/30 dark:bg-dark-bg/10">
              <div className="grid grid-cols-1 lg:grid-cols-12 gap-10">
                <div className="lg:col-span-4 space-y-6">
                  {/* 體感空間狀態 */}
                  <div className="bg-white dark:bg-dark-bg p-5 rounded-[2rem] border-2 border-gray-100 dark:border-dark-border shadow-sm space-y-5">
                    <div className="flex items-center space-x-2 text-brand-blue mb-2">
                      <Gauge className="w-4 h-4" />
                      <h4 className="text-xs font-black uppercase tracking-widest">實體空間體感狀態</h4>
                    </div>
                    {isMain ? (
                      <div className="grid grid-cols-1 gap-6">
                        <StatusSelector label="總校 (Main) 空間" value={localStockStatus} onChange={setLocalStockStatus} />
                        <StatusSelector label="倉庫 (Warehouse) 空間" value={warehouseStockStatus} onChange={setWarehouseStockStatus} />
                      </div>
                    ) : (
                      <StatusSelector label="本校庫存空間" value={localStockStatus} onChange={setLocalStockStatus} />
                    )}
                  </div>

                  <div className="flex items-center space-x-2 text-brand-blue mb-2">
                    <LineChart className="w-5 h-5" />
                    <h4 className="text-xs font-black uppercase tracking-widest">輸入近期營運規劃</h4>
                  </div>
                  <textarea 
                    className="w-full h-32 p-5 bg-white dark:bg-dark-bg border-2 border-gray-100 dark:border-dark-border rounded-[2rem] text-sm font-bold outline-none focus:ring-4 focus:ring-brand-blue/10 focus:border-brand-blue transition-all shadow-inner resize-none dark:text-gray-100"
                    placeholder={isMain ? "例如：下個月預期進入比賽季，UARO 消耗頻率將劇增..." : "例如：下個月有 20 名新學員報名..."}
                    value={aiPlanningText}
                    onChange={(e) => setAiPlanningText(e.target.value)}
                  />
                  <button 
                    onClick={handleAskGemini} 
                    disabled={isAiLoading}
                    className="w-full py-4 bg-gray-900 dark:bg-gray-100 dark:text-gray-900 text-white rounded-2xl font-black text-sm flex items-center justify-center space-x-3 shadow-xl hover:bg-brand-blue hover:text-white transition-all transform active:scale-95 disabled:opacity-50"
                  >
                    {isAiLoading ? <RefreshCw className="w-5 h-5 animate-spin" /> : <Sparkles className="w-5 h-5" />}
                    <span>{isAiLoading ? 'Gemini 正在分析銷量走勢...' : '開始深度戰略分析'}</span>
                  </button>
                </div>

                <div className="lg:col-span-8">
                  {!aiResult && !isAiLoading ? (
                    <div className="h-full bg-white dark:bg-dark-card rounded-[2.5rem] border-2 border-dashed border-gray-200 dark:border-dark-border flex flex-col items-center justify-center text-center p-8 opacity-30">
                      <TrendingUp className="w-16 h-16 text-gray-400 mb-4" />
                      <p className="font-black italic text-sm uppercase tracking-widest leading-relaxed">提供規劃資訊以獲得<br/>基於「流速」與「空間」的戰略建議</p>
                    </div>
                  ) : isAiLoading ? (
                    <div className="h-full bg-white dark:bg-dark-card rounded-[2.5rem] p-8 border-2 dark:border-dark-border space-y-6 animate-pulse">
                      <div className="h-4 bg-gray-100 dark:bg-dark-bg rounded-full w-1/2" />
                      <div className="grid grid-cols-2 gap-4"><div className="h-20 bg-gray-100 dark:bg-dark-bg rounded-2xl" /><div className="h-20 bg-gray-100 dark:bg-dark-bg rounded-2xl" /></div>
                      <div className="h-32 bg-gray-100 dark:bg-dark-bg rounded-2xl w-full" />
                    </div>
                  ) : (
                    <div className="space-y-6 animate-in fade-in duration-700">
                      <div className="p-6 bg-brand-blue/5 rounded-3xl border border-brand-blue/10">
                        <h4 className="text-[10px] font-black text-brand-blue uppercase tracking-widest mb-3 flex items-center"><CheckCircle2 className="w-4 h-4 mr-2" /> 供應鏈現狀分析精要 (銷量趨勢視角)</h4>
                        <p className="text-sm font-bold text-gray-700 dark:text-gray-300 leading-relaxed">「{aiResult.summary}」</p>
                      </div>

                      {aiResult.bestSellers && aiResult.bestSellers.length > 0 && (
                        <div className="flex flex-wrap gap-2">
                           {aiResult.bestSellers.map((item, idx) => (
                             <span key={`inv-best-seller-${item}-${idx}`} className="px-4 py-2 bg-brand-pink/10 text-brand-pink rounded-xl text-[10px] font-black uppercase border border-brand-pink/20 flex items-center">
                               <Flame className="w-3.5 h-3.5 mr-1.5" /> Best Seller: {item}
                             </span>
                           ))}
                        </div>
                      )}

                      <div className="bg-white dark:bg-dark-card rounded-[2rem] border-2 dark:border-dark-border shadow-md overflow-hidden">
                        <div className="bg-gray-900 dark:bg-gray-100 text-white dark:text-gray-900 px-6 py-4 flex items-center justify-between">
                          <div className="flex items-center space-x-2"><ClipboardList className="w-5 h-5" /><span className="text-xs font-black uppercase tracking-widest">戰略補貨與調配清單</span></div>
                          <span className="text-[10px] font-black opacity-60 uppercase">AI 根據全港流速動能運算</span>
                        </div>
                        <div className="divide-y-2 dark:divide-dark-border max-h-[300px] overflow-y-auto custom-scrollbar">
                          {aiResult.replenishmentList.map((rec, i) => (
                            <div key={`inv-rep-rec-${rec.itemName}-${i}`} className="px-6 py-4 flex items-center justify-between group hover:bg-gray-50 dark:hover:bg-dark-bg/30 transition-colors">
                              <div className="min-w-0 flex-1">
                                <div className="flex items-center space-x-2 mb-1">
                                  <p className="font-black text-sm text-gray-900 dark:text-gray-100 truncate">{rec.itemName}</p>
                                  <span className={`px-2 py-0.5 text-[8px] font-black rounded uppercase border ${rec.target.includes('韓國') ? 'bg-brand-pink/10 text-brand-pink border-brand-pink/20' : 'bg-brand-teal/10 text-brand-teal border-brand-teal/20'}`}>{rec.target}</span>
                                  {rec.isBestSeller && <span className="text-[8px] px-1.5 py-0.5 bg-brand-yellow text-gray-900 font-black rounded">HOT</span>}
                                </div>
                                <p className="text-[10px] font-bold text-gray-400 truncate">{rec.reason}</p>
                              </div>
                              <div className="flex flex-col items-end shrink-0 ml-6">
                                <span className="text-[9px] font-black text-gray-400 uppercase tracking-tighter">建議量</span>
                                <span className="text-2xl font-black text-brand-blue tabular-nums">+{rec.suggestedQty}</span>
                              </div>
                            </div>
                          ))}
                        </div>
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                        {aiResult.tips.map((tip, i) => (
                          <div key={`inv-tip-${i}`} className="flex items-start space-x-3 p-4 bg-brand-teal/5 rounded-2xl border border-brand-teal/10">
                            <Truck className="w-4 h-4 text-brand-teal shrink-0 mt-0.5" />
                            <p className="text-[11px] font-black text-gray-600 dark:text-gray-400 leading-tight italic">{tip}</p>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              </div>
            </div>
          )}
        </div>
      )}

      {/* 庫存清單標題與操作區 */}
      <div className="bg-white dark:bg-dark-card p-6 md:p-8 rounded-[2.5rem] md:rounded-[3rem] border-2 dark:border-dark-border shadow-2xl space-y-6 md:space-y-8">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-6">
          <div className="flex items-center space-x-4">
            <div className={`p-3 rounded-2xl shadow-inner transition-colors ${showAllBranches ? 'bg-brand-teal/10 text-brand-teal' : 'bg-brand-blue/10 text-brand-blue'}`}>
              {showAllBranches ? <Globe className="w-7 h-7" /> : <Package className="w-7 h-7" />}
            </div>
            <div>
              <h2 className="text-lg md:text-xl font-black text-gray-900 dark:text-gray-100 leading-none">
                {showAllBranches ? '全港校區庫存矩陣' : '實時庫存清單'}
              </h2>
              <p className="text-[10px] text-gray-500 dark:text-gray-400 font-black uppercase tracking-widest mt-2">
                {showAllBranches ? 'MASTER 視圖 • 全局數據總覽' : `${branch.name} • 現量監控`}
              </p>
            </div>
          </div>
          <div className="grid grid-cols-2 sm:flex sm:flex-wrap items-center gap-2 md:gap-3">
            {isMaster && (
              <button 
                onClick={() => { setShowAllBranches(!showAllBranches); setIsInitMode(false); setIsThresholdMode(false); }} 
                className={`px-4 py-3 rounded-2xl font-black text-[10px] md:text-xs flex items-center justify-center space-x-2 transition-all active:scale-95 shadow-md ${showAllBranches ? 'bg-brand-teal text-white' : 'bg-white dark:bg-dark-bg border-2 border-brand-teal/30 text-brand-teal hover:bg-brand-teal hover:text-white'}`}
              >
                {showAllBranches ? <Layout className="w-3.5 h-3.5" /> : <Globe className="w-3.5 h-3.5" />}
                <span>{showAllBranches ? '切換單校視圖' : '全港庫存對照'}</span>
              </button>
            )}
            <button onClick={() => loadData?.(true)} className="px-4 py-3 bg-brand-teal text-white rounded-2xl font-black text-[10px] md:text-xs flex items-center justify-center space-x-2 shadow-lg hover:bg-brand-blue transition-all active:scale-95">
              <RefreshCw className="w-3.5 h-3.5" />
              <span>強制刷新庫存</span>
            </button>
            <button onClick={handleExportCSV} className="px-4 py-3 bg-gray-900 dark:bg-gray-100 dark:text-gray-900 text-white rounded-2xl font-black text-[10px] md:text-xs flex items-center justify-center space-x-2 shadow-lg hover:bg-brand-teal hover:text-white transition-all active:scale-95"><Download className="w-3.5 h-3.5" /><span>匯出報告</span></button>
            {canModify && (
              <button 
                onClick={() => setIsReconcileOpen(true)} 
                className="px-4 py-3 bg-white dark:bg-dark-bg border-2 border-brand-blue/30 text-brand-blue hover:bg-brand-blue hover:text-white rounded-2xl font-black text-[10px] md:text-xs flex items-center justify-center space-x-2 transition-all active:scale-95 shadow-md"
                title="核對現時庫存總數與流水帳加減累計數"
              >
                <Scale className="w-3.5 h-3.5" />
                <span>庫存流水核對</span>
              </button>
            )}
            {canModify && !showAllBranches && (
              <>
                <button onClick={toggleThresholdMode} className={`px-4 py-3 rounded-2xl font-black text-[10px] md:text-xs flex items-center justify-center space-x-2 transition-all active:scale-95 ${isThresholdMode ? 'bg-brand-pink text-white shadow-lg' : 'bg-white dark:bg-dark-bg border-2 dark:border-dark-border text-gray-500 hover:border-brand-pink hover:text-brand-pink'}`}><Bell className="w-3.5 h-3.5" /><span>預警設定</span></button>
                <button onClick={toggleInitMode} className={`col-span-2 sm:col-auto px-4 py-3 rounded-2xl font-black text-[10px] md:text-xs flex items-center justify-center space-x-2 transition-all active:scale-95 ${isInitMode ? 'bg-brand-yellow text-gray-900 shadow-lg' : 'bg-white dark:bg-dark-bg border-2 dark:border-dark-border text-gray-500 hover:border-brand-yellow hover:text-brand-yellow'}`}><RotateCcw className="w-3.5 h-3.5" /><span>基準修訂</span></button>
              </>
            )}
          </div>
        </div>
        <div className="flex flex-col md:flex-row gap-4">
          <div className="relative flex-1"><Search className="absolute left-4 top-1/2 -translate-y-1/2 w-5 h-5 text-gray-300" /><input type="text" placeholder="搜尋名稱或 SKU..." className="w-full pl-12 pr-5 py-3.5 bg-gray-50 dark:bg-dark-bg border-2 border-gray-100 dark:border-dark-border rounded-2xl text-sm font-bold outline-none focus:ring-4 focus:ring-brand-blue/10 focus:border-brand-blue transition-all shadow-inner dark:text-gray-100" value={searchTerm} onChange={(e) => setSearchTerm(e.target.value)} /></div>
          <div className="relative" ref={dropdownRef}>
            <button onClick={() => setIsCatDropdownOpen(!isCatDropdownOpen)} className={`h-full min-w-[180px] px-5 py-3.5 bg-white dark:bg-dark-bg border-2 rounded-2xl flex items-center justify-between transition-all group ${selectedCategories.length > 0 ? 'border-brand-blue ring-4 ring-brand-blue/5' : 'border-gray-100 dark:border-dark-border'}`}><div className="flex items-center space-x-2"><Filter className={`w-4 h-4 ${selectedCategories.length > 0 ? 'text-brand-blue' : 'text-gray-400'}`} /><span className={`text-xs font-black uppercase tracking-widest ${selectedCategories.length > 0 ? 'text-brand-blue' : 'text-gray-500 dark:text-gray-400'}`}>{selectedCategories.length === 0 ? '全部類別' : (selectedCategories.length === categories.length ? '已選全部' : `已選 ${selectedCategories.length} 項`)}</span></div><ChevronDown className={`w-4 h-4 transition-transform duration-300 ${isCatDropdownOpen ? 'rotate-180 text-brand-blue' : 'text-gray-400'}`} /></button>
            {isCatDropdownOpen && (
              <div className="absolute z-[110] top-full right-0 mt-3 w-64 bg-white/95 dark:bg-slate-900/95 backdrop-blur-xl border dark:border-dark-border shadow-2xl rounded-[2rem] p-4 animate-in fade-in slide-in-from-top-2">
                <div className="flex items-center justify-between mb-3 px-2"><span className="text-[10px] font-black text-gray-400 uppercase tracking-widest">篩選項目類別</span><div className="flex items-center space-x-3"><button onClick={handleSelectAll} className="text-[10px] font-black text-brand-blue hover:underline">全選</button>{selectedCategories.length > 0 && (<button onClick={() => setSelectedCategories([])} className="text-[10px] font-black text-brand-pink hover:underline">清除</button>)}</div></div>
                <div className="space-y-1 max-h-60 overflow-y-auto custom-scrollbar">{categories.map(cat => { const isSelected = selectedCategories.includes(cat); return (<button key={cat} onClick={() => toggleCategory(cat)} className={`w-full flex items-center space-x-3 px-3 py-2.5 rounded-xl transition-all ${isSelected ? 'bg-brand-blue/10 text-brand-blue' : 'hover:bg-gray-50 dark:hover:bg-dark-bg text-gray-600 dark:text-gray-300'}`}><div className={`w-5 h-5 rounded-md border-2 flex items-center justify-center transition-all ${isSelected ? 'bg-brand-blue border-brand-blue text-white' : 'border-gray-200 dark:border-dark-border'}`}>{isSelected && <Check className="w-3.5 h-3.5 stroke-[3px]" />}</div><span className="text-xs font-black uppercase tracking-wider">{cat}</span></button>);})}</div>
              </div>
            )}
          </div>
        </div>
      </div>

      <div className="bg-white dark:bg-dark-card rounded-[3rem] border-2 dark:border-dark-border shadow-2xl overflow-hidden animate-in slide-in-from-bottom-6 duration-700">
        <div className="overflow-x-auto custom-scrollbar">
          <table className="w-full text-left">
            <thead className="bg-gray-50/50 dark:bg-dark-bg/40 text-gray-500 dark:text-gray-400 text-[10px] font-black uppercase tracking-[0.2em] border-b-2 dark:border-dark-border">
              {showAllBranches ? (
                <tr>
                  <th className="px-8 py-5 min-w-[250px]">教材物資描述</th>
                  {sortedBranches.map(b => {
                    const isMain = b.id === 'main' || b.name.includes('總校');
                    const isWH = b.id === 'kwai-chung' || b.name.includes('倉庫');
                    return (
                      <th key={b.id} className={`px-4 py-5 text-center min-w-[110px] ${isMain ? 'bg-brand-blue/5 text-brand-blue' : isWH ? 'bg-brand-teal/5 text-brand-teal' : ''}`}>
                        {b.name.replace('分校', '').replace('校區', '').replace('中央', '')}
                      </th>
                    );
                  })}
                  <th className="px-8 py-5 text-center bg-gray-900 dark:bg-gray-100 text-white dark:text-gray-900 sticky right-0 z-10">全港總計</th>
                </tr>
              ) : (
                <tr>
                  <th className="px-10 py-5">教材物資描述</th>
                  <th className="px-10 py-5 text-center">狀態標籤</th>
                  <th className="px-10 py-5 text-center">實時存量</th>
                  <th className="px-10 py-5 text-right">校區預警</th>
                </tr>
              )}
            </thead>
            <tbody className="divide-y-2 divide-gray-100 dark:divide-dark-border">
              {filteredItems.map((item) => {
                if (showAllBranches) {
                  let totalCount = 0;
                  return (
                    <tr key={item.id} className="hover:bg-gray-50/30 dark:hover:bg-dark-bg/30 transition-all group">
                      <td className="px-8 py-4">
                        <div className="flex items-center space-x-3">
                          <div className="w-10 h-10 rounded-xl bg-gray-100 dark:bg-dark-bg flex items-center justify-center text-gray-400 shrink-0">
                            <Box className="w-5 h-5" />
                          </div>
                          <div className="min-w-0">
                            <p className="font-black text-gray-900 dark:text-gray-100 text-sm truncate leading-tight">{item.name}</p>
                            <div className="flex items-center space-x-2 mt-0.5 opacity-60">
                               <p className="text-[9px] font-black text-gray-400 uppercase">{formatSku(item.sku)}</p>
                               <span className="text-[8px] px-1 bg-gray-100 dark:bg-gray-800 rounded flex items-center"><Hash className="w-2 h-2 mr-0.5" />{item.id}</span>
                            </div>
                          </div>
                        </div>
                      </td>
                      {sortedBranches.map(b => {
                        const isMain = b.id === 'main' || b.name.includes('總校');
                        const isWH = b.id === 'kwai-chung' || b.name.includes('倉庫');
                        const qty = stocks.find(s => isIdMatch(s.branchId, b.id) && isIdMatch(s.itemId, item.id))?.quantity || 0;
                        totalCount += qty;
                        return (
                          <td key={b.id} className={`px-4 py-4 text-center text-sm font-black tabular-nums ${isMain ? 'bg-brand-blue/5' : isWH ? 'bg-brand-teal/5' : ''}`}>
                            <StockNumber value={qty} isHighlight={isMain || isWH} />
                          </td>
                        );
                      })}
                      <td className="px-8 py-4 text-center bg-gray-50/80 dark:bg-dark-bg/80 sticky right-0 z-10 shadow-[-10px_0_15px_rgba(0,0,0,0.03)] border-l dark:border-dark-border">
                        <div className="flex flex-col items-center">
                          <span className="text-lg font-black text-brand-blue tabular-nums">{totalCount}</span>
                          <div className="w-8 h-1 bg-brand-blue/20 rounded-full mt-1" />
                        </div>
                      </td>
                    </tr>
                  );
                } else {
                  const s = stocks.find(s => isIdMatch(s.branchId, branch.id) && isIdMatch(s.itemId, item.id));
                  const qty = s?.quantity || 0;
                  const threshold = s?.minThreshold ?? 10;
                  const isEnabled = s?.isThresholdEnabled ?? true;
                  const isLow = isEnabled && qty < threshold;
                  return (
                    <tr key={item.id} className="hover:bg-gray-50/30 dark:hover:bg-dark-bg/30 transition-colors group">
                      <td className="px-10 py-6">
                        <div className="flex items-center space-x-4">
                          <div className={`w-12 h-12 rounded-2xl flex items-center justify-center shadow-inner transition-colors ${isLow ? 'bg-brand-pink/10 text-brand-pink' : 'bg-gray-100 dark:bg-dark-bg text-gray-400 group-hover:bg-brand-blue group-hover:text-white'}`}>
                            <Box className="w-6 h-6" />
                          </div>
                          <div>
                            <p className="font-black text-gray-900 dark:text-gray-100 text-base tracking-tight leading-tight">{item.name}</p>
                            <div className="flex items-center space-x-3 mt-1.5 opacity-50">
                               <p className="text-[10px] font-black text-gray-400 uppercase tracking-widest">{formatSku(item.sku)}</p>
                               <span className="text-[9px] px-1.5 py-0.5 bg-gray-50 dark:bg-gray-800 rounded-md border dark:border-dark-border flex items-center font-mono">
                                 <Hash className="w-2.5 h-2.5 mr-1" />{item.id}
                               </span>
                            </div>
                          </div>
                        </div>
                      </td>
                      <td className="px-10 py-6 text-center"><span className={`px-3 py-1.5 rounded-xl text-[9px] font-black uppercase tracking-widest ${isLow ? 'bg-brand-pink/10 text-brand-pink' : 'bg-brand-teal/10 text-brand-teal'}`}>{isLow ? '庫存偏低' : '存量正常'}</span></td>
                      <td className="px-10 py-6 text-center">
                        {isInitMode ? (
                          <div className="inline-flex items-center bg-gray-100 dark:bg-dark-bg rounded-xl border-2 border-brand-yellow/30 p-1"><input type="number" className="w-16 bg-transparent text-center font-black text-lg outline-none dark:text-gray-100" value={tempValues[item.id] ?? 0} onChange={(e) => updateTempValue(item.id, parseInt(e.target.value) || 0)} /></div>
                        ) : (
                          <StockNumber value={qty} isLow={isLow} />
                        )}
                      </td>
                      <td className="px-10 py-6 text-right">
                        {isThresholdMode ? (
                          <div className="flex items-center justify-end space-x-3"><button onClick={() => setTempEnabled({...tempEnabled, [item.id]: !tempEnabled[item.id]})} className={`p-2 rounded-xl transition-all ${tempEnabled[item.id] ? 'bg-brand-blue text-white shadow-lg' : 'bg-gray-100 dark:bg-dark-bg text-gray-400'}`}>{tempEnabled[item.id] ? <Bell className="w-4 h-4" /> : <BellOff className="w-4 h-4" />}</button><input type="number" className="w-16 p-2 bg-gray-50 dark:bg-dark-bg border-2 border-brand-pink/20 rounded-xl text-center font-black text-sm outline-none dark:text-gray-100" value={tempValues[item.id] ?? 10} onChange={(e) => updateTempValue(item.id, parseInt(e.target.value) || 0)} /></div>
                        ) : (
                          <div className="flex items-center justify-end space-x-2 text-gray-400">{isEnabled ? (<><AlertCircle className={`w-3.5 h-3.5 ${isLow ? 'text-brand-pink animate-pulse' : 'text-gray-300'}`} /><span className="text-[10px] font-black uppercase tracking-widest">閾值: {threshold}</span></>) : (<span className="text-[9px] font-black uppercase tracking-widest italic opacity-50">預警已關閉</span>)}</div>
                        )}
                      </td>
                    </tr>
                  );
                }
              })}
            </tbody>
          </table>
        </div>
      </div>
      
      {!showAllBranches && (
        <div className="lg:hidden space-y-4 px-1">
          {filteredItems.map((item) => {
            const s = stocks.find(s => isIdMatch(s.branchId, branch.id) && isIdMatch(s.itemId, item.id));
            const qty = s?.quantity || 0;
            const threshold = s?.minThreshold ?? 10;
            const isEnabled = s?.isThresholdEnabled ?? true;
            const isLow = isEnabled && qty < threshold;
            const isEditing = isInitMode || isThresholdMode;
            const currentEditValue = tempValues[item.id] ?? (isInitMode ? qty : threshold);
            return (
              <div key={item.id} className={`bg-white dark:bg-dark-card rounded-[2.5rem] border-2 shadow-xl p-5 transition-all relative overflow-hidden group ${isLow && !isEditing ? 'border-brand-pink ring-4 ring-brand-pink/5' : isEditing ? 'border-brand-blue ring-4 ring-brand-blue/5' : 'dark:border-dark-border'}`}>
                <div className="flex justify-between items-start mb-4">
                  <div className="flex items-center space-x-3"><div className={`p-3 rounded-2xl shadow-inner ${isLow ? 'bg-brand-pink/10 text-brand-pink' : 'bg-gray-100 dark:bg-dark-bg text-gray-400'}`}>{item.category === 'Equipment' ? <Package className="w-5 h-5" /> : <BookOpen className="w-5 h-5" />}</div><div className="min-w-0"><h3 className="font-black text-gray-900 dark:text-gray-100 text-sm leading-tight truncate pr-4">{item.name}</h3><p className="text-[8px] font-mono text-gray-400 uppercase mt-1">ID: {item.id}</p></div></div>
                  {!isEditing && (<span className={`px-2.5 py-1 rounded-lg text-[8px] font-black uppercase tracking-widest shadow-sm ${isLow ? 'bg-brand-pink text-white' : 'bg-brand-teal text-white'}`}>{isLow ? '低庫存' : '正常'}</span>)}
                </div>
                {!isEditing ? (
                  <div className="flex items-end justify-between mt-6"><div className="space-y-1"><p className="text-[9px] font-black text-gray-400 uppercase tracking-widest flex items-center"><LayoutGrid className="w-2.5 h-2.5 mr-1" /> {item.category}</p>{isEnabled ? (<p className={`text-[10px] font-black uppercase ${isLow ? 'text-brand-pink' : 'text-gray-400'}`}>預警閾值: {threshold}</p>) : (<p className="text-[10px] font-black text-gray-300 uppercase italic">預警已關閉</p>)}</div><div className="text-right"><p className="text-[9px] font-black text-gray-400 uppercase tracking-widest mb-1">目前存量</p><StockNumber value={qty} isLow={isLow} /></div></div>
                ) : (
                  <div className="mt-4 space-y-3"><p className="text-[10px] font-black text-gray-400 uppercase tracking-widest text-center">{isInitMode ? '修訂基準現量' : '調整預警閾值'}</p><div className="flex items-center justify-between bg-gray-50 dark:bg-dark-bg/50 p-2 rounded-3xl border-2 dark:border-dark-border"><button onClick={() => updateTempValue(item.id, currentEditValue - 1)} className="w-14 h-14 flex items-center justify-center bg-white dark:bg-dark-card text-gray-900 dark:text-gray-100 rounded-2xl shadow-sm active:scale-90 transition-all border dark:border-dark-border"><Minus className="w-6 h-6" /></button><div className="flex-1 px-4 text-center"><input type="number" className="w-full bg-transparent text-center font-black text-3xl outline-none text-brand-blue" value={currentEditValue} onChange={(e) => updateTempValue(item.id, parseInt(e.target.value) || 0)} /></div><button onClick={() => updateTempValue(item.id, currentEditValue + 1)} className="w-14 h-14 flex items-center justify-center bg-brand-blue text-white rounded-2xl shadow-lg active:scale-90 transition-all"><Plus className="w-6 h-6" /></button></div></div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {(isInitMode || isThresholdMode) && (
        <div className="fixed bottom-10 left-1/2 -translate-x-1/2 z-[100] animate-in slide-in-from-bottom-10 duration-500 w-[90%] max-w-md">
          <div className="bg-gray-900 dark:bg-gray-100 text-white dark:text-gray-900 px-6 md:px-8 py-4 md:py-5 rounded-[2rem] md:rounded-[2.5rem] shadow-2xl flex flex-col md:flex-row items-center justify-between gap-4 border-4 border-white dark:border-dark-bg">
            <div className="flex items-center space-x-3"><div className={`p-2 rounded-xl ${isInitMode ? 'bg-brand-yellow text-gray-900' : 'bg-brand-pink text-white'}`}>{isInitMode ? <ShieldCheck className="w-5 h-5" /> : <Bell className="w-5 h-5" />}</div><div className="hidden sm:block"><p className="text-xs font-black uppercase tracking-widest leading-none">正在編輯模式中</p></div><p className="sm:hidden text-[10px] font-black uppercase tracking-widest">正在修訂模式</p></div>
            <div className="flex items-center space-x-2 w-full md:w-auto"><button onClick={() => { setIsInitMode(false); setIsThresholdMode(false); }} className="flex-1 md:flex-none px-4 py-2.5 rounded-xl font-black text-[10px] uppercase tracking-widest hover:bg-white/10 dark:hover:bg-black/5 transition-all text-center">放棄</button><button onClick={isInitMode ? handleInitSubmit : handleThresholdSubmit} disabled={isSaving} className={`flex-1 md:flex-none px-6 py-2.5 rounded-xl font-black text-[10px] uppercase tracking-widest shadow-lg hover:scale-105 active:scale-95 transition-all text-center flex items-center justify-center gap-2 ${isInitMode ? 'bg-brand-yellow text-gray-900' : 'bg-brand-pink text-white'}`}>{isSaving ? <RefreshCw className="w-3.5 h-3.5 animate-spin" /> : null}<span>{isSaving ? '同步中' : '保存變更'}</span></button></div>
          </div>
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
        currentBranch={branch}
        user={user}
        notify={notify}
        showModal={showModal}
      />
    </div>
  );
};

export default Inventory;
