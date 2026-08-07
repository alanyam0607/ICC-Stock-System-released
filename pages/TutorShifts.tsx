import React, { useState, useEffect, useMemo, useCallback } from 'react';
import * as XLSX from 'xlsx';
import { 
  Calendar, 
  Clock, 
  CheckCircle2, 
  XCircle, 
  AlertCircle, 
  Plus, 
  Filter, 
  User, 
  MapPin, 
  FileSpreadsheet, 
  Search, 
  ChevronLeft, 
  ChevronRight, 
  Check, 
  X, 
  Edit3, 
  Trash2, 
  Info, 
  CalendarDays, 
  CalendarRange,
  UserCheck, 
  Send,
  AlertTriangle,
  History,
  FileText,
  Layers
} from 'lucide-react';
import { User as UserType, UserRole, Branch, TutorShift } from '../types';
import { supabase, handleSupabaseError, getNowTimestamp } from '../supabase';

interface TutorShiftsProps {
  user: UserType;
  users: UserType[];
  branches: Branch[];
  notify: (message: string, type?: 'info' | 'success' | 'warning' | 'error') => void;
  showModal: (config: any) => void;
}

const STORAGE_KEY = 'ic_tutor_shifts_v1';

// Format Date object to local YYYY-MM-DD
const formatLocalDate = (d: Date): string => {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
};

// Parse local YYYY-MM-DD to Date object at local noon
const parseLocalDate = (dateStr: string): Date => {
  if (!dateStr) return new Date();
  const [y, m, d] = dateStr.split('-').map(Number);
  return new Date(y, (m || 1) - 1, d || 1, 12, 0, 0);
};

// Helper: generate array of date items from range cleanly without timezone offsets
const generateDatesFromRange = (
  startDateStr: string,
  endDateStr: string,
  daysOfWeek: number[],
  defaultStartTime: string,
  defaultEndTime: string,
  currentItems: Array<{ date: string; startTime: string; endTime: string }> = []
) => {
  if (!startDateStr || !endDateStr || startDateStr > endDateStr || daysOfWeek.length === 0) {
    return currentItems.length > 0 ? currentItems : [];
  }

  const start = parseLocalDate(startDateStr);
  const end = parseLocalDate(endDateStr);
  const cur = new Date(start);

  const existingMap = new Map(currentItems.map(item => [item.date, item]));
  const result: Array<{ date: string; startTime: string; endTime: string }> = [];

  while (cur <= end) {
    const dayOfWeek = cur.getDay(); // 0 - 6
    if (daysOfWeek.includes(dayOfWeek)) {
      const dStr = formatLocalDate(cur);
      if (existingMap.has(dStr)) {
        result.push(existingMap.get(dStr)!);
      } else {
        result.push({
          date: dStr,
          startTime: defaultStartTime,
          endTime: defaultEndTime
        });
      }
    }
    cur.setDate(cur.getDate() + 1);
  }

  return result.sort((a, b) => a.date.localeCompare(b.date));
};

// Helper to parse requested work types safely
const parseRequestedWorkTypes = (val: any): ('teaching' | 'misc')[] => {
  if (!val) return ['teaching', 'misc'];
  if (Array.isArray(val)) return val;
  if (typeof val === 'string') {
    try {
      if (val.startsWith('[')) {
        const parsed = JSON.parse(val);
        if (Array.isArray(parsed)) return parsed;
      }
      const res: ('teaching' | 'misc')[] = [];
      if (val.includes('teaching') || val.includes('上課')) res.push('teaching');
      if (val.includes('misc') || val.includes('雜務')) res.push('misc');
      if (res.length > 0) return res;
    } catch (e) {
      // fallback
    }
  }
  return ['teaching', 'misc'];
};

// Render Badge for Requested Work Types (導師報更意向)
const renderRequestedWorkTypesBadge = (types?: ('teaching' | 'misc')[]) => {
  const parsed = parseRequestedWorkTypes(types);
  const hasTeaching = parsed.includes('teaching');
  const hasMisc = parsed.includes('misc');
  return (
    <div className="inline-flex items-center gap-1 font-bold">
      {hasTeaching && (
        <span className="bg-blue-50 dark:bg-blue-950/40 text-blue-700 dark:text-blue-300 border border-blue-200 dark:border-blue-800 px-1.5 py-0.5 rounded-md text-[10px]">
          📚 上課
        </span>
      )}
      {hasMisc && (
        <span className="bg-amber-50 dark:bg-amber-950/40 text-amber-700 dark:text-amber-300 border border-amber-200 dark:border-amber-800 px-1.5 py-0.5 rounded-md text-[10px]">
          🧹 雜務
        </span>
      )}
    </div>
  );
};

// Render Badge for Approved Work Type (Master 批準決定)
const renderApprovedWorkTypeBadge = (type?: 'teaching' | 'misc' | 'both') => {
  if (!type) return null;
  if (type === 'teaching') {
    return (
      <span className="bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border border-emerald-500/20 font-black px-2 py-0.5 rounded-md text-[10px] inline-flex items-center gap-1">
        📚 批準：回來上課
      </span>
    );
  }
  if (type === 'misc') {
    return (
      <span className="bg-purple-500/10 text-purple-600 dark:text-purple-400 border border-purple-500/20 font-black px-2 py-0.5 rounded-md text-[10px] inline-flex items-center gap-1">
        🧹 批準：負責雜務
      </span>
    );
  }
  return (
    <span className="bg-teal-500/10 text-teal-600 dark:text-teal-400 border border-teal-500/20 font-black px-2 py-0.5 rounded-md text-[10px] inline-flex items-center gap-1">
      ⚡ 批準：上課及雜務
    </span>
  );
};

export default function TutorShifts({ user, users, branches, notify, showModal }: TutorShiftsProps) {
  const isMasterOrAdmin = user.role === UserRole.MASTER || user.role === UserRole.ADMIN;

  // States
  const [shifts, setShifts] = useState<TutorShift[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [activeTab, setActiveTab] = useState<'calendar' | 'requests' | 'myRoster'>(
    isMasterOrAdmin ? 'calendar' : 'myRoster'
  );

  // Calendar View Mode: 'month' | 'week' | 'day'
  const [calendarViewMode, setCalendarViewMode] = useState<'month' | 'week' | 'day'>('month');
  const [focusedDate, setFocusedDate] = useState<string>(() => new Date().toISOString().split('T')[0]);

  // Filters
  const [selectedBranchId, setSelectedBranchId] = useState<string>(
    user.role === UserRole.MASTER ? 'ALL' : user.branchId
  );
  const [selectedMonth, setSelectedMonth] = useState<string>(() => {
    const d = new Date();
    const m = (d.getMonth() + 1).toString().padStart(2, '0');
    return `${d.getFullYear()}-${m}`;
  });
  const [statusFilter, setStatusFilter] = useState<'ALL' | 'pending' | 'approved' | 'declined'>('ALL');
  const [searchTerm, setSearchTerm] = useState<string>('');

  // Submit Availability Modal (Tutor / Admin)
  const [isSubmitModalOpen, setIsSubmitModalOpen] = useState<boolean>(false);
  const [submitDateMode, setSubmitDateMode] = useState<'single' | 'range'>('range');
  const [submitDateItems, setSubmitDateItems] = useState<Array<{ date: string; startTime: string; endTime: string }>>([
    { date: new Date().toISOString().split('T')[0], startTime: '09:00', endTime: '18:00' }
  ]);
  const [dateInputVal, setDateInputVal] = useState<string>(new Date().toISOString().split('T')[0]);
  
  // Date Range batch controls
  const [rangeStartDate, setRangeStartDate] = useState<string>(() => new Date().toISOString().split('T')[0]);
  const [rangeEndDate, setRangeEndDate] = useState<string>(() => {
    const d = new Date();
    d.setDate(d.getDate() + 14);
    return d.toISOString().split('T')[0];
  });
  // 0=Sun, 1=Mon, 2=Tue, 3=Wed, 4=Thu, 5=Fri, 6=Sat
  const [selectedDaysOfWeek, setSelectedDaysOfWeek] = useState<number[]>([1, 2, 3, 4, 5, 6, 0]);

  const [submitBranchId, setSubmitBranchId] = useState<string>(user.branchId || branches[0]?.id || 'main');
  const [defaultBatchStartTime, setDefaultBatchStartTime] = useState<string>('09:00');
  const [defaultBatchEndTime, setDefaultBatchEndTime] = useState<string>('18:00');
  const [submitWorkTypes, setSubmitWorkTypes] = useState<('teaching' | 'misc')[]>(['teaching', 'misc']);
  const [submitNote, setSubmitNote] = useState<string>('');
  const [selectedTutorForAdmin, setSelectedTutorForAdmin] = useState<string>(user.id);

  // Review / Approve Modal (Admin / Master)
  const [isReviewModalOpen, setIsReviewModalOpen] = useState<boolean>(false);
  const [reviewShift, setReviewShift] = useState<TutorShift | null>(null);
  const [reviewAction, setReviewAction] = useState<'approved' | 'declined'>('approved');
  const [approvedStartTime, setApprovedStartTime] = useState<string>('09:00');
  const [approvedEndTime, setApprovedEndTime] = useState<string>('18:00');
  const [reviewApprovedWorkType, setReviewApprovedWorkType] = useState<'teaching' | 'misc' | 'both'>('teaching');
  const [adminNote, setAdminNote] = useState<string>('');

  // Direct Schedule Modal (Admin / Master creates approved shift)
  const [isDirectModalOpen, setIsDirectModalOpen] = useState<boolean>(false);
  const [directTutorId, setDirectTutorId] = useState<string>('');
  const [directDate, setDirectDate] = useState<string>(new Date().toISOString().split('T')[0]);
  const [directBranchId, setDirectBranchId] = useState<string>(branches[0]?.id || 'main');
  const [directStartTime, setDirectStartTime] = useState<string>('10:00');
  const [directEndTime, setDirectEndTime] = useState<string>('17:00');
  const [directWorkType, setDirectWorkType] = useState<'teaching' | 'misc' | 'both'>('teaching');
  const [directNote, setDirectNote] = useState<string>('');

  // Helper to extract tutor full name and username
  const getTutorInfo = useCallback((shift: { tutorId?: string; tutorName?: string } | null | undefined) => {
    if (!shift) return { fullName: '導師', username: '' };
    let tutorUser = users.find(u =>
      (shift.tutorId && u.id === shift.tutorId) ||
      (shift.tutorName && (u.fullName === shift.tutorName || u.username === shift.tutorName))
    );
    if (!tutorUser && shift.tutorName) {
      tutorUser = users.find(u =>
        (u.fullName && shift.tutorName!.includes(u.fullName)) ||
        (u.username && shift.tutorName!.includes(u.username))
      );
    }
    if (tutorUser) {
      const fullName = tutorUser.fullName || tutorUser.username;
      const username = tutorUser.username;
      return {
        fullName,
        username: (username && username !== fullName) ? username : ''
      };
    }
    if (shift.tutorName) {
      const match = shift.tutorName.match(/^(.*?)\s*\((.*?)\)$/);
      if (match) {
        return { fullName: match[1].trim(), username: match[2].trim() };
      }
      return { fullName: shift.tutorName, username: '' };
    }
    return { fullName: '導師', username: '' };
  }, [users]);

  const getTutorDisplayName = useCallback((shift: { tutorId?: string; tutorName?: string } | null | undefined) => {
    const { fullName, username } = getTutorInfo(shift);
    return username ? `${fullName} (${username})` : fullName;
  }, [getTutorInfo]);

  const saveShiftsState = useCallback((newShifts: TutorShift[]) => {
    setShifts(newShifts);
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(newShifts));
      window.dispatchEvent(new Event('tutor-shifts-updated'));
    } catch (e) {
      console.error('Failed to save tutor shifts to localStorage:', e);
    }
  }, []);

  // Load shifts
  const loadShifts = useCallback(async () => {
    setLoading(true);
    let localShifts: TutorShift[] = [];

    // 1. Try local storage first
    try {
      const stored = localStorage.getItem(STORAGE_KEY);
      if (stored) {
        localShifts = JSON.parse(stored);
      }
    } catch (e) {
      console.error('Error reading localStorage shifts:', e);
    }

    let remoteShifts: TutorShift[] = [];
    let fetchSuccess = false;

    // 2. Try Supabase
    try {
      const { data, error } = await supabase
        .from('tutor_shifts')
        .select('*')
        .order('shift_date', { ascending: true });

      if (!error && data && Array.isArray(data)) {
        fetchSuccess = true;
        remoteShifts = data.map((d: any) => ({
          id: d.id,
          tutorId: d.tutor_id || d.tutorId,
          tutorName: d.tutor_name || d.tutorName,
          branchId: d.branch_id || d.branchId,
          shiftDate: d.shift_date || d.shiftDate,
          availableStartTime: d.available_start_time || d.availableStartTime,
          availableEndTime: d.available_end_time || d.availableEndTime,
          approvedStartTime: d.approved_start_time || d.approvedStartTime,
          approvedEndTime: d.approved_end_time || d.approvedEndTime,
          requestedWorkTypes: parseRequestedWorkTypes(d.requested_work_types || d.requestedWorkTypes),
          approvedWorkType: d.approved_work_type || d.approvedWorkType || undefined,
          status: d.status,
          tutorNote: d.tutor_note || d.tutorNote,
          adminNote: d.admin_note || d.adminNote,
          createdAt: d.created_at || d.createdAt,
          updatedAt: d.updated_at || d.updatedAt,
          updatedBy: d.updated_by || d.updatedBy
        }));
      }
    } catch (err) {
      console.log('Supabase tutor_shifts fetch notice:', err);
    }

    // Merge strategy:
    // Combine localShifts and remoteShifts into a single Map by ID.
    // Preserves local shifts that may not yet have landed in Supabase.
    const shiftMap = new Map<string, TutorShift>();

    // Load local items first
    localShifts.forEach(s => {
      if (s && s.id) shiftMap.set(s.id, s);
    });

    // Merge remote items
    remoteShifts.forEach(s => {
      if (!s || !s.id) return;
      if (!shiftMap.has(s.id)) {
        shiftMap.set(s.id, s);
      } else {
        const local = shiftMap.get(s.id)!;
        const localTime = new Date(local.updatedAt || local.createdAt || 0).getTime();
        const remoteTime = new Date(s.updatedAt || s.createdAt || 0).getTime();
        if (remoteTime >= localTime || s.status !== local.status) {
          shiftMap.set(s.id, s);
        }
      }
    });

    const merged = Array.from(shiftMap.values()).sort((a, b) => (a.shiftDate || '').localeCompare(b.shiftDate || ''));

    // Save merged array back to local storage so local shifts are never lost
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(merged));
    } catch (e) {
      console.error('Failed to save merged shifts to localStorage:', e);
    }

    // Sync any local-only shifts up to Supabase
    if (fetchSuccess) {
      const unsynced = merged.filter(s => !remoteShifts.some(r => r.id === s.id));
      if (unsynced.length > 0) {
        console.log(`Syncing ${unsynced.length} local-only shifts to Supabase...`);
        const payloads = unsynced.map(shiftItem => ({
          id: shiftItem.id,
          tutor_id: shiftItem.tutorId,
          tutor_name: shiftItem.tutorName,
          branch_id: shiftItem.branchId,
          shift_date: shiftItem.shiftDate,
          available_start_time: shiftItem.availableStartTime,
          available_end_time: shiftItem.availableEndTime,
          approved_start_time: shiftItem.approvedStartTime || null,
          approved_end_time: shiftItem.approvedEndTime || null,
          requested_work_types: JSON.stringify(shiftItem.requestedWorkTypes || ['teaching', 'misc']),
          approved_work_type: shiftItem.approvedWorkType || null,
          status: shiftItem.status,
          tutor_note: shiftItem.tutorNote || null,
          admin_note: shiftItem.adminNote || null,
          created_at: shiftItem.createdAt || getNowTimestamp(),
          updated_at: getNowTimestamp(),
          updated_by: user.username
        }));
        supabase.from('tutor_shifts').upsert(payloads).then(({ error }) => {
          if (error) console.error('Error syncing unsynced shifts to Supabase:', error.message);
        });
      }
    }

    setShifts(merged);
    setLoading(false);
  }, [user.username]);

  useEffect(() => {
    loadShifts();
  }, [loadShifts]);

  // Sync single shift to Supabase
  const syncShiftToSupabase = async (shiftItem: TutorShift) => {
    try {
      const payload = {
        id: shiftItem.id,
        tutor_id: shiftItem.tutorId,
        tutor_name: shiftItem.tutorName,
        branch_id: shiftItem.branchId,
        shift_date: shiftItem.shiftDate,
        available_start_time: shiftItem.availableStartTime,
        available_end_time: shiftItem.availableEndTime,
        approved_start_time: shiftItem.approvedStartTime || null,
        approved_end_time: shiftItem.approvedEndTime || null,
        requested_work_types: JSON.stringify(shiftItem.requestedWorkTypes || ['teaching', 'misc']),
        approved_work_type: shiftItem.approvedWorkType || null,
        status: shiftItem.status,
        tutor_note: shiftItem.tutorNote || null,
        admin_note: shiftItem.adminNote || null,
        created_at: shiftItem.createdAt || getNowTimestamp(),
        updated_at: getNowTimestamp(),
        updated_by: user.username
      };

      const { error } = await supabase.from('tutor_shifts').upsert([payload]);
      if (error) console.error('Supabase tutor_shifts upsert error:', error.message);
    } catch (e) {
      console.error('Failed to sync tutor shift to Supabase:', e);
    }
  };

  // Delete shift from Supabase
  const deleteShiftFromSupabase = async (shiftId: string) => {
    try {
      await supabase.from('tutor_shifts').delete().eq('id', shiftId);
    } catch (e) {
      console.error('Failed to delete shift from Supabase:', e);
    }
  };

  // Filtered Shifts list
  const filteredShifts = useMemo(() => {
    return shifts.filter(s => {
      // Role permission filter: tutors can only see their own shifts
      if (!isMasterOrAdmin) {
        const isMine =
          (s.tutorId && user.id && s.tutorId === user.id) ||
          (s.tutorName && (
            s.tutorName === user.fullName ||
            s.tutorName === user.username ||
            (user.fullName && s.tutorName.includes(user.fullName)) ||
            (user.username && s.tutorName.includes(user.username))
          ));
        if (!isMine) return false;
      }

      // Month filter (only applies if we are matching selected month)
      if (s.shiftDate && !s.shiftDate.startsWith(selectedMonth)) {
        // When in day/week mode, if view mode requires broader matching or month matching
        if (calendarViewMode === 'month') return false;
      }

      // Branch filter
      if (selectedBranchId !== 'ALL' && s.branchId !== selectedBranchId) {
        return false;
      }

      // Status filter
      if (statusFilter !== 'ALL' && s.status !== statusFilter) {
        return false;
      }

      // Search term
      if (searchTerm.trim() !== '') {
        const term = searchTerm.toLowerCase();
        const branchName = branches.find(b => b.id === s.branchId)?.name || '';
        const displayName = getTutorDisplayName(s);
        const matchName = displayName.toLowerCase().includes(term) || s.tutorName.toLowerCase().includes(term);
        const matchBranch = branchName.toLowerCase().includes(term);
        const matchNote = (s.tutorNote || '').toLowerCase().includes(term) || (s.adminNote || '').toLowerCase().includes(term);
        if (!matchName && !matchBranch && !matchNote) return false;
      }

      return true;
    });
  }, [shifts, isMasterOrAdmin, user, selectedMonth, selectedBranchId, statusFilter, searchTerm, branches, calendarViewMode, getTutorDisplayName]);

  // Statistics
  const stats = useMemo(() => {
    const total = filteredShifts.length;
    const pending = filteredShifts.filter(s => s.status === 'pending').length;
    const approved = filteredShifts.filter(s => s.status === 'approved').length;

    let totalApprovedHours = 0;
    filteredShifts.filter(s => s.status === 'approved').forEach(s => {
      const start = s.approvedStartTime || s.availableStartTime;
      const end = s.approvedEndTime || s.availableEndTime;
      if (start && end) {
        const [sh, sm] = start.split(':').map(Number);
        const [eh, em] = end.split(':').map(Number);
        const diff = (eh * 60 + em) - (sh * 60 + sm);
        if (diff > 0) totalApprovedHours += diff / 60;
      }
    });

    return { total, pending, approved, totalApprovedHours: totalApprovedHours.toFixed(1) };
  }, [filteredShifts]);

  // Calendar Date Navigation Handlers
  const handlePrevDateUnit = () => {
    if (calendarViewMode === 'month') {
      const [y, m] = selectedMonth.split('-').map(Number);
      const prevM = m === 1 ? 12 : m - 1;
      const prevY = m === 1 ? y - 1 : y;
      const mStr = `${prevY}-${prevM.toString().padStart(2, '0')}`;
      setSelectedMonth(mStr);
      setFocusedDate(`${mStr}-01`);
    } else if (calendarViewMode === 'week') {
      const d = new Date(focusedDate);
      d.setDate(d.getDate() - 7);
      const dStr = d.toISOString().split('T')[0];
      setFocusedDate(dStr);
      setSelectedMonth(`${d.getFullYear()}-${(d.getMonth() + 1).toString().padStart(2, '0')}`);
    } else {
      const d = new Date(focusedDate);
      d.setDate(d.getDate() - 1);
      const dStr = d.toISOString().split('T')[0];
      setFocusedDate(dStr);
      setSelectedMonth(`${d.getFullYear()}-${(d.getMonth() + 1).toString().padStart(2, '0')}`);
    }
  };

  const handleNextDateUnit = () => {
    if (calendarViewMode === 'month') {
      const [y, m] = selectedMonth.split('-').map(Number);
      const nextM = m === 12 ? 1 : m + 1;
      const nextY = m === 12 ? y + 1 : y;
      const mStr = `${nextY}-${nextM.toString().padStart(2, '0')}`;
      setSelectedMonth(mStr);
      setFocusedDate(`${mStr}-01`);
    } else if (calendarViewMode === 'week') {
      const d = new Date(focusedDate);
      d.setDate(d.getDate() + 7);
      const dStr = d.toISOString().split('T')[0];
      setFocusedDate(dStr);
      setSelectedMonth(`${d.getFullYear()}-${(d.getMonth() + 1).toString().padStart(2, '0')}`);
    } else {
      const d = new Date(focusedDate);
      d.setDate(d.getDate() + 1);
      const dStr = d.toISOString().split('T')[0];
      setFocusedDate(dStr);
      setSelectedMonth(`${d.getFullYear()}-${(d.getMonth() + 1).toString().padStart(2, '0')}`);
    }
  };

  const handleToday = () => {
    const todayStr = new Date().toISOString().split('T')[0];
    setFocusedDate(todayStr);
    const [y, m] = todayStr.split('-');
    setSelectedMonth(`${y}-${m}`);
  };

  // Calendar Computation for Month
  const calendarMonthDays = useMemo(() => {
    const [yearStr, monthStr] = selectedMonth.split('-');
    const year = parseInt(yearStr, 10) || new Date().getFullYear();
    const month = parseInt(monthStr, 10) - 1 || new Date().getMonth();

    const firstDay = new Date(year, month, 1);
    const lastDay = new Date(year, month + 1, 0);

    const startWeekDay = firstDay.getDay(); // 0 = Sun
    const totalDays = lastDay.getDate();

    const days: Array<{ dateStr: string; dayNum: number; isCurrentMonth: boolean }> = [];

    // Padding previous month
    for (let i = 0; i < startWeekDay; i++) {
      const prevDate = new Date(year, month, -startWeekDay + i + 1);
      const dStr = prevDate.toISOString().split('T')[0];
      days.push({ dateStr: dStr, dayNum: prevDate.getDate(), isCurrentMonth: false });
    }

    // Current month days
    for (let i = 1; i <= totalDays; i++) {
      const mPad = (month + 1).toString().padStart(2, '0');
      const dPad = i.toString().padStart(2, '0');
      const dStr = `${year}-${mPad}-${dPad}`;
      days.push({ dateStr: dStr, dayNum: i, isCurrentMonth: true });
    }

    return days;
  }, [selectedMonth]);

  // Calendar Computation for Week View
  const calendarWeekDays = useMemo(() => {
    const d = new Date(focusedDate || new Date().toISOString().split('T')[0]);
    const day = d.getDay(); // 0 = Sun
    const sunday = new Date(d);
    sunday.setDate(d.getDate() - day);

    const days: Array<{ dateStr: string; dayNum: number; monthNum: number; dayName: string; isToday: boolean }> = [];
    const dayNames = ['日', '一', '二', '三', '四', '五', '六'];

    for (let i = 0; i < 7; i++) {
      const curr = new Date(sunday);
      curr.setDate(sunday.getDate() + i);
      const mPad = (curr.getMonth() + 1).toString().padStart(2, '0');
      const dPad = curr.getDate().toString().padStart(2, '0');
      const dateStr = `${curr.getFullYear()}-${mPad}-${dPad}`;
      days.push({
        dateStr,
        dayNum: curr.getDate(),
        monthNum: curr.getMonth() + 1,
        dayName: dayNames[i],
        isToday: dateStr === new Date().toISOString().split('T')[0]
      });
    }
    return days;
  }, [focusedDate]);

  // Submit Availability Handlers (Support single & batch date range with per-date times)
  const handleAddSubmitDate = () => {
    if (!dateInputVal) return;
    if (submitDateItems.some(item => item.date === dateInputVal)) {
      notify('此日期已存在於清單中', 'warning');
      return;
    }
    const newItems = [
      ...submitDateItems,
      { date: dateInputVal, startTime: defaultBatchStartTime, endTime: defaultBatchEndTime }
    ].sort((a, b) => a.date.localeCompare(b.date));
    setSubmitDateItems(newItems);
  };

  const handleRemoveSubmitDate = (dStr: string) => {
    if (submitDateItems.length <= 1) {
      notify('最少需要保留一個報更日期', 'warning');
      return;
    }
    setSubmitDateItems(submitDateItems.filter(item => item.date !== dStr));
  };

  const handleUpdateItemTime = (dateStr: string, field: 'startTime' | 'endTime', value: string) => {
    setSubmitDateItems(prev => prev.map(item => item.date === dateStr ? { ...item, [field]: value } : item));
  };

  const handleApplyDefaultTimeToAll = () => {
    if (submitDateItems.length === 0) return;
    setSubmitDateItems(prev => prev.map(item => ({
      ...item,
      startTime: defaultBatchStartTime,
      endTime: defaultBatchEndTime
    })));
    notify(`已將 ${defaultBatchStartTime} - ${defaultBatchEndTime} 統一套用到所有 ${submitDateItems.length} 個日期！`, 'info');
  };

  // Batch add dates from Start Date to End Date with Day-of-Week filter
  const handleBatchAddDateRange = () => {
    if (!rangeStartDate || !rangeEndDate) {
      notify('請指定完整的開始與結束日期區間', 'error');
      return;
    }
    if (rangeStartDate > rangeEndDate) {
      notify('結束日期不能早於開始日期', 'error');
      return;
    }
    if (selectedDaysOfWeek.length === 0) {
      notify('請至少選擇一種星期條件 (例如：星期一至五)', 'warning');
      return;
    }

    const generated = generateDatesFromRange(
      rangeStartDate,
      rangeEndDate,
      selectedDaysOfWeek,
      defaultBatchStartTime,
      defaultBatchEndTime,
      submitDateItems
    );

    if (generated.length === 0) {
      notify('沒有符合條件的日期被加入', 'warning');
    } else {
      setSubmitDateItems(generated);
      notify(`已成功一鍵生成並設定 ${generated.length} 個報更日期！`, 'success');
    }
  };

  const toggleDayOfWeek = (dayNum: number) => {
    const nextDays = selectedDaysOfWeek.includes(dayNum)
      ? selectedDaysOfWeek.filter(d => d !== dayNum)
      : [...selectedDaysOfWeek, dayNum];

    setSelectedDaysOfWeek(nextDays);
    if (submitDateMode === 'range' && rangeStartDate && rangeEndDate && rangeStartDate <= rangeEndDate) {
      const generated = generateDatesFromRange(
        rangeStartDate,
        rangeEndDate,
        nextDays,
        defaultBatchStartTime,
        defaultBatchEndTime,
        submitDateItems
      );
      setSubmitDateItems(generated);
    }
  };

  const handleSubmitAvailability = async () => {
    let itemsToSubmit = submitDateItems;

    // Validate work types
    if (submitWorkTypes.length === 0) {
      notify('請至少選擇一種報更工作意向 (上課 或 雜務)', 'error');
      return;
    }

    // If in range mode, ensure itemsToSubmit includes all valid dates in range
    if (submitDateMode === 'range' && rangeStartDate && rangeEndDate && rangeStartDate <= rangeEndDate) {
      const rangeGenerated = generateDatesFromRange(
        rangeStartDate,
        rangeEndDate,
        selectedDaysOfWeek,
        defaultBatchStartTime,
        defaultBatchEndTime,
        submitDateItems
      );
      if (rangeGenerated.length > 0) {
        itemsToSubmit = rangeGenerated;
      }
    }

    if (itemsToSubmit.length === 0) {
      notify('請選擇至少一個報更日期', 'error');
      return;
    }

    // Validate times for each date
    for (const item of itemsToSubmit) {
      if (!item.startTime || !item.endTime) {
        notify(`請設定 ${item.date} 的完整上班開始與結束時間`, 'error');
        return;
      }
      if (item.startTime >= item.endTime) {
        notify(`日期 ${item.date} 的最遲離崗時間必須晚於最早到崗時間`, 'error');
        return;
      }
    }

    const tutorUser = isMasterOrAdmin 
      ? users.find(u => u.id === selectedTutorForAdmin) || user 
      : user;

    const newItems: TutorShift[] = itemsToSubmit.map(item => ({
      id: 'SHIFT-' + Math.random().toString(36).substr(2, 9).toUpperCase(),
      tutorId: tutorUser.id,
      tutorName: tutorUser.fullName || tutorUser.username,
      branchId: submitBranchId,
      shiftDate: item.date,
      availableStartTime: item.startTime,
      availableEndTime: item.endTime,
      requestedWorkTypes: submitWorkTypes,
      status: 'pending',
      tutorNote: submitNote,
      createdAt: getNowTimestamp(),
      updatedAt: getNowTimestamp(),
      updatedBy: user.username
    }));

    const updatedShifts = [...newItems, ...shifts];
    saveShiftsState(updatedShifts);

    // Sync all in batch to Supabase
    try {
      const payloads = newItems.map(shiftItem => ({
        id: shiftItem.id,
        tutor_id: shiftItem.tutorId,
        tutor_name: shiftItem.tutorName,
        branch_id: shiftItem.branchId,
        shift_date: shiftItem.shiftDate,
        available_start_time: shiftItem.availableStartTime,
        available_end_time: shiftItem.availableEndTime,
        approved_start_time: shiftItem.approvedStartTime || null,
        approved_end_time: shiftItem.approvedEndTime || null,
        requested_work_types: JSON.stringify(shiftItem.requestedWorkTypes || ['teaching', 'misc']),
        approved_work_type: shiftItem.approvedWorkType || null,
        status: shiftItem.status,
        tutor_note: shiftItem.tutorNote || null,
        admin_note: shiftItem.adminNote || null,
        created_at: shiftItem.createdAt || getNowTimestamp(),
        updated_at: getNowTimestamp(),
        updated_by: user.username
      }));

      const { error } = await supabase.from('tutor_shifts').upsert(payloads);
      if (error) console.error('Supabase batch tutor_shifts upsert error:', error.message);
    } catch (e) {
      console.error('Failed to sync tutor shifts to Supabase:', e);
    }

    notify(`已成功提交 ${newItems.length} 個日期的報更意向 (包含工作類型設定)！`, 'success');
    setIsSubmitModalOpen(false);
    setSubmitNote('');
  };

  // Handler: Open Review Modal for Admin / Master
  const openReviewModal = (shiftItem: TutorShift, action: 'approved' | 'declined') => {
    setReviewShift(shiftItem);
    setReviewAction(action);
    setApprovedStartTime(shiftItem.availableStartTime || '09:00');
    setApprovedEndTime(shiftItem.availableEndTime || '18:00');
    setAdminNote(shiftItem.adminNote || '');

    if (shiftItem.approvedWorkType) {
      setReviewApprovedWorkType(shiftItem.approvedWorkType);
    } else if (shiftItem.requestedWorkTypes) {
      const parsed = parseRequestedWorkTypes(shiftItem.requestedWorkTypes);
      if (parsed.includes('teaching') && parsed.includes('misc')) {
        setReviewApprovedWorkType('both');
      } else if (parsed.includes('misc')) {
        setReviewApprovedWorkType('misc');
      } else {
        setReviewApprovedWorkType('teaching');
      }
    } else {
      setReviewApprovedWorkType('both');
    }

    setIsReviewModalOpen(true);
  };

  // Handler: Save Review Decision
  const handleSaveReview = async () => {
    if (!reviewShift) return;

    if (reviewAction === 'approved') {
      if (!approvedStartTime || !approvedEndTime) {
        notify('請指定批准的上班開始與結束時間', 'error');
        return;
      }
      if (approvedStartTime >= approvedEndTime) {
        notify('批准結束時間必須晚於開始時間', 'error');
        return;
      }
    }

    const updated: TutorShift = {
      ...reviewShift,
      status: reviewAction,
      approvedStartTime: reviewAction === 'approved' ? approvedStartTime : undefined,
      approvedEndTime: reviewAction === 'approved' ? approvedEndTime : undefined,
      approvedWorkType: reviewAction === 'approved' ? reviewApprovedWorkType : undefined,
      adminNote,
      updatedAt: getNowTimestamp(),
      updatedBy: user.username
    };

    const nextList = shifts.map(s => s.id === reviewShift.id ? updated : s);
    saveShiftsState(nextList);
    await syncShiftToSupabase(updated);

    notify(`已成功${reviewAction === 'approved' ? '批准排班' : '設為未採納'}：${updated.tutorName} (${updated.shiftDate})`, 'success');
    setIsReviewModalOpen(false);
    setReviewShift(null);
  };

  // Handler: Direct Schedule by Admin
  const handleDirectSchedule = async () => {
    if (!directTutorId) {
      notify('請選擇導師', 'error');
      return;
    }
    if (!directDate) {
      notify('請選擇日期', 'error');
      return;
    }
    if (!directStartTime || !directEndTime || directStartTime >= directEndTime) {
      notify('請設定有效的上班時間區間', 'error');
      return;
    }

    const targetUser = users.find(u => u.id === directTutorId);
    if (!targetUser) return;

    const newShift: TutorShift = {
      id: 'SHIFT-' + Math.random().toString(36).substr(2, 9).toUpperCase(),
      tutorId: targetUser.id,
      tutorName: targetUser.fullName || targetUser.username,
      branchId: directBranchId,
      shiftDate: directDate,
      availableStartTime: directStartTime,
      availableEndTime: directEndTime,
      approvedStartTime: directStartTime,
      approvedEndTime: directEndTime,
      requestedWorkTypes: directWorkType === 'both' ? ['teaching', 'misc'] : [directWorkType],
      approvedWorkType: directWorkType,
      status: 'approved',
      adminNote: directNote,
      createdAt: getNowTimestamp(),
      updatedAt: getNowTimestamp(),
      updatedBy: user.username
    };

    const nextList = [newShift, ...shifts];
    saveShiftsState(nextList);
    await syncShiftToSupabase(newShift);

    notify(`已直接為 ${targetUser.username} 排班：${directDate} (${directStartTime} - ${directEndTime})`, 'success');
    setIsDirectModalOpen(false);
    setDirectNote('');
  };

  // Handler: Cancel / Delete Shift
  const handleCancelShift = (shiftItem: TutorShift) => {
    showModal({
      title: "⚠️ 確認撤回 / 刪除報更紀錄",
      message: `確定要撤回或刪除 ${shiftItem.tutorName} 在 ${shiftItem.shiftDate} 的報更申請嗎？`,
      confirmLabel: "確定刪除",
      confirmVariant: "danger",
      onConfirm: async () => {
        const nextList = shifts.filter(s => s.id !== shiftItem.id);
        saveShiftsState(nextList);
        await deleteShiftFromSupabase(shiftItem.id);
        notify("已成功刪除該筆報更紀錄", "info");
        return true;
      }
    });
  };

  // Export Shift Roster to Excel
  const handleExportExcel = () => {
    if (filteredShifts.length === 0) {
      notify("目前無排班紀錄可供匯出", "warning");
      return;
    }

    const rows = filteredShifts.map((s, idx) => {
      const branchName = branches.find(b => b.id === s.branchId)?.name || s.branchId;
      const statusText = s.status === 'approved' ? '已批准排班' : s.status === 'declined' ? '未採納' : s.status === 'cancelled' ? '已撤回' : '待審核';
      
      const parsedReq = parseRequestedWorkTypes(s.requestedWorkTypes);
      const reqText = parsedReq.length === 2 ? '上課、雜務' : parsedReq.includes('misc') ? '雜務' : '上課';
      const appText = s.approvedWorkType === 'teaching' ? '上課' : s.approvedWorkType === 'misc' ? '雜務' : s.approvedWorkType === 'both' ? '上課及雜務' : '--';

      return {
        "序號": idx + 1,
        "報更日期": s.shiftDate,
        "導師姓名": s.tutorName,
        "所屬/目標分校": branchName,
        "報更工作意向": reqText,
        "導師報更時段": `${s.availableStartTime} - ${s.availableEndTime}`,
        "審核狀態": statusText,
        "批準工作類型": appText,
        "管理員批准上班時段": s.status === 'approved' ? `${s.approvedStartTime || s.availableStartTime} - ${s.approvedEndTime || s.availableEndTime}` : '--',
        "導師備註": s.tutorNote || '',
        "管理員備註": s.adminNote || '',
        "提交時間": s.createdAt?.split('T')[0] || ''
      };
    });

    const worksheet = XLSX.utils.json_to_sheet(rows);
    if (rows.length > 0) {
      const colKeys = Object.keys(rows[0]);
      worksheet['!cols'] = colKeys.map(key => {
        let maxLen = 0;
        for (let i = 0; i < key.length; i++) maxLen += key.charCodeAt(i) > 255 ? 2.1 : 1.15;
        rows.forEach(r => {
          const val = r[key];
          if (val !== undefined && val !== null) {
            const str = String(val);
            let len = 0;
            for (let i = 0; i < str.length; i++) len += str.charCodeAt(i) > 255 ? 2.1 : 1.15;
            if (len > maxLen) maxLen = len;
          }
        });
        return { wch: Math.max(Math.ceil(maxLen) + 4, 12) };
      });
    }
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, worksheet, "導師排班總表");
    XLSX.writeFile(workbook, `Tutor_Shifts_${selectedMonth || 'Report'}.xlsx`);
    notify("已成功匯出 Excel 排班總表！", "success");
  };

  return (
    <div className="space-y-6 pb-12 animate-in fade-in duration-300">
      
      {/* Disclaimer / Info Header Banner */}
      <div className="bg-gradient-to-r from-blue-900/90 via-indigo-900/90 to-purple-900/90 text-white p-4 sm:p-5 rounded-2xl shadow-lg border border-blue-700/40 relative overflow-hidden flex flex-col md:flex-row items-start md:items-center justify-between gap-4">
        <div className="space-y-1 z-10">
          <div className="flex items-center gap-2">
            <span className="bg-brand-blue/30 text-blue-200 border border-blue-400/30 px-2.5 py-0.5 rounded-full text-[10px] font-black tracking-widest uppercase">
              中心導師考勤與排班專區
            </span>
            <span className="bg-amber-500/20 text-amber-300 border border-amber-400/30 px-2 py-0.5 rounded-md text-[10px] font-bold flex items-center gap-1">
              <Info className="w-3 h-3" /> 不計算到校糧表薪酬
            </span>
          </div>
          <h2 className="text-xl sm:text-2xl font-black tracking-tight text-white flex items-center gap-2">
            <CalendarDays className="w-6 h-6 text-brand-blue" />
            導師報更與中心排班管理
          </h2>
          <p className="text-xs text-blue-100/80 font-medium max-w-3xl leading-relaxed">
            導師可在此報名中心有空上班之時段 (支援批量日期區間報更)。Admin / Master 審核後可指定正式批准上班時間。
            <strong className="text-amber-200 underline ml-1">注意：此處報更僅作中心運作排班用途，不納入到校或中心課程薪酬計算。</strong>
          </p>
        </div>

        {/* Header Action Buttons */}
        <div className="flex items-center gap-2.5 shrink-0 z-10 w-full md:w-auto">
          <button
            onClick={() => {
              const today = new Date();
              const todayStr = formatLocalDate(today);
              const d2 = new Date();
              d2.setDate(d2.getDate() + 14);
              const d2Str = formatLocalDate(d2);

              setSubmitDateMode('range');
              setRangeStartDate(todayStr);
              setRangeEndDate(d2Str);
              setDateInputVal(todayStr);

              const initialItems = generateDatesFromRange(
                todayStr,
                d2Str,
                selectedDaysOfWeek,
                defaultBatchStartTime,
                defaultBatchEndTime
              );
              setSubmitDateItems(initialItems);
              setIsSubmitModalOpen(true);
            }}
            className="flex-1 md:flex-initial bg-emerald-500 hover:bg-emerald-600 text-white px-4 py-2.5 rounded-xl font-black text-xs shadow-md transition-all flex items-center justify-center gap-1.5"
          >
            <Send className="w-4 h-4" />
            <span>我要報更 (支援不同日期/時間提交)</span>
          </button>

          {isMasterOrAdmin && (
            <button
              onClick={() => {
                setDirectTutorId(users.find(u => u.role === UserRole.TUTOR)?.id || users[0]?.id || '');
                setIsDirectModalOpen(true);
              }}
              className="flex-1 md:flex-initial bg-brand-blue hover:bg-blue-600 text-white px-4 py-2.5 rounded-xl font-black text-xs shadow-md transition-all flex items-center justify-center gap-1.5"
            >
              <Plus className="w-4 h-4" />
              <span>直接指定導師排班</span>
            </button>
          )}
        </div>
      </div>

      {/* Summary Stat Cards */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        <div className="bg-white dark:bg-dark-card border border-gray-150 dark:border-dark-border p-3.5 rounded-2xl shadow-2xs space-y-1">
          <div className="text-[10px] font-black uppercase text-gray-400 flex items-center justify-between">
            <span>{selectedMonth} 總報更人次</span>
            <Calendar className="w-3.5 h-3.5 text-blue-500" />
          </div>
          <div className="text-2xl font-black text-gray-900 dark:text-white">{stats.total} <span className="text-xs font-normal text-gray-400">次</span></div>
        </div>

        <div className="bg-amber-50/70 dark:bg-amber-950/20 border border-amber-200/60 dark:border-amber-800/40 p-3.5 rounded-2xl shadow-2xs space-y-1">
          <div className="text-[10px] font-black uppercase text-amber-600 dark:text-amber-400 flex items-center justify-between">
            <span>待審核 (Pending)</span>
            <Clock className="w-3.5 h-3.5 text-amber-500" />
          </div>
          <div className="text-2xl font-black text-amber-600 dark:text-amber-400">{stats.pending} <span className="text-xs font-normal text-amber-500/70">項</span></div>
        </div>

        <div className="bg-green-50/70 dark:bg-green-950/20 border border-green-200/60 dark:border-green-800/40 p-3.5 rounded-2xl shadow-2xs space-y-1">
          <div className="text-[10px] font-black uppercase text-green-600 dark:text-green-400 flex items-center justify-between">
            <span>已批准排班 (Approved)</span>
            <CheckCircle2 className="w-3.5 h-3.5 text-green-500" />
          </div>
          <div className="text-2xl font-black text-green-600 dark:text-green-400">{stats.approved} <span className="text-xs font-normal text-green-500/70">次</span></div>
        </div>

        <div className="bg-purple-50/70 dark:bg-purple-950/20 border border-purple-200/60 dark:border-purple-800/40 p-3.5 rounded-2xl shadow-2xs space-y-1">
          <div className="text-[10px] font-black uppercase text-purple-600 dark:text-purple-400 flex items-center justify-between">
            <span>已批准排班總時數</span>
            <UserCheck className="w-3.5 h-3.5 text-purple-500" />
          </div>
          <div className="text-2xl font-black text-purple-600 dark:text-purple-400">{stats.totalApprovedHours} <span className="text-xs font-normal text-purple-500/70">hrs</span></div>
        </div>
      </div>

      {/* Filter Toolbar & Tab Switcher */}
      <div className="bg-white dark:bg-dark-card border border-gray-150 dark:border-dark-border p-4 rounded-2xl shadow-xs space-y-3">
        <div className="flex flex-col lg:flex-row items-stretch lg:items-center justify-between gap-3">
          
          {/* Main Navigation Tabs */}
          <div className="flex items-center gap-1.5 bg-gray-100 dark:bg-dark-bg p-1 rounded-xl shrink-0 overflow-x-auto">
            <button
              onClick={() => setActiveTab('calendar')}
              className={`px-3.5 py-1.5 rounded-lg text-xs font-black transition-all flex items-center gap-1.5 whitespace-nowrap ${
                activeTab === 'calendar'
                  ? 'bg-white dark:bg-dark-card text-brand-blue shadow-2xs'
                  : 'text-gray-500 hover:text-gray-900 dark:hover:text-white'
              }`}
            >
              <CalendarDays className="w-3.5 h-3.5" />
              <span>日曆全覽 (Calendar)</span>
            </button>

            <button
              onClick={() => setActiveTab('requests')}
              className={`px-3.5 py-1.5 rounded-lg text-xs font-black transition-all flex items-center gap-1.5 whitespace-nowrap ${
                activeTab === 'requests'
                  ? 'bg-white dark:bg-dark-card text-brand-blue shadow-2xs'
                  : 'text-gray-500 hover:text-gray-900 dark:hover:text-white'
              }`}
            >
              <FileText className="w-3.5 h-3.5" />
              <span>報更與審核列表 ({filteredShifts.length})</span>
            </button>

            <button
              onClick={() => setActiveTab('myRoster')}
              className={`px-3.5 py-1.5 rounded-lg text-xs font-black transition-all flex items-center gap-1.5 whitespace-nowrap ${
                activeTab === 'myRoster'
                  ? 'bg-white dark:bg-dark-card text-green-600 dark:text-green-400 shadow-2xs'
                  : 'text-gray-500 hover:text-gray-900 dark:hover:text-white'
              }`}
            >
              <UserCheck className="w-3.5 h-3.5" />
              <span>{isMasterOrAdmin ? '個人/全體上班班表' : '我的已知上班班表'}</span>
            </button>
          </div>

          {/* Controls: Branch Filter, Month Picker, Status Filter */}
          <div className="flex flex-wrap items-center gap-2 text-xs">
            {/* Month selector */}
            <div className="flex items-center gap-1.5 bg-gray-50 dark:bg-dark-bg border border-gray-200 dark:border-dark-border px-2.5 py-1.5 rounded-xl font-bold">
              <Calendar className="w-3.5 h-3.5 text-gray-400" />
              <input
                type="month"
                value={selectedMonth}
                onChange={(e) => {
                  setSelectedMonth(e.target.value);
                  setFocusedDate(`${e.target.value}-01`);
                }}
                className="bg-transparent focus:outline-none font-black text-gray-800 dark:text-gray-200 cursor-pointer"
              />
            </div>

            {/* Branch selector */}
            <select
              value={selectedBranchId}
              onChange={(e) => setSelectedBranchId(e.target.value)}
              className="bg-gray-50 dark:bg-dark-bg border border-gray-200 dark:border-dark-border px-3 py-1.5 rounded-xl font-bold text-gray-800 dark:text-gray-200 focus:outline-none"
            >
              {isMasterOrAdmin && <option value="ALL">全部分校 (All Branches)</option>}
              {branches.map(b => (
                <option key={b.id} value={b.id}>{b.name}</option>
              ))}
            </select>

            {/* Status filter */}
            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value as any)}
              className="bg-gray-50 dark:bg-dark-bg border border-gray-200 dark:border-dark-border px-3 py-1.5 rounded-xl font-bold text-gray-800 dark:text-gray-200 focus:outline-none"
            >
              <option value="ALL">所有狀態 (All Status)</option>
              <option value="pending">⏳ 待審核 (Pending)</option>
              <option value="approved">✅ 已批准 (Approved)</option>
              <option value="declined">❌ 未採納 (Declined)</option>
            </select>

            {/* Export Excel button */}
            <button
              onClick={handleExportExcel}
              className="bg-green-600/10 text-green-600 hover:bg-green-600 hover:text-white px-3 py-1.5 rounded-xl font-bold transition-colors flex items-center gap-1.5"
              title="匯出目前篩選之排班 Excel"
            >
              <FileSpreadsheet className="w-3.5 h-3.5" />
              <span>匯出 Excel</span>
            </button>
          </div>

        </div>

        {/* Search input bar */}
        <div className="relative">
          <Search className="w-4 h-4 absolute left-3 top-2.5 text-gray-400" />
          <input
            type="text"
            placeholder="搜尋導師姓名、備註事項、分校..."
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            className="w-full pl-9 pr-4 py-2 bg-gray-50 dark:bg-dark-bg border border-gray-200 dark:border-dark-border rounded-xl text-xs font-medium focus:outline-none focus:border-brand-blue"
          />
        </div>
      </div>

      {/* TAB 1: CALENDAR VIEW */}
      {activeTab === 'calendar' && (
        <div className="bg-white dark:bg-dark-card border border-gray-150 dark:border-dark-border rounded-2xl p-4 shadow-2xs space-y-4">
          
          {/* Calendar Mode Switcher & Date Navigation Header */}
          <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3 pb-3 border-b border-gray-100 dark:border-dark-border">
            
            {/* Left: View Mode Toggle (Month / Week / Day) */}
            <div className="flex items-center gap-1 bg-gray-100 dark:bg-dark-bg p-1 rounded-xl">
              <button
                onClick={() => setCalendarViewMode('month')}
                className={`px-3 py-1.5 rounded-lg text-xs font-black transition-all flex items-center gap-1.5 ${
                  calendarViewMode === 'month'
                    ? 'bg-brand-blue text-white shadow-2xs'
                    : 'text-gray-600 dark:text-gray-400 hover:text-gray-900 dark:hover:text-white'
                }`}
              >
                <Calendar className="w-3.5 h-3.5" />
                <span>月 (Month)</span>
              </button>

              <button
                onClick={() => setCalendarViewMode('week')}
                className={`px-3 py-1.5 rounded-lg text-xs font-black transition-all flex items-center gap-1.5 ${
                  calendarViewMode === 'week'
                    ? 'bg-brand-blue text-white shadow-2xs'
                    : 'text-gray-600 dark:text-gray-400 hover:text-gray-900 dark:hover:text-white'
                }`}
              >
                <CalendarRange className="w-3.5 h-3.5" />
                <span>週 (Week)</span>
              </button>

              <button
                onClick={() => setCalendarViewMode('day')}
                className={`px-3 py-1.5 rounded-lg text-xs font-black transition-all flex items-center gap-1.5 ${
                  calendarViewMode === 'day'
                    ? 'bg-brand-blue text-white shadow-2xs'
                    : 'text-gray-600 dark:text-gray-400 hover:text-gray-900 dark:hover:text-white'
                }`}
              >
                <Clock className="w-3.5 h-3.5" />
                <span>日 (Day)</span>
              </button>
            </div>

            {/* Center: Prev/Today/Next Navigation */}
            <div className="flex items-center justify-center gap-2">
              <button
                onClick={handlePrevDateUnit}
                className="p-1.5 hover:bg-gray-100 dark:hover:bg-dark-bg rounded-lg text-gray-600 dark:text-gray-300 transition-colors"
                title="上一單元"
              >
                <ChevronLeft className="w-4 h-4" />
              </button>

              <button
                onClick={handleToday}
                className="px-2.5 py-1 bg-gray-100 dark:bg-dark-bg hover:bg-gray-200 dark:hover:bg-gray-800 text-gray-700 dark:text-gray-300 font-black text-xs rounded-lg transition-colors"
              >
                今天
              </button>

              <button
                onClick={handleNextDateUnit}
                className="p-1.5 hover:bg-gray-100 dark:hover:bg-dark-bg rounded-lg text-gray-600 dark:text-gray-300 transition-colors"
                title="下一單元"
              >
                <ChevronRight className="w-4 h-4" />
              </button>

              <span className="font-black text-sm text-gray-900 dark:text-white ml-2">
                {calendarViewMode === 'month' && `${selectedMonth} 導師報更全覽`}
                {calendarViewMode === 'week' && `週視圖：${calendarWeekDays[0]?.dateStr} ~ ${calendarWeekDays[6]?.dateStr}`}
                {calendarViewMode === 'day' && `日視圖：${focusedDate}`}
              </span>
            </div>

            {/* Right: Color Legend */}
            <div className="flex items-center gap-3 text-[10px] font-bold shrink-0 justify-end">
              <span className="flex items-center gap-1"><span className="w-2.5 h-2.5 rounded-full bg-green-500"></span> 已批准</span>
              <span className="flex items-center gap-1"><span className="w-2.5 h-2.5 rounded-full bg-amber-500"></span> 待審核</span>
              <span className="flex items-center gap-1"><span className="w-2.5 h-2.5 rounded-full bg-gray-300 dark:bg-gray-700"></span> 未採納/撤回</span>
            </div>

          </div>

          {/* VIEW MODE 1: MONTH VIEW */}
          {calendarViewMode === 'month' && (
            <div className="grid grid-cols-7 gap-1.5 sm:gap-2">
              {['日', '一', '二', '三', '四', '五', '六'].map((dayName, idx) => (
                <div key={idx} className="text-center py-1.5 text-[11px] font-black text-gray-400 uppercase bg-gray-50 dark:bg-dark-bg/60 rounded-lg">
                  週{dayName}
                </div>
              ))}

              {calendarMonthDays.map((cd, idx) => {
                const dayShifts = filteredShifts.filter(s => s.shiftDate === cd.dateStr);
                const isToday = cd.dateStr === new Date().toISOString().split('T')[0];

                return (
                  <div
                    key={idx}
                    onClick={() => {
                      setFocusedDate(cd.dateStr);
                    }}
                    className={`min-h-[110px] p-1.5 rounded-xl border flex flex-col justify-between transition-all cursor-pointer ${
                      !cd.isCurrentMonth
                        ? 'bg-gray-50/40 dark:bg-dark-bg/20 border-gray-100 dark:border-dark-border/40 text-gray-300 dark:text-gray-700'
                        : cd.dateStr === focusedDate
                        ? 'bg-blue-50/70 dark:bg-brand-blue/20 border-brand-blue ring-1 ring-brand-blue/50 text-gray-900 dark:text-white shadow-xs'
                        : isToday
                        ? 'bg-blue-50/30 dark:bg-brand-blue/10 border-brand-blue/40 text-gray-900 dark:text-white'
                        : 'bg-white dark:bg-dark-card border-gray-150 dark:border-dark-border hover:border-gray-300'
                    }`}
                  >
                    <div className="flex items-center justify-between mb-1">
                      <span className={`text-xs font-black px-1.5 py-0.5 rounded-md ${
                        isToday ? 'bg-brand-blue text-white' : cd.isCurrentMonth ? 'text-gray-800 dark:text-gray-200' : 'text-gray-300'
                      }`}>
                        {cd.dayNum}
                      </span>
                      {dayShifts.length > 0 && (
                        <span className="text-[9px] font-black text-gray-400">
                          {dayShifts.length} 人
                        </span>
                      )}
                    </div>

                    {/* Day Shifts Badges */}
                    <div className="space-y-1 overflow-y-auto max-h-[85px] text-[10px]">
                      {dayShifts.map((s) => {
                        const isApproved = s.status === 'approved';
                        const isPending = s.status === 'pending';
                        const branchName = branches.find(b => b.id === s.branchId)?.name || s.branchId;

                        return (() => {
                          const { fullName, username } = getTutorInfo(s);
                          return (
                            <div
                              key={s.id}
                              onClick={(e) => {
                                e.stopPropagation();
                                if (isMasterOrAdmin && isPending) {
                                  openReviewModal(s, 'approved');
                                }
                              }}
                              className={`p-1 rounded-lg border text-[10px] font-bold leading-tight hover:scale-[1.02] transition-all ${
                                isApproved
                                  ? 'bg-green-50 dark:bg-green-950/40 border-green-300 dark:border-green-800 text-green-900 dark:text-green-200'
                                  : isPending
                                  ? 'bg-amber-50 dark:bg-amber-950/40 border-amber-300 dark:border-amber-800 text-amber-900 dark:text-amber-200'
                                  : 'bg-gray-100 dark:bg-gray-800/60 border-gray-200 dark:border-gray-700 text-gray-400 line-through'
                              }`}
                              title={`${getTutorDisplayName(s)} (${branchName})\n報更時段: ${s.availableStartTime}-${s.availableEndTime}\n狀態: ${s.status}`}
                            >
                              <div className="flex items-start justify-between gap-1">
                                <div className="truncate font-black flex flex-col min-w-0">
                                  <span className="truncate flex items-center gap-0.5">
                                    <span>{fullName}</span>
                                    {isApproved && s.approvedWorkType === 'teaching' && <span title="批準工作：回來上課">📚</span>}
                                    {isApproved && s.approvedWorkType === 'misc' && <span title="批準工作：負責雜務">🧹</span>}
                                    {isApproved && s.approvedWorkType === 'both' && <span title="批準工作：上課及雜務">⚡</span>}
                                  </span>
                                  {username && (
                                    <span className="text-[8px] font-normal text-gray-500 dark:text-gray-400 truncate leading-none mt-0.5 font-mono">
                                      ({username})
                                    </span>
                                  )}
                                </div>
                                <span className="text-[8px] opacity-80 shrink-0">{branchName}</span>
                              </div>
                              <div className="text-[9px] font-mono mt-0.5">
                                {isApproved
                                  ? `${s.approvedStartTime || s.availableStartTime} - ${s.approvedEndTime || s.availableEndTime}`
                                  : `${s.availableStartTime} - ${s.availableEndTime}`}
                              </div>
                            </div>
                          );
                        })();
                      })}
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {/* VIEW MODE 2: WEEK VIEW */}
          {calendarViewMode === 'week' && (
            <div className="grid grid-cols-1 md:grid-cols-7 gap-2">
              {calendarWeekDays.map((wd, idx) => {
                const dayShifts = filteredShifts.filter(s => s.shiftDate === wd.dateStr);

                return (
                  <div
                    key={idx}
                    className={`bg-gray-50/50 dark:bg-dark-bg/40 border rounded-2xl p-2.5 space-y-2 flex flex-col justify-between ${
                      wd.isToday
                        ? 'border-brand-blue/50 ring-1 ring-brand-blue/20 bg-blue-50/20'
                        : 'border-gray-200 dark:border-dark-border'
                    }`}
                  >
                    {/* Header */}
                    <div className="flex items-center justify-between pb-1.5 border-b border-gray-200 dark:border-dark-border">
                      <div className="flex items-center gap-1.5">
                        <span className={`text-xs font-black px-2 py-0.5 rounded-lg ${
                          wd.isToday ? 'bg-brand-blue text-white' : 'bg-gray-200 dark:bg-gray-800 text-gray-800 dark:text-gray-200'
                        }`}>
                          週{wd.dayName}
                        </span>
                        <span className="text-xs font-bold text-gray-600 dark:text-gray-300">
                          {wd.monthNum}/{wd.dayNum}
                        </span>
                      </div>
                      <span className="text-[10px] font-black text-gray-400">
                        {dayShifts.length} 筆
                      </span>
                    </div>

                    {/* Shift items */}
                    <div className="space-y-1.5 min-h-[220px] max-h-[400px] overflow-y-auto">
                      {dayShifts.length === 0 ? (
                        <div className="text-[10px] text-gray-400 text-center py-8 italic">
                          尚無報更
                        </div>
                      ) : (
                        dayShifts.map((s) => {
                          const isApproved = s.status === 'approved';
                          const isPending = s.status === 'pending';
                          const branchName = branches.find(b => b.id === s.branchId)?.name || s.branchId;
                          const { fullName, username } = getTutorInfo(s);

                          return (
                            <div
                              key={s.id}
                              onClick={() => {
                                if (isMasterOrAdmin && isPending) {
                                  openReviewModal(s, 'approved');
                                }
                              }}
                              className={`p-2 rounded-xl border text-xs space-y-1 transition-all ${
                                isMasterOrAdmin && isPending ? 'cursor-pointer hover:shadow-xs' : ''
                              } ${
                                isApproved
                                  ? 'bg-green-50 dark:bg-green-950/40 border-green-300 dark:border-green-800 text-green-900 dark:text-green-200'
                                  : isPending
                                  ? 'bg-amber-50 dark:bg-amber-950/40 border-amber-300 dark:border-amber-800 text-amber-900 dark:text-amber-200'
                                  : 'bg-gray-100 dark:bg-gray-800 border-gray-200 dark:border-gray-700 text-gray-400 line-through'
                              }`}
                            >
                              <div className="flex items-start justify-between font-black gap-1">
                                <div className="flex flex-col min-w-0">
                                  <span className="truncate">{fullName}</span>
                                  {username && (
                                    <span className="text-[9px] font-normal text-gray-500 dark:text-gray-400 truncate leading-none mt-0.5 font-mono">
                                      ({username})
                                    </span>
                                  )}
                                </div>
                                <span className="text-[9px] bg-white/60 dark:bg-black/30 px-1.5 py-0.5 rounded font-bold shrink-0">{branchName}</span>
                              </div>

                              <div className="flex items-center gap-1 font-mono text-[10px] font-bold">
                                <Clock className="w-3 h-3 shrink-0" />
                                <span>
                                  {isApproved
                                    ? `${s.approvedStartTime || s.availableStartTime} - ${s.approvedEndTime || s.availableEndTime}`
                                    : `${s.availableStartTime} - ${s.availableEndTime}`}
                                </span>
                              </div>

                              <div className="pt-0.5">
                                {isApproved ? renderApprovedWorkTypeBadge(s.approvedWorkType) : renderRequestedWorkTypesBadge(s.requestedWorkTypes)}
                              </div>

                              {s.tutorNote && (
                                <div className="text-[9px] opacity-80 truncate">
                                  💬 {s.tutorNote}
                                </div>
                              )}
                            </div>
                          );
                        })
                      )}
                    </div>

                    {/* Quick Add Day Shift Button */}
                    <button
                      onClick={() => {
                        setSubmitDateItems([{ date: wd.dateStr, startTime: defaultBatchStartTime, endTime: defaultBatchEndTime }]);
                        setDateInputVal(wd.dateStr);
                        setIsSubmitModalOpen(true);
                      }}
                      className="w-full py-1 bg-white dark:bg-dark-card border border-gray-200 dark:border-dark-border hover:bg-gray-100 dark:hover:bg-dark-bg text-gray-600 dark:text-gray-300 rounded-lg text-[10px] font-bold transition-colors flex items-center justify-center gap-1"
                    >
                      <Plus className="w-3 h-3" />
                      <span>以此日報更</span>
                    </button>

                  </div>
                );
              })}
            </div>
          )}

          {/* VIEW MODE 3: DAY VIEW */}
          {calendarViewMode === 'day' && (
            <div className="space-y-4">
              <div className="bg-blue-50/50 dark:bg-brand-blue/10 border border-blue-200 dark:border-blue-800/40 p-4 rounded-2xl flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3">
                <div className="space-y-0.5">
                  <div className="flex items-center gap-2">
                    <span className="text-base font-black text-gray-900 dark:text-white">
                      📅 {focusedDate} 當日導師排班詳情
                    </span>
                    <span className="bg-brand-blue text-white px-2 py-0.5 rounded-full text-[10px] font-black">
                      Day Detail
                    </span>
                  </div>
                  <p className="text-xs text-gray-500 dark:text-gray-400">
                    顯示指定日期的全體導師報更時段與排班批准細節。
                  </p>
                </div>

                <div className="flex items-center gap-2">
                  <input
                    type="date"
                    value={focusedDate}
                    onChange={(e) => {
                      if (e.target.value) {
                        setFocusedDate(e.target.value);
                        const [y, m] = e.target.value.split('-');
                        setSelectedMonth(`${y}-${m}`);
                      }
                    }}
                    className="p-1.5 bg-white dark:bg-dark-card border border-gray-200 dark:border-dark-border rounded-xl text-xs font-bold"
                  />
                  <button
                    onClick={() => {
                      setSubmitDateItems([{ date: focusedDate, startTime: defaultBatchStartTime, endTime: defaultBatchEndTime }]);
                      setDateInputVal(focusedDate);
                      setIsSubmitModalOpen(true);
                    }}
                    className="bg-emerald-500 hover:bg-emerald-600 text-white px-3 py-1.5 rounded-xl font-bold text-xs flex items-center gap-1"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>報更此日</span>
                  </button>
                </div>
              </div>

              {/* Day Shifts Detailed Cards */}
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
                {filteredShifts
                  .filter(s => s.shiftDate === focusedDate)
                  .map(s => {
                    const isApproved = s.status === 'approved';
                    const isPending = s.status === 'pending';
                    const branchName = branches.find(b => b.id === s.branchId)?.name || s.branchId;
                    const isMine = s.tutorId === user.id;
                    const { fullName, username } = getTutorInfo(s);

                    return (
                      <div
                        key={s.id}
                        className={`p-4 rounded-2xl border space-y-3 relative overflow-hidden transition-all ${
                          isApproved
                            ? 'bg-white dark:bg-dark-card border-green-500/40 shadow-2xs'
                            : isPending
                            ? 'bg-white dark:bg-dark-card border-amber-500/40 shadow-2xs'
                            : 'bg-gray-50 dark:bg-dark-bg border-gray-200 dark:border-dark-border'
                        }`}
                      >
                        <div className="flex items-center justify-between border-b border-gray-100 dark:border-dark-border pb-2">
                          <div className="flex items-center gap-2">
                            <User className="w-4 h-4 text-brand-blue shrink-0" />
                            <div className="flex flex-col">
                              <span className="font-black text-sm text-gray-900 dark:text-white">{fullName}</span>
                              {username && (
                                <span className="text-xs font-normal text-gray-500 dark:text-gray-400 font-mono">
                                  ({username})
                                </span>
                              )}
                            </div>
                          </div>
                          <span className={`px-2 py-0.5 rounded-full text-[10px] font-black ${
                            isApproved
                              ? 'bg-green-500/10 text-green-600 border border-green-500/20'
                              : isPending
                              ? 'bg-amber-500/10 text-amber-600 border border-amber-500/20'
                              : 'bg-gray-200 text-gray-500'
                          }`}>
                            {isApproved ? '已批准排班' : isPending ? '待審核' : '未採納/撤回'}
                          </span>
                        </div>

                        <div className="space-y-1.5 text-xs">
                          <div className="flex items-center gap-1.5 text-gray-700 dark:text-gray-300 font-bold">
                            <MapPin className="w-3.5 h-3.5 text-brand-blue shrink-0" />
                            <span>排班分校：{branchName}</span>
                          </div>

                          <div className="flex items-center gap-1.5 text-gray-700 dark:text-gray-300 font-bold">
                            <Clock className="w-3.5 h-3.5 text-amber-500 shrink-0" />
                            <span>報更有空時間：{s.availableStartTime} - {s.availableEndTime}</span>
                          </div>

                          <div className="flex items-center gap-1.5 text-gray-700 dark:text-gray-300 font-bold">
                            <Layers className="w-3.5 h-3.5 text-purple-500 shrink-0" />
                            <span>申報工作意向：</span>
                            {renderRequestedWorkTypesBadge(s.requestedWorkTypes)}
                          </div>

                          {isApproved && (
                            <div className="space-y-1">
                              <div className="flex items-center gap-1.5 text-green-700 dark:text-green-300 font-black bg-green-50 dark:bg-green-950/30 p-2 rounded-xl">
                                <CheckCircle2 className="w-4 h-4 shrink-0 text-green-600" />
                                <span>批准上班時段：{s.approvedStartTime || s.availableStartTime} - {s.approvedEndTime || s.availableEndTime}</span>
                              </div>
                              <div className="flex items-center gap-1.5 px-1 pt-0.5">
                                <span className="font-bold text-gray-600 dark:text-gray-400">最終確認類別：</span>
                                {renderApprovedWorkTypeBadge(s.approvedWorkType)}
                              </div>
                            </div>
                          )}

                          {s.tutorNote && (
                            <div className="text-[11px] text-gray-500 dark:text-gray-400 bg-gray-50 dark:bg-dark-bg p-2 rounded-lg border border-gray-100 dark:border-dark-border">
                              💬 導師備註：{s.tutorNote}
                            </div>
                          )}

                          {s.adminNote && (
                            <div className="text-[11px] text-brand-blue bg-blue-50/50 dark:bg-brand-blue/10 p-2 rounded-lg border border-blue-100 dark:border-blue-900/30">
                              📝 管理員備註：{s.adminNote}
                            </div>
                          )}
                        </div>

                        {/* Action buttons */}
                        <div className="flex items-center justify-end gap-2 pt-2 border-t border-gray-100 dark:border-dark-border">
                          {isMasterOrAdmin && isPending && (
                            <button
                              onClick={() => openReviewModal(s, 'approved')}
                              className="bg-green-600 hover:bg-green-700 text-white px-3 py-1 rounded-lg font-bold text-xs transition-colors flex items-center gap-1"
                            >
                              <Check className="w-3.5 h-3.5" />
                              <span>審核排班</span>
                            </button>
                          )}

                          {(isMasterOrAdmin || isMine) && (
                            <button
                              onClick={() => handleCancelShift(s)}
                              className="text-gray-400 hover:text-red-600 p-1 rounded-lg hover:bg-gray-100 dark:hover:bg-dark-bg transition-colors"
                              title="刪除/撤回"
                            >
                              <Trash2 className="w-4 h-4" />
                            </button>
                          )}
                        </div>

                      </div>
                    );
                  })}

                {filteredShifts.filter(s => s.shiftDate === focusedDate).length === 0 && (
                  <div className="col-span-full bg-white dark:bg-dark-card border border-gray-200 dark:border-dark-border p-8 text-center rounded-2xl text-gray-400 font-medium">
                    {focusedDate} 暫無任何導師報更紀錄
                  </div>
                )}
              </div>
            </div>
          )}

        </div>
      )}

      {/* TAB 2: REQUESTS & APPROVAL LIST */}
      {activeTab === 'requests' && (
        <div className="bg-white dark:bg-dark-card border border-gray-150 dark:border-dark-border rounded-2xl overflow-hidden shadow-2xs">
          <div className="bg-gray-50 dark:bg-dark-bg px-4 py-3 border-b border-gray-150 dark:border-dark-border font-black text-xs text-gray-700 dark:text-gray-300 flex items-center justify-between">
            <span>導師報更申請與排班審核列表</span>
            <span className="text-[10px] text-gray-400 font-normal">顯示共 {filteredShifts.length} 筆紀錄</span>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="bg-gray-100/60 dark:bg-dark-bg/80 border-b border-gray-200 dark:border-dark-border text-gray-500 font-bold">
                  <th className="px-4 py-2.5">報更日期</th>
                  <th className="px-4 py-2.5">導師</th>
                  <th className="px-4 py-2.5">排班分校</th>
                  <th className="px-4 py-2.5">報更工作意向</th>
                  <th className="px-4 py-2.5">報更有空時段</th>
                  <th className="px-4 py-2.5">審核狀況 / 批准詳情</th>
                  <th className="px-4 py-2.5">備註說明</th>
                  <th className="px-4 py-2.5 text-center">操作</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100 dark:divide-dark-border font-medium">
                {filteredShifts.length === 0 ? (
                  <tr>
                    <td colSpan={8} className="px-4 py-12 text-center text-gray-400 font-medium">
                      沒有找到符合篩選條件的報更紀錄
                    </td>
                  </tr>
                ) : (
                  filteredShifts.map(s => {
                    const branchName = branches.find(b => b.id === s.branchId)?.name || s.branchId;
                    const isMine = s.tutorId === user.id;

                    return (
                      <tr key={s.id} className="hover:bg-gray-50/80 dark:hover:bg-dark-bg/50 transition-colors">
                        <td className="px-4 py-3 font-black text-gray-900 dark:text-white whitespace-nowrap">
                          {s.shiftDate}
                        </td>
                        <td className="px-4 py-3 font-bold text-gray-800 dark:text-gray-200">
                          {(() => {
                            const { fullName, username } = getTutorInfo(s);
                            return (
                              <div className="flex flex-col">
                                <span className="font-bold text-gray-900 dark:text-gray-100">{fullName}</span>
                                {username && (
                                  <span className="text-xs font-normal text-gray-500 dark:text-gray-400 font-mono">
                                    ({username})
                                  </span>
                                )}
                              </div>
                            );
                          })()}
                        </td>
                        <td className="px-4 py-3">
                          <span className="bg-gray-100 dark:bg-dark-bg px-2 py-0.5 rounded text-[11px] font-bold text-gray-700 dark:text-gray-300">
                            {branchName}
                          </span>
                        </td>
                        <td className="px-4 py-3 whitespace-nowrap">
                          {renderRequestedWorkTypesBadge(s.requestedWorkTypes)}
                        </td>
                        <td className="px-4 py-3 font-mono text-gray-600 dark:text-gray-400 whitespace-nowrap">
                          {s.availableStartTime} - {s.availableEndTime}
                        </td>
                        <td className="px-4 py-3">
                          {s.status === 'approved' && (
                            <div className="space-y-1">
                              <span className="bg-green-500/10 text-green-600 dark:text-green-400 border border-green-500/20 font-black px-2 py-0.5 rounded text-[10px] inline-flex items-center gap-1">
                                <CheckCircle2 className="w-3 h-3" /> 已批准排班
                              </span>
                              <div className="text-[11px] font-mono font-bold text-green-700 dark:text-green-300">
                                ⏰ 班表時間：{s.approvedStartTime || s.availableStartTime} - {s.approvedEndTime || s.availableEndTime}
                              </div>
                              <div className="flex items-center gap-1">
                                <span className="text-[10px] text-gray-400">類別:</span>
                                {renderApprovedWorkTypeBadge(s.approvedWorkType)}
                              </div>
                            </div>
                          )}
                          {s.status === 'pending' && (
                            <span className="bg-amber-500/10 text-amber-600 dark:text-amber-400 border border-amber-500/20 font-bold px-2 py-0.5 rounded text-[10px] inline-flex items-center gap-1">
                              <Clock className="w-3 h-3" /> 待 Master/Admin 審核
                            </span>
                          )}
                          {s.status === 'declined' && (
                            <span className="bg-red-500/10 text-red-600 border border-red-500/20 font-bold px-2 py-0.5 rounded text-[10px] inline-flex items-center gap-1">
                              <XCircle className="w-3 h-3" /> 未採納此時段
                            </span>
                          )}
                          {s.status === 'cancelled' && (
                            <span className="bg-gray-100 text-gray-400 font-bold px-2 py-0.5 rounded text-[10px] inline-flex items-center gap-1">
                              已撤回
                            </span>
                          )}
                        </td>
                        <td className="px-4 py-3 text-gray-600 dark:text-gray-400 max-w-xs">
                          {s.tutorNote && <div className="text-[11px]"><span className="text-gray-400 font-bold">導師：</span>{s.tutorNote}</div>}
                          {s.adminNote && <div className="text-[11px] text-brand-blue"><span className="font-bold">Admin：</span>{s.adminNote}</div>}
                          {!s.tutorNote && !s.adminNote && <span className="text-gray-300 italic">無</span>}
                        </td>
                        <td className="px-4 py-3 text-center whitespace-nowrap">
                          <div className="flex items-center justify-center gap-1.5">
                            {isMasterOrAdmin && s.status === 'pending' && (
                              <>
                                <button
                                  type="button"
                                  onClick={() => openReviewModal(s, 'approved')}
                                  className="bg-green-600 hover:bg-green-700 text-white px-2.5 py-1 rounded-lg font-bold text-[10px] transition-colors flex items-center gap-1 shadow-2xs"
                                >
                                  <Check className="w-3 h-3" />
                                  <span>批准排班</span>
                                </button>
                                <button
                                  type="button"
                                  onClick={() => openReviewModal(s, 'declined')}
                                  className="bg-red-50 hover:bg-red-100 text-red-600 border border-red-200 px-2 py-1 rounded-lg font-bold text-[10px] transition-colors"
                                >
                                  不採納
                                </button>
                              </>
                            )}

                            {(isMasterOrAdmin || isMine) && (
                              <button
                                type="button"
                                onClick={() => handleCancelShift(s)}
                                className="text-gray-400 hover:text-red-600 p-1 rounded-lg hover:bg-gray-100 dark:hover:bg-dark-bg transition-colors"
                                title="撤回 / 刪除紀錄"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* TAB 3: MY ROSTER (APPROVED SHIFTS SCHEDULE FOR TUTOR) */}
      {activeTab === 'myRoster' && (
        <div className="space-y-4">
          <div className="bg-emerald-500/10 border border-emerald-500/30 p-4 rounded-2xl flex items-center justify-between">
            <div className="flex items-center gap-3">
              <div className="bg-emerald-500 text-white p-2.5 rounded-xl shadow-xs">
                <UserCheck className="w-5 h-5" />
              </div>
              <div>
                <h3 className="text-sm font-black text-gray-900 dark:text-white">
                  {isMasterOrAdmin ? `全體已批准上班班表 (${selectedMonth})` : `${user.fullName || user.username} 導師之已批准上班班表`}
                </h3>
                <p className="text-xs text-gray-500">
                  顯示已通過審核並確認需要到中心上班之時段 (已排班，請準時出席)。
                </p>
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
            {filteredShifts
              .filter(s => s.status === 'approved' && (!isMasterOrAdmin ? s.tutorId === user.id : true))
              .sort((a, b) => a.shiftDate.localeCompare(b.shiftDate))
              .map(s => {
                const branchName = branches.find(b => b.id === s.branchId)?.name || s.branchId;

                return (
                  <div key={s.id} className="bg-white dark:bg-dark-card border-2 border-green-500/30 dark:border-green-500/20 p-4 rounded-2xl shadow-xs space-y-2 relative overflow-hidden">
                    <div className="flex items-center justify-between border-b border-gray-100 dark:border-dark-border pb-2">
                      <div className="flex items-center gap-1.5">
                        <Calendar className="w-4 h-4 text-green-600" />
                        <span className="font-black text-sm text-gray-900 dark:text-white">{s.shiftDate}</span>
                      </div>
                      <span className="bg-green-500/10 text-green-600 font-black text-[10px] px-2 py-0.5 rounded-md">
                        已確認上班
                      </span>
                    </div>

                    <div className="space-y-1.5 text-xs">
                      {isMasterOrAdmin && (() => {
                        const { fullName, username } = getTutorInfo(s);
                        return (
                          <div className="font-bold text-gray-800 dark:text-gray-200">
                            <div>👤 導師：<span className="text-brand-blue font-black">{fullName}</span></div>
                            {username && (
                              <div className="text-[11px] font-normal text-gray-500 dark:text-gray-400 pl-6 font-mono">
                                ({username})
                              </div>
                            )}
                          </div>
                        );
                      })()}
                      <div className="flex items-center gap-1.5 text-gray-700 dark:text-gray-300 font-bold">
                        <MapPin className="w-3.5 h-3.5 text-brand-blue shrink-0" />
                        <span>上班分校：{branchName}</span>
                      </div>
                      <div className="flex items-center gap-1.5 text-green-700 dark:text-green-300 font-black text-sm bg-green-50 dark:bg-green-950/30 p-2 rounded-xl">
                        <Clock className="w-4 h-4 shrink-0" />
                        <span>上班時段：{s.approvedStartTime || s.availableStartTime} - {s.approvedEndTime || s.availableEndTime}</span>
                      </div>
                      <div className="flex items-center gap-1.5 bg-gray-50 dark:bg-dark-bg p-2 rounded-xl border border-gray-100 dark:border-dark-border">
                        <span className="font-bold text-gray-600 dark:text-gray-400 text-xs">工作項目：</span>
                        {renderApprovedWorkTypeBadge(s.approvedWorkType)}
                      </div>
                      {s.adminNote && (
                        <div className="text-[11px] text-gray-500 dark:text-gray-400 bg-gray-50 dark:bg-dark-bg p-2 rounded-lg border border-gray-100 dark:border-dark-border">
                          📝 管理員備註：{s.adminNote}
                        </div>
                      )}
                    </div>
                  </div>
                );
              })}

            {filteredShifts.filter(s => s.status === 'approved' && (!isMasterOrAdmin ? s.tutorId === user.id : true)).length === 0 && (
              <div className="col-span-full bg-white dark:bg-dark-card border border-gray-200 dark:border-dark-border p-8 text-center rounded-2xl text-gray-400 font-medium">
                {selectedMonth} 暫無任何已批准上班之班表紀錄
              </div>
            )}
          </div>
        </div>
      )}

      {/* MODAL 1: SUBMIT AVAILABILITY (TUTOR / ADMIN) WITH PER-DATE CUSTOM TIME */}
      {isSubmitModalOpen && (
        <div className="fixed inset-0 bg-black/60 backdrop-blur-xs flex items-center justify-center p-4 z-50 animate-in fade-in">
          <div className="bg-white dark:bg-dark-card border border-gray-150 dark:border-dark-border rounded-2xl w-full max-w-2xl p-6 space-y-5 shadow-2xl animate-in zoom-in-95 max-h-[90vh] flex flex-col">
            
            {/* Header */}
            <div className="flex items-center justify-between border-b border-gray-100 dark:border-dark-border pb-3 shrink-0">
              <div>
                <span className="text-[10px] text-emerald-600 font-black uppercase tracking-widest block">
                  Tutor Availability Declaration
                </span>
                <h3 className="text-base font-black text-gray-900 dark:text-white flex items-center gap-2">
                  <CalendarRange className="w-5 h-5 text-emerald-500" />
                  <span>提交導師報更 (可選擇不同日子與個別時間)</span>
                </h3>
              </div>
              <button onClick={() => setIsSubmitModalOpen(false)} className="p-1 text-gray-400 hover:text-gray-600">
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="overflow-y-auto space-y-4 pr-1 text-xs">
              
              {/* If Admin/Master, choose tutor */}
              {isMasterOrAdmin && (
                <div className="space-y-1">
                  <label className="font-bold text-gray-700 dark:text-gray-300">選擇代報更導師：</label>
                  <select
                    value={selectedTutorForAdmin}
                    onChange={(e) => setSelectedTutorForAdmin(e.target.value)}
                    className="w-full p-2.5 bg-gray-50 dark:bg-dark-bg border border-gray-200 dark:border-dark-border rounded-xl font-bold"
                  >
                    {users.map(u => (
                      <option key={u.id} value={u.id}>
                        {u.fullName && u.fullName !== u.username ? `${u.fullName} (${u.username})` : (u.fullName || u.username)} ({u.role})
                      </option>
                    ))}
                  </select>
                </div>
              )}

              {/* Target Branch */}
              <div className="space-y-1">
                <label className="font-bold text-gray-700 dark:text-gray-300">目標/意向上班分校：</label>
                <select
                  value={submitBranchId}
                  onChange={(e) => setSubmitBranchId(e.target.value)}
                  className="w-full p-2.5 bg-gray-50 dark:bg-dark-bg border border-gray-200 dark:border-dark-border rounded-xl font-bold"
                >
                  {branches.map(b => (
                    <option key={b.id} value={b.id}>{b.name}</option>
                  ))}
                </select>
              </div>

              {/* Work Types Selection (Multi-select) */}
              <div className="space-y-1.5 bg-blue-50/60 dark:bg-brand-blue/10 p-3 rounded-2xl border border-blue-200 dark:border-blue-800/40">
                <label className="font-black text-gray-900 dark:text-white flex items-center justify-between text-xs">
                  <span>報更工作意向 (可多選)：</span>
                  <span className="text-[10px] text-gray-500 font-normal">導師可選擇「上課」及/或「雜務」</span>
                </label>
                <div className="grid grid-cols-2 gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => {
                      if (submitWorkTypes.includes('teaching')) {
                        if (submitWorkTypes.length > 1) {
                          setSubmitWorkTypes(submitWorkTypes.filter(t => t !== 'teaching'));
                        } else {
                          notify('請至少保留一種工作類別', 'warning');
                        }
                      } else {
                        setSubmitWorkTypes([...submitWorkTypes, 'teaching']);
                      }
                    }}
                    className={`p-2.5 rounded-xl border font-bold text-xs flex items-center justify-center gap-2 transition-all ${
                      submitWorkTypes.includes('teaching')
                        ? 'bg-blue-600 text-white border-blue-600 shadow-2xs'
                        : 'bg-white dark:bg-dark-card border-gray-200 dark:border-dark-border text-gray-600 dark:text-gray-300'
                    }`}
                  >
                    <span>📚</span>
                    <span>回來上課 (Teaching)</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      if (submitWorkTypes.includes('misc')) {
                        if (submitWorkTypes.length > 1) {
                          setSubmitWorkTypes(submitWorkTypes.filter(t => t !== 'misc'));
                        } else {
                          notify('請至少保留一種工作類別', 'warning');
                        }
                      } else {
                        setSubmitWorkTypes([...submitWorkTypes, 'misc']);
                      }
                    }}
                    className={`p-2.5 rounded-xl border font-bold text-xs flex items-center justify-center gap-2 transition-all ${
                      submitWorkTypes.includes('misc')
                        ? 'bg-purple-600 text-white border-purple-600 shadow-2xs'
                        : 'bg-white dark:bg-dark-card border-gray-200 dark:border-dark-border text-gray-600 dark:text-gray-300'
                    }`}
                  >
                    <span>🧹</span>
                    <span>處理雜務 (Misc)</span>
                  </button>
                </div>
              </div>

              {/* Default / Batch Time Template controls */}
              <div className="bg-emerald-50/50 dark:bg-emerald-950/20 border border-emerald-200 dark:border-emerald-800/40 p-3.5 rounded-2xl space-y-2">
                <div className="flex items-center justify-between">
                  <span className="font-black text-emerald-900 dark:text-emerald-200 text-xs flex items-center gap-1.5">
                    <Clock className="w-4 h-4 text-emerald-600" />
                    <span>預設/批次時段範本 (加入新日期時自動帶入)：</span>
                  </span>
                  {submitDateItems.length > 0 && (
                    <button
                      type="button"
                      onClick={handleApplyDefaultTimeToAll}
                      className="text-[11px] font-bold text-emerald-700 dark:text-emerald-300 hover:underline bg-emerald-100 dark:bg-emerald-900/40 px-2.5 py-1 rounded-lg"
                    >
                      ⚡ 統一套用到下方所有已選日期
                    </button>
                  )}
                </div>

                <div className="grid grid-cols-2 gap-2.5 pt-1">
                  <div className="space-y-1">
                    <label className="text-[11px] font-bold text-gray-600 dark:text-gray-300">預設最早到崗時間：</label>
                    <input
                      type="time"
                      value={defaultBatchStartTime}
                      onChange={(e) => setDefaultBatchStartTime(e.target.value)}
                      className="w-full p-2 bg-white dark:bg-dark-card border border-gray-200 dark:border-dark-border rounded-xl font-bold"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="text-[11px] font-bold text-gray-600 dark:text-gray-300">預設最遲離崗時間：</label>
                    <input
                      type="time"
                      value={defaultBatchEndTime}
                      onChange={(e) => setDefaultBatchEndTime(e.target.value)}
                      className="w-full p-2 bg-white dark:bg-dark-card border border-gray-200 dark:border-dark-border rounded-xl font-bold"
                    />
                  </div>
                </div>
              </div>

              {/* Date Mode Switcher: Range vs Single/Manual */}
              <div className="space-y-3 bg-gray-50 dark:bg-dark-bg p-3.5 rounded-2xl border border-gray-200 dark:border-dark-border">
                <div className="flex items-center justify-between pb-2 border-b border-gray-200 dark:border-dark-border">
                  <span className="font-black text-gray-800 dark:text-gray-200 text-xs flex items-center gap-1.5">
                    <CalendarRange className="w-4 h-4 text-brand-blue" />
                    <span>選擇新增日期模式：</span>
                  </span>

                  <div className="flex items-center gap-1 bg-gray-200 dark:bg-gray-800 p-0.5 rounded-lg text-[11px]">
                    <button
                      type="button"
                      onClick={() => setSubmitDateMode('range')}
                      className={`px-2.5 py-1 rounded-md font-black transition-all ${
                        submitDateMode === 'range'
                          ? 'bg-brand-blue text-white shadow-2xs'
                          : 'text-gray-600 dark:text-gray-400'
                      }`}
                    >
                      日期區間批量生成
                    </button>
                    <button
                      type="button"
                      onClick={() => setSubmitDateMode('single')}
                      className={`px-2.5 py-1 rounded-md font-black transition-all ${
                        submitDateMode === 'single'
                          ? 'bg-brand-blue text-white shadow-2xs'
                          : 'text-gray-600 dark:text-gray-400'
                      }`}
                    >
                      單日手動新增
                    </button>
                  </div>
                </div>

                {/* MODE A: DATE RANGE BATCH */}
                {submitDateMode === 'range' && (
                  <div className="space-y-3 pt-1">
                    <div className="grid grid-cols-2 gap-2.5">
                      <div className="space-y-1">
                        <label className="text-[11px] font-bold text-gray-600 dark:text-gray-300">開始日期 (From)：</label>
                        <input
                          type="date"
                          value={rangeStartDate}
                          onChange={(e) => {
                            const newStart = e.target.value;
                            setRangeStartDate(newStart);
                            if (newStart && rangeEndDate && newStart <= rangeEndDate) {
                              const generated = generateDatesFromRange(
                                newStart,
                                rangeEndDate,
                                selectedDaysOfWeek,
                                defaultBatchStartTime,
                                defaultBatchEndTime,
                                submitDateItems
                              );
                              setSubmitDateItems(generated);
                            }
                          }}
                          className="w-full p-2 bg-white dark:bg-dark-card border border-gray-200 dark:border-dark-border rounded-xl font-bold"
                        />
                      </div>

                      <div className="space-y-1">
                        <label className="text-[11px] font-bold text-gray-600 dark:text-gray-300">結束日期 (To)：</label>
                        <input
                          type="date"
                          value={rangeEndDate}
                          onChange={(e) => {
                            const newEnd = e.target.value;
                            setRangeEndDate(newEnd);
                            if (rangeStartDate && newEnd && rangeStartDate <= newEnd) {
                              const generated = generateDatesFromRange(
                                rangeStartDate,
                                newEnd,
                                selectedDaysOfWeek,
                                defaultBatchStartTime,
                                defaultBatchEndTime,
                                submitDateItems
                              );
                              setSubmitDateItems(generated);
                            }
                          }}
                          className="w-full p-2 bg-white dark:bg-dark-card border border-gray-200 dark:border-dark-border rounded-xl font-bold"
                        />
                      </div>
                    </div>

                    {/* Days of Week Filter */}
                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between">
                        <label className="text-[11px] font-bold text-gray-600 dark:text-gray-300">包含星期：</label>
                        <div className="flex items-center gap-2 text-[10px] font-bold">
                          <button
                            type="button"
                            onClick={() => {
                              const days = [1, 2, 3, 4, 5, 6, 0];
                              setSelectedDaysOfWeek(days);
                              if (rangeStartDate && rangeEndDate && rangeStartDate <= rangeEndDate) {
                                const generated = generateDatesFromRange(
                                  rangeStartDate,
                                  rangeEndDate,
                                  days,
                                  defaultBatchStartTime,
                                  defaultBatchEndTime,
                                  submitDateItems
                                );
                                setSubmitDateItems(generated);
                              }
                            }}
                            className="text-brand-blue hover:underline"
                          >
                            全選
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              const days = [1, 2, 3, 4, 5];
                              setSelectedDaysOfWeek(days);
                              if (rangeStartDate && rangeEndDate && rangeStartDate <= rangeEndDate) {
                                const generated = generateDatesFromRange(
                                  rangeStartDate,
                                  rangeEndDate,
                                  days,
                                  defaultBatchStartTime,
                                  defaultBatchEndTime,
                                  submitDateItems
                                );
                                setSubmitDateItems(generated);
                              }
                            }}
                            className="text-emerald-600 hover:underline"
                          >
                            僅週一至五
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              const days = [6, 0];
                              setSelectedDaysOfWeek(days);
                              if (rangeStartDate && rangeEndDate && rangeStartDate <= rangeEndDate) {
                                const generated = generateDatesFromRange(
                                  rangeStartDate,
                                  rangeEndDate,
                                  days,
                                  defaultBatchStartTime,
                                  defaultBatchEndTime,
                                  submitDateItems
                                );
                                setSubmitDateItems(generated);
                              }
                            }}
                            className="text-amber-600 hover:underline"
                          >
                            僅週末
                          </button>
                        </div>
                      </div>

                      <div className="grid grid-cols-7 gap-1">
                        {[
                          { num: 1, label: '一' },
                          { num: 2, label: '二' },
                          { num: 3, label: '三' },
                          { num: 4, label: '四' },
                          { num: 5, label: '五' },
                          { num: 6, label: '六' },
                          { num: 0, label: '日' }
                        ].map((d) => {
                          const isSelected = selectedDaysOfWeek.includes(d.num);
                          return (
                            <button
                              key={d.num}
                              type="button"
                              onClick={() => toggleDayOfWeek(d.num)}
                              className={`py-1.5 rounded-lg font-black text-xs border transition-all text-center ${
                                isSelected
                                  ? 'bg-brand-blue text-white border-blue-600 shadow-2xs'
                                  : 'bg-white dark:bg-dark-card border-gray-200 dark:border-dark-border text-gray-400'
                              }`}
                            >
                              週{d.label}
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    <button
                      type="button"
                      onClick={handleBatchAddDateRange}
                      className="w-full py-2 bg-brand-blue hover:bg-blue-600 text-white rounded-xl font-black text-xs transition-colors shadow-xs flex items-center justify-center gap-1.5"
                    >
                      <Plus className="w-4 h-4" />
                      <span>一鍵生成並加入此區間之日期</span>
                    </button>
                  </div>
                )}

                {/* MODE B: SINGLE / MANUAL PICKER */}
                {submitDateMode === 'single' && (
                  <div className="flex items-center gap-2 pt-1">
                    <input
                      type="date"
                      value={dateInputVal}
                      onChange={(e) => setDateInputVal(e.target.value)}
                      className="flex-1 p-2 bg-white dark:bg-dark-card border border-gray-200 dark:border-dark-border rounded-xl font-bold"
                    />
                    <button
                      type="button"
                      onClick={handleAddSubmitDate}
                      className="bg-brand-blue text-white px-3.5 py-2 rounded-xl font-bold hover:bg-blue-600 transition-colors shrink-0 flex items-center gap-1"
                    >
                      <Plus className="w-4 h-4" />
                      <span>新增此單日</span>
                    </button>
                  </div>
                )}
              </div>

              {/* Selected Dates and Times List (Customizable per date) */}
              <div className="space-y-2 bg-white dark:bg-dark-card p-3.5 rounded-2xl border border-gray-200 dark:border-dark-border">
                <div className="flex items-center justify-between border-b border-gray-150 dark:border-dark-border pb-2">
                  <div>
                    <span className="font-black text-gray-900 dark:text-white text-xs">
                      已選擇報更日期與時間清單 (共 {submitDateItems.length} 天)
                    </span>
                    <p className="text-[10px] text-gray-400 font-normal">
                      💡 您可以在下方為不同的日子單獨調整其上班與離崗時間：
                    </p>
                  </div>

                  {submitDateItems.length > 0 && (
                    <button
                      type="button"
                      onClick={() => setSubmitDateItems([])}
                      className="text-red-500 hover:underline text-[10px] font-bold"
                    >
                      清空列表
                    </button>
                  )}
                </div>

                <div className="space-y-2 max-h-56 overflow-y-auto pr-1">
                  {submitDateItems.map((item, idx) => {
                    const dateObj = new Date(item.date);
                    const dayNames = ['日', '一', '二', '三', '四', '五', '六'];
                    const dayName = !isNaN(dateObj.getTime()) ? dayNames[dateObj.getDay()] : '';

                    return (
                      <div
                        key={item.date}
                        className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-2 p-2.5 bg-gray-50 dark:bg-dark-bg border border-gray-200 dark:border-dark-border rounded-xl hover:border-blue-300 dark:hover:border-blue-800 transition-colors"
                      >
                        {/* Date badge */}
                        <div className="flex items-center gap-2 shrink-0">
                          <span className="bg-emerald-500 text-white text-[10px] font-black px-2 py-0.5 rounded-md">
                            #{idx + 1}
                          </span>
                          <span className="font-black text-xs text-gray-800 dark:text-gray-200 flex items-center gap-1">
                            <Calendar className="w-3.5 h-3.5 text-brand-blue" />
                            {item.date} {dayName && <span className="text-gray-500 font-bold text-[11px]">(週{dayName})</span>}
                          </span>
                        </div>

                        {/* Start & End Time Inputs */}
                        <div className="flex items-center gap-1.5 w-full sm:w-auto">
                          <div className="flex items-center gap-1 bg-white dark:bg-dark-card border border-gray-200 dark:border-dark-border px-2 py-1 rounded-lg text-xs">
                            <span className="text-[10px] text-gray-400 font-bold">到崗:</span>
                            <input
                              type="time"
                              value={item.startTime}
                              onChange={(e) => handleUpdateItemTime(item.date, 'startTime', e.target.value)}
                              className="font-mono font-bold bg-transparent text-gray-900 dark:text-white focus:outline-none"
                            />
                          </div>

                          <span className="text-gray-400 font-bold text-xs">-</span>

                          <div className="flex items-center gap-1 bg-white dark:bg-dark-card border border-gray-200 dark:border-dark-border px-2 py-1 rounded-lg text-xs">
                            <span className="text-[10px] text-gray-400 font-bold">離崗:</span>
                            <input
                              type="time"
                              value={item.endTime}
                              onChange={(e) => handleUpdateItemTime(item.date, 'endTime', e.target.value)}
                              className="font-mono font-bold bg-transparent text-gray-900 dark:text-white focus:outline-none"
                            />
                          </div>

                          <button
                            type="button"
                            onClick={() => handleRemoveSubmitDate(item.date)}
                            className="p-1 text-gray-400 hover:text-red-600 rounded-lg hover:bg-red-50 dark:hover:bg-red-950/40 transition-colors ml-1"
                            title="移除此日期"
                          >
                            <X className="w-4 h-4" />
                          </button>
                        </div>
                      </div>
                    );
                  })}

                  {submitDateItems.length === 0 && (
                    <div className="text-[11px] text-gray-400 p-4 text-center italic">
                      尚無選擇任何日期，請設定日期區間或單日新增。
                    </div>
                  )}
                </div>
              </div>

              {/* Notes */}
              <div className="space-y-1">
                <label className="font-bold text-gray-700 dark:text-gray-300">導師備註 (選填)：</label>
                <textarea
                  rows={2}
                  value={submitNote}
                  onChange={(e) => setSubmitNote(e.target.value)}
                  placeholder="例如：可跨分校支援，部分日子可早退或提早到崗..."
                  className="w-full p-2.5 bg-gray-50 dark:bg-dark-bg border border-gray-200 dark:border-dark-border rounded-xl font-medium focus:outline-none text-xs"
                />
              </div>

              <div className="text-[10px] text-amber-600 font-bold bg-amber-50 dark:bg-amber-950/30 p-2.5 rounded-xl border border-amber-200 dark:border-amber-800">
                ⚠️ 注意：此報更紀錄為中心排班用途，不納入到校或中心課程薪酬計算。
              </div>

            </div>

            {/* Footer */}
            <div className="flex items-center justify-end gap-2 border-t border-gray-100 dark:border-dark-border pt-3 shrink-0">
              <button
                type="button"
                onClick={() => setIsSubmitModalOpen(false)}
                className="px-4 py-2 rounded-xl border border-gray-200 dark:border-dark-border text-gray-500 text-xs font-bold"
              >
                取消
              </button>
              <button
                type="button"
                onClick={handleSubmitAvailability}
                className="px-5 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-600 text-white text-xs font-black shadow-md flex items-center gap-1"
              >
                <Send className="w-3.5 h-3.5" />
                <span>確認提交 {submitDateItems.length} 個日期的報更</span>
              </button>
            </div>

          </div>
        </div>
      )}

      {/* MODAL 2: ADMIN REVIEW & APPROVE (ADMIN / MASTER) */}
      {isReviewModalOpen && reviewShift && (
        <div className="fixed inset-0 bg-black/60 backdrop-blur-xs flex items-center justify-center p-4 z-50 animate-in fade-in">
          <div className="bg-white dark:bg-dark-card border border-gray-150 dark:border-dark-border rounded-2xl w-full max-w-lg p-6 space-y-5 shadow-2xl animate-in zoom-in-95 flex flex-col">
            
            <div className="flex items-center justify-between border-b border-gray-100 dark:border-dark-border pb-3 shrink-0">
              <div>
                <span className="text-[10px] text-brand-blue font-black uppercase tracking-widest block">
                  Admin Shift Approval
                </span>
                <h3 className="text-base font-black text-gray-900 dark:text-white">
                  審核導師報更與排班設定
                </h3>
              </div>
              <button onClick={() => setIsReviewModalOpen(false)} className="p-1 text-gray-400 hover:text-gray-600">
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="space-y-4 text-xs">
              
              {/* Summary Card */}
              <div className="bg-blue-50/70 dark:bg-brand-blue/10 p-3.5 rounded-xl border border-blue-200/60 dark:border-blue-800/40 space-y-1.5">
                <div className="font-black text-sm text-gray-900 dark:text-white flex items-center justify-between">
                  {(() => {
                    const { fullName, username } = getTutorInfo(reviewShift);
                    return (
                      <div className="flex flex-col">
                        <span>{fullName}</span>
                        {username && (
                          <span className="text-xs font-normal text-gray-500 dark:text-gray-400 font-mono">
                            ({username})
                          </span>
                        )}
                      </div>
                    );
                  })()}
                  <span className="text-brand-blue">{reviewShift.shiftDate}</span>
                </div>
                <div className="text-gray-600 dark:text-gray-300">
                  分校：<b>{branches.find(b => b.id === reviewShift.branchId)?.name || reviewShift.branchId}</b>
                </div>
                <div className="text-gray-600 dark:text-gray-300 font-mono">
                  導師報更有空時間：<b>{reviewShift.availableStartTime} - {reviewShift.availableEndTime}</b>
                </div>
                <div className="flex items-center gap-1.5 pt-1">
                  <span className="text-gray-500 font-bold">導師報更意向：</span>
                  {renderRequestedWorkTypesBadge(reviewShift.requestedWorkTypes)}
                </div>
                {reviewShift.tutorNote && (
                  <div className="text-[11px] text-gray-500 italic mt-1">
                    導師備註：「{reviewShift.tutorNote}」
                  </div>
                )}
              </div>

              {/* Action Switcher */}
              <div className="space-y-1">
                <label className="font-bold text-gray-700 dark:text-gray-300">審核決定：</label>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => setReviewAction('approved')}
                    className={`py-2 px-3 rounded-xl font-black text-xs border transition-all flex items-center justify-center gap-1.5 ${
                      reviewAction === 'approved'
                        ? 'bg-green-600 text-white border-green-600 shadow-xs'
                        : 'bg-gray-50 dark:bg-dark-bg border-gray-200 dark:border-dark-border text-gray-600'
                    }`}
                  >
                    <CheckCircle2 className="w-4 h-4" />
                    <span>批准排班 (Approve)</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => setReviewAction('declined')}
                    className={`py-2 px-3 rounded-xl font-black text-xs border transition-all flex items-center justify-center gap-1.5 ${
                      reviewAction === 'declined'
                        ? 'bg-red-600 text-white border-red-600 shadow-xs'
                        : 'bg-gray-50 dark:bg-dark-bg border-gray-200 dark:border-dark-border text-gray-600'
                    }`}
                  >
                    <XCircle className="w-4 h-4" />
                    <span>不採納 (Decline)</span>
                  </button>
                </div>
              </div>

              {/* If Approved: Master chooses final work type */}
              {reviewAction === 'approved' && (
                <div className="space-y-2 bg-amber-50/60 dark:bg-amber-950/20 p-3 rounded-xl border border-amber-200 dark:border-amber-800">
                  <label className="font-black text-amber-900 dark:text-amber-200 text-xs block">
                    決定導師最終工作類別 (Master Confirmation)：
                  </label>
                  <div className="grid grid-cols-3 gap-2 pt-0.5">
                    <button
                      type="button"
                      onClick={() => setReviewApprovedWorkType('teaching')}
                      className={`py-2 px-1 rounded-xl font-bold text-[11px] border transition-all text-center ${
                        reviewApprovedWorkType === 'teaching'
                          ? 'bg-blue-600 text-white border-blue-600 shadow-2xs'
                          : 'bg-white dark:bg-dark-card border-gray-200 dark:border-dark-border text-gray-600'
                      }`}
                    >
                      📚 回來上課
                    </button>

                    <button
                      type="button"
                      onClick={() => setReviewApprovedWorkType('misc')}
                      className={`py-2 px-1 rounded-xl font-bold text-[11px] border transition-all text-center ${
                        reviewApprovedWorkType === 'misc'
                          ? 'bg-purple-600 text-white border-purple-600 shadow-2xs'
                          : 'bg-white dark:bg-dark-card border-gray-200 dark:border-dark-border text-gray-600'
                      }`}
                    >
                      🧹 負責雜務
                    </button>

                    <button
                      type="button"
                      onClick={() => setReviewApprovedWorkType('both')}
                      className={`py-2 px-1 rounded-xl font-bold text-[11px] border transition-all text-center ${
                        reviewApprovedWorkType === 'both'
                          ? 'bg-emerald-600 text-white border-emerald-600 shadow-2xs'
                          : 'bg-white dark:bg-dark-card border-gray-200 dark:border-dark-border text-gray-600'
                      }`}
                    >
                      ⚡ 上課及雜務
                    </button>
                  </div>
                </div>
              )}

              {/* If Approved: Specify Working Hours */}
              {reviewAction === 'approved' && (
                <div className="space-y-2 bg-green-50/50 dark:bg-green-950/20 p-3.5 rounded-xl border border-green-200 dark:border-green-800">
                  <label className="font-black text-green-800 dark:text-green-300 flex items-center gap-1">
                    <Clock className="w-3.5 h-3.5" />
                    <span>指定正式批准上班時間：</span>
                  </label>

                  <div className="grid grid-cols-2 gap-3">
                    <div className="space-y-1">
                      <span className="text-[10px] text-gray-500 font-bold">上班開始時間：</span>
                      <input
                        type="time"
                        value={approvedStartTime}
                        onChange={(e) => setApprovedStartTime(e.target.value)}
                        className="w-full p-2 bg-white dark:bg-dark-card border border-gray-200 dark:border-dark-border rounded-lg font-bold"
                      />
                    </div>
                    <div className="space-y-1">
                      <span className="text-[10px] text-gray-500 font-bold">下班結束時間：</span>
                      <input
                        type="time"
                        value={approvedEndTime}
                        onChange={(e) => setApprovedEndTime(e.target.value)}
                        className="w-full p-2 bg-white dark:bg-dark-card border border-gray-200 dark:border-dark-border rounded-lg font-bold"
                      />
                    </div>
                  </div>
                </div>
              )}

              {/* Admin Note */}
              <div className="space-y-1">
                <label className="font-bold text-gray-700 dark:text-gray-300">管理員審核備註：</label>
                <input
                  type="text"
                  value={adminNote}
                  onChange={(e) => setAdminNote(e.target.value)}
                  placeholder="例如：主要負責 STEM 班與教具備料"
                  className="w-full p-2.5 bg-gray-50 dark:bg-dark-bg border border-gray-200 dark:border-dark-border rounded-xl font-medium"
                />
              </div>

            </div>

            {/* Footer */}
            <div className="flex items-center justify-end gap-2 border-t border-gray-100 dark:border-dark-border pt-3 shrink-0">
              <button
                type="button"
                onClick={() => setIsReviewModalOpen(false)}
                className="px-4 py-2 rounded-xl border border-gray-200 dark:border-dark-border text-gray-500 text-xs font-bold"
              >
                取消
              </button>
              <button
                type="button"
                onClick={handleSaveReview}
                className="px-5 py-2 rounded-xl bg-brand-blue hover:bg-blue-600 text-white text-xs font-black shadow-md flex items-center gap-1"
              >
                <Check className="w-3.5 h-3.5" />
                <span>儲存審核決定</span>
              </button>
            </div>

          </div>
        </div>
      )}

      {/* MODAL 3: DIRECT SCHEDULE BY ADMIN */}
      {isDirectModalOpen && (
        <div className="fixed inset-0 bg-black/60 backdrop-blur-xs flex items-center justify-center p-4 z-50 animate-in fade-in">
          <div className="bg-white dark:bg-dark-card border border-gray-150 dark:border-dark-border rounded-2xl w-full max-w-lg p-6 space-y-5 shadow-2xl animate-in zoom-in-95 flex flex-col">
            
            <div className="flex items-center justify-between border-b border-gray-100 dark:border-dark-border pb-3 shrink-0">
              <div>
                <span className="text-[10px] text-brand-blue font-black uppercase tracking-widest block">
                  Direct Tutor Shift Creator
                </span>
                <h3 className="text-base font-black text-gray-900 dark:text-white">
                  直接為導師指定排班
                </h3>
              </div>
              <button onClick={() => setIsDirectModalOpen(false)} className="p-1 text-gray-400 hover:text-gray-600">
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="space-y-4 text-xs">
              
              <div className="space-y-1">
                <label className="font-bold text-gray-700 dark:text-gray-300">選擇導師：</label>
                <select
                  value={directTutorId}
                  onChange={(e) => setDirectTutorId(e.target.value)}
                  className="w-full p-2.5 bg-gray-50 dark:bg-dark-bg border border-gray-200 dark:border-dark-border rounded-xl font-bold"
                >
                  {users.map(u => (
                    <option key={u.id} value={u.id}>
                      {u.fullName && u.fullName !== u.username ? `${u.fullName} (${u.username})` : (u.fullName || u.username)} ({u.role})
                    </option>
                  ))}
                </select>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1">
                  <label className="font-bold text-gray-700 dark:text-gray-300">上班日期：</label>
                  <input
                    type="date"
                    value={directDate}
                    onChange={(e) => setDirectDate(e.target.value)}
                    className="w-full p-2.5 bg-gray-50 dark:bg-dark-bg border border-gray-200 dark:border-dark-border rounded-xl font-bold"
                  />
                </div>

                <div className="space-y-1">
                  <label className="font-bold text-gray-700 dark:text-gray-300">排班分校：</label>
                  <select
                    value={directBranchId}
                    onChange={(e) => setDirectBranchId(e.target.value)}
                    className="w-full p-2.5 bg-gray-50 dark:bg-dark-bg border border-gray-200 dark:border-dark-border rounded-xl font-bold"
                  >
                    {branches.map(b => (
                      <option key={b.id} value={b.id}>{b.name}</option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1">
                  <label className="font-bold text-gray-700 dark:text-gray-300">上班開始時間：</label>
                  <input
                    type="time"
                    value={directStartTime}
                    onChange={(e) => setDirectStartTime(e.target.value)}
                    className="w-full p-2.5 bg-gray-50 dark:bg-dark-bg border border-gray-200 dark:border-dark-border rounded-xl font-bold"
                  />
                </div>
                <div className="space-y-1">
                  <label className="font-bold text-gray-700 dark:text-gray-300">下班結束時間：</label>
                  <input
                    type="time"
                    value={directEndTime}
                    onChange={(e) => setDirectEndTime(e.target.value)}
                    className="w-full p-2.5 bg-gray-50 dark:bg-dark-bg border border-gray-200 dark:border-dark-border rounded-xl font-bold"
                  />
                </div>
              </div>

              {/* Work Type Selection */}
              <div className="space-y-1.5">
                <label className="font-bold text-gray-700 dark:text-gray-300">指定工作類別：</label>
                <div className="grid grid-cols-3 gap-2">
                  <button
                    type="button"
                    onClick={() => setDirectWorkType('teaching')}
                    className={`py-2 px-1 rounded-xl font-bold text-xs border transition-all text-center ${
                      directWorkType === 'teaching'
                        ? 'bg-blue-600 text-white border-blue-600 shadow-2xs'
                        : 'bg-gray-50 dark:bg-dark-bg border-gray-200 dark:border-dark-border text-gray-600'
                    }`}
                  >
                    📚 回來上課
                  </button>

                  <button
                    type="button"
                    onClick={() => setDirectWorkType('misc')}
                    className={`py-2 px-1 rounded-xl font-bold text-xs border transition-all text-center ${
                      directWorkType === 'misc'
                        ? 'bg-purple-600 text-white border-purple-600 shadow-2xs'
                        : 'bg-gray-50 dark:bg-dark-bg border-gray-200 dark:border-dark-border text-gray-600'
                    }`}
                  >
                    🧹 負責雜務
                  </button>

                  <button
                    type="button"
                    onClick={() => setDirectWorkType('both')}
                    className={`py-2 px-1 rounded-xl font-bold text-xs border transition-all text-center ${
                      directWorkType === 'both'
                        ? 'bg-emerald-600 text-white border-emerald-600 shadow-2xs'
                        : 'bg-gray-50 dark:bg-dark-bg border-gray-200 dark:border-dark-border text-gray-600'
                    }`}
                  >
                    ⚡ 上課及雜務
                  </button>
                </div>
              </div>

              <div className="space-y-1">
                <label className="font-bold text-gray-700 dark:text-gray-300">排班指示/備註：</label>
                <input
                  type="text"
                  value={directNote}
                  onChange={(e) => setDirectNote(e.target.value)}
                  placeholder="例如：負責全日中心運作與協助學生考勤"
                  className="w-full p-2.5 bg-gray-50 dark:bg-dark-bg border border-gray-200 dark:border-dark-border rounded-xl font-medium"
                />
              </div>

            </div>

            {/* Footer */}
            <div className="flex items-center justify-end gap-2 border-t border-gray-100 dark:border-dark-border pt-3 shrink-0">
              <button
                type="button"
                onClick={() => setIsDirectModalOpen(false)}
                className="px-4 py-2 rounded-xl border border-gray-200 dark:border-dark-border text-gray-500 text-xs font-bold"
              >
                取消
              </button>
              <button
                type="button"
                onClick={handleDirectSchedule}
                className="px-5 py-2 rounded-xl bg-brand-blue hover:bg-blue-600 text-white text-xs font-black shadow-md flex items-center gap-1"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>直接建立已批准排班</span>
              </button>
            </div>

          </div>
        </div>
      )}

    </div>
  );
}
