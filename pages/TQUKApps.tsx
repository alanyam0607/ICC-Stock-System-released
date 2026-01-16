
import React, { useState, useMemo, useRef, useEffect } from 'react';
import { 
  GraduationCap, 
  Plus, 
  Trash2, 
  Send, 
  CheckCircle, 
  Clock, 
  Filter, 
  Search,
  User as UserIcon,
  Calendar,
  Layers,
  Archive,
  ChevronDown,
  Download,
  FileBadge,
  CalendarCheck,
  Upload,
  FileDown,
  RefreshCw,
  Database,
  CalendarDays,
  X,
  Sparkles,
  FileText,
  AlertCircle
} from 'lucide-react';
import { Branch, User, ApplicationRequest, ApplicationItem, UserRole } from '../types';
import { CustomSelect, CustomDatePicker } from '../components/UI';
import { supabase, handleSupabaseError } from '../supabase';

interface TQUKAppsProps {
  branch: Branch;
  user: User;
  applications: ApplicationRequest[];
  setApplications: React.Dispatch<React.SetStateAction<ApplicationRequest[]>>;
  notify: (msg: string, type?: 'success' | 'error' | 'info') => void;
  showModal: (config: any) => void;
  branches: Branch[];
}

const TQUK_COURSES = [
  "Certificate in Robotics Engineering (Intermediate)",
  "Certificate in Robotics Engineering (Advanced)",
  "Certificate in Robotics Engineering (Level 1)",
  "Certificate in Introductory of Artificial Intelligence for Young Learners (Advanced)"
];

/**
 * 將 DD/MM/YYYY 字串解析為 Date 對象以進行比較
 */
const parseDateString = (str: string) => {
  if (!str) return new Date(0);
  const datePart = str.split(' ')[0];
  const parts = datePart.split('/');
  if (parts.length === 3) {
    const d = parseInt(parts[0]);
    const m = parseInt(parts[1]);
    const y = parseInt(parts[2]);
    return new Date(y, m - 1, d);
  }
  return new Date(0);
};

const TQUKApps: React.FC<TQUKAppsProps> = ({ 
  branch, user, applications, setApplications, notify, showModal, branches 
}) => {
  const [activeHistoryStatus, setActiveHistoryStatus] = useState<'ongoing' | 'completed'>('ongoing');
  const [selectedBranchFilter, setSelectedBranchFilter] = useState('All');
  const [examDates, setExamDates] = useState<string[]>([]);
  const [selectedExamDateFilter, setSelectedExamDateFilter] = useState<string | null>(null);
  const [newExamDate, setNewExamDate] = useState('');
  
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [isImporting, setIsImporting] = useState(false);
  const [isSyncingExamDates, setIsSyncingExamDates] = useState(false);
  
  // 新增登記 State
  const [enLastName, setEnLastName] = useState('');
  const [enFirstName, setEnFirstName] = useState('');
  const [cnName, setCnName] = useState('');
  const [dob, setDob] = useState('');
  const [selectedCourse, setSelectedCourse] = useState(TQUK_COURSES[0]);
  const [requestBasket, setRequestBasket] = useState<ApplicationItem[]>([]);

  // Master 處理用的暫存輸入
  const [mainInputs, setMainInputs] = useState<Record<string, Record<number, { date: string, cn: string }>>>({});
  
  const isMain = branch.id === 'main';
  const isMaster = user.role === UserRole.MASTER;

  // 初始化獲取考試日期
  useEffect(() => {
    const fetchExamDates = async () => {
      setIsSyncingExamDates(true);
      try {
        const { data, error } = await supabase.from('tquk_exam_dates').select('date_str').order('date_str', { ascending: false });
        if (!error && data) {
          setExamDates(data.map(d => d.date_str));
        }
      } catch (e) {
        console.error("Fetch exam dates failed", e);
      } finally {
        setIsSyncingExamDates(false);
      }
    };
    fetchExamDates();
  }, []);

  const handleAddExamDate = async () => {
    if (!newExamDate) return;
    if (examDates.includes(newExamDate)) {
      notify("該日期已存在於列表中", "error");
      return;
    }
    
    setIsSyncingExamDates(true);
    const { error } = await supabase.from('tquk_exam_dates').insert([{ date_str: newExamDate }]);
    if (!handleSupabaseError(error, notify)) {
      setExamDates(prev => [newExamDate, ...prev].sort((a, b) => parseDateString(b).getTime() - parseDateString(a).getTime()));
      notify("已成功設立新的考試日期", "success");
      setNewExamDate('');
    }
    setIsSyncingExamDates(false);
  };

  const handleDeleteExamDate = async (dateStr: string) => {
    showModal({
      title: "刪除考試日期",
      message: `確定要移除「${dateStr}」嗎？這將會取消所有分校針對此日期的快速篩選功能。`,
      confirmLabel: "確認移除",
      onConfirm: async () => {
        const { error } = await supabase.from('tquk_exam_dates').delete().eq('date_str', dateStr);
        if (!handleSupabaseError(error, notify)) {
          setExamDates(prev => prev.filter(d => d !== dateStr));
          if (selectedExamDateFilter === dateStr) setSelectedExamDateFilter(null);
          notify("日期已移除", "info");
        }
      }
    });
  };

  const addToBasket = () => {
    if (!enLastName.trim() || !enFirstName.trim() || !cnName.trim() || !dob) {
      notify("請填寫所有學員登記資料", "error");
      return;
    }

    const newItem: ApplicationItem = {
      itemId: 'TQUK-REG',
      requestedQty: 1,
      confirmedQty: 0,
      studentName: cnName.trim(),
      enLastName: enLastName.trim(),
      enFirstName: enFirstName.trim(),
      dob: dob,
      courseName: selectedCourse
    };

    setRequestBasket(prev => [...prev, newItem]);
    notify(`已加入 ${cnName} 的登記清單`, "info");
    
    setEnLastName('');
    setEnFirstName('');
    setCnName('');
    setDob('');
  };

  const removeFromBasket = (index: number) => {
    setRequestBasket(prev => prev.filter((_, i) => i !== index));
  };

  const handleSubmit = () => {
    if (requestBasket.length === 0) return;

    showModal({
      title: "確認遞交 TQUK 課程登記",
      message: `您即將遞交 ${requestBasket.length} 筆學員課程登記資料至總校。請確認姓名與生日正確。`,
      confirmLabel: "確認遞交",
      onConfirm: async () => {
        const createdAt = `${new Date().toLocaleDateString('en-GB')} ${new Date().toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}`;
        const newApp: ApplicationRequest = {
          id: `TQUK-${Date.now().toString().slice(-6)}`,
          fromBranchId: branch.id,
          toBranchId: 'main',
          status: 'Pending',
          type: 'TQUK',
          items: requestBasket,
          createdAt
        };

        const { error } = await supabase.from('applications').insert([newApp]);
        if (!handleSupabaseError(error, notify)) {
          setApplications(prev => [newApp, ...prev]);
          setRequestBasket([]);
          notify("TQUK 課程登記已成功提交", "success");
        }
      }
    });
  };

  const handleConfirmApp = async (appId: string) => {
    const app = applications.find(a => a.id === appId);
    if (!app) return;

    const inputs = mainInputs[appId] || {};
    const updatedItems = app.items.map((item, idx) => ({
      ...item,
      expectedCompletionDate: inputs[idx]?.date || '',
      courseNumber: inputs[idx]?.cn || ''
    }));

    showModal({
      title: "確認登記程序完成",
      message: "點擊確認後，將儲存「預計完成日期」與「課程編號」，並將此批次狀態標記為「登記完成」。",
      confirmLabel: "儲存並完成登記",
      onConfirm: async () => {
        const { error } = await supabase.from('applications').update({ 
          status: 'Completed',
          items: updatedItems 
        }).eq('id', appId);

        if (!handleSupabaseError(error, notify)) {
          setApplications(prev => prev.map(a => a.id === appId ? { ...a, status: 'Completed', items: updatedItems } : a));
          notify("學員登記已標記為登記完成", "success");
          setMainInputs(prev => {
            const next = {...prev};
            delete next[appId];
            return next;
          });
        }
      }
    });
  };

  const handleDeleteApp = (appId: string) => {
    if (!isMaster) return;
    showModal({
      title: "刪除登記紀錄",
      message: `您確定要永久刪除 TQUK 登記單 #${appId} 嗎？此操作不可撤銷。`,
      confirmLabel: "徹底刪除",
      onConfirm: async () => {
        const { error } = await supabase.from('applications').delete().eq('id', appId);
        if (!handleSupabaseError(error, notify)) {
          setApplications(prev => prev.filter(a => a.id !== appId));
          notify("登記紀錄已從資料庫移除", "info");
        }
      }
    });
  };

  const downloadTemplate = () => {
    const headers = ["分校ID", "中文姓名", "英文姓氏", "英文名字", "出生日期(DD/MM/YYYY)", "課程名稱", "預計完成日期(DD/MM/YYYY)", "課程編號"];
    const exampleRow = ["main", "陳大文", "CHAN", "TAI MAN", "01/01/2012", TQUK_COURSES[0], "30/06/2024", "CN-2024-001"];
    const csvContent = "\uFEFF" + [headers.join(","), exampleRow.join(",")].join("\n");
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const link = document.createElement("a");
    link.href = URL.createObjectURL(blob);
    link.download = "ICanCode_TQUK_Template.csv";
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
      
      const importedApps: ApplicationRequest[] = [];
      const timestamp = `${new Date().toLocaleDateString('en-GB')} ${new Date().toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}`;

      rows.forEach((row, index) => {
        const cols = row.split(',').map(c => c.trim().replace(/^"|"$/g, ''));
        if (cols.length < 6) return;
        const [bId, cnName, enLast, enFirst, dob, course, expDate, cNo] = cols;
        const newItem: ApplicationItem = {
          itemId: 'TQUK-REG', requestedQty: 1, confirmedQty: 1, studentName: cnName,
          enLastName: enLast, enFirstName: enFirst, dob: dob, courseName: course,
          expectedCompletionDate: expDate || '', courseNumber: cNo || ''
        };
        const newApp: ApplicationRequest = {
          id: `TQUK-IMP-${Date.now().toString().slice(-4)}-${index}`, fromBranchId: bId || 'main',
          toBranchId: 'main', status: 'Completed', type: 'TQUK', items: [newItem], createdAt: timestamp
        };
        importedApps.push(newApp);
      });

      if (importedApps.length === 0) {
        notify("未偵測到有效的數據行", "error");
        setIsImporting(false);
        return;
      }

      showModal({
        title: "批量匯入 TQUK 資料",
        message: `偵測到 ${importedApps.length} 筆學員數據，確定要匯入系統嗎？（狀態將自動標記為：已完成）`,
        confirmLabel: "執行匯入",
        onConfirm: async () => {
          const { error } = await supabase.from('applications').insert(importedApps);
          if (!handleSupabaseError(error, notify)) {
            setApplications(prev => [...importedApps, ...prev]);
            notify(`成功匯入 ${importedApps.length} 筆歷史數據`, "success");
          }
          setIsImporting(false);
        },
        onCancel: () => setIsImporting(false)
      });
      if (fileInputRef.current) fileInputRef.current.value = '';
    };
    reader.readAsText(file);
  };

  const handleExportCSV = () => {
    if (displayApps.length === 0) return;
    const headers = ["提交日期", "單號", "分校", "中文姓名", "英文姓氏", "英文名字", "生日", "課程名稱", "預計完成日期", "課程編號", "狀態"];
    const rows = displayApps.flatMap(app => {
      const branchName = branches.find(b => b.id === app.fromBranchId)?.name || "未知";
      return app.items.map(item => [
        app.createdAt, app.id, branchName, item.studentName, item.enLastName, item.enFirstName,
        item.dob, item.courseName, item.expectedCompletionDate || "", item.courseNumber || "",
        app.status === 'Completed' ? "登記完成" : "總校登記中"
      ].map(val => `"${val}"`).join(","));
    });
    const blob = new Blob(["\uFEFF" + [headers.join(","), ...rows].join("\n")], { type: 'text/csv;charset=utf-8;' });
    const link = document.createElement("a");
    link.href = URL.createObjectURL(blob);
    link.download = `ICanCode_TQUK_${new Date().getTime()}.csv`;
    link.click();
    notify("CSV 匯出成功", "success");
  };

  /**
   * 核心篩選邏輯：
   * 1. 分校過濾
   * 2. 考試日期篩選：當選中考試日期 T，僅顯示「預計完成日期 D <= T」的學員
   */
  const filteredApps = useMemo(() => {
    const base = applications.filter(a => {
      if (a.type !== 'TQUK') return false;
      const branchMatch = isMain ? (selectedBranchFilter === 'All' || a.fromBranchId === selectedBranchFilter) : (a.fromBranchId === branch.id);
      return branchMatch;
    });

    if (!selectedExamDateFilter) {
      return base.sort((a, b) => parseDateString(b.createdAt).getTime() - parseDateString(a.createdAt).getTime());
    }

    const selectedExamDateObj = parseDateString(selectedExamDateFilter);

    return base.filter(app => {
      return app.items.some(item => {
        if (!item.expectedCompletionDate) return false;
        const completionDateObj = parseDateString(item.expectedCompletionDate);
        return completionDateObj.getTime() <= selectedExamDateObj.getTime();
      });
    }).sort((a, b) => parseDateString(b.createdAt).getTime() - parseDateString(a.createdAt).getTime());
  }, [applications, isMain, branch.id, selectedBranchFilter, selectedExamDateFilter]);

  const displayApps = useMemo(() => {
    return filteredApps.filter(app => activeHistoryStatus === 'completed' ? app.status === 'Completed' : app.status !== 'Completed');
  }, [filteredApps, activeHistoryStatus]);

  return (
    <div className="space-y-6 animate-in fade-in duration-700">
      {/* Master 數據工具與考試管理列 (考試日期左，數據管理右) */}
      {isMaster && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 animate-in slide-in-from-top-4 duration-500">
          {/* 左側：設立官方考試日期 (佔 5 格) */}
          <div className="lg:col-span-5 bg-white dark:bg-dark-card p-6 md:p-8 rounded-[2.5rem] border-2 border-brand-teal/20 shadow-xl flex flex-col space-y-6">
             <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div className="flex items-center space-x-3">
                   <div className="p-2.5 bg-brand-teal/10 rounded-xl text-brand-teal shadow-inner shrink-0">
                      <CalendarDays className="w-5 h-5" />
                   </div>
                   <h3 className="text-sm font-black text-gray-900 dark:text-gray-100 uppercase tracking-widest leading-none">官方考試日期</h3>
                </div>
                <div className="flex items-center gap-2 flex-1 sm:max-w-[280px]">
                  {/* 優化日期欄位寬度與對齊 */}
                  <div className="flex-1 min-w-[160px]">
                    <CustomDatePicker value={newExamDate} onChange={setNewExamDate} />
                  </div>
                  <button 
                    onClick={handleAddExamDate} 
                    disabled={isSyncingExamDates || !newExamDate} 
                    className="p-3.5 bg-brand-teal text-white rounded-xl shadow-lg hover:scale-105 active:scale-95 transition-all disabled:opacity-30 shrink-0"
                  >
                    <Plus className="w-5 h-5" />
                  </button>
                </div>
             </div>
             
             <div className="flex flex-wrap gap-2 max-h-[80px] overflow-y-auto custom-scrollbar p-1">
                {examDates.length === 0 ? (
                  <span className="text-[10px] text-gray-400 font-bold italic py-2">目前尚未設立任何考試日期</span>
                ) : examDates.map(d => (
                  <div key={d} className="flex items-center space-x-1.5 px-3 py-1.5 bg-brand-teal/5 border border-brand-teal/20 rounded-xl text-[10px] font-black text-brand-teal animate-in zoom-in group">
                    <span>{d}</span>
                    <button onClick={() => handleDeleteExamDate(d)} className="hover:text-red-500 transition-colors opacity-60 group-hover:opacity-100"><X className="w-3 h-3" /></button>
                  </div>
                ))}
             </div>
          </div>

          {/* 右側：批量數據管理 (佔 7 格) */}
          <div className="lg:col-span-7 bg-white dark:bg-dark-card p-6 md:p-8 rounded-[2.5rem] border-2 border-brand-blue/20 shadow-xl flex flex-col md:flex-row md:items-center justify-between gap-6">
             <div className="flex items-center space-x-4">
               <div className="p-3 bg-brand-blue/10 rounded-2xl text-brand-blue shadow-inner shrink-0">
                  <Database className="w-6 h-6" />
               </div>
               <div>
                 <h3 className="text-sm font-black text-gray-900 dark:text-gray-100 uppercase tracking-widest leading-none mb-2">批量數據管理</h3>
                 <p className="text-[10px] font-black text-gray-400 uppercase tracking-[0.15em]">匯入歷史紀錄或下載範本</p>
               </div>
             </div>
             <div className="flex items-center space-x-2">
                <button onClick={downloadTemplate} className="px-5 py-3 bg-gray-50 dark:bg-dark-bg border dark:border-dark-border text-gray-600 dark:text-gray-400 rounded-xl text-[10px] font-black uppercase hover:border-brand-blue hover:text-brand-blue transition-all flex items-center gap-2">
                  <FileDown className="w-4 h-4" />
                  <span>下載範本</span>
                </button>
                <button 
                  onClick={() => fileInputRef.current?.click()} 
                  disabled={isImporting}
                  className="px-6 py-3 bg-brand-blue text-white rounded-xl text-[10px] font-black uppercase shadow-lg shadow-brand-blue/20 hover:brightness-110 transition-all flex items-center gap-2"
                >
                  {isImporting ? <RefreshCw className="w-4 h-4 animate-spin" /> : <Upload className="w-4 h-4" />}
                  <span>{isImporting ? '正在匯入' : '批量匯入 CSV'}</span>
                </button>
                <input type="file" ref={fileInputRef} className="hidden" accept=".csv" onChange={handleImportCSV} />
             </div>
          </div>
        </div>
      )}

      {/* 新增登記區塊 (分校專用) */}
      {!isMain && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-8">
          <div className="lg:col-span-5 bg-white dark:bg-dark-card p-8 rounded-[2.5rem] border-2 dark:border-dark-border shadow-xl space-y-5">
            <div className="flex items-center space-x-4 mb-2">
              <div className="p-3 bg-brand-pink/10 rounded-2xl text-brand-pink shadow-inner"><GraduationCap className="w-6 h-6" /></div>
              <h2 className="text-lg font-black text-gray-900 dark:text-gray-100 leading-none">學員課程登記表</h2>
            </div>
            
            <div className="grid grid-cols-2 gap-4">
              <div className="space-y-1.5">
                <label className="text-[10px] font-black uppercase text-gray-400 ml-1">英文姓氏</label>
                <input type="text" className="w-full px-4 py-3 bg-gray-50 dark:bg-dark-bg border-2 border-gray-100 dark:border-dark-border rounded-xl text-sm font-bold outline-none focus:border-brand-blue transition-colors" placeholder="CHAN" value={enLastName} onChange={(e) => setEnLastName(e.target.value.toUpperCase())} />
              </div>
              <div className="space-y-1.5">
                <label className="text-[10px] font-black uppercase text-gray-400 ml-1">英文名字</label>
                <input type="text" className="w-full px-4 py-3 bg-gray-50 dark:bg-dark-bg border-2 border-gray-100 dark:border-dark-border rounded-xl text-sm font-bold outline-none focus:border-brand-blue transition-colors" placeholder="TAI MAN" value={enFirstName} onChange={(e) => setEnFirstName(e.target.value.toUpperCase())} />
              </div>
            </div>

            <div className="space-y-1.5">
              <label className="text-[10px] font-black uppercase text-gray-400 ml-1">中文姓名</label>
              <input type="text" className="w-full px-4 py-3 bg-gray-50 dark:bg-dark-bg border-2 border-gray-100 dark:border-dark-border rounded-xl text-sm font-bold outline-none focus:border-brand-blue transition-colors" placeholder="陳大文" value={cnName} onChange={(e) => setCnName(e.target.value)} />
            </div>

            <CustomDatePicker label="出生日期" value={dob} onChange={setDob} />
            <CustomSelect label="選擇課程" options={TQUK_COURSES.map(c => ({ value: c, label: c }))} value={selectedCourse} onChange={setSelectedCourse} />

            <button onClick={addToBasket} className="w-full py-4 bg-brand-pink text-white rounded-2xl font-black text-sm shadow-lg shadow-brand-pink/20 hover:bg-brand-blue transition-all active:scale-95">
              加入登記清單
            </button>
          </div>

          <div className="lg:col-span-7 bg-gray-50/50 dark:bg-dark-bg/20 p-8 rounded-[3rem] border-2 border-dashed border-gray-200 dark:border-dark-border flex flex-col min-h-[400px] shadow-inner">
            <h3 className="text-xs font-black text-gray-900 dark:text-gray-100 mb-6 flex items-center space-x-2.5 uppercase tracking-widest">
               <Layers className="w-4 h-4 text-brand-pink" />
               <span>待提交列表 ({requestBasket.length})</span>
            </h3>
            <div className="flex-1 space-y-3 mb-10 overflow-y-auto max-h-[400px] custom-scrollbar">
              {requestBasket.map((item, idx) => (
                <div key={idx} className="bg-white dark:bg-dark-card p-5 rounded-2xl border-2 border-gray-100 dark:border-dark-border flex items-center justify-between shadow-sm group animate-in slide-in-from-right">
                  <div className="flex-1 mr-4">
                    <div className="flex items-center space-x-2">
                      <span className="font-black text-gray-900 dark:text-gray-100">{item.studentName}</span>
                      <span className="text-[10px] text-gray-400 uppercase font-bold">{item.enLastName} {item.enFirstName}</span>
                    </div>
                    <p className="text-[10px] font-black text-brand-pink mt-1">{item.courseName}</p>
                  </div>
                  <button onClick={() => removeFromBasket(idx)} className="text-gray-300 hover:text-red-500 transition-colors transform hover:scale-110"><Trash2 className="w-5 h-5" /></button>
                </div>
              ))}
              {requestBasket.length === 0 && (
                <div className="h-full flex flex-col items-center justify-center text-gray-300 dark:text-gray-700 opacity-20"><GraduationCap className="w-16 h-16 mb-2" /><p className="font-black italic text-sm">請填寫學員資料</p></div>
              )}
            </div>
            <button onClick={handleSubmit} disabled={requestBasket.length === 0} className="w-full py-4 bg-gray-900 dark:bg-gray-100 dark:text-gray-900 text-white rounded-2xl font-black text-base shadow-xl disabled:opacity-30 hover:bg-brand-blue dark:hover:bg-brand-blue dark:hover:text-white transition-all flex items-center justify-center space-x-2 active:scale-95 mt-2">
              <Send className="w-5 h-5" /><span>提交至總校執行登記</span>
            </button>
          </div>
        </div>
      )}

      {/* 進度追蹤與智慧篩選 */}
      <div className="bg-white dark:bg-dark-card p-8 rounded-[3rem] border-2 dark:border-dark-border shadow-2xl">
        <div className="flex flex-col md:flex-row md:items-center justify-between mb-8 gap-6">
          <h2 className="text-lg font-black text-gray-900 dark:text-gray-100 flex items-center space-x-3 tracking-tight leading-none">
            <CheckCircle className="w-6 h-6 text-brand-teal" />
            <span>課程登記管理中心</span>
          </h2>
          <div className="flex flex-wrap items-center gap-4">
             {isMain && (
               <div className="min-w-[200px]">
                 <CustomSelect placeholder="篩選分校" options={[{ value: 'All', label: '所有分校' }, ...branches.map(b => ({ value: b.id, label: b.name }))]} value={selectedBranchFilter} onChange={setSelectedBranchFilter} />
               </div>
             )}
             <div className="flex items-center bg-gray-100 dark:bg-dark-bg p-1.5 rounded-2xl">
                <button onClick={() => setActiveHistoryStatus('ongoing')} className={`px-5 py-2 rounded-xl text-[10px] font-black uppercase tracking-widest transition-all ${activeHistoryStatus === 'ongoing' ? 'bg-white dark:bg-dark-card text-brand-blue shadow-md' : 'text-gray-400'}`}>正在處理</button>
                <button onClick={() => setActiveHistoryStatus('completed')} className={`px-5 py-2 rounded-xl text-[10px] font-black uppercase tracking-widest transition-all ${activeHistoryStatus === 'completed' ? 'bg-white dark:bg-dark-card text-brand-teal shadow-md' : 'text-gray-400'}`}>已登記</button>
             </div>
             <button onClick={handleExportCSV} className="h-[48px] px-6 bg-gray-900 dark:bg-gray-100 dark:text-gray-900 text-white rounded-xl text-xs font-black hover:bg-brand-teal hover:text-white transition-all flex items-center justify-center shadow-lg active:scale-95 uppercase tracking-widest"><Download className="w-4 h-4 mr-2" /><span>匯出</span></button>
          </div>
        </div>

        {/* 智慧日期快速篩選條 */}
        <div className="mb-10 p-5 bg-gray-50/50 dark:bg-dark-bg/20 rounded-3xl border-2 border-dashed dark:border-dark-border">
           <div className="flex flex-col md:flex-row md:items-center justify-between mb-4 px-2 gap-4">
              <div className="flex items-center space-x-2 text-[10px] font-black text-gray-400 uppercase tracking-widest">
                <Sparkles className="w-4 h-4 text-brand-teal" />
                <span>一鍵篩選考試學員 (預計完成日期 ≤ 考試日期)</span>
              </div>
              {selectedExamDateFilter && (
                <div className="flex items-center space-x-3 bg-brand-teal/10 px-3 py-1.5 rounded-full border border-brand-teal/20">
                  <div className="flex items-center space-x-2 text-[10px] font-black text-brand-teal uppercase">
                    <AlertCircle className="w-3.5 h-3.5" />
                    <span>顯示 {selectedExamDateFilter} 截止學員</span>
                  </div>
                  <button onClick={() => setSelectedExamDateFilter(null)} className="text-[10px] font-black text-brand-pink hover:underline flex items-center gap-1"><X className="w-3 h-3" /><span>清除</span></button>
                </div>
              )}
           </div>
           <div className="flex items-center gap-3 overflow-x-auto pb-3 custom-scrollbar">
              <button 
                onClick={() => setSelectedExamDateFilter(null)}
                className={`px-5 py-2.5 rounded-xl text-[10px] font-black whitespace-nowrap transition-all uppercase tracking-widest border-2 ${!selectedExamDateFilter ? 'bg-gray-900 dark:bg-gray-100 text-white dark:text-gray-900 border-gray-900' : 'bg-white dark:bg-dark-card text-gray-400 border-transparent'}`}
              >
                顯示全部
              </button>
              {examDates.map(date => (
                <button 
                  key={date}
                  onClick={() => setSelectedExamDateFilter(date)}
                  className={`px-5 py-2.5 rounded-xl text-[10px] font-black whitespace-nowrap transition-all uppercase tracking-widest border-2 flex items-center gap-2 ${selectedExamDateFilter === date ? 'bg-brand-teal text-white shadow-lg shadow-brand-teal/30 border-brand-teal scale-[1.02]' : 'bg-white dark:bg-dark-card text-gray-500 border-transparent hover:text-brand-teal'}`}
                >
                  <CalendarCheck className="w-4 h-4" />
                  <span>{date} 考試</span>
                </button>
              ))}
           </div>
        </div>

        <div className="space-y-6">
          {displayApps.map(app => (
            <div key={app.id} className="border-2 border-gray-100 dark:border-dark-border rounded-[2.5rem] p-6 hover:bg-gray-50/50 dark:hover:bg-dark-bg/10 hover:border-brand-blue/30 transition-all shadow-sm">
              <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 mb-6 pb-6 border-b-2 dark:border-dark-border">
                <div className="flex flex-wrap items-center gap-3">
                  <span className={`px-3 py-1 rounded-full text-[9px] font-black uppercase ${app.status === 'Completed' ? 'bg-brand-teal/10 text-brand-teal' : 'bg-brand-yellow/10 text-brand-yellow'}`}>
                    {app.status === 'Completed' ? '登記完成' : '總校登記中'}
                  </span>
                  <span className="text-xs font-black text-gray-400 tracking-widest">#{app.id}</span>
                  <span className="text-sm font-black text-gray-600 dark:text-gray-400">{branches.find(b => b.id === app.fromBranchId)?.name}</span>
                </div>
                <div className="flex items-center space-x-3">
                  {isMaster && (
                    <button onClick={() => handleDeleteApp(app.id)} className="p-2 text-gray-300 hover:text-red-500 transition-colors"><Trash2 className="w-5 h-5" /></button>
                  )}
                  {isMain && app.status !== 'Completed' && (
                    <button onClick={() => handleConfirmApp(app.id)} className="px-6 py-2 bg-brand-blue text-white rounded-xl text-xs font-black shadow-lg hover:bg-brand-teal transition-all active:scale-95">確認登記完成</button>
                  )}
                </div>
              </div>
              
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4">
                {app.items.map((item, idx) => {
                  const isFilteredMatch = selectedExamDateFilter && item.expectedCompletionDate && parseDateString(item.expectedCompletionDate).getTime() <= parseDateString(selectedExamDateFilter).getTime();
                  return (
                    <div key={idx} className={`bg-white dark:bg-dark-card p-5 rounded-3xl border-2 shadow-sm flex flex-col transition-all ${isFilteredMatch ? 'border-brand-teal ring-4 ring-brand-teal/10 scale-[1.02]' : 'dark:border-dark-border hover:shadow-md'}`}>
                      <div className="flex items-center justify-between mb-2">
                         <span className="font-black text-gray-900 dark:text-gray-100 text-base leading-tight">{item.studentName}</span>
                         <span className="text-[9px] text-brand-pink font-black uppercase tracking-tighter shrink-0 ml-2">TQUK</span>
                      </div>
                      <div className="space-y-2 mt-2 pt-2 border-t dark:border-dark-border/50">
                         <div className="flex items-center text-[10px] text-gray-500 font-bold"><UserIcon className="w-3.5 h-3.5 mr-2" /><span className="uppercase">{item.enLastName} {item.enFirstName}</span></div>
                         <div className="flex items-center text-[10px] text-gray-500 font-bold"><Calendar className="w-3.5 h-3.5 mr-2" /><span>DOB: {item.dob}</span></div>
                         <div className="flex items-start text-[10px] text-gray-900 dark:text-gray-100 font-black mt-2"><GraduationCap className="w-4 h-4 mr-2 text-brand-blue shrink-0 mt-0.5" /><span className="leading-snug">{item.courseName}</span></div>
                      </div>

                      {isMain && app.status === 'Pending' && (
                        <div className="mt-4 pt-4 border-t-2 border-dashed dark:border-dark-border space-y-4 animate-in slide-in-from-top-2">
                          <div className="space-y-1">
                             <label className="text-[10px] font-black text-brand-teal uppercase flex items-center mb-1.5 ml-1"><CalendarCheck className="w-3.5 h-3.5 mr-1.5" /> 預計完成日期</label>
                             <div className="flex items-center gap-1.5">
                               <div className="flex-1"><CustomDatePicker value={mainInputs[app.id]?.[idx]?.date || ''} onChange={(val) => setMainInputs(prev => ({...prev, [app.id]: {...(prev[app.id]||{}), [idx]: {...(prev[app.id]?.[idx]||{cn:''}), date: val}}}))} /></div>
                               {examDates.length > 0 && (
                                 <div className="relative group">
                                    <button type="button" className="p-2.5 bg-gray-100 dark:bg-dark-bg text-gray-400 rounded-xl hover:bg-brand-teal hover:text-white transition-all"><Layers className="w-4 h-4" /></button>
                                    <div className="absolute right-0 top-full mt-2 w-40 bg-white dark:bg-dark-card border dark:border-dark-border rounded-2xl shadow-2xl opacity-0 invisible group-hover:opacity-100 group-hover:visible transition-all z-[60] p-2 space-y-1">
                                       <p className="text-[8px] font-black text-gray-400 uppercase text-center mb-1">官方日期</p>
                                       {examDates.map(ed => (
                                         <button key={ed} type="button" onClick={() => setMainInputs(prev => ({...prev, [app.id]: {...(prev[app.id]||{}), [idx]: {...(prev[app.id]?.[idx]||{cn:''}), date: ed}}}))} className="w-full text-left px-3 py-1.5 rounded-lg text-[10px] font-bold hover:bg-brand-teal/10 hover:text-brand-teal transition-all">{ed}</button>
                                       ))}
                                    </div>
                                 </div>
                               )}
                             </div>
                          </div>
                          <div className="space-y-1">
                            <label className="text-[10px] font-black text-brand-blue uppercase flex items-center mb-1.5 ml-1"><FileBadge className="w-3.5 h-3.5 mr-1.5" /> 課程編號</label>
                            <input type="text" placeholder="CN-XXXXX" className="w-full px-4 py-3 bg-gray-50 dark:bg-dark-bg border-2 border-gray-100 dark:border-dark-border rounded-xl text-xs font-bold outline-none focus:border-brand-blue transition-all dark:text-white" value={mainInputs[app.id]?.[idx]?.cn || ''} onChange={(e) => setMainInputs(prev => ({...prev, [app.id]: {...(prev[app.id]||{}), [idx]: {...(prev[app.id]?.[idx]||{date:''}), cn: e.target.value}} }))} />
                          </div>
                        </div>
                      )}

                      {app.status === 'Completed' && (item.expectedCompletionDate || item.courseNumber) && (
                        <div className="mt-4 pt-4 border-t-2 border-dashed dark:border-dark-border space-y-2">
                          {item.expectedCompletionDate && (
                            <div className="flex items-center justify-between">
                              <span className="text-[9px] font-black text-gray-400 uppercase">預計完成</span>
                              <div className="flex flex-col items-end">
                                <span className={`text-[10px] font-black tabular-nums ${isFilteredMatch ? 'text-brand-teal' : 'text-gray-900 dark:text-gray-100'}`}>{item.expectedCompletionDate}</span>
                                {isFilteredMatch && <span className="text-[7px] font-black text-brand-teal uppercase tracking-tighter">符合資格</span>}
                              </div>
                            </div>
                          )}
                          {item.courseNumber && (
                            <div className="flex items-center justify-between">
                              <span className="text-[9px] font-black text-gray-400 uppercase">編號</span>
                              <span className="text-[10px] font-black text-brand-blue tabular-nums leading-none text-right ml-2">{item.courseNumber}</span>
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          ))}
          {displayApps.length === 0 && (
            <div className="py-24 text-center text-gray-300 italic font-black text-sm uppercase tracking-widest border-2 border-dashed border-gray-100 dark:border-dark-border rounded-[2.8rem]">目前暫無相關紀錄</div>
          )}
        </div>
      </div>
    </div>
  );
};

export default TQUKApps;
