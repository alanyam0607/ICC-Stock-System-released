
import React, { useState, useEffect, useRef } from 'react';
import { Lock, User as UserIcon, ArrowRight, ShieldCheck, Sun, Moon, AlertCircle, Loader2 } from 'lucide-react';
import { User, UserRole } from '../types';
import { APP_LOGO } from '../constants';
import { supabase } from '../supabase';
import { verifyPassword, hashPassword, isBcryptHash } from '../authSecurity';

interface LoginProps {
  users: User[];
  onLogin: (user: User) => void;
  isDarkMode: boolean;
  setIsDarkMode: (val: boolean) => void;
}

const Login: React.FC<LoginProps> = ({ users, onLogin, isDarkMode, setIsDarkMode }) => {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [isLoading, setIsLoading] = useState(false);
  const [isShaking, setIsShaking] = useState(false);
  const usernameRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    // 組件掛載後自動聚焦帳號輸入框
    if (usernameRef.current) {
      usernameRef.current.focus();
    }
  }, []);

  const normalize = (str?: string | null): string => {
    return (str || '').trim().replace(/\s+/g, '').toLowerCase();
  };

  const handleLogin = async () => {
    const rawUser = username.trim();
    const rawPass = password;

    if (!rawUser || !rawPass.trim()) {
      setError('請輸入帳號與密碼');
      triggerShake();
      return;
    }

    setIsLoading(true);
    setError('');

    try {
      const normInput = normalize(rawUser);
      const inputBase = normInput.includes('@') ? normInput.split('@')[0] : normInput;

      // 檢查帳號比對規則
      const isMatch = (u: any): boolean => {
        const normDbUser = normalize(u.username);
        const normDbFull = normalize(u.fullName || u.full_name || u.name);

        // 1. 直接比對帳號名稱（忽略空格與大小寫，例如 "Jackie Chan" == "JackieChan" == "jackie chan"）
        if (normDbUser === normInput) return true;

        // 2. 比對全名
        if (normDbFull && normDbFull === normInput) return true;

        // 3. 使用者未輸入 '@' 尾綴時，智慧比對含有分校尾綴的帳號（如 @ymt, @fh 等）
        // 例如使用者只輸入 "chrischan"，資料庫中是 "chrischan@ymt" 或 "chrischan@fh"
        if (!normInput.includes('@')) {
          if (
            normDbUser === `${normInput}@ymt` ||
            normDbUser === `${normInput}@fh` ||
            normDbUser.startsWith(`${normInput}@`)
          ) {
            return true;
          }
        }

        // 4. 使用者手動輸入了 '@' 尾綴，但資料庫中帳號未帶尾綴（例如輸入 "JackieChan@SM"，資料庫為 "Jackie Chan"）
        if (normInput.includes('@')) {
          if (normDbUser === inputBase || (normDbFull && normDbFull === inputBase)) {
            return true;
          }
        }

        return false;
      };

      const isPasswordMatch = (u: any): boolean => {
        if (!u.password) return false;
        return verifyPassword(rawPass, u.password);
      };

      // 優先從 props 傳入的 users 查找
      let candidatePool = [...users];

      // 若候選集為空或未在現有清單中找到候選者，直接向 Supabase 查詢最新用戶資料（防止剛註冊或資料未同步問題）
      let matchedUsers = candidatePool.filter(isMatch);
      if (matchedUsers.length === 0) {
        try {
          const { data: dbUsers } = await supabase.from('users').select('*');
          if (dbUsers && dbUsers.length > 0) {
            candidatePool = dbUsers.map((u: any) => ({
              ...u,
              fullName: u.full_name,
              tutorId: u.tutor_id,
              scrcUrl: u.scrc_url || u.scrcUrl,
              teachingRate: u.teaching_rate !== undefined ? Number(u.teaching_rate) : 0,
              adminRate: u.admin_rate !== undefined ? Number(u.admin_rate) : 0
            }));
            matchedUsers = candidatePool.filter(isMatch);
          }
        } catch (dbErr) {
          console.warn('Direct user query error in Login:', dbErr);
        }
      }

      // 優先找出密碼正確的帳號
      const foundUser = matchedUsers.find(isPasswordMatch);

      if (foundUser) {
        if (foundUser.role === UserRole.RESIGNED) {
          setError('此帳號已被停用 (已離職)');
          triggerShake();
          setIsLoading(false);
          return;
        }

        // 雙軌無感自動升級 (Lazy Migration)：
        // 若該使用者的密碼尚為舊版明文，驗證通過後立即在後台自動轉換為 Bcrypt Hash 存回 Supabase
        if (!isBcryptHash(foundUser.password)) {
          const hashedPass = hashPassword(rawPass);
          foundUser.password = hashedPass;
          supabase
            .from('users')
            .update({ password: hashedPass })
            .eq('id', foundUser.id)
            .then(({ error: migErr }) => {
              if (migErr) {
                console.warn('[AuthSecurity] Lazy migration sync error:', migErr);
              } else {
                console.info(`[AuthSecurity] Seamlessly upgraded password to bcrypt hash for user: ${foundUser.username}`);
              }
            });
        }

        onLogin(foundUser);
      } else if (matchedUsers.length > 0) {
        // 帳號確實存在，但密碼不正確
        setError('密碼錯誤，請重新輸入');
        triggerShake();
      } else {
        // 查無此帳號
        setError('用戶名或密碼錯誤');
        triggerShake();
      }
    } catch (e: any) {
      console.error('Login error:', e);
      setError('登入處理發生異常，請重試');
      triggerShake();
    } finally {
      setIsLoading(false);
    }
  };

  const triggerShake = () => {
    setIsShaking(true);
    setTimeout(() => setIsShaking(false), 500);
  };

  /**
   * 處理鍵盤事件，支援 Enter 鍵登入
   */
  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter' && !isLoading) {
      handleLogin();
    }
  };

  return (
    <div className="w-full max-w-[380px] animate-in fade-in zoom-in duration-500 relative z-10 flex flex-col items-center">
      <div 
        className={`bg-white/80 dark:bg-dark-card/80 backdrop-blur-lg rounded-[2.5rem] p-8 shadow-2xl border border-gray-100 dark:border-dark-border flex flex-col items-center transition-all w-full relative`}
        style={isShaking ? { animation: 'shake 0.5s cubic-bezier(.36,.07,.19,.97) both' } : {}}
      >
        <style>{`
          @keyframes shake {
            10%, 90% { transform: translate3d(-1px, 0, 0); }
            20%, 80% { transform: translate3d(2px, 0, 0); }
            30%, 50%, 70% { transform: translate3d(-4px, 0, 0); }
            40%, 60% { transform: translate3d(4px, 0, 0); }
          }
        `}</style>
        
        {/* Theme Toggle */}
        <button 
          type="button"
          onClick={() => setIsDarkMode(!isDarkMode)}
          className="absolute top-6 right-6 p-2 rounded-full bg-gray-50 dark:bg-dark-bg text-gray-400 dark:text-gray-500 hover:text-brand-blue transition-all"
        >
          {isDarkMode ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
        </button>

        <div className="mb-8 flex flex-col items-center">
          <img src={APP_LOGO} alt="ICanCode" className={`h-14 mb-2 ${isDarkMode ? 'brightness-0 invert' : ''}`} />
          <p className="text-[10px] text-gray-400 dark:text-gray-500 font-black uppercase tracking-[0.3em] mt-2">Portal</p>
        </div>

        <div className="w-full space-y-4">
          <div className="space-y-1.5">
            <label className="text-[10px] font-black uppercase text-gray-400 dark:text-gray-500 tracking-widest ml-1 block">
              登入帳號
            </label>
            <div className="relative">
              <UserIcon className="absolute left-4 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-300 dark:text-gray-600 transition-colors" />
              <input 
                ref={usernameRef}
                type="text" 
                autoComplete="username"
                className="w-full pl-11 pr-4 py-3 bg-gray-50 dark:bg-dark-bg/50 border border-gray-100 dark:border-dark-border rounded-xl outline-none focus:ring-1 focus:ring-brand-blue focus:bg-white dark:focus:bg-dark-bg transition-all font-bold text-sm text-gray-800 dark:text-gray-200"
                placeholder="用戶名稱"
                value={username}
                onKeyDown={handleKeyDown}
                onChange={(e) => {
                  setUsername(e.target.value);
                  setError('');
                }}
              />
            </div>
          </div>

          <div className="space-y-1.5">
            <label className="text-[10px] font-black uppercase text-gray-400 dark:text-gray-500 tracking-widest ml-1 block">密碼</label>
            <div className="relative">
              <Lock className="absolute left-4 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-300 dark:text-gray-600 transition-colors" />
              <input 
                type="password" 
                autoComplete="current-password"
                className="w-full pl-11 pr-4 py-3 bg-gray-50 dark:bg-dark-bg/50 border border-gray-100 dark:border-dark-border rounded-xl outline-none focus:ring-1 focus:ring-brand-blue focus:bg-white dark:focus:bg-dark-bg transition-all font-bold text-sm text-gray-800 dark:text-gray-200"
                placeholder="密碼"
                value={password}
                onKeyDown={handleKeyDown}
                onChange={(e) => {
                  setPassword(e.target.value);
                  setError('');
                }}
              />
            </div>
          </div>

          {error && (
            <div className="p-3 bg-red-50 dark:bg-red-900/20 text-brand-pink rounded-xl text-[11px] font-black text-center flex items-center justify-center space-x-2 border border-red-100 dark:border-red-900/30">
              <AlertCircle className="w-3 h-3" />
              <span>{error}</span>
            </div>
          )}

          <button 
            type="button"
            disabled={isLoading}
            onClick={handleLogin}
            className={`w-full py-4 bg-brand-blue text-white rounded-xl font-black text-base shadow-lg shadow-brand-blue/20 hover:scale-[1.02] active:scale-95 hover:bg-brand-blue/90 transition-all flex items-center justify-center space-x-2 mt-6 group overflow-hidden relative ${isLoading ? 'opacity-80 cursor-wait' : ''}`}
          >
            <div className="absolute inset-0 bg-white/10 translate-x-[-100%] group-hover:translate-x-[100%] transition-transform duration-700 skew-x-[-20deg]" />
            {isLoading ? (
              <>
                <Loader2 className="w-5 h-5 animate-spin relative z-10" />
                <span className="relative z-10">登入中...</span>
              </>
            ) : (
              <>
                <span className="relative z-10">登入系統</span>
                <ArrowRight className="w-5 h-5 group-hover:translate-x-1 transition-transform relative z-10" />
              </>
            )}
          </button>
        </div>

        <div className="mt-8 flex items-center justify-center space-x-2 text-gray-300 dark:text-gray-700">
          <ShieldCheck className="w-3.5 h-3.5" />
          <span className="text-[9px] font-black uppercase tracking-widest">系統安全驗證通過</span>
        </div>
      </div>
    </div>
  );
};

export default Login;
