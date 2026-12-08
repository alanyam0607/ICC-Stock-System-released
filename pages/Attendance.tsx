
import React, { useState, useEffect, useRef, useMemo } from 'react';
import * as XLSX from 'xlsx';
import { 
  Camera, 
  UserCheck, 
  History, 
  QrCode, 
  Plus,
  AlertCircle, 
  HelpCircle,
  CheckCircle2, 
  Clock, 
  GraduationCap, 
  Briefcase, 
  Wrench, 
  Settings,
  ArrowRight,
  RefreshCw,
  MapPin,
  X,
  XCircle,
  LogOut,
  Globe,
  Sparkles,
  Zap,
  ShieldCheck,
  CalendarDays,
  ChevronLeft,
  ChevronRight,
  FileSpreadsheet,
  Users,
  Timer,
  AlertTriangle,
  Monitor,
  User as UserIcon,
  LayoutList,
  Download,
  Coffee,
  Edit3,
  VideoOff,
  Trash2,
  Edit2,
  PenTool,
  CalendarClock,
  UtensilsCrossed,
  Ban,
  Hourglass,
  Wifi,
  UserMinus
} from 'lucide-react';
import { Html5QrcodeScanner } from 'html5-qrcode';
import { QRCodeSVG } from 'qrcode.react';
import {
  attendanceBranchExportTag,
  countLinkedBranchSessions,
  defaultAttendanceHistoryBranchTab,
  filterSessionsByHistoryBranchTab,
  isLinkedAttendanceBranch,
  normalizeAttendanceBranchId,
  resolveManualAttendanceBranchId,
  type AttendanceHistoryBranchTab,
} from '../lib/attendanceReconciliation';
import { User, UserRole, Branch } from '../types';
import { APP_LOGO } from '../constants';
import { supabase, handleSupabaseError, executeWithServerResubmit } from '../supabase';

interface AttendanceLog {
  id: string;
  user_id: string;
  username: string;
  branch_id: string;
  type: 'IN' | 'OUT';
  purpose: string;
  timestamp: string;
  original_timestamp?: string;
  lunch_minutes?: number;
  verified_by?: string;
  verified_at?: string;
  created_at?: string;
}

interface WorkSession {
  user_id: string;
  username: string;
  in: AttendanceLog;
  out?: AttendanceLog;
  durationMinutes?: number;
  isComplete: boolean;
  lunchMinutes: number;
}

interface AttendanceProps {
  user: User;
  branch: Branch;
  notify: (msg: string, type?: 'success' | 'error' | 'info') => void;
  showModal: (config: any) => void;
  branches: Branch[];
  users: User[];
  logs: AttendanceLog[];
  setLogs: React.Dispatch<React.SetStateAction<AttendanceLog[]>>;
}

const Attendance: React.FC<AttendanceProps> = ({ user, branch, notify, showModal, branches, users, logs, setLogs }) => {
  const isTerminal = user.role === UserRole.TERMINAL;
  const isTutor = user.role === UserRole.TUTOR;
  const isMaster = user.role === UserRole.MASTER;
  const isAdmin = user.role === UserRole.ADMIN;
  const isManagement = isMaster || isAdmin;
  const canSeeSummary = isManagement || isTerminal;
  const isLinkedBranch = isLinkedAttendanceBranch(branch.id);

  const [activeTab, setActiveTab] = useState<'scanner' | 'qr' | 'history'>(
    (isTerminal || isManagement) ? 'scanner' : 'qr'
  );
  
  const [viewMode, setViewMode] = useState<'daily' | 'monthly'>(isTerminal ? 'daily' : 'monthly');
  const [historyBranchTab, setHistoryBranchTab] = useState<AttendanceHistoryBranchTab>(() =>
    defaultAttendanceHistoryBranchTab(branch.id, !canSeeSummary)
  );
  const [selectedTutorId, setSelectedTutorId] = useState<string | 'all'>('all');

  const mainBranchLabel = useMemo(
    () => branches.find(b => b.id === 'main')?.name || '總校',
    [branches]
  );
  const fortressHillBranchLabel = useMemo(
    () => branches.find(b => b.id === 'fortress-hill')?.name || '炮台山分校',
    [branches]
  );

  useEffect(() => {
    setHistoryBranchTab(defaultAttendanceHistoryBranchTab(branch.id, !canSeeSummary));
    setSelectedTutorId('all');
  }, [branch.id, canSeeSummary]);
  
  const [selectedDate, setSelectedDate] = useState(new Date().toISOString().split('T')[0]);
  const [selectedMonth, setSelectedMonth] = useState(new Date().toISOString().slice(0, 7));

  const [scannedUser, setScannedUser] = useState<{ userId: string, username: string, currentStatus: 'IN' | 'OUT', lastInTime?: string, lastPurpose?: string } | null>(null);
  
  const [lunchMode, setLunchMode] = useState<'none' | '1h' | '2h' | 'custom'>('none');
  const [customLunchMins, setCustomLunchMins] = useState<number>(0);

  const lunchDeduction = useMemo(() => {
    if (lunchMode === 'none') return 0;
    if (lunchMode === '1h') return 60;
    if (lunchMode === '2h') return 120;
    return customLunchMins;
  }, [lunchMode, customLunchMins]);

  const [isProcessing, setIsProcessing] = useState(false);
  const [isLoadingMore, setIsLoadingMore] = useState(false);
  const [isScannerActive, setIsScannerActive] = useState(false);
  const [isSplitMode, setIsSplitMode] = useState(false);
  const [splitTime, setSplitTime] = useState('');
  const [secondPurpose, setSecondPurpose] = useState('Admin');
  const scannerRef = useRef<Html5QrcodeScanner | null>(null);
  const isProcessingRef = useRef(false);
  const [currentTime, setCurrentTime] = useState(new Date());
  const [showTutorial, setShowTutorial] = useState(false);

  // Fetch logs for the selected month to ensure complete data
  const fetchLogsByMonth = async (monthStr: string) => {
    if (isLoadingMore) return;
    setIsLoadingMore(true);
    try {
      const startOfMonth = `${monthStr}-01T00:00:00Z`;
      const nextMonth = new Date(monthStr);
      nextMonth.setMonth(nextMonth.getMonth() + 1);
      const endOfMonth = nextMonth.toISOString();

      let query = supabase
        .from('attendance_logs')
        .select('*')
        .gte('timestamp', startOfMonth)
        .lt('timestamp', endOfMonth);

      // Apply Same filtering logic as in local filteredLogs
      const linkedBranches = ['main', 'fortress-hill'];
      const isLinkedBranch = linkedBranches.includes(branch.id);

      if (!isMaster && !isAdmin && !isTerminal) {
        query = query.eq('user_id', user.id);
      } else if (isLinkedBranch) {
        query = query.in('branch_id', linkedBranches);
      } else {
        query = query.eq('branch_id', branch.id);
      }

      const { data, error } = await query.order('timestamp', { ascending: false });

      if (error) {
        handleSupabaseError(error, notify);
      } else if (data) {
        setLogs(prev => {
          // Merge and remove duplicates
          const existingIds = new Set(prev.map(l => l.id));
          const newLogs = data.filter(l => !existingIds.has(l.id));
          return [...prev, ...newLogs];
        });
      }
    } catch (err) {
      console.error('Error fetching logs:', err);
    } finally {
      setIsLoadingMore(false);
    }
  };

  useEffect(() => {
    const refreshLogs = () => {
      if (activeTab === 'history') {
        if (viewMode === 'monthly') {
          fetchLogsByMonth(selectedMonth);
        } else {
          const monthOfSelectedDate = selectedDate.slice(0, 7);
          fetchLogsByMonth(monthOfSelectedDate);
        }
      }
    };

    refreshLogs();

    // 實時自動同步：當其他裝置或行動端打卡時，即時無感重整歷史打卡記錄
    const handleUpdate = () => {
      refreshLogs();
    };

    window.addEventListener('attendance-logs-updated', handleUpdate);
    window.addEventListener('users-updated', handleUpdate);

    return () => {
      window.removeEventListener('attendance-logs-updated', handleUpdate);
      window.removeEventListener('users-updated', handleUpdate);
    };
  }, [selectedMonth, selectedDate, viewMode, activeTab]);

  useEffect(() => {
    const timer = setInterval(() => setCurrentTime(new Date()), 1000);
    return () => clearInterval(timer);
  }, []);

  const allTutors = useMemo(() => {
    return users.filter(u => {
      if (u.role !== UserRole.TUTOR && u.role !== UserRole.TRAINEE) return false;
      if (isMaster && branch.id === 'all') return true;
      
      // Special logic for Main and Fortress Hill - they are linked/shared
      const linkedBranches = ['main', 'fortress-hill'];
      if (linkedBranches.includes(branch.id)) {
        return linkedBranches.includes(u.branchId) || !u.branchId;
      }
      
      return u.branchId === branch.id;
    });
  }, [users, isMaster, branch.id]);

  const filteredLogs = useMemo(() => {
    const linkedBranches = ['main', 'fortress-hill'];
    const isLinkedBranch = linkedBranches.includes(branch.id);

    return logs.filter(log => {
      let branchMatch = false;
      if (isMaster || isAdmin || isTerminal) {
        if (isLinkedBranch) {
          branchMatch = linkedBranches.includes(log.branch_id) || !log.branch_id;
        } else {
          branchMatch = log.branch_id === branch.id;
        }
      } else {
        branchMatch = log.user_id === user.id;
      }

      if (!branchMatch) return false;

      const logDate = log.timestamp.split('T')[0];
      if (viewMode === 'daily') {
        return logDate === selectedDate;
      } else {
        return logDate.startsWith(selectedMonth);
      }
    }).sort((a, b) => {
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
  }, [logs, selectedDate, selectedMonth, viewMode, branch.id, user.id, isMaster, isAdmin, isTerminal]);

  const startScanner = () => {
    setIsScannerActive(true);
    const timer = setTimeout(() => {
      try {
        if (!document.getElementById("reader")) return;
        scannerRef.current = new Html5QrcodeScanner("reader", { 
          fps: 20, 
          qrbox: { width: 280, height: 280 }, 
          aspectRatio: 1.0,
          showTorchButtonIfSupported: true
        }, false);
        scannerRef.current.render(onScanSuccess, onScanFailure);
      } catch (e) { 
        console.error("Scanner init error:", e);
        setIsScannerActive(false);
        notify("相機啟動失敗，請確保已授權權限", "error");
      }
    }, 300);
  };

  const stopScanner = async () => {
    if (scannerRef.current) {
      try {
        await scannerRef.current.clear();
        scannerRef.current = null;
      } catch (e) {
        console.error("Scanner cleanup error:", e);
      }
    }
    setIsScannerActive(false);
  };

  useEffect(() => {
    if (activeTab !== 'scanner' && isScannerActive) {
      stopScanner();
    }
  }, [activeTab]);

  const onScanFailure = (error: string) => {};

  const onScanSuccess = async (decodedText: string) => {
    if (isProcessing || isProcessingRef.current || scannedUser) return;
    isProcessingRef.current = true;
    setIsProcessing(true);
    try {
      const data = JSON.parse(decodedText);
      if (!Number.isFinite(data.timestamp) || Math.abs(Date.now() - data.timestamp) > 60000) {
        notify("簽到碼已過時，請導師刷新 QR Code", "error");
        isProcessingRef.current = false;
        setIsProcessing(false);
        return;
      }
      
      const staff = users.find(person => person.id === data.userId && person.username === data.username);
      const linkedAttendanceBranches = ['main', 'fortress-hill'];
      const branchAllowed = Boolean(staff && (
        staff.branchId === user.branchId
        || (linkedAttendanceBranches.includes(user.branchId) && linkedAttendanceBranches.includes(staff.branchId))
      ));
      if (!staff || ![UserRole.MASTER, UserRole.ADMIN, UserRole.TUTOR, UserRole.TRAINEE].includes(staff.role)
        || (!isMaster && !branchAllowed)) {
        notify("找不到所屬分校的有效打卡帳戶，請重新整理或聯絡管理員。", "error");
        return;
      }
      // 1. Fetch latest logs from database
      const { data: dbLogs, error: dbLogsError } = await supabase
        .from('attendance_logs')
        .select('id, type, timestamp, purpose, original_timestamp')
        .eq('user_id', data.userId)
        .order('timestamp', { ascending: false })
        .limit(10);
      
      if (dbLogsError || !Array.isArray(dbLogs)) {
        notify("暫時未能讀取最新打卡狀態，請重新掃描。", "error");
        return;
      }
      // Only a fresh, authorized result can determine the next punch.
      const allFetchedLogs = dbLogs;
      let lastLog = null;
      if (allFetchedLogs.length > 0) {
        const sortedLastLogs = [...allFetchedLogs].sort((a, b) => {
          const timeA = new Date(a.timestamp).getTime();
          const timeB = new Date(b.timestamp).getTime();
          if (timeA !== timeB) return timeB - timeA; // Descending (latest first)
          
          const origA = new Date(a.original_timestamp || a.timestamp).getTime();
          const origB = new Date(b.original_timestamp || b.timestamp).getTime();
          if (origA !== origB) return origB - origA; // Descending (latest first)

          if (a.type !== b.type) {
            // For descending order, the chronological-later action 'IN' should come before 'OUT' if they are at the exact same time
            return a.type === 'IN' ? -1 : 1;
          }
          
          const orderA = a.id || '';
          const orderB = b.id || '';
          return orderB.localeCompare(orderA); // Descending (latest first)
        });
        lastLog = sortedLastLogs[0];
      }
      
      let status: 'IN' | 'OUT' = 'OUT';
      let lastInTime: string | undefined = undefined;
      let lastPurpose: string | undefined = undefined;

      if (lastLog && lastLog.type === 'IN') {
        const lastLogTime = new Date(lastLog.timestamp).getTime();
        const elapsedHours = (Date.now() - lastLogTime) / (1000 * 60 * 60);
        
        const lastLogLocalDate = new Date(lastLog.timestamp).toLocaleDateString('zh-HK');
        const currentLocalDate = new Date().toLocaleDateString('zh-HK');
        
        // Only treat as currently logged in if on the same day OR within 24 hours
        if (lastLogLocalDate === currentLocalDate || elapsedHours < 24) {
          status = 'IN';
          lastInTime = lastLog.timestamp;
          lastPurpose = lastLog.purpose;
        }
      }
      
      setScannedUser({ 
        userId: data.userId, 
        username: data.username, 
        currentStatus: status, 
        lastInTime,
        lastPurpose
      });
      setLunchMode('none');
      setCustomLunchMins(0);
      stopScanner();
    } catch (e) { 
      notify("無效的簽到碼", "error"); 
    } finally {
      isProcessingRef.current = false;
      setIsProcessing(false);
    }
  };

  const handleAttendance = async (purpose: string) => {
    if (!scannedUser) return;
    if (isProcessing || isProcessingRef.current) return;
    isProcessingRef.current = true;
    setIsProcessing(true);
    try {
      const nextType = scannedUser.currentStatus === 'IN' ? 'OUT' : 'IN';
      const now = new Date();
      
      if (nextType === 'OUT' && isSplitMode && splitTime) {
        // Split logic: 
        // 1. OUT at splitTime (original purpose)
        // 2. IN at splitTime (new purpose)
        // 3. OUT at now (new purpose + lunch)
        
        const [hours, minutes] = splitTime.split(':').map(Number);
        const splitDate = new Date(scannedUser.lastInTime || now);
        splitDate.setHours(hours, minutes, 0, 0);

        // Validation: split time must be between lastInTime and now
        const inTime = new Date(scannedUser.lastInTime || now);
        if (splitDate <= inTime || splitDate >= now) {
          notify("拆分時間必須在簽到時間與現在之間", "error");
          isProcessingRef.current = false;
          setIsProcessing(false);
          return;
        }

        const logsToInsert = [
          {
            user_id: scannedUser.userId,
            username: scannedUser.username,
            branch_id: branch.id,
            type: 'OUT',
            purpose: `簽退 (${scannedUser.lastPurpose || '未知'}) [拆分前段]`,
            timestamp: splitDate.toISOString(),
            original_timestamp: splitDate.toISOString(),
            lunch_minutes: 0
          },
          {
            user_id: scannedUser.userId,
            username: scannedUser.username,
            branch_id: branch.id,
            type: 'IN',
            purpose: secondPurpose,
            timestamp: splitDate.toISOString(),
            original_timestamp: splitDate.toISOString()
          },
          {
            user_id: scannedUser.userId,
            username: scannedUser.username,
            branch_id: branch.id,
            type: 'OUT',
            purpose: `簽退 (${secondPurpose}) [拆分後段]`,
            timestamp: now.toISOString(),
            original_timestamp: now.toISOString(),
            lunch_minutes: lunchDeduction
          }
        ];

        const res = await executeWithServerResubmit({
          title: `${scannedUser.username} 拆分簽退打卡`,
          table: 'attendance_logs',
          type: 'insert',
          payload: logsToInsert
        });

        if (res.success) {
          setLogs(prev => [...res.data, ...prev]);
            notify(`${scannedUser.username} 拆分簽退成功`, "success");
          resetUI();
        } else {
          handleSupabaseError(res.error, notify);
        }
      } else {
        // Standard logic
        const newLog: any = { 
          user_id: scannedUser.userId, 
          username: scannedUser.username, 
          branch_id: branch.id, 
          type: nextType, 
          purpose, 
          timestamp: now.toISOString(),
          original_timestamp: now.toISOString()
        };
        
        if (nextType === 'OUT') {
          newLog.lunch_minutes = lunchDeduction;
          newLog.purpose = `簽退 (${scannedUser.lastPurpose || '未知'})`;
        }
        
        const res = await executeWithServerResubmit({
          title: `${scannedUser.username} ${nextType === 'IN' ? '簽到' : '簽退'}打卡`,
          table: 'attendance_logs',
          type: 'insert',
          payload: newLog
        });

        if (res.success) {
          setLogs(prev => [...res.data, ...prev]);
            notify(`${scannedUser.username} ${nextType === 'IN' ? '簽到' : '簽退'}成功`, "success");
          resetUI();
        } else {
          handleSupabaseError(res.error, notify);
        }
      }
    } catch (err) { 
      notify("操作失敗", "error"); 
    } finally { 
      isProcessingRef.current = false;
      setIsProcessing(false); 
    }
  };

  const handleVerifySession = async (session: WorkSession, isVerified: boolean) => {
    if (!isManagement) return;
    
    if (!isVerified) {
      const idsToUpdate = [session.in.id];
      if (session.out) idsToUpdate.push(session.out.id);
      const updateData = {
        verified_by: null,
        verified_at: null
      };
      const { error } = await supabase
        .from('attendance_logs')
        .update(updateData)
        .in('id', idsToUpdate);

      if (!handleSupabaseError(error, notify)) {
        setLogs(prev => prev.map(log => 
          idsToUpdate.includes(log.id) ? { ...log, ...updateData } : log
        ));
        notify("已取消確認", "success");
      }
      return;
    }

    const verifiedBy = user.username;
    const verifiedAt = new Date().toISOString();

    const roundCheckInTime = (dateStr: string) => {
      const d = new Date(dateStr);
      const minutes = d.getMinutes();
      const hours = d.getHours();
      let newMinutes = 0;
      let addHour = 0;
      if (minutes >= 46 || minutes <= 5) {
        newMinutes = 0;
        if (minutes >= 46) addHour = 1;
      } else if (minutes >= 6 && minutes <= 20) {
        newMinutes = 15;
      } else if (minutes >= 21 && minutes <= 35) {
        newMinutes = 30;
      } else if (minutes >= 36 && minutes <= 50) {
        newMinutes = 45;
      }
      const newDate = new Date(d);
      newDate.setHours(hours + addHour);
      newDate.setMinutes(newMinutes);
      newDate.setSeconds(0);
      newDate.setMilliseconds(0);
      return newDate.toISOString();
    };

    const roundCheckOutTime = (dateStr: string) => {
      const d = new Date(dateStr);
      const minutes = d.getMinutes();
      const newMinutes = Math.floor(minutes / 15) * 15;
      const newDate = new Date(d);
      newDate.setMinutes(newMinutes);
      newDate.setSeconds(0);
      newDate.setMilliseconds(0);
      return newDate.toISOString();
    };

    const updates: any[] = [];
    
    const inOriginal = session.in.original_timestamp || session.in.timestamp;
    const inRounded = roundCheckInTime(inOriginal);
    updates.push({
      id: session.in.id,
      verified_by: verifiedBy,
      verified_at: verifiedAt,
      original_timestamp: inOriginal,
      timestamp: inRounded
    });

    if (session.out) {
      const outOriginal = session.out.original_timestamp || session.out.timestamp;
      const outRounded = roundCheckOutTime(outOriginal);
      updates.push({
        id: session.out.id,
        verified_by: verifiedBy,
        verified_at: verifiedAt,
        original_timestamp: outOriginal,
        timestamp: outRounded
      });
    }

    setIsProcessing(true);
    try {
      const promises = updates.map(u => 
        supabase.from('attendance_logs').update({
          verified_by: u.verified_by,
          verified_at: u.verified_at,
          original_timestamp: u.original_timestamp,
          timestamp: u.timestamp
        }).eq('id', u.id)
      );
      
      const results = await Promise.all(promises);
      const hasError = results.some(r => r.error);
      
      if (hasError) {
        const firstError = results.find(r => r.error)?.error;
        handleSupabaseError(firstError, notify);
      } else {
        setLogs(prev => prev.map(log => {
          const update = updates.find(u => u.id === log.id);
          return update ? { ...log, ...update } : log;
        }));
        notify("紀錄已確認並自動結算時間", "success");
      }
    } finally {
      setIsProcessing(false);
    }
  };

  const handleManualInsertRecord = () => {
    if (!isManagement) return;

    const targetBranchId = resolveManualAttendanceBranchId(branch.id, historyBranchTab);
    const targetBranchName = branches.find(b => b.id === targetBranchId)?.name || branch.name;
    const tzOffset = currentTime.getTimezoneOffset() * 60000;
    const nowLocal = new Date(currentTime.getTime() - tzOffset).toISOString().slice(0, 16);
    
    // Default start time: 3 hours ago
    const startLocal = new Date(currentTime.getTime() - tzOffset - 3 * 3600000).toISOString().slice(0, 16);

    showModal({
      title: `手動加插考勤時段（${targetBranchName}）`,
      message: `請選擇導師及設定簽到/簽退時間。系統將自動於「${targetBranchName}」建立一對完整的考勤紀錄。`,
      fields: [
        { 
          id: 'userId', 
          label: '選擇導師', 
          type: 'select', 
          options: allTutors.map(t => ({ value: t.id, label: t.fullName && t.fullName !== t.username ? `${t.fullName} (${t.username})` : (t.fullName || t.username) })),
          placeholder: '請選擇導師...'
        },
        { 
          id: 'purpose', 
          label: '工作目的', 
          type: 'select', 
          options: purposes.map(p => ({ value: p.name, label: p.name })),
          defaultValue: '上課'
        },
        { id: 'inTime', label: '結算簽到時間 (IN)', type: 'datetime-local', defaultValue: startLocal },
        { id: 'outTime', label: '結算簽退時間 (OUT)', type: 'datetime-local', defaultValue: nowLocal },
        { id: 'lunch_minutes', label: '午餐/休息扣除 (分鐘)', type: 'number', defaultValue: '0', placeholder: '60' }
      ],
      confirmLabel: "建立時段紀錄",
      onConfirm: async (vals: any) => {
        const { userId, purpose, inTime, outTime, lunch_minutes } = vals;
        if (!userId) { notify("請選擇導師", "error"); return false; }
        
        const inTimestamp = new Date(inTime);
        const outTimestamp = new Date(outTime);
        const tutor = allTutors.find(t => t.id === userId);

        if (outTimestamp <= inTimestamp) {
          notify("簽退時間必須晚於簽到時間", "error");
          return false;
        }

        const lunchMins = parseInt(lunch_minutes) || 0;
        const inLog = {
          user_id: userId,
          username: tutor?.username || '未知',
          branch_id: targetBranchId,
          type: 'IN',
          purpose: purpose,
          timestamp: inTimestamp.toISOString(),
          original_timestamp: inTimestamp.toISOString()
        };

        const outLog = {
          user_id: userId,
          username: tutor?.username || '未知',
          branch_id: targetBranchId,
          type: 'OUT',
          purpose: `簽退 (${purpose})`,
          timestamp: outTimestamp.toISOString(),
          original_timestamp: outTimestamp.toISOString(),
          lunch_minutes: lunchMins
        };

        setIsProcessing(true);
        try {
          const { data, error } = await supabase.from('attendance_logs').insert([inLog, outLog]).select();
          if (!handleSupabaseError(error, notify)) {
            if (data) setLogs(prev => [...data, ...prev]);
            notify(`已成功為 ${tutor?.username} 加插考勤時段`, "success");
            return true;
          }
        } catch (err) {
          notify("操作失敗", "error");
        } finally {
          setIsProcessing(false);
        }
        return false;
      }
    });
  };

  const handleManualSignOut = (session: WorkSession) => {
    if (!isManagement) return;

    const tzOffset = currentTime.getTimezoneOffset() * 60000;
    const defaultTime = new Date(currentTime.getTime() - tzOffset).toISOString().slice(0, 16);

    showModal({
      title: `手動幫簽退 - ${session.username}`,
      message: `此學員於 ${new Date(session.in.timestamp).toLocaleTimeString('zh-HK')} 結算簽到 (${session.in.purpose})。請補錄正確結算簽退時間：`,
      fields: [
        { id: 'timestamp', label: '結算簽退時間', type: 'datetime-local', defaultValue: defaultTime },
        { id: 'lunch_minutes', label: '午餐/休息扣除 (分鐘)', type: 'number', defaultValue: '0', placeholder: '60' }
      ],
      confirmLabel: "執行補簽退",
      onConfirm: async (vals: any) => {
        const outTime = new Date(vals.timestamp);
        const inTime = new Date(session.in.timestamp);

        if (outTime <= inTime) {
          notify("簽退時間必須晚於簽到時間", "error");
          return false;
        }

        const newLog = {
          user_id: session.user_id,
          username: session.username,
          branch_id: session.in.branch_id,
          type: 'OUT',
          purpose: `管理員補簽退 (${session.in.purpose})`,
          timestamp: outTime.toISOString(),
          original_timestamp: outTime.toISOString(),
          lunch_minutes: parseInt(vals.lunch_minutes) || 0
        };

        const { data, error } = await supabase.from('attendance_logs').insert([newLog]).select();
        
        if (!handleSupabaseError(error, notify)) {
          if (data && data[0]) setLogs(prev => [data[0], ...prev]);
          notify(`已成功幫 ${session.username} 完成補簽退`, "success");
          return true;
        }
        return false;
      }
    });
  };

  const handleDeleteLog = (log: AttendanceLog, companionLog?: AttendanceLog) => {
    if (!isManagement) return;
    const idsToDelete = [log.id];
    if (companionLog) idsToDelete.push(companionLog.id);

    showModal({
      title: companionLog ? `確認刪除完整時段` : `確認刪除紀錄`,
      message: `確定要刪除「${log.username}」的這筆資料嗎？`,
      confirmLabel: "確認刪除",
      onConfirm: async () => {
        const { error } = await supabase
          .from('attendance_logs')
          .delete()
          .in('id', idsToDelete);
          
        if (!handleSupabaseError(error, notify)) {
          setLogs(prev => prev.filter(l => !idsToDelete.includes(l.id)));
          notify(`紀錄已刪除`, "success");
          return true;
        }
        return false;
      }
    });
  };

  const handleEditLog = (log: AttendanceLog) => {
    if (!isManagement) return;
    
    const localTime = new Date(log.timestamp);
    const tzOffset = localTime.getTimezoneOffset() * 60000; 
    const formattedDate = new Date(localTime.getTime() - tzOffset).toISOString().slice(0, 16);

    const originalLocalTime = log.original_timestamp ? new Date(log.original_timestamp) : localTime;
    const formattedOriginalDate = new Date(originalLocalTime.getTime() - tzOffset).toISOString().slice(0, 16);

    showModal({
      title: isMaster ? "修改考勤紀錄 (MASTER)" : "修改考勤紀錄 (ADMIN)",
      message: `正在編輯「${log.username}」的考勤細節。`,
      fields: [
        { id: 'original_timestamp', label: '實際打卡時間', type: 'datetime-local', defaultValue: formattedOriginalDate },
        { id: 'timestamp', label: '結算簽到/簽退時間', type: 'datetime-local', defaultValue: formattedDate },
        { id: 'purpose', label: '備註內容', type: 'text', defaultValue: log.purpose },
        { id: 'lunch_minutes', label: '午餐扣除 (分鐘)', type: 'number', defaultValue: log.lunch_minutes?.toString() || '0' }
      ],
      confirmLabel: "保存修訂",
      onConfirm: async (vals: any) => {
        const newTimestamp = new Date(vals.timestamp).toISOString();
        const newOriginalTimestamp = new Date(vals.original_timestamp).toISOString();
        
        const updatedData: any = {
          timestamp: newTimestamp,
          original_timestamp: newOriginalTimestamp,
          purpose: vals.purpose || log.purpose,
          lunch_minutes: parseInt(vals.lunch_minutes) || 0
        };

        const { error } = await supabase
          .from('attendance_logs')
          .update(updatedData)
          .eq('id', log.id);

        if (!handleSupabaseError(error, notify)) {
          setLogs(prev => prev.map(l => l.id === log.id ? { ...l, ...updatedData } : l));
          notify("考勤數據已更新", "success");
          return true;
        }
        return false;
      }
    });
  };

  const resetUI = () => {
    setScannedUser(null);
    setLunchMode('none');
    setCustomLunchMins(0);
    setIsScannerActive(false);
    setIsSplitMode(false);
    setSplitTime('');
    setSecondPurpose('Admin');
    isProcessingRef.current = false;
  };

  const pairedSessions = useMemo(() => {
    const sessions: WorkSession[] = [];
    const userMap: Record<string, AttendanceLog[]> = {};

    filteredLogs.forEach(log => {
      if (!userMap[log.user_id]) userMap[log.user_id] = [];
      userMap[log.user_id].push(log);
    });

    Object.values(userMap).forEach(userLogs => {
      const sorted = [...userLogs].sort((a, b) => {
        const timeA = new Date(a.timestamp).getTime();
        const timeB = new Date(b.timestamp).getTime();
        if (timeA !== timeB) return timeA - timeB;

        const origA = new Date(a.original_timestamp || a.timestamp).getTime();
        const origB = new Date(b.original_timestamp || b.timestamp).getTime();
        if (origA !== origB) return origA - origB;

        if (a.type !== b.type) return a.type === 'OUT' ? -1 : 1;

        const idA = a.id || '';
        const idB = b.id || '';
        return idA.localeCompare(idB);
      });
      
      for (let i = 0; i < sorted.length; i++) {
        const log = sorted[i];
        if (log.type === 'IN') {
          const nextLog = sorted[i + 1];
          if (nextLog && nextLog.type === 'OUT') {
            const start = new Date(log.timestamp);
            const end = new Date(nextLog.timestamp);
            const lunch = nextLog.lunch_minutes || 0;
            const dur = Math.max(0, Math.floor((end.getTime() - start.getTime()) / 60000) - lunch);
            
            sessions.push({
              user_id: log.user_id,
              username: log.username,
              in: log,
              out: nextLog,
              isComplete: true,
              durationMinutes: dur,
              lunchMinutes: lunch
            });
            i++;
          } else {
            sessions.push({
              user_id: log.user_id,
              username: log.username,
              in: log,
              isComplete: false,
              lunchMinutes: 0
            });
          }
        } else {
          sessions.push({
            user_id: log.user_id,
            username: log.username,
            out: log,
            in: log, 
            isComplete: false,
            lunchMinutes: log.lunch_minutes || 0
          });
        }
      }
    });

    return sessions.sort((a, b) => new Date(b.in.timestamp).getTime() - new Date(a.in.timestamp).getTime());
  }, [filteredLogs]);

  const linkedBranchCounts = useMemo(
    () => countLinkedBranchSessions(pairedSessions),
    [pairedSessions]
  );

  const allSessions = useMemo(
    () => filterSessionsByHistoryBranchTab(pairedSessions, branch.id, historyBranchTab),
    [pairedSessions, branch.id, historyBranchTab]
  );

  const tutorList = useMemo(() => {
    const map: Record<string, any> = {};
    allSessions.forEach(s => {
      if (!map[s.user_id]) {
        const u = users.find(user => user.id === s.user_id);
        const tRate = u?.teachingRate !== undefined ? Number(u.teachingRate) : (u?.teaching_rate !== undefined ? Number(u.teaching_rate) : 0);
        const aRate = u?.adminRate !== undefined ? Number(u.adminRate) : (u?.admin_rate !== undefined ? Number(u.admin_rate) : 0);
        map[s.user_id] = { 
          id: s.user_id, 
          username: s.username, 
          tutorId: u?.tutorId,
          fullName: u?.fullName,
          teachingRate: tRate,
          adminRate: aRate,
          sundryRate: 70,
          totalMinutes: 0, 
          teachingMinutes: 0,
          adminMinutes: 0,
          sundryMinutes: 0,
          teachingPay: 0,
          adminPay: 0,
          sundryPay: 0,
          totalPay: 0,
          sessionCount: 0, 
          incompleteCount: 0,
          verifiedCount: 0
        };
      }
      const tutor = map[s.user_id];
      tutor.sessionCount++;
      if (s.in.verified_by) {
        tutor.verifiedCount++;
      }
      if (s.isComplete) {
        const dur = s.durationMinutes || 0;
        tutor.totalMinutes += dur;

        const purpose = (s.in.purpose || '').trim();
        const purposeLower = purpose.toLowerCase();

        if (purposeLower.includes('admin') || purposeLower.includes('行政')) {
          tutor.adminMinutes += dur;
          tutor.adminPay += (dur / 60) * tutor.adminRate;
        } else if (purpose.includes('雜務') || purpose.includes('雜項') || purpose.includes('雜物')) {
          tutor.sundryMinutes += dur;
          tutor.sundryPay += (dur / 60) * 70;
        } else {
          // Default to 上課 / 實習 / 教學
          tutor.teachingMinutes += dur;
          tutor.teachingPay += (dur / 60) * tutor.teachingRate;
        }
        tutor.totalPay = tutor.teachingPay + tutor.adminPay + tutor.sundryPay;
      } else {
        tutor.incompleteCount++;
      }
    });
    return Object.values(map).sort((a, b) => b.totalMinutes - a.totalMinutes);
  }, [allSessions, users]);

  const dynamicQrValue = useMemo(() => JSON.stringify({ userId: user.id, username: user.username, timestamp: currentTime.getTime() }), [currentTime, user.id, user.username]);

  const formatDuration = (mins: number) => {
    const h = Math.floor(mins / 60); const m = mins % 60;
    return h > 0 ? `${h}h ${m}m` : `${m}m`;
  };

  const calculateLiveDuration = (startTime: string) => {
    const start = new Date(startTime).getTime();
    const now = currentTime.getTime();
    const diffMins = Math.floor((now - start) / 60000);
    return Math.max(0, diffMins);
  };

  const handleExportCSV = () => {
    const branchExportTag = attendanceBranchExportTag(branch.id, historyBranchTab);
    if (viewMode === 'monthly' && selectedTutorId === 'all' && canSeeSummary) {
      // Excel Export with multiple sheets
      const wb = XLSX.utils.book_new();
      
      // 1. Summary Sheet
      const summaryHeaders = [
        "導師編號", "導師全名", "帳號", "總對數", "已確認對數", "異常次數", 
        "上課時數", "ADMIN時數", "雜務時數", "總淨工時", 
        "上課時薪 ($/h)", "ADMIN時薪 ($/h)", "雜務時薪 ($/h)", "預計發薪總額 (HK$)"
      ];
      const summaryRows = tutorList.map(t => [
        t.tutorId || "",
        t.fullName || t.username,
        t.username,
        t.sessionCount.toString(), 
        t.verifiedCount.toString(),
        t.incompleteCount.toString(), 
        formatDuration(t.teachingMinutes),
        formatDuration(t.adminMinutes),
        formatDuration(t.sundryMinutes),
        formatDuration(t.totalMinutes),
        `$${t.teachingRate}`,
        `$${t.adminRate}`,
        "$70",
        `HK$ ${Math.round(t.totalPay).toLocaleString()}`
      ]);
      const applyAutoColumnWidthsAOA = (ws: XLSX.WorkSheet, matrix: any[][]) => {
        if (!matrix || matrix.length === 0) return;
        const maxCols = Math.max(...matrix.map(row => row.length));
        const cols = Array.from({ length: maxCols }, (_, colIdx) => {
          let maxLen = 0;
          matrix.forEach(row => {
            const val = row[colIdx];
            if (val !== undefined && val !== null) {
              const str = String(val);
              let len = 0;
              for (let i = 0; i < str.length; i++) len += str.charCodeAt(i) > 255 ? 2.1 : 1.15;
              if (len > maxLen) maxLen = len;
            }
          });
          return { wch: Math.max(Math.ceil(maxLen) + 4, 12) };
        });
        ws['!cols'] = cols;
      };

      const summaryWS = XLSX.utils.aoa_to_sheet([summaryHeaders, ...summaryRows]);
      applyAutoColumnWidthsAOA(summaryWS, [summaryHeaders, ...summaryRows]);
      XLSX.utils.book_append_sheet(wb, summaryWS, "總覽");

      // 2. Individual Tutor Sheets
      const usedNames = new Set<string>(["總覽"]);
      
      const safeFormatDate = (timestampStr: any) => {
        if (!timestampStr) return "---";
        try {
          const d = new Date(timestampStr);
          if (isNaN(d.getTime())) return "---";
          return d.toLocaleDateString('zh-HK');
        } catch {
          return "---";
        }
      };

      const safeFormatTime = (timestampStr: any) => {
        if (!timestampStr) return "---";
        try {
          const d = new Date(timestampStr);
          if (isNaN(d.getTime())) return "---";
          return d.toLocaleTimeString('zh-HK', { hour12: false, hour: '2-digit', minute: '2-digit' });
        } catch {
          return "---";
        }
      };

      const safeFormatDateTime = (timestampStr: any) => {
        if (!timestampStr) return "---";
        try {
          const d = new Date(timestampStr);
          if (isNaN(d.getTime())) return "---";
          return d.toLocaleString('zh-HK');
        } catch {
          return "---";
        }
      };

      tutorList.forEach(t => {
        try {
          const tutorSessions = allSessions.filter(s => s.user_id === t.id);
          const detailHeaders = ["導師編號", "導師全名", "日期", "目的", "時薪類別", "時薪 ($/h)", "估算薪金 (HK$)", "結算簽到時間", "簽到時間", "結算簽退時間", "簽退時間", "午餐扣除", "淨工時", "分校", "確認狀態", "確認者", "確認時間"];
          const detailRows = tutorSessions.map(s => {
            let dateStr = "---";
            let inTimeStr = "---";
            let originalInTimeStr = "---";
            let outTimeStr = "未離開";
            let originalOutTimeStr = "";
            let verifiedAtStr = "";

            const purpose = (s.in?.purpose || '').trim();
            const purposeLower = purpose.toLowerCase();
            let sessionRate = 0;
            let categoryLabel = '上課';
            if (purposeLower.includes('admin') || purposeLower.includes('行政')) {
              sessionRate = t.adminRate;
              categoryLabel = 'ADMIN';
            } else if (purpose.includes('雜務') || purpose.includes('雜項') || purpose.includes('雜物')) {
              sessionRate = 70;
              categoryLabel = '雜務';
            } else {
              sessionRate = t.teachingRate;
              categoryLabel = '上課';
            }
            const sessionPay = s.isComplete ? ((s.durationMinutes || 0) / 60) * sessionRate : 0;
            
            try {
              if (s.in && s.in.timestamp) {
                const d = new Date(s.in.timestamp);
                if (!isNaN(d.getTime())) {
                  dateStr = d.toLocaleDateString('zh-HK');
                  inTimeStr = d.toLocaleTimeString('zh-HK', { hour12: false, hour: '2-digit', minute: '2-digit' });
                }
              }
            } catch (e) {
              console.error(e);
            }

            try {
              if (s.in && s.in.original_timestamp) {
                const d = new Date(s.in.original_timestamp);
                if (!isNaN(d.getTime())) {
                  originalInTimeStr = d.toLocaleTimeString('zh-HK', { hour12: false, hour: '2-digit', minute: '2-digit' });
                }
              } else if (s.in && s.in.timestamp) {
                const d = new Date(s.in.timestamp);
                if (!isNaN(d.getTime())) {
                  originalInTimeStr = d.toLocaleTimeString('zh-HK', { hour12: false, hour: '2-digit', minute: '2-digit' });
                }
              }
            } catch (e) {
              console.error(e);
            }

            try {
              if (s.out && s.out.timestamp) {
                const d = new Date(s.out.timestamp);
                if (!isNaN(d.getTime())) {
                  outTimeStr = d.toLocaleTimeString('zh-HK', { hour12: false, hour: '2-digit', minute: '2-digit' });
                }
              }
            } catch (e) {
              console.error(e);
            }

            try {
              if (s.out && s.out.original_timestamp) {
                const d = new Date(s.out.original_timestamp);
                if (!isNaN(d.getTime())) {
                  originalOutTimeStr = d.toLocaleTimeString('zh-HK', { hour12: false, hour: '2-digit', minute: '2-digit' });
                }
              } else if (s.out && s.out.timestamp) {
                const d = new Date(s.out.timestamp);
                if (!isNaN(d.getTime())) {
                  originalOutTimeStr = d.toLocaleTimeString('zh-HK', { hour12: false, hour: '2-digit', minute: '2-digit' });
                }
              }
            } catch (e) {
              console.error(e);
            }

            try {
              if (s.in && s.in.verified_at) {
                const d = new Date(s.in.verified_at);
                if (!isNaN(d.getTime())) {
                  verifiedAtStr = d.toLocaleString('zh-HK');
                }
              }
            } catch (e) {
              console.error(e);
            }

            return [
              t.tutorId || "",
              t.fullName || t.username || "",
              dateStr, 
              (s.in && s.in.purpose) || "", 
              categoryLabel,
              `$${sessionRate}`,
              s.isComplete ? `HK$ ${Math.round(sessionPay)}` : "未結算",
              inTimeStr, 
              originalInTimeStr,
              outTimeStr, 
              originalOutTimeStr,
              s.lunchMinutes > 0 ? `${s.lunchMinutes}m` : "無", 
              s.isComplete ? formatDuration(s.durationMinutes || 0) : "異常", 
              (s.in && branches.find(b => b.id === s.in.branch_id)?.name) || "",
              (s.in && s.in.verified_by) ? "已確認" : "未確認",
              (s.in && s.in.verified_by) || "",
              verifiedAtStr
            ];
          });
          const detailWS = XLSX.utils.aoa_to_sheet([detailHeaders, ...detailRows]);
          applyAutoColumnWidthsAOA(detailWS, [detailHeaders, ...detailRows]);
          
          // Excel Sheet Name strict requirements:
          // 1. Max 31 characters.
          // 2. Must not contain: \ / ? * : [ ] and start/end quotes
          // 3. Must be completely unique (case-insensitively).
          let rawName = t.fullName || t.username || "Tutor";
          if (t.tutorId) {
            rawName = `${t.tutorId}_${rawName}`;
          }
          let cleanName = rawName
            .replace(/[\\/?*:[\]"']/g, '') // Remove these characters entirely
            .trim();
          
          // Remove leading/trailing marks/space
          cleanName = cleanName.replace(/^['"\s_]+|['"\s_]+$/g, '');
          
          if (!cleanName) {
            cleanName = "Tutor";
          }
          
          let sheetName = cleanName.slice(0, 31);
          let counter = 1;
          while (usedNames.has(sheetName.toLowerCase())) {
            const suffix = `_${counter}`;
            const maxLen = 31 - suffix.length;
            sheetName = cleanName.slice(0, maxLen) + suffix;
            counter++;
          }
          usedNames.add(sheetName.toLowerCase());
          
          XLSX.utils.book_append_sheet(wb, detailWS, sheetName);
        } catch (err) {
          console.error("Individual sheet compile failed for tutor: ", t, err);
        }
      });

      XLSX.writeFile(wb, `Monthly_Report${branchExportTag}_${selectedMonth}.xlsx`);
      notify("對帳表導出成功 (Excel)", "success");
      return;
    }

    let headers: string[] = []; let rows: string[][] = []; let filename = `Attendance${branchExportTag}_${new Date().getTime()}.csv`;
    if (viewMode === 'daily') {
      filename = `Daily_Attendance${branchExportTag}_${selectedDate}.csv`;
      headers = ["導師編號", "導師全名", "帳號", "工作目的", "結算簽到時間", "簽到時間", "結算簽退時間", "簽退時間", "狀態", "工作時長", "分校", "確認狀態", "確認者", "確認時間"];
      rows = allSessions.map(s => {
        const u = users.find(user => user.id === s.user_id);
        return [
          u?.tutorId || "",
          u?.fullName || s.username,
          s.username,
          s.in.purpose || "",
          new Date(s.in.timestamp).toLocaleTimeString('zh-HK', { hour12: false, hour: '2-digit', minute: '2-digit' }),
          s.in.original_timestamp ? new Date(s.in.original_timestamp).toLocaleTimeString('zh-HK', { hour12: false, hour: '2-digit', minute: '2-digit' }) : new Date(s.in.timestamp).toLocaleTimeString('zh-HK', { hour12: false, hour: '2-digit', minute: '2-digit' }),
          s.out ? new Date(s.out.timestamp).toLocaleTimeString('zh-HK', { hour12: false, hour: '2-digit', minute: '2-digit' }) : "未簽退",
          s.out?.original_timestamp ? new Date(s.out.original_timestamp).toLocaleTimeString('zh-HK', { hour12: false, hour: '2-digit', minute: '2-digit' }) : (s.out ? new Date(s.out.timestamp).toLocaleTimeString('zh-HK', { hour12: false, hour: '2-digit', minute: '2-digit' }) : ""),
          s.isComplete ? "已完成" : "工作中",
          s.isComplete ? formatDuration(s.durationMinutes || 0) : formatDuration(calculateLiveDuration(s.in.timestamp)),
          branches.find(b => b.id === s.in.branch_id)?.name || "",
          s.in.verified_by ? "已確認" : "未確認",
          s.in.verified_by || "",
          s.in.verified_at ? new Date(s.in.verified_at).toLocaleString('zh-HK') : ""
        ];
      });
    } else {
      const targetId = isTutor ? user.id : selectedTutorId;
      const tutorSessions = allSessions.filter(s => s.user_id === targetId);
      const targetUser = tutorList.find(t => t.id === targetId);
      if (!targetUser) return notify("無可匯出數據", "error");
      
      filename = `Attendance_Detail_${targetUser.username}${branchExportTag}_${selectedMonth}.csv`;
      headers = ["導師編號", "導師全名", "帳號", "日期", "目的", "時薪類別", "時薪 ($/h)", "估算薪金 (HK$)", "結算簽到時間", "簽到時間", "結算簽退時間", "簽退時間", "午餐扣除", "淨工時", "分校", "確認狀態", "確認者", "確認時間"];
      rows = tutorSessions.map(s => {
        const u = users.find(user => user.id === s.user_id);
        const purpose = (s.in?.purpose || '').trim();
        const purposeLower = purpose.toLowerCase();
        let sessionRate = 0;
        let categoryLabel = '上課';
        const tRate = u?.teachingRate !== undefined ? Number(u.teachingRate) : (u?.teaching_rate !== undefined ? Number(u.teaching_rate) : 0);
        const aRate = u?.adminRate !== undefined ? Number(u.adminRate) : (u?.admin_rate !== undefined ? Number(u.admin_rate) : 0);
        if (purposeLower.includes('admin') || purposeLower.includes('行政')) {
          sessionRate = aRate;
          categoryLabel = 'ADMIN';
        } else if (purpose.includes('雜務') || purpose.includes('雜項') || purpose.includes('雜物')) {
          sessionRate = 70;
          categoryLabel = '雜務';
        } else {
          sessionRate = tRate;
          categoryLabel = '上課';
        }
        const sessionPay = s.isComplete ? ((s.durationMinutes || 0) / 60) * sessionRate : 0;
        return [
          u?.tutorId || "",
          u?.fullName || s.username,
          s.username,
          new Date(s.in.timestamp).toLocaleDateString('zh-HK'), 
          s.in.purpose, 
          categoryLabel,
          `$${sessionRate}`,
          s.isComplete ? `HK$ ${Math.round(sessionPay)}` : "未結算",
          new Date(s.in.timestamp).toLocaleTimeString('zh-HK', { hour12: false, hour: '2-digit', minute: '2-digit' }), 
          s.in.original_timestamp ? new Date(s.in.original_timestamp).toLocaleTimeString('zh-HK', { hour12: false, hour: '2-digit', minute: '2-digit' }) : new Date(s.in.timestamp).toLocaleTimeString('zh-HK', { hour12: false, hour: '2-digit', minute: '2-digit' }),
          s.out ? new Date(s.out.timestamp).toLocaleTimeString('zh-HK', { hour12: false, hour: '2-digit', minute: '2-digit' }) : "未離開", 
          s.out?.original_timestamp ? new Date(s.out.original_timestamp).toLocaleTimeString('zh-HK', { hour12: false, hour: '2-digit', minute: '2-digit' }) : (s.out ? new Date(s.out.timestamp).toLocaleTimeString('zh-HK', { hour12: false, hour: '2-digit', minute: '2-digit' }) : ""),
          s.lunchMinutes > 0 ? `${s.lunchMinutes}m` : "無", 
          s.isComplete ? formatDuration(s.durationMinutes || 0) : "異常", 
          branches.find(b => b.id === s.in.branch_id)?.name || "",
          s.in.verified_by ? "已確認" : "未確認",
          s.in.verified_by || "",
          s.in.verified_at ? new Date(s.in.verified_at).toLocaleString('zh-HK') : ""
        ];
      });
    }
    const csvContent = "\uFEFF" + [headers.join(","), ...rows.map(r => r.map(v => `"${v}"`).join(","))].join("\n");
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const link = document.createElement("a"); link.href = URL.createObjectURL(blob); link.download = filename; link.click();
    notify("對帳表導出成功", "success");
  };

  const purposes = [
    { name: '上課', icon: GraduationCap, color: 'bg-brand-blue' },
    { name: '實習', icon: Briefcase, color: 'bg-brand-teal' },
    { name: 'Admin', icon: Settings, color: 'bg-brand-pink' },
    { name: '雜務', icon: Wrench, color: 'bg-brand-yellow' }
  ];

  const [weekOffset, setWeekOffset] = useState(0);

  const renderDateSelector = () => {
    const dates = [];
    for (let i = -6; i <= 0; i++) {
      const d = new Date();
      d.setDate(d.getDate() + (weekOffset * 7) + i);
      dates.push(d.toISOString().split('T')[0]);
    }

    return (
      <div className="flex items-center space-x-3 bg-gray-50 dark:bg-dark-bg/50 px-4 py-2 rounded-2xl border dark:border-dark-border w-full sm:w-auto overflow-hidden">
        <button 
          onClick={() => setWeekOffset(prev => prev - 1)}
          className="p-1.5 hover:bg-gray-200 dark:hover:bg-dark-bg rounded-lg transition-colors text-gray-400 hover:text-brand-blue shrink-0"
          title="上週"
        >
          <ChevronLeft className="w-5 h-5" />
        </button>
        
        <div className="flex items-center space-x-2 overflow-x-auto no-scrollbar flex-1 min-w-0 px-1">
          {dates.map(d => (
            <button 
              key={d} 
              onClick={() => setSelectedDate(d)} 
              className={`px-4 py-2 rounded-xl text-[10px] font-black uppercase tracking-widest whitespace-nowrap transition-all border-2 ${selectedDate === d ? 'bg-brand-blue border-brand-blue text-white shadow-lg' : 'bg-white dark:bg-dark-card border-transparent text-gray-400 hover:text-gray-600'}`}
            >
              {d === new Date().toISOString().split('T')[0] ? '今天' : d.slice(5)}
            </button>
          ))}
        </div>

        <button 
          onClick={() => setWeekOffset(prev => Math.min(0, prev + 1))}
          disabled={weekOffset === 0}
          className={`p-1.5 rounded-lg transition-colors shrink-0 ${weekOffset === 0 ? 'text-gray-200 cursor-not-allowed' : 'text-gray-400 hover:bg-gray-200 dark:hover:bg-dark-bg hover:text-brand-blue'}`}
          title="下週"
        >
          <ChevronRight className="w-5 h-5" />
        </button>

        <div className="h-6 w-px bg-gray-200 dark:bg-dark-border mx-1"></div>

        <div className="relative group">
          <input 
            type="date" 
            value={selectedDate}
            onChange={(e) => {
              const newDate = e.target.value;
              setSelectedDate(newDate);
              // Calculate week offset for the selected date
              const today = new Date();
              today.setHours(0, 0, 0, 0);
              const target = new Date(newDate);
              target.setHours(0, 0, 0, 0);
              const diffDays = Math.floor((target.getTime() - today.getTime()) / (1000 * 60 * 60 * 24));
              // If the date is not in the current week view, we might want to adjust weekOffset
              // but for simplicity, just letting the user jump is fine.
              // If we want to align the week view:
              if (diffDays <= 0) {
                setWeekOffset(Math.ceil(diffDays / 7));
              } else {
                setWeekOffset(0);
              }
            }}
            className="absolute inset-0 opacity-0 cursor-pointer z-10"
          />
          <button className="p-2 bg-white dark:bg-dark-card border-2 border-gray-100 dark:border-dark-border rounded-xl text-gray-400 hover:text-brand-blue hover:border-brand-blue transition-all shadow-sm">
            <CalendarDays className="w-4 h-4" />
          </button>
        </div>
      </div>
    );
  };

  return (
    <div className="space-y-6 animate-in fade-in duration-700 pb-20">
      <style>{`
        #reader { border: none !important; }
        #reader video { border-radius: 2rem !important; }
        .no-scrollbar::-webkit-scrollbar { display: none; }
      `}</style>

      <div className="max-w-2xl mx-auto flex items-center space-x-4">
        <div className="flex-1 flex bg-white dark:bg-dark-card rounded-[2rem] border-2 dark:border-dark-border shadow-xl p-1.5 transition-all">
          {(isTerminal || isManagement) && (
            <button onClick={() => { setActiveTab('scanner'); resetUI(); }} className={`flex-1 py-4 font-black text-xs flex items-center justify-center space-x-2 rounded-[1.2rem] transition-all ${activeTab === 'scanner' ? 'bg-brand-blue text-white shadow-lg' : 'text-gray-400 hover:bg-gray-50'}`}>
              <Camera className="w-4 h-4" /><span>掃描簽到</span>
            </button>
          )}
          {isTutor && (
            <button onClick={() => setActiveTab('qr')} className={`flex-1 py-4 font-black text-xs flex items-center justify-center space-x-2 rounded-[1.2rem] transition-all ${activeTab === 'qr' ? 'bg-brand-pink text-white shadow-lg' : 'text-gray-400 hover:bg-gray-50'}`}>
              <QrCode className="w-4 h-4" /><span>簽到碼</span>
            </button>
          )}
          <button onClick={() => { setActiveTab('history'); }} className={`flex-1 py-4 font-black text-xs flex items-center justify-center space-x-2 rounded-[1.2rem] transition-all ${activeTab === 'history' ? 'bg-brand-teal text-white shadow-lg' : 'text-gray-400 hover:bg-gray-50'}`}>
            <History className="w-4 h-4" /><span>對帳表</span>
          </button>
        </div>
        
        <button 
          onClick={() => setShowTutorial(true)}
          className="p-4 bg-white dark:bg-dark-card border-2 dark:border-dark-border rounded-[1.5rem] text-gray-400 hover:text-brand-blue hover:border-brand-blue transition-all shadow-xl hidden md:flex items-center justify-center group hover-lift"
          title="使用教學"
        >
          <HelpCircle className="w-6 h-6 group-hover:rotate-12 transition-transform" />
        </button>
      </div>

      {/* 手機版教學按鈕 */}
      <div className="md:hidden flex justify-center">
        <button 
          onClick={() => setShowTutorial(true)}
          className="flex items-center space-x-2 px-4 py-2 bg-white dark:bg-dark-card border-2 dark:border-dark-border rounded-xl text-[10px] font-black uppercase tracking-widest text-gray-400"
        >
          <HelpCircle className="w-4 h-4" />
          <span>查看簽到教學</span>
        </button>
      </div>

      {showTutorial && (
        <div className="fixed inset-0 z-[200] flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm animate-in fade-in duration-300">
          <div className="bg-white dark:bg-dark-card rounded-[3rem] shadow-2xl w-full max-w-lg overflow-hidden animate-in zoom-in duration-500 border-2 dark:border-dark-border">
            <div className="p-8 border-b-2 dark:border-dark-border flex items-center justify-between bg-gray-50/50 dark:bg-dark-bg/50">
              <div className="flex items-center space-x-3">
                <div className="p-2 bg-brand-blue text-white rounded-xl shadow-lg">
                  <HelpCircle className="w-6 h-6" />
                </div>
                <h3 className="text-xl font-black text-gray-900 dark:text-white tracking-tight">簽到教學指南</h3>
              </div>
              <button onClick={() => setShowTutorial(false)} className="p-2 hover:bg-gray-200 dark:hover:bg-dark-bg rounded-full transition-colors">
                <X className="w-6 h-6 text-gray-400" />
              </button>
            </div>
            
            <div className="p-8 space-y-8 max-h-[70vh] overflow-y-auto custom-scrollbar">
              <section className="space-y-4">
                <div className="flex items-center space-x-2 text-brand-pink">
                  <UserCheck className="w-5 h-5" />
                  <h4 className="font-black text-sm uppercase tracking-widest">導師簽到流程</h4>
                </div>
                <div className="space-y-3">
                  {[
                    "進入「簽到碼」分頁，系統會自動生成動態 QR Code。",
                    "將手機螢幕展示給分校終端機（iPad/電腦）的相機掃描。",
                    "掃描成功後，在終端機上選擇工作目的（如：上課、Admin）。",
                    "簽退時重複以上步驟，系統會自動結算工時。"
                  ].map((step, i) => (
                    <div key={i} className="flex items-start space-x-3 group">
                      <span className="flex-shrink-0 w-6 h-6 rounded-full bg-brand-pink/10 text-brand-pink flex items-center justify-center text-[10px] font-black border border-brand-pink/20">{i+1}</span>
                      <p className="text-sm font-bold text-gray-600 dark:text-gray-300 leading-relaxed">{step}</p>
                    </div>
                  ))}
                </div>
              </section>

              <div className="h-px bg-dashed border-t-2 border-dashed border-gray-100 dark:border-dark-border"></div>

              <section className="space-y-4">
                <div className="flex items-center space-x-2 text-brand-blue">
                  <Monitor className="w-5 h-5" />
                  <h4 className="font-black text-sm uppercase tracking-widest">分校終端操作</h4>
                </div>
                <div className="space-y-3">
                  {[
                    "進入「掃描簽到」分頁，點擊中間的閃電圖標啟動相機。",
                    "對準導師展示的 QR Code 進行掃描。",
                    "掃描後螢幕會顯示導師姓名，請協助導師選擇工作項目。",
                    "簽退時可選擇扣除午餐/休息時間（1小時/2小時/自定義）。"
                  ].map((step, i) => (
                    <div key={i} className="flex items-start space-x-3 group">
                      <span className="flex-shrink-0 w-6 h-6 rounded-full bg-brand-blue/10 text-brand-blue flex items-center justify-center text-[10px] font-black border border-brand-blue/20">{i+1}</span>
                      <p className="text-sm font-bold text-gray-600 dark:text-gray-300 leading-relaxed">{step}</p>
                    </div>
                  ))}
                </div>
              </section>

              <div className="bg-brand-yellow/5 border-2 border-brand-yellow/20 rounded-2xl p-4 flex items-start space-x-3">
                <AlertTriangle className="w-5 h-5 text-brand-yellow shrink-0 mt-0.5" />
                <p className="text-[11px] font-bold text-brand-yellow/80 leading-relaxed">
                  提示：簽到碼每分鐘會自動更新一次，若掃描失敗請嘗試重新整理頁面或等待更新。
                </p>
              </div>
            </div>

            <div className="p-6 bg-gray-50 dark:bg-dark-bg/30 border-t-2 dark:border-dark-border">
              <button 
                onClick={() => setShowTutorial(false)}
                className="w-full py-4 bg-gray-900 dark:bg-white text-white dark:text-gray-900 rounded-2xl font-black text-sm uppercase tracking-widest shadow-xl hover:scale-[1.02] active:scale-95 transition-all"
              >
                我明白了
              </button>
            </div>
          </div>
        </div>
      )}

      {activeTab === 'scanner' && (isTerminal || isManagement) && (
        <div className="max-w-2xl mx-auto">
          {!scannedUser ? (
            <div className="bg-white dark:bg-dark-card p-10 rounded-[3.5rem] border-2 dark:border-dark-border shadow-2xl text-center space-y-10 animate-in fade-in duration-300">
                <div className="flex flex-col items-center">
                   <div className="w-20 h-20 bg-brand-blue/10 text-brand-blue rounded-3xl flex items-center justify-center mb-5 shadow-inner">
                      <Camera className="w-10 h-10" />
                   </div>
                   <h2 className="text-2xl font-black text-gray-900 dark:text-gray-100 tracking-tight uppercase">Terminal Scanner</h2>
                </div>
                
                <div className="mx-auto max-w-sm rounded-[2.5rem] overflow-hidden border-8 border-gray-50 dark:border-dark-bg relative shadow-inner min-h-[300px] flex flex-col items-center justify-center bg-gray-50 dark:bg-dark-bg/50">
                  {isScannerActive ? (
                    <div id="reader" className="w-full"></div>
                  ) : (
                    <button 
                      onClick={startScanner}
                      className="w-24 h-24 bg-brand-blue text-white rounded-full flex items-center justify-center shadow-2xl hover:scale-110 active:scale-95 transition-all"
                    >
                      <Zap className="w-10 h-10" />
                    </button>
                  )}
                </div>
                {isScannerActive && <button onClick={stopScanner} className="text-[10px] font-black text-gray-400 hover:text-red-500 uppercase tracking-widest">停止相機</button>}
            </div>
          ) : (
            <div className="bg-white dark:bg-dark-card p-8 rounded-[3.5rem] border-2 dark:border-dark-border shadow-2xl space-y-8 animate-in zoom-in duration-500">
                <div className="flex flex-col items-center text-center">
                  <div className={`w-24 h-24 rounded-[2rem] flex items-center justify-center text-white shadow-2xl mb-5 ${scannedUser.currentStatus === 'IN' ? 'bg-brand-pink' : 'bg-brand-teal'}`}>
                    {scannedUser.currentStatus === 'IN' ? <LogOut className="w-12 h-12" /> : <UserCheck className="w-12 h-12" />}
                  </div>
                  <h3 className="text-3xl font-black text-gray-900 dark:text-white tracking-tight">{scannedUser.username}</h3>
                </div>

                {scannedUser.currentStatus === 'IN' ? (
                  <div className="space-y-6 animate-in slide-in-from-bottom-4 duration-500">
                    <div className="bg-gray-50 dark:bg-dark-bg/50 rounded-[2.5rem] border-2 border-gray-100 dark:border-dark-border overflow-hidden">
                      <div className="bg-brand-blue/10 p-5 border-b-2 border-brand-blue/20 flex items-center justify-between">
                        <div className="flex items-center space-x-3">
                          <LayoutList className="w-5 h-5 text-brand-blue" />
                          <h4 className="text-xs font-black text-gray-900 dark:text-brand-blue uppercase tracking-[0.2em]">拆分時段 (選填)</h4>
                        </div>
                        <button 
                          onClick={() => {
                            setIsSplitMode(!isSplitMode);
                            if (!isSplitMode && !splitTime) {
                              const now = new Date();
                              setSplitTime(`${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`);
                            }
                          }}
                          className={`px-4 py-1.5 rounded-full text-[10px] font-black uppercase tracking-widest transition-all border-2 ${isSplitMode ? 'bg-brand-blue border-brand-blue text-white' : 'bg-white dark:bg-dark-card border-gray-200 text-gray-400'}`}
                        >
                          {isSplitMode ? '已開啟拆分' : '開啟拆分'}
                        </button>
                      </div>

                      {isSplitMode && (
                        <div className="p-6 space-y-6 animate-in slide-in-from-top-2 duration-300">
                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-6">
                            <div className="space-y-3">
                              <label className="text-[10px] font-black text-gray-400 uppercase tracking-widest flex items-center">
                                <Clock className="w-3 h-3 mr-1.5" /> 拆分時間點
                              </label>
                              <input 
                                type="time" 
                                value={splitTime}
                                onChange={(e) => setSplitTime(e.target.value)}
                                className="w-full p-4 bg-white dark:bg-dark-bg border-2 border-gray-100 dark:border-dark-border rounded-2xl font-black text-xl outline-none focus:border-brand-blue transition-all"
                              />
                              <p className="text-[9px] font-bold text-gray-400 italic">
                                簽到時間: {scannedUser.lastInTime ? new Date(scannedUser.lastInTime).toLocaleTimeString('zh-HK', { hour12: false, hour: '2-digit', minute: '2-digit' }) : '未知'}
                              </p>
                            </div>
                            <div className="space-y-3">
                              <label className="text-[10px] font-black text-gray-400 uppercase tracking-widest flex items-center">
                                <PenTool className="w-3 h-3 mr-1.5" /> 第二段工作目的
                              </label>
                              <div className="grid grid-cols-2 gap-2">
                                {purposes.map(p => (
                                  <button 
                                    key={p.name}
                                    onClick={() => setSecondPurpose(p.name)}
                                    className={`py-3 rounded-xl border-2 text-[10px] font-black uppercase tracking-widest transition-all ${secondPurpose === p.name ? 'bg-brand-blue border-brand-blue text-white shadow-md' : 'bg-white dark:bg-dark-card border-gray-100 text-gray-400'}`}
                                  >
                                    {p.name}
                                  </button>
                                ))}
                              </div>
                            </div>
                          </div>
                          <div className="bg-brand-blue/5 border-2 border-brand-blue/10 rounded-2xl p-4">
                            <p className="text-[10px] font-bold text-brand-blue/80 leading-relaxed">
                              系統將自動把時段拆分為兩節：<br/>
                              1. {scannedUser.lastInTime ? new Date(scannedUser.lastInTime).toLocaleTimeString('zh-HK', { hour12: false, hour: '2-digit', minute: '2-digit' }) : '?'} 至 {splitTime} ({scannedUser.lastPurpose || '原目的'})<br/>
                              2. {splitTime} 至 現在 ({secondPurpose})
                            </p>
                          </div>
                        </div>
                      )}
                    </div>

                    <div className="bg-gray-50 dark:bg-dark-bg/50 rounded-[2.5rem] border-2 border-gray-100 dark:border-dark-border overflow-hidden">
                      <div className="bg-brand-yellow/10 p-5 border-b-2 border-brand-yellow/20 flex items-center justify-center space-x-3">
                        <UtensilsCrossed className="w-5 h-5 text-brand-yellow" />
                        <h4 className="text-xs font-black text-gray-900 dark:text-brand-yellow uppercase tracking-[0.2em]">休息/午餐時間扣除</h4>
                      </div>
                      
                      <div className="p-6 space-y-6">
                        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                          {[
                            { id: 'none', label: '不扣除', icon: Ban },
                            { id: '1h', label: '1 小時', icon: Coffee },
                            { id: '2h', label: '2 小時', icon: Hourglass },
                            { id: 'custom', label: '自定義', icon: Edit2 }
                          ].map((opt) => (
                            <button
                              key={opt.id}
                              onClick={() => setLunchMode(opt.id as any)}
                              className={`flex flex-col items-center justify-center p-4 rounded-2xl border-2 transition-all group ${
                                lunchMode === opt.id 
                                  ? 'bg-brand-yellow border-brand-yellow text-gray-900 shadow-lg scale-105' 
                                  : 'bg-white dark:bg-dark-card border-gray-100 dark:border-dark-border text-gray-400 hover:border-brand-yellow/30'
                              }`}
                            >
                              <opt.icon className={`w-5 h-5 mb-2 transition-transform group-active:scale-90 ${lunchMode === opt.id ? 'text-gray-900' : 'text-gray-300'}`} />
                              <span className="text-[10px] font-black uppercase tracking-widest">{opt.label}</span>
                            </button>
                          ))}
                        </div>

                        {lunchMode === 'custom' && (
                          <div className="flex flex-col items-center space-y-3 pt-2 animate-in zoom-in duration-300">
                             <div className="relative inline-block">
                               <input 
                                type="number" 
                                className="w-40 p-4 bg-white dark:bg-dark-bg border-4 border-brand-yellow rounded-3xl text-center font-black text-4xl outline-none text-brand-yellow shadow-inner" 
                                value={customLunchMins} 
                                onChange={(e) => setCustomLunchMins(Math.max(0, parseInt(e.target.value) || 0))} 
                                autoFocus
                               />
                               <span className="absolute -bottom-3 left-1/2 -translate-x-1/2 px-3 py-1 bg-brand-yellow text-gray-900 rounded-full text-[8px] font-black uppercase tracking-widest shadow-sm">分鐘 (MINS)</span>
                             </div>
                             <p className="text-[10px] font-bold text-gray-400 italic">請輸入具體休息的分鐘數</p>
                          </div>
                        )}

                        <div className="mt-4 pt-6 border-t-2 border-dashed border-gray-200 dark:border-dark-border/50 flex flex-col items-center">
                          <p className="text-[11px] font-black text-gray-400 uppercase tracking-widest mb-2">確認扣除總時長</p>
                          <div className="flex items-baseline space-x-2">
                             <span className="text-5xl font-black text-brand-pink tabular-nums">{lunchDeduction}</span>
                             <span className="text-sm font-black text-gray-400 uppercase tracking-tighter">Minutes</span>
                          </div>
                        </div>
                      </div>
                    </div>
                    
                    <button 
                      onClick={() => handleAttendance('簽退')} 
                      disabled={isProcessing}
                      className="w-full py-6 bg-brand-blue text-white rounded-[2.5rem] font-black text-xl shadow-2xl hover:brightness-110 active:scale-95 disabled:opacity-50 disabled:cursor-not-allowed transition-all flex items-center justify-center space-x-4 group"
                    >
                      <CheckCircle2 className="w-7 h-7 group-hover:scale-110 transition-transform" />
                      <span className="tracking-tight">{isProcessing ? "處理中..." : "確認結算並簽退"}</span>
                    </button>
                  </div>
                ) : (
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
                    {purposes.map(p => (
                      <button 
                        key={p.name} 
                        onClick={() => handleAttendance(p.name)} 
                        disabled={isProcessing}
                        className="flex flex-col items-center space-y-3 p-5 bg-gray-50/50 dark:bg-dark-bg/50 border-2 border-transparent hover:border-brand-blue rounded-[2rem] disabled:opacity-50 disabled:cursor-not-allowed transition-all"
                      >
                        <div className={`p-3 rounded-xl ${p.color} text-white`}><p.icon className="w-6 h-6" /></div>
                        <span className="font-black text-xs">{p.name}</span>
                      </button>
                    ))}
                  </div>
                )}
                <button onClick={resetUI} disabled={isProcessing} className="w-full text-[10px] font-black text-gray-400 hover:text-red-500 mt-2 uppercase tracking-[0.2em] disabled:opacity-50 transition-colors">CANCEL SESSION</button>
            </div>
          )}
        </div>
      )}

      {activeTab === 'qr' && isTutor && (
        <div className="max-w-xl mx-auto">
          <div className="bg-white dark:bg-dark-card p-10 rounded-[4rem] border-2 border-brand-pink/20 shadow-2xl flex flex-col items-center space-y-10 relative overflow-hidden">
            <h2 className="text-3xl font-black text-gray-900 dark:text-gray-100 tracking-tight">我的簽到碼</h2>
            <div className="relative p-10 bg-white rounded-[4rem] shadow-2xl border-[16px] border-gray-50 flex items-center justify-center">
                <QRCodeSVG value={dynamicQrValue} size={240} level="H" fgColor="#1e293b" />
            </div>
            <p className="text-gray-400 font-bold flex items-center justify-center text-sm"><Clock className="w-4 h-4 mr-2 text-brand-pink" /> 每分鐘自動更新</p>
          </div>
        </div>
      )}

      {activeTab === 'history' && (
        <div className="max-w-6xl mx-auto space-y-6">
          {isLinkedBranch && (
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div role="tablist" aria-label="對帳表分校分頁" className="inline-flex flex-wrap items-center gap-1.5 bg-white dark:bg-dark-card p-1.5 rounded-2xl border-2 dark:border-dark-border shadow-lg">
                {([
                  { id: 'main', label: mainBranchLabel, count: linkedBranchCounts.main, activeClass: 'bg-brand-blue text-white shadow-md' },
                  { id: 'fortress-hill', label: fortressHillBranchLabel, count: linkedBranchCounts['fortress-hill'], activeClass: 'bg-brand-teal text-white shadow-md' },
                  { id: 'all', label: '全部合併', count: linkedBranchCounts.all, activeClass: 'bg-brand-pink text-white shadow-md' },
                ] as const).map(tab => {
                  const active = historyBranchTab === tab.id;
                  return (
                    <button
                      key={tab.id}
                      type="button"
                      role="tab"
                      aria-selected={active}
                      onClick={() => {
                        setHistoryBranchTab(tab.id);
                        setSelectedTutorId('all');
                      }}
                      className={`px-4 py-2 rounded-xl text-xs font-black flex items-center gap-2 transition-all ${
                        active
                          ? tab.activeClass
                          : 'text-gray-500 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-dark-bg'
                      }`}
                    >
                      <MapPin className="w-3.5 h-3.5 shrink-0" />
                      <span>{tab.label}</span>
                      <span className={`px-2 py-0.5 rounded-full text-[10px] font-black tabular-nums ${
                        active
                          ? 'bg-white/25 text-white'
                          : 'bg-gray-100 dark:bg-dark-bg text-gray-500 dark:text-gray-400'
                      }`}>
                        {tab.count}
                      </span>
                    </button>
                  );
                })}
              </div>
              <p className="text-[11px] font-bold text-gray-500 dark:text-gray-400 px-1">
                {historyBranchTab === 'main'
                  ? `目前只顯示「${mainBranchLabel}」打卡紀錄`
                  : historyBranchTab === 'fortress-hill'
                    ? `目前只顯示「${fortressHillBranchLabel}」打卡紀錄`
                    : `目前合併顯示「${mainBranchLabel}」及「${fortressHillBranchLabel}」全部打卡紀錄`}
              </p>
            </div>
          )}

          <div className="bg-white dark:bg-dark-card p-6 rounded-[2.5rem] border-2 dark:border-dark-border shadow-xl flex flex-col md:flex-row md:items-center justify-between gap-6">
            <div className="flex flex-wrap items-center gap-4">
               <div className="flex bg-gray-100 dark:bg-dark-bg p-1.5 rounded-2xl">
                 <button onClick={() => setViewMode('daily')} className={`px-6 py-2 rounded-xl text-[10px] font-black uppercase tracking-widest transition-all ${viewMode === 'daily' ? 'bg-white dark:bg-dark-card text-brand-blue shadow-md' : 'text-gray-400'}`}>日視圖</button>
                 <button onClick={() => { setViewMode('monthly'); setSelectedTutorId('all'); }} className={`px-6 py-2 rounded-xl text-[10px] font-black uppercase tracking-widest transition-all ${viewMode === 'monthly' ? 'bg-white dark:bg-dark-card text-brand-teal shadow-md' : 'text-gray-400'}`}>月對帳表</button>
               </div>
               {viewMode === 'daily' ? renderDateSelector() : (
                 <div className="flex items-center space-x-3 bg-gray-50 dark:bg-dark-bg/50 px-4 py-2 rounded-2xl border dark:border-dark-border">
                    <button onClick={() => { const d = new Date(selectedMonth); d.setMonth(d.getMonth()-1); setSelectedMonth(d.toISOString().slice(0, 7)); }} className="text-gray-400 hover:text-brand-teal"><ChevronLeft className="w-5 h-5" /></button>
                    <span className="text-sm font-black uppercase tracking-widest min-w-[80px] text-center">{selectedMonth}</span>
                    <button onClick={() => { const d = new Date(selectedMonth); d.setMonth(d.getMonth()+1); setSelectedMonth(d.toISOString().slice(0, 7)); }} className="text-gray-400 hover:text-brand-teal"><ChevronRight className="w-5 h-5" /></button>
                 </div>
               )}
            </div>
            <div className="flex items-center space-x-3">
              {isManagement && (
                <button onClick={handleManualInsertRecord} className="px-6 py-3 bg-brand-blue/10 text-brand-blue border-2 border-brand-blue/30 rounded-xl text-[10px] font-black uppercase tracking-widest flex items-center gap-2 shadow-md hover:bg-brand-blue hover:text-white transition-all">
                  <Plus className="w-4 h-4" /> 手動加插
                </button>
              )}
              <button onClick={handleExportCSV} className="px-6 py-3 bg-white dark:bg-dark-bg border-2 border-brand-teal/30 text-brand-teal rounded-xl text-[10px] font-black uppercase tracking-widest flex items-center gap-2 shadow-md hover:bg-brand-teal hover:text-white transition-all"><Download className="w-4 h-4" /> 匯出 CSV</button>
              <div className="flex items-center px-4 py-2 bg-brand-teal/10 text-brand-teal rounded-xl border border-brand-teal/20 text-[9px] font-black uppercase tracking-widest animate-pulse">
                <Wifi className="w-3.5 h-3.5 mr-1.5" /> Realtime Active
              </div>
            </div>
          </div>

          <div className="bg-white dark:bg-dark-card rounded-[3rem] border-2 dark:border-dark-border shadow-2xl overflow-hidden animate-in slide-in-from-bottom-6 relative">
            {isLoadingMore && (
              <div className="absolute inset-0 bg-white/50 dark:bg-dark-card/50 backdrop-blur-sm z-50 flex items-center justify-center">
                <div className="flex flex-col items-center space-y-3">
                  <RefreshCw className="w-10 h-10 text-brand-teal animate-spin" />
                  <p className="text-[10px] font-black uppercase tracking-widest text-brand-teal">正在獲取雲端數據...</p>
                </div>
              </div>
            )}
            {viewMode === 'monthly' && canSeeSummary && selectedTutorId === 'all' ? (
              <div>
                <div className="p-6 bg-gradient-to-r from-brand-blue/10 via-brand-teal/10 to-brand-pink/10 border-b-2 dark:border-dark-border grid grid-cols-2 md:grid-cols-5 gap-4">
                  <div className="flex flex-col">
                    <span className="text-[10px] font-black uppercase text-gray-400 tracking-wider">本月預計發薪總額</span>
                    <span className="text-2xl font-black text-brand-blue tabular-nums">
                      HK$ {Math.round(tutorList.reduce((acc, t) => acc + (t.totalPay || 0), 0)).toLocaleString()}
                    </span>
                  </div>
                  <div className="flex flex-col">
                    <span className="text-[10px] font-black uppercase text-gray-400 tracking-wider">總上課時數 / 薪金</span>
                    <span className="text-sm font-black text-brand-blue">
                      {formatDuration(tutorList.reduce((acc, t) => acc + t.teachingMinutes, 0))}
                      <span className="text-xs ml-1 text-gray-500 font-bold">(HK${Math.round(tutorList.reduce((acc, t) => acc + t.teachingPay, 0)).toLocaleString()})</span>
                    </span>
                  </div>
                  <div className="flex flex-col">
                    <span className="text-[10px] font-black uppercase text-gray-400 tracking-wider">總 ADMIN 時數 / 薪金</span>
                    <span className="text-sm font-black text-brand-pink">
                      {formatDuration(tutorList.reduce((acc, t) => acc + t.adminMinutes, 0))}
                      <span className="text-xs ml-1 text-gray-500 font-bold">(HK${Math.round(tutorList.reduce((acc, t) => acc + t.adminPay, 0)).toLocaleString()})</span>
                    </span>
                  </div>
                  <div className="flex flex-col">
                    <span className="text-[10px] font-black uppercase text-gray-400 tracking-wider">總雜務時數 / 薪金 ($70/h)</span>
                    <span className="text-sm font-black text-amber-600 dark:text-amber-400">
                      {formatDuration(tutorList.reduce((acc, t) => acc + t.sundryMinutes, 0))}
                      <span className="text-xs ml-1 text-gray-500 font-bold">(HK${Math.round(tutorList.reduce((acc, t) => acc + t.sundryPay, 0)).toLocaleString()})</span>
                    </span>
                  </div>
                  <div className="flex flex-col col-span-2 md:col-span-1">
                    <span className="text-[10px] font-black uppercase text-gray-400 tracking-wider">全月總淨工時</span>
                    <span className="text-lg font-black text-brand-teal tabular-nums">
                      {formatDuration(tutorList.reduce((acc, t) => acc + t.totalMinutes, 0))}
                    </span>
                  </div>
                </div>

                <div className="overflow-x-auto">
                  <table className="w-full text-left">
                    <thead className="bg-gray-50/50 dark:bg-dark-bg/40 text-[10px] font-black text-gray-400 uppercase tracking-widest border-b-2 dark:border-dark-border">
                      <tr>
                        <th className="px-6 py-5">導師編號</th>
                        <th className="px-6 py-5">導師全名 (帳號)</th>
                        <th className="px-6 py-5 text-center">時數拆解 (上課/ADMIN/雜務)</th>
                        <th className="px-6 py-5 text-center">設定時薪</th>
                        <th className="px-6 py-5 text-center">總淨工時</th>
                        <th className="px-6 py-5 text-center">預計月度人工</th>
                        <th className="px-6 py-5 text-center">簽到確認</th>
                        <th className="px-6 py-5 text-right">管理操作</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y-2 divide-gray-100 dark:divide-dark-border">
                      {tutorList.length > 0 ? tutorList.map(t => (
                        <tr key={t.id} className="group hover:bg-gray-50/50 transition-colors">
                          <td className="px-6 py-6"><span className="font-mono text-xs font-black text-brand-blue">{t.tutorId || '---'}</span></td>
                          <td className="px-6 py-6">
                            <div className="flex flex-col">
                              <span className="font-black text-gray-900 dark:text-gray-100">{t.fullName || t.username}</span>
                              {t.fullName && <span className="text-[9px] text-gray-400 font-bold">@{t.username}</span>}
                            </div>
                          </td>
                          <td className="px-6 py-6 text-center">
                            <div className="flex flex-col items-center space-y-0.5 text-[10px] font-extrabold">
                              <span className="text-brand-blue">上課: {formatDuration(t.teachingMinutes)}</span>
                              <span className="text-brand-pink">ADMIN: {formatDuration(t.adminMinutes)}</span>
                              <span className="text-amber-600 dark:text-amber-400">雜務: {formatDuration(t.sundryMinutes)}</span>
                            </div>
                          </td>
                          <td className="px-6 py-6 text-center">
                            <div className="flex flex-col items-center space-y-0.5 text-[10px] font-extrabold">
                              <span className="text-brand-blue">上課: ${t.teachingRate}/h</span>
                              <span className="text-brand-pink">ADMIN: ${t.adminRate}/h</span>
                              <span className="text-amber-600 dark:text-amber-400">雜務: $70/h</span>
                            </div>
                          </td>
                          <td className="px-6 py-6 text-center"><span className="text-base font-black text-brand-teal tabular-nums">{formatDuration(t.totalMinutes)}</span></td>
                          <td className="px-6 py-6 text-center">
                            <span className="text-lg font-black text-brand-blue tabular-nums bg-brand-blue/10 px-3 py-1.5 rounded-xl border border-brand-blue/20">
                              HK$ {Math.round(t.totalPay).toLocaleString()}
                            </span>
                          </td>
                          <td className="px-6 py-6 text-center">
                            <div className="flex flex-col items-center space-y-1">
                              <div className="w-20 h-1.5 bg-gray-100 dark:bg-dark-bg rounded-full overflow-hidden">
                                <div 
                                  className={`h-full transition-all duration-500 ${t.verifiedCount === t.sessionCount ? 'bg-brand-teal' : 'bg-brand-blue'}`} 
                                  style={{ width: `${(t.verifiedCount / (t.sessionCount || 1)) * 100}%` }}
                                />
                              </div>
                              <span className={`text-[9px] font-black uppercase ${t.verifiedCount === t.sessionCount ? 'text-brand-teal' : 'text-gray-400'}`}>
                                {t.verifiedCount} / {t.sessionCount} 已確認
                              </span>
                            </div>
                          </td>
                          <td className="px-6 py-6 text-right">
                            <button 
                              onClick={() => setSelectedTutorId(t.id)} 
                              className="px-4 py-2 bg-brand-blue/10 text-brand-blue rounded-xl text-[10px] font-black uppercase hover:bg-brand-blue hover:text-white transition-all flex items-center gap-2 ml-auto"
                            >
                              <Edit3 className="w-3.5 h-3.5" />
                              <span>查看明細</span>
                            </button>
                          </td>
                        </tr>
                      )) : (
                        <tr>
                          <td colSpan={8} className="py-20 text-center text-gray-400 dark:text-gray-500 italic font-black">本月此分頁目前尚無打卡紀錄</td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            ) : viewMode === 'monthly' && (selectedTutorId !== 'all' || isTutor) ? (
              <div className="flex flex-col">
                <div className="p-8 border-b-2 dark:border-dark-border bg-gray-50/30 flex items-center justify-between">
                   <div className="flex items-center space-x-4">
                      {canSeeSummary && <button onClick={() => setSelectedTutorId('all')} className="p-2 hover:bg-gray-100 dark:hover:bg-dark-bg rounded-full transition-colors text-gray-400"><ChevronLeft className="w-6 h-6" /></button>}
                      <div>
                        <h3 className="text-xl font-black text-gray-900 dark:text-white">
                          時段明細：{(() => {
                            const targetId = isTutor ? user.id : selectedTutorId;
                            const u = users.find(usr => usr.id === targetId);
                            return u ? `${u.fullName || u.username}${u.tutorId ? ` (${u.tutorId})` : ''}` : '未知導師';
                          })()}
                        </h3>
                        <p className="text-[10px] font-black text-gray-400 uppercase mt-1">{selectedMonth} 考勤與出糧統計</p>
                      </div>
                   </div>
                </div>

                {(() => {
                  const targetId = isTutor ? user.id : selectedTutorId;
                  const tutorObj = tutorList.find(t => t.id === targetId);
                  if (!tutorObj) return null;
                  return (
                    <div className="px-8 py-4 bg-gray-50 dark:bg-dark-bg/60 border-b dark:border-dark-border flex flex-wrap items-center justify-between gap-4">
                      <div className="flex items-center gap-2 text-[11px] font-black">
                        <span className="px-3 py-1 rounded-xl bg-brand-blue/10 text-brand-blue border border-brand-blue/20">
                          上課: HK${tutorObj.teachingRate}/h
                        </span>
                        <span className="px-3 py-1 rounded-xl bg-brand-pink/10 text-brand-pink border border-brand-pink/20">
                          ADMIN: HK${tutorObj.adminRate}/h
                        </span>
                        <span className="px-3 py-1 rounded-xl bg-amber-500/10 text-amber-600 dark:text-amber-400 border border-amber-500/20">
                          雜務: HK$70/h (固定)
                        </span>
                      </div>
                      <div className="flex items-center gap-4 text-xs font-black">
                        <span className="text-gray-500">上課: {formatDuration(tutorObj.teachingMinutes)} (HK${Math.round(tutorObj.teachingPay)})</span>
                        <span className="text-gray-500">ADMIN: {formatDuration(tutorObj.adminMinutes)} (HK${Math.round(tutorObj.adminPay)})</span>
                        <span className="text-gray-500">雜務: {formatDuration(tutorObj.sundryMinutes)} (HK${Math.round(tutorObj.sundryPay)})</span>
                        <span className="text-sm font-black text-brand-blue bg-brand-blue/10 px-3.5 py-1.5 rounded-xl border border-brand-blue/30">
                          預計月度人工: HK$ {Math.round(tutorObj.totalPay).toLocaleString()}
                        </span>
                      </div>
                    </div>
                  );
                })()}

                <div className="overflow-x-auto">
                  <table className="w-full text-left">
                    <thead className="bg-gray-50/50 dark:bg-dark-bg/40 text-[10px] font-black text-gray-400 uppercase tracking-widest border-b-2 dark:border-dark-border">
                      <tr>
                        <th className="px-8 py-4">日期</th>
                        <th className="px-8 py-4">工作目的</th>
                        <th className="px-8 py-4 text-center">時薪類別 / 估算薪金</th>
                        <th className="px-8 py-4 text-center">結算簽到 (IN)</th>
                        <th className="px-8 py-4 text-center">簽到時間</th>
                        <th className="px-8 py-4 text-center">結算簽退 (OUT)</th>
                        <th className="px-8 py-4 text-center">簽退時間</th>
                        <th className="px-8 py-4 text-center">淨工時</th>
                        <th className="px-8 py-4 text-center">確認狀態</th>
                        {isManagement && <th className="px-8 py-4 text-right">管理操作</th>}
                      </tr>
                    </thead>
                    <tbody className="divide-y-2 divide-gray-100 dark:divide-dark-border">
                      {(() => {
                        const detailSessions = allSessions.filter(s => s.user_id === (isTutor ? user.id : selectedTutorId));
                        if (detailSessions.length === 0) {
                          return (
                            <tr>
                              <td colSpan={isManagement ? 10 : 9} className="py-20 text-center text-gray-400 dark:text-gray-500 italic font-black">本月此分頁目前尚無個人打卡紀錄</td>
                            </tr>
                          );
                        }
                        return detailSessions.map((session, idx) => {
                        const isVerified = !!session.in.verified_by;
                        const targetId = isTutor ? user.id : selectedTutorId;
                        const tutorObj = tutorList.find(t => t.id === targetId);
                        const tRate = tutorObj?.teachingRate || 0;
                        const aRate = tutorObj?.adminRate || 0;
                        const purpose = (session.in?.purpose || '').trim();
                        const purposeLower = purpose.toLowerCase();
                        let rate = tRate;
                        let label = '上課';
                        if (purposeLower.includes('admin') || purposeLower.includes('行政')) {
                          rate = aRate;
                          label = 'ADMIN';
                        } else if (purpose.includes('雜務') || purpose.includes('雜項') || purpose.includes('雜物')) {
                          rate = 70;
                          label = '雜務';
                        }
                        const pay = session.isComplete ? ((session.durationMinutes || 0) / 60) * rate : 0;

                        return (
                          <tr key={session.in.id || `my-att-sess-${session.in.timestamp}-${idx}`} className={`hover:bg-gray-50/30 transition-colors animate-in fade-in duration-500 ${isVerified ? 'bg-brand-teal/5' : ''}`}>
                            <td className="px-8 py-5 font-black text-gray-900 dark:text-white">
                              <div className="flex flex-col gap-1">
                                <span>{new Date(session.in.timestamp).toLocaleDateString('zh-HK')}</span>
                                {isLinkedBranch && (historyBranchTab === 'all' || (session.out && normalizeAttendanceBranchId(session.out.branch_id) !== normalizeAttendanceBranchId(session.in.branch_id))) && (
                                  <span className="inline-flex w-fit items-center gap-1 px-2 py-0.5 rounded-md text-[9px] font-black bg-brand-blue/10 text-brand-blue">
                                    {normalizeAttendanceBranchId(session.in.branch_id) === 'fortress-hill' ? fortressHillBranchLabel : mainBranchLabel}
                                    {session.out && normalizeAttendanceBranchId(session.out.branch_id) !== normalizeAttendanceBranchId(session.in.branch_id)
                                      ? ` → ${normalizeAttendanceBranchId(session.out.branch_id) === 'fortress-hill' ? fortressHillBranchLabel : mainBranchLabel}簽退`
                                      : ''}
                                  </span>
                                )}
                              </div>
                            </td>
                            <td className="px-8 py-5"><span className="px-3 py-1 bg-gray-100 dark:bg-dark-bg border rounded-lg text-[10px] font-black uppercase text-gray-400">{session.in.purpose}</span></td>
                            <td className="px-8 py-5 text-center">
                              <div className="flex flex-col items-center">
                                <span className="text-[10px] font-bold text-gray-400">{label} (${rate}/h)</span>
                                <span className="text-xs font-mono text-brand-blue font-black">
                                  {session.isComplete ? `HK$ ${Math.round(pay)}` : '---'}
                                </span>
                              </div>
                            </td>
                            <td className="px-8 py-5 text-center font-black text-brand-blue">
                              <span>{new Date(session.in.timestamp).toLocaleTimeString('zh-HK', { hour12: false, hour: '2-digit', minute: '2-digit' })}</span>
                            </td>
                            <td className="px-8 py-5 text-center font-black text-gray-400">
                              <span>{new Date(session.in.original_timestamp || session.in.timestamp).toLocaleTimeString('zh-HK', { hour12: false, hour: '2-digit', minute: '2-digit' })}</span>
                            </td>
                            <td className="px-8 py-5 text-center font-black text-brand-pink">
                              {session.out ? (
                                <span>{new Date(session.out.timestamp).toLocaleTimeString('zh-HK', { hour12: false, hour: '2-digit', minute: '2-digit' })}</span>
                              ) : (
                                <div className="flex flex-col items-center">
                                  <span className="text-gray-300 italic text-[10px]">未結算</span>
                                  {isManagement && (
                                    <button onClick={() => handleManualSignOut(session)} className="mt-1 px-2 py-1 bg-brand-pink/10 text-brand-pink rounded-md text-[9px] font-black uppercase hover:bg-brand-pink hover:text-white transition-all">手動簽退</button>
                                  )}
                                </div>
                              )}
                            </td>
                            <td className="px-10 py-5 text-center font-black text-gray-400">
                              {session.out ? (
                                <span>{new Date(session.out.original_timestamp || session.out.timestamp).toLocaleTimeString('zh-HK', { hour12: false, hour: '2-digit', minute: '2-digit' })}</span>
                              ) : (
                                <span className="text-gray-200">---</span>
                              )}
                            </td>
                            <td className="px-10 py-5 text-center font-black">{session.isComplete ? formatDuration(session.durationMinutes || 0) : <AlertTriangle className="w-5 h-5 text-brand-yellow mx-auto animate-pulse" />}</td>
                            <td className="px-10 py-5 text-center">
                              {isManagement ? (
                                <button 
                                  onClick={() => handleVerifySession(session, !isVerified)}
                                  className={`p-2 rounded-xl border-2 transition-all ${isVerified ? 'bg-brand-teal border-brand-teal text-white shadow-md' : 'bg-white dark:bg-dark-card border-gray-100 text-gray-300 hover:border-brand-teal/30'}`}
                                  title={isVerified ? `已由 ${session.in.verified_by} 於 ${new Date(session.in.verified_at!).toLocaleString('zh-HK')} 確認` : '點擊確認紀錄'}
                                >
                                  <ShieldCheck className="w-5 h-5" />
                                </button>
                              ) : (
                                <div className={`flex flex-col items-center ${isVerified ? 'text-brand-teal' : 'text-gray-200'}`}>
                                  <ShieldCheck className="w-5 h-5" />
                                  {isVerified && <span className="text-[8px] font-black mt-1 uppercase">Verified</span>}
                                </div>
                              )}
                            </td>
                          {isManagement && (
                            <td className="px-10 py-5 text-right min-w-[150px]">
                              <div className="flex items-center justify-end space-x-2">
                                <button onClick={() => handleEditLog(session.in)} className="p-2 text-gray-300 hover:text-brand-blue" title="編輯簽到時間/備註"><CalendarClock className="w-4 h-4" /></button>
                                {session.out && <button onClick={() => handleEditLog(session.out)} className="p-2 text-gray-300 hover:text-brand-pink" title="編輯簽退時間/備註"><CalendarClock className="w-4 h-4" /></button>}
                                <button onClick={() => handleDeleteLog(session.in, session.out)} className="p-2 text-gray-300 hover:text-red-500" title="刪除整組紀錄"><Trash2 className="w-4 h-4" /></button>
                              </div>
                            </td>
                          )}
                        </tr>
                        );
                      });
                      })()}
                    </tbody>
                  </table>
                </div>
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left">
                  <thead className="bg-gray-50/50 dark:bg-dark-bg/40 text-[10px] font-black text-gray-400 uppercase tracking-widest border-b-2 dark:border-dark-border">
                    <tr>
                      <th className="px-10 py-5">導師編號</th>
                      <th className="px-10 py-5">導師全名 (帳號)</th>
                      <th className="px-10 py-5">工作目的</th>
                      <th className="px-10 py-5 text-center">結算簽到</th>
                      <th className="px-10 py-5 text-center">簽到時間</th>
                      <th className="px-10 py-5 text-center">結算簽退</th>
                      <th className="px-10 py-5 text-center">簽退時間</th>
                      <th className="px-10 py-5 text-center">當前工時</th>
                      <th className="px-10 py-5 text-center">狀態</th>
                      <th className="px-10 py-5 text-center">確認</th>
                      {isManagement && <th className="px-10 py-5 text-right">操作</th>}
                    </tr>
                  </thead>
                  <tbody className="divide-y-2 divide-gray-100 dark:divide-dark-border">
                    {allSessions.length > 0 ? allSessions.map((session, idx) => {
                      const liveDur = session.isComplete ? (session.durationMinutes || 0) : calculateLiveDuration(session.in.timestamp);
                      const u = users.find(user => user.id === session.user_id);
                      const isVerified = !!session.in.verified_by;
                      return (
                        <tr key={session.in.id || `all-att-sess-${session.user_id}-${session.in.timestamp}-${idx}`} className={`hover:bg-gray-50/50 transition-colors group animate-in slide-in-from-left-2 duration-300 ${isVerified ? 'bg-brand-teal/5' : ''}`}>
                          <td className="px-10 py-5"><span className="font-mono text-[10px] font-black text-brand-blue">{u?.tutorId || '---'}</span></td>
                          <td className="px-10 py-5">
                            <div className="flex flex-col">
                              <span className="font-black text-gray-900 dark:text-white leading-tight">{u?.fullName || session.username}</span>
                              {u?.fullName && <span className="text-[9px] text-gray-400 font-bold">@{session.username}</span>}
                            </div>
                          </td>
                          <td className="px-10 py-5">
                            <div className="flex flex-col items-start gap-1">
                              <span className="px-2 py-0.5 rounded-lg text-[10px] font-black uppercase bg-gray-100 dark:bg-dark-bg text-gray-400 border dark:border-dark-border">{session.in.purpose}</span>
                              {isLinkedBranch && (historyBranchTab === 'all' || (session.out && normalizeAttendanceBranchId(session.out.branch_id) !== normalizeAttendanceBranchId(session.in.branch_id))) && (
                                <span className="px-2 py-0.5 rounded-md text-[9px] font-black bg-brand-blue/10 text-brand-blue">
                                  {normalizeAttendanceBranchId(session.in.branch_id) === 'fortress-hill' ? fortressHillBranchLabel : mainBranchLabel}
                                  {session.out && normalizeAttendanceBranchId(session.out.branch_id) !== normalizeAttendanceBranchId(session.in.branch_id)
                                    ? ` → ${normalizeAttendanceBranchId(session.out.branch_id) === 'fortress-hill' ? fortressHillBranchLabel : mainBranchLabel}簽退`
                                    : ''}
                                </span>
                              )}
                            </div>
                          </td>
                          <td className="px-10 py-5 text-center font-black text-brand-blue tabular-nums">
                            <span>{new Date(session.in.timestamp).toLocaleTimeString('zh-HK', { hour12: false, hour: '2-digit', minute: '2-digit' })}</span>
                          </td>
                          <td className="px-10 py-5 text-center font-black text-gray-400 tabular-nums">
                            <span>{new Date(session.in.original_timestamp || session.in.timestamp).toLocaleTimeString('zh-HK', { hour12: false, hour: '2-digit', minute: '2-digit' })}</span>
                          </td>
                          <td className="px-10 py-5 text-center font-black text-brand-pink tabular-nums">
                            {session.out ? (
                              <span>{new Date(session.out.timestamp).toLocaleTimeString('zh-HK', { hour12: false, hour: '2-digit', minute: '2-digit' })}</span>
                            ) : (
                              <div className="flex flex-col items-center">
                                <span className="flex items-center justify-center space-x-1 text-gray-300 animate-pulse italic">
                                  <LogOut className="w-3 h-3" />
                                  <span>工作中</span>
                                </span>
                                {isManagement && (
                                  <button onClick={() => handleManualSignOut(session)} className="mt-1 px-2 py-0.5 bg-brand-pink/10 text-brand-pink rounded-md text-[8px] font-black uppercase border border-brand-pink/20 hover:bg-brand-pink hover:text-white transition-all">手動簽退</button>
                                )}
                              </div>
                            )}
                          </td>
                          <td className="px-10 py-5 text-center font-black text-gray-400 tabular-nums">
                            {session.out ? (
                              <span>{new Date(session.out.original_timestamp || session.out.timestamp).toLocaleTimeString('zh-HK', { hour12: false, hour: '2-digit', minute: '2-digit' })}</span>
                            ) : (
                              <span className="text-gray-200">---</span>
                            )}
                          </td>
                          <td className="px-10 py-5 text-center">
                            <span className={`text-sm font-black tabular-nums ${!session.isComplete ? 'text-brand-teal' : 'text-gray-400'}`}>
                              {formatDuration(liveDur)}
                            </span>
                          </td>
                          <td className="px-10 py-5 text-center">
                            <div className={`px-2 py-0.5 rounded-lg text-[8px] font-black uppercase border inline-block ${session.isComplete ? 'bg-gray-100 text-gray-400' : 'bg-brand-teal/10 text-brand-teal border-brand-teal/20 animate-pulse'}`}>
                              {session.isComplete ? '已結算' : '工作中'}
                            </div>
                          </td>
                          <td className="px-10 py-5 text-center">
                            {isManagement ? (
                              <button 
                                onClick={() => handleVerifySession(session, !isVerified)}
                                className={`p-2 rounded-xl border-2 transition-all ${isVerified ? 'bg-brand-teal border-brand-teal text-white shadow-md' : 'bg-white dark:bg-dark-card border-gray-100 text-gray-300 hover:border-brand-teal/30'}`}
                                title={isVerified ? `已由 ${session.in.verified_by} 於 ${new Date(session.in.verified_at!).toLocaleString('zh-HK')} 確認` : '點擊確認紀錄'}
                              >
                                <ShieldCheck className="w-5 h-5" />
                              </button>
                            ) : (
                              <div className={`p-2 rounded-xl ${isVerified ? 'text-brand-teal' : 'text-gray-200'}`}>
                                <ShieldCheck className="w-5 h-5" />
                              </div>
                            )}
                          </td>
                          {isManagement && (
                            <td className="px-10 py-5 text-right">
                               <div className="flex items-center justify-end space-x-1">
                                 <button onClick={() => handleEditLog(session.in)} className="p-2 text-gray-300 hover:text-brand-blue" title="編輯簽到"><CalendarClock className="w-4 h-4" /></button>
                                 {session.out && <button onClick={() => handleEditLog(session.out)} className="p-2 text-gray-300 hover:text-brand-pink" title="編輯簽退"><CalendarClock className="w-4 h-4" /></button>}
                                 <button onClick={() => handleDeleteLog(session.in, session.out)} className="p-2 text-gray-300 hover:text-red-500" title="刪除整段"><Trash2 className="w-4 h-4" /></button>
                               </div>
                            </td>
                          )}
                        </tr>
                      );
                    }) : (
                      <tr>
                        <td colSpan={isManagement ? 11 : 10} className="py-24 text-center text-gray-300 italic font-black uppercase">本日目前尚無數據</td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};

export default Attendance;
