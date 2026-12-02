import React, { useState, useMemo, useRef, useEffect } from 'react';
import { 
  GraduationCap, 
  Lock, 
  User as UserIcon, 
  Mail, 
  Phone, 
  MapPin, 
  ShieldCheck, 
  Sun, 
  Moon, 
  AlertCircle, 
  Check, 
  Upload, 
  Eye, 
  EyeOff, 
  Loader2, 
  ArrowRight, 
  Building2, 
  AlertTriangle,
  Clock,
  Sparkles,
  CheckCircle2,
  FileCheck,
  Copy
} from 'lucide-react';
import { User, UserRole, Branch } from '../types';
import { APP_LOGO, getBranchUsernameSuffix, formatFullUsername } from '../constants';
import { createPortalAccountClient, type VerifiedTutorInvite, type TutorRegistrationInput } from '../lib/portalAccountClient';

interface TutorRegisterProps {
  inviteParams: {
    branchId: string;
    role: string;
    token: string;
    exp: string | null;
  };
  branches: Branch[];
  users: User[];
  setUsers: React.Dispatch<React.SetStateAction<User[]>>;
  isDarkMode: boolean;
  setIsDarkMode: (val: boolean) => void;
  notify: (msg: string, type?: 'success' | 'error' | 'info') => void;
  onRegisterSuccess?: (newUser: User) => void; // Legacy caller compatibility; registration never creates a login session.
  onBackToLogin: () => void;
  currentUser?: User | null;
}

const TutorRegister: React.FC<TutorRegisterProps> = ({
  inviteParams,
  isDarkMode,
  setIsDarkMode,
  notify,
  onBackToLogin,
  currentUser
}) => {
  const [username, setUsername] = useState('');
  const [fullName, setFullName] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [tutorId, setTutorId] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [agreeTerms, setAgreeTerms] = useState(true);
  
  // SCRC upload state
  const [scrcFile, setScrcFile] = useState<File | null>(null);
  const [scrcPreview, setScrcPreview] = useState<string | null>(null);
  const [isUploadingScrc, setIsUploadingScrc] = useState(false);
  const [scrcUrl, setScrcUrl] = useState<string>('');

  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [isSuccess, setIsSuccess] = useState(false);
  const [registeredUser, setRegisteredUser] = useState<User | null>(null);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const registrationIdRef = useRef<string | null>(null);
  const registrationPayloadRef = useRef<TutorRegistrationInput | null>(null);
  const [registrationPending, setRegistrationPending] = useState(false);
  const submitBusyRef = useRef(false);
  const [verifiedInvite, setVerifiedInvite] = useState<VerifiedTutorInvite | null>(null);
  const [inviteLoading, setInviteLoading] = useState(true);
  const [inviteError, setInviteError] = useState('');
  const [inviteRetry, setInviteRetry] = useState(0);
  const accountClient = useMemo(() => createPortalAccountClient(), []);
  useEffect(() => {
    const controller = new AbortController(); let current = true;
    setVerifiedInvite(null); setInviteError(''); setInviteLoading(true);
    setIsSuccess(false); setRegisteredUser(null);
    accountClient.invite(inviteParams.token, controller.signal).then(data => {
      if (current) setVerifiedInvite(data);
    }).catch(err => { if (current) setInviteError(err.message || '未能驗證邀請連結。'); })
      .finally(() => { if (current) setInviteLoading(false); });
    return () => { current = false; controller.abort(); };
  }, [inviteParams.token, inviteRetry, accountClient]);
  useEffect(() => { registrationIdRef.current = null; registrationPayloadRef.current = null; setRegistrationPending(false); }, [inviteParams.token]);
  // URL branch/role/expiry are display hints only; the stored invite is authoritative.
  const targetBranch = verifiedInvite?.branch;
  const targetRole = verifiedInvite?.invite.role === 'trainee' ? UserRole.TRAINEE : UserRole.TUTOR;

  // 驗證連結是否過期
  const isExpired = useMemo(() => {
    if (!verifiedInvite?.invite.expires_at) return false;
    const expTime = Date.parse(verifiedInvite.invite.expires_at);
    return Date.now() > expTime;
  }, [verifiedInvite]);

  const formattedExpDate = useMemo(() => {
    if (!verifiedInvite?.invite.expires_at) return null;
    const expTime = Date.parse(verifiedInvite.invite.expires_at);
    return new Date(expTime).toLocaleDateString('zh-HK', {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit'
    });
  }, [verifiedInvite]);

  // 取得該分校的專屬強制尾綴 (總校: @YMT, 炮台山: @FH)
  const branchSuffix = useMemo(() => {
    return getBranchUsernameSuffix(targetBranch?.id, targetBranch?.name);
  }, [targetBranch]);

  // 組合標準化最終登入帳號 (例如 ChrisChan + @YMT -> ChrisChan@YMT)
  const finalUsername = useMemo(() => {
    return formatFullUsername(username, branchSuffix);
  }, [username, branchSuffix]);

  // 檢查帳號格式與是否重複
  const usernameCheck = useMemo(() => {
    const rawBase = username.trim().replace(/\s+/g, '');
    if (!rawBase) return { valid: false, message: '' };
    if (rawBase.length < 3) return { valid: false, message: '用戶名稱最少需 3 個字元' };
    if (!/^[a-zA-Z0-9_.-]+$/.test(rawBase)) return { valid: false, message: '只可包含英文字母、數字及底線 (如 ChrisChan)' };
    
    return { valid: true, message: `帳號格式正確：${finalUsername}（提交時由伺服器檢查是否重複）` };
  }, [username, finalUsername]);

  // 圖片壓縮輔助函數
  const compressImage = (file: File, maxWidth = 1200, quality = 0.8): Promise<string> => {
    return new Promise((resolve, reject) => {
      if (!file.type || !file.type.startsWith('image/')) {
        reject(new Error('請選擇有效的圖片檔案 (JPEG/PNG/WebP)'));
        return;
      }
      const reader = new FileReader();
      reader.onload = (e) => {
        const img = new Image();
        img.onload = () => {
          let width = img.width;
          let height = img.height;
          if (width > maxWidth || height > maxWidth) {
            if (width > height) {
              height = Math.round((height * maxWidth) / width);
              width = maxWidth;
            } else {
              width = Math.round((width * maxWidth) / height);
              height = maxWidth;
            }
          }
          const canvas = document.createElement('canvas');
          canvas.width = width;
          canvas.height = height;
          const ctx = canvas.getContext('2d');
          if (!ctx) {
            resolve(e.target?.result as string);
            return;
          }
          ctx.drawImage(img, 0, 0, width, height);
          resolve(canvas.toDataURL('image/jpeg', quality));
        };
        img.onerror = () => reject(new Error('無法讀取圖片內容'));
        img.src = e.target?.result as string;
      };
      reader.onerror = () => reject(new Error('檔案讀取失敗'));
      reader.readAsDataURL(file);
    });
  };

  const dataURLtoBlob = (dataurl: string): Blob => {
    const arr = dataurl.split(',');
    const mimeMatch = arr[0].match(/:(.*?);/);
    const mime = mimeMatch ? mimeMatch[1] : 'image/jpeg';
    const bstr = atob(arr[1]);
    let n = bstr.length;
    const u8arr = new Uint8Array(n);
    while (n--) {
      u8arr[n] = bstr.charCodeAt(n);
    }
    return new Blob([u8arr], { type: mime });
  };

  const handleSelectScrcFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (!file.type.startsWith('image/')) {
      notify("請上傳圖片格式檔案 (JPG, PNG)", "error");
      return;
    }
    setScrcFile(file);
    const previewUrl = URL.createObjectURL(file);
    setScrcPreview(previewUrl);
  };

  // 提交註冊表單
  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitBusyRef.current) return;
    setError('');

    if (!targetBranch || !verifiedInvite || inviteLoading) {
      setError('無效的分校資訊，無法完成註冊。');
      return;
    }

    if (isExpired) {
      setError('此邀請連結已失效，請聯絡分校管理員重新發送。');
      return;
    }

    const cleanUsername = finalUsername;
    const cleanFullName = fullName.trim();

    if (!cleanUsername) {
      setError('請輸入登入帳號');
      return;
    }

    if (!usernameCheck.valid) {
      setError(usernameCheck.message || '用戶名稱格式無效');
      return;
    }

    if (!cleanFullName) {
      setError('請輸入導師真實全名');
      return;
    }

    if (!password) {
      setError('請設定登入密碼');
      return;
    }

    if (password.length < 4) {
      setError('密碼長度最少需 4 個字元');
      return;
    }

    if (password !== confirmPassword) {
      setError('兩次輸入的密碼不一致');
      return;
    }

    if (!agreeTerms) {
      setError('請閱讀並同意遵守導師專業守則及條款');
      return;
    }

    submitBusyRef.current = true;
    setIsSubmitting(true);

    try {
      let finalScrcUrl = scrcUrl;

      // 如果選取了 SCRC 檔案且尚未上傳至 ImgBB
      if (!registrationPayloadRef.current && scrcFile && !finalScrcUrl) {
        setIsUploadingScrc(true);
        const apiKey = import.meta.env.VITE_IMGBB_API_KEY;
        if (apiKey) {
          try {
            const compressed = await compressImage(scrcFile, 1200, 0.8);
            const blob = dataURLtoBlob(compressed);
            const formData = new FormData();
            formData.append('image', blob, scrcFile.name || 'scrc.jpg');

            const res = await fetch(`https://api.imgbb.com/1/upload?key=${apiKey}`, {
              method: 'POST',
              body: formData
            });

            if (res.ok) {
              const data = await res.json();
              if (data.success && data.data?.url) {
                finalScrcUrl = data.data.url;
                setScrcUrl(finalScrcUrl);
              }
            }
          } catch (uploadErr) {
            console.warn('SCRC background upload warning:', uploadErr);
          }
        }
        setIsUploadingScrc(false);
      }

      const newUserId = registrationIdRef.current ?? `u-${crypto.randomUUID()}`;
      registrationIdRef.current = newUserId;
      const cleanEmail = email.trim();
      const registration = registrationPayloadRef.current ?? {
        id: newUserId,
        username: cleanUsername,
        password,
        full_name: cleanFullName,
        email: cleanEmail || undefined,
        tutor_id: tutorId.trim() || undefined,
        scrc_url: finalScrcUrl || undefined
      };
      registrationPayloadRef.current = registration;
      setRegistrationPending(true);
      const createdUser = await accountClient.register(inviteParams.token, registration);
      setRegisteredUser(createdUser);
      setPassword(''); setConfirmPassword('');
      setIsSuccess(true);
      notify(`恭喜 ${cleanFullName} 導師，帳號註冊成功！`, 'success');

    } catch (err: any) {
      console.error('Registration error:', err);
      if ((err.status === 400 && err.code === 'INVALID_ACCOUNT_REQUEST') || (err.status === 409 && err.code === 'ACCOUNT_ALREADY_EXISTS')) {
        registrationPayloadRef.current = null; setRegistrationPending(false);
      }
      setError(`${err.message || '註冊時發生錯誤，請稍後重試'}${registrationPayloadRef.current ? ' 再次提交會核對原先提交的資料；請先保留輸入。' : ''}`);
    } finally {
      submitBusyRef.current = false;
      setIsSubmitting(false);
      setIsUploadingScrc(false);
    }
  };

  // 註冊成功畫面
  if (isSuccess && registeredUser) {
    return (
      <div className="w-full max-w-[480px] animate-in fade-in zoom-in duration-500 relative z-10 flex flex-col items-center">
        <div className="bg-white/95 dark:bg-dark-card/95 backdrop-blur-xl rounded-[2.5rem] p-8 md:p-10 shadow-2xl border-2 border-emerald-500/20 dark:border-emerald-500/30 flex flex-col items-center text-center w-full">
          <div className="w-16 h-16 bg-emerald-500/10 text-emerald-500 rounded-3xl flex items-center justify-center mb-6 shadow-lg shadow-emerald-500/20 animate-bounce">
            <CheckCircle2 className="w-8 h-8" />
          </div>

          <span className="px-3 py-1 bg-emerald-100 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 rounded-full text-[10px] font-black uppercase tracking-wider mb-2">
            註冊完成
          </span>

          <h2 className="text-2xl font-black text-gray-900 dark:text-gray-100 tracking-tight mb-2">
            歡迎加入 ICanCode 導師團隊！
          </h2>

          <p className="text-xs text-gray-500 dark:text-gray-400 font-bold mb-6">
            您的導師帳號已成功建立並指派至「{targetBranch?.name}」。
          </p>

          <div className="w-full bg-gray-50 dark:bg-dark-bg/60 rounded-2xl p-5 border dark:border-dark-border text-left space-y-3 mb-6">
            <div className="flex justify-between items-center text-xs">
              <span className="text-gray-400 font-bold">導師姓名：</span>
              <span className="font-black text-gray-800 dark:text-gray-200">{registeredUser.fullName}</span>
            </div>
            
            {/* 登入帳號突出顯示區 */}
            <div className="p-3 bg-brand-blue/10 dark:bg-brand-blue/20 rounded-xl border border-brand-blue/20 flex items-center justify-between">
              <div>
                <span className="text-[10px] font-black uppercase text-brand-blue tracking-wider block">
                  最終登入帳號（已含分校尾綴）
                </span>
                <span className="font-mono text-base font-black text-brand-blue dark:text-brand-teal">
                  {registeredUser.username}
                </span>
              </div>
              <button
                type="button"
                onClick={() => {
                  navigator.clipboard.writeText(registeredUser.username);
                  notify(`已複製登入帳號「${registeredUser.username}」`, "success");
                }}
                className="px-3 py-1.5 bg-brand-blue text-white rounded-lg text-xs font-bold hover:bg-blue-600 transition-all flex items-center gap-1 shadow-sm active:scale-95"
              >
                <Copy className="w-3.5 h-3.5" />
                <span>複製帳號</span>
              </button>
            </div>

            <div className="flex justify-between items-center text-xs">
              <span className="text-gray-400 font-bold">所屬分校：</span>
              <span className="font-black text-gray-800 dark:text-gray-200">{targetBranch?.name}</span>
            </div>
            <div className="flex justify-between items-center text-xs">
              <span className="text-gray-400 font-bold">身份權限：</span>
              <span className="px-2 py-0.5 bg-gray-900 text-white rounded text-[10px] font-bold">
                {targetRole === UserRole.TRAINEE ? '實習導師' : '導師'}
              </span>
            </div>
          </div>

          <div className="text-[11px] text-gray-400 font-bold mb-6 text-center">
            💡 提示：未來登入系統時，請使用完整帳號 <span className="text-brand-blue font-mono">{registeredUser.username}</span> 及剛才設定的密碼。
          </div>

          <button
            onClick={onBackToLogin}
            className="w-full py-4 bg-gradient-to-r from-brand-blue to-indigo-600 text-white rounded-2xl font-black text-sm shadow-xl shadow-brand-blue/30 hover:brightness-110 active:scale-95 transition-all flex items-center justify-center space-x-2"
          >
            <span>返回登入，以新帳戶登入</span>
            <ArrowRight className="w-4 h-4" />
          </button>
        </div>
      </div>
    );
  }

  if (inviteLoading || inviteError) return (
    <div role={inviteError ? 'alert' : 'status'} className="w-full max-w-[480px] rounded-3xl bg-white dark:bg-dark-card p-8 text-center space-y-4">
      <p>{inviteLoading ? '正在向伺服器驗證邀請連結…' : inviteError}</p>
      {inviteError && <button type="button" className="text-brand-blue font-bold" onClick={() => setInviteRetry(value => value + 1)}>重新驗證</button>}
      <button type="button" className="block mx-auto text-sm" onClick={onBackToLogin}>返回登入</button>
    </div>
  );

  // 連結過期畫面
  if (isExpired) {
    return (
      <div className="w-full max-w-[420px] animate-in fade-in zoom-in duration-500 relative z-10 flex flex-col items-center">
        <div className="bg-white/95 dark:bg-dark-card/95 backdrop-blur-xl rounded-[2.5rem] p-8 shadow-2xl border border-red-200 dark:border-red-900/40 flex flex-col items-center text-center w-full">
          <div className="w-14 h-14 bg-red-50 text-red-500 rounded-3xl flex items-center justify-center mb-4">
            <Clock className="w-7 h-7" />
          </div>

          <h3 className="text-xl font-black text-gray-900 dark:text-gray-100 mb-2">
            此邀請連結已過期失效
          </h3>

          <p className="text-xs text-gray-500 dark:text-gray-400 font-bold mb-4 leading-relaxed">
            此導師註冊連結有效期限至 {formattedExpDate || '指定日期'}，目前已無法使用。
          </p>

          <div className="p-4 bg-gray-50 dark:bg-dark-bg/60 rounded-2xl border dark:border-dark-border text-xs text-gray-600 dark:text-gray-300 w-full mb-6">
            請聯絡<strong>{targetBranch?.name || '分校管理員'}</strong>重新生成並發送新連結。
          </div>

          <button
            onClick={onBackToLogin}
            className="w-full py-3.5 bg-gray-900 dark:bg-gray-100 text-white dark:text-gray-900 rounded-xl text-xs font-black shadow-md hover:bg-brand-blue transition-all"
          >
            返回登入頁面
          </button>
        </div>
      </div>
    );
  }

  // 找不到分校畫面
  if (!targetBranch) {
    return (
      <div className="w-full max-w-[420px] animate-in fade-in zoom-in duration-500 relative z-10 flex flex-col items-center">
        <div className="bg-white/95 dark:bg-dark-card/95 backdrop-blur-xl rounded-[2.5rem] p-8 shadow-2xl border border-amber-200 dark:border-amber-900/40 flex flex-col items-center text-center w-full">
          <div className="w-14 h-14 bg-amber-50 text-amber-500 rounded-3xl flex items-center justify-center mb-4">
            <AlertTriangle className="w-7 h-7" />
          </div>

          <h3 className="text-xl font-black text-gray-900 dark:text-gray-100 mb-2">
            無效的邀請連結
          </h3>

          <p className="text-xs text-gray-500 dark:text-gray-400 font-bold mb-6">
            系統無法識別此連結中的分校資訊（ID: {inviteParams.branchId || '空'}）。請向負責管理員索取正確連結。
          </p>

          <button
            onClick={onBackToLogin}
            className="w-full py-3.5 bg-gray-900 dark:bg-gray-100 text-white dark:text-gray-900 rounded-xl text-xs font-black shadow-md hover:bg-brand-blue transition-all"
          >
            返回登入頁面
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="w-full max-w-[520px] animate-in fade-in zoom-in duration-500 relative z-10 flex flex-col items-center my-6">
      <div className="bg-white/90 dark:bg-dark-card/90 backdrop-blur-xl rounded-[2.5rem] p-7 md:p-10 shadow-2xl border border-gray-100 dark:border-dark-border flex flex-col w-full relative">
        {/* Theme Toggle */}
        <button 
          type="button"
          onClick={() => setIsDarkMode(!isDarkMode)}
          className="absolute top-6 right-6 p-2 rounded-full bg-gray-50 dark:bg-dark-bg text-gray-400 hover:text-brand-blue transition-all"
          title="切換深淺模式"
        >
          {isDarkMode ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
        </button>

        {/* Current user preview mode banner */}
        {currentUser && (
          <div className="mb-6 p-3 bg-indigo-50 dark:bg-indigo-950/40 border border-indigo-200 dark:border-indigo-900/50 rounded-2xl flex items-center justify-between text-[11px]">
            <div className="flex items-center space-x-2 text-indigo-700 dark:text-indigo-300 font-bold">
              <Sparkles className="w-4 h-4 shrink-0" />
              <span>您目前以「{currentUser.username}」登入（預覽模式）</span>
            </div>
            <button
              onClick={onBackToLogin}
              className="px-2.5 py-1 bg-indigo-600 text-white rounded-lg text-[10px] font-black shrink-0 hover:bg-indigo-700"
            >
              返回後台
            </button>
          </div>
        )}

        {/* Logo & Header */}
        <div className="mb-6 flex flex-col items-center text-center">
          <img src={APP_LOGO} alt="ICanCode" className={`h-12 mb-3 ${isDarkMode ? 'brightness-0 invert' : ''}`} />
          <div className="flex items-center gap-2 mb-1">
            <span className="p-1.5 bg-brand-blue/10 text-brand-blue rounded-xl">
              <GraduationCap className="w-4 h-4" />
            </span>
            <h1 className="text-xl font-black text-gray-900 dark:text-gray-100 tracking-tight">
              新導師帳號註冊
            </h1>
          </div>
          <p className="text-xs text-gray-400 dark:text-gray-500 font-bold">
            請填寫基本資料以加入 ICanCode 導師團隊
          </p>
        </div>

        {/* Target Branch Badge Banner */}
        <div className="mb-6 p-4 bg-gradient-to-r from-brand-blue/10 via-indigo-50/50 to-transparent dark:from-brand-blue/20 dark:via-indigo-950/20 rounded-2xl border border-brand-blue/20 flex items-center justify-between">
          <div className="flex items-center space-x-3">
            <div className="p-2.5 bg-brand-blue text-white rounded-xl shadow-md">
              <Building2 className="w-4 h-4" />
            </div>
            <div>
              <p className="text-[10px] text-gray-400 font-black uppercase tracking-wider">邀請所屬分校</p>
              <p className="text-sm font-black text-gray-900 dark:text-gray-100">{targetBranch.name}</p>
            </div>
          </div>
          <span className="px-3 py-1 bg-brand-blue text-white rounded-xl text-[10px] font-black tracking-wider">
            {targetRole === UserRole.TRAINEE ? '實習導師' : '導師'}
          </span>
        </div>

        {/* Registration Form */}
        <form onSubmit={handleSubmit} className="space-y-4">
          <fieldset disabled={isSubmitting || registrationPending} className={`space-y-4 ${isSubmitting || registrationPending ? 'pointer-events-none' : ''}`}>
          {/* Username */}
          <div className="space-y-1.5">
            <div className="flex justify-between items-center px-1">
              <label className="text-[10px] font-black uppercase text-gray-400 tracking-widest flex items-center gap-1">
                <span>登入帳號</span>
                <span className="text-brand-pink">*</span>
              </label>
              {username.trim() && (
                <span className={`text-[10px] font-bold ${usernameCheck.valid ? 'text-emerald-500' : 'text-red-500'}`}>
                  {usernameCheck.message}
                </span>
              )}
            </div>
            <div className="relative flex items-center">
              <div className="relative flex-1">
                <UserIcon className="absolute left-4 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-300 dark:text-gray-600" />
                <input 
                  type="text"
                  required
                  autoComplete="username"
                  className={`w-full pl-11 pr-3 py-3 bg-gray-50 dark:bg-dark-bg/60 border outline-none text-xs font-bold transition-all text-gray-800 dark:text-gray-200 ${
                    branchSuffix ? 'rounded-l-xl' : 'rounded-xl'
                  } ${
                    username.trim()
                      ? (usernameCheck.valid ? 'border-emerald-500 focus:ring-2 focus:ring-emerald-500/20' : 'border-red-400 focus:ring-2 focus:ring-red-400/20')
                      : 'border-gray-100 dark:border-dark-border focus:ring-2 focus:ring-brand-blue/20'
                  }`}
                  placeholder="如你的名字叫 Chris Chan，請輸入 ChrisChan"
                  value={username}
                  onChange={(e) => {
                    let val = e.target.value.replace(/\s+/g, '');
                    // 若導師貼上或手動輸入了該分校尾綴，自動切除以保持底層輸入簡潔
                    if (branchSuffix && val.toLowerCase().endsWith(branchSuffix.toLowerCase())) {
                      val = val.slice(0, val.length - branchSuffix.length);
                    }
                    setUsername(val);
                    setError('');
                  }}
                />
              </div>
              {branchSuffix && (
                <div 
                  className="px-3.5 py-3 bg-brand-blue/10 dark:bg-brand-blue/20 text-brand-blue border border-l-0 border-brand-blue/30 dark:border-brand-blue/40 rounded-r-xl font-mono text-xs font-black flex items-center select-none shrink-0"
                  title={`「${targetBranch.name}」專屬強制尾綴：${branchSuffix}`}
                >
                  <span>{branchSuffix}</span>
                </div>
              )}
            </div>

            {/* 帳號格式說明與最終登入帳號實時預覽 */}
            <div className="p-4 bg-gradient-to-r from-blue-50/80 via-indigo-50/50 to-white dark:from-dark-bg dark:via-dark-bg/80 dark:to-dark-card rounded-2xl border-2 border-brand-blue/20 text-[11px] space-y-2.5">
              <div className="flex items-start gap-2.5">
                <Sparkles className="w-4 h-4 text-brand-blue shrink-0 mt-0.5" />
                <div className="space-y-1">
                  <p className="font-black text-gray-800 dark:text-gray-200 leading-snug">
                    帳號格式：如你的名字叫 <strong className="text-gray-900 dark:text-white underline decoration-brand-blue font-black">Chris Chan</strong>，請輸入 <strong className="text-brand-blue dark:text-brand-teal font-mono font-black">ChrisChan</strong>
                  </p>
                  <p className="text-gray-600 dark:text-gray-300 leading-relaxed">
                    系統會因分校而自動分配尾綴，如總校會是 <strong className="text-brand-blue font-mono font-black">@YMT</strong>，炮台山會是 <strong className="text-purple-600 dark:text-purple-400 font-mono font-black">@FH</strong>（暫時這兩個校區會有強制尾綴）。
                  </p>
                </div>
              </div>

              <div className="pt-2 border-t border-brand-blue/10 dark:border-dark-border flex items-center justify-between flex-wrap gap-2">
                <div className="flex items-center gap-2">
                  <span className="text-gray-500 dark:text-gray-400 font-bold">得出最後的登入帳號：</span>
                  <span className="font-mono px-3 py-1 bg-brand-blue text-white rounded-xl font-black text-xs shadow-sm tracking-wide">
                    {finalUsername || (branchSuffix ? `ChrisChan${branchSuffix}` : 'ChrisChan')}
                  </span>
                </div>
                {branchSuffix && (
                  <span className="text-[10px] font-black text-brand-blue bg-brand-blue/10 dark:bg-brand-blue/20 px-2.5 py-0.5 rounded-full border border-brand-blue/20">
                    已自動指派強制尾綴 {branchSuffix}
                  </span>
                )}
              </div>
            </div>
          </div>

          {/* Full Name */}
          <div className="space-y-1.5">
            <label className="text-[10px] font-black uppercase text-gray-400 tracking-widest px-1 block">
              導師真實姓名 (中/英文全名) <span className="text-brand-pink">*</span>
            </label>
            <input 
              type="text"
              required
              className="w-full px-4 py-3 bg-gray-50 dark:bg-dark-bg/60 border border-gray-100 dark:border-dark-border rounded-xl outline-none text-xs font-bold text-gray-800 dark:text-gray-200 focus:ring-2 focus:ring-brand-blue/20"
              placeholder="例如：陳大文 Chan Tai Man"
              value={fullName}
              onChange={(e) => setFullName(e.target.value)}
            />
          </div>

          {/* Password & Confirm Password */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <label className="text-[10px] font-black uppercase text-gray-400 tracking-widest px-1 block">
                登入密碼 <span className="text-brand-pink">*</span>
              </label>
              <div className="relative">
                <Lock className="absolute left-3.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-gray-300" />
                <input 
                  type={showPassword ? 'text' : 'password'}
                  required
                  autoComplete="new-password"
                  className="w-full pl-9 pr-9 py-3 bg-gray-50 dark:bg-dark-bg/60 border border-gray-100 dark:border-dark-border rounded-xl outline-none text-xs font-bold text-gray-800 dark:text-gray-200 focus:ring-2 focus:ring-brand-blue/20"
                  placeholder="最少 4 位字元"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                />
                <button
                  type="button"
                  onClick={() => setShowPassword(!showPassword)}
                  className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600"
                >
                  {showPassword ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                </button>
              </div>
            </div>

            <div className="space-y-1.5">
              <label className="text-[10px] font-black uppercase text-gray-400 tracking-widest px-1 block">
                確認密碼 <span className="text-brand-pink">*</span>
              </label>
              <div className="relative">
                <Lock className="absolute left-3.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-gray-300" />
                <input 
                  type={showPassword ? 'text' : 'password'}
                  required
                  autoComplete="new-password"
                  className={`w-full pl-9 pr-9 py-3 bg-gray-50 dark:bg-dark-bg/60 border rounded-xl outline-none text-xs font-bold text-gray-800 dark:text-gray-200 ${
                    confirmPassword && confirmPassword !== password 
                      ? 'border-red-400' 
                      : 'border-gray-100 dark:border-dark-border focus:ring-2 focus:ring-brand-blue/20'
                  }`}
                  placeholder="再次輸入密碼"
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                />
                {confirmPassword && confirmPassword === password && (
                  <Check className="absolute right-3 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-emerald-500" />
                )}
              </div>
            </div>
          </div>

          {/* Email & Phone */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <label className="text-[10px] font-black uppercase text-gray-400 tracking-widest px-1 block">
                電子郵箱 (Email)
              </label>
              <div className="relative">
                <Mail className="absolute left-3.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-gray-300" />
                <input 
                  type="email"
                  className="w-full pl-9 pr-3 py-3 bg-gray-50 dark:bg-dark-bg/60 border border-gray-100 dark:border-dark-border rounded-xl outline-none text-xs font-bold text-gray-800 dark:text-gray-200 focus:ring-2 focus:ring-brand-blue/20"
                  placeholder="tutor@example.com"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                />
              </div>
            </div>

            <div className="space-y-1.5">
              <label className="text-[10px] font-black uppercase text-gray-400 tracking-widest px-1 block">
                聯絡電話
              </label>
              <div className="relative">
                <Phone className="absolute left-3.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-gray-300" />
                <input 
                  type="tel"
                  className="w-full pl-9 pr-3 py-3 bg-gray-50 dark:bg-dark-bg/60 border border-gray-100 dark:border-dark-border rounded-xl outline-none text-xs font-bold text-gray-800 dark:text-gray-200 focus:ring-2 focus:ring-brand-blue/20"
                  placeholder="例如：91234567"
                  value={phone}
                  onChange={(e) => setPhone(e.target.value)}
                />
              </div>
              <p className="text-[10px] text-gray-500">電話暫不儲存至帳戶；請直接提供予分校管理員。</p>
            </div>
          </div>

          {/* Tutor ID (Optional) */}
          <div className="space-y-1.5">
            <label className="text-[10px] font-black uppercase text-gray-400 tracking-widest px-1 block">
              導師編號 (選填，若分校已有指定)
            </label>
            <input 
              type="text"
              className="w-full px-4 py-3 bg-gray-50 dark:bg-dark-bg/60 border border-gray-100 dark:border-dark-border rounded-xl outline-none text-xs font-bold text-gray-800 dark:text-gray-200 focus:ring-2 focus:ring-brand-blue/20"
              placeholder="例如：T035 (若未確定可留空)"
              value={tutorId}
              onChange={(e) => setTutorId(e.target.value)}
            />
          </div>

          {/* SCRC Upload (Optional) */}
          <div className="space-y-1.5 pt-1">
            <div className="flex justify-between items-center px-1">
              <label className="text-[10px] font-black uppercase text-gray-400 tracking-widest flex items-center gap-1">
                <FileCheck className="w-3.5 h-3.5 text-brand-teal" />
                <span>SCRC 性罪行定罪紀錄查核 (選填)</span>
              </label>
              <span className="text-[9px] text-gray-400">可於入職後補交</span>
            </div>

            <p className="text-sm text-gray-600 dark:text-gray-300">上傳後，任何持有你任教課程公開連結的人均可查看原件。如不同意公開，請略過並聯絡校務處。</p>
            <input 
              ref={fileInputRef}
              type="file" 
              accept="image/*" 
              className="hidden" 
              onChange={handleSelectScrcFile} 
            />

            {scrcPreview ? (
              <div className="p-3 bg-gray-50 dark:bg-dark-bg/60 rounded-2xl border dark:border-dark-border flex items-center justify-between">
                <div className="flex items-center space-x-3">
                  <img src={scrcPreview} alt="SCRC" className="w-10 h-10 object-cover rounded-lg border shadow-sm" />
                  <div>
                    <p className="text-xs font-black text-gray-800 dark:text-gray-200">
                      {scrcFile?.name || '已選取證明照片'}
                    </p>
                    <p className="text-[10px] text-emerald-500 font-bold">已準備就緒，註冊時自動上傳</p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setScrcFile(null);
                    setScrcPreview(null);
                    setScrcUrl('');
                  }}
                  className="text-xs text-red-500 hover:text-red-700 font-bold px-2 py-1"
                >
                  移除
                </button>
              </div>
            ) : (
              <div 
                onClick={() => fileInputRef.current?.click()}
                className="p-3.5 bg-gray-50/60 dark:bg-dark-bg/40 border-2 border-dashed border-gray-200 dark:border-dark-border rounded-2xl cursor-pointer hover:border-brand-blue/50 hover:bg-brand-blue/5 transition-all flex items-center justify-center space-x-2 text-gray-400 hover:text-brand-blue"
              >
                <Upload className="w-4 h-4" />
                <span className="text-xs font-bold">點擊上傳 SCRC 照片 (JPG/PNG)</span>
              </div>
            )}
          </div>

          {/* Terms Agreement */}
          <div 
            onClick={() => setAgreeTerms(!agreeTerms)}
            className="pt-2 flex items-start space-x-2.5 cursor-pointer"
          >
            <span className={`w-4 h-4 rounded mt-0.5 flex items-center justify-center transition-all ${
              agreeTerms ? 'bg-brand-blue text-white' : 'border border-gray-300 dark:border-gray-600'
            }`}>
              {agreeTerms && <Check className="w-3 h-3 stroke-[3]" />}
            </span>
            <span className="text-[11px] font-bold text-gray-500 dark:text-gray-400 leading-tight">
              我確認上述個人資料均屬實無訛，並同意遵守 ICanCode 導師教學手則及系統安全協議。
            </span>
          </div>

          </fieldset>
          {/* Error Message */}
          {error && (
            <div className="p-3 bg-red-50 dark:bg-red-900/20 text-brand-pink rounded-xl text-xs font-black text-center flex items-center justify-center space-x-2 border border-red-100 dark:border-red-900/30 animate-in fade-in">
              <AlertCircle className="w-4 h-4 shrink-0" />
              <span>{error}</span>
            </div>
          )}

          {/* Submit Button */}
          <button 
            type="submit"
            disabled={isSubmitting}
            className="w-full py-4 bg-gradient-to-r from-brand-blue to-indigo-600 text-white rounded-xl font-black text-sm shadow-xl shadow-brand-blue/20 hover:brightness-110 active:scale-95 transition-all flex items-center justify-center space-x-2 disabled:opacity-50 mt-4"
          >
            {isSubmitting ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin" />
                <span>{isUploadingScrc ? '正在上傳證明檔案...' : '正在建立導師帳號...'}</span>
              </>
            ) : (
              <>
                <span>{registrationPending ? '重試確認原先註冊' : '立即提交並註冊導師帳號'}</span>
                <ArrowRight className="w-4 h-4" />
              </>
            )}
          </button>
        </form>

        {/* Back to Login */}
        <div className="mt-6 pt-5 border-t dark:border-dark-border text-center">
          <button
            type="button"
            onClick={onBackToLogin}
            className="text-xs font-black text-gray-400 hover:text-brand-blue transition-colors"
          >
            已有帳號？返回登入系統
          </button>
        </div>

        {/* Security badge */}
        <div className="mt-6 flex items-center justify-center space-x-2 text-gray-300 dark:text-gray-600 text-[9px] font-black uppercase tracking-widest">
          <ShieldCheck className="w-3.5 h-3.5" />
          <span>ICanCode Portal 專屬安全註冊鏈路</span>
        </div>
      </div>
    </div>
  );
};

export default TutorRegister;
