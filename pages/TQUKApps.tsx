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
  AlertCircle,
  ClipboardCheck,
  CheckCircle2,
  Check,
  Pencil
} from 'lucide-react';
import { Branch, User, ApplicationRequest, ApplicationItem, UserRole } from '../types';
import { CustomSelect, CustomDatePicker } from '../components/UI';
import { supabase, handleSupabaseError, toDBApplication, getNowTimestamp } from '../supabase';
import { TQUK_COURSES, BRANCHES } from '../constants';

interface TQUKAppsProps {
  branch: Branch;
  user: User;
  applications: ApplicationRequest[];
  setApplications: React.Dispatch<React.SetStateAction<ApplicationRequest[]>>;
  notify: (msg: string, type?: 'success' | 'error' | 'info') => void;
  showModal: (config: any) => void;
  branches: Branch[];
  preFillData?: { 
    studentName: string; 
    courseName: string;
    enLastName?: string;
    enFirstName?: string;
    dob?: string;
  } | null;
  onClearPreFill?: () => void;
}

const parseDateString = (str: string) => {
  if (!str) return new Date(0);
  // 處理 ISO 格式 (YYYY-MM-DD)
  if (str.includes('-')) {
    const d = new Date(str);
    return isNaN(d.getTime()) ? new Date(0) : d;
  }
  // 處理舊格式 (DD/MM/YYYY)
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

const formatDateDMY = (str: string) => {
  if (!str) return '---';
  const d = parseDateString(str);
  if (d.getTime() === 0) return str.split(' ')[0] || str;
  const day = d.getDate().toString().padStart(2, '0');
  const month = (d.getMonth() + 1).toString().padStart(2, '0');
  const year = d.getFullYear();
  return `${day}/${month}/${year}`;
};

interface RestrictedSlot {
  start: string;
  end: string;
  label: string;
}

interface ExamDate {
  date_str: string;
  start_time?: string;
  end_time?: string;
  restricted_slots?: RestrictedSlot[];
}

const TQUKApps: React.FC<TQUKAppsProps> = ({ 
  branch, user, applications, setApplications, notify, showModal, branches, preFillData, onClearPreFill
}) => {
  const [activeHistoryStatus, setActiveHistoryStatus] = useState<'ongoing' | 'completed' | 'exam_process' | 'examined'>('ongoing');
  const [completedViewMode, setCompletedViewMode] = useState<'batch' | 'list' | 'course' | 'student' | 'branch'>('batch');
  const [selectedBranchFilter, setSelectedBranchFilter] = useState('All');
  const [examDates, setExamDates] = useState<ExamDate[]>([]);
  const [selectedExamDateFilter, setSelectedExamDateFilter] = useState<string | null>(null);
  const [newExamDate, setNewExamDate] = useState('');
  const [newExamStartTime, setNewExamStartTime] = useState('09:00');
  const [newExamEndTime, setNewExamEndTime] = useState('18:00');
  const [searchQuery, setSearchQuery] = useState('');
  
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
  const [selectedStudents, setSelectedStudents] = useState<Record<string, number[]>>({});

  // 處理預填資料 (TQUK 聯動)
  useEffect(() => {
    if (preFillData) {
      // 拆分姓名 (假設傳入的是中文名或全名)
      // 根據需求，AccountApps 傳入的是 studentName 和 courseName
      setCnName(preFillData.studentName);
      
      // 預填英文姓名與生日 (如果有)
      if (preFillData.enLastName) setEnLastName(preFillData.enLastName);
      if (preFillData.enFirstName) setEnFirstName(preFillData.enFirstName);
      if (preFillData.dob) setDob(preFillData.dob);
      
      // 如果有對應的課程，則選取
      if (preFillData.courseName && TQUK_COURSES.includes(preFillData.courseName)) {
        setSelectedCourse(preFillData.courseName);
      }
      
      notify(`已預填學員「${preFillData.studentName}」的資料`, "info");
      
      // 滾動到頂部以方便填寫
      window.scrollTo({ top: 0, behavior: 'smooth' });

      // 清除預填資料，避免重複觸發
      if (onClearPreFill) onClearPreFill();
    }
  }, [preFillData, notify, onClearPreFill]);

  // Master 處理用的暫存輸入
  const [mainInputs, setMainInputs] = useState<Record<string, Record<number, { date: string, cn: string }>>>({});
  
  const isMain = branch.id === 'main';
  const isMaster = user.role === UserRole.MASTER;
  const isHeadOffice = isMain || isMaster;

  // 初始化獲取考試日期
  useEffect(() => {
    const fetchExamDates = async () => {
      setIsSyncingExamDates(true);
      try {
        const { data, error } = await supabase.from('tquk_exam_dates').select('*').order('date_str', { ascending: false });
        if (!error && data) {
          setExamDates(data);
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
    if (examDates.some(d => d.date_str === newExamDate)) {
      notify("該日期已存在於列表中", "error");
      return;
    }
    
    setIsSyncingExamDates(true);
    const newDateObj = { 
      date_str: newExamDate, 
      start_time: newExamStartTime, 
      end_time: newExamEndTime 
    };
    const { error } = await supabase.from('tquk_exam_dates').insert([newDateObj]);
    if (!handleSupabaseError(error, notify)) {
      setExamDates(prev => [newDateObj, ...prev].sort((a, b) => parseDateString(b.date_str).getTime() - parseDateString(a.date_str).getTime()));
      notify("已成功設立新的考試日期與時間範圍", "success");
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
          setExamDates(prev => prev.filter(d => d.date_str !== dateStr));
          if (selectedExamDateFilter === dateStr) setSelectedExamDateFilter(null);
          notify("日期已移除", "info");
        }
      }
    });
  };

  const handleManageSlots = (dateStr: string) => {
    const examDate = examDates.find(d => d.date_str === dateStr);
    if (!examDate) return;

    const slots = examDate.restricted_slots || [];

    showModal({
      title: `管理禁選時段 - ${dateStr}`,
      message: "您可以設置午餐時間或預留時段，分校將無法在這些時段內報名。",
      fields: [
        { id: 'label', label: '時段名稱', type: 'text', placeholder: '例如: 午餐時間' },
        { id: 'start', label: '開始時間', type: 'time' },
        { id: 'end', label: '結束時間', type: 'time' }
      ],
      confirmLabel: "新增時段",
      onConfirm: async (vals: any) => {
        const { label, start, end } = vals;
        if (!label || !start || !end) return notify("請填寫完整時段資訊", "error");
        
        const newSlot = { label, start, end };
        const updatedSlots = [...slots, newSlot];

        const { error } = await supabase.from('tquk_exam_dates').update({ 
          restricted_slots: updatedSlots 
        }).eq('date_str', dateStr);

        if (!handleSupabaseError(error, notify)) {
          setExamDates(prev => prev.map(d => d.date_str === dateStr ? { ...d, restricted_slots: updatedSlots } : d));
          notify("已新增禁選時段", "success");
        }
      },
      // Custom content to show existing slots
      customContent: (
        <div className="mt-4 space-y-2">
          <h4 className="text-[10px] font-black uppercase text-gray-400">現有禁選時段</h4>
          {slots.length === 0 ? (
            <p className="text-[10px] italic text-gray-400">目前無禁選時段</p>
          ) : (
            <div className="flex flex-wrap gap-2">
              {slots.map((s, i) => (
                <div key={i} className="flex items-center gap-2 px-3 py-1.5 bg-red-50 border border-red-100 rounded-xl text-[10px] font-black text-red-500">
                  <span>{s.label}: {s.start} - {s.end}</span>
                  <button 
                    onClick={async () => {
                      const filtered = slots.filter((_, idx) => idx !== i);
                      const { error } = await supabase.from('tquk_exam_dates').update({ 
                        restricted_slots: filtered 
                      }).eq('date_str', dateStr);
                      if (!handleSupabaseError(error, notify)) {
                        setExamDates(prev => prev.map(d => d.date_str === dateStr ? { ...d, restricted_slots: filtered } : d));
                        notify("已移除時段", "info");
                        // We might need to refresh the modal or close it. 
                        // For simplicity, let's assume the user can reopen it if needed or the modal supports dynamic content.
                      }
                    }}
                    className="hover:text-red-700"
                  >
                    <X className="w-3 h-3" />
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      )
    });
  };

  const addToBasket = () => {
    if (!enLastName.trim() || !enFirstName.trim()) {
      notify("請填寫學員英文姓名", "error");
      return;
    }

    const finalCnName = (!cnName.trim() || cnName.toLowerCase() === 'null') ? '未知' : cnName.trim();
    const finalDob = (!dob || dob.toLowerCase() === 'null') ? '未知' : dob;

    const newItem: ApplicationItem = {
      itemId: 'TQUK-REG',
      requestedQty: 1,
      confirmedQty: 0,
      studentName: finalCnName,
      enLastName: enLastName.trim(),
      enFirstName: enFirstName.trim(),
      dob: finalDob,
      courseName: selectedCourse
    };

    setRequestBasket(prev => [...prev, newItem]);
    notify(`已加入 ${finalCnName} 的登記清單`, "info");
    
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
        const createdAt = getNowTimestamp();
        const newApp: ApplicationRequest = {
          id: `TQUK-${Date.now().toString().slice(-6)}`,
          fromBranchId: branch.id,
          toBranchId: 'main',
          status: 'Pending',
          type: 'TQUK',
          items: requestBasket,
          createdAt
        };

        const { error } = await supabase.from('applications').insert([toDBApplication(newApp)]);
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
        const { error } = await supabase.from('applications').update(toDBApplication({ 
          status: 'Completed',
          items: updatedItems 
        })).eq('id', appId);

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

  const handleApplyForExam = (appId: string) => {
    const app = applications.find(a => a.id === appId);
    if (!app) return;

    const selectedIndices = selectedStudents[appId] || [];
    if (selectedIndices.length === 0) {
      notify("請先挑選要報名的學生", "error");
      return;
    }

    if (examDates.length === 0) {
      notify("目前尚未設立任何官方考試日期，請聯絡總校。", "error");
      return;
    }

    showModal({
      title: "報名考試",
      message: `您已挑選 ${selectedIndices.length} 位學員進行報名。請選擇官方考試日期與具體時間：`,
      fields: [
        { 
          id: 'examDate', 
          label: '官方考試日期', 
          type: 'select', 
          placeholder: '選擇官方日期...',
          required: false,
          options: examDates.map(d => ({ 
            value: d.date_str, 
            label: `${d.date_str} (${d.start_time || '09:00'} - ${d.end_time || '18:00'})${d.restricted_slots?.length ? ' [含禁選時段]' : ''}` 
          }))
        },
        {
          id: 'examTime',
          label: '具體考試時間',
          type: 'time',
          placeholder: '例如: 14:30',
          required: false,
        }
      ],
      customContent: (vals: Record<string, string>) => {
        const selectedDate = vals.examDate;
        const dateObj = examDates.find(d => d.date_str === selectedDate);
        if (!dateObj || !dateObj.restricted_slots?.length) return null;

        return (
          <div className="mt-4 p-4 bg-amber-50/50 dark:bg-amber-900/10 border border-amber-100 dark:border-amber-900/20 rounded-3xl text-left animate-in fade-in slide-in-from-top-2">
            <h4 className="text-[11px] font-black uppercase text-amber-600 dark:text-amber-500 mb-3 flex items-center gap-2">
              <Clock className="w-3.5 h-3.5" />
              該日官方禁選時段 (請避開)
            </h4>
            <div className="flex flex-wrap gap-2">
              {dateObj.restricted_slots.map((s, i) => (
                <div key={i} className="px-3 py-1.5 bg-white dark:bg-dark-card/50 border border-amber-100 dark:border-amber-900/20 rounded-xl text-[10px] font-bold text-amber-800 dark:text-amber-300 flex items-center gap-2 shadow-sm">
                  <X className="w-3 h-3 text-amber-500" />
                  <span className="font-black">{s.label}:</span>
                  <span>{s.start} - {s.end}</span>
                </div>
              ))}
            </div>
          </div>
        );
      },
      confirmLabel: "提交報名",
      onConfirm: async (vals: any) => {
        const { examDate, examTime } = vals;
        if (!examDate || !examDate.trim()) {
          notify("請選擇官方考試日期", "error");
          return false;
        }
        if (!examTime || !examTime.trim()) {
          notify("請輸入具體考試時間", "error");
          return false;
        }

        const selectedExamDateObj = examDates.find(d => d.date_str === examDate);
        if (selectedExamDateObj && examTime) {
          const [h, m] = examTime.split(':').map(Number);
          const pickTime = h * 60 + m;

          // 檢查官方開放範圍
          const [sh, sm] = (selectedExamDateObj.start_time || '09:00').split(':').map(Number);
          const [eh, em] = (selectedExamDateObj.end_time || '18:00').split(':').map(Number);
          const startTime = sh * 60 + sm;
          const endTime = eh * 60 + em;

          if (pickTime < startTime || pickTime > endTime) {
            notify(`選擇的時間 ${examTime} 不在官方範圍 (${selectedExamDateObj.start_time} - ${selectedExamDateObj.end_time}) 內`, "error");
            return false;
          }

          // 檢查禁選時段
          const restrictedSlots = selectedExamDateObj.restricted_slots || [];
          for (const slot of restrictedSlots) {
            const [ssh, ssm] = slot.start.split(':').map(Number);
            const [seh, sem] = slot.end.split(':').map(Number);
            const slotStart = ssh * 60 + ssm;
            const slotEnd = seh * 60 + sem;

            if (pickTime >= slotStart && pickTime <= slotEnd) {
              notify(`選擇的時間 ${examTime} 正值禁選時段「${slot.label}」(${slot.start} - ${slot.end})，請選擇其他時間。`, "error");
              return false;
            }
          }
        }

        const examDateObj = parseDateString(examDate);
        
        // 驗證預計完成日期
        const invalidStudents: string[] = [];
        const selectedItems = app.items.filter((item, idx) => {
          if (selectedIndices.includes(idx)) {
            const completionDateObj = parseDateString(item.expectedCompletionDate || "");
            // 檢查預計完成日期是否在考試日期之前
            if (completionDateObj.getTime() > examDateObj.getTime()) {
              invalidStudents.push(item.studentName || "未知學員");
            }
            return true;
          }
          return false;
        }).map(item => ({
          ...item,
          examDate: examDate,
          examTime: examTime
        }));

        if (invalidStudents.length > 0) {
          notify(`報名失敗：學員「${invalidStudents.join(', ')}」的預計完成日期晚於所選考試日期。`, "error");
          return;
        }
        
        const remainingItems = app.items.filter((_, idx) => !selectedIndices.includes(idx));

        if (remainingItems.length === 0) {
          // 整批報名
          const { error } = await supabase.from('applications').update(toDBApplication({ 
            status: 'Partially Confirmed',
            items: selectedItems 
          })).eq('id', appId);

          if (!handleSupabaseError(error, notify)) {
            setApplications(prev => prev.map(a => a.id === appId ? { ...a, status: 'Partially Confirmed', items: selectedItems } : a));
            notify("已提交報名申請，等待總校確認訂單。", "success");
            setActiveHistoryStatus('exam_process');
            setSelectedStudents(prev => { const next = {...prev}; delete next[appId]; return next; });
          }
        } else {
          // 部分報名：拆分單號
          const newAppId = `TQUK-EX-${Date.now().toString().slice(-6)}`;
          const newApp: ApplicationRequest = {
            ...app,
            id: newAppId,
            status: 'Partially Confirmed',
            items: selectedItems,
            createdAt: getNowTimestamp()
          };

          // 1. 更新原單號（移除已報名學生）
          const { error: updateError } = await supabase.from('applications').update(toDBApplication({ 
            items: remainingItems 
          })).eq('id', appId);

          if (handleSupabaseError(updateError, notify)) return;

          // 2. 插入新單號
          const { error: insertError } = await supabase.from('applications').insert([toDBApplication(newApp)]);

          if (!handleSupabaseError(insertError, notify)) {
            setApplications(prev => {
              const next = prev.map(a => a.id === appId ? { ...a, items: remainingItems } : a);
              return [newApp, ...next];
            });
            notify(`已為選中學生建立新報名單 #${newAppId}，等待總校確認訂單。`, "success");
            setActiveHistoryStatus('exam_process');
            setSelectedStudents(prev => { const next = {...prev}; delete next[appId]; return next; });
          }
        }
      }
    });
  };

  const handleEditItem = (appId: string, itemIdx: number) => {
    const app = applications.find(a => a.id === appId);
    if (!app) return;
    const item = app.items[itemIdx];
    if (!item) return;

    showModal({
      title: "修改學員資料",
      message: `正在修改單號 #${appId} 中的學員資料`,
      fields: [
        { id: 'studentName', label: '學生姓名', type: 'text', defaultValue: item.studentName, required: true },
        { id: 'enLastName', label: '英文姓 (Last Name)', type: 'text', defaultValue: item.enLastName, required: true },
        { id: 'enFirstName', label: '英文名 (First Name)', type: 'text', defaultValue: item.enFirstName, required: true },
        { id: 'dob', label: '出生日期', type: 'date', defaultValue: item.dob, required: true },
        { id: 'courseName', label: '課程名稱', type: 'select', defaultValue: item.courseName, options: TQUK_COURSES.map(c => ({ value: c, label: c })), required: true },
        { id: 'expectedCompletionDate', label: '預計完成日期', type: 'date', defaultValue: item.expectedCompletionDate },
        { id: 'courseNumber', label: '課程編號', type: 'text', defaultValue: item.courseNumber },
        { 
          id: 'examDate', 
          label: '官方考試日期', 
          type: 'select', 
          defaultValue: item.examDate,
          options: examDates.map(d => ({ 
            value: d.date_str, 
            label: `${d.date_str} (${d.start_time || '09:00'} - ${d.end_time || '18:00'})` 
          }))
        },
        { id: 'examTime', label: '具體考試時間', type: 'time', defaultValue: item.examTime },
      ],
      customContent: (vals: Record<string, string>) => {
        const selectedDate = vals.examDate;
        const dateObj = examDates.find(d => d.date_str === selectedDate);
        if (!dateObj || !dateObj.restricted_slots?.length) return null;

        return (
          <div className="mt-4 p-4 bg-amber-50/50 dark:bg-amber-900/10 border border-amber-100 dark:border-amber-900/20 rounded-3xl text-left animate-in fade-in slide-in-from-top-2">
            <h4 className="text-[11px] font-black uppercase text-amber-600 dark:text-amber-500 mb-3 flex items-center gap-2">
              <Clock className="w-3.5 h-3.5" />
              該日官方禁選時段 (請避開)
            </h4>
            <div className="flex flex-wrap gap-2">
              {dateObj.restricted_slots.map((s, i) => (
                <div key={i} className="px-3 py-1.5 bg-white dark:bg-dark-card/50 border border-amber-100 dark:border-amber-900/20 rounded-xl text-[10px] font-bold text-amber-800 dark:text-amber-300 flex items-center gap-2 shadow-sm">
                  <X className="w-3 h-3 text-amber-500" />
                  <span className="font-black">{s.label}:</span>
                  <span>{s.start} - {s.end}</span>
                </div>
              ))}
            </div>
          </div>
        );
      },
      confirmLabel: "儲存修改",
      onConfirm: async (vals: any) => {
        const { examDate, examTime } = vals;
        
        // 驗證時間範圍與禁選時段 (與 handleApplyForExam 邏輯一致)
        if (examDate && examTime) {
          const selectedExamDateObj = examDates.find(d => d.date_str === examDate);
          if (selectedExamDateObj) {
            const [h, m] = examTime.split(':').map(Number);
            const pickTime = h * 60 + m;

            const [sh, sm] = (selectedExamDateObj.start_time || '09:00').split(':').map(Number);
            const [eh, em] = (selectedExamDateObj.end_time || '18:00').split(':').map(Number);
            const startTime = sh * 60 + sm;
            const endTime = eh * 60 + em;

            if (pickTime < startTime || pickTime > endTime) {
              return notify(`選擇的時間 ${examTime} 不在官方範圍 (${selectedExamDateObj.start_time} - ${selectedExamDateObj.end_time}) 內`, "error");
            }

            const restrictedSlots = selectedExamDateObj.restricted_slots || [];
            for (const slot of restrictedSlots) {
              const [ssh, ssm] = slot.start.split(':').map(Number);
              const [seh, sem] = slot.end.split(':').map(Number);
              const slotStart = ssh * 60 + ssm;
              const slotEnd = seh * 60 + sem;

              if (pickTime >= slotStart && pickTime <= slotEnd) {
                return notify(`選擇的時間 ${examTime} 正值禁選時段「${slot.label}」(${slot.start} - ${slot.end})，請選擇其他時間。`, "error");
              }
            }
          }
        }

        const updatedItems = [...app.items];
        updatedItems[itemIdx] = {
          ...item,
          studentName: vals.studentName,
          enLastName: vals.enLastName,
          enFirstName: vals.enFirstName,
          dob: vals.dob,
          courseName: vals.courseName,
          expectedCompletionDate: vals.expectedCompletionDate,
          courseNumber: vals.courseNumber,
          examDate: vals.examDate,
          examTime: vals.examTime,
        };

        const { error } = await supabase
          .from('applications')
          .update({ items: updatedItems })
          .eq('id', appId);

        if (error) {
          handleSupabaseError(error, notify);
        } else {
          setApplications(prev => prev.map(a => a.id === appId ? { ...a, items: updatedItems } : a));
          notify("資料已更新", "success");
        }
      }
    });
  };

  const handleConfirmExamOrder = (appId: string) => {
    showModal({
      title: "總校確認考試訂單",
      message: "請輸入考試單號並確認訂單：",
      fields: [
        { id: 'orderId', label: '考試單號', type: 'text', placeholder: '輸入單號...' }
      ],
      confirmLabel: "確認訂單",
      onConfirm: async (vals: any) => {
        const { orderId } = vals;
        if (!orderId) return notify("請輸入單號", "error");

        const { error } = await supabase.from('applications').update(toDBApplication({ 
          status: 'Pending Payment',
          referenceId: orderId
        })).eq('id', appId);

        if (!handleSupabaseError(error, notify)) {
          setApplications(prev => prev.map(a => a.id === appId ? { ...a, status: 'Pending Payment', referenceId: orderId } : a));
          notify(`訂單已確認，狀態轉為「待付款」。`, "success");
        }
      }
    });
  };

  const handleConfirmExamPayment = (appId: string) => {
    showModal({
      title: "總校確認付款",
      message: "請確認是否已收到該批次的考試費用？確認後狀態將轉為「待考試」。",
      confirmLabel: "確認已付款",
      onConfirm: async () => {
        const { error } = await supabase.from('applications').update(toDBApplication({ 
          status: 'Confirmed'
        })).eq('id', appId);

        if (!handleSupabaseError(error, notify)) {
          setApplications(prev => prev.map(a => a.id === appId ? { ...a, status: 'Confirmed' } : a));
          notify(`付款已確認，狀態轉為「待考試」。`, "success");
        }
      }
    });
  };

  const handleMarkAsExamined = (appId: string) => {
    const app = applications.find(a => a.id === appId);
    if (!app || !isHeadOffice) return;

    showModal({
      title: "記錄考試完成",
      message: `請選擇單號 #${appId} 此批次學員參加官方考試的日期：`,
      fields: [
        { id: 'examDate', label: '實際考試日期', type: 'date', placeholder: '選擇日期...' }
      ],
      confirmLabel: "確認已考試",
      onConfirm: async (vals: any) => {
        const { examDate } = vals;
        if (!examDate) return notify("請選擇日期", "error");

        const updatedItems = app.items.map(item => ({
          ...item,
          examDate: examDate
        }));

        const { error = null } = await supabase.from('applications').update(toDBApplication({ 
          status: 'Shipped',
          items: updatedItems 
        })).eq('id', appId);

        if (!handleSupabaseError(error, notify)) {
          setApplications(prev => prev.map(a => a.id === appId ? { ...a, status: 'Shipped', items: updatedItems } : a));
          notify(`批次 #${appId} 已移動至「已考試」分類`, "success");
          setActiveHistoryStatus('examined');
        }
      }
    });
  };

  const handleDeleteApp = (appId: string) => {
    const app = applications.find(a => a.id === appId);
    if (!app) return;

    // 更新權限：Master 或 該分校自己且狀態為 Pending
    const canDelete = isMaster || (!isHeadOffice && app.fromBranchId === branch.id && app.status === 'Pending');
    if (!canDelete) return;

    showModal({
      title: "刪除登記紀錄",
      message: isMaster ? `您確定要永久刪除 TQUK 登記單 #${appId} 嗎？此操作不可撤銷。` : `您確定要撤回並刪除此筆待處理的 TQUK 登記申請嗎（單號 #${appId}）？`,
      confirmLabel: "確認刪除",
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
      const validationErrors: string[] = [];
      const timestamp = getNowTimestamp();
      const branchMap = new Map(BRANCHES.map(b => [b.name.toLowerCase(), b.id]));
      const validBranchIds = new Set(BRANCHES.map(b => b.id));

      rows.forEach((row, index) => {
        const lineNum = index + 2;
        const cols = row.split(',').map(c => c.trim().replace(/^"|"$/g, ''));
        
        if (cols.length < 6) {
          validationErrors.push(`第 ${lineNum} 行：欄位不足（至少需要 6 欄）`);
          return;
        }

        let [bId, cnName, enLast, enFirst, dob, course, expDate, cNo] = cols;
        
        // 驗證分校
        let finalBranchId = bId;
        if (bId && !validBranchIds.has(bId)) {
          const mappedId = branchMap.get(bId.toLowerCase());
          if (mappedId) {
            finalBranchId = mappedId;
          } else {
            validationErrors.push(`第 ${lineNum} 行：找不到分校「${bId}」`);
            return;
          }
        } else if (!bId) {
          finalBranchId = 'main'; // 預設總校
        }

        // 驗證必要欄位
        if (!enLast || !enFirst) {
          validationErrors.push(`第 ${lineNum} 行：缺少英文姓名`);
          return;
        }
        if (!course) {
          validationErrors.push(`第 ${lineNum} 行：缺少課程名稱`);
          return;
        }

        const finalCnName = (!cnName || cnName.toLowerCase() === 'null') ? '未知' : cnName;
        const finalDob = (!dob || dob.toLowerCase() === 'null') ? '未知' : dob;

        const newItem: ApplicationItem = {
          itemId: 'TQUK-REG', requestedQty: 1, confirmedQty: 1, studentName: finalCnName,
          enLastName: enLast, enFirstName: enFirst, dob: finalDob, courseName: course,
          expectedCompletionDate: expDate || '', courseNumber: cNo || ''
        };
        const newApp: ApplicationRequest = {
          id: `TQUK-IMP-${Date.now().toString().slice(-4)}-${index}`, fromBranchId: finalBranchId,
          toBranchId: 'main', status: 'Completed', type: 'TQUK', items: [newItem], createdAt: timestamp
        };
        importedApps.push(newApp);
      });

      if (validationErrors.length > 0) {
        setIsImporting(false);
        showModal({
          title: "匯入失敗：資料格式錯誤",
          message: (
            <div className="space-y-3">
              <p className="text-red-500 font-bold">偵測到以下錯誤，請修正後再重新匯入：</p>
              <div className="max-h-[300px] overflow-y-auto bg-red-50 dark:bg-red-900/10 p-4 rounded-xl border border-red-100 dark:border-red-900/30">
                <ul className="list-disc list-inside space-y-1 text-xs font-bold text-red-700 dark:text-red-400">
                  {validationErrors.slice(0, 50).map((err, i) => <li key={i}>{err}</li>)}
                  {validationErrors.length > 50 && <li>...以及其他 {validationErrors.length - 50} 個錯誤</li>}
                </ul>
              </div>
            </div>
          ),
          confirmLabel: "返回修正",
          onConfirm: () => {}
        });
        return;
      }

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
          const { error } = await supabase.from('applications').insert(importedApps.map(toDBApplication));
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
    const headers = ["提交日期", "單號", "分校", "中文姓名", "英文姓氏", "英文名字", "生日", "課程名稱", "預計完成日期", "課程編號", "考試日期", "狀態"];
    const rows = displayApps.flatMap(app => {
      const branchName = branches.find(b => b.id === app.fromBranchId)?.name || "未知";
      let statusLabel = "總校登記中";
      if (app.status === 'Completed') statusLabel = "登記完成";
      if (app.status === 'Shipped') statusLabel = "已考試";

      return app.items.map(item => [
        formatDateDMY(app.createdAt), app.id, branchName, item.studentName, item.enLastName, item.enFirstName,
        item.dob, item.courseName, item.expectedCompletionDate || "", item.courseNumber || "",
        item.examDate || "", statusLabel
      ].map(val => `"${val}"`).join(","));
    });
    const blob = new Blob(["\uFEFF" + [headers.join(","), ...rows].join("\n")], { type: 'text/csv;charset=utf-8;' });
    const link = document.createElement("a");
    link.href = URL.createObjectURL(blob);
    link.download = `ICanCode_TQUK_${new Date().getTime()}.csv`;
    link.click();
    notify("CSV 匯出成功", "success");
  };

  const filteredApps = useMemo(() => {
    const base = applications.filter(a => {
      if (a.type !== 'TQUK') return false;
      const branchMatch = isHeadOffice ? (selectedBranchFilter === 'All' || a.fromBranchId === selectedBranchFilter) : (a.fromBranchId === branch.id);
      if (!branchMatch) return false;

      if (searchQuery.trim()) {
        const query = searchQuery.toLowerCase();
        const idMatch = a.id.toLowerCase().includes(query);
        const itemMatch = a.items.some(item => 
          (item.studentName || '').toLowerCase().includes(query) ||
          (item.enLastName || '').toLowerCase().includes(query) ||
          (item.enFirstName || '').toLowerCase().includes(query) ||
          (item.courseName || '').toLowerCase().includes(query) ||
          (item.courseNumber || '').toLowerCase().includes(query) ||
          (item.examTime || '').toLowerCase().includes(query)
        );
        if (!idMatch && !itemMatch) return false;
      }

      return true;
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
  }, [applications, isHeadOffice, branch.id, selectedBranchFilter, selectedExamDateFilter, searchQuery]);

  const displayApps = useMemo(() => {
    return filteredApps.filter(app => {
      if (activeHistoryStatus === 'ongoing') return app.status === 'Pending';
      if (activeHistoryStatus === 'completed') return app.status === 'Completed';
      if (activeHistoryStatus === 'exam_process') return ['Partially Confirmed', 'Pending Payment', 'Confirmed'].includes(app.status);
      if (activeHistoryStatus === 'examined') return app.status === 'Shipped';
      return false;
    });
  }, [filteredApps, activeHistoryStatus]);

  return (
    <div className="space-y-6 animate-in fade-in duration-700">
      {/* Master 工具列 */}
      {isMaster && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 animate-in slide-in-from-top-4 duration-500">
          <div className="lg:col-span-6 bg-white dark:bg-dark-card p-6 md:p-8 rounded-[2.5rem] border-2 border-brand-teal/20 shadow-xl flex flex-col space-y-6">
             <div className="flex flex-col space-y-4">
                <div className="flex items-center space-x-3 shrink-0">
                   <div className="p-2.5 bg-brand-teal/10 rounded-xl text-brand-teal shadow-inner"><CalendarDays className="w-5 h-5" /></div>
                   <h3 className="text-sm font-black text-gray-900 dark:text-gray-100 uppercase tracking-widest leading-none">官方考試日期與時間範圍</h3>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div className="space-y-1">
                    <label className="text-[10px] font-black uppercase text-gray-400 ml-1">日期</label>
                    <CustomDatePicker value={newExamDate} onChange={setNewExamDate} />
                  </div>
                  <div className="space-y-1">
                    <label className="text-[10px] font-black uppercase text-gray-400 ml-1">開始時間</label>
                    <input type="time" value={newExamStartTime} onChange={(e) => setNewExamStartTime(e.target.value)} className="w-full px-4 py-2.5 bg-gray-50 dark:bg-dark-bg border-2 border-gray-100 dark:border-dark-border rounded-xl text-sm font-bold outline-none focus:border-brand-teal" />
                  </div>
                  <div className="space-y-1">
                    <label className="text-[10px] font-black uppercase text-gray-400 ml-1">結束時間</label>
                    <div className="flex gap-2">
                      <input type="time" value={newExamEndTime} onChange={(e) => setNewExamEndTime(e.target.value)} className="w-full px-4 py-2.5 bg-gray-50 dark:bg-dark-bg border-2 border-gray-100 dark:border-dark-border rounded-xl text-sm font-bold outline-none focus:border-brand-teal" />
                      <button onClick={handleAddExamDate} disabled={isSyncingExamDates || !newExamDate} className="p-2.5 bg-brand-teal text-white rounded-xl shadow-lg hover:scale-105 active:scale-95 transition-all disabled:opacity-30 shrink-0"><Plus className="w-5 h-5" /></button>
                    </div>
                  </div>
                </div>
             </div>
             <div className="flex flex-wrap gap-2 max-h-[120px] overflow-y-auto custom-scrollbar p-1">
                {examDates.length === 0 ? <span className="text-[10px] text-gray-400 font-bold italic py-2">目前尚未設立任何考試日期</span> : examDates.map(d => (
                  <div key={d.date_str} className="flex items-center space-x-1.5 px-3 py-1.5 bg-brand-teal/5 border border-brand-teal/20 rounded-xl text-[10px] font-black text-brand-teal animate-in zoom-in group">
                    <span>{d.date_str} ({d.start_time} - {d.end_time})</span>
                    <div className="flex items-center gap-1 opacity-0 group-hover:opacity-100 transition-opacity">
                      <button onClick={() => handleManageSlots(d.date_str)} className="hover:text-brand-blue" title="管理禁選時段"><Clock className="w-3 h-3" /></button>
                      <button onClick={() => handleDeleteExamDate(d.date_str)} className="hover:text-red-500" title="刪除日期"><X className="w-3 h-3" /></button>
                    </div>
                  </div>
                ))}
             </div>
          </div>
          <div className="lg:col-span-6 bg-white dark:bg-dark-card p-6 md:p-8 rounded-[2.5rem] border-2 border-brand-blue/20 shadow-xl flex flex-col md:flex-row md:items-center justify-between gap-6">
             <div className="flex items-center space-x-4">
               <div className="p-3 bg-brand-blue/10 rounded-2xl text-brand-blue shadow-inner shrink-0"><Database className="w-6 h-6" /></div>
               <div><h3 className="text-sm font-black text-gray-900 dark:text-gray-100 uppercase tracking-widest leading-none mb-2">批量數據管理</h3><p className="text-[10px] font-black text-gray-400 uppercase tracking-[0.15em]">匯入歷史紀錄或下載範本</p></div>
             </div>
             <div className="flex items-center space-x-2">
                <button onClick={downloadTemplate} className="px-5 py-3 bg-gray-50 dark:bg-dark-bg border dark:border-dark-border text-gray-600 dark:text-gray-400 rounded-xl text-[10px] font-black uppercase hover:border-brand-blue hover:text-brand-blue transition-all flex items-center gap-2"><FileDown className="w-4 h-4" /><span>下載範本</span></button>
                <button onClick={() => fileInputRef.current?.click()} disabled={isImporting} className="px-6 py-3 bg-brand-blue text-white rounded-xl text-[10px] font-black uppercase shadow-lg shadow-brand-blue/20 hover:brightness-110 transition-all flex items-center gap-2">{isImporting ? <RefreshCw className="w-4 h-4 animate-spin" /> : <Upload className="w-4 h-4" />}<span>{isImporting ? '正在匯入' : '批量匯入 CSV'}</span></button>
                <input type="file" ref={fileInputRef} className="hidden" accept=".csv" onChange={handleImportCSV} />
             </div>
          </div>
        </div>
      )}

      {/* 新增登記區塊 */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-8">
          <div className={`lg:col-span-5 bg-white dark:bg-dark-card p-8 rounded-[2.5rem] border-2 shadow-xl space-y-5 transition-all dark:border-dark-border`}>
            <div className="flex items-center space-x-4 mb-2"><div className={`p-3 rounded-2xl bg-brand-pink/10 text-brand-pink`}><GraduationCap className="w-6 h-6" /></div><h2 className="text-lg font-black text-gray-900 dark:text-gray-100 leading-none">學員課程登記表</h2></div>
            <div className="grid grid-cols-2 gap-4">
              <div className="space-y-1.5"><label className="text-[10px] font-black uppercase text-gray-400 ml-1">英文姓氏</label><input type="text" className="w-full px-4 py-3 bg-gray-50 dark:bg-dark-bg border-2 border-gray-100 dark:border-dark-border rounded-xl text-sm font-bold outline-none focus:border-brand-blue" placeholder="CHAN" value={enLastName} onChange={(e) => setEnLastName(e.target.value.toUpperCase())} /></div>
              <div className="space-y-1.5"><label className="text-[10px] font-black uppercase text-gray-400 ml-1">英文名字</label><input type="text" className="w-full px-4 py-3 bg-gray-50 dark:bg-dark-bg border-2 border-gray-100 dark:border-dark-border rounded-xl text-sm font-bold outline-none focus:border-brand-blue" placeholder="TAI MAN" value={enFirstName} onChange={(e) => setEnFirstName(e.target.value.toUpperCase())} /></div>
            </div>
            <div className="space-y-1.5"><label className="text-[10px] font-black uppercase text-gray-400 ml-1">中文姓名</label><input type="text" className="w-full px-4 py-3 bg-gray-50 dark:bg-dark-bg border-2 border-gray-100 dark:border-dark-border rounded-xl text-sm font-bold outline-none focus:border-brand-blue" placeholder="陳大文" value={cnName} onChange={(e) => setCnName(e.target.value)} /></div>
            <CustomDatePicker label="出生日期" value={dob} onChange={setDob} /><CustomSelect label="選擇課程" options={TQUK_COURSES.map(c => ({ value: c, label: c }))} value={selectedCourse} onChange={setSelectedCourse} />
            <div className="flex flex-col gap-2">
              <button onClick={addToBasket} className={`w-full py-4 text-white rounded-2xl font-black text-sm shadow-lg active:scale-95 transition-all bg-brand-pink shadow-brand-pink/20 hover:bg-brand-blue`}>
                加入登記清單
              </button>
            </div>
          </div>
          <div className="lg:col-span-7 bg-gray-50/50 dark:bg-dark-bg/20 p-8 rounded-[3rem] border-2 border-dashed border-gray-200 dark:border-dark-border flex flex-col min-h-[400px] shadow-inner">
            <h3 className="text-xs font-black text-gray-900 dark:text-gray-100 mb-6 flex items-center space-x-2.5 uppercase tracking-widest"><Layers className="w-4 h-4 text-brand-pink" /><span>待提交列表 ({requestBasket.length})</span></h3>
            <div className="flex-1 space-y-3 mb-10 overflow-y-auto max-h-[400px] custom-scrollbar">
              {requestBasket.map((item, idx) => (
                <div key={idx} className={`bg-white dark:bg-dark-card p-5 rounded-2xl border-2 flex items-center justify-between shadow-sm group transition-all animate-in slide-in-from-right border-gray-100 dark:border-dark-border`}>
                  <div className="flex-1 mr-4">
                    <div className="flex items-center space-x-2"><span className="font-black text-gray-900 dark:text-gray-100">{item.studentName}</span><span className="text-[10px] text-gray-400 uppercase font-bold">{item.enLastName} {item.enFirstName}</span></div>
                    <p className="text-[10px] font-black text-brand-pink mt-1">{item.courseName}</p>
                  </div>
                  <div className="flex items-center space-x-2">
                    <button onClick={() => removeFromBasket(idx)} className="text-gray-300 hover:text-red-500 transition-colors p-1"><Trash2 className="w-5 h-5" /></button>
                  </div>
                </div>
              ))}
              {requestBasket.length === 0 && <div className="h-full flex flex-col items-center justify-center text-gray-300 dark:text-gray-700 opacity-20"><GraduationCap className="w-16 h-16 mb-2" /><p className="font-black italic text-sm">請填寫學員資料</p></div>}
            </div>
            <button onClick={handleSubmit} disabled={requestBasket.length === 0} className="w-full py-4 bg-gray-900 dark:bg-gray-100 dark:text-gray-900 text-white rounded-2xl font-black text-base shadow-xl disabled:opacity-30 hover:bg-brand-blue dark:hover:bg-brand-blue dark:hover:text-white transition-all flex items-center justify-center space-x-2 active:scale-95 mt-2"><Send className="w-5 h-5" /><span>提交至總校執行登記</span></button>
          </div>
        </div>

      {/* 進度追蹤 */}
      <div className="bg-white dark:bg-dark-card p-8 rounded-[3rem] border-2 dark:border-dark-border shadow-2xl">
        <div className="flex flex-col md:flex-row md:items-center justify-between mb-8 gap-6">
          <h2 className="text-lg font-black text-gray-900 dark:text-gray-100 flex items-center space-x-3 tracking-tight leading-none"><CheckCircle className="w-6 h-6 text-brand-teal" /><span>課程登記管理中心</span></h2>
          <div className="flex flex-wrap items-center gap-4">
             <div className="relative min-w-[240px]">
                <Search className="absolute left-4 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-400" />
                <input 
                  type="text" 
                  placeholder="搜尋學員、課程或單號..." 
                  className="w-full pl-11 pr-4 py-3 bg-gray-100 dark:bg-dark-bg border-2 border-transparent focus:border-brand-blue/30 rounded-2xl text-xs font-bold outline-none transition-all"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                />
             </div>
             {isHeadOffice && <div className="min-w-[200px]"><CustomSelect placeholder="篩選分校" options={[{ value: 'All', label: '所有分校' }, ...branches.map(b => ({ value: b.id, label: b.name }))]} value={selectedBranchFilter} onChange={setSelectedBranchFilter} /></div>}
             <div className="flex items-center bg-gray-100 dark:bg-dark-bg p-1.5 rounded-2xl">
                <button onClick={() => setActiveHistoryStatus('ongoing')} className={`px-5 py-2 rounded-xl text-[10px] font-black uppercase tracking-widest transition-all ${activeHistoryStatus === 'ongoing' ? 'bg-white dark:bg-dark-card text-brand-blue shadow-md' : 'text-gray-400'}`}>正在處理</button>
                <button onClick={() => setActiveHistoryStatus('completed')} className={`px-5 py-2 rounded-xl text-[10px] font-black uppercase tracking-widest transition-all ${activeHistoryStatus === 'completed' ? 'bg-white dark:bg-dark-card text-brand-teal shadow-md' : 'text-gray-400'}`}>已登記</button>
                <button onClick={() => setActiveHistoryStatus('exam_process')} className={`px-5 py-2 rounded-xl text-[10px] font-black uppercase tracking-widest transition-all ${activeHistoryStatus === 'exam_process' ? 'bg-white dark:bg-dark-card text-brand-blue shadow-md' : 'text-gray-400'}`}>考試流程</button>
                <button onClick={() => setActiveHistoryStatus('examined')} className={`px-5 py-2 rounded-xl text-[10px] font-black uppercase tracking-widest transition-all ${activeHistoryStatus === 'examined' ? 'bg-white dark:bg-dark-card text-brand-pink shadow-md' : 'text-gray-400'}`}>已考試</button>
             </div>
             <button onClick={handleExportCSV} className="h-[48px] px-6 bg-gray-900 dark:bg-gray-100 dark:text-gray-900 text-white rounded-xl text-xs font-black hover:bg-brand-teal hover:text-white transition-all flex items-center justify-center shadow-lg active:scale-95 uppercase tracking-widest"><Download className="w-4 h-4 mr-2" /><span>匯出</span></button>
          </div>
        </div>

        {activeHistoryStatus === 'completed' && (
          <div className="mb-8 flex flex-wrap items-center gap-3 p-4 bg-gray-50/50 dark:bg-dark-bg/20 rounded-3xl border-2 border-dashed dark:border-dark-border">
            <span className="text-[10px] font-black text-gray-400 uppercase tracking-widest mr-2">檢視模式:</span>
            <button onClick={() => setCompletedViewMode('batch')} className={`px-4 py-2 rounded-xl text-[10px] font-black uppercase tracking-widest transition-all ${completedViewMode === 'batch' ? 'bg-brand-teal text-white shadow-md' : 'bg-white dark:bg-dark-card text-gray-400 border dark:border-dark-border'}`}>批次檢視</button>
            <button onClick={() => setCompletedViewMode('list')} className={`px-4 py-2 rounded-xl text-[10px] font-black uppercase tracking-widest transition-all ${completedViewMode === 'list' ? 'bg-brand-teal text-white shadow-md' : 'bg-white dark:bg-dark-card text-gray-400 border dark:border-dark-border'}`}>清單檢視</button>
            <button onClick={() => setCompletedViewMode('course')} className={`px-4 py-2 rounded-xl text-[10px] font-black uppercase tracking-widest transition-all ${completedViewMode === 'course' ? 'bg-brand-teal text-white shadow-md' : 'bg-white dark:bg-dark-card text-gray-400 border dark:border-dark-border'}`}>按課程編號</button>
            <button onClick={() => setCompletedViewMode('student')} className={`px-4 py-2 rounded-xl text-[10px] font-black uppercase tracking-widest transition-all ${completedViewMode === 'student' ? 'bg-brand-teal text-white shadow-md' : 'bg-white dark:bg-dark-card text-gray-400 border dark:border-dark-border'}`}>按學生名字</button>
          </div>
        )}

        {/* 智慧日期快速篩選條 */}
        <div className="mb-10 p-5 bg-gray-50/50 dark:bg-dark-bg/20 rounded-3xl border-2 border-dashed dark:border-dark-border">
           <div className="flex items-center gap-3 overflow-x-auto pb-3 custom-scrollbar"><button onClick={() => setSelectedExamDateFilter(null)} className={`px-5 py-2.5 rounded-xl text-[10px] font-black whitespace-nowrap transition-all uppercase tracking-widest border-2 ${!selectedExamDateFilter ? 'bg-gray-900 dark:bg-gray-100 text-white dark:text-gray-900 border-gray-900' : 'bg-white dark:bg-dark-card text-gray-400 border-transparent'}`}>顯示全部</button>{examDates.map(date => (<button key={date.date_str} onClick={() => setSelectedExamDateFilter(date.date_str)} className={`px-5 py-2.5 rounded-xl text-[10px] font-black whitespace-nowrap transition-all uppercase tracking-widest border-2 flex items-center gap-2 ${selectedExamDateFilter === date.date_str ? 'bg-brand-teal text-white shadow-lg shadow-brand-teal/30 border-brand-teal scale-[1.02]' : 'bg-white dark:bg-dark-card text-gray-500 border-transparent hover:text-brand-teal'}`}><CalendarCheck className="w-4 h-4" /><span>{date.date_str} 考試</span></button>))}</div>
        </div>

        <div className="space-y-12">
          {(() => {
            const groups: Record<string, ApplicationRequest[]> = {};
            const isExamProcess = activeHistoryStatus === 'exam_process';
            
            displayApps.forEach(app => {
              const key = isExamProcess 
                ? (app.items[0]?.examDate || '未定日期')
                : app.fromBranchId;
              if (!groups[key]) groups[key] = [];
              groups[key].push(app);
            });

            const sortedKeys = Object.keys(groups).sort((a, b) => {
              if (isExamProcess) {
                if (a === '未定日期') return 1;
                if (b === '未定日期') return -1;
                return parseDateString(b).getTime() - parseDateString(a).getTime();
              }
              const nameA = branches.find(br => br.id === a)?.name || '';
              const nameB = branches.find(br => br.id === b)?.name || '';
              return nameA.localeCompare(nameB);
            });

            if (sortedKeys.length === 0) {
              return <div className="py-24 text-center text-gray-300 italic font-black text-sm uppercase tracking-widest border-2 border-dashed border-gray-100 dark:border-dark-border rounded-[2.8rem]">目前暫無相關紀錄</div>;
            }

            return sortedKeys.map(key => {
              const groupApps = groups[key];
              const groupLabel = isExamProcess 
                ? `${key} 考試批次`
                : (branches.find(b => b.id === key)?.name || "未知分校");

              return (
                <div key={key} className="space-y-6">
                  {(isMaster || isExamProcess) && (
                    <div className="flex items-center gap-4 mb-6">
                      <div className="h-px flex-1 bg-brand-teal/20"></div>
                      <h3 className="px-6 py-2 bg-brand-teal/5 border-2 border-brand-teal/20 rounded-2xl text-xs font-black text-brand-teal uppercase tracking-[0.3em] shadow-sm flex items-center gap-2">
                        {isExamProcess ? <CalendarCheck className="w-4 h-4" /> : null}
                        {groupLabel} ({groupApps.length} 批次)
                      </h3>
                      <div className="h-px flex-1 bg-brand-teal/20"></div>
                    </div>
                  )}

                  <div className="space-y-6">
                    {activeHistoryStatus === 'completed' && completedViewMode !== 'batch' ? (
                      <div className="space-y-8">
                        {(() => {
                          const allItems = groupApps.flatMap(app => 
                            app.items.map(item => ({ ...item, appId: app.id, fromBranchId: app.fromBranchId, createdAt: app.createdAt }))
                          );

                          if (completedViewMode === 'list') {
                            return (
                              <div className="bg-white dark:bg-dark-card rounded-[2.5rem] border-2 dark:border-dark-border shadow-xl overflow-hidden">
                                <div className="overflow-x-auto">
                                  <table className="w-full text-left border-collapse">
                                    <thead className="bg-gray-50 dark:bg-dark-bg/40 text-[10px] font-black text-gray-400 uppercase tracking-widest border-b-2 dark:border-dark-border">
                                      <tr>
                                        <th className="px-6 py-4">學生姓名</th>
                                        <th className="px-6 py-4">英文姓名</th>
                                        <th className="px-6 py-4">課程名稱</th>
                                        <th className="px-6 py-4">課程編號</th>
                                        <th className="px-6 py-4">預計完成</th>
                                        <th className="px-6 py-4">考試時間</th>
                                        <th className="px-6 py-4">單號</th>
                                      </tr>
                                    </thead>
                                    <tbody className="divide-y dark:divide-dark-border">
                                      {allItems.map((item, idx) => (
                                        <tr key={idx} className="hover:bg-gray-50 dark:hover:bg-dark-bg/20 transition-colors">
                                          <td className="px-6 py-4 font-black text-gray-900 dark:text-gray-100 text-sm">{item.studentName}</td>
                                          <td className="px-6 py-4 text-xs font-bold text-gray-500 uppercase">{item.enLastName} {item.enFirstName}</td>
                                          <td className="px-6 py-4 text-xs font-bold text-gray-700 dark:text-gray-300">{item.courseName}</td>
                                          <td className="px-6 py-4 text-xs font-black text-brand-blue tabular-nums">{item.courseNumber}</td>
                                          <td className="px-6 py-4 text-xs font-black text-gray-500 tabular-nums">{item.expectedCompletionDate}</td>
                                          <td className="px-6 py-4 text-xs font-black text-brand-pink tabular-nums">{item.examDate} {item.examTime}</td>
                                          <td className="px-6 py-4 text-[10px] font-black text-gray-400 tracking-widest">#{item.appId}</td>
                                        </tr>
                                      ))}
                                    </tbody>
                                  </table>
                                </div>
                              </div>
                            );
                          }

                          let groups: Record<string, any[]> = {};
                          if (completedViewMode === 'course') {
                            allItems.forEach(item => {
                              const key = item.courseNumber || '未分配編號';
                              if (!groups[key]) groups[key] = [];
                              groups[key].push(item);
                            });
                          } else if (completedViewMode === 'student') {
                            allItems.forEach(item => {
                              const key = (item.studentName === '未知' || !item.studentName) 
                                ? `${item.enLastName} ${item.enFirstName}`.trim() || '未知學生'
                                : item.studentName;
                              if (!groups[key]) groups[key] = [];
                              groups[key].push(item);
                            });
                          }

                          return Object.entries(groups).sort((a, b) => a[0].localeCompare(b[0])).map(([groupName, items]) => (
                            <div key={groupName} className="space-y-4">
                              <div className="flex items-center space-x-3 px-4">
                                <div className="h-px flex-1 bg-gray-100 dark:bg-dark-border"></div>
                                <h3 className="text-[10px] font-black text-gray-400 uppercase tracking-[0.2em] flex items-center gap-2">
                                  {completedViewMode === 'course' && <FileBadge className="w-3.5 h-3.5 text-brand-blue" />}
                                  {completedViewMode === 'student' && <UserIcon className="w-3.5 h-3.5 text-brand-pink" />}
                                  {groupName} ({items.length})
                                </h3>
                                <div className="h-px flex-1 bg-gray-100 dark:bg-dark-border"></div>
                              </div>
                              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4">
                                {items.map((item, idx) => (
                                  <div key={idx} className="bg-white dark:bg-dark-card p-5 rounded-3xl border-2 dark:border-dark-border shadow-sm flex flex-col transition-all hover:shadow-md">
                                    <div className="flex items-center justify-between mb-2">
                                      <span className="font-black text-gray-900 dark:text-gray-100 text-base leading-tight">{item.studentName}</span>
                                      <span className="text-[9px] text-brand-pink font-black uppercase tracking-tighter shrink-0 ml-2">TQUK</span>
                                    </div>
                                    <div className="space-y-2 mt-2 pt-2 border-t dark:border-dark-border/50">
                                      <div className="flex items-center text-[10px] text-gray-500 font-bold"><UserIcon className="w-3.5 h-3.5 mr-2" /><span className="uppercase">{item.enLastName} {item.enFirstName}</span></div>
                                      <div className="flex items-center text-[10px] text-gray-500 font-bold"><Calendar className="w-3.5 h-3.5 mr-2" /><span>DOB: {item.dob}</span></div>
                                      <div className="flex items-start text-[10px] text-gray-900 dark:text-gray-100 font-black mt-2"><GraduationCap className="w-4 h-4 mr-2 text-brand-blue shrink-0 mt-0.5" /><span className="leading-snug">{item.courseName}</span></div>
                                    </div>
                                    <div className="mt-4 pt-4 border-t-2 border-dashed dark:border-dark-border space-y-2">
                                      {item.expectedCompletionDate && (<div className="flex items-center justify-between"><span className="text-[9px] font-black text-gray-400 uppercase">預計完成</span><span className="text-[10px] font-black text-gray-900 dark:text-gray-100 tabular-nums">{item.expectedCompletionDate}</span></div>)}
                                      {item.courseNumber && (<div className="flex items-center justify-between"><span className="text-[9px] font-black text-gray-400 uppercase">編號</span><span className="text-[10px] font-black text-brand-blue tabular-nums text-right ml-2">{item.courseNumber}</span></div>)}
                                      <div className="flex items-center justify-between"><span className="text-[9px] font-black text-gray-400 uppercase">單號</span><span className="text-[10px] font-black text-gray-400 tracking-widest">#{item.appId}</span></div>
                                    </div>
                                  </div>
                                ))}
                              </div>
                            </div>
                          ));
                        })()}
                      </div>
                    ) : (
                      groupApps.map(app => (
            <div key={app.id} className="border-2 border-gray-100 dark:border-dark-border rounded-[2.5rem] p-6 hover:bg-gray-50/50 dark:hover:bg-dark-bg/10 hover:border-brand-blue/30 transition-all shadow-sm">
              <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 mb-6 pb-6 border-b-2 dark:border-dark-border">
                <div className="flex flex-wrap items-center gap-3">
                  {(() => {
                    const statusMap: Record<string, { label: string, color: string }> = {
                      'Pending': { label: '總校登記中', color: 'bg-brand-yellow/10 text-brand-yellow' },
                      'Completed': { label: '登記完成', color: 'bg-brand-teal/10 text-brand-teal' },
                      'Partially Confirmed': { label: '待總校確認訂單', color: 'bg-orange-500/10 text-orange-500' },
                      'Pending Payment': { label: '待付款', color: 'bg-brand-blue/10 text-brand-blue' },
                      'Confirmed': { label: '待考試', color: 'bg-indigo-500/10 text-indigo-500' },
                      'Shipped': { label: '已考試', color: 'bg-brand-pink/10 text-brand-pink' }
                    };
                    const s = statusMap[app.status] || { label: app.status, color: 'bg-gray-100 text-gray-400' };
                    return (
                      <span className={`px-3 py-1 rounded-full text-[9px] font-black uppercase ${s.color}`}>
                        {s.label}
                      </span>
                    );
                  })()}
                  <span className="text-xs font-black text-gray-400 tracking-widest">#{app.id}</span>
                  {app.referenceId && (
                    <span className="px-2 py-0.5 bg-gray-100 dark:bg-dark-bg rounded text-[9px] font-black text-gray-500 border dark:border-dark-border">單號: {app.referenceId}</span>
                  )}
                  <span className="text-sm font-black text-gray-600 dark:text-gray-400">{branches.find(b => b.id === app.fromBranchId)?.name}</span>
                </div>
                <div className="flex items-center space-x-3">
                  {(isMaster || (!isHeadOffice && app.fromBranchId === branch.id && app.status === 'Pending')) && (
                    <button onClick={() => handleDeleteApp(app.id)} className="p-2 text-gray-300 hover:text-red-500 transition-colors" title="刪除紀錄"><Trash2 className="w-5 h-5" /></button>
                  )}
                  {isHeadOffice && app.status === 'Pending' && (
                    <button onClick={() => handleConfirmApp(app.id)} className="px-6 py-2 bg-brand-blue text-white rounded-xl text-xs font-black shadow-lg hover:bg-brand-teal transition-all active:scale-95">確認登記完成</button>
                  )}
                  {!isHeadOffice && app.status === 'Completed' && (
                    <button 
                      onClick={() => handleApplyForExam(app.id)} 
                      disabled={!(selectedStudents[app.id]?.length > 0)}
                      className={`px-6 py-2 text-white rounded-xl text-xs font-black shadow-lg transition-all active:scale-95 flex items-center gap-2 ${selectedStudents[app.id]?.length > 0 ? 'bg-brand-pink hover:brightness-110' : 'bg-gray-300 cursor-not-allowed'}`}
                    >
                      <CalendarCheck className="w-4 h-4" />
                      <span>報名考試 ({selectedStudents[app.id]?.length || 0})</span>
                    </button>
                  )}
                  {isHeadOffice && app.status === 'Completed' && (
                    <button 
                      onClick={() => handleApplyForExam(app.id)} 
                      disabled={!(selectedStudents[app.id]?.length > 0)}
                      className={`px-6 py-2 text-white rounded-xl text-xs font-black shadow-lg transition-all active:scale-95 flex items-center gap-2 ${selectedStudents[app.id]?.length > 0 ? 'bg-brand-pink hover:brightness-110' : 'bg-gray-300 cursor-not-allowed'}`}
                    >
                      <CalendarCheck className="w-4 h-4" />
                      <span>登記考試 ({selectedStudents[app.id]?.length || 0})</span>
                    </button>
                  )}
                  {isHeadOffice && app.status === 'Partially Confirmed' && (
                    <button onClick={() => handleConfirmExamOrder(app.id)} className="px-6 py-2 bg-orange-500 text-white rounded-xl text-xs font-black shadow-lg hover:brightness-110 transition-all active:scale-95">確認考試訂單</button>
                  )}
                  {isHeadOffice && app.status === 'Pending Payment' && (
                    <button onClick={() => handleConfirmExamPayment(app.id)} className="px-6 py-2 bg-brand-blue text-white rounded-xl text-xs font-black shadow-lg hover:brightness-110 transition-all active:scale-95">確認已付款</button>
                  )}
                  {isHeadOffice && app.status === 'Confirmed' && (
                    <button onClick={() => handleMarkAsExamined(app.id)} className="px-6 py-2 bg-brand-pink text-white rounded-xl text-xs font-black shadow-lg hover:brightness-110 transition-all active:scale-95 flex items-center gap-2">
                      <ClipboardCheck className="w-4 h-4" />
                      <span>標記為已考試</span>
                    </button>
                  )}
                </div>
              </div>
              
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4">
                {app.items.map((item, idx) => {
                  const isSelected = selectedStudents[app.id]?.includes(idx);
                  const isFilteredMatch = selectedExamDateFilter && item.expectedCompletionDate && parseDateString(item.expectedCompletionDate).getTime() <= parseDateString(selectedExamDateFilter).getTime();
                  return (
                    <div 
                      key={idx} 
                      onClick={() => {
                        if (app.status === 'Completed') {
                          setSelectedStudents(prev => {
                            const current = prev[app.id] || [];
                            const next = current.includes(idx) 
                              ? current.filter(i => i !== idx) 
                              : [...current, idx];
                            return { ...prev, [app.id]: next };
                          });
                        }
                      }}
                      className={`bg-white dark:bg-dark-card p-5 rounded-3xl border-2 shadow-sm flex flex-col transition-all relative group ${isFilteredMatch ? 'border-brand-teal ring-4 ring-brand-teal/10 scale-[1.02]' : isSelected ? 'border-brand-pink ring-4 ring-brand-pink/10 scale-[1.02]' : 'dark:border-dark-border hover:shadow-md'} ${app.status === 'Completed' ? 'cursor-pointer' : ''}`}
                    >
                      <div className="flex items-center justify-between mb-2">
                        <div className="flex items-center gap-2">
                          {app.status === 'Completed' && (
                            <div className={`w-4 h-4 rounded border-2 flex items-center justify-center transition-all ${isSelected ? 'bg-brand-pink border-brand-pink text-white' : 'border-gray-300'}`}>
                              {isSelected && <Check className="w-3 h-3 stroke-[4px]" />}
                            </div>
                          )}
                          <span className="font-black text-gray-900 dark:text-gray-100 text-base leading-tight">{item.studentName}</span>
                          {item.examTime && (
                            <span className="px-1.5 py-0.5 bg-brand-pink/10 text-brand-pink text-[9px] font-black rounded-md flex items-center gap-1 shrink-0">
                              <Clock className="w-2.5 h-2.5" />
                              {item.examTime}
                            </span>
                          )}
                        </div>
                        <div className="flex items-center gap-2">
                          <span className="text-[9px] text-brand-pink font-black uppercase tracking-tighter shrink-0">TQUK</span>
                          {isMaster && (
                            <button 
                              onClick={(e) => { e.stopPropagation(); handleEditItem(app.id, idx); }}
                              className="p-1 hover:bg-gray-100 dark:hover:bg-dark-bg rounded-lg text-gray-400 hover:text-brand-blue transition-all"
                              title="修改資料"
                            >
                              <Pencil className="w-3 h-3" />
                            </button>
                          )}
                        </div>
                      </div>
                      <div className="space-y-2 mt-2 pt-2 border-t dark:border-dark-border/50">
                         <div className="flex items-center text-[10px] text-gray-500 font-bold"><UserIcon className="w-3.5 h-3.5 mr-2" /><span className="uppercase">{item.enLastName} {item.enFirstName}</span></div>
                         <div className="flex items-center text-[10px] text-gray-500 font-bold"><Calendar className="w-3.5 h-3.5 mr-2" /><span>DOB: {item.dob}</span></div>
                         <div className="flex items-start text-[10px] text-gray-900 dark:text-gray-100 font-black mt-2"><GraduationCap className="w-4 h-4 mr-2 text-brand-blue shrink-0 mt-0.5" /><span className="leading-snug">{item.courseName}</span></div>
                      </div>

                      {isHeadOffice && app.status === 'Pending' && (
                        <div className="mt-4 pt-4 border-t-2 border-dashed dark:border-dark-border space-y-4">
                          <div className="space-y-1">
                             <label className="text-[10px] font-black text-brand-teal uppercase flex items-center mb-1.5 ml-1"><CalendarCheck className="w-3.5 h-3.5 mr-1.5" /> 預計完成日期</label>
                              <div className="flex items-center gap-1.5">
                                <div className="flex-1">
                                  <CustomDatePicker 
                                    value={mainInputs[app.id]?.[idx]?.date || ''} 
                                    onChange={(val) => setMainInputs(prev => ({...prev, [app.id]: {...(prev[app.id]||{}), [idx]: {...(prev[app.id]?.[idx]||{cn:''}), date: val}}}))} 
                                  />
                                </div>
                              </div>
                          </div>
                          <div className="space-y-1"><label className="text-[10px] font-black text-brand-blue uppercase flex items-center mb-1.5 ml-1"><FileBadge className="w-3.5 h-3.5 mr-1.5" /> 課程編號</label><input type="text" placeholder="CN-XXXXX" className="w-full px-4 py-3 bg-gray-50 dark:bg-dark-bg border-2 border-gray-100 dark:border-dark-border rounded-xl text-xs font-bold outline-none focus:border-brand-blue transition-all dark:text-white" value={mainInputs[app.id]?.[idx]?.cn || ''} onChange={(e) => setMainInputs(prev => ({...prev, [app.id]: {...(prev[app.id]||{}), [idx]: {...(prev[app.id]?.[idx]||{date:''}), cn: e.target.value}} }))} /></div>
                        </div>
                      )}

                      {(['Completed', 'Shipped', 'Partially Confirmed', 'Pending Payment', 'Confirmed'].includes(app.status)) && (
                        <div className="mt-4 pt-4 border-t-2 border-dashed dark:border-dark-border space-y-2">
                          {item.expectedCompletionDate && (<div className="flex items-center justify-between"><span className="text-[9px] font-black text-gray-400 uppercase">預計完成</span><div className="flex flex-col items-end"><span className={`text-[10px] font-black tabular-nums ${isFilteredMatch ? 'text-brand-teal' : 'text-gray-900 dark:text-gray-100'}`}>{item.expectedCompletionDate}</span></div></div>)}
                          {item.courseNumber && (<div className="flex items-center justify-between"><span className="text-[9px] font-black text-gray-400 uppercase">編號</span><span className="text-[10px] font-black text-brand-blue tabular-nums text-right ml-2">{item.courseNumber}</span></div>)}
                          {item.examDate && (
                            <div className="flex flex-col gap-1 p-2 bg-brand-pink/5 rounded-xl border border-brand-pink/10 animate-in fade-in">
                              <div className="flex items-center justify-between">
                                <span className="text-[9px] font-black text-brand-pink uppercase flex items-center"><CheckCircle2 className="w-3 h-3 mr-1" /> 考試日期</span>
                                <span className="text-[10px] font-black text-brand-pink tabular-nums">{item.examDate}</span>
                              </div>
                              {item.examTime && (
                                <div className="flex items-center justify-between">
                                  <span className="text-[9px] font-black text-brand-pink uppercase flex items-center"><Clock className="w-3 h-3 mr-1" /> 考試時間</span>
                                  <span className="text-[10px] font-black text-brand-pink tabular-nums">{item.examTime}</span>
                                </div>
                              )}
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
                            </div>
                          </div>
                        ))
                      )}
                    </div>
                  </div>
                );
              });
            })()}
          </div>
      </div>
    </div>
  );
};

export default TQUKApps;