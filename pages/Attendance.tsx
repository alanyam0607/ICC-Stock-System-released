
import React, { useState, useEffect, useRef, useMemo } from 'react';
import { 
  Camera, 
  UserCheck, 
  History, 
  QrCode, 
  AlertCircle, 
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
  User as UserIcon,
  LayoutList,
  Download,
  Coffee,
  Edit3,
  VideoOff,
  Trash2,
  Edit2
} from 'lucide-react';
import { Html5QrcodeScanner } from 'html5-qrcode';
import { QRCodeSVG } from 'qrcode.react';
import { User, UserRole, Branch } from '../types';
import { APP_LOGO } from '../constants';
import { supabase, handleSupabaseError } from '../supabase';

interface AttendanceLog {
  id: string;
  user_id: string;
  username: string;
  branch_id: string;
  type: 'IN' | 'OUT';
  purpose: string;
  timestamp: string;
  lunch_minutes?: number;
}

interface WorkSession {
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
}

const Attendance: React.FC<AttendanceProps> = ({ user, branch, notify, showModal, branches }) => {
  const isTerminal = user.role === UserRole.TERMINAL;
  const isTutor = user.role === UserRole.TUTOR;
  const isMaster = user.role === UserRole.MASTER;
  const isAdmin = user.role === UserRole.ADMIN;
  const isManagement = isMaster || isAdmin;

  const [activeTab, setActiveTab] = useState<'scanner' | 'qr' | 'history'>(isTerminal ? 'scanner' : 'qr');
  const [viewMode, setViewMode] = useState<'daily' | 'monthly'>(isTerminal ? 'daily' : 'monthly');
  const [selectedTutorId, setSelectedTutorId] = useState<string | 'all'>('all');
  const [logs, setLogs] = useState<AttendanceLog[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  
  const [selectedDate, setSelectedDate] = useState(new Date().toISOString().split('T')[0]);
  const [selectedMonth, setSelectedMonth] = useState(new Date().toISOString().slice(0, 7));

  const [scannedUser, setScannedUser] = useState<{ userId: string, username: string, currentStatus: 'IN' | 'OUT', lastInTime?: string, lastPurpose?: string } | null>(null);
  const [lunchDeduction, setLunchDeduction] = useState<number>(0);
  const [isProcessing, setIsProcessing] = useState(false);
  const [isScannerActive, setIsScannerActive] = useState(false);
  const scannerRef = useRef<Html5QrcodeScanner | null>(null);
  const [currentTime, setCurrentTime] = useState(new Date());

  const fetchLogs = async () => {
    setIsLoading(true);
    let query = supabase.from('attendance_logs').select('*');
    if (viewMode === 'daily') {
      const start = `${selectedDate}T00:00:00Z`;
      const end = `${selectedDate}T23:59:59Z`;
      query = query.gte('timestamp', start).lte('timestamp', end);
    } else {
      const start = `${selectedMonth}-01T00:00:00Z`;
      const nextMonth = new Date(selectedMonth);
      nextMonth.setMonth(nextMonth.getMonth() + 1);
      query = query.gte('timestamp', start).lt('timestamp', nextMonth.toISOString());
    }
    
    if (isMaster) {
      // Master 可以在對帳中心看到所有分校數據，或者針對當前 viewingBranchId
      // 這裡維持原邏輯，或是如果需要看全港數據則不加過濾
    } else if (isAdmin || isTerminal) { 
      query = query.eq('branch_id', branch.id); 
    } else { 
      query = query.eq('user_id', user.id); 
    }
    
    const { data, error } = await query.order('timestamp', { ascending: true });
    if (error) handleSupabaseError(error, notify);
    else setLogs(data || []);
    setIsLoading(false);
  };

  useEffect(() => {
    fetchLogs();
  }, [selectedDate, selectedMonth, viewMode, branch.id]);

  useEffect(() => {
    if (activeTab === 'qr' && isTutor) {
      const timer = setInterval(() => setCurrentTime(new Date()), 1000);
      return () => clearInterval(timer);
    }
  }, [activeTab, isTutor]);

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
    if (isProcessing) return;
    try {
      const data = JSON.parse(decodedText);
      if (Math.abs(Date.now() - data.timestamp) > 60000) {
        notify("簽到碼已過時，請導師刷新 QR Code", "error");
        return;
      }
      const { data: lastLog } = await supabase.from('attendance_logs').select('type, timestamp, purpose').eq('user_id', data.userId).order('timestamp', { ascending: false }).limit(1);
      const status = (lastLog && lastLog[0]?.type === 'IN') ? 'IN' : 'OUT';
      setScannedUser({ 
        userId: data.userId, 
        username: data.username, 
        currentStatus: status, 
        lastInTime: status === 'IN' ? lastLog[0].timestamp : undefined,
        lastPurpose: status === 'IN' ? lastLog[0].purpose : undefined
      });
      setLunchDeduction(0);
      stopScanner();
    } catch (e) { notify("無效的簽到碼", "error"); }
  };

  const handleAttendance = async (purpose: string) => {
    if (!scannedUser) return;
    setIsProcessing(true);
    try {
      const nextType = scannedUser.currentStatus === 'IN' ? 'OUT' : 'IN';
      const newLog: any = { 
        user_id: scannedUser.userId, 
        username: scannedUser.username, 
        branch_id: branch.id, 
        type: nextType, 
        purpose, 
        timestamp: new Date().toISOString() 
      };
      
      if (nextType === 'OUT') {
        newLog.lunch_minutes = lunchDeduction;
        newLog.purpose = `簽退 (${scannedUser.lastPurpose || '未知'})`;
      }
      
      const { error } = await supabase.from('attendance_logs').insert([newLog]);
      if (error) handleSupabaseError(error, notify);
      else {
        notify(`${scannedUser.username} ${nextType === 'IN' ? '簽到' : '簽退'}成功${lunchDeduction > 0 ? ` (已扣除 ${lunchDeduction}min 午膳)` : ''}`, "success");
        fetchLogs();
        resetUI();
      }
    } catch (err) { notify("操作失敗", "error"); } 
    finally { setIsProcessing(false); }
  };

  // Master 刪除紀錄
  const handleDeleteLog = (logId: string, username: string) => {
    if (!isMaster) return;
    showModal({
      title: "刪除考勤紀錄",
      message: `確定要永久刪除「${username}」的這筆考勤紀錄嗎？這可能會影響工時計算。`,
      confirmLabel: "確認刪除",
      onConfirm: async () => {
        const { error } = await supabase.from('attendance_logs').delete().eq('id', logId);
        if (!handleSupabaseError(error, notify)) {
          notify("紀錄已成功刪除", "success");
          fetchLogs();
        }
      }
    });
  };

  // Master 修改紀錄
  const handleEditLog = (log: AttendanceLog) => {
    if (!isMaster) return;
    showModal({
      title: "修改考勤資料",
      message: `正在編輯「${log.username}」於 ${new Date(log.timestamp).toLocaleTimeString()} 的紀錄：`,
      fields: [
        { id: 'purpose', label: '工作目的 / 備註', type: 'text', defaultValue: log.purpose },
        { id: 'type', label: '紀錄類型', type: 'select', options: [{value:'IN', label:'簽到 (IN)'}, {value:'OUT', label:'簽退 (OUT)'}], defaultValue: log.type },
        { id: 'lunch_minutes', label: '午餐扣除 (分鐘)', type: 'number', defaultValue: log.lunch_minutes?.toString() || '0' }
      ],
      confirmLabel: "儲存變更",
      onConfirm: async (vals: any) => {
        const { purpose, type, lunch_minutes } = vals;
        const { error } = await supabase.from('attendance_logs').update({
          purpose: purpose || log.purpose,
          type: type || log.type,
          lunch_minutes: parseInt(lunch_minutes) || 0
        }).eq('id', log.id);

        if (!handleSupabaseError(error, notify)) {
          notify("考勤紀錄已更新", "success");
          fetchLogs();
        }
      }
    });
  };

  const resetUI = () => {
    setScannedUser(null);
    setLunchDeduction(0);
    setIsScannerActive(false);
  };

  const tutorSessionsMap = useMemo(() => {
    const map: Record<string, { username: string, sessions: WorkSession[] }> = {};
    const sortedLogs = [...logs].sort((a, b) => new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime());
    sortedLogs.forEach(log => {
      if (!map[log.user_id]) map[log.user_id] = { username: log.username, sessions: [] };
      const tutorData = map[log.user_id];
      const lastSession = tutorData.sessions[tutorData.sessions.length - 1];
      if (log.type === 'IN') {
        tutorData.sessions.push({ in: log, isComplete: false, lunchMinutes: 0 });
      } else {
        if (lastSession && !lastSession.isComplete) {
          lastSession.out = log; lastSession.isComplete = true; lastSession.lunchMinutes = log.lunch_minutes || 0;
          const start = new Date(lastSession.in.timestamp); const end = new Date(log.timestamp);
          const totalMins = Math.floor((end.getTime() - start.getTime()) / 60000);
          lastSession.durationMinutes = Math.max(0, totalMins - lastSession.lunchMinutes);
        } else {
          tutorData.sessions.push({ in: log, isComplete: false, lunchMinutes: 0 }); 
        }
      }
    });
    return map;
  }, [logs]);

  const tutorList = useMemo(() => {
    const entries = Object.entries(tutorSessionsMap) as [string, { username: string, sessions: WorkSession[] }][];
    return entries.map(([id, data]) => ({
      id, username: data.username, totalMinutes: data.sessions.reduce((sum, s) => sum + (s.durationMinutes || 0), 0),
      sessionCount: data.sessions.length, incompleteCount: data.sessions.filter(s => !s.isComplete).length
    })).sort((a, b) => b.totalMinutes - a.totalMinutes);
  }, [tutorSessionsMap]);

  const dynamicQrValue = useMemo(() => JSON.stringify({ userId: user.id, username: user.username, timestamp: currentTime.getTime() }), [currentTime, user.id, user.username]);

  const formatDuration = (mins: number) => {
    const h = Math.floor(mins / 60); const m = mins % 60;
    return h > 0 ? `${h}h ${m}m` : `${m}m`;
  };

  const handleExportCSV = () => {
    let headers: string[] = []; let rows: string[][] = []; let filename = `Attendance_${new Date().getTime()}.csv`;
    if (viewMode === 'daily') {
      filename = `Daily_Attendance_${selectedDate}.csv`;
      headers = ["時間", "導師姓名", "類型", "目的", "午餐扣除(分)", "分校"];
      rows = logs.map(log => [new Date(log.timestamp).toLocaleTimeString('zh-HK', { hour12: false }), log.username, log.type === 'IN' ? '簽到' : '簽退', log.purpose, (log.lunch_minutes || 0).toString(), branches.find(b => b.id === log.branch_id)?.name || log.branch_id]);
    } else if (selectedTutorId === 'all' && isManagement) {
      filename = `Monthly_Summary_${selectedMonth}.csv`;
      headers = ["導師姓名", "總對數", "異常次數", "本月淨工時"];
      rows = tutorList.map(t => [t.username, t.sessionCount.toString(), t.incompleteCount.toString(), formatDuration(t.totalMinutes)]);
    } else {
      const targetId = isTutor ? user.id : selectedTutorId; const targetData = tutorSessionsMap[targetId];
      if (!targetData) return notify("無可匯出數據", "error");
      filename = `Attendance_Detail_${targetData.username}_${selectedMonth}.csv`;
      headers = ["導師姓名", "日期", "目的", "簽到時間", "簽退時間", "午餐扣除", "淨工時", "分校"];
      rows = targetData.sessions.map(s => [
        targetData.username,
        new Date(s.in.timestamp).toLocaleDateString('zh-HK'), 
        s.in.purpose, 
        new Date(s.in.timestamp).toLocaleTimeString('zh-HK', { hour12: false, hour: '2-digit', minute: '2-digit' }), 
        s.out ? new Date(s.out.timestamp).toLocaleTimeString('zh-HK', { hour12: false, hour: '2-digit', minute: '2-digit' }) : "遺失簽退", 
        s.lunchMinutes > 0 ? `${s.lunchMinutes}m` : "無", 
        s.isComplete ? formatDuration(s.durationMinutes || 0) : "異常", 
        branches.find(b => b.id === s.in.branch_id)?.name || ""
      ]);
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

  const renderDateSelector = () => {
    const dates = []; for (let i = -6; i <= 0; i++) { const d = new Date(); d.setDate(d.getDate() + i); dates.push(d.toISOString().split('T')[0]); }
    return (
      <div className="flex items-center space-x-2 overflow-x-auto pb-2 custom-scrollbar no-scrollbar">
        {dates.map(d => (
          <button key={d} onClick={() => setSelectedDate(d)} className={`px-4 py-2 rounded-xl text-[10px] font-black uppercase tracking-widest whitespace-nowrap transition-all border-2 ${selectedDate === d ? 'bg-brand-blue border-brand-blue text-white shadow-lg' : 'bg-white dark:bg-dark-card border-transparent text-gray-400 hover:text-gray-600'}`}>
            {d === new Date().toISOString().split('T')[0] ? '今天' : d.slice(5)}
          </button>
        ))}
      </div>
    );
  };

  return (
    <div className="space-y-6 animate-in fade-in duration-700 pb-20">
      <style>{`
        #reader { border: none !important; }
        #reader video { border-radius: 2rem !important; }
        .no-scrollbar::-webkit-scrollbar { display: none; }
        .scanner-container { position: relative; overflow: hidden; }
        .scanner-line {
          position: absolute;
          top: 0; left: 0; right: 0; height: 2px;
          background: linear-gradient(to right, transparent, #ee88a2, transparent);
          box-shadow: 0 0 15px #ee88a2;
          z-index: 10;
          animation: scan-move 3s infinite linear;
        }
        @keyframes scan-move { 0% { top: 10%; } 100% { top: 90%; } }
        .radar-wave {
          position: absolute;
          width: 100%;
          height: 100%;
          border-radius: inherit;
          background: #01abd5;
          opacity: 0.4;
          animation: radar 2s infinite ease-out;
        }
        @keyframes radar { 0% { transform: scale(1); opacity: 0.4; } 100% { transform: scale(1.8); opacity: 0; } }
      `}</style>

      <div className="flex bg-white dark:bg-dark-card rounded-[2rem] border-2 dark:border-dark-border shadow-xl p-1.5 transition-all max-w-2xl mx-auto">
        {(isTerminal || isManagement) && (
          <button onClick={() => { setActiveTab('scanner'); resetUI(); }} className={`flex-1 py-4 font-black text-xs flex items-center justify-center space-x-2 rounded-[1.2rem] transition-all ${activeTab === 'scanner' ? 'bg-brand-blue text-white shadow-lg' : 'text-gray-400 hover:bg-gray-50'}`}>
            <Camera className="w-4 h-4" /><span>掃描簽到</span>
          </button>
        )}
        {isTutor && (
          <button onClick={() => setActiveTab('qr')} className={`flex-1 py-4 font-black text-xs flex items-center justify-center space-x-2 rounded-[1.2rem] transition-all ${activeTab === 'qr' ? 'bg-brand-pink text-white shadow-lg' : 'text-gray-400 hover:bg-gray-50'}`}>
            <QrCode className="w-4 h-4" /><span>我的簽到碼</span>
          </button>
        )}
        <button onClick={() => { setActiveTab('history'); fetchLogs(); }} className={`flex-1 py-4 font-black text-xs flex items-center justify-center space-x-2 rounded-[1.2rem] transition-all ${activeTab === 'history' ? 'bg-brand-teal text-white shadow-lg' : 'text-gray-400 hover:bg-gray-50'}`}>
          <History className="w-4 h-4" /><span>對帳中心</span>
        </button>
      </div>

      {activeTab === 'scanner' && (isTerminal || isManagement) && (
        <div className="max-w-2xl mx-auto">
          {!scannedUser ? (
            /* 掃描狀態 */
            <div className="bg-white dark:bg-dark-card p-10 rounded-[3.5rem] border-2 dark:border-dark-border shadow-2xl text-center space-y-10 animate-in fade-in duration-300">
                <div className="flex flex-col items-center">
                   <div className="w-20 h-20 bg-brand-blue/10 text-brand-blue rounded-3xl flex items-center justify-center mb-5 shadow-inner">
                      <Camera className="w-10 h-10" />
                   </div>
                   <h2 className="text-2xl font-black text-gray-900 dark:text-gray-100 tracking-tight uppercase">Terminal Scanner</h2>
                   <p className="text-[10px] font-black text-gray-400 uppercase tracking-[0.3em] mt-3">請開啟相機以識別導師簽到碼</p>
                </div>
                
                <div className="mx-auto max-w-sm rounded-[2.5rem] overflow-hidden border-8 border-gray-50 dark:border-dark-bg relative shadow-inner scanner-container min-h-[300px] flex flex-col items-center justify-center bg-gray-50 dark:bg-dark-bg/50">
                  {isScannerActive ? (
                    <>
                      <div className="scanner-line"></div>
                      <div id="reader" className="w-full"></div>
                      <button 
                        onClick={stopScanner}
                        className="absolute bottom-4 left-1/2 -translate-x-1/2 z-20 px-4 py-2 bg-gray-900/60 backdrop-blur-md text-white rounded-xl text-[10px] font-black uppercase tracking-widest flex items-center space-x-2 hover:bg-brand-pink transition-all"
                      >
                        <VideoOff className="w-3 h-3" />
                        <span>停止相機</span>
                      </button>
                    </>
                  ) : (
                    <div className="space-y-6 flex flex-col items-center animate-in zoom-in duration-500">
                      <div className="relative">
                        <div className="radar-wave"></div>
                        <button 
                          onClick={startScanner}
                          className="relative z-10 w-24 h-24 bg-brand-blue text-white rounded-full flex items-center justify-center shadow-2xl hover:scale-110 active:scale-95 transition-all"
                        >
                          <Zap className="w-10 h-10" />
                        </button>
                      </div>
                      <button 
                        onClick={startScanner}
                        className="px-8 py-4 bg-brand-blue text-white rounded-[1.5rem] font-black text-sm uppercase tracking-widest shadow-xl hover:bg-brand-blue/90 transition-all active:scale-95"
                      >
                        點擊開啟相機 (Request Camera)
                      </button>
                    </div>
                  )}
                </div>
                
                <div className="pt-2 px-6 flex items-start space-x-3 text-left">
                  <ShieldCheck className="w-5 h-5 text-brand-teal shrink-0 mt-0.5" />
                  <p className="text-[10px] font-bold text-gray-400 leading-relaxed uppercase">安全提示：本系統不會儲存或上傳任何影像，僅用於即時 QR Code 算力識別。相機將在識別成功後自動關閉。</p>
                </div>
            </div>
          ) : (
            /* 操作狀態 */
            <div className="bg-white dark:bg-dark-card p-8 rounded-[3.5rem] border-2 dark:border-dark-border shadow-2xl space-y-8 animate-in zoom-in duration-500">
                <div className="flex flex-col items-center text-center">
                  <div className={`w-24 h-24 rounded-[2rem] flex items-center justify-center text-white shadow-2xl mb-5 transform ${scannedUser.currentStatus === 'IN' ? 'bg-brand-pink rotate-3' : 'bg-brand-teal -rotate-3'}`}>
                    {scannedUser.currentStatus === 'IN' ? <LogOut className="w-12 h-12" /> : <UserCheck className="w-12 h-12" />}
                  </div>
                  <h3 className="text-3xl font-black text-gray-900 dark:text-white tracking-tight">導師：{scannedUser.username}</h3>
                  <div className="mt-2 flex items-center space-x-2">
                    <div className="px-4 py-1.5 bg-gray-100 dark:bg-dark-bg rounded-full text-[10px] font-black text-gray-400 uppercase tracking-widest border">
                      {scannedUser.currentStatus === 'IN' ? '目前狀態：已在崗' : '目前狀態：已離崗'}
                    </div>
                    {scannedUser.lastInTime && (
                      <div className="px-4 py-1.5 bg-brand-blue/10 text-brand-blue rounded-full text-[10px] font-black uppercase border border-brand-blue/20">
                        簽到時間: {new Date(scannedUser.lastInTime).toLocaleTimeString('zh-HK', { hour12: false, hour: '2-digit', minute: '2-digit' })}
                      </div>
                    )}
                  </div>
                </div>

                {scannedUser.currentStatus === 'IN' ? (
                  /* 簽退模式：顯示午餐扣除 + 單一確認按鈕 */
                  <div className="space-y-8 animate-in slide-in-from-bottom-4">
                    <div className="bg-brand-yellow/5 p-8 rounded-[2.5rem] border-2 border-brand-yellow/20 space-y-6">
                      <p className="text-xs font-black text-gray-500 uppercase tracking-widest flex items-center justify-center">
                        <Coffee className="w-5 h-5 mr-2 text-brand-yellow" /> 午餐時間扣除 (選填)
                      </p>
                      
                      <div className="grid grid-cols-3 gap-3">
                        {[
                          { label: '無扣除', val: 0 },
                          { label: '1 小時', val: 60 },
                          { label: '2 小時', val: 120 }
                        ].map(deduct => (
                          <button 
                            key={deduct.val} 
                            onClick={() => setLunchDeduction(deduct.val)}
                            className={`py-4 rounded-2xl text-[10px] font-black uppercase transition-all border-2 ${lunchDeduction === deduct.val ? 'bg-brand-yellow border-brand-yellow text-gray-900 shadow-md scale-105' : 'bg-white dark:bg-dark-bg border-gray-100 dark:border-dark-border text-gray-400'}`}
                          >
                            {deduct.label}
                          </button>
                        ))}
                      </div>

                      <div className="pt-4 border-t border-brand-yellow/10">
                        <div className="flex items-center justify-between bg-white dark:bg-dark-bg p-3 rounded-2xl border-2 border-dashed border-brand-yellow/30">
                           <div className="flex items-center space-x-3 ml-2">
                              <Edit3 className="w-4 h-4 text-brand-yellow" />
                              <span className="text-[10px] font-black text-gray-400 uppercase">自定義扣除</span>
                           </div>
                           <div className="flex items-center space-x-2 mr-2">
                             <input 
                                type="number" 
                                className="w-20 bg-transparent text-right font-black text-lg outline-none text-brand-yellow" 
                                value={lunchDeduction} 
                                onFocus={(e) => e.target.select()}
                                onChange={(e) => setLunchDeduction(Math.max(0, parseInt(e.target.value) || 0))} 
                             />
                             <span className="text-[10px] font-black text-gray-400 uppercase">分鐘</span>
                           </div>
                        </div>
                        <p className="text-[10px] font-bold text-brand-yellow/80 italic mt-3 text-center">系統將從本次工作總時數中扣除 {Math.floor(lunchDeduction/60)}h {lunchDeduction%60}m</p>
                      </div>
                    </div>
                    
                    <button 
                      onClick={() => handleAttendance('簽退')} 
                      className="w-full py-6 bg-brand-blue text-white rounded-[2rem] font-black text-lg shadow-xl hover:bg-brand-blue/90 transition-all transform active:scale-95 flex items-center justify-center space-x-3"
                    >
                      <LogOut className="w-6 h-6" />
                      <span>確認簽退 (Confirm Clock-out)</span>
                    </button>
                  </div>
                ) : (
                  /* 簽到模式：選擇工作目的 */
                  <div className="space-y-4 animate-in slide-in-from-bottom-4">
                    <p className="text-xs font-black text-gray-400 uppercase tracking-widest text-center">請選擇本次工作目的以開始簽到</p>
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
                      {purposes.map(p => (
                        <button key={p.name} onClick={() => handleAttendance(p.name)} className="group flex flex-col items-center space-y-3 p-5 bg-gray-50/50 dark:bg-dark-bg/50 border-2 border-transparent hover:border-brand-blue hover:bg-white dark:hover:bg-dark-card rounded-[2rem] transition-all shadow-sm hover:shadow-xl hover:-translate-y-1">
                          <div className={`p-3 rounded-xl ${p.color} text-white group-hover:scale-110 transition-transform shadow-md`}><p.icon className="w-6 h-6" /></div>
                          <span className="font-black text-xs text-gray-700 dark:text-gray-300 tracking-tight">{p.name}</span>
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                <button onClick={resetUI} className="px-8 py-3.5 bg-gray-900 dark:bg-gray-100 dark:text-gray-900 text-white rounded-xl font-black text-[10px] uppercase tracking-widest hover:bg-red-500 hover:text-white transition-all shadow-lg active:scale-95 flex items-center mx-auto"><X className="w-3.5 h-3.5 mr-2" /> 取消操作</button>
            </div>
          )}
        </div>
      )}

      {activeTab === 'qr' && isTutor && (
        <div className="max-w-xl mx-auto">
          <div className="bg-white dark:bg-dark-card p-10 rounded-[4rem] border-2 border-brand-pink/20 shadow-2xl flex flex-col items-center space-y-10 relative overflow-hidden">
            <div className="absolute top-0 left-0 w-full h-2.5 bg-gradient-to-r from-brand-pink via-brand-yellow to-brand-teal"></div>
            <div className="text-center space-y-3">
              <h2 className="text-3xl font-black text-gray-900 dark:text-gray-100 tracking-tight">我的簽到碼</h2>
              <p className="text-gray-400 font-bold flex items-center justify-center text-sm"><Clock className="w-4 h-4 mr-2 text-brand-pink" /> 每分鐘自動更新</p>
            </div>
            <div className="relative p-10 bg-white rounded-[4rem] shadow-2xl border-[16px] border-gray-50 flex items-center justify-center animate-in zoom-in duration-700">
                <QRCodeSVG value={dynamicQrValue} size={240} level="H" includeMargin={false} fgColor="#1e293b" />
                <div className="absolute inset-0 flex items-center justify-center">
                    <div className="bg-white p-3 rounded-3xl shadow-xl border-4 border-gray-50 flex items-center justify-center">
                        <img src={APP_LOGO} alt="IC" className="w-10 h-10 object-contain" />
                    </div>
                </div>
            </div>
            <div className="grid grid-cols-2 gap-4 w-full">
              <div className="bg-gray-50 dark:bg-dark-bg/50 p-5 rounded-3xl border text-center">
                 <p className="text-[9px] font-black text-gray-400 uppercase tracking-widest mb-1.5">目前時間</p>
                 <p className="text-2xl font-black tabular-nums">{currentTime.toLocaleTimeString('zh-HK', { hour12: false })}</p>
              </div>
              <div className="bg-gray-50 dark:bg-dark-bg/50 p-5 rounded-3xl border text-center">
                 <p className="text-[9px] font-black text-gray-400 uppercase tracking-widest mb-1.5">簽到分校</p>
                 <p className="text-sm font-black text-brand-pink truncate px-2">{branch.name}</p>
              </div>
            </div>
          </div>
        </div>
      )}

      {activeTab === 'history' && (
        <div className="max-w-6xl mx-auto space-y-6">
          <div className="bg-white dark:bg-dark-card p-6 rounded-[2.5rem] border-2 dark:border-dark-border shadow-xl flex flex-col md:flex-row md:items-center justify-between gap-6">
            <div className="flex flex-wrap items-center gap-4">
               <div className="flex bg-gray-100 dark:bg-dark-bg p-1.5 rounded-2xl">
                 <button onClick={() => setViewMode('daily')} className={`px-6 py-2 rounded-xl text-[10px] font-black uppercase tracking-widest transition-all ${viewMode === 'daily' ? 'bg-white dark:bg-dark-card text-brand-blue shadow-md' : 'text-gray-400'}`}>日檢視</button>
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
              <button onClick={handleExportCSV} className="px-6 py-3 bg-white dark:bg-dark-bg border-2 border-brand-teal/30 text-brand-teal rounded-xl text-[10px] font-black uppercase tracking-widest flex items-center gap-2 shadow-md hover:bg-brand-teal hover:text-white transition-all"><Download className="w-4 h-4" /> 匯出 CSV</button>
              <button onClick={fetchLogs} className="px-6 py-3 bg-gray-900 dark:bg-gray-100 dark:text-gray-900 text-white rounded-xl text-[10px] font-black uppercase tracking-widest flex items-center gap-2 shadow-lg"><RefreshCw className={`w-4 h-4 ${isLoading ? 'animate-spin' : ''}`} /> 刷新</button>
            </div>
          </div>

          {viewMode === 'monthly' && isManagement && (
            <div className="bg-white dark:bg-dark-card p-3 rounded-[2.5rem] border-2 dark:border-dark-border shadow-xl">
               <div className="flex items-center space-x-2 overflow-x-auto pb-1 custom-scrollbar no-scrollbar">
                  <button onClick={() => setSelectedTutorId('all')} className={`px-6 py-3 rounded-2xl text-[10px] font-black uppercase tracking-widest transition-all whitespace-nowrap flex items-center space-x-2 ${selectedTutorId === 'all' ? 'bg-brand-teal text-white shadow-lg scale-105' : 'text-gray-400 hover:bg-gray-50'}`}>
                    <LayoutList className="w-4 h-4" /><span>薪酬總覽</span>
                  </button>
                  {tutorList.map(t => (
                    <button key={t.id} onClick={() => setSelectedTutorId(t.id)} className={`px-6 py-3 rounded-2xl text-[10px] font-black uppercase tracking-widest transition-all whitespace-nowrap flex items-center space-x-2 ${selectedTutorId === t.id ? 'bg-brand-blue text-white shadow-lg scale-105' : 'text-gray-400 hover:bg-gray-50'}`}>
                      <UserIcon className="w-4 h-4" /><span>{t.username}</span>
                      {t.incompleteCount > 0 && <AlertTriangle className="w-3 h-3 text-brand-yellow animate-pulse" />}
                    </button>
                  ))}
               </div>
            </div>
          )}

          <div className="bg-white dark:bg-dark-card rounded-[3rem] border-2 dark:border-dark-border shadow-2xl overflow-hidden animate-in slide-in-from-bottom-6">
            {viewMode === 'monthly' && isManagement && selectedTutorId === 'all' ? (
              <div className="overflow-x-auto">
                <table className="w-full text-left">
                  <thead className="bg-gray-50/50 dark:bg-dark-bg/40 text-[10px] font-black text-gray-400 uppercase tracking-widest border-b-2 dark:border-dark-border">
                    <tr>
                      <th className="px-10 py-5">導師姓名</th>
                      <th className="px-10 py-5 text-center">總簽到對數</th>
                      <th className="px-10 py-5 text-center">異常狀態</th>
                      <th className="px-10 py-5 text-center">本月預計總工時</th>
                      <th className="px-10 py-5 text-right">操作</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y-2 divide-gray-100 dark:divide-dark-border">
                    {tutorList.map(t => (
                      <tr key={t.id} className="group hover:bg-gray-50/50 transition-colors">
                        <td className="px-10 py-6">
                          <div className="flex items-center space-x-3">
                            <div className="w-10 h-10 rounded-xl bg-brand-blue/10 text-brand-blue flex items-center justify-center font-black">{t.username[0]}</div>
                            <span className="font-black text-gray-900 dark:text-gray-100">{t.username}</span>
                          </div>
                        </td>
                        <td className="px-10 py-6 text-center"><span className="text-sm font-black text-gray-500">{t.sessionCount} 次</span></td>
                        <td className="px-10 py-6 text-center">
                          {t.incompleteCount > 0 ? (
                            <span className="px-3 py-1 bg-brand-pink/10 text-brand-pink rounded-lg text-[10px] font-black uppercase flex items-center justify-center w-fit mx-auto"><AlertCircle className="w-3 h-3 mr-1.5" /> {t.incompleteCount} 次異常</span>
                          ) : (
                            <span className="px-3 py-1 bg-brand-teal/10 text-brand-teal rounded-lg text-[10px] font-black uppercase flex items-center justify-center w-fit mx-auto"><CheckCircle2 className="w-3 h-3 mr-1.5" /> 正常</span>
                          )}
                        </td>
                        <td className="px-10 py-6 text-center">
                          <div className="flex flex-col items-center">
                             <span className="text-xl font-black text-brand-teal tabular-nums">{formatDuration(t.totalMinutes)}</span>
                             <p className="text-[9px] font-black text-gray-300 uppercase tracking-tighter">此時數已扣除午餐時間</p>
                          </div>
                        </td>
                        <td className="px-10 py-6 text-right"><button onClick={() => setSelectedTutorId(t.id)} className="p-2 text-gray-300 hover:text-brand-blue group-hover:translate-x-1 transition-all"><ChevronRight className="w-6 h-6" /></button></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                {tutorList.length === 0 && <div className="py-24 text-center text-gray-300 italic">本月尚未有任何導師簽到數據</div>}
              </div>
            ) : viewMode === 'monthly' && (selectedTutorId !== 'all' || isTutor) ? (
              <div className="flex flex-col">
                <div className="p-8 border-b-2 dark:border-dark-border bg-gray-50/30 flex items-center justify-between">
                   <div className="flex items-center space-x-4">
                      <div className="p-3 bg-brand-blue text-white rounded-2xl shadow-lg"><Timer className="w-6 h-6" /></div>
                      <div>
                        <h3 className="text-xl font-black text-gray-900 dark:text-white">時段明細：{isTutor ? user.username : tutorSessionsMap[selectedTutorId]?.username}</h3>
                        <p className="text-[10px] font-black text-gray-400 uppercase tracking-widest mt-1">{selectedMonth} 月度報告 (淨工時)</p>
                      </div>
                   </div>
                   <div className="text-right">
                      <p className="text-[10px] font-black text-gray-400 uppercase tracking-widest mb-1">本月累計淨工時</p>
                      <span className="text-2xl font-black text-brand-teal tabular-nums">{formatDuration(tutorList.find(t => t.id === (isTutor ? user.id : selectedTutorId))?.totalMinutes || 0)}</span>
                   </div>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-left">
                    <thead className="bg-gray-50/50 dark:bg-dark-bg/40 text-[10px] font-black text-gray-400 uppercase tracking-widest border-b-2 dark:border-dark-border">
                      <tr>
                        <th className="px-10 py-4">日期</th>
                        <th className="px-10 py-4">工作目的</th>
                        <th className="px-10 py-4 text-center">簽到 (IN)</th>
                        <th className="px-10 py-4 text-center">簽退 (OUT)</th>
                        <th className="px-10 py-4 text-center">午餐扣除</th>
                        <th className="px-10 py-4 text-center">淨時段長度</th>
                        <th className="px-10 py-4 text-right">校區</th>
                        {isMaster && <th className="px-10 py-4 text-right">Master 管理</th>}
                      </tr>
                    </thead>
                    <tbody className="divide-y-2 divide-gray-100 dark:divide-dark-border">
                      {(tutorSessionsMap[isTutor ? user.id : selectedTutorId]?.sessions || []).map((session, idx) => (
                        <tr key={idx} className="hover:bg-gray-50/30 transition-colors">
                          <td className="px-10 py-5"><p className="text-sm font-black text-gray-900 dark:text-white">{new Date(session.in.timestamp).toLocaleDateString('zh-HK')}</p></td>
                          <td className="px-10 py-5"><span className="px-3 py-1 bg-gray-100 dark:bg-dark-bg border dark:border-dark-border rounded-lg text-[10px] font-black uppercase text-gray-600 dark:text-gray-300">{session.in.purpose}</span></td>
                          <td className="px-10 py-5 text-center font-black tabular-nums text-brand-blue">{new Date(session.in.timestamp).toLocaleTimeString('zh-HK', { hour12: false, hour: '2-digit', minute: '2-digit' })}</td>
                          <td className="px-10 py-5 text-center font-black tabular-nums text-brand-pink">{session.out ? new Date(session.out.timestamp).toLocaleTimeString('zh-HK', { hour12: false, hour: '2-digit', minute: '2-digit' }) : <span className="text-red-500 animate-pulse">遺失簽退</span>}</td>
                          <td className="px-10 py-5 text-center"><span className={`text-xs font-bold ${session.lunchMinutes > 0 ? 'text-brand-yellow' : 'text-gray-300'}`}>{session.lunchMinutes > 0 ? `-${session.lunchMinutes}m` : '--'}</span></td>
                          <td className="px-10 py-5 text-center">{session.isComplete ? <span className="text-base font-black text-gray-900 dark:text-white tabular-nums">{formatDuration(session.durationMinutes || 0)}</span> : <AlertTriangle className="w-5 h-5 text-brand-yellow mx-auto" />}</td>
                          <td className="px-10 py-5 text-right text-[10px] font-black text-gray-400">{branches.find(b => b.id === session.in.branch_id)?.name}</td>
                          {isMaster && (
                            <td className="px-10 py-5 text-right">
                              <div className="flex items-center justify-end space-x-2">
                                <button onClick={() => handleEditLog(session.in)} className="p-2 text-gray-400 hover:text-brand-blue transition-colors" title="編輯簽到"><Edit2 className="w-4 h-4" /></button>
                                {session.out && <button onClick={() => handleEditLog(session.out)} className="p-2 text-gray-400 hover:text-brand-pink transition-colors" title="編輯簽退"><Edit2 className="w-4 h-4" /></button>}
                                <button onClick={() => handleDeleteLog(session.in.id, session.in.username)} className="p-2 text-gray-400 hover:text-red-500 transition-colors" title="刪除簽到"><Trash2 className="w-4 h-4" /></button>
                                {session.out && <button onClick={() => handleDeleteLog(session.out.id, session.out.username)} className="p-2 text-gray-400 hover:text-red-500 transition-colors" title="刪除簽退"><Trash2 className="w-4 h-4" /></button>}
                              </div>
                            </td>
                          )}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            ) : (
              <div className="divide-y-2 divide-gray-50 dark:divide-dark-border">
                {logs.length > 0 ? logs.map(log => (
                  <div key={log.id} className="p-6 hover:bg-gray-50/50 dark:hover:bg-dark-bg/30 transition-all flex items-center justify-between group">
                    <div className="flex items-center space-x-5">
                      <div className={`w-14 h-14 rounded-2xl flex items-center justify-center text-white shadow-xl transform group-hover:scale-110 transition-transform ${log.type === 'IN' ? 'bg-brand-teal' : 'bg-brand-pink'}`}>{log.type === 'IN' ? <UserCheck className="w-7 h-7" /> : <LogOut className="w-7 h-7" />}</div>
                      <div>
                        <p className="font-black text-lg text-gray-900 dark:text-white leading-tight">{(isTutor && !isManagement) ? log.purpose : log.username}</p>
                        <div className="flex items-center mt-1.5 space-x-3">
                           <div className={`px-2 py-0.5 rounded-lg text-[8px] font-black uppercase border ${log.type === 'IN' ? 'bg-brand-teal/10 text-brand-teal' : 'bg-brand-pink/10 text-brand-pink'}`}>{log.type === 'IN' ? '已簽到' : '已簽退'}</div>
                           {log.lunch_minutes ? <div className="px-2 py-0.5 rounded-lg text-[8px] font-black uppercase border bg-brand-yellow/10 text-brand-yellow">扣除午餐: {log.lunch_minutes}m</div> : null}
                           <p className="text-[10px] font-bold text-gray-400 uppercase flex items-center"><MapPin className="w-3 h-3 mr-1 text-gray-300" /> {branches.find(b => b.id === log.branch_id)?.name || log.purpose}</p>
                        </div>
                      </div>
                    </div>
                    <div className="flex items-center space-x-6 text-right">
                      <div>
                        <p className="text-base font-black text-gray-900 dark:text-white tabular-nums">{new Date(log.timestamp).toLocaleTimeString('zh-HK', { hour12: false, hour: '2-digit', minute: '2-digit' })}</p>
                        <p className="text-[10px] font-black text-gray-300 uppercase">{new Date(log.timestamp).toLocaleDateString('zh-HK')}</p>
                      </div>
                      {isMaster && (
                        <div className="flex items-center space-x-2 border-l pl-6 dark:border-dark-border">
                          <button onClick={() => handleEditLog(log)} className="p-3 bg-gray-50 dark:bg-dark-bg text-gray-400 hover:text-brand-blue rounded-xl transition-all shadow-sm"><Edit2 className="w-4 h-4" /></button>
                          <button onClick={() => handleDeleteLog(log.id, log.username)} className="p-3 bg-gray-50 dark:bg-dark-bg text-gray-400 hover:text-red-500 rounded-xl transition-all shadow-sm"><Trash2 className="w-4 h-4" /></button>
                        </div>
                      )}
                    </div>
                  </div>
                )) : <div className="py-32 text-center text-gray-300 italic font-black uppercase tracking-widest">本日目前尚無簽到數據</div>}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};

export default Attendance;
