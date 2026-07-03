
import React, { useState, useMemo } from 'react';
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
  UserX
} from 'lucide-react';
import { User, UserRole, Branch, BranchType, InventoryItem } from '../types';
import { supabase, handleSupabaseError } from '../supabase';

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

  const isMaster = user.role === UserRole.MASTER;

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
      { id: 'username', label: '用戶名稱 (Login ID)', type: 'text', placeholder: '輸入登入名稱' },
      { id: 'fullName', label: '成員全名', type: 'text', placeholder: '輸入真實全名' },
      { id: 'role', label: '身份組權限', type: 'select', placeholder: '選擇身份', options: roleOptions },
      { id: 'tutorId', label: '導師編號 (僅導師需填)', type: 'text', placeholder: '例如: T001' }
    ];

    if (isMaster || user.role === UserRole.ADMIN) {
      fields.push({
        id: 'targetBranchId',
        label: '指派所屬分校',
        type: 'select',
        placeholder: '選擇分校...',
        defaultValue: user.branchId,
        options: branches.map(b => ({ value: b.id, label: b.name }))
      });
    }

    showModal({
      title: "新增成員帳號",
      message: isMaster 
        ? "請設定新成員資訊及所屬校區（初始密碼預設為 icancode）：" 
        : `請設定新成員資訊（將加入到「${branch.name}」）：`,
      fields: fields,
      confirmLabel: '確認創建',
      onConfirm: async (vals: Record<string, string>) => {
        const { username, role, targetBranchId, tutorId, fullName } = vals;
        if (!username?.trim() || !role) { notify("資料不完整", "error"); return; }
        
        const finalBranchId = (isMaster || user.role === UserRole.ADMIN) ? (targetBranchId || branch.id) : branch.id;
        const targetBranchName = branches.find(b => b.id === finalBranchId)?.name || "未知校區";

        const newUser: any = { 
          id: `u-${Date.now()}`, 
          username: username.trim(), 
          password: 'icancode', 
          role: role as UserRole, 
          branchId: finalBranchId,
          tutor_id: role === UserRole.TUTOR ? tutorId : undefined,
          full_name: fullName?.trim() || undefined
        };

        const { error } = await supabase.from('users').insert([newUser]);
        if (!handleSupabaseError(error, notify)) {
          const userToState: User = {
            ...newUser,
            fullName: newUser.full_name,
            tutorId: newUser.tutor_id
          };
          setUsers(prev => [...prev, userToState]);
          notify(`成員「${username}」已成功加入 ${targetBranchName}。`, "success");
        }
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
        const { error } = await supabase.from('users').update({ password: newPassword }).eq('id', targetUser.id);
        if (!handleSupabaseError(error, notify)) {
          setUsers(prev => prev.map(u => u.id === targetUser.id ? { ...u, password: newPassword } : u));
          notify(`成員「${targetUser.username}」的密碼已更新`, "success");
        }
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
      { id: 'role', label: '身份組權限', type: 'select', defaultValue: targetUser.role, options: roleOptions },
      { id: 'tutorId', label: '導師編號 (僅導師需填)', type: 'text', defaultValue: targetUser.tutorId || '' }
    ];

    if (isMaster || user.role === UserRole.ADMIN) {
      fields.push({
        id: 'branchId',
        label: '指派所屬分校',
        type: 'select',
        defaultValue: targetUser.branchId,
        options: branches.map(b => ({ value: b.id, label: b.name }))
      });
    }

    showModal({
      title: `修改用戶資料 - ${targetUser.username}`,
      message: `請更新成員「${targetUser.username}」的資訊：`,
      fields: fields,
      confirmLabel: '確認修改',
      onConfirm: async (vals: Record<string, string>) => {
        const { username, role, branchId, tutorId, fullName } = vals;
        if (!username?.trim() || !role) { notify("資料不完整", "error"); return; }
        
        const updatedUser: any = {
          username: username.trim(),
          role: role as UserRole,
          full_name: fullName?.trim() || undefined,
          tutor_id: role === UserRole.TUTOR ? tutorId : null as any,
          branchId: branchId || targetUser.branchId
        };

        const { error } = await supabase.from('users').update(updatedUser).eq('id', targetUser.id);
        if (!handleSupabaseError(error, notify)) {
          const userToState: Partial<User> = {
            ...updatedUser,
            fullName: updatedUser.full_name,
            tutorId: updatedUser.tutor_id
          };
          setUsers(prev => prev.map(u => u.id === targetUser.id ? { ...u, ...userToState } : u));
          notify(`成員「${targetUser.username}」資料已更新`, "success");
        }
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
      message: `您確定要移除「${targetBranch.name}」嗎？\n這將導致該分校所有相關成員、庫存及紀錄可能無法正常存取（取決於資料庫約束）。請確保已完成數據備份。`,
      confirmLabel: "確認刪除",
      onConfirm: async () => {
        setIsProcessing(true);
        try {
          await supabase.from('stocks').delete().eq('branch_id', targetBranch.id);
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
                          
                          <div className="space-y-1">
                            <p className="font-black text-lg text-gray-900 dark:text-gray-100 tracking-tight">
                              {u.username}
                              {u.fullName && <span className="ml-2 text-xs font-bold text-gray-400">({u.fullName})</span>}
                            </p>
                            <p className="text-[9px] font-bold text-gray-400 dark:text-gray-500 uppercase tracking-widest">
                              {groupBranch.name} • {u.role === UserRole.TUTOR && u.tutorId ? `導師編號: ${u.tutorId}` : '管理組員'}
                            </p>
                          </div>

                          <div className="pt-5 mt-5 border-t dark:border-dark-border flex justify-end space-x-3">
                            {(isMaster || (user.role === UserRole.ADMIN && u.branchId === user.branchId)) && (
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
                            <button 
                              onClick={() => handleResetUserPassword(u)}
                              className="p-2.5 bg-gray-50 dark:bg-dark-bg text-gray-400 dark:text-gray-500 hover:text-brand-blue hover:bg-brand-blue/10 rounded-xl transition-all"
                              title="重置成員密碼"
                            >
                              <Key className="w-4 h-4" />
                            </button>
                            {(isMaster || (user.role === UserRole.ADMIN && u.branchId === user.branchId)) && (
                              <button 
                                onClick={() => { 
                                  if (u.id === user.id) return notify("不可刪除自己", "error"); 
                                  showModal({ 
                                    title: "安全刪除確認", 
                                    message: `您確定要從「${groupBranch.name}」中移除成員「${u.username}」嗎？此操作不可逆，該帳號將無法登入系統。`, 
                                    confirmLabel: '徹底移除', 
                                    onConfirm: async () => { 
                                      const { error } = await supabase.from('users').delete().eq('id', u.id); 
                                      if (!handleSupabaseError(error, notify)) { 
                                        setUsers(prev => prev.filter(usr => usr.id !== u.id)); 
                                        notify("成員已成功移除", "info"); 
                                      } 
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
    </div>
  );
};

export default UserManagement;
