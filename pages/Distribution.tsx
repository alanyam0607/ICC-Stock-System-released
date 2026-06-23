
import React, { useState, useMemo, useRef, useEffect } from 'react';
import { 
  Send, 
  Search,
  CheckCircle2,
  History,
  ClipboardList,
  User,
  Calendar,
  Box,
  Trash2,
  Clock,
  Award,
  Smartphone,
  BookOpen,
  HelpCircle,
  ChevronRight,
  ArrowRight,
  Eye,
  EyeOff,
  Lock,
  UserCheck,
  MessageSquare,
  FileText,
  PenTool,
  CalendarDays,
  RotateCcw,
  XCircle,
  GraduationCap
} from 'lucide-react';
import { DistributionRecord, Branch, User as UserType, InventoryItem, ApplicationRequest, UserRole, StockMovement, Stock } from '../types';
import { supabase, handleSupabaseError, getNowTimestamp, toDBRecord } from '../supabase';

// 滑動確認組件
interface SlideToConfirmProps {
  onConfirm: () => void;
  colorClass: string;
  label: string;
}

const SlideToConfirm: React.FC<SlideToConfirmProps> = ({ onConfirm, colorClass, label }) => {
  const [sliderPos, setSliderPos] = useState(0);
  const [isDragging, setIsDragging] = useState(false);
  const [isComplete, setIsComplete] = useState(false);
  const trackRef = useRef<HTMLDivElement>(null);

  const handleStart = (clientX: number) => {
    if (isComplete) return;
    setIsDragging(true);
  };

  const handleMove = (clientX: number) => {
    if (!isDragging || !trackRef.current || isComplete) return;
    const rect = trackRef.current.getBoundingClientRect();
    const knobWidth = 56;
    const maxPath = rect.width - knobWidth - 8; // 8 is padding
    const x = clientX - rect.left - knobWidth / 2;
    const pos = Math.min(Math.max(0, x), maxPath);
    setSliderPos(pos);

    if (pos >= maxPath * 0.95) {
      setIsComplete(true);
      setIsDragging(false);
      setSliderPos(maxPath);
      onConfirm();
    }
  };

  const handleEnd = () => {
    if (isComplete) return;
    setIsDragging(false);
    if (sliderPos < (trackRef.current?.getBoundingClientRect().width || 0) * 0.8) {
      setSliderPos(0);
    }
  };

  const onMouseDown = (e: React.MouseEvent) => handleStart(e.clientX);
  const onMouseMove = (e: MouseEvent) => handleMove(e.clientX);
  const onMouseUp = () => handleEnd();

  const onTouchStart = (e: React.TouchEvent) => handleStart(e.touches[0].clientX);
  const onTouchMove = (e: React.TouchEvent) => handleMove(e.touches[0].clientX);
  const onTouchEnd = () => handleEnd();

  useEffect(() => {
    if (isDragging) {
      window.addEventListener('mousemove', onMouseMove);
      window.addEventListener('mouseup', onMouseUp);
    }
    return () => {
      window.removeEventListener('mousemove', onMouseMove);
      window.removeEventListener('mouseup', onMouseUp);
    };
  }, [isDragging]);

  return (
    <div 
      ref={trackRef}
      className="relative w-full h-14 bg-gray-100 dark:bg-dark-bg rounded-2xl border-2 border-gray-100 dark:border-dark-border p-1 flex items-center overflow-hidden select-none shadow-inner"
      onTouchStart={onTouchStart}
      onTouchMove={onTouchMove}
      onTouchEnd={onTouchEnd}
    >
      <div 
        className="absolute inset-0 flex items-center justify-center pointer-events-none"
        style={{ opacity: 1 - sliderPos / 100 }}
      >
        <span className="text-[10px] font-black text-gray-400 uppercase tracking-widest flex items-center">
          向右滑動確認派發 <ChevronRight className="w-3 h-3 ml-1 animate-pulse" />
        </span>
      </div>

      <div 
        className={`absolute left-1 h-12 w-14 rounded-xl flex items-center justify-center text-white shadow-lg transition-transform ${isDragging ? '' : 'duration-300'} ${isComplete ? 'opacity-0 scale-90' : 'opacity-100'} ${colorClass}`}
        style={{ transform: `translateX(${sliderPos}px)`, cursor: isDragging ? 'grabbing' : 'grab' }}
        onMouseDown={onMouseDown}
      >
        <ArrowRight className="w-6 h-6" />
      </div>

      {isComplete && (
        <div className="absolute inset-0 bg-brand-teal flex items-center justify-center animate-in fade-in duration-300">
          <CheckCircle2 className="w-6 h-6 text-white animate-bounce" />
        </div>
      )}
    </div>
  );
};

interface DistributionProps {
  distributionRecords: DistributionRecord[];
  setDistributionRecords: React.Dispatch<React.SetStateAction<DistributionRecord[]>>;
  branch: Branch;
  items: InventoryItem[];
  notify: (msg: string, type?: 'success' | 'error' | 'info') => void;
  user: UserType;
  applications: ApplicationRequest[];
  setApplications?: React.Dispatch<React.SetStateAction<ApplicationRequest[]>>;
  setCertAccountApps?: React.Dispatch<React.SetStateAction<ApplicationRequest[]>>;
  setTqukApps?: React.Dispatch<React.SetStateAction<ApplicationRequest[]>>;
  showModal: (config: any) => void;
  recordMovement: (m: Omit<StockMovement, 'id' | 'date' | 'operator'>) => void;
  stocks: Stock[];
  setStocks: React.Dispatch<React.SetStateAction<Stock[]>>;
}

const parseDateString = (str: string) => {
  if (!str || str === '未指定派發日期' || str === '未定') return new Date(0);
  // 處理 ISO 格式 (YYYY-MM-DD)
  if (str.includes('-')) {
    const d = new Date(str);
    return isNaN(d.getTime()) ? new Date(0) : d;
  }
  // 處理舊格式 (DD/MM/YYYY)
  const [datePart] = str.split(' ');
  const parts = datePart.split('/');
  if (parts.length === 3) {
    const [d, m, y] = parts.map(Number);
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

const Distribution: React.FC<DistributionProps> = ({ 
  distributionRecords, setDistributionRecords, branch, items, notify, user, applications, setApplications, setCertAccountApps, setTqukApps, showModal, recordMovement, stocks, setStocks
}) => {
  const [searchTerm, setSearchTerm] = useState('');
  const [activeTab, setActiveTab] = useState<'pending' | 'history'>('pending');
  const [sliderResets, setSliderResets] = useState<Record<string, number>>({});
  const [showPasswords, setShowPasswords] = useState<Record<string, boolean>>({});
  const [remarks, setRemarks] = useState<Record<string, string>>({});
  const [showSummaryModal, setShowSummaryModal] = useState(false);

  const isManagement = user.role === UserRole.MASTER || user.role === UserRole.ADMIN;

  const filteredRecords = useMemo(() => {
    return distributionRecords
      .filter(r => r.branchId === branch.id)
      .filter(r => {
        const item = items.find(i => i.id === r.itemId);
        const matchesSearch = r.studentName.toLowerCase().includes(searchTerm.toLowerCase()) || 
          r.orderId.toLowerCase().includes(searchTerm.toLowerCase()) ||
          (item?.name || '').toLowerCase().includes(searchTerm.toLowerCase());
        const matchesStatus = activeTab === 'pending' ? r.status === 'Pending' : r.status === 'Distributed';
        return matchesSearch && matchesStatus;
      });
  }, [distributionRecords, branch.id, items, searchTerm, activeTab]);

  const groupedRecords = useMemo(() => {
    const groups: Record<string, DistributionRecord[]> = {};
    const UNSET_LABEL = '未指定派發日期';

    filteredRecords.forEach(record => {
      const isUnset = !record.expectedDate || 
                      record.expectedDate === '未定' || 
                      record.expectedDate === '' || 
                      record.expectedDate === UNSET_LABEL;
                      
      const dateKey = isUnset ? UNSET_LABEL : record.expectedDate;
      
      if (!groups[dateKey!]) groups[dateKey!] = [];
      groups[dateKey!].push(record);
    });

    const sortedKeys = Object.keys(groups).sort((a, b) => {
      if (a === UNSET_LABEL) return activeTab === 'pending' ? 1 : -1;
      if (b === UNSET_LABEL) return activeTab === 'pending' ? -1 : 1;
      
      const dateA = parseDateString(a).getTime();
      const dateB = parseDateString(b).getTime();
      return activeTab === 'pending' ? dateA - dateB : dateB - dateA;
    });

    return sortedKeys.map(key => ({
      date: key,
      isUnset: key === UNSET_LABEL,
      records: groups[key].sort((a, b) => parseDateString(b.createdAt).getTime() - parseDateString(a.createdAt).getTime())
    }));
  }, [filteredRecords, activeTab]);

  const handleEditDate = (record: DistributionRecord) => {
    if (!isManagement) return;

    showModal({
      title: "修改預計派發日期",
      message: `請為學員「${record.studentName}」設定新的預計領取/派發日期：`,
      fields: [
        { id: 'newDate', label: '預計日期', type: 'date', placeholder: '選擇日期...' }
      ],
      confirmLabel: "儲存日期",
      onConfirm: async (vals: any) => {
        const { newDate } = vals;
        if (!newDate) return notify("請選擇有效日期", "error");

        const { error } = await supabase
          .from('distribution_records')
          .update({ expected_date: newDate })
          .eq('id', record.id);

        if (!handleSupabaseError(error, notify)) {
          setDistributionRecords(prev => prev.map(r => r.id === record.id ? { ...r, expectedDate: newDate } : r));
          notify(`已將 ${record.studentName} 的日期更改為 ${newDate}`, "success");
        }
      }
    });
  };

  const handleConfirmDistribution = (id: string) => {
    const record = distributionRecords.find(r => r.id === id);
    if (!record) return;

    const itemName = items.find(i => i.id === record.itemId)?.name || (record.orderId.startsWith('EXAM') ? '考試報名' : '物資');
    const userRemark = remarks[id]?.trim() || '';

    showModal({
      title: "確認完成領取",
      message: `請確認是否已將「${itemName}」派發給學生「${record.studentName}」？`,
      confirmLabel: "確認派發",
      onCancel: () => {
        setSliderResets(prev => ({ ...prev, [id]: (prev[id] || 0) + 1 }));
      },
      onConfirm: async () => {
        const distributedAt = getNowTimestamp();
        const operator = user.username;

        const { error: updateError } = await supabase
          .from('distribution_records')
          .update(toDBRecord({ 
            status: 'Distributed', 
            distributed_at: distributedAt, 
            operator,
            remarks: userRemark 
          }))
          .eq('id', id);
        
        if (!handleSupabaseError(updateError, notify)) {
          // 注意：庫存已在 Sales.tsx 結帳時扣除，此處僅記錄流水
          const currentStockQty = stocks.find(s => s.branchId === branch.id && s.itemId === record.itemId)?.quantity || 0;
          recordMovement({
            branchId: branch.id,
            itemId: record.itemId,
            type: 'Distribution',
            change: 0, 
            resultQty: currentStockQty,
            note: `[領取完成] 學生: ${record.studentName} (${record.orderId})`
          });

          setDistributionRecords(prev => prev.map(r => r.id === id ? { ...r, status: 'Distributed', distributedAt, operator, remarks: userRemark } : r));
          notify(`學生 ${record.studentName} 派發確認完成。`, "success");

          if (record.application_id) {
            const { data: remainingTasks } = await supabase
              .from('distribution_records')
              .select('status')
              .eq('application_id', record.application_id)
              .eq('status', 'Pending');

            if (remainingTasks && remainingTasks.length === 0) {
              await supabase.from('applications').update({ status: 'Completed' }).eq('id', record.application_id);
              const app = applications.find(a => a.id === record.application_id);
              if (app) {
                const updater = (prev: ApplicationRequest[]) => prev.map(a => a.id === record.application_id ? { ...a, status: 'Completed' as const } : a);
                if (app.type === 'Material' && setApplications) setApplications(updater);
                else if (app.type === 'TQUK' && setTqukApps) setTqukApps(updater);
                else if (setCertAccountApps) setCertAccountApps(updater);
              }
            }
          }
        }
      }
    });
  };

  /**
   * 撤回待派發功能 (僅限教材)：
   * 1. 刪除派發紀錄
   * 2. 將教材數量補回校區庫存
   */
  const handleCancelPendingMaterial = (record: DistributionRecord) => {
    if (!isManagement) return;
    const info = getItemInfo(record);
    if (info.category !== 'Material') return;

    showModal({
      title: "撤回待派發教材",
      message: `確定要取消學員「${record.studentName}」的這筆教材派發嗎？\n\n此操作將會：\n1. 移除此派發任務\n2. 將 ${record.qty} 份教材退回到「${branch.name}」的實時庫存中。`,
      confirmLabel: "確認撤回並退庫",
      onConfirm: async () => {
        const { error } = await supabase.from('distribution_records').delete().eq('id', record.id);
        
        if (!handleSupabaseError(error, notify)) {
          // 將教材數量補回庫存
          setStocks(prev => {
            const next = prev.map(s => (s.branchId === branch.id && s.itemId === record.itemId) ? { ...s, quantity: s.quantity + record.qty } : s);
            const finalQty = next.find(s => s.branchId === branch.id && s.itemId === record.itemId)?.quantity || 0;
            
            recordMovement({
              branchId: branch.id,
              itemId: record.itemId,
              type: 'Recovery',
              change: record.qty, 
              resultQty: finalQty,
              note: `[撤回退庫] 學員取消教材需求: ${record.studentName} (${record.orderId})`
            });
            return next;
          });

          setDistributionRecords(prev => prev.filter(r => r.id !== record.id));
          notify(`已撤回 ${record.studentName} 的待派發任務，教材已補回庫存。`, "info");
        }
      }
    });
  };

  const handleDeleteRecord = (id: string) => {
    const record = distributionRecords.find(r => r.id === id);
    if (!record) return;

    showModal({
      title: "刪除派發紀錄",
      message: `您確定要永久移除學生「${record.studentName}」的這筆派發紀錄嗎？此操作不會影響庫存數量。`,
      confirmLabel: "確認刪除",
      onConfirm: async () => {
        const { error } = await supabase.from('distribution_records').delete().eq('id', id);
        if (!handleSupabaseError(error, notify)) {
          setDistributionRecords(prev => prev.filter(r => r.id !== id));
          notify("紀錄已從清單中移除。", "info");
        }
      }
    });
  };

  const getItemInfo = (record: DistributionRecord) => {
    const item = items.find(i => i.id === record.itemId);
    const isExam = record.orderId.startsWith('EXAM');
    const isTquk = record.orderId.startsWith('TQUK');
    const isCert = record.orderId.startsWith('CERT');

    if (isExam) {
      return { label: '考試報名', icon: PenTool, border: 'border-brand-teal/60 shadow-brand-teal/5', text: 'text-brand-teal', badge: 'bg-brand-teal text-white', btn: 'bg-brand-teal', category: 'Exam' };
    }

    if (isTquk) {
      return { label: 'TQUK 證書', icon: GraduationCap, border: 'border-brand-blue/60 shadow-brand-blue/5', text: 'text-brand-blue', badge: 'bg-brand-blue text-white', btn: 'bg-brand-blue', category: 'TQUK' };
    }

    if (isCert || (item && item.category === 'Certificate')) {
      return { label: '證書', icon: Award, border: 'border-brand-pink/60 shadow-brand-pink/5', text: 'text-brand-pink', badge: 'bg-brand-pink text-white', btn: 'bg-brand-pink', category: 'Certificate' };
    }
    
    if (!item) return { label: '未知', icon: Box, border: 'border-gray-200', text: 'text-gray-400', badge: 'bg-gray-100', btn: 'bg-gray-800', category: 'General' };

    if (item.category === 'Account') {
      return { label: '帳號', icon: Smartphone, border: 'border-brand-blue/60 shadow-brand-blue/5', text: 'text-brand-blue', badge: 'bg-brand-blue text-white', btn: 'bg-brand-blue', category: 'Account' };
    }
    return { label: '教材', icon: BookOpen, border: 'border-brand-yellow/80 shadow-brand-yellow/5', text: 'text-gray-900', badge: 'bg-brand-yellow text-gray-900', btn: 'bg-brand-yellow', category: 'Material' };
  };

  const pendingRecordsForSummary = useMemo(() => {
    return distributionRecords.filter(r => r.branchId === branch.id && r.status === 'Pending');
  }, [distributionRecords, branch.id]);

  const pendingSummary = useMemo(() => {
    const summary: Record<string, { name: string; category: string; qty: number }> = {};
    
    pendingRecordsForSummary.forEach(r => {
      const item = items.find(i => i.id === r.itemId);
      const resolvedName = item?.name || (r.remarks?.includes('考試課程') ? r.remarks : '物資');
      const info = getItemInfo(r);
      const categoryLabel = info.label;
      
      const key = r.itemId || resolvedName;
      if (!summary[key]) {
        summary[key] = {
          name: resolvedName,
          category: categoryLabel,
          qty: 0
        };
      }
      summary[key].qty += r.qty;
    });
    
    return Object.values(summary).sort((a, b) => b.qty - a.qty);
  }, [pendingRecordsForSummary, items]);

  return (
    <div className="space-y-6 animate-in fade-in duration-700">
      <div className="bg-white/70 dark:bg-dark-card/70 backdrop-blur-xl p-6 rounded-[2.5rem] border-2 dark:border-dark-border shadow-md flex flex-col lg:flex-row lg:items-center justify-between gap-6">
        <div className="flex items-center space-x-4">
          <div className="p-4 bg-brand-teal/10 rounded-2xl text-brand-teal shadow-inner"><Send className="w-7 h-7" /></div>
          <div>
            <h2 className="text-xl font-black text-gray-900 dark:text-gray-100 leading-none tracking-tight">派發任務中心</h2>
            <p className="text-xs text-gray-500 dark:text-gray-400 font-black uppercase tracking-[0.15em] mt-2">{branch.name}</p>
          </div>
        </div>
        <div className="flex flex-col sm:flex-row items-center gap-4 flex-1 max-w-xl">
          <div className="relative flex-1 w-full">
            <Search className="absolute left-4 top-1/2 -translate-y-1/2 w-5 h-5 text-gray-400" />
            <input type="text" placeholder="搜尋姓名、項目或單號..." className="w-full pl-12 pr-5 py-3 bg-gray-50 dark:bg-dark-bg border-2 dark:border-dark-border rounded-2xl text-base font-bold outline-none dark:text-gray-100" value={searchTerm} onChange={(e) => setSearchTerm(e.target.value)} />
          </div>
          <button 
            onClick={() => setShowSummaryModal(true)}
            className="w-full sm:w-auto h-[52px] px-6 bg-brand-teal text-white rounded-2xl text-xs font-black hover:brightness-110 active:scale-95 transition-all flex items-center justify-center gap-2 shadow-lg shadow-brand-teal/20 shrink-0"
          >
            <ClipboardList className="w-4 h-4" />
            <span>待派發統計</span>
          </button>
        </div>
      </div>

      <div className="bg-white dark:bg-dark-card rounded-[3rem] border-2 dark:border-dark-border shadow-2xl overflow-hidden flex flex-col">
        <div className="flex border-b-2 dark:border-dark-border bg-gray-50/30 dark:bg-dark-bg/20">
          <button onClick={() => setActiveTab('pending')} className={`flex-1 py-5 font-black text-xs flex items-center justify-center space-x-2.5 relative transition-all ${activeTab === 'pending' ? 'text-brand-teal' : 'text-gray-400 hover:bg-gray-50 dark:hover:bg-dark-bg'}`}>
            <ClipboardList className="w-4 h-4" />
            <span className="uppercase tracking-widest">待派發任務</span>
            {activeTab === 'pending' && <div className="absolute bottom-0 left-0 right-0 h-1 bg-brand-teal animate-in fade-in" />}
          </button>
          <button onClick={() => setActiveTab('history')} className={`flex-1 py-5 font-black text-xs flex items-center justify-center space-x-2.5 relative transition-all ${activeTab === 'history' ? 'text-brand-blue' : 'text-gray-400 hover:bg-gray-50 dark:hover:bg-dark-bg'}`}>
            <History className="w-4 h-4" />
            <span className="uppercase tracking-widest">歷史領取紀錄</span>
            {activeTab === 'history' && <div className="absolute bottom-0 left-0 right-0 h-1 bg-brand-blue animate-in fade-in" />}
          </button>
        </div>
        
        <div className="p-8 space-y-10">
          {groupedRecords.map((group) => (
            <div key={group.date} className="animate-in slide-in-from-bottom-4 duration-500">
              <div className="flex items-center justify-between mb-6">
                <div className="flex items-center space-x-3">
                  {group.isUnset ? <HelpCircle className="w-4 h-4 text-gray-400" /> : <Calendar className="w-4 h-4 text-brand-blue" />}
                  <h3 className={`text-sm font-black uppercase tracking-widest ${group.isUnset ? 'text-gray-400 italic' : 'text-gray-900 dark:text-gray-100'}`}>
                    {group.date}
                  </h3>
                </div>
                <div className="h-px flex-1 bg-gray-100 dark:bg-dark-border mx-4" />
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-6">
                {group.records.map((r) => {
                  const info = getItemInfo(r);
                  const Icon = info.icon;
                  const isAccount = info.category === 'Account' || info.category === 'Exam';
                  const isMaterial = info.category === 'Material';
                  
                  return (
                    <div key={r.id} className={`p-6 rounded-[2.5rem] border-[3px] transition-all shadow-xl flex flex-col h-full relative group hover:scale-[1.02] ${info.border} ${activeTab === 'pending' ? 'bg-white dark:bg-dark-card' : 'bg-gray-50 dark:bg-dark-bg/40 grayscale-[0.3]'}`}>
                      <div className={`absolute top-0 right-0 px-5 py-2 rounded-bl-3xl rounded-tr-[2.35rem] text-[10px] font-black uppercase tracking-widest shadow-sm z-10 ${info.badge}`}>
                        {info.label}
                      </div>

                      <div className="flex justify-between items-start mb-6 pr-12">
                        <div className="space-y-1 min-w-0 flex-1">
                          <div className="flex items-center space-x-2">
                             <User className="w-4 h-4 text-brand-blue shrink-0" />
                             <span className="font-black text-gray-900 dark:text-gray-100 text-base truncate">{r.studentName}</span>
                          </div>
                          <p className="text-[10px] font-black text-gray-400 uppercase tracking-widest truncate">單號: {r.orderId}</p>
                        </div>
                        <div className="shrink-0 text-right">
                          <span className={`text-2xl font-black ${info.text}`}>x{r.qty}</span>
                        </div>
                      </div>

                      <div className="bg-gray-50/80 dark:bg-dark-bg/80 rounded-2xl p-4 border border-white/50 dark:border-dark-border/50 mb-5 flex items-center space-x-4 shadow-inner">
                        <div className={`p-2.5 rounded-xl bg-white dark:bg-dark-card shadow-sm shrink-0 ${info.text}`}>
                          <Icon className="w-5 h-5" />
                        </div>
                        <span className="text-xs font-black text-gray-800 dark:text-gray-200 leading-snug line-clamp-2">
                          {items.find(i => i.id === r.itemId)?.name || (r.remarks?.includes('考試課程') ? r.remarks : '物資')}
                        </span>
                      </div>

                      {isAccount && (activeTab === 'pending' || (r.accountUser)) && (
                        <div className={`mb-5 p-4 rounded-2xl border-2 animate-in zoom-in duration-300 ${info.category === 'Exam' ? 'bg-brand-teal/5 border-brand-teal/20' : 'bg-brand-blue/5 border-brand-blue/20'}`}>
                          <div className="flex items-center justify-between mb-3 pb-2 border-b border-black/5 dark:border-white/5">
                            <div className={`flex items-center space-x-2 ${info.text}`}>
                              <UserCheck className="w-4 h-4" />
                              <span className="text-[10px] font-black uppercase tracking-widest">學員憑證資訊</span>
                            </div>
                            {(r.accountPass || r.accountUser) && (
                              <button 
                                onClick={() => setShowPasswords(prev => ({ ...prev, [r.id]: !prev[r.id] }))}
                                className={`${info.text} hover:opacity-70 p-1 rounded-lg transition-colors`}
                              >
                                {showPasswords[r.id] ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                              </button>
                            )}
                          </div>
                          <div className="space-y-2">
                            <div className="flex items-center justify-between">
                              <span className="text-[9px] font-black text-gray-400 uppercase tracking-tighter">帳號</span>
                              <span className="text-xs font-black text-gray-800 dark:text-gray-200 tabular-nums">{r.accountUser || '未提供'}</span>
                            </div>
                            {r.accountPass && (
                              <div className="flex items-center justify-between">
                                <span className="text-[9px] font-black text-gray-400 uppercase tracking-tighter">密碼</span>
                                <div className="flex items-center space-x-2">
                                  <Lock className={`w-3 h-3 ${info.text} opacity-50`} />
                                  <span className="text-xs font-black text-gray-800 dark:text-gray-200 tabular-nums">
                                    {showPasswords[r.id] ? (r.accountPass || '未提供') : '••••••••'}
                                  </span>
                                </div>
                              </div>
                            )}
                            {info.category === 'Exam' && (
                              <div className="flex items-center justify-between pt-1 mt-1 border-t border-black/5 dark:border-white/5">
                                <span className="text-[9px] font-black text-gray-400 uppercase tracking-tighter">預計考試日期</span>
                                <span className="text-xs font-black text-brand-teal">{r.expectedDate}</span>
                              </div>
                            )}
                          </div>
                        </div>
                      )}

                      <div className="flex flex-col space-y-4 mt-auto">
                        <div className="flex items-center justify-between px-1">
                           <div className="flex flex-col">
                             <div className="flex items-center text-[9px] font-black text-gray-400">
                               <Clock className="w-3.5 h-3.5 mr-1.5" />
                               建立：{formatDateDMY(r.createdAt)}
                             </div>
                             {activeTab === 'pending' && isManagement && (
                               <button 
                                 onClick={() => handleEditDate(r)}
                                 className="flex items-center text-[9px] font-black text-brand-blue hover:underline mt-1"
                               >
                                 <CalendarDays className="w-3 h-3 mr-1" />
                                 修改派發日期
                               </button>
                             )}
                           </div>
                           <div className="flex items-center space-x-1">
                             {activeTab === 'pending' && isManagement && isMaterial && (
                               <button 
                                 onClick={() => handleCancelPendingMaterial(r)}
                                 className="p-2 bg-red-50 dark:bg-red-900/20 text-red-500 hover:bg-red-500 hover:text-white rounded-xl transition-all"
                                 title="撤回派發並退回庫存"
                               >
                                 <RotateCcw className="w-4 h-4" />
                               </button>
                             )}
                             {(user.role === UserRole.MASTER) && (
                               <button 
                                 onClick={() => handleDeleteRecord(r.id)}
                                 className="p-1.5 text-gray-300 hover:text-red-500 transition-colors"
                               >
                                 <Trash2 className="w-4 h-4" />
                               </button>
                             )}
                           </div>
                        </div>

                        {activeTab === 'pending' ? (
                          <div className="space-y-3">
                            <SlideToConfirm 
                              key={r.id + (sliderResets[r.id] || 0)}
                              onConfirm={() => handleConfirmDistribution(r.id)}
                              colorClass={info.btn}
                              label="確認領取"
                            />
                            <div className="relative group/input">
                              <MessageSquare className="absolute left-3 top-1/2 -translate-y-1/2 w-3 h-3 text-gray-300 group-focus-within/input:text-brand-teal transition-colors" />
                              <input 
                                type="text" 
                                placeholder="新增派發備註 (例如: 家長代領)..." 
                                className="w-full pl-9 pr-4 py-2.5 bg-gray-50 dark:bg-dark-bg/50 border-2 border-gray-100 dark:border-dark-border rounded-xl text-[10px] font-bold outline-none focus:border-brand-teal/50 focus:ring-4 focus:ring-brand-teal/5 transition-all dark:text-gray-100"
                                value={remarks[r.id] || ''}
                                onChange={(e) => setRemarks({...remarks, [r.id]: e.target.value})}
                              />
                            </div>
                          </div>
                        ) : (
                          <div className="flex flex-col space-y-2">
                            <div className={`flex items-center justify-between p-3 rounded-2xl border ${info.category === 'Exam' ? 'bg-brand-teal/5 border-brand-teal/20 text-brand-teal' : 'bg-brand-blue/5 border-brand-blue/20 text-brand-blue'}`}>
                               <span className="text-[10px] font-black uppercase flex items-center">
                                 <CheckCircle2 className="w-4 h-4 mr-2" /> 已於 {formatDateDMY(r.distributedAt || '')} {info.category === 'Exam' ? '完成報名' : '完成領取'}
                               </span>
                               <span className="text-[9px] text-gray-400 font-bold">{r.operator}</span>
                            </div>
                            
                            {r.remarks && (
                              <div className="p-3 bg-gray-50 dark:bg-dark-bg/50 rounded-xl border border-gray-100 dark:border-dark-border flex items-start space-x-2 animate-in fade-in duration-500">
                                <FileText className="w-3 h-3 text-gray-400 mt-0.5 shrink-0" />
                                <p className="text-[9px] font-bold text-gray-500 dark:text-gray-400 leading-normal">
                                  <span className="uppercase tracking-tighter opacity-60">資訊：</span>{r.remarks}
                                </p>
                              </div>
                            )}
                          </div>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          ))}

          {groupedRecords.length === 0 && (
            <div className="py-32 text-center text-gray-300 dark:text-gray-700">
              <ClipboardList className="w-16 h-16 mx-auto mb-4 opacity-10" />
              <p className="font-black italic text-base uppercase tracking-widest">目前此分頁下暫無紀錄</p>
            </div>
          )}
        </div>
      </div>

      {showSummaryModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
          {/* Backdrop */}
          <div 
            className="absolute inset-0 bg-black/60 backdrop-blur-md transition-opacity" 
            onClick={() => setShowSummaryModal(false)}
          />
          
          {/* Modal Content */}
          <div className="bg-white dark:bg-dark-card w-full max-w-2xl rounded-[2.5rem] border-2 dark:border-dark-border shadow-2xl p-8 relative overflow-hidden animate-in zoom-in duration-300 max-h-[85vh] flex flex-col z-10">
            {/* Header */}
            <div className="flex justify-between items-start mb-6">
              <div>
                <h3 className="text-lg font-black text-gray-900 dark:text-gray-100 flex items-center gap-2">
                  <ClipboardList className="w-5 h-5 text-brand-teal" />
                  <span>待派發項目及數量統計</span>
                </h3>
                <p className="text-[10px] text-gray-500 dark:text-gray-400 font-black uppercase tracking-widest mt-1">
                  分校：{branch.name} • 實時統計自未領取任務
                </p>
              </div>
              <button 
                onClick={() => setShowSummaryModal(false)}
                className="p-2 text-gray-400 hover:text-gray-600 dark:hover:text-gray-200 hover:bg-gray-100 dark:hover:bg-dark-bg rounded-xl transition-all"
              >
                <XCircle className="w-6 h-6" />
              </button>
            </div>

            {/* List/Table with Scroll Container */}
            <div className="flex-1 overflow-y-auto pr-2 space-y-4 max-h-[50vh]">
              {pendingSummary.length > 0 ? (
                <div className="border-2 dark:border-dark-border rounded-3xl overflow-hidden shadow-inner bg-gray-50/50 dark:bg-dark-bg/20">
                  <table className="w-full text-left border-collapse">
                    <thead>
                      <tr className="border-b-2 dark:border-dark-border bg-gray-50 dark:bg-dark-bg/50">
                        <th className="px-6 py-4 text-[10px] font-black uppercase tracking-wider text-gray-400 text-center w-24">類別</th>
                        <th className="px-6 py-4 text-[10px] font-black uppercase tracking-wider text-gray-400">項目名稱</th>
                        <th className="px-6 py-4 text-[10px] font-black uppercase tracking-wider text-gray-400 text-right w-28">待派發數量</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y-2 dark:divide-dark-border">
                      {pendingSummary.map((item, idx) => (
                        <tr key={idx} className="hover:bg-white/40 dark:hover:bg-dark-card/40 transition-colors">
                          <td className="px-6 py-4">
                            <span className={`inline-block px-2.5 py-1 rounded-lg text-[9px] font-black uppercase tracking-wider text-center w-full shadow-sm
                              ${item.category === '教材' ? 'bg-brand-yellow/15 text-amber-600 dark:text-brand-yellow' : 
                                item.category === '帳號' || item.category === 'TQUK 證書' ? 'bg-brand-blue/15 text-brand-blue' : 
                                item.category === '證書' ? 'bg-brand-pink/15 text-brand-pink' : 
                                item.category === '考試報名' ? 'bg-brand-teal/15 text-brand-teal' : 'bg-gray-100 dark:bg-gray-800 text-gray-500'}`}
                            >
                              {item.category}
                            </span>
                          </td>
                          <td className="px-6 py-4 text-sm font-black text-gray-800 dark:text-gray-200">
                            {item.name}
                          </td>
                          <td className="px-6 py-4 text-right">
                            <span className="text-lg font-black text-brand-teal tabular-nums">
                              {item.qty} <span className="text-[10px] font-black text-gray-400 uppercase tracking-tighter">份</span>
                            </span>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <div className="py-20 text-center text-gray-300 dark:text-gray-700">
                  <ClipboardList className="w-16 h-16 mx-auto mb-4 opacity-10" />
                  <p className="font-black italic text-base uppercase tracking-widest">目前暫無待派發項目</p>
                </div>
              )}
            </div>

            {/* Footer Summary of totals */}
            {pendingSummary.length > 0 && (
              <div className="mt-6 pt-5 border-t-2 dark:border-dark-border flex justify-between items-center bg-gray-50/50 dark:bg-dark-bg/20 p-5 rounded-3xl border-2 dark:border-dark-border">
                <span className="text-xs font-black text-gray-500 dark:text-gray-400 uppercase tracking-wider">
                  總計：{pendingSummary.length} 款不同項目
                </span>
                <span className="text-base font-black text-gray-900 dark:text-gray-100 flex items-center">
                  待發總合：
                  <span className="text-2xl font-black text-brand-teal tabular-nums ml-2">
                    {pendingSummary.reduce((acc, curr) => acc + curr.qty, 0)}
                  </span>
                  <span className="text-xs font-black text-gray-400 uppercase ml-1">份</span>
                </span>
              </div>
            )}

            {/* Close button */}
            <div className="mt-6 flex justify-end gap-3 shrink-0">
              <button
                type="button"
                onClick={() => setShowSummaryModal(false)}
                className="w-full sm:w-auto px-6 py-3 bg-gray-100 dark:bg-dark-bg hover:bg-gray-200 dark:hover:bg-dark-border rounded-xl text-xs font-black text-gray-600 dark:text-gray-300 transition-all uppercase tracking-widest"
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

export default Distribution;
