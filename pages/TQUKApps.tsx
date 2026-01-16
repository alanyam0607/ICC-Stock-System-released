
import React, { useState, useMemo } from 'react';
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
  CalendarCheck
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

const parseDateString = (str: string) => {
  if (!str) return new Date(0);
  const parts = str.split(' ')[0].split('/');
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
  
  // 新增登記 State
  const [enLastName, setEnLastName] = useState('');
  const [enFirstName, setEnFirstName] = useState('');
  const [cnName, setCnName] = useState('');
  const [dob, setDob] = useState('');
  const [selectedCourse, setSelectedCourse] = useState(TQUK_COURSES[0]);
  const [requestBasket, setRequestBasket] = useState<ApplicationItem[]>([]);

  // Master 處理用的暫存輸入
  const [mainInputs, setMainInputs] = useState<Record<string, Record<number, { date: string, sn: string }>>>({});
  
  const isMain = branch.id === 'main';
  const isMaster = user.role === UserRole.MASTER;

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
    
    // 重置表單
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
      message: `您即將遞交 ${requestBasket.length} 筆學員課程登記資料至總校。請確認中英文姓名與生日正確無誤。`,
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
      certificateNumber: inputs[idx]?.sn || ''
    }));

    showModal({
      title: "確認登記程序完成",
      message: "點擊確認後，將儲存「預計完成日期」與「證書編號」，並將此批次狀態標記為「登記完成」。",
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

  const handleExportCSV = () => {
    if (displayApps.length === 0) return;
    const headers = ["提交日期", "單號", "分校", "中文姓名", "英文姓氏", "英文名字", "生日 (DOB)", "課程名稱", "預計完成日期", "證書編號", "狀態"];
    const rows = displayApps.flatMap(app => {
      const branchName = branches.find(b => b.id === app.fromBranchId)?.name || "未知";
      return app.items.map(item => [
        app.createdAt,
        app.id,
        branchName,
        item.studentName,
        item.enLastName,
        item.enFirstName,
        item.dob,
        item.courseName,
        item.expectedCompletionDate || "",
        item.certificateNumber || "",
        app.status === 'Completed' ? "登記完成" : "總校登記中"
      ].map(val => `"${val}"`).join(","));
    });
    
    const blob = new Blob(["\uFEFF" + [headers.join(","), ...rows].join("\n")], { type: 'text/csv;charset=utf-8;' });
    const link = document.createElement("a");
    link.href = URL.createObjectURL(blob);
    link.download = `ICanCode_TQUK_Reg_${new Date().getTime()}.csv`;
    link.click();
    notify("CSV 匯出成功", "success");
  };

  const filteredApps = useMemo(() => {
    return applications
      .filter(a => {
        if (a.type !== 'TQUK') return false;
        if (isMain && selectedBranchFilter !== 'All') return a.fromBranchId === selectedBranchFilter;
        return isMain || a.fromBranchId === branch.id;
      })
      .sort((a, b) => parseDateString(b.createdAt).getTime() - parseDateString(a.createdAt).getTime());
  }, [applications, isMain, branch.id, selectedBranchFilter]);

  const displayApps = useMemo(() => {
    return filteredApps.filter(app => activeHistoryStatus === 'completed' ? app.status === 'Completed' : app.status !== 'Completed');
  }, [filteredApps, activeHistoryStatus]);

  return (
    <div className="space-y-6 animate-in fade-in duration-700">
      {/* 新增登記區塊 (分校專用) */}
      {!isMain && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-8">
          <div className="lg:col-span-5 bg-white dark:bg-dark-card p-8 rounded-[2.5rem] border-2 dark:border-dark-border shadow-xl space-y-5">
            <div className="flex items-center space-x-4 mb-2">
              <div className="p-3 bg-brand-pink/10 rounded-2xl text-brand-pink shadow-inner">
                <GraduationCap className="w-6 h-6" />
              </div>
              <h2 className="text-lg font-black text-gray-900 dark:text-gray-100">學員課程登記表</h2>
            </div>
            
            <div className="grid grid-cols-2 gap-4">
              <div className="space-y-1.5">
                <label className="text-[10px] font-black uppercase text-gray-400 ml-1">英文姓氏 (Last Name)</label>
                <input type="text" className="w-full px-4 py-3 bg-gray-50 dark:bg-dark-bg border-2 border-gray-100 dark:border-dark-border rounded-xl text-sm font-bold outline-none focus:border-brand-blue transition-colors" placeholder="CHAN" value={enLastName} onChange={(e) => setEnLastName(e.target.value.toUpperCase())} />
              </div>
              <div className="space-y-1.5">
                <label className="text-[10px] font-black uppercase text-gray-400 ml-1">英文名字 (First Name)</label>
                <input type="text" className="w-full px-4 py-3 bg-gray-50 dark:bg-dark-bg border-2 border-gray-100 dark:border-dark-border rounded-xl text-sm font-bold outline-none focus:border-brand-blue transition-colors" placeholder="TAI MAN" value={enFirstName} onChange={(e) => setEnFirstName(e.target.value.toUpperCase())} />
              </div>
            </div>

            <div className="space-y-1.5">
              <label className="text-[10px] font-black uppercase text-gray-400 ml-1">中文全名</label>
              <input type="text" className="w-full px-4 py-3 bg-gray-50 dark:bg-dark-bg border-2 border-gray-100 dark:border-dark-border rounded-xl text-sm font-bold outline-none focus:border-brand-blue transition-colors" placeholder="陳大文" value={cnName} onChange={(e) => setCnName(e.target.value)} />
            </div>

            <CustomDatePicker label="出生日期" value={dob} onChange={setDob} />
            
            <CustomSelect 
              label="選擇 TQUK 課程" 
              options={TQUK_COURSES.map(c => ({ value: c, label: c }))} 
              value={selectedCourse} 
              onChange={setSelectedCourse} 
            />

            <button 
              onClick={addToBasket} 
              className="w-full py-4 bg-brand-pink text-white rounded-2xl font-black text-sm shadow-lg shadow-brand-pink/20 hover:bg-brand-blue hover:shadow-brand-blue/20 active:scale-95 transition-all"
            >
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
                <div key={idx} className="bg-white dark:bg-dark-card p-5 rounded-2xl border-2 border-gray-100 dark:border-dark-border flex items-center justify-between shadow-sm hover:border-brand-blue transition-all group animate-in slide-in-from-right">
                  <div className="flex-1 mr-4">
                    <div className="flex items-center space-x-2">
                      <span className="font-black text-gray-900 dark:text-gray-100">{item.studentName}</span>
                      <span className="text-[10px] text-gray-400 uppercase font-bold">{item.enLastName} {item.enFirstName}</span>
                    </div>
                    <p className="text-[10px] font-black text-brand-pink mt-1 group-hover:text-brand-blue transition-colors">{item.courseName}</p>
                    <p className="text-[9px] text-gray-400 font-bold mt-0.5">DOB: {item.dob}</p>
                  </div>
                  <button onClick={() => removeFromBasket(idx)} className="text-gray-300 hover:text-red-500 transition-colors transform hover:scale-110">
                    <Trash2 className="w-5 h-5" />
                  </button>
                </div>
              ))}
              {requestBasket.length === 0 && (
                <div className="h-full flex flex-col items-center justify-center text-gray-300 dark:text-gray-700 opacity-20">
                  <GraduationCap className="w-16 h-16 mb-2" />
                  <p className="font-black italic text-sm uppercase tracking-widest">請在左側填寫學員登記資料</p>
                </div>
              )}
            </div>
            <button 
              onClick={handleSubmit} 
              disabled={requestBasket.length === 0} 
              className="w-full py-4 bg-gray-900 dark:bg-gray-100 dark:text-gray-900 text-white rounded-2xl font-black text-base shadow-xl disabled:opacity-30 hover:bg-brand-blue dark:hover:bg-brand-blue dark:hover:text-white transition-all flex items-center justify-center space-x-2 active:scale-95 mt-2"
            >
              <Send className="w-5 h-5" />
              <span>提交至總校執行登記</span>
            </button>
          </div>
        </div>
      )}

      {/* 進度追蹤區塊 */}
      <div className="bg-white dark:bg-dark-card p-8 rounded-[3rem] border-2 dark:border-dark-border shadow-2xl">
        <div className="flex flex-col md:flex-row md:items-center justify-between mb-8 gap-6">
          <h2 className="text-lg font-black text-gray-900 dark:text-gray-100 flex items-center space-x-3 tracking-tight">
            <CheckCircle className={`w-6 h-6 text-brand-teal` } />
            <span>課程登記進度追蹤</span>
          </h2>
          <div className="flex flex-wrap items-center gap-4">
             {isMain && (
               <div className="min-w-[200px]">
                 <CustomSelect 
                    placeholder="篩選分校"
                    options={[{ value: 'All', label: '所有分校' }, ...branches.map(b => ({ value: b.id, label: b.name }))]}
                    value={selectedBranchFilter}
                    onChange={setSelectedBranchFilter}
                 />
               </div>
             )}
             <div className="flex bg-gray-100/80 dark:bg-dark-bg/50 p-1 rounded-xl border dark:border-dark-border shadow-inner h-[50px] items-center">
                <button 
                  onClick={() => setActiveHistoryStatus('ongoing')} 
                  className={`px-5 py-2 rounded-lg text-[10px] font-black uppercase tracking-widest transition-all ${activeHistoryStatus === 'ongoing' ? 'bg-white dark:bg-dark-card text-brand-blue shadow-sm ring-1 ring-black/5 dark:ring-white/5' : 'text-gray-400 hover:text-gray-600 dark:hover:text-gray-300'}`}
                >
                  登記中
                </button>
                <button 
                  onClick={() => setActiveHistoryStatus('completed')} 
                  className={`px-5 py-2 rounded-lg text-[10px] font-black uppercase tracking-widest transition-all ${activeHistoryStatus === 'completed' ? 'bg-white dark:bg-dark-card text-brand-teal shadow-sm ring-1 ring-black/5 dark:ring-white/5' : 'text-gray-400 hover:text-gray-600 dark:hover:text-gray-300'}`}
                >
                  登記完成
                </button>
             </div>
             <button onClick={handleExportCSV} className="h-[50px] px-6 bg-gray-900 dark:bg-gray-100 dark:text-gray-900 text-white rounded-xl text-xs font-black hover:bg-brand-teal hover:text-white transition-all flex items-center justify-center shadow-lg active:scale-95 uppercase tracking-widest">
               <Download className="w-4 h-4 mr-2" />
               <span>匯出</span>
             </button>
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
                    <button 
                      onClick={() => handleDeleteApp(app.id)}
                      className="p-2 text-gray-300 hover:text-red-500 transition-colors"
                      title="刪除紀錄"
                    >
                      <Trash2 className="w-5 h-5" />
                    </button>
                  )}
                  {isMain && app.status !== 'Completed' && (
                    <button 
                      onClick={() => handleConfirmApp(app.id)}
                      className="px-6 py-2 bg-brand-blue text-white rounded-xl text-xs font-black shadow-lg hover:bg-brand-teal transition-all active:scale-95"
                    >
                      確認登記完成
                    </button>
                  )}
                </div>
              </div>
              
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4">
                {app.items.map((item, idx) => (
                  <div key={idx} className="bg-white dark:bg-dark-card p-5 rounded-3xl border-2 dark:border-dark-border shadow-sm flex flex-col hover:shadow-md transition-shadow">
                    <div className="flex items-center justify-between mb-2">
                       <span className="font-black text-gray-900 dark:text-gray-100 text-base">{item.studentName}</span>
                       <span className="text-[10px] text-brand-pink font-black uppercase tracking-tighter">TQUK REG</span>
                    </div>
                    <div className="space-y-2 mt-2 pt-2 border-t dark:border-dark-border/50">
                       <div className="flex items-center text-[10px] text-gray-500 font-bold">
                          <UserIcon className="w-3 h-3 mr-2" />
                          <span className="uppercase">{item.enLastName} {item.enFirstName}</span>
                       </div>
                       <div className="flex items-center text-[10px] text-gray-500 font-bold">
                          <Calendar className="w-3 h-3 mr-1.5" />
                          <span>DOB: {item.dob}</span>
                       </div>
                       <div className="flex items-center text-[10px] text-gray-900 dark:text-gray-100 font-black mt-2">
                          <GraduationCap className="w-4 h-4 mr-2 text-brand-blue" />
                          <span className="leading-tight">{item.courseName}</span>
                       </div>
                    </div>

                    {/* Master/Main 處理輸入欄位 */}
                    {isMain && app.status === 'Pending' && (
                      <div className="mt-4 pt-4 border-t-2 border-dashed dark:border-dark-border space-y-4 animate-in slide-in-from-top-2">
                        <CustomDatePicker
                          label="預計完成日期"
                          value={mainInputs[app.id]?.[idx]?.date || ''}
                          onChange={(val) => setMainInputs(prev => ({
                            ...prev,
                            [app.id]: {
                              ...(prev[app.id] || {}),
                              [idx]: { ...(prev[app.id]?.[idx] || {sn: ''}), date: val }
                            }
                          }))}
                        />
                        <div className="space-y-1">
                          <label className="text-[10px] font-black text-brand-blue uppercase flex items-center mb-2 ml-1">
                            <FileBadge className="w-3.5 h-3.5 mr-1.5" /> 證書編號
                          </label>
                          <input
                            type="text"
                            placeholder="SN-XXXXX"
                            className="w-full px-4 py-3 bg-gray-50 dark:bg-dark-bg border-2 border-gray-100 dark:border-dark-border rounded-xl text-xs font-bold outline-none focus:border-brand-blue focus:ring-4 focus:ring-brand-blue/5 transition-all dark:text-white shadow-sm"
                            value={mainInputs[app.id]?.[idx]?.sn || ''}
                            onChange={(e) => setMainInputs(prev => ({
                              ...prev,
                              [app.id]: {
                                ...(prev[app.id] || {}),
                                [idx]: { ...(prev[app.id]?.[idx] || {date: ''}), sn: e.target.value }
                              }
                            }))}
                          />
                        </div>
                      </div>
                    )}

                    {/* 已完成資訊顯示 */}
                    {app.status === 'Completed' && (item.expectedCompletionDate || item.certificateNumber) && (
                      <div className="mt-4 pt-4 border-t-2 border-dashed dark:border-dark-border space-y-2">
                        {item.expectedCompletionDate && (
                          <div className="flex items-center justify-between">
                            <span className="text-[8px] font-black text-gray-400 uppercase">完成日期</span>
                            <span className="text-[10px] font-black text-brand-teal tabular-nums">{item.expectedCompletionDate}</span>
                          </div>
                        )}
                        {item.certificateNumber && (
                          <div className="flex items-center justify-between">
                            <span className="text-[8px] font-black text-gray-400 uppercase">證書編號</span>
                            <span className="text-[10px] font-black text-brand-blue tabular-nums">{item.certificateNumber}</span>
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </div>
          ))}
          {displayApps.length === 0 && (
            <div className="py-24 text-center text-gray-300 italic font-black text-sm uppercase tracking-widest border-2 border-dashed border-gray-100 dark:border-dark-border rounded-[2.8rem]">
              目前暫無 TQUK 課程登記紀錄
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

export default TQUKApps;
