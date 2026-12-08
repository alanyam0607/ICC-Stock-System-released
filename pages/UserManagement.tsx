
import React, { useState, useEffect, useMemo, useRef } from 'react';
import { 
  UserPlus, 
  Building2, 
  UserCircle2, 
  ShieldCheck, 
  ShieldAlert, 
  GraduationCap, 
  MapPin, 
  Trash2, 
  Key,
  PlusCircle,
  Edit3,
  Hash,
  Search,
  Users as UsersIcon,
  ChevronRight,
  RefreshCw,
  Copy,
  Monitor,
  BookOpen,
  ArrowUpCircle,
  UserX,
  ExternalLink,
  Upload,
  X,
  Check,
  Coins,
  Link as LinkIcon,
  Share2,
  Send,
  Clock,
  CheckCheck,
  MessageSquare,
  Sparkles
} from 'lucide-react';
import { User, UserRole, Branch, BranchType, InventoryItem } from '../types';
import { supabase, handleSupabaseError } from '../supabase';
import { getBranchUsernameSuffix, formatFullUsername } from '../constants';
import { portalUserFromRow } from '../lib/portalAccountClient';

interface UserManagementProps {
  user: User;
  users: User[];
  setUsers: React.Dispatch<React.SetStateAction<User[]>>;
  branches: Branch[];
  setBranches: React.Dispatch<React.SetStateAction<Branch[]>>;
  branch: Branch;
  items: InventoryItem[];
  notify: (msg: string, type?: 'success' | 'error' | 'info') => void;
  showModal: (config: any) => void;
}

const UserManagement: React.FC<UserManagementProps> = ({ user, users, setUsers, branches, setBranches, branch, items, notify, showModal }) => {
  const [activeTab, setActiveTab] = useState<'users' | 'branches'>('users');
  const [searchTerm, setSearchTerm] = useState('');
  const [isProcessing, setIsProcessing] = useState(false);
  const [viewingScrcUser, setViewingScrcUser] = useState<User | null>(null);
  const [scrcUploading, setScrcUploading] = useState(false);

  // --- 分校 Admin / Master 專用：導師邀請註冊連結狀態 ---
  const [isInviteModalOpen, setIsInviteModalOpen] = useState(false);
  const [inviteBranchId, setInviteBranchId] = useState<string>(user.branchId || branch.id);
  const [inviteRole, setInviteRole] = useState<'tutor' | 'trainee'>('tutor');
  const [inviteValidityDays, setInviteValidityDays] = useState<number>(7);
  const [inviteNote, setInviteNote] = useState<string>('');
  const [generatedInviteUrl, setGeneratedInviteUrl] = useState<string>('');
  const [generatedInviteToken, setGeneratedInviteToken] = useState<string>('');
  const [inviteCopied, setInviteCopied] = useState(false);
  const [inviteMessageCopied, setInviteMessageCopied] = useState(false);
  const inviteBusyRef = useRef(false);
  const [isGeneratingInvite, setIsGeneratingInvite] = useState(false);
  const [inviteHistory, setInviteHistory] = useState<Array<{
    id: string;
    branchId: string;
    role: string;
    token: string;
    url: string;
    expiresAt: number | null;
    createdAt: string;
    note?: string;
  }>>([]);

  const isMaster = user.role === UserRole.MASTER;

  // 實時加載與監聽導師邀請記錄 (免 F5 即時同步)
  useEffect(() => {
    const loadInvitesFromSupabase = async () => {
      try {
        const { data, error } = await supabase
          .from('tutor_invites')
          .select('*')
          .order('created_at', { ascending: false });
        if (!error && data) {
          const mapped = data.map((d: any) => ({
            id: d.id,
            branchId: d.branch_id,
            role: d.role,
            token: d.token,
            url: `${window.location.origin}${window.location.pathname}?action=tutor_register&branch=${d.branch_id}&role=${d.role}&token=${d.token}${d.expires_at ? `&exp=${new Date(d.expires_at).getTime()}` : ''}`,
            expiresAt: d.expires_at ? new Date(d.expires_at).getTime() : null,
            createdAt: d.created_at,
            note: d.note
          }));
          setInviteHistory(mapped);
        }
      } catch (e) {
        console.warn('Error loading tutor invites from Supabase:', e);
      }
    };

    loadInvitesFromSupabase();
    window.addEventListener('tutor-invites-updated', loadInvitesFromSupabase);
    return () => {
      window.removeEventListener('tutor-invites-updated', loadInvitesFromSupabase);
    };
  }, []);

  // 生成導師邀請連結函式
  const handleGenerateInvite = async (
    targetBranchId = inviteBranchId, 
    role = inviteRole, 
    days = inviteValidityDays, 
    note = inviteNote
  ) => {
    if (inviteBusyRef.current) return;
    inviteBusyRef.current = true; setIsGeneratingInvite(true);
    setGeneratedInviteUrl(''); setGeneratedInviteToken('');
    try {
    const token = `inv_${Array.from(crypto.getRandomValues(new Uint8Array(32)), value => value.toString(16).padStart(2, '0')).join('')}`;
    const expiresAt = days > 0 ? Date.now() + days * 24 * 60 * 60 * 1000 : null;
    
    const params = new URLSearchParams();
    params.set('action', 'tutor_register');
    params.set('branch', targetBranchId);
    params.set('role', role);
    params.set('token', token);
    if (expiresAt) {
      params.set('exp', expiresAt.toString());
    }

    const fullUrl = `${window.location.origin}${window.location.pathname}?${params.toString()}`;
    // A link is usable only after the protected server confirms the invite row.
    const newRecord = {
      id: token,
      branchId: targetBranchId,
      role: role,
      token: token,
      url: fullUrl,
      expiresAt: expiresAt,
      createdAt: new Date().toISOString(),
      note: note.trim() || undefined
    };

    const { data, error } = await supabase.from('tutor_invites').insert([{
      id: token,
      branch_id: targetBranchId,
      role: role,
      token: token,
      created_by: user.username,
      expires_at: expiresAt ? new Date(expiresAt).toISOString() : null,
      status: 'active',
      note: note.trim() || null,
      created_at: new Date().toISOString()
    }]).select('id,token,branch_id,role');
    if (error) throw error;
    if (!Array.isArray(data) || data.length !== 1 || data[0].id !== token || data[0].token !== token || data[0].branch_id !== targetBranchId || data[0].role !== role) throw new Error('未能確認邀請連結已儲存，請重新載入邀請記錄。');
    setGeneratedInviteUrl(fullUrl); setGeneratedInviteToken(token);
    setInviteCopied(false); setInviteMessageCopied(false);
    setInviteHistory(prev => [newRecord, ...prev.filter(r => r.token !== token)]);
    notify("已成功生成導師註冊專屬邀請連結！", "success");
    } catch (error: any) {
      notify(error?.message || '未能確認邀請連結，請重新載入後再試。', 'error');
    } finally { inviteBusyRef.current = false; setIsGeneratingInvite(false); }
  };

  const handleCopyLinkOnly = (urlToCopy = generatedInviteUrl) => {
    if (!urlToCopy) return;
    navigator.clipboard.writeText(urlToCopy).then(() => {
      setInviteCopied(true);
      setTimeout(() => setInviteCopied(false), 2500);
      notify("已複製導師註冊連結至剪貼簿", "success");
    }).catch(() => {
      notify("無法複製到剪貼簿，請手動選取複製", "error");
    });
  };

  const handleCopyInviteMessage = (record?: any) => {
    const url = record ? record.url : generatedInviteUrl;
    const branchObj = branches.find(b => b.id === (record ? record.branchId : inviteBranchId)) || branch;
    const roleTitle = (record ? record.role : inviteRole) === 'trainee' ? '實習導師' : '導師';
    const expText = record 
      ? (record.expiresAt ? new Date(record.expiresAt).toLocaleDateString('zh-HK') : '無期限')
      : (inviteValidityDays > 0 ? `${inviteValidityDays} 天內有效` : '無期限');

    const suffix = getBranchUsernameSuffix(branchObj.id, branchObj.name);
    const suffixNotice = suffix
      ? `\n\n📌 登入帳號格式提醒：如你的名字叫 Chris Chan，請輸入 ChrisChan。系統會因分校而自動分配尾綴，如總校會是 @YMT，炮台山會是 @FH（暫時這兩個校區會有強制尾綴），得出最後的登入帳號會是 ChrisChan${suffix}。`
      : `\n\n📌 登入帳號格式提醒：如你的名字叫 Chris Chan，請輸入 ChrisChan。系統會因分校而自動分配尾綴（總校 @YMT，炮台山 @FH，暫時這兩個校區會有強制尾綴）。`;

    const message = `【ICanCode 導師帳號註冊邀請】\n\n您好！歡迎加入 ICanCode 導師團隊。\n您所屬的教學分校為：${branchObj.name}\n職位角色：${roleTitle}\n\n請點擊以下專屬連結，填寫個人資料並設定登入密碼：\n🔗 ${url}${suffixNotice}\n\n⏰ 連結有效期限：${expText}\n完成註冊後即可直接登入 ICanCode Portal，期待與您共同推動編程教育！`;

    navigator.clipboard.writeText(message).then(() => {
      setInviteMessageCopied(true);
      setTimeout(() => setInviteMessageCopied(false), 2500);
      notify("已複製完整 WhatsApp / 訊息邀請通告", "success");
    }).catch(() => {
      notify("無法複製到剪貼簿，請手動複製", "error");
    });
  };

  const handleOpenInviteModal = (targetBranchId?: string) => {
    const selectedBranch = targetBranchId || (isMaster ? branch.id : (user.branchId || branch.id));
    setInviteBranchId(selectedBranch);
    setInviteRole('tutor');
    setInviteValidityDays(7);
    setInviteNote('');
    // 預先自動生成一筆乾淨連結
    handleGenerateInvite(selectedBranch, 'tutor', 7, '');
    setIsInviteModalOpen(true);
  };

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
          const compressedDataUrl = canvas.toDataURL('image/jpeg', quality);
          resolve(compressedDataUrl);
        };
        img.onerror = () => {
          reject(new Error('無法讀取圖片內容，請更換圖片'));
        };
        img.src = e.target?.result as string;
      };
      reader.onerror = () => {
        reject(new Error('檔案讀取失敗'));
      };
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

  const handleMasterScrcUpload = async (targetUser: User, file: File) => {
    if (!file || !targetUser) return;
    const apiKey = import.meta.env.VITE_IMGBB_API_KEY;
    if (!apiKey) {
      notify("上傳失敗：系統未設定 ImgBB API Key（請在環境變數配置 VITE_IMGBB_API_KEY）", "error");
      return;
    }

    setScrcUploading(true);
    try {
      notify('正在處理並上傳 SCRC 圖片...', 'info');
      const compressedDataUrl = await compressImage(file, 1200, 0.8);
      const blob = dataURLtoBlob(compressedDataUrl);

      const formData = new FormData();
      formData.append('image', blob, file.name || 'scrc.jpg');

      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 12000);

      let res: Response;
      try {
        res = await fetch(`https://api.imgbb.com/1/upload?key=${apiKey}`, {
          method: 'POST',
          body: formData,
          signal: controller.signal
        });
      } catch (fetchErr: any) {
        if (fetchErr.name === 'AbortError') {
          throw new Error('網路連線超時，ImgBB 上傳失敗（請檢查網路連線）');
        }
        throw new Error('無法連線至 ImgBB 伺服器：' + (fetchErr.message || '網路連線失敗'));
      } finally {
        clearTimeout(timeoutId);
      }

      if (!res.ok) {
        let errText = '';
        try {
          const errData = await res.json();
          errText = errData.error?.message || '';
        } catch {}
        throw new Error(`ImgBB 上傳失敗 (HTTP ${res.status}${errText ? ': ' + errText : ''})`);
      }

      const data = await res.json();
      if (!data.success || !data.data?.url) {
        throw new Error('ImgBB 上傳失敗：' + (data.error?.message || '未取得圖片網址'));
      }

      const newUrl = data.data.url;

      const { error } = await supabase
        .from('users')
        .update({ scrc_url: newUrl })
        .eq('id', targetUser.id);

      if (error) {
        console.warn('Failed to update scrc_url:', error);
        throw new Error('圖片已傳至 ImgBB，但更新資料庫失敗：' + error.message);
      }

      setUsers(prev => prev.map(u => u.id === targetUser.id ? { ...u, scrcUrl: newUrl, scrc_url: newUrl } : u));
      setViewingScrcUser(prev => prev && prev.id === targetUser.id ? { ...prev, scrcUrl: newUrl, scrc_url: newUrl } : prev);
      notify(`成員 ${targetUser.fullName || targetUser.username} 的 SCRC 證明已成功更新！`, "success");
    } catch (err: any) {
      console.error('Master SCRC upload error:', err);
      notify("上傳失敗：" + (err.message || "請重試"), "error");
    } finally {
      setScrcUploading(false);
      const inputEl = document.getElementById(`master_scrc_input_${targetUser.id}`) as HTMLInputElement;
      if (inputEl) inputEl.value = '';
    }
  };

  const groupedUsers = useMemo(() => {
    const filtered = users.filter(u => 
      u.username.toLowerCase().includes(searchTerm.toLowerCase())
    );

    const targetBranches = isMaster 
      ? branches 
      : branches.filter(b => b.id === branch.id);

    const groups = targetBranches.map(b => ({
      branch: b,
      members: filtered.filter(u => u.branchId === b.id)
    }));

    if (searchTerm) {
      return groups.filter(g => g.members.length > 0);
    }

    return groups;
  }, [users, branches, branch.id, searchTerm, isMaster]);

  const handleAddUser = () => {
    const newAccountId = `u-${crypto.randomUUID()}`;
    const roleOptions = [
      { value: UserRole.TERMINAL, label: '中心終端 (Terminal)' },
      { value: UserRole.TUTOR, label: '導師 (Tutor)' },
      { value: UserRole.TRAINEE, label: '實習導師 (Trainee)' },
      { value: UserRole.ADMIN, label: '管理員 (Admin)' },
      { value: UserRole.RESIGNED, label: '已離職 (Resigned)' }
    ];

    if (isMaster) {
      roleOptions.push({ value: UserRole.MASTER, label: '校長 (Master)' });
    }

    const fields: any[] = [
      { id: 'username', label: '用戶名稱 (如叫 Chris Chan 請填 ChrisChan)', type: 'text', placeholder: '例如: ChrisChan (總校自動@YMT，炮台山自動@FH)' },
      { id: 'fullName', label: '成員全名', type: 'text', placeholder: '輸入真實全名' },
      { id: 'email', label: '電子郵箱 (Email，選填)', type: 'text', placeholder: '選填 (導師登入後可自行填寫)' },
      { id: 'role', label: '身份組權限', type: 'select', placeholder: '選擇身份', options: roleOptions },
      { id: 'tutorId', label: '導師編號 (僅導師需填)', type: 'text', placeholder: '例如: T001' },
      { id: 'teachingRate', label: '上課時薪 (HK$ / 小時)', type: 'text', placeholder: '例如: 120 (可稍後設定)' },
      { id: 'adminRate', label: 'ADMIN 時薪 (HK$ / 小時)', type: 'text', placeholder: '例如: 80 (可稍後設定)' }
    ];

    if (isMaster || user.role === UserRole.ADMIN) {
      fields.push({
        id: 'targetBranchId',
        label: '指派所屬分校',
        type: 'select',
        placeholder: '選擇分校...',
        defaultValue: user.branchId,
        options: branches.filter(b => isMaster || b.id === user.branchId).map(b => ({ value: b.id, label: b.name }))
      });
    }

    showModal({
      title: "新增成員帳號",
      message: isMaster 
        ? "請設定新成員資訊及所屬校區。帳號格式：如名字叫 Chris Chan 請輸入 ChrisChan；總校自動分配尾綴 @YMT，炮台山自動分配 @FH（得出 ChrisChan@YMT）。預設密碼為 icancode：" 
        : `請設定新成員資訊（將加入到「${branch.name}」）。帳號格式：如名字叫 Chris Chan 請輸入 ChrisChan；系統將自動分配所屬分校專屬尾綴。預設密碼為 icancode：`,
      fields: fields,
      onConfirm: async (vals: Record<string, string>) => {
        const { username, role, targetBranchId, tutorId, fullName, email, teachingRate, adminRate } = vals;
        if (!username?.trim() || !role) { notify("資料不完整", "error"); return; }
        
        const finalBranchId = (isMaster || user.role === UserRole.ADMIN) ? (targetBranchId || branch.id) : branch.id;
        const branchObj = branches.find(b => b.id === finalBranchId);
        const targetBranchName = branchObj?.name || "未知校區";
        const suffix = getBranchUsernameSuffix(finalBranchId, targetBranchName);
        const finalUsername = formatFullUsername(username, suffix);

        // 檢查是否與現存帳號重複
        if (users.some(u => u.username.toLowerCase() === finalUsername.toLowerCase())) {
          notify(`帳號「${finalUsername}」已存在，請更換用戶名稱`, "error");
          return;
        }

        const tRate = teachingRate ? Math.max(0, parseFloat(teachingRate) || 0) : 0;
        const aRate = adminRate ? Math.max(0, parseFloat(adminRate) || 0) : 0;

        const newUser: any = { 
          id: newAccountId,
          username: finalUsername, 
          password: 'icancode', // The authenticated server hashes this input.
          role: role as UserRole, 
          branchId: finalBranchId,
          tutor_id: (role === UserRole.TUTOR || role === UserRole.TRAINEE) ? tutorId : undefined,
          full_name: fullName?.trim() || undefined,
          email: email?.trim() || undefined,
          teaching_rate: tRate,
          admin_rate: aRate
        };

        const { data, error } = await supabase.from('users').insert([newUser]).select();
        if (!handleSupabaseError(error, notify)) {
          if (!Array.isArray(data) || data.length !== 1 || data[0].id !== newUser.id) { notify('未能確認帳戶已建立，請重新載入名單後核對。', 'error'); return false; }
          const userToState = portalUserFromRow(data[0]);
          setUsers(prev => [...prev, userToState]);
          notify(`成員「${finalUsername}」已成功加入 ${targetBranchName}。`, "success");
        } else return false;
      }
    });
  };

  const handleCopyInviteInfo = (targetUser: User) => {
    const currentUrl = window.location.origin;
    const info = `您的 ICanCode Portal 帳號已建立！\n\n網址：${currentUrl}\n帳號：${targetUser.username}\n預設密碼：icancode\n\n登入後系統將要求您修改預設密碼，請務必配合。`;
    
    navigator.clipboard.writeText(info).then(() => {
      notify(`已複製 ${targetUser.username} 的登入通知資訊`, "success");
    }).catch(() => {
      notify("無法複製到剪貼簿", "error");
    });
  };

  const handleResetUserPassword = (targetUser: User) => {
    if (user.role === UserRole.ADMIN && targetUser.role === UserRole.MASTER) {
      notify("權限不足：無法修改 Master 帳號密碼", "error");
      return;
    }

    showModal({
      title: `重置密碼 - ${targetUser.username}`,
      message: `請為成員「${targetUser.username}」設定新密碼：`,
      fields: [
        { id: 'newPassword', label: '新密碼', type: 'password', placeholder: '最少 4 位數' },
        { id: 'confirmPassword', label: '確認新密碼', type: 'password', placeholder: '再次輸入新密碼' },
      ],
      confirmLabel: '確認重置',
      onConfirm: async (vals: Record<string, string>) => {
        const { newPassword, confirmPassword } = vals;
        if (!newPassword || newPassword.trim().length < 4) { notify("新密碼太短", "error"); return; }
        if (newPassword !== confirmPassword) { notify("兩次輸入的新密碼不一致", "error"); return; }
        const { data, error } = await supabase.from('users').update({ password: newPassword }).eq('id', targetUser.id).select('id');
        if (!handleSupabaseError(error, notify)) {
          if (!Array.isArray(data) || data.length !== 1 || data[0].id !== targetUser.id) { notify('未能確認密碼已更新，請保留輸入並重新核對。', 'error'); return false; }
          notify(`成員「${targetUser.username}」的密碼已更新`, "success");
        } else return false;
      }
    });
  };

  const handleEditUser = (targetUser: User) => {
    if (user.role === UserRole.ADMIN && targetUser.role === UserRole.MASTER) {
      notify("權限不足：無法修改 Master 帳號資料", "error");
      return;
    }

    const roleOptions = [
      { value: UserRole.TERMINAL, label: '中心終端 (Terminal)' },
      { value: UserRole.TUTOR, label: '導師 (Tutor)' },
      { value: UserRole.TRAINEE, label: '實習導師 (Trainee)' },
      { value: UserRole.ADMIN, label: '管理員 (Admin)' },
      { value: UserRole.RESIGNED, label: '已離職 (Resigned)' }
    ];

    if (isMaster) {
      roleOptions.push({ value: UserRole.MASTER, label: '校長 (Master)' });
    }

    const fields: any[] = [
      { id: 'username', label: '用戶名稱 (Login ID)', type: 'text', defaultValue: targetUser.username },
      { id: 'fullName', label: '成員全名', type: 'text', defaultValue: targetUser.fullName || '' },
      { id: 'email', label: '電子郵箱 (Email，選填)', type: 'text', defaultValue: targetUser.email || '', placeholder: '選填 (若導師尚未提供可留空，待導師登入後自行填寫)' },
      { id: 'role', label: '身份組權限', type: 'select', defaultValue: targetUser.role, options: roleOptions },
      { id: 'tutorId', label: '導師編號 (僅導師/實習導師需填)', type: 'text', defaultValue: targetUser.tutorId || '' },
      { id: 'teachingRate', label: '上課時薪 (HK$ / 小時)', type: 'text', defaultValue: targetUser.teachingRate !== undefined ? String(targetUser.teachingRate) : '0' },
      { id: 'adminRate', label: 'ADMIN 時薪 (HK$ / 小時)', type: 'text', defaultValue: targetUser.adminRate !== undefined ? String(targetUser.adminRate) : '0' }
    ];

    if (isMaster || user.role === UserRole.ADMIN) {
      fields.push({
        id: 'branchId',
        label: '指派所屬分校',
        type: 'select',
        defaultValue: targetUser.branchId,
        options: branches.filter(b => isMaster || b.id === user.branchId).map(b => ({ value: b.id, label: b.name }))
      });
    }

    showModal({
      title: `修改用戶資料 - ${targetUser.username}`,
      message: `請更新成員「${targetUser.username}」的資訊（電子郵箱為選填項，若導師未填可留空，待導師登入後自行填寫）：`,
      fields: fields,
      confirmLabel: '確認修改',
      onConfirm: async (vals: Record<string, string>) => {
        const { username, role, branchId, tutorId, fullName, email, teachingRate, adminRate } = vals;
        if (!username?.trim() || !role) { notify("資料不完整", "error"); return; }
        
        const targetBranchId = branchId || targetUser.branchId;
        const targetBranchObj = branches.find(b => b.id === targetBranchId);
        const suffix = getBranchUsernameSuffix(targetBranchId, targetBranchObj?.name);
        const finalUsername = formatFullUsername(username, suffix);

        // 如果修改了用戶名，檢查是否與其他成員衝突
        if (finalUsername.toLowerCase() !== targetUser.username.toLowerCase()) {
          if (users.some(u => u.id !== targetUser.id && u.username.toLowerCase() === finalUsername.toLowerCase())) {
            notify(`用戶帳號「${finalUsername}」已存在，請更換`, "error");
            return;
          }
        }

        const tRate = teachingRate ? Math.max(0, parseFloat(teachingRate) || 0) : 0;
        const aRate = adminRate ? Math.max(0, parseFloat(adminRate) || 0) : 0;

        const updatedUser: any = {
          username: finalUsername,
          role: role as UserRole,
          full_name: fullName?.trim() || undefined,
          tutor_id: (role === UserRole.TUTOR || role === UserRole.TRAINEE) ? tutorId : null as any,
          branchId: targetBranchId,
          email: email?.trim() || null,
          teaching_rate: tRate,
          admin_rate: aRate
        };

        const { data, error } = await supabase.from('users').update(updatedUser).eq('id', targetUser.id).select();
        if (!handleSupabaseError(error, notify)) {
          if (!Array.isArray(data) || data.length !== 1 || data[0].id !== targetUser.id) { notify('未能確認帳戶更新，請重新載入名單後核對。', 'error'); return false; }
          const userToState = portalUserFromRow(data[0]);
          setUsers(prev => prev.map(u => u.id === targetUser.id ? userToState : u));
          notify(`成員「${targetUser.username}」資料及時薪已更新`, "success");
        } else return false;
      }
    });
  };

  const handlePromoteTrainee = (targetUser: User) => {
    const suggestedId = `T${Math.floor(100 + Math.random() * 900)}`;
    showModal({
      title: `一鍵提升為導師 - ${targetUser.username}`,
      message: `一鍵將「${targetUser.username}」的身份組提升為「正式導師 (Tutor)」。請分配導師專屬編號：`,
      fields: [
        { id: 'tutorId', label: '導師編號 (Tutor ID)', type: 'text', defaultValue: suggestedId, placeholder: '例如: T001' }
      ],
      confirmLabel: '確認晉升',
      onConfirm: async (vals: Record<string, string>) => {
        const { tutorId } = vals;
        if (!tutorId?.trim()) {
          notify("請輸入導師編號以進行晉升", "error");
          return;
        }

        const { error } = await supabase
          .from('users')
          .update({
            role: UserRole.TUTOR,
            tutor_id: tutorId.trim()
          })
          .eq('id', targetUser.id);

        if (!handleSupabaseError(error, notify)) {
          setUsers(prev => prev.map(u => u.id === targetUser.id ? { 
            ...u, 
            role: UserRole.TUTOR, 
            tutorId: tutorId.trim() 
          } : u));
          notify(`成員「${targetUser.username}」已成功一鍵晉升為導師，指派編號為: ${tutorId.trim()}`, "success");
        }
      }
    });
  };

  const handleAddBranch = () => {
    showModal({
      title: "新增加盟分校",
      message: "請輸入新分校的全稱（系統將自動為其初始化庫存數據以便顯示儀表板）：",
      inputType: 'text',
      confirmLabel: '確認新增並初始化',
      onConfirm: async (name: string) => {
        if (!name?.trim() || isProcessing) return;
        setIsProcessing(true);
        const newId = name.toLowerCase().replace(/\s+/g, '-');
        const newBranch: Branch = { id: newId, name: name.trim(), type: BranchType.BRANCH };
        
        try {
          const { error: bError } = await supabase.from('branches').insert([newBranch]);
          if (bError) throw bError;

          const initialStocks = items.map(item => ({
            branch_id: newBranch.id,
            item_id: item.id,
            quantity: 0,
            min_threshold: 10,
            is_threshold_enabled: true
          }));

          if (initialStocks.length > 0) {
            const { error: sError } = await supabase.from('stocks').insert(initialStocks);
            if (sError) console.warn("Stock initialization warning:", sError);
          }

          setBranches(prev => [...prev, newBranch]);
          notify(`分校 ${name} 已加入網絡並完成數據初始化。`, "success");
        } catch (err: any) {
          handleSupabaseError(err, notify);
        } finally {
          setIsProcessing(false);
        }
      }
    });
  };

  const handleDeleteBranch = (targetBranch: Branch) => {
    if (!isMaster) return;
    if (targetBranch.id === 'main' || targetBranch.id === 'kwai-chung') {
      notify("無法刪除系統核心校區", "error");
      return;
    }

    showModal({
      title: "徹底刪除校區確認",
      message: `您確定要移除「${targetBranch.name}」嗎？只可移除沒有成員、庫存或業務紀錄的空分校；伺服器會再次核對。`,
      confirmLabel: "確認刪除",
      onConfirm: async () => {
        setIsProcessing(true);
        try {
          const { error } = await supabase.from('branches').delete().eq('id', targetBranch.id);
          if (!handleSupabaseError(error, notify)) {
            setBranches(prev => prev.filter(b => b.id !== targetBranch.id));
            notify(`分校 ${targetBranch.name} 已從網絡中移除。`, "info");
          }
        } catch (err: any) {
          handleSupabaseError(err, notify);
        } finally {
          setIsProcessing(false);
        }
      }
    });
  };

  const roleStyles = { 
    [UserRole.MASTER]: "bg-brand-blue text-white", 
    [UserRole.ADMIN]: "bg-brand-pink text-white", 
    [UserRole.TUTOR]: "bg-gray-800 text-white",
    [UserRole.TRAINEE]: "bg-amber-600 text-white",
    [UserRole.TERMINAL]: "bg-brand-teal text-white",
    [UserRole.RESIGNED]: "bg-red-500 text-white"
  };
  
  const roleIcons = { 
    [UserRole.MASTER]: <ShieldAlert className="w-3 h-3" />, 
    [UserRole.ADMIN]: <ShieldCheck className="w-3 h-3" />, 
    [UserRole.TUTOR]: <GraduationCap className="w-3 h-3" />,
    [UserRole.TRAINEE]: <BookOpen className="w-3 h-3" />,
    [UserRole.TERMINAL]: <Monitor className="w-3 h-3" />,
    [UserRole.RESIGNED]: <UserX className="w-3 h-3" />
  };

  const roleLabels = {
    [UserRole.MASTER]: "校長",
    [UserRole.ADMIN]: "管理員",
    [UserRole.TUTOR]: "導師",
    [UserRole.TRAINEE]: "實習導師",
    [UserRole.TERMINAL]: "中心終端",
    [UserRole.RESIGNED]: "已離職"
  };

  return (
    <div className="bg-white dark:bg-dark-card rounded-[3rem] border-2 dark:border-dark-border shadow-2xl animate-in fade-in duration-700 relative">
      <div className="flex bg-gray-50/50 dark:bg-dark-bg/40 border-b-2 dark:border-dark-border rounded-t-[2.8rem]">
        <button onClick={() => setActiveTab('users')} className={`flex-1 py-4 font-black text-xs flex items-center justify-center space-x-2 transition-all rounded-tl-[2.8rem] ${activeTab === 'users' ? 'bg-white dark:bg-dark-card text-brand-blue border-b-4 border-brand-blue' : 'text-gray-400 dark:text-gray-500 hover:bg-gray-100 dark:hover:bg-dark-bg'}`}>
          <UserCircle2 className="w-4 h-4" /><span className="uppercase tracking-widest">成員權限管理</span>
        </button>
        {isMaster && (
          <button onClick={() => setActiveTab('branches')} className={`flex-1 py-4 font-black text-xs flex items-center justify-center space-x-2 transition-all rounded-tr-[2.8rem] ${activeTab === 'branches' ? 'bg-white dark:bg-dark-card text-brand-teal border-b-4 border-brand-teal' : 'text-gray-400 dark:text-gray-500 hover:bg-gray-100 dark:hover:bg-dark-bg'}`}>
            <Building2 className="w-4 h-4" /><span className="uppercase tracking-widest">校區網絡設置</span>
          </button>
        )}
      </div>

      <div className="p-8 lg:p-10">
        {activeTab === 'users' ? (
          <div className="space-y-12">
            <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-6 bg-gray-50 dark:bg-dark-bg/20 p-6 rounded-[2.5rem] border dark:border-dark-border shadow-inner">
              <div className="flex items-center space-x-4">
                <div className="p-3 bg-brand-blue/10 rounded-2xl text-brand-blue shadow-inner"><UsersIcon className="w-7 h-7" /></div>
                <div>
                  <h3 className="text-lg font-black text-gray-900 dark:text-gray-100 leading-none tracking-tight">後台成員列表</h3>
                  <p className="text-[10px] text-gray-400 dark:text-gray-500 font-black uppercase tracking-[0.2em] mt-2">
                    {isMaster ? '全港校區數據總覽' : `「${branch.name}」分校成員`}
                  </p>
                </div>
              </div>
              <div className="flex items-center space-x-3 w-full sm:w-auto">
                <div className="relative flex-1 sm:w-64">
                   <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-400" />
                   <input type="text" placeholder="跨校區搜尋成員姓名..." className="w-full pl-10 pr-4 py-3 bg-white dark:bg-dark-bg border dark:border-dark-border rounded-xl text-xs font-bold outline-none focus:ring-4 focus:ring-brand-blue/5 transition-all dark:text-gray-100" value={searchTerm} onChange={(e)=>setSearchTerm(e.target.value)} />
                </div>
                {(isMaster || user.role === UserRole.ADMIN) && (
                  <button 
                    onClick={() => handleOpenInviteModal()} 
                    className="px-5 py-3.5 bg-gradient-to-r from-brand-blue to-indigo-600 text-white rounded-xl text-xs font-black hover:brightness-110 transition-all flex items-center shadow-lg shadow-brand-blue/20 active:scale-95 whitespace-nowrap"
                    title="生成專屬連結傳送給新導師自行填寫資料註冊帳號"
                  >
                    <LinkIcon className="w-4 h-4 mr-2" />
                    <span>生成導師註冊連結</span>
                  </button>
                )}
                <button onClick={handleAddUser} className="px-5 py-3.5 bg-gray-900 dark:bg-gray-100 dark:text-gray-900 text-white rounded-xl text-xs font-black hover:bg-brand-blue hover:text-white transition-all flex items-center shadow-lg active:scale-95 whitespace-nowrap"><UserPlus className="w-4 h-4 mr-2" />新增成員</button>
              </div>
            </div>
            
            <div className="space-y-10">
              {groupedUsers.map(({ branch: groupBranch, members }) => (
                <div key={groupBranch.id} className="animate-in slide-in-from-bottom-4 duration-500">
                  <div className="flex items-center justify-between mb-6 px-4">
                    <div className="flex items-center space-x-3">
                      <div className="w-8 h-8 rounded-xl bg-gray-900 dark:bg-gray-100 text-white dark:text-gray-900 flex items-center justify-center"><MapPin className="w-4 h-4" /></div>
                      <h4 className="font-black text-sm text-gray-900 dark:text-gray-100 uppercase tracking-widest">{groupBranch.name}</h4>
                      <div className="h-px w-24 bg-gray-100 dark:bg-dark-border mx-2" />
                      <span className="text-[10px] font-black text-gray-400 uppercase tracking-tighter bg-gray-100 dark:bg-dark-bg px-2 py-0.5 rounded-lg border dark:border-dark-border">{members.length} 位成員</span>
                    </div>

                    {(isMaster || (user.role === UserRole.ADMIN && user.branchId === groupBranch.id)) && (
                      <button
                        onClick={() => handleOpenInviteModal(groupBranch.id)}
                        className="px-3.5 py-1.5 bg-brand-blue/10 hover:bg-brand-blue text-brand-blue hover:text-white rounded-xl text-[10px] font-black transition-all flex items-center gap-1.5 shadow-sm active:scale-95"
                        title={`為「${groupBranch.name}」生成導師註冊專屬邀請連結`}
                      >
                        <LinkIcon className="w-3 h-3" />
                        <span>邀請新導師</span>
                      </button>
                    )}
                  </div>

                  {members.length > 0 ? (
                    <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
                      {members.map((u) => (
                        <div key={u.id} className="p-6 bg-white dark:bg-dark-bg/20 border-2 border-gray-100 dark:border-dark-border rounded-[2.5rem] hover:bg-gray-50/30 dark:hover:bg-dark-card transition-all group shadow-sm hover:shadow-xl hover:-translate-y-1 relative overflow-hidden">
                          <div className="absolute top-0 right-0 p-4 opacity-10 group-hover:opacity-20 transition-opacity">
                            <UsersIcon className="w-12 h-12" />
                          </div>
                          
                          <div className="flex items-start justify-between mb-5">
                            <div className="w-12 h-12 bg-gray-50 dark:bg-dark-bg rounded-2xl flex items-center justify-center border dark:border-dark-border shadow-inner text-brand-blue transition-transform group-hover:scale-110">
                              {roleIcons[u.role] || <UserCircle2 className="w-6 h-6" />}
                            </div>
                            <div className={`px-2.5 py-1 rounded-xl text-[8px] font-black uppercase tracking-[0.15em] flex items-center space-x-1 shadow-sm ${roleStyles[u.role] || 'bg-gray-500 text-white'}`}>
                              {roleIcons[u.role]}<span>{roleLabels[u.role] || u.role}</span>
                            </div>
                          </div>
                          
                          <div className="space-y-2">
                            <p className="font-black text-lg text-gray-900 dark:text-gray-100 tracking-tight">
                              {u.username}
                              {u.fullName && <span className="ml-2 text-xs font-bold text-gray-400">({u.fullName})</span>}
                            </p>
                            <p className="text-[9px] font-bold text-gray-400 dark:text-gray-500 uppercase tracking-widest flex flex-wrap items-center gap-1.5">
                              <span>{groupBranch.name}</span>
                              <span>•</span>
                              <span>{u.role === UserRole.TUTOR && u.tutorId ? `導師編號: ${u.tutorId}` : '管理組員'}</span>
                              <span>•</span>
                              <span className={u.email ? "text-gray-500 font-mono lowercase" : "text-amber-500/80 font-normal italic"}>
                                {u.email ? u.email : "Email 未填 (選填)"}
                              </span>
                            </p>
                             {u.role !== UserRole.MASTER && u.role !== UserRole.ADMIN && u.role !== UserRole.TERMINAL && (
                              <div className="space-y-1.5">
                                <div>
                                  <button
                                    type="button"
                                    onClick={() => setViewingScrcUser(u)}
                                    className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[10px] font-extrabold border transition-all ${
                                      u.scrcUrl
                                        ? 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-400 dark:border-emerald-800 hover:bg-emerald-100'
                                        : 'bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-950/40 dark:text-amber-400 dark:border-amber-800 hover:bg-amber-100'
                                    }`}
                                    title="按下查看 SCRC 性罪行紀錄證明"
                                  >
                                    <ShieldCheck className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                                    <span>{u.scrcUrl ? 'SCRC 文件已提供 (點擊查看)' : 'SCRC 尚未上傳 (點擊查看/代傳)'}</span>
                                  </button>
                                </div>
                                <div className="flex flex-wrap items-center gap-1.5 text-[9px] font-extrabold pt-1">
                                  <span className="px-2 py-0.5 rounded-md bg-brand-blue/10 text-brand-blue border border-brand-blue/20" title="上課時薪">
                                    上課: ${u.teachingRate ?? u.teaching_rate ?? 0}/h
                                  </span>
                                  <span className="px-2 py-0.5 rounded-md bg-brand-pink/10 text-brand-pink border border-brand-pink/20" title="ADMIN 時薪">
                                    ADMIN: ${u.adminRate ?? u.admin_rate ?? 0}/h
                                  </span>
                                  <span className="px-2 py-0.5 rounded-md bg-brand-yellow/10 text-brand-yellow border border-brand-yellow/20" title="雜務時薪 (統一 70)">
                                    雜務: $70/h
                                  </span>
                                </div>
                              </div>
                            )}
                          </div>

                          <div className="pt-5 mt-5 border-t dark:border-dark-border flex justify-end space-x-3">
                            {(isMaster || (user.role === UserRole.ADMIN && u.branchId === user.branchId && u.role !== UserRole.MASTER)) && (
                              <button 
                                onClick={() => handleEditUser(u)}
                                className="p-2.5 bg-gray-50 dark:bg-dark-bg text-gray-400 dark:text-gray-500 hover:text-brand-blue hover:bg-brand-blue/10 rounded-xl transition-all"
                                title="修改用戶資料"
                              >
                                <Edit3 className="w-4 h-4" />
                              </button>
                            )}
                            {u.role === UserRole.TRAINEE && (isMaster || (user.role === UserRole.ADMIN && u.branchId === user.branchId)) && (
                              <button 
                                onClick={() => handlePromoteTrainee(u)}
                                className="px-3 py-2 bg-amber-50 dark:bg-amber-950/25 text-amber-600 dark:text-amber-400 hover:bg-amber-100 dark:hover:bg-amber-950/50 rounded-xl transition-all flex items-center gap-1 font-bold text-[10px]"
                                title="一鍵提升為正式導師"
                              >
                                <ArrowUpCircle className="w-3.5 h-3.5 text-amber-500" />
                                <span>一鍵晉升</span>
                              </button>
                            )}
                            <button 
                              onClick={() => handleCopyInviteInfo(u)}
                              className="p-2.5 bg-brand-teal/5 dark:bg-brand-teal/10 text-brand-teal hover:bg-brand-teal hover:text-white rounded-xl transition-all"
                              title="複製登入通知資訊"
                            >
                              <Copy className="w-4 h-4" />
                            </button>
                            {u.id !== user.id && (isMaster || (user.role === UserRole.ADMIN && u.branchId === user.branchId && u.role !== UserRole.MASTER)) && (
                              <button 
                                onClick={() => handleResetUserPassword(u)}
                                className="p-2.5 bg-gray-50 dark:bg-dark-bg text-gray-400 dark:text-gray-500 hover:text-brand-blue hover:bg-brand-blue/10 rounded-xl transition-all"
                                title="重置成員密碼"
                              >
                                <Key className="w-4 h-4" />
                              </button>
                            )}
                            {u.id !== user.id && (isMaster || (user.role === UserRole.ADMIN && u.branchId === user.branchId && u.role !== UserRole.MASTER)) && (
                              <button 
                                onClick={() => { 
                                  if (u.id === user.id) return notify("不可停用自己", "error");
                                  showModal({ 
                                    title: "停用帳戶確認",
                                    message: `您確定要停用「${u.username}」嗎？帳戶將無法登入，既有薪資、打卡及業務紀錄會保留。`,
                                    confirmLabel: '停用並保留紀錄',
                                    onConfirm: async () => { 
                                      const { data, error } = await supabase.from('users').delete().eq('id', u.id).select('id,role');
                                      if (!handleSupabaseError(error, notify)) { 
                                        if (!Array.isArray(data) || data.length !== 1 || data[0].id !== u.id || data[0].role !== UserRole.RESIGNED) { notify('未能確認帳戶已停用，請重新載入名單後核對。', 'error'); return false; }
                                        setUsers(prev => prev.map(usr => usr.id === u.id ? { ...usr, role: UserRole.RESIGNED } : usr));
                                        notify("帳戶已停用，歷史紀錄已保留", "info");
                                      } else return false;
                                    } 
                                  }); 
                                }} 
                                className="p-2.5 bg-red-50 dark:bg-red-900/10 text-gray-400 dark:text-gray-500 hover:text-red-500 hover:bg-red-500/10 rounded-xl transition-all"
                              >
                                <Trash2 className="w-4 h-4" />
                              </button>
                            )}
                          </div>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <div className="mx-4 py-12 bg-gray-50/50 dark:bg-dark-bg/10 rounded-[2rem] border-2 border-dashed border-gray-100 dark:border-dark-border flex flex-col items-center justify-center text-gray-300 dark:text-gray-700">
                      <UsersIcon className="w-10 h-10 mb-2 opacity-20" />
                      <p className="font-black italic text-xs uppercase tracking-[0.2em]">該校區目前暫無成員帳號</p>
                    </div>
                  )}
                </div>
              ))}
              {groupedUsers.length === 0 && (
                <div className="py-24 text-center">
                  <Search className="w-16 h-16 mx-auto mb-4 text-gray-100 dark:text-gray-800" />
                  <p className="font-black italic text-gray-300 dark:text-gray-700 uppercase tracking-widest">未找到符合條件的成員紀錄</p>
                </div>
              )}
            </div>
          </div>
        ) : (
          <div className="space-y-8">
            <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4 bg-gray-900 dark:bg-gray-100 p-8 rounded-[2.5rem] text-white dark:text-gray-900 shadow-xl">
              <div>
                <h3 className="text-xl font-black leading-none tracking-tight">校區網絡設置</h3>
                <p className="text-[10px] opacity-60 font-black uppercase tracking-[0.2em] mt-3">連線校區總數：{branches.length}</p>
              </div>
              <button onClick={handleAddBranch} disabled={isProcessing} className="px-6 py-4 bg-brand-teal text-white rounded-2xl text-xs font-black hover:scale-105 transition-all flex items-center shadow-lg active:scale-95 disabled:opacity-50">
                {isProcessing ? <RefreshCw className="w-5 h-5 mr-3 animate-spin" /> : <PlusCircle className="w-5 h-5 mr-3" />}
                新增加盟校區
              </button>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
              {branches.map(b => (
                <div key={b.id} className="p-6 bg-white dark:bg-dark-bg/20 border-2 border-gray-100 dark:border-dark-border rounded-[2.5rem] flex items-center justify-between group hover:border-brand-teal transition-all shadow-sm hover:shadow-xl">
                  <div className="flex items-center space-x-4">
                    <div className={`w-12 h-12 rounded-2xl flex items-center justify-center shadow-inner ${b.type === BranchType.WAREHOUSE ? 'bg-brand-pink/10 text-brand-pink' : b.type === BranchType.MAIN ? 'bg-brand-blue/10 text-brand-blue' : 'bg-brand-teal/10 text-brand-teal'}`}>
                      <Building2 className="w-6 h-6" />
                    </div>
                    <div>
                      <p className="font-black text-base text-gray-900 dark:text-gray-100 leading-none mb-2 tracking-tight">{b.name}</p>
                      <p className="text-[10px] font-black uppercase text-gray-400 dark:text-gray-500 tracking-[0.15em] flex items-center">
                        <Hash className="w-3 h-3 mr-1 text-brand-teal" />{b.id}
                      </p>
                    </div>
                  </div>
                  <div className="flex items-center space-x-2">
                    <div className="px-3 py-1 rounded-xl bg-gray-50 dark:bg-dark-bg text-[9px] font-black uppercase text-gray-400 tracking-widest border dark:border-dark-border group-hover:bg-brand-teal group-hover:text-white group-hover:border-brand-teal transition-all">
                      {b.type}
                    </div>
                    {isMaster && b.id !== 'main' && b.id !== 'kwai-chung' && (
                      <button 
                        onClick={() => handleDeleteBranch(b)}
                        className="p-2 text-gray-300 hover:text-red-500 transition-colors"
                        title="刪除此分校"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>

      {/* SCRC Viewer / Manager Modal for Master / Admin */}
      {viewingScrcUser && (
        <div className="fixed inset-0 z-[150] flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm animate-in fade-in duration-200">
          <div className="bg-white dark:bg-dark-card rounded-3xl max-w-lg w-full p-6 shadow-2xl border dark:border-dark-border space-y-5 relative">
            <button 
              type="button"
              onClick={() => setViewingScrcUser(null)}
              className="absolute top-4 right-4 p-2 text-gray-400 hover:text-gray-600 dark:hover:text-gray-200 rounded-full hover:bg-gray-100 dark:hover:bg-dark-bg transition-all"
            >
              <X className="w-5 h-5" />
            </button>

            <div className="flex items-center gap-3 border-b dark:border-dark-border pb-4">
              <div className="p-3 bg-emerald-50 dark:bg-emerald-950/50 text-emerald-600 rounded-2xl border border-emerald-100 dark:border-emerald-800">
                <ShieldCheck className="w-6 h-6" />
              </div>
              <div>
                <h3 className="font-black text-lg text-gray-900 dark:text-gray-100">SCRC 性罪行紀錄查核證明</h3>
                <p className="text-sm text-gray-600 dark:text-gray-300">持有該成員任教課程公開連結的人可查看原件。代傳前請先取得本人同意。</p>
                <p className="text-xs text-gray-500 font-bold mt-0.5">
                  成員：{viewingScrcUser.fullName || viewingScrcUser.username} {viewingScrcUser.tutorId ? `(導師編號: ${viewingScrcUser.tutorId})` : ''}
                </p>
              </div>
            </div>

            <div className="space-y-4">
              {viewingScrcUser.scrcUrl ? (
                <div className="space-y-3">
                  <div className="relative rounded-2xl overflow-hidden border-2 border-emerald-200 dark:border-emerald-900 bg-gray-900/5">
                    <img 
                      src={viewingScrcUser.scrcUrl} 
                      alt="SCRC Document" 
                      className="w-full max-h-80 object-contain mx-auto bg-black/5" 
                    />
                    <a
                      href={viewingScrcUser.scrcUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="absolute top-3 right-3 bg-black/70 hover:bg-black text-white p-2 rounded-xl text-xs font-bold flex items-center gap-1 backdrop-blur-md transition-all shadow-lg"
                    >
                      <ExternalLink className="w-3.5 h-3.5" />
                      <span>查看全圖</span>
                    </a>
                  </div>
                  <div className="p-3 bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-900 rounded-xl flex items-center gap-2 text-emerald-700 dark:text-emerald-400 text-xs font-bold">
                    <Check className="w-4 h-4 text-emerald-600" />
                    <span>已提供 SCRC 文件，查核結果及有效期須另行核對。</span>
                  </div>
                </div>
              ) : (
                <div className="p-8 border-2 border-dashed border-gray-200 dark:border-dark-border rounded-2xl text-center bg-gray-50/50 dark:bg-dark-bg/30 space-y-2">
                  <ShieldAlert className="w-10 h-10 text-amber-500 mx-auto opacity-80" />
                  <p className="text-sm font-black text-gray-800 dark:text-gray-200">此成員尚未上傳 SCRC 性罪行紀錄證明</p>
                  <p className="text-xs text-gray-400">導師可於登入後左下角點擊姓名自行上傳，管理員/校長亦可代為上傳。</p>
                </div>
              )}

              {(isMaster || user.role === UserRole.ADMIN) && (
                <div className="pt-2">
                  <input
                    type="file"
                    id={`master_scrc_input_${viewingScrcUser.id}`}
                    accept="image/*"
                    className="hidden"
                    onChange={(e) => {
                      const file = e.target.files?.[0];
                      if (file && viewingScrcUser) handleMasterScrcUpload(viewingScrcUser, file);
                    }}
                  />
                  <button
                    type="button"
                    disabled={scrcUploading}
                    onClick={() => document.getElementById(`master_scrc_input_${viewingScrcUser.id}`)?.click()}
                    className="w-full py-3.5 bg-brand-blue hover:bg-blue-600 text-white rounded-2xl font-black text-xs transition-all shadow-md flex items-center justify-center gap-2 disabled:opacity-50"
                  >
                    {scrcUploading ? (
                      <>
                        <RefreshCw className="w-4 h-4 animate-spin" />
                        <span>正在上傳至 ImgBB...</span>
                      </>
                    ) : (
                      <>
                        <Upload className="w-4 h-4" />
                        <span>{viewingScrcUser.scrcUrl ? '代為更新 / 覆蓋 SCRC 圖片' : '代成員上傳 SCRC 圖片 (ImgBB)'}</span>
                      </>
                    )}
                  </button>
                </div>
              )}
            </div>
          </div>
        </div>
      )}
      {/* --- 導師註冊專屬邀請連結 Modal --- */}
      {isInviteModalOpen && (
        <div className="fixed inset-0 z-[120] flex items-center justify-center p-3 sm:p-6 bg-black/60 backdrop-blur-md animate-in fade-in duration-200">
          <div className="bg-white dark:bg-dark-card border-2 border-gray-100 dark:border-dark-border rounded-[2.5rem] shadow-2xl w-full max-w-2xl max-h-[92vh] flex flex-col overflow-hidden animate-in zoom-in-95 duration-200">
            {/* Modal Header */}
            <div className="p-6 md:p-8 border-b-2 dark:border-dark-border bg-gradient-to-r from-blue-50/80 via-indigo-50/50 to-transparent dark:from-blue-950/20 dark:via-indigo-950/10 flex items-center justify-between shrink-0">
              <div className="flex items-center space-x-4">
                <div className="p-3 bg-gradient-to-tr from-brand-blue to-indigo-600 text-white rounded-2xl shadow-lg shadow-brand-blue/20">
                  <LinkIcon className="w-6 h-6" />
                </div>
                <div>
                  <div className="flex items-center gap-2 mb-1 flex-wrap">
                    <h3 className="text-xl font-black text-gray-900 dark:text-gray-100 tracking-tight">
                      生成導師註冊邀請連結
                    </h3>
                    <span className="px-2.5 py-0.5 bg-brand-blue text-white rounded-lg text-[10px] font-black uppercase tracking-wider">
                      分校管理員專屬
                    </span>
                  </div>
                  <p className="text-xs text-gray-500 dark:text-gray-400 font-bold">
                    產生專屬連結發送給新入職導師，由導師直接填寫個人資料、設定密碼及上傳 SCRC 完成開戶。
                  </p>
                </div>
              </div>
              <button 
                onClick={() => setIsInviteModalOpen(false)}
                className="p-2.5 rounded-2xl text-gray-400 hover:text-gray-600 dark:hover:text-gray-200 hover:bg-gray-100 dark:hover:bg-dark-bg transition-colors"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Modal Body */}
            <div className="flex-1 overflow-y-auto p-6 md:p-8 space-y-6 custom-scrollbar">
              {/* 參數設定區 */}
              <div className="bg-gray-50/80 dark:bg-dark-bg/60 p-5 rounded-3xl border dark:border-dark-border space-y-4">
                <div className="flex items-center justify-between">
                  <div className="flex items-center space-x-2 text-xs font-black uppercase tracking-wider text-gray-700 dark:text-gray-300">
                    <Sparkles className="w-4 h-4 text-brand-blue" />
                    <span>邀請設定</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => handleGenerateInvite(inviteBranchId, inviteRole, inviteValidityDays, inviteNote)}
                    disabled={isGeneratingInvite}
                    className="text-[10px] font-black text-brand-blue hover:underline flex items-center gap-1"
                  >
                    <RefreshCw className="w-3 h-3" />
                    <span>重新生成新 Token</span>
                  </button>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  {/* 分校選擇 */}
                  <div>
                    <label className="text-[10px] font-black uppercase tracking-widest text-gray-400 block mb-1.5">
                      指派分校
                    </label>
                    {isMaster ? (
                      <select
                        className="w-full px-3.5 py-2.5 bg-white dark:bg-dark-card border dark:border-dark-border rounded-xl text-xs font-bold outline-none focus:ring-2 focus:ring-brand-blue/20"
                        value={inviteBranchId}
                        disabled={isGeneratingInvite}
                        onChange={(e) => {
                          const newBId = e.target.value;
                          setInviteBranchId(newBId);
                          handleGenerateInvite(newBId, inviteRole, inviteValidityDays, inviteNote);
                        }}
                      >
                        {branches.map(b => (
                          <option key={b.id} value={b.id}>{b.name}</option>
                        ))}
                      </select>
                    ) : (
                      <div className="px-3.5 py-2.5 bg-white dark:bg-dark-card border dark:border-dark-border rounded-xl text-xs font-black text-gray-800 dark:text-gray-200 flex items-center justify-between">
                        <span>{branches.find(b => b.id === inviteBranchId)?.name || branch.name}</span>
                        <span className="text-[9px] text-gray-400 font-normal">您的分校</span>
                      </div>
                    )}
                  </div>

                  {/* 身份角色 */}
                  <div>
                    <label className="text-[10px] font-black uppercase tracking-widest text-gray-400 block mb-1.5">
                      註冊身份
                    </label>
                    <select
                      className="w-full px-3.5 py-2.5 bg-white dark:bg-dark-card border dark:border-dark-border rounded-xl text-xs font-bold outline-none focus:ring-2 focus:ring-brand-blue/20"
                      value={inviteRole}
                      disabled={isGeneratingInvite}
                      onChange={(e) => {
                        const newRole = e.target.value as 'tutor' | 'trainee';
                        setInviteRole(newRole);
                        handleGenerateInvite(inviteBranchId, newRole, inviteValidityDays, inviteNote);
                      }}
                    >
                      <option value="tutor">導師 (Tutor，預設)</option>
                      <option value="trainee">實習導師 (Trainee)</option>
                    </select>
                  </div>

                  {/* 有效天數 */}
                  <div>
                    <label className="text-[10px] font-black uppercase tracking-widest text-gray-400 block mb-1.5">
                      連結有效期限
                    </label>
                    <select
                      className="w-full px-3.5 py-2.5 bg-white dark:bg-dark-card border dark:border-dark-border rounded-xl text-xs font-bold outline-none focus:ring-2 focus:ring-brand-blue/20"
                      value={inviteValidityDays}
                      disabled={isGeneratingInvite}
                      onChange={(e) => {
                        const newDays = parseInt(e.target.value);
                        setInviteValidityDays(newDays);
                        handleGenerateInvite(inviteBranchId, inviteRole, newDays, inviteNote);
                      }}
                    >
                      <option value={7}>7 天有效 (推薦)</option>
                      <option value={14}>14 天有效</option>
                      <option value={30}>30 天有效</option>
                      <option value={0}>永久有效 (無過期限制)</option>
                    </select>
                  </div>

                  {/* 備註說明 */}
                  <div>
                    <label className="text-[10px] font-black uppercase tracking-widest text-gray-400 block mb-1.5">
                      內部備註 (選填)
                    </label>
                    <input
                      type="text"
                      placeholder="例如：9月份新入職導師"
                      className="w-full px-3.5 py-2.5 bg-white dark:bg-dark-card border dark:border-dark-border rounded-xl text-xs font-bold outline-none focus:ring-2 focus:ring-brand-blue/20 text-gray-800 dark:text-gray-200"
                      value={inviteNote}
                      onChange={(e) => setInviteNote(e.target.value)}
                    />
                  </div>
                </div>
              </div>

              {/* 分校強制尾綴與帳號格式說明卡 */}
              {(() => {
                const currentBranchObj = branches.find(b => b.id === inviteBranchId) || branch;
                const currentSuffix = getBranchUsernameSuffix(currentBranchObj?.id, currentBranchObj?.name);
                return (
                  <div className="p-4 bg-gradient-to-r from-blue-50/80 via-indigo-50/40 to-white dark:from-blue-950/20 dark:via-indigo-950/10 dark:to-dark-card rounded-3xl border-2 border-brand-blue/20 text-xs flex items-start gap-3">
                    <Sparkles className="w-5 h-5 text-brand-blue shrink-0 mt-0.5" />
                    <div className="space-y-1.5 flex-1">
                      <div className="flex items-center justify-between flex-wrap gap-2">
                        <span className="font-black text-gray-900 dark:text-gray-100">
                          登入帳號格式與分校強制尾綴說明
                        </span>
                        {currentSuffix ? (
                          <span className="px-2.5 py-0.5 bg-brand-blue text-white rounded-full text-[10px] font-black tracking-wider shadow-sm">
                            {currentBranchObj.name} 強制尾綴：{currentSuffix}
                          </span>
                        ) : (
                          <span className="px-2 py-0.5 bg-gray-100 dark:bg-gray-800 text-gray-500 rounded-full text-[10px] font-bold">
                            無特殊尾綴
                          </span>
                        )}
                      </div>
                      <p className="text-gray-600 dark:text-gray-300 leading-relaxed text-[11px]">
                        導師註冊帳號提供格式：如名字叫 <strong className="text-gray-900 dark:text-white">Chris Chan</strong>，請輸入 <strong className="text-brand-blue dark:text-brand-teal font-mono">ChrisChan</strong>。
                      </p>
                      <p className="text-gray-600 dark:text-gray-300 leading-relaxed text-[11px]">
                        系統會因分校而自動分配尾綴，如總校會是 <strong className="text-brand-blue font-mono">@YMT</strong>，炮台山會是 <strong className="text-purple-600 dark:text-purple-400 font-mono">@FH</strong>（暫時這兩個校區會有強制尾綴），得出最後的登入帳號會是 <strong className="text-brand-blue font-mono font-black">{currentSuffix ? `ChrisChan${currentSuffix}` : 'ChrisChan@YMT'}</strong>。
                      </p>
                    </div>
                  </div>
                );
              })()}

              {/* 生成的專屬連結顯示盒 */}
              <div className="p-5 bg-gradient-to-r from-brand-blue/5 via-indigo-50/30 to-purple-50/20 dark:from-brand-blue/10 dark:via-indigo-950/20 rounded-3xl border-2 border-brand-blue/30 space-y-3">
                <div className="flex items-center justify-between">
                  <span className="text-[10px] font-black uppercase text-brand-blue tracking-wider flex items-center gap-1.5">
                    <CheckCheck className="w-3.5 h-3.5" />
                    <span>已生成專屬註冊網址</span>
                  </span>
                  <span className="text-[10px] font-bold text-gray-400">
                    {inviteValidityDays > 0 ? `${inviteValidityDays} 天後過期` : '永久有效'}
                  </span>
                </div>

                <div className="flex items-center gap-2 bg-white dark:bg-dark-card p-2 rounded-2xl border dark:border-dark-border shadow-inner">
                  <input
                    type="text"
                    readOnly
                    onClick={(e) => (e.target as HTMLInputElement).select()}
                    value={generatedInviteUrl}
                    className="flex-1 bg-transparent px-3 text-xs font-mono font-bold text-gray-700 dark:text-gray-200 outline-none select-all"
                  />
                  <button
                    type="button"
                    onClick={() => handleCopyLinkOnly()}
                    className={`px-4 py-2 rounded-xl text-xs font-black transition-all flex items-center gap-1.5 shrink-0 shadow-sm ${
                      inviteCopied
                        ? 'bg-emerald-500 text-white shadow-emerald-500/30 scale-105'
                        : 'bg-brand-blue text-white hover:bg-blue-600 active:scale-95'
                    }`}
                  >
                    {inviteCopied ? (
                      <>
                        <Check className="w-3.5 h-3.5 stroke-[3]" />
                        <span>已複製！</span>
                      </>
                    ) : (
                      <>
                        <Copy className="w-3.5 h-3.5" />
                        <span>複製連結</span>
                      </>
                    )}
                  </button>
                </div>

                {/* 快捷操作按鈕組 */}
                <div className="flex flex-wrap items-center gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => handleCopyInviteMessage()}
                    className={`px-4 py-2.5 rounded-xl text-xs font-black transition-all flex items-center gap-2 shadow-md ${
                      inviteMessageCopied
                        ? 'bg-emerald-600 text-white shadow-emerald-600/30'
                        : 'bg-gray-900 dark:bg-gray-100 text-white dark:text-gray-900 hover:bg-brand-blue hover:text-white active:scale-95'
                    }`}
                  >
                    <MessageSquare className="w-4 h-4" />
                    <span>{inviteMessageCopied ? '已複製通告範本！' : '一鍵複製 WhatsApp 邀請通告'}</span>
                  </button>

                  <a
                    href={generatedInviteUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="px-4 py-2.5 bg-white dark:bg-dark-card hover:bg-gray-100 dark:hover:bg-dark-bg text-gray-700 dark:text-gray-300 border dark:border-dark-border rounded-xl text-xs font-black transition-all flex items-center gap-1.5"
                  >
                    <ExternalLink className="w-3.5 h-3.5" />
                    <span>預覽導師註冊頁面</span>
                  </a>
                </div>
              </div>

              {/* WhatsApp 邀請通告範本預覽 */}
              <div className="space-y-2">
                <span className="text-[10px] font-black uppercase tracking-widest text-gray-400 block px-1">
                  通告內容預覽 (發送給新導師)
                </span>
                <div className="p-4 bg-gray-50 dark:bg-dark-bg/40 border dark:border-dark-border rounded-2xl text-xs text-gray-600 dark:text-gray-300 font-mono whitespace-pre-line leading-relaxed">
                  {(() => {
                    const branchObj = branches.find(b => b.id === inviteBranchId) || branch;
                    const suffix = getBranchUsernameSuffix(branchObj.id, branchObj.name);
                    const suffixNotice = suffix
                      ? `\n\n📌 登入帳號格式提醒：如你的名字叫 Chris Chan，請輸入 ChrisChan。系統會因分校而自動分配尾綴，如總校會是 @YMT，炮台山會是 @FH（暫時這兩個校區會有強制尾綴），得出最後的登入帳號會是 ChrisChan${suffix}。`
                      : `\n\n📌 登入帳號格式提醒：如你的名字叫 Chris Chan，請輸入 ChrisChan。系統會因分校而自動分配尾綴（總校 @YMT，炮台山 @FH，暫時這兩個校區會有強制尾綴）。`;
                    return `【ICanCode 導師帳號註冊邀請】\n\n您好！歡迎加入 ICanCode 導師團隊。\n您所屬的教學分校為：${branchObj.name}\n職位角色：${inviteRole === 'trainee' ? '實習導師' : '導師'}\n\n請點擊以下專屬連結，填寫個人資料並設定登入密碼：\n🔗 ${generatedInviteUrl}${suffixNotice}\n\n⏰ 連結有效期限：${inviteValidityDays > 0 ? `${inviteValidityDays} 天內有效` : '無期限'}\n完成註冊後即可直接登入 ICanCode Portal，期待與您共同推動編程教育！`;
                  })()}
                </div>
              </div>

              {/* 最近生成記錄 (History) */}
              {inviteHistory.length > 0 && (
                <div className="space-y-2 pt-2">
                  <span className="text-[10px] font-black uppercase tracking-widest text-gray-400 block px-1">
                    本校最近生成的邀請連結 ({inviteHistory.length} 筆)
                  </span>
                  <div className="max-h-40 overflow-y-auto space-y-2 pr-1 custom-scrollbar">
                    {inviteHistory.slice(0, 5).map((rec) => {
                      const isPast = rec.expiresAt ? Date.now() > rec.expiresAt : false;
                      const recBranchName = branches.find(b => b.id === rec.branchId)?.name || rec.branchId;
                      return (
                        <div
                          key={rec.token}
                          className="p-3 bg-white dark:bg-dark-card border dark:border-dark-border rounded-2xl flex items-center justify-between text-xs gap-3"
                        >
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-2">
                              <span className="font-black text-gray-800 dark:text-gray-200">
                                {recBranchName} ({rec.role === 'trainee' ? '實習導師' : '導師'})
                              </span>
                              <span className={`px-2 py-0.2 rounded text-[9px] font-bold ${
                                isPast ? 'bg-red-50 text-red-500' : 'bg-emerald-50 text-emerald-600'
                              }`}>
                                {isPast ? '已過期' : '有效中'}
                              </span>
                            </div>
                            <p className="text-[10px] text-gray-400 font-mono mt-0.5 truncate">
                              生成時間: {new Date(rec.createdAt).toLocaleDateString('zh-HK')} 
                              {rec.expiresAt && ` · 有效至 ${new Date(rec.expiresAt).toLocaleDateString('zh-HK')}`}
                            </p>
                          </div>
                          <div className="flex items-center gap-1.5 shrink-0">
                            <button
                              type="button"
                              onClick={() => handleCopyLinkOnly(rec.url)}
                              className="px-2.5 py-1 bg-gray-100 hover:bg-gray-200 dark:bg-dark-bg text-gray-700 dark:text-gray-300 rounded-lg text-[10px] font-bold"
                            >
                              複製
                            </button>
                            <button
                              type="button"
                              onClick={() => handleCopyInviteMessage(rec)}
                              className="px-2.5 py-1 bg-brand-blue/10 hover:bg-brand-blue text-brand-blue hover:text-white rounded-lg text-[10px] font-bold"
                            >
                              通告
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>

            {/* Modal Footer */}
            <div className="p-5 border-t-2 dark:border-dark-border bg-gray-50/50 dark:bg-dark-card/50 flex items-center justify-between shrink-0">
              <span className="text-[11px] text-gray-400 font-bold">
                提示：導師註冊完成後，帳號將自動綁定至該分校
              </span>
              <button
                type="button"
                onClick={() => setIsInviteModalOpen(false)}
                className="px-6 py-2.5 bg-gray-900 dark:bg-gray-100 text-white dark:text-gray-900 rounded-xl text-xs font-black shadow hover:bg-brand-blue transition-all"
              >
                完成並關閉
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default UserManagement;
