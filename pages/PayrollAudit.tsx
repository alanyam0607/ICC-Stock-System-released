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
import { supabase, handleSupabaseError } from '../supabase';
import { calculateTutorPayment, getAssistantTutors } from './SchoolCourses';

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
}

interface ExpenseClaimDetail {
  id: string;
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

  // Master, HQ Admin, Branch Admin, and Tutors can all access
  const canAccess = isSystemAdmin || isBranchRole || isTutorRole;

  // Whether school course salary component is displayed & included in total
  // System Admin & Tutors see school course salary. Branch view only provides attendance salary.
  const showSchoolCourseSalary = isSystemAdmin || isTutorRole;

  const LINKED_MAIN_BRANCHES = ['main', 'fortress-hill'];
  const isLinkedMain = (bId: string | undefined | null) => !bId || bId === 'main' || bId === 'fortress-hill';

  const isBranchMatch = (itemBranchId: string | undefined | null, filterBranchId: string) => {
    if (filterBranchId === 'all') return true;
    if (LINKED_MAIN_BRANCHES.includes(filterBranchId)) {
      return isLinkedMain(itemBranchId);
    }
    return itemBranchId === filterBranchId;
  };

  const currentBranch = branches.find(b => b.id === user.branchId);

  // Branch filter state (System Admin defaults to 'all', Branch Admin/Tutors locked to user branch)
  const [selectedBranchId, setSelectedBranchId] = useState<string>(() => {
    if (isSystemAdmin) return 'all';
    return user.branchId || 'main';
  });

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

  // Ref for PDF export container
  const pdfContainerRef = useRef<HTMLDivElement>(null);
  const pdfSummaryRef = useRef<HTMLDivElement>(null);
  const singleTutorPdfRef = useRef<HTMLDivElement>(null);

  // Load raw data for selected month
  const loadMonthData = async () => {
    if (!canAccess) return;
    setLoading(true);
    try {
      // 1. Fetch School Courses
      const { data: coursesData, error: courseErr } = await supabase
        .from('school_courses')
        .select('*');

      // 2. Fetch School Course Sessions for month
      const { data: sessionsData, error: sessErr } = await supabase
        .from('school_course_sessions')
        .select('*');

      // 3. Fetch Attendance Logs for selected month (with date range + fallback)
      const startOfMonth = `${selectedMonth}-01T00:00:00.000Z`;
      const nextMonthDate = new Date(`${selectedMonth}-01T00:00:00Z`);
      nextMonthDate.setMonth(nextMonthDate.getMonth() + 1);
      const endOfMonth = nextMonthDate.toISOString();

      let { data: logsData, error: logErr } = await supabase
        .from('attendance_logs')
        .select('*')
        .gte('timestamp', `${selectedMonth}-01`)
        .lt('timestamp', endOfMonth)
        .order('timestamp', { ascending: true });

      // Fallback if range query returns empty or errors (e.g. custom date formats)
      if (logErr || !logsData || logsData.length === 0) {
        const { data: fallbackLogs, error: fallbackErr } = await supabase
          .from('attendance_logs')
          .select('*')
          .order('timestamp', { ascending: false })
          .limit(2000);
        if (!fallbackErr && fallbackLogs) {
          logsData = fallbackLogs;
        }
      }

      // 4. Fetch Approved/Claimed Expense Claims
      let fetchedClaims: any[] = [];
      try {
        const { data: claimsData, error: claimsErr } = await supabase
          .from('expense_claims')
          .select('*')
          .in('status', ['approved', 'claimed']);

        if (!claimsErr && claimsData) {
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

      setDbSchoolCourses(coursesData || []);
      setDbSchoolSessions(sessionsData || []);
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
  }, [selectedMonth, canAccess]);

  // Helper to match a log to a user profile by id, username, or tutorId
  const findUserForLog = (log: any, usersList: User[]): User | null => {
    if (!log) return null;
    const targetId = log.user_id || log.username;
    if (!targetId) return null;

    return usersList.find(u => 
      u.id === targetId || 
      (u.username && u.username === targetId) || 
      (u.tutorId && u.tutorId === targetId) ||
      (log.username && (u.username === log.username || u.fullName === log.username))
    ) || null;
  };

  // Helper to check if a log belongs to selectedMonth
  const isLogInSelectedMonth = (log: any, monthStr: string): boolean => {
    if (!log) return false;
    const ts = log.timestamp || log.original_timestamp || '';
    if (!ts) return false;
    if (ts.startsWith(monthStr)) return true;
    if (ts.split('T')[0].startsWith(monthStr)) return true;
    try {
      const d = new Date(ts);
      if (!isNaN(d.getTime())) {
        const yr = d.getFullYear();
        const m = String(d.getMonth() + 1).padStart(2, '0');
        if (`${yr}-${m}` === monthStr) return true;
      }
    } catch (e) {}
    return false;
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
    const sid = String(sessionTutorId).trim();
    return (
      (isValidId(tutor.id) && tutor.id.trim() === sid) ||
      (isValidId(tutor.username) && tutor.username.trim() === sid) ||
      (isValidId(tutor.tutorId) && tutor.tutorId.trim() === sid)
    );
  };

  // Compute Audit Data per Tutor
  const tutorAuditList = useMemo<TutorAuditData[]>(() => {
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

            const pay = (durMins / 60) * rate;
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
              calculationNote: `${category} [${branchName}] ($${rate}/h) x ${(durMins / 60).toFixed(2)}h = HK$ ${Math.round(pay)}`,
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
      .filter(s => s.session_date && s.session_date.startsWith(selectedMonth))
      .sort((a, b) => {
        const dateDiff = (a.session_date || '').localeCompare(b.session_date || '');
        if (dateDiff !== 0) return dateDiff;
        const timeA = a.start_time || '';
        const timeB = b.start_time || '';
        return timeA.localeCompare(timeB);
      });
    const schoolSessionsByUser: Record<string, SchoolSessionDetail[]> = {};

    // 3. Process Expense Claims for selected month
    // Match by created_at or reviewed_at falling within selectedMonth
    const monthExpenseClaims = dbExpenseClaims.filter(c => {
      const dateToCheck = c.reviewed_at || c.created_at || '';
      return dateToCheck.startsWith(selectedMonth);
    });

    const expenseClaimsByUser: Record<string, ExpenseClaimDetail[]> = {};

    // Helper to match expense claim to a user
    const findUserForClaim = (claim: any, usersList: User[]): User | null => {
      if (!claim) return null;
      const targetId = claim.applicant_id || claim.applicantId;
      const targetName = claim.applicant_name || claim.applicantName;
      return usersList.find(u =>
        (targetId && (u.id === targetId || u.username === targetId || u.tutorId === targetId)) ||
        (targetName && (u.username === targetName || u.fullName === targetName))
      ) || null;
    };

    // Group expense claims by matched user ID
    monthExpenseClaims.forEach(claim => {
      const matched = findUserForClaim(claim, users);
      const key = matched ? matched.id : (claim.applicant_id || claim.applicantId);
      if (key) {
        if (!expenseClaimsByUser[key]) expenseClaimsByUser[key] = [];
        expenseClaimsByUser[key].push({
          id: claim.id,
          title: claim.title || '費用報銷',
          category: claim.category || '雜費',
          amount: Number(claim.amount || 0),
          receiptUrl: claim.receipt_url || claim.receiptUrl || '',
          paymentMethod: claim.payment_method || claim.paymentMethod || 'fps_phone',
          paymentAccountInfo: claim.payment_account_info || claim.paymentAccountInfo || '',
          status: claim.status || 'approved',
          createdAt: claim.created_at || claim.createdAt || '',
          reviewedAt: claim.reviewed_at || claim.reviewedAt || ''
        });
      }
    });

    // Sort expense claims for each user chronologically by date
    Object.values(expenseClaimsByUser).forEach(claims => {
      claims.sort((a, b) => {
        const dateA = (a.reviewedAt || a.createdAt || '').split('T')[0];
        const dateB = (b.reviewedAt || b.createdAt || '').split('T')[0];
        return dateA.localeCompare(dateB);
      });
    });

    // Gather candidate users based on role and branch selection
    const candidateUserMap = new Map<string, User>();

    if (isTutorRole) {
      // Tutors can only view their OWN data ("導師都可以查自己當月資料")
      const selfUser = users.find(u => u.id === user.id || u.username === user.username || (u.tutorId && u.tutorId === user.tutorId)) || user;
      if (selfUser) {
        candidateUserMap.set(selfUser.id, selfUser);
      }
    } else {
      // System Admin & Branch Managers
      users.forEach(u => {
        if (!u.id) return;
        const uBranch = u.branchId || 'main';
        if (!isBranchMatch(uBranch, selectedBranchId)) return;
        candidateUserMap.set(u.id, u);
      });

      monthLogs.forEach(l => {
        const matched = findUserForLog(l, users);
        if (matched) {
          const uBranch = matched.branchId || 'main';
          if (isBranchMatch(uBranch, selectedBranchId)) {
            if (!candidateUserMap.has(matched.id)) candidateUserMap.set(matched.id, matched);
          }
        } else {
          const fallbackId = l.user_id || l.username;
          const logBranch = l.branch_id || 'main';
          if (fallbackId && isBranchMatch(logBranch, selectedBranchId)) {
            if (!candidateUserMap.has(fallbackId)) {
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

      // Include users with approved expense claims in this month
      monthExpenseClaims.forEach(c => {
        const matched = findUserForClaim(c, users);
        if (matched) {
          const uBranch = matched.branchId || 'main';
          if (isBranchMatch(uBranch, selectedBranchId)) {
            if (!candidateUserMap.has(matched.id)) candidateUserMap.set(matched.id, matched);
          }
        } else {
          const fallbackId = c.applicant_id || c.applicantId;
          const applicantName = c.applicant_name || c.applicantName || fallbackId;
          const branchId = c.branch_id || c.branchId || 'main';
          if (fallbackId && isBranchMatch(branchId, selectedBranchId)) {
            if (!candidateUserMap.has(fallbackId)) {
              candidateUserMap.set(fallbackId, {
                id: fallbackId,
                username: applicantName,
                fullName: applicantName,
                role: (c.applicant_role || c.applicantRole || UserRole.TUTOR) as UserRole,
                branchId: branchId,
                teachingRate: 0,
                adminRate: 0
              });
            }
          }
        }
      });
    }

    const tutorUsers = Array.from(candidateUserMap.values());

    tutorUsers.forEach(tutor => {
      const userSessions: SchoolSessionDetail[] = [];

      monthSchoolSessions.forEach(s => {
        const isMain = isTutorMatch(s.main_tutor_id, tutor) && 
                       s.main_tutor_status !== 'vacant' && 
                       s.main_tutor_status !== 'not_needed' &&
                       s.main_tutor_status !== 'leave_requested';

        const asstList = getAssistantTutors(s);
        const targetAsst = !isMain ? asstList.find(a => 
          isTutorMatch(a.tutor_id, tutor) && 
          a.status !== 'vacant' && 
          a.status !== 'not_needed' &&
          a.status !== 'leave_requested'
        ) : null;

        const isAsst = !isMain && !!targetAsst;

        if (isMain || isAsst) {
          const course = dbSchoolCourses.find(c => c.id === s.course_id);
          const duration = s.base_duration || 1.0;
          const mealBreak = s.meal_break_duration || 0;
          const rate = isMain ? (s.main_tutor_rate || 0) : (targetAsst?.rate || s.assistant_tutor_rate || 0);
          const hrSub = isMain ? (s.main_tutor_hour_subsidy || 0) : (targetAsst?.hour_subsidy || s.assistant_tutor_hour_subsidy || 0);
          const rateSub = isMain ? (s.main_tutor_rate_subsidy || 0) : (targetAsst?.rate_subsidy || s.assistant_tutor_rate_subsidy || 0);
          const extraSub = isMain ? (s.main_tutor_extra_subsidy || 0) : (targetAsst?.extra_subsidy || s.assistant_tutor_extra_subsidy || 0);
          const rateTiers = isMain ? s.main_tutor_rate_tiers : (targetAsst?.rate_tiers || s.assistant_tutor_rate_tiers);

          const subsidyReason = isMain
            ? (s.main_tutor_subsidy_reason || course?.main_tutor_subsidy_reason || '')
            : (targetAsst?.subsidy_reason || s.assistant_tutor_subsidy_reason || course?.assistant_tutor_subsidy_reason || '');

          const calc = calculateTutorPayment(duration, rate, hrSub, rateSub, extraSub, mealBreak, rateTiers);

          let timeBreakdown = '';
          if (calc.isTiered && rateTiers && rateTiers.length > 0) {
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
          const totalSubAmount = calc.hourSubsidyAmount + calc.extraSubsidy;
          if (totalSubAmount > 0) {
            const parts = [];
            if (calc.hourSubsidy > 0) parts.push(`+${calc.hourSubsidy}h時數補貼($${calc.hourSubsidyAmount})`);
            if (calc.extraSubsidy > 0) parts.push(`+$${calc.extraSubsidy}額外補貼`);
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
          const timeWithHours = timeSlot ? `${timeSlot} (${duration}h)` : `${duration} 小時`;

          userSessions.push({
            date: s.session_date || '',
            courseName: course?.course_name || s.course_name || '到校課程',
            role: isMain ? '主教' : '助教',
            startTime: sStartTime,
            endTime: sEndTime,
            timeSlot: timeSlot,
            timeWithHours: timeWithHours,
            duration: calc.netDuration,
            baseDuration: duration,
            mealBreakDuration: mealBreak,
            rate: calc.finalRate,
            subsidies: totalSubAmount,
            subsidyReason: subsidyReason,
            timeBreakdown: timeBreakdown,
            subsidyNote: subsidyNote,
            isTiered: !!calc.isTiered,
            rateTiers: rateTiers,
            totalPay: calc.total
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
      const attList = attendanceSessionsByUser[tutor.id] || [];
      const schList = schoolSessionsByUser[tutor.id] || [];
      const expList = expenseClaimsByUser[tutor.id] || [];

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
          attAdminPay += a.pay;
        } else if (a.category === '雜務') {
          attSundryMins += a.durationMinutes;
          attSundryPay += a.pay;
        } else {
          attTeachMins += a.durationMinutes;
          attTeachPay += a.pay;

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
          teachingByBranchMap[bId].pay += a.pay;
          teachingByBranchMap[bId].count += 1;
        }
      });

      const teachingBranchesBreakdown = Object.values(teachingByBranchMap).map(tb => ({
        ...tb,
        hours: Number((tb.minutes / 60).toFixed(1))
      }));

      const attTotalMins = attTeachMins + attAdminMins + attSundryMins;
      const attTotalPay = attTeachPay + attAdminPay + attSundryPay;

      let schPay = 0;
      let schMins = 0;
      let schSubsidies = 0;

      schList.forEach(s => {
        schPay += s.totalPay;
        schMins += (s.duration * 60);
        schSubsidies += s.subsidies;
      });

      let expAmount = 0;
      expList.forEach(e => {
        expAmount += e.amount;
      });

      // Build summary text for segmented calculations and subsidy reasons
      const summaryParts: string[] = [];

      schList.forEach(s => {
        if (s.isTiered) {
          summaryParts.push(`${s.date} [${s.courseName}] ${s.timeBreakdown}`);
        } else if (s.mealBreakDuration > 0) {
          summaryParts.push(`${s.date} [${s.courseName}] 扣除 ${s.mealBreakDuration}h 膳食`);
        }
        if (s.subsidies > 0 || s.subsidyReason) {
          summaryParts.push(`${s.date} [${s.courseName}] 補貼 $${s.subsidies}${s.subsidyReason ? ` (原因: ${s.subsidyReason})` : ''}`);
        }
      });

      attList.forEach(a => {
        if (a.lunchMinutes > 0) {
          summaryParts.push(`${a.date} [簽到] 扣除 ${a.lunchMinutes}分鐘午休`);
        }
      });

      expList.forEach(e => {
        summaryParts.push(`[費用報銷] ${e.title} ($${e.amount})`);
      });

      const segmentedAndSubsidySummary = summaryParts.length > 0
        ? summaryParts.join('； ')
        : '標準時薪計算 (無特別分段/補貼)';

      // For branch role, showSchoolCourseSalary is false, so combinedPay equals attendanceTotalPay + expAmount.
      // For system admin and tutor, showSchoolCourseSalary is true, so combinedPay equals attendanceTotalPay + schPay + expAmount.
      const combinedPay = showSchoolCourseSalary ? (attTotalPay + schPay + expAmount) : (attTotalPay + expAmount);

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
        schoolCourseMins: schMins,
        schoolCoursePay: schPay,
        schoolCourseSubsidies: schSubsidies,
        schoolCourseSessions: schList,
        expenseClaimCount: expList.length,
        expenseClaimAmount: expAmount,
        expenseClaims: expList,
        segmentedAndSubsidySummary,
        combinedPay
      };
    }).sort((a, b) => b.combinedPay - a.combinedPay);
  }, [isSystemAdmin, isBranchRole, isTutorRole, selectedBranchId, showSchoolCourseSalary, user, users, dbAttendanceLogs, dbSchoolSessions, dbSchoolCourses, dbExpenseClaims, selectedMonth]);

  // Filtered List for UI
  const filteredAuditList = useMemo(() => {
    return tutorAuditList.filter(item => {
      if (onlyPayable && Math.round(item.combinedPay) <= 0) {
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
  const totalAuditBudget = useMemo(() => tutorAuditList.reduce((acc, t) => acc + t.combinedPay, 0), [tutorAuditList]);
  const totalPayableTutors = useMemo(() => tutorAuditList.filter(t => t.combinedPay > 0).length, [tutorAuditList]);
  const totalAttendanceBudget = useMemo(() => tutorAuditList.reduce((acc, t) => acc + t.attendanceTotalPay, 0), [tutorAuditList]);
  const totalSchoolBudget = useMemo(() => tutorAuditList.reduce((acc, t) => acc + t.schoolCoursePay, 0), [tutorAuditList]);
  const totalExpenseBudget = useMemo(() => tutorAuditList.reduce((acc, t) => acc + t.expenseClaimAmount, 0), [tutorAuditList]);

  // Export Excel
  const handleExportExcel = () => {
    try {
      const wb = XLSX.utils.book_new();
      const exportList = onlyPayable ? tutorAuditList.filter(t => Math.round(t.combinedPay) > 0) : tutorAuditList;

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
          ? t.teachingBranchesBreakdown.map(b => `${b.branchName}: ${b.hours}h ($${Math.round(b.pay)})`).join('; ')
          : '無';

        return [
          t.tutorId,
          t.fullName,
          t.username,
          teachingBreakdownStr,
          `${(t.attendanceTeachingMins / 60).toFixed(1)} 小時`,
          `$${Math.round(t.attendanceTeachingPay)}`,
          `${(t.attendanceAdminMins / 60).toFixed(1)} 小時`,
          `$${Math.round(t.attendanceAdminPay)}`,
          `${(t.attendanceSundryMins / 60).toFixed(1)} 小時`,
          `$${Math.round(t.attendanceSundryPay)}`,
          `${(t.attendanceTotalMins / 60).toFixed(1)} 小時`,
          `$${Math.round(t.attendanceTotalPay)}`,
          `${t.schoolCourseCount} 堂`,
          `${(t.schoolCourseMins / 60).toFixed(1)} 小時`,
          `$${Math.round(t.schoolCoursePay)}`,
          `${t.expenseClaimCount} 項`,
          `$${Math.round(t.expenseClaimAmount)}`,
          `HK$ ${Math.round(t.combinedPay).toLocaleString()}`
        ];
      });

      // Add Grand Total row
      const expTeachBudget = exportList.reduce((a, b) => a + b.attendanceTeachingPay, 0);
      const expAdminBudget = exportList.reduce((a, b) => a + b.attendanceAdminPay, 0);
      const expSundryBudget = exportList.reduce((a, b) => a + b.attendanceSundryPay, 0);
      const expAttBudget = exportList.reduce((a, b) => a + b.attendanceTotalPay, 0);
      const expSchBudget = exportList.reduce((a, b) => a + b.schoolCoursePay, 0);
      const expClaimBudget = exportList.reduce((a, b) => a + b.expenseClaimAmount, 0);
      const expTotalBudget = exportList.reduce((a, b) => a + b.combinedPay, 0);

      summaryRows.push([
        "總計", "全體導師", "---",
        "---",
        `${(exportList.reduce((a, b) => a + b.attendanceTeachingMins, 0) / 60).toFixed(1)} 小時`,
        `$${Math.round(expTeachBudget)}`,
        `${(exportList.reduce((a, b) => a + b.attendanceAdminMins, 0) / 60).toFixed(1)} 小時`,
        `$${Math.round(expAdminBudget)}`,
        `${(exportList.reduce((a, b) => a + b.attendanceSundryMins, 0) / 60).toFixed(1)} 小時`,
        `$${Math.round(expSundryBudget)}`,
        `${(exportList.reduce((a, b) => a + b.attendanceTotalMins, 0) / 60).toFixed(1)} 小時`,
        `$${Math.round(expAttBudget)}`,
        `${exportList.reduce((a, b) => a + b.schoolCourseCount, 0)} 堂`,
        `${(exportList.reduce((a, b) => a + b.schoolCourseMins, 0) / 60).toFixed(1)} 小時`,
        `$${Math.round(expSchBudget)}`,
        `${exportList.reduce((a, b) => a + b.expenseClaimCount, 0)} 項`,
        `$${Math.round(expClaimBudget)}`,
        `HK$ ${Math.round(expTotalBudget).toLocaleString()}`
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
            `HK$ ${Math.round(s.pay)}`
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
            s.isTiered ? '分段時薪' : `$${s.rate}`,
            s.timeBreakdown,
            `$${s.subsidies}`,
            s.subsidyReason || '無',
            `HK$ ${Math.round(s.totalPay)}`
          ]);
        });
      });

      const wsSch = XLSX.utils.aoa_to_sheet([schHeaders, ...schRows]);
      XLSX.utils.book_append_sheet(wb, wsSch, "全體到校明細");

      // Sheet 4: Expense Claims Details
      const expHeaders = ["導師編號", "導師全名", "申請日期/審批日期", "費用項目", "類別", "報銷金額 (HK$)", "狀態", "發放說明"];
      const expRows: any[][] = [];

      exportList.forEach(t => {
        t.expenseClaims.forEach(c => {
          expRows.push([
            t.tutorId,
            t.fullName,
            c.reviewedAt ? c.reviewedAt.split('T')[0] : c.createdAt.split('T')[0],
            c.title,
            c.category,
            `HK$ ${Math.round(c.amount)}`,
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
          `HK$ ${Math.round(t.combinedPay).toLocaleString()}`,
          "簽到薪金:",
          `HK$ ${Math.round(t.attendanceTotalPay)}`,
          "到校薪金:",
          `HK$ ${Math.round(t.schoolCoursePay)}`,
          "費用報銷:",
          `HK$ ${Math.round(t.expenseClaimAmount)}`
        ]);
        empRows.push([]);

        // Work Breakdown Summary
        const tbStr = t.teachingBranchesBreakdown.length > 0
          ? t.teachingBranchesBreakdown.map(b => `${b.branchName}上課: ${b.hours}h ($${Math.round(b.pay)})`).join(', ')
          : '無上課打卡';
        const adminStr = t.attendanceAdminMins > 0 ? `ADMIN: ${(t.attendanceAdminMins / 60).toFixed(1)}h ($${Math.round(t.attendanceAdminPay)})` : '無ADMIN';
        const sundryStr = t.attendanceSundryMins > 0 ? `雜務: ${(t.attendanceSundryMins / 60).toFixed(1)}h ($${Math.round(t.attendanceSundryPay)})` : '無雜務';
        
        empRows.push(["工作與分校拆解:", tbStr, "", adminStr, "", sundryStr]);
        empRows.push([]);

        // Attendance Table
        empRows.push([
          "1. 員工簽到打卡記錄",
          `共 ${t.attendanceSessions.length} 次`,
          "",
          `總工時: ${(t.attendanceTotalMins / 60).toFixed(1)} 小時`,
          "",
          `簽到薪金: HK$ ${Math.round(t.attendanceTotalPay)}`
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
              `HK$ ${Math.round(s.pay)}`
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
          `到校薪金: HK$ ${Math.round(t.schoolCoursePay)}`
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
              s.isTiered ? '分段時薪' : `$${s.rate}`,
              s.subsidyNote,
              `HK$ ${Math.round(s.totalPay)}`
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
          `報銷總額: HK$ ${Math.round(t.expenseClaimAmount)}`
        ]);
        empRows.push(["日期", "費用名稱 / 項目", "類別", "報銷金額 (HK$)", "發放方式備註"]);

        if (t.expenseClaims.length > 0) {
          t.expenseClaims.forEach(c => {
            empRows.push([
              c.reviewedAt ? c.reviewedAt.split('T')[0] : c.createdAt.split('T')[0],
              c.title,
              c.category,
              `HK$ ${Math.round(c.amount)}`,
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

  const paginateTutorData = (tutor: TutorAuditData): TutorPageStructure[] => {
    const attList = [...(tutor.attendanceSessions || [])].sort((a, b) => {
      const dateDiff = (a.date || '').localeCompare(b.date || '');
      if (dateDiff !== 0) return dateDiff;
      return (a.inTime || '').localeCompare(b.inTime || '');
    });
    const schList = [...(tutor.schoolCourseSessions || [])].sort((a, b) => {
      const dateDiff = (a.date || '').localeCompare(b.date || '');
      if (dateDiff !== 0) return dateDiff;
      return (a.startTime || '').localeCompare(b.startTime || '');
    });
    const expList = [...(tutor.expenseClaims || [])].sort((a, b) => {
      const dateA = (a.reviewedAt || a.createdAt || '').split('T')[0];
      const dateB = (b.reviewedAt || b.createdAt || '').split('T')[0];
      return dateA.localeCompare(dateB);
    });
    const totalRows = attList.length + schList.length + expList.length;

    // Single Page if compact enough to fit nicely with signature block (up to 18 rows)
    if (totalRows <= 18) {
      return [{
        pageIndex: 0,
        totalPages: 1,
        isFirstPage: true,
        isLastPage: true,
        attendanceSlice: { sessions: attList, isContinued: false, showEmpty: attList.length === 0 },
        schoolSlice: { sessions: schList, isContinued: false, showEmpty: schList.length === 0 },
        expenseSlice: { claims: expList, isContinued: false, showEmpty: expList.length === 0 },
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

      // 3. Expenses
      if (attIdx >= attList.length && schIdx >= schList.length && spaceLeft > 2 && expIdx < expList.length) {
        pageExpContinued = expIdx > 0;
        const take = Math.min(spaceLeft - 2, expList.length - expIdx);
        if (take > 0) {
          pageExp = expList.slice(expIdx, expIdx + take);
          expIdx += take;
          spaceLeft -= (take + 1);
        }
      } else if (expList.length === 0 && isFirst && attIdx >= attList.length && schIdx >= schList.length) {
        pageExpEmpty = true;
        spaceLeft -= 1;
      }

      const allDone = attIdx >= attList.length && schIdx >= schList.length && expIdx >= expList.length;

      pages.push({
        isFirstPage: isFirst,
        isLastPage: allDone,
        attendanceSlice: pageAtt || pageAttEmpty ? { sessions: pageAtt || [], isContinued: pageAttContinued, showEmpty: pageAttEmpty } : undefined,
        schoolSlice: pageSch || pageSchEmpty ? { sessions: pageSch || [], isContinued: pageSchContinued, showEmpty: pageSchEmpty } : undefined,
        expenseSlice: pageExp || pageExpEmpty ? { claims: pageExp || [], isContinued: pageExpContinued, showEmpty: pageExpEmpty } : undefined,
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

  // Export Full Month PDF (Multi-page clean A4 layout)
  const handleExportPDF = async () => {
    setIsExportingPDF(true);
    notify('正在繪製並生成標準 A4 多頁 PDF 審計報告，請稍候...', 'info');

    try {
      const pdf = new jsPDF({
        orientation: 'p',
        unit: 'mm',
        format: 'a4',
        compress: true
      });
      const pdfWidth = pdf.internal.pageSize.getWidth();
      const pdfHeight = pdf.internal.pageSize.getHeight();
      let isFirstPage = true;

      // 1. Cover / Summary Overview Pages
      if (pdfSummaryRef.current) {
        const summaryPages = pdfSummaryRef.current.querySelectorAll<HTMLElement>('.pdf-summary-page');
        for (let i = 0; i < summaryPages.length; i++) {
          const pageEl = summaryPages[i];
          const canvas = await html2canvas(pageEl, {
            scale: 2,
            useCORS: true,
            logging: false,
            backgroundColor: '#ffffff',
            width: 794,
            height: 1123
          });
          const imgData = canvas.toDataURL('image/png');

          if (!isFirstPage) {
            pdf.addPage('a4', 'p');
          } else {
            isFirstPage = false;
          }
          pdf.addImage(imgData, 'PNG', 0, 0, pdfWidth, pdfHeight, undefined, 'FAST');
        }
      }

      // 2. Individual Employee Pages (Standard discrete A4 pages)
      if (pdfContainerRef.current) {
        const empPages = pdfContainerRef.current.querySelectorAll<HTMLElement>('.pdf-employee-page');
        for (let i = 0; i < empPages.length; i++) {
          const pageEl = empPages[i];
          const canvas = await html2canvas(pageEl, {
            scale: 2,
            useCORS: true,
            logging: false,
            backgroundColor: '#ffffff',
            width: 794,
            height: 1123
          });
          const imgData = canvas.toDataURL('image/png');

          if (!isFirstPage) {
            pdf.addPage('a4', 'p');
          } else {
            isFirstPage = false;
          }
          pdf.addImage(imgData, 'PNG', 0, 0, pdfWidth, pdfHeight, undefined, 'FAST');
        }
      }

      const fileName = `ICanCode_月度薪資與打卡審計報告_${selectedMonth}.pdf`;
      pdf.save(fileName);
      notify(`已成功匯出標準 A4 PDF 審計報告：${fileName}`, 'success');
    } catch (err: any) {
      console.error(err);
      notify('生成 PDF 失敗，請重試', 'error');
    } finally {
      setIsExportingPDF(false);
    }
  };

  // Export Single Tutor Itemized Detail PDF
  const handleExportSingleTutorPDF = async (tutorData: TutorAuditData) => {
    if (!singleTutorPdfRef.current) return;
    try {
      notify(`正在繪製 ${tutorData.fullName} 個人打卡與薪資細項 PDF...`, 'info');
      const pdf = new jsPDF({
        orientation: 'p',
        unit: 'mm',
        format: 'a4',
        compress: true
      });
      const pdfWidth = pdf.internal.pageSize.getWidth();
      const pdfHeight = pdf.internal.pageSize.getHeight();

      const tutorPages = singleTutorPdfRef.current.querySelectorAll<HTMLElement>('.pdf-single-tutor-page');
      for (let i = 0; i < tutorPages.length; i++) {
        if (i > 0) {
          pdf.addPage('a4', 'p');
        }
        const pageEl = tutorPages[i];
        const canvas = await html2canvas(pageEl, {
          scale: 2,
          useCORS: true,
          logging: false,
          backgroundColor: '#ffffff',
          width: 794,
          height: 1123
        });
        const imgData = canvas.toDataURL('image/png');
        pdf.addImage(imgData, 'PNG', 0, 0, pdfWidth, pdfHeight, undefined, 'FAST');
      }

      const fileName = `ICanCode_導師個人薪資對帳細項_${tutorData.fullName}_${selectedMonth}.pdf`;
      pdf.save(fileName);
      notify(`已成功匯出個人細項 PDF 報告：${fileName}`, 'success');
    } catch (err: any) {
      console.error(err);
      notify('生成個人 PDF 失敗，請重試', 'error');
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
            HK$ {Math.round(totalAuditBudget).toLocaleString()}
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
            HK$ {Math.round(totalAttendanceBudget).toLocaleString()}
          </div>
          <p className="text-[10px] text-gray-400 font-bold">上課、ADMIN、雜務打卡總額</p>
        </div>

        <div className="p-5 bg-white dark:bg-dark-card border border-gray-150 dark:border-dark-border rounded-2xl shadow-sm space-y-1">
          <span className="text-[10px] font-black uppercase tracking-wider text-gray-400">到校課程薪資小計</span>
          {showSchoolCourseSalary ? (
            <>
              <div className="text-2xl font-black text-brand-pink tabular-nums">
                HK$ {Math.round(totalSchoolBudget).toLocaleString()}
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
            HK$ {Math.round(totalExpenseBudget).toLocaleString()}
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
            onClick={handleExportPDF}
            disabled={isExportingPDF}
            className="flex items-center gap-1.5 px-4 py-2 bg-brand-blue hover:bg-blue-700 text-white rounded-xl text-xs font-black transition-all shadow-sm disabled:opacity-50"
          >
            <Printer className="w-4 h-4" />
            <span>{isExportingPDF ? '生成 PDF 中...' : '匯出 PDF 審計報告 (.pdf)'}</span>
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
                            HK$ {Math.round(item.attendanceTotalPay).toLocaleString()}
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
                                上課 ({b.branchName}): {b.hours}h (${Math.round(b.pay)})
                              </span>
                            ))
                          ) : null}

                          {item.attendanceAdminMins > 0 && (
                            <span className="inline-flex items-center gap-1 text-[10px] font-extrabold text-pink-700 dark:text-pink-300 bg-pink-50 dark:bg-pink-950/50 px-2 py-0.5 rounded-lg border border-pink-200 dark:border-pink-800">
                              <span className="w-1.5 h-1.5 rounded-full bg-brand-pink"></span>
                              ADMIN: {(item.attendanceAdminMins / 60).toFixed(1)}h (${Math.round(item.attendanceAdminPay)})
                            </span>
                          )}

                          {item.attendanceSundryMins > 0 && (
                            <span className="inline-flex items-center gap-1 text-[10px] font-extrabold text-amber-700 dark:text-amber-300 bg-amber-50 dark:bg-amber-950/50 px-2 py-0.5 rounded-lg border border-amber-200 dark:border-amber-800">
                              <span className="w-1.5 h-1.5 rounded-full bg-amber-500"></span>
                              雜務: {(item.attendanceSundryMins / 60).toFixed(1)}h (${Math.round(item.attendanceSundryPay)})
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
                            HK$ {Math.round(item.schoolCoursePay).toLocaleString()}
                          </span>
                          <span className="text-[10px] text-gray-400 font-bold">
                            {item.schoolCourseCount} 堂課堂 (含補貼 ${Math.round(item.schoolCourseSubsidies)})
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
                          HK$ {Math.round(item.expenseClaimAmount).toLocaleString()}
                        </span>
                        <span className="text-[10px] text-gray-400 font-bold">
                          {item.expenseClaimCount > 0 ? `${item.expenseClaimCount} 項報銷` : '無'}
                        </span>
                      </div>
                    </td>

                    <td className="px-6 py-4 text-center">
                      <span className="text-base font-black text-emerald-600 dark:text-emerald-400 tabular-nums bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800 px-3.5 py-1.5 rounded-xl inline-block">
                        HK$ {Math.round(item.combinedPay).toLocaleString()}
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
                  <p className="text-lg font-black text-brand-blue">HK$ {Math.round(selectedTutorDetail.attendanceTotalPay).toLocaleString()}</p>
                </div>
                <div>
                  <span className="text-[10px] font-black uppercase text-gray-400">到校課程薪資</span>
                  {showSchoolCourseSalary ? (
                    <p className="text-lg font-black text-brand-pink">HK$ {Math.round(selectedTutorDetail.schoolCoursePay).toLocaleString()}</p>
                  ) : (
                    <p className="text-xs font-black text-amber-600 dark:text-amber-400 mt-1">— (由總校核發)</p>
                  )}
                </div>
                <div>
                  <span className="text-[10px] font-black uppercase text-gray-400">費用報銷金額</span>
                  <p className="text-lg font-black text-amber-600 dark:text-amber-400">HK$ {Math.round(selectedTutorDetail.expenseClaimAmount).toLocaleString()}</p>
                </div>
                <div>
                  <span className="text-[10px] font-black uppercase text-gray-400">{isBranchRole ? '分校應發金額' : '本月應發總金額'}</span>
                  <p className="text-xl font-black text-emerald-600 dark:text-emerald-400">HK$ {Math.round(selectedTutorDetail.combinedPay).toLocaleString()}</p>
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
                            <span className="text-brand-blue font-mono">{b.hours}h (HK$ {Math.round(b.pay)})</span>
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
                        <span className="text-brand-pink font-mono">{(selectedTutorDetail.attendanceAdminMins / 60).toFixed(1)}h (HK$ {Math.round(selectedTutorDetail.attendanceAdminPay)})</span>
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
                        <span className="text-amber-600 dark:text-amber-400 font-mono">{(selectedTutorDetail.attendanceSundryMins / 60).toFixed(1)}h (HK$ {Math.round(selectedTutorDetail.attendanceSundryPay)})</span>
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
                          <td className="p-3 text-right font-black text-brand-blue">HK$ {Math.round(s.pay)}</td>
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
                            <td className="p-3 text-center font-mono text-[11px]">{s.isTiered ? '分段時薪' : `$${s.rate}/h`}</td>
                            <td className="p-3 text-center font-mono text-[11px] text-amber-700 dark:text-amber-400">{s.subsidyNote}</td>
                            <td className="p-3 text-right font-black text-brand-pink">HK$ {Math.round(s.totalPay)}</td>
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
                  3. 費用報銷項目明細 ({selectedTutorDetail.expenseClaimCount} 項，總計 HK$ {Math.round(selectedTutorDetail.expenseClaimAmount).toLocaleString()})
                </h4>

                <div className="border border-gray-200 dark:border-dark-border rounded-2xl overflow-hidden">
                  <table className="w-full text-left text-xs">
                    <thead className="bg-gray-50 dark:bg-dark-bg text-gray-400 font-black text-[10px] uppercase border-b border-gray-200 dark:border-dark-border">
                      <tr>
                        <th className="p-3">日期</th>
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
                          <td className="p-3 font-bold">{c.reviewedAt ? c.reviewedAt.split('T')[0] : c.createdAt.split('T')[0]}</td>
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
                          <td className="p-3 text-right font-black text-amber-600 dark:text-amber-400">HK$ {Math.round(c.amount)}</td>
                        </tr>
                      ))}
                      {selectedTutorDetail.expenseClaims.length === 0 && (
                        <tr>
                          <td colSpan={6} className="text-center p-6 text-gray-400 font-bold">本月無費用報銷紀錄</td>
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

      {/* Hidden Printable Container for Single Tutor PDF */}
      {selectedTutorDetail && (
        <div className="absolute -left-[9999px] -top-[9999px]">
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
                          <p className="text-sm font-black text-brand-blue">HK$ {Math.round(selectedTutorDetail.attendanceTotalPay).toLocaleString()}</p>
                        </div>
                        <div>
                          <span className="text-[10px] font-black uppercase text-gray-400">到校課程薪資</span>
                          <p className="text-sm font-black text-brand-pink">HK$ {Math.round(selectedTutorDetail.schoolCoursePay).toLocaleString()}</p>
                        </div>
                        <div>
                          <span className="text-[10px] font-black uppercase text-gray-400">費用報銷金額</span>
                          <p className="text-sm font-black text-amber-600">HK$ {Math.round(selectedTutorDetail.expenseClaimAmount).toLocaleString()}</p>
                        </div>
                        <div>
                          <span className="text-[10px] font-black uppercase text-gray-400">本月應發總金額</span>
                          <p className="text-base font-black text-emerald-700">HK$ {Math.round(selectedTutorDetail.combinedPay).toLocaleString()}</p>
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
                                  <td className="p-1.5 text-right font-mono font-bold text-brand-blue whitespace-nowrap">HK$ {Math.round(s.pay)}</td>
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
                                  <td className="p-1.5 border-r border-gray-200 text-center font-mono whitespace-nowrap">{s.isTiered ? '分段時薪' : `$${s.rate}/h`}</td>
                                  <td className="p-1.5 border-r border-gray-200 text-center font-mono text-gray-700">{s.subsidyNote}</td>
                                  <td className="p-1.5 text-right font-mono font-bold text-brand-pink whitespace-nowrap">HK$ {Math.round(s.totalPay)}</td>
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
                                <th className="p-1.5 border-r border-gray-200">日期</th>
                                <th className="p-1.5 border-r border-gray-200">費用名稱</th>
                                <th className="p-1.5 border-r border-gray-200">類別</th>
                                <th className="p-1.5 border-r border-gray-200">結算方式</th>
                                <th className="p-1.5 text-right font-black">報銷金額</th>
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-gray-200">
                              {page.expenseSlice.claims.map((c, idx) => (
                                <tr key={`single-pdf-exp-${c.id || idx}-${idx}`}>
                                  <td className="p-1.5 border-r border-gray-200 font-bold whitespace-nowrap">{c.reviewedAt ? c.reviewedAt.split('T')[0] : c.createdAt.split('T')[0]}</td>
                                  <td className="p-1.5 border-r border-gray-200">{c.title}</td>
                                  <td className="p-1.5 border-r border-gray-200">{c.category}</td>
                                  <td className="p-1.5 border-r border-gray-200 font-medium text-gray-600">已併入當月薪資發放</td>
                                  <td className="p-1.5 text-right font-mono font-bold text-amber-600 whitespace-nowrap">HK$ {Math.round(c.amount)}</td>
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
      <div className="absolute -left-[9999px] -top-[9999px]">
        {/* Part 1: Summary Overview Pages */}
        <div ref={pdfSummaryRef}>
          {paginateSummaryList(
            tutorAuditList.filter(t =>
              onlyPayable
                ? Math.round(t.combinedPay) > 0
                : (Math.round(t.combinedPay) > 0 || t.attendanceSessions.length > 0 || t.schoolCourseCount > 0 || t.expenseClaimCount > 0)
            )
          ).map((summaryPage) => (
            <div
              key={summaryPage.pageIndex}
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
                        <p className="text-base font-black text-brand-blue">HK$ {Math.round(totalAuditBudget).toLocaleString()}</p>
                      </div>
                      <div>
                        <span className="text-[10px] font-black uppercase text-gray-400">受薪導師人數</span>
                        <p className="text-base font-black text-brand-teal">{totalPayableTutors} 人</p>
                      </div>
                      <div>
                        <span className="text-[10px] font-black uppercase text-gray-400">員工簽到薪資</span>
                        <p className="text-base font-black text-gray-700">HK$ {Math.round(totalAttendanceBudget).toLocaleString()}</p>
                      </div>
                      <div>
                        <span className="text-[10px] font-black uppercase text-gray-400">到校課程薪資</span>
                        <p className="text-base font-black text-brand-pink">HK$ {Math.round(totalSchoolBudget).toLocaleString()}</p>
                      </div>
                      <div>
                        <span className="text-[10px] font-black uppercase text-gray-400">費用報銷總額</span>
                        <p className="text-base font-black text-amber-600">HK$ {Math.round(totalExpenseBudget).toLocaleString()}</p>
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
                                      • 上課 ({b.branchName}): {b.hours}h (HK${Math.round(b.pay)})
                                    </span>
                                  ))
                                ) : null}
                                {t.attendanceAdminMins > 0 && (
                                  <span className="text-brand-pink font-bold">
                                    • ADMIN: {(t.attendanceAdminMins / 60).toFixed(1)}h (HK${Math.round(t.attendanceAdminPay)})
                                  </span>
                                )}
                                {t.attendanceSundryMins > 0 && (
                                  <span className="text-amber-700 font-bold">
                                    • 雜務: {(t.attendanceSundryMins / 60).toFixed(1)}h (HK${Math.round(t.attendanceSundryPay)})
                                  </span>
                                )}
                                {t.attendanceSessions.length === 0 && (
                                  <span className="text-gray-400 italic">無簽到打卡</span>
                                )}
                              </div>
                            </td>
                            <td className="p-1.5 text-center border-r border-gray-200 font-mono whitespace-nowrap">HK$ {Math.round(t.attendanceTotalPay)}</td>
                            <td className="p-1.5 text-center border-r border-gray-200 whitespace-nowrap">{t.schoolCourseCount} 堂</td>
                            <td className="p-1.5 text-center border-r border-gray-200 font-mono whitespace-nowrap">HK$ {Math.round(t.schoolCoursePay)}</td>
                            <td className="p-1.5 text-center border-r border-gray-200 font-mono text-amber-600 whitespace-nowrap">HK$ {Math.round(t.expenseClaimAmount)}</td>
                            <td className="p-1.5 text-right font-black font-mono text-emerald-700 whitespace-nowrap">HK$ {Math.round(t.combinedPay).toLocaleString()}</td>
                          </tr>
                        ))}
                      </tbody>
                      {summaryPage.isLastPage && (
                        <tfoot className="bg-gray-100 font-black border-t-2 border-gray-300">
                          <tr>
                            <td colSpan={3} className="p-1.5 text-right border-r border-gray-200">總計 (Grand Total):</td>
                            <td className="p-1.5 text-center border-r border-gray-200 font-mono whitespace-nowrap">HK$ {Math.round(totalAttendanceBudget).toLocaleString()}</td>
                            <td className="p-1.5 text-center border-r border-gray-200 whitespace-nowrap">{tutorAuditList.reduce((a, b) => a + b.schoolCourseCount, 0)} 堂</td>
                            <td className="p-1.5 text-center border-r border-gray-200 font-mono whitespace-nowrap">HK$ {Math.round(totalSchoolBudget).toLocaleString()}</td>
                            <td className="p-1.5 text-center border-r border-gray-200 font-mono text-amber-600 whitespace-nowrap">HK$ {Math.round(totalExpenseBudget).toLocaleString()}</td>
                            <td className="p-1.5 text-right font-mono text-brand-blue text-xs whitespace-nowrap">HK$ {Math.round(totalAuditBudget).toLocaleString()}</td>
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
                ? Math.round(t.combinedPay) > 0
                : (Math.round(t.combinedPay) > 0 || t.attendanceSessions.length > 0 || t.schoolCourseCount > 0 || t.expenseClaimCount > 0)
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
                            <span className="text-lg font-black text-emerald-700 font-mono">HK$ {Math.round(tutor.combinedPay).toLocaleString()}</span>
                            <span className="text-[10px] text-gray-500 font-normal block">
                              (簽到: ${Math.round(tutor.attendanceTotalPay)} | 到校: ${Math.round(tutor.schoolCoursePay)} | 報銷: ${Math.round(tutor.expenseClaimAmount)})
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
                              總工時: {(tutor.attendanceTotalMins / 60).toFixed(1)} 小時 | 簽到薪金: HK$ {Math.round(tutor.attendanceTotalPay)}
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
                                  <td className="p-1.5 text-right font-mono font-bold text-brand-blue whitespace-nowrap">HK$ {Math.round(s.pay)}</td>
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
                              到校時數: {(tutor.schoolCourseMins / 60).toFixed(1)} 小時 | 到校薪金: HK$ {Math.round(tutor.schoolCoursePay)}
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
                                  <td className="p-1.5 border-r border-gray-200 text-center font-mono whitespace-nowrap">{s.isTiered ? '分段時薪' : `$${s.rate}/h`}</td>
                                  <td className="p-1.5 border-r border-gray-200 text-center font-mono text-gray-700">{s.subsidyNote}</td>
                                  <td className="p-1.5 text-right font-mono font-bold text-brand-pink whitespace-nowrap">HK$ {Math.round(s.totalPay)}</td>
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
                              報銷總額: HK$ {Math.round(tutor.expenseClaimAmount)}
                            </span>
                          )}
                        </div>
                        {page.expenseSlice.showEmpty ? (
                          <p className="text-[10px] text-gray-400 italic bg-white p-1.5 rounded border border-gray-200">本月無費用報銷紀錄</p>
                        ) : (
                          <table className="w-full text-[10px] text-left border-collapse border border-gray-300 bg-white">
                            <thead className="bg-gray-100 font-black text-gray-600 border-b border-gray-300">
                              <tr>
                                <th className="p-1.5 border-r border-gray-200">日期</th>
                                <th className="p-1.5 border-r border-gray-200">費用名稱</th>
                                <th className="p-1.5 border-r border-gray-200">類別</th>
                                <th className="p-1.5 border-r border-gray-200">結算方式</th>
                                <th className="p-1.5 text-right font-black">報銷金額</th>
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-gray-200">
                              {page.expenseSlice.claims.map((c, cIdx) => (
                                <tr key={`batch-exp-${tutor.user.id}-${c.id || cIdx}-${cIdx}`}>
                                  <td className="p-1.5 border-r border-gray-200 font-bold whitespace-nowrap">{c.reviewedAt ? c.reviewedAt.split('T')[0] : c.createdAt.split('T')[0]}</td>
                                  <td className="p-1.5 border-r border-gray-200">{c.title}</td>
                                  <td className="p-1.5 border-r border-gray-200">{c.category}</td>
                                  <td className="p-1.5 border-r border-gray-200 font-medium text-gray-600">已併入當月薪資發放</td>
                                  <td className="p-1.5 text-right font-mono font-bold text-amber-600 whitespace-nowrap">HK$ {Math.round(c.amount)}</td>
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
      </div>

    </div>
  );
}
