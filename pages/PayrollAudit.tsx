import React, { useState, useEffect, useMemo, useRef } from 'react';
import {
  FileCheck,
  Download,
  Printer,
  Calculator,
  Calendar,
  Users,
  CheckCircle2,
  AlertCircle,
  Building,
  ChevronRight,
  ChevronDown,
  Search,
  ShieldAlert,
  FileText,
  Sparkles,
  RefreshCw,
  Clock,
  ArrowUpRight,
  Send,
  X,
  Check,
  Award,
  Receipt,
  CreditCard
} from 'lucide-react';
import * as XLSX from 'xlsx';
import jsPDF from 'jspdf';
import html2canvas from 'html2canvas';
import { User, UserRole, Branch, BranchType, ExpenseClaim } from '../types';
import { supabase, handleSupabaseError, fetchAllSupabaseRows } from '../supabase';
import { calculateTutorPayment, getAssistantTutors } from './SchoolCourses';

/**
 * 四捨五入至小數點後兩位 (精確處理浮點運算)
 */
export const round2 = (val: number | null | undefined): number => {
  const num = Number(val) || 0;
  return Number(Math.round(Number(num + 'e2')) + 'e-2');
};

/**
 * 格式化銀碼為千分位並保留小數點後兩位 (例: 1,234.50, 0.00)
 */
export const formatMoney = (val: number | null | undefined): string => {
  const rounded = round2(val);
  return rounded.toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
  });
};

interface PayrollAuditProps {
  user: User;
  users: User[];
  branches: Branch[];
  notify: (message: string, type: 'success' | 'error' | 'info') => void;
  showModal: (config: any) => void;
}

interface AttendanceSessionDetail {
  date: string;
  branchId: string;
  branchName: string;
  purpose: string;
  category: '上課' | 'ADMIN' | '雜務';
  rate: number;
  inTime: string;
  outTime: string;
  durationMinutes: number;
  lunchMinutes: number;
  timeBreakdown: string;
  calculationNote: string;
  pay: number;
}

export interface TutorBranchTeachingBreakdown {
  branchId: string;
  branchName: string;
  minutes: number;
  hours: number;
  pay: number;
  count: number;
}

interface SchoolSessionDetail {
  date: string;
  courseName: string;
  role: '主教' | '助教';
  startTime?: string;
  endTime?: string;
  timeSlot?: string;
  timeWithHours?: string;
  duration: number;
  baseDuration: number;
  mealBreakDuration: number;
  rate: number;
  subsidies: number;
  subsidyReason: string;
  timeBreakdown: string;
  subsidyNote: string;
  isTiered: boolean;
  rateTiers?: any[];
  totalPay: number;
  isMonthlyCover?: boolean;
}

interface ExpenseClaimDetail {
  id: string;
  claimNumber: string;
  title: string;
  category: string;
  amount: number;
  receiptUrl: string;
  paymentMethod: string;
  paymentAccountInfo?: string;
  status: string;
  createdAt: string;
  reviewedAt?: string;
}

interface TutorAuditData {
  user: User;
  tutorId: string;
  fullName: string;
  username: string;
  // Attendance Payroll
  attendanceTeachingMins: number;
  attendanceTeachingPay: number;
  teachingBranchesBreakdown: TutorBranchTeachingBreakdown[];
  attendanceAdminMins: number;
  attendanceAdminPay: number;
  attendanceSundryMins: number;
  attendanceSundryPay: number;
  attendanceTotalMins: number;
  attendanceTotalPay: number;
  attendanceSessions: AttendanceSessionDetail[];
  // School Course Payroll
  schoolCourseCount: number;
  schoolCourseMins: number;
  schoolCoursePay: number;
  schoolCourseSubsidies: number;
  schoolCourseSessions: SchoolSessionDetail[];
  // Expense Claims
  expenseClaimCount: number;
  expenseClaimAmount: number;
  expenseClaims: ExpenseClaimDetail[];
  // Summary explanation
  segmentedAndSubsidySummary: string;
  // Combined
  combinedPay: number;
}

export default function PayrollAudit({
  user,
  users,
  branches,
  notify,
  showModal
}: PayrollAuditProps) {
  const isMaster = user.role === UserRole.MASTER;
  const isLinkedHQ = user.branchId === 'main' || user.branchId === 'fortress-hill' || !user.branchId;
  const isHQAdmin = user.role === UserRole.ADMIN && isLinkedHQ;
  const isSystemAdmin = isMaster || isHQAdmin;
  const isBranchRole = !isSystemAdmin && user.role === UserRole.ADMIN;
  const isTutorRole = user.role === UserRole.TUTOR || user.role === UserRole.TRAINEE;

  // Whether user belongs to 總校 (Master, HQ Admin, or assigned to main branch / unassigned)
  const isHQ = isMaster || user.branchId === 'main' || !user.branchId;

  // Master, HQ Admin, Branch Admin, and Tutors can all access
  const canAccess = isSystemAdmin || isBranchRole || isTutorRole;

  // Whether school course salary component is displayed & included in total
  // System Admin & Tutors see school course salary. Branch view only provides attendance salary.
  const showSchoolCourseSalary = isSystemAdmin || isTutorRole;

  const LINKED_MAIN_BRANCHES = ['main', 'fortress-hill'];
  const isLinkedMain = (bId: string | undefined | null) => {
    const b = (bId || 'main').toLowerCase().trim();
    return b === 'main' || b === 'fortress-hill' || b === 'fortress_hill';
  };

  const isBranchMatch = (itemBranchId: string | undefined | null, filterBranchId: string) => {
    if (filterBranchId === 'all') return true;
    const bId = (itemBranchId || 'main').toLowerCase().trim();
    if (filterBranchId === 'main_combined' || filterBranchId === 'main-linked') {
      return isLinkedMain(bId);
    }
    if (filterBranchId === 'fortress-hill' || filterBranchId === 'fortress_hill') {
      return bId === 'fortress-hill' || bId === 'fortress_hill';
    }
    if (filterBranchId === 'main') {
      return bId === 'main';
    }
    return bId === filterBranchId.toLowerCase().trim();
  };

  const getBranchDisplayName = (bId: string) => {
    if (bId === 'all') return '所有分校';
    if (bId === 'main') return '總校 (獨立)';
    if (bId === 'fortress-hill') return '炮台山分校 (獨立)';
    if (bId === 'main_combined' || bId === 'main-linked') return '總校 & 炮台山分校 (共通)';
    const b = branches.find(item => item.id === bId);
    return b ? b.name : bId;
  };

  const currentBranch = branches.find(b => b.id === user.branchId);

  // Branch filter state (System Admin & Tutors default to 'all', Branch Admin locked to user branch)
  const [selectedBranchId, setSelectedBranchId] = useState<string>(() => {
    if (isSystemAdmin || isTutorRole) return 'all';
    return user.branchId || 'main';
  });

  // Selected branch for independent branch export
  // 總校 defaults to 'main' (can choose 'main' or 'fortress-hill'); 分校 strictly locked to user.branchId
  const [exportBranchId, setExportBranchId] = useState<string>(() => {
    if (!isHQ && user.branchId && user.branchId !== 'all') {
      return user.branchId;
    }
    return 'main';
  });
  // Whether independent branch export includes expense claims (defaults to false for clean attendance/sign-in report)
  const [exportBranchIncludeExpenses, setExportBranchIncludeExpenses] = useState(false);
  // Whether exports include the overview summary cover page (defaults to true)
  const [exportIncludeSummaryCover, setExportIncludeSummaryCover] = useState(true);
  const [isExportModalOpen, setIsExportModalOpen] = useState(false);
  const [exportProgressText, setExportProgressText] = useState('');

  // Enforce branch locking for branch users
  useEffect(() => {
    if (!isHQ && user.branchId && user.branchId !== 'all') {
      setExportBranchId(user.branchId);
    }
  }, [isHQ, user.branchId, isExportModalOpen]);

  // Month state (YYYY-MM)
  const [selectedMonth, setSelectedMonth] = useState<string>(() => {
    const now = new Date();
    return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
  });

  const [loading, setLoading] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [onlyPayable, setOnlyPayable] = useState(true);
  const [selectedTutorDetail, setSelectedTutorDetail] = useState<TutorAuditData | null>(null);
  const [isExportingPDF, setIsExportingPDF] = useState(false);

  // Raw data from DB
  const [dbSchoolCourses, setDbSchoolCourses] = useState<any[]>([]);
  const [dbSchoolSessions, setDbSchoolSessions] = useState<any[]>([]);
  const [dbAttendanceLogs, setDbAttendanceLogs] = useState<any[]>([]);
  const [dbExpenseClaims, setDbExpenseClaims] = useState<any[]>([]);

  // Refs for PDF export containers
  const pdfContainerRef = useRef<HTMLDivElement>(null);
  const pdfSummaryRef = useRef<HTMLDivElement>(null);
  const pdfBranchSummaryRef = useRef<HTMLDivElement>(null);
  const pdfBranchContainerRef = useRef<HTMLDivElement>(null);
  const pdfSchoolSummaryRef = useRef<HTMLDivElement>(null);
  const pdfSchoolContainerRef = useRef<HTMLDivElement>(null);
  const pdfExpenseSummaryRef = useRef<HTMLDivElement>(null);
  const pdfExpenseContainerRef = useRef<HTMLDivElement>(null);
  const singleTutorPdfRef = useRef<HTMLDivElement>(null);

  // Load raw data for selected month
  const loadMonthData = async () => {
    if (!canAccess) return;
    setLoading(true);
    try {
      // 1. Fetch School Courses (using fetchAllSupabaseRows to ensure no rows are truncated)
      const { data: coursesData, error: courseErr } = await fetchAllSupabaseRows('school_courses');

      // 2. Fetch School Course Sessions for month
      const { data: sessionsData, error: sessErr } = await fetchAllSupabaseRows('school_course_sessions');

      // 3. Fetch Attendance Logs for selected month (with buffered date range to avoid timezone cutoff)
      const [yearStr, monthStr] = selectedMonth.split('-');
      const year = parseInt(yearStr, 10);
      const month = parseInt(monthStr, 10);
      const prevMonthDate = new Date(year, month - 1, 1);
      prevMonthDate.setDate(prevMonthDate.getDate() - 3);
      const nextMonthDate = new Date(year, month, 1);
      nextMonthDate.setDate(nextMonthDate.getDate() + 3);
      const rangeStart = prevMonthDate.toISOString().split('T')[0];
      const rangeEnd = nextMonthDate.toISOString().split('T')[0];

      let { data: logsData, error: logErr } = await fetchAllSupabaseRows(
        'attendance_logs',
        q => q.gte('timestamp', rangeStart).lte('timestamp', `${rangeEnd}T23:59:59.999Z`).order('timestamp', { ascending: true })
      );

      // Fallback if range query returns empty or errors
      if (logErr || !logsData || logsData.length === 0) {
        const { data: fallbackLogs, error: fallbackErr } = await fetchAllSupabaseRows(
          'attendance_logs',
          q => q.order('timestamp', { ascending: false })
        );
        if (!fallbackErr && fallbackLogs) {
          logsData = fallbackLogs;
        }
      }

      // 4. Fetch Approved/Claimed Expense Claims
      let fetchedClaims: any[] = [];
      try {
        const { data: claimsData, error: claimsErr } = await fetchAllSupabaseRows(
          'expense_claims',
          q => q.in('status', ['approved', 'claimed'])
        );

        if (!claimsErr && claimsData && claimsData.length > 0) {
          fetchedClaims = claimsData;
        } else {
          // Fallback to localStorage backup if Supabase table is absent or error
          const localStr = localStorage.getItem('icc_expense_claims_v1');
          if (localStr) {
            const parsed = JSON.parse(localStr);
            fetchedClaims = parsed.filter((c: any) => c.status === 'approved' || c.status === 'claimed');
          }
        }
      } catch (cErr) {
        const localStr = localStorage.getItem('icc_expense_claims_v1');
        if (localStr) {
          const parsed = JSON.parse(localStr);
          fetchedClaims = parsed.filter((c: any) => c.status === 'approved' || c.status === 'claimed');
        }
      }

      if (courseErr) console.warn('Course fetch error:', courseErr.message);
      if (sessErr) console.warn('Session fetch error:', sessErr.message);
      if (logErr) console.warn('Logs fetch error:', logErr.message);

      // Merge Supabase school courses and sessions with local storage from SchoolCourses to ensure all inputs are directly included
      let mergedCourses = coursesData || [];
      try {
        const localCoursesStr = localStorage.getItem('ic_school_courses_v1');
        if (localCoursesStr) {
          const localCourses = JSON.parse(localCoursesStr);
          if (Array.isArray(localCourses) && localCourses.length > 0) {
            const courseMap = new Map<string, any>();
            mergedCourses.forEach(c => courseMap.set(c.id, c));
            localCourses.forEach(c => {
              const existing = courseMap.get(c.id);
              courseMap.set(c.id, existing ? { ...existing, ...c } : c);
            });
            mergedCourses = Array.from(courseMap.values());
          }
        }
      } catch (e) {
        console.warn('Error merging local courses:', e);
      }

      let mergedSessions = sessionsData || [];
      try {
        const localSessionsStr = localStorage.getItem('ic_school_course_sessions_v1');
        if (localSessionsStr) {
          const localSessions = JSON.parse(localSessionsStr);
          if (Array.isArray(localSessions) && localSessions.length > 0) {
            const sessionMap = new Map<string, any>();
            mergedSessions.forEach(s => sessionMap.set(s.id, s));
            localSessions.forEach(s => {
              const existing = sessionMap.get(s.id);
              sessionMap.set(s.id, existing ? { ...existing, ...s } : s);
            });
            mergedSessions = Array.from(sessionMap.values());
          }
        }
      } catch (e) {
        console.warn('Error merging local sessions:', e);
      }

      setDbSchoolCourses(mergedCourses);
      setDbSchoolSessions(mergedSessions);
      setDbAttendanceLogs(logsData || []);
      setDbExpenseClaims(fetchedClaims || []);
    } catch (err: any) {
      console.error('Error loading audit data:', err);
      notify('載入月度審計數據失敗', 'error');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadMonthData();

    // 實時自動補償監聽：當有排班、到校課程、打卡或津貼更新時，無感自動重新載入當月審計數據，無需 F5
    let debounceTimer: any = null;
    const handleRealtimeUpdate = () => {
      if (debounceTimer) clearTimeout(debounceTimer);
      debounceTimer = setTimeout(() => {
        loadMonthData();
      }, 600);
    };

    window.addEventListener('school-courses-updated', handleRealtimeUpdate);
    window.addEventListener('attendance-logs-updated', handleRealtimeUpdate);
    window.addEventListener('tutor-shifts-updated', handleRealtimeUpdate);
    window.addEventListener('expense-claims-updated', handleRealtimeUpdate);
    window.addEventListener('users-updated', handleRealtimeUpdate);

    return () => {
      if (debounceTimer) clearTimeout(debounceTimer);
      window.removeEventListener('school-courses-updated', handleRealtimeUpdate);
      window.removeEventListener('attendance-logs-updated', handleRealtimeUpdate);
      window.removeEventListener('tutor-shifts-updated', handleRealtimeUpdate);
      window.removeEventListener('expense-claims-updated', handleRealtimeUpdate);
      window.removeEventListener('users-updated', handleRealtimeUpdate);
    };
  }, [selectedMonth, canAccess]);

  // Helper to match a log to a user profile by id, username, or tutorId
  const findUserForLog = (log: any, usersList: User[]): User | null => {
    if (!log) return null;
    const targetId = String(log.user_id || log.username || '').trim().toLowerCase();
    const logUser = String(log.username || '').trim().toLowerCase();
    if (!targetId && !logUser) return null;

    return usersList.find(u => {
      const uid = (u.id || '').trim().toLowerCase();
      const uUsername = (u.username || '').trim().toLowerCase();
      const uTutorId = (u.tutorId || '').trim().toLowerCase();
      const uFullName = (u.fullName || '').trim().toLowerCase();

      return (
        (targetId && (uid === targetId || uUsername === targetId || uTutorId === targetId || uFullName === targetId)) ||
        (logUser && (uid === logUser || uUsername === logUser || uTutorId === logUser || uFullName === logUser))
      );
    }) || null;
  };

  // Helper to check if a date string belongs to selectedMonth
  const isDateInSelectedMonth = (dateStr: string | undefined | null, monthStr: string): boolean => {
    if (!dateStr) return false;
    const clean = String(dateStr).trim().replace(/\//g, '-');
    if (clean.startsWith(monthStr)) return true;
    if (clean.split('T')[0].startsWith(monthStr)) return true;
    try {
      const parts = clean.split('T')[0].split('-');
      if (parts.length >= 2) {
        const y = parts[0];
        const m = parts[1].padStart(2, '0');
        if (`${y}-${m}` === monthStr) return true;
      }
      const d = new Date(clean);
      if (!isNaN(d.getTime())) {
        const yr = d.getFullYear();
        const m = String(d.getMonth() + 1).padStart(2, '0');
        if (`${yr}-${m}` === monthStr) return true;
      }
    } catch (e) {}
    return false;
  };

  // Helper to check if a log belongs to selectedMonth
  const isLogInSelectedMonth = (log: any, monthStr: string): boolean => {
    if (!log) return false;
    const ts = log.timestamp || log.original_timestamp || '';
    return isDateInSelectedMonth(ts, monthStr);
  };

  // Helper to check valid non-empty tutor string IDs
  const isValidId = (val: any): boolean => {
    if (val === null || val === undefined) return false;
    const s = String(val).trim();
    return s.length > 0 && s !== 'unassigned' && s !== 'null' && s !== 'undefined' && s !== 'vacant' && s !== 'not_needed';
  };

  // Helper to strictly match session tutor IDs against a user profile
  const isTutorMatch = (sessionTutorId: any, tutor: User): boolean => {
    if (!isValidId(sessionTutorId)) return false;
    const sid = String(sessionTutorId).trim().toLowerCase();
    const tid = (tutor.id || '').trim().toLowerCase();
    const tuser = (tutor.username || '').trim().toLowerCase();
    const tStaffId = (tutor.tutorId || '').trim().toLowerCase();
    const tName = (tutor.fullName || '').trim().toLowerCase();

    // 1. Direct match on tutor object fields
    if (
      (tid.length > 0 && tid === sid) ||
      (tuser.length > 0 && tuser === sid) ||
      (tStaffId.length > 0 && tStaffId === sid) ||
      (tName.length > 0 && tName === sid)
    ) {
      return true;
    }

    // 2. Match against user in users roster
    const matchedUser = users.find(u => {
      const uId = (u.id || '').trim().toLowerCase();
      const uUser = (u.username || '').trim().toLowerCase();
      const uStaff = (u.tutorId || '').trim().toLowerCase();
      const uFull = (u.fullName || '').trim().toLowerCase();
      return (
        (tid.length > 0 && (uId === tid || uUser === tid || uStaff === tid || uFull === tid)) ||
        (tuser.length > 0 && (uId === tuser || uUser === tuser || uStaff === tuser || uFull === tuser)) ||
        (tStaffId.length > 0 && (uId === tStaffId || uUser === tStaffId || uStaff === tStaffId || uFull === tStaffId)) ||
        (tName.length > 0 && (uId === tName || uUser === tName || uStaff === tName || uFull === tName))
      );
    });

    if (matchedUser) {
      const mId = (matchedUser.id || '').trim().toLowerCase();
      const mUser = (matchedUser.username || '').trim().toLowerCase();
      const mStaff = (matchedUser.tutorId || '').trim().toLowerCase();
      const mFull = (matchedUser.fullName || '').trim().toLowerCase();
      if (
        (mId.length > 0 && mId === sid) ||
        (mUser.length > 0 && mUser === sid) ||
        (mStaff.length > 0 && mStaff === sid) ||
        (mFull.length > 0 && mFull === sid)
      ) {
        return true;
      }
    }

    // 2.5 Reverse match: Find user corresponding to sessionTutorId in users roster
    const sessionUser = users.find(u => {
      const uId = (u.id || '').trim().toLowerCase();
      const uUser = (u.username || '').trim().toLowerCase();
      const uStaff = (u.tutorId || '').trim().toLowerCase();
      const uFull = (u.fullName || '').trim().toLowerCase();
      return (
        (uId.length > 0 && uId === sid) ||
        (uUser.length > 0 && uUser === sid) ||
        (uStaff.length > 0 && uStaff === sid) ||
        (uFull.length > 0 && uFull === sid)
      );
    });

    if (sessionUser) {
      const sId = (sessionUser.id || '').trim().toLowerCase();
      const sUser = (sessionUser.username || '').trim().toLowerCase();
      const sStaff = (sessionUser.tutorId || '').trim().toLowerCase();
      const sFull = (sessionUser.fullName || '').trim().toLowerCase();
      if (
        (tid.length > 0 && (tid === sId || tid === sUser || tid === sStaff || tid === sFull)) ||
        (tuser.length > 0 && (tuser === sId || tuser === sUser || tuser === sStaff || tuser === sFull)) ||
        (tStaffId.length > 0 && (tStaffId === sId || tStaffId === sUser || tStaffId === sStaff || tStaffId === sFull)) ||
        (tName.length > 0 && (tName === sId || tName === sUser || tName === sStaff || tName === sFull))
      ) {
        return true;
      }
    }

    // 3. Match against current logged-in user profile if tutor represents self
    if (user) {
      const curId = (user.id || '').trim().toLowerCase();
      const curUser = (user.username || '').trim().toLowerCase();
      const curStaff = (user.tutorId || '').trim().toLowerCase();
      const curFull = (user.fullName || '').trim().toLowerCase();
      const isCurrentSelf = (tid.length > 0 && (tid === curId || tid === curUser || tid === curStaff)) ||
                            (tuser.length > 0 && (tuser === curId || tuser === curUser || tuser === curStaff)) ||
                            (tName.length > 0 && tName === curFull) ||
                            isTutorRole;
      if (isCurrentSelf) {
        if (
          (curId.length > 0 && curId === sid) ||
          (curUser.length > 0 && curUser === sid) ||
          (curStaff.length > 0 && curStaff === sid) ||
          (curFull.length > 0 && curFull === sid)
        ) {
          return true;
        }

        if (sessionUser) {
          const sId = (sessionUser.id || '').trim().toLowerCase();
          const sUser = (sessionUser.username || '').trim().toLowerCase();
          const sStaff = (sessionUser.tutorId || '').trim().toLowerCase();
          const sFull = (sessionUser.fullName || '').trim().toLowerCase();
          if (
            (curId.length > 0 && (curId === sId || curId === sUser || curId === sStaff || curId === sFull)) ||
            (curUser.length > 0 && (curUser === sId || curUser === sUser || curUser === sStaff || curUser === sFull)) ||
            (curStaff.length > 0 && (curStaff === sId || curStaff === sUser || curStaff === sStaff || curStaff === sFull)) ||
            (curFull.length > 0 && (curFull === sId || curFull === sUser || curFull === sStaff || curFull === sFull))
          ) {
            return true;
          }
        }
      }
    }

    return false;
  };

  // Compute Audit Data per Tutor for any given branch filter
  const computeAuditList = (filterBranchId: string, includeExpenses: boolean = true): TutorAuditData[] => {
    if (!canAccess) return [];

    // 1. Process Attendance Logs into Sessions using identical logic to Attendance.tsx
    const monthLogs = dbAttendanceLogs.filter(l => isLogInSelectedMonth(l, selectedMonth));
    
    // Group logs by matched user canonical ID
    const userLogsMap: Record<string, any[]> = {};

    monthLogs.forEach(l => {
      const matched = findUserForLog(l, users);
      const key = matched ? matched.id : (l.user_id || l.username);
      if (key) {
        if (!userLogsMap[key]) userLogsMap[key] = [];
        userLogsMap[key].push(l);
      }
    });

    const attendanceSessionsByUser: Record<string, AttendanceSessionDetail[]> = {};

    Object.entries(userLogsMap).forEach(([userId, userLogs]) => {
      // Sort chronologically using Attendance.tsx comparator
      const sorted = [...userLogs].sort((a, b) => {
        const timeA = new Date(a.timestamp).getTime();
        const timeB = new Date(b.timestamp).getTime();
        if (timeA !== timeB) return timeA - timeB;

        const origA = new Date(a.original_timestamp || a.timestamp).getTime();
        const origB = new Date(b.original_timestamp || b.timestamp).getTime();
        if (origA !== origB) return origA - origB;

        if (a.type !== b.type) return a.type === 'OUT' ? -1 : 1;

        const orderA = a.created_at || a.id || '';
        const orderB = b.created_at || b.id || '';
        return orderA.localeCompare(orderB);
      });

      const detailsList: AttendanceSessionDetail[] = [];

      for (let i = 0; i < sorted.length; i++) {
        const log = sorted[i];
        if (log.type === 'IN') {
          const nextOut = sorted[i + 1];
          if (nextOut && nextOut.type === 'OUT') {
            const start = new Date(log.timestamp);
            const end = new Date(nextOut.timestamp);
            const lunch = nextOut.lunch_minutes || 0;
            const durMins = Math.max(0, Math.floor((end.getTime() - start.getTime()) / 60000) - lunch);

            const userObj = findUserForLog(log, users);
            const tRate = userObj?.teachingRate !== undefined ? Number(userObj.teachingRate) : (userObj?.teaching_rate !== undefined ? Number(userObj.teaching_rate) : 0);
            const aRate = userObj?.adminRate !== undefined ? Number(userObj.adminRate) : (userObj?.admin_rate !== undefined ? Number(userObj.admin_rate) : 0);

            const logBranchId = log.branch_id || (log as any).branchId || nextOut.branch_id || (nextOut as any).branchId || userObj?.branchId || 'main';
            const branchObj = branches.find(b => b.id === logBranchId);
            const branchName = branchObj ? branchObj.name : (logBranchId === 'main' ? '總校' : (logBranchId === 'fortress-hill' ? '炮台山分校' : (logBranchId || '總校')));

            const purpose = (log.purpose || '').trim();
            const purposeLower = purpose.toLowerCase();

            let category: '上課' | 'ADMIN' | '雜務' = '上課';
            let rate = tRate;

            if (purposeLower.includes('admin') || purposeLower.includes('行政')) {
              category = 'ADMIN';
              rate = aRate;
            } else if (purpose.includes('雜務') || purpose.includes('雜項') || purpose.includes('雜物')) {
              category = '雜務';
              rate = 70;
            } else {
              category = '上課';
              rate = tRate;
            }

            const pay = round2((durMins / 60) * rate);
            const dateFormatted = `${start.getFullYear()}-${String(start.getMonth() + 1).padStart(2, '0')}-${String(start.getDate()).padStart(2, '0')}`;

            detailsList.push({
              date: dateFormatted,
              branchId: logBranchId,
              branchName,
              purpose: log.purpose || '一般出勤',
              category,
              rate,
              inTime: start.toLocaleTimeString('zh-HK', { hour12: false, hour: '2-digit', minute: '2-digit' }),
              outTime: end.toLocaleTimeString('zh-HK', { hour12: false, hour: '2-digit', minute: '2-digit' }),
              durationMinutes: durMins,
              lunchMinutes: lunch,
              timeBreakdown: lunch > 0 ? `${durMins} 分鐘 (扣除 ${lunch}分鐘午休)` : `${durMins} 分鐘`,
              calculationNote: `${category} [${branchName}] ($${rate}/h) x ${(durMins / 60).toFixed(2)}h = HK$ ${formatMoney(pay)}`,
              pay
            });
            i++;
          }
        }
      }

      // Sort attendance details chronologically by date and inTime
      detailsList.sort((a, b) => {
        const dateDiff = (a.date || '').localeCompare(b.date || '');
        if (dateDiff !== 0) return dateDiff;
        return (a.inTime || '').localeCompare(b.inTime || '');
      });

      attendanceSessionsByUser[userId] = detailsList;
    });

    // 2. Process School Course Sessions for selected month
    const monthSchoolSessions = dbSchoolSessions
      .filter(s => isDateInSelectedMonth(s.session_date, selectedMonth))
      .sort((a, b) => {
        const dateDiff = (a.session_date || '').localeCompare(b.session_date || '');
        if (dateDiff !== 0) return dateDiff;
        const timeA = a.start_time || '';
        const timeB = b.start_time || '';
        return timeA.localeCompare(timeB);
      });
    const schoolSessionsByUser: Record<string, SchoolSessionDetail[]> = {};

    // 3. Process Expense Claims for selected month
    // Match by created_at or reviewed_at falling within selectedMonth (prioritize created_at to align with ExpenseClaims)
    const monthExpenseClaims = dbExpenseClaims.filter(c => {
      const dateToCheck = c.created_at || (c as any).createdAt || c.reviewed_at || (c as any).reviewedAt || '';
      return isDateInSelectedMonth(dateToCheck, selectedMonth);
    });

    const expenseClaimsByUser: Record<string, ExpenseClaimDetail[]> = {};

    // Helper to match expense claim to a user
    const findUserForClaim = (claim: any, usersList: User[]): User | null => {
      if (!claim) return null;
      const targetId = String(claim.applicant_id || claim.applicantId || '').trim().toLowerCase();
      const targetName = String(claim.applicant_name || claim.applicantName || '').trim().toLowerCase();
      if (!targetId && !targetName) return null;

      return usersList.find(u => {
        const uid = (u.id || '').trim().toLowerCase();
        const uUsername = (u.username || '').trim().toLowerCase();
        const uTutorId = (u.tutorId || '').trim().toLowerCase();
        const uFullName = (u.fullName || '').trim().toLowerCase();

        return (
          (targetId && (uid === targetId || uUsername === targetId || uTutorId === targetId || uFullName === targetId)) ||
          (targetName && (uid === targetName || uUsername === targetName || uTutorId === targetName || uFullName === targetName))
        );
      }) || null;
    };

    // Group expense claims by matched user ID
    monthExpenseClaims.forEach(claim => {
      const matched = findUserForClaim(claim, users);
      const key = matched ? matched.id : (claim.applicant_id || claim.applicantId);
      if (key) {
        if (!expenseClaimsByUser[key]) expenseClaimsByUser[key] = [];
        
        // 格式化或取得標準報銷編號 (CLM-XXXX)
        const claimNo = claim.claim_number || claim.claimNumber || (claim.id && String(claim.id).startsWith('CLM-') ? String(claim.id) : `CLM-${String(claim.id || '').replace(/[^A-Za-z0-9]/g, '').slice(-6).toUpperCase()}`);

        expenseClaimsByUser[key].push({
          id: claim.id,
          claimNumber: claimNo,
          title: claim.title || '費用報銷',
          category: claim.category || '雜費',
          amount: round2(Number(claim.amount || 0)),
          receiptUrl: claim.receipt_url || claim.receiptUrl || '',
          paymentMethod: claim.payment_method || claim.paymentMethod || 'fps_phone',
          paymentAccountInfo: claim.payment_account_info || claim.paymentAccountInfo || '',
          status: claim.status || 'approved',
          createdAt: claim.created_at || claim.createdAt || '',
          reviewedAt: claim.reviewed_at || claim.reviewedAt || ''
        });
      }
    });

    // Sort expense claims for each user chronologically by application submission date (createdAt)
    Object.values(expenseClaimsByUser).forEach(claims => {
      claims.sort((a, b) => {
        const dateA = (a.createdAt || a.reviewedAt || '').split('T')[0].split(' ')[0];
        const dateB = (b.createdAt || b.reviewedAt || '').split('T')[0].split(' ')[0];
        const diff = dateA.localeCompare(dateB);
        if (diff !== 0) return diff;
        return (a.claimNumber || a.id).localeCompare(b.claimNumber || b.id);
      });
    });

    // Gather candidate users based on role and branch selection
    const candidateUserMap = new Map<string, User>();

    if (isTutorRole) {
      // Tutors can only view their OWN data ("導師都可以查自己當月資料")
      const matchedProfile = users.find(u => u.id === user.id || u.username === user.username || (u.tutorId && u.tutorId === user.tutorId)) || {};
      const selfUser: User = { ...user, ...matchedProfile };
      if (selfUser.id) {
        candidateUserMap.set(selfUser.id, selfUser);
      }
    } else {
      // System Admin & Branch Managers
      if (filterBranchId === 'all') {
        users.forEach(u => {
          if (u.id) candidateUserMap.set(u.id, u);
        });
      } else {
        users.forEach(u => {
          if (!u.id) return;
          const uBranch = u.branchId || 'main';
          if (isBranchMatch(uBranch, filterBranchId)) {
            candidateUserMap.set(u.id, u);
          }
        });
      }

      monthLogs.forEach(l => {
        const logBranch = l.branch_id || (l as any).branchId || 'main';
        if (filterBranchId === 'all' || isBranchMatch(logBranch, filterBranchId)) {
          const matched = findUserForLog(l, users);
          if (matched) {
            if (!candidateUserMap.has(matched.id)) candidateUserMap.set(matched.id, matched);
          } else {
            const fallbackId = l.user_id || l.username;
            if (fallbackId && !candidateUserMap.has(fallbackId)) {
              candidateUserMap.set(fallbackId, {
                id: fallbackId,
                username: l.username || fallbackId,
                fullName: l.username || fallbackId,
                role: UserRole.TUTOR,
                branchId: logBranch,
                teachingRate: 0,
                adminRate: 0
              });
            }
          }
        }
      });

      // Also include tutors who have school course sessions in this month
      if (filterBranchId === 'all' || filterBranchId === 'main_combined') {
        monthSchoolSessions.forEach(s => {
          if (isValidId(s.main_tutor_id) && s.main_tutor_status !== 'not_needed') {
            const matched = users.find(u => isTutorMatch(s.main_tutor_id, u));
            if (matched && !candidateUserMap.has(matched.id)) {
              candidateUserMap.set(matched.id, matched);
            }
          }
          const asstList = getAssistantTutors(s);
          asstList.forEach(a => {
            if (isValidId(a.tutor_id) && a.status !== 'not_needed') {
              const matched = users.find(u => isTutorMatch(a.tutor_id, u));
              if (matched && !candidateUserMap.has(matched.id)) {
                candidateUserMap.set(matched.id, matched);
              }
            }
          });
        });
      }

      // Include users with approved expense claims in this month (only if expenses are included)
      if (includeExpenses) {
        monthExpenseClaims.forEach(c => {
          const claimBranch = c.branch_id || c.branchId || 'main';
          if (filterBranchId === 'all' || isBranchMatch(claimBranch, filterBranchId)) {
            const matched = findUserForClaim(c, users);
            if (matched) {
              if (!candidateUserMap.has(matched.id)) candidateUserMap.set(matched.id, matched);
            } else {
              const fallbackId = c.applicant_id || c.applicantId;
              const applicantName = c.applicant_name || c.applicantName || fallbackId;
              if (fallbackId && !candidateUserMap.has(fallbackId)) {
                candidateUserMap.set(fallbackId, {
                  id: fallbackId,
                  username: applicantName,
                  fullName: applicantName,
                  role: (c.applicant_role || c.applicantRole || UserRole.TUTOR) as UserRole,
                  branchId: claimBranch,
                  teachingRate: 0,
                  adminRate: 0
                });
              }
            }
          }
        });
      }
    }

    const tutorUsers = Array.from(candidateUserMap.values());

    tutorUsers.forEach(tutor => {
      const userSessions: SchoolSessionDetail[] = [];

      monthSchoolSessions.forEach(s => {
        const isMain = (isTutorMatch(s.main_tutor_id, tutor) || 
                       (s.check_in_tutor_id && isTutorMatch(s.check_in_tutor_id, tutor))) && 
                       s.main_tutor_status !== 'not_needed';

        const asstList = getAssistantTutors(s);
        const targetAsst = !isMain ? asstList.find(a => 
          isTutorMatch(a.tutor_id, tutor) && 
          a.status !== 'not_needed'
        ) : null;

        const isAsst = !isMain && !!targetAsst;

        if (isMain || isAsst) {
          const course = dbSchoolCourses.find(c => 
            String(c.id).trim() === String(s.course_id).trim() ||
            (s.course_name && String(c.course_name).trim() === String(s.course_name).trim())
          );
          const duration = Number(s.base_duration) || Number(course?.base_duration) || 1.0;
          const mealBreak = (s.meal_break_duration !== undefined && s.meal_break_duration !== null)
            ? Number(s.meal_break_duration)
            : (course?.meal_break_duration !== undefined && course?.meal_break_duration !== null ? Number(course.meal_break_duration) : 0);

          const subsidyReason = isMain
            ? (s.main_tutor_subsidy_reason || course?.main_tutor_subsidy_reason || '')
            : (targetAsst?.subsidy_reason || s.assistant_tutor_subsidy_reason || course?.assistant_tutor_subsidy_reason || '');

          // Detect monthly-salaried colleague cover session ($0)
          // STRICT RULE: ONLY when subsidyReason explicitly contains '月薪' (e.g. '月薪同事代課')
          const isMonthlyCover = Boolean(subsidyReason && subsidyReason.includes('月薪'));

          const tutorDefaultTeachingRate = Number(tutor.teachingRate) || 
                                           Number((tutor as any).teaching_rate) || 
                                           Number(user.teachingRate) || 
                                           Number((user as any).teaching_rate) || 0;

          let rate = 0;
          if (isMonthlyCover) {
            rate = 0;
          } else if (isMain) {
            if (s.main_tutor_rate !== undefined && s.main_tutor_rate !== null && Number(s.main_tutor_rate) > 0) {
              rate = Number(s.main_tutor_rate);
            } else if (course?.main_tutor_rate !== undefined && course?.main_tutor_rate !== null && Number(course.main_tutor_rate) > 0) {
              rate = Number(course.main_tutor_rate);
            } else if (tutorDefaultTeachingRate > 0) {
              rate = tutorDefaultTeachingRate;
            } else {
              rate = Number(s.main_tutor_rate || course?.main_tutor_rate || 0);
            }
          } else {
            if (targetAsst?.rate !== undefined && targetAsst?.rate !== null && Number(targetAsst.rate) > 0) {
              rate = Number(targetAsst.rate);
            } else if (s.assistant_tutor_rate !== undefined && s.assistant_tutor_rate !== null && Number(s.assistant_tutor_rate) > 0) {
              rate = Number(s.assistant_tutor_rate);
            } else if (course?.assistant_tutor_rate !== undefined && course?.assistant_tutor_rate !== null && Number(course.assistant_tutor_rate) > 0) {
              rate = Number(course.assistant_tutor_rate);
            } else if (tutorDefaultTeachingRate > 0) {
              rate = tutorDefaultTeachingRate;
            } else {
              rate = Number(targetAsst?.rate || s.assistant_tutor_rate || course?.assistant_tutor_rate || 0);
            }
          }

          const hrSub = isMonthlyCover ? 0 : (isMain 
            ? ((s.main_tutor_hour_subsidy !== undefined && s.main_tutor_hour_subsidy !== null && s.main_tutor_hour_subsidy !== '') ? Number(s.main_tutor_hour_subsidy) : Number(course?.main_tutor_hour_subsidy || 0))
            : Number(targetAsst?.hour_subsidy ?? s.assistant_tutor_hour_subsidy ?? course?.assistant_tutor_hour_subsidy ?? 0));
          const rateSub = isMonthlyCover ? 0 : (isMain 
            ? ((s.main_tutor_rate_subsidy !== undefined && s.main_tutor_rate_subsidy !== null && s.main_tutor_rate_subsidy !== '') ? Number(s.main_tutor_rate_subsidy) : Number(course?.main_tutor_rate_subsidy || 0))
            : Number(targetAsst?.rate_subsidy ?? s.assistant_tutor_rate_subsidy ?? course?.assistant_tutor_rate_subsidy ?? 0));
          const extraSub = isMonthlyCover ? 0 : (isMain 
            ? ((s.main_tutor_extra_subsidy !== undefined && s.main_tutor_extra_subsidy !== null && s.main_tutor_extra_subsidy !== '') ? Number(s.main_tutor_extra_subsidy) : Number(course?.main_tutor_extra_subsidy || 0))
            : Number(targetAsst?.extra_subsidy ?? s.assistant_tutor_extra_subsidy ?? course?.assistant_tutor_extra_subsidy ?? 0));
          
          let rawTiers = isMonthlyCover ? undefined : (isMain 
            ? (s.main_tutor_rate_tiers || course?.main_tutor_rate_tiers)
            : (targetAsst?.rate_tiers || s.assistant_tutor_rate_tiers || course?.assistant_tutor_rate_tiers));
          
          if (typeof rawTiers === 'string') {
            try {
              rawTiers = JSON.parse(rawTiers);
            } catch (e) {
              rawTiers = undefined;
            }
          }
          const rateTiers = Array.isArray(rawTiers) && rawTiers.length > 0 ? rawTiers : undefined;

          const calc = calculateTutorPayment(duration, rate, hrSub, rateSub, extraSub, mealBreak, rateTiers, subsidyReason);

          let timeBreakdown = '';
          if (calc.isMonthlyCover) {
            timeBreakdown = `月薪代課 (計薪 0h • 原課堂 ${calc.netDuration}h 不計入時薪)`;
          } else if (calc.isTiered && rateTiers && rateTiers.length > 0) {
            timeBreakdown = `分段時薪: ` + rateTiers.map(t => `${t.hours}h@$${t.rate}`).join(' + ');
            if (mealBreak > 0) {
              timeBreakdown += ` (扣除 ${mealBreak}h 膳食)`;
            }
          } else {
            timeBreakdown = `${calc.netDuration} 小時`;
            if (mealBreak > 0) {
              timeBreakdown += ` (原${duration}h - 扣除${mealBreak}h膳食)`;
            }
          }

          let subsidyNote = '';
          const totalSubAmount = round2(calc.hourSubsidyAmount + calc.extraSubsidy);
          if (calc.isMonthlyCover) {
            subsidyNote = '月薪同事代課 ($0.00)';
          } else if (totalSubAmount > 0) {
            const parts = [];
            if (calc.hourSubsidy > 0) parts.push(`+${calc.hourSubsidy}h時數補貼($${formatMoney(calc.hourSubsidyAmount)})`);
            if (calc.extraSubsidy > 0) parts.push(`+$${formatMoney(calc.extraSubsidy)}額外補貼`);
            subsidyNote = `${parts.join(', ')}${subsidyReason ? ` [原因: ${subsidyReason}]` : ''}`;
          } else if (subsidyReason) {
            subsidyNote = `[原因: ${subsidyReason}]`;
          } else {
            subsidyNote = '無';
          }

          const sStartTime = s.start_time || course?.start_time || '';
          const sEndTime = s.end_time || course?.end_time || '';
          let timeSlot = '';
          if (sStartTime && sEndTime) {
            timeSlot = `${sStartTime} - ${sEndTime}`;
          } else if (sStartTime) {
            timeSlot = sStartTime;
          }
          const timeWithHours = calc.isMonthlyCover
            ? (timeSlot ? `${timeSlot} (月薪代課 0h)` : '0 小時 (月薪代課)')
            : (timeSlot ? `${timeSlot} (${duration}h)` : `${duration} 小時`);

          userSessions.push({
            date: s.session_date || '',
            courseName: course?.course_name || s.course_name || '到校課程',
            role: isMain ? '主教' : '助教',
            startTime: sStartTime,
            endTime: sEndTime,
            timeSlot: timeSlot,
            timeWithHours: timeWithHours,
            duration: calc.isMonthlyCover ? 0 : calc.netDuration, // 0 payable hours for monthly staff cover
            baseDuration: duration,
            mealBreakDuration: mealBreak,
            rate: calc.finalRate,
            subsidies: round2(totalSubAmount),
            subsidyReason: subsidyReason,
            timeBreakdown: timeBreakdown,
            subsidyNote: subsidyNote,
            isTiered: !!calc.isTiered,
            rateTiers: rateTiers,
            totalPay: round2(calc.total),
            isMonthlyCover: !!calc.isMonthlyCover
          });
        }
      });

      // Sort user sessions chronologically by date and start time
      userSessions.sort((a, b) => {
        const dateDiff = (a.date || '').localeCompare(b.date || '');
        if (dateDiff !== 0) return dateDiff;
        return (a.startTime || '').localeCompare(b.startTime || '');
      });

      schoolSessionsByUser[tutor.id] = userSessions;
    });

    // 4. Aggregate Audit Data per Tutor
    return tutorUsers.map(tutor => {
      const rawAttList = attendanceSessionsByUser[tutor.id] || [];
      const attList = (filterBranchId === 'all' || isTutorRole)
        ? rawAttList
        : rawAttList.filter(a => isBranchMatch(a.branchId, filterBranchId));

      const rawSchList = schoolSessionsByUser[tutor.id] || [];
      const isBranchReport = !isTutorRole && filterBranchId !== 'all' && filterBranchId !== 'main_combined';
      const schList = isBranchReport ? [] : rawSchList;

      const rawExpList = expenseClaimsByUser[tutor.id] || [];
      const expList = !includeExpenses
        ? []
        : ((filterBranchId === 'all' || isTutorRole)
            ? rawExpList
            : rawExpList.filter(c => isBranchMatch((c as any).branch_id || (c as any).branchId || tutor.branchId, filterBranchId)));

      let attTeachMins = 0;
      let attTeachPay = 0;
      let attAdminMins = 0;
      let attAdminPay = 0;
      let attSundryMins = 0;
      let attSundryPay = 0;

      const teachingByBranchMap: Record<string, TutorBranchTeachingBreakdown> = {};

      attList.forEach(a => {
        if (a.category === 'ADMIN') {
          attAdminMins += a.durationMinutes;
          attAdminPay = round2(attAdminPay + a.pay);
        } else if (a.category === '雜務') {
          attSundryMins += a.durationMinutes;
          attSundryPay = round2(attSundryPay + a.pay);
        } else {
          attTeachMins += a.durationMinutes;
          attTeachPay = round2(attTeachPay + a.pay);

          const bId = a.branchId || 'main';
          const bName = a.branchName || (branches.find(b => b.id === bId)?.name || (bId === 'main' ? '總校' : (bId === 'fortress-hill' ? '炮台山分校' : bId)));
          if (!teachingByBranchMap[bId]) {
            teachingByBranchMap[bId] = {
              branchId: bId,
              branchName: bName,
              minutes: 0,
              hours: 0,
              pay: 0,
              count: 0
            };
          }
          teachingByBranchMap[bId].minutes += a.durationMinutes;
          teachingByBranchMap[bId].pay = round2(teachingByBranchMap[bId].pay + a.pay);
          teachingByBranchMap[bId].count += 1;
        }
      });

      const teachingBranchesBreakdown = Object.values(teachingByBranchMap).map(tb => ({
        ...tb,
        hours: Number((tb.minutes / 60).toFixed(1)),
        pay: round2(tb.pay)
      }));

      const attTotalMins = attTeachMins + attAdminMins + attSundryMins;
      const attTotalPay = round2(attTeachPay + attAdminPay + attSundryPay);

      let schPay = 0;
      let schMins = 0;
      let schSubsidies = 0;

      schList.forEach(s => {
        schPay = round2(schPay + s.totalPay);
        schMins += (s.duration * 60);
        schSubsidies = round2(schSubsidies + s.subsidies);
      });

      let expAmount = 0;
      expList.forEach(e => {
        expAmount = round2(expAmount + e.amount);
      });

      // Build summary text for segmented calculations and subsidy reasons
      const summaryParts: string[] = [];

      schList.forEach(s => {
        if (s.isMonthlyCover) {
          summaryParts.push(`${s.date} [${s.courseName}] 月薪同事代課 ($0.00 • 不計入時薪工時)`);
        } else if (s.isTiered) {
          summaryParts.push(`${s.date} [${s.courseName}] ${s.timeBreakdown}`);
        } else if (s.mealBreakDuration > 0) {
          summaryParts.push(`${s.date} [${s.courseName}] 扣除 ${s.mealBreakDuration}h 膳食`);
        }
        if (!s.isMonthlyCover && (s.subsidies > 0 || s.subsidyReason)) {
          summaryParts.push(`${s.date} [${s.courseName}] 補貼 $${formatMoney(s.subsidies)}${s.subsidyReason ? ` (原因: ${s.subsidyReason})` : ''}`);
        }
      });

      attList.forEach(a => {
        if (a.lunchMinutes > 0) {
          summaryParts.push(`${a.date} [簽到] 扣除 ${a.lunchMinutes}分鐘午休`);
        }
      });

      if (includeExpenses) {
        expList.forEach(e => {
          summaryParts.push(`[費用報銷] ${e.title} ($${formatMoney(e.amount)})`);
        });
      }

      const segmentedAndSubsidySummary = summaryParts.length > 0
        ? summaryParts.join('； ')
        : '標準時薪計算 (無特別分段/補貼)';

      // For branch role, showSchoolCourseSalary is false.
      // If it's a branch independent report, school course salary is not included.
      const combinedPay = (showSchoolCourseSalary && !isBranchReport) 
        ? round2(attTotalPay + schPay + (includeExpenses ? expAmount : 0)) 
        : round2(includeExpenses ? (attTotalPay + expAmount) : attTotalPay);

      return {
        user: tutor,
        tutorId: tutor.tutorId || '---',
        fullName: tutor.fullName || tutor.username,
        username: tutor.username,
        attendanceTeachingMins: attTeachMins,
        attendanceTeachingPay: attTeachPay,
        teachingBranchesBreakdown,
        attendanceAdminMins: attAdminMins,
        attendanceAdminPay: attAdminPay,
        attendanceSundryMins: attSundryMins,
        attendanceSundryPay: attSundryPay,
        attendanceTotalMins: attTotalMins,
        attendanceTotalPay: attTotalPay,
        attendanceSessions: attList,
        schoolCourseCount: schList.length,
        schoolCourseMins: isBranchReport ? 0 : schMins,
        schoolCoursePay: isBranchReport ? 0 : schPay,
        schoolCourseSubsidies: isBranchReport ? 0 : schSubsidies,
        schoolCourseSessions: schList,
        expenseClaimCount: expList.length,
        expenseClaimAmount: expAmount,
        expenseClaims: expList,
        segmentedAndSubsidySummary,
        combinedPay
      };
    }).sort((a, b) => b.combinedPay - a.combinedPay);
  };

  // Main list for current screen
  const tutorAuditList = useMemo<TutorAuditData[]>(() => {
    return computeAuditList(selectedBranchId);
  }, [isSystemAdmin, isBranchRole, isTutorRole, selectedBranchId, showSchoolCourseSalary, user, users, dbAttendanceLogs, dbSchoolSessions, dbSchoolCourses, dbExpenseClaims, selectedMonth]);

  // Comprehensive list (all branches) used for independent School Courses & Expense Claims PDF exports
  const allTutorsAuditList = useMemo<TutorAuditData[]>(() => {
    return computeAuditList('all');
  }, [isSystemAdmin, isBranchRole, isTutorRole, showSchoolCourseSalary, user, users, dbAttendanceLogs, dbSchoolSessions, dbSchoolCourses, dbExpenseClaims, selectedMonth]);

  // Branch-specific list for independent Branch PDF export
  const branchExportAuditList = useMemo<TutorAuditData[]>(() => {
    return computeAuditList(exportBranchId, exportBranchIncludeExpenses);
  }, [isSystemAdmin, isBranchRole, isTutorRole, exportBranchId, exportBranchIncludeExpenses, showSchoolCourseSalary, user, users, dbAttendanceLogs, dbSchoolSessions, dbSchoolCourses, dbExpenseClaims, selectedMonth]);

  // Flattened and sorted school course sessions for independent School Courses PDF report
  const allSchoolSessions = useMemo(() => {
    const list: (SchoolSessionDetail & { tutorId: string; tutorName: string })[] = [];
    allTutorsAuditList.forEach(t => {
      (t.schoolCourseSessions || []).forEach(s => {
        list.push({
          ...s,
          tutorId: t.tutorId,
          tutorName: t.fullName
        });
      });
    });
    return list.sort((a, b) => {
      const dateDiff = (a.date || '').localeCompare(b.date || '');
      if (dateDiff !== 0) return dateDiff;
      return (a.startTime || '').localeCompare(b.startTime || '');
    });
  }, [allTutorsAuditList]);

  const schoolTutorsSummary = useMemo(() => {
    return allTutorsAuditList
      .filter(t => (t.schoolCourseSessions || []).length > 0)
      .map(t => {
        const mainCount = t.schoolCourseSessions.filter(s => s.role === '主教').length;
        const asstCount = t.schoolCourseSessions.filter(s => s.role === '助教').length;
        const totalHours = Number((t.schoolCourseMins / 60).toFixed(1));
        return {
          userId: t.user.id,
          tutorId: t.tutorId,
          fullName: t.fullName,
          mainCount,
          asstCount,
          totalSessions: t.schoolCourseCount,
          totalHours,
          totalSubsidies: round2(t.schoolCourseSubsidies),
          totalPay: round2(t.schoolCoursePay)
        };
      })
      .sort((a, b) => b.totalPay - a.totalPay);
  }, [allTutorsAuditList]);

  const totalSchoolSessionsCount = useMemo(() => allSchoolSessions.length, [allSchoolSessions]);
  const totalSchoolHours = useMemo(() => Number(allSchoolSessions.reduce((acc, s) => acc + (s.duration || 0), 0).toFixed(1)), [allSchoolSessions]);
  const totalSchoolBasePay = useMemo(() => round2(allSchoolSessions.reduce((acc, s) => acc + ((s.totalPay || 0) - (s.subsidies || 0)), 0)), [allSchoolSessions]);
  const totalSchoolSubsidies = useMemo(() => round2(allSchoolSessions.reduce((acc, s) => acc + (s.subsidies || 0), 0)), [allSchoolSessions]);
  const totalSchoolGrandPay = useMemo(() => round2(allSchoolSessions.reduce((acc, s) => acc + (s.totalPay || 0), 0)), [allSchoolSessions]);

  // Flattened and sorted expense claims for independent Expense Claims PDF report
  const allExpenseClaims = useMemo(() => {
    const list: (ExpenseClaimDetail & { tutorId: string; tutorName: string })[] = [];
    allTutorsAuditList.forEach(t => {
      (t.expenseClaims || []).forEach(c => {
        list.push({
          ...c,
          tutorId: t.tutorId,
          tutorName: t.fullName
        });
      });
    });
    return list.sort((a, b) => {
      const dateA = (a.createdAt || a.reviewedAt || '').split('T')[0].split(' ')[0];
      const dateB = (b.createdAt || b.reviewedAt || '').split('T')[0].split(' ')[0];
      const diff = dateA.localeCompare(dateB);
      if (diff !== 0) return diff;
      return (a.claimNumber || a.id).localeCompare(b.claimNumber || b.id);
    });
  }, [allTutorsAuditList]);

  const expenseTutorsSummary = useMemo(() => {
    return allTutorsAuditList
      .filter(t => (t.expenseClaims || []).length > 0)
      .map(t => {
        return {
          userId: t.user.id,
          tutorId: t.tutorId,
          fullName: t.fullName,
          claimsCount: t.expenseClaims.length,
          totalAmount: round2(t.expenseClaimAmount),
          settlementNote: '已併入當月薪資發放'
        };
      })
      .sort((a, b) => b.totalAmount - a.totalAmount);
  }, [allTutorsAuditList]);

  const totalExpenseClaimsCount = useMemo(() => allExpenseClaims.length, [allExpenseClaims]);
  const totalExpenseAmount = useMemo(() => round2(allExpenseClaims.reduce((acc, c) => acc + (c.amount || 0), 0)), [allExpenseClaims]);
  const totalExpenseTutorsCount = useMemo(() => expenseTutorsSummary.length, [expenseTutorsSummary]);

  // Totals for Branch Independent Export
  const branchExportTotalAuditBudget = useMemo(() => round2(branchExportAuditList.reduce((acc, curr) => acc + curr.combinedPay, 0)), [branchExportAuditList]);
  const branchExportTotalAttendanceBudget = useMemo(() => round2(branchExportAuditList.reduce((acc, curr) => acc + curr.attendanceTotalPay, 0)), [branchExportAuditList]);
  const branchExportTotalTeachPay = useMemo(() => round2(branchExportAuditList.reduce((acc, curr) => acc + curr.attendanceTeachingPay, 0)), [branchExportAuditList]);
  const branchExportTotalTeachHours = useMemo(() => Number((branchExportAuditList.reduce((acc, curr) => acc + curr.attendanceTeachingMins, 0) / 60).toFixed(1)), [branchExportAuditList]);
  const branchExportTotalAdminPay = useMemo(() => round2(branchExportAuditList.reduce((acc, curr) => acc + curr.attendanceAdminPay, 0)), [branchExportAuditList]);
  const branchExportTotalAdminHours = useMemo(() => Number((branchExportAuditList.reduce((acc, curr) => acc + curr.attendanceAdminMins, 0) / 60).toFixed(1)), [branchExportAuditList]);
  const branchExportTotalSundryPay = useMemo(() => round2(branchExportAuditList.reduce((acc, curr) => acc + curr.attendanceSundryPay, 0)), [branchExportAuditList]);
  const branchExportTotalSundryHours = useMemo(() => Number((branchExportAuditList.reduce((acc, curr) => acc + curr.attendanceSundryMins, 0) / 60).toFixed(1)), [branchExportAuditList]);
  const branchExportTotalPayableTutors = useMemo(() => branchExportAuditList.filter(t => round2(t.attendanceTotalPay) > 0 || t.attendanceSessions.length > 0).length, [branchExportAuditList]);

  // Filtered List for UI
  const filteredAuditList = useMemo(() => {
    return tutorAuditList.filter(item => {
      if (onlyPayable && round2(item.combinedPay) <= 0) {
        return false;
      }
      if (searchQuery.trim()) {
        const q = searchQuery.toLowerCase();
        const nameMatch = item.fullName.toLowerCase().includes(q) || item.username.toLowerCase().includes(q);
        const idMatch = item.tutorId.toLowerCase().includes(q);
        return nameMatch || idMatch;
      }
      return true;
    });
  }, [tutorAuditList, onlyPayable, searchQuery]);

  // Totals for header summary
  const totalAuditBudget = useMemo(() => round2(tutorAuditList.reduce((acc, t) => acc + t.combinedPay, 0)), [tutorAuditList]);
  const totalPayableTutors = useMemo(() => tutorAuditList.filter(t => round2(t.combinedPay) > 0).length, [tutorAuditList]);
  const totalAttendanceBudget = useMemo(() => round2(tutorAuditList.reduce((acc, t) => acc + t.attendanceTotalPay, 0)), [tutorAuditList]);
  const totalSchoolBudget = useMemo(() => round2(tutorAuditList.reduce((acc, t) => acc + t.schoolCoursePay, 0)), [tutorAuditList]);
  const totalExpenseBudget = useMemo(() => round2(tutorAuditList.reduce((acc, t) => acc + t.expenseClaimAmount, 0)), [tutorAuditList]);

  // Totals for All-Tutors (Full Comprehensive Report Export)
  const allTutorsTotalAuditBudget = useMemo(() => round2(allTutorsAuditList.reduce((acc, t) => acc + t.combinedPay, 0)), [allTutorsAuditList]);
  const allTutorsTotalPayableTutors = useMemo(() => allTutorsAuditList.filter(t => round2(t.combinedPay) > 0).length, [allTutorsAuditList]);
  const allTutorsTotalAttendanceBudget = useMemo(() => round2(allTutorsAuditList.reduce((acc, t) => acc + t.attendanceTotalPay, 0)), [allTutorsAuditList]);
  const allTutorsTotalSchoolBudget = useMemo(() => round2(allTutorsAuditList.reduce((acc, t) => acc + t.schoolCoursePay, 0)), [allTutorsAuditList]);
  const allTutorsTotalExpenseBudget = useMemo(() => round2(allTutorsAuditList.reduce((acc, t) => acc + t.expenseClaimAmount, 0)), [allTutorsAuditList]);

  // Export Excel
  const handleExportExcel = () => {
    try {
      const wb = XLSX.utils.book_new();
      const baseSourceList = (selectedBranchId === 'all' || isMaster) ? allTutorsAuditList : tutorAuditList;
      const exportList = onlyPayable ? baseSourceList.filter(t => round2(t.combinedPay) > 0) : baseSourceList;

      // Sheet 1: Audit Summary
      const summaryHeaders = [
        "導師編號", "導師全名", "帳號",
        "各分校上課出勤明細", "上課總時數", "上課薪金 (HK$)",
        "ADMIN時數", "ADMIN薪金 (HK$)",
        "雜務時數", "雜務薪金 (HK$)",
        "員工簽到總時數", "簽到總薪金 (HK$)",
        "到校課程總堂數", "到校課程總時數", "到校薪金 (HK$)",
        "報銷項目數量", "報銷金額 (HK$)",
        "本月應發總金額 (HK$)"
      ];

      const summaryRows = exportList.map(t => {
        const teachingBreakdownStr = t.teachingBranchesBreakdown.length > 0
          ? t.teachingBranchesBreakdown.map(b => `${b.branchName}: ${b.hours}h ($${formatMoney(b.pay)})`).join('; ')
          : '無';

        return [
          t.tutorId,
          t.fullName,
          t.username,
          teachingBreakdownStr,
          `${(t.attendanceTeachingMins / 60).toFixed(1)} 小時`,
          `$${formatMoney(t.attendanceTeachingPay)}`,
          `${(t.attendanceAdminMins / 60).toFixed(1)} 小時`,
          `$${formatMoney(t.attendanceAdminPay)}`,
          `${(t.attendanceSundryMins / 60).toFixed(1)} 小時`,
          `$${formatMoney(t.attendanceSundryPay)}`,
          `${(t.attendanceTotalMins / 60).toFixed(1)} 小時`,
          `$${formatMoney(t.attendanceTotalPay)}`,
          `${t.schoolCourseCount} 堂`,
          `${(t.schoolCourseMins / 60).toFixed(1)} 小時`,
          `$${formatMoney(t.schoolCoursePay)}`,
          `${t.expenseClaimCount} 項`,
          `$${formatMoney(t.expenseClaimAmount)}`,
          `HK$ ${formatMoney(t.combinedPay)}`
        ];
      });

      // Add Grand Total row
      const expTeachBudget = round2(exportList.reduce((a, b) => a + b.attendanceTeachingPay, 0));
      const expAdminBudget = round2(exportList.reduce((a, b) => a + b.attendanceAdminPay, 0));
      const expSundryBudget = round2(exportList.reduce((a, b) => a + b.attendanceSundryPay, 0));
      const expAttBudget = round2(exportList.reduce((a, b) => a + b.attendanceTotalPay, 0));
      const expSchBudget = round2(exportList.reduce((a, b) => a + b.schoolCoursePay, 0));
      const expClaimBudget = round2(exportList.reduce((a, b) => a + b.expenseClaimAmount, 0));
      const expTotalBudget = round2(exportList.reduce((a, b) => a + b.combinedPay, 0));

      summaryRows.push([
        "總計", "全體導師", "---",
        "---",
        `${(exportList.reduce((a, b) => a + b.attendanceTeachingMins, 0) / 60).toFixed(1)} 小時`,
        `$${formatMoney(expTeachBudget)}`,
        `${(exportList.reduce((a, b) => a + b.attendanceAdminMins, 0) / 60).toFixed(1)} 小時`,
        `$${formatMoney(expAdminBudget)}`,
        `${(exportList.reduce((a, b) => a + b.attendanceSundryMins, 0) / 60).toFixed(1)} 小時`,
        `$${formatMoney(expSundryBudget)}`,
        `${(exportList.reduce((a, b) => a + b.attendanceTotalMins, 0) / 60).toFixed(1)} 小時`,
        `$${formatMoney(expAttBudget)}`,
        `${exportList.reduce((a, b) => a + b.schoolCourseCount, 0)} 堂`,
        `${(exportList.reduce((a, b) => a + b.schoolCourseMins, 0) / 60).toFixed(1)} 小時`,
        `$${formatMoney(expSchBudget)}`,
        `${exportList.reduce((a, b) => a + b.expenseClaimCount, 0)} 項`,
        `$${formatMoney(expClaimBudget)}`,
        `HK$ ${formatMoney(expTotalBudget)}`
      ]);

      const wsSummary = XLSX.utils.aoa_to_sheet([summaryHeaders, ...summaryRows]);
      XLSX.utils.book_append_sheet(wb, wsSummary, "月度審計總覽");

      // Sheet 2: Attendance Details
      const attHeaders = ["導師編號", "導師全名", "日期", "打卡分校", "工作目的", "類別", "時薪 ($/h)", "簽到時間", "簽退時間", "午休扣減 (分鐘)", "淨工時", "工時與分段計算說明", "估算薪金 (HK$)"];
      const attRows: any[][] = [];

      exportList.forEach(t => {
        t.attendanceSessions.forEach(s => {
          attRows.push([
            t.tutorId,
            t.fullName,
            s.date,
            s.branchName || '總校',
            s.purpose,
            s.category,
            `$${s.rate}`,
            s.inTime,
            s.outTime,
            s.lunchMinutes || 0,
            `${s.durationMinutes} 分鐘`,
            s.timeBreakdown,
            `HK$ ${formatMoney(s.pay)}`
          ]);
        });
      });

      const wsAtt = XLSX.utils.aoa_to_sheet([attHeaders, ...attRows]);
      XLSX.utils.book_append_sheet(wb, wsAtt, "全體簽到明細");

      // Sheet 3: School Course Details
      const schHeaders = ["導師編號", "導師全名", "日期", "到校課程名稱", "角色", "上課時間 (時數)", "課堂原時數", "膳食扣減", "淨時數", "時薪 / 分段時薪", "分段時間計算說明", "補貼金額 ($)", "補貼原因", "堂數薪金 (HK$)"];
      const schRows: any[][] = [];

      exportList.forEach(t => {
        t.schoolCourseSessions.forEach(s => {
          schRows.push([
            t.tutorId,
            t.fullName,
            s.date,
            s.courseName,
            s.role,
            s.timeWithHours || `${s.duration}h`,
            `${s.baseDuration} 小時`,
            `${s.mealBreakDuration} 小時`,
            `${s.duration} 小時`,
            s.isMonthlyCover ? '$0.00 (月薪代課)' : (s.isTiered ? '分段時薪' : `$${formatMoney(s.rate)}`),
            s.timeBreakdown,
            `$${formatMoney(s.subsidies)}`,
            s.subsidyReason || (s.isMonthlyCover ? '月薪同事代課' : '無'),
            `HK$ ${formatMoney(s.totalPay)}`
          ]);
        });
      });

      const wsSch = XLSX.utils.aoa_to_sheet([schHeaders, ...schRows]);
      XLSX.utils.book_append_sheet(wb, wsSch, "全體到校明細");

      // Sheet 4: Expense Claims Details
      const expHeaders = ["導師編號", "導師全名", "報銷編號", "申請日期", "費用項目", "類別", "報銷金額 (HK$)", "狀態", "發放說明"];
      const expRows: any[][] = [];

      exportList.forEach(t => {
        t.expenseClaims.forEach(c => {
          expRows.push([
            t.tutorId,
            t.fullName,
            c.claimNumber,
            c.createdAt ? c.createdAt.split('T')[0].split(' ')[0] : '-',
            c.title,
            c.category,
            `HK$ ${formatMoney(c.amount)}`,
            c.status === 'claimed' ? '已支薪' : '已核准',
            '已併入當月薪資一同發放'
          ]);
        });
      });

      const wsExp = XLSX.utils.aoa_to_sheet([expHeaders, ...expRows]);
      XLSX.utils.book_append_sheet(wb, wsExp, "費用報銷明細");

      // Individual Sheet Per Employee
      const usedSheetNames = new Set<string>(["月度審計總覽", "全體簽到明細", "全體到校明細", "費用報銷明細"]);

      exportList.forEach(t => {
        let rawName = `${t.tutorId || '導師'}-${t.fullName || t.username}`.replace(/[\\/?*:[\]]/g, '').trim();
        if (!rawName) rawName = '導師對帳單';
        let sheetName = rawName.substring(0, 31);
        
        let counter = 1;
        while (usedSheetNames.has(sheetName)) {
          const suffix = `_${counter}`;
          sheetName = rawName.substring(0, 31 - suffix.length) + suffix;
          counter++;
        }
        usedSheetNames.add(sheetName);

        const empRows: any[][] = [];
        empRows.push(["ICanCode Limited - 導師個人薪資與打卡對帳單"]);
        empRows.push(["審計月份:", selectedMonth, "", "產出日期:", new Date().toLocaleDateString('zh-HK')]);
        empRows.push([]);

        empRows.push(["導師編號:", t.tutorId, "導師全名:", t.fullName, "帳號:", `@${t.username}`]);
        empRows.push([
          "今月應發總金額:",
          `HK$ ${formatMoney(t.combinedPay)}`,
          "簽到薪金:",
          `HK$ ${formatMoney(t.attendanceTotalPay)}`,
          "到校薪金:",
          `HK$ ${formatMoney(t.schoolCoursePay)}`,
          "費用報銷:",
          `HK$ ${formatMoney(t.expenseClaimAmount)}`
        ]);
        empRows.push([]);

        // Work Breakdown Summary
        const tbStr = t.teachingBranchesBreakdown.length > 0
          ? t.teachingBranchesBreakdown.map(b => `${b.branchName}上課: ${b.hours}h ($${formatMoney(b.pay)})`).join(', ')
          : '無上課打卡';
        const adminStr = t.attendanceAdminMins > 0 ? `ADMIN: ${(t.attendanceAdminMins / 60).toFixed(1)}h ($${formatMoney(t.attendanceAdminPay)})` : '無ADMIN';
        const sundryStr = t.attendanceSundryMins > 0 ? `雜務: ${(t.attendanceSundryMins / 60).toFixed(1)}h ($${formatMoney(t.attendanceSundryPay)})` : '無雜務';
        
        empRows.push(["工作與分校拆解:", tbStr, "", adminStr, "", sundryStr]);
        empRows.push([]);

        // Attendance Table
        empRows.push([
          "1. 員工簽到打卡記錄",
          `共 ${t.attendanceSessions.length} 次`,
          "",
          `總工時: ${(t.attendanceTotalMins / 60).toFixed(1)} 小時`,
          "",
          `簽到薪金: HK$ ${formatMoney(t.attendanceTotalPay)}`
        ]);
        empRows.push(["日期", "打卡分校", "工作目的 / 說明", "類別", "時薪 ($/h)", "簽到時間", "簽退時間", "工時與分段計算", "小計薪金 (HK$)"]);

        if (t.attendanceSessions.length > 0) {
          t.attendanceSessions.forEach(s => {
            empRows.push([
              s.date,
              s.branchName || '總校',
              s.purpose,
              s.category,
              `$${s.rate}`,
              s.inTime,
              s.outTime,
              s.timeBreakdown,
              `HK$ ${formatMoney(s.pay)}`
            ]);
          });
        } else {
          empRows.push(["本月無員工簽到打卡紀錄"]);
        }

        empRows.push([]);

        // School Course Table
        empRows.push([
          "2. 到校課程派遣記錄",
          `共 ${t.schoolCourseCount} 堂`,
          "",
          `到校時數: ${(t.schoolCourseMins / 60).toFixed(1)} 小時`,
          "",
          `到校薪金: HK$ ${formatMoney(t.schoolCoursePay)}`
        ]);
        empRows.push(["日期", "到校課程名稱", "角色", "上課時間 (時數)", "課堂時數與分段計算", "時薪 ($/h)", "補貼額與原因", "堂數薪金 (HK$)"]);

        if (t.schoolCourseSessions.length > 0) {
          t.schoolCourseSessions.forEach(s => {
            empRows.push([
              s.date,
              s.courseName,
              s.role,
              s.timeWithHours || `${s.duration}h`,
              s.timeBreakdown,
              s.isTiered ? '分段時薪' : `$${formatMoney(s.rate)}`,
              s.subsidyNote,
              `HK$ ${formatMoney(s.totalPay)}`
            ]);
          });
        } else {
          empRows.push(["本月無到校課程派遣紀錄"]);
        }

        empRows.push([]);

        // Expense Claims Table
        empRows.push([
          "3. 費用報銷項目記錄",
          `共 ${t.expenseClaimCount} 項`,
          "",
          `報銷總額: HK$ ${formatMoney(t.expenseClaimAmount)}`
        ]);
        empRows.push(["報銷編號", "申請日期", "費用名稱 / 項目", "類別", "報銷金額 (HK$)", "發放方式備註"]);

        if (t.expenseClaims.length > 0) {
          t.expenseClaims.forEach(c => {
            empRows.push([
              c.claimNumber,
              c.createdAt ? c.createdAt.split('T')[0].split(' ')[0] : '-',
              c.title,
              c.category,
              `HK$ ${formatMoney(c.amount)}`,
              '已併入月度薪資發放'
            ]);
          });
        } else {
          empRows.push(["本月無費用報銷紀錄"]);
        }

        empRows.push([]);
        empRows.push(["【核對與簽署資料】"]);
        empRows.push(["僱員簽名: ____________________________", "僱主簽名: ____________________________"]);
        empRows.push(["核對人員: ____________________________", "薪酬支付支票號碼: ____________________________"]);
        empRows.push(["支票簽發日期: ______________________", "現金支票簽名: ___________________________________"]);
        empRows.push(["備註: ___________________________________"]);

        const wsEmp = XLSX.utils.aoa_to_sheet(empRows);
        XLSX.utils.book_append_sheet(wb, wsEmp, sheetName);
      });

      const fileName = `ICanCode_月度薪資與打卡審計報告_${selectedMonth}.xlsx`;
      XLSX.writeFile(wb, fileName);
      notify(`已成功匯出 Excel 審計報告：${fileName}`, 'success');
    } catch (err: any) {
      console.error(err);
      notify('匯出 Excel 失敗', 'error');
    }
  };

  // Helper for Summary Overview Pagination (Prioritizes single-page up to 12 tutors)
  const paginateSummaryList = (tutors: TutorAuditData[]) => {
    if (tutors.length <= 12) {
      return [{
        pageIndex: 0,
        totalPages: 1,
        tutors,
        isFirstPage: true,
        isLastPage: true
      }];
    }

    const pages: { tutors: TutorAuditData[]; isFirstPage: boolean; isLastPage: boolean }[] = [];
    let idx = 0;
    let pIdx = 0;

    while (idx < tutors.length) {
      const isFirst = pIdx === 0;
      const remaining = tutors.length - idx;
      const isLastCandidate = isFirst ? (remaining <= 10) : (remaining <= 12);
      const capacity = isFirst ? (isLastCandidate ? 10 : 13) : (isLastCandidate ? 12 : 16);

      const take = Math.min(capacity, tutors.length - idx);
      const slice = tutors.slice(idx, idx + take);
      idx += take;
      const isLast = idx >= tutors.length;

      pages.push({
        tutors: slice,
        isFirstPage: isFirst,
        isLastPage: isLast
      });
      pIdx++;
    }

    return pages.map((p, i) => ({
      ...p,
      pageIndex: i,
      totalPages: pages.length
    }));
  };

  // Helper for Individual Tutor Audit Statement Multi-Page Pagination (Prioritizes single page up to 18 rows)
  interface TutorPageStructure {
    pageIndex: number;
    totalPages: number;
    isFirstPage: boolean;
    isLastPage: boolean;
    attendanceSlice?: {
      sessions: AttendanceSessionDetail[];
      isContinued: boolean;
      showEmpty?: boolean;
    };
    schoolSlice?: {
      sessions: SchoolSessionDetail[];
      isContinued: boolean;
      showEmpty?: boolean;
    };
    expenseSlice?: {
      claims: ExpenseClaimDetail[];
      isContinued: boolean;
      showEmpty?: boolean;
    };
    showSignatures: boolean;
  }

  const paginateTutorData = (
    tutor: TutorAuditData,
    options?: { includeSchool?: boolean; includeExpenses?: boolean }
  ): TutorPageStructure[] => {
    const includeSchool = options?.includeSchool ?? true;
    const includeExpenses = options?.includeExpenses ?? true;

    const attList = [...(tutor.attendanceSessions || [])].sort((a, b) => {
      const dateDiff = (a.date || '').localeCompare(b.date || '');
      if (dateDiff !== 0) return dateDiff;
      return (a.inTime || '').localeCompare(b.inTime || '');
    });
    const schList = includeSchool ? [...(tutor.schoolCourseSessions || [])].sort((a, b) => {
      const dateDiff = (a.date || '').localeCompare(b.date || '');
      if (dateDiff !== 0) return dateDiff;
      return (a.startTime || '').localeCompare(b.startTime || '');
    }) : [];
    const expList = includeExpenses ? [...(tutor.expenseClaims || [])].sort((a, b) => {
      const dateA = (a.createdAt || a.reviewedAt || '').split('T')[0].split(' ')[0];
      const dateB = (b.createdAt || b.reviewedAt || '').split('T')[0].split(' ')[0];
      const diff = dateA.localeCompare(dateB);
      if (diff !== 0) return diff;
      return (a.claimNumber || a.id).localeCompare(b.claimNumber || b.id);
    }) : [];
    const totalRows = attList.length + schList.length + expList.length;

    // Single Page if compact enough to fit nicely with signature block (up to 18 rows)
    if (totalRows <= 18) {
      return [{
        pageIndex: 0,
        totalPages: 1,
        isFirstPage: true,
        isLastPage: true,
        attendanceSlice: { sessions: attList, isContinued: false, showEmpty: attList.length === 0 },
        schoolSlice: includeSchool ? { sessions: schList, isContinued: false, showEmpty: schList.length === 0 } : undefined,
        expenseSlice: includeExpenses ? { claims: expList, isContinued: false, showEmpty: expList.length === 0 } : undefined,
        showSignatures: true
      }];
    }

    // Multi-page distribution (only when extra long)
    const pages: Omit<TutorPageStructure, 'pageIndex' | 'totalPages'>[] = [];
    let attIdx = 0;
    let schIdx = 0;
    let expIdx = 0;
    let pageNum = 0;

    while (attIdx < attList.length || schIdx < schList.length || expIdx < expList.length || pages.length === 0) {
      const isFirst = pageNum === 0;
      const remainingCount = (attList.length - attIdx) + (schList.length - schIdx) + (expList.length - expIdx);
      
      const maxCapacityWithoutSig = isFirst ? 22 : 28;
      const maxCapacityWithSig = isFirst ? 18 : 22;
      const canBeLastPage = remainingCount <= maxCapacityWithSig;
      const capacity = canBeLastPage ? maxCapacityWithSig : maxCapacityWithoutSig;

      let spaceLeft = capacity;

      let pageAtt: AttendanceSessionDetail[] | undefined;
      let pageAttContinued = false;
      let pageAttEmpty = false;

      let pageSch: SchoolSessionDetail[] | undefined;
      let pageSchContinued = false;
      let pageSchEmpty = false;

      let pageExp: ExpenseClaimDetail[] | undefined;
      let pageExpContinued = false;
      let pageExpEmpty = false;

      // 1. Attendance
      if (attIdx < attList.length) {
        pageAttContinued = attIdx > 0;
        const take = Math.min(spaceLeft - (pageAttContinued ? 1 : 2), attList.length - attIdx);
        if (take > 0) {
          pageAtt = attList.slice(attIdx, attIdx + take);
          attIdx += take;
          spaceLeft -= (take + 1);
        }
      } else if (attList.length === 0 && isFirst) {
        pageAttEmpty = true;
        spaceLeft -= 1;
      }

      // 2. School Courses
      if (includeSchool) {
        if (attIdx >= attList.length && spaceLeft > 2 && schIdx < schList.length) {
          pageSchContinued = schIdx > 0;
          const take = Math.min(spaceLeft - 2, schList.length - schIdx);
          if (take > 0) {
            pageSch = schList.slice(schIdx, schIdx + take);
            schIdx += take;
            spaceLeft -= (take + 1);
          }
        } else if (schList.length === 0 && isFirst && attIdx >= attList.length) {
          pageSchEmpty = true;
          spaceLeft -= 1;
        }
      }

      // 3. Expenses
      if (includeExpenses) {
        if (attIdx >= attList.length && (!includeSchool || schIdx >= schList.length) && spaceLeft > 2 && expIdx < expList.length) {
          pageExpContinued = expIdx > 0;
          const take = Math.min(spaceLeft - 2, expList.length - expIdx);
          if (take > 0) {
            pageExp = expList.slice(expIdx, expIdx + take);
            expIdx += take;
            spaceLeft -= (take + 1);
          }
        } else if (expList.length === 0 && isFirst && attIdx >= attList.length && (!includeSchool || schIdx >= schList.length)) {
          pageExpEmpty = true;
          spaceLeft -= 1;
        }
      }

      const allDone = attIdx >= attList.length && 
                      (!includeSchool || schIdx >= schList.length) && 
                      (!includeExpenses || expIdx >= expList.length);

      pages.push({
        isFirstPage: isFirst,
        isLastPage: allDone,
        attendanceSlice: pageAtt || pageAttEmpty ? { sessions: pageAtt || [], isContinued: pageAttContinued, showEmpty: pageAttEmpty } : undefined,
        schoolSlice: includeSchool && (pageSch || pageSchEmpty) ? { sessions: pageSch || [], isContinued: pageSchContinued, showEmpty: pageSchEmpty } : undefined,
        expenseSlice: includeExpenses && (pageExp || pageExpEmpty) ? { claims: pageExp || [], isContinued: pageExpContinued, showEmpty: pageExpEmpty } : undefined,
        showSignatures: allDone
      });

      pageNum++;
      if (pageNum > 12) break; // Safeguard against infinite loop
    }

    return pages.map((p, idx) => ({
      ...p,
      pageIndex: idx,
      totalPages: pages.length
    }));
  };

  // Helper for Individual Tutor School Courses Audit Multi-Page Pagination
  interface TutorSchoolCoursePageStructure {
    pageIndex: number;
    totalPages: number;
    isFirstPage: boolean;
    isLastPage: boolean;
    sessions: SchoolSessionDetail[];
    showSignatures: boolean;
  }

  const paginateTutorSchoolCourses = (
    sessions: SchoolSessionDetail[]
  ): TutorSchoolCoursePageStructure[] => {
    const sorted = [...(sessions || [])].sort((a, b) => {
      const dateDiff = (a.date || '').localeCompare(b.date || '');
      if (dateDiff !== 0) return dateDiff;
      return (a.startTime || '').localeCompare(b.startTime || '');
    });

    if (sorted.length === 0) {
      return [{
        pageIndex: 0,
        totalPages: 1,
        isFirstPage: true,
        isLastPage: true,
        sessions: [],
        showSignatures: true
      }];
    }

    if (sorted.length <= 15) {
      return [{
        pageIndex: 0,
        totalPages: 1,
        isFirstPage: true,
        isLastPage: true,
        sessions: sorted,
        showSignatures: true
      }];
    }

    const pages: Omit<TutorSchoolCoursePageStructure, 'pageIndex' | 'totalPages'>[] = [];
    let sessIdx = 0;
    let pageNum = 0;

    while (sessIdx < sorted.length) {
      const isFirst = pageNum === 0;
      const remaining = sorted.length - sessIdx;
      // First page includes tutor metric stats card. With signature it fits ~14. Without ~18.
      // Continuation pages have compact header. With signature ~20. Without ~24.
      const capacityWithSig = isFirst ? 14 : 20;
      const capacityWithoutSig = isFirst ? 18 : 24;

      const canBeLast = remaining <= capacityWithSig;
      const capacity = canBeLast ? capacityWithSig : capacityWithoutSig;
      const take = Math.min(capacity, remaining);

      pages.push({
        isFirstPage: isFirst,
        isLastPage: canBeLast,
        sessions: sorted.slice(sessIdx, sessIdx + take),
        showSignatures: canBeLast
      });

      sessIdx += take;
      pageNum++;
      if (pageNum > 30) break;
    }

    return pages.map((p, idx) => ({
      ...p,
      pageIndex: idx,
      totalPages: pages.length
    }));
  };

  // Helper for Individual Tutor Expense Claims Audit Multi-Page Pagination
  interface TutorExpenseClaimPageStructure {
    pageIndex: number;
    totalPages: number;
    isFirstPage: boolean;
    isLastPage: boolean;
    claims: ExpenseClaimDetail[];
    showSignatures: boolean;
  }

  const paginateTutorExpenseClaims = (
    claims: ExpenseClaimDetail[]
  ): TutorExpenseClaimPageStructure[] => {
    const sorted = [...(claims || [])].sort((a, b) => {
      const dateA = (a.createdAt || a.reviewedAt || '').split('T')[0].split(' ')[0];
      const dateB = (b.createdAt || b.reviewedAt || '').split('T')[0].split(' ')[0];
      const diff = dateA.localeCompare(dateB);
      if (diff !== 0) return diff;
      return (a.claimNumber || a.id).localeCompare(b.claimNumber || b.id);
    });

    if (sorted.length === 0) {
      return [{
        pageIndex: 0,
        totalPages: 1,
        isFirstPage: true,
        isLastPage: true,
        claims: [],
        showSignatures: true
      }];
    }

    if (sorted.length <= 16) {
      return [{
        pageIndex: 0,
        totalPages: 1,
        isFirstPage: true,
        isLastPage: true,
        claims: sorted,
        showSignatures: true
      }];
    }

    const pages: Omit<TutorExpenseClaimPageStructure, 'pageIndex' | 'totalPages'>[] = [];
    let claimIdx = 0;
    let pageNum = 0;

    while (claimIdx < sorted.length) {
      const isFirst = pageNum === 0;
      const remaining = sorted.length - claimIdx;
      // First page includes tutor metric stats card. With signature it fits ~15. Without ~19.
      // Continuation pages have compact header. With signature ~20. Without ~25.
      const capacityWithSig = isFirst ? 15 : 20;
      const capacityWithoutSig = isFirst ? 19 : 25;

      const canBeLast = remaining <= capacityWithSig;
      const capacity = canBeLast ? capacityWithSig : capacityWithoutSig;
      const take = Math.min(capacity, remaining);

      pages.push({
        isFirstPage: isFirst,
        isLastPage: canBeLast,
        claims: sorted.slice(claimIdx, claimIdx + take),
        showSignatures: canBeLast
      });

      claimIdx += take;
      pageNum++;
      if (pageNum > 30) break;
    }

    return pages.map((p, idx) => ({
      ...p,
      pageIndex: idx,
      totalPages: pages.length
    }));
  };

  // Generic helper to capture element pages and generate A4 PDF safely without DOM detachment
  const generatePdfFromPages = async (
    pageGetter: () => HTMLElement[],
    fileName: string,
    successMsg: string
  ) => {
    // 1. Allow React 200ms to complete pending renders (e.g. setIsExportingPDF(true)) and mount all DOM nodes
    await new Promise(r => setTimeout(r, 200));

    // 2. Query freshly mounted live DOM elements
    const pageElements = pageGetter();
    if (!pageElements || pageElements.length === 0) {
      throw new Error('未找到可供繪製的 PDF 頁面，請確認該篩選分類下是否有出勤或薪資數據');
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
      const pageEl = pageElements[i];

      // Update progress directly in the DOM to avoid triggering React re-renders that unmount elements!
      const progressEl = document.getElementById('pdf-export-progress-text');
      if (progressEl) {
        progressEl.innerText = `正在繪製第 ${i + 1} / ${pageElements.length} 頁，請稍候...`;
      }

      // Small pause before capture to let styles settle
      await new Promise(r => setTimeout(r, 60));

      const canvas = await html2canvas(pageEl, {
        scale: 2,
        useCORS: true,
        logging: false,
        backgroundColor: '#ffffff',
        width: 794,
        height: 1123,
        windowWidth: 850,
        scrollX: 0,
        scrollY: 0
      });
      const imgData = canvas.toDataURL('image/png');

      if (i > 0) {
        pdf.addPage('a4', 'p');
      }
      pdf.addImage(imgData, 'PNG', 0, 0, pdfWidth, pdfHeight, undefined, 'FAST');
    }

    pdf.save(fileName);
    notify(successMsg, 'success');
  };

  // 1. Export Full Month Audit PDF (Multi-page clean A4 layout, each tutor on independent page)
  const handleExportFullPDF = async () => {
    setIsExportingPDF(true);
    setExportProgressText('準備繪製完整月度審計報告...');
    notify('正在繪製並生成標準 A4 多頁 PDF 審計報告（每位導師獨立成頁），請稍候...', 'info');

    try {
      const fileName = `ICanCode_月度薪資與打卡審計報告_${selectedMonth}.pdf`;
      await generatePdfFromPages(
        () => {
          const pages: HTMLElement[] = [];
          if (exportIncludeSummaryCover && pdfSummaryRef.current) {
            pdfSummaryRef.current.querySelectorAll<HTMLElement>('.pdf-summary-page').forEach(p => pages.push(p));
          }
          if (pdfContainerRef.current) {
            pdfContainerRef.current.querySelectorAll<HTMLElement>('.pdf-employee-page').forEach(p => pages.push(p));
          }
          return pages;
        },
        fileName,
        `已成功匯出標準 A4 PDF 審計報告：${fileName}`
      );
    } catch (err: any) {
      console.error('PDF export full error:', err);
      notify('生成 PDF 失敗：' + (err.message || '請重試'), 'error');
    } finally {
      setIsExportingPDF(false);
      setExportProgressText('');
      setIsExportModalOpen(false);
    }
  };

  const handleExportPDF = handleExportFullPDF;

  // 2. Export Independent Branch Audit PDF (e.g. 總校獨立, 炮台山獨立, etc., each tutor on independent page)
  const handleExportBranchPDF = async () => {
    setIsExportingPDF(true);
    const branchName = getBranchDisplayName(exportBranchId);
    const reportTypeDesc = exportBranchIncludeExpenses ? '薪資審計' : '簽到出勤審計';
    setExportProgressText(`準備繪製 ${branchName} 獨立${reportTypeDesc}報告...`);
    notify(`正在生成【${branchName}】獨立 PDF 報告（每位導師獨立成頁），請稍候...`, 'info');

    try {
      const fileName = `ICanCode_${branchName.replace(/[\s()（）]/g, '_')}_${exportBranchIncludeExpenses ? '薪資' : '簽到出勤'}_審計報告_${selectedMonth}.pdf`;
      await generatePdfFromPages(
        () => {
          const pages: HTMLElement[] = [];
          if (exportIncludeSummaryCover && pdfBranchSummaryRef.current) {
            pdfBranchSummaryRef.current.querySelectorAll<HTMLElement>('.pdf-branch-summary-page').forEach(p => pages.push(p));
          }
          if (pdfBranchContainerRef.current) {
            pdfBranchContainerRef.current.querySelectorAll<HTMLElement>('.pdf-branch-employee-page').forEach(p => pages.push(p));
          }
          return pages;
        },
        fileName,
        `已成功匯出【${branchName}】獨立 PDF 報告：${fileName}`
      );
    } catch (err: any) {
      console.error('PDF export branch error:', err);
      notify('生成分校 PDF 報告失敗：' + (err.message || '請重試'), 'error');
    } finally {
      setIsExportingPDF(false);
      setExportProgressText('');
      setIsExportModalOpen(false);
    }
  };

  // 3. Export Independent School Courses Audit PDF (each tutor on independent page)
  const handleExportSchoolCoursesPDF = async () => {
    setIsExportingPDF(true);
    setExportProgressText('準備繪製到校課程獨立審計報告...');
    notify('正在生成【到校課程】獨立 PDF 審計報告（每位導師獨立成頁），請稍候...', 'info');

    try {
      const fileName = `ICanCode_到校課程獨立審計報告_${selectedMonth}.pdf`;
      await generatePdfFromPages(
        () => {
          const pages: HTMLElement[] = [];
          if (exportIncludeSummaryCover && pdfSchoolSummaryRef.current) {
            pdfSchoolSummaryRef.current.querySelectorAll<HTMLElement>('.pdf-school-summary-page').forEach(p => pages.push(p));
          }
          if (pdfSchoolContainerRef.current) {
            pdfSchoolContainerRef.current.querySelectorAll<HTMLElement>('.pdf-school-employee-page').forEach(p => pages.push(p));
          }
          return pages;
        },
        fileName,
        `已成功匯出【到校課程】獨立 PDF 報告：${fileName}`
      );
    } catch (err: any) {
      console.error('PDF export school error:', err);
      notify('生成到校課程 PDF 報告失敗：' + (err.message || '請重試'), 'error');
    } finally {
      setIsExportingPDF(false);
      setExportProgressText('');
      setIsExportModalOpen(false);
    }
  };

  // 4. Export Independent Expense Claims Audit PDF (each tutor on independent page)
  const handleExportExpenseClaimsPDF = async () => {
    setIsExportingPDF(true);
    setExportProgressText('準備繪製費用報銷獨立審計報告...');
    notify('正在生成【費用報銷】獨立 PDF 審計報告（每位導師獨立成頁），請稍候...', 'info');

    try {
      const fileName = `ICanCode_費用報銷獨立審計報告_${selectedMonth}.pdf`;
      await generatePdfFromPages(
        () => {
          const pages: HTMLElement[] = [];
          if (exportIncludeSummaryCover && pdfExpenseSummaryRef.current) {
            pdfExpenseSummaryRef.current.querySelectorAll<HTMLElement>('.pdf-expense-summary-page').forEach(p => pages.push(p));
          }
          if (pdfExpenseContainerRef.current) {
            pdfExpenseContainerRef.current.querySelectorAll<HTMLElement>('.pdf-expense-employee-page').forEach(p => pages.push(p));
          }
          return pages;
        },
        fileName,
        `已成功匯出【費用報銷】獨立 PDF 報告：${fileName}`
      );
    } catch (err: any) {
      console.error('PDF export expense error:', err);
      notify('生成費用報銷 PDF 報告失敗：' + (err.message || '請重試'), 'error');
    } finally {
      setIsExportingPDF(false);
      setExportProgressText('');
      setIsExportModalOpen(false);
    }
  };

  // Export Single Tutor Itemized Detail PDF
  const handleExportSingleTutorPDF = async (tutorData: TutorAuditData) => {
    try {
      notify(`正在繪製 ${tutorData.fullName} 個人打卡與薪資細項 PDF...`, 'info');
      await new Promise(r => setTimeout(r, 200));

      if (!singleTutorPdfRef.current) {
        notify('未找到個人細項容器，請重試', 'error');
        return;
      }
      const tutorPages: HTMLElement[] = [];
      singleTutorPdfRef.current.querySelectorAll<HTMLElement>('.pdf-single-tutor-page').forEach(p => tutorPages.push(p));
      if (tutorPages.length === 0) {
        notify('未找到導師個人細項頁面', 'error');
        return;
      }

      const pdf = new jsPDF({
        orientation: 'p',
        unit: 'mm',
        format: 'a4',
        compress: true
      });
      const pdfWidth = pdf.internal.pageSize.getWidth();
      const pdfHeight = pdf.internal.pageSize.getHeight();

      for (let i = 0; i < tutorPages.length; i++) {
        if (i > 0) {
          pdf.addPage('a4', 'p');
        }
        const pageEl = tutorPages[i];
        await new Promise(r => setTimeout(r, 60));
        const canvas = await html2canvas(pageEl, {
          scale: 2,
          useCORS: true,
          logging: false,
          backgroundColor: '#ffffff',
          width: 794,
          height: 1123,
          windowWidth: 850,
          scrollX: 0,
          scrollY: 0
        });
        const imgData = canvas.toDataURL('image/png');
        pdf.addImage(imgData, 'PNG', 0, 0, pdfWidth, pdfHeight, undefined, 'FAST');
      }

      const fileName = `ICanCode_導師個人薪資對帳細項_${tutorData.fullName}_${selectedMonth}.pdf`;
      pdf.save(fileName);
      notify(`已成功匯出個人細項 PDF 報告：${fileName}`, 'success');
    } catch (err: any) {
      console.error('Single tutor PDF error:', err);
      notify('生成個人 PDF 失敗：' + (err.message || '請重試'), 'error');
    }
  };

  // Access check
  if (!canAccess) {
    return (
      <div className="p-8 max-w-4xl mx-auto text-center space-y-6">
        <div className="p-12 bg-red-50 dark:bg-red-950/30 rounded-3xl border-2 border-red-200 dark:border-red-900 flex flex-col items-center">
          <ShieldAlert className="w-16 h-16 text-red-600 dark:text-red-400 mb-4 animate-bounce" />
          <h2 className="text-2xl font-black text-red-700 dark:text-red-300">權限受限：無法存取審計中心</h2>
          <p className="text-sm font-bold text-gray-600 dark:text-gray-400 max-w-md mt-2">
            月度薪資與打卡審計功能僅限<b>總校 Master</b> 及 <b>分校 Admin</b> 人員進行審核與核對。
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="p-4 sm:p-8 space-y-6 max-w-7xl mx-auto animate-in fade-in duration-300">
      
      {/* Header Banner */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 p-6 bg-gradient-to-r from-brand-blue/10 via-brand-teal/10 to-brand-pink/10 rounded-3xl border-2 border-brand-blue/20 dark:border-dark-border">
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <span className="px-3 py-1 bg-brand-blue text-white rounded-full text-[10px] font-black uppercase tracking-wider flex items-center gap-1">
              <Award className="w-3 h-3" />
              {isSystemAdmin
                ? '總校 Master / 全港審計'
                : isBranchRole
                ? `${branches.find(b => b.id === (user.branchId || 'main'))?.name || '分校'} 專用審計 (僅含簽到薪資)`
                : '導師當月個人薪資對帳'}
            </span>
            <span className="text-xs font-mono font-bold text-gray-500">{selectedMonth} 月度報告</span>
          </div>
          <h1 className="text-2xl font-black text-gray-900 dark:text-gray-100 flex items-center gap-2">
            <FileCheck className="w-7 h-7 text-brand-blue" />
            月度薪資與打卡審計中心
          </h1>
          <p className="text-xs font-bold text-gray-500 dark:text-gray-400">
            {isSystemAdmin
              ? '整合全港「到校課程管理」與「員工打卡簽到」出糧細項，進行分校導師薪資自動計算與審核。'
              : isBranchRole
              ? '提醒：分校視角僅提供「員工簽到薪資」對帳，到校課程薪資由總校統一處理解算。'
              : '提醒：您正在檢視個人當月之「員工簽到薪資」與「到校課程薪資」對帳細項。'}
          </p>
        </div>

        {/* Controls */}
        <div className="flex flex-wrap items-center gap-2">
            {/* Branch Selector */}
          <div className="flex items-center gap-1 bg-white dark:bg-dark-card border border-gray-200 dark:border-dark-border rounded-2xl px-3 py-1.5 shadow-sm">
            <Building className="w-4 h-4 text-brand-blue" />
            <span className="text-xs font-extrabold text-gray-400">分校:</span>
            {isSystemAdmin ? (
              <select
                value={selectedBranchId}
                onChange={(e) => setSelectedBranchId(e.target.value)}
                className="text-xs font-black bg-transparent border-none focus:outline-none text-brand-blue cursor-pointer"
              >
                <option value="all">所有分校 (All Branches)</option>
                <option value="main">總校 & 炮台山分校 (共通)</option>
                {branches.filter(b => b.id !== 'main' && b.id !== 'fortress-hill').map(b => (
                  <option key={b.id} value={b.id}>{b.name}</option>
                ))}
              </select>
            ) : (
              <span className="text-xs font-black text-brand-blue">
                {LINKED_MAIN_BRANCHES.includes(user.branchId || 'main')
                  ? '總校 & 炮台山分校 (共通)'
                  : (branches.find(b => b.id === (user.branchId || 'main'))?.name || '本分校')}
              </span>
            )}
          </div>

          <div className="flex items-center gap-1 bg-white dark:bg-dark-card border border-gray-200 dark:border-dark-border rounded-2xl px-3 py-1.5 shadow-sm">
            <Calendar className="w-4 h-4 text-brand-blue" />
            <span className="text-xs font-extrabold text-gray-400">審計月份:</span>
            <input
              type="month"
              value={selectedMonth}
              onChange={(e) => setSelectedMonth(e.target.value)}
              className="text-xs font-black bg-transparent border-none focus:outline-none text-brand-blue cursor-pointer"
            />
          </div>

          <button
            onClick={loadMonthData}
            disabled={loading}
            className="p-2 bg-white dark:bg-dark-card border border-gray-200 dark:border-dark-border rounded-2xl hover:bg-gray-50 dark:hover:bg-dark-border text-gray-600 dark:text-gray-300 transition-all shadow-sm"
            title="重新整理審計數據"
          >
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin text-brand-blue' : ''}`} />
          </button>
        </div>
      </div>

      {/* Overview Stat Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-4">
        <div className="p-5 bg-gradient-to-br from-brand-blue to-blue-700 text-white rounded-2xl shadow-md space-y-1">
          <span className="text-[10px] font-black uppercase tracking-wider text-blue-100">
            {isBranchRole ? '本月分校應發總額' : '本月預算應發總金額'}
          </span>
          <div className="text-3xl font-black tabular-nums">
            HK$ {formatMoney(totalAuditBudget)}
          </div>
          <p className="text-[10px] text-blue-200 font-bold">
            {showSchoolCourseSalary ? '涵蓋到校課程 + 員工簽到 + 報銷' : '包含員工簽到打卡 + 費用報銷'}
          </p>
        </div>

        <div className="p-5 bg-white dark:bg-dark-card border border-gray-150 dark:border-dark-border rounded-2xl shadow-sm space-y-1">
          <span className="text-[10px] font-black uppercase tracking-wider text-gray-400">受薪導師人數</span>
          <div className="text-2xl font-black text-brand-teal tabular-nums">
            {totalPayableTutors} <span className="text-xs text-gray-400 font-bold">/ {tutorAuditList.length} 位</span>
          </div>
          <p className="text-[10px] text-gray-400 font-bold">今月有出糧、打卡或報銷紀錄</p>
        </div>

        <div className="p-5 bg-white dark:bg-dark-card border border-gray-150 dark:border-dark-border rounded-2xl shadow-sm space-y-1">
          <span className="text-[10px] font-black uppercase tracking-wider text-gray-400">員工簽到薪資小計</span>
          <div className="text-2xl font-black text-brand-blue tabular-nums">
            HK$ {formatMoney(totalAttendanceBudget)}
          </div>
          <p className="text-[10px] text-gray-400 font-bold">上課、ADMIN、雜務打卡總額</p>
        </div>

        <div className="p-5 bg-white dark:bg-dark-card border border-gray-150 dark:border-dark-border rounded-2xl shadow-sm space-y-1">
          <span className="text-[10px] font-black uppercase tracking-wider text-gray-400">到校課程薪資小計</span>
          {showSchoolCourseSalary ? (
            <>
              <div className="text-2xl font-black text-brand-pink tabular-nums">
                HK$ {formatMoney(totalSchoolBudget)}
              </div>
              <p className="text-[10px] text-gray-400 font-bold">含堂數基本薪金與津貼總額</p>
            </>
          ) : (
            <>
              <div className="text-sm font-black text-amber-600 dark:text-amber-400">
                不適用 (總校處理)
              </div>
              <p className="text-[10px] text-gray-400 font-bold">分校僅算員工簽到與報銷</p>
            </>
          )}
        </div>

        <div className="p-5 bg-white dark:bg-dark-card border border-gray-150 dark:border-dark-border rounded-2xl shadow-sm space-y-1">
          <span className="text-[10px] font-black uppercase tracking-wider text-gray-400">費用報銷小計</span>
          <div className="text-2xl font-black text-amber-600 dark:text-amber-400 tabular-nums">
            HK$ {formatMoney(totalExpenseBudget)}
          </div>
          <p className="text-[10px] text-gray-400 font-bold">已核准之報銷與代墊款項</p>
        </div>
      </div>

      {/* Export Action Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 p-4 bg-white dark:bg-dark-card border border-gray-150 dark:border-dark-border rounded-2xl shadow-sm">
        <div className="flex items-center gap-3 flex-1 min-w-[280px]">
          <div className="relative flex-1">
            <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" />
            <input
              type="text"
              placeholder="搜尋導師姓名 / 帳號 / 編號..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="w-full pl-9 pr-4 py-2 bg-gray-50 dark:bg-dark-bg border border-gray-200 dark:border-dark-border rounded-xl text-xs font-bold focus:outline-none focus:ring-2 focus:ring-brand-blue"
            />
          </div>

          <label className="flex items-center gap-1.5 text-xs font-black cursor-pointer text-gray-600 dark:text-gray-300 select-none">
            <input
              type="checkbox"
              checked={onlyPayable}
              onChange={(e) => setOnlyPayable(e.target.checked)}
              className="w-4 h-4 rounded text-brand-blue focus:ring-brand-blue"
            />
            <span>僅顯示需支薪導師</span>
          </label>
        </div>

        <div className="flex items-center gap-2">
          <button
            onClick={handleExportExcel}
            className="flex items-center gap-1.5 px-4 py-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-xs font-black transition-all shadow-sm"
          >
            <Download className="w-4 h-4" />
            <span>匯出 Excel 審計總表 (.xlsx)</span>
          </button>

          <button
            onClick={() => setIsExportModalOpen(true)}
            disabled={isExportingPDF}
            className="flex items-center gap-1.5 px-4 py-2 bg-brand-blue hover:bg-blue-700 text-white rounded-xl text-xs font-black transition-all shadow-sm disabled:opacity-50"
            title="開啟 PDF 審計報告匯出選單"
          >
            <Printer className="w-4 h-4" />
            <span>{isExportingPDF ? '生成 PDF 中...' : '匯出 PDF 審計報告 (.pdf)'}</span>
            <ChevronDown className="w-3.5 h-3.5 opacity-80" />
          </button>
        </div>
      </div>

      {/* Main Tutor Audit Table */}
      <div className="bg-white dark:bg-dark-card border border-gray-150 dark:border-dark-border rounded-3xl shadow-sm overflow-hidden">
        <div className="p-5 border-b border-gray-100 dark:border-dark-border flex items-center justify-between">
          <h3 className="font-black text-base text-gray-900 dark:text-gray-100 flex items-center gap-2">
            <Calculator className="w-5 h-5 text-brand-blue" />
            導師月度薪資與打卡對帳總表 ({filteredAuditList.length} 位)
          </h3>
          <span className="text-xs text-gray-400 font-bold">點擊「查看細項」檢視個人打卡、到校課程與費用報銷記錄</span>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left">
            <thead className="bg-gray-50/70 dark:bg-dark-bg/60 text-[10px] font-black text-gray-400 uppercase tracking-widest border-b border-gray-100 dark:border-dark-border">
              <tr>
                <th className="px-6 py-4">導師資訊</th>
                <th className="px-6 py-4">員工簽到與工作拆解</th>
                <th className="px-6 py-4 text-center">{showSchoolCourseSalary ? '到校課程薪資' : '到校課程薪資 (總校處理)'}</th>
                <th className="px-6 py-4 text-center">費用報銷</th>
                <th className="px-6 py-4 text-center">{isBranchRole ? '分校應發金額' : '今月應發總金額'}</th>
                <th className="px-6 py-4 text-center">審計狀態</th>
                <th className="px-6 py-4 text-right">操作</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100 dark:divide-dark-border">
              {filteredAuditList.map((item) => {
                const hasRate = (item.user.teachingRate || item.user.teaching_rate || 0) > 0 || (item.user.adminRate || item.user.admin_rate || 0) > 0;
                return (
                  <tr key={item.user.id} className="hover:bg-gray-50/50 dark:hover:bg-dark-bg/40 transition-colors">
                    <td className="px-6 py-4">
                      <div className="flex flex-col">
                        <span className="font-black text-sm text-gray-900 dark:text-gray-100">{item.fullName}</span>
                        <div className="flex items-center gap-2 text-[10px] text-gray-400 font-bold">
                          <span className="font-mono text-brand-blue">{item.tutorId}</span>
                          <span>@{item.username}</span>
                        </div>
                      </div>
                    </td>

                    <td className="px-6 py-4">
                      <div className="flex flex-col gap-1.5">
                        <div className="flex items-center gap-2">
                          <span className="text-sm font-black text-brand-blue tabular-nums">
                            HK$ {formatMoney(item.attendanceTotalPay)}
                          </span>
                          <span className="text-[10px] text-gray-400 font-bold">
                            (共 {(item.attendanceTotalMins / 60).toFixed(1)} h / {item.attendanceSessions.length}次)
                          </span>
                        </div>
                        <div className="flex flex-wrap gap-1">
                          {item.teachingBranchesBreakdown.length > 0 ? (
                            item.teachingBranchesBreakdown.map((b) => (
                              <span
                                key={`badge-teach-${b.branchId}`}
                                className="inline-flex items-center gap-1 text-[10px] font-extrabold text-blue-700 dark:text-blue-300 bg-blue-50 dark:bg-blue-950/50 px-2 py-0.5 rounded-lg border border-blue-200 dark:border-blue-800"
                              >
                                <span className="w-1.5 h-1.5 rounded-full bg-brand-blue"></span>
                                上課 ({b.branchName}): {b.hours}h (${formatMoney(b.pay)})
                              </span>
                            ))
                          ) : null}

                          {item.attendanceAdminMins > 0 && (
                            <span className="inline-flex items-center gap-1 text-[10px] font-extrabold text-pink-700 dark:text-pink-300 bg-pink-50 dark:bg-pink-950/50 px-2 py-0.5 rounded-lg border border-pink-200 dark:border-pink-800">
                              <span className="w-1.5 h-1.5 rounded-full bg-brand-pink"></span>
                              ADMIN: {(item.attendanceAdminMins / 60).toFixed(1)}h (${formatMoney(item.attendanceAdminPay)})
                            </span>
                          )}

                          {item.attendanceSundryMins > 0 && (
                            <span className="inline-flex items-center gap-1 text-[10px] font-extrabold text-amber-700 dark:text-amber-300 bg-amber-50 dark:bg-amber-950/50 px-2 py-0.5 rounded-lg border border-amber-200 dark:border-amber-800">
                              <span className="w-1.5 h-1.5 rounded-full bg-amber-500"></span>
                              雜務: {(item.attendanceSundryMins / 60).toFixed(1)}h (${formatMoney(item.attendanceSundryPay)})
                            </span>
                          )}

                          {item.attendanceSessions.length === 0 && (
                            <span className="text-[11px] text-gray-400 italic">本月無打卡</span>
                          )}
                        </div>
                      </div>
                    </td>

                    <td className="px-6 py-4 text-center">
                      {showSchoolCourseSalary ? (
                        <div className="flex flex-col items-center">
                          <span className="text-sm font-black text-brand-pink tabular-nums">
                            HK$ {formatMoney(item.schoolCoursePay)}
                          </span>
                          <span className="text-[10px] text-gray-400 font-bold">
                            {item.schoolCourseCount} 堂課堂 (含補貼 ${formatMoney(item.schoolCourseSubsidies)})
                          </span>
                        </div>
                      ) : (
                        <span className="text-xs font-bold text-gray-400">
                          — (總校統一處理)
                        </span>
                      )}
                    </td>

                    <td className="px-6 py-4 text-center">
                      <div className="flex flex-col items-center">
                        <span className={`text-sm font-black tabular-nums ${item.expenseClaimAmount > 0 ? 'text-amber-600 dark:text-amber-400' : 'text-gray-400'}`}>
                          HK$ {formatMoney(item.expenseClaimAmount)}
                        </span>
                        <span className="text-[10px] text-gray-400 font-bold">
                          {item.expenseClaimCount > 0 ? `${item.expenseClaimCount} 項報銷` : '無'}
                        </span>
                      </div>
                    </td>

                    <td className="px-6 py-4 text-center">
                      <span className="text-base font-black text-emerald-600 dark:text-emerald-400 tabular-nums bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800 px-3.5 py-1.5 rounded-xl inline-block">
                        HK$ {formatMoney(item.combinedPay)}
                      </span>
                    </td>

                    <td className="px-6 py-4 text-center">
                      {hasRate ? (
                        <span className="px-2.5 py-1 bg-emerald-100 dark:bg-emerald-900/30 text-emerald-700 dark:text-emerald-400 rounded-lg text-[10px] font-extrabold inline-flex items-center gap-1">
                          <CheckCircle2 className="w-3 h-3" /> 已設定時薪
                        </span>
                      ) : (
                        <span className="px-2.5 py-1 bg-amber-100 dark:bg-amber-900/30 text-amber-700 dark:text-amber-400 rounded-lg text-[10px] font-extrabold inline-flex items-center gap-1">
                          <AlertCircle className="w-3 h-3" /> 未設時薪 ($0/h)
                        </span>
                      )}
                    </td>

                    <td className="px-6 py-4 text-right">
                      <button
                        onClick={() => setSelectedTutorDetail(item)}
                        className="px-3.5 py-1.5 bg-brand-blue/10 text-brand-blue hover:bg-brand-blue hover:text-white rounded-xl text-xs font-black transition-all inline-flex items-center gap-1"
                      >
                        <FileText className="w-3.5 h-3.5" />
                        <span>查看細項</span>
                      </button>
                    </td>
                  </tr>
                );
              })}

              {filteredAuditList.length === 0 && (
                <tr>
                  <td colSpan={7} className="text-center py-12 text-gray-400 font-bold text-xs">
                    {selectedMonth} 月份暫無需支薪導師或無匹配之打卡/課程/報銷數據。
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Tutor Detail Modal */}
      {selectedTutorDetail && (
        <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm flex items-center justify-center p-4 animate-in fade-in">
          <div className="bg-white dark:bg-dark-card border border-gray-150 dark:border-dark-border rounded-3xl max-w-4xl w-full max-h-[90vh] overflow-hidden flex flex-col shadow-2xl">
            
            {/* Modal Header */}
            <div className="p-6 bg-gradient-to-r from-brand-blue to-blue-700 text-white flex items-center justify-between shrink-0">
              <div className="flex items-center gap-3">
                <div className="p-3 bg-white/10 rounded-2xl">
                  <FileText className="w-6 h-6 text-white" />
                </div>
                <div>
                  <h3 className="text-lg font-black">{selectedTutorDetail.fullName} (@{selectedTutorDetail.username})</h3>
                  <p className="text-xs text-blue-100 font-bold">{selectedMonth} 月份個人薪資細項對帳</p>
                </div>
              </div>

              <button
                onClick={() => setSelectedTutorDetail(null)}
                className="p-2 text-white/80 hover:text-white bg-white/10 hover:bg-white/20 rounded-xl transition-all"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Modal Body */}
            <div className="p-6 overflow-y-auto space-y-6 flex-1">
              
              {/* Summary Banner */}
              <div className="grid grid-cols-1 sm:grid-cols-4 gap-4 p-4 bg-gray-50 dark:bg-dark-bg rounded-2xl border border-gray-200 dark:border-dark-border">
                <div>
                  <span className="text-[10px] font-black uppercase text-gray-400">員工簽到薪資</span>
                  <p className="text-lg font-black text-brand-blue">HK$ {formatMoney(selectedTutorDetail.attendanceTotalPay)}</p>
                </div>
                <div>
                  <span className="text-[10px] font-black uppercase text-gray-400">到校課程薪資</span>
                  {showSchoolCourseSalary ? (
                    <p className="text-lg font-black text-brand-pink">HK$ {formatMoney(selectedTutorDetail.schoolCoursePay)}</p>
                  ) : (
                    <p className="text-xs font-black text-amber-600 dark:text-amber-400 mt-1">— (由總校核發)</p>
                  )}
                </div>
                <div>
                  <span className="text-[10px] font-black uppercase text-gray-400">費用報銷金額</span>
                  <p className="text-lg font-black text-amber-600 dark:text-amber-400">HK$ {formatMoney(selectedTutorDetail.expenseClaimAmount)}</p>
                </div>
                <div>
                  <span className="text-[10px] font-black uppercase text-gray-400">{isBranchRole ? '分校應發金額' : '本月應發總金額'}</span>
                  <p className="text-xl font-black text-emerald-600 dark:text-emerald-400">HK$ {formatMoney(selectedTutorDetail.combinedPay)}</p>
                </div>
              </div>

              {/* Work & Branch Breakdown Banner */}
              <div className="p-4 bg-blue-50/50 dark:bg-dark-bg/60 rounded-2xl border border-blue-100 dark:border-dark-border">
                <div className="flex items-center justify-between mb-2">
                  <span className="text-xs font-black text-gray-800 dark:text-gray-200 flex items-center gap-1.5">
                    <Building className="w-3.5 h-3.5 text-brand-blue" />
                    各項工作與分校出勤拆解
                  </span>
                  <span className="text-[10px] text-gray-500 font-bold">
                    簽到總工時: {(selectedTutorDetail.attendanceTotalMins / 60).toFixed(1)} 小時
                  </span>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 text-xs">
                  {/* Teaching Breakdown */}
                  <div className="p-3 bg-white dark:bg-dark-card rounded-xl border border-gray-200 dark:border-dark-border">
                    <span className="text-[10px] font-black text-brand-blue uppercase block mb-1.5">上課 (依分校)</span>
                    {selectedTutorDetail.teachingBranchesBreakdown.length > 0 ? (
                      <div className="space-y-1">
                        {selectedTutorDetail.teachingBranchesBreakdown.map(b => (
                          <div key={`modal-tb-${b.branchId}`} className="flex items-center justify-between text-[11px] font-bold">
                            <span className="text-gray-700 dark:text-gray-300">• {b.branchName}</span>
                            <span className="text-brand-blue font-mono">{b.hours}h (HK$ {formatMoney(b.pay)})</span>
                          </div>
                        ))}
                      </div>
                    ) : (
                      <span className="text-[10px] text-gray-400 italic">無上課打卡</span>
                    )}
                  </div>

                  {/* Admin Breakdown */}
                  <div className="p-3 bg-white dark:bg-dark-card rounded-xl border border-gray-200 dark:border-dark-border">
                    <span className="text-[10px] font-black text-brand-pink uppercase block mb-1.5">ADMIN 行政</span>
                    {selectedTutorDetail.attendanceAdminMins > 0 ? (
                      <div className="flex items-center justify-between text-[11px] font-bold">
                        <span className="text-gray-700 dark:text-gray-300">• 行政工時</span>
                        <span className="text-brand-pink font-mono">{(selectedTutorDetail.attendanceAdminMins / 60).toFixed(1)}h (HK$ {formatMoney(selectedTutorDetail.attendanceAdminPay)})</span>
                      </div>
                    ) : (
                      <span className="text-[10px] text-gray-400 italic">無 ADMIN 打卡</span>
                    )}
                  </div>

                  {/* Sundry Breakdown */}
                  <div className="p-3 bg-white dark:bg-dark-card rounded-xl border border-gray-200 dark:border-dark-border">
                    <span className="text-[10px] font-black text-amber-600 dark:text-amber-400 uppercase block mb-1.5">雜務 ($70/h)</span>
                    {selectedTutorDetail.attendanceSundryMins > 0 ? (
                      <div className="flex items-center justify-between text-[11px] font-bold">
                        <span className="text-gray-700 dark:text-gray-300">• 雜務工時</span>
                        <span className="text-amber-600 dark:text-amber-400 font-mono">{(selectedTutorDetail.attendanceSundryMins / 60).toFixed(1)}h (HK$ {formatMoney(selectedTutorDetail.attendanceSundryPay)})</span>
                      </div>
                    ) : (
                      <span className="text-[10px] text-gray-400 italic">無雜務打卡</span>
                    )}
                  </div>
                </div>
              </div>

              {/* 1. Attendance Log Details */}
              <div className="space-y-3">
                <h4 className="font-black text-sm text-gray-900 dark:text-gray-100 flex items-center gap-2">
                  <Clock className="w-4 h-4 text-brand-blue" />
                  1. 員工簽到出勤明細 ({selectedTutorDetail.attendanceSessions.length} 次)
                </h4>

                <div className="border border-gray-200 dark:border-dark-border rounded-2xl overflow-hidden">
                  <table className="w-full text-left text-xs">
                    <thead className="bg-gray-50 dark:bg-dark-bg text-gray-400 font-black text-[10px] uppercase border-b border-gray-200 dark:border-dark-border">
                      <tr>
                        <th className="p-3">日期</th>
                        <th className="p-3">打卡分校</th>
                        <th className="p-3">目的</th>
                        <th className="p-3">類別 / 時薪</th>
                        <th className="p-3 text-center">簽到/簽退</th>
                        <th className="p-3 text-center">工時與計算</th>
                        <th className="p-3 text-right">薪金</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-gray-100 dark:divide-dark-border">
                      {selectedTutorDetail.attendanceSessions.map((s, idx) => (
                        <tr key={`modal-att-${s.date}-${s.inTime}-${idx}`} className="hover:bg-gray-50/50">
                          <td className="p-3 font-bold">{s.date}</td>
                          <td className="p-3 font-bold text-gray-700 dark:text-gray-300">{s.branchName || '總校'}</td>
                          <td className="p-3 font-bold text-gray-500">{s.purpose}</td>
                          <td className="p-3">
                            <span className="px-2 py-0.5 rounded bg-brand-blue/10 text-brand-blue font-extrabold text-[10px]">
                              {s.category} (${s.rate}/h)
                            </span>
                          </td>
                          <td className="p-3 text-center font-mono text-[11px]">{s.inTime} - {s.outTime}</td>
                          <td className="p-3 text-center font-bold text-gray-700 dark:text-gray-300">{s.timeBreakdown}</td>
                          <td className="p-3 text-right font-black text-brand-blue">HK$ {formatMoney(s.pay)}</td>
                        </tr>
                      ))}
                      {selectedTutorDetail.attendanceSessions.length === 0 && (
                        <tr>
                          <td colSpan={7} className="text-center p-6 text-gray-400 font-bold">本月無員工簽到紀錄</td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>
              </div>

              {/* 2. School Course Details */}
              <div className="space-y-3">
                <h4 className="font-black text-sm text-gray-900 dark:text-gray-100 flex items-center gap-2">
                  <Building className="w-4 h-4 text-brand-pink" />
                  2. 到校課程派遣明細 ({selectedTutorDetail.schoolCourseCount} 堂)
                </h4>

                {!showSchoolCourseSalary ? (
                  <div className="p-4 bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900/40 rounded-2xl text-xs font-bold text-amber-800 dark:text-amber-300">
                    分校視角提示：到校課程派遣薪資由總校統一核算與發放，本分校面板僅提供員工簽到出勤薪資對帳。
                  </div>
                ) : (
                  <div className="border border-gray-200 dark:border-dark-border rounded-2xl overflow-hidden">
                    <table className="w-full text-left text-xs">
                      <thead className="bg-gray-50 dark:bg-dark-bg text-gray-400 font-black text-[10px] uppercase border-b border-gray-200 dark:border-dark-border">
                        <tr>
                          <th className="p-3">日期</th>
                          <th className="p-3">課程名稱</th>
                          <th className="p-3">角色</th>
                          <th className="p-3 text-center">上課時間 (時數)</th>
                          <th className="p-3 text-center">時數與分段計算</th>
                          <th className="p-3 text-center">時薪</th>
                          <th className="p-3 text-center">補貼與原因</th>
                          <th className="p-3 text-right">薪金</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-gray-100 dark:divide-dark-border">
                        {selectedTutorDetail.schoolCourseSessions.map((s, idx) => (
                          <tr key={`modal-school-${s.date}-${s.courseName}-${idx}`} className="hover:bg-gray-50/50">
                            <td className="p-3 font-bold">{s.date}</td>
                            <td className="p-3 font-bold text-gray-800 dark:text-gray-200">{s.courseName}</td>
                            <td className="p-3">
                              <span className={`px-2 py-0.5 rounded font-extrabold text-[10px] ${s.role === '主教' ? 'bg-brand-pink/10 text-brand-pink' : 'bg-gray-100 text-gray-600'}`}>
                                {s.role}
                              </span>
                            </td>
                            <td className="p-3 text-center font-mono font-bold text-xs text-gray-700 dark:text-gray-300 whitespace-nowrap">{s.timeWithHours || `${s.duration}h`}</td>
                            <td className="p-3 text-center font-bold text-gray-700 dark:text-gray-300">{s.timeBreakdown}</td>
                            <td className="p-3 text-center font-mono text-[11px]">{s.isMonthlyCover ? <span className="text-amber-600 dark:text-amber-400 font-bold">$0.00 (月薪代課)</span> : (s.isTiered ? '分段時薪' : `$${formatMoney(s.rate)}/h`)}</td>
                            <td className="p-3 text-center font-mono text-[11px] text-amber-700 dark:text-amber-400">{s.subsidyNote}</td>
                            <td className="p-3 text-right font-black text-brand-pink">HK$ {formatMoney(s.totalPay)}</td>
                          </tr>
                        ))}
                        {selectedTutorDetail.schoolCourseSessions.length === 0 && (
                          <tr>
                            <td colSpan={8} className="text-center p-6 text-gray-400 font-bold">本月無到校課程紀錄</td>
                          </tr>
                        )}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>

              {/* 3. Expense Claim Details */}
              <div className="space-y-3">
                <h4 className="font-black text-sm text-gray-900 dark:text-gray-100 flex items-center gap-2">
                  <CreditCard className="w-4 h-4 text-amber-600 dark:text-amber-400" />
                  3. 費用報銷項目明細 ({selectedTutorDetail.expenseClaimCount} 項，總計 HK$ {formatMoney(selectedTutorDetail.expenseClaimAmount)})
                </h4>

                <div className="border border-gray-200 dark:border-dark-border rounded-2xl overflow-hidden">
                  <table className="w-full text-left text-xs">
                    <thead className="bg-gray-50 dark:bg-dark-bg text-gray-400 font-black text-[10px] uppercase border-b border-gray-200 dark:border-dark-border">
                      <tr>
                        <th className="p-3">報銷編號</th>
                        <th className="p-3">申請日期</th>
                        <th className="p-3">費用項目</th>
                        <th className="p-3">類別</th>
                        <th className="p-3 text-center">審批狀態</th>
                        <th className="p-3 text-center">結算方式</th>
                        <th className="p-3 text-right">報銷金額</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-gray-100 dark:divide-dark-border">
                      {selectedTutorDetail.expenseClaims.map((c, idx) => (
                        <tr key={`modal-expense-${c.id || idx}-${idx}`} className="hover:bg-gray-50/50">
                          <td className="p-3 font-mono font-bold text-brand-blue">{c.claimNumber}</td>
                          <td className="p-3 font-bold">{c.createdAt ? c.createdAt.split('T')[0].split(' ')[0] : '-'}</td>
                          <td className="p-3 font-bold text-gray-800 dark:text-gray-200">{c.title}</td>
                          <td className="p-3">
                            <span className="px-2 py-0.5 rounded bg-amber-50 dark:bg-amber-950/40 text-amber-700 dark:text-amber-300 font-extrabold text-[10px]">
                              {c.category}
                            </span>
                          </td>
                          <td className="p-3 text-center">
                            <span className="px-2 py-0.5 rounded bg-emerald-100 dark:bg-emerald-900/30 text-emerald-700 dark:text-emerald-400 font-extrabold text-[10px]">
                              {c.status === 'claimed' ? '已隨薪資發放' : '已核准計入'}
                            </span>
                          </td>
                          <td className="p-3 text-center text-gray-500 font-medium text-[11px]">
                            併入當月薪資發放
                          </td>
                          <td className="p-3 text-right font-black text-amber-600 dark:text-amber-400">HK$ {formatMoney(c.amount)}</td>
                        </tr>
                      ))}
                      {selectedTutorDetail.expenseClaims.length === 0 && (
                        <tr>
                          <td colSpan={7} className="text-center p-6 text-gray-400 font-bold">本月無費用報銷紀錄</td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>
              </div>

            </div>

            <div className="p-4 border-t border-gray-100 dark:border-dark-border flex items-center justify-between shrink-0">
              <button
                onClick={() => handleExportSingleTutorPDF(selectedTutorDetail)}
                className="px-4 py-2 bg-brand-blue hover:bg-blue-700 text-white rounded-xl text-xs font-black transition-all inline-flex items-center gap-1.5 shadow-sm"
              >
                <Printer className="w-4 h-4" />
                <span>匯出此導師個人 PDF 細項報告</span>
              </button>

              <button
                onClick={() => setSelectedTutorDetail(null)}
                className="px-5 py-2 bg-gray-100 dark:bg-dark-border text-gray-700 dark:text-gray-300 rounded-xl text-xs font-black hover:bg-gray-200"
              >
                關閉面板
              </button>
            </div>

          </div>
        </div>
      )}

      {/* Modal for PDF Export Category Selection */}
      {isExportModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm animate-in fade-in duration-200">
          <div className="bg-white dark:bg-dark-card border border-gray-200 dark:border-dark-border rounded-3xl shadow-2xl max-w-2xl w-full p-6 space-y-6 max-h-[90vh] overflow-y-auto">
            
            {/* Header */}
            <div className="flex items-center justify-between border-b border-gray-100 dark:border-dark-border pb-4">
              <div className="flex items-center gap-3">
                <div className="p-3 bg-brand-blue/10 text-brand-blue rounded-2xl">
                  <Printer className="w-6 h-6" />
                </div>
                <div>
                  <h3 className="text-lg font-black text-gray-900 dark:text-gray-100">
                    匯出月度 PDF 審計報告
                  </h3>
                  <p className="text-xs font-bold text-gray-500 dark:text-gray-400">
                    審計月份：{selectedMonth} • 請選擇您欲匯出之報告類別或特定分校範圍
                  </p>
                </div>
              </div>
              <button
                onClick={() => !isExportingPDF && setIsExportModalOpen(false)}
                disabled={isExportingPDF}
                className="p-2 text-gray-400 hover:text-gray-600 dark:hover:text-gray-200 rounded-xl hover:bg-gray-100 dark:hover:bg-dark-bg transition-colors"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Export Progress Banner */}
            {isExportingPDF && (
              <div className="p-4 bg-blue-50 dark:bg-blue-950/40 border border-blue-200 dark:border-blue-900 rounded-2xl flex items-center gap-3 text-brand-blue animate-pulse">
                <RefreshCw className="w-5 h-5 animate-spin flex-shrink-0" />
                <div className="text-xs font-black">
                  <p>正在生成高解析度標準 A4 PDF 報告，請稍候...</p>
                  <p id="pdf-export-progress-text" className="text-[11px] font-mono text-blue-600 dark:text-blue-400">{exportProgressText || '準備中...'}</p>
                </div>
              </div>
            )}

            {/* Global Report Pagination & Format Controls */}
            <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-2 p-3 bg-blue-50/60 dark:bg-dark-bg/60 rounded-2xl border border-blue-100 dark:border-dark-border text-xs">
              <label className="flex items-center gap-2 cursor-pointer select-none font-bold text-gray-700 dark:text-gray-200">
                <input
                  type="checkbox"
                  checked={exportIncludeSummaryCover}
                  onChange={(e) => setExportIncludeSummaryCover(e.target.checked)}
                  className="w-4 h-4 rounded text-brand-blue focus:ring-brand-blue"
                />
                <span>包含報告封面審計總表 (若取消勾選則直接匯出每位導師獨立明細分頁)</span>
              </label>
              <span className="text-[11px] font-bold text-brand-blue bg-white dark:bg-dark-card px-2.5 py-1 rounded-lg border border-blue-200/60 shadow-xs whitespace-nowrap">
                📄 每位導師均獨立單獨成頁（若多於 1 頁自動開多頁）
              </span>
            </div>

            {/* Export Options Grid */}
            <div className="space-y-4">

              {/* Option 1: Full Audit Report */}
              <div className="p-4 rounded-2xl border-2 border-brand-blue/20 bg-gradient-to-r from-brand-blue/5 to-transparent hover:border-brand-blue/40 transition-all flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div className="space-y-1">
                  <div className="flex items-center gap-2">
                    <span className="px-2 py-0.5 bg-brand-blue text-white rounded text-[10px] font-black">推薦預設</span>
                    <h4 className="text-sm font-black text-gray-900 dark:text-gray-100">全體月度薪資與打卡審計總報告</h4>
                  </div>
                  <p className="text-xs font-bold text-gray-500 dark:text-gray-400">
                    完整匯出全校審計總表以及每位導師個人簽到出勤、到校課程派遣及費用報銷對帳單
                  </p>
                  <p className="text-[11px] font-mono text-brand-blue">
                    受薪導師 {allTutorsTotalPayableTutors} 人 • 總額 HK$ {formatMoney(allTutorsTotalAuditBudget)}
                  </p>
                </div>
                <button
                  onClick={handleExportFullPDF}
                  disabled={isExportingPDF}
                  className="flex items-center justify-center gap-1.5 px-4 py-2.5 bg-brand-blue hover:bg-blue-700 text-white rounded-xl text-xs font-black transition-all shadow-sm flex-shrink-0 disabled:opacity-50"
                >
                  <Printer className="w-4 h-4" />
                  <span>匯出全體報告 (.pdf)</span>
                </button>
              </div>

              {/* Option 2: Independent Branch Audit Report */}
              <div className="p-4 rounded-2xl border border-gray-200 dark:border-dark-border bg-gray-50/60 dark:bg-dark-bg/40 hover:border-gray-300 transition-all space-y-3">
                <div className="flex items-center justify-between">
                  <div className="space-y-1">
                    <div className="flex items-center gap-2">
                      <Building className="w-4 h-4 text-brand-teal" />
                      <h4 className="text-sm font-black text-gray-900 dark:text-gray-100">獨立分校審計報告 (單獨拆分)</h4>
                      <span className="px-2 py-0.5 rounded-full text-[10px] font-black bg-teal-100 text-teal-800 dark:bg-teal-900/40 dark:text-teal-300">
                        {exportBranchIncludeExpenses ? '含費用報銷' : '純簽到出勤（不含報銷）'}
                      </span>
                    </div>
                    <p className="text-xs font-bold text-gray-500 dark:text-gray-400">
                      專門獨立匯出指定分校之導師打卡與簽到出勤紀錄。預設純簽到（不包含報銷），支援將總校與炮台山分校獨立拆分。
                    </p>
                  </div>
                </div>

                <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-3 pt-1">
                  <div className="flex items-center gap-2 flex-1 bg-white dark:bg-dark-card border border-gray-200 dark:border-dark-border rounded-xl px-3 py-2">
                    <span className="text-xs font-bold text-gray-400 whitespace-nowrap">選擇分校:</span>
                    {isHQ ? (
                      <select
                        value={exportBranchId}
                        onChange={(e) => setExportBranchId(e.target.value)}
                        className="w-full text-xs font-black bg-transparent border-none focus:outline-none text-brand-teal cursor-pointer"
                      >
                        <option value="main">總校 (Main Branch 獨立)</option>
                        <option value="fortress-hill">炮台山分校 (Fortress Hill 獨立)</option>
                        {isMaster && branches.filter(b => b.id !== 'main' && b.id !== 'fortress-hill').map(b => (
                          <option key={`export-opt-${b.id}`} value={b.id}>{b.name} (獨立)</option>
                        ))}
                      </select>
                    ) : (
                      <div className="flex items-center justify-between w-full py-0.5">
                        <span className="text-xs font-black text-brand-teal">
                          {getBranchDisplayName(user.branchId || 'main')}
                        </span>
                        <span className="text-[10px] font-bold text-gray-400 bg-gray-100 dark:bg-dark-bg px-2 py-0.5 rounded-lg border border-gray-200/60">
                          分校權限：僅限匯出所屬分校
                        </span>
                      </div>
                    )}
                  </div>

                  <label className="flex items-center gap-2 cursor-pointer select-none text-xs font-bold text-gray-600 dark:text-gray-300 bg-white dark:bg-dark-card border border-gray-200 dark:border-dark-border rounded-xl px-3 py-2">
                    <input
                      type="checkbox"
                      checked={exportBranchIncludeExpenses}
                      onChange={(e) => setExportBranchIncludeExpenses(e.target.checked)}
                      className="w-4 h-4 rounded text-brand-teal focus:ring-brand-teal"
                    />
                    <span className="whitespace-nowrap">包含費用報銷</span>
                  </label>

                  <button
                    onClick={handleExportBranchPDF}
                    disabled={isExportingPDF}
                    className="flex items-center justify-center gap-1.5 px-4 py-2.5 bg-brand-teal hover:bg-teal-700 text-white rounded-xl text-xs font-black transition-all shadow-sm flex-shrink-0 disabled:opacity-50"
                  >
                    <Download className="w-4 h-4" />
                    <span>匯出【{getBranchDisplayName(exportBranchId)}】報告</span>
                  </button>
                </div>
              </div>

              {/* Option 3: Independent School Courses Audit Report */}
              <div className="p-4 rounded-2xl border border-gray-200 dark:border-dark-border bg-gray-50/60 dark:bg-dark-bg/40 hover:border-gray-300 transition-all flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div className="space-y-1">
                  <div className="flex items-center gap-2">
                    <FileText className="w-4 h-4 text-brand-pink" />
                    <h4 className="text-sm font-black text-gray-900 dark:text-gray-100">到校課程獨立審計報告</h4>
                  </div>
                  <p className="text-xs font-bold text-gray-500 dark:text-gray-400">
                    獨立單獨匯出當月全體到校課程派遣之導師出勤明細、授課時數、課堂小計、額外補貼與審計簽署
                  </p>
                  <p className="text-[11px] font-mono text-brand-pink">
                    共 {totalSchoolSessionsCount} 堂課 • 授課 {totalSchoolHours} 小時 • 總薪資 HK$ {totalSchoolGrandPay.toLocaleString()}
                  </p>
                </div>
                <button
                  onClick={handleExportSchoolCoursesPDF}
                  disabled={isExportingPDF}
                  className="flex items-center justify-center gap-1.5 px-4 py-2.5 bg-brand-pink hover:bg-pink-700 text-white rounded-xl text-xs font-black transition-all shadow-sm flex-shrink-0 disabled:opacity-50"
                >
                  <Download className="w-4 h-4" />
                  <span>匯出到校課程報告 (.pdf)</span>
                </button>
              </div>

              {/* Option 4: Independent Expense Claims Audit Report */}
              <div className="p-4 rounded-2xl border border-gray-200 dark:border-dark-border bg-gray-50/60 dark:bg-dark-bg/40 hover:border-gray-300 transition-all flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div className="space-y-1">
                  <div className="flex items-center gap-2">
                    <Receipt className="w-4 h-4 text-amber-600" />
                    <h4 className="text-sm font-black text-gray-900 dark:text-gray-100">費用報銷獨立審計報告</h4>
                  </div>
                  <p className="text-xs font-bold text-gray-500 dark:text-gray-400">
                    獨立單獨匯出當月全體已核准費用報銷清單，包含申請日期、報銷編號 (CLM-XXXX)、項目名稱、金額及發放狀態
                  </p>
                  <p className="text-[11px] font-mono text-amber-600">
                    共 {totalExpenseClaimsCount} 項報銷 • 受款導師 {totalExpenseTutorsCount} 位 • 總金額 HK$ {totalExpenseAmount.toLocaleString()}
                  </p>
                </div>
                <button
                  onClick={handleExportExpenseClaimsPDF}
                  disabled={isExportingPDF}
                  className="flex items-center justify-center gap-1.5 px-4 py-2.5 bg-amber-600 hover:bg-amber-700 text-white rounded-xl text-xs font-black transition-all shadow-sm flex-shrink-0 disabled:opacity-50"
                >
                  <Download className="w-4 h-4" />
                  <span>匯出費用報銷報告 (.pdf)</span>
                </button>
              </div>

            </div>

            {/* Footer */}
            <div className="flex items-center justify-end pt-2 border-t border-gray-100 dark:border-dark-border">
              <button
                onClick={() => setIsExportModalOpen(false)}
                disabled={isExportingPDF}
                className="px-5 py-2 text-xs font-black text-gray-600 hover:text-gray-800 dark:text-gray-400 dark:hover:text-gray-200 bg-gray-100 dark:bg-dark-bg rounded-xl transition-all"
              >
                關閉
              </button>
            </div>

          </div>
        </div>
      )}

      {/* Hidden Printable Container for Single Tutor PDF */}
      {selectedTutorDetail && (
        <div style={{ position: 'fixed', left: '-9999px', top: 0, width: '820px', zIndex: -100 }}>
          <div ref={singleTutorPdfRef}>
            {paginateTutorData(selectedTutorDetail).map((page) => (
              <div
                key={`single-pdf-page-${selectedTutorDetail.user.id}-${page.pageIndex}`}
                className="pdf-single-tutor-page w-[794px] h-[1123px] min-h-[1123px] max-h-[1123px] p-6 box-border bg-white text-gray-900 flex flex-col justify-between overflow-hidden relative font-sans mb-8"
              >
                {/* Top Area */}
                <div className="space-y-3">
                  {/* Header */}
                  {page.isFirstPage ? (
                    <div>
                      <div className="flex items-center justify-between border-b-2 border-brand-blue pb-2.5">
                        <div>
                          <h1 className="text-xl font-black text-brand-blue tracking-tight">ICanCode Limited • 導師個人薪資與打卡細項對帳單</h1>
                          <p className="text-[10px] font-bold text-gray-500 uppercase tracking-wider">Individual Payroll & Attendance Audit Statement</p>
                        </div>
                        <div className="text-right text-[11px] font-extrabold text-gray-600">
                          <p>導師: <span className="text-gray-900 font-black">{selectedTutorDetail.fullName}</span> ({selectedTutorDetail.tutorId})</p>
                          <p>審計月份: <span className="text-brand-blue font-black">{selectedMonth}</span></p>
                          <p>產出日期: {new Date().toLocaleDateString('zh-HK')}</p>
                        </div>
                      </div>

                      {/* Summary Cards */}
                      <div className="grid grid-cols-4 gap-2.5 bg-gray-50 p-2.5 rounded-xl border border-gray-200 text-center mt-2.5">
                        <div>
                          <span className="text-[10px] font-black uppercase text-gray-400">員工簽到薪資</span>
                          <p className="text-sm font-black text-brand-blue">HK$ {formatMoney(selectedTutorDetail.attendanceTotalPay)}</p>
                        </div>
                        <div>
                          <span className="text-[10px] font-black uppercase text-gray-400">到校課程薪資</span>
                          <p className="text-sm font-black text-brand-pink">HK$ {formatMoney(selectedTutorDetail.schoolCoursePay)}</p>
                        </div>
                        <div>
                          <span className="text-[10px] font-black uppercase text-gray-400">費用報銷金額</span>
                          <p className="text-sm font-black text-amber-600">HK$ {formatMoney(selectedTutorDetail.expenseClaimAmount)}</p>
                        </div>
                        <div>
                          <span className="text-[10px] font-black uppercase text-gray-400">本月應發總金額</span>
                          <p className="text-base font-black text-emerald-700">HK$ {formatMoney(selectedTutorDetail.combinedPay)}</p>
                        </div>
                      </div>
                    </div>
                  ) : (
                    <div className="flex items-center justify-between border-b-2 border-brand-blue pb-2">
                      <div>
                        <h1 className="text-base font-black text-brand-blue">ICanCode Limited • 導師個人薪資與打卡細項對帳單 (續頁)</h1>
                        <p className="text-[10px] text-gray-500 font-bold">導師姓名: {selectedTutorDetail.fullName} ({selectedTutorDetail.tutorId}) • @{selectedTutorDetail.username}</p>
                      </div>
                      <div className="text-right text-[11px] font-bold text-gray-600">
                        <p>審計月份: <span className="text-brand-blue font-black">{selectedMonth}</span></p>
                        <p>頁數: 第 {page.pageIndex + 1} / {page.totalPages} 頁</p>
                      </div>
                    </div>
                  )}

                  {/* Section 1: Attendance */}
                  {page.attendanceSlice && (
                    <div className="space-y-1">
                      <h3 className="text-xs font-black text-gray-800 border-l-4 border-brand-blue pl-2">
                        一、員工簽到打卡明細 {page.attendanceSlice.isContinued ? '(續)' : `(${selectedTutorDetail.attendanceSessions.length} 次)`}
                      </h3>
                      {page.attendanceSlice.showEmpty ? (
                        <p className="text-[10px] text-gray-400 italic bg-gray-50 p-1.5 rounded border border-gray-200">本月無員工簽到打卡紀錄</p>
                      ) : (
                        <div className="border border-gray-300 rounded-lg overflow-hidden">
                          <table className="w-full text-left text-[10px] border-collapse">
                            <thead className="bg-gray-100 text-gray-600 font-black text-[9px] uppercase border-b border-gray-300">
                              <tr>
                                <th className="p-1.5 border-r border-gray-200">日期</th>
                                <th className="p-1.5 border-r border-gray-200">打卡分校</th>
                                <th className="p-1.5 border-r border-gray-200">工作目的 / 說明</th>
                                <th className="p-1.5 border-r border-gray-200">類別 (時薪)</th>
                                <th className="p-1.5 text-center border-r border-gray-200">簽到 - 簽退</th>
                                <th className="p-1.5 text-center border-r border-gray-200">工時與計算</th>
                                <th className="p-1.5 text-right font-black">小計薪金</th>
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-gray-200">
                              {page.attendanceSlice.sessions.map((s, idx) => (
                                <tr key={`single-pdf-att-${s.date}-${s.inTime}-${idx}`}>
                                  <td className="p-1.5 border-r border-gray-200 font-bold whitespace-nowrap">{s.date}</td>
                                  <td className="p-1.5 border-r border-gray-200 font-bold text-gray-700 whitespace-nowrap">{s.branchName || '總校'}</td>
                                  <td className="p-1.5 border-r border-gray-200">{s.purpose}</td>
                                  <td className="p-1.5 border-r border-gray-200">{s.category} (${s.rate}/h)</td>
                                  <td className="p-1.5 border-r border-gray-200 text-center font-mono whitespace-nowrap">{s.inTime} - {s.outTime}</td>
                                  <td className="p-1.5 border-r border-gray-200 text-center font-bold text-gray-700">{s.timeBreakdown}</td>
                                  <td className="p-1.5 text-right font-mono font-bold text-brand-blue whitespace-nowrap">HK$ {formatMoney(s.pay)}</td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      )}
                    </div>
                  )}

                  {/* Section 2: School Courses */}
                  {page.schoolSlice && (
                    <div className="space-y-1">
                      <h3 className="text-xs font-black text-gray-800 border-l-4 border-brand-pink pl-2">
                        二、到校課程派遣明細 {page.schoolSlice.isContinued ? '(續)' : `(${selectedTutorDetail.schoolCourseCount} 堂)`}
                      </h3>
                      {page.schoolSlice.showEmpty ? (
                        <p className="text-[10px] text-gray-400 italic bg-gray-50 p-1.5 rounded border border-gray-200">本月無到校課程派遣紀錄</p>
                      ) : (
                        <div className="border border-gray-300 rounded-lg overflow-hidden">
                          <table className="w-full text-left text-[10px] border-collapse">
                            <thead className="bg-gray-100 text-gray-600 font-black text-[9px] uppercase border-b border-gray-300">
                              <tr>
                                <th className="p-1.5 border-r border-gray-200">日期</th>
                                <th className="p-1.5 border-r border-gray-200">到校課程名稱</th>
                                <th className="p-1.5 border-r border-gray-200 text-center">角色</th>
                                <th className="p-1.5 border-r border-gray-200 text-center">上課時間 (時數)</th>
                                <th className="p-1.5 border-r border-gray-200 text-center">時數與分段計算</th>
                                <th className="p-1.5 border-r border-gray-200 text-center">時薪</th>
                                <th className="p-1.5 border-r border-gray-200 text-center">補貼額與原因</th>
                                <th className="p-1.5 text-right font-black">小計薪金</th>
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-gray-200">
                              {page.schoolSlice.sessions.map((s, idx) => (
                                <tr key={`single-pdf-school-${s.date}-${s.courseName}-${idx}`}>
                                  <td className="p-1.5 border-r border-gray-200 font-bold whitespace-nowrap">{s.date}</td>
                                  <td className="p-1.5 border-r border-gray-200">{s.courseName}</td>
                                  <td className="p-1.5 border-r border-gray-200 text-center font-bold whitespace-nowrap">{s.role}</td>
                                  <td className="p-1.5 border-r border-gray-200 text-center font-mono whitespace-nowrap">{s.timeWithHours || `${s.duration}h`}</td>
                                  <td className="p-1.5 border-r border-gray-200 text-center font-bold text-gray-700">{s.timeBreakdown}</td>
                                  <td className="p-1.5 border-r border-gray-200 text-center font-mono whitespace-nowrap">{s.isMonthlyCover ? '$0.00 (月薪代課)' : (s.isTiered ? '分段時薪' : `$${formatMoney(s.rate)}/h`)}</td>
                                  <td className="p-1.5 border-r border-gray-200 text-center font-mono text-gray-700">{s.subsidyNote}</td>
                                  <td className="p-1.5 text-right font-mono font-bold text-brand-pink whitespace-nowrap">HK$ {formatMoney(s.totalPay)}</td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      )}
                    </div>
                  )}

                  {/* Section 3: Expense Claims */}
                  {page.expenseSlice && (
                    <div className="space-y-1">
                      <h3 className="text-xs font-black text-gray-800 border-l-4 border-amber-500 pl-2">
                        三、費用報銷項目明細 {page.expenseSlice.isContinued ? '(續)' : `(${selectedTutorDetail.expenseClaimCount} 項)`}
                      </h3>
                      {page.expenseSlice.showEmpty ? (
                        <p className="text-[10px] text-gray-400 italic bg-gray-50 p-1.5 rounded border border-gray-200">本月無費用報銷紀錄</p>
                      ) : (
                        <div className="border border-gray-300 rounded-lg overflow-hidden">
                          <table className="w-full text-left text-[10px] border-collapse">
                            <thead className="bg-gray-100 text-gray-600 font-black text-[9px] uppercase border-b border-gray-300">
                              <tr>
                                <th className="p-1.5 border-r border-gray-200 whitespace-nowrap">報銷編號</th>
                                <th className="p-1.5 border-r border-gray-200 whitespace-nowrap">申請日期</th>
                                <th className="p-1.5 border-r border-gray-200">費用名稱 / 項目</th>
                                <th className="p-1.5 border-r border-gray-200 whitespace-nowrap">類別</th>
                                <th className="p-1.5 border-r border-gray-200 whitespace-nowrap">結算方式</th>
                                <th className="p-1.5 text-right font-black whitespace-nowrap">報銷金額</th>
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-gray-200">
                              {page.expenseSlice.claims.map((c, idx) => (
                                <tr key={`single-pdf-exp-${c.id || idx}-${idx}`}>
                                  <td className="p-1.5 border-r border-gray-200 font-mono font-bold text-brand-blue whitespace-nowrap">{c.claimNumber}</td>
                                  <td className="p-1.5 border-r border-gray-200 font-bold whitespace-nowrap">{c.createdAt ? c.createdAt.split('T')[0].split(' ')[0] : '-'}</td>
                                  <td className="p-1.5 border-r border-gray-200">{c.title}</td>
                                  <td className="p-1.5 border-r border-gray-200 whitespace-nowrap">{c.category}</td>
                                  <td className="p-1.5 border-r border-gray-200 font-medium text-gray-600 whitespace-nowrap">已併入當月薪資發放</td>
                                  <td className="p-1.5 text-right font-mono font-bold text-amber-600 whitespace-nowrap">HK$ {formatMoney(c.amount)}</td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      )}
                    </div>
                  )}
                </div>

                {/* Bottom Area */}
                <div className="space-y-2 mt-3">
                  {/* Signatures on Last Page */}
                  {page.showSignatures && (
                    <div className="border-t-2 border-gray-300 space-y-1.5 text-[10px] font-bold text-gray-800 bg-gray-50/80 p-2.5 rounded-lg border border-gray-200">
                      <div className="grid grid-cols-2 gap-x-6 gap-y-1.5">
                        <div>
                          <span className="text-gray-800">僱員簽名:</span>
                          <span className="font-mono text-gray-400 font-normal"> ____________________________</span>
                        </div>
                        <div>
                          <span className="text-gray-800">僱主簽名:</span>
                          <span className="font-mono text-gray-400 font-normal"> ____________________________</span>
                        </div>
                        <div>
                          <span className="text-gray-800">核對人員:</span>
                          <span className="font-mono text-gray-400 font-normal"> ____________________________</span>
                        </div>
                        <div>
                          <span className="text-gray-800">薪酬支付支票號碼:</span>
                          <span className="font-mono text-gray-400 font-normal"> ____________________________</span>
                        </div>
                        <div>
                          <span className="text-gray-800">支票簽發日期:</span>
                          <span className="font-mono text-gray-400 font-normal"> ______________________</span>
                        </div>
                        <div>
                          <span className="text-gray-800">現金支票簽名:</span>
                          <span className="font-mono text-gray-400 font-normal"> ___________________________________</span>
                        </div>
                      </div>
                      <div className="pt-1 border-t border-gray-200">
                        <span className="text-gray-800">備註:</span>
                        <span className="font-mono text-gray-400 font-normal"> ______________________________________________________________________</span>
                      </div>
                    </div>
                  )}

                  {/* Page Footer */}
                  <div className="flex items-center justify-between text-[9px] text-gray-400 font-mono border-t pt-1.5">
                    <span>ICanCode Limited Portal • 導師個人薪資與打卡對帳單 • {selectedMonth}</span>
                    <span className="font-bold text-gray-500">頁數：第 {page.pageIndex + 1} / {page.totalPages} 頁</span>
                  </div>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Hidden Printable Container for Full PDF Report Rendering */}
      <div style={{ position: 'fixed', left: '-9999px', top: 0, width: '820px', zIndex: -100 }}>
        {/* Part 1: Summary Overview Pages */}
        <div ref={pdfSummaryRef}>
          {paginateSummaryList(
            tutorAuditList.filter(t =>
              onlyPayable
                ? round2(t.combinedPay) > 0
                : (round2(t.combinedPay) > 0 || t.attendanceSessions.length > 0 || t.schoolCourseCount > 0 || t.expenseClaimCount > 0)
            )
          ).map((summaryPage) => (
            <div
              key={`full-sum-page-${summaryPage.pageIndex}`}
              className="pdf-summary-page w-[794px] h-[1123px] min-h-[1123px] max-h-[1123px] p-6 box-border bg-white text-gray-900 flex flex-col justify-between overflow-hidden relative font-sans mb-8"
            >
              {/* Top Area */}
              <div className="space-y-3">
                {/* Header */}
                {summaryPage.isFirstPage ? (
                  <div>
                    <div className="flex items-center justify-between border-b-2 border-brand-blue pb-2.5">
                      <div>
                        <h1 className="text-2xl font-black text-brand-blue tracking-tight">ICanCode Limited • 月度薪資與打卡審計總表</h1>
                        <p className="text-xs font-bold text-gray-500 uppercase tracking-wider">Official Monthly Payroll & Attendance Audit Summary</p>
                      </div>
                      <div className="text-right text-xs font-extrabold text-gray-600">
                        <p>審計月份: <span className="text-brand-blue font-black">{selectedMonth}</span></p>
                        <p>產出日期: {new Date().toLocaleDateString('zh-HK')}</p>
                        <p>審計區域: <span className="text-brand-blue font-black">{selectedBranchId === 'all' ? '所有分校' : (LINKED_MAIN_BRANCHES.includes(selectedBranchId) ? '總校 & 炮台山分校 (共通)' : (branches.find(b => b.id === selectedBranchId)?.name || '本分校'))}</span></p>
                        <p>審計員: {user.fullName || user.username} ({isMaster ? '總校 Master' : '分校 Admin'})</p>
                      </div>
                    </div>

                    {/* Stat Cards */}
                    <div className="grid grid-cols-5 gap-2.5 bg-gray-50 p-2.5 rounded-xl border border-gray-200 text-center mt-2.5">
                      <div>
                        <span className="text-[10px] font-black uppercase text-gray-400">總應發薪資</span>
                        <p className="text-base font-black text-brand-blue">HK$ {formatMoney(totalAuditBudget)}</p>
                      </div>
                      <div>
                        <span className="text-[10px] font-black uppercase text-gray-400">受薪導師人數</span>
                        <p className="text-base font-black text-brand-teal">{totalPayableTutors} 人</p>
                      </div>
                      <div>
                        <span className="text-[10px] font-black uppercase text-gray-400">員工簽到薪資</span>
                        <p className="text-base font-black text-gray-700">HK$ {formatMoney(totalAttendanceBudget)}</p>
                      </div>
                      <div>
                        <span className="text-[10px] font-black uppercase text-gray-400">到校課程薪資</span>
                        <p className="text-base font-black text-brand-pink">HK$ {formatMoney(totalSchoolBudget)}</p>
                      </div>
                      <div>
                        <span className="text-[10px] font-black uppercase text-gray-400">費用報銷總額</span>
                        <p className="text-base font-black text-amber-600">HK$ {formatMoney(totalExpenseBudget)}</p>
                      </div>
                    </div>
                  </div>
                ) : (
                  <div className="flex items-center justify-between border-b-2 border-brand-blue pb-2.5">
                    <div>
                      <h1 className="text-lg font-black text-brand-blue tracking-tight">ICanCode Limited • 月度薪資與打卡審計總表 (續頁)</h1>
                      <p className="text-[10px] font-bold text-gray-500">審計月份: {selectedMonth} • 區域: {selectedBranchId === 'all' ? '所有分校' : (branches.find(b => b.id === selectedBranchId)?.name || '本分校')}</p>
                    </div>
                    <div className="text-right text-xs font-bold text-gray-600">
                      <p>頁數: 第 {summaryPage.pageIndex + 1} / {summaryPage.totalPages} 頁</p>
                    </div>
                  </div>
                )}

                {/* Summary Table */}
                <div className="space-y-1">
                  <h2 className="text-xs font-black text-gray-800 border-l-4 border-brand-blue pl-2 uppercase tracking-wider">
                    全校導師月度薪資與打卡對帳總覽 {summaryPage.pageIndex > 0 ? '(續)' : ''}
                  </h2>
                  <div className="border border-gray-300 rounded-lg overflow-hidden">
                    <table className="w-full text-left text-[11px] border-collapse">
                      <thead className="bg-gray-100 text-gray-600 font-black text-[9px] uppercase border-b border-gray-300">
                        <tr>
                          <th className="p-1.5 border-r border-gray-200">導師編號</th>
                          <th className="p-1.5 border-r border-gray-200">導師姓名</th>
                          <th className="p-1.5 border-r border-gray-200">各項工作及分校出勤拆解</th>
                          <th className="p-1.5 text-center border-r border-gray-200">簽到薪金</th>
                          <th className="p-1.5 text-center border-r border-gray-200">到校堂數</th>
                          <th className="p-1.5 text-center border-r border-gray-200">到校薪金</th>
                          <th className="p-1.5 text-center border-r border-gray-200">費用報銷</th>
                          <th className="p-1.5 text-right font-black">本月應發總金額</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-gray-200">
                        {summaryPage.tutors.map((t, idx) => (
                          <tr key={`summary-row-${t.user.id}-${idx}`} className={idx % 2 === 1 ? 'bg-gray-50/50' : ''}>
                            <td className="p-1.5 font-mono font-bold text-brand-blue border-r border-gray-200 whitespace-nowrap">{t.tutorId}</td>
                            <td className="p-1.5 font-bold border-r border-gray-200 whitespace-nowrap">{t.fullName}</td>
                            <td className="p-1.5 border-r border-gray-200">
                              <div className="flex flex-col space-y-0.5 text-[9px]">
                                {t.teachingBranchesBreakdown.length > 0 ? (
                                  t.teachingBranchesBreakdown.map((b) => (
                                    <span key={`pdf-sum-tb-${t.user.id}-${b.branchId}`} className="text-brand-blue font-bold">
                                      • 上課 ({b.branchName}): {b.hours}h (HK$ {formatMoney(b.pay)})
                                    </span>
                                  ))
                                ) : null}
                                {t.attendanceAdminMins > 0 && (
                                  <span className="text-brand-pink font-bold">
                                    • ADMIN: {(t.attendanceAdminMins / 60).toFixed(1)}h (HK$ {formatMoney(t.attendanceAdminPay)})
                                  </span>
                                )}
                                {t.attendanceSundryMins > 0 && (
                                  <span className="text-amber-700 font-bold">
                                    • 雜務: {(t.attendanceSundryMins / 60).toFixed(1)}h (HK$ {formatMoney(t.attendanceSundryPay)})
                                  </span>
                                )}
                                {t.attendanceSessions.length === 0 && (
                                  <span className="text-gray-400 italic">無簽到打卡</span>
                                )}
                              </div>
                            </td>
                            <td className="p-1.5 text-center border-r border-gray-200 font-mono whitespace-nowrap">HK$ {formatMoney(t.attendanceTotalPay)}</td>
                            <td className="p-1.5 text-center border-r border-gray-200 whitespace-nowrap">{t.schoolCourseCount} 堂</td>
                            <td className="p-1.5 text-center border-r border-gray-200 font-mono whitespace-nowrap">HK$ {formatMoney(t.schoolCoursePay)}</td>
                            <td className="p-1.5 text-center border-r border-gray-200 font-mono text-amber-600 whitespace-nowrap">HK$ {formatMoney(t.expenseClaimAmount)}</td>
                            <td className="p-1.5 text-right font-black font-mono text-emerald-700 whitespace-nowrap">HK$ {formatMoney(t.combinedPay)}</td>
                          </tr>
                        ))}
                      </tbody>
                      {summaryPage.isLastPage && (
                        <tfoot className="bg-gray-100 font-black border-t-2 border-gray-300">
                          <tr>
                            <td colSpan={3} className="p-1.5 text-right border-r border-gray-200">總計 (Grand Total):</td>
                            <td className="p-1.5 text-center border-r border-gray-200 font-mono whitespace-nowrap">HK$ {formatMoney(totalAttendanceBudget)}</td>
                            <td className="p-1.5 text-center border-r border-gray-200 whitespace-nowrap">{tutorAuditList.reduce((a, b) => a + b.schoolCourseCount, 0)} 堂</td>
                            <td className="p-1.5 text-center border-r border-gray-200 font-mono whitespace-nowrap">HK$ {formatMoney(totalSchoolBudget)}</td>
                            <td className="p-1.5 text-center border-r border-gray-200 font-mono text-amber-600 whitespace-nowrap">HK$ {formatMoney(totalExpenseBudget)}</td>
                            <td className="p-1.5 text-right font-mono text-brand-blue text-xs whitespace-nowrap">HK$ {formatMoney(totalAuditBudget)}</td>
                          </tr>
                        </tfoot>
                      )}
                    </table>
                  </div>
                </div>
              </div>

              {/* Bottom Area */}
              <div className="space-y-2 mt-3">
                {summaryPage.isLastPage && (
                  <div className="pt-3 border-t border-gray-200 grid grid-cols-2 gap-8 text-xs font-bold text-gray-600">
                    <div>
                      <p className="mb-5">審核人簽署 (Auditor Signature):</p>
                      <div className="border-b-2 border-gray-400 w-48"></div>
                      <p className="text-[10px] text-gray-400 mt-1">日期: ____年____月____日</p>
                    </div>
                    <div>
                      <p className="mb-5">財務/出糧核實蓋印 (Financial Stamp):</p>
                      <div className="border-b-2 border-gray-400 w-48"></div>
                      <p className="text-[10px] text-gray-400 mt-1">ICanCode Limited 行政中心蓋印</p>
                    </div>
                  </div>
                )}

                <div className="flex items-center justify-between text-[9px] text-gray-400 font-mono border-t pt-1.5">
                  <span>ICanCode Limited Portal • 月度薪資與打卡審計總表 • {selectedMonth}</span>
                  <span className="font-bold text-gray-500">頁數：第 {summaryPage.pageIndex + 1} / {summaryPage.totalPages} 頁</span>
                </div>
              </div>
            </div>
          ))}
        </div>

        {/* Part 2: Individual Employee Pages (All Discrete Multi-page A4 containers) */}
        <div ref={pdfContainerRef}>
          {tutorAuditList
            .filter(t =>
              onlyPayable
                ? round2(t.combinedPay) > 0
                : (round2(t.combinedPay) > 0 || t.attendanceSessions.length > 0 || t.schoolCourseCount > 0 || t.expenseClaimCount > 0)
            )
            .flatMap((tutor) =>
              paginateTutorData(tutor).map((page) => (
                <div
                  key={`employee-page-${tutor.user.id}-${page.pageIndex}`}
                  className="pdf-employee-page w-[794px] h-[1123px] min-h-[1123px] max-h-[1123px] p-6 box-border bg-white text-gray-900 flex flex-col justify-between overflow-hidden relative font-sans mb-8"
                >
                  {/* Top Content */}
                  <div className="space-y-3">
                    {/* Header */}
                    {page.isFirstPage ? (
                      <div>
                        <div className="flex items-center justify-between border-b-2 border-brand-blue pb-2.5">
                          <div className="flex items-center gap-2">
                            <div className="w-8 h-8 rounded-lg bg-brand-blue text-white flex items-center justify-center font-black text-sm">
                              iC
                            </div>
                            <div>
                              <h3 className="text-sm font-black text-gray-900">ICanCode Limited • 導師個人薪資與打卡對帳單</h3>
                              <p className="text-[10px] text-gray-500 font-mono uppercase">Personal Monthly Payroll & Attendance Audit Statement</p>
                            </div>
                          </div>
                          <div className="text-right text-[11px] font-bold text-gray-600">
                            <p>審計月份: <span className="text-brand-blue font-black">{selectedMonth}</span></p>
                            <p>產出日期: {new Date().toLocaleDateString('zh-HK')}</p>
                          </div>
                        </div>

                        {/* Profile Banner */}
                        <div className="flex items-center justify-between bg-gray-50 p-2.5 rounded-lg border border-gray-200 mt-2.5">
                          <div className="flex items-center gap-3">
                            <span className="text-xs font-black bg-brand-blue text-white px-2.5 py-1 rounded font-mono">{tutor.tutorId}</span>
                            <div>
                              <span className="text-base font-black text-gray-900 mr-2">{tutor.fullName}</span>
                              <span className="text-xs text-gray-500 font-mono">(@{tutor.username})</span>
                            </div>
                          </div>
                          <div className="text-right">
                            <span className="text-[10px] text-gray-400 font-bold block uppercase">本月應發總金額</span>
                            <span className="text-lg font-black text-emerald-700 font-mono">HK$ {formatMoney(tutor.combinedPay)}</span>
                            <span className="text-[10px] text-gray-500 font-normal block">
                              (簽到: ${formatMoney(tutor.attendanceTotalPay)} | 到校: ${formatMoney(tutor.schoolCoursePay)} | 報銷: ${formatMoney(tutor.expenseClaimAmount)})
                            </span>
                          </div>
                        </div>
                      </div>
                    ) : (
                      <div className="flex items-center justify-between border-b-2 border-brand-blue pb-2">
                        <div>
                          <h3 className="text-sm font-black text-gray-900">ICanCode Limited • 導師個人薪資與打卡對帳單 (續頁)</h3>
                          <p className="text-[10px] text-gray-500 font-bold">導師姓名: {tutor.fullName} ({tutor.tutorId}) • @{tutor.username}</p>
                        </div>
                        <div className="text-right text-[11px] font-bold text-gray-600">
                          <p>審計月份: <span className="text-brand-blue font-black">{selectedMonth}</span></p>
                          <p>頁數: 第 {page.pageIndex + 1} / {page.totalPages} 頁</p>
                        </div>
                      </div>
                    )}

                    {/* Section 1: Attendance */}
                    {page.attendanceSlice && (
                      <div className="space-y-1">
                        <div className="text-[11px] font-black text-gray-700 flex items-center justify-between">
                          <span className="flex items-center gap-1">
                            <span className="w-1.5 h-1.5 bg-brand-blue rounded-full inline-block"></span>
                            1. 員工簽到打卡記錄 {page.attendanceSlice.isContinued ? '(續)' : `(${tutor.attendanceSessions.length} 次)`}
                          </span>
                          {!page.attendanceSlice.isContinued && (
                            <span className="text-gray-500 font-normal text-[10px]">
                              總工時: {(tutor.attendanceTotalMins / 60).toFixed(1)} 小時 | 簽到薪金: HK$ {formatMoney(tutor.attendanceTotalPay)}
                            </span>
                          )}
                        </div>
                        {page.attendanceSlice.showEmpty ? (
                          <p className="text-[10px] text-gray-400 italic bg-white p-1.5 rounded border border-gray-200">本月無員工簽到打卡紀錄</p>
                        ) : (
                          <table className="w-full text-[10px] text-left border-collapse border border-gray-300 bg-white">
                            <thead className="bg-gray-100 font-black text-gray-600 border-b border-gray-300">
                              <tr>
                                <th className="p-1.5 border-r border-gray-200">日期</th>
                                <th className="p-1.5 border-r border-gray-200">打卡分校</th>
                                <th className="p-1.5 border-r border-gray-200">工作目的 / 說明</th>
                                <th className="p-1.5 border-r border-gray-200">類別 (時薪)</th>
                                <th className="p-1.5 text-center border-r border-gray-200">簽到 - 簽退</th>
                                <th className="p-1.5 text-center border-r border-gray-200">工時與計算</th>
                                <th className="p-1.5 text-right font-black">小計薪金</th>
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-gray-200">
                              {page.attendanceSlice.sessions.map((s, sIdx) => (
                                <tr key={`batch-att-${tutor.user.id}-${s.date}-${s.inTime}-${sIdx}`}>
                                  <td className="p-1.5 border-r border-gray-200 font-bold whitespace-nowrap">{s.date}</td>
                                  <td className="p-1.5 border-r border-gray-200 font-bold text-gray-700 whitespace-nowrap">{s.branchName || '總校'}</td>
                                  <td className="p-1.5 border-r border-gray-200">{s.purpose}</td>
                                  <td className="p-1.5 border-r border-gray-200">{s.category} (${s.rate}/h)</td>
                                  <td className="p-1.5 border-r border-gray-200 text-center font-mono whitespace-nowrap">{s.inTime} - {s.outTime}</td>
                                  <td className="p-1.5 border-r border-gray-200 text-center font-bold text-gray-700">{s.timeBreakdown}</td>
                                  <td className="p-1.5 text-right font-mono font-bold text-brand-blue whitespace-nowrap">HK$ {formatMoney(s.pay)}</td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        )}
                      </div>
                    )}

                    {/* Section 2: School Courses */}
                    {page.schoolSlice && (
                      <div className="space-y-1">
                        <div className="text-[11px] font-black text-gray-700 flex items-center justify-between">
                          <span className="flex items-center gap-1">
                            <span className="w-1.5 h-1.5 bg-brand-pink rounded-full inline-block"></span>
                            2. 到校課程派遣記錄 {page.schoolSlice.isContinued ? '(續)' : `(${tutor.schoolCourseCount} 堂)`}
                          </span>
                          {!page.schoolSlice.isContinued && (
                            <span className="text-gray-500 font-normal text-[10px]">
                              到校時數: {(tutor.schoolCourseMins / 60).toFixed(1)} 小時 | 到校薪金: HK$ {formatMoney(tutor.schoolCoursePay)}
                            </span>
                          )}
                        </div>
                        {page.schoolSlice.showEmpty ? (
                          <p className="text-[10px] text-gray-400 italic bg-white p-1.5 rounded border border-gray-200">本月無到校課程派遣紀錄</p>
                        ) : (
                          <table className="w-full text-[10px] text-left border-collapse border border-gray-300 bg-white">
                            <thead className="bg-gray-100 font-black text-gray-600 border-b border-gray-300">
                              <tr>
                                <th className="p-1.5 border-r border-gray-200">日期</th>
                                <th className="p-1.5 border-r border-gray-200">到校課程名稱</th>
                                <th className="p-1.5 border-r border-gray-200 text-center">角色</th>
                                <th className="p-1.5 border-r border-gray-200 text-center">上課時間 (時數)</th>
                                <th className="p-1.5 border-r border-gray-200 text-center">時數與分段計算</th>
                                <th className="p-1.5 border-r border-gray-200 text-center">時薪</th>
                                <th className="p-1.5 border-r border-gray-200 text-center">補貼額與原因</th>
                                <th className="p-1.5 text-right font-black">小計薪金</th>
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-gray-200">
                              {page.schoolSlice.sessions.map((s, sIdx) => (
                                <tr key={`batch-school-${tutor.user.id}-${s.date}-${s.courseName}-${sIdx}`}>
                                  <td className="p-1.5 border-r border-gray-200 font-bold whitespace-nowrap">{s.date}</td>
                                  <td className="p-1.5 border-r border-gray-200">{s.courseName}</td>
                                  <td className="p-1.5 border-r border-gray-200 text-center font-bold whitespace-nowrap">{s.role}</td>
                                  <td className="p-1.5 border-r border-gray-200 text-center font-mono whitespace-nowrap">{s.timeWithHours || `${s.duration}h`}</td>
                                  <td className="p-1.5 border-r border-gray-200 text-center font-bold text-gray-700">{s.timeBreakdown}</td>
                                  <td className="p-1.5 border-r border-gray-200 text-center font-mono whitespace-nowrap">{s.isMonthlyCover ? '$0.00 (月薪代課)' : (s.isTiered ? '分段時薪' : `$${formatMoney(s.rate)}/h`)}</td>
                                  <td className="p-1.5 border-r border-gray-200 text-center font-mono text-gray-700">{s.subsidyNote}</td>
                                  <td className="p-1.5 text-right font-mono font-bold text-brand-pink whitespace-nowrap">HK$ {formatMoney(s.totalPay)}</td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        )}
                      </div>
                    )}

                    {/* Section 3: Expense Claims */}
                    {page.expenseSlice && (
                      <div className="space-y-1">
                        <div className="text-[11px] font-black text-gray-700 flex items-center justify-between">
                          <span className="flex items-center gap-1">
                            <span className="w-1.5 h-1.5 bg-amber-500 rounded-full inline-block"></span>
                            3. 費用報銷項目明細 {page.expenseSlice.isContinued ? '(續)' : `(${tutor.expenseClaimCount} 項)`}
                          </span>
                          {!page.expenseSlice.isContinued && (
                            <span className="text-gray-500 font-normal text-[10px]">
                              報銷總額: HK$ {formatMoney(tutor.expenseClaimAmount)}
                            </span>
                          )}
                        </div>
                        {page.expenseSlice.showEmpty ? (
                          <p className="text-[10px] text-gray-400 italic bg-white p-1.5 rounded border border-gray-200">本月無費用報銷紀錄</p>
                        ) : (
                          <table className="w-full text-[10px] text-left border-collapse border border-gray-300 bg-white">
                            <thead className="bg-gray-100 font-black text-gray-600 border-b border-gray-300">
                              <tr>
                                <th className="p-1.5 border-r border-gray-200 whitespace-nowrap">報銷編號</th>
                                <th className="p-1.5 border-r border-gray-200 whitespace-nowrap">申請日期</th>
                                <th className="p-1.5 border-r border-gray-200">費用名稱 / 項目</th>
                                <th className="p-1.5 border-r border-gray-200 whitespace-nowrap">類別</th>
                                <th className="p-1.5 border-r border-gray-200 whitespace-nowrap">結算方式</th>
                                <th className="p-1.5 text-right font-black whitespace-nowrap">報銷金額</th>
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-gray-200">
                              {page.expenseSlice.claims.map((c, cIdx) => (
                                <tr key={`batch-exp-${tutor.user.id}-${c.id || cIdx}-${cIdx}`}>
                                  <td className="p-1.5 border-r border-gray-200 font-mono font-bold text-brand-blue whitespace-nowrap">{c.claimNumber}</td>
                                  <td className="p-1.5 border-r border-gray-200 font-bold whitespace-nowrap">{c.createdAt ? c.createdAt.split('T')[0].split(' ')[0] : '-'}</td>
                                  <td className="p-1.5 border-r border-gray-200">{c.title}</td>
                                  <td className="p-1.5 border-r border-gray-200 whitespace-nowrap">{c.category}</td>
                                  <td className="p-1.5 border-r border-gray-200 font-medium text-gray-600 whitespace-nowrap">已併入當月薪資發放</td>
                                  <td className="p-1.5 text-right font-mono font-bold text-amber-600 whitespace-nowrap">HK$ {formatMoney(c.amount)}</td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        )}
                      </div>
                    )}
                  </div>

                  {/* Bottom Area */}
                  <div className="space-y-2 mt-3">
                    {/* Signatures on Last Page */}
                    {page.showSignatures && (
                      <div className="border-t-2 border-gray-300 space-y-1.5 text-[10px] font-bold text-gray-800 bg-gray-50/80 p-2.5 rounded-lg border border-gray-200">
                        <div className="grid grid-cols-2 gap-x-6 gap-y-1.5">
                          <div>
                            <span className="text-gray-800">僱員簽名:</span>
                            <span className="font-mono text-gray-400 font-normal"> ____________________________</span>
                          </div>
                          <div>
                            <span className="text-gray-800">僱主簽名:</span>
                            <span className="font-mono text-gray-400 font-normal"> ____________________________</span>
                          </div>
                          <div>
                            <span className="text-gray-800">核對人員:</span>
                            <span className="font-mono text-gray-400 font-normal"> ____________________________</span>
                          </div>
                          <div>
                            <span className="text-gray-800">薪酬支付支票號碼:</span>
                            <span className="font-mono text-gray-400 font-normal"> ____________________________</span>
                          </div>
                          <div>
                            <span className="text-gray-800">支票簽發日期:</span>
                            <span className="font-mono text-gray-400 font-normal"> ______________________</span>
                          </div>
                          <div>
                            <span className="text-gray-800">現金支票簽名:</span>
                            <span className="font-mono text-gray-400 font-normal"> ___________________________________</span>
                          </div>
                        </div>
                        <div className="pt-1 border-t border-gray-200">
                          <span className="text-gray-800">備註:</span>
                          <span className="font-mono text-gray-400 font-normal"> ______________________________________________________________________</span>
                        </div>
                      </div>
                    )}

                    {/* Page Footer */}
                    <div className="flex items-center justify-between text-[9px] text-gray-400 font-mono border-t pt-1.5">
                      <span>ICanCode Limited Portal • 導師個人薪資與打卡對帳單 • {selectedMonth}</span>
                      <span className="font-bold text-gray-500">頁數：第 {page.pageIndex + 1} / {page.totalPages} 頁</span>
                    </div>
                  </div>
                </div>
              ))
            )}
        </div>

        {/* Part 3: Branch Independent Summary Pages */}
        <div ref={pdfBranchSummaryRef}>
          {paginateSummaryList(
            branchExportAuditList.filter(t =>
              onlyPayable
                ? (exportBranchIncludeExpenses ? round2(t.combinedPay) > 0 : round2(t.attendanceTotalPay) > 0)
                : (exportBranchIncludeExpenses
                    ? (round2(t.combinedPay) > 0 || t.attendanceSessions.length > 0 || t.expenseClaimCount > 0)
                    : (round2(t.attendanceTotalPay) > 0 || t.attendanceSessions.length > 0))
            )
          ).map((summaryPage) => (
            <div
              key={`branch-sum-${summaryPage.pageIndex}`}
              className="pdf-branch-summary-page w-[794px] h-[1123px] min-h-[1123px] max-h-[1123px] p-6 box-border bg-white text-gray-900 flex flex-col justify-between overflow-hidden relative font-sans mb-8"
            >
              {/* Top Area */}
              <div className="space-y-3">
                {/* Header */}
                {summaryPage.isFirstPage ? (
                  <div>
                    <div className="flex items-center justify-between border-b-2 border-brand-teal pb-2.5">
                      <div>
                        <h1 className="text-2xl font-black text-brand-teal tracking-tight">ICanCode Limited • {getBranchDisplayName(exportBranchId)} 月度{exportBranchIncludeExpenses ? '薪資審計' : '簽到出勤審計'}總表</h1>
                        <p className="text-xs font-bold text-gray-500 uppercase tracking-wider">Branch Monthly {exportBranchIncludeExpenses ? 'Payroll & Attendance' : 'Sign-in & Attendance'} Audit Summary {exportBranchIncludeExpenses ? '' : '(純簽到打卡，不含報銷)'}</p>
                      </div>
                      <div className="text-right text-xs font-extrabold text-gray-600">
                        <p>審計月份: <span className="text-brand-teal font-black">{selectedMonth}</span></p>
                        <p>產出日期: {new Date().toLocaleDateString('zh-HK')}</p>
                        <p>獨立分校: <span className="text-brand-teal font-black">{getBranchDisplayName(exportBranchId)}</span></p>
                        <p>審計員: {user.fullName || user.username} ({isMaster ? '總校 Master' : '分校 Admin'})</p>
                      </div>
                    </div>

                    {/* Stat Cards */}
                    <div className="grid grid-cols-4 gap-2.5 bg-gray-50 p-2.5 rounded-xl border border-gray-200 text-center mt-2.5">
                      <div>
                        <span className="text-[10px] font-black uppercase text-gray-400">
                          {exportBranchIncludeExpenses ? '分校應發薪資總額' : '分校簽到薪資總額'}
                        </span>
                        <p className="text-base font-black text-brand-teal">HK$ {formatMoney(exportBranchIncludeExpenses ? branchExportTotalAuditBudget : branchExportTotalAttendanceBudget)}</p>
                      </div>
                      <div>
                        <span className="text-[10px] font-black uppercase text-gray-400">受薪導師人數</span>
                        <p className="text-base font-black text-gray-800">{branchExportTotalPayableTutors} 人</p>
                      </div>
                      <div>
                        <span className="text-[10px] font-black uppercase text-gray-400">上課時數與薪資</span>
                        <p className="text-base font-black text-blue-700">{branchExportTotalTeachHours}h (HK$ {formatMoney(branchExportTotalTeachPay)})</p>
                      </div>
                      <div>
                        <span className="text-[10px] font-black uppercase text-gray-400">行政與雜務工時</span>
                        <p className="text-base font-black text-gray-700">{(branchExportTotalAdminHours + branchExportTotalSundryHours).toFixed(1)}h</p>
                      </div>
                    </div>
                  </div>
                ) : (
                  <div className="flex items-center justify-between border-b-2 border-brand-teal pb-2.5">
                    <div>
                      <h1 className="text-lg font-black text-brand-teal tracking-tight">ICanCode Limited • {getBranchDisplayName(exportBranchId)} 月度{exportBranchIncludeExpenses ? '薪資審計' : '簽到出勤審計'}總表 (續頁)</h1>
                      <p className="text-[10px] font-bold text-gray-500">審計月份: {selectedMonth} • 獨立分校: {getBranchDisplayName(exportBranchId)}</p>
                    </div>
                    <div className="text-right text-xs font-bold text-gray-600">
                      <p>頁數: 第 {summaryPage.pageIndex + 1} / {summaryPage.totalPages} 頁</p>
                    </div>
                  </div>
                )}

                {/* Summary Table */}
                <div className="space-y-1">
                  <h2 className="text-xs font-black text-gray-800 border-l-4 border-brand-teal pl-2 uppercase tracking-wider">
                    {getBranchDisplayName(exportBranchId)} 導師月度{exportBranchIncludeExpenses ? '薪資與打卡' : '簽到出勤'}對帳總覽 {summaryPage.pageIndex > 0 ? '(續)' : ''}
                  </h2>
                  <div className="border border-gray-300 rounded-lg overflow-hidden">
                    <table className="w-full text-left text-[11px] border-collapse">
                      <thead className="bg-gray-100 text-gray-600 font-black text-[9px] uppercase border-b border-gray-300">
                        <tr>
                          <th className="p-1.5 border-r border-gray-200">導師編號</th>
                          <th className="p-1.5 border-r border-gray-200">導師姓名</th>
                          <th className="p-1.5 border-r border-gray-200">工作出勤與時數拆解</th>
                          <th className="p-1.5 text-center border-r border-gray-200">簽到總工時</th>
                          <th className="p-1.5 text-center border-r border-gray-200">簽到薪金</th>
                          {exportBranchIncludeExpenses && (
                            <th className="p-1.5 text-center border-r border-gray-200">費用報銷</th>
                          )}
                          <th className="p-1.5 text-right font-black">
                            {exportBranchIncludeExpenses ? '分校應發薪資' : '簽到薪資小計'}
                          </th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-gray-200">
                        {summaryPage.tutors.map((t, tIdx) => (
                          <tr key={`branch-sum-p${summaryPage.pageIndex}-tutor-${t.user.id}-${tIdx}`}>
                            <td className="p-1.5 border-r border-gray-200 font-mono font-bold text-brand-teal whitespace-nowrap">{t.tutorId}</td>
                            <td className="p-1.5 border-r border-gray-200 font-black text-gray-900 whitespace-nowrap">{t.fullName}</td>
                            <td className="p-1.5 border-r border-gray-200 text-gray-600 text-[9px] leading-tight">
                              {t.teachingBranchesBreakdown.map(b => `${b.branchName}: ${b.hours}h ($${formatMoney(b.pay)})`).join(', ') || '無分校授課'}
                              {t.attendanceAdminMins > 0 ? ` | 行政: ${(t.attendanceAdminMins / 60).toFixed(1)}h` : ''}
                              {t.attendanceSundryMins > 0 ? ` | 雜務: ${(t.attendanceSundryMins / 60).toFixed(1)}h` : ''}
                            </td>
                            <td className="p-1.5 text-center font-mono font-bold text-gray-700 border-r border-gray-200 whitespace-nowrap">
                              {(t.attendanceTotalMins / 60).toFixed(1)}h
                            </td>
                            <td className="p-1.5 text-center font-mono font-bold text-brand-blue border-r border-gray-200 whitespace-nowrap">HK$ {formatMoney(t.attendanceTotalPay)}</td>
                            {exportBranchIncludeExpenses && (
                              <td className="p-1.5 text-center font-mono font-bold text-amber-600 border-r border-gray-200 whitespace-nowrap">HK$ {formatMoney(t.expenseClaimAmount)}</td>
                            )}
                            <td className="p-1.5 text-right font-mono font-black text-gray-900 whitespace-nowrap">HK$ {formatMoney(exportBranchIncludeExpenses ? t.combinedPay : t.attendanceTotalPay)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              </div>

              {/* Bottom Area */}
              <div className="space-y-2 mt-3">
                {summaryPage.isLastPage && (
                  <div className="border-t-2 border-gray-300 space-y-1.5 text-[10px] font-bold text-gray-800 bg-gray-50/80 p-2.5 rounded-lg border border-gray-200">
                    <div className="grid grid-cols-3 gap-4">
                      <div>
                        <span>分校主管簽名: ___________________________</span>
                      </div>
                      <div>
                        <span>總校審計員簽名: ___________________________</span>
                      </div>
                      <div>
                        <span>審核日期: ___________________________</span>
                      </div>
                    </div>
                  </div>
                )}
                <div className="flex items-center justify-between text-[9px] text-gray-400 font-mono border-t pt-1.5">
                  <span>ICanCode Limited • {getBranchDisplayName(exportBranchId)} 審計總表 • {selectedMonth}</span>
                  <span className="font-bold text-gray-500">頁數：第 {summaryPage.pageIndex + 1} / {summaryPage.totalPages} 頁</span>
                </div>
              </div>
            </div>
          ))}
        </div>

        {/* Part 4: Branch Independent Employee Pages */}
        <div ref={pdfBranchContainerRef}>
          {branchExportAuditList
            .filter(t =>
              onlyPayable
                ? (exportBranchIncludeExpenses ? round2(t.combinedPay) > 0 : round2(t.attendanceTotalPay) > 0)
                : (exportBranchIncludeExpenses
                    ? (round2(t.combinedPay) > 0 || t.attendanceSessions.length > 0 || t.expenseClaimCount > 0)
                    : (round2(t.attendanceTotalPay) > 0 || t.attendanceSessions.length > 0))
            )
            .map(tutor =>
              paginateTutorData(tutor, { includeSchool: false, includeExpenses: exportBranchIncludeExpenses }).map(page => (
                <div
                  key={`branch-emp-page-${tutor.user.id}-${page.pageIndex}`}
                  className="pdf-branch-employee-page w-[794px] h-[1123px] min-h-[1123px] max-h-[1123px] p-6 box-border bg-white text-gray-900 flex flex-col justify-between overflow-hidden relative font-sans mb-8"
                >
                  <div className="space-y-3">
                    {page.isFirstPage ? (
                      <div>
                        <div className="flex items-center justify-between border-b-2 border-brand-teal pb-2.5">
                          <div>
                            <h1 className="text-xl font-black text-brand-teal tracking-tight">ICanCode Limited • 導師月度{exportBranchIncludeExpenses ? '薪資與打卡細項' : '簽到出勤細項'}對帳單</h1>
                            <p className="text-[10px] font-bold text-gray-500 uppercase tracking-wider">{getBranchDisplayName(exportBranchId)} 專用對帳單 {exportBranchIncludeExpenses ? '' : '(純簽到出勤)'}</p>
                          </div>
                          <div className="text-right text-[11px] font-extrabold text-gray-600">
                            <p>導師: <span className="text-gray-900 font-black">{tutor.fullName}</span> ({tutor.tutorId})</p>
                            <p>分校: <span className="text-brand-teal font-black">{getBranchDisplayName(exportBranchId)}</span></p>
                            <p>審計月份: <span className="text-brand-teal font-black">{selectedMonth}</span></p>
                          </div>
                        </div>

                        {exportBranchIncludeExpenses ? (
                          <div className="grid grid-cols-3 gap-2.5 bg-gray-50 p-2.5 rounded-xl border border-gray-200 text-center mt-2.5">
                            <div>
                              <span className="text-[10px] font-black uppercase text-gray-400">員工簽到薪資</span>
                              <p className="text-sm font-black text-brand-blue">HK$ {formatMoney(tutor.attendanceTotalPay)}</p>
                            </div>
                            <div>
                              <span className="text-[10px] font-black uppercase text-gray-400">費用報銷金額</span>
                              <p className="text-sm font-black text-amber-600">HK$ {formatMoney(tutor.expenseClaimAmount)}</p>
                            </div>
                            <div>
                              <span className="text-[10px] font-black uppercase text-gray-400">分校應發總金額</span>
                              <p className="text-base font-black text-emerald-700">HK$ {formatMoney(tutor.combinedPay)}</p>
                            </div>
                          </div>
                        ) : (
                          <div className="grid grid-cols-3 gap-2.5 bg-gray-50 p-2.5 rounded-xl border border-gray-200 text-center mt-2.5">
                            <div>
                              <span className="text-[10px] font-black uppercase text-gray-400">簽到出勤次數</span>
                              <p className="text-sm font-black text-gray-800">{tutor.attendanceSessions.length} 次</p>
                            </div>
                            <div>
                              <span className="text-[10px] font-black uppercase text-gray-400">簽到總工時</span>
                              <p className="text-sm font-black text-blue-700">{(tutor.attendanceTotalMins / 60).toFixed(1)} 小時</p>
                            </div>
                            <div>
                              <span className="text-[10px] font-black uppercase text-gray-400">分校簽到薪金總額</span>
                              <p className="text-base font-black text-brand-teal">HK$ {formatMoney(tutor.attendanceTotalPay)}</p>
                            </div>
                          </div>
                        )}
                      </div>
                    ) : (
                      <div className="flex items-center justify-between border-b-2 border-brand-teal pb-2">
                        <span className="text-xs font-black text-brand-teal">ICanCode • {tutor.fullName} ({tutor.tutorId}) - {getBranchDisplayName(exportBranchId)} 對帳單 (續頁)</span>
                        <span className="text-[10px] text-gray-400">第 {page.pageIndex + 1} / {page.totalPages} 頁</span>
                      </div>
                    )}

                    {page.attendanceSlice && (
                      <div className="space-y-1">
                        <div className="text-[11px] font-black text-gray-700 flex items-center justify-between">
                          <span className="flex items-center gap-1">
                            <span className="w-1.5 h-1.5 bg-brand-blue rounded-full inline-block"></span>
                            員工簽到出勤明細 {page.attendanceSlice.isContinued ? '(續)' : `(${tutor.attendanceSessions.length} 次)`}
                          </span>
                        </div>
                        {page.attendanceSlice.showEmpty ? (
                          <p className="text-[10px] text-gray-400 italic bg-white p-1.5 rounded border border-gray-200">本月無打卡記錄</p>
                        ) : (
                          <table className="w-full text-[10px] text-left border-collapse border border-gray-300 bg-white">
                            <thead className="bg-gray-100 font-black text-gray-600 border-b border-gray-300">
                              <tr>
                                <th className="p-1.5 border-r border-gray-200">日期</th>
                                <th className="p-1.5 border-r border-gray-200">分校</th>
                                <th className="p-1.5 border-r border-gray-200">工作目的 / 說明</th>
                                <th className="p-1.5 border-r border-gray-200">類別 (時薪)</th>
                                <th className="p-1.5 text-center border-r border-gray-200">簽到 - 簽退</th>
                                <th className="p-1.5 text-center border-r border-gray-200">工時與計算</th>
                                <th className="p-1.5 text-right font-black">小計薪金</th>
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-gray-200">
                              {page.attendanceSlice.sessions.map((s, sIdx) => (
                                <tr key={`branch-att-${tutor.user.id}-${s.date}-${s.inTime}-${sIdx}`}>
                                  <td className="p-1.5 border-r border-gray-200 font-bold whitespace-nowrap">{s.date}</td>
                                  <td className="p-1.5 border-r border-gray-200 font-bold text-gray-700 whitespace-nowrap">{s.branchName || '總校'}</td>
                                  <td className="p-1.5 border-r border-gray-200">{s.purpose}</td>
                                  <td className="p-1.5 border-r border-gray-200">{s.category} (${s.rate}/h)</td>
                                  <td className="p-1.5 border-r border-gray-200 text-center font-mono whitespace-nowrap">{s.inTime} - {s.outTime}</td>
                                  <td className="p-1.5 border-r border-gray-200 text-center font-bold text-gray-700">{s.timeBreakdown}</td>
                                  <td className="p-1.5 text-right font-mono font-bold text-brand-blue whitespace-nowrap">HK$ {formatMoney(s.pay)}</td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        )}
                      </div>
                    )}

                    {exportBranchIncludeExpenses && page.expenseSlice && (
                      <div className="space-y-1">
                        <div className="text-[11px] font-black text-gray-700 flex items-center justify-between">
                          <span className="flex items-center gap-1">
                            <span className="w-1.5 h-1.5 bg-amber-500 rounded-full inline-block"></span>
                            費用報銷明細 {page.expenseSlice.isContinued ? '(續)' : `(${tutor.expenseClaimCount} 項)`}
                          </span>
                        </div>
                        {page.expenseSlice.showEmpty ? (
                          <p className="text-[10px] text-gray-400 italic bg-white p-1.5 rounded border border-gray-200">本月無費用報銷紀錄</p>
                        ) : (
                          <table className="w-full text-[10px] text-left border-collapse border border-gray-300 bg-white">
                            <thead className="bg-gray-100 font-black text-gray-600 border-b border-gray-300">
                              <tr>
                                <th className="p-1.5 border-r border-gray-200 whitespace-nowrap">報銷編號</th>
                                <th className="p-1.5 border-r border-gray-200 whitespace-nowrap">申請日期</th>
                                <th className="p-1.5 border-r border-gray-200">費用名稱 / 項目</th>
                                <th className="p-1.5 border-r border-gray-200 whitespace-nowrap">類別</th>
                                <th className="p-1.5 border-r border-gray-200 whitespace-nowrap">結算方式</th>
                                <th className="p-1.5 text-right font-black whitespace-nowrap">報銷金額</th>
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-gray-200">
                              {page.expenseSlice.claims.map((c, cIdx) => (
                                <tr key={`branch-exp-${tutor.user.id}-${c.id || cIdx}-${cIdx}`}>
                                  <td className="p-1.5 border-r border-gray-200 font-mono font-bold text-brand-blue whitespace-nowrap">{c.claimNumber}</td>
                                  <td className="p-1.5 border-r border-gray-200 font-bold whitespace-nowrap">{c.createdAt ? c.createdAt.split('T')[0].split(' ')[0] : '-'}</td>
                                  <td className="p-1.5 border-r border-gray-200">{c.title}</td>
                                  <td className="p-1.5 border-r border-gray-200 whitespace-nowrap">{c.category}</td>
                                  <td className="p-1.5 border-r border-gray-200 font-medium text-gray-600 whitespace-nowrap">已併入當月薪資發放</td>
                                  <td className="p-1.5 text-right font-mono font-bold text-amber-600 whitespace-nowrap">HK$ {formatMoney(c.amount)}</td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        )}
                      </div>
                    )}
                  </div>

                  <div className="space-y-2 mt-3">
                    {page.showSignatures && (
                      <div className="border-t-2 border-gray-300 space-y-1.5 text-[10px] font-bold text-gray-800 bg-gray-50/80 p-2.5 rounded-lg border border-gray-200">
                        <div className="grid grid-cols-2 gap-x-6 gap-y-1.5">
                          <div>
                            <span className="text-gray-800">僱員簽名: ____________________________</span>
                          </div>
                          <div>
                            <span className="text-gray-800">分校主管簽名: ____________________________</span>
                          </div>
                        </div>
                      </div>
                    )}
                    <div className="flex items-center justify-between text-[9px] text-gray-400 font-mono border-t pt-1.5">
                      <span>ICanCode Limited • {getBranchDisplayName(exportBranchId)} • {exportBranchIncludeExpenses ? '薪資對帳單' : '簽到出勤表'} • {selectedMonth}</span>
                      <span className="font-bold text-gray-500">頁數：第 {page.pageIndex + 1} / {page.totalPages} 頁</span>
                    </div>
                  </div>
                </div>
              ))
            )}
        </div>

        {/* Part 5: Independent School Courses Audit PDF - Overview Summary Cover */}
        <div ref={pdfSchoolSummaryRef}>
          <div className="pdf-school-summary-page w-[794px] h-[1123px] min-h-[1123px] max-h-[1123px] p-6 box-border bg-white text-gray-900 flex flex-col justify-between overflow-hidden relative font-sans mb-8">
            <div className="space-y-3">
              <div>
                <div className="flex items-center justify-between border-b-2 border-brand-pink pb-2.5">
                  <div>
                    <h1 className="text-2xl font-black text-brand-pink tracking-tight">ICanCode Limited • 到校課程派遣與薪資審計總表</h1>
                    <p className="text-xs font-bold text-gray-500 uppercase tracking-wider">Independent School Courses & Tutor Payroll Audit Summary</p>
                  </div>
                  <div className="text-right text-xs font-extrabold text-gray-600">
                    <p>審計月份: <span className="text-brand-pink font-black">{selectedMonth}</span></p>
                    <p>產出日期: {new Date().toLocaleDateString('zh-HK')}</p>
                    <p>審計員: {user.fullName || user.username} (總校 Master)</p>
                  </div>
                </div>

                <div className="grid grid-cols-5 gap-2.5 bg-pink-50/50 p-2.5 rounded-xl border border-pink-200 text-center mt-2.5">
                  <div>
                    <span className="text-[10px] font-black uppercase text-gray-400">到校總堂數</span>
                    <p className="text-base font-black text-brand-pink">{totalSchoolSessionsCount} 堂</p>
                  </div>
                  <div>
                    <span className="text-[10px] font-black uppercase text-gray-400">授課總時數</span>
                    <p className="text-base font-black text-gray-800">{totalSchoolHours} 小時</p>
                  </div>
                  <div>
                    <span className="text-[10px] font-black uppercase text-gray-400">基本授課薪金</span>
                    <p className="text-base font-black text-gray-800">HK$ {formatMoney(totalSchoolBasePay)}</p>
                  </div>
                  <div>
                    <span className="text-[10px] font-black uppercase text-gray-400">額外補貼總計</span>
                    <p className="text-base font-black text-blue-600">HK$ {formatMoney(totalSchoolSubsidies)}</p>
                  </div>
                  <div>
                    <span className="text-[10px] font-black uppercase text-gray-400">到校應發總額</span>
                    <p className="text-base font-black text-brand-pink">HK$ {formatMoney(totalSchoolGrandPay)}</p>
                  </div>
                </div>

                {/* Tutor summary table */}
                {schoolTutorsSummary.length > 0 && (
                  <div className="mt-3 space-y-1">
                    <h2 className="text-xs font-black text-gray-800 border-l-4 border-brand-pink pl-2 uppercase tracking-wider">
                      各導師到校課程授課匯總
                    </h2>
                    <div className="border border-gray-300 rounded-lg overflow-hidden">
                      <table className="w-full text-left text-[10px] border-collapse">
                        <thead className="bg-gray-100 text-gray-600 font-black text-[9px] uppercase border-b border-gray-300">
                          <tr>
                            <th className="p-1.5 border-r border-gray-200">導師編號</th>
                            <th className="p-1.5 border-r border-gray-200">導師姓名</th>
                            <th className="p-1.5 text-center border-r border-gray-200">主教堂數</th>
                            <th className="p-1.5 text-center border-r border-gray-200">助教堂數</th>
                            <th className="p-1.5 text-center border-r border-gray-200">總堂數</th>
                            <th className="p-1.5 text-center border-r border-gray-200">總時數</th>
                            <th className="p-1.5 text-right border-r border-gray-200">額外補貼</th>
                            <th className="p-1.5 text-right font-black">到校薪金合計</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-gray-200">
                          {schoolTutorsSummary.map((st, stIdx) => (
                            <tr key={`school-sum-cover-tutor-${st.userId || st.tutorId || stIdx}-${stIdx}`}>
                              <td className="p-1 border-r border-gray-200 font-mono font-bold text-brand-pink">{st.tutorId}</td>
                              <td className="p-1 border-r border-gray-200 font-black text-gray-900">{st.fullName}</td>
                              <td className="p-1 text-center border-r border-gray-200">{st.mainCount} 堂</td>
                              <td className="p-1 text-center border-r border-gray-200">{st.asstCount} 堂</td>
                              <td className="p-1 text-center font-bold border-r border-gray-200">{st.totalSessions} 堂</td>
                              <td className="p-1 text-center font-mono border-r border-gray-200">{st.totalHours} h</td>
                              <td className="p-1 text-right font-mono text-blue-600 border-r border-gray-200">HK$ {formatMoney(st.totalSubsidies)}</td>
                              <td className="p-1 text-right font-mono font-black text-brand-pink">HK$ {formatMoney(st.totalPay)}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                )}
              </div>
            </div>

            {/* Bottom Area */}
            <div className="space-y-2 mt-3">
              <div className="border-t-2 border-gray-300 space-y-1.5 text-[10px] font-bold text-gray-800 bg-gray-50/80 p-2.5 rounded-lg border border-gray-200">
                <div className="grid grid-cols-3 gap-4">
                  <div>
                    <span>總校審計員簽名: ___________________________</span>
                  </div>
                  <div>
                    <span>到校課程主管簽名: ___________________________</span>
                  </div>
                  <div>
                    <span>核准發放日期: ___________________________</span>
                  </div>
                </div>
              </div>
              <div className="flex items-center justify-between text-[9px] text-gray-400 font-mono border-t pt-1.5">
                <span>ICanCode Limited • 到校課程獨立審計總表 • {selectedMonth}</span>
                <span className="font-bold text-gray-500">封面審計總表</span>
              </div>
            </div>
          </div>
        </div>

        {/* Part 5B: Independent School Courses - Individual Tutor Dedicated Multi-Pages */}
        <div ref={pdfSchoolContainerRef}>
          {allTutorsAuditList
            .filter(tutor => (tutor.schoolCourseSessions || []).length > 0)
            .map((tutor) => {
              const mainCount = tutor.schoolCourseSessions.filter(s => s.role === '主教').length;
              const asstCount = tutor.schoolCourseSessions.filter(s => s.role === '助教').length;
              return paginateTutorSchoolCourses(tutor.schoolCourseSessions).map((page) => (
                <div
                  key={`sch-emp-page-${tutor.user.id}-${page.pageIndex}`}
                  className="pdf-school-employee-page w-[794px] h-[1123px] min-h-[1123px] max-h-[1123px] p-6 box-border bg-white text-gray-900 flex flex-col justify-between overflow-hidden relative font-sans mb-8"
                >
                  <div className="space-y-3">
                    {page.isFirstPage ? (
                      <div>
                        <div className="flex items-center justify-between border-b-2 border-brand-pink pb-2.5">
                          <div>
                            <h1 className="text-xl font-black text-brand-pink tracking-tight">ICanCode Limited • 導師到校課程授課派遣明細單</h1>
                            <p className="text-[10px] font-bold text-gray-500 uppercase tracking-wider">Independent School Course Teaching Statement</p>
                          </div>
                          <div className="text-right text-[11px] font-extrabold text-gray-600">
                            <p>導師: <span className="text-gray-900 font-black">{tutor.fullName}</span> ({tutor.tutorId})</p>
                            <p>審計月份: <span className="text-brand-pink font-black">{selectedMonth}</span></p>
                          </div>
                        </div>

                        <div className="grid grid-cols-4 gap-2.5 bg-pink-50/50 p-2.5 rounded-xl border border-pink-200 text-center mt-2.5">
                          <div>
                            <span className="text-[10px] font-black uppercase text-gray-400">授課總堂數</span>
                            <p className="text-base font-black text-brand-pink">
                              {tutor.schoolCourseCount} 堂 <span className="text-[10px] font-normal text-gray-500">({mainCount} 主教 / {asstCount} 助教)</span>
                            </p>
                          </div>
                          <div>
                            <span className="text-[10px] font-black uppercase text-gray-400">授課總時數</span>
                            <p className="text-base font-black text-gray-800">{(tutor.schoolCourseMins / 60).toFixed(1)} 小時</p>
                          </div>
                          <div>
                            <span className="text-[10px] font-black uppercase text-gray-400">額外補貼總額</span>
                            <p className="text-base font-black text-blue-600">HK$ {formatMoney(tutor.schoolCourseSubsidies)}</p>
                          </div>
                          <div>
                            <span className="text-[10px] font-black uppercase text-gray-400">到校薪金合計</span>
                            <p className="text-base font-black text-emerald-700">HK$ {formatMoney(tutor.schoolCoursePay)}</p>
                          </div>
                        </div>
                      </div>
                    ) : (
                      <div className="flex items-center justify-between border-b-2 border-brand-pink pb-2">
                        <div>
                          <h3 className="text-sm font-black text-gray-900">ICanCode Limited • 導師到校課程授課派遣明細 (續頁)</h3>
                          <p className="text-[10px] font-bold text-gray-500">導師: {tutor.fullName} ({tutor.tutorId})</p>
                        </div>
                        <div className="text-right text-[11px] font-bold text-gray-600">
                          <p>審計月份: <span className="text-brand-pink font-black">{selectedMonth}</span></p>
                          <p>頁數: 第 {page.pageIndex + 1} / {page.totalPages} 頁</p>
                        </div>
                      </div>
                    )}

                    <div className="space-y-1">
                      <div className="text-[11px] font-black text-gray-700 flex items-center justify-between">
                        <span className="flex items-center gap-1">
                          <span className="w-1.5 h-1.5 bg-brand-pink rounded-full inline-block"></span>
                          到校課程派遣明細 {page.pageIndex > 0 ? '(續)' : `(${tutor.schoolCourseCount} 堂)`}
                        </span>
                      </div>
                      <div className="border border-gray-300 rounded-lg overflow-hidden">
                        <table className="w-full text-left text-[10px] border-collapse bg-white">
                          <thead className="bg-gray-100 font-black text-gray-600 border-b border-gray-300 text-[9px] uppercase">
                            <tr>
                              <th className="p-1.5 border-r border-gray-200 whitespace-nowrap">上課日期</th>
                              <th className="p-1.5 border-r border-gray-200">到校學校 / 課程名稱</th>
                              <th className="p-1.5 border-r border-gray-200 text-center whitespace-nowrap">角色</th>
                              <th className="p-1.5 border-r border-gray-200 text-center whitespace-nowrap">時間 (時數)</th>
                              <th className="p-1.5 border-r border-gray-200 text-center">時薪與分段計算</th>
                              <th className="p-1.5 border-r border-gray-200 text-center">補貼額與原因</th>
                              <th className="p-1.5 text-right font-black whitespace-nowrap">小計薪金</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-gray-200">
                            {page.sessions.map((s, idx) => (
                              <tr key={`tutor-sch-${tutor.user.id}-${s.date}-${s.courseName}-${idx}`}>
                                <td className="p-1.5 border-r border-gray-200 font-bold whitespace-nowrap">{s.date}</td>
                                <td className="p-1.5 border-r border-gray-200 font-medium">{s.courseName}</td>
                                <td className="p-1.5 border-r border-gray-200 text-center font-bold whitespace-nowrap">
                                  <span className={`px-1.5 py-0.5 rounded text-[9px] font-black ${s.role === '主教' ? 'bg-pink-100 text-pink-700' : 'bg-blue-100 text-blue-700'}`}>
                                    {s.role}
                                  </span>
                                </td>
                                <td className="p-1.5 border-r border-gray-200 text-center font-mono whitespace-nowrap">{s.timeWithHours || `${s.duration}h`}</td>
                                <td className="p-1.5 border-r border-gray-200 text-center text-[9px] text-gray-700 font-bold">{s.timeBreakdown || (s.isTiered ? '分段時薪' : `$${formatMoney(s.rate)}/h`)}</td>
                                <td className="p-1.5 border-r border-gray-200 text-center text-[9px] font-mono text-gray-700">{s.subsidyNote}</td>
                                <td className="p-1.5 text-right font-mono font-bold text-brand-pink whitespace-nowrap">HK$ {formatMoney(s.totalPay)}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  </div>

                  <div className="space-y-2 mt-3">
                    {page.showSignatures && (
                      <div className="border-t-2 border-gray-300 space-y-1.5 text-[10px] font-bold text-gray-800 bg-gray-50/80 p-2.5 rounded-lg border border-gray-200">
                        <div className="grid grid-cols-3 gap-4">
                          <div>
                            <span className="text-gray-800">導師簽名: ___________________________</span>
                          </div>
                          <div>
                            <span className="text-gray-800">到校課程主管簽名: ___________________________</span>
                          </div>
                          <div>
                            <span className="text-gray-800">核准發放日期: ___________________________</span>
                          </div>
                        </div>
                      </div>
                    )}
                    <div className="flex items-center justify-between text-[9px] text-gray-400 font-mono border-t pt-1.5">
                      <span>ICanCode Limited • 到校課程派遣明細 • {tutor.fullName} ({tutor.tutorId}) • {selectedMonth}</span>
                      <span className="font-bold text-gray-500">頁數：第 {page.pageIndex + 1} / {page.totalPages} 頁</span>
                    </div>
                  </div>
                </div>
              ));
            })}
        </div>

        {/* Part 6: Independent Expense Claims Audit PDF - Overview Summary Cover */}
        <div ref={pdfExpenseSummaryRef}>
          <div className="pdf-expense-summary-page w-[794px] h-[1123px] min-h-[1123px] max-h-[1123px] p-6 box-border bg-white text-gray-900 flex flex-col justify-between overflow-hidden relative font-sans mb-8">
            <div className="space-y-3">
              <div>
                <div className="flex items-center justify-between border-b-2 border-amber-500 pb-2.5">
                  <div>
                    <h1 className="text-2xl font-black text-amber-600 tracking-tight">ICanCode Limited • 費用報銷審計總表</h1>
                    <p className="text-xs font-bold text-gray-500 uppercase tracking-wider">Independent Expense Claims & Reimbursement Audit Summary</p>
                  </div>
                  <div className="text-right text-xs font-extrabold text-gray-600">
                    <p>審計月份: <span className="text-amber-600 font-black">{selectedMonth}</span></p>
                    <p>產出日期: {new Date().toLocaleDateString('zh-HK')}</p>
                    <p>審計員: {user.fullName || user.username}</p>
                  </div>
                </div>

                <div className="grid grid-cols-4 gap-2.5 bg-amber-50/50 p-2.5 rounded-xl border border-amber-200 text-center mt-2.5">
                  <div>
                    <span className="text-[10px] font-black uppercase text-gray-400">費用報銷總項目</span>
                    <p className="text-base font-black text-amber-600">{totalExpenseClaimsCount} 項</p>
                  </div>
                  <div>
                    <span className="text-[10px] font-black uppercase text-gray-400">獲批報銷導師</span>
                    <p className="text-base font-black text-gray-800">{totalExpenseTutorsCount} 人</p>
                  </div>
                  <div>
                    <span className="text-[10px] font-black uppercase text-gray-400">報銷核准總金額</span>
                    <p className="text-base font-black text-amber-600">HK$ {totalExpenseAmount.toLocaleString()}</p>
                  </div>
                  <div>
                    <span className="text-[10px] font-black uppercase text-gray-400">發放結算形式</span>
                    <p className="text-sm font-black text-emerald-700">已併入當月薪資發放</p>
                  </div>
                </div>

                {/* Tutor summary table */}
                {expenseTutorsSummary.length > 0 && (
                  <div className="mt-3 space-y-1">
                    <h2 className="text-xs font-black text-gray-800 border-l-4 border-amber-500 pl-2 uppercase tracking-wider">
                      各受款導師報銷匯總
                    </h2>
                    <div className="border border-gray-300 rounded-lg overflow-hidden">
                      <table className="w-full text-left text-[10px] border-collapse">
                        <thead className="bg-gray-100 text-gray-600 font-black text-[9px] uppercase border-b border-gray-300">
                          <tr>
                            <th className="p-1.5 border-r border-gray-200">導師編號</th>
                            <th className="p-1.5 border-r border-gray-200">導師姓名</th>
                            <th className="p-1.5 text-center border-r border-gray-200">報銷項目數</th>
                            <th className="p-1.5 text-right border-r border-gray-200">報銷總額</th>
                            <th className="p-1.5 text-center">結算處理</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-gray-200">
                          {expenseTutorsSummary.map((et, etIdx) => (
                            <tr key={`exp-sum-cover-tutor-${et.userId || et.tutorId || etIdx}-${etIdx}`}>
                              <td className="p-1 border-r border-gray-200 font-mono font-bold text-amber-600">{et.tutorId}</td>
                              <td className="p-1 border-r border-gray-200 font-black text-gray-900">{et.fullName}</td>
                              <td className="p-1 text-center font-bold border-r border-gray-200">{et.claimsCount} 項</td>
                              <td className="p-1 text-right font-mono font-black text-amber-600 border-r border-gray-200">HK$ {et.totalAmount.toLocaleString()}</td>
                              <td className="p-1 text-center font-medium text-gray-600 text-[9px]">{et.settlementNote}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                )}
              </div>
            </div>

            {/* Bottom Area */}
            <div className="space-y-2 mt-3">
              <div className="border-t-2 border-gray-300 space-y-1.5 text-[10px] font-bold text-gray-800 bg-gray-50/80 p-2.5 rounded-lg border border-gray-200">
                <div className="grid grid-cols-3 gap-4">
                  <div>
                    <span>核准審核員簽名: ___________________________</span>
                  </div>
                  <div>
                    <span>財務出納簽名: ___________________________</span>
                  </div>
                  <div>
                    <span>支付發放日期: ___________________________</span>
                  </div>
                </div>
              </div>
              <div className="flex items-center justify-between text-[9px] text-gray-400 font-mono border-t pt-1.5">
                <span>ICanCode Limited • 費用報銷獨立審計總表 • {selectedMonth}</span>
                <span className="font-bold text-gray-500">封面審計總表</span>
              </div>
            </div>
          </div>
        </div>

        {/* Part 6B: Independent Expense Claims - Individual Tutor Dedicated Multi-Pages */}
        <div ref={pdfExpenseContainerRef}>
          {allTutorsAuditList
            .filter(tutor => (tutor.expenseClaims || []).length > 0)
            .map((tutor) => {
              return paginateTutorExpenseClaims(tutor.expenseClaims).map((page) => (
                <div
                  key={`exp-emp-page-${tutor.user.id}-${page.pageIndex}`}
                  className="pdf-expense-employee-page w-[794px] h-[1123px] min-h-[1123px] max-h-[1123px] p-6 box-border bg-white text-gray-900 flex flex-col justify-between overflow-hidden relative font-sans mb-8"
                >
                  <div className="space-y-3">
                    {page.isFirstPage ? (
                      <div>
                        <div className="flex items-center justify-between border-b-2 border-amber-500 pb-2.5">
                          <div>
                            <h1 className="text-xl font-black text-amber-600 tracking-tight">ICanCode Limited • 導師費用報銷核准明細單</h1>
                            <p className="text-[10px] font-bold text-gray-500 uppercase tracking-wider">Independent Expense Claims & Reimbursement Statement</p>
                          </div>
                          <div className="text-right text-[11px] font-extrabold text-gray-600">
                            <p>受款導師: <span className="text-gray-900 font-black">{tutor.fullName}</span> ({tutor.tutorId})</p>
                            <p>審計月份: <span className="text-amber-600 font-black">{selectedMonth}</span></p>
                          </div>
                        </div>

                        <div className="grid grid-cols-3 gap-2.5 bg-amber-50/50 p-2.5 rounded-xl border border-amber-200 text-center mt-2.5">
                          <div>
                            <span className="text-[10px] font-black uppercase text-gray-400">報銷核准項目</span>
                            <p className="text-base font-black text-amber-600">{tutor.expenseClaimCount} 項</p>
                          </div>
                          <div>
                            <span className="text-[10px] font-black uppercase text-gray-400">報銷核准總額</span>
                            <p className="text-base font-black text-amber-700">HK$ {formatMoney(tutor.expenseClaimAmount)}</p>
                          </div>
                          <div>
                            <span className="text-[10px] font-black uppercase text-gray-400">結算發放形式</span>
                            <p className="text-sm font-black text-emerald-700">已併入當月薪資發放</p>
                          </div>
                        </div>
                      </div>
                    ) : (
                      <div className="flex items-center justify-between border-b-2 border-amber-500 pb-2">
                        <div>
                          <h3 className="text-sm font-black text-gray-900">ICanCode Limited • 導師費用報銷核准明細單 (續頁)</h3>
                          <p className="text-[10px] font-bold text-gray-500">導師: {tutor.fullName} ({tutor.tutorId})</p>
                        </div>
                        <div className="text-right text-[11px] font-bold text-gray-600">
                          <p>審計月份: <span className="text-amber-600 font-black">{selectedMonth}</span></p>
                          <p>頁數: 第 {page.pageIndex + 1} / {page.totalPages} 頁</p>
                        </div>
                      </div>
                    )}

                    <div className="space-y-1">
                      <div className="text-[11px] font-black text-gray-700 flex items-center justify-between">
                        <span className="flex items-center gap-1">
                          <span className="w-1.5 h-1.5 bg-amber-500 rounded-full inline-block"></span>
                          費用報銷明細 {page.pageIndex > 0 ? '(續)' : `(${tutor.expenseClaimCount} 項)`}
                        </span>
                      </div>
                      <div className="border border-gray-300 rounded-lg overflow-hidden">
                        <table className="w-full text-left text-[10px] border-collapse bg-white">
                          <thead className="bg-gray-100 font-black text-gray-600 border-b border-gray-300 text-[9px] uppercase">
                            <tr>
                              <th className="p-1.5 border-r border-gray-200 whitespace-nowrap">報銷編號</th>
                              <th className="p-1.5 border-r border-gray-200 whitespace-nowrap">申請日期</th>
                              <th className="p-1.5 border-r border-gray-200">費用名稱 / 項目</th>
                              <th className="p-1.5 border-r border-gray-200 whitespace-nowrap">類別</th>
                              <th className="p-1.5 border-r border-gray-200 whitespace-nowrap">結算方式</th>
                              <th className="p-1.5 text-right font-black whitespace-nowrap">報銷金額</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-gray-200">
                            {page.claims.map((c, idx) => (
                              <tr key={`tutor-exp-${tutor.user.id}-${c.id || idx}-${idx}`}>
                                <td className="p-1.5 border-r border-gray-200 font-mono font-bold text-brand-blue whitespace-nowrap">{c.claimNumber}</td>
                                <td className="p-1.5 border-r border-gray-200 font-bold whitespace-nowrap">{c.createdAt ? c.createdAt.split('T')[0].split(' ')[0] : '-'}</td>
                                <td className="p-1.5 border-r border-gray-200 font-medium">{c.title}</td>
                                <td className="p-1.5 border-r border-gray-200 whitespace-nowrap">{c.category}</td>
                                <td className="p-1.5 border-r border-gray-200 font-medium text-gray-600 whitespace-nowrap">已併入當月薪資發放</td>
                                <td className="p-1.5 text-right font-mono font-bold text-amber-600 whitespace-nowrap">HK$ {formatMoney(c.amount)}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  </div>

                  <div className="space-y-2 mt-3">
                    {page.showSignatures && (
                      <div className="border-t-2 border-gray-300 space-y-1.5 text-[10px] font-bold text-gray-800 bg-gray-50/80 p-2.5 rounded-lg border border-gray-200">
                        <div className="grid grid-cols-3 gap-4">
                          <div>
                            <span className="text-gray-800">僱員簽名: ___________________________</span>
                          </div>
                          <div>
                            <span className="text-gray-800">財務審計員簽名: ___________________________</span>
                          </div>
                          <div>
                            <span className="text-gray-800">支付發放日期: ___________________________</span>
                          </div>
                        </div>
                      </div>
                    )}
                    <div className="flex items-center justify-between text-[9px] text-gray-400 font-mono border-t pt-1.5">
                      <span>ICanCode Limited • 費用報銷明細 • {tutor.fullName} ({tutor.tutorId}) • {selectedMonth}</span>
                      <span className="font-bold text-gray-500">頁數：第 {page.pageIndex + 1} / {page.totalPages} 頁</span>
                    </div>
                  </div>
                </div>
              ));
            })}
        </div>
      </div>

    </div>
  );
}
