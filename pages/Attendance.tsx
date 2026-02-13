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
  Globe
} from 'lucide-react';
import { Html5QrcodeScanner } from 'html5-qrcode';
import { QRCodeSVG } from 'qrcode.react';
import { User, UserRole, Branch } from '../types';
import { supabase, handleSupabaseError } from '../supabase';

interface AttendanceLog {
  id: string;
  user_id: string;
  username: string;
  branch_id: string;
  type: 'IN' | 'OUT';
  purpose: string;
  timestamp: string;
}

interface AttendanceProps {
  user: User;
  branch: Branch;
  notify: (msg: string, type?: 'success' | 'error' | 'info') => void;
  showModal: (config: any) => void;
  branches: Branch[];
}

const Attendance: React.FC<AttendanceProps> = ({ user, branch, notify, showModal, branches }) => {
  // 權限判定
  const canScan = [UserRole.TERMINAL, UserRole.ADMIN, UserRole.MASTER].includes(user.role);
  const canGenerate = user.role === UserRole.TUTOR;
  const isMaster = user.role === UserRole.MASTER;
  const isAdmin = user.role === UserRole.ADMIN;

  const [activeTab, setActiveTab] = useState<'scanner' | 'qr' | 'history'>(canScan ? 'scanner' : 'qr');
  const [logs, setLogs] = useState<AttendanceLog[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  
  // Terminal 掃描相關
  const [scannedUser, setScannedUser] = useState<{ userId: string, username: string } | null>(null);
  const [isProcessing, setIsProcessing] = useState(false);
  const scannerRef = useRef<Html5QrcodeScanner | null>(null);

  // Tutor 動態 QR 相關
  const [currentTime, setCurrentTime] = useState(new Date());

  // 定時更新 Tutor QR Code
  useEffect(() => {
    if (activeTab === 'qr' && canGenerate) {
      const timer = setInterval(() => setCurrentTime(new Date()), 1000);
      return () => clearInterval(timer);
    }
  }, [activeTab, canGenerate]);

  // 獲取歷史紀錄
  const fetchLogs = async () => {
    setIsLoading(true);
    const query = supabase.from('attendance_logs').select('*').order('timestamp', { ascending: false }).limit(isMaster ? 100 : 30);
    
    if (isMaster) {
      // Master 看到所有
    } else if (isAdmin || user.role === UserRole.TERMINAL) {
      // 管理員看到分校所有
      query.eq('branch_id', branch.id);
    } else {
      // 導師看到自己
      query.eq('user_id', user.id);
    }
    
    const { data, error } = await query;
    if (error) handleSupabaseError(error, notify);
    else setLogs(data || []);
    setIsLoading(false);
  };

  useEffect(() => {
    fetchLogs();
  }, [branch.id, user.id, user.role]);

  // 初始化掃描器
  useEffect(() => {
    if (activeTab === 'scanner' && canScan) {
      scannerRef.current = new Html5QrcodeScanner(
        "reader", 
        { fps: 10, qrbox: { width: 250, height: 250 } }, 
        /* verbose= */ false
      );
      scannerRef.current.render(onScanSuccess, onScanFailure);
    }
    return () => {
      if (scannerRef.current) {
        scannerRef.current.clear().catch(e => console.error(e));
      }
    };
  }, [activeTab, canScan]);

  const onScanSuccess = (decodedText: string) => {
    if (isProcessing) return;
    try {
      const data = JSON.parse(decodedText);
      const now = Date.now();
      const qrTime = data.timestamp;
      
      // 驗證時間差異 30 秒內
      if (Math.abs(now - qrTime) > 30000) {
        notify("QR Code 已失效，請導師重新生成", "error");
        return;
      }

      setScannedUser({ userId: data.userId, username: data.username });
      if (scannerRef.current) scannerRef.current.pause(true);
    } catch (e) {
      notify("無效的簽到碼", "error");
    }
  };

  const onScanFailure = (error: any) => {
    // 忽略靜默掃描失敗
  };

  const handleAttendance = async (purpose: string) => {
    if (!scannedUser) return;
    setIsProcessing(true);

    try {
      // 判斷是簽到還是簽退：獲取該用戶當天在該分校的最後一筆
      const today = new Date().toISOString().split('T')[0];
      const { data: lastLog } = await supabase
        .from('attendance_logs')
        .select('type')
        .eq('user_id', scannedUser.userId)
        .eq('branch_id', branch.id)
        .gte('timestamp', today)
        .order('timestamp', { ascending: false })
        .limit(1);

      const nextType = (lastLog && lastLog[0]?.type === 'IN') ? 'OUT' : 'IN';

      const newLog = {
        user_id: scannedUser.userId,
        username: scannedUser.username,
        branch_id: branch.id,
        type: nextType,
        purpose,
        timestamp: new Date().toISOString()
      };

      const { error } = await supabase.from('attendance_logs').insert([newLog]);
      
      if (error) {
        handleSupabaseError(error, notify);
      } else {
        notify(`${scannedUser.username} ${nextType === 'IN' ? '簽到' : '簽退'}成功 (${purpose})`, "success");
        setLogs(prev => [newLog as any, ...prev]);
        resetScanner();
      }
    } catch (err) {
      notify("簽到程序出錯", "error");
    } finally {
      setIsProcessing(false);
    }
  };

  const resetScanner = () => {
    setScannedUser(null);
    if (scannerRef.current) scannerRef.current.resume();
  };

  // 生成 QR Code 字串
  const dynamicQrValue = useMemo(() => {
    return JSON.stringify({
      userId: user.id,
      username: user.username,
      timestamp: currentTime.getTime()
    });
  }, [currentTime, user.id, user.username]);

  const purposes = [
    { name: '上課', icon: GraduationCap, color: 'bg-brand-blue' },
    { name: '實習', icon: Briefcase, color: 'bg-brand-teal' },
    { name: 'Admin', icon: Settings, color: 'bg-brand-pink' },
    { name: '雜務', icon: Wrench, color: 'bg-brand-yellow' }
  ];

  return (
    <div className="space-y-6 animate-in fade-in duration-700">
      {/* 頁籤 */}
      <div className="flex bg-white dark:bg-dark-card rounded-2xl border-2 dark:border-dark-border shadow-md p-1.5 transition-all">
        {canScan && (
          <button 
            onClick={() => setActiveTab('scanner')} 
            className={`flex-1 py-3 font-black text-xs flex items-center justify-center space-x-2 rounded-xl transition-all ${activeTab === 'scanner' ? 'bg-brand-blue text-white shadow-lg' : 'text-gray-400 hover:bg-gray-50'}`}
          >
            <Camera className="w-4 h-4" /><span>掃描簽到</span>
          </button>
        )}
        {canGenerate && (
          <button 
            onClick={() => setActiveTab('qr')} 
            className={`flex-1 py-3 font-black text-xs flex items-center justify-center space-x-2 rounded-xl transition-all ${activeTab === 'qr' ? 'bg-brand-pink text-white shadow-lg' : 'text-gray-400 hover:bg-gray-50'}`}
          >
            <QrCode className="w-4 h-4" /><span>我的簽到碼</span>
          </button>
        )}
        <button 
          onClick={() => { setActiveTab('history'); fetchLogs(); }} 
          className={`flex-1 py-3 font-black text-xs flex items-center justify-center space-x-2 rounded-xl transition-all ${activeTab === 'history' ? (canScan ? 'bg-brand-blue' : 'bg-brand-pink') + ' text-white shadow-lg' : 'text-gray-400 hover:bg-gray-50'}`}
        >
          <History className="w-4 h-4" /><span>簽到紀錄</span>
        </button>
      </div>

      {/* 掃描器主介面 */}
      {activeTab === 'scanner' && canScan && (
        <div className="bg-white dark:bg-dark-card p-8 rounded-[3rem] border-2 dark:border-dark-border shadow-2xl relative overflow-hidden">
          {!scannedUser ? (
            <div className="flex flex-col items-center">
              <div id="reader" className="w-full max-w-md rounded-2xl overflow-hidden border-4 border-brand-blue/20"></div>
              <p className="mt-6 text-sm font-black text-gray-400 uppercase tracking-widest flex items-center animate-pulse">
                <Camera className="w-5 h-5 mr-2" /> 準備掃描導師 QR Code
              </p>
              {isAdmin || isMaster ? (
                <p className="text-[10px] font-black text-brand-pink uppercase tracking-widest mt-2">管理模式：您正代替終端設備執行掃描</p>
              ) : null}
            </div>
          ) : (
            <div className="animate-in zoom-in duration-300 text-center space-y-8">
              <div className="flex flex-col items-center">
                <div className="w-24 h-24 bg-brand-blue/10 rounded-full flex items-center justify-center text-brand-blue mb-4">
                  <UserCheck className="w-12 h-12" />
                </div>
                <h3 className="text-2xl font-black text-gray-900 dark:text-gray-100">確認身份：{scannedUser.username}</h3>
                <p className="text-gray-400 font-bold">請選擇本次到崗目的</p>
              </div>

              <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
                {purposes.map(p => (
                  <button 
                    key={p.name}
                    onClick={() => handleAttendance(p.name)}
                    className="p-6 rounded-[2rem] border-2 border-gray-100 dark:border-dark-border hover:border-brand-blue transition-all group flex flex-col items-center space-y-3 shadow-sm hover:shadow-xl hover:-translate-y-1"
                  >
                    <div className={`p-4 rounded-2xl ${p.color} text-white shadow-lg group-hover:rotate-12 transition-transform`}>
                      <p.icon className="w-6 h-6" />
                    </div>
                    <span className="font-black text-gray-700 dark:text-gray-300">{p.name}</span>
                  </button>
                ))}
              </div>

              <button 
                onClick={resetScanner}
                className="mt-4 px-8 py-3 text-gray-400 font-black text-xs uppercase tracking-widest hover:text-red-500 transition-colors flex items-center mx-auto"
              >
                <X className="w-4 h-4 mr-1" /> 取消
              </button>
            </div>
          )}
        </div>
      )}

      {/* QR Code 生成介面 */}
      {activeTab === 'qr' && canGenerate && (
        <div className="bg-white dark:bg-dark-card p-10 rounded-[3rem] border-2 border-brand-pink/20 shadow-2xl flex flex-col items-center space-y-8 relative overflow-hidden">
          <div className="absolute top-0 left-0 w-full h-2 bg-gradient-to-r from-brand-pink to-brand-yellow"></div>
          
          <div className="text-center">
            <h2 className="text-2xl font-black text-gray-900 dark:text-gray-100">您的動態簽到碼</h2>
            <p className="text-gray-400 font-bold flex items-center justify-center mt-2">
              <Clock className="w-4 h-4 mr-2" /> 每秒自動更新，30 秒內有效
            </p>
          </div>

          <div className="relative p-6 bg-white rounded-[2.5rem] shadow-2xl border-8 border-gray-50 animate-in zoom-in duration-500">
            <div className="absolute inset-0 bg-brand-pink/5 animate-pulse rounded-[2.5rem]"></div>
            <QRCodeSVG 
              value={dynamicQrValue} 
              size={240} 
              level="H" 
              includeMargin={true}
              imageSettings={{
                src: "/favicon.ico",
                x: undefined,
                y: undefined,
                height: 40,
                width: 40,
                excavate: true,
              }}
            />
          </div>

          <div className="bg-gray-50 dark:bg-dark-bg/50 px-6 py-4 rounded-2xl flex items-center space-x-4 border dark:border-dark-border">
             <div className="flex flex-col">
               <span className="text-[10px] font-black text-gray-400 uppercase tracking-widest">目前系統時間</span>
               <span className="text-xl font-black text-gray-900 dark:text-white tabular-nums">
                 {currentTime.toLocaleTimeString('zh-HK', { hour12: false })}
               </span>
             </div>
             <div className="h-8 w-px bg-gray-200 dark:bg-dark-border"></div>
             <div className="flex flex-col">
               <span className="text-[10px] font-black text-gray-400 uppercase tracking-widest">目前所在分校</span>
               <span className="text-sm font-black text-brand-pink flex items-center">
                 <MapPin className="w-3 h-3 mr-1" /> {branch.name}
               </span>
             </div>
          </div>
        </div>
      )}

      {/* 歷史紀錄列表 */}
      {activeTab === 'history' && (
        <div className="bg-white dark:bg-dark-card rounded-[3rem] border-2 dark:border-dark-border shadow-2xl overflow-hidden">
          <div className="p-8 border-b-2 dark:border-dark-border flex items-center justify-between">
            <h3 className="text-lg font-black text-gray-900 dark:text-gray-100 flex items-center">
              <History className="w-6 h-6 mr-3 text-brand-teal" /> 
              {isMaster ? '全港簽到數據總覽' : isAdmin ? `「${branch.name}」分校簽到紀錄` : '我的簽到紀錄'}
            </h3>
            <button onClick={fetchLogs} className="p-2.5 rounded-xl hover:bg-gray-100 dark:hover:bg-dark-bg text-brand-teal transition-all">
              <RefreshCw className={`w-5 h-5 ${isLoading ? 'animate-spin' : ''}`} />
            </button>
          </div>
          
          <div className="divide-y-2 divide-gray-50 dark:divide-dark-border">
            {logs.length > 0 ? logs.map(log => {
              const logBranch = branches.find(b => b.id === log.branch_id);
              return (
                <div key={log.id} className="p-6 hover:bg-gray-50/50 dark:hover:bg-dark-bg/30 transition-colors flex items-center justify-between group">
                  <div className="flex items-center space-x-4">
                    <div className={`w-12 h-12 rounded-2xl flex items-center justify-center text-white shadow-lg ${log.type === 'IN' ? 'bg-brand-teal' : 'bg-red-500'}`}>
                      {log.type === 'IN' ? <UserCheck className="w-6 h-6" /> : <LogOut className="w-6 h-6" />}
                    </div>
                    <div>
                      <p className="font-black text-gray-900 dark:text-white leading-tight">
                        {canScan ? log.username : log.purpose}
                      </p>
                      <p className="text-[10px] font-bold text-gray-400 uppercase tracking-widest mt-1">
                        {isMaster ? (
                          <span className="flex items-center">
                            <Globe className="w-3 h-3 mr-1 text-brand-blue" />
                            {logBranch?.name || '未知分校'} • {log.purpose}
                          </span>
                        ) : (
                          <span>{canScan ? log.purpose : branch.name}</span>
                        )}
                        <span className="mx-2 opacity-30">|</span>
                        <span className="tabular-nums">{new Date(log.timestamp).toLocaleTimeString('zh-HK')}</span>
                      </p>
                    </div>
                  </div>
                  <div className="text-right">
                    <div className={`px-3 py-1 rounded-lg text-[10px] font-black uppercase tracking-widest ${log.type === 'IN' ? 'bg-brand-teal/10 text-brand-teal' : 'bg-red-50/10 text-red-500'}`}>
                      {log.type === 'IN' ? '已簽到' : '已簽退'}
                    </div>
                    <p className="text-[10px] font-black text-gray-300 mt-1 uppercase">
                      {new Date(log.timestamp).toLocaleDateString('zh-HK')}
                    </p>
                  </div>
                </div>
              );
            }) : (
              <div className="py-24 text-center text-gray-300">
                <AlertCircle className="w-16 h-16 mx-auto mb-4 opacity-10" />
                <p className="font-black italic uppercase tracking-widest">暫無紀錄</p>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};

export default Attendance;