
import React, { useState, useEffect, useRef } from 'react';
import { Lock, User as UserIcon, ArrowRight, ShieldCheck, Sun, Moon, AlertCircle } from 'lucide-react';
import { User, UserRole } from '../types';
import { APP_LOGO } from '../constants';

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
  const [isShaking, setIsShaking] = useState(false);
  const usernameRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    // 組件掛載後自動聚焦帳號輸入框
    if (usernameRef.current) {
      usernameRef.current.focus();
    }
  }, []);

  const handleLogin = () => {
    if (!username.trim() || !password.trim()) {
      setError('請輸入帳號與密碼');
      triggerShake();
      return;
    }

    const foundUser = users.find(u => u.username === username && u.password === password);
    
    if (foundUser) {
      if (foundUser.role === UserRole.RESIGNED) {
        setError('此帳號已被停用 (已離職)');
        triggerShake();
        return;
      }
      onLogin(foundUser);
    } else {
      setError('用戶名或密碼錯誤');
      triggerShake();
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
    if (e.key === 'Enter') {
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
            <label className="text-[10px] font-black uppercase text-gray-400 dark:text-gray-500 tracking-widest ml-1 block">帳號</label>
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
            onClick={handleLogin}
            className="w-full py-4 bg-brand-blue text-white rounded-xl font-black text-base shadow-lg shadow-brand-blue/20 hover:scale-[1.02] active:scale-95 hover:bg-brand-blue/90 transition-all flex items-center justify-center space-x-2 mt-6 group overflow-hidden relative"
          >
            <div className="absolute inset-0 bg-white/10 translate-x-[-100%] group-hover:translate-x-[100%] transition-transform duration-700 skew-x-[-20deg]" />
            <span className="relative z-10">登入系統</span>
            <ArrowRight className="w-5 h-5 group-hover:translate-x-1 transition-transform relative z-10" />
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
