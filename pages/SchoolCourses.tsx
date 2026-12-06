import { firstCheckIn, lessonLeaveEdit } from '../lib/portalLessonEdits';
import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { 
  Calendar as CalendarIcon, 
  ChevronLeft, 
  ChevronRight, 
  Plus, 
  Users, 
  DollarSign, 
  Clock, 
  HelpCircle, 
  Check, 
  X, 
  AlertTriangle, 
  FileSpreadsheet, 
  Download, 
  UserPlus, 
  RefreshCw, 
  Info, 
  CalendarRange, 
  Layers, 
  UserCheck, 
  Send,
  Sliders,
  Trash2,
  BookOpen,
  CheckCircle2,
  Camera,
  FileText,
  History,
  AlertCircle,
  Eye,
  Upload,
  Lock,
  Share2,
  Copy,
  ExternalLink,
  ShieldCheck,
  ShieldAlert
} from 'lucide-react';
import * as XLSX from 'xlsx';
import { User, UserRole, Branch, BranchType } from '../types';
import { supabase, handleSupabaseError, getNowTimestamp, safeSupabaseInsert, safeSupabaseUpsert, safeSupabaseUpdate, fetchAllSupabaseRows } from '../supabase';
import { deleteSchoolRows } from '../lib/schoolCourseMutation';
import { CoursePhotoError, uploadCoursePhoto } from '../lib/coursePhotoUpload';
import { SubSessionBlock, parseSubSessions, SubSessionsDisplay } from '../components/SubSessions';

interface SchoolCoursesProps {
  user: User;
  users: User[];
  branches: Branch[];
  notify: (msg: string, type: 'success' | 'error' | 'info' | 'warning') => void;
  showModal: (config: any) => void;
}

export interface RateTier {
  hours: number;
  rate: number;
  label?: string;
}

export interface AssistantTutorConfig {
  id?: string;
  tutor_id?: string;
  rate?: number;
  hour_subsidy?: number;
  rate_subsidy?: number;
  extra_subsidy?: number;
  subsidy_reason?: string;
  status?: 'assigned' | 'leave_requested' | 'vacant' | 'not_needed';
  rate_tiers?: RateTier[];
  use_tiered_rate?: boolean;
}

export function getAssistantTutors(item: {
  assistant_tutors?: AssistantTutorConfig[] | string;
  assistant_tutor_id?: string;
  assistant_tutor_rate?: number;
  assistant_tutor_hour_subsidy?: number;
  assistant_tutor_rate_subsidy?: number;
  assistant_tutor_extra_subsidy?: number;
  assistant_tutor_subsidy_reason?: string;
  assistant_tutor_status?: 'assigned' | 'leave_requested' | 'vacant' | 'not_needed';
  assistant_tutor_rate_tiers?: RateTier[] | string;
} | null | undefined): AssistantTutorConfig[] {
  if (!item) return [];
  let assts = item.assistant_tutors;
  if (typeof assts === 'string') {
    try {
      assts = JSON.parse(assts);
    } catch (e) {
      assts = undefined;
    }
  }
  if (Array.isArray(assts) && assts.length > 0) {
    // Mutation drafts must not mutate the confirmed session through references.
    return assts.map(assistant => ({ ...assistant, rate_tiers: Array.isArray(assistant.rate_tiers) ? assistant.rate_tiers.map(tier => ({ ...tier })) : assistant.rate_tiers }));
  }
  if (item.assistant_tutor_status === 'not_needed') {
    return [];
  }
  // Course templates have no status column; an explicitly empty list with empty legacy mirrors means no assistant.
  const hasLegacyPay = [item.assistant_tutor_rate, item.assistant_tutor_hour_subsidy, item.assistant_tutor_rate_subsidy,
    item.assistant_tutor_extra_subsidy].some(value => value != null && Number(value) !== 0) || !!item.assistant_tutor_subsidy_reason ||
    (Array.isArray(item.assistant_tutor_rate_tiers) ? item.assistant_tutor_rate_tiers.length > 0 :
      !!item.assistant_tutor_rate_tiers && String(item.assistant_tutor_rate_tiers).replace(/\s/g, '') !== '[]');
  if (Array.isArray(assts) && assts.length === 0 && !item.assistant_tutor_id && !item.assistant_tutor_status &&
      !hasLegacyPay) {
    return [];
  }
  if (item.assistant_tutor_id || item.assistant_tutor_rate !== undefined || item.assistant_tutor_status) {
    let tiers = item.assistant_tutor_rate_tiers;
    if (typeof tiers === 'string') {
      try {
        tiers = JSON.parse(tiers);
      } catch (e) {
        tiers = undefined;
      }
    }
    return [{
      id: 'asst_1',
      tutor_id: item.assistant_tutor_id,
      rate: Number(item.assistant_tutor_rate) || 0,
      hour_subsidy: Number(item.assistant_tutor_hour_subsidy) || 0,
      rate_subsidy: Number(item.assistant_tutor_rate_subsidy) || 0,
      extra_subsidy: Number(item.assistant_tutor_extra_subsidy) || 0,
      subsidy_reason: item.assistant_tutor_subsidy_reason || '',
      status: item.assistant_tutor_status || (item.assistant_tutor_id ? 'assigned' : 'vacant'),
      rate_tiers: Array.isArray(tiers) ? tiers : undefined,
      use_tiered_rate: !!(Array.isArray(tiers) && tiers.length > 0)
    }];
  }
  return [];
}

export interface SchoolCourse {
  id: string;
  course_name: string;
  start_date: string; // YYYY-MM-DD
  end_date: string; // YYYY-MM-DD
  recurrence: 'weekly' | 'single' | 'specific_dates';
  weekdays?: number[]; // Selected weekdays (0=Sun, 1=Mon, ..., 6=Sat) e.g. [1, 3] for Mon & Wed
  specific_dates?: string[]; // Specific chosen dates (YYYY-MM-DD)
  custom_dates?: string[];
  start_time: string; // HH:MM
  end_time: string; // HH:MM
  base_duration: number; // hours
  meal_break_duration?: number; // meal/break duration to deduct (hours)
  
  main_tutor_id?: string;
  main_tutor_rate?: number;
  main_tutor_hour_subsidy?: number;
  main_tutor_rate_subsidy?: number;
  main_tutor_extra_subsidy?: number;
  main_tutor_subsidy_reason?: string;
  main_tutor_rate_tiers?: RateTier[]; // 特別分段時薪
  
  assistant_tutors?: AssistantTutorConfig[];
  assistant_tutor_id?: string;
  assistant_tutor_rate?: number;
  assistant_tutor_hour_subsidy?: number;
  assistant_tutor_rate_subsidy?: number;
  assistant_tutor_extra_subsidy?: number;
  assistant_tutor_subsidy_reason?: string;
  assistant_tutor_status?: 'assigned' | 'leave_requested' | 'vacant' | 'not_needed';
  assistant_tutor_rate_tiers?: RateTier[]; // 特別分段時薪
  
  created_at: string;
  created_by: string;
}

export interface SchoolCourseSession {
  id: string;
  course_id: string;
  course_name: string;
  session_date: string; // YYYY-MM-DD
  start_time: string; // HH:MM
  end_time: string; // HH:MM
  base_duration: number;
  meal_break_duration?: number;
  
  main_tutor_id?: string;
  main_tutor_rate?: number;
  main_tutor_hour_subsidy?: number;
  main_tutor_rate_subsidy?: number;
  main_tutor_extra_subsidy?: number;
  main_tutor_subsidy_reason?: string;
  main_tutor_status?: 'assigned' | 'leave_requested' | 'vacant';
  main_tutor_rate_tiers?: RateTier[];
  
  assistant_tutors?: AssistantTutorConfig[];
  assistant_tutor_id?: string;
  assistant_tutor_rate?: number;
  assistant_tutor_hour_subsidy?: number;
  assistant_tutor_rate_subsidy?: number;
  assistant_tutor_extra_subsidy?: number;
  assistant_tutor_subsidy_reason?: string;
  assistant_tutor_status?: 'assigned' | 'leave_requested' | 'vacant' | 'not_needed';
  assistant_tutor_rate_tiers?: RateTier[];
  
  is_public_pool?: boolean;
  notes?: string;

  // Check-In & Lesson Progress Tracking
  is_checked_in?: boolean;
  check_in_time?: string;
  check_in_tutor_id?: string;
  check_in_tutor_name?: string;
  progress_note?: string;
  progress_photos?: string[];
}


// User matching helper across ID, username, tutorId, and fullName
export const isUserMatch = (targetId: any, u: User | null | undefined): boolean => {
  if (!targetId || !u) return false;
  const tid = String(targetId).trim().toLowerCase();
  const uid = String(u.id || '').trim().toLowerCase();
  const uname = String(u.username || '').trim().toLowerCase();
  const uTutor = String(u.tutorId || '').trim().toLowerCase();
  const uFull = String(u.fullName || '').trim().toLowerCase();
  return (
    (uid.length > 0 && uid === tid) ||
    (uname.length > 0 && uname === tid) ||
    (uTutor.length > 0 && uTutor === tid) ||
    (uFull.length > 0 && uFull === tid)
  );
};

// Salary Calculation Helper with Meal Break & Special Tiered Rates Support
export const calculateTutorPayment = (
  duration: number,
  rate: number,
  hourSubsidy: number = 0,
  rateSubsidy: number = 0,
  extraSubsidy: number = 0,
  mealBreakDuration: number = 0,
  rateTiers?: RateTier[],
  subsidyReason?: string
) => {
  const netDuration = Math.max(0, (duration || 0) - (mealBreakDuration || 0));

  // Determine if this is a monthly salaried colleague substitute session
  // STRICT RULE: ONLY when subsidyReason explicitly contains '月薪' (e.g. '月薪同事代課')
  const isMonthlyCover = Boolean(subsidyReason && subsidyReason.includes('月薪'));

  if (isMonthlyCover) {
    return {
      netDuration,
      finalHours: 0, // Monthly salary staff substitute does not count towards hourly wage hours
      payableHours: 0,
      actualDuration: netDuration,
      finalRate: 0,
      baseSalary: 0,
      hourSubsidy: 0,
      hourSubsidyAmount: 0,
      rateSubsidy: 0,
      effectiveSubsidyRate: 0,
      extraSubsidy: 0,
      total: 0,
      isTiered: false,
      rateTiers: undefined,
      isMonthlyCover: true
    };
  }

  if (rateTiers && rateTiers.length > 0) {
    let tieredBaseSalary = 0;
    let tieredHours = 0;
    rateTiers.forEach(t => {
      const h = Number(t.hours) || 0;
      const r = Number(t.rate) || 0;
      tieredBaseSalary += h * r;
      tieredHours += h;
    });

    const lastTierRate = rateTiers[rateTiers.length - 1]?.rate || 0;
    const effectiveSubsidyRate = (rateSubsidy && rateSubsidy > 0) ? rateSubsidy : (rate > 0 ? rate : lastTierRate);
    const hourSubsidyAmount = (hourSubsidy || 0) * effectiveSubsidyRate;

    const baseSalary = tieredBaseSalary;
    const totalSubsidy = hourSubsidyAmount + (extraSubsidy || 0);
    const total = baseSalary + totalSubsidy;
    const finalHours = (tieredHours > 0 ? tieredHours : netDuration) + (hourSubsidy || 0);

    return {
      netDuration,
      finalHours,
      payableHours: finalHours,
      actualDuration: netDuration,
      finalRate: effectiveSubsidyRate,
      baseSalary: tieredBaseSalary,
      hourSubsidy: hourSubsidy || 0,
      hourSubsidyAmount,
      rateSubsidy: rateSubsidy || 0,
      effectiveSubsidyRate,
      extraSubsidy: extraSubsidy || 0,
      total,
      isTiered: true,
      rateTiers,
      isMonthlyCover: false
    };
  }

  const finalRate = (rateSubsidy && rateSubsidy > 0) ? rateSubsidy : rate;
  const finalHours = netDuration + (hourSubsidy || 0);
  const baseSalary = finalHours * finalRate;
  const hourSubsidyAmount = (hourSubsidy || 0) * finalRate;
  const total = baseSalary + (extraSubsidy || 0);
  return {
    netDuration,
    finalHours,
    payableHours: finalHours,
    actualDuration: netDuration,
    finalRate,
    baseSalary,
    hourSubsidy: hourSubsidy || 0,
    hourSubsidyAmount,
    rateSubsidy: rateSubsidy || 0,
    effectiveSubsidyRate: finalRate,
    extraSubsidy: extraSubsidy || 0,
    total,
    isTiered: false,
    isMonthlyCover: false
  };
};

// Component for flexible hour input (supports exact decimals e.g. 2.25 or Hours + Minutes mode)
function TierHoursInput({
  hours,
  onChange,
  size = 'md'
}: {
  hours: number;
  onChange: (newHours: number) => void;
  size?: 'sm' | 'md';
}) {
  const [mode, setMode] = useState<'decimal' | 'hm'>('decimal');

  const safeHours = typeof hours === 'number' && !isNaN(hours) ? hours : 0;
  const hPart = Math.floor(safeHours);
  const mPart = Math.round((safeHours - hPart) * 60);

  return (
    <div className="flex flex-col items-start gap-0.5">
      <div className="flex items-center gap-1">
        {mode === 'decimal' ? (
          <div className="flex items-center gap-1 text-xs font-mono">
            <input
              type="number"
              step="any"
              min="0"
              value={hours === 0 ? '' : hours}
              onChange={(e) => {
                const val = parseFloat(e.target.value);
                onChange(isNaN(val) ? 0 : val);
              }}
              placeholder="0"
              className={`${size === 'sm' ? 'w-14 px-1 py-1' : 'w-16 px-1.5 py-1'} bg-gray-50 dark:bg-dark-card border border-gray-200 dark:border-dark-border rounded text-center font-bold text-xs`}
            />
            <span className="text-xs">小時</span>
          </div>
        ) : (
          <div className="flex items-center gap-1 text-xs font-mono">
            <input
              type="number"
              min="0"
              value={hPart}
              onChange={(e) => {
                const h = Math.max(0, parseInt(e.target.value) || 0);
                const newTotal = h + mPart / 60;
                onChange(Math.round(newTotal * 10000) / 10000);
              }}
              className="w-10 px-1 py-1 bg-gray-50 dark:bg-dark-card border border-gray-200 dark:border-dark-border rounded text-center font-bold text-xs"
            />
            <span className="text-[10px] text-gray-500 font-bold">鐘</span>
            <input
              type="number"
              min="0"
              max="59"
              step="1"
              value={mPart}
              onChange={(e) => {
                const m = Math.max(0, Math.min(59, parseInt(e.target.value) || 0));
                const newTotal = hPart + m / 60;
                onChange(Math.round(newTotal * 10000) / 10000);
              }}
              className="w-10 px-1 py-1 bg-gray-50 dark:bg-dark-card border border-gray-200 dark:border-dark-border rounded text-center font-bold text-xs"
            />
            <span className="text-[10px] text-gray-500 font-bold">分</span>
          </div>
        )}

        <button
          type="button"
          onClick={() => setMode(mode === 'decimal' ? 'hm' : 'decimal')}
          className="text-[9px] font-bold text-brand-blue bg-brand-blue/10 hover:bg-brand-blue/20 px-1.5 py-0.5 rounded transition-colors whitespace-nowrap"
          title="切換 小時(小數) 或 鐘/分 輸入模式"
        >
          {mode === 'decimal' ? '鐘/分' : '小數'}
        </button>
      </div>

      {safeHours > 0 && mode === 'decimal' && mPart > 0 && (
        <span className="text-[10px] text-gray-400 dark:text-gray-400 font-medium pl-0.5">
          (= {hPart}鐘{mPart}分)
        </span>
      )}
      {safeHours > 0 && mode === 'hm' && (
        <span className="text-[10px] text-gray-400 dark:text-gray-400 font-medium pl-0.5">
          (= {Math.round(safeHours * 100) / 100} 小時)
        </span>
      )}
    </div>
  );
}

export default function SchoolCourses({ user, users, branches, notify, showModal }: SchoolCoursesProps) {
  const isMaster = user.role === UserRole.MASTER;

  // 檢查目前使用者是否屬於總校或炮台山人員 (MASTER 或 branchId === 'main' / 'fortress-hill' / BranchType.MAIN / 炮台山)
  const isHQUser = useMemo(() => {
    if (user.role === UserRole.MASTER) return true;
    const bId = (user.branchId || '').toLowerCase();
    if (bId === 'main' || bId === 'fortress-hill' || bId === 'fortress_hill' || bId === 'fh') return true;
    const userBranch = branches.find(b => b.id === user.branchId);
    if (userBranch?.type === BranchType.MAIN) return true;
    const bName = userBranch?.name || '';
    return bName.includes('總校') || bName.includes('炮台山') || bName.includes('FORTRESS');
  }, [user, branches]);

  // Calendars / schedule dates state
  const [currentDate, setCurrentDate] = useState<Date>(new Date());
  const [viewMode, setViewMode] = useState<'month' | 'week' | 'agenda'>('month');

  // DB / Offline State
  const [courses, setCourses] = useState<SchoolCourse[]>([]);
  const [sessions, setSessions] = useState<SchoolCourseSession[]>([]);
  const [loading, setLoading] = useState<boolean>(false);
  const [isUsingOffline, setIsUsingOffline] = useState<boolean>(true);
  const [hasLoadedData, setHasLoadedData] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const courseSaveIdRef = useRef<string | null>(null);
  const readVersionRef = useRef(0);
  const allowSchoolWrite = () => {
    if (isUsingOffline || !hasLoadedData || (typeof navigator !== 'undefined' && navigator.onLine === false)) {
      notify('目前未能確認伺服器資料，只可檢視。請重新載入成功後再儲存；輸入會保留。', 'error');
      return false;
    }
    return true;
  };

  // Filter States
  const [selectedTutorFilter, setSelectedTutorFilter] = useState<string>('all');
  const [tutorViewScope, setTutorViewScope] = useState<'all' | 'mine' | 'pool'>('all');
  const [scrcPreviewUser, setScrcPreviewUser] = useState<User | null>(null);

  // Form State for new/editing courses
  const [isFormOpen, setIsFormOpen] = useState<boolean>(false);
  const [editingCourseId, setEditingCourseId] = useState<string | null>(null);
  
  // Form fields
  const [courseName, setCourseName] = useState<string>('');
  const [startDate, setStartDate] = useState<string>('');
  const [endDate, setEndDate] = useState<string>('');
  const [recurrence, setRecurrence] = useState<'weekly' | 'single' | 'specific_dates'>('weekly');
  const [selectedWeekdays, setSelectedWeekdays] = useState<number[]>([1]); // Default Monday
  const [selectedSpecificDates, setSelectedSpecificDates] = useState<string[]>([]);
  const [specificDateInput, setSpecificDateInput] = useState<string>('');
  const [pickerCalendarMonth, setPickerCalendarMonth] = useState<Date>(() => new Date());

  const WEEKDAY_NAMES = ['日', '一', '二', '三', '四', '五', '六'];

  const getChineseWeekday = (dateStr: string) => {
    const d = new Date(dateStr);
    if (isNaN(d.getTime())) return '';
    return `周${WEEKDAY_NAMES[d.getDay()]}`;
  };

  const toggleSpecificDate = (dateStr: string) => {
    if (!dateStr) return;
    setSelectedSpecificDates(prev => {
      let next: string[];
      if (prev.includes(dateStr)) {
        next = prev.filter(d => d !== dateStr);
      } else {
        next = [...prev, dateStr].sort();
      }
      if (next.length > 0) {
        setStartDate(next[0]);
        setEndDate(next[next.length - 1]);
      } else {
        setStartDate('');
        setEndDate('');
      }
      return next;
    });
  };

  const addSpecificDateFromInput = () => {
    if (!specificDateInput) return;
    toggleSpecificDate(specificDateInput);
    setSpecificDateInput('');
  };

  const removeSpecificDate = (dateStr: string) => {
    setSelectedSpecificDates(prev => {
      const next = prev.filter(d => d !== dateStr);
      if (next.length > 0) {
        setStartDate(next[0]);
        setEndDate(next[next.length - 1]);
      } else {
        setStartDate('');
        setEndDate('');
      }
      return next;
    });
  };

  const clearAllSpecificDates = () => {
    setSelectedSpecificDates([]);
    setStartDate('');
    setEndDate('');
  };

  // 快速選取或取消本月份所有特定星期日子（例如本月所有星期一）
  const toggleAllWeekdaysInCurrentMonth = (weekdayNum: number) => {
    const year = pickerCalendarMonth.getFullYear();
    const month = pickerCalendarMonth.getMonth();
    const daysInMonth = new Date(year, month + 1, 0).getDate();
    const targetDates: string[] = [];
    for (let day = 1; day <= daysInMonth; day++) {
      const d = new Date(year, month, day);
      if (d.getDay() === weekdayNum) {
        const dateStr = `${year}-${String(month + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
        targetDates.push(dateStr);
      }
    }
    setSelectedSpecificDates(prev => {
      const allSelected = targetDates.every(d => prev.includes(d));
      let next: string[];
      if (allSelected) {
        next = prev.filter(d => !targetDates.includes(d));
      } else {
        next = Array.from(new Set([...prev, ...targetDates])).sort();
      }
      if (next.length > 0) {
        setStartDate(next[0]);
        setEndDate(next[next.length - 1]);
      } else {
        setStartDate('');
        setEndDate('');
      }
      return next;
    });
  };

  const renderPickerCalendarDays = () => {
    const year = pickerCalendarMonth.getFullYear();
    const month = pickerCalendarMonth.getMonth();
    const firstDay = new Date(year, month, 1).getDay();
    const daysInMonth = new Date(year, month + 1, 0).getDate();
    const today = new Date();
    const todayStr = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;

    const cells: React.ReactNode[] = [];

    for (let i = 0; i < firstDay; i++) {
      cells.push(<div key={`empty-${i}`} className="h-8" />);
    }

    for (let day = 1; day <= daysInMonth; day++) {
      const dateStr = `${year}-${String(month + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
      const isSelected = selectedSpecificDates.includes(dateStr);
      const isToday = dateStr === todayStr;

      cells.push(
        <button
          key={dateStr}
          type="button"
          onClick={() => toggleSpecificDate(dateStr)}
          className={`h-8 rounded-lg text-xs font-bold transition-all flex flex-col items-center justify-center relative ${
            isSelected
              ? 'bg-purple-600 text-white font-black shadow-md shadow-purple-600/30 ring-2 ring-purple-400 scale-105 z-10'
              : isToday
              ? 'border border-purple-400 text-purple-600 dark:text-purple-400 hover:bg-purple-50 dark:hover:bg-purple-950/40'
              : 'hover:bg-gray-100 dark:hover:bg-dark-bg text-gray-700 dark:text-gray-300'
          }`}
          title={`${dateStr} (${getChineseWeekday(dateStr)})`}
        >
          <span>{day}</span>
          {isSelected && (
            <span className="absolute bottom-0.5 w-1 h-1 rounded-full bg-white" />
          )}
        </button>
      );
    }

    return cells;
  };

  const [startTime, setStartTime] = useState<string>('09:00');

  const WEEKDAY_OPTIONS = [
    { label: '一', value: 1 },
    { label: '二', value: 2 },
    { label: '三', value: 3 },
    { label: '四', value: 4 },
    { label: '五', value: 5 },
    { label: '六', value: 6 },
    { label: '日', value: 0 },
  ];

  const toggleWeekday = (day: number) => {
    setSelectedWeekdays(prev => {
      if (prev.includes(day)) {
        if (prev.length <= 1) return prev; // Keep at least one day selected
        return prev.filter(d => d !== day);
      } else {
        return [...prev, day].sort((a, b) => (a === 0 ? 7 : a) - (b === 0 ? 7 : b));
      }
    });
  };
  const [endTime, setEndTime] = useState<string>('10:00');
  const [baseDuration, setBaseDuration] = useState<number>(1.0);
  const [mealBreakDuration, setMealBreakDuration] = useState<number>(0);

  // Main tutor fields
  const [mainTutorId, setMainTutorId] = useState<string>('');
  const [mainTutorRate, setMainTutorRate] = useState<number>(120);
  const [mainTutorHourSubsidy, setMainTutorHourSubsidy] = useState<number>(0);
  const [mainTutorRateSubsidy, setMainTutorRateSubsidy] = useState<number>(0);
  const [mainTutorExtraSubsidy, setMainTutorExtraSubsidy] = useState<number>(0);
  const [mainTutorSubsidyReason, setMainTutorSubsidyReason] = useState<string>('');
  const [useMainTieredRate, setUseMainTieredRate] = useState<boolean>(false);
  const [mainRateTiers, setMainRateTiers] = useState<RateTier[]>([]);

  // Assistant tutor fields (Supports multiple assistant tutors)
  const [assistantTutorsList, setAssistantTutorsList] = useState<AssistantTutorConfig[]>([]);

  // Legacy fallback states
  const [assistantTutorId, setAssistantTutorId] = useState<string>('');
  const [assistantTutorRate, setAssistantTutorRate] = useState<number>(80);
  const [assistantTutorHourSubsidy, setAssistantTutorHourSubsidy] = useState<number>(0);
  const [assistantTutorRateSubsidy, setAssistantTutorRateSubsidy] = useState<number>(0);
  const [assistantTutorExtraSubsidy, setAssistantTutorExtraSubsidy] = useState<number>(0);
  const [assistantTutorSubsidyReason, setAssistantTutorSubsidyReason] = useState<string>('');
  const [useAssistantTieredRate, setUseAssistantTieredRate] = useState<boolean>(false);
  const [assistantRateTiers, setAssistantRateTiers] = useState<RateTier[]>([]);

  // Helpers for managing multiple assistant tutors in course form
  const handleAddAssistantTutorSlot = () => {
    setAssistantTutorsList(prev => [
      ...prev,
      {
        id: 'asst_' + Date.now() + '_' + Math.random().toString(36).substr(2, 4),
        tutor_id: '',
        rate: 80,
        hour_subsidy: 0,
        rate_subsidy: 0,
        extra_subsidy: 0,
        subsidy_reason: '',
        status: 'vacant',
        rate_tiers: [],
        use_tiered_rate: false
      }
    ]);
  };

  const handleUpdateAssistantTutorSlot = (index: number, updates: Partial<AssistantTutorConfig>) => {
    setAssistantTutorsList(prev => prev.map((item, idx) => idx === index ? { ...item, ...updates } : item));
  };

  const handleRemoveAssistantTutorSlot = (index: number) => {
    setAssistantTutorsList(prev => prev.filter((_, idx) => idx !== index));
  };

  // Helpers for managing special rate tiers
  const handleAddMainRateTier = () => {
    setMainRateTiers(prev => [...prev, { hours: 1, rate: 150 }]);
  };
  const handleUpdateMainRateTier = (index: number, field: keyof RateTier, value: any) => {
    setMainRateTiers(prev => prev.map((item, idx) => idx === index ? { ...item, [field]: value } : item));
  };
  const handleRemoveMainRateTier = (index: number) => {
    setMainRateTiers(prev => prev.filter((_, idx) => idx !== index));
  };

  const handleAddAssistantRateTier = () => {
    setAssistantRateTiers(prev => [...prev, { hours: 1, rate: 100 }]);
  };
  const handleUpdateAssistantRateTier = (index: number, field: keyof RateTier, value: any) => {
    setAssistantRateTiers(prev => prev.map((item, idx) => idx === index ? { ...item, [field]: value } : item));
  };
  const handleRemoveAssistantRateTier = (index: number) => {
    setAssistantRateTiers(prev => prev.filter((_, idx) => idx !== index));
  };

  // Selected session popup details
  const [selectedSession, setSelectedSession] = useState<SchoolCourseSession | null>(null);
  const [isRescheduleMode, setIsRescheduleMode] = useState<boolean>(false);
  const [rescheduleDate, setRescheduleDate] = useState<string>('');
  const [rescheduleStartTime, setRescheduleStartTime] = useState<string>('');
  const [rescheduleEndTime, setRescheduleEndTime] = useState<string>('');
  const [rescheduleDuration, setRescheduleDuration] = useState<number>(1);
  const [rescheduleMealBreak, setRescheduleMealBreak] = useState<number>(0);

  // Single Session Salary Override State
  const [editingSessionSalaryRole, setEditingSessionSalaryRole] = useState<'main' | 'assistant' | null>(null);
  const [editingSessionSalaryAsstIndex, setEditingSessionSalaryAsstIndex] = useState<number>(0);
  const [sessionSalaryForm, setSessionSalaryForm] = useState<{
    rate: number;
    hour_subsidy: number;
    rate_subsidy: number;
    extra_subsidy: number;
    subsidy_reason: string;
    use_tiered_rate: boolean;
    rate_tiers: RateTier[];
  }>({
    rate: 0,
    hour_subsidy: 0,
    rate_subsidy: 0,
    extra_subsidy: 0,
    subsidy_reason: '',
    use_tiered_rate: false,
    rate_tiers: []
  });

  // Payroll Statistics Modal State
  const [isPayrollModalOpen, setIsPayrollModalOpen] = useState<boolean>(false);
  const [payrollMonth, setPayrollMonth] = useState<string>(
    `${new Date().getFullYear()}-${String(new Date().getMonth() + 1).padStart(2, '0')}`
  );
  const [payrollActiveTab, setPayrollActiveTab] = useState<string>('all');

  // Email School Course Payroll Report Modal State
  const [isSendPayrollEmailModalOpen, setIsSendPayrollEmailModalOpen] = useState<boolean>(false);
  const [emailPayrollMonth, setEmailPayrollMonth] = useState<string>(
    `${new Date().getFullYear()}-${String(new Date().getMonth() + 1).padStart(2, '0')}`
  );
  const [customResendApiKey, setCustomResendApiKey] = useState<string>(() => {
    return localStorage.getItem('resend_api_key') || '';
  });
  const [selectedTutorIdsForPayrollEmail, setSelectedTutorIdsForPayrollEmail] = useState<string[]>([]);
  const [isSendingPayrollEmails, setIsSendingPayrollEmails] = useState<boolean>(false);
  const [payrollEmailResult, setPayrollEmailResult] = useState<{
    sentCount: number;
    failedCount: number;
    details: Array<{ tutorName: string; email: string; success: boolean; error?: string }>;
  } | null>(null);

  // Auto School Course Payroll Reminder Settings
  const [autoSchoolPayrollEnabled, setAutoSchoolPayrollEnabled] = useState<boolean>(() => {
    return localStorage.getItem('auto_school_payroll_reminder_enabled') === 'true';
  });
  const [autoSchoolPayrollDay, setAutoSchoolPayrollDay] = useState<string>(() => {
    return localStorage.getItem('auto_school_payroll_reminder_day') || '28';
  });
  const [autoSchoolPayrollTime, setAutoSchoolPayrollTime] = useState<string>(() => {
    return localStorage.getItem('auto_school_payroll_reminder_time') || '20:00';
  });

  useEffect(() => {
    fetch('/api/auto-reminder-settings')
      .then(res => res.json())
      .then(data => {
        if (data && data.autoSchoolPayrollReminder) {
          if (data.autoSchoolPayrollReminder.enabled !== undefined) setAutoSchoolPayrollEnabled(data.autoSchoolPayrollReminder.enabled);
          if (data.autoSchoolPayrollReminder.day) setAutoSchoolPayrollDay(String(data.autoSchoolPayrollReminder.day));
          if (data.autoSchoolPayrollReminder.time) setAutoSchoolPayrollTime(data.autoSchoolPayrollReminder.time);
        }
        if (data && data.resendApiKey && !customResendApiKey) {
          setCustomResendApiKey(data.resendApiKey);
        }
      })
      .catch(err => console.warn('Failed to load auto reminder settings from server:', err));
  }, []);

  const [isTestingAutoPayrollSend, setIsTestingAutoPayrollSend] = useState<boolean>(false);

  const handleTestAutoSchoolPayrollSendNow = useCallback(async () => {
    setIsTestingAutoPayrollSend(true);
    try {
      const resp = await fetch('/api/trigger-auto-reminder-now', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          type: 'school_payroll',
          customResendApiKey: customResendApiKey.trim() || undefined
        })
      });
      const data = await resp.json();
      if (!resp.ok || data.error) {
        notify(`測試自動發送失敗: ${data.error || '伺服器錯誤'}`, 'error');
      } else {
        notify(`測試自動觸發成功！已成功發送 ${data.sentCount || 0} 封到校支薪報告提醒 Email。`, 'success');
        if (data.details) {
          setPayrollEmailResult(data);
        }
      }
    } catch (err: any) {
      notify(`測試發送異常: ${err.message || '連線失敗'}`, 'error');
    } finally {
      setIsTestingAutoPayrollSend(false);
    }
  }, [customResendApiKey, notify]);

  // Shortcut for Current Month & Last Month
  const setCurrentMonthForPayrollEmail = useCallback(() => {
    const now = new Date();
    const y = now.getFullYear();
    const m = String(now.getMonth() + 1).padStart(2, '0');
    setEmailPayrollMonth(`${y}-${m}`);
  }, []);

  const setLastMonthForPayrollEmail = useCallback(() => {
    const now = new Date();
    now.setMonth(now.getMonth() - 1);
    const y = now.getFullYear();
    const m = String(now.getMonth() + 1).padStart(2, '0');
    setEmailPayrollMonth(`${y}-${m}`);
  }, []);

  const handleSaveAutoSchoolPayrollSetting = useCallback(async () => {
    localStorage.setItem('auto_school_payroll_reminder_enabled', autoSchoolPayrollEnabled ? 'true' : 'false');
    localStorage.setItem('auto_school_payroll_reminder_day', autoSchoolPayrollDay);
    localStorage.setItem('auto_school_payroll_reminder_time', autoSchoolPayrollTime);

    try {
      const response = await fetch('/api/auto-reminder-settings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          resendApiKey: customResendApiKey.trim() || undefined,
          autoSchoolPayrollReminder: {
            enabled: autoSchoolPayrollEnabled,
            day: autoSchoolPayrollDay,
            time: autoSchoolPayrollTime
          }
        })
      });
      if (!response.ok) {
        const wait = Number(response.headers.get('Retry-After'));
        const seconds = Number.isFinite(wait) && wait > 0 ? Math.min(300, Math.ceil(wait)) : 60;
        notify(response.status === 429
          ? `請求過於頻密，設定尚未儲存；請於 ${seconds} 秒後再試。`
          : `伺服器未確認設定（HTTP ${response.status}），請稍後重試。`, 'error');
        return;
      }
    } catch {
      notify('連線中斷，未能確認設定是否已同步；請重新讀取伺服器設定後再操作。', 'error');
      return;
    }

    if (autoSchoolPayrollEnabled) {
      notify(`已成功設定並同步至伺服器！系統將於每月【${autoSchoolPayrollDay} 號 ${autoSchoolPayrollTime}】由背景服務自動傳送當月到校課程支薪報告給需支薪導師。`, 'success');
    } else {
      notify('每月自動到校課程支薪報告提醒功能已關閉。', 'info');
    }
  }, [autoSchoolPayrollEnabled, autoSchoolPayrollDay, autoSchoolPayrollTime, customResendApiKey, notify]);

  // Compute tutors with payroll in selected email month
  const activeTutorsInEmailMonth = useMemo(() => {
    const monthSessions = sessions.filter(s => s.session_date?.startsWith(emailPayrollMonth));
    const tutorMap = new Map<string, { tutor: User; sessionCount: number; signedInCount: number; totalPay: number; totalHours: number }>();

    monthSessions.forEach(s => {
      if (s.main_tutor_id) {
        const mainTutor = users.find(u => u.id === s.main_tutor_id);
        if (mainTutor) {
          const calc = calculateTutorPayment(
            s.base_duration,
            s.main_tutor_rate || 0,
            s.main_tutor_hour_subsidy || 0,
            s.main_tutor_rate_subsidy || 0,
            s.main_tutor_extra_subsidy || 0,
            s.meal_break_duration || 0,
            s.main_tutor_rate_tiers
          );
          const existing = tutorMap.get(mainTutor.id) || { tutor: mainTutor, sessionCount: 0, signedInCount: 0, totalPay: 0, totalHours: 0 };
          existing.sessionCount += 1;
          if (s.is_checked_in) existing.signedInCount += 1;
          existing.totalPay += calc.total;
          existing.totalHours += calc.finalHours;
          tutorMap.set(mainTutor.id, existing);
        }
      }

      const asstList = getAssistantTutors(s);
      asstList.forEach(a => {
        if (a.tutor_id) {
          const asstTutor = users.find(u => u.id === a.tutor_id);
          if (asstTutor) {
            const calc = calculateTutorPayment(
              s.base_duration,
              a.rate || s.assistant_tutor_rate || 0,
              a.hour_subsidy || s.assistant_tutor_hour_subsidy || 0,
              a.rate_subsidy || s.assistant_tutor_rate_subsidy || 0,
              a.extra_subsidy || s.assistant_tutor_extra_subsidy || 0,
              s.meal_break_duration || 0,
              a.rate_tiers || s.assistant_tutor_rate_tiers
            );
            const existing = tutorMap.get(asstTutor.id) || { tutor: asstTutor, sessionCount: 0, signedInCount: 0, totalPay: 0, totalHours: 0 };
            existing.sessionCount += 1;
            if (s.is_checked_in) existing.signedInCount += 1;
            existing.totalPay += calc.total;
            existing.totalHours += calc.finalHours;
            tutorMap.set(asstTutor.id, existing);
          }
        }
      });
    });

    return Array.from(tutorMap.values());
  }, [sessions, emailPayrollMonth, users]);

  // Auto-select all active tutors when modal opens or active tutors list changes
  useEffect(() => {
    if (isSendPayrollEmailModalOpen) {
      setSelectedTutorIdsForPayrollEmail(activeTutorsInEmailMonth.map(item => item.tutor.id));
    }
  }, [isSendPayrollEmailModalOpen, activeTutorsInEmailMonth]);

  const handleSendSchoolPayrollEmails = async () => {
    if (selectedTutorIdsForPayrollEmail.length === 0) {
      notify('請先選擇至少一位需發送支薪報告的導師', 'warning');
      return;
    }

    if (customResendApiKey) {
      localStorage.setItem('resend_api_key', customResendApiKey);
    }

    setIsSendingPayrollEmails(true);
    setPayrollEmailResult(null);

    const monthSessions = sessions.filter(s => s.session_date?.startsWith(emailPayrollMonth));

    const payloadPayrolls = selectedTutorIdsForPayrollEmail.map(tutorId => {
      const tutor = users.find(u => u.id === tutorId);
      if (!tutor) return null;

      const tutorSessions = monthSessions.filter(s =>
        s.main_tutor_id === tutor.id ||
        s.assistant_tutor_id === tutor.id ||
        getAssistantTutors(s).some(a => a.tutor_id === tutor.id)
      ).sort((a, b) => {
        const dateCompare = (a.session_date || '').localeCompare(b.session_date || '');
        if (dateCompare !== 0) return dateCompare;
        return (a.start_time || '').localeCompare(b.start_time || '');
      });

      let totalPay = 0;
      let totalHours = 0;
      let checkedInCount = 0;

      const sessionItems = tutorSessions.map(session => {
        const isMain = session.main_tutor_id === tutor.id;
        const targetAsst = !isMain ? getAssistantTutors(session).find(a => a.tutor_id === tutor.id) : null;

        const duration = session.base_duration || 1.0;
        const mealBreak = session.meal_break_duration || 0;
        const rate = isMain ? (session.main_tutor_rate || 0) : (targetAsst?.rate || session.assistant_tutor_rate || 0);
        const hrSub = isMain ? (session.main_tutor_hour_subsidy || 0) : (targetAsst?.hour_subsidy || session.assistant_tutor_hour_subsidy || 0);
        const rateSub = isMain ? (session.main_tutor_rate_subsidy || 0) : (targetAsst?.rate_subsidy || session.assistant_tutor_rate_subsidy || 0);
        const extraSub = isMain ? (session.main_tutor_extra_subsidy || 0) : (targetAsst?.extra_subsidy || session.assistant_tutor_extra_subsidy || 0);
        const rateTiers = isMain ? session.main_tutor_rate_tiers : (targetAsst?.rate_tiers || session.assistant_tutor_rate_tiers);

        const calc = calculateTutorPayment(duration, rate, hrSub, rateSub, extraSub, mealBreak, rateTiers);

        totalPay += calc.total;
        totalHours += calc.finalHours;
        if (session.is_checked_in) checkedInCount++;

        const reason = isMain ? (session.main_tutor_subsidy_reason || '') : (targetAsst?.subsidy_reason || session.assistant_tutor_subsidy_reason || '');

        return {
          sessionDate: session.session_date,
          courseName: session.course_name,
          roleText: isMain ? '主教' : '助教',
          timeSlot: `${session.start_time} - ${session.end_time}`,
          hours: Number(calc.finalHours.toFixed(1)),
          rate: rate,
          hourSubsidy: hrSub,
          rateSubsidy: rateSub,
          extraSubsidy: extraSub,
          subsidyReason: reason,
          isTiered: !!calc.isTiered,
          rateTiersText: calc.isTiered ? calc.rateTiers?.map(t => `${t.hours}h@$${t.rate}`).join(' + ') : '',
          isCheckedIn: !!session.is_checked_in,
          calculatedPay: calc.total
        };
      });

      return {
        tutorId: tutor.id,
        tutorName: tutor.fullName || tutor.username,
        email: tutor.email || '',
        sessions: sessionItems,
        totalPay,
        totalHours: Number(totalHours.toFixed(1)),
        checkedInCount,
        totalCount: tutorSessions.length
      };
    }).filter(Boolean);

    try {
      const response = await fetch('/api/send-school-payroll-emails', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          month: emailPayrollMonth,
          payrolls: payloadPayrolls,
          customResendApiKey: customResendApiKey || undefined
        })
      });

      const data = await response.json();

      if (!response.ok) {
        throw new Error(data.error || '發送失敗');
      }

      setPayrollEmailResult(data);
      notify(`發送完成！成功: ${data.sentCount} 封，失敗: ${data.failedCount} 封`, data.failedCount === 0 ? 'success' : 'warning');
    } catch (err: any) {
      console.error(err);
      notify(err.message || '發送郵件時發生錯誤', 'error');
    } finally {
      setIsSendingPayrollEmails(false);
    }
  };

  // WhatsApp Message Generation State & Helpers
  const [isWhatsappModalOpen, setIsWhatsappModalOpen] = useState<boolean>(false);
  const [whatsappModalTitle, setWhatsappModalTitle] = useState<string>('WhatsApp 群組招募訊息');
  const [whatsappText, setWhatsappText] = useState<string>('');

  const formatSingleSessionWhatsApp = useCallback((s: SchoolCourseSession) => {
    const dateObj = new Date(s.session_date);
    const weekdayNames = ['週日', '週一', '週二', '週三', '週四', '週五', '週六'];
    const dayOfWeek = !isNaN(dateObj.getTime()) ? weekdayNames[dateObj.getDay()] : '';

    const mainVacant = s.main_tutor_status === 'vacant' || !s.main_tutor_id;
    const assts = getAssistantTutors(s);
    const vacantAssts = assts.map((a, idx) => ({ ...a, idx })).filter(a => (a.status === 'vacant' || !a.tutor_id) && a.status !== 'not_needed');

    let rolesText = '';

    if (mainVacant) {
      const calc = calculateTutorPayment(
        s.base_duration || 1.0,
        s.main_tutor_rate || 0,
        s.main_tutor_hour_subsidy || 0,
        s.main_tutor_rate_subsidy || 0,
        s.main_tutor_extra_subsidy || 0,
        s.meal_break_duration || 0,
        s.main_tutor_rate_tiers
      );

      let rateDetail = '';
      if (calc.isTiered && calc.rateTiers) {
        rateDetail = calc.rateTiers.map((t, i) => `${t.label || `段落${i+1}`}: $${t.rate}/h (${t.hours}h)`).join(' + ');
      } else {
        rateDetail = `$${calc.finalRate}/h`;
      }

      let subsidyInfo = '';
      if (s.main_tutor_extra_subsidy) {
        subsidyInfo += ` (含加貼金 +$${s.main_tutor_extra_subsidy})`;
      }
      if (s.main_tutor_subsidy_reason) {
        subsidyInfo += ` [原因: ${s.main_tutor_subsidy_reason}]`;
      }

      rolesText += `• 主教 (Main Tutor)：HK$ ${Math.round(calc.total)} (${rateDetail}${subsidyInfo})\n`;
    }

    vacantAssts.forEach((asst) => {
      const calc = calculateTutorPayment(
        s.base_duration || 1.0,
        asst.rate || 0,
        asst.hour_subsidy || 0,
        asst.rate_subsidy || 0,
        asst.extra_subsidy || 0,
        s.meal_break_duration || 0,
        asst.rate_tiers
      );

      let rateDetail = '';
      if (calc.isTiered && calc.rateTiers) {
        rateDetail = calc.rateTiers.map((t, i) => `${t.label || `段落${i+1}`}: $${t.rate}/h (${t.hours}h)`).join(' + ');
      } else {
        rateDetail = `$${calc.finalRate}/h`;
      }

      let subsidyInfo = '';
      if (asst.extra_subsidy) {
        subsidyInfo += ` (含加貼金 +$${asst.extra_subsidy})`;
      }
      if (asst.subsidy_reason) {
        subsidyInfo += ` [原因: ${asst.subsidy_reason}]`;
      }

      rolesText += `• 助教 #${asst.idx + 1} (Assistant Tutor)：HK$ ${Math.round(calc.total)} (${rateDetail}${subsidyInfo})\n`;
    });

    if (!rolesText) {
      rolesText = '• 需求崗位：招募代課/補堂導師 (請洽校長查詢)\n';
    }

    let mealBreakText = '';
    if (s.meal_break_duration && s.meal_break_duration > 0) {
      mealBreakText = `🍱 飯鐘扣減：${s.meal_break_duration} 小時 (淨計薪時間: ${Math.max(0, s.base_duration - s.meal_break_duration)} 小時)\n`;
    }

    return `📣 【到校課程代課/補堂招募】
📌 課程名稱：${s.course_name}
📅 課堂日期：${s.session_date}${dayOfWeek ? ` (${dayOfWeek})` : ''}
⏰ 上課時間：${s.start_time} - ${s.end_time} (共 ${s.base_duration} 小時)
${mealBreakText}💼 招募空缺與薪資：
${rolesText}👉 有意認領之導師請回覆訊息或於系統「公共代課專區」按鈕進行認領！`;
  }, []);

  const openWhatsappModalForSession = useCallback((session: SchoolCourseSession) => {
    setWhatsappModalTitle(`WhatsApp 招募訊息 - ${session.course_name}`);
    setWhatsappText(formatSingleSessionWhatsApp(session));
    setIsWhatsappModalOpen(true);
  }, [formatSingleSessionWhatsApp]);

  const openWhatsappModalForBatch = useCallback((sessionList: SchoolCourseSession[]) => {
    if (sessionList.length === 0) {
      notify('目前公眾池暫無任何空缺課堂！', 'warning');
      return;
    }
    setWhatsappModalTitle(`WhatsApp 招募訊息 - 彙總 (${sessionList.length} 堂公眾池空缺)`);
    
    let combined = `📣 【到校課程 - 公共代課/補堂招募彙總】\n目前共有 ${sessionList.length} 堂課堂需要在 WhatsApp 群組招募導師認領：\n\n`;
    sessionList.forEach((s, idx) => {
      combined += `============ 【課堂 #${idx + 1}】 ============\n`;
      combined += formatSingleSessionWhatsApp(s);
      combined += `\n\n`;
    });
    combined += `👉 有意認領之導師請回覆訊息或於系統「公共代課專區」認領，先到先得！`;
    
    setWhatsappText(combined);
    setIsWhatsappModalOpen(true);
  }, [formatSingleSessionWhatsApp, notify]);

  // Master Share Public Course Link Modal State
  const [isShareLinkModalOpen, setIsShareLinkModalOpen] = useState<boolean>(false);
  const [shareCourseId, setShareCourseId] = useState<string>('');
  const [shareStartDate, setShareStartDate] = useState<string>('');
  const [shareEndDate, setShareEndDate] = useState<string>('');

  const handleCopyPublicCourseLink = (cId: string, cName?: string, sDate?: string, eDate?: string) => {
    const targetCourse = courses.find(c => c.id === cId);
    const name = cName || targetCourse?.course_name || '該課程';
    
    const params = new URLSearchParams();
    params.set('public_course', cId);
    if (sDate) params.set('start_date', sDate);
    if (eDate) params.set('end_date', eDate);

    const url = `${window.location.origin}${window.location.pathname}?${params.toString()}`;

    let dateInfo = '';
    if (sDate || eDate) {
      dateInfo = ` (日期範圍: ${sDate || '始'} 至 ${eDate || '終'})`;
    }
    
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(url).then(() => {
        notify(`已成功複製《${name}》${dateInfo} 學校負責人免登入監察連結！`, 'success');
      }).catch(() => {
        showModal({
          title: "🔗 學校負責人免登入監察連結",
          message: `請複製以下專用連結並發送給學校負責人，無須登入即可檢視《${name}》${dateInfo} 的教學進度與照片：\n\n${url}`,
          confirmLabel: "確定",
          hideCancel: true,
          onConfirm: () => true
        });
      });
    } else {
      showModal({
        title: "🔗 學校負責人免登入監察連結",
        message: `請複製以下專用連結並發送給學校負責人，無須登入即可檢視《${name}》${dateInfo} 的教學進度與照片：\n\n${url}`,
        confirmLabel: "確定",
        hideCancel: true,
        onConfirm: () => true
      });
    }
  };

  // Master Progress Report & Photos Viewer State
  const [isProgressReportModalOpen, setIsProgressReportModalOpen] = useState<boolean>(false);
  const [progressCourseId, setProgressCourseId] = useState<string>('');
  const [progressStartDate, setProgressStartDate] = useState<string>(() => {
    const now = new Date();
    const firstDay = new Date(now.getFullYear(), now.getMonth(), 1);
    return firstDay.toISOString().split('T')[0];
  });
  const [progressEndDate, setProgressEndDate] = useState<string>(() => {
    const now = new Date();
    const lastDay = new Date(now.getFullYear(), now.getMonth() + 2, 0);
    return lastDay.toISOString().split('T')[0];
  });
  const [progressViewMode, setProgressViewMode] = useState<'timeline' | 'gallery'>('timeline');
  const [progressFilterOnlyWithContent, setProgressFilterOnlyWithContent] = useState<boolean>(false);
  const [progressSearchText, setProgressSearchText] = useState<string>('');

  // Progress Report Data Computations
  const selectedProgressCourse = useMemo(() => {
    return courses.find(c => c.id === progressCourseId);
  }, [courses, progressCourseId]);

  const filteredProgressSessions = useMemo(() => {
    if (!progressCourseId) return [];
    
    return sessions.filter(s => {
      if (s.course_id !== progressCourseId) return false;
      if (progressStartDate && s.session_date < progressStartDate) return false;
      if (progressEndDate && s.session_date > progressEndDate) return false;
      
      if (progressFilterOnlyWithContent) {
        const subList = parseSubSessions(s.progress_note, s.progress_photos);
        const hasNote = subList.some(sub => sub.note && sub.note.trim().length > 0);
        const hasPhotos = s.progress_photos && s.progress_photos.length > 0;
        if (!hasNote && !hasPhotos) return false;
      }
      
      if (progressSearchText.trim()) {
        const query = progressSearchText.toLowerCase();
        const mainTutorName = (users.find(u => u.id === s.main_tutor_id)?.fullName || s.main_tutor_id || '').toLowerCase();
        const asstTutorNames = getAssistantTutors(s).map(a => (users.find(u => u.id === a.tutor_id)?.fullName || a.tutor_id || '').toLowerCase()).join(' ');
        const subList = parseSubSessions(s.progress_note, s.progress_photos);
        const noteText = subList.map(sub => `${sub.title} ${sub.note}`).join(' ').toLowerCase();
        const dateStr = (s.session_date || '').toLowerCase();
        
        if (!mainTutorName.includes(query) && !asstTutorNames.includes(query) && !noteText.includes(query) && !dateStr.includes(query)) {
          return false;
        }
      }
      
      return true;
    }).sort((a, b) => a.session_date.localeCompare(b.session_date));
  }, [sessions, progressCourseId, progressStartDate, progressEndDate, progressFilterOnlyWithContent, progressSearchText, users]);

  const progressStats = useMemo(() => {
    let checkedInCount = 0;
    let withNoteCount = 0;
    let totalPhotos = 0;
    
    filteredProgressSessions.forEach(s => {
      if (s.is_checked_in) checkedInCount++;
      const subList = parseSubSessions(s.progress_note, s.progress_photos);
      if (subList.some(sub => sub.note && sub.note.trim().length > 0)) withNoteCount++;
      if (s.progress_photos && s.progress_photos.length > 0) {
        totalPhotos += s.progress_photos.length;
      }
    });

    return {
      totalSessions: filteredProgressSessions.length,
      checkedInCount,
      withNoteCount,
      totalPhotos
    };
  }, [filteredProgressSessions]);

  const progressGalleryPhotos = useMemo(() => {
    const list: Array<{
      photoUrl: string;
      sessionDate: string;
      startTime: string;
      endTime: string;
      courseName: string;
      mainTutorName: string;
      note?: string;
      checkedInTutorName?: string;
    }> = [];

    filteredProgressSessions.forEach(s => {
      if (s.progress_photos && s.progress_photos.length > 0) {
        const mainTutor = users.find(u => u.id === s.main_tutor_id);
        const mainTutorName = mainTutor?.fullName || s.main_tutor_id || '未指派';
        s.progress_photos.forEach(photoUrl => {
          list.push({
            photoUrl,
            sessionDate: s.session_date,
            startTime: s.start_time,
            endTime: s.end_time,
            courseName: s.course_name,
            mainTutorName,
            note: s.progress_note,
            checkedInTutorName: s.check_in_tutor_name
          });
        });
      }
    });

    return list;
  }, [filteredProgressSessions, users]);

  // Check-In & Lesson Progress Modal State
  const [isCheckInModalOpen, setIsCheckInModalOpen] = useState<boolean>(false);
  const [checkInSession, setCheckInSession] = useState<SchoolCourseSession | null>(null);
  const [checkInNote, setCheckInNote] = useState<string>('');
  const [checkInPhotos, setCheckInPhotos] = useState<string[]>([]);
  const [checkInSubSessions, setCheckInSubSessions] = useState<SubSessionBlock[]>([]);
  const [photoUpload, setPhotoUpload] = useState<{
    subId: string; total: number; processed: number;
    files: ('waiting' | 'uploading' | 'uploaded' | 'unconfirmed')[];
  } | null>(null);
  const [photoUploadNotice, setPhotoUploadNotice] = useState<{
    subId: string; total: number; uploaded: number; unconfirmed: { index: number; reason: string }[];
  } | null>(null);
  const photoBatch = useRef<AbortController | null>(null);
  const checkInGeneration = useRef(0);
  const checkInSaving = useRef(false);
  useEffect(() => () => {
    checkInGeneration.current += 1;
    const batch = photoBatch.current;
    photoBatch.current = null;
    batch?.abort();
  }, []);
  const [checkInActiveTab, setCheckInActiveTab] = useState<'submit' | 'history'>('submit');
  const [previewPhotoUrl, setPreviewPhotoUrl] = useState<string | null>(null);
  const [isSubmittingCheckIn, setIsSubmittingCheckIn] = useState<boolean>(false);
  const [submitProgress, setSubmitProgress] = useState<number>(0);
  const isUploadingPhoto = photoUpload !== null;
  const photoUploadStatus = photoUpload
    ? `正在上載第 ${Math.min(photoUpload.processed + 1, photoUpload.total)} / ${photoUpload.total} 張相片`
    : '';
  const photoUploadPercent = photoUpload ? Math.floor(photoUpload.processed * 100 / photoUpload.total) : 0;

  // 導師選單：所有非離職的導師 / 實習生 / 校長 / 管理員 (僅限總校＋炮台山分校)，按全名排序
  const tutorUsers = useMemo(() => {
    return users.filter(u => {
      if (u.role === UserRole.RESIGNED) return false;
      const isTargetRole = u.role === UserRole.TUTOR || u.role === UserRole.TRAINEE || u.role === UserRole.MASTER || u.role === UserRole.ADMIN;
      if (!isTargetRole) return false;

      // 校長 (MASTER) 或無指定分校者預設允許
      if (u.role === UserRole.MASTER) return true;
      if (!u.branchId) return true;

      const userBranch = branches.find(b => b.id === u.branchId);
      const bId = (u.branchId || '').toLowerCase();
      const bName = userBranch?.name || '';
      const bType = userBranch?.type;

      const isHeadOffice = bId === 'main' || bType === BranchType.MAIN || bName.includes('總校') || bName.includes('MAIN');
      const isFortressHill = bId === 'fortress-hill' || bId === 'fortress_hill' || bName.includes('炮台山') || bName.includes('FORTRESS');

      return isHeadOffice || isFortressHill;
    }).sort((a, b) => {
      const nameA = a.fullName || a.username || '';
      const nameB = b.fullName || b.username || '';
      return nameA.localeCompare(nameB, 'zh-HK', { numeric: true });
    });
  }, [users, branches]);

  // Active tutors with sessions in selected payroll month (includes any user assigned to sessions in payrollMonth)
  const activeTutorsInPayrollMonth = useMemo(() => {
    const assignedTutorIds = new Set<string>();
    sessions.forEach(s => {
      if (s.session_date?.startsWith(payrollMonth)) {
        if (s.main_tutor_id) assignedTutorIds.add(s.main_tutor_id);
        getAssistantTutors(s).forEach(a => {
          if (a.tutor_id) assignedTutorIds.add(a.tutor_id);
        });
        if (s.assistant_tutor_id) assignedTutorIds.add(s.assistant_tutor_id);
      }
    });

    const candidateList = users.filter(u => {
      if (assignedTutorIds.has(u.id)) return true;
      if (u.role === UserRole.RESIGNED) return false;
      return u.role === UserRole.TUTOR || u.role === UserRole.TRAINEE || u.role === UserRole.MASTER || u.role === UserRole.ADMIN;
    });

    return candidateList.filter(tutor => {
      const tutorSessions = sessions.filter(s => 
        s.session_date?.startsWith(payrollMonth) && 
        (s.main_tutor_id === tutor.id || s.assistant_tutor_id === tutor.id || getAssistantTutors(s).some(a => a.tutor_id === tutor.id))
      );
      if (tutorSessions.length === 0) return false;

      let monthPay = 0;
      tutorSessions.forEach(s => {
        const isMain = s.main_tutor_id === tutor.id;
        const targetAsst = !isMain ? getAssistantTutors(s).find(a => a.tutor_id === tutor.id) : null;
        const duration = s.base_duration || 1.0;
        const mealBreak = s.meal_break_duration || 0;
        const rate = isMain ? (s.main_tutor_rate || 0) : (targetAsst?.rate || s.assistant_tutor_rate || 0);
        const hrSub = isMain ? (s.main_tutor_hour_subsidy || 0) : (targetAsst?.hour_subsidy || s.assistant_tutor_hour_subsidy || 0);
        const rateSub = isMain ? (s.main_tutor_rate_subsidy || 0) : (targetAsst?.rate_subsidy || s.assistant_tutor_rate_subsidy || 0);
        const extraSub = isMain ? (s.main_tutor_extra_subsidy || 0) : (targetAsst?.extra_subsidy || s.assistant_tutor_extra_subsidy || 0);
        const rateTiers = isMain ? s.main_tutor_rate_tiers : (targetAsst?.rate_tiers || s.assistant_tutor_rate_tiers);
        const calc = calculateTutorPayment(duration, rate, hrSub, rateSub, extraSub, mealBreak, rateTiers);
        monthPay += calc.total;
      });

      return tutorSessions.length > 0;
    }).sort((a, b) => {
      const nameA = a.fullName || a.username || '';
      const nameB = b.fullName || b.username || '';
      return nameA.localeCompare(nameB, 'zh-HK', { numeric: true });
    });
  }, [users, sessions, payrollMonth]);

  // Prevent background page scrolling when any modal is open
  useEffect(() => {
    const isAnyModalOpen = isFormOpen || !!selectedSession || isPayrollModalOpen || isCheckInModalOpen || !!previewPhotoUrl || isWhatsappModalOpen;
    if (isAnyModalOpen) {
      document.body.style.overflow = 'hidden';
    } else {
      document.body.style.overflow = '';
    }
    return () => {
      document.body.style.overflow = '';
    };
  }, [isFormOpen, selectedSession, isPayrollModalOpen, isCheckInModalOpen, previewPhotoUrl, isWhatsappModalOpen]);

  // Reset active tab to 'all' for Master if selected tutor tab has no sessions in newly selected month
  useEffect(() => {
    if (isMaster && payrollActiveTab !== 'all') {
      const hasSessions = activeTutorsInPayrollMonth.some(t => t.id === payrollActiveTab);
      if (!hasSessions) {
        setPayrollActiveTab('all');
      }
    }
  }, [isMaster, payrollActiveTab, activeTutorsInPayrollMonth]);

  // Main Fetch Logic
  const loadData = useCallback(async (showLoading = true) => {
    const version = ++readVersionRef.current;
    if (showLoading) setLoading(true);
    try {
      // Fetch school courses & sessions via fetchAllSupabaseRows to ensure full pagination coverage
      const [coursesRes, sessionsRes] = await Promise.all([
        fetchAllSupabaseRows('school_courses'),
        fetchAllSupabaseRows('school_course_sessions')
      ]);

      const dbCourses = coursesRes.data || [];
      const dbSessions = sessionsRes.data || [];

      if (coursesRes.error || sessionsRes.error) {
        throw new Error(coursesRes.error?.message || sessionsRes.error?.message || 'Database tables missing or unreachable.');
      }

      const mappedSessions = dbSessions.map(s => {
        const assts = getAssistantTutors(s);
        const isMainVacant = s.main_tutor_status === 'vacant' || !s.main_tutor_id;
        const isAsstNotNeeded = s.assistant_tutor_status === 'not_needed' || s.assistant_tutor_id === 'none' || (assts.length > 0 && assts.every(a => a.status === 'not_needed'));
        const isAsstVacant = !isAsstNotNeeded && assts.some(a => (a.status === 'vacant' || !a.tutor_id) && a.status !== 'not_needed');

        const isCheckedIn = s.is_checked_in === true;
        const checkInTime = s.check_in_time || '';
        const checkInTutorId = s.check_in_tutor_id || '';
        const checkInTutorName = s.check_in_tutor_name || '';
        const progressNote = s.progress_note || '';
        const progressPhotos = s.progress_photos || [];

        return {
          ...s,
          is_checked_in: isCheckedIn,
          check_in_time: checkInTime,
          check_in_tutor_id: checkInTutorId,
          check_in_tutor_name: checkInTutorName,
          progress_note: progressNote,
          progress_photos: progressPhotos,
          main_tutor_status: isMainVacant ? 'vacant' : (s.main_tutor_status || 'assigned'),
          assistant_tutor_status: isAsstNotNeeded ? 'not_needed' : (isAsstVacant ? 'vacant' : (s.assistant_tutor_status || 'assigned')),
          is_public_pool: s.is_public_pool === true || isMainVacant || isAsstVacant
        };
      });

      if (version !== readVersionRef.current) return false;
      setCourses(dbCourses);
      setSessions(mappedSessions);
      setIsUsingOffline(false);
      setHasLoadedData(true);
      setLoadError(null);
      return true;
    } catch (err: any) {
      if (version !== readVersionRef.current) return false;
      console.error(err.message || err);
      setIsUsingOffline(true);
      setLoadError('未能載入最新課程資料。現有資料只供參考，請重新載入成功後再操作。');
      if (showLoading) {
        notify('載入到校課程數據失敗，請確認資料庫狀態或重新整理頁面。', 'error');
      }
      return false;
    } finally {
      if (showLoading && version === readVersionRef.current) setLoading(false);
    }
  }, [notify]);

  useEffect(() => {
    loadData(true);

    const handleUpdate = () => {
      loadData(false);
    };

    window.addEventListener('school-courses-updated', handleUpdate);
    window.addEventListener('icc-page-refresh', handleUpdate);

    return () => {
      readVersionRef.current += 1;
      window.removeEventListener('school-courses-updated', handleUpdate);
      window.removeEventListener('icc-page-refresh', handleUpdate);
    };
  }, [loadData]);

  // Recalculate duration when end_time or start_time changes
  useEffect(() => {
    if (startTime && endTime) {
      const [sh, sm] = startTime.split(':').map(Number);
      const [eh, em] = endTime.split(':').map(Number);
      if (!isNaN(sh) && !isNaN(sm) && !isNaN(eh) && !isNaN(em)) {
        const diffMins = (eh * 60 + em) - (sh * 60 + sm);
        if (diffMins > 0) {
          setBaseDuration(parseFloat((diffMins / 60).toFixed(2)));
        }
      }
    }
  }, [startTime, endTime]);

  // Helper: Generates session dates based on start_date, end_date, recurrence and selected weekdays / specific dates
  const generateSessionDates = (
    start: string,
    end: string,
    rec: 'weekly' | 'single' | 'specific_dates',
    days: number[] = [],
    specificDates: string[] = []
  ): string[] => {
    if (rec === 'specific_dates') {
      return Array.from(new Set(specificDates.filter(Boolean))).sort();
    }
    if (rec === 'single') {
      return start ? [start] : [];
    }

    const dates: string[] = [];
    const startDateObj = new Date(start);
    const endDateObj = new Date(end);

    if (isNaN(startDateObj.getTime())) return [];
    if (isNaN(endDateObj.getTime()) || endDateObj < startDateObj) {
      return [start];
    }

    const targetDays = days.length > 0 ? days : [startDateObj.getDay()];

    const current = new Date(startDateObj);
    while (current <= endDateObj) {
      const dayOfWeek = current.getDay();
      if (targetDays.includes(dayOfWeek)) {
        const year = current.getFullYear();
        const month = String(current.getMonth() + 1).padStart(2, '0');
        const date = String(current.getDate()).padStart(2, '0');
        dates.push(`${year}-${month}-${date}`);
      }
      current.setDate(current.getDate() + 1);
    }
    return dates;
  };

  // Add / Save Course and Sessions
  const handleSaveCourse = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!allowSchoolWrite()) return false;
    if (!courseName.trim()) {
      notify('請輸入課程名稱', 'error');
      return;
    }

    let finalStartDate = startDate;
    let finalEndDate = endDate;
    let generatedDates: string[] = [];

    if (recurrence === 'specific_dates') {
      if (selectedSpecificDates.length === 0) {
        notify('請至少選擇或加入一個指定上課日子', 'error');
        return;
      }
      generatedDates = [...selectedSpecificDates].sort();
      finalStartDate = generatedDates[0];
      finalEndDate = generatedDates[generatedDates.length - 1];
    } else {
      if (!startDate) {
        notify('請設定開始日期', 'error');
        return;
      }
      finalEndDate = recurrence === 'single' ? startDate : endDate;
      if (recurrence === 'weekly' && !finalEndDate) {
        notify('請設定結束日期', 'error');
        return;
      }
      generatedDates = generateSessionDates(startDate, finalEndDate, recurrence, selectedWeekdays);
    }

    if (generatedDates.length === 0) {
      notify('未能生成任何有效課堂日期，請檢查所選日期', 'error');
      return;
    }

    readVersionRef.current += 1; // Earlier reads cannot undo this write/review state.
    setLoading(true);

    const courseId = editingCourseId || courseSaveIdRef.current || 'course_' + Math.random().toString(36).substr(2, 9);
    courseSaveIdRef.current = courseId;

    const finalAssistantTutors: AssistantTutorConfig[] = assistantTutorsList.map((a, i) => ({
      ...a,
      id: a.id || `asst_${i}_${Date.now()}`
    }));

    const primaryAsst = finalAssistantTutors[0];
    const isAsstNotNeeded = finalAssistantTutors.length === 0;

    const courseObj: SchoolCourse = {
      id: courseId,
      course_name: courseName,
      start_date: finalStartDate,
      end_date: finalEndDate,
      recurrence,
      weekdays: recurrence === 'weekly' ? selectedWeekdays : undefined,
      specific_dates: recurrence === 'specific_dates' ? generatedDates : undefined,
      start_time: startTime,
      end_time: endTime,
      base_duration: baseDuration,
      meal_break_duration: Number(mealBreakDuration) || 0,
      main_tutor_id: mainTutorId || null,
      main_tutor_rate: Number(mainTutorRate) || 0,
      main_tutor_hour_subsidy: Number(mainTutorHourSubsidy) || 0,
      main_tutor_rate_subsidy: Number(mainTutorRateSubsidy) || 0,
      main_tutor_extra_subsidy: Number(mainTutorExtraSubsidy) || 0,
      main_tutor_subsidy_reason: mainTutorSubsidyReason || undefined,
      main_tutor_rate_tiers: useMainTieredRate ? mainRateTiers : undefined,
      
      assistant_tutors: finalAssistantTutors,
      assistant_tutor_id: isAsstNotNeeded ? null : (primaryAsst?.tutor_id || null),
      assistant_tutor_status: isAsstNotNeeded ? 'not_needed' : (primaryAsst?.tutor_id ? 'assigned' : 'vacant'),
      assistant_tutor_rate: isAsstNotNeeded ? 0 : (Number(primaryAsst?.rate) || 0),
      assistant_tutor_hour_subsidy: isAsstNotNeeded ? 0 : (Number(primaryAsst?.hour_subsidy) || 0),
      assistant_tutor_rate_subsidy: isAsstNotNeeded ? 0 : (Number(primaryAsst?.rate_subsidy) || 0),
      assistant_tutor_extra_subsidy: isAsstNotNeeded ? 0 : (Number(primaryAsst?.extra_subsidy) || 0),
      assistant_tutor_subsidy_reason: isAsstNotNeeded ? undefined : (primaryAsst?.subsidy_reason || undefined),
      assistant_tutor_rate_tiers: (!isAsstNotNeeded && primaryAsst?.use_tiered_rate) ? primaryAsst?.rate_tiers : undefined,
      
      created_at: getNowTimestamp(),
      created_by: user.fullName || user.username
    };

    // Generate individual sessions
    const sessionObjs: SchoolCourseSession[] = generatedDates.map((date, idx) => {
      const sessionAssts: AssistantTutorConfig[] = finalAssistantTutors.map((a, aIdx) => ({
        ...a,
        id: `${courseId}_session_${idx}_asst_${aIdx}_${Date.now()}`,
        status: a.tutor_id ? 'assigned' : 'vacant'
      }));
      const primarySessAsst = sessionAssts[0];
      const asstVacant = sessionAssts.some(a => (a.status === 'vacant' || !a.tutor_id) && a.status !== 'not_needed');

      return {
        id: `${courseId}_session_${idx}_${Date.now()}`,
        course_id: courseId,
        course_name: courseName,
        session_date: date,
        start_time: startTime,
        end_time: endTime,
        base_duration: baseDuration,
        meal_break_duration: Number(mealBreakDuration) || 0,
        main_tutor_id: mainTutorId || null,
        main_tutor_rate: Number(mainTutorRate) || 0,
        main_tutor_hour_subsidy: Number(mainTutorHourSubsidy) || 0,
        main_tutor_rate_subsidy: Number(mainTutorRateSubsidy) || 0,
        main_tutor_extra_subsidy: Number(mainTutorExtraSubsidy) || 0,
        main_tutor_subsidy_reason: mainTutorSubsidyReason || undefined,
        main_tutor_status: mainTutorId ? 'assigned' : 'vacant',
        main_tutor_rate_tiers: useMainTieredRate ? mainRateTiers : undefined,
        
        assistant_tutors: sessionAssts,
        assistant_tutor_id: primarySessAsst?.tutor_id,
        assistant_tutor_status: isAsstNotNeeded ? 'not_needed' : (primarySessAsst?.tutor_id ? 'assigned' : 'vacant'),
        assistant_tutor_rate: primarySessAsst?.rate || 0,
        assistant_tutor_hour_subsidy: primarySessAsst?.hour_subsidy || 0,
        assistant_tutor_rate_subsidy: primarySessAsst?.rate_subsidy || 0,
        assistant_tutor_extra_subsidy: primarySessAsst?.extra_subsidy || 0,
        assistant_tutor_subsidy_reason: primarySessAsst?.subsidy_reason,
        assistant_tutor_rate_tiers: primarySessAsst?.use_tiered_rate ? primarySessAsst?.rate_tiers : undefined,

        is_public_pool: (!mainTutorId) || asstVacant,
        notes: ''
      };
    });

    {
      try {
        // Specific dates are represented by generated session rows; the
        // deployed school_courses table has no specific_dates column.
        const { assistant_tutor_status, specific_dates, ...dbCoursePayload } = courseObj;

        if (editingCourseId) {
          // Delete old sessions first
          await deleteSchoolRows(supabase, 'school_course_sessions', 'course_id', editingCourseId);
          // Upsert course
          const { error: err1 } = await safeSupabaseUpsert('school_courses', dbCoursePayload);
          if (err1) throw err1;
        } else {
          // Insert course
          const { error: err1 } = await safeSupabaseInsert('school_courses', dbCoursePayload);
          if (err1) throw err1;
        }

        // Insert sessions
        const { error: err2 } = await safeSupabaseInsert('school_course_sessions', sessionObjs);
        if (err2) throw err2;
        readVersionRef.current += 1;

        notify(editingCourseId ? '到校課程及日程修改成功！' : '成功建立新到校課程及生成每週日程！', 'success');
        loadData();
        closeForm();
      } catch (err: any) {
        readVersionRef.current += 1;
        console.error(err);
        handleSupabaseError(err, notify);
        notify('未能確認課程及日程全部儲存成功，表單已保留。請先重新載入並核對伺服器記錄，避免重複建立。', 'error');
        setIsUsingOffline(true);
        setLoadError('課程儲存結果待核對，部分步驟可能已完成。請重新載入檢查伺服器課程及日程，再決定如何處理。');
        return false;
      } finally {
        setLoading(false);
      }
    }
  };

  // Close form resets fields
  const closeForm = () => {
    courseSaveIdRef.current = null;
    setIsFormOpen(false);
    setEditingCourseId(null);
    setCourseName('');
    setStartDate('');
    setEndDate('');
    setRecurrence('weekly');
    setSelectedWeekdays([1]);
    setSelectedSpecificDates([]);
    setSpecificDateInput('');
    setStartTime('09:00');
    setEndTime('10:00');
    setBaseDuration(1.0);
    setMealBreakDuration(0);
    setMainTutorId('');
    setMainTutorRate(120);
    setMainTutorHourSubsidy(0);
    setMainTutorRateSubsidy(0);
    setMainTutorExtraSubsidy(0);
    setMainTutorSubsidyReason('');
    setUseMainTieredRate(false);
    setMainRateTiers([]);
    setAssistantTutorsList([]);
    setAssistantTutorId('none');
    setAssistantTutorRate(80);
    setAssistantTutorHourSubsidy(0);
    setAssistantTutorRateSubsidy(0);
    setAssistantTutorExtraSubsidy(0);
    setAssistantTutorSubsidyReason('');
    setUseAssistantTieredRate(false);
    setAssistantRateTiers([]);
  };

  // Open Edit Form
  const openEditCourse = (course: SchoolCourse) => {
    setEditingCourseId(course.id);
    setCourseName(course.course_name);
    setStartDate(course.start_date);
    setEndDate(course.end_date || '');
    
    if (course.recurrence === 'specific_dates' || (course as any).specific_dates?.length > 0) {
      setRecurrence('specific_dates');
      const courseSessionDates = sessions
        .filter(s => s.course_id === course.id)
        .map(s => s.session_date);
      const specific = (course as any).specific_dates || (course as any).custom_dates || courseSessionDates;
      const sorted = Array.from(new Set((specific || []).filter(Boolean))).sort() as string[];
      setSelectedSpecificDates(sorted);
      if (sorted.length > 0) {
        const d = new Date(sorted[0]);
        if (!isNaN(d.getTime())) setPickerCalendarMonth(d);
      }
    } else {
      setRecurrence(course.recurrence || 'weekly');
      setSelectedSpecificDates([]);
    }

    if (course.weekdays && course.weekdays.length > 0) {
      setSelectedWeekdays(course.weekdays);
    } else if (course.start_date) {
      const d = new Date(course.start_date);
      if (!isNaN(d.getTime())) {
        setSelectedWeekdays([d.getDay()]);
      } else {
        setSelectedWeekdays([1]);
      }
    } else {
      setSelectedWeekdays([1]);
    }
    setStartTime(course.start_time);
    setEndTime(course.end_time);
    setBaseDuration(course.base_duration);
    setMealBreakDuration(course.meal_break_duration || 0);
    setMainTutorId(course.main_tutor_id || '');
    setMainTutorRate(course.main_tutor_rate || 120);
    setMainTutorHourSubsidy(course.main_tutor_hour_subsidy || 0);
    setMainTutorRateSubsidy(course.main_tutor_rate_subsidy || 0);
    setMainTutorExtraSubsidy(course.main_tutor_extra_subsidy || 0);
    setMainTutorSubsidyReason(course.main_tutor_subsidy_reason || '');
    if (course.main_tutor_rate_tiers && course.main_tutor_rate_tiers.length > 0) {
      setUseMainTieredRate(true);
      setMainRateTiers(course.main_tutor_rate_tiers);
    } else {
      setUseMainTieredRate(false);
      setMainRateTiers([]);
    }

    const assts = getAssistantTutors(course);
    setAssistantTutorsList(assts);

    if (assts.length === 0) {
      setAssistantTutorId('none');
    } else {
      setAssistantTutorId(assts[0]?.tutor_id || '');
    }
    setAssistantTutorRate(assts[0]?.rate || 80);
    setAssistantTutorHourSubsidy(assts[0]?.hour_subsidy || 0);
    setAssistantTutorRateSubsidy(assts[0]?.rate_subsidy || 0);
    setAssistantTutorExtraSubsidy(assts[0]?.extra_subsidy || 0);
    setAssistantTutorSubsidyReason(assts[0]?.subsidy_reason || '');
    if (assts[0]?.rate_tiers && assts[0]?.rate_tiers.length > 0) {
      setUseAssistantTieredRate(true);
      setAssistantRateTiers(assts[0]?.rate_tiers);
    } else {
      setUseAssistantTieredRate(false);
      setAssistantRateTiers([]);
    }

    setIsFormOpen(true);
  };

  // Delete Course & Sessions
  const handleDeleteCourse = (courseId: string) => {
    showModal({
      title: '確定刪除此到校課程？',
      message: '這將會連帶刪除此課程生成的所有個別課堂日程，此操作無法復原。',
      type: 'danger',
      onConfirm: async () => {
        if (!allowSchoolWrite()) return false;
        readVersionRef.current += 1; // Earlier reads cannot undo this write/review state.
        setLoading(true);
        {
          try {
            await deleteSchoolRows(supabase, 'school_course_sessions', 'course_id', courseId);
            await deleteSchoolRows(supabase, 'school_courses', 'id', courseId);
            notify('課程及其所有課堂日程已刪除', 'success');
            setSelectedSession(null);
            loadData();
          } catch (err) {
            handleSupabaseError(err, notify);
            return false;
          } finally {
            setLoading(false);
          }
        }
      }
    });
  };

  // Tutor Action: Request Leave (請假)
  const handleRequestLeave = async (session: SchoolCourseSession, isMainTutor: boolean, asstIndex: number = 0) => {
    showModal({
      title: '確定要申請請假/退堂？',
      message: `您正在為「${session.course_name} (${session.session_date})」的【${isMainTutor ? '主教' : '助教'}】崗位申請請假。核准後，此課堂將從您的日程表中抽出，並移至校長審核清單。`,
      type: 'warning',
      onConfirm: async () => {
        if (!allowSchoolWrite()) return false;
        readVersionRef.current += 1; // Earlier reads cannot undo this write/review state.
        setLoading(true);
        try {
          const edit = lessonLeaveEdit(session, isMainTutor, asstIndex);
          const { error } = await safeSupabaseUpdate('school_course_sessions', edit, 'id', session.id);
          if (error) throw error;
          notify('請假申請已提交至總校審核。', 'success');
          setSelectedSession(null);
          loadData();
        } catch (err) {
          handleSupabaseError(err, notify);
          return false;
        } finally {
          setLoading(false);
        }
      }
    });
  };

  // Master Action: Re-assign / Approve Leave (核准請假並指派新導師)
  const handleAssignTutorDirectly = async (
    session: SchoolCourseSession,
    roleType: 'main' | 'assistant',
    targetTutorId: string,
    asstIndex: number = 0
  ) => {
    if (!allowSchoolWrite()) return false;
    readVersionRef.current += 1; // Earlier reads cannot undo this write/review state.
    setLoading(true);
    const updatedSession = { ...session };
    const selectedTutor = tutorUsers.find(u => u.id === targetTutorId);
    
    if (roleType === 'main') {
      updatedSession.main_tutor_id = targetTutorId || null;
      updatedSession.main_tutor_status = targetTutorId ? 'assigned' : 'vacant';
      const parentCourse = courses.find(c => c.id === session.course_id);
      if (parentCourse && (updatedSession.main_tutor_rate === undefined || updatedSession.main_tutor_rate === null)) {
        updatedSession.main_tutor_rate = parentCourse.main_tutor_rate;
        updatedSession.main_tutor_hour_subsidy = parentCourse.main_tutor_hour_subsidy;
        updatedSession.main_tutor_rate_subsidy = parentCourse.main_tutor_rate_subsidy;
        updatedSession.main_tutor_extra_subsidy = parentCourse.main_tutor_extra_subsidy;
        updatedSession.main_tutor_subsidy_reason = parentCourse.main_tutor_subsidy_reason;
        updatedSession.main_tutor_rate_tiers = parentCourse.main_tutor_rate_tiers;
      }
    } else {
      let assts = [...getAssistantTutors(session)];
      if (assts.length === 0 && targetTutorId !== 'none') {
        assts = [{ id: 'asst_0', status: 'vacant', rate: 80 }];
      }
      if (targetTutorId === 'none') {
        if (asstIndex < assts.length) {
          assts[asstIndex].tutor_id = null;
          assts[asstIndex].status = 'not_needed';
        }
      } else {
        if (asstIndex < assts.length) {
          assts[asstIndex].tutor_id = targetTutorId || null;
          assts[asstIndex].status = targetTutorId ? 'assigned' : 'vacant';
          const parentCourse = courses.find(c => c.id === session.course_id);
          if (parentCourse && (assts[asstIndex].rate === undefined || assts[asstIndex].rate === null)) {
            const parentAsst = getAssistantTutors(parentCourse)[asstIndex] || getAssistantTutors(parentCourse)[0];
            if (parentAsst) {
              assts[asstIndex].rate = parentAsst.rate;
              assts[asstIndex].hour_subsidy = parentAsst.hour_subsidy;
              assts[asstIndex].rate_subsidy = parentAsst.rate_subsidy;
              assts[asstIndex].extra_subsidy = parentAsst.extra_subsidy;
              assts[asstIndex].subsidy_reason = parentAsst.subsidy_reason;
              assts[asstIndex].rate_tiers = parentAsst.rate_tiers;
            }
          }
        }
      }
      updatedSession.assistant_tutors = assts;
      if (assts[0]) {
        updatedSession.assistant_tutor_id = assts[0].tutor_id;
        updatedSession.assistant_tutor_status = assts[0].status;
        updatedSession.assistant_tutor_rate = assts[0].rate;
        updatedSession.assistant_tutor_hour_subsidy = assts[0].hour_subsidy;
        updatedSession.assistant_tutor_rate_subsidy = assts[0].rate_subsidy;
        updatedSession.assistant_tutor_extra_subsidy = assts[0].extra_subsidy;
        updatedSession.assistant_tutor_subsidy_reason = assts[0].subsidy_reason;
        updatedSession.assistant_tutor_rate_tiers = assts[0].rate_tiers;
      }
    }

    const mainVacant = updatedSession.main_tutor_status === 'vacant' || !updatedSession.main_tutor_id;
    const currentAssts = getAssistantTutors(updatedSession);
    const asstVacant = currentAssts.some(a => (a.status === 'vacant' || !a.tutor_id) && a.status !== 'not_needed');
    updatedSession.is_public_pool = mainVacant || asstVacant;

    {
      try {
        const { error } = await safeSupabaseUpdate('school_course_sessions', updatedSession, 'id', session.id);
        if (error) throw error;
        notify(`成功指派新導師: ${selectedTutor?.fullName || targetTutorId}`, 'success');
        setSelectedSession(null);
        loadData();
      } catch (err) {
        handleSupabaseError(err, notify);
        return false;
      } finally {
        setLoading(false);
      }
    }
  };

  // Master Action: Push to Public Waiting List (放進補堂 Waiting list)
  const handlePushToPublicPool = async (session: SchoolCourseSession, roleType: 'main' | 'assistant', asstIndex: number = 0) => {
    if (!allowSchoolWrite()) return false;
    readVersionRef.current += 1; // Earlier reads cannot undo this write/review state.
    setLoading(true);
    const updatedSession = { ...session };
    
    if (roleType === 'main') {
      updatedSession.main_tutor_id = null;
      updatedSession.main_tutor_status = 'vacant';
    } else {
      let assts = [...getAssistantTutors(session)];
      if (asstIndex < assts.length) {
        assts[asstIndex].tutor_id = null;
        assts[asstIndex].status = 'vacant';
      }
      updatedSession.assistant_tutors = assts;
      if (assts[0]) {
        updatedSession.assistant_tutor_id = null;
        updatedSession.assistant_tutor_status = 'vacant';
      }
    }
    updatedSession.is_public_pool = true;

    {
      try {
        const { error } = await safeSupabaseUpdate('school_course_sessions', updatedSession, 'id', session.id);
        if (error) throw error;
        notify('課堂已成功放入公共補堂 waiting list，各導師均可自由補位！', 'success');
        setSelectedSession(null);
        openWhatsappModalForSession(updatedSession);
        loadData();
      } catch (err) {
        handleSupabaseError(err, notify);
        return false;
      } finally {
        setLoading(false);
      }
    }
  };

  // Tutor Action: Claim Session / 補位
  const handleClaimSession = async (session: SchoolCourseSession, roleType: 'main' | 'assistant', asstIndex: number = 0) => {
    const isMain = roleType === 'main';
    const assts = getAssistantTutors(session);
    const targetAsst = assts[asstIndex] || assts[0];
    const rate = isMain ? (session.main_tutor_rate || 0) : (targetAsst?.rate || 0);
    const hrSub = isMain ? (session.main_tutor_hour_subsidy || 0) : (targetAsst?.hour_subsidy || 0);
    const rateSub = isMain ? (session.main_tutor_rate_subsidy || 0) : (targetAsst?.rate_subsidy || 0);
    const extraSub = isMain ? (session.main_tutor_extra_subsidy || 0) : (targetAsst?.extra_subsidy || 0);
    const rateTiers = isMain ? session.main_tutor_rate_tiers : targetAsst?.rate_tiers;
    const calc = calculateTutorPayment(session.base_duration || 1.0, rate, hrSub, rateSub, extraSub, session.meal_break_duration || 0, rateTiers);

    showModal({
      title: '確認領取此補堂/代課課堂？',
      message: `您即將領取「${session.course_name} (${session.session_date})」的【${roleType === 'main' ? '主教' : '助教'}】職務，該堂預計薪酬為 $${calc.total} HKD。領取後此課堂將自動加入您的日程表中。`,
      type: 'info',
      onConfirm: async () => {
        if (!allowSchoolWrite()) return false;
        readVersionRef.current += 1; // Earlier reads cannot undo this write/review state.
        setLoading(true);
        const updatedSession = { ...session };
        if (roleType === 'main') {
          updatedSession.main_tutor_id = user.id;
          updatedSession.main_tutor_status = 'assigned';
        } else {
          let currentAssts = [...getAssistantTutors(session)];
          if (asstIndex < currentAssts.length) {
            currentAssts[asstIndex].tutor_id = user.id;
            currentAssts[asstIndex].status = 'assigned';
          }
          updatedSession.assistant_tutors = currentAssts;
          if (currentAssts[0]) {
            updatedSession.assistant_tutor_id = currentAssts[0].tutor_id;
            updatedSession.assistant_tutor_status = currentAssts[0].status;
          }
        }

        const mainStillVacant = updatedSession.main_tutor_status === 'vacant' || !updatedSession.main_tutor_id;
        const currentAssts = getAssistantTutors(updatedSession);
        const asstStillVacant = currentAssts.some(a => (a.status === 'vacant' || !a.tutor_id) && a.status !== 'not_needed');
        updatedSession.is_public_pool = mainStillVacant || asstStillVacant;

        {
          try {
            const { error } = await safeSupabaseUpdate('school_course_sessions', updatedSession, 'id', session.id);
            if (error) throw error;
            notify('搶單成功！此堂代課已加入您的日程表中！', 'success');
            setSelectedSession(null);
            loadData();
          } catch (err) {
            handleSupabaseError(err, notify);
            return false;
          } finally {
            setLoading(false);
          }
        }
      }
    });
  };

  // Master Action: Add Assistant Tutor Slot directly to a single session
  const handleAddSessionAssistantSlot = async (session: SchoolCourseSession) => {
    if (!allowSchoolWrite()) return false;
    readVersionRef.current += 1; // Earlier reads cannot undo this write/review state.
    setLoading(true);
    const updatedSession = { ...session };
    const currentAssts = [...getAssistantTutors(session)];
    currentAssts.push({
      id: `asst_${Date.now()}_${Math.random().toString(36).substr(2, 4)}`,
      tutor_id: null,
      rate: 80,
      hour_subsidy: 0,
      rate_subsidy: 0,
      extra_subsidy: 0,
      subsidy_reason: '',
      status: 'vacant',
      rate_tiers: []
    });
    updatedSession.assistant_tutors = currentAssts;
    updatedSession.is_public_pool = true;

    {
      try {
        const { error } = await safeSupabaseUpdate('school_course_sessions', updatedSession, 'id', session.id);
        if (error) throw error;
        notify('已成功為此堂新增一個助教名額！', 'success');
        setSelectedSession(updatedSession);
        loadData();
      } catch (err) {
        handleSupabaseError(err, notify);
        return false;
      } finally {
        setLoading(false);
      }
    }
  };

  // Master Action: Remove Assistant Tutor Slot directly from a single session
  const handleRemoveSessionAssistantSlot = async (session: SchoolCourseSession, asstIndex: number) => {
    if (!allowSchoolWrite()) return false;
    readVersionRef.current += 1; // Earlier reads cannot undo this write/review state.
    setLoading(true);
    const updatedSession = { ...session };
    const currentAssts = [...getAssistantTutors(session)];
    if (asstIndex < currentAssts.length) {
      currentAssts.splice(asstIndex, 1);
    }
    updatedSession.assistant_tutors = currentAssts;
    if (currentAssts.length > 0) {
      updatedSession.assistant_tutor_id = currentAssts[0].tutor_id;
      updatedSession.assistant_tutor_status = currentAssts[0].status;
    } else {
      updatedSession.assistant_tutor_id = null;
      updatedSession.assistant_tutor_status = 'not_needed';
    }

    {
      try {
        const { error } = await safeSupabaseUpdate('school_course_sessions', updatedSession, 'id', session.id);
        if (error) throw error;
        notify('已成功移除該助教名額！', 'success');
        setSelectedSession(updatedSession);
        loadData();
      } catch (err) {
        handleSupabaseError(err, notify);
        return false;
      } finally {
        setLoading(false);
      }
    }
  };

  // Master Action: Update Single Session Salary Override (特例調整指定單堂薪酬/貼金/特別分段時薪)
  const handleUpdateSessionSalary = async (
    session: SchoolCourseSession,
    roleType: 'main' | 'assistant',
    asstIndex: number = 0,
    salaryData: {
      rate?: number;
      hour_subsidy?: number;
      rate_subsidy?: number;
      extra_subsidy?: number;
      subsidy_reason?: string;
      use_tiered_rate?: boolean;
      rate_tiers?: RateTier[];
    }
  ) => {
    if (!allowSchoolWrite()) return false;
    readVersionRef.current += 1; // Earlier reads cannot undo this write/review state.
    setLoading(true);
    const updatedSession = { ...session };
    if (roleType === 'main') {
      updatedSession.main_tutor_rate = salaryData.rate ?? updatedSession.main_tutor_rate;
      updatedSession.main_tutor_hour_subsidy = salaryData.hour_subsidy ?? updatedSession.main_tutor_hour_subsidy;
      updatedSession.main_tutor_rate_subsidy = salaryData.rate_subsidy ?? updatedSession.main_tutor_rate_subsidy;
      updatedSession.main_tutor_extra_subsidy = salaryData.extra_subsidy ?? updatedSession.main_tutor_extra_subsidy;
      updatedSession.main_tutor_subsidy_reason = salaryData.subsidy_reason ?? updatedSession.main_tutor_subsidy_reason;
      if (salaryData.use_tiered_rate) {
        updatedSession.main_tutor_rate_tiers = salaryData.rate_tiers && salaryData.rate_tiers.length > 0 ? salaryData.rate_tiers : (updatedSession.main_tutor_rate_tiers || []);
      } else {
        updatedSession.main_tutor_rate_tiers = null as any;
      }
    } else {
      let assts = [...getAssistantTutors(session)];
      if (asstIndex < assts.length) {
        assts[asstIndex].rate = salaryData.rate ?? assts[asstIndex].rate;
        assts[asstIndex].hour_subsidy = salaryData.hour_subsidy ?? assts[asstIndex].hour_subsidy;
        assts[asstIndex].rate_subsidy = salaryData.rate_subsidy ?? assts[asstIndex].rate_subsidy;
        assts[asstIndex].extra_subsidy = salaryData.extra_subsidy ?? assts[asstIndex].extra_subsidy;
        assts[asstIndex].subsidy_reason = salaryData.subsidy_reason ?? assts[asstIndex].subsidy_reason;
        if (salaryData.use_tiered_rate) {
          assts[asstIndex].rate_tiers = salaryData.rate_tiers && salaryData.rate_tiers.length > 0 ? salaryData.rate_tiers : (assts[asstIndex].rate_tiers || []);
          assts[asstIndex].use_tiered_rate = true;
        } else {
          assts[asstIndex].rate_tiers = null as any;
          assts[asstIndex].use_tiered_rate = false;
        }
      }
      updatedSession.assistant_tutors = assts;
      if (assts[0]) {
        updatedSession.assistant_tutor_rate = assts[0].rate;
        updatedSession.assistant_tutor_hour_subsidy = assts[0].hour_subsidy;
        updatedSession.assistant_tutor_rate_subsidy = assts[0].rate_subsidy;
        updatedSession.assistant_tutor_extra_subsidy = assts[0].extra_subsidy;
        updatedSession.assistant_tutor_subsidy_reason = assts[0].subsidy_reason;
        updatedSession.assistant_tutor_rate_tiers = assts[0].rate_tiers;
      }
    }

    {
      try {
        const { error } = await safeSupabaseUpdate('school_course_sessions', updatedSession, 'id', session.id);
        if (error) throw error;
        const updated = sessions.map(s => s.id === session.id ? updatedSession : s);
        setSessions(updated);
        setSelectedSession(updatedSession);
        notify('已成功獨立更新此堂課薪酬與貼金設定！', 'success');
        loadData();
        return true;
      } catch (err) {
        handleSupabaseError(err, notify);
        return false;
      } finally {
        setLoading(false);
      }
    }
  };

  // Master Action: Reschedule Single Session (獨立單堂調堂)
  const handleRescheduleSession = async (
    session: SchoolCourseSession,
    newDate: string,
    newStartTime: string,
    newEndTime: string,
    newDuration: number,
    newMealBreak: number = 0
  ) => {
    if (!newDate || !newStartTime || !newEndTime) {
      notify('請填寫完整的新上課日期與時間！', 'warning');
      return;
    }
    if (!allowSchoolWrite()) return false;
    readVersionRef.current += 1; // Earlier reads cannot undo this write/review state.
    setLoading(true);
    const updatedSession = {
      ...session,
      session_date: newDate,
      start_time: newStartTime,
      end_time: newEndTime,
      base_duration: newDuration,
      meal_break_duration: newMealBreak
    };

    {
      try {
        const { error } = await safeSupabaseUpdate('school_course_sessions', updatedSession, 'id', session.id);
        if (error) throw error;
        notify(`單堂調堂成功！已更新至 ${newDate} (${newStartTime} - ${newEndTime})`, 'success');
        setSelectedSession(null);
        setIsRescheduleMode(false);
        loadData();
      } catch (err) {
        handleSupabaseError(err, notify);
        return false;
      } finally {
        setLoading(false);
      }
    }
  };

  // Master Action: Delete Single Session (單獨刪除單堂)
  const handleDeleteSingleSession = async (session: SchoolCourseSession) => {
    showModal({
      title: '刪除單一課堂確認',
      message: `您確定要單獨刪除「${session.course_name} (${session.session_date} ${session.start_time}-${session.end_time})」這堂課嗎？此操作將永久移除此單堂紀錄，無法復原。`,
      confirmText: '確認刪除此堂課',
      cancelText: '取消',
      confirmColor: 'red',
      onConfirm: async () => {
        if (!allowSchoolWrite()) return false;
        readVersionRef.current += 1; // Earlier reads cannot undo this write/review state.
        setLoading(true);
        {
          try {
            await deleteSchoolRows(supabase, 'school_course_sessions', 'id', session.id);
            notify(`已成功刪除課堂 (${session.session_date})！`, 'success');
            setSelectedSession(null);
            setIsRescheduleMode(false);
            loadData();
          } catch (err) {
            handleSupabaseError(err, notify);
            return false;
          } finally {
            setLoading(false);
          }
        }
      }
    });
  };

  // Helper: Get course date range string for selector dropdowns
  const getCourseDateRangeStr = (course: SchoolCourse) => {
    const courseSessions = sessions
      .filter(s => s.course_id === course.id)
      .sort((a, b) => (a.session_date || '').localeCompare(b.session_date || ''));
    
    if (courseSessions.length > 0) {
      const minDate = courseSessions[0].session_date;
      const maxDate = courseSessions[courseSessions.length - 1].session_date;
      return minDate === maxDate ? minDate : `${minDate} 至 ${maxDate}`;
    }
    if (course.start_date && course.end_date) {
      return course.start_date === course.end_date ? course.start_date : `${course.start_date} 至 ${course.end_date}`;
    }
    if (course.start_date) {
      return course.start_date;
    }
    return '';
  };

  // Check-In & Lesson Progress Handlers
  const openCheckInModal = (session: SchoolCourseSession, defaultTab: 'submit' | 'history' = 'submit') => {
    if (photoBatch.current || isUploadingPhoto || checkInSaving.current) return;
    checkInGeneration.current += 1;
    setPhotoUploadNotice(null);
    setCheckInSession(session);
    const parsedSubs = parseSubSessions(session.progress_note, session.progress_photos);
    setCheckInSubSessions(parsedSubs);
    setCheckInNote(session.progress_note || '');
    setCheckInPhotos(session.progress_photos || []);
    setCheckInActiveTab(defaultTab);
    setIsCheckInModalOpen(true);
  };

  const handleAddSubSession = () => {
    if (photoBatch.current || isUploadingPhoto || checkInSaving.current) return;
    setCheckInSubSessions(prev => [
      ...prev,
      {
        id: `sub_${Date.now()}_${prev.length + 1}`,
        title: `Session ${prev.length + 1}`,
        note: '',
        photos: []
      }
    ]);
    notify(`已新增 Session ${checkInSubSessions.length + 1}！`, 'success');
  };

  const handleDuplicateSubSession = (index: number) => {
    if (photoBatch.current || isUploadingPhoto || checkInSaving.current) return;
    const target = checkInSubSessions[index];
    if (!target) return;
    const newSub: SubSessionBlock = {
      id: `sub_${Date.now()}`,
      title: target.title ? `${target.title} (沿用)` : `Session ${checkInSubSessions.length + 1}`,
      note: target.note || '', // reuse/copy note structure/format
      photos: [] // reset photos for new session
    };
    setCheckInSubSessions(prev => [
      ...prev.slice(0, index + 1),
      newSub,
      ...prev.slice(index + 1)
    ]);
    notify(`已沿用此 Session 的內容格式，成功新增下一個 Session！`, 'success');
  };

  const handleDeleteSubSession = (index: number) => {
    if (photoBatch.current || isUploadingPhoto || checkInSaving.current) return;
    if (checkInSubSessions.length <= 1) {
      notify("至少需保留一個 Session！", "warning");
      return;
    }
    setCheckInSubSessions(prev => prev.filter((_, i) => i !== index));
    notify(`已刪除該 Session！`, 'info');
  };

  const handleSubSessionTitleChange = (index: number, newTitle: string) => {
    setCheckInSubSessions(prev => prev.map((s, i) => i === index ? { ...s, title: newTitle } : s));
  };

  const handleSubSessionNoteChange = (index: number, newNote: string) => {
    setCheckInSubSessions(prev => prev.map((s, i) => i === index ? { ...s, note: newNote } : s));
  };

  const handleRemoveSubSessionPhoto = (subIndex: number, photoIndex: number) => {
    if (photoBatch.current || isUploadingPhoto || checkInSaving.current) return;
    setCheckInSubSessions(prev => prev.map((s, i) => {
      if (i !== subIndex) return s;
      return {
        ...s,
        photos: s.photos.filter((_, pi) => pi !== photoIndex)
      };
    }));
  };

  const closeCheckIn = () => {
    if (photoBatch.current || isUploadingPhoto || checkInSaving.current) return;
    checkInGeneration.current += 1;
    setIsCheckInModalOpen(false);
  };

  const handleSubSessionPhotoUpload = async (subId: string, e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from<File>(e.currentTarget.files ?? []);
    e.currentTarget.value = '';
    if (!files.length || !checkInSession || photoBatch.current || isUploadingPhoto || checkInSaving.current) return;
    if (!allowSchoolWrite()) return;
    if (checkInSubSessions.filter(sub => sub.id === subId).length !== 1) {
      notify('未能確認目標課節，請先核對課堂草稿。', 'error');
      return;
    }
    const sessionId = checkInSession.id;
    const generation = checkInGeneration.current;
    const batch = new AbortController();
    photoBatch.current = batch;
    const total = files.length;
    setPhotoUploadNotice(null);
    setPhotoUpload({ subId, total, processed: 0, files: files.map(() => 'waiting') });
    let uploaded = 0;
    const unconfirmed: { index: number; reason: string }[] = [];
    const active = () => photoBatch.current === batch && !batch.signal.aborted && checkInGeneration.current === generation;
    try {
      for (const [index, file] of files.entries()) {
        if (!active()) return;
        setPhotoUpload(prev => prev && ({ ...prev, files: prev.files.map((status, i) => i === index ? 'uploading' : status) }));
        let status: 'uploaded' | 'unconfirmed' = 'unconfirmed';
        try {
          const imageUrl = await uploadCoursePhoto(file, sessionId, batch.signal);
          if (!active()) return;
          setCheckInSubSessions(prev => checkInGeneration.current !== generation ? prev : prev.map(sub => sub.id === subId
            ? { ...sub, photos: [...(sub.photos || []), imageUrl] } : sub));
          uploaded += 1;
          status = 'uploaded';
        } catch (error) {
          if (!active()) return;
          unconfirmed.push({ index: index + 1, reason: error instanceof CoursePhotoError ? error.message : '上傳結果未確認' });
        }
        setPhotoUpload(prev => prev && ({ ...prev, processed: index + 1,
          files: prev.files.map((previous, i) => i === index ? status : previous) }));
      }
      if (!active()) return;
      setPhotoUploadNotice({ subId, total, uploaded, unconfirmed });
      notify(unconfirmed.length
        ? `已加入草稿 ${uploaded} / ${total} 張相片，請核對未完成項目。`
        : `已上載 ${uploaded} 張相片，尚未儲存課堂紀錄。`, unconfirmed.length ? 'warning' : 'info');
    } finally {
      if (active()) {
        photoBatch.current = null;
        setPhotoUpload(null);
      }
    }
  };

  const handleSaveCheckIn = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!checkInSession || isSubmittingCheckIn || photoBatch.current || isUploadingPhoto || checkInSaving.current) return;
    if (!allowSchoolWrite()) return false;

    checkInSaving.current = true;
    setIsSubmittingCheckIn(true);
    setSubmitProgress(20);
    readVersionRef.current += 1; // Earlier reads cannot undo this write/review state.
    setLoading(true);

    const nowStr = new Date().toLocaleString('zh-HK', { hour12: false });

    // Format progress_note and progress_photos from checkInSubSessions
    let finalNote = '';
    const allPhotos = checkInSubSessions.flatMap(s => s.photos || []);

    if (checkInSubSessions.length === 1 && (checkInSubSessions[0].title === 'Session 1' || !checkInSubSessions[0].title.trim())) {
      finalNote = checkInSubSessions[0].note || '';
    } else {
      finalNote = JSON.stringify({
        version: 'multi_session_v1',
        sessions: checkInSubSessions
      });
    }

    const checkInPayload = {
      ...firstCheckIn(checkInSession, user.id, user.fullName || user.username, nowStr),
      progress_note: finalNote,
      progress_photos: allPhotos
    };

    {
      try {
        setSubmitProgress(50);
        // One confirmed write. A timeout must not trigger another blind update.
        const { error } = await safeSupabaseUpdate('school_course_sessions', checkInPayload, 'id', checkInSession.id);
        if (error) throw error;

        setSubmitProgress(90);
        const updatedSession: SchoolCourseSession = {
          ...checkInSession,
          ...checkInPayload
        };
        const updated = sessions.map(s => s.id === checkInSession.id ? updatedSession : s);
        setSessions(updated);
        if (selectedSession && selectedSession.id === checkInSession.id) {
          setSelectedSession(updatedSession);
        }

        setSubmitProgress(100);
        await new Promise(r => setTimeout(r, 200));
        notify('課堂紀錄已儲存至伺服器。', 'success');
        setIsCheckInModalOpen(false);
      } catch (err: any) {
        console.error('Upload check-in error:', err);
        notify(`上傳失敗：${err?.message || '伺服器寫入失敗，請檢查網絡連線或權限後重試'}`, 'error');
      } finally {
        checkInSaving.current = false;
        setIsSubmittingCheckIn(false);
        setSubmitProgress(0);
        setLoading(false);
      }
    }
  };

  // Filter Sessions based on Role & Selections (Sorted by Date & Start Time)
  const filteredSessions = useMemo(() => {
    return sessions.filter(session => {
      // If master, filter by chosen tutor dropdown
      if (isMaster) {
        if (selectedTutorFilter === 'all') return true;
        return session.main_tutor_id === selectedTutorFilter || getAssistantTutors(session).some(a => a.tutor_id === selectedTutorFilter);
      }

      // Tutor Role: 導師自己只能看到自己的課堂和公開招募中的課堂
      const assts = getAssistantTutors(session);
      const isMyMainClass = isUserMatch(session.main_tutor_id, user) || 
                            (session.check_in_tutor_id && isUserMatch(session.check_in_tutor_id, user));
      const isMyAsstClass = assts.some(a => isUserMatch(a.tutor_id, user)) || isUserMatch(session.assistant_tutor_id, user);
      const isMyClass = isMyMainClass || isMyAsstClass;

      const mainVacant = session.main_tutor_status === 'vacant' || !session.main_tutor_id;
      const asstVacant = assts.some(a => (a.status === 'vacant' || !a.tutor_id) && a.status !== 'not_needed');
      // A pending leave request does not open a private assignment to other tutors.
      const isPublicPoolClass = session.is_public_pool === true || mainVacant || asstVacant;

      if (tutorViewScope === 'mine') {
        return isMyClass;
      }
      if (tutorViewScope === 'pool') {
        return isPublicPoolClass;
      }

      // Default 'all' for tutor: 僅能看到個人課堂與公開招募課堂
      return isMyClass || isPublicPoolClass;
    }).sort((a, b) => {
      const dateCompare = (a.session_date || '').localeCompare(b.session_date || '');
      if (dateCompare !== 0) return dateCompare;
      return (a.start_time || '').localeCompare(b.start_time || '');
    });
  }, [sessions, isMaster, selectedTutorFilter, tutorViewScope, user]);

  // Master: Leave Request Sessions for Waiting List (Sorted by Date & Start Time)
  const leaveRequestsSessions = useMemo(() => {
    return sessions.filter(s => 
      s.main_tutor_status === 'leave_requested' || 
      getAssistantTutors(s).some(a => a.status === 'leave_requested')
    ).sort((a, b) => {
      const dateCompare = (a.session_date || '').localeCompare(b.session_date || '');
      if (dateCompare !== 0) return dateCompare;
      return (a.start_time || '').localeCompare(b.start_time || '');
    });
  }, [sessions]);

  // Public Pool Sessions for Tutors to browse (Sorted by Date & Start Time)
  const publicPoolSessions = useMemo(() => {
    return sessions.filter(s => {
      const assts = getAssistantTutors(s);
      const mainVacant = s.main_tutor_status === 'vacant' || !s.main_tutor_id;
      const asstVacant = assts.some(a => (a.status === 'vacant' || !a.tutor_id) && a.status !== 'not_needed');
      return (s.is_public_pool === true || mainVacant || asstVacant) && (mainVacant || asstVacant);
    }).sort((a, b) => {
      const dateCompare = (a.session_date || '').localeCompare(b.session_date || '');
      if (dateCompare !== 0) return dateCompare;
      return (a.start_time || '').localeCompare(b.start_time || '');
    });
  }, [sessions]);

  // Calendar Helpers (Month calculations)
  const monthData = useMemo(() => {
    const year = currentDate.getFullYear();
    const month = currentDate.getMonth();

    const firstDayIndex = new Date(year, month, 1).getDay(); // 0 to 6
    const totalDays = new Date(year, month + 1, 0).getDate();
    const prevMonthTotalDays = new Date(year, month, 0).getDate();

    const cells: { dateStr: string; dayNum: number; isCurrentMonth: boolean }[] = [];

    // Prev month days
    for (let i = firstDayIndex - 1; i >= 0; i--) {
      const day = prevMonthTotalDays - i;
      const mStr = String(month === 0 ? 12 : month).padStart(2, '0');
      const yStr = month === 0 ? year - 1 : year;
      cells.push({
        dateStr: `${yStr}-${mStr}-${String(day).padStart(2, '0')}`,
        dayNum: day,
        isCurrentMonth: false
      });
    }

    // Current month days
    for (let i = 1; i <= totalDays; i++) {
      const mStr = String(month + 1).padStart(2, '0');
      cells.push({
        dateStr: `${year}-${mStr}-${String(i).padStart(2, '0')}`,
        dayNum: i,
        isCurrentMonth: true
      });
    }

    // Next month padding to make 42 grid cells
    const remaining = 42 - cells.length;
    for (let i = 1; i <= remaining; i++) {
      const mStr = String(month === 11 ? 1 : month + 2).padStart(2, '0');
      const yStr = month === 11 ? year + 1 : year;
      cells.push({
        dateStr: `${yStr}-${mStr}-${String(i).padStart(2, '0')}`,
        dayNum: i,
        isCurrentMonth: false
      });
    }

    return cells;
  }, [currentDate]);

  // Weekly Date Range Helper
  const weekDays = useMemo(() => {
    const current = new Date(currentDate);
    const day = current.getDay();
    const startOfWeek = new Date(current.setDate(current.getDate() - day)); // Sunday
    
    return Array.from({ length: 7 }).map((_, idx) => {
      const d = new Date(startOfWeek);
      d.setDate(d.getDate() + idx);
      return {
        dateStr: d.toISOString().split('T')[0],
        dayNum: d.getDate(),
        dayName: ['週日', '週一', '週二', '週三', '週四', '週五', '週六'][idx]
      };
    });
  }, [currentDate]);

  // Handle month/week navigations
  const prevPeriod = () => {
    const nextDate = new Date(currentDate);
    if (viewMode === 'month') {
      nextDate.setMonth(nextDate.getMonth() - 1);
    } else {
      nextDate.setDate(nextDate.getDate() - 7);
    }
    setCurrentDate(nextDate);
  };

  const nextPeriod = () => {
    const nextDate = new Date(currentDate);
    if (viewMode === 'month') {
      nextDate.setMonth(nextDate.getMonth() + 1);
    } else {
      nextDate.setDate(nextDate.getDate() + 7);
    }
    setCurrentDate(nextDate);
  };

  const setToday = () => {
    setCurrentDate(new Date());
  };

  // Helper to sanitize Excel Sheet names
  const sanitizeSheetName = (rawName: string, existingNames: Set<string>): string => {
    let clean = rawName.replace(/[\\/?*:[\]]/g, ' ').trim();
    if (!clean) clean = 'Tutor';
    if (clean.length > 28) clean = clean.substring(0, 28);
    
    let finalName = clean;
    let counter = 1;
    while (existingNames.has(finalName)) {
      finalName = `${clean}_${counter}`;
      counter++;
    }
    existingNames.add(finalName);
    return finalName;
  };

  // Master: Export Salary Report to Excel (Total Summary Sheet + Individual Tutor Sheets with Monthly Salary Totals)
  const handleExportPayrollExcel = (targetMonthStr?: string) => {
    if (sessions.length === 0) {
      notify('目前無任何課堂日程數據，無法匯出。', 'warning');
      return;
    }

    const monthFilter = targetMonthStr || payrollMonth || `${currentDate.getFullYear()}-${String(currentDate.getMonth() + 1).padStart(2, '0')}`;
    
    // Filter sessions by selected month and sort chronologically by date and start time
    let targetSessions = sessions.filter(s => s.session_date && s.session_date.startsWith(monthFilter))
      .sort((a, b) => {
        const dateCompare = (a.session_date || '').localeCompare(b.session_date || '');
        if (dateCompare !== 0) return dateCompare;
        return (a.start_time || '').localeCompare(b.start_time || '');
      });

    if (targetSessions.length === 0) {
      notify(`在指定月份 (${monthFilter}) 無任何課堂記錄，改為匯出全部歷史日程！`, 'info');
      targetSessions = [...sessions].sort((a, b) => {
        const dateCompare = (a.session_date || '').localeCompare(b.session_date || '');
        if (dateCompare !== 0) return dateCompare;
        return (a.start_time || '').localeCompare(b.start_time || '');
      });
    } else {
      notify(`正在準備 ${monthFilter} 出糧統計表 (含總表及個別導師分頁)...`, 'info');
    }

    const wb = XLSX.utils.book_new();
    const sheetNames = new Set<string>();

    const assignedTutorIds = new Set<string>();
    targetSessions.forEach(s => {
      if (s.main_tutor_id) assignedTutorIds.add(s.main_tutor_id);
      getAssistantTutors(s).forEach(a => { if (a.tutor_id) assignedTutorIds.add(a.tutor_id); });
      if (s.assistant_tutor_id) assignedTutorIds.add(s.assistant_tutor_id);
    });

    const exportTutors = users.filter(u => assignedTutorIds.has(u.id) || tutorUsers.some(tu => tu.id === u.id));

    // 1. Build Summary Sheet (總表 - 僅顯示每位導師該月總計)
    const summaryRows: any[] = [];
    let grandTotalSessions = 0;
    let grandTotalCalcHours = 0;
    let grandTotalSalary = 0;
    let grandTotalCheckedInSalary = 0;
    let grandTotalUncheckedSalary = 0;

    exportTutors.forEach(tutor => {
      const tutorSessions = targetSessions.filter(s => 
        s.main_tutor_id === tutor.id || 
        s.assistant_tutor_id === tutor.id || 
        getAssistantTutors(s).some(a => a.tutor_id === tutor.id)
      );

      if (tutorSessions.length === 0) return;

      let tutorCalcHours = 0;
      let tutorTotalSalary = 0;
      let tutorCheckedInSalary = 0;
      let tutorUncheckedSalary = 0;

      tutorSessions.forEach(session => {
        const isMain = session.main_tutor_id === tutor.id;
        const targetAsst = !isMain ? getAssistantTutors(session).find(a => a.tutor_id === tutor.id) : null;
        const duration = session.base_duration || 1.0;
        const mealBreak = session.meal_break_duration || 0;
        const rate = isMain ? (session.main_tutor_rate || 0) : (targetAsst?.rate || session.assistant_tutor_rate || 0);
        const hrSub = isMain ? (session.main_tutor_hour_subsidy || 0) : (targetAsst?.hour_subsidy || session.assistant_tutor_hour_subsidy || 0);
        const rateSub = isMain ? (session.main_tutor_rate_subsidy || 0) : (targetAsst?.rate_subsidy || session.assistant_tutor_rate_subsidy || 0);
        const extraSub = isMain ? (session.main_tutor_extra_subsidy || 0) : (targetAsst?.extra_subsidy || session.assistant_tutor_extra_subsidy || 0);
        const rateTiers = isMain ? session.main_tutor_rate_tiers : (targetAsst?.rate_tiers || session.assistant_tutor_rate_tiers);

        const calculation = calculateTutorPayment(duration, rate, hrSub, rateSub, extraSub, mealBreak, rateTiers);

        tutorCalcHours += calculation.finalHours;
        tutorTotalSalary += calculation.total;

        if (session.is_checked_in) {
          tutorCheckedInSalary += calculation.total;
        } else {
          tutorUncheckedSalary += calculation.total;
        }
      });

      if (tutorTotalSalary === 0) return;

      grandTotalSessions += tutorSessions.length;
      grandTotalCalcHours += tutorCalcHours;
      grandTotalSalary += tutorTotalSalary;
      grandTotalCheckedInSalary += tutorCheckedInSalary;
      grandTotalUncheckedSalary += tutorUncheckedSalary;

      summaryRows.push({
        '導師姓名 (Tutor)': tutor.fullName || tutor.username,
        'Staff ID': tutor.tutorId || tutor.username || tutor.id,
        '導師帳號 (Login)': tutor.username,
        '課堂堂數 (Sessions)': `${tutorSessions.length} 堂`,
        '計薪總時數 (Total Hrs)': Number(tutorCalcHours.toFixed(1)),
        '已簽到應發薪酬 ($)': tutorCheckedInSalary,
        '未簽到暫扣薪酬 ($)': tutorUncheckedSalary,
        '該月總薪酬 ($)': tutorTotalSalary
      });
    });

    // Helper to calculate auto column widths so every cell displays full content
    const applyAutoColumnWidths = (ws: XLSX.WorkSheet, rows: any[]) => {
      if (!rows || rows.length === 0) return;
      const colKeys = Object.keys(rows[0]);
      const cols = colKeys.map(key => {
        let maxLen = 0;
        for (let i = 0; i < key.length; i++) {
          maxLen += key.charCodeAt(i) > 255 ? 2.1 : 1.15;
        }
        rows.forEach(row => {
          const val = row[key];
          if (val !== undefined && val !== null) {
            const str = String(val);
            let len = 0;
            for (let i = 0; i < str.length; i++) {
              len += str.charCodeAt(i) > 255 ? 2.1 : 1.15;
            }
            if (len > maxLen) maxLen = len;
          }
        });
        return { wch: Math.max(Math.ceil(maxLen) + 4, 12) };
      });
      ws['!cols'] = cols;
    };

    if (summaryRows.length > 0) {
      summaryRows.push({
        '導師姓名 (Tutor)': '【全校月度總計 (Grand Total)】',
        'Staff ID': '',
        '導師帳號 (Login)': '',
        '課堂堂數 (Sessions)': `共 ${grandTotalSessions} 堂`,
        '計薪總時數 (Total Hrs)': Number(grandTotalCalcHours.toFixed(1)),
        '已簽到應發薪酬 ($)': grandTotalCheckedInSalary,
        '未簽到暫扣薪酬 ($)': grandTotalUncheckedSalary,
        '該月總薪酬 ($)': grandTotalSalary
      });
    }

    const summarySheetName = sanitizeSheetName('出糧總表', sheetNames);
    const summaryWs = XLSX.utils.json_to_sheet(summaryRows);
    applyAutoColumnWidths(summaryWs, summaryRows);
    XLSX.utils.book_append_sheet(wb, summaryWs, summarySheetName);

    // 2. Build Individual Sheet for EACH Tutor
    exportTutors.forEach(tutor => {
      const tutorSessions = targetSessions.filter(s => 
        s.main_tutor_id === tutor.id || 
        s.assistant_tutor_id === tutor.id || 
        getAssistantTutors(s).some(a => a.tutor_id === tutor.id)
      );
      
      if (tutorSessions.length === 0) return;

      const tutorRows: any[] = [];
      let tutorBaseHours = 0;
      let tutorCalcHours = 0;
      let tutorTotalSalary = 0;
      let tutorCheckedInSalary = 0;
      let tutorUncheckedSalary = 0;

      tutorSessions.forEach(session => {
        const isMain = session.main_tutor_id === tutor.id;
        const targetAsst = !isMain ? getAssistantTutors(session).find(a => a.tutor_id === tutor.id) : null;
        const duration = session.base_duration || 1.0;
        const mealBreak = session.meal_break_duration || 0;
        const rate = isMain ? (session.main_tutor_rate || 0) : (targetAsst?.rate || session.assistant_tutor_rate || 0);
        const hrSub = isMain ? (session.main_tutor_hour_subsidy || 0) : (targetAsst?.hour_subsidy || session.assistant_tutor_hour_subsidy || 0);
        const rateSub = isMain ? (session.main_tutor_rate_subsidy || 0) : (targetAsst?.rate_subsidy || session.assistant_tutor_rate_subsidy || 0);
        const extraSub = isMain ? (session.main_tutor_extra_subsidy || 0) : (targetAsst?.extra_subsidy || session.assistant_tutor_extra_subsidy || 0);
        const reason = isMain ? (session.main_tutor_subsidy_reason || '') : (targetAsst?.subsidy_reason || session.assistant_tutor_subsidy_reason || '');
        const rateTiers = isMain ? session.main_tutor_rate_tiers : (targetAsst?.rate_tiers || session.assistant_tutor_rate_tiers);

        const calculation = calculateTutorPayment(duration, rate, hrSub, rateSub, extraSub, mealBreak, rateTiers, reason);

        tutorBaseHours += duration;
        tutorCalcHours += calculation.finalHours;
        tutorTotalSalary += calculation.total;

        if (session.is_checked_in) {
          tutorCheckedInSalary += calculation.total;
        } else {
          tutorUncheckedSalary += calculation.total;
        }

        const tierText = calculation.isTiered 
          ? calculation.rateTiers?.map(t => `${t.hours}h@$${t.rate}`).join(' + ')
          : rateSub > 0 ? rateSub : rate;

        tutorRows.push({
          '導師姓名 (Tutor)': tutor.fullName || tutor.username,
          'Staff ID': tutor.tutorId || tutor.username || tutor.id,
          '導師帳號 (Login)': tutor.username,
          '身分': isMain ? '主教 (Main)' : '助教 (Assistant)',
          '課堂日期': session.session_date,
          '課堂時間': `${session.start_time} - ${session.end_time}`,
          '到校課程名稱': session.course_name,
          '時薪 (Rate/Hr)': tierText,
          '補貼鐘數 (+Hrs)': hrSub,
          '加成時薪 (Sub-Rate/Hr)': rateSub > 0 ? rateSub : '無',
          '額外補貼 ($)': extraSub,
          '補貼原因 / 備註': reason || '無',
          '計薪總鐘數 (Total Hrs)': calculation.finalHours,
          '實際計算時薪 ($/Hr)': calculation.isTiered ? '特別分段時薪' : calculation.finalRate,
          '實收課堂薪酬 ($)': calculation.total
        });
      });

      if (tutorSessions.length === 0) return;

      // Add summary row displaying monthly total salary for this tutor!
      tutorRows.push({
        '導師姓名 (Tutor)': tutor.fullName || tutor.username,
        'Staff ID': tutor.tutorId || tutor.username || tutor.id,
        '導師帳號 (Login)': tutor.username,
        '身分': '【該月總計】',
        '課堂日期': '-- Monthly Total --',
        '課堂時間': '',
        '到校課程名稱': `共 ${tutorSessions.length} 堂課堂`,
        '時薪 (Rate/Hr)': '',
        '補貼鐘數 (+Hrs)': '',
        '加成時薪 (Sub-Rate/Hr)': '',
        '額外補貼 ($)': '',
        '補貼原因 / 備註': `該月總糧: $${tutorTotalSalary}`,
        '計薪總鐘數 (Total Hrs)': Number(tutorCalcHours.toFixed(1)),
        '實際計算時薪 ($/Hr)': '',
        '實收課堂薪酬 ($)': tutorTotalSalary
      });

      const tutorSheetName = sanitizeSheetName(tutor.fullName || tutor.username, sheetNames);
      const tutorWs = XLSX.utils.json_to_sheet(tutorRows);
      applyAutoColumnWidths(tutorWs, tutorRows);
      XLSX.utils.book_append_sheet(wb, tutorWs, tutorSheetName);
    });

    try {
      const fileName = `到校課程導師出糧統計表_${monthFilter}.xlsx`;
      XLSX.writeFile(wb, fileName);
      notify(`出糧計算明細 Excel 檔案已成功下載！(${fileName})，內含總表與各導師分頁。`, 'success');
    } catch (err) {
      console.error(err);
      notify('Excel 匯出失敗，請重試。', 'error');
    }
  };

  if (!isHQUser) {
    return (
      <div className="flex-1 flex flex-col items-center justify-center p-8 text-center space-y-4 max-w-xl mx-auto my-12">
        <div className="w-16 h-16 bg-red-500/10 text-red-500 rounded-2xl flex items-center justify-center border border-red-500/20 shadow-sm">
          <Lock className="w-8 h-8" />
        </div>
        <h2 className="text-xl font-black text-gray-900 dark:text-gray-100">權限受限：無法檢視到校課程管理</h2>
        <p className="text-sm font-bold text-gray-500 dark:text-gray-400">
          到校課程管理僅供總校及炮台山人員檢視與操作。非相關校區人員無權讀取或指派到校課程。
        </p>
      </div>
    );
  }

  if (!hasLoadedData) return (
    <div role="status" className="rounded-2xl border p-6 space-y-3">
      <p>{loadError || '正在載入到校課程資料…'}</p>
      {loadError && <button type="button" onClick={() => loadData(true)} disabled={loading} className="rounded-xl bg-brand-blue px-4 py-2 text-white">重新載入</button>}
    </div>
  );

  return (
    <div className="space-y-6 animate-in fade-in w-full pb-16" id="school-courses-module">
      {loadError && <div role="alert" className="rounded-xl border border-amber-300 bg-amber-50 p-4 text-sm text-amber-900 flex flex-wrap gap-3 items-center justify-between"><span>{loadError}</span><button type="button" onClick={() => loadData(true)} disabled={loading} className="font-bold underline">重新載入</button></div>}
      {/* Upper header */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 border-b border-gray-100 dark:border-dark-border pb-6">
        <div>
          <div className="flex items-center gap-2 text-brand-blue text-xs font-black uppercase tracking-[0.2em] mb-1">
            <CalendarRange className="w-4 h-4" />
            <span>到校課程與派遣管理</span>
          </div>
          <h1 className="text-2xl md:text-3xl font-black text-gray-900 dark:text-white tracking-tight">
            到校課程日程與薪酬主控
          </h1>
          <p className="text-sm text-gray-500 dark:text-gray-400 font-medium mt-1">
            {isMaster ? '管理全部分校及到校課程、審核導師請假、派遣助教、匯出每月計薪出糧。' : '查看總校與炮台山共用到校課程時程表，確認時薪與各補貼明細，線上申請請假或補位。'}
          </p>
        </div>

        {/* Action controls */}
        <div className="flex flex-wrap items-center gap-2">
          {isMaster ? (
            <>
              <button
                onClick={() => {
                  if (courses.length > 0 && !shareCourseId) {
                    setShareCourseId(courses[0].id);
                  }
                  setIsShareLinkModalOpen(true);
                }}
                className="flex items-center gap-2 px-4 py-2.5 bg-amber-600 hover:bg-amber-700 text-white rounded-xl text-xs font-black tracking-wide shadow-sm transition-all"
              >
                <Share2 className="w-4 h-4" />
                <span>產生學校監察連結</span>
              </button>
              <button
                onClick={() => {
                  if (courses.length > 0 && !progressCourseId) {
                    setProgressCourseId(courses[0].id);
                  }
                  setIsProgressReportModalOpen(true);
                }}
                className="flex items-center gap-2 px-4 py-2.5 bg-indigo-600 hover:bg-indigo-700 text-white rounded-xl text-xs font-black tracking-wide shadow-sm transition-all"
              >
                <BookOpen className="w-4 h-4" />
                <span>課程進度與照片檢視</span>
              </button>
              <button
                onClick={() => setIsPayrollModalOpen(true)}
                className="flex items-center gap-2 px-4 py-2.5 bg-green-600 hover:bg-green-700 text-white rounded-xl text-xs font-black tracking-wide shadow-sm transition-all"
              >
                <FileSpreadsheet className="w-4 h-4" />
                <span>到校課程出糧統計表</span>
              </button>
              <button
                onClick={() => {
                  setEmailPayrollMonth(payrollMonth || `${new Date().getFullYear()}-${String(new Date().getMonth() + 1).padStart(2, '0')}`);
                  setIsSendPayrollEmailModalOpen(true);
                }}
                className="flex items-center gap-2 px-4 py-2.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-xs font-black tracking-wide shadow-sm transition-all"
                title="發送今月到校課程支薪報告郵件給需支薪導師"
              >
                <Send className="w-4 h-4" />
                <span>發送今月支薪報告郵件</span>
              </button>
              <button
                onClick={() => setIsFormOpen(true)}
                className="flex items-center gap-2 px-4 py-2.5 bg-brand-blue text-white hover:bg-brand-blue/90 rounded-xl text-xs font-black tracking-wide shadow-md shadow-brand-blue/10 transition-all"
              >
                <Plus className="w-4 h-4" />
                <span>新增到校課程</span>
              </button>
            </>
          ) : (
            <button
              onClick={() => {
                setPayrollActiveTab(user.id);
                setIsPayrollModalOpen(true);
              }}
              className="flex items-center gap-2 px-4 py-2.5 bg-green-600 hover:bg-green-700 text-white rounded-xl text-xs font-black tracking-wide shadow-sm transition-all"
            >
              <FileSpreadsheet className="w-4 h-4" />
              <span>我的每月出糧統計</span>
            </button>
          )}

          <button
            onClick={() => loadData(true)}
            disabled={loading}
            className="p-2.5 bg-white dark:bg-dark-card border border-gray-100 dark:border-dark-border text-gray-600 dark:text-gray-400 hover:bg-gray-50 rounded-xl transition-all shadow-sm"
            title="重新整理數據"
          >
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </div>

      {/* Main Grid: Calendar and waiting lists */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        
        {/* Left Side: Dynamic Side Panels */}
        <div className="lg:col-span-4 xl:col-span-3 2xl:col-span-3 space-y-6">
          {/* Calendar Controller & Quick info */}
          <div className="bg-white dark:bg-dark-card border border-gray-100 dark:border-dark-border rounded-2xl p-5 shadow-sm space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-xs font-black text-gray-400 uppercase tracking-wider flex items-center gap-1.5">
                <Sliders className="w-3.5 h-3.5" />
                <span>日程顯示過濾</span>
              </h3>
            </div>

            {/* View Mode */}
            <div className="grid grid-cols-3 gap-1 bg-gray-50 dark:bg-dark-bg p-1 rounded-xl border border-gray-100 dark:border-dark-border">
              <button
                onClick={() => setViewMode('month')}
                className={`py-1.5 px-2 rounded-lg text-[10px] font-black text-center transition-all ${
                  viewMode === 'month'
                    ? 'bg-white dark:bg-dark-card text-brand-blue shadow-sm'
                    : 'text-gray-500 hover:text-gray-700'
                }`}
              >
                月視圖
              </button>
              <button
                onClick={() => setViewMode('week')}
                className={`py-1.5 px-2 rounded-lg text-[10px] font-black text-center transition-all ${
                  viewMode === 'week'
                    ? 'bg-white dark:bg-dark-card text-brand-blue shadow-sm'
                    : 'text-gray-500 hover:text-gray-700'
                }`}
              >
                週視圖
              </button>
              <button
                onClick={() => setViewMode('agenda')}
                className={`py-1.5 px-2 rounded-lg text-[10px] font-black text-center transition-all ${
                  viewMode === 'agenda'
                    ? 'bg-white dark:bg-dark-card text-brand-blue shadow-sm'
                    : 'text-gray-500 hover:text-gray-700'
                }`}
              >
                列表
              </button>
            </div>

            {/* Tutor Filter for Master */}
            {isMaster && (
              <div className="space-y-3 pt-1">
                <div className="space-y-1.5">
                  <label className="text-[11px] font-bold text-gray-400">依導師過濾</label>
                  <select
                    value={selectedTutorFilter}
                    onChange={(e) => setSelectedTutorFilter(e.target.value)}
                    className="w-full bg-gray-50 dark:bg-dark-bg border border-gray-150 dark:border-dark-border rounded-xl text-xs font-bold p-2 focus:ring-1 focus:ring-brand-blue focus:outline-none"
                  >
                    <option value="all">全部導師 (Show All)</option>
                    {tutorUsers.map(u => (
                      <option key={u.id} value={u.id}>
                        {u.fullName ? `${u.fullName} (${u.username})` : u.username}
                      </option>
                    ))}
                  </select>
                </div>

                <button
                  type="button"
                  onClick={() => {
                    if (courses.length > 0 && !progressCourseId) {
                      setProgressCourseId(courses[0].id);
                    }
                    setIsProgressReportModalOpen(true);
                  }}
                  className="w-full py-2 px-3 bg-indigo-50 dark:bg-indigo-950/40 text-indigo-700 dark:text-indigo-300 hover:bg-indigo-100 rounded-xl text-xs font-black flex items-center justify-center gap-2 border border-indigo-200/60 dark:border-indigo-800/40 transition-all shadow-2xs"
                >
                  <BookOpen className="w-4 h-4 text-indigo-600" />
                  <span>按課程檢視進度與照片</span>
                </button>
              </div>
            )}

            {/* Tutor Scope Filter (All vs My Classes vs Public Pool) */}
            {!isMaster && (
              <div className="space-y-1.5 pt-1">
                <div className="flex items-center justify-between">
                  <label className="text-[11px] font-bold text-gray-400">課堂顯示範圍</label>
                  <span className="text-[9px] font-bold text-gray-400">僅限個人與招募池</span>
                </div>
                <div className="grid grid-cols-3 gap-1 bg-gray-50 dark:bg-dark-bg p-1 rounded-xl border border-gray-100 dark:border-dark-border">
                  <button
                    type="button"
                    onClick={() => setTutorViewScope('all')}
                    className={`py-1.5 px-1 rounded-lg text-[10px] font-black text-center transition-all ${
                      tutorViewScope === 'all'
                        ? 'bg-white dark:bg-dark-card text-brand-blue shadow-sm'
                        : 'text-gray-500 hover:text-gray-700'
                    }`}
                  >
                    全部可見
                  </button>
                  <button
                    type="button"
                    onClick={() => setTutorViewScope('mine')}
                    className={`py-1.5 px-1 rounded-lg text-[10px] font-black text-center transition-all ${
                      tutorViewScope === 'mine'
                        ? 'bg-white dark:bg-dark-card text-brand-blue shadow-sm'
                        : 'text-gray-500 hover:text-gray-700'
                    }`}
                  >
                    我的課堂
                  </button>
                  <button
                    type="button"
                    onClick={() => setTutorViewScope('pool')}
                    className={`py-1.5 px-1 rounded-lg text-[10px] font-black text-center transition-all ${
                      tutorViewScope === 'pool'
                        ? 'bg-white dark:bg-dark-card text-emerald-600 shadow-sm'
                        : 'text-gray-500 hover:text-gray-700'
                    }`}
                  >
                    待代課池
                  </button>
                </div>
              </div>
            )}

            {/* Static Stats Card for Tutor */}
            {!isMaster && (
              <div className="bg-brand-blue/5 border border-brand-blue/10 rounded-xl p-4 text-xs space-y-2">
                <div className="font-black text-brand-blue uppercase tracking-wider text-[10px]">我的本月指派統計</div>
                <div className="grid grid-cols-2 gap-2 text-center pt-1">
                  <div className="bg-white dark:bg-dark-card p-2 rounded-lg border border-gray-100 dark:border-dark-border shadow-2xs">
                    <div className="text-[10px] text-gray-400 font-bold">已指派課堂</div>
                    <div className="text-sm font-black text-gray-800 dark:text-gray-200">
                      {sessions.filter(s => s.main_tutor_id === user.id || s.assistant_tutor_id === user.id).length} 堂
                    </div>
                  </div>
                  <div className="bg-white dark:bg-dark-card p-2 rounded-lg border border-gray-100 dark:border-dark-border shadow-2xs">
                    <div className="text-[10px] text-gray-400 font-bold">待代課補位</div>
                    <div className="text-sm font-black text-green-600">
                      {publicPoolSessions.length} 堂
                    </div>
                  </div>
                </div>
              </div>
            )}
          </div>

          {/* Master Panel: Tutor Leave Waiting List */}
          {isMaster && (
            <div className="bg-white dark:bg-dark-card border border-gray-100 dark:border-dark-border rounded-2xl p-5 shadow-sm space-y-4">
              <div className="flex items-center justify-between border-b border-gray-50 pb-2">
                <h3 className="text-xs font-black text-amber-500 uppercase tracking-wider flex items-center gap-1.5">
                  <AlertTriangle className="w-3.5 h-3.5" />
                  <span>請假審核與待派遣 ({leaveRequestsSessions.length})</span>
                </h3>
              </div>

              {leaveRequestsSessions.length === 0 ? (
                <p className="text-[10px] text-gray-400 font-medium text-center py-4">目前沒有任何導師提出請假申請。</p>
              ) : (
                <div className="space-y-3 max-h-[250px] overflow-y-auto pr-1">
                  {leaveRequestsSessions.map(session => {
                    const isMainLeave = session.main_tutor_status === 'leave_requested';
                    const mainApplicant = isMainLeave ? tutorUsers.find(u => u.id === session.main_tutor_id) : null;
                    const assts = getAssistantTutors(session);
                    const asstLeaves = assts.map((a, idx) => ({ ...a, idx })).filter(a => a.status === 'leave_requested');

                    return (
                      <div key={session.id} className="bg-amber-500/5 border border-amber-500/10 rounded-xl p-3 text-xs space-y-2">
                        <div className="flex justify-between items-start gap-1">
                          <span className="font-black text-gray-800 dark:text-gray-200 break-words max-w-[70%]">
                            {session.course_name}
                          </span>
                          <span className="bg-amber-500/10 text-amber-600 text-[9px] px-1.5 py-0.5 rounded-full font-black">
                            請假審核
                          </span>
                        </div>
                        
                        <div className="text-[10px] text-gray-500 space-y-0.5">
                          <div>日期: {session.session_date} ({session.start_time}-{session.end_time})</div>
                        </div>

                        {/* Main Tutor Leave Request */}
                        {isMainLeave && (
                          <div className="bg-white dark:bg-dark-bg p-2 rounded-lg border border-amber-500/20 space-y-1">
                            <div className="flex items-center justify-between text-[10px]">
                              <span className="font-black text-amber-700 dark:text-amber-300">主教請假</span>
                              <span className="font-bold text-gray-600 dark:text-gray-300">
                                導師: {mainApplicant?.fullName || session.main_tutor_id}
                              </span>
                            </div>
                            <div className="flex items-center gap-1 pt-0.5">
                              <button
                                onClick={() => setSelectedSession(session)}
                                className="flex-1 py-1 px-2 bg-amber-500 hover:bg-amber-600 text-white rounded-md text-[9px] font-black text-center transition-all"
                              >
                                調派導師
                              </button>
                              <button
                                onClick={() => handlePushToPublicPool(session, 'main')}
                                className="py-1 px-2 bg-white dark:bg-dark-card border border-gray-200 dark:border-dark-border text-gray-600 dark:text-gray-300 hover:bg-gray-50 rounded-md text-[9px] font-bold text-center transition-all"
                                title="放至公共代課池"
                              >
                                開放補位
                              </button>
                            </div>
                          </div>
                        )}

                        {/* Assistant Tutor Leave Requests */}
                        {asstLeaves.map(al => {
                          const applicant = tutorUsers.find(u => u.id === al.tutor_id);
                          return (
                            <div key={al.idx} className="bg-white dark:bg-dark-bg p-2 rounded-lg border border-amber-500/20 space-y-1">
                              <div className="flex items-center justify-between text-[10px]">
                                <span className="font-black text-amber-700 dark:text-amber-300">
                                  助教名額 #{al.idx + 1} 請假
                                </span>
                                <span className="font-bold text-gray-600 dark:text-gray-300">
                                  導師: {applicant?.fullName || al.tutor_id}
                                </span>
                              </div>
                              <div className="flex items-center gap-1 pt-0.5">
                                <button
                                  onClick={() => setSelectedSession(session)}
                                  className="flex-1 py-1 px-2 bg-amber-500 hover:bg-amber-600 text-white rounded-md text-[9px] font-black text-center transition-all"
                                >
                                  調派導師
                                </button>
                                <button
                                  onClick={() => handlePushToPublicPool(session, 'assistant', al.idx)}
                                  className="py-1 px-2 bg-white dark:bg-dark-card border border-gray-200 dark:border-dark-border text-gray-600 dark:text-gray-300 hover:bg-gray-50 rounded-md text-[9px] font-bold text-center transition-all"
                                  title="放至公共代課池"
                                >
                                  開放補位
                                </button>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {/* Public Waiting list for claiming & WhatsApp recruiting */}
          <div className="bg-white dark:bg-dark-card border border-gray-100 dark:border-dark-border rounded-2xl p-5 shadow-sm space-y-4">
            <div className="border-b border-gray-100 dark:border-dark-border pb-3 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-xs font-black text-green-600 dark:text-green-500 uppercase tracking-wider flex items-center gap-1.5 min-w-0">
                  <UserPlus className="w-3.5 h-3.5 shrink-0" />
                  <span className="truncate">公共代課/補堂專區</span>
                </h3>
                <span className="bg-green-100 dark:bg-green-950/60 text-green-700 dark:text-green-400 text-[10px] px-2 py-0.5 rounded-full font-black shrink-0">
                  {publicPoolSessions.length}
                </span>
              </div>
              {isMaster && publicPoolSessions.length > 0 && (
                <button
                  type="button"
                  onClick={() => openWhatsappModalForBatch(publicPoolSessions)}
                  className="w-full py-2 px-3 bg-emerald-600 hover:bg-emerald-700 active:scale-[0.98] text-white rounded-xl text-[11px] font-black flex items-center justify-center gap-1.5 shadow-2xs transition-all cursor-pointer"
                  title="複製所有公眾池課堂訊息貼至 WhatsApp 群組"
                >
                  <Share2 className="w-3.5 h-3.5 shrink-0" />
                  <span className="truncate">一鍵彙總招募訊息 ({publicPoolSessions.length} 堂)</span>
                </button>
              )}
            </div>

            {publicPoolSessions.length === 0 ? (
              <p className="text-[10px] text-gray-400 font-medium text-center py-4">目前代課池全數認領完畢，暫無空缺。</p>
            ) : (
              <div className="space-y-3 max-h-[300px] overflow-y-auto pr-1">
                {publicPoolSessions.map(session => {
                  const mainVacant = session.main_tutor_status === 'vacant' || !session.main_tutor_id;
                  const assts = getAssistantTutors(session);

                  const mainCalc = calculateTutorPayment(
                    session.base_duration || 1.0,
                    session.main_tutor_rate || 0,
                    session.main_tutor_hour_subsidy || 0,
                    session.main_tutor_rate_subsidy || 0,
                    session.main_tutor_extra_subsidy || 0,
                    session.meal_break_duration || 0,
                    session.main_tutor_rate_tiers
                  );

                  return (
                    <div key={session.id} className="bg-green-500/5 border border-green-500/10 rounded-xl p-3 text-xs space-y-2.5">
                      <div className="flex justify-between items-start gap-1">
                        <span className="font-black text-gray-800 dark:text-gray-200">
                          {session.course_name}
                        </span>
                        <span className="bg-green-500/10 text-green-600 text-[9px] px-1.5 py-0.5 rounded-full font-black">
                          代課招募
                        </span>
                      </div>

                      <div className="text-[10px] text-gray-500 space-y-2">
                        <div className="font-medium">
                          📅 {session.session_date} ({session.start_time}-{session.end_time}, {session.base_duration}h)
                        </div>

                        <div className="space-y-1.5 pt-1.5 border-t border-green-500/10">
                          {mainVacant && (
                            <div className="flex items-center justify-between bg-white dark:bg-dark-bg p-2 rounded-xl border border-gray-100 dark:border-dark-border shadow-2xs">
                              <div className="space-y-0.5">
                                <div className="flex items-center gap-1.5">
                                  <span className="px-1.5 py-0.5 bg-brand-blue/10 text-brand-blue font-black rounded text-[9px]">
                                    主教空缺
                                  </span>
                                  <span className="font-black text-green-600 dark:text-green-400 text-xs">
                                    ${mainCalc.total} HKD
                                  </span>
                                </div>
                                <div className="text-[9px] text-gray-400 font-medium">
                                  ${mainCalc.finalRate}/h × {mainCalc.finalHours}h
                                  {session.main_tutor_extra_subsidy ? ` (+$${session.main_tutor_extra_subsidy})` : ''}
                                </div>
                              </div>
                              {!isMaster && (
                                <button
                                  onClick={() => handleClaimSession(session, 'main')}
                                  className="bg-brand-blue text-white py-1.5 px-2.5 rounded-lg font-black text-[10px] hover:bg-brand-blue/90 shadow-2xs transition-all whitespace-nowrap"
                                >
                                  認領 ($${mainCalc.total})
                                </button>
                              )}
                            </div>
                          )}

                          {assts.map((asst, asstIdx) => {
                            const isVacant = (asst.status === 'vacant' || !asst.tutor_id) && asst.status !== 'not_needed';
                            if (!isVacant) return null;

                            const asstCalc = calculateTutorPayment(
                              session.base_duration || 1.0,
                              asst.rate || 0,
                              asst.hour_subsidy || 0,
                              asst.rate_subsidy || 0,
                              asst.extra_subsidy || 0,
                              session.meal_break_duration || 0,
                              asst.rate_tiers
                            );

                            return (
                              <div key={asstIdx} className="flex items-center justify-between bg-white dark:bg-dark-bg p-2 rounded-xl border border-gray-100 dark:border-dark-border shadow-2xs">
                                <div className="space-y-0.5">
                                  <div className="flex items-center gap-1.5">
                                    <span className="px-1.5 py-0.5 bg-teal-500/10 text-teal-600 font-black rounded text-[9px]">
                                      助教名額 #{asstIdx + 1} 空缺
                                    </span>
                                    <span className="font-black text-teal-600 dark:text-teal-400 text-xs">
                                      ${asstCalc.total} HKD
                                    </span>
                                  </div>
                                  <div className="text-[9px] text-gray-400 font-medium">
                                    ${asstCalc.finalRate}/h × {asstCalc.finalHours}h
                                    {asst.extra_subsidy ? ` (+$${asst.extra_subsidy})` : ''}
                                  </div>
                                </div>
                                {!isMaster && (
                                  <button
                                    onClick={() => handleClaimSession(session, 'assistant', asstIdx)}
                                    className="bg-teal-600 text-white py-1.5 px-2.5 rounded-lg font-black text-[10px] hover:bg-teal-700 shadow-2xs transition-all whitespace-nowrap"
                                  >
                                    認領 ($${asstCalc.total})
                                  </button>
                                )}
                              </div>
                            );
                          })}
                        </div>

                        {/* Master Quick Action to Generate WhatsApp message or View Details */}
                        {isMaster && (
                          <div className="pt-2 flex items-center gap-1.5 border-t border-green-500/10">
                            <button
                              type="button"
                              onClick={() => openWhatsappModalForSession(session)}
                              className="flex-1 bg-emerald-600 text-white py-1.5 px-2.5 rounded-lg font-black text-[10px] hover:bg-emerald-700 shadow-2xs transition-all flex items-center justify-center gap-1"
                            >
                              <Share2 className="w-3.5 h-3.5" />
                              <span>產生 WhatsApp 訊息</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => setSelectedSession(session)}
                              className="bg-white dark:bg-dark-bg text-gray-700 dark:text-gray-300 border border-gray-200 dark:border-dark-border py-1.5 px-2.5 rounded-lg font-bold text-[10px] hover:bg-gray-50 transition-all"
                            >
                              詳細
                            </button>
                          </div>
                        )}

                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>

        {/* Right Side: Google Calendar Render Stage */}
        <div className="lg:col-span-8 xl:col-span-9 2xl:col-span-9 space-y-6">
          <div className="bg-white dark:bg-dark-card border border-gray-100 dark:border-dark-border rounded-2xl shadow-sm overflow-hidden">
            
            {/* Calendar Controls (Header of Calendar) */}
            <div className="flex flex-col sm:flex-row items-center justify-between p-4 border-b border-gray-100 dark:border-dark-border bg-gray-50/50 dark:bg-dark-bg/50 gap-4">
              <div className="flex items-center gap-3">
                <div className="flex bg-white dark:bg-dark-card border border-gray-200 dark:border-dark-border rounded-xl p-0.5 shadow-xs">
                  <button
                    onClick={prevPeriod}
                    className="p-1.5 hover:bg-gray-50 rounded-lg text-gray-600 dark:text-gray-400 transition-colors"
                  >
                    <ChevronLeft className="w-4 h-4" />
                  </button>
                  <button
                    onClick={setToday}
                    className="px-3 py-1 text-xs font-black text-gray-700 dark:text-gray-300 hover:bg-gray-50 rounded-lg transition-colors border-x border-gray-100 dark:border-dark-border"
                  >
                    今天
                  </button>
                  <button
                    onClick={nextPeriod}
                    className="p-1.5 hover:bg-gray-50 rounded-lg text-gray-600 dark:text-gray-400 transition-colors"
                  >
                    <ChevronRight className="w-4 h-4" />
                  </button>
                </div>

                <h2 className="text-base md:text-lg font-black text-gray-900 dark:text-white tracking-tight">
                  {currentDate.toLocaleString('zh-HK', { 
                    year: 'numeric', 
                    month: viewMode === 'month' ? 'long' : 'long',
                    day: viewMode === 'week' ? 'numeric' : undefined
                  })}
                </h2>
              </div>

              <div className="flex items-center gap-1.5 text-xs text-gray-500 font-bold">
                <span className="w-2.5 h-2.5 rounded-full bg-brand-blue inline-block"></span>
                <span>主教課堂</span>
                <span className="w-2.5 h-2.5 rounded-full bg-teal-500 inline-block ml-2"></span>
                <span>助教課堂</span>
              </div>
            </div>

            {/* Render MONTH VIEW */}
            {viewMode === 'month' && (
              <div className="p-4">
                {/* Week name row */}
                <div className="grid grid-cols-7 gap-1 text-center text-xs font-black text-gray-400 uppercase tracking-wider mb-2">
                  <div>週日</div>
                  <div>週一</div>
                  <div>週二</div>
                  <div>週三</div>
                  <div>週四</div>
                  <div>週五</div>
                  <div>週六</div>
                </div>

                {/* Calendar Grid cells */}
                <div className="grid grid-cols-7 gap-1 bg-gray-100 dark:bg-dark-border rounded-xl overflow-hidden border border-gray-100 dark:border-dark-border">
                  {monthData.map((cell, index) => {
                    const cellSessions = filteredSessions.filter(s => s.session_date === cell.dateStr).sort((a, b) => (a.start_time || '').localeCompare(b.start_time || ''));
                    const isToday = cell.dateStr === new Date().toISOString().split('T')[0];

                    return (
                      <div
                        key={index}
                        className={`min-h-[120px] sm:min-h-[140px] md:min-h-[160px] xl:min-h-[185px] bg-white dark:bg-dark-card p-2 md:p-3 flex flex-col justify-between group transition-all hover:bg-gray-50/50 ${
                          !cell.isCurrentMonth ? 'opacity-30' : ''
                        }`}
                      >
                        <div className="flex justify-between items-center mb-1">
                          <span className={`text-[11px] font-black w-6 h-6 rounded-full flex items-center justify-center ${
                            isToday ? 'bg-brand-blue text-white shadow-xs' : 'text-gray-700 dark:text-gray-300'
                          }`}>
                            {cell.dayNum}
                          </span>

                          {isMaster && cell.isCurrentMonth && (
                            <button
                              onClick={() => {
                                setStartDate(cell.dateStr);
                                setEndDate(cell.dateStr);
                                setIsFormOpen(true);
                              }}
                              className="opacity-0 group-hover:opacity-100 p-1 bg-brand-blue/10 hover:bg-brand-blue text-brand-blue hover:text-white rounded-lg transition-all"
                              title="在此日期快速排課"
                            >
                              <Plus className="w-3 h-3" />
                            </button>
                          )}
                        </div>

                        {/* Cell sessions List */}
                        <div className="flex-1 space-y-1.5 overflow-y-auto max-h-[100px] sm:max-h-[120px] md:max-h-[140px] xl:max-h-[165px] scrollbar-thin">
                          {cellSessions.map(session => {
                            const isMyMain = isUserMatch(session.main_tutor_id, user) || 
                                             (session.check_in_tutor_id && isUserMatch(session.check_in_tutor_id, user));
                            const assts = getAssistantTutors(session);
                            const isMyAsst = assts.some(a => isUserMatch(a.tutor_id, user)) || isUserMatch(session.assistant_tutor_id, user);
                            const isVacant = session.main_tutor_status === 'vacant' || !session.main_tutor_id || assts.some(a => a.status === 'vacant' || (!a.tutor_id && a.status !== 'not_needed'));
                            const isPublicPool = session.is_public_pool || isVacant;
                            
                            // Colors
                            let itemColor = 'bg-brand-blue/10 border-brand-blue/30 text-brand-blue font-bold';
                            if (isMyMain) {
                              itemColor = 'bg-brand-blue text-white shadow-2xs font-black';
                            } else if (isMyAsst) {
                              itemColor = 'bg-teal-600 text-white shadow-2xs font-black';
                            } else if (isPublicPool) {
                              itemColor = 'bg-emerald-500/15 border-emerald-500/40 text-emerald-700 dark:text-emerald-300 border-dashed font-black';
                            } else if (session.main_tutor_status === 'leave_requested' || session.assistant_tutor_status === 'leave_requested') {
                              itemColor = 'bg-amber-500/10 border-amber-500/30 text-amber-600 dark:text-amber-400 font-bold';
                            } else if (!isMaster) {
                              itemColor = 'bg-gray-100 dark:bg-dark-bg/80 border-gray-200 dark:border-dark-border text-gray-700 dark:text-gray-300 font-medium';
                            }

                            const assignedTutor = tutorUsers.find(u => u.id === session.main_tutor_id);
                            const tutorName = assignedTutor ? (assignedTutor.fullName || assignedTutor.username) : '';

                            return (
                              <div
                                key={session.id}
                                onClick={() => setSelectedSession(session)}
                                className={`p-1 rounded-lg border text-[10px] leading-tight cursor-pointer truncate hover:scale-[1.02] transition-transform ${itemColor}`}
                                title={`${session.course_name} (${session.start_time})${tutorName ? ` - 導師: ${tutorName}` : ''}`}
                              >
                                {session.start_time} {session.course_name} {isMyMain ? '(我任教)' : isMyAsst ? '(我助教)' : isPublicPool ? '(招募中)' : (tutorName ? `(${tutorName})` : '')}
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Render WEEK VIEW */}
            {viewMode === 'week' && (
              <div className="p-4">
                <div className="grid grid-cols-7 gap-2">
                  {weekDays.map((day, idx) => {
                    const daySessions = filteredSessions.filter(s => s.session_date === day.dateStr).sort((a, b) => (a.start_time || '').localeCompare(b.start_time || ''));
                    const isToday = day.dateStr === new Date().toISOString().split('T')[0];

                    return (
                      <div 
                        key={idx} 
                        className={`bg-gray-50/50 dark:bg-dark-bg/30 border border-gray-100 dark:border-dark-border rounded-xl p-3 min-h-[350px] space-y-3 ${
                          isToday ? 'ring-2 ring-brand-blue ring-offset-2 dark:ring-offset-dark-card' : ''
                        }`}
                      >
                        <div className="text-center border-b border-gray-100 dark:border-dark-border pb-2">
                          <div className="text-[10px] text-gray-400 font-bold uppercase">{day.dayName}</div>
                          <div className="text-base font-black text-gray-800 dark:text-gray-200 mt-0.5">{day.dayNum}</div>
                        </div>

                        <div className="space-y-2">
                          {daySessions.length === 0 ? (
                            <div className="text-center py-8 text-[10px] text-gray-400 font-medium">無課堂</div>
                          ) : (
                            daySessions.map(session => {
                              const isMyMain = isUserMatch(session.main_tutor_id, user) || 
                                               (session.check_in_tutor_id && isUserMatch(session.check_in_tutor_id, user));
                              const assts = getAssistantTutors(session);
                              const isMyAsst = assts.some(a => isUserMatch(a.tutor_id, user)) || isUserMatch(session.assistant_tutor_id, user);
                              const isVacant = session.main_tutor_status === 'vacant' || !session.main_tutor_id || assts.some(a => a.status === 'vacant' || (!a.tutor_id && a.status !== 'not_needed'));
                              const isPublicPool = session.is_public_pool || isVacant;

                              let cardColor = 'border-l-4 border-brand-blue bg-brand-blue/5 text-brand-blue';
                              if (isMyMain) {
                                cardColor = 'border-l-4 border-blue-600 bg-blue-50 dark:bg-blue-950/40 text-blue-700 dark:text-blue-300 font-bold';
                              } else if (isMyAsst) {
                                cardColor = 'border-l-4 border-teal-500 bg-teal-50 dark:bg-teal-950/40 text-teal-700 dark:text-teal-300 font-bold';
                              } else if (isPublicPool) {
                                cardColor = 'border-l-4 border-emerald-500 bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300';
                              } else if (!isMaster) {
                                cardColor = 'border-l-4 border-gray-300 bg-gray-50 dark:bg-dark-bg/60 text-gray-700 dark:text-gray-300';
                              }

                              const assignedTutor = tutorUsers.find(u => u.id === session.main_tutor_id);
                              const tutorName = assignedTutor ? (assignedTutor.fullName || assignedTutor.username) : '';

                              return (
                                <div
                                  key={session.id}
                                  onClick={() => setSelectedSession(session)}
                                  className={`p-2.5 rounded-xl border border-gray-150 dark:border-dark-border/50 text-[10px] leading-tight cursor-pointer hover:scale-[1.02] transition-all ${cardColor}`}
                                >
                                  <div className="flex items-center justify-between gap-1 mb-1">
                                    <div className="flex items-center gap-1">
                                      <Clock className="w-3 h-3 shrink-0" />
                                      <span className="font-mono">{session.start_time} - {session.end_time}</span>
                                    </div>
                                    {isMyMain && <span className="text-[9px] bg-blue-600 text-white px-1.5 py-0.2 rounded font-bold">我主教</span>}
                                    {isMyAsst && <span className="text-[9px] bg-teal-600 text-white px-1.5 py-0.2 rounded font-bold">我助教</span>}
                                    {isPublicPool && <span className="text-[9px] bg-emerald-600 text-white px-1.5 py-0.2 rounded font-bold">待代課</span>}
                                  </div>
                                  <div className="font-bold leading-normal text-xs line-clamp-2">
                                    {session.course_name}
                                  </div>
                                  {!isMyMain && !isMyAsst && tutorName && (
                                    <div className="text-[10px] text-gray-500 dark:text-gray-400 mt-1">
                                      導師: {tutorName}
                                    </div>
                                  )}
                                </div>
                              );
                            })
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Render AGENDA VIEW */}
            {viewMode === 'agenda' && (
              <div className="p-4">
                {filteredSessions.length === 0 ? (
                  <div className="text-center py-12 text-gray-400 font-bold">
                    目前選定的篩選條件下，無任何上課日程記錄。
                  </div>
                ) : (
                  <div className="overflow-x-auto border border-gray-100 dark:border-dark-border rounded-xl">
                    <table className="w-full text-left border-collapse">
                      <thead>
                        <tr className="bg-gray-50 dark:bg-dark-bg border-b border-gray-100 dark:border-dark-border text-[11px] font-black uppercase text-gray-400 tracking-wider">
                          <th className="px-6 py-3">日期</th>
                          <th className="px-6 py-3">時間 (時數)</th>
                          <th className="px-6 py-3">課程名稱</th>
                          <th className="px-6 py-3">主教導師</th>
                          <th className="px-6 py-3">助教導師</th>
                          <th className="px-6 py-3 text-right">狀態 / 實收薪酬</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-gray-100 dark:divide-dark-border text-xs">
                        {filteredSessions.slice().sort((a,b) => {
                          const dateCompare = (a.session_date || '').localeCompare(b.session_date || '');
                          if (dateCompare !== 0) return dateCompare;
                          return (a.start_time || '').localeCompare(b.start_time || '');
                        }).map(session => {
                          const mainTutor = tutorUsers.find(u => u.id === session.main_tutor_id);
                          const assts = getAssistantTutors(session);
                          const primaryAsst = assts[0];
                          const asstTutor = primaryAsst ? tutorUsers.find(u => u.id === primaryAsst.tutor_id) : (session.assistant_tutor_id ? tutorUsers.find(u => u.id === session.assistant_tutor_id) : null);
                          
                          // Salary calculations for current tutor
                          const isMain = isUserMatch(session.main_tutor_id, user) || 
                                         (session.check_in_tutor_id && isUserMatch(session.check_in_tutor_id, user));
                          const targetAsst = !isMain ? assts.find(a => isUserMatch(a.tutor_id, user)) : null;
                          const isAsst = !isMain && (!!targetAsst || isUserMatch(session.assistant_tutor_id, user));

                          const mainVacant = session.main_tutor_status === 'vacant' || !session.main_tutor_id;
                          const asstVacant = assts.some(a => (a.status === 'vacant' || !a.tutor_id) && a.status !== 'not_needed');

                          let myCalcTotal = 0;
                          if (isMain) {
                            const hrSub = Number(session.main_tutor_hour_subsidy) || 0;
                            const rateSub = Number(session.main_tutor_rate_subsidy) || 0;
                            const extraSub = Number(session.main_tutor_extra_subsidy) || 0;
                            const calc = calculateTutorPayment(session.base_duration, session.main_tutor_rate || 0, hrSub, rateSub, extraSub, session.meal_break_duration || 0, session.main_tutor_rate_tiers, session.main_tutor_subsidy_reason);
                            myCalcTotal = calc.total;
                          } else if (isAsst) {
                            const asstRate = targetAsst?.rate || session.assistant_tutor_rate || 0;
                            const hrSub = targetAsst?.hour_subsidy || session.assistant_tutor_hour_subsidy || 0;
                            const rateSub = targetAsst?.rate_subsidy || session.assistant_tutor_rate_subsidy || 0;
                            const extraSub = targetAsst?.extra_subsidy || session.assistant_tutor_extra_subsidy || 0;
                            const asstTiers = targetAsst?.rate_tiers || session.assistant_tutor_rate_tiers;
                            const asstReason = targetAsst?.subsidy_reason || session.assistant_tutor_subsidy_reason || '';
                            const calc = calculateTutorPayment(session.base_duration, asstRate, hrSub, rateSub, extraSub, session.meal_break_duration || 0, asstTiers, asstReason);
                            myCalcTotal = calc.total;
                          }

                          return (
                            <tr 
                              key={session.id} 
                              onClick={() => setSelectedSession(session)}
                              className="hover:bg-gray-50/50 cursor-pointer text-gray-700 dark:text-gray-300 font-medium"
                            >
                              <td className="px-6 py-3 font-bold">{session.session_date}</td>
                              <td className="px-6 py-3 font-mono">
                                {session.start_time} - {session.end_time} ({session.base_duration}h)
                              </td>
                              <td className="px-6 py-3 font-bold text-gray-900 dark:text-white">{session.course_name}</td>
                              <td className="px-6 py-3">
                                {mainTutor?.fullName || session.main_tutor_id || <span className="text-amber-500 font-bold">待招募/懸空</span>}
                              </td>
                              <td className="px-6 py-3">
                                {session.assistant_tutor_status === 'not_needed' ? (
                                  <span className="text-gray-400 font-normal">不需要助教</span>
                                ) : (
                                  asstTutor?.fullName || session.assistant_tutor_id || <span className="text-amber-500 font-bold">待招募/懸空</span>
                                )}
                              </td>
                              <td className="px-6 py-3 text-right">
                                {isMaster ? (
                                  <span className="text-gray-500 font-bold">點擊查看詳情</span>
                                ) : isMain ? (
                                  <span className="font-black text-brand-blue">${myCalcTotal} HKD (我任教)</span>
                                ) : isAsst ? (
                                  <span className="font-black text-teal-600">${myCalcTotal} HKD (我助教)</span>
                                ) : mainVacant && asstVacant ? (
                                  <span className="font-bold text-emerald-600">公開招募中 (主/助教)</span>
                                ) : mainVacant ? (
                                  <span className="font-bold text-brand-blue">招募主教</span>
                                ) : asstVacant ? (
                                  <span className="font-bold text-teal-600">招募助教</span>
                                ) : (
                                  <span className="text-gray-400 font-bold">已額滿</span>
                                )}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* MODAL 1: ADD / EDIT COURSE FORM (Master Only) */}
      {isFormOpen && isMaster && (
        <div className="fixed inset-0 bg-black/60 backdrop-blur-xs flex items-center justify-center p-2 sm:p-4 z-50 animate-in fade-in">
          <div className="bg-white dark:bg-dark-card border border-gray-100 dark:border-dark-border rounded-2xl w-full max-w-2xl max-h-[90vh] sm:max-h-[85vh] flex flex-col shadow-2xl animate-in zoom-in-95 my-auto overflow-hidden">
            
            <div className="p-4 sm:p-5 border-b border-gray-100 dark:border-dark-border shrink-0 flex items-center justify-between bg-white dark:bg-dark-card">
              <h2 className="text-base sm:text-lg font-black text-gray-900 dark:text-white flex items-center gap-2">
                <CalendarIcon className="text-brand-blue w-5 h-5 shrink-0" />
                <span>{editingCourseId ? '修改到校課程設定' : '新增到校課程與排課日程'}</span>
              </h2>
              <button onClick={closeForm} className="p-1.5 hover:bg-gray-100 dark:hover:bg-gray-800 rounded-lg text-gray-400">
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleSaveCourse} className="flex flex-col flex-1 overflow-hidden min-h-0">
              <div className="p-4 sm:p-6 flex-1 overflow-y-auto space-y-6 touch-pan-y">
              
              {/* Course details */}
              <div className="space-y-4">
                <h3 className="text-xs font-black text-gray-400 uppercase tracking-wider">1. 基礎課程資訊</h3>
                
                <div className="space-y-1.5">
                  <label className="text-xs font-bold text-gray-500 dark:text-gray-400">課程/學校班別名稱</label>
                  <input
                    type="text"
                    value={courseName}
                    onChange={(e) => setCourseName(e.target.value)}
                    placeholder="例如: 聖保羅小學 智能機器人A班"
                    className="w-full px-4 py-2 bg-gray-50 dark:bg-dark-bg border border-gray-100 dark:border-dark-border rounded-xl text-xs font-bold focus:outline-none focus:ring-2 focus:ring-brand-blue"
                  />
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                  {recurrence !== 'specific_dates' && (
                    <div className="space-y-1.5">
                      <label className="text-xs font-bold text-gray-500 dark:text-gray-400">開始日期</label>
                      <input
                        type="date"
                        value={startDate}
                        onChange={(e) => {
                          const val = e.target.value;
                          setStartDate(val);
                          if (val) {
                            const d = new Date(val);
                            if (!isNaN(d.getTime())) {
                              if (selectedWeekdays.length <= 1) {
                                setSelectedWeekdays([d.getDay()]);
                              }
                            }
                          }
                        }}
                        className="w-full px-4 py-2 bg-gray-50 dark:bg-dark-bg border border-gray-100 dark:border-dark-border rounded-xl text-xs font-bold"
                      />
                    </div>
                  )}

                  <div className={`space-y-1.5 ${recurrence === 'specific_dates' ? 'sm:col-span-3' : ''}`}>
                    <label className="text-xs font-bold text-gray-500 dark:text-gray-400">重複與排課規則</label>
                    <select
                      value={recurrence}
                      onChange={(e) => {
                        const val = e.target.value as any;
                        setRecurrence(val);
                        if (val === 'specific_dates' && startDate) {
                          const d = new Date(startDate);
                          if (!isNaN(d.getTime())) setPickerCalendarMonth(d);
                          if (selectedSpecificDates.length === 0) {
                            toggleSpecificDate(startDate);
                          }
                        }
                      }}
                      className="w-full px-4 py-2 bg-gray-50 dark:bg-dark-bg border border-gray-100 dark:border-dark-border rounded-xl text-xs font-bold"
                    >
                      <option value="weekly">每週重複 (Weekly / 依星期幾固定上課)</option>
                      <option value="specific_dates">自選指定多個日子 (可任意點選多個特定日期)</option>
                      <option value="single">單堂課程 (Single Date / 僅上一堂)</option>
                    </select>
                  </div>

                  {recurrence === 'weekly' && (
                    <div className="space-y-1.5">
                      <label className="text-xs font-bold text-gray-500 dark:text-gray-400">完結日期</label>
                      <input
                        type="date"
                        value={endDate}
                        onChange={(e) => setEndDate(e.target.value)}
                        className="w-full px-4 py-2 bg-gray-50 dark:bg-dark-bg border border-gray-100 dark:border-dark-border rounded-xl text-xs font-bold"
                      />
                    </div>
                  )}
                </div>

                {/* Specific Dates Multi-Date Picker */}
                {recurrence === 'specific_dates' && (
                  <div className="space-y-4 bg-purple-500/5 dark:bg-purple-500/10 p-4 rounded-2xl border border-purple-500/20 animate-in fade-in">
                    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-purple-200/50 dark:border-purple-800/40 pb-3">
                      <div>
                        <label className="text-xs font-black text-purple-700 dark:text-purple-300 flex items-center gap-1.5">
                          <CalendarRange className="w-4 h-4" />
                          <span>自選指定多個上課日子 (可任意挑選特定日期)</span>
                        </label>
                        <p className="text-[10px] text-gray-500 dark:text-gray-400 font-medium mt-0.5">
                          直接在下方月曆點擊日期進行選取或取消，或使用日期欄位直接加入。
                        </p>
                      </div>
                      <div className="flex items-center gap-2">
                        <span className="text-xs font-black px-2.5 py-1 rounded-full bg-purple-600 text-white shadow-xs">
                          已選 {selectedSpecificDates.length} 堂課
                        </span>
                        {selectedSpecificDates.length > 0 && (
                          <button
                            type="button"
                            onClick={clearAllSpecificDates}
                            className="text-[10px] font-bold text-red-500 hover:text-red-700 px-2 py-1 rounded-lg hover:bg-red-50 dark:hover:bg-red-950/30 transition-colors"
                          >
                            清空全部
                          </button>
                        )}
                      </div>
                    </div>

                    {/* Interactive Mini Calendar */}
                    <div className="bg-white dark:bg-dark-card border border-purple-100 dark:border-dark-border rounded-xl p-3.5 shadow-xs">
                      {/* Month Switcher */}
                      <div className="flex items-center justify-between mb-3 px-1">
                        <button
                          type="button"
                          onClick={() => setPickerCalendarMonth(prev => new Date(prev.getFullYear(), prev.getMonth() - 1, 1))}
                          className="p-1.5 hover:bg-gray-100 dark:hover:bg-dark-bg rounded-lg text-gray-600 dark:text-gray-300 transition-colors"
                          title="上一個月"
                        >
                          <ChevronLeft className="w-4 h-4" />
                        </button>
                        <div className="flex items-center gap-2">
                          <span className="text-xs font-black text-gray-900 dark:text-white">
                            {pickerCalendarMonth.getFullYear()}年 {pickerCalendarMonth.getMonth() + 1}月
                          </span>
                          <button
                            type="button"
                            onClick={() => setPickerCalendarMonth(new Date())}
                            className="text-[10px] font-bold text-purple-600 dark:text-purple-400 hover:underline"
                          >
                            回到本月
                          </button>
                        </div>
                        <button
                          type="button"
                          onClick={() => setPickerCalendarMonth(prev => new Date(prev.getFullYear(), prev.getMonth() + 1, 1))}
                          className="p-1.5 hover:bg-gray-100 dark:hover:bg-dark-bg rounded-lg text-gray-600 dark:text-gray-300 transition-colors"
                          title="下一個月"
                        >
                          <ChevronRight className="w-4 h-4" />
                        </button>
                      </div>

                      {/* Day of Week Headers */}
                      <div className="grid grid-cols-7 gap-1 text-center mb-1.5">
                        {['日', '一', '二', '三', '四', '五', '六'].map((day, idx) => (
                          <div 
                            key={day} 
                            className={`text-[10px] font-black py-1 ${
                              idx === 0 || idx === 6 ? 'text-amber-500' : 'text-gray-400'
                            }`}
                          >
                            {day}
                          </div>
                        ))}
                      </div>

                      {/* Calendar Day Grid */}
                      <div className="grid grid-cols-7 gap-1 text-center">
                        {renderPickerCalendarDays()}
                      </div>

                      {/* Quick Month Actions: Batch select specific weekday */}
                      <div className="mt-3 pt-2.5 border-t border-gray-100 dark:border-dark-border flex flex-wrap items-center gap-1 text-[10px]">
                        <span className="font-bold text-gray-400 mr-1">本月快速批量選取:</span>
                        {[1, 2, 3, 4, 5, 6, 0].map(w => {
                          const wLabel = ['日', '一', '二', '三', '四', '五', '六'][w];
                          return (
                            <button
                              key={w}
                              type="button"
                              onClick={() => toggleAllWeekdaysInCurrentMonth(w)}
                              className="px-2 py-0.5 rounded bg-gray-50 dark:bg-dark-bg hover:bg-purple-100 dark:hover:bg-purple-900/40 text-gray-600 dark:text-gray-300 font-bold border border-gray-200 dark:border-dark-border transition-colors"
                            >
                              選本月周{wLabel}
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    {/* Direct Date Input Addition */}
                    <div className="flex items-center gap-2 bg-white dark:bg-dark-card p-2 rounded-xl border border-purple-100 dark:border-dark-border">
                      <input
                        type="date"
                        value={specificDateInput}
                        onChange={(e) => setSpecificDateInput(e.target.value)}
                        className="flex-1 px-3 py-1.5 bg-gray-50 dark:bg-dark-bg border border-gray-200 dark:border-dark-border rounded-lg text-xs font-bold"
                      />
                      <button
                        type="button"
                        onClick={addSpecificDateFromInput}
                        disabled={!specificDateInput}
                        className="px-3.5 py-1.5 bg-purple-600 disabled:opacity-40 text-white rounded-lg text-xs font-black flex items-center gap-1 hover:bg-purple-700 transition-colors shadow-xs"
                      >
                        <Plus className="w-3.5 h-3.5" />
                        <span>加入指定日期</span>
                      </button>
                    </div>

                    {/* Selected Dates Chips List */}
                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between text-[11px] font-bold text-gray-500 dark:text-gray-400">
                        <span>已選定的上課日程清單 ({selectedSpecificDates.length})：</span>
                        {selectedSpecificDates.length > 0 && (
                          <span className="text-[10px] text-purple-600 dark:text-purple-400 font-bold">
                            {selectedSpecificDates[0]} 至 {selectedSpecificDates[selectedSpecificDates.length - 1]}
                          </span>
                        )}
                      </div>

                      {selectedSpecificDates.length === 0 ? (
                        <div className="p-4 rounded-xl border border-dashed border-purple-200 dark:border-purple-800/40 text-center text-xs text-gray-400">
                          尚未選取任何上課日子。請在上方月曆點擊日期加入，或使用輸入框添加。
                        </div>
                      ) : (
                        <div className="flex flex-wrap gap-1.5 max-h-40 overflow-y-auto p-2.5 bg-white dark:bg-dark-card border border-purple-100 dark:border-dark-border rounded-xl scrollbar-thin">
                          {selectedSpecificDates.map(dateStr => (
                            <span
                              key={dateStr}
                              className="inline-flex items-center gap-1 px-2.5 py-1 bg-purple-50 dark:bg-purple-950/50 text-purple-700 dark:text-purple-300 border border-purple-200 dark:border-purple-800/50 rounded-lg text-xs font-bold group shadow-2xs"
                            >
                              <span>{dateStr}</span>
                              <span className="text-[10px] text-purple-500 font-semibold">({getChineseWeekday(dateStr)})</span>
                              <button
                                type="button"
                                onClick={() => removeSpecificDate(dateStr)}
                                className="ml-0.5 text-purple-400 hover:text-red-500 p-0.5 rounded transition-colors"
                                title="移除此日期"
                              >
                                <X className="w-3 h-3" />
                              </button>
                            </span>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>
                )}

                {recurrence === 'weekly' && (
                  <div className="space-y-2 bg-brand-blue/5 dark:bg-brand-blue/10 p-3.5 rounded-2xl border border-brand-blue/20">
                    <div className="flex items-center justify-between">
                      <label className="text-xs font-black text-brand-blue dark:text-blue-300 flex items-center gap-1.5">
                        <CalendarRange className="w-4 h-4" />
                        <span>每週上課日子 (可多選，例如逢星期一、三)</span>
                      </label>
                      <span className="text-[10px] bg-brand-blue text-white font-bold px-2 py-0.5 rounded-full">
                        已選 {selectedWeekdays.length} 天/週
                      </span>
                    </div>
                    <div className="flex flex-wrap gap-2 pt-1">
                      {WEEKDAY_OPTIONS.map((opt) => {
                        const isSelected = selectedWeekdays.includes(opt.value);
                        return (
                          <button
                            key={opt.value}
                            type="button"
                            onClick={() => toggleWeekday(opt.value)}
                            className={`px-3 py-1.5 rounded-xl text-xs font-black transition-all flex items-center gap-1 ${
                              isSelected
                                ? 'bg-brand-blue text-white shadow-md shadow-brand-blue/20 scale-105'
                                : 'bg-white dark:bg-dark-card text-gray-600 dark:text-gray-300 border border-gray-200 dark:border-dark-border hover:bg-gray-100 dark:hover:bg-dark-border/40'
                            }`}
                          >
                            <span>周{opt.label}</span>
                            {isSelected && <Check className="w-3.5 h-3.5 stroke-[3]" />}
                          </button>
                        );
                      })}
                    </div>
                    
                    <div className="flex flex-wrap items-center gap-1.5 pt-1 text-[11px]">
                      <span className="font-bold text-gray-500 dark:text-gray-400">快速組合:</span>
                      <button
                        type="button"
                        onClick={() => setSelectedWeekdays([1, 3])}
                        className="text-[10px] font-bold text-brand-blue bg-brand-blue/10 hover:bg-brand-blue/20 px-2 py-0.5 rounded-md transition-colors"
                      >
                        逢星期一、三
                      </button>
                      <button
                        type="button"
                        onClick={() => setSelectedWeekdays([2, 4])}
                        className="text-[10px] font-bold text-brand-blue bg-brand-blue/10 hover:bg-brand-blue/20 px-2 py-0.5 rounded-md transition-colors"
                      >
                        逢星期二、四
                      </button>
                      <button
                        type="button"
                        onClick={() => setSelectedWeekdays([1, 3, 5])}
                        className="text-[10px] font-bold text-brand-blue bg-brand-blue/10 hover:bg-brand-blue/20 px-2 py-0.5 rounded-md transition-colors"
                      >
                        逢星期一、三、五
                      </button>
                      <button
                        type="button"
                        onClick={() => setSelectedWeekdays([1, 2, 3, 4, 5])}
                        className="text-[10px] font-bold text-brand-blue bg-brand-blue/10 hover:bg-brand-blue/20 px-2 py-0.5 rounded-md transition-colors"
                      >
                        逢星期一至五
                      </button>
                    </div>
                    <p className="text-[10px] text-gray-500 dark:text-gray-400 font-medium">
                      💡 系統會在「開始日期」至「完結日期」期間，自動為每個選定之星期日子 (如逢星期一、三) 生成對應的課堂日程。
                    </p>
                  </div>
                )}

                <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
                  <div className="space-y-1.5">
                    <label className="text-xs font-bold text-gray-500 dark:text-gray-400">上課時間 (Start)</label>
                    <input
                      type="time"
                      value={startTime}
                      onChange={(e) => setStartTime(e.target.value)}
                      className="w-full px-4 py-2 bg-gray-50 dark:bg-dark-bg border border-gray-100 dark:border-dark-border rounded-xl text-xs font-bold font-mono"
                    />
                  </div>

                  <div className="space-y-1.5">
                    <label className="text-xs font-bold text-gray-500 dark:text-gray-400">下課時間 (End)</label>
                    <input
                      type="time"
                      value={endTime}
                      onChange={(e) => setEndTime(e.target.value)}
                      className="w-full px-4 py-2 bg-gray-50 dark:bg-dark-bg border border-gray-100 dark:border-dark-border rounded-xl text-xs font-bold font-mono"
                    />
                  </div>

                  <div className="space-y-1.5">
                    <label className="text-xs font-bold text-gray-500 dark:text-gray-400">總課堂時數 (小時)</label>
                    <input
                      type="number"
                      step="0.01"
                      value={baseDuration}
                      disabled
                      className="w-full px-4 py-2 bg-gray-100 dark:bg-dark-bg text-gray-500 border border-gray-100 dark:border-dark-border rounded-xl text-xs font-bold font-mono"
                    />
                  </div>

                  <div className="space-y-1.5">
                    <label className="text-xs font-black text-amber-600 dark:text-amber-400 flex items-center gap-1">
                      <span>飯鐘扣減 (小時)</span>
                    </label>
                    <input
                      type="number"
                      step="0.25"
                      min="0"
                      value={mealBreakDuration}
                      onChange={(e) => setMealBreakDuration(Math.max(0, Number(e.target.value)))}
                      className="w-full px-4 py-2 bg-amber-50/50 dark:bg-amber-950/20 border border-amber-200 dark:border-amber-900/40 rounded-xl text-xs font-bold font-mono text-amber-700 dark:text-amber-300"
                      placeholder="如 1 小時"
                    />
                  </div>
                </div>

                {mealBreakDuration > 0 && (
                  <div className="text-[11px] font-bold text-amber-700 dark:text-amber-300 bg-amber-50 dark:bg-amber-950/30 p-2.5 rounded-xl border border-amber-200 dark:border-amber-900/40 flex items-center justify-between">
                    <span>💡 飯鐘扣除計算：淨上課計薪時數為 <b>{Math.max(0, baseDuration - mealBreakDuration)} 小時</b> (總時數 {baseDuration}h - 飯鐘 {mealBreakDuration}h)</span>
                  </div>
                )}
              </div>

              {/* Tutor派遣 and Wage Settings */}
              <div className="space-y-4 border-t border-gray-100 dark:border-dark-border pt-4">
                <div className="flex items-center justify-between">
                  <h3 className="text-xs font-black text-brand-blue uppercase tracking-wider">2. 主教派遣與薪酬補貼設定</h3>
                  
                  {/* Tiered Rate Toggle for Main Tutor */}
                  <label className="flex items-center gap-2 cursor-pointer text-xs font-bold text-brand-blue bg-brand-blue/10 hover:bg-brand-blue/15 px-3 py-1 rounded-lg transition-colors">
                    <input
                      type="checkbox"
                      checked={useMainTieredRate}
                      onChange={(e) => {
                        const checked = e.target.checked;
                        setUseMainTieredRate(checked);
                        if (checked && mainRateTiers.length === 0) {
                          setMainRateTiers([
                            { hours: 4, rate: 200, label: '首4小時' },
                            { hours: 2, rate: 100, label: '後2小時' }
                          ]);
                        }
                      }}
                      className="rounded text-brand-blue focus:ring-brand-blue"
                    />
                    <span>特別分段計算時薪 (例如 6鐘內 4鐘$200 / 2鐘$100)</span>
                  </label>
                </div>
                
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div className="space-y-1.5">
                    <label className="text-xs font-bold text-gray-500 dark:text-gray-400">指派主教導師</label>
                    <select
                      value={mainTutorId}
                      onChange={(e) => setMainTutorId(e.target.value)}
                      className="w-full px-4 py-2 bg-gray-50 dark:bg-dark-bg border border-gray-100 dark:border-dark-border rounded-xl text-xs font-bold"
                    >
                      <option value="">-- 未指派 (放入公共代課池) --</option>
                      {tutorUsers.map(u => (
                        <option key={u.id} value={u.id}>
                          {u.fullName ? `${u.fullName} (${u.username})` : u.username}
                        </option>
                      ))}
                    </select>
                  </div>

                  {!useMainTieredRate ? (
                    <div className="space-y-1.5">
                      <label className="text-xs font-bold text-gray-500 dark:text-gray-400">基礎單一時薪 ($/hr)</label>
                      <input
                        type="number"
                        value={mainTutorRate}
                        onChange={(e) => setMainTutorRate(Number(e.target.value))}
                        className="w-full px-4 py-2 bg-gray-50 dark:bg-dark-bg border border-gray-100 dark:border-dark-border rounded-xl text-xs font-bold font-mono"
                      />
                    </div>
                  ) : (
                    <div className="space-y-1.5 flex flex-col justify-end">
                      <div className="text-[11px] font-bold text-brand-blue bg-brand-blue/5 p-2 rounded-lg border border-brand-blue/10">
                        已啟用「分段時薪」計算，標準單一時薪將被分段列表取代。
                      </div>
                    </div>
                  )}
                </div>

                {/* Main Tutor Tiered Rates Config block */}
                {useMainTieredRate && (
                  <div className="bg-brand-blue/5 p-3.5 rounded-xl border border-brand-blue/15 space-y-3">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-black text-brand-blue uppercase">主教分段時薪設定 (Rate Tiers)</span>
                      <button
                        type="button"
                        onClick={() => setMainRateTiers([...mainRateTiers, { hours: 1, rate: 100, label: `段落 ${mainRateTiers.length + 1}` }])}
                        className="text-[10px] font-bold text-brand-blue bg-brand-blue/10 hover:bg-brand-blue/20 px-2 py-1 rounded-md"
                      >
                        + 新增分段
                      </button>
                    </div>

                    <div className="space-y-2">
                      {mainRateTiers.map((tier, idx) => (
                        <div key={idx} className="flex items-center gap-2 bg-white dark:bg-dark-bg p-2 rounded-lg border border-gray-200 dark:border-dark-border">
                          <input
                            type="text"
                            value={tier.label || ''}
                            onChange={(e) => {
                              const updated = [...mainRateTiers];
                              updated[idx].label = e.target.value;
                              setMainRateTiers(updated);
                            }}
                            placeholder="段落備註 (例: 首4鐘)"
                            className="w-28 px-2 py-1 bg-gray-50 dark:bg-dark-card border border-gray-200 rounded text-xs font-bold"
                          />
                          <TierHoursInput
                            hours={tier.hours}
                            onChange={(newHours) => {
                              const updated = [...mainRateTiers];
                              updated[idx].hours = newHours;
                              setMainRateTiers(updated);
                            }}
                          />
                          <span className="text-xs text-gray-400">×</span>
                          <div className="flex items-center gap-1 text-xs font-mono">
                            <span>$</span>
                            <input
                              type="number"
                              value={tier.rate}
                              onChange={(e) => {
                                const updated = [...mainRateTiers];
                                updated[idx].rate = Number(e.target.value);
                                setMainRateTiers(updated);
                              }}
                              className="w-20 px-2 py-1 bg-gray-50 dark:bg-dark-card border border-gray-200 rounded font-bold"
                            />
                            <span>/hr</span>
                          </div>
                          <span className="text-xs font-black text-brand-blue ml-auto">
                            = ${Math.round((tier.hours || 0) * (tier.rate || 0) * 100) / 100}
                          </span>
                          <button
                            type="button"
                            onClick={() => setMainRateTiers(mainRateTiers.filter((_, i) => i !== idx))}
                            className="text-red-500 hover:text-red-700 text-xs font-bold px-1.5"
                          >
                            ✕
                          </button>
                        </div>
                      ))}
                    </div>

                    <div className="text-[11px] font-bold text-brand-blue pt-1 flex justify-between border-t border-brand-blue/10">
                      <span>分段總時數: <b>{mainRateTiers.reduce((acc, t) => acc + (t.hours || 0), 0)} 小時</b></span>
                      <span>分段底薪小計: <b>${mainRateTiers.reduce((acc, t) => acc + (t.hours * t.rate || 0), 0)} HKD</b></span>
                    </div>
                  </div>
                )}

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 bg-brand-blue/5 p-4 rounded-xl border border-brand-blue/10">
                  <div className="space-y-1.5">
                    <label className="text-xs font-bold text-gray-500 dark:text-gray-400">鐘數補貼 (+個鐘)</label>
                    <input
                      type="number"
                      value={mainTutorHourSubsidy}
                      onChange={(e) => setMainTutorHourSubsidy(Number(e.target.value))}
                      className="w-full px-3 py-1.5 bg-white dark:bg-dark-bg border border-gray-150 rounded-lg text-xs font-bold font-mono text-brand-blue"
                      placeholder="如: 補1鐘則填 1"
                    />
                  </div>

                  <div className="space-y-1.5">
                    <label className="text-xs font-bold text-gray-500 dark:text-gray-400">
                      {useMainTieredRate ? '特別設定補貼時薪 ($/hr)' : '時薪提升補貼 (提升至$)'}
                    </label>
                    <input
                      type="number"
                      value={mainTutorRateSubsidy}
                      onChange={(e) => setMainTutorRateSubsidy(Number(e.target.value))}
                      className="w-full px-3 py-1.5 bg-white dark:bg-dark-bg border border-gray-150 rounded-lg text-xs font-bold font-mono text-brand-blue"
                      placeholder={useMainTieredRate ? "如: 補貼鐘數用 $150 算" : "如: 補至200則填 200"}
                    />
                  </div>

                  <div className="space-y-1.5">
                    <label className="text-xs font-bold text-gray-500 dark:text-gray-400">額外補貼 ($)</label>
                    <input
                      type="number"
                      value={mainTutorExtraSubsidy}
                      onChange={(e) => setMainTutorExtraSubsidy(Number(e.target.value))}
                      className="w-full px-3 py-1.5 bg-white dark:bg-dark-bg border border-gray-150 rounded-lg text-xs font-bold font-mono text-brand-blue"
                      placeholder="如: 外加20元則填 20"
                    />
                  </div>

                  {useMainTieredRate && (
                    <div className="col-span-1 sm:col-span-3 text-[10px] text-brand-blue font-medium bg-brand-blue/5 p-2 rounded-lg border border-brand-blue/10">
                      💡 分段計薪模式下：鐘數補貼 (+個鐘) 會以此「特別設定補貼時薪」計算薪酬；若未填則預設採用基礎/最後分段時薪。
                    </div>
                  )}
                </div>

                <div className="space-y-1.5">
                  <label className="text-xs font-bold text-gray-500 dark:text-gray-400">主教補貼原因說明</label>
                  <input
                    type="text"
                    value={mainTutorSubsidyReason}
                    onChange={(e) => setMainTutorSubsidyReason(e.target.value)}
                    placeholder="例如: 偏遠校區交通補貼 + 上課準備補貼一個鐘"
                    className="w-full px-4 py-2 bg-gray-50 dark:bg-dark-bg border border-gray-100 dark:border-dark-border rounded-xl text-xs font-bold"
                  />
                </div>
              </div>

              {/* Assistant Tutor Wage Settings */}
              <div className="space-y-4 border-t border-gray-100 dark:border-dark-border pt-4">
                <div className="flex items-center justify-between border-b border-gray-100 dark:border-dark-border pb-2">
                  <h3 className="text-xs font-black text-teal-600 uppercase tracking-wider flex items-center gap-1.5">
                    <Users className="w-4 h-4" />
                    <span>3. 助教團隊與薪酬補貼設定 ({assistantTutorsList.length} 個名額)</span>
                  </h3>
                  
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={handleAddAssistantTutorSlot}
                      className="px-3 py-1 bg-teal-600 hover:bg-teal-700 text-white rounded-lg text-xs font-black transition-all shadow-xs flex items-center gap-1"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      <span>+ 新增助教名額</span>
                    </button>
                    {assistantTutorsList.length > 0 && (
                      <button
                        type="button"
                        onClick={() => setAssistantTutorsList([])}
                        className="px-2.5 py-1 bg-gray-100 dark:bg-dark-bg text-gray-500 hover:text-gray-700 text-[11px] font-bold rounded-lg transition-colors"
                      >
                        清空/無需助教
                      </button>
                    )}
                  </div>
                </div>

                {assistantTutorsList.length === 0 ? (
                  <div className="p-4 bg-gray-50 dark:bg-dark-bg/50 rounded-2xl border border-dashed border-gray-200 dark:border-dark-border text-center text-xs text-gray-400 space-y-1">
                    <p className="font-bold text-gray-500 dark:text-gray-400">此課程目前設定為「不需要助教」</p>
                    <p className="text-[11px]">若此課程需要 1 位或多位助教，請點擊上方「+ 新增助教名額」進行設定。</p>
                  </div>
                ) : (
                  <div className="space-y-4">
                    {assistantTutorsList.map((asst, idx) => {
                      const isTiered = !!asst.use_tiered_rate;
                      const rateTiers = asst.rate_tiers || [];

                      return (
                        <div key={asst.id || idx} className="p-4 bg-teal-500/5 dark:bg-teal-500/10 rounded-2xl border border-teal-500/20 space-y-3">
                          <div className="flex items-center justify-between pb-2 border-b border-teal-500/15">
                            <span className="text-xs font-black text-teal-700 dark:text-teal-300 flex items-center gap-1.5">
                              <Users className="w-4 h-4 text-teal-600" />
                              <span>助教名額 #{idx + 1}</span>
                            </span>

                            <div className="flex items-center gap-3">
                              <label className="flex items-center gap-1.5 cursor-pointer text-xs font-bold text-teal-700 dark:text-teal-300">
                                <input
                                  type="checkbox"
                                  checked={isTiered}
                                  onChange={(e) => {
                                    const checked = e.target.checked;
                                    handleUpdateAssistantTutorSlot(idx, {
                                      use_tiered_rate: checked,
                                      rate_tiers: checked ? (rateTiers.length > 0 ? rateTiers : [{ hours: 4, rate: 120, label: '首4小時' }, { hours: 2, rate: 80, label: '後2小時' }]) : []
                                    });
                                  }}
                                  className="rounded text-teal-600 focus:ring-teal-500"
                                />
                                <span>啟用特別分段時薪</span>
                              </label>

                              <button
                                type="button"
                                onClick={() => handleRemoveAssistantTutorSlot(idx)}
                                className="text-red-500 hover:text-red-700 text-xs font-bold flex items-center gap-1 bg-red-500/10 hover:bg-red-500/20 px-2 py-1 rounded-lg transition-colors"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                                <span>刪除名額</span>
                              </button>
                            </div>
                          </div>

                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                            <div className="space-y-1">
                              <label className="text-[11px] font-bold text-gray-500">指派助教導師</label>
                              <select
                                value={asst.tutor_id || ''}
                                onChange={(e) => handleUpdateAssistantTutorSlot(idx, { tutor_id: e.target.value, status: e.target.value ? 'assigned' : 'vacant' })}
                                className="w-full px-3 py-1.5 bg-white dark:bg-dark-bg border border-gray-200 dark:border-dark-border rounded-xl text-xs font-bold"
                              >
                                <option value="">-- 未指派 (開放補位專區/代課池) --</option>
                                {tutorUsers.map(u => (
                                  <option key={u.id} value={u.id}>
                                    {u.fullName ? `${u.fullName} (${u.username})` : u.username}
                                  </option>
                                ))}
                              </select>
                            </div>

                            {!isTiered ? (
                              <div className="space-y-1">
                                <label className="text-[11px] font-bold text-gray-500">助教基礎時薪 ($/hr)</label>
                                <input
                                  type="number"
                                  value={asst.rate ?? 80}
                                  onChange={(e) => handleUpdateAssistantTutorSlot(idx, { rate: Number(e.target.value) })}
                                  className="w-full px-3 py-1.5 bg-white dark:bg-dark-bg border border-gray-200 dark:border-dark-border rounded-xl text-xs font-bold font-mono"
                                />
                              </div>
                            ) : (
                              <div className="space-y-1 flex flex-col justify-end">
                                <div className="text-[10px] font-bold text-teal-600 bg-teal-500/10 p-1.5 rounded-lg border border-teal-500/20">
                                  ⚡ 已啟用此助教的分段時薪計算
                                </div>
                              </div>
                            )}
                          </div>

                          {/* Tiered rate builder for this assistant tutor */}
                          {isTiered && (
                            <div className="bg-white/80 dark:bg-dark-bg/80 p-3 rounded-xl border border-teal-500/20 space-y-2">
                              <div className="flex items-center justify-between">
                                <span className="text-[11px] font-black text-teal-600 uppercase">分段時薪列表 (Rate Tiers)</span>
                                <button
                                  type="button"
                                  onClick={() => {
                                    const newTiers = [...rateTiers, { hours: 1, rate: 80, label: `段落 ${rateTiers.length + 1}` }];
                                    handleUpdateAssistantTutorSlot(idx, { rate_tiers: newTiers });
                                  }}
                                  className="text-[10px] font-bold text-teal-600 bg-teal-500/10 hover:bg-teal-500/20 px-2 py-0.5 rounded-md"
                                >
                                  + 新增分段
                                </button>
                              </div>

                              <div className="space-y-1.5">
                                {rateTiers.map((tier, tIdx) => (
                                  <div key={tIdx} className="flex items-center gap-2 bg-gray-50 dark:bg-dark-card p-1.5 rounded-lg border border-gray-200 dark:border-dark-border">
                                    <input
                                      type="text"
                                      value={tier.label || ''}
                                      onChange={(e) => {
                                        const updatedTiers = [...rateTiers];
                                        updatedTiers[tIdx].label = e.target.value;
                                        handleUpdateAssistantTutorSlot(idx, { rate_tiers: updatedTiers });
                                      }}
                                      placeholder="備註 (如:首4鐘)"
                                      className="w-24 px-2 py-1 bg-white dark:bg-dark-bg border border-gray-200 rounded text-[11px] font-bold"
                                    />
                                    <TierHoursInput
                                      hours={tier.hours}
                                      size="sm"
                                      onChange={(newHours) => {
                                        const updatedTiers = [...rateTiers];
                                        updatedTiers[tIdx].hours = newHours;
                                        handleUpdateAssistantTutorSlot(idx, { rate_tiers: updatedTiers });
                                      }}
                                    />
                                    <span className="text-xs text-gray-400">×</span>
                                    <div className="flex items-center gap-1 text-[11px] font-mono">
                                      <span>$</span>
                                      <input
                                        type="number"
                                        value={tier.rate}
                                        onChange={(e) => {
                                          const updatedTiers = [...rateTiers];
                                          updatedTiers[tIdx].rate = Number(e.target.value);
                                          handleUpdateAssistantTutorSlot(idx, { rate_tiers: updatedTiers });
                                        }}
                                        className="w-16 px-1.5 py-1 bg-white dark:bg-dark-bg border border-gray-200 rounded font-bold"
                                      />
                                      <span>/hr</span>
                                    </div>
                                    <span className="text-[11px] font-black text-teal-600 ml-auto">
                                      = ${tier.hours * tier.rate}
                                    </span>
                                    <button
                                      type="button"
                                      onClick={() => {
                                        const updatedTiers = rateTiers.filter((_, i) => i !== tIdx);
                                        handleUpdateAssistantTutorSlot(idx, { rate_tiers: updatedTiers });
                                      }}
                                      className="text-red-500 hover:text-red-700 text-xs font-bold px-1"
                                    >
                                      ✕
                                    </button>
                                  </div>
                                ))}
                              </div>
                            </div>
                          )}

                          {/* Subsidies for this assistant tutor */}
                          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-1">
                            <div className="space-y-1">
                              <label className="text-[11px] font-bold text-gray-500">鐘數補貼 (+個鐘)</label>
                              <input
                                type="number"
                                value={asst.hour_subsidy || 0}
                                onChange={(e) => handleUpdateAssistantTutorSlot(idx, { hour_subsidy: Number(e.target.value) })}
                                className="w-full px-2.5 py-1 bg-white dark:bg-dark-bg border border-gray-200 rounded-lg text-xs font-bold font-mono text-teal-600"
                                placeholder="如: 1"
                              />
                            </div>

                            <div className="space-y-1">
                              <label className="text-[11px] font-bold text-gray-500">
                                {isTiered ? '特別設定補貼時薪 ($/hr)' : '時薪提升補貼 ($)'}
                              </label>
                              <input
                                type="number"
                                value={asst.rate_subsidy || 0}
                                onChange={(e) => handleUpdateAssistantTutorSlot(idx, { rate_subsidy: Number(e.target.value) })}
                                className="w-full px-2.5 py-1 bg-white dark:bg-dark-bg border border-gray-200 rounded-lg text-xs font-bold font-mono text-teal-600"
                                placeholder={isTiered ? "例: 120" : "例: 100"}
                              />
                            </div>

                            <div className="space-y-1">
                              <label className="text-[11px] font-bold text-gray-500">額外補貼 ($)</label>
                              <input
                                type="number"
                                value={asst.extra_subsidy || 0}
                                onChange={(e) => handleUpdateAssistantTutorSlot(idx, { extra_subsidy: Number(e.target.value) })}
                                className="w-full px-2.5 py-1 bg-white dark:bg-dark-bg border border-gray-200 rounded-lg text-xs font-bold font-mono text-teal-600"
                                placeholder="例: 20"
                              />
                            </div>
                          </div>

                          <div className="space-y-1">
                            <input
                              type="text"
                              value={asst.subsidy_reason || ''}
                              onChange={(e) => handleUpdateAssistantTutorSlot(idx, { subsidy_reason: e.target.value })}
                              placeholder="助教補貼原因說明 (例: 教具箱搬運補貼)"
                              className="w-full px-3 py-1 bg-white dark:bg-dark-bg border border-gray-200 rounded-lg text-[11px] font-bold"
                            />
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              </div>

              {/* Form buttons */}
              <div className="p-4 sm:p-5 border-t border-gray-100 dark:border-dark-border shrink-0 bg-gray-50/80 dark:bg-dark-bg/80 flex items-center justify-end gap-3">
                <button
                  type="button"
                  onClick={closeForm}
                  className="px-4 py-2 rounded-xl border border-gray-200 dark:border-dark-border text-gray-500 hover:bg-gray-100 dark:hover:bg-dark-card text-xs font-black"
                >
                  取消
                </button>
                <button
                  type="submit"
                  className="px-6 py-2 rounded-xl bg-brand-blue text-white hover:bg-brand-blue/90 text-xs font-black tracking-wider shadow-sm"
                >
                  儲存並生成日程表
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL 2: SESSION DETAILS POPUP (Interactive details & Leave Requests) */}
      {selectedSession && (
        <div className="fixed inset-0 bg-black/60 backdrop-blur-xs flex items-center justify-center p-2 sm:p-4 z-50 animate-in fade-in">
          <div className="bg-white dark:bg-dark-card border border-gray-100 dark:border-dark-border rounded-2xl w-full max-w-lg max-h-[90vh] sm:max-h-[85vh] flex flex-col shadow-2xl animate-in zoom-in-95 my-auto overflow-hidden">
            
            <div className="p-4 sm:p-5 border-b border-gray-100 dark:border-dark-border shrink-0 flex items-center justify-between bg-white dark:bg-dark-card">
              <div>
                <span className="text-[10px] text-brand-blue font-black tracking-widest uppercase block mb-0.5">課堂派遣詳細資訊</span>
                <h3 className="text-base font-black text-gray-900 dark:text-white leading-tight">
                  {selectedSession.course_name}
                </h3>
              </div>
              <button onClick={() => { setSelectedSession(null); setIsRescheduleMode(false); }} className="p-1.5 hover:bg-gray-100 dark:hover:bg-gray-800 rounded-lg text-gray-400">
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Session content */}
            <div className="p-4 sm:p-6 flex-1 overflow-y-auto space-y-4 touch-pan-y text-xs">
              
              {/* WhatsApp Recruitment Banner for Master */}
              {isMaster && (selectedSession.is_public_pool || selectedSession.main_tutor_status === 'vacant' || !selectedSession.main_tutor_id || getAssistantTutors(selectedSession).some(a => (a.status === 'vacant' || !a.tutor_id) && a.status !== 'not_needed')) && (
                <div className="bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-800/50 p-3 rounded-xl flex items-center justify-between gap-2 shadow-2xs">
                  <div className="flex items-center gap-2 text-emerald-800 dark:text-emerald-300 font-bold text-xs">
                    <Share2 className="w-4 h-4 text-emerald-600 shrink-0" />
                    <span>需求崗位位於公眾池，可一鍵生成 WhatsApp 群組招募文字：</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => openWhatsappModalForSession(selectedSession)}
                    className="px-3 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg font-black text-xs shadow-sm transition-all flex items-center gap-1 shrink-0"
                  >
                    <Copy className="w-3.5 h-3.5" />
                    <span>生成 WhatsApp 訊息</span>
                  </button>
                </div>
              )}
              
              {/* Timing */}
              {!isRescheduleMode ? (
                <div className="bg-gray-50 dark:bg-dark-bg p-3.5 rounded-xl border border-gray-100 dark:border-dark-border font-bold space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-[10px] text-gray-400 font-black uppercase tracking-wider">上課時間安排</span>
                    {isMaster && (
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <button
                          type="button"
                          onClick={() => {
                            setIsRescheduleMode(true);
                            setRescheduleDate(selectedSession.session_date);
                            setRescheduleStartTime(selectedSession.start_time);
                            setRescheduleEndTime(selectedSession.end_time);
                            setRescheduleDuration(selectedSession.base_duration);
                            setRescheduleMealBreak(selectedSession.meal_break_duration || 0);
                          }}
                          className="text-brand-blue hover:text-brand-blue/80 text-xs font-bold flex items-center gap-1 bg-brand-blue/10 px-2.5 py-1 rounded-lg transition-colors"
                        >
                          <CalendarIcon className="w-3.5 h-3.5" />
                          <span>獨立單堂調堂</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDeleteSingleSession(selectedSession)}
                          className="text-red-600 hover:text-red-700 text-xs font-bold flex items-center gap-1 bg-red-50 hover:bg-red-100 dark:bg-red-950/40 dark:hover:bg-red-900/60 border border-red-200 dark:border-red-900/50 px-2.5 py-1 rounded-lg transition-colors"
                          title="單獨刪除此堂課"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                          <span>單獨刪除此堂</span>
                        </button>
                      </div>
                    )}
                  </div>
                  <div className="grid grid-cols-2 gap-4 pt-1">
                    <div className="space-y-1">
                      <span className="text-gray-400 text-[10px] uppercase block">上課日期</span>
                      <span className="text-gray-800 dark:text-gray-200">{selectedSession.session_date}</span>
                    </div>
                    <div className="space-y-1">
                      <span className="text-gray-400 text-[10px] uppercase block">上課時間 (時數)</span>
                      <span className="text-gray-800 dark:text-gray-200">
                        {selectedSession.start_time} - {selectedSession.end_time} ({selectedSession.base_duration}h)
                        {selectedSession.meal_break_duration ? (
                          <span className="block text-[10px] text-amber-600 font-bold">
                            (扣減飯鐘 {selectedSession.meal_break_duration}h，淨計薪時數 {Math.max(0, selectedSession.base_duration - selectedSession.meal_break_duration)}h)
                          </span>
                        ) : null}
                      </span>
                    </div>
                  </div>
                </div>
              ) : (
                <div className="bg-blue-50/70 dark:bg-brand-blue/10 p-4 rounded-xl border border-brand-blue/20 space-y-3">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-black text-brand-blue flex items-center gap-1">
                      <CalendarIcon className="w-4 h-4" />
                      <span>獨立單堂調堂設定</span>
                    </span>
                    <button
                      type="button"
                      onClick={() => setIsRescheduleMode(false)}
                      className="text-gray-400 hover:text-gray-600 dark:hover:text-gray-200 text-xs font-bold"
                    >
                      取消
                    </button>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div className="space-y-1">
                      <label className="text-[10px] font-bold text-gray-500 dark:text-gray-400 uppercase">新上課日期</label>
                      <input
                        type="date"
                        value={rescheduleDate}
                        onChange={(e) => setRescheduleDate(e.target.value)}
                        className="w-full px-3 py-1.5 bg-white dark:bg-dark-bg border border-gray-200 dark:border-dark-border rounded-lg text-xs font-bold"
                      />
                    </div>

                    <div className="space-y-1">
                      <label className="text-[10px] font-bold text-gray-500 dark:text-gray-400 uppercase">總時數 (小時)</label>
                      <input
                        type="number"
                        step="any"
                        min="0"
                        value={rescheduleDuration}
                        onChange={(e) => setRescheduleDuration(Number(e.target.value))}
                        className="w-full px-3 py-1.5 bg-white dark:bg-dark-bg border border-gray-200 dark:border-dark-border rounded-lg text-xs font-bold font-mono"
                      />
                    </div>

                    <div className="space-y-1">
                      <label className="text-[10px] font-bold text-gray-500 dark:text-gray-400 uppercase">開始時間</label>
                      <input
                        type="time"
                        value={rescheduleStartTime}
                        onChange={(e) => {
                          const newStart = e.target.value;
                          setRescheduleStartTime(newStart);
                          if (newStart && rescheduleDuration) {
                            const [h, m] = newStart.split(':').map(Number);
                            const totalMins = h * 60 + m + rescheduleDuration * 60;
                            const endH = String(Math.floor(totalMins / 60) % 24).padStart(2, '0');
                            const endM = String(totalMins % 60).padStart(2, '0');
                            setRescheduleEndTime(`${endH}:${endM}`);
                          }
                        }}
                        className="w-full px-3 py-1.5 bg-white dark:bg-dark-bg border border-gray-200 dark:border-dark-border rounded-lg text-xs font-bold"
                      />
                    </div>

                    <div className="space-y-1">
                      <label className="text-[10px] font-bold text-amber-600 dark:text-amber-400 uppercase">飯鐘扣減 (小時)</label>
                      <input
                        type="number"
                        step="0.25"
                        min="0"
                        value={rescheduleMealBreak}
                        onChange={(e) => setRescheduleMealBreak(Math.max(0, Number(e.target.value)))}
                        className="w-full px-3 py-1.5 bg-amber-50/50 dark:bg-amber-950/20 border border-amber-200 dark:border-amber-900/40 rounded-lg text-xs font-bold font-mono text-amber-700 dark:text-amber-300"
                      />
                    </div>
                  </div>

                  <div className="flex justify-end gap-2 pt-1">
                    <button
                      type="button"
                      onClick={() => setIsRescheduleMode(false)}
                      className="px-3 py-1.5 bg-gray-100 hover:bg-gray-200 dark:bg-dark-card text-gray-600 dark:text-gray-300 text-xs font-bold rounded-lg transition-colors"
                    >
                      取消
                    </button>
                    <button
                      type="button"
                      onClick={() => handleRescheduleSession(selectedSession, rescheduleDate, rescheduleStartTime, rescheduleEndTime, rescheduleDuration, rescheduleMealBreak)}
                      className="px-4 py-1.5 bg-brand-blue hover:bg-brand-blue/90 text-white text-xs font-black rounded-lg shadow-sm transition-colors"
                    >
                      確認調堂
                    </button>
                  </div>
                </div>
              )}

              {/* Check-In & Lesson Progress Status Card */}
              <div className="bg-emerald-50/60 dark:bg-emerald-950/20 p-3.5 rounded-xl border border-emerald-200/70 dark:border-emerald-800/40 space-y-2.5 shadow-2xs">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <CheckCircle2 className={`w-4 h-4 ${selectedSession.is_checked_in ? 'text-green-600' : 'text-amber-500'}`} />
                    <span className="font-black text-gray-900 dark:text-white text-xs">
                      課後簽到與進度
                    </span>
                    {selectedSession.is_checked_in ? (
                      <span className="bg-green-500/10 text-green-600 font-bold px-2 py-0.5 rounded text-[10px]">
                        已簽到 ({selectedSession.check_in_time})
                      </span>
                    ) : (
                      <span className="bg-amber-500/10 text-amber-600 font-bold px-2 py-0.5 rounded text-[10px] flex items-center gap-1">
                        <AlertCircle className="w-3 h-3" /> ⚠️ 未簽到 (影響出糧)
                      </span>
                    )}
                  </div>

                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => openCheckInModal(selectedSession, 'history')}
                      className="text-[10px] font-black text-brand-blue bg-brand-blue/10 hover:bg-brand-blue/20 px-2.5 py-1 rounded-lg transition-colors flex items-center gap-1"
                    >
                      <History className="w-3 h-3" />
                      <span>查看過往進度</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => openCheckInModal(selectedSession, 'submit')}
                      className="text-[10px] font-black text-white bg-green-600 hover:bg-green-700 px-2.5 py-1 rounded-lg shadow-2xs transition-colors flex items-center gap-1"
                    >
                      <FileText className="w-3 h-3" />
                      <span>{selectedSession.is_checked_in ? '修改簽到/進度' : '填寫簽到進度'}</span>
                    </button>
                  </div>
                </div>

                {/* Progress note snippet & photos */}
                <SubSessionsDisplay 
                  progressNote={selectedSession.progress_note} 
                  progressPhotos={selectedSession.progress_photos} 
                  onPreviewPhoto={setPreviewPhotoUrl} 
                />
              </div>

              {/* Roles Breakdown */}
              <div className="space-y-4">
                {/* 1. Main Tutor */}
                <div className="p-4 border border-brand-blue/15 rounded-xl bg-brand-blue/[0.02] space-y-3">
                  <div className="flex justify-between items-center">
                    <span className="font-black text-brand-blue flex items-center gap-1">
                      <UserCheck className="w-4 h-4" />
                      <span>主教崗位 (Main Tutor)</span>
                    </span>
                    
                    {selectedSession.main_tutor_status === 'leave_requested' && (
                      <span className="bg-amber-500/10 text-amber-500 font-black text-[9px] px-2 py-0.5 rounded-full">
                        導師請假審核中
                      </span>
                    )}
                    {selectedSession.main_tutor_status === 'vacant' && (
                      <span className="bg-green-500/10 text-green-500 font-black text-[9px] px-2 py-0.5 rounded-full">
                        待認領/補位中
                      </span>
                    )}
                  </div>

                  {selectedSession.main_tutor_id ? (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-gray-600 dark:text-gray-400 font-medium">
                      <div>派遣導師: <b className="text-gray-900 dark:text-white">{tutorUsers.find(u => u.id === selectedSession.main_tutor_id)?.fullName || selectedSession.main_tutor_id}</b></div>
                      
                      {/* Financial details ONLY visible to assigned tutor or master */}
                      {(isMaster || isUserMatch(selectedSession.main_tutor_id, user)) ? (() => {
                        const calc = calculateTutorPayment(
                          selectedSession.base_duration,
                          selectedSession.main_tutor_rate || 0,
                          selectedSession.main_tutor_hour_subsidy || 0,
                          selectedSession.main_tutor_rate_subsidy || 0,
                          selectedSession.main_tutor_extra_subsidy || 0,
                          selectedSession.meal_break_duration || 0,
                          selectedSession.main_tutor_rate_tiers
                        );

                        return (
                          <div className="bg-white dark:bg-dark-card/50 p-3 rounded-lg border border-gray-100 dark:border-dark-border/50 text-[11px] col-span-1 sm:col-span-2 space-y-2 mt-1">
                            <div className="flex justify-between text-gray-400 font-bold uppercase text-[9px]">
                              <span>薪資補貼計算細節</span>
                              <span className="text-brand-blue">主教</span>
                            </div>

                            {calc.isTiered && calc.rateTiers ? (
                              <div className="bg-brand-blue/5 p-2.5 rounded-lg border border-brand-blue/15 space-y-1.5">
                                <div className="text-[10px] font-black text-brand-blue uppercase flex items-center justify-between">
                                  <span>⚡ 特別分段時薪計算 (Tiered Rates)</span>
                                  <span>分段底薪: ${calc.baseSalary} HKD</span>
                                </div>
                                <div className="space-y-1 font-mono text-[10px] text-gray-700 dark:text-gray-300 bg-white/60 dark:bg-dark-bg/60 p-2 rounded border border-brand-blue/10">
                                  {calc.rateTiers.map((t, idx) => (
                                    <div key={idx} className="flex justify-between items-center">
                                      <span>• {t.label ? `${t.label}: ` : `段落 ${idx+1}: `}<b>{t.hours}</b> 小時 × <b>${t.rate}</b>/hr</span>
                                      <span className="font-bold text-brand-blue">${t.hours * t.rate}</span>
                                    </div>
                                  ))}
                                </div>

                                {((selectedSession.main_tutor_hour_subsidy || 0) > 0 || (selectedSession.main_tutor_rate_subsidy || 0) > 0 || (selectedSession.main_tutor_extra_subsidy || 0) > 0) && (
                                  <div className="bg-white/80 dark:bg-dark-bg/80 p-2 rounded border border-brand-blue/10 space-y-1 text-[10px]">
                                    <div className="font-bold text-brand-blue">🎁 薪金補貼 / 貼金細節:</div>
                                    {(selectedSession.main_tutor_hour_subsidy || 0) > 0 && (
                                      <div className="flex justify-between">
                                        <span>• 鐘數補貼: +{selectedSession.main_tutor_hour_subsidy}h (以 <b>${calc.effectiveSubsidyRate}/h</b> 計算)</span>
                                        <span className="font-bold text-brand-blue">+${calc.hourSubsidyAmount}</span>
                                      </div>
                                    )}
                                    {(selectedSession.main_tutor_rate_subsidy || 0) > 0 && (
                                      <div className="text-gray-500 dark:text-gray-400">
                                        • 特別設定補貼時薪: ${selectedSession.main_tutor_rate_subsidy}/h
                                      </div>
                                    )}
                                    {(selectedSession.main_tutor_extra_subsidy || 0) > 0 && (
                                      <div className="flex justify-between">
                                        <span>• 額外加貼金</span>
                                        <span className="font-bold text-brand-blue">+${selectedSession.main_tutor_extra_subsidy}</span>
                                      </div>
                                    )}
                                  </div>
                                )}

                                {selectedSession.meal_break_duration ? (
                                  <div className="text-[10px] text-amber-700 dark:text-amber-300 font-bold pt-0.5">
                                    🍱 已扣減飯鐘時間: <b>{selectedSession.meal_break_duration} 小時</b> (課堂總時間 {selectedSession.base_duration}h)
                                  </div>
                                ) : null}
                              </div>
                            ) : (
                              <div className="grid grid-cols-2 gap-x-4 gap-y-1">
                                <div>設定時薪: <b>${selectedSession.main_tutor_rate}/h</b></div>
                                <div>鐘數補貼: <b className="text-brand-blue">+{selectedSession.main_tutor_hour_subsidy}h</b></div>
                                <div>時薪調升補貼: <b className="text-brand-blue">{selectedSession.main_tutor_rate_subsidy ? `$${selectedSession.main_tutor_rate_subsidy}` : '無'}</b></div>
                                <div>額外加貼金: <b className="text-brand-blue">+${selectedSession.main_tutor_extra_subsidy}</b></div>
                                {selectedSession.meal_break_duration ? (
                                  <div className="col-span-2 text-amber-700 dark:text-amber-300 font-bold bg-amber-50 dark:bg-amber-950/20 p-1.5 rounded border border-amber-200">
                                    🍱 飯鐘扣減: -{selectedSession.meal_break_duration}h (淨計薪課堂時數: {calc.netDuration}h)
                                  </div>
                                ) : null}
                              </div>
                            )}

                            {selectedSession.main_tutor_subsidy_reason && (
                              <div className="text-[10px] text-amber-500 bg-amber-500/5 p-1.5 rounded-md font-bold">
                                補貼原因: {selectedSession.main_tutor_subsidy_reason}
                              </div>
                            )}

                            <div className="border-t border-gray-100 dark:border-dark-border pt-1.5 flex justify-between items-center text-xs">
                              <span className="font-bold text-gray-700 dark:text-gray-300">
                                實收該堂總薪酬 {calc.isTiered ? `(底薪 $${calc.baseSalary} + 貼金 $${selectedSession.main_tutor_extra_subsidy || 0})` : ''}:
                              </span>
                              <span className="font-black text-brand-blue text-sm">
                                ${calc.total} HKD
                              </span>
                            </div>
                          </div>
                        );
                      })() : (
                        <div className="col-span-1 sm:col-span-2 text-[11px] text-gray-400 dark:text-gray-500 italic bg-gray-50/60 dark:bg-dark-bg/40 p-2.5 rounded-lg border border-dashed border-gray-200 dark:border-dark-border flex items-center justify-between">
                          <span>主教薪資細節</span>
                          <span className="font-bold">依個別導師合約保密</span>
                        </div>
                      )}
                    </div>
                  ) : (
                    <div className="text-gray-400 font-bold italic py-1">此崗位目前懸空 (尚未指派)。</div>
                  )}

                  {/* Context Actions for Main Tutor */}
                  <div className="flex items-center gap-1.5">
                    {/* Tutor Self Claim if vacant */}
                    {!isMaster && (selectedSession.main_tutor_status === 'vacant' || !selectedSession.main_tutor_id) && (
                      <button
                        onClick={() => handleClaimSession(selectedSession, 'main')}
                        className="py-1.5 px-3 bg-brand-blue hover:bg-brand-blue/90 text-white rounded-lg font-black tracking-wide text-[10px] shadow-xs"
                      >
                        認領主教 (該堂薪酬: ${calculateTutorPayment(
                          selectedSession.base_duration,
                          selectedSession.main_tutor_rate || 0,
                          selectedSession.main_tutor_hour_subsidy || 0,
                          selectedSession.main_tutor_rate_subsidy || 0,
                          selectedSession.main_tutor_extra_subsidy || 0,
                          selectedSession.meal_break_duration || 0,
                          selectedSession.main_tutor_rate_tiers
                        ).total} HKD)
                      </button>
                    )}

                    {/* Tutor Self Leave request */}
                    {!isMaster && isUserMatch(selectedSession.main_tutor_id, user) && selectedSession.main_tutor_status === 'assigned' && (
                      <button
                        onClick={() => handleRequestLeave(selectedSession, true)}
                        className="py-1.5 px-3 bg-amber-500 hover:bg-amber-600 text-white rounded-lg font-black tracking-wide text-[10px]"
                      >
                        我要請假 / 退堂
                      </button>
                    )}

                    {/* Master Direct Assign & Salary Override */}
                    {isMaster && (
                      <div className="flex flex-col gap-1.5 w-full">
                        <div className="flex items-center gap-1.5 w-full">
                          <select
                            onChange={(e) => handleAssignTutorDirectly(selectedSession, 'main', e.target.value)}
                            className="flex-1 bg-white dark:bg-dark-bg border border-gray-200 dark:border-dark-border rounded-lg text-[10px] p-1.5 font-bold"
                            value={selectedSession.main_tutor_id || ''}
                          >
                            <option value="">-- 校長：指派/調派主教導師 --</option>
                            {tutorUsers.map(u => (
                              <option key={u.id} value={u.id}>
                                {u.fullName ? `${u.fullName} (${u.username})` : u.username}
                              </option>
                            ))}
                          </select>
                          <button
                            type="button"
                            onClick={() => {
                              if (editingSessionSalaryRole === 'main') {
                                setEditingSessionSalaryRole(null);
                              } else {
                                setEditingSessionSalaryRole('main');
                                setSessionSalaryForm({
                                  rate: selectedSession.main_tutor_rate !== undefined && selectedSession.main_tutor_rate !== null ? selectedSession.main_tutor_rate : 0,
                                  hour_subsidy: selectedSession.main_tutor_hour_subsidy || 0,
                                  rate_subsidy: selectedSession.main_tutor_rate_subsidy || 0,
                                  extra_subsidy: selectedSession.main_tutor_extra_subsidy || 0,
                                  subsidy_reason: selectedSession.main_tutor_subsidy_reason || '',
                                  use_tiered_rate: !!(selectedSession.main_tutor_rate_tiers && selectedSession.main_tutor_rate_tiers.length > 0),
                                  rate_tiers: selectedSession.main_tutor_rate_tiers ? [...selectedSession.main_tutor_rate_tiers] : []
                                });
                              }
                            }}
                            className="px-2.5 py-1.5 bg-amber-500/10 hover:bg-amber-500/20 text-amber-700 dark:text-amber-300 border border-amber-500/30 rounded-lg text-[10px] font-black transition-colors shrink-0 shadow-xs"
                          >
                            💰 調整此堂薪酬/貼金
                          </button>
                        </div>

                        {editingSessionSalaryRole === 'main' && (
                          <div className="p-3 bg-amber-500/5 border border-amber-500/20 rounded-xl space-y-2.5 mt-1">
                            <div className="flex justify-between items-center text-xs font-black text-amber-700 dark:text-amber-300">
                              <span>💰 主教 - 獨立調整此堂薪酬 / 特別分段時薪</span>
                              <button
                                type="button"
                                onClick={() => setEditingSessionSalaryRole(null)}
                                className="text-[10px] text-gray-400 hover:text-gray-600 font-bold"
                              >
                                關閉
                              </button>
                            </div>

                            {/* Mode Toggle & Presets */}
                            <div className="flex flex-wrap items-center justify-between gap-1.5 pb-1 border-b border-amber-500/10">
                              <div className="flex items-center gap-1 bg-amber-500/10 p-0.5 rounded-lg border border-amber-500/20">
                                <button
                                  type="button"
                                  onClick={() => setSessionSalaryForm(f => ({ ...f, use_tiered_rate: false }))}
                                  className={`px-2 py-0.5 text-[10px] font-black rounded-md transition-all ${!sessionSalaryForm.use_tiered_rate ? 'bg-amber-500 text-white shadow-xs' : 'text-amber-800 dark:text-amber-200 hover:bg-amber-500/20'}`}
                                >
                                  標準單一時薪 ($/h)
                                </button>
                                <button
                                  type="button"
                                  onClick={() => {
                                    const parentCourse = courses.find(c => c.id === selectedSession.course_id);
                                    setSessionSalaryForm(f => ({
                                      ...f,
                                      use_tiered_rate: true,
                                      rate_tiers: f.rate_tiers && f.rate_tiers.length > 0 
                                        ? f.rate_tiers 
                                        : (parentCourse?.main_tutor_rate_tiers || [
                                            { hours: 0.5, rate: 100, label: '首 0.5 小時' },
                                            { hours: Math.max(0, (selectedSession.base_duration || 1) - 0.5), rate: 150, label: '後續時段' }
                                          ])
                                    }));
                                  }}
                                  className={`px-2 py-0.5 text-[10px] font-black rounded-md transition-all ${sessionSalaryForm.use_tiered_rate ? 'bg-amber-500 text-white shadow-xs' : 'text-amber-800 dark:text-amber-200 hover:bg-amber-500/20'}`}
                                >
                                  ⚡ 特別分段時薪
                                </button>
                              </div>

                              <div className="flex items-center gap-1">
                                <button
                                  type="button"
                                  onClick={() => setSessionSalaryForm(f => ({ ...f, use_tiered_rate: false, rate: 0, hour_subsidy: 0, rate_subsidy: 0, extra_subsidy: 0, subsidy_reason: '月薪同事代課' }))}
                                  className="text-[10px] bg-amber-500/10 hover:bg-amber-500/20 text-amber-800 dark:text-amber-200 font-bold px-2 py-0.5 rounded-md border border-amber-500/20"
                                >
                                  ⚡ 月薪同事 ($0)
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setSessionSalaryForm(f => ({ ...f, extra_subsidy: (f.extra_subsidy || 0) + 100, subsidy_reason: f.subsidy_reason || '特別代課貼金' }))}
                                  className="text-[10px] bg-amber-500/10 hover:bg-amber-500/20 text-amber-800 dark:text-amber-200 font-bold px-2 py-0.5 rounded-md border border-amber-500/20"
                                >
                                  ⚡ 加貼金 +$100
                                </button>
                              </div>
                            </div>

                            {/* Tiered Rates Editor for Single Session */}
                            {sessionSalaryForm.use_tiered_rate ? (
                              <div className="bg-amber-500/10 p-2.5 rounded-xl border border-amber-500/20 space-y-2">
                                <div className="flex justify-between items-center text-[10px] font-black text-amber-800 dark:text-amber-200">
                                  <span>⚡ 單堂特別分段時薪設定</span>
                                  <button
                                    type="button"
                                    onClick={() => setSessionSalaryForm(f => ({
                                      ...f,
                                      rate_tiers: [...(f.rate_tiers || []), { hours: 1, rate: 100, label: `段落 ${(f.rate_tiers?.length || 0) + 1}` }]
                                    }))}
                                    className="px-2 py-0.5 bg-amber-500 text-white rounded font-bold hover:bg-amber-600 text-[10px]"
                                  >
                                    + 新增分段
                                  </button>
                                </div>

                                <div className="space-y-1.5">
                                  {(sessionSalaryForm.rate_tiers || []).map((tier, idx) => (
                                    <div key={idx} className="flex items-center gap-1.5 bg-white dark:bg-dark-bg p-1.5 rounded-lg border border-amber-500/20 text-xs">
                                      <input
                                        type="text"
                                        placeholder="標籤 (例如: 首 0.5h)"
                                        value={tier.label || ''}
                                        onChange={e => {
                                          const updated = [...(sessionSalaryForm.rate_tiers || [])];
                                          updated[idx] = { ...updated[idx], label: e.target.value };
                                          setSessionSalaryForm(f => ({ ...f, rate_tiers: updated }));
                                        }}
                                        className="w-24 bg-transparent border border-gray-200 dark:border-dark-border rounded p-1 text-[10px] font-bold"
                                      />
                                      <div className="flex items-center gap-1 text-[10px] font-bold">
                                        <input
                                          type="number"
                                          step="any"
                                          value={tier.hours}
                                          onChange={e => {
                                            const updated = [...(sessionSalaryForm.rate_tiers || [])];
                                            updated[idx] = { ...updated[idx], hours: parseFloat(e.target.value) || 0 };
                                            setSessionSalaryForm(f => ({ ...f, rate_tiers: updated }));
                                          }}
                                          className="w-12 bg-transparent border border-gray-200 dark:border-dark-border rounded p-1 text-center font-bold"
                                        />
                                        <span>小時 × $</span>
                                        <input
                                          type="number"
                                          value={tier.rate}
                                          onChange={e => {
                                            const updated = [...(sessionSalaryForm.rate_tiers || [])];
                                            updated[idx] = { ...updated[idx], rate: parseFloat(e.target.value) || 0 };
                                            setSessionSalaryForm(f => ({ ...f, rate_tiers: updated }));
                                          }}
                                          className="w-14 bg-transparent border border-gray-200 dark:border-dark-border rounded p-1 text-center font-bold"
                                        />
                                        <span>/hr</span>
                                      </div>
                                      <button
                                        type="button"
                                        onClick={() => {
                                          const updated = (sessionSalaryForm.rate_tiers || []).filter((_, i) => i !== idx);
                                          setSessionSalaryForm(f => ({ ...f, rate_tiers: updated }));
                                        }}
                                        className="ml-auto text-red-500 hover:text-red-700 font-bold px-1 text-[10px]"
                                      >
                                        ✕
                                      </button>
                                    </div>
                                  ))}
                                </div>
                              </div>
                            ) : (
                              /* Standard Rate Inputs */
                              <div className="grid grid-cols-2 gap-2 text-xs">
                                <div>
                                  <label className="block text-[10px] font-bold text-gray-500 dark:text-gray-400 mb-0.5">底薪/時薪 ($/h)</label>
                                  <input
                                    type="number"
                                    value={sessionSalaryForm.rate}
                                    onChange={e => setSessionSalaryForm({ ...sessionSalaryForm, rate: parseFloat(e.target.value) || 0 })}
                                    className="w-full bg-white dark:bg-dark-bg border border-gray-200 dark:border-dark-border rounded-lg p-1.5 text-xs font-bold"
                                  />
                                </div>
                                <div>
                                  <label className="block text-[10px] font-bold text-gray-500 dark:text-gray-400 mb-0.5">額外貼金 ($)</label>
                                  <input
                                    type="number"
                                    value={sessionSalaryForm.extra_subsidy}
                                    onChange={e => setSessionSalaryForm({ ...sessionSalaryForm, extra_subsidy: parseFloat(e.target.value) || 0 })}
                                    className="w-full bg-white dark:bg-dark-bg border border-gray-200 dark:border-dark-border rounded-lg p-1.5 text-xs font-bold"
                                  />
                                </div>
                                <div>
                                  <label className="block text-[10px] font-bold text-gray-500 dark:text-gray-400 mb-0.5">鐘數補貼 (h)</label>
                                  <input
                                    type="number"
                                    step="any"
                                    value={sessionSalaryForm.hour_subsidy}
                                    onChange={e => setSessionSalaryForm({ ...sessionSalaryForm, hour_subsidy: parseFloat(e.target.value) || 0 })}
                                    className="w-full bg-white dark:bg-dark-bg border border-gray-200 dark:border-dark-border rounded-lg p-1.5 text-xs font-bold"
                                  />
                                </div>
                                <div>
                                  <label className="block text-[10px] font-bold text-gray-500 dark:text-gray-400 mb-0.5">時薪提升 ($/h)</label>
                                  <input
                                    type="number"
                                    value={sessionSalaryForm.rate_subsidy}
                                    onChange={e => setSessionSalaryForm({ ...sessionSalaryForm, rate_subsidy: parseFloat(e.target.value) || 0 })}
                                    className="w-full bg-white dark:bg-dark-bg border border-gray-200 dark:border-dark-border rounded-lg p-1.5 text-xs font-bold"
                                  />
                                </div>
                              </div>
                            )}

                            <div className="col-span-2">
                              <label className="block text-[10px] font-bold text-gray-500 dark:text-gray-400 mb-0.5">特例 / 補貼原因</label>
                              <input
                                type="text"
                                placeholder="例如：特別代課轉堂、分段底薪單獨設定..."
                                value={sessionSalaryForm.subsidy_reason}
                                onChange={e => setSessionSalaryForm({ ...sessionSalaryForm, subsidy_reason: e.target.value })}
                                className="w-full bg-white dark:bg-dark-bg border border-gray-200 dark:border-dark-border rounded-lg p-1.5 text-xs font-bold"
                              />
                            </div>

                            {/* Live Calculation Preview */}
                            {(() => {
                              const liveCalc = calculateTutorPayment(
                                selectedSession.base_duration,
                                sessionSalaryForm.rate,
                                sessionSalaryForm.hour_subsidy,
                                sessionSalaryForm.rate_subsidy,
                                sessionSalaryForm.extra_subsidy,
                                selectedSession.meal_break_duration || 0,
                                sessionSalaryForm.use_tiered_rate ? sessionSalaryForm.rate_tiers : undefined
                              );
                              return (
                                <div className="bg-amber-50 dark:bg-amber-950/40 p-2 rounded-lg text-[10px] font-bold text-amber-900 dark:text-amber-200 flex justify-between items-center border border-amber-500/20">
                                  <span>試算此堂實收薪酬:</span>
                                  <span className="text-xs font-black text-amber-600 dark:text-amber-400">
                                    ${liveCalc.total} HKD
                                  </span>
                                </div>
                              );
                            })()}

                            <div className="pt-1 flex justify-end gap-1.5">
                              <button
                                type="button"
                                onClick={() => setEditingSessionSalaryRole(null)}
                                className="px-2.5 py-1 bg-gray-200 dark:bg-gray-700 text-gray-700 dark:text-gray-200 rounded-lg text-[10px] font-bold"
                              >
                                取消
                              </button>
                              <button
                                type="button"
                                onClick={async () => {
                                  if (await handleUpdateSessionSalary(selectedSession, 'main', 0, sessionSalaryForm)) setEditingSessionSalaryRole(null);
                                }}
                                className="px-3 py-1 bg-amber-500 hover:bg-amber-600 text-white rounded-lg text-[10px] font-black shadow-xs"
                              >
                                💾 儲存單堂薪酬設定
                              </button>
                            </div>
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                </div>

                {/* 2. Assistant Tutors */}
                <div className="p-4 border border-teal-500/15 rounded-xl bg-teal-500/[0.02] space-y-3">
                  <div className="flex justify-between items-center pb-2 border-b border-teal-500/10">
                    <span className="font-black text-teal-600 flex items-center gap-1.5 text-xs uppercase tracking-wider">
                      <Users className="w-4 h-4" />
                      <span>助教團隊名額 ({getAssistantTutors(selectedSession).length} 個)</span>
                    </span>

                    {isMaster && (
                      <button
                        type="button"
                        onClick={() => handleAddSessionAssistantSlot(selectedSession)}
                        className="px-2.5 py-1 bg-teal-600 hover:bg-teal-700 text-white rounded-lg text-[10px] font-black transition-colors flex items-center gap-1 shadow-xs"
                      >
                        <Plus className="w-3 h-3" />
                        <span>+ 增加此堂助教名額</span>
                      </button>
                    )}
                  </div>

                  {getAssistantTutors(selectedSession).length === 0 ? (
                    <div className="text-gray-400 font-bold italic py-2 text-xs text-center bg-gray-50 dark:bg-dark-bg/40 rounded-xl border border-dashed border-gray-200 dark:border-dark-border">
                      此課堂目前設定為無需派遣助教。{isMaster && ' (點擊右上方按鈕可隨時新增助教名額)'}
                    </div>
                  ) : (
                    <div className="space-y-3">
                      {getAssistantTutors(selectedSession).map((asst, asstIdx) => {
                        const isAsstNotNeeded = asst.status === 'not_needed';
                        const isLeaveReq = asst.status === 'leave_requested';
                        const isVacant = asst.status === 'vacant' || !asst.tutor_id;

                        const calc = calculateTutorPayment(
                          selectedSession.base_duration,
                          asst.rate || 0,
                          asst.hour_subsidy || 0,
                          asst.rate_subsidy || 0,
                          asst.extra_subsidy || 0,
                          selectedSession.meal_break_duration || 0,
                          asst.rate_tiers
                        );

                        return (
                          <div key={asst.id || asstIdx} className="p-3 bg-white dark:bg-dark-card rounded-xl border border-teal-500/20 space-y-2">
                            <div className="flex justify-between items-center">
                              <span className="text-xs font-black text-teal-700 dark:text-teal-300 flex items-center gap-1">
                                <Users className="w-3.5 h-3.5 text-teal-600" />
                                <span>助教名額 #{asstIdx + 1}</span>
                              </span>

                              <div className="flex items-center gap-1.5">
                                {isAsstNotNeeded && (
                                  <span className="bg-gray-100 dark:bg-gray-800 text-gray-500 font-black text-[9px] px-2 py-0.5 rounded-full">
                                    不需要助教
                                  </span>
                                )}
                                {isLeaveReq && (
                                  <span className="bg-amber-500/10 text-amber-500 font-black text-[9px] px-2 py-0.5 rounded-full">
                                    導師請假審核中
                                  </span>
                                )}
                                {isVacant && !isAsstNotNeeded && (
                                  <span className="bg-green-500/10 text-green-500 font-black text-[9px] px-2 py-0.5 rounded-full">
                                    待認領/補位中
                                  </span>
                                )}

                                {isMaster && (
                                  <button
                                    type="button"
                                    onClick={() => handleRemoveSessionAssistantSlot(selectedSession, asstIdx)}
                                    className="text-red-500 hover:text-red-700 text-[10px] font-bold px-1.5 py-0.5 bg-red-50 dark:bg-red-950/20 rounded hover:bg-red-100 transition-colors"
                                    title="刪除此助教名額"
                                  >
                                    刪除名額
                                  </button>
                                )}
                              </div>
                            </div>

                            {isAsstNotNeeded ? (
                              <div className="text-gray-400 font-bold italic py-0.5 text-[11px]">此崗位設定為無需派遣。</div>
                            ) : asst.tutor_id ? (
                              <div className="space-y-1.5 text-xs text-gray-600 dark:text-gray-400 font-medium">
                                <div>派遣導師: <b className="text-gray-900 dark:text-white">{tutorUsers.find(u => u.id === asst.tutor_id)?.fullName || asst.tutor_id}</b></div>

                                {/* Financial details ONLY visible to assigned tutor or master */}
                                {(isMaster || isUserMatch(asst.tutor_id, user)) ? (
                                  <div className="bg-teal-500/5 dark:bg-teal-500/10 p-2.5 rounded-lg border border-teal-500/15 text-[11px] space-y-1.5 mt-1">
                                    <div className="flex justify-between text-gray-400 font-bold uppercase text-[9px]">
                                      <span>薪資補貼計算細節</span>
                                      <span className="text-teal-600">助教 #{asstIdx + 1}</span>
                                    </div>

                                    {calc.isTiered && calc.rateTiers ? (
                                      <div className="space-y-1">
                                        <div className="text-[10px] font-black text-teal-600 uppercase flex items-center justify-between">
                                          <span>⚡ 特別分段時薪 (Tiered Rates)</span>
                                          <span>底薪: ${calc.baseSalary} HKD</span>
                                        </div>
                                        <div className="space-y-0.5 font-mono text-[10px] text-gray-700 dark:text-gray-300 bg-white/70 dark:bg-dark-bg/70 p-1.5 rounded border border-teal-500/10">
                                          {calc.rateTiers.map((t, idx) => (
                                            <div key={idx} className="flex justify-between items-center">
                                              <span>• {t.label ? `${t.label}: ` : `段落 ${idx+1}: `}<b>{t.hours}</b>h × <b>${t.rate}</b>/hr</span>
                                              <span className="font-bold text-teal-600">${t.hours * t.rate}</span>
                                            </div>
                                          ))}
                                        </div>

                                        {((asst.hour_subsidy || 0) > 0 || (asst.rate_subsidy || 0) > 0 || (asst.extra_subsidy || 0) > 0) && (
                                          <div className="bg-white/80 dark:bg-dark-bg/80 p-1.5 rounded border border-teal-500/10 space-y-0.5 text-[10px]">
                                            <div className="font-bold text-teal-600">🎁 薪金補貼 / 貼金細節:</div>
                                            {(asst.hour_subsidy || 0) > 0 && (
                                              <div className="flex justify-between">
                                                <span>• 鐘數補貼: +{asst.hour_subsidy}h (以 <b>${calc.effectiveSubsidyRate}/h</b> 計算)</span>
                                                <span className="font-bold text-teal-600">+${calc.hourSubsidyAmount}</span>
                                              </div>
                                            )}
                                            {(asst.rate_subsidy || 0) > 0 && (
                                              <div className="text-gray-500 dark:text-gray-400">
                                                • 特別設定補貼時薪: ${asst.rate_subsidy}/h
                                              </div>
                                            )}
                                            {(asst.extra_subsidy || 0) > 0 && (
                                              <div className="flex justify-between">
                                                <span>• 額外加貼金</span>
                                                <span className="font-bold text-teal-600">+${asst.extra_subsidy}</span>
                                              </div>
                                            )}
                                          </div>
                                        )}
                                      </div>
                                    ) : (
                                      <div className="grid grid-cols-2 gap-x-3 gap-y-1 text-[10px]">
                                        <div>時薪: <b>${asst.rate}/h</b></div>
                                        <div>鐘數補貼: <b className="text-teal-600">+{asst.hour_subsidy || 0}h</b></div>
                                        <div>時薪提升補貼: <b className="text-teal-600">{asst.rate_subsidy ? `$${asst.rate_subsidy}` : '無'}</b></div>
                                        <div>額外貼金: <b className="text-teal-600">+${asst.extra_subsidy || 0}</b></div>
                                      </div>
                                    )}

                                    {asst.subsidy_reason && (
                                      <div className="text-[10px] text-amber-600 bg-amber-50 dark:bg-amber-950/20 p-1 rounded font-bold">
                                        原因: {asst.subsidy_reason}
                                      </div>
                                    )}

                                    <div className="border-t border-teal-500/15 pt-1 flex justify-between items-center text-xs">
                                      <span className="font-bold text-gray-700 dark:text-gray-300">
                                        實收該堂薪酬:
                                      </span>
                                      <span className="font-black text-teal-600 text-xs">
                                        ${calc.total} HKD
                                      </span>
                                    </div>
                                  </div>
                                ) : (
                                  <div className="text-[11px] text-gray-400 dark:text-gray-500 italic bg-gray-50/60 dark:bg-dark-bg/40 p-2 rounded-lg border border-dashed border-gray-200 dark:border-dark-border flex items-center justify-between mt-1">
                                    <span>助教薪資細節</span>
                                    <span className="font-bold">依個別導師合約保密</span>
                                  </div>
                                )}
                              </div>
                            ) : (
                              <div className="text-gray-400 font-bold italic py-0.5 text-[11px]">此崗位目前懸空 (尚未指派)。</div>
                            )}

                            {/* Context Actions for this Assistant Tutor Slot */}
                            <div className="flex items-center gap-1.5 pt-1">
                              {/* Tutor Self Claim if vacant */}
                              {!isMaster && isVacant && !isAsstNotNeeded && (
                                <button
                                  onClick={() => handleClaimSession(selectedSession, 'assistant', asstIdx)}
                                  className="py-1 px-2.5 bg-teal-600 hover:bg-teal-700 text-white rounded-lg font-black tracking-wide text-[10px] shadow-xs"
                                >
                                  認領此助教名額 (薪酬: ${calc.total} HKD)
                                </button>
                              )}

                              {/* Tutor Self Leave request */}
                              {!isMaster && isUserMatch(asst.tutor_id, user) && asst.status === 'assigned' && (
                                <button
                                  onClick={() => handleRequestLeave(selectedSession, false, asstIdx)}
                                  className="py-1 px-2.5 bg-amber-500 hover:bg-amber-600 text-white rounded-lg font-black tracking-wide text-[10px]"
                                >
                                  我要請假 / 退堂
                                </button>
                              )}

                              {/* Master Direct Assign & Salary Override */}
                              {isMaster && (
                                <div className="flex flex-col gap-1.5 w-full">
                                  <div className="flex items-center gap-1.5 w-full">
                                    <select
                                      onChange={(e) => handleAssignTutorDirectly(selectedSession, 'assistant', e.target.value, asstIdx)}
                                      className="flex-1 bg-gray-50 dark:bg-dark-bg border border-gray-200 dark:border-dark-border rounded-lg text-[10px] p-1.5 font-bold"
                                      value={asst.status === 'not_needed' ? 'none' : (asst.tutor_id || '')}
                                    >
                                      <option value="none">-- 不需要助教 --</option>
                                      <option value="">-- 校長：懸空 (放至補位專區) --</option>
                                      {tutorUsers.map(u => (
                                        <option key={u.id} value={u.id}>
                                          {u.fullName ? `${u.fullName} (${u.username})` : u.username}
                                        </option>
                                      ))}
                                    </select>
                                    <button
                                      type="button"
                                      onClick={() => {
                                        if (editingSessionSalaryRole === 'assistant' && editingSessionSalaryAsstIndex === asstIdx) {
                                          setEditingSessionSalaryRole(null);
                                        } else {
                                          setEditingSessionSalaryRole('assistant');
                                          setEditingSessionSalaryAsstIndex(asstIdx);
                                          setSessionSalaryForm({
                                            rate: asst.rate !== undefined && asst.rate !== null ? asst.rate : 0,
                                            hour_subsidy: asst.hour_subsidy || 0,
                                            rate_subsidy: asst.rate_subsidy || 0,
                                            extra_subsidy: asst.extra_subsidy || 0,
                                            subsidy_reason: asst.subsidy_reason || '',
                                            use_tiered_rate: !!(asst.rate_tiers && asst.rate_tiers.length > 0),
                                            rate_tiers: asst.rate_tiers ? [...asst.rate_tiers] : []
                                          });
                                        }
                                      }}
                                      className="px-2 py-1.5 bg-teal-500/10 hover:bg-teal-500/20 text-teal-700 dark:text-teal-300 border border-teal-500/30 rounded-lg text-[10px] font-black transition-colors shrink-0 shadow-xs"
                                    >
                                      💰 調整此堂薪酬
                                    </button>
                                  </div>

                                  {editingSessionSalaryRole === 'assistant' && editingSessionSalaryAsstIndex === asstIdx && (
                                    <div className="p-3 bg-teal-500/5 border border-teal-500/20 rounded-xl space-y-2 mt-1">
                                      <div className="flex justify-between items-center text-xs font-black text-teal-700 dark:text-teal-300">
                                        <span>💰 助教名額 #{asstIdx + 1} - 獨立調整此堂薪酬 / 特別分段時薪</span>
                                        <button
                                          type="button"
                                          onClick={() => setEditingSessionSalaryRole(null)}
                                          className="text-[10px] text-gray-400 hover:text-gray-600 font-bold"
                                        >
                                          關閉
                                        </button>
                                      </div>

                                      {/* Mode Toggle & Presets */}
                                      <div className="flex flex-wrap items-center justify-between gap-1.5 pb-1 border-b border-teal-500/10">
                                        <div className="flex items-center gap-1 bg-teal-500/10 p-0.5 rounded-lg border border-teal-500/20">
                                          <button
                                            type="button"
                                            onClick={() => setSessionSalaryForm(f => ({ ...f, use_tiered_rate: false }))}
                                            className={`px-2 py-0.5 text-[10px] font-black rounded-md transition-all ${!sessionSalaryForm.use_tiered_rate ? 'bg-teal-600 text-white shadow-xs' : 'text-teal-800 dark:text-teal-200 hover:bg-teal-500/20'}`}
                                          >
                                            標準單一時薪 ($/h)
                                          </button>
                                          <button
                                            type="button"
                                            onClick={() => {
                                              const parentCourse = courses.find(c => c.id === selectedSession.course_id);
                                              setSessionSalaryForm(f => ({
                                                ...f,
                                                use_tiered_rate: true,
                                                rate_tiers: f.rate_tiers && f.rate_tiers.length > 0 
                                                  ? f.rate_tiers 
                                                  : (parentCourse?.assistant_tutor_rate_tiers || [
                                                      { hours: 0.5, rate: 80, label: '首 0.5 小時' },
                                                      { hours: Math.max(0, (selectedSession.base_duration || 1) - 0.5), rate: 120, label: '後續時段' }
                                                    ])
                                              }));
                                            }}
                                            className={`px-2 py-0.5 text-[10px] font-black rounded-md transition-all ${sessionSalaryForm.use_tiered_rate ? 'bg-teal-600 text-white shadow-xs' : 'text-teal-800 dark:text-teal-200 hover:bg-teal-500/20'}`}
                                          >
                                            ⚡ 特別分段時薪
                                          </button>
                                        </div>

                                        <div className="flex items-center gap-1">
                                          <button
                                            type="button"
                                            onClick={() => setSessionSalaryForm(f => ({ ...f, use_tiered_rate: false, rate: 0, hour_subsidy: 0, rate_subsidy: 0, extra_subsidy: 0, subsidy_reason: '月薪同事代課' }))}
                                            className="text-[10px] bg-teal-500/10 hover:bg-teal-500/20 text-teal-800 dark:text-teal-200 font-bold px-2 py-0.5 rounded-md border border-teal-500/20"
                                          >
                                            ⚡ 月薪同事 ($0)
                                          </button>
                                          <button
                                            type="button"
                                            onClick={() => setSessionSalaryForm(f => ({ ...f, extra_subsidy: (f.extra_subsidy || 0) + 100, subsidy_reason: f.subsidy_reason || '特別代課貼金' }))}
                                            className="text-[10px] bg-teal-500/10 hover:bg-teal-500/20 text-teal-800 dark:text-teal-200 font-bold px-2 py-0.5 rounded-md border border-teal-500/20"
                                          >
                                            ⚡ 加貼金 +$100
                                          </button>
                                        </div>
                                      </div>

                                      {/* Tiered Rates Editor for Single Session */}
                                      {sessionSalaryForm.use_tiered_rate ? (
                                        <div className="bg-teal-500/10 p-2.5 rounded-xl border border-teal-500/20 space-y-2">
                                          <div className="flex justify-between items-center text-[10px] font-black text-teal-800 dark:text-teal-200">
                                            <span>⚡ 單堂助教特別分段時薪設定</span>
                                            <button
                                              type="button"
                                              onClick={() => setSessionSalaryForm(f => ({
                                                ...f,
                                                rate_tiers: [...(f.rate_tiers || []), { hours: 1, rate: 80, label: `段落 ${(f.rate_tiers?.length || 0) + 1}` }]
                                              }))}
                                              className="px-2 py-0.5 bg-teal-600 text-white rounded font-bold hover:bg-teal-700 text-[10px]"
                                            >
                                              + 新增分段
                                            </button>
                                          </div>

                                          <div className="space-y-1.5">
                                            {(sessionSalaryForm.rate_tiers || []).map((tier, idx) => (
                                              <div key={idx} className="flex items-center gap-1.5 bg-white dark:bg-dark-bg p-1.5 rounded-lg border border-teal-500/20 text-xs">
                                                <input
                                                  type="text"
                                                  placeholder="標籤 (例如: 首 0.5h)"
                                                  value={tier.label || ''}
                                                  onChange={e => {
                                                    const updated = [...(sessionSalaryForm.rate_tiers || [])];
                                                    updated[idx] = { ...updated[idx], label: e.target.value };
                                                    setSessionSalaryForm(f => ({ ...f, rate_tiers: updated }));
                                                  }}
                                                  className="w-24 bg-transparent border border-gray-200 dark:border-dark-border rounded p-1 text-[10px] font-bold"
                                                />
                                                <div className="flex items-center gap-1 text-[10px] font-bold">
                                                  <input
                                                    type="number"
                                                    step="any"
                                                    value={tier.hours}
                                                    onChange={e => {
                                                      const updated = [...(sessionSalaryForm.rate_tiers || [])];
                                                      updated[idx] = { ...updated[idx], hours: parseFloat(e.target.value) || 0 };
                                                      setSessionSalaryForm(f => ({ ...f, rate_tiers: updated }));
                                                    }}
                                                    className="w-12 bg-transparent border border-gray-200 dark:border-dark-border rounded p-1 text-center font-bold"
                                                  />
                                                  <span>小時 × $</span>
                                                  <input
                                                    type="number"
                                                    value={tier.rate}
                                                    onChange={e => {
                                                      const updated = [...(sessionSalaryForm.rate_tiers || [])];
                                                      updated[idx] = { ...updated[idx], rate: parseFloat(e.target.value) || 0 };
                                                      setSessionSalaryForm(f => ({ ...f, rate_tiers: updated }));
                                                    }}
                                                    className="w-14 bg-transparent border border-gray-200 dark:border-dark-border rounded p-1 text-center font-bold"
                                                  />
                                                  <span>/hr</span>
                                                </div>
                                                <button
                                                  type="button"
                                                  onClick={() => {
                                                    const updated = (sessionSalaryForm.rate_tiers || []).filter((_, i) => i !== idx);
                                                    setSessionSalaryForm(f => ({ ...f, rate_tiers: updated }));
                                                  }}
                                                  className="ml-auto text-red-500 hover:text-red-700 font-bold px-1 text-[10px]"
                                                >
                                                  ✕
                                                </button>
                                              </div>
                                            ))}
                                          </div>
                                        </div>
                                      ) : (
                                        /* Standard Rate Inputs */
                                        <div className="grid grid-cols-2 gap-2 text-xs">
                                          <div>
                                            <label className="block text-[10px] font-bold text-gray-500 dark:text-gray-400 mb-0.5">時薪 ($/h)</label>
                                            <input
                                              type="number"
                                              value={sessionSalaryForm.rate}
                                              onChange={e => setSessionSalaryForm({ ...sessionSalaryForm, rate: parseFloat(e.target.value) || 0 })}
                                              className="w-full bg-white dark:bg-dark-bg border border-gray-200 dark:border-dark-border rounded-lg p-1.5 text-xs font-bold"
                                            />
                                          </div>
                                          <div>
                                            <label className="block text-[10px] font-bold text-gray-500 dark:text-gray-400 mb-0.5">額外貼金 ($)</label>
                                            <input
                                              type="number"
                                              value={sessionSalaryForm.extra_subsidy}
                                              onChange={e => setSessionSalaryForm({ ...sessionSalaryForm, extra_subsidy: parseFloat(e.target.value) || 0 })}
                                              className="w-full bg-white dark:bg-dark-bg border border-gray-200 dark:border-dark-border rounded-lg p-1.5 text-xs font-bold"
                                            />
                                          </div>
                                          <div>
                                            <label className="block text-[10px] font-bold text-gray-500 dark:text-gray-400 mb-0.5">鐘數補貼 (h)</label>
                                            <input
                                              type="number"
                                              step="any"
                                              value={sessionSalaryForm.hour_subsidy}
                                              onChange={e => setSessionSalaryForm({ ...sessionSalaryForm, hour_subsidy: parseFloat(e.target.value) || 0 })}
                                              className="w-full bg-white dark:bg-dark-bg border border-gray-200 dark:border-dark-border rounded-lg p-1.5 text-xs font-bold"
                                            />
                                          </div>
                                          <div>
                                            <label className="block text-[10px] font-bold text-gray-500 dark:text-gray-400 mb-0.5">時薪提升 ($/h)</label>
                                            <input
                                              type="number"
                                              value={sessionSalaryForm.rate_subsidy}
                                              onChange={e => setSessionSalaryForm({ ...sessionSalaryForm, rate_subsidy: parseFloat(e.target.value) || 0 })}
                                              className="w-full bg-white dark:bg-dark-bg border border-gray-200 dark:border-dark-border rounded-lg p-1.5 text-xs font-bold"
                                            />
                                          </div>
                                        </div>
                                      )}

                                      <div>
                                        <label className="block text-[10px] font-bold text-gray-500 dark:text-gray-400 mb-0.5">特例 / 補貼原因</label>
                                        <input
                                          type="text"
                                          placeholder="例如：月薪同事代課、緊急調派補貼..."
                                          value={sessionSalaryForm.subsidy_reason}
                                          onChange={e => setSessionSalaryForm({ ...sessionSalaryForm, subsidy_reason: e.target.value })}
                                          className="w-full bg-white dark:bg-dark-bg border border-gray-200 dark:border-dark-border rounded-lg p-1.5 text-xs font-bold"
                                        />
                                      </div>

                                      {/* Live Calculation Preview */}
                                      {(() => {
                                        const liveCalc = calculateTutorPayment(
                                          selectedSession.base_duration,
                                          sessionSalaryForm.rate,
                                          sessionSalaryForm.hour_subsidy,
                                          sessionSalaryForm.rate_subsidy,
                                          sessionSalaryForm.extra_subsidy,
                                          selectedSession.meal_break_duration || 0,
                                          sessionSalaryForm.use_tiered_rate ? sessionSalaryForm.rate_tiers : undefined
                                        );
                                        return (
                                          <div className="bg-teal-50 dark:bg-teal-950/40 p-2 rounded-lg text-[10px] font-bold text-teal-900 dark:text-teal-200 flex justify-between items-center border border-teal-500/20">
                                            <span>試算此堂助教實收薪酬:</span>
                                            <span className="text-xs font-black text-teal-600 dark:text-teal-400">
                                              ${liveCalc.total} HKD
                                            </span>
                                          </div>
                                        );
                                      })()}

                                      <div className="pt-1 flex justify-end gap-1.5">
                                        <button
                                          type="button"
                                          onClick={() => setEditingSessionSalaryRole(null)}
                                          className="px-2.5 py-1 bg-gray-200 dark:bg-gray-700 text-gray-700 dark:text-gray-200 rounded-lg text-[10px] font-bold"
                                        >
                                          取消
                                        </button>
                                        <button
                                          type="button"
                                          onClick={async () => {
                                            if (await handleUpdateSessionSalary(selectedSession, 'assistant', asstIdx, sessionSalaryForm)) setEditingSessionSalaryRole(null);
                                          }}
                                          className="px-3 py-1 bg-teal-600 hover:bg-teal-700 text-white rounded-lg text-[10px] font-black shadow-xs"
                                        >
                                          💾 儲存單堂薪酬設定
                                        </button>
                                      </div>
                                    </div>
                                  )}
                                </div>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              </div>
            </div>

            {/* Bottom Actions */}
            <div className="p-4 sm:p-5 border-t border-gray-100 dark:border-dark-border shrink-0 bg-gray-50/80 dark:bg-dark-bg/80 flex items-center justify-between gap-3">
              {isMaster ? (
                <div className="flex items-center gap-2">
                  <button
                    onClick={() => {
                      const course = courses.find(c => c.id === selectedSession.course_id);
                      if (course) {
                        setSelectedSession(null);
                        openEditCourse(course);
                      }
                    }}
                    className="px-3.5 py-2 rounded-xl bg-gray-100 dark:bg-dark-bg hover:bg-gray-200 text-gray-700 dark:text-gray-300 text-xs font-black transition-colors"
                  >
                    編輯原始課程設定
                  </button>
                  <button
                    onClick={() => {
                      handleDeleteCourse(selectedSession.course_id);
                    }}
                    className="p-2 border border-red-200 hover:bg-red-50 text-red-500 rounded-xl transition-colors"
                    title="刪除此課程及所有日程"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              ) : (
                <div></div>
              )}

              <button
                onClick={() => { setSelectedSession(null); setIsRescheduleMode(false); }}
                className="px-5 py-2 rounded-xl bg-brand-blue text-white text-xs font-black hover:bg-brand-blue/90 transition-colors shadow-sm"
              >
                關閉視窗
              </button>
            </div>

          </div>
        </div>
      )}

      {/* Payroll Statistics Modal (到校課程出糧統計表) */}
      {isPayrollModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-2 sm:p-4 bg-black/60 backdrop-blur-sm animate-in fade-in">
          <div className="bg-white dark:bg-dark-card border border-gray-100 dark:border-dark-border rounded-2xl shadow-2xl max-w-5xl w-full max-h-[90vh] sm:max-h-[85vh] flex flex-col overflow-hidden my-auto">
            
            {/* Modal Header */}
            <div className="p-4 sm:p-5 border-b border-gray-100 dark:border-dark-border shrink-0 flex flex-wrap items-center justify-between gap-4 bg-gray-50/50 dark:bg-dark-bg/50">
              <div className="flex items-center gap-3">
                <div className="p-2.5 bg-green-500/10 text-green-600 rounded-xl">
                  <FileSpreadsheet className="w-6 h-6" />
                </div>
                <div>
                  <h2 className="text-lg font-black text-gray-900 dark:text-white flex items-center gap-2">
                    <span>到校課程每月出糧統計表</span>
                  </h2>
                  <p className="text-xs text-gray-500 dark:text-gray-400 font-medium">
                    查看月度全校及各導師出糧總額與發放明細 (包含總表與各導師獨立分頁)
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-3">
                {/* Month Picker */}
                <div className="flex items-center gap-2 bg-white dark:bg-dark-bg border border-gray-200 dark:border-dark-border px-3 py-1.5 rounded-xl">
                  <span className="text-xs font-bold text-gray-400">月份:</span>
                  <input
                    type="month"
                    value={payrollMonth}
                    onChange={(e) => setPayrollMonth(e.target.value)}
                    className="text-xs font-bold bg-transparent text-gray-800 dark:text-gray-200 outline-none"
                  />
                </div>

                {isMaster && (
                  <button
                    onClick={() => {
                      setEmailPayrollMonth(payrollMonth);
                      setIsSendPayrollEmailModalOpen(true);
                    }}
                    className="flex items-center gap-1.5 px-3.5 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-xs font-black transition-all shadow-sm"
                    title="發送該月到校課程支薪報告給需支薪導師核對"
                  >
                    <Send className="w-3.5 h-3.5" />
                    <span>發送 {payrollMonth} 支薪報告郵件</span>
                  </button>
                )}

                <button
                  onClick={() => handleExportPayrollExcel(payrollMonth)}
                  className="flex items-center gap-1.5 px-3.5 py-1.5 bg-green-600 hover:bg-green-700 text-white rounded-xl text-xs font-black transition-all shadow-sm"
                  title="匯出含總表與導師個別分頁的 Excel 檔案"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>匯出 Excel 統計表</span>
                </button>

                <button
                  onClick={() => setIsPayrollModalOpen(false)}
                  className="p-1.5 text-gray-400 hover:text-gray-600 dark:hover:text-gray-200 rounded-lg hover:bg-gray-100 dark:hover:bg-gray-800 transition-colors"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>
            </div>

            {/* Sub-Header / Tutor Tabs Navigation */}
            <div className="border-b border-gray-100 dark:border-dark-border px-4 sm:px-5 bg-gray-50/30 dark:bg-dark-bg/30 overflow-x-auto flex items-center gap-2 py-2.5 no-scrollbar shrink-0">
              {isMaster && (
                <button
                  onClick={() => setPayrollActiveTab('all')}
                  className={`px-4 py-2 rounded-xl text-xs font-black whitespace-nowrap transition-all flex items-center gap-1.5 ${
                    payrollActiveTab === 'all'
                      ? 'bg-brand-blue text-white shadow-sm'
                      : 'bg-white dark:bg-dark-bg text-gray-600 dark:text-gray-400 border border-gray-100 dark:border-dark-border hover:bg-gray-50'
                  }`}
                >
                  <Layers className="w-3.5 h-3.5" />
                  <span>📊 出糧總表 (全部導師)</span>
                </button>
              )}

              {(isMaster ? activeTutorsInPayrollMonth : tutorUsers.filter(u => isUserMatch(u.id, user))).map(tutor => {
                // Compute month sessions for tab label
                const tutorMonthSessions = sessions.filter(s => 
                  s.session_date?.startsWith(payrollMonth) && 
                  (s.main_tutor_id === tutor.id || s.assistant_tutor_id === tutor.id || getAssistantTutors(s).some(a => a.tutor_id === tutor.id))
                );
                
                let tutorMonthPay = 0;
                tutorMonthSessions.forEach(s => {
                  const isMain = s.main_tutor_id === tutor.id;
                  const targetAsst = !isMain ? getAssistantTutors(s).find(a => a.tutor_id === tutor.id) : null;
                  const duration = s.base_duration || 1.0;
                  const mealBreak = s.meal_break_duration || 0;
                  const rate = isMain ? (s.main_tutor_rate || 0) : (targetAsst?.rate || s.assistant_tutor_rate || 0);
                  const hrSub = isMain ? (s.main_tutor_hour_subsidy || 0) : (targetAsst?.hour_subsidy || s.assistant_tutor_hour_subsidy || 0);
                  const rateSub = isMain ? (s.main_tutor_rate_subsidy || 0) : (targetAsst?.rate_subsidy || s.assistant_tutor_rate_subsidy || 0);
                  const extraSub = isMain ? (s.main_tutor_extra_subsidy || 0) : (targetAsst?.extra_subsidy || s.assistant_tutor_extra_subsidy || 0);
                  const rateTiers = isMain ? s.main_tutor_rate_tiers : (targetAsst?.rate_tiers || s.assistant_tutor_rate_tiers);
                  const reason = isMain ? (s.main_tutor_subsidy_reason || '') : (targetAsst?.subsidy_reason || s.assistant_tutor_subsidy_reason || '');
                  const calc = calculateTutorPayment(duration, rate, hrSub, rateSub, extraSub, mealBreak, rateTiers, reason);
                  tutorMonthPay += calc.total;
                });

                const isActive = payrollActiveTab === tutor.id;

                return (
                  <button
                    key={tutor.id}
                    onClick={() => setPayrollActiveTab(tutor.id)}
                    className={`px-3.5 py-2 rounded-xl text-xs font-black whitespace-nowrap transition-all flex items-center gap-2 border ${
                      isActive
                        ? 'bg-green-600 text-white border-green-600 shadow-sm'
                        : 'bg-white dark:bg-dark-bg text-gray-700 dark:text-gray-300 border-gray-150 dark:border-dark-border hover:bg-gray-50'
                    }`}
                  >
                    <span>👤 {tutor.fullName || tutor.username}</span>
                    <span className={`px-2 py-0.5 rounded-full text-[10px] font-black ${
                      isActive ? 'bg-white/20 text-white' : 'bg-green-500/10 text-green-600 dark:text-green-400'
                    }`}>
                      ${tutorMonthPay}
                    </span>
                  </button>
                );
              })}
            </div>

            {/* Modal Body */}
            <div className="p-4 sm:p-6 overflow-y-auto flex-1 space-y-5 touch-pan-y">
              
              {/* VIEW 1: Summary Table ('all') */}
              {payrollActiveTab === 'all' && isMaster && (
                <div className="space-y-5">
                  {/* Summary Stat Cards */}
                  {(() => {
                    const monthSessions = sessions.filter(s => s.session_date?.startsWith(payrollMonth));
                    let totalMonthSalary = 0;
                    let checkedInSalary = 0;
                    let pendingUncheckedSalary = 0;
                    let totalCalcHrs = 0;
                    let checkedInCount = 0;
                    let uncheckedCount = 0;
                    const activeTutorIds = new Set<string>();

                    monthSessions.forEach(s => {
                      if (s.main_tutor_id) {
                        activeTutorIds.add(s.main_tutor_id);
                        const calc = calculateTutorPayment(
                          s.base_duration,
                          s.main_tutor_rate || 0,
                          s.main_tutor_hour_subsidy || 0,
                          s.main_tutor_rate_subsidy || 0,
                          s.main_tutor_extra_subsidy || 0,
                          s.meal_break_duration || 0,
                          s.main_tutor_rate_tiers,
                          s.main_tutor_subsidy_reason
                        );
                        totalMonthSalary += calc.total;
                        totalCalcHrs += calc.finalHours;
                        if (s.is_checked_in) {
                          checkedInSalary += calc.total;
                          checkedInCount++;
                        } else {
                          pendingUncheckedSalary += calc.total;
                          uncheckedCount++;
                        }
                      }

                      const asstList = getAssistantTutors(s);
                      if (asstList.length > 0) {
                        asstList.forEach(a => {
                          if (a.tutor_id) {
                            activeTutorIds.add(a.tutor_id);
                            const calc = calculateTutorPayment(
                              s.base_duration,
                              a.rate || s.assistant_tutor_rate || 0,
                              a.hour_subsidy || s.assistant_tutor_hour_subsidy || 0,
                              a.rate_subsidy || s.assistant_tutor_rate_subsidy || 0,
                              a.extra_subsidy || s.assistant_tutor_extra_subsidy || 0,
                              s.meal_break_duration || 0,
                              a.rate_tiers || s.assistant_tutor_rate_tiers,
                              a.subsidy_reason || s.assistant_tutor_subsidy_reason
                            );
                            totalMonthSalary += calc.total;
                            totalCalcHrs += calc.finalHours;
                            if (s.is_checked_in) {
                              checkedInSalary += calc.total;
                              checkedInCount++;
                            } else {
                              pendingUncheckedSalary += calc.total;
                              uncheckedCount++;
                            }
                          }
                        });
                      } else if (s.assistant_tutor_id) {
                        activeTutorIds.add(s.assistant_tutor_id);
                        const calc = calculateTutorPayment(
                          s.base_duration,
                          s.assistant_tutor_rate || 0,
                          s.assistant_tutor_hour_subsidy || 0,
                          s.assistant_tutor_rate_subsidy || 0,
                          s.assistant_tutor_extra_subsidy || 0,
                          s.meal_break_duration || 0,
                          s.assistant_tutor_rate_tiers,
                          s.assistant_tutor_subsidy_reason
                        );
                        totalMonthSalary += calc.total;
                        totalCalcHrs += calc.finalHours;
                        if (s.is_checked_in) {
                          checkedInSalary += calc.total;
                          checkedInCount++;
                        } else {
                          pendingUncheckedSalary += calc.total;
                          uncheckedCount++;
                        }
                      }
                    });

                    return (
                      <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
                        <div className="bg-green-50 dark:bg-green-900/20 border border-green-200 dark:border-green-800/40 p-4 rounded-xl space-y-1">
                          <div className="text-[10px] font-black uppercase text-green-600 dark:text-green-400">
                            {payrollMonth} 全校預估總糧
                          </div>
                          <div className="text-2xl font-black text-green-700 dark:text-green-300">
                            ${totalMonthSalary}
                          </div>
                        </div>

                        <div className="bg-emerald-50 dark:bg-emerald-900/20 border border-emerald-200 dark:border-emerald-800/40 p-4 rounded-xl space-y-1">
                          <div className="text-[10px] font-black uppercase text-emerald-600 dark:text-emerald-400 flex items-center gap-1">
                            <CheckCircle2 className="w-3.5 h-3.5" />
                            <span>已簽到可出糧總額</span>
                          </div>
                          <div className="text-xl font-black text-emerald-700 dark:text-emerald-300">
                            ${checkedInSalary}
                          </div>
                        </div>

                        <div className="bg-amber-50 dark:bg-amber-900/20 border border-amber-200 dark:border-amber-800/40 p-4 rounded-xl space-y-1">
                          <div className="text-[10px] font-black uppercase text-amber-600 dark:text-amber-400 flex items-center gap-1">
                            <AlertCircle className="w-3.5 h-3.5" />
                            <span>未簽到暫扣金額</span>
                          </div>
                          <div className="text-xl font-black text-amber-600 dark:text-amber-400">
                            ${pendingUncheckedSalary}
                          </div>
                        </div>

                        <div className="bg-purple-50 dark:bg-purple-900/20 border border-purple-200 dark:border-purple-800/40 p-4 rounded-xl space-y-1">
                          <div className="text-[10px] font-black uppercase text-purple-600 dark:text-purple-300">
                            簽到率 / 導師人數
                          </div>
                          <div className="text-sm font-black text-purple-900 dark:text-white mt-1">
                            {checkedInCount} / {checkedInCount + uncheckedCount} 堂已簽到 ({activeTutorIds.size} 位導師)
                          </div>
                        </div>
                      </div>
                    );
                  })()}

                  {/* Tutor Monthly Payroll Overview Table */}
                  <div className="border border-gray-100 dark:border-dark-border rounded-xl overflow-hidden shadow-xs">
                    <div className="bg-gray-50 dark:bg-dark-bg px-4 py-2.5 border-b border-gray-100 dark:border-dark-border font-black text-xs text-gray-700 dark:text-gray-300 flex items-center justify-between">
                      <span>各導師月度薪酬總覽 (Summary by Tutor)</span>
                      <span className="text-[10px] text-amber-600 dark:text-amber-400 font-bold">
                        ⚠️ 註：未簽到之課堂將暫不計入實際出糧
                      </span>
                    </div>
                    <div className="overflow-x-auto">
                      <table className="w-full text-left border-collapse text-xs">
                        <thead>
                          <tr className="bg-gray-50/50 dark:bg-dark-bg/50 border-b border-gray-100 dark:border-dark-border text-[10px] uppercase font-black text-gray-400">
                            <th className="px-4 py-2.5">導師名稱</th>
                            <th className="px-4 py-2.5">帳號</th>
                            <th className="px-4 py-2.5 text-center">主教堂數</th>
                            <th className="px-4 py-2.5 text-center">助教堂數</th>
                            <th className="px-4 py-2.5 text-center">總堂數</th>
                            <th className="px-4 py-2.5 text-center">簽到狀況</th>
                            <th className="px-4 py-2.5 text-center">計薪總鐘數</th>
                            <th className="px-4 py-2.5 text-right font-bold text-green-600">應發總糧 (Total)</th>
                            <th className="px-4 py-2.5 text-center">操作</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-gray-100 dark:divide-dark-border">
                          {(() => {
                            let grandTotalSalary = 0;
                            let grandTotalClasses = 0;

                            const rows = tutorUsers.map(tutor => {
                              const tSessions = sessions.filter(s => 
                                s.session_date?.startsWith(payrollMonth) && 
                                (s.main_tutor_id === tutor.id || s.assistant_tutor_id === tutor.id || getAssistantTutors(s).some(a => a.tutor_id === tutor.id))
                              );
                              
                              let mainCount = 0;
                              let asstCount = 0;
                              let calcHrs = 0;
                              let totalPay = 0;
                              let signedCount = 0;
                              let unsignedCount = 0;

                              tSessions.forEach(s => {
                                const isMain = s.main_tutor_id === tutor.id;
                                const targetAsst = !isMain ? getAssistantTutors(s).find(a => a.tutor_id === tutor.id) : null;

                                if (isMain) {
                                  mainCount++;
                                  const calc = calculateTutorPayment(
                                    s.base_duration,
                                    s.main_tutor_rate || 0,
                                    s.main_tutor_hour_subsidy || 0,
                                    s.main_tutor_rate_subsidy || 0,
                                    s.main_tutor_extra_subsidy || 0,
                                    s.meal_break_duration || 0,
                                    s.main_tutor_rate_tiers,
                                    s.main_tutor_subsidy_reason
                                  );
                                  calcHrs += calc.finalHours;
                                  totalPay += calc.total;
                                  if (s.is_checked_in) signedCount++; else unsignedCount++;
                                } else if (targetAsst || s.assistant_tutor_id === tutor.id) {
                                  asstCount++;
                                  const calc = calculateTutorPayment(
                                    s.base_duration,
                                    targetAsst?.rate || s.assistant_tutor_rate || 0,
                                    targetAsst?.hour_subsidy || s.assistant_tutor_hour_subsidy || 0,
                                    targetAsst?.rate_subsidy || s.assistant_tutor_rate_subsidy || 0,
                                    targetAsst?.extra_subsidy || s.assistant_tutor_extra_subsidy || 0,
                                    s.meal_break_duration || 0,
                                    targetAsst?.rate_tiers || s.assistant_tutor_rate_tiers,
                                    targetAsst?.subsidy_reason || s.assistant_tutor_subsidy_reason
                                  );
                                  calcHrs += calc.finalHours;
                                  totalPay += calc.total;
                                  if (s.is_checked_in) signedCount++; else unsignedCount++;
                                }
                              });

                              if (tSessions.length === 0) return null;

                              grandTotalSalary += totalPay;
                              grandTotalClasses += tSessions.length;

                              return (
                                <tr key={tutor.id} className="hover:bg-gray-50/50 dark:hover:bg-gray-800/30">
                                  <td className="px-4 py-2.5 font-bold text-gray-900 dark:text-white">
                                    {tutor.fullName || tutor.username}
                                  </td>
                                  <td className="px-4 py-2.5 text-gray-500 font-mono text-[11px]">{tutor.username}</td>
                                  <td className="px-4 py-2.5 text-center font-bold text-blue-600">{mainCount} 堂</td>
                                  <td className="px-4 py-2.5 text-center font-bold text-teal-600">{asstCount} 堂</td>
                                  <td className="px-4 py-2.5 text-center font-black">{tSessions.length} 堂</td>
                                  <td className="px-4 py-2.5 text-center font-bold">
                                    {unsignedCount === 0 ? (
                                      <span className="text-green-600 bg-green-50 dark:bg-green-950/20 px-2 py-0.5 rounded text-[10px]">
                                        ✅ 全部已簽
                                      </span>
                                    ) : (
                                      <span className="text-amber-600 bg-amber-50 dark:bg-amber-950/20 px-2 py-0.5 rounded text-[10px]">
                                        ⚠️ {unsignedCount} 堂未簽到
                                      </span>
                                    )}
                                  </td>
                                  <td className="px-4 py-2.5 text-center font-mono">{calcHrs.toFixed(1)} h</td>
                                  <td className="px-4 py-2.5 text-right font-black text-green-600 dark:text-green-400 text-sm">
                                    ${totalPay}
                                  </td>
                                  <td className="px-4 py-2.5 text-center">
                                    <button
                                      onClick={() => setPayrollActiveTab(tutor.id)}
                                      className="px-2.5 py-1 bg-brand-blue/10 hover:bg-brand-blue/20 text-brand-blue rounded-lg text-[10px] font-bold"
                                    >
                                      查看導師分頁
                                    </button>
                                  </td>
                                </tr>
                              );
                            }).filter(Boolean);

                            if (rows.length === 0) {
                              return (
                                <tr>
                                  <td colSpan={9} className="px-4 py-8 text-center text-gray-400 font-medium">
                                    {payrollMonth} 無任何導師的指派與出糧數據
                                  </td>
                                </tr>
                              );
                            }

                            return (
                              <>
                                {rows}
                                <tr className="bg-green-50/60 dark:bg-green-900/30 font-black text-gray-900 dark:text-white border-t-2 border-green-500/30">
                                  <td colSpan={2} className="px-4 py-3">全校彙總 (Grand Total)</td>
                                  <td colSpan={3} className="px-4 py-3 text-center">{grandTotalClasses} 堂</td>
                                  <td className="px-4 py-3 text-center">--</td>
                                  <td className="px-4 py-3 text-center">--</td>
                                  <td className="px-4 py-3 text-right text-green-600 dark:text-green-300 text-base">
                                    ${grandTotalSalary}
                                  </td>
                                  <td></td>
                                </tr>
                              </>
                            );
                          })()}
                        </tbody>
                      </table>
                    </div>
                  </div>
                </div>
              )}

              {/* VIEW 2: Individual Tutor Tab (按導師分頁) */}
              {payrollActiveTab !== 'all' && (() => {
                const targetTutor = tutorUsers.find(u => u.id === payrollActiveTab);
                if (!targetTutor) return <div className="text-center text-gray-400 py-8">找不到該導師資訊</div>;

                const tutorSessions = sessions.filter(s => 
                  s.session_date?.startsWith(payrollMonth) && 
                  (s.main_tutor_id === targetTutor.id || s.assistant_tutor_id === targetTutor.id || getAssistantTutors(s).some(a => a.tutor_id === targetTutor.id))
                ).sort((a, b) => {
                  const dateCompare = (a.session_date || '').localeCompare(b.session_date || '');
                  if (dateCompare !== 0) return dateCompare;
                  return (a.start_time || '').localeCompare(b.start_time || '');
                });

                let tutorMonthCalcHrs = 0;
                let tutorMonthTotalPay = 0;
                let tutorCheckedInPay = 0;
                let tutorUncheckedPay = 0;
                let mainCount = 0;
                let asstCount = 0;

                const sessionDetails = tutorSessions.map(session => {
                  const isMain = session.main_tutor_id === targetTutor.id;
                  const targetAsst = !isMain ? getAssistantTutors(session).find(a => a.tutor_id === targetTutor.id) : null;
                  if (isMain) mainCount++; else asstCount++;

                  const duration = session.base_duration || 1.0;
                  const rate = isMain ? (session.main_tutor_rate || 0) : (targetAsst?.rate || session.assistant_tutor_rate || 0);
                  const hrSub = isMain ? (session.main_tutor_hour_subsidy || 0) : (targetAsst?.hour_subsidy || session.assistant_tutor_hour_subsidy || 0);
                  const rateSub = isMain ? (session.main_tutor_rate_subsidy || 0) : (targetAsst?.rate_subsidy || session.assistant_tutor_rate_subsidy || 0);
                  const extraSub = isMain ? (session.main_tutor_extra_subsidy || 0) : (targetAsst?.extra_subsidy || session.assistant_tutor_extra_subsidy || 0);
                  const reason = isMain ? (session.main_tutor_subsidy_reason || '') : (targetAsst?.subsidy_reason || session.assistant_tutor_subsidy_reason || '');

                  const mealBreak = session.meal_break_duration || 0;
                  const rateTiers = isMain ? session.main_tutor_rate_tiers : (targetAsst?.rate_tiers || session.assistant_tutor_rate_tiers);

                  const calculation = calculateTutorPayment(duration, rate, hrSub, rateSub, extraSub, mealBreak, rateTiers, reason);

                  tutorMonthCalcHrs += calculation.finalHours;
                  tutorMonthTotalPay += calculation.total;

                  if (session.is_checked_in) {
                    tutorCheckedInPay += calculation.total;
                  } else {
                    tutorUncheckedPay += calculation.total;
                  }

                  return {
                    session,
                    isMain,
                    duration,
                    rate,
                    hrSub,
                    rateSub,
                    extraSub,
                    reason,
                    calculation
                  };
                });

                return (
                  <div className="space-y-4">
                    {/* Tutor Month Highlight Card */}
                    <div className="bg-gradient-to-r from-green-600 to-emerald-700 text-white p-5 rounded-2xl shadow-sm flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                      <div>
                        <div className="text-xs font-bold text-green-100 uppercase tracking-wider">
                          導師分頁明細 • {payrollMonth}
                        </div>
                        <h3 className="text-xl font-black mt-0.5">
                          {targetTutor.fullName || targetTutor.username} ({targetTutor.username})
                        </h3>
                        <div className="flex flex-wrap gap-3 text-xs text-green-100 mt-2 font-medium">
                          <span>到校總課堂: <b>{tutorSessions.length} 堂</b></span>
                          <span>(主教 {mainCount} 堂 / 助教 {asstCount} 堂)</span>
                          <span>計薪總鐘數: <b>{tutorMonthCalcHrs.toFixed(1)} 小時</b></span>
                        </div>
                      </div>

                      <div className="bg-white/10 backdrop-blur-md px-5 py-3 rounded-xl border border-white/20 text-right space-y-1">
                        <div className="text-[10px] uppercase font-bold text-green-100">該月應發總糧 (Monthly Pay)</div>
                        <div className="text-3xl font-black text-white">${tutorMonthTotalPay}</div>
                        <div className="text-[10px] text-green-100 font-bold">
                          可發放: <b>${tutorCheckedInPay}</b>
                          {tutorUncheckedPay > 0 && <span className="text-amber-200 ml-1.5">(未簽到暫扣: ${tutorUncheckedPay})</span>}
                        </div>
                      </div>
                    </div>

                    {/* Detailed Session Table for Tutor */}
                    <div className="border border-gray-100 dark:border-dark-border rounded-xl overflow-hidden shadow-xs">
                      <div className="overflow-x-auto">
                        <table className="w-full text-left border-collapse text-xs">
                          <thead>
                            <tr className="bg-gray-50 dark:bg-dark-bg border-b border-gray-100 dark:border-dark-border text-[10px] uppercase font-black text-gray-400">
                              <th className="px-4 py-2.5">日期</th>
                              <th className="px-4 py-2.5">時間 (時數)</th>
                              <th className="px-4 py-2.5">到校課程名稱</th>
                              <th className="px-4 py-2.5">簽到狀態</th>
                              <th className="px-4 py-2.5">身分</th>
                              <th className="px-4 py-2.5">基本時薪</th>
                              <th className="px-4 py-2.5">補貼細節</th>
                              <th className="px-4 py-2.5">補貼原因</th>
                              <th className="px-4 py-2.5 text-center">計薪鐘數</th>
                              <th className="px-4 py-2.5 text-right font-bold text-green-600">實收單堂薪酬</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-gray-100 dark:divide-dark-border">
                            {sessionDetails.length === 0 ? (
                              <tr>
                                <td colSpan={10} className="px-4 py-8 text-center text-gray-400 font-medium">
                                  該導師在 {payrollMonth} 無任何安排課堂
                                </td>
                              </tr>
                            ) : (
                              <>
                                {sessionDetails.map((item, idx) => (
                                  <tr key={idx} className="hover:bg-gray-50/50 dark:hover:bg-gray-800/30">
                                    <td className="px-4 py-2.5 font-bold text-gray-900 dark:text-white">
                                      {item.session.session_date}
                                    </td>
                                    <td className="px-4 py-2.5 font-mono text-gray-600 dark:text-gray-400">
                                      {item.session.start_time} - {item.session.end_time} ({item.duration}h)
                                    </td>
                                    <td className="px-4 py-2.5 font-bold text-gray-800 dark:text-gray-200">
                                      {item.session.course_name}
                                    </td>
                                    <td className="px-4 py-2.5">
                                      {item.session.is_checked_in ? (
                                        <span className="text-green-600 font-bold bg-green-50 dark:bg-green-950/20 px-2 py-0.5 rounded text-[10px] inline-flex items-center gap-1">
                                          <CheckCircle2 className="w-3 h-3" /> 已簽到
                                        </span>
                                      ) : (
                                        <div className="flex items-center gap-1.5">
                                          <span className="text-red-500 font-black bg-red-50 dark:bg-red-950/20 border border-red-200 dark:border-red-900/40 px-2 py-0.5 rounded text-[10px] inline-flex items-center gap-1">
                                            <AlertCircle className="w-3 h-3" /> ⚠️ 未簽到 (暫扣)
                                          </span>
                                          <button
                                            type="button"
                                            onClick={() => openCheckInModal(item.session, 'submit')}
                                            className="text-[9px] font-bold text-brand-blue underline hover:text-brand-blue/80"
                                          >
                                            補簽
                                          </button>
                                        </div>
                                      )}
                                    </td>
                                    <td className="px-4 py-2.5">
                                      <span className={`px-2 py-0.5 rounded-full text-[10px] font-black ${
                                        item.isMain ? 'bg-blue-500/10 text-brand-blue' : 'bg-teal-500/10 text-teal-600'
                                      }`}>
                                        {item.isMain ? '主教' : '助教'}
                                      </span>
                                    </td>
                                    <td className="px-4 py-2.5 font-mono">
                                      {item.calculation.isMonthlyCover ? (
                                        <span className="px-2 py-0.5 rounded text-[10px] font-black bg-amber-500/10 text-amber-700 dark:text-amber-300">
                                          $0 (月薪代課)
                                        </span>
                                      ) : item.calculation.isTiered && item.calculation.rateTiers ? (
                                        <div>
                                          <span className="px-1.5 py-0.5 rounded text-[9px] font-black bg-purple-500/10 text-purple-600 dark:text-purple-400 inline-block mb-1">⚡ 特別分段時薪</span>
                                          <div className="text-[10px] text-gray-600 dark:text-gray-300 space-y-0.5">
                                            {item.calculation.rateTiers.map((t, tIdx) => (
                                              <div key={tIdx}>{t.label ? t.label : `段落${tIdx+1}`}: {t.hours}h × ${t.rate}</div>
                                            ))}
                                          </div>
                                        </div>
                                      ) : (
                                        <span>${item.rate}/h</span>
                                      )}
                                    </td>
                                    <td className="px-4 py-2.5 text-[11px] text-gray-600 dark:text-gray-400 space-y-0.5">
                                      {item.calculation.isMonthlyCover ? (
                                        <div className="text-amber-600 dark:text-amber-400 font-bold">月薪同事代課 ($0 • 不計時薪)</div>
                                      ) : (
                                        <>
                                          {item.session.meal_break_duration ? <div className="text-amber-600 dark:text-amber-400 font-bold">🍱 扣飯鐘: -{item.session.meal_break_duration}h</div> : null}
                                          {item.calculation.isTiered ? <div className="font-bold text-gray-800 dark:text-gray-200">分段底薪: ${item.calculation.baseSalary}</div> : null}
                                          {item.hrSub > 0 && <div>鐘數補貼: +{item.hrSub}h {item.calculation.isTiered ? `(@$${item.calculation.effectiveSubsidyRate} = +$${item.calculation.hourSubsidyAmount})` : ''}</div>}
                                          {item.rateSub > 0 && <div>補貼特別時薪: ${item.rateSub}/h</div>}
                                          {item.extraSub > 0 && <div>額外加貼: +${item.extraSub}</div>}
                                          {!item.session.meal_break_duration && !item.calculation.isTiered && item.hrSub === 0 && item.rateSub === 0 && item.extraSub === 0 && <span className="text-gray-400">無</span>}
                                        </>
                                      )}
                                    </td>
                                    <td className="px-4 py-2.5 text-[11px] text-gray-500 max-w-[150px] truncate" title={item.reason}>
                                      {item.reason || '--'}
                                    </td>
                                    <td className="px-4 py-2.5 text-center font-mono font-bold">
                                      {item.calculation.isMonthlyCover ? (
                                        <span className="text-amber-600 dark:text-amber-400 font-extrabold text-[11px]" title="月薪同事代課：原課堂時長不計入時薪鐘數">
                                          0 h <span className="text-[9px] font-normal text-gray-400 dark:text-gray-500">(原{item.calculation.netDuration}h)</span>
                                        </span>
                                      ) : (
                                        `${item.calculation.finalHours} h`
                                      )}
                                    </td>
                                    <td className="px-4 py-2.5 text-right font-black text-green-600 dark:text-green-400">
                                      ${item.calculation.total}
                                    </td>
                                  </tr>
                                ))}
                                <tr className="bg-green-50/70 dark:bg-green-900/30 font-black text-gray-900 dark:text-white border-t-2 border-green-500/40">
                                  <td colSpan={4} className="px-4 py-3">【該月總計 Summary】</td>
                                  <td colSpan={4} className="px-4 py-3 text-gray-600 dark:text-gray-300">
                                    共 {tutorSessions.length} 堂 (已簽到: ${tutorCheckedInPay} / 未簽到暫扣: ${tutorUncheckedPay})
                                  </td>
                                  <td className="px-4 py-3 text-center font-mono">{tutorMonthCalcHrs.toFixed(1)} h</td>
                                  <td className="px-4 py-3 text-right text-green-700 dark:text-green-300 text-base">
                                    ${tutorMonthTotalPay}
                                  </td>
                                </tr>
                              </>
                            )}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  </div>
                );
              })()}

            </div>

            {/* Modal Footer */}
            <div className="p-4 sm:p-5 border-t border-gray-100 dark:border-dark-border bg-gray-50/50 dark:bg-dark-bg/50 shrink-0 flex items-center justify-between gap-3">
              <div className="text-xs text-gray-400 font-medium">
                若需匯出多分頁 Excel，請點擊右上角「匯出 Excel 統計表」
              </div>
              <button
                onClick={() => setIsPayrollModalOpen(false)}
                className="px-5 py-2 rounded-xl bg-gray-200 hover:bg-gray-300 dark:bg-dark-card dark:hover:bg-gray-800 text-gray-700 dark:text-gray-200 text-xs font-black transition-colors"
              >
                關閉統計表
              </button>
            </div>

          </div>
        </div>
      )}

      {/* MODAL: TUTOR CHECK-IN & LESSON PROGRESS REPORTING */}
      {isCheckInModalOpen && checkInSession && (
        <div className="fixed inset-0 bg-black/60 backdrop-blur-xs flex items-center justify-center p-2 sm:p-4 z-50 animate-in fade-in">
          <div className="bg-white dark:bg-dark-card border border-gray-100 dark:border-dark-border rounded-2xl w-full max-w-2xl sm:max-w-3xl max-h-[92vh] sm:max-h-[88vh] flex flex-col shadow-2xl animate-in zoom-in-95 my-auto overflow-hidden p-4 sm:p-6 space-y-4">
            
            {/* Header */}
            <div className="flex items-center justify-between border-b border-gray-100 dark:border-dark-border pb-4 shrink-0">
              <div>
                <span className="text-[10px] text-green-600 font-black tracking-widest uppercase block mb-0.5">
                  課後簽到與教學進度紀錄
                </span>
                <h3 className="text-base font-black text-gray-900 dark:text-white leading-tight">
                  {checkInSession.course_name} ({checkInSession.session_date})
                </h3>
              </div>
              <button 
                type="button"
                aria-label="關閉課堂進度視窗"
                onClick={closeCheckIn}
                disabled={isSubmittingCheckIn || isUploadingPhoto}
                className="p-1.5 hover:bg-gray-100 dark:hover:bg-gray-800 rounded-lg text-gray-400 disabled:opacity-30"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Navigation Tabs (Submit Check-in vs Previous History) */}
            <div className="flex border-b border-gray-100 dark:border-dark-border gap-2 shrink-0">
              <button
                type="button"
                disabled={isSubmittingCheckIn || isUploadingPhoto}
                onClick={() => setCheckInActiveTab('submit')}
                className={`pb-2.5 text-xs font-black px-3 border-b-2 transition-all flex items-center gap-1.5 ${
                  checkInActiveTab === 'submit'
                    ? 'border-green-600 text-green-600'
                    : 'border-transparent text-gray-400 hover:text-gray-600'
                }`}
              >
                <FileText className="w-3.5 h-3.5" />
                <span>課堂簽到與提交進度</span>
              </button>
              <button
                type="button"
                disabled={isSubmittingCheckIn || isUploadingPhoto}
                onClick={() => setCheckInActiveTab('history')}
                className={`pb-2.5 text-xs font-black px-3 border-b-2 transition-all flex items-center gap-1.5 ${
                  checkInActiveTab === 'history'
                    ? 'border-brand-blue text-brand-blue'
                    : 'border-transparent text-gray-400 hover:text-gray-600'
                }`}
              >
                <History className="w-3.5 h-3.5" />
                <span>查看上幾堂進度紀錄</span>
              </button>
            </div>

            {/* Modal Body */}
            <div className="overflow-y-auto flex-1 space-y-4 pr-1 text-xs touch-pan-y">
              
              {checkInActiveTab === 'submit' && (
                <div className="space-y-4">
                  {/* Submission Progress Indicator Banner */}
                  {isSubmittingCheckIn && (
                    <div className="bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800 p-4 rounded-xl space-y-2.5 animate-in fade-in">
                      <div className="flex items-center justify-between text-xs font-black text-emerald-800 dark:text-emerald-300">
                        <span className="flex items-center gap-2">
                          <RefreshCw className="w-4 h-4 animate-spin text-emerald-600 shrink-0" />
                          <span>正在儲存已上載相片連結與課堂紀錄，請稍候... ({submitProgress}%)</span>
                        </span>
                        <span className="font-mono">{submitProgress}%</span>
                      </div>
                      <div className="w-full h-3 bg-emerald-100 dark:bg-emerald-900/60 rounded-full overflow-hidden p-0.5">
                        <div 
                          className="h-full bg-emerald-600 rounded-full transition-all duration-300 ease-out shadow-xs"
                          style={{ width: `${Math.min(100, Math.max(10, submitProgress))}%` }}
                        />
                      </div>
                    </div>
                  )}

                  {/* Status Banner */}
                  <div className={`p-3 rounded-xl border flex items-center justify-between ${
                    checkInSession.is_checked_in 
                      ? 'bg-green-50 dark:bg-green-950/20 border-green-200 dark:border-green-800/40 text-green-800 dark:text-green-300'
                      : 'bg-amber-50 dark:bg-amber-950/20 border-amber-200 dark:border-amber-800/40 text-amber-800 dark:text-amber-300'
                  }`}>
                    <div className="flex items-center gap-2">
                      <CheckCircle2 className="w-4 h-4 shrink-0" />
                      <div className="font-bold">
                        {checkInSession.is_checked_in ? (
                          <span>已作實簽到：{checkInSession.check_in_time} (由 {checkInSession.check_in_tutor_name || '導師'} 簽到)</span>
                        ) : (
                          <span>⚠️ 此課堂尚未簽到。簽到將作為課後驗收，確保糧表順利發放薪酬。</span>
                        )}
                      </div>
                    </div>
                  </div>

                  {/* Sub-Sessions Management Area */}
                  <div className="space-y-4">
                    <div className="flex items-center justify-between border-b border-gray-100 dark:border-dark-border pb-2">
                      <div>
                        <div className="font-bold text-gray-800 dark:text-gray-100 text-xs flex items-center gap-1.5">
                          <FileText className="w-4 h-4 text-indigo-600" />
                          <span>教學進度與相片紀錄 ({checkInSubSessions.length} 個 Session)</span>
                        </div>
                        <p className="text-[10px] text-gray-400 font-normal mt-0.5">
                          導師可在當中新增多個 Session，為不同 Session 填寫各自進度和上傳照片；分開後可隨時沿用格式或刪除。
                        </p>
                      </div>
                      <button
                        type="button"
                        disabled={isSubmittingCheckIn || isUploadingPhoto}
                        onClick={handleAddSubSession}
                        className="flex items-center gap-1 px-3 py-1.5 bg-indigo-50 dark:bg-indigo-950/40 hover:bg-indigo-100 text-indigo-700 dark:text-indigo-300 border border-indigo-200 dark:border-indigo-800 rounded-xl text-xs font-black transition-all shrink-0 cursor-pointer"
                      >
                        <Plus className="w-3.5 h-3.5" />
                        <span>新增 Session</span>
                      </button>
                    </div>

                    {/* SubSession Blocks List */}
                    <div className="space-y-4">
                      {checkInSubSessions.map((sub, sIdx) => (
                        <div 
                          key={sub.id || sIdx}
                          className="p-3.5 bg-gray-50/80 dark:bg-dark-bg/60 border border-gray-200 dark:border-dark-border rounded-2xl space-y-3 relative group"
                        >
                          {/* Header bar of the subsession card */}
                          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-gray-200/80 dark:border-dark-border pb-2.5">
                            <div className="flex items-center gap-2 flex-1 min-w-[180px]">
                              <span className="w-5 h-5 rounded-full bg-indigo-600 text-white font-black text-[10px] flex items-center justify-center shrink-0">
                                {sIdx + 1}
                              </span>
                              <input
                                type="text"
                                disabled={isSubmittingCheckIn || isUploadingPhoto}
                                value={sub.title}
                                onChange={(e) => handleSubSessionTitleChange(sIdx, e.target.value)}
                                placeholder={`Session ${sIdx + 1} 名稱 (例如: 上半堂 / 單元一)`}
                                className="bg-white dark:bg-dark-card border border-gray-200 dark:border-dark-border rounded-xl px-2.5 py-1 text-xs font-black text-gray-900 dark:text-white focus:outline-none focus:border-indigo-500 flex-1"
                              />
                            </div>

                            <div className="flex items-center gap-1.5 shrink-0">
                              {/* Reuse / Duplicate Format Button */}
                              <button
                                type="button"
                                disabled={isSubmittingCheckIn || isUploadingPhoto}
                                onClick={() => handleDuplicateSubSession(sIdx)}
                                title="沿用此 Session 的內容格式，快速新增下一節"
                                className="flex items-center gap-1 px-2.5 py-1 bg-white dark:bg-dark-card hover:bg-indigo-50 dark:hover:bg-indigo-950/40 text-indigo-700 dark:text-indigo-300 border border-indigo-200 dark:border-indigo-800 rounded-lg text-[11px] font-bold transition-all cursor-pointer shadow-2xs"
                              >
                                <Copy className="w-3 h-3 text-indigo-600" />
                                <span>沿用此格式</span>
                              </button>

                              {/* Delete Session Button */}
                              <button
                                type="button"
                                disabled={isSubmittingCheckIn || isUploadingPhoto || checkInSubSessions.length <= 1}
                                onClick={() => handleDeleteSubSession(sIdx)}
                                title={checkInSubSessions.length <= 1 ? "至少需保留一個 Session" : "刪除此 Session"}
                                className="flex items-center gap-1 px-2.5 py-1 bg-white dark:bg-dark-card hover:bg-red-50 dark:hover:bg-red-950/40 text-red-600 dark:text-red-400 border border-gray-200 dark:border-dark-border hover:border-red-200 rounded-lg text-[11px] font-bold transition-all disabled:opacity-30 disabled:cursor-not-allowed cursor-pointer"
                              >
                                <Trash2 className="w-3 h-3 text-red-500" />
                                <span>刪除</span>
                              </button>
                            </div>
                          </div>

                          {/* Note Textarea for this Session */}
                          <div className="space-y-1">
                            <label className="text-[11px] font-bold text-gray-600 dark:text-gray-400 block">
                              進度與備註內容
                            </label>
                            <textarea
                              rows={3}
                              disabled={isSubmittingCheckIn || isUploadingPhoto}
                              value={sub.note}
                              onChange={(e) => handleSubSessionNoteChange(sIdx, e.target.value)}
                              placeholder={`請輸入 ${sub.title || `Session ${sIdx + 1}`} 的教學進度，例如：完成了 Level 2 結構組裝，說明了齒輪傳動原理...`}
                              className="w-full p-2.5 bg-white dark:bg-dark-card border border-gray-200 dark:border-dark-border rounded-xl text-xs font-medium focus:outline-none focus:border-indigo-500 transition-colors disabled:opacity-50"
                            />
                          </div>

                          {/* Photo Upload Section for this Session */}
                          <div className="space-y-2 pt-1">
                            <div className="flex items-center justify-between text-[11px] font-bold text-gray-600 dark:text-gray-400">
                              <span className="flex items-center gap-1.5">
                                <Camera className="w-3.5 h-3.5 text-amber-600" />
                                <span>此 Session 照片</span>
                              </span>
                              <span className="font-mono text-gray-400">已上傳 {sub.photos ? sub.photos.length : 0} 張</span>
                            </div>

                            <p id={`course-photo-sharing-${sIdx}`} className="text-[11px] leading-relaxed text-gray-600 dark:text-gray-300">
                              相片會上載至公開第三方 ImgBB，儲存後可在公開課堂連結顯示。選擇前請確認已有分享同意，並移除敏感個人資料。支援瀏覽器可處理的圖片，每張原檔最多 32 MiB。
                            </p>

                            {photoUpload?.subId === sub.id && (
                              <div role="status" aria-live="polite" className="rounded-xl border border-brand-blue/30 bg-brand-blue/10 p-3 space-y-2">
                                <div className="flex items-center justify-between gap-2 text-[11px] font-bold text-brand-blue dark:text-sky-200">
                                  <span className="flex items-center gap-1.5 min-w-0"><RefreshCw className="w-3.5 h-3.5 animate-spin shrink-0" />{photoUploadStatus}</span>
                                  <span className="font-mono shrink-0">{photoUploadPercent}%</span>
                                </div>
                                <div role="progressbar" aria-label="本批相片處理進度" aria-valuemin={0}
                                  aria-valuemax={photoUpload.total} aria-valuenow={photoUpload.processed}
                                  className="h-2 rounded-full bg-white/80 dark:bg-dark-bg overflow-hidden">
                                  <div className="h-full bg-brand-blue transition-all" style={{ width: `${photoUploadPercent}%` }} />
                                </div>
                                <ol className="flex flex-wrap gap-1.5 text-[10px] text-gray-600 dark:text-gray-300" aria-label="逐張相片上載狀態">
                                  {photoUpload.files.map((status, index) => (
                                    <li key={index} className="rounded-md bg-white/80 dark:bg-dark-bg px-2 py-1">
                                      第 {index + 1} 張 {status === 'waiting' ? '待處理' : status === 'uploading' ? '上載中' : status === 'uploaded' ? '已加入草稿' : '未完成'}
                                    </li>
                                  ))}
                                </ol>
                                <p className="text-[11px] text-gray-600 dark:text-gray-300">完成前請勿關閉或重新整理頁面。相片加入草稿後仍需儲存課堂紀錄。</p>
                              </div>
                            )}

                            {photoUploadNotice?.subId === sub.id && (
                              <div data-testid="course-photo-upload-notice" role={photoUploadNotice.unconfirmed.length ? 'alert' : 'status'}
                                className={`rounded-xl border p-3 space-y-1.5 text-[11px] leading-relaxed ${photoUploadNotice.unconfirmed.length
                                  ? 'border-amber-300 bg-amber-50 text-amber-900 dark:border-amber-800 dark:bg-amber-950/30 dark:text-amber-200'
                                  : 'border-teal-200 bg-teal-50 text-teal-900 dark:border-teal-800 dark:bg-teal-950/30 dark:text-teal-200'}`}>
                                <p className="font-bold">本批已加入草稿 {photoUploadNotice.uploaded} / {photoUploadNotice.total} 張相片，尚未儲存課堂紀錄。</p>
                                {photoUploadNotice.unconfirmed.length > 0 && <>
                                  <ul className="space-y-1">
                                    {photoUploadNotice.unconfirmed.map(({ index, reason }) => <li key={index}>第 {index} 張 {reason}</li>)}
                                  </ul>
                                  <p>成功相片已保留。請先核對未完成項目，再決定是否重新選取，系統不會自動重傳。</p>
                                </>}
                              </div>
                            )}

                            <div className="grid grid-cols-3 sm:grid-cols-5 gap-2">
                              {sub.photos && sub.photos.map((photo, pIdx) => (
                                <div key={pIdx} className="relative group aspect-square rounded-xl overflow-hidden border border-gray-200 dark:border-dark-border bg-gray-100">
                                  <img 
                                    src={photo} 
                                    alt={`Session photo ${pIdx + 1}`} 
                                    className="w-full h-full object-cover cursor-pointer"
                                    onClick={() => setPreviewPhotoUrl(photo)}
                                  />
                                  {!isSubmittingCheckIn && (
                                    <button
                                      type="button"
                                      disabled={isUploadingPhoto}
                                      aria-label={`刪除 Session ${sIdx + 1} 第 ${pIdx + 1} 張相片`}
                                      onClick={() => handleRemoveSubSessionPhoto(sIdx, pIdx)}
                                      className="absolute top-1 right-1 bg-red-600 text-white rounded-full p-1 opacity-90 hover:opacity-100 shadow-xs transition-opacity disabled:opacity-30 disabled:cursor-not-allowed"
                                      title="刪除此照片"
                                    >
                                      <X className="w-3 h-3" />
                                    </button>
                                  )}
                                </div>
                              ))}

                              {!isSubmittingCheckIn && (
                                photoUpload?.subId === sub.id ? (
                                  <div className="aspect-square border-2 border-dashed border-emerald-400 bg-emerald-50/50 dark:bg-emerald-950/20 rounded-xl flex flex-col items-center justify-center p-2 text-center animate-pulse">
                                    <RefreshCw className="w-5 h-5 text-emerald-600 animate-spin mb-1" />
                                    <span className="text-[9px] font-bold text-emerald-700 dark:text-emerald-400 leading-tight">
                                      {photoUploadStatus || '相片上載中…'}
                                    </span>
                                  </div>
                                ) : (
                                  <label aria-disabled={isUploadingPhoto} className={`aspect-square border-2 border-dashed border-gray-200 dark:border-dark-border rounded-xl flex flex-col items-center justify-center transition-colors p-2 text-center bg-white dark:bg-dark-card focus-within:ring-2 focus-within:ring-brand-blue ${isUploadingPhoto ? 'opacity-50 cursor-not-allowed' : 'cursor-pointer text-gray-600 dark:text-gray-300 hover:text-brand-blue hover:border-brand-blue'}`}>
                                    <Upload className="w-4 h-4 mb-1" />
                                    <span className="text-[10px] font-bold">{isUploadingPhoto ? '其他課節上載中' : '選擇相片'}</span>
                                    <input
                                      type="file"
                                      accept="image/*"
                                      multiple
                                      disabled={isUploadingPhoto}
                                      aria-label={`上載 Session ${sIdx + 1} 相片`}
                                      aria-describedby={`course-photo-sharing-${sIdx}`}
                                      onChange={(e) => handleSubSessionPhotoUpload(sub.id, e)}
                                      className="sr-only"
                                    />
                                  </label>
                                )
                              )}
                            </div>
                          </div>
                        </div>
                      ))}
                    </div>

                    {/* Bottom Add Session Button */}
                    <button
                      type="button"
                      disabled={isSubmittingCheckIn || isUploadingPhoto}
                      onClick={handleAddSubSession}
                      className="w-full py-2.5 border-2 border-dashed border-indigo-200 dark:border-indigo-800 hover:border-indigo-400 bg-indigo-50/30 dark:bg-indigo-950/20 hover:bg-indigo-50 dark:hover:bg-indigo-950/40 text-indigo-700 dark:text-indigo-300 rounded-2xl text-xs font-black transition-all flex items-center justify-center gap-2 cursor-pointer"
                    >
                      <Plus className="w-4 h-4" />
                      <span>新增下一個 Session (現有 {checkInSubSessions.length} 個)</span>
                    </button>
                  </div>
                </div>
              )}

              {checkInActiveTab === 'history' && (
                <div className="space-y-3">
                  <div className="text-[11px] text-gray-500 font-medium">
                    以下顯示《{checkInSession.course_name}》過往各堂的教學進度記錄與照片：
                  </div>

                  {(() => {
                    const pastSessions = sessions
                      .filter(s => s.course_id === checkInSession.course_id)
                      .sort((a, b) => (a.session_date > b.session_date ? -1 : 1));

                    if (pastSessions.length === 0) {
                      return <div className="text-center text-gray-400 py-6">尚無過往課堂紀錄</div>;
                    }

                    return pastSessions.map(ps => (
                      <div 
                        key={ps.id} 
                        className={`p-3.5 rounded-xl border space-y-2 ${
                          ps.id === checkInSession.id 
                            ? 'bg-green-50/50 dark:bg-green-950/20 border-green-300 dark:border-green-800' 
                            : 'bg-gray-50/80 dark:bg-dark-bg/80 border-gray-150 dark:border-dark-border'
                        }`}
                      >
                        <div className="flex items-center justify-between">
                          <div className="flex items-center gap-2">
                            <span className="font-black text-gray-900 dark:text-white text-xs">{ps.session_date} ({ps.start_time}-{ps.end_time})</span>
                            {ps.id === checkInSession.id && (
                              <span className="bg-green-600 text-white text-[9px] font-black px-1.5 py-0.5 rounded">本堂</span>
                            )}
                          </div>
                          {ps.is_checked_in ? (
                            <span className="text-green-600 text-[10px] font-bold flex items-center gap-0.5">
                              <CheckCircle2 className="w-3 h-3" /> 已簽到 ({ps.check_in_tutor_name || '導師'})
                            </span>
                          ) : (
                            <span className="text-amber-500 text-[10px] font-bold">⚠️ 未簽到</span>
                          )}
                        </div>

                        <SubSessionsDisplay 
                          progressNote={ps.progress_note} 
                          progressPhotos={ps.progress_photos} 
                          onPreviewPhoto={setPreviewPhotoUrl} 
                        />
                      </div>
                    ));
                  })()}
                </div>
              )}

            </div>

            {/* Footer Buttons */}
            <div className="pt-4 border-t border-gray-100 dark:border-dark-border shrink-0 flex items-center justify-end gap-2 mt-auto">
              <button
                type="button"
                disabled={isSubmittingCheckIn || isUploadingPhoto}
                onClick={closeCheckIn}
                className="px-4 py-2 rounded-xl border border-gray-200 dark:border-dark-border text-gray-500 hover:bg-gray-50 text-xs font-black disabled:opacity-30"
              >
                關閉
              </button>
              {checkInActiveTab === 'submit' && (
                <button
                  type="button"
                  disabled={isSubmittingCheckIn || isUploadingPhoto}
                  onClick={handleSaveCheckIn}
                  className="px-6 py-2.5 rounded-xl bg-green-600 hover:bg-green-700 disabled:bg-gray-400 text-white text-xs font-black tracking-wider shadow-sm flex items-center gap-1.5 transition-all cursor-pointer disabled:cursor-not-allowed"
                >
                  {isSubmittingCheckIn ? (
                    <>
                      <RefreshCw className="w-4 h-4 animate-spin" />
                      <span>提交等候中... ({submitProgress}%)</span>
                    </>
                  ) : (
                    <>
                      <CheckCircle2 className="w-4 h-4" />
                      <span>{isUploadingPhoto ? '等待相片上載完成…' : '作實簽到並儲存紀錄'}</span>
                    </>
                  )}
                </button>
              )}
            </div>

          </div>
        </div>
      )}

      {/* COURSE PROGRESS & PHOTOS VIEWER MODAL (到校課程教學進度與相片紀錄) */}
      {isProgressReportModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-2 sm:p-4 bg-black/60 backdrop-blur-sm animate-in fade-in">
          <div className="bg-white dark:bg-dark-card border border-gray-100 dark:border-dark-border rounded-2xl shadow-2xl max-w-5xl w-full max-h-[92vh] sm:max-h-[88vh] flex flex-col overflow-hidden my-auto">
            
            {/* Header */}
            <div className="p-4 sm:p-5 border-b border-gray-100 dark:border-dark-border shrink-0 flex flex-wrap items-center justify-between gap-3 bg-indigo-50/50 dark:bg-dark-bg/50">
              <div className="flex items-center gap-3">
                <div className="p-2.5 bg-indigo-600/10 text-indigo-600 dark:text-indigo-400 rounded-xl">
                  <BookOpen className="w-6 h-6" />
                </div>
                <div>
                  <h2 className="text-lg font-black text-gray-900 dark:text-white flex items-center gap-2">
                    <span>到校課程教學進度與相片紀錄</span>
                    <span className="bg-indigo-600/10 text-indigo-600 dark:text-indigo-400 text-[10px] font-extrabold px-2 py-0.5 rounded-full">Master 專用</span>
                  </h2>
                  <p className="text-xs text-gray-500 dark:text-gray-400 font-medium">
                    選取到校課程與指定日期範圍，檢視各堂課教學進度筆記、課堂活動相片與任教導師
                  </p>
                </div>
              </div>

              <button
                onClick={() => setIsProgressReportModalOpen(false)}
                className="p-2 text-gray-400 hover:text-gray-600 dark:hover:text-gray-200 rounded-xl hover:bg-gray-100 dark:hover:bg-dark-bg transition-colors"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Filter Bar */}
            <div className="p-4 bg-gray-50/80 dark:bg-dark-bg/40 border-b border-gray-100 dark:border-dark-border space-y-3 shrink-0">
              <div className="grid grid-cols-1 md:grid-cols-12 gap-3 items-center">
                
                {/* Course Selection */}
                <div className="md:col-span-5 space-y-1">
                  <label className="text-[11px] font-bold text-gray-500 dark:text-gray-400 flex items-center gap-1">
                    <BookOpen className="w-3.5 h-3.5 text-indigo-600" />
                    <span>選擇到校課程</span>
                  </label>
                  <select
                    value={progressCourseId}
                    onChange={(e) => setProgressCourseId(e.target.value)}
                    className="w-full bg-white dark:bg-dark-card border border-gray-200 dark:border-dark-border rounded-xl px-3 py-2 text-xs font-bold text-gray-900 dark:text-white focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                  >
                    {courses.length === 0 ? (
                      <option value="">(暫無到校課程)</option>
                    ) : (
                      courses.map(c => {
                        const sessionCount = sessions.filter(s => s.course_id === c.id).length;
                        const dateRange = getCourseDateRangeStr(c);
                        return (
                          <option key={c.id} value={c.id}>
                            {c.course_name} (共 {sessionCount} 堂){dateRange ? ` [${dateRange}]` : ''}
                          </option>
                        );
                      })
                    )}
                  </select>
                </div>

                {/* Date Range Selection */}
                <div className="md:col-span-7 grid grid-cols-2 sm:grid-cols-3 gap-2 items-center">
                  <div className="space-y-1">
                    <label className="text-[11px] font-bold text-gray-500 dark:text-gray-400">由 (開始日期)</label>
                    <input
                      type="date"
                      value={progressStartDate}
                      onChange={(e) => setProgressStartDate(e.target.value)}
                      className="w-full bg-white dark:bg-dark-card border border-gray-200 dark:border-dark-border rounded-xl px-2.5 py-1.5 text-xs font-bold text-gray-900 dark:text-white focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="text-[11px] font-bold text-gray-500 dark:text-gray-400">至 (結束日期)</label>
                    <input
                      type="date"
                      value={progressEndDate}
                      onChange={(e) => setProgressEndDate(e.target.value)}
                      className="w-full bg-white dark:bg-dark-card border border-gray-200 dark:border-dark-border rounded-xl px-2.5 py-1.5 text-xs font-bold text-gray-900 dark:text-white focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                    />
                  </div>
                  
                  {/* Quick Date Range Preset Buttons */}
                  <div className="col-span-2 sm:col-span-1 space-y-1">
                    <label className="text-[11px] font-bold text-gray-500 dark:text-gray-400">快捷範圍</label>
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => {
                          const now = new Date();
                          const f = new Date(now.getFullYear(), now.getMonth(), 1).toISOString().split('T')[0];
                          const l = new Date(now.getFullYear(), now.getMonth() + 1, 0).toISOString().split('T')[0];
                          setProgressStartDate(f);
                          setProgressEndDate(l);
                        }}
                        className="flex-1 py-1 px-1.5 bg-white dark:bg-dark-card border border-gray-200 dark:border-dark-border text-gray-700 dark:text-gray-300 hover:bg-indigo-50 hover:text-indigo-600 rounded-lg text-[10px] font-bold text-center"
                      >
                        本月
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          const now = new Date();
                          const f = new Date(now.getTime() - 30 * 86400000).toISOString().split('T')[0];
                          const l = now.toISOString().split('T')[0];
                          setProgressStartDate(f);
                          setProgressEndDate(l);
                        }}
                        className="flex-1 py-1 px-1.5 bg-white dark:bg-dark-card border border-gray-200 dark:border-dark-border text-gray-700 dark:text-gray-300 hover:bg-indigo-50 hover:text-indigo-600 rounded-lg text-[10px] font-bold text-center"
                      >
                        近30天
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setProgressStartDate('2020-01-01');
                          setProgressEndDate('2030-12-31');
                        }}
                        className="flex-1 py-1 px-1.5 bg-white dark:bg-dark-card border border-gray-200 dark:border-dark-border text-gray-700 dark:text-gray-300 hover:bg-indigo-50 hover:text-indigo-600 rounded-lg text-[10px] font-bold text-center"
                      >
                        全部
                      </button>
                    </div>
                  </div>
                </div>

              </div>

              {/* Sub-Filters: Mode switch & search */}
              <div className="flex flex-wrap items-center justify-between gap-2 pt-1 border-t border-gray-200/60 dark:border-dark-border">
                
                {/* Search Text */}
                <div className="flex items-center gap-2 flex-1 min-w-[200px]">
                  <input
                    type="text"
                    value={progressSearchText}
                    onChange={(e) => setProgressSearchText(e.target.value)}
                    placeholder="搜尋關鍵字 (導師姓名 / 進度筆記 / 日期)..."
                    className="w-full bg-white dark:bg-dark-card border border-gray-200 dark:border-dark-border rounded-xl px-3 py-1.5 text-xs font-bold text-gray-800 dark:text-gray-200 outline-none focus:border-indigo-500"
                  />
                  <label className="flex items-center gap-1.5 text-xs font-bold text-gray-600 dark:text-gray-300 whitespace-nowrap cursor-pointer">
                    <input
                      type="checkbox"
                      checked={progressFilterOnlyWithContent}
                      onChange={(e) => setProgressFilterOnlyWithContent(e.target.checked)}
                      className="rounded border-gray-300 text-indigo-600 focus:ring-indigo-500"
                    />
                    <span>僅顯示有紀錄/照片的課堂</span>
                  </label>
                </div>

                {/* View Mode Toggle */}
                <div className="flex items-center gap-1 bg-white dark:bg-dark-card p-1 rounded-xl border border-gray-200 dark:border-dark-border">
                  <button
                    onClick={() => setProgressViewMode('timeline')}
                    className={`flex items-center gap-1.5 px-3 py-1 rounded-lg text-xs font-black transition-all ${
                      progressViewMode === 'timeline'
                        ? 'bg-indigo-600 text-white shadow-xs'
                        : 'text-gray-500 hover:text-gray-800 dark:hover:text-gray-200'
                    }`}
                  >
                    <FileText className="w-3.5 h-3.5" />
                    <span>課堂時序明細</span>
                  </button>
                  <button
                    onClick={() => setProgressViewMode('gallery')}
                    className={`flex items-center gap-1.5 px-3 py-1 rounded-lg text-xs font-black transition-all ${
                      progressViewMode === 'gallery'
                        ? 'bg-indigo-600 text-white shadow-xs'
                        : 'text-gray-500 hover:text-gray-800 dark:hover:text-gray-200'
                    }`}
                  >
                    <Camera className="w-3.5 h-3.5" />
                    <span>相片畫廊 ({progressGalleryPhotos.length})</span>
                  </button>
                </div>

              </div>

            </div>

            {/* Stats Summary Header */}
            <div className="bg-indigo-50/30 dark:bg-indigo-950/20 px-5 py-2.5 border-b border-indigo-100 dark:border-indigo-900/30 shrink-0 flex flex-wrap items-center justify-between gap-2 text-xs">
              <div className="flex flex-wrap items-center gap-2 text-gray-700 dark:text-gray-300 font-bold">
                <span>課程：<b className="text-indigo-600 dark:text-indigo-400 font-black">{selectedProgressCourse?.course_name || '未選擇課程'}</b></span>
                <span className="text-gray-300">|</span>
                <span>範圍：<b className="font-mono">{progressStartDate || '始'} 至 {progressEndDate || '終'}</b></span>
                {selectedProgressCourse && (
                  <button
                    type="button"
                    onClick={() => handleCopyPublicCourseLink(selectedProgressCourse.id, selectedProgressCourse.course_name, progressStartDate, progressEndDate)}
                    className="flex items-center gap-1.5 px-3 py-1 bg-amber-600 hover:bg-amber-700 text-white rounded-lg text-xs font-black transition-all shadow-2xs ml-1"
                  >
                    <Share2 className="w-3.5 h-3.5" />
                    <span>複製學校負責人免登入監察連結</span>
                  </button>
                )}
              </div>
              <div className="flex items-center gap-3 text-gray-600 dark:text-gray-400 font-extrabold text-[11px]">
                <span className="bg-white dark:bg-dark-card px-2.5 py-1 rounded-lg border border-indigo-100 dark:border-dark-border">
                  總課堂: <b className="text-indigo-600 dark:text-indigo-400">{progressStats.totalSessions}</b> 堂
                </span>
                <span className="bg-white dark:bg-dark-card px-2.5 py-1 rounded-lg border border-indigo-100 dark:border-dark-border">
                  已簽到: <b className="text-green-600">{progressStats.checkedInCount}</b> 堂
                </span>
                <span className="bg-white dark:bg-dark-card px-2.5 py-1 rounded-lg border border-indigo-100 dark:border-dark-border">
                  已寫進度: <b className="text-blue-600">{progressStats.withNoteCount}</b> 堂
                </span>
                <span className="bg-white dark:bg-dark-card px-2.5 py-1 rounded-lg border border-indigo-100 dark:border-dark-border">
                  課堂相片: <b className="text-amber-600">{progressStats.totalPhotos}</b> 張
                </span>
              </div>
            </div>

            {/* Main Scrollable Content */}
            <div className="p-4 sm:p-6 overflow-y-auto flex-1 space-y-4 touch-pan-y">
              
              {!progressCourseId ? (
                <div className="text-center py-16 text-gray-400 font-bold space-y-2">
                  <BookOpen className="w-12 h-12 mx-auto text-gray-300 dark:text-gray-600" />
                  <p>請先從上方下拉選單選擇欲檢視進度與照片的到校課程。</p>
                </div>
              ) : filteredProgressSessions.length === 0 ? (
                <div className="text-center py-16 text-gray-400 font-bold space-y-2 bg-gray-50/50 dark:bg-dark-bg/20 rounded-2xl border border-dashed border-gray-200 dark:border-dark-border">
                  <AlertCircle className="w-10 h-10 mx-auto text-amber-500/60" />
                  <p className="text-sm font-black text-gray-700 dark:text-gray-300">於設定的日期範圍及搜尋條件下，未找到任何課堂紀錄</p>
                  <p className="text-xs text-gray-400">請嘗試擴大日期範圍或關閉「僅顯示有紀錄」的篩選。</p>
                </div>
              ) : progressViewMode === 'timeline' ? (
                
                /* TIMELINE VIEW */
                <div className="space-y-4">
                  {filteredProgressSessions.map((session, sIdx) => {
                    const mainTutor = users.find(u => u.id === session.main_tutor_id);
                    const mainTutorName = mainTutor?.fullName || (session.main_tutor_id ? `@${session.main_tutor_id}` : '未指派');
                    const asstTutors = getAssistantTutors(session);
                    const photos = session.progress_photos || [];

                    return (
                      <div 
                        key={session.id}
                        className="bg-white dark:bg-dark-card border border-gray-150 dark:border-dark-border rounded-2xl p-4 sm:p-5 shadow-xs hover:border-indigo-200 transition-all space-y-3"
                      >
                        {/* Top Session Badge */}
                        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-gray-100 dark:border-dark-border pb-3">
                          <div className="flex items-center gap-2.5">
                            <span className="bg-indigo-600 text-white font-black text-xs px-2.5 py-1 rounded-lg shadow-xs">
                              第 {sIdx + 1} 堂
                            </span>
                            <div className="font-black text-gray-900 dark:text-white text-sm">
                              📅 {session.session_date}
                            </div>
                            <div className="text-xs font-mono font-bold text-gray-500 dark:text-gray-400 bg-gray-100 dark:bg-dark-bg px-2 py-0.5 rounded-md">
                              ⏰ {session.start_time} - {session.end_time} ({session.base_duration}h)
                            </div>
                          </div>

                          {/* Check-In Status */}
                          <div>
                            {session.is_checked_in ? (
                              <span className="inline-flex items-center gap-1.5 bg-green-500/10 text-green-700 dark:text-green-400 text-xs font-black px-3 py-1 rounded-full border border-green-500/20">
                                <CheckCircle2 className="w-3.5 h-3.5" />
                                <span>已簽到 ({session.check_in_tutor_name || '導師'})</span>
                                {session.check_in_time && (
                                  <span className="text-[10px] font-normal text-green-600/80">({session.check_in_time})</span>
                                )}
                              </span>
                            ) : (
                              <span className="inline-flex items-center gap-1 bg-amber-500/10 text-amber-600 dark:text-amber-400 text-xs font-bold px-3 py-1 rounded-full border border-amber-500/20">
                                <AlertTriangle className="w-3.5 h-3.5" />
                                <span>⚠️ 未簽到</span>
                              </span>
                            )}
                          </div>
                        </div>

                        {/* Tutors Info Row */}
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 bg-gray-50/70 dark:bg-dark-bg/40 p-3 rounded-xl border border-gray-100 dark:border-dark-border text-xs">
                          <div>
                            <div className="text-[10px] text-gray-400 font-extrabold uppercase tracking-wider mb-0.5">
                              👨‍🏫 主教導師 (Main Tutor)
                            </div>
                            <div className="flex items-center gap-2 flex-wrap font-black text-gray-900 dark:text-white text-xs">
                              <span>{mainTutorName}</span>
                              {mainTutor && (mainTutor.role as any) !== UserRole.MASTER && (mainTutor.role as any) !== UserRole.ADMIN && (mainTutor.role as any) !== 'master' && (mainTutor.role as any) !== 'admin' && (
                                <button
                                  type="button"
                                  onClick={() => setScrcPreviewUser(mainTutor)}
                                  className={`inline-flex items-center gap-1 text-[10px] font-extrabold px-2 py-0.5 rounded-md border transition-colors ${
                                    mainTutor.scrcUrl
                                      ? 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-400 dark:border-emerald-800 hover:bg-emerald-100'
                                      : 'bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-950/40 dark:text-amber-400 dark:border-amber-800 hover:bg-amber-100'
                                  }`}
                                  title="點擊檢視導師 SCRC 查核證明"
                                >
                                  <ShieldCheck className="w-3 h-3 text-emerald-600 dark:text-emerald-400" />
                                  <span>{mainTutor.scrcUrl ? 'SCRC 已提供' : 'SCRC 未提供'}</span>
                                </button>
                              )}
                            </div>
                          </div>

                          <div>
                            <div className="text-[10px] text-gray-400 font-extrabold uppercase tracking-wider mb-0.5">
                              🤝 助教人員 (Assistant Tutors)
                            </div>
                            <div className="font-bold text-gray-800 dark:text-gray-200 text-xs">
                              {asstTutors.length === 0 ? (
                                <span className="text-gray-400 font-medium italic">此課堂設定為無需助教</span>
                              ) : (
                                asstTutors.map((asst, aIdx) => {
                                  const asstUser = users.find(u => u.id === asst.tutor_id);
                                  const name = asstUser?.fullName || asst.tutor_id || '未指派';
                                  return (
                                    <span key={aIdx} className="inline-flex items-center gap-1.5 mr-2 mb-1 bg-white dark:bg-dark-card px-2 py-1 rounded-lg border border-gray-200 dark:border-dark-border text-[11px]">
                                      <span>#{aIdx + 1}: <b>{name}</b></span>
                                      {asstUser && (asstUser.role as any) !== UserRole.MASTER && (asstUser.role as any) !== UserRole.ADMIN && (asstUser.role as any) !== 'master' && (asstUser.role as any) !== 'admin' && (
                                        <button
                                          type="button"
                                          onClick={() => setScrcPreviewUser(asstUser)}
                                          className={`inline-flex items-center gap-0.5 text-[9px] font-extrabold px-1.5 py-0.5 rounded border transition-colors ${
                                            asstUser.scrcUrl
                                              ? 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-400'
                                              : 'bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-950/40 dark:text-amber-400'
                                          }`}
                                          title="點擊檢視 SCRC 查核證明"
                                        >
                                          <ShieldCheck className="w-2.5 h-2.5 text-emerald-600" />
                                          <span>{asstUser.scrcUrl ? 'SCRC 已提供' : 'SCRC 未提供'}</span>
                                        </button>
                                      )}
                                    </span>
                                  );
                                })
                              )}
                            </div>
                          </div>
                        </div>

                        {/* Progress Note & Photos Box */}
                        <div className="space-y-1">
                          <div className="text-[11px] font-black text-gray-700 dark:text-gray-300 flex items-center gap-1.5 mb-1">
                            <FileText className="w-3.5 h-3.5 text-indigo-600" />
                            <span>課堂教學進度與照片紀錄：</span>
                          </div>
                          <SubSessionsDisplay 
                            progressNote={session.progress_note} 
                            progressPhotos={session.progress_photos} 
                            onPreviewPhoto={setPreviewPhotoUrl} 
                          />
                        </div>

                      </div>
                    );
                  })}
                </div>

              ) : (

                /* GALLERY VIEW */
                <div className="space-y-4">
                  {progressGalleryPhotos.length === 0 ? (
                    <div className="text-center py-16 text-gray-400 font-bold bg-gray-50/50 rounded-2xl border border-dashed border-gray-200">
                      <Camera className="w-10 h-10 mx-auto text-gray-300 mb-2" />
                      <p>於所選的日期範圍與條件下，此課程暫無上載任何課堂照片。</p>
                    </div>
                  ) : (
                    <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-3">
                      {progressGalleryPhotos.map((item, idx) => (
                        <div
                          key={idx}
                          onClick={() => setPreviewPhotoUrl(item.photoUrl)}
                          className="group bg-white dark:bg-dark-card border border-gray-150 dark:border-dark-border rounded-xl overflow-hidden shadow-xs hover:shadow-md hover:border-indigo-500 transition-all cursor-pointer flex flex-col"
                        >
                          <div className="relative aspect-4/3 overflow-hidden bg-gray-100 dark:bg-dark-bg">
                            <img
                              src={item.photoUrl}
                              alt="Class Photo"
                              className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-300"
                            />
                            <div className="absolute top-2 left-2 bg-black/60 backdrop-blur-xs text-white text-[9px] font-black px-2 py-0.5 rounded-md">
                              {item.sessionDate}
                            </div>
                            <div className="absolute inset-0 bg-black/30 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center text-white">
                              <Eye className="w-6 h-6 drop-shadow-md" />
                            </div>
                          </div>
                          <div className="p-2.5 text-[10px] space-y-1 bg-white dark:bg-dark-card flex-1 flex flex-col justify-between">
                            <div className="font-bold text-gray-800 dark:text-gray-200 line-clamp-1">
                              👨‍🏫 {item.mainTutorName}
                            </div>
                            {item.note && (
                              <p className="text-gray-500 dark:text-gray-400 line-clamp-2 italic">
                                "{item.note}"
                              </p>
                            )}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

              )}

            </div>

            {/* Footer */}
            <div className="p-4 border-t border-gray-100 dark:border-dark-border shrink-0 bg-gray-50/80 dark:bg-dark-bg/80 flex items-center justify-between">
              <div className="text-xs text-gray-500 dark:text-gray-400 font-bold">
                可點擊任何相片縮圖以開啟全螢幕原圖預覽。
              </div>
              <button
                type="button"
                onClick={() => setIsProgressReportModalOpen(false)}
                className="px-5 py-2 bg-white dark:bg-dark-card border border-gray-200 dark:border-dark-border text-gray-700 dark:text-gray-300 hover:bg-gray-100 rounded-xl text-xs font-black shadow-xs"
              >
                關閉視窗
              </button>
            </div>

          </div>
        </div>
      )}

      {/* PHOTO PREVIEW LIGHTBOX */}
      {previewPhotoUrl && (
        <div 
          className="fixed inset-0 bg-black/80 backdrop-blur-md z-[60] flex items-center justify-center p-4 animate-in fade-in"
          onClick={() => setPreviewPhotoUrl(null)}
        >
          <div className="relative max-w-4xl max-h-[90vh]" onClick={(e) => e.stopPropagation()}>
            <img 
              src={previewPhotoUrl} 
              alt="Preview" 
              className="max-w-full max-h-[85vh] object-contain rounded-2xl shadow-2xl border border-white/20"
            />
            <button
              onClick={() => setPreviewPhotoUrl(null)}
              className="absolute -top-4 -right-4 bg-white text-gray-900 rounded-full p-2 shadow-lg hover:bg-gray-100 transition-colors"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>
      )}

      {/* MASTER SHARE LINK MODAL */}
      {isShareLinkModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm animate-in fade-in">
          <div className="bg-white dark:bg-dark-card border border-gray-100 dark:border-dark-border rounded-3xl shadow-2xl max-w-lg w-full p-6 space-y-5">
            <div className="flex items-center justify-between border-b border-gray-100 dark:border-dark-border pb-4">
              <div className="flex items-center gap-2.5">
                <div className="p-2.5 bg-amber-500/10 text-amber-600 dark:text-amber-400 rounded-2xl">
                  <Share2 className="w-6 h-6" />
                </div>
                <div>
                  <h3 className="text-base font-black text-gray-900 dark:text-white">
                    學校負責人免登入監察連結
                  </h3>
                  <p className="text-xs text-gray-400 font-medium">
                    生成專屬連結發送給校方負責人，無須登入即可監察進度與相片
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setIsShareLinkModalOpen(false)}
                className="p-1.5 text-gray-400 hover:text-gray-600 dark:hover:text-gray-200 rounded-xl"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="space-y-4">
              <div className="space-y-1.5">
                <label className="text-xs font-bold text-gray-600 dark:text-gray-300">
                  選擇到校課程
                </label>
                <select
                  value={shareCourseId}
                  onChange={(e) => setShareCourseId(e.target.value)}
                  className="w-full bg-gray-50 dark:bg-dark-bg border border-gray-200 dark:border-dark-border rounded-2xl px-3.5 py-2.5 text-xs font-bold text-gray-900 dark:text-white focus:ring-2 focus:ring-amber-500"
                >
                  {courses.length === 0 ? (
                    <option value="">(目前無任何到校課程)</option>
                  ) : (
                    courses.map(c => {
                      const dateRange = getCourseDateRangeStr(c);
                      return (
                        <option key={c.id} value={c.id}>
                          {c.course_name} {c.target_school ? `(${c.target_school})` : ''}{dateRange ? ` [${dateRange}]` : ''}
                        </option>
                      );
                    })
                  )}
                </select>
              </div>

              {/* Date Range Selection to Exclude/Filter Sessions */}
              <div className="space-y-2 p-3.5 bg-gray-50 dark:bg-dark-bg/60 border border-gray-200 dark:border-dark-border rounded-2xl">
                <div className="flex items-center justify-between">
                  <label className="text-xs font-black text-gray-800 dark:text-gray-200 flex items-center gap-1.5">
                    <CalendarIcon className="w-4 h-4 text-amber-600" />
                    <span>日期範圍過濾 (可選 - 排除範圍外課堂)</span>
                  </label>
                  {(shareStartDate || shareEndDate) && (
                    <button
                      type="button"
                      onClick={() => { setShareStartDate(''); setShareEndDate(''); }}
                      className="text-[11px] font-bold text-amber-600 hover:underline"
                    >
                      清除日期 (顯示全期)
                    </button>
                  )}
                </div>
                <p className="text-[11px] text-gray-500 dark:text-gray-400 font-medium">
                  設定日期後，產生的監察連結會<b>自動先排除範圍外的課堂</b>，校方只會看到指定日期內的進度與相片。
                </p>
                <div className="grid grid-cols-2 gap-2 pt-1">
                  <div>
                    <label className="text-[10px] font-bold text-gray-500 block mb-1">開始日期</label>
                    <input
                      type="date"
                      value={shareStartDate}
                      onChange={(e) => setShareStartDate(e.target.value)}
                      className="w-full bg-white dark:bg-dark-card border border-gray-200 dark:border-dark-border rounded-xl px-2.5 py-1.5 text-xs font-bold text-gray-800 dark:text-gray-200"
                    />
                  </div>
                  <div>
                    <label className="text-[10px] font-bold text-gray-500 block mb-1">結束日期</label>
                    <input
                      type="date"
                      value={shareEndDate}
                      onChange={(e) => setShareEndDate(e.target.value)}
                      className="w-full bg-white dark:bg-dark-card border border-gray-200 dark:border-dark-border rounded-xl px-2.5 py-1.5 text-xs font-bold text-gray-800 dark:text-gray-200"
                    />
                  </div>
                </div>
              </div>

              {shareCourseId && (
                <div className="p-4 bg-amber-500/5 border border-amber-500/20 rounded-2xl space-y-3">
                  <div className="text-xs text-gray-700 dark:text-gray-300 font-medium leading-relaxed">
                    校方負責人開啟此連結後，可即時檢視該課程{shareStartDate || shareEndDate ? ` (${shareStartDate || '始'} 至 ${shareEndDate || '終'})` : '所有'} 課堂的<b>導師簽到狀態、教學進度筆記與課堂現場相片</b>。
                  </div>

                  {(() => {
                    const params = new URLSearchParams();
                    params.set('public_course', shareCourseId);
                    if (shareStartDate) params.set('start_date', shareStartDate);
                    if (shareEndDate) params.set('end_date', shareEndDate);
                    const constructedUrl = `${window.location.origin}${window.location.pathname}?${params.toString()}`;

                    return (
                      <>
                        <div className="bg-white dark:bg-dark-card border border-gray-200 dark:border-dark-border rounded-xl p-2.5 flex items-center justify-between gap-2 font-mono text-[11px] text-gray-600 dark:text-gray-300 break-all select-all">
                          <span>{constructedUrl}</span>
                        </div>

                        <div className="flex items-center gap-2 pt-1">
                          <button
                            type="button"
                            onClick={() => handleCopyPublicCourseLink(shareCourseId, undefined, shareStartDate, shareEndDate)}
                            className="flex-1 flex items-center justify-center gap-2 py-2.5 bg-amber-600 hover:bg-amber-700 text-white rounded-xl text-xs font-black shadow-md transition-all"
                          >
                            <Copy className="w-4 h-4" />
                            <span>複製專用連結至剪貼簿</span>
                          </button>
                          <a
                            href={constructedUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="flex items-center justify-center gap-1.5 px-3.5 py-2.5 bg-gray-100 dark:bg-dark-bg text-gray-700 dark:text-gray-300 hover:bg-gray-200 rounded-xl text-xs font-black transition-all"
                          >
                            <ExternalLink className="w-4 h-4" />
                            <span>預覽開啟</span>
                          </a>
                        </div>
                      </>
                    );
                  })()}
                </div>
              )}
            </div>

            <div className="pt-2 flex justify-end">
              <button
                type="button"
                onClick={() => setIsShareLinkModalOpen(false)}
                className="px-5 py-2 bg-gray-100 dark:bg-dark-bg text-gray-700 dark:text-gray-300 font-bold rounded-xl text-xs"
              >
                完成 / 關閉
              </button>
            </div>
          </div>
        </div>
      )}

      {/* SCRC Preview Modal */}
      {scrcPreviewUser && (
        <div className="fixed inset-0 z-[160] flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm animate-in fade-in duration-200">
          <div className="bg-white dark:bg-dark-card rounded-3xl max-w-lg w-full p-6 shadow-2xl border dark:border-dark-border space-y-5 relative">
            <button 
              type="button"
              onClick={() => setScrcPreviewUser(null)}
              className="absolute top-4 right-4 p-2 text-gray-400 hover:text-gray-600 dark:hover:text-gray-200 rounded-full hover:bg-gray-100 dark:hover:bg-dark-bg transition-all"
            >
              <X className="w-5 h-5" />
            </button>

            <div className="flex items-center gap-3 border-b dark:border-dark-border pb-4">
              <div className="p-3 bg-emerald-50 dark:bg-emerald-950/50 text-emerald-600 rounded-2xl border border-emerald-100 dark:border-emerald-800">
                <ShieldCheck className="w-6 h-6" />
              </div>
              <div>
                <h3 className="font-black text-lg text-gray-900 dark:text-gray-100">導師 SCRC 性罪行紀錄證明</h3>
                <p className="text-xs text-gray-500 font-bold mt-0.5">
                  {scrcPreviewUser.fullName || scrcPreviewUser.username} {scrcPreviewUser.tutorId ? `(導師編號: ${scrcPreviewUser.tutorId})` : ''}
                </p>
              </div>
            </div>

            <div className="space-y-4">
              {scrcPreviewUser.scrcUrl ? (
                <div className="space-y-3">
                  <div className="relative rounded-2xl overflow-hidden border-2 border-emerald-200 dark:border-emerald-900 bg-gray-900/5">
                    <img 
                      src={scrcPreviewUser.scrcUrl} 
                      alt="SCRC Document" 
                      className="w-full max-h-80 object-contain mx-auto bg-black/5" 
                    />
                    <a
                      href={scrcPreviewUser.scrcUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="absolute top-3 right-3 bg-black/70 hover:bg-black text-white p-2.5 rounded-xl text-xs font-bold flex items-center gap-1.5 backdrop-blur-md transition-all shadow-lg"
                    >
                      <ExternalLink className="w-4 h-4" />
                      <span>開啟高解析度原圖</span>
                    </a>
                  </div>
                  <div className="p-3 bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-900 rounded-xl flex items-center gap-2 text-emerald-700 dark:text-emerald-400 text-xs font-bold">
                    <Check className="w-4 h-4 text-emerald-600" />
                    <span>已提供 SCRC 文件，請自行核對文件內容及有效期。</span>
                  </div>
                </div>
              ) : (
                <div className="p-8 border-2 border-dashed border-gray-200 dark:border-dark-border rounded-2xl text-center bg-gray-50/50 dark:bg-dark-bg/30 space-y-2">
                  <ShieldAlert className="w-10 h-10 text-amber-500 mx-auto opacity-80" />
                  <p className="text-sm font-black text-gray-800 dark:text-gray-200">本導師尚未提供 SCRC 文件</p>
                  <p className="text-xs text-gray-400">導師可於登入後點擊左下角個人姓名進行上傳。</p>
                </div>
              )}
            </div>

            <div className="pt-2 flex justify-end">
              <button
                type="button"
                onClick={() => setScrcPreviewUser(null)}
                className="px-6 py-2.5 bg-gray-100 dark:bg-dark-bg hover:bg-gray-200 text-gray-700 dark:text-gray-300 font-black rounded-xl text-xs transition-all"
              >
                關閉預覽
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal: Send School Course Payroll Report Email (Master Only) */}
      {isSendPayrollEmailModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-black/60 backdrop-blur-sm animate-in fade-in">
          <div className="bg-white dark:bg-dark-card border border-gray-100 dark:border-dark-border rounded-2xl shadow-2xl max-w-2xl w-full max-h-[90vh] flex flex-col overflow-hidden my-auto">
            
            {/* Modal Header */}
            <div className="p-4 sm:p-5 border-b border-gray-100 dark:border-dark-border shrink-0 flex items-center justify-between bg-gray-50/50 dark:bg-dark-bg/50">
              <div className="flex items-center gap-3">
                <div className="p-2.5 bg-emerald-500/10 text-emerald-600 rounded-xl">
                  <Send className="w-6 h-6" />
                </div>
                <div>
                  <h2 className="text-lg font-black text-gray-900 dark:text-white flex items-center gap-2">
                    <span>發送到校課程月度支薪報告郵件</span>
                  </h2>
                  <p className="text-xs text-gray-500 dark:text-gray-400 font-medium">
                    向該月份有到校課程堂數之導師發送個人支薪報告明細郵件以供核對
                  </p>
                </div>
              </div>

              <button
                onClick={() => setIsSendPayrollEmailModalOpen(false)}
                className="p-1.5 text-gray-400 hover:text-gray-600 dark:hover:text-gray-200 rounded-lg hover:bg-gray-100 dark:hover:bg-gray-800 transition-colors"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Modal Content */}
            <div className="p-4 sm:p-6 overflow-y-auto flex-1 space-y-5 touch-pan-y">
              
              {/* Month Picker & Shortcuts */}
              <div className="p-4 bg-emerald-50/50 dark:bg-emerald-950/20 border border-emerald-100 dark:border-emerald-900/40 rounded-xl space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <label className="text-xs font-black text-gray-700 dark:text-gray-300 flex items-center gap-1.5">
                    <CalendarIcon className="w-4 h-4 text-emerald-600" />
                    <span>選擇核對月份：</span>
                  </label>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={setCurrentMonthForPayrollEmail}
                      className="px-2.5 py-1 bg-white dark:bg-dark-bg border border-emerald-200 text-emerald-700 dark:text-emerald-400 rounded-lg text-xs font-bold hover:bg-emerald-50 transition-all shadow-xs"
                    >
                      今月
                    </button>
                    <button
                      type="button"
                      onClick={setLastMonthForPayrollEmail}
                      className="px-2.5 py-1 bg-white dark:bg-dark-bg border border-gray-200 text-gray-700 dark:text-gray-300 rounded-lg text-xs font-bold hover:bg-gray-50 transition-all shadow-xs"
                    >
                      上月
                    </button>
                    <input
                      type="month"
                      value={emailPayrollMonth}
                      onChange={(e) => setEmailPayrollMonth(e.target.value)}
                      className="px-3 py-1.5 bg-white dark:bg-dark-bg border border-emerald-300 dark:border-emerald-700 rounded-xl text-xs font-black text-emerald-800 dark:text-emerald-300 outline-none"
                    />
                  </div>
                </div>
              </div>

              {/* Auto Reminder Settings Card */}
              <div className="p-4 bg-gray-50 dark:bg-dark-bg/60 border border-gray-200 dark:border-dark-border rounded-xl space-y-3">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <Clock className="w-4 h-4 text-indigo-600" />
                    <span className="text-xs font-black text-gray-800 dark:text-gray-200">每月自動傳送支薪報告提醒排程</span>
                  </div>
                  <label className="relative inline-flex items-center cursor-pointer">
                    <input
                      type="checkbox"
                      checked={autoSchoolPayrollEnabled}
                      onChange={(e) => setAutoSchoolPayrollEnabled(e.target.checked)}
                      className="sr-only peer"
                    />
                    <div className="w-9 h-5 bg-gray-200 peer-focus:outline-none rounded-full peer dark:bg-gray-700 peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-gray-300 after:border after:rounded-full after:h-4 after:w-4 after:transition-all peer-checked:bg-emerald-600"></div>
                  </label>
                </div>

                {autoSchoolPayrollEnabled && (
                  <div className="pt-2 border-t border-gray-200 dark:border-dark-border flex flex-wrap items-center justify-between gap-3 text-xs">
                    <div className="flex items-center gap-2">
                      <span className="font-bold text-gray-500">每月發送日期:</span>
                      <select
                        value={autoSchoolPayrollDay}
                        onChange={(e) => setAutoSchoolPayrollDay(e.target.value)}
                        className="px-2.5 py-1 bg-white dark:bg-dark-bg border border-gray-300 dark:border-dark-border rounded-lg font-bold outline-none"
                      >
                        <option value="25">25 號</option>
                        <option value="28">28 號</option>
                        <option value="30">30 號</option>
                        <option value="01">次月 01 號</option>
                      </select>
                      <span className="font-bold text-gray-500 ml-2">發送時間:</span>
                      <input
                        type="time"
                        value={autoSchoolPayrollTime}
                        onChange={(e) => setAutoSchoolPayrollTime(e.target.value)}
                        className="px-2 py-1 bg-white dark:bg-dark-bg border border-gray-300 dark:border-dark-border rounded-lg font-bold outline-none"
                      />
                    </div>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={handleSaveAutoSchoolPayrollSetting}
                        className="px-3 py-1 bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg text-xs font-black transition-all shadow-xs"
                      >
                        儲存排程
                      </button>
                      <button
                        type="button"
                        disabled={isTestingAutoPayrollSend}
                        onClick={handleTestAutoSchoolPayrollSendNow}
                        className="px-3 py-1 bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white rounded-lg text-xs font-black transition-all shadow-xs flex items-center gap-1"
                        title="立即觸發月度到校支薪報告自動發送測試"
                      >
                        {isTestingAutoPayrollSend ? (
                          <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <Send className="w-3.5 h-3.5" />
                        )}
                        <span>即時測試</span>
                      </button>
                    </div>
                  </div>
                )}
              </div>

              {/* Tutor Selection Section */}
              <div className="space-y-3">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <Users className="w-4 h-4 text-gray-600 dark:text-gray-400" />
                    <span className="text-xs font-black text-gray-800 dark:text-gray-200">
                      選擇接收支薪報告之導師 ({emailPayrollMonth} 月份共 {activeTutorsInEmailMonth.length} 位有課堂)
                    </span>
                  </div>
                  <div className="flex items-center gap-2 text-xs font-bold">
                    <button
                      type="button"
                      onClick={() => setSelectedTutorIdsForPayrollEmail(activeTutorsInEmailMonth.map(item => item.tutor.id))}
                      className="text-emerald-600 hover:underline"
                    >
                      全選
                    </button>
                    <span className="text-gray-300">|</span>
                    <button
                      type="button"
                      onClick={() => setSelectedTutorIdsForPayrollEmail([])}
                      className="text-gray-500 hover:underline"
                    >
                      全不選
                    </button>
                  </div>
                </div>

                {activeTutorsInEmailMonth.length === 0 ? (
                  <div className="p-6 border-2 border-dashed border-gray-200 dark:border-dark-border rounded-xl text-center text-xs font-medium text-gray-400">
                    在 {emailPayrollMonth} 月份尚無任何導師有到校課程紀錄。
                  </div>
                ) : (
                  <div className="max-h-60 overflow-y-auto border border-gray-150 dark:border-dark-border rounded-xl divide-y divide-gray-100 dark:divide-dark-border">
                    {activeTutorsInEmailMonth.map(({ tutor, sessionCount, signedInCount, totalPay, totalHours }) => {
                      const isSelected = selectedTutorIdsForPayrollEmail.includes(tutor.id);
                      return (
                        <div
                          key={tutor.id}
                          onClick={() => {
                            if (isSelected) {
                              setSelectedTutorIdsForPayrollEmail(selectedTutorIdsForPayrollEmail.filter(id => id !== tutor.id));
                            } else {
                              setSelectedTutorIdsForPayrollEmail([...selectedTutorIdsForPayrollEmail, tutor.id]);
                            }
                          }}
                          className={`p-3 flex items-center justify-between cursor-pointer transition-colors ${
                            isSelected ? 'bg-emerald-50/40 dark:bg-emerald-950/20' : 'hover:bg-gray-50 dark:hover:bg-dark-bg/40'
                          }`}
                        >
                          <div className="flex items-center gap-3">
                            <input
                              type="checkbox"
                              checked={isSelected}
                              onChange={() => {}}
                              className="w-4 h-4 text-emerald-600 rounded border-gray-300 focus:ring-emerald-500"
                            />
                            <div>
                              <div className="flex items-center gap-2">
                                <span className="text-xs font-black text-gray-800 dark:text-gray-200">
                                  {tutor.fullName || tutor.username}
                                </span>
                                <span className="text-[10px] text-gray-400 font-mono">
                                  ({tutor.email || '無 Email'})
                                </span>
                              </div>
                              <div className="text-[11px] text-gray-500 dark:text-gray-400 mt-0.5">
                                共 {sessionCount} 堂課堂 ({signedInCount} 堂已簽到) · {totalHours.toFixed(1)} 小時
                              </div>
                            </div>
                          </div>
                          <div className="text-right">
                            <span className="text-xs font-black text-emerald-600 dark:text-emerald-400">
                              ${totalPay} HKD
                            </span>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* Execution Results Summary */}
              {payrollEmailResult && (
                <div className="p-4 border border-gray-200 dark:border-dark-border rounded-xl space-y-3 bg-gray-50 dark:bg-dark-bg">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-black text-gray-800 dark:text-gray-200 flex items-center gap-1.5">
                      <CheckCircle2 className="w-4 h-4 text-emerald-600" />
                      郵件發送結果統計
                    </span>
                    <span className="text-xs font-bold text-gray-500">
                      成功: <strong className="text-emerald-600">{payrollEmailResult.sentCount}</strong> / 失敗: <strong className="text-red-500">{payrollEmailResult.failedCount}</strong>
                    </span>
                  </div>
                  <div className="max-h-40 overflow-y-auto space-y-1.5 text-xs">
                    {payrollEmailResult.details.map((detail, idx) => (
                      <div
                        key={idx}
                        className={`p-2 rounded-lg flex items-center justify-between ${
                          detail.success ? 'bg-emerald-100/50 dark:bg-emerald-950/40 text-emerald-800 dark:text-emerald-300' : 'bg-red-100/50 dark:bg-red-950/40 text-red-800 dark:text-red-300'
                        }`}
                      >
                        <span className="font-bold">{detail.tutorName} ({detail.email})</span>
                        <span className="font-black">{detail.success ? '✓ 已成功發送' : `✕ 失敗: ${detail.error}`}</span>
                      </div>
                    ))}
                  </div>
                </div>
              )}

            </div>

            {/* Modal Footer */}
            <div className="p-4 border-t border-gray-100 dark:border-dark-border bg-gray-50/50 dark:bg-dark-bg/50 flex items-center justify-between gap-3 shrink-0">
              <button
                type="button"
                onClick={() => setIsSendPayrollEmailModalOpen(false)}
                className="px-4 py-2 border border-gray-200 dark:border-dark-border hover:bg-gray-100 dark:hover:bg-dark-bg text-gray-700 dark:text-gray-300 font-black text-xs rounded-xl transition-all"
              >
                關閉
              </button>

              <button
                type="button"
                onClick={handleSendSchoolPayrollEmails}
                disabled={isSendingPayrollEmails || selectedTutorIdsForPayrollEmail.length === 0}
                className="px-5 py-2 bg-emerald-600 hover:bg-emerald-700 disabled:bg-gray-300 text-white font-black text-xs rounded-xl shadow-md transition-all flex items-center gap-2"
              >
                {isSendingPayrollEmails ? (
                  <>
                    <RefreshCw className="w-4 h-4 animate-spin" />
                    <span>正在發送支薪報告郵件...</span>
                  </>
                ) : (
                  <>
                    <Send className="w-4 h-4" />
                    <span>即時發送 {emailPayrollMonth} 支薪報告 ({selectedTutorIdsForPayrollEmail.length} 位導師)</span>
                  </>
                )}
              </button>
            </div>

          </div>
        </div>
      )}

      {/* MODAL: WHATSAPP RECRUITMENT MESSAGE GENERATOR */}
      {isWhatsappModalOpen && (
        <div className="fixed inset-0 bg-black/60 backdrop-blur-xs flex items-center justify-center p-3 sm:p-4 z-50 animate-in fade-in">
          <div className="bg-white dark:bg-dark-card border border-gray-100 dark:border-dark-border rounded-2xl w-full max-w-lg shadow-2xl overflow-hidden flex flex-col my-auto">
            
            <div className="p-4 sm:p-5 border-b border-gray-100 dark:border-dark-border flex items-center justify-between bg-emerald-50/60 dark:bg-emerald-950/30 shrink-0">
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-xl bg-emerald-600 text-white flex items-center justify-center font-black shadow-xs flex items-center justify-center">
                  <Share2 className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="text-sm font-black text-gray-900 dark:text-white leading-tight">
                    {whatsappModalTitle}
                  </h3>
                  <p className="text-[10px] text-gray-500 font-bold">
                    複製以下文字可直接貼至 WhatsApp 導師群組發放招募訊息
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setIsWhatsappModalOpen(false)}
                className="p-1.5 hover:bg-gray-200 dark:hover:bg-gray-800 rounded-lg text-gray-400 transition-colors"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-4 sm:p-5 space-y-4 text-xs">
              <div className="space-y-1.5">
                <div className="flex items-center justify-between text-xs font-black text-gray-700 dark:text-gray-300">
                  <span>文字內容預覽（可直接點擊修改）：</span>
                  <span className="text-[10px] text-emerald-600 font-bold">已帶入系統課堂資料與金額</span>
                </div>
                <textarea
                  value={whatsappText}
                  onChange={(e) => setWhatsappText(e.target.value)}
                  rows={11}
                  className="w-full p-3 bg-gray-50 dark:bg-dark-bg border border-gray-200 dark:border-dark-border rounded-xl text-xs font-mono text-gray-800 dark:text-gray-200 leading-relaxed focus:outline-none focus:ring-1 focus:ring-emerald-500 resize-y"
                />
              </div>

              <div className="flex items-center justify-end gap-2 pt-3 border-t border-gray-100 dark:border-dark-border shrink-0">
                <button
                  type="button"
                  onClick={() => setIsWhatsappModalOpen(false)}
                  className="px-3.5 py-2 bg-gray-100 hover:bg-gray-200 dark:bg-dark-bg dark:hover:bg-gray-800 text-gray-700 dark:text-gray-300 text-xs font-bold rounded-xl transition-colors"
                >
                  關閉
                </button>
                <button
                  type="button"
                  onClick={() => {
                    navigator.clipboard.writeText(whatsappText);
                    notify('已成功複製 WhatsApp 招募訊息至剪貼簿！', 'success');
                  }}
                  className="px-4 py-2 bg-gray-800 hover:bg-gray-900 text-white text-xs font-black rounded-xl shadow-xs transition-colors flex items-center gap-1.5"
                >
                  <Copy className="w-3.5 h-3.5" />
                  <span>複製內容</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    navigator.clipboard.writeText(whatsappText);
                    const url = `https://api.whatsapp.com/send?text=${encodeURIComponent(whatsappText)}`;
                    window.open(url, '_blank');
                    notify('已複製文字並嘗試開啟 WhatsApp！', 'success');
                  }}
                  className="px-4 py-2 bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-black rounded-xl shadow-md transition-all flex items-center gap-1.5"
                >
                  <Send className="w-3.5 h-3.5" />
                  <span>複製並開啟 WhatsApp</span>
                </button>
              </div>
            </div>

          </div>
        </div>
      )}

    </div>
  );
}
