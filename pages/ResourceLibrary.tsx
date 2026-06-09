import React, { useState, useEffect, useMemo, useCallback } from 'react';
import { 
  Folder, 
  File, 
  ChevronRight, 
  Search, 
  Plus, 
  Trash2, 
  LayoutGrid, 
  List, 
  ArrowLeft, 
  ExternalLink, 
  FileText, 
  FileCode, 
  FileArchive, 
  Video, 
  Home, 
  FolderPlus, 
  Library,
  ChevronLeft,
  X,
  Info,
  Edit2,
  ChevronUp,
  ChevronDown
} from 'lucide-react';
import { TeachingResource, User, UserRole, Branch } from '../types';
import { supabase, handleSupabaseError, getNowTimestamp } from '../supabase';

interface ResourceLibraryProps {
  user: User;
  notify: (msg: string, type?: 'success' | 'error' | 'info') => void;
  showModal: (config: any) => void;
  branches?: Branch[];
}

// Default Seed Data if Database is empty or fails (Disabled: set to empty array)
const TEMPLATE_SEED_RESOURCES: TeachingResource[] = [];

export const ResourceLibrary: React.FC<ResourceLibraryProps> = ({ user, notify, showModal, branches = [] }) => {
  const [resources, setResources] = useState<TeachingResource[]>([]);
  const [loading, setLoading] = useState(true);
  const [dbConnected, setDbConnected] = useState<boolean | null>(null);
  const [currentFolderId, setCurrentFolderId] = useState<string | null>(null);
  const [searchTerm, setSearchTerm] = useState('');
  const [viewMode, setViewMode] = useState<'grid' | 'list'>('grid');

  // Modals for Adding Folder or File
  const [isFolderModalOpen, setIsFolderModalOpen] = useState(false);
  const [isFileModalOpen, setIsFileModalOpen] = useState(false);

  // SQL code to display for 1-click schema sync
  const [showSqlGuide, setShowSqlGuide] = useState(false);

  // Form Fields
  const [newFolderName, setNewFolderName] = useState('');
  const [newFileName, setNewFileName] = useState('');
  const [newFileUrl, setNewFileUrl] = useState('');
  const [newFileNotes, setNewFileNotes] = useState('');
  const [newFileType, setNewFileType] = useState<'pdf' | 'doc' | 'zip' | 'video' | 'slide' | 'other'>('pdf');

  // Edit fields and state
  const [isEditModalOpen, setIsEditModalOpen] = useState(false);
  const [editingResource, setEditingResource] = useState<TeachingResource | null>(null);
  const [editName, setEditName] = useState('');
  const [editUrl, setEditUrl] = useState('');
  const [editNotes, setEditNotes] = useState('');
  const [editFileType, setEditFileType] = useState<'pdf' | 'doc' | 'zip' | 'video' | 'slide' | 'other'>('pdf');

  // Read Permissions & Display Custom Sorting Order States
  const [selectedBranches, setSelectedBranches] = useState<string[]>([]); // empty means unrestricted (all branches can view)
  const [selectedRoles, setSelectedRoles] = useState<string[]>([]);       // empty means unrestricted (all roles can view)
  const [sortOrderValue, setSortOrderValue] = useState<number>(0);

  // Check if current user is Master
  const isMaster = user.role === UserRole.MASTER;

  const loadFromLocalStorage = () => {
    const cached = localStorage.getItem('icancode_resources_v1');
    if (cached) {
      try {
        const parsed = JSON.parse(cached);
        const filtered = Array.isArray(parsed) 
          ? parsed.filter((r: any) => r && r.id && !r.id.startsWith('seed-') && r.createdBy !== 'System Master')
          : [];
        setResources(filtered);
        localStorage.setItem('icancode_resources_v1', JSON.stringify(filtered));
      } catch (err) {
        setResources(TEMPLATE_SEED_RESOURCES);
      }
    } else {
      setResources(TEMPLATE_SEED_RESOURCES);
      localStorage.setItem('icancode_resources_v1', JSON.stringify(TEMPLATE_SEED_RESOURCES));
    }
  };

  // Load Resources from Database (or Cache)
  const fetchResources = useCallback(async () => {
    setLoading(true);
    try {
      const { data, error } = await supabase
        .from('teaching_resources')
        .select('*')
        .order('name');

      if (error) {
        // Table may not exist yet, fallback gracefully to Local Storage
        console.warn('Database table teaching_resources might not exist yet. Using localStorage fallback.', error.message);
        setDbConnected(false);
        loadFromLocalStorage();
      } else {
        setDbConnected(true);
        if (data && data.length > 0) {
          // Normalize DB types to snakeCase to match CamelCase state
          const normalized: TeachingResource[] = data.map((item: any) => ({
            id: item.id,
            name: item.name,
            type: item.type,
            parentId: item.parent_id || null,
            url: item.url,
            fileType: item.file_type || 'other',
            notes: item.notes,
            createdAt: item.created_at,
            createdBy: item.created_by,
            allowedBranches: item.allowed_branches ? item.allowed_branches.split(',').filter(Boolean) : [],
            allowedRoles: item.allowed_roles ? item.allowed_roles.split(',').filter(Boolean) : [],
            sortOrder: typeof item.sort_order === 'number' ? item.sort_order : 0
          }));
          setResources(normalized);
          // Sync to cache
          localStorage.setItem('icancode_resources_v1', JSON.stringify(normalized));
        } else {
          // Empty state: The database exists and is empty.
          // Therefore, the current state of truth is empty. Clear localStorage of seeds as well!
          setResources([]);
          localStorage.setItem('icancode_resources_v1', JSON.stringify([]));
        }
      }
    } catch (err) {
      console.error('Error fetching teaching resources:', err);
      setDbConnected(false);
      loadFromLocalStorage();
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchResources();
  }, [fetchResources]);

  // Setup Real-time Changes Channel
  useEffect(() => {
    console.log('Connecting to realtime change updates for teaching_resources...');
    const channel = supabase.channel('teaching-resources-realtime')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'teaching_resources' }, (payload) => {
        console.log('Realtime postgres update received in teaching_resources:', payload);
        fetchResources();
      })
      .on('broadcast', { event: 'catalog_changed' }, (payload) => {
        console.log('Realtime broadcast update received:', payload);
        fetchResources();
      })
      .subscribe();

    return () => {
      supabase.removeChannel(channel);
    };
  }, [fetchResources]);

  // Helper function to broadcast changes instantly to all other sessions/tabs
  const triggerRealtimeBroadcast = () => {
    try {
      const channel = supabase.channel('teaching-resources-realtime');
      channel.send({
        type: 'broadcast',
        event: 'catalog_changed',
        payload: { sentAt: Date.now() }
      });
    } catch (err) {
      console.warn('Could not broadcast change notification:', err);
    }
  };

  // Sync back to Supabase AND localStorage helper
  const saveResource = async (newRes: TeachingResource) => {
    const nextResources = [...resources, newRes];
    setResources(nextResources);
    localStorage.setItem('icancode_resources_v1', JSON.stringify(nextResources));

    // Try posting to Supabase if it exists
    try {
      const { error } = await supabase
        .from('teaching_resources')
        .insert({
          id: newRes.id,
          name: newRes.name,
          type: newRes.type,
          parent_id: newRes.parentId,
          url: newRes.url || null,
          file_type: newRes.fileType || null,
          notes: newRes.notes || null,
          created_at: newRes.createdAt,
          created_by: newRes.createdBy,
          allowed_branches: newRes.allowedBranches && newRes.allowedBranches.length > 0 ? newRes.allowedBranches.join(',') : null,
          allowed_roles: newRes.allowedRoles && newRes.allowedRoles.length > 0 ? newRes.allowedRoles.join(',') : null,
          sort_order: newRes.sortOrder || 0
        });
      
      if (error) {
        console.warn('Backend tables are unavailable; successfully synced offline instead.');
        setDbConnected(false);
      } else {
        setDbConnected(true);
      }
    } catch (err) {
      console.warn('Offline Sync Mode Active');
      setDbConnected(false);
    }

    // Trigger instant reload for other tutors
    triggerRealtimeBroadcast();
  };

  // Edit and Update Resource helper
  const updateResource = async (updatedRes: TeachingResource) => {
    const nextResources = resources.map(r => r.id === updatedRes.id ? updatedRes : r);
    setResources(nextResources);
    localStorage.setItem('icancode_resources_v1', JSON.stringify(nextResources));

    try {
      const { error } = await supabase
        .from('teaching_resources')
        .update({
          name: updatedRes.name,
          url: updatedRes.url || null,
          file_type: updatedRes.fileType || null,
          notes: updatedRes.notes || null,
          allowed_branches: updatedRes.allowedBranches && updatedRes.allowedBranches.length > 0 ? updatedRes.allowedBranches.join(',') : null,
          allowed_roles: updatedRes.allowedRoles && updatedRes.allowedRoles.length > 0 ? updatedRes.allowedRoles.join(',') : null,
          sort_order: updatedRes.sortOrder || 0
        })
        .eq('id', updatedRes.id);

      if (error) {
        console.warn('Backend tables are unavailable during update; edited offline instead.');
        setDbConnected(false);
      } else {
        setDbConnected(true);
      }
    } catch (err) {
      console.warn('Offline edit active.');
      setDbConnected(false);
    }

    // Trigger instant reload for other tutors
    triggerRealtimeBroadcast();
  };

  const handleMoveUp = async (item: TeachingResource) => {
    const idx = itemsInCurrentFolder.findIndex(r => r.id === item.id);
    if (idx <= 0) return; // Already first
    const prevItem = itemsInCurrentFolder[idx - 1];
    
    const prevOrder = typeof prevItem.sortOrder === 'number' ? prevItem.sortOrder : 0;
    
    // Assign clean distinct values
    const targetOrder = Math.max(0, prevOrder - 1);
    const otherOrder = prevOrder;
    
    const updatedCurrent = { ...item, sortOrder: targetOrder };
    const updatedPrev = { ...prevItem, sortOrder: otherOrder };
    
    const nextResources = resources.map(r => {
      if (r.id === item.id) return updatedCurrent;
      if (r.id === prevItem.id) return updatedPrev;
      return r;
    });

    setResources(nextResources);
    localStorage.setItem('icancode_resources_v1', JSON.stringify(nextResources));
    
    try {
      await supabase.from('teaching_resources').update({ sort_order: targetOrder }).eq('id', item.id);
      await supabase.from('teaching_resources').update({ sort_order: otherOrder }).eq('id', prevItem.id);
      setDbConnected(true);
    } catch (err) {
      setDbConnected(false);
    }
    
    notify(`已向上微調 "${item.name}" 顯示排序`, 'success');
    triggerRealtimeBroadcast();
  };

  const handleMoveDown = async (item: TeachingResource) => {
    const idx = itemsInCurrentFolder.findIndex(r => r.id === item.id);
    if (idx < 0 || idx >= itemsInCurrentFolder.length - 1) return; // Already last
    const nextItem = itemsInCurrentFolder[idx + 1];
    
    const nextOrder = typeof nextItem.sortOrder === 'number' ? nextItem.sortOrder : 0;
    
    // Swap sorting order
    const targetOrder = nextOrder + 1;
    const otherOrder = nextOrder;
    
    const updatedCurrent = { ...item, sortOrder: targetOrder };
    const updatedNext = { ...nextItem, sortOrder: otherOrder };
    
    const nextResources = resources.map(r => {
      if (r.id === item.id) return updatedCurrent;
      if (r.id === nextItem.id) return updatedNext;
      return r;
    });

    setResources(nextResources);
    localStorage.setItem('icancode_resources_v1', JSON.stringify(nextResources));
    
    try {
      await supabase.from('teaching_resources').update({ sort_order: targetOrder }).eq('id', item.id);
      await supabase.from('teaching_resources').update({ sort_order: otherOrder }).eq('id', nextItem.id);
      setDbConnected(true);
    } catch (err) {
      setDbConnected(false);
    }
    
    notify(`已向下微調 "${item.name}" 顯示排序`, 'success');
    triggerRealtimeBroadcast();
  };

  const deleteResourceRecursive = async (targetId: string) => {
    // Collect child IDs recursively
    const getChildIds = (id: string): string[] => {
      const direct = resources.filter(r => r.parentId === id).map(r => r.id);
      return [...direct, ...direct.flatMap(d => getChildIds(d))];
    };

    const allIdsToDelete = [targetId, ...getChildIds(targetId)];
    const nextResources = resources.filter(r => !allIdsToDelete.includes(r.id));
    setResources(nextResources);
    localStorage.setItem('icancode_resources_v1', JSON.stringify(nextResources));

    // Try deleting from database as well
    try {
      const { error } = await supabase
        .from('teaching_resources')
        .delete()
        .in('id', allIdsToDelete);
        
      if (error) {
        console.warn('Backend database did not delete, successfully removed from offline fallback store.');
      }
    } catch(err) {
      console.warn('Offline Delete Complete');
    }

    // Trigger instant reload for other tutors
    triggerRealtimeBroadcast();
  };

  // Breadcrumbs Generator
  const breadcrumbs = useMemo(() => {
    const list: { id: string | null; name: string }[] = [{ id: null, name: '首頁資源庫' }];
    if (!currentFolderId) return list;

    const path: { id: string | null; name: string }[] = [];
    let currentId: string | null = currentFolderId;

    while (currentId) {
      // Find folder
      const folder = resources.find(r => r.id === currentId);
      if (folder) {
        path.unshift({ id: folder.id, name: folder.name });
        currentId = folder.parentId;
      } else {
        break;
      }
    }

    return [...list, ...path];
  }, [currentFolderId, resources]);

  // 1. Filter by branch & role permissions for non-master users (master can see everything)
  const visibleResources = useMemo(() => {
    if (isMaster) {
      return resources;
    }
    return resources.filter((res) => {
      // Check branch privileges
      if (res.allowedBranches && res.allowedBranches.length > 0) {
        const hasBranchAccess = res.allowedBranches.includes('all') || res.allowedBranches.includes(user.branchId);
        if (!hasBranchAccess) return false;
      }
      
      // Check role/identity group privileges
      if (res.allowedRoles && res.allowedRoles.length > 0) {
        if (res.allowedRoles.includes('all')) return true;

        const hasRoleAccess = res.allowedRoles.some(role => {
          // Normal exact match
          if (role === user.role) return true;
          
          // Alias manager with admin
          if (role === 'manager' && user.role === 'admin') return true;
          if (role === 'admin' && user.role === 'manager') return true;

          // "Manager 能夠看到 Tutor 的資源" -> If role is tutor, and current user is admin/manager
          if (role === 'tutor' && (user.role === 'admin' || user.role === 'manager')) {
            return true;
          }

          return false;
        });

        if (!hasRoleAccess) return false;
      }
      
      return true;
    });
  }, [resources, isMaster, user.branchId, user.role]);

  // 2. Sort by custom sorting order (lower number first), folder first, name fallback
  const sortedResources = useMemo(() => {
    const list = [...visibleResources];
    return list.sort((a, b) => {
      const orderA = a.sortOrder || 0;
      const orderB = b.sortOrder || 0;
      if (orderA !== orderB) {
        return orderA - orderB;
      }
      if (a.type !== b.type) {
        return a.type === 'folder' ? -1 : 1;
      }
      return a.name.localeCompare(b.name, 'zh-Hant');
    });
  }, [visibleResources]);

  // 3. Current Level Resources
  const itemsInCurrentFolder = useMemo(() => {
    return sortedResources.filter(r => r.parentId === currentFolderId);
  }, [sortedResources, currentFolderId]);

  const filteredItems = useMemo(() => {
    if (!searchTerm.trim()) return itemsInCurrentFolder;
    const query = searchTerm.toLowerCase();
    
    // In search mode, users can search things within the current level,
    // OR if they are in root, simple search across everything under this sub-tree.
    // Let's filter elements in current folder matching name or folder details
    return itemsInCurrentFolder.filter(item => 
      item.name.toLowerCase().includes(query) || 
      (item.notes && item.notes.toLowerCase().includes(query))
    );
  }, [itemsInCurrentFolder, searchTerm]);

  // Folder Action Hooks
  const openCreateFolderModal = () => {
    setSelectedBranches([]);
    setSelectedRoles([]);
    setSortOrderValue(0);
    setNewFolderName('');
    setIsFolderModalOpen(true);
  };

  const openCreateFileModal = () => {
    setSelectedBranches([]);
    setSelectedRoles([]);
    setSortOrderValue(0);
    setNewFileName('');
    setNewFileUrl('');
    setNewFileNotes('');
    setNewFileType('pdf');
    setIsFileModalOpen(true);
  };

  const handleCreateFolder = (e: React.FormEvent) => {
    e.preventDefault();
    if (!isMaster) {
      notify('只有 Master 權限人才可以管理教學資源庫', 'error');
      return;
    }
    if (!newFolderName.trim()) {
      notify('請輸入資料夾名稱', 'error');
      return;
    }

    const uniqueId = `folder-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`;
    const newFolder: TeachingResource = {
      id: uniqueId,
      name: newFolderName.trim(),
      type: 'folder',
      parentId: currentFolderId,
      createdAt: getNowTimestamp(),
      createdBy: user.fullName || user.username,
      allowedBranches: selectedBranches,
      allowedRoles: selectedRoles,
      sortOrder: sortOrderValue
    };

    saveResource(newFolder);
    notify(`資料夾 "${newFolder.name}" 創建成功`, 'success');
    setNewFolderName('');
    setIsFolderModalOpen(false);
  };

  const handleCreateFile = (e: React.FormEvent) => {
    e.preventDefault();
    if (!isMaster) {
      notify('只有 Master 權限人才可以管理教學資源庫', 'error');
      return;
    }
    if (!newFileName.trim()) {
      notify('請輸入資源/檔案名稱', 'error');
      return;
    }
    if (!newFileUrl.trim()) {
      notify('請提供 Google Drive 資源下載連結', 'error');
      return;
    }

    // Quick basic check to ensure link looks valid or starts with http
    if (!newFileUrl.trim().toLowerCase().startsWith('http')) {
      notify('驅動連結格式有誤，請提供完整的 http:// 或 https:// 網址', 'error');
      return;
    }

    const uniqueId = `file-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`;
    const newFile: TeachingResource = {
      id: uniqueId,
      name: newFileName.trim(),
      type: 'file',
      parentId: currentFolderId,
      url: newFileUrl.trim(),
      fileType: newFileType,
      notes: newFileNotes.trim() || undefined,
      createdAt: getNowTimestamp(),
      createdBy: user.fullName || user.username,
      allowedBranches: selectedBranches,
      allowedRoles: selectedRoles,
      sortOrder: sortOrderValue
    };

    saveResource(newFile);
    notify(`資源檔案 "${newFile.name}" 已成功發佈至目前資料夾`, 'success');
    
    // Clear Form
    setNewFileName('');
    setNewFileUrl('');
    setNewFileNotes('');
    setNewFileType('pdf');
    setIsFileModalOpen(false);
  };

  const handleDeleteItem = (target: TeachingResource) => {
    if (!isMaster) {
      notify('只有 Master 權限人才可以刪除資源', 'error');
      return;
    }

    const confirmMessage = target.type === 'folder' 
      ? `確定要刪除 "${target.name}" 嗎？\n這將會連帶清空其內部所有的子資料夾與檔案，此操作無法復原。`
      : `確定要從目錄中移除檔案 "${target.name}" 嗎？`;

    showModal({
      title: '確認刪除項目',
      message: confirmMessage,
      type: 'danger',
      onConfirm: async () => {
        await deleteResourceRecursive(target.id);
        notify(`"${target.name}" 及其內容已完全成功刪除`, 'success');
      }
    });
  };

  const handleEditClick = (target: TeachingResource) => {
    if (!isMaster) {
      notify('只有 Master 權限人才可以編輯資源', 'error');
      return;
    }
    setEditingResource(target);
    setEditName(target.name);
    setEditUrl(target.url || '');
    setEditNotes(target.notes || '');
    setEditFileType(target.fileType || 'pdf');

    setSelectedBranches(target.allowedBranches || []);
    setSelectedRoles(target.allowedRoles || []);
    setSortOrderValue(target.sortOrder || 0);

    setIsEditModalOpen(true);
  };

  const handleUpdateResourceSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!isMaster) {
      notify('只有 Master 權限人才可以編輯資源', 'error');
      return;
    }
    if (!editingResource) return;

    if (!editName.trim()) {
      notify('請輸入名稱', 'error');
      return;
    }

    if (editingResource.type === 'file') {
      if (!editUrl.trim()) {
        notify('請提供 Google Drive 資源下載連結', 'error');
        return;
      }
      if (!editUrl.trim().toLowerCase().startsWith('http')) {
        notify('驅動連結格式有誤，請提供完整的 http:// 或 https:// 網址', 'error');
        return;
      }
    }

    const updated: TeachingResource = {
      ...editingResource,
      name: editName.trim(),
      url: editingResource.type === 'file' ? editUrl.trim() : undefined,
      fileType: editingResource.type === 'file' ? editFileType : undefined,
      notes: editNotes.trim() || undefined,
      allowedBranches: selectedBranches,
      allowedRoles: selectedRoles,
      sortOrder: sortOrderValue
    };

    updateResource(updated);
    notify(`"${updated.name}" 已成功更新`, 'success');
    
    // Reset Edit State
    setEditingResource(null);
    setIsEditModalOpen(false);
  };

  // Helper icons getter
  const getFileIcon = (fileType?: string) => {
    switch (fileType) {
      case 'pdf':
        return <FileText className="w-5 h-5 text-red-500" />;
      case 'doc':
        return <FileCode className="w-5 h-5 text-brand-blue" />;
      case 'slide':
        return <FileText className="w-5 h-5 text-amber-500" />;
      case 'zip':
        return <FileArchive className="w-5 h-5 text-purple-500" />;
      case 'video':
        return <Video className="w-5 h-5 text-indigo-500" />;
      default:
        return <File className="w-5 h-5 text-gray-500" />;
    }
  };

  const getFileTypeText = (fileType?: string) => {
    switch (fileType) {
      case 'pdf': return 'PDF 文件';
      case 'doc': return 'Word 教案';
      case 'slide': return 'PPT 簡報';
      case 'zip': return 'ZIP 壓縮包';
      case 'video': return '教學影片';
      default: return '教學資源';
    }
  };

  const renderPermissionAndSortFields = () => {
    return (
      <div className="p-4 bg-gray-50 dark:bg-dark-bg/60 rounded-2xl border border-gray-100 dark:border-dark-border space-y-4">
        <h4 className="text-xs font-black text-gray-700 dark:text-gray-300 flex items-center gap-1.5">
          <Info className="w-4 h-4 text-brand-blue" />
          <span>設定分校讀取權限 & 排序學期資源</span>
        </h4>

        {/* Branches Selection */}
        <div className="space-y-1.5">
          <label className="text-[10px] font-black text-gray-400 uppercase tracking-wider block">
            可讀取分校 (未勾選代表所有分校均能讀取)
          </label>
          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={() => {
                if (selectedBranches.includes('all')) {
                  setSelectedBranches([]);
                } else {
                  setSelectedBranches(['all']);
                }
              }}
              className={`px-3 py-1.5 rounded-xl border text-left text-xs font-black transition-all flex items-center justify-between ${
                selectedBranches.includes('all')
                  ? 'border-brand-blue bg-brand-blue/10 text-brand-blue'
                  : 'border-gray-200 dark:border-dark-border text-gray-500 dark:text-gray-400 hover:bg-gray-100 dark:hover:bg-dark-card'
              }`}
            >
              <span>🌐 所有分校 (不限)</span>
              {selectedBranches.includes('all') && <span className="text-[10px] bg-brand-blue text-white px-1 rounded">✓</span>}
            </button>

            {!selectedBranches.includes('all') && branches && branches.map((b) => {
              const bIdAsString = String(b.id);
              const isChecked = selectedBranches.includes(bIdAsString);
              return (
                <button
                  key={b.id}
                  type="button"
                  onClick={() => {
                    if (isChecked) {
                      setSelectedBranches(selectedBranches.filter(id => id !== bIdAsString));
                    } else {
                      setSelectedBranches([...selectedBranches.filter(id => id !== 'all'), bIdAsString]);
                    }
                  }}
                  className={`px-3 py-1.5 rounded-xl border text-left text-xs font-black transition-all flex items-center justify-between ${
                    isChecked
                      ? 'border-brand-blue bg-brand-blue/10 text-brand-blue'
                      : 'border-gray-200 dark:border-dark-border text-gray-500 dark:text-gray-400 hover:bg-gray-100 dark:hover:bg-dark-card'
                  }`}
                >
                  <span className="truncate">{b.name}</span>
                  {isChecked && <span className="text-[10px] bg-brand-blue text-white px-1 rounded shrink-0">✓</span>}
                </button>
              );
            })}
          </div>
        </div>

        {/* Roles Selection */}
        <div className="space-y-1.5">
          <label className="text-[10px] font-black text-gray-400 uppercase tracking-wider block">
            可讀取身份租成員 (未勾選代表不限身份均能讀取)
          </label>
          <div className="flex flex-wrap gap-2">
            {[
              { id: 'all', label: '👥 不限身份' },
              { id: 'master', label: '👑 總校 (Master)' },
              { id: 'manager', label: '💼 分校主任 (Manager)' },
              { id: 'tutor', label: '🧑‍🏫 分校導師 (Tutor)' }
            ].map((r) => {
              const isChecked = selectedRoles.includes(r.id);
              return (
                <button
                  key={r.id}
                  type="button"
                  onClick={() => {
                    if (r.id === 'all') {
                      if (selectedRoles.includes('all')) {
                        setSelectedRoles([]);
                      } else {
                        setSelectedRoles(['all']);
                      }
                    } else {
                      if (isChecked) {
                        setSelectedRoles(selectedRoles.filter(id => id !== r.id));
                      } else {
                        setSelectedRoles([...selectedRoles.filter(id => id !== 'all'), r.id]);
                      }
                    }
                  }}
                  className={`px-3 py-1 bg-white dark:bg-dark-card rounded-full border text-xs font-black transition-all flex items-center gap-1 ${
                    isChecked
                      ? 'border-brand-teal bg-brand-teal/10 text-brand-teal'
                      : 'border-gray-250 dark:border-dark-border text-gray-500 dark:text-gray-400 hover:bg-gray-100 dark:hover:bg-dark-card'
                  }`}
                >
                  <span>{r.label}</span>
                  {isChecked && <span className="text-[10px] font-black">✓</span>}
                </button>
              );
            })}
          </div>
        </div>

        {/* Custom display sorting order */}
        <div className="space-y-1.55">
          <label className="text-[10px] font-black text-gray-400 uppercase tracking-wider block">
            自訂顯示排序代號 (數字越小排越前面，例如：0, 1, 2)
          </label>
          <div className="flex items-center gap-3">
            <input
              type="number"
              min={0}
              max={9999}
              value={sortOrderValue}
              onChange={(e) => setSortOrderValue(parseInt(e.target.value) || 0)}
              className="w-24 px-3 py-1.5 bg-white dark:bg-dark-bg border border-gray-200 dark:border-dark-border rounded-xl text-xs font-black outline-none text-gray-800 dark:text-gray-200"
            />
            <span className="text-[10px] text-gray-400 font-semibold leading-tight">
              同目錄底下也可以在外以箭頭 (Chevron) 自由上下移動項目修改排序
            </span>
          </div>
        </div>
      </div>
    );
  };

  return (
    <div className="space-y-6" id="resource_library_root_page">
      {/* HEADER SECTION */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 bg-white dark:bg-dark-card p-6 rounded-3xl border dark:border-dark-border shadow-sm">
        <div className="space-y-1">
          <h2 className="text-xl font-black text-gray-900 dark:text-gray-100 font-sans tracking-tight flex flex-wrap items-center gap-2">
            <Library className="w-6 h-6 text-brand-blue" />
            <span>教學資源庫</span>
            <span className="px-2.5 py-1 rounded-full text-[10px] font-black uppercase tracking-wider bg-green-500/10 text-green-500">
              {isMaster ? 'Master 管理特權' : '唯讀檢視模式'}
            </span>
            {dbConnected === true ? (
              <span className="px-2.5 py-1 rounded-full text-[10px] font-black uppercase tracking-wider bg-brand-blue/15 text-brand-blue font-bold">
                CLOUD SYNC ACTIVE ⚡
              </span>
            ) : dbConnected === false ? (
              <span className="px-2.5 py-1 rounded-full text-[10px] font-black uppercase tracking-wider bg-amber-500/15 text-amber-500 font-bold animate-pulse">
                OFFLINE LOCAL ONLY ⚠️
              </span>
            ) : (
              <span className="px-2.5 py-1 rounded-full text-[10px] font-black uppercase tracking-wider bg-gray-100 dark:bg-gray-800 text-gray-500 font-bold">
                連線檢測中...
              </span>
            )}
          </h2>
          <p className="text-xs text-gray-400 font-semibold font-sans">
            全體導師專用之教學教案及講義對應區。所有資源均採用 Google Drive 安全連結存放，可快連轉址下載。
          </p>
        </div>

        {/* Master Commands Bar */}
        {isMaster && (
          <div className="flex flex-wrap items-center gap-2">
            <button
              onClick={openCreateFolderModal}
              className="flex items-center gap-1.5 px-4 py-2.5 bg-brand-teal/10 hover:bg-brand-teal/20 text-brand-teal rounded-xl text-xs font-black transition-all"
            >
              <FolderPlus className="w-4 h-4" />
              <span>建立新資料夾</span>
            </button>
            <button
              onClick={openCreateFileModal}
              className="flex items-center gap-1.5 px-4 py-2.5 bg-brand-blue hover:bg-brand-blue/90 text-white rounded-xl text-xs font-black shadow-md shadow-brand-blue/15 transition-all"
            >
              <Plus className="w-4 h-4" />
              <span>發佈 Google Drive 檔案</span>
            </button>
          </div>
        )}
      </div>

      {/* CLOUD DATABASE CONNECTION ALERT */}
      {dbConnected === false && (
        <div className="bg-amber-50 dark:bg-amber-950/20 border border-amber-200 dark:border-amber-900/60 p-5 rounded-3xl flex flex-col md:flex-row items-start justify-between gap-4 shadow-sm animate-fade-in">
          <div className="space-y-1.5 flex-1">
            <h4 className="text-xs font-black text-amber-800 dark:text-amber-400 uppercase tracking-widest flex items-center gap-1.5">
              <span>⚠️ 檢測到雲端資料庫尚未配置表格</span>
              <span className="px-2 py-0.5 rounded-full text-[9px] bg-amber-500/10 text-amber-500 animate-pulse">LOCAL FALLBACK MODE</span>
            </h4>
            <p className="text-xs text-amber-700/95 dark:text-amber-300 font-semibold leading-relaxed">
              {isMaster 
                ? '系統偵測到您的 Supabase 還沒有「teaching_resources」資料表。目前更新僅保存在您當前瀏覽器本地 (localStorage)，因此其他使用者或設備無法看見。請以 Master 帳號點選右側按鈕複製 SQL 語報，並在 Supabase 執行以解鎖全體雲端集中同步！'
                : '系統偵測到雲端資料庫尚未配置資源庫。您目前看到的是本地預載快取。請聯繫 Master 管理員執行 SQL 以開啟跨設備雲端即時同步。'}
            </p>
          </div>
          {isMaster && (
            <button
              onClick={() => setShowSqlGuide(true)}
              className="px-4 py-2.5 bg-amber-500 hover:bg-amber-600 text-white rounded-xl text-xs font-black transition-all shadow-md shadow-amber-500/10 shrink-0 self-center md:self-auto"
            >
              獲取 SQL 創建指令碼 ⚡
            </button>
          )}
        </div>
      )}

      {/* FILTER & BREADCRUMB BAR */}
      <div className="bg-white dark:bg-dark-card p-4 rounded-3xl border dark:border-dark-border shadow-sm flex flex-col md:flex-row md:items-center justify-between gap-4">
        {/* Breadcrumbs Track */}
        <div className="flex flex-wrap items-center gap-1.5 text-xs font-black text-gray-600 dark:text-gray-300">
          <button 
            type="button"
            onClick={() => setCurrentFolderId(null)}
            className="hover:text-brand-blue flex items-center gap-1 p-1 rounded-lg hover:bg-gray-100 dark:hover:bg-dark-bg transition-all"
          >
            <Home className="w-4 h-4 text-gray-400" />
            <span>首頁</span>
          </button>
          
          {breadcrumbs.slice(1).map((crumb, idx) => (
            <React.Fragment key={crumb.id || idx}>
              <ChevronRight className="w-3.5 h-3.5 text-gray-400" />
              <button
                type="button"
                onClick={() => setCurrentFolderId(crumb.id)}
                className={`hover:text-brand-blue p-1 rounded-lg hover:bg-gray-100 dark:hover:bg-dark-bg transition-all max-w-[150px] truncate ${
                  idx === breadcrumbs.length - 2 ? 'text-brand-blue underline font-black bg-brand-blue/5' : ''
                }`}
              >
                {crumb.name}
              </button>
            </React.Fragment>
          ))}
        </div>

        {/* View mode and Search */}
        <div className="flex items-center gap-2">
          {/* Back button */}
          {currentFolderId && (
            <button
              type="button"
              onClick={() => {
                const current = resources.find(r => r.id === currentFolderId);
                setCurrentFolderId(current ? current.parentId : null);
              }}
              className="flex items-center gap-1 px-3 py-1.5 bg-gray-100 dark:bg-dark-bg hover:bg-gray-200 text-gray-700 dark:text-gray-300 rounded-xl text-xs font-black transition-all"
            >
              <ChevronLeft className="w-4 h-4" />
              <span>回上層</span>
            </button>
          )}

          {/* Search Box */}
          <div className="relative w-full md:w-60">
            <span className="absolute inset-y-0 left-0 flex items-center pl-3 pointer-events-none text-gray-400">
              <Search className="w-4 h-4" />
            </span>
            <input
              type="text"
              placeholder="搜尋目前檔案/備註..."
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              className="pl-9 pr-4 py-2 w-full bg-gray-50 dark:bg-dark-bg border border-gray-200 dark:border-dark-border rounded-xl text-xs focus:ring-1 focus:ring-brand-blue outline-none dark:text-gray-200"
            />
            {searchTerm && (
              <button 
                onClick={() => setSearchTerm('')}
                className="absolute inset-y-0 right-0 flex items-center pr-3 text-gray-400 hover:text-gray-600"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          {/* Switch Grid/List Layout */}
          <div className="flex items-center bg-gray-100/80 dark:bg-dark-bg p-1 rounded-xl border dark:border-dark-border gap-0.5">
            <button
              onClick={() => setViewMode('grid')}
              className={`p-1.5 rounded-lg transition-all ${
                viewMode === 'grid' ? 'bg-white dark:bg-dark-card shadow-sm text-brand-blue' : 'text-gray-400 hover:text-gray-600'
              }`}
              title="網格模式"
            >
              <LayoutGrid className="w-4 h-4" />
            </button>
            <button
              onClick={() => setViewMode('list')}
              className={`p-1.5 rounded-lg transition-all ${
                viewMode === 'list' ? 'bg-white dark:bg-dark-card shadow-sm text-brand-blue' : 'text-gray-400 hover:text-gray-600'
              }`}
              title="列表模式"
            >
              <List className="w-4 h-4" />
            </button>
          </div>
        </div>
      </div>

      {/* FILE EXPLORER SHELF */}
      {loading ? (
        <div className="bg-white dark:bg-dark-card rounded-3xl p-12 border dark:border-dark-border shadow-sm flex flex-col items-center justify-center space-y-3">
          <div className="w-8 h-8 rounded-full border-2 border-brand-blue border-r-transparent animate-spin"></div>
          <p className="text-xs text-gray-400 font-bold">教育雲端教材加載中...</p>
        </div>
      ) : filteredItems.length === 0 ? (
        <div className="bg-white dark:bg-dark-card rounded-3xl p-12 border dark:border-dark-border shadow-sm flex flex-col items-center justify-center text-center space-y-4">
          <div className="w-16 h-16 rounded-3xl bg-gray-50 dark:bg-dark-bg flex items-center justify-center text-gray-300">
            <Folder className="w-8 h-8" />
          </div>
          <div className="space-y-1">
            <h4 className="text-sm font-black text-gray-700 dark:text-gray-300">此資料夾目前空空如也</h4>
            <p className="text-xs text-gray-400 max-w-sm mx-auto font-medium">
              {searchTerm 
                ? '找不到符合您搜尋關鍵字的檔案與資料夾，請更換字串。' 
                : 'Master 管理員尚未添加任何檔案或講義，或檔案存放已被移置。'}
            </p>
          </div>
          {isMaster && (
            <div className="flex gap-2 justify-center pt-2">
              <button
                onClick={openCreateFolderModal}
                className="px-4 py-2 bg-gray-100 hover:bg-gray-200 dark:bg-dark-bg dark:hover:bg-dark-border text-gray-600 dark:text-gray-300 rounded-xl text-xs font-black transition-all"
              >
                新增資料夾
              </button>
              <button
                onClick={openCreateFileModal}
                className="px-4 py-2 bg-brand-blue text-white rounded-xl text-xs font-black transition-all shadow-md shadow-brand-blue/15"
              >
                新增雲端檔案
              </button>
            </div>
          )}
        </div>
      ) : viewMode === 'grid' ? (
        /* GRID VIEW LAYOUT */
        <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 gap-4">
          {filteredItems.map((item) => (
            <div
              key={item.id}
              className={`group relative bg-white dark:bg-dark-card rounded-2xl border border-gray-100 dark:border-dark-border p-4 shadow-sm hover:shadow-md hover:border-gray-200 dark:hover:border-dark-border/80 transition-all flex flex-col h-40 justify-between ${
                item.type === 'folder' ? 'cursor-pointer' : ''
              }`}
              onClick={() => {
                if (item.type === 'folder') {
                  setCurrentFolderId(item.id);
                  setSearchTerm('');
                }
              }}
            >
              <div className="space-y-1">
                {/* Primary Content Icon and Badge */}
                <div className="flex items-start justify-between">
                  <div className="p-2 rounded-xl bg-gray-50 dark:bg-dark-bg group-hover:scale-105 transition-all">
                    {item.type === 'folder' ? (
                      <Folder className="w-6 h-6 text-amber-500 fill-amber-400/10" />
                    ) : (
                      getFileIcon(item.fileType)
                    )}
                  </div>

                  {/* Extra master tools */}
                  {isMaster && (
                    <div className="flex items-center gap-1 opacity-0 group-hover:opacity-100 transition-all">
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          handleMoveUp(item);
                        }}
                        className="p-1.5 text-gray-400 hover:text-brand-teal rounded-lg hover:bg-gray-100 dark:hover:bg-dark-bg transition-all"
                        title="向上移"
                      >
                        <ChevronUp className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          handleMoveDown(item);
                        }}
                        className="p-1.5 text-gray-400 hover:text-brand-teal rounded-lg hover:bg-gray-100 dark:hover:bg-dark-bg transition-all"
                        title="向下移"
                      >
                        <ChevronDown className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          handleEditClick(item);
                        }}
                        className="p-1.5 text-gray-400 hover:text-brand-blue rounded-lg hover:bg-gray-100 dark:hover:bg-dark-bg transition-all"
                        title="編輯資訊"
                      >
                        <Edit2 className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          handleDeleteItem(item);
                        }}
                        className="p-1.5 text-gray-400 hover:text-red-500 rounded-lg hover:bg-gray-100 dark:hover:bg-dark-bg transition-all"
                        title="刪除"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  )}
                </div>

                {/* Info Text */}
                <h4 className="text-xs font-black text-gray-800 dark:text-gray-200 line-clamp-2 leading-relaxed pt-1 break-all select-all">
                  {item.name}
                </h4>

                {item.notes && (
                  <p className="text-[10px] text-gray-400 dark:text-gray-500 font-semibold line-clamp-1">
                    {item.notes}
                  </p>
                )}
              </div>

              {/* Footer details */}
              <div className="flex items-center justify-between border-t border-gray-100 dark:border-dark-border/50 pt-2 text-[9px] text-gray-400 font-bold font-sans">
                <span>{item.type === 'folder' ? '資料夾' : getFileTypeText(item.fileType)}</span>
                
                {item.type === 'file' ? (
                  <a
                    href={item.url}
                    target="_blank"
                    referrerPolicy="no-referrer"
                    onClick={(e) => e.stopPropagation()}
                    className="flex items-center gap-1 text-brand-blue hover:underline bg-brand-blue/5 px-2 py-1 rounded-md"
                  >
                    <span>Google Drive</span>
                    <ExternalLink className="w-2.5 h-2.5" />
                  </a>
                ) : (
                  <span className="text-amber-500">
                    {resources.filter(r => r.parentId === item.id).length} 項
                  </span>
                )}
              </div>
            </div>
          ))}
        </div>
      ) : (
        /* LIST VIEW LAYOUT */
        <div className="bg-white dark:bg-dark-card rounded-3xl border dark:border-dark-border shadow-sm overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="bg-gray-50 dark:bg-dark-bg/60 border-b border-gray-100 dark:border-dark-border text-[10px] font-black text-gray-400 uppercase tracking-widest">
                  <th className="px-6 py-4">名稱</th>
                  <th className="px-6 py-4">類型</th>
                  <th className="px-6 py-4">備註簡述</th>
                  <th className="px-6 py-4 text-center">下載 / 操作</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100 dark:divide-dark-border/50">
                {filteredItems.map((item) => (
                  <tr
                    key={item.id}
                    className={`hover:bg-gray-50/50 dark:hover:bg-dark-bg/20 transition-all font-sans ${
                      item.type === 'folder' ? 'cursor-pointer' : ''
                    }`}
                    onClick={() => {
                      if (item.type === 'folder') {
                        setCurrentFolderId(item.id);
                        setSearchTerm('');
                      }
                    }}
                  >
                    <td className="px-6 py-4 font-black text-xs text-gray-800 dark:text-gray-200">
                      <div className="flex items-center gap-2.5">
                        {item.type === 'folder' ? (
                          <Folder className="w-4 h-4 text-amber-500 fill-amber-400/10 shrink-0" />
                        ) : (
                          getFileIcon(item.fileType)
                        )}
                        <span className="break-all">{item.name}</span>
                      </div>
                    </td>
                    <td className="px-6 py-4 text-xs font-black text-gray-400">
                      {item.type === 'folder' ? (
                        <span className="text-amber-500">
                          資料夾 ({resources.filter(r => r.parentId === item.id).length} 項)
                        </span>
                      ) : (
                        getFileTypeText(item.fileType)
                      )}
                    </td>
                    <td className="px-6 py-4 text-xs font-semibold text-gray-400 max-w-xs truncate">
                      {item.notes || '—'}
                    </td>
                    <td className="px-6 py-4" onClick={(e) => e.stopPropagation()}>
                      <div className="flex items-center justify-center gap-2">
                        {item.type === 'file' ? (
                          <a
                            href={item.url}
                            target="_blank"
                            referrerPolicy="no-referrer"
                            className="flex items-center gap-1.5 px-3 py-1.5 bg-brand-blue/10 hover:bg-brand-blue/20 text-brand-blue rounded-xl text-xs font-black transition-all"
                          >
                            <span>Google Drive 下載</span>
                            <ExternalLink className="w-3.5 h-3.5" />
                          </a>
                        ) : (
                          <button
                            onClick={() => {
                              setCurrentFolderId(item.id);
                              setSearchTerm('');
                            }}
                            className="flex items-center gap-1 px-3 py-1.5 bg-amber-500/10 hover:bg-amber-500/20 text-amber-500 rounded-xl text-xs font-black transition-all"
                          >
                            <span>打開資路</span>
                          </button>
                        )}

                        {isMaster && (
                          <div className="flex items-center gap-1">
                            <button
                              onClick={() => handleMoveUp(item)}
                              className="p-2 text-gray-400 hover:text-brand-teal rounded-xl hover:bg-gray-100 dark:hover:bg-dark-bg/60 transition-all"
                              title="向上移"
                            >
                              <ChevronUp className="w-4 h-4" />
                            </button>
                            <button
                              onClick={() => handleMoveDown(item)}
                              className="p-2 text-gray-400 hover:text-brand-teal rounded-xl hover:bg-gray-100 dark:hover:bg-dark-bg/60 transition-all"
                              title="向下移"
                            >
                              <ChevronDown className="w-4 h-4" />
                            </button>
                            <button
                              onClick={() => handleEditClick(item)}
                              className="p-2 text-gray-400 hover:text-brand-blue rounded-xl hover:bg-gray-100 dark:hover:bg-dark-bg/60 transition-all"
                              title="編輯資訊"
                            >
                              <Edit2 className="w-4 h-4" />
                            </button>
                            <button
                              onClick={() => handleDeleteItem(item)}
                              className="p-2 text-gray-400 hover:text-red-500 rounded-xl hover:bg-gray-100 dark:hover:bg-dark-bg/60 transition-all"
                              title="刪除"
                            >
                              <Trash2 className="w-4 h-4" />
                            </button>
                          </div>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* QUICK INSTRUCTIONS BANNER */}
      <div className="bg-indigo-50 dark:bg-dark-card p-4 rounded-3xl border border-indigo-100 dark:border-dark-border flex gap-3">
        <Info className="w-5 h-5 text-indigo-500 shrink-0 mt-0.5" />
        <div className="space-y-1">
          <h4 className="text-xs font-black text-indigo-900 dark:text-gray-200">
            貼心說明：如何在雲端使用此資源庫？
          </h4>
          <ul className="text-[11px] text-indigo-700/90 dark:text-gray-400 font-semibold space-y-1 list-disc list-inside">
            <li>全體導師與行政均可以檢視和共享此處的資源、大綱，但 <b>只有 Master 高級權限帳戶</b> 才有編修與刪增的權力。</li>
            <li>在創建連結時，強烈建議您將 Google Drive 檔案共用權限設為「知道連結的所有人(檢視者)」，以利所有同仁點開即下載。</li>
            <li>您若要在 Supabase 主機端同步發佈，可手動於資料庫管理台執行表單建立。</li>
          </ul>
        </div>
      </div>

      {/* ==================================================================== */}
      {/* MODAL 1: CREATE NEW FOLDER */}
      {/* ==================================================================== */}
      {isFolderModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-xs">
          <div className="bg-white dark:bg-dark-card rounded-3xl border dark:border-dark-border p-6 max-w-md w-full space-y-4 shadow-xl">
            <div className="flex items-center justify-between border-b pb-3 dark:border-dark-border">
              <h3 className="text-sm font-black text-gray-900 dark:text-gray-100 flex items-center gap-1.5">
                <FolderPlus className="w-5 h-5 text-amber-500" />
                <span>建立新資源資料夾</span>
              </h3>
              <button 
                onClick={() => setIsFolderModalOpen(false)}
                className="p-1 text-gray-400 hover:text-gray-600 rounded-lg"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            
            <form onSubmit={handleCreateFolder} className="space-y-4">
              <div className="space-y-1.5">
                <label className="text-[11px] font-black text-gray-400 uppercase tracking-wider">
                  資料夾名稱
                </label>
                <input
                  type="text"
                  placeholder="例如: LEGO Advanced Programming"
                  value={newFolderName}
                  onChange={(e) => setNewFolderName(e.target.value)}
                  className="w-full px-4 py-2.5 bg-gray-50 dark:bg-dark-bg border border-gray-200 dark:border-dark-border rounded-xl text-xs outline-none focus:ring-1 focus:ring-brand-blue text-gray-800 dark:text-gray-200"
                  required
                  autoFocus
                />
              </div>

              {renderPermissionAndSortFields()}

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setIsFolderModalOpen(false)}
                  className="px-4 py-2 bg-gray-100 hover:bg-gray-200 dark:bg-dark-bg dark:hover:bg-dark-border text-gray-600 dark:text-gray-400 rounded-xl text-xs font-black transition-all"
                >
                  取消
                </button>
                <button
                  type="submit"
                  className="px-4 py-2 bg-brand-teal text-white rounded-xl text-xs font-black transition-all shadow-md shadow-brand-teal/15"
                >
                  確認建立
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ==================================================================== */}
      {/* MODAL 2: CREATE NEW FILE RESOURCE */}
      {/* ==================================================================== */}
      {isFileModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-xs">
          <div className="bg-white dark:bg-dark-card rounded-3xl border dark:border-dark-border p-6 max-w-md w-full space-y-4 shadow-xl max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between border-b pb-3 dark:border-dark-border">
              <h3 className="text-sm font-black text-gray-900 dark:text-gray-100 flex items-center gap-1.5">
                <Plus className="w-5 h-5 text-brand-blue" />
                <span>發布雲端 Google Drive 資源</span>
              </h3>
              <button 
                onClick={() => {
                  setIsFileModalOpen(false);
                }}
                className="p-1 text-gray-400 hover:text-gray-600 rounded-lg"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            
            <form onSubmit={handleCreateFile} className="space-y-4">
              <div className="space-y-1.5">
                <label className="text-[11px] font-black text-gray-400 uppercase tracking-wider">
                  資源 / 檔案名稱
                </label>
                <input
                  type="text"
                  placeholder="例如: Scratch L1 課堂簡報.ppt"
                  value={newFileName}
                  onChange={(e) => setNewFileName(e.target.value)}
                  className="w-full px-4 py-2.5 bg-gray-50 dark:bg-dark-bg border border-gray-200 dark:border-dark-border rounded-xl text-xs outline-none focus:ring-1 focus:ring-brand-blue text-gray-800 dark:text-gray-200"
                  required
                />
              </div>

              <div className="grid grid-cols-2 gap-4">
                <div className="space-y-1.5">
                  <label className="text-[11px] font-black text-gray-400 uppercase tracking-wider">
                    資源類型標記
                  </label>
                  <select
                    value={newFileType}
                    onChange={(e) => setNewFileType(e.target.value as any)}
                    className="w-full px-3 py-2.5 bg-gray-50 dark:bg-dark-bg border border-gray-200 dark:border-dark-border rounded-xl text-xs outline-none text-gray-800 dark:text-gray-200"
                  >
                    <option value="pdf">PDF 文件 (.pdf)</option>
                    <option value="doc">Word 教案說明 (.docx)</option>
                    <option value="slide">PowerPoint 簡報 (.ppt)</option>
                    <option value="zip">ZIP 壓縮示範檔 (.zip)</option>
                    <option value="video">教學影片 (.mp4)</option>
                    <option value="other">其他</option>
                  </select>
                </div>

                <div className="space-y-1.5">
                  <label className="text-[11px] font-black text-gray-400 uppercase tracking-wider">
                    存放歸類
                  </label>
                  <div className="w-full px-3 py-2.5 bg-gray-100 dark:bg-dark-bg text-gray-500 font-bold text-xs rounded-xl truncate">
                    {breadcrumbs[breadcrumbs.length - 1].name}
                  </div>
                </div>
              </div>

              <div className="space-y-1.5">
                <label className="text-[11px] font-black text-gray-400 uppercase tracking-wider">
                  Google Drive 安全下載/共享連結
                </label>
                <input
                  type="text"
                  placeholder="https://drive.google.com/file/d/... /view?usp=sharing"
                  value={newFileUrl}
                  onChange={(e) => setNewFileUrl(e.target.value)}
                  className="w-full px-4 py-2.5 bg-gray-50 dark:bg-dark-bg border border-gray-200 dark:border-dark-border rounded-xl text-xs outline-none focus:ring-1 focus:ring-brand-blue text-gray-800 dark:text-gray-200"
                  required
                />
                <p className="text-[10px] text-gray-400 font-semibold font-sans">
                  * 請確保留有檢視存取權，以利中心導師可以輕鬆點選轉網頁下載教材。
                </p>
              </div>

              <div className="space-y-1.5">
                <label className="text-[11px] font-black text-gray-400 uppercase tracking-wider">
                  補充備註 (選填)
                </label>
                <textarea
                  placeholder="可寫入檔案介紹，操作配載的硬體版號等輔助提示..."
                  value={newFileNotes}
                  onChange={(e) => setNewFileNotes(e.target.value)}
                  rows={2}
                  className="w-full px-4 py-2.5 bg-gray-50 dark:bg-dark-bg border border-gray-200 dark:border-dark-border rounded-xl text-xs outline-none focus:ring-1 focus:ring-brand-blue text-gray-800 dark:text-gray-200 resize-none"
                />
              </div>

              {renderPermissionAndSortFields()}

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setIsFileModalOpen(false)}
                  className="px-4 py-2 bg-gray-100 hover:bg-gray-200 dark:bg-dark-bg dark:hover:bg-dark-border text-gray-600 dark:text-gray-400 rounded-xl text-xs font-black transition-all"
                >
                  取消
                </button>
                <button
                  type="submit"
                  className="px-4 py-2 bg-brand-blue text-white rounded-xl text-xs font-black transition-all shadow-md shadow-brand-blue/15"
                >
                  發布資源
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ==================================================================== */}
      {/* MODAL 3: SQL GUIDE MODAL FOR MASTER */}
      {/* ==================================================================== */}
      {showSqlGuide && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/70 backdrop-blur-xs">
          <div className="bg-white dark:bg-dark-card rounded-3xl border dark:border-dark-border p-6 max-w-2xl w-full space-y-4 shadow-2xl max-h-[85vh] overflow-y-auto">
            <div className="flex items-center justify-between border-b pb-3 dark:border-dark-border">
              <div className="flex items-center gap-2">
                <Library className="w-5 h-5 text-brand-blue" />
                <h3 className="text-sm font-black text-gray-900 dark:text-gray-100">
                  初始化 Supabase 教學資源庫表格
                </h3>
              </div>
              <button 
                onClick={() => setShowSqlGuide(false)}
                className="p-1 text-gray-400 hover:text-gray-600 rounded-lg"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            
            <div className="space-y-4">
              <p className="text-xs text-gray-500 font-semibold leading-relaxed">
                為讓跨帳戶的導師可以即時檢視和同步您新增的資料夾與 Google Drive 連結，請複製下方 SQL 碼，至您的 
                <a href="https://supabase.com/" target="_blank" rel="noreferrer" className="text-brand-blue font-bold px-1 hover:underline">Supabase SQL Editor (SQL 編輯器)</a>
                中貼上並執行：
              </p>
              
              <div className="relative">
                <pre className="bg-gray-900 text-gray-100 text-[10px] p-4 rounded-xl font-mono overflow-x-auto max-h-60 leading-normal border border-gray-800">
{`-- 1. 建立教學資源庫與目錄表
CREATE TABLE IF NOT EXISTS teaching_resources (
    id VARCHAR(100) PRIMARY KEY,
    name VARCHAR(255) NOT NULL,
    type VARCHAR(50) NOT NULL,
    parent_id VARCHAR(100),
    url TEXT,
    file_type VARCHAR(50),
    notes TEXT,
    created_at VARCHAR(100) NOT NULL,
    created_by VARCHAR(255) NOT NULL
);

-- 2. 建立遞迴及檢索效能索引
CREATE INDEX IF NOT EXISTS teaching_resources_parent_idx ON teaching_resources(parent_id);

-- 3. 啟用 RLS 與免權限公開讀寫操作
ALTER TABLE teaching_resources ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Enable public access for teaching_resources" ON teaching_resources;
CREATE POLICY "Enable public access for teaching_resources" 
ON teaching_resources FOR ALL 
USING (true) 
WITH CHECK (true);`}
                </pre>
                <button
                  type="button"
                  onClick={() => {
                    const sqlCode = `-- 1. 建立教學資源庫與目錄表
CREATE TABLE IF NOT EXISTS teaching_resources (
    id VARCHAR(100) PRIMARY KEY,
    name VARCHAR(255) NOT NULL,
    type VARCHAR(50) NOT NULL,
    parent_id VARCHAR(100),
    url TEXT,
    file_type VARCHAR(50),
    notes TEXT,
    created_at VARCHAR(100) NOT NULL,
    created_by VARCHAR(255) NOT NULL
);

-- 2. 建立遞迴及檢索效能索引
CREATE INDEX IF NOT EXISTS teaching_resources_parent_idx ON teaching_resources(parent_id);

-- 3. 啟用 RLS 與免權限公開讀寫操作
ALTER TABLE teaching_resources ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Enable public access for teaching_resources" ON teaching_resources;
CREATE POLICY "Enable public access for teaching_resources" 
ON teaching_resources FOR ALL 
USING (true) 
WITH CHECK (true);`;
                    navigator.clipboard.writeText(sqlCode);
                    notify('SQL 指令碼複製成功！請貼上至 Supabase 點選 Run 執行', 'success');
                  }}
                  className="absolute top-2 right-2 px-3 py-1 bg-zinc-850 hover:bg-zinc-800 text-gray-300 rounded-lg text-[9px] font-bold transition-all border border-zinc-700 cursor-pointer"
                >
                  複製 SQL 語法 📋
                </button>
              </div>

              <div className="bg-blue-50 dark:bg-blue-950/20 p-3.5 rounded-xl border border-blue-100 dark:border-blue-950 flex gap-2">
                <Info className="w-4 h-4 text-brand-blue shrink-0 mt-0.5" />
                <div className="space-y-0.5 text-[10px] text-brand-blue font-semibold">
                  <p className="font-bold">執行成功後：</p>
                  <ol className="list-decimal list-inside ml-1 space-y-0.5 mt-1">
                    <li>請刷新或重新載入此頁面</li>
                    <li>綠色標記將呈現 <b>「CLOUD SYNC ACTIVE ⚡」</b> 代表全體雲端同步已啟用，您的更新其他帳戶就能即時看到了！</li>
                  </ol>
                </div>
              </div>
            </div>

            <div className="flex justify-end pt-2">
              <button
                type="button"
                onClick={() => setShowSqlGuide(false)}
                className="px-4 py-2 bg-gray-100 hover:bg-gray-200 dark:bg-dark-bg dark:hover:bg-dark-border text-gray-600 dark:text-gray-400 rounded-xl text-xs font-black transition-all"
              >
                關閉
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ==================================================================== */}
      {/* MODAL 4: EDIT RESOURCE MODAL FOR MASTER */}
      {/* ==================================================================== */}
      {isEditModalOpen && editingResource && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/70 backdrop-blur-xs">
          <div className="bg-white dark:bg-dark-card rounded-3xl border dark:border-dark-border p-6 max-w-md w-full space-y-4 shadow-2xl animate-fade-in max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between border-b pb-3 dark:border-dark-border">
              <div className="flex items-center gap-2">
                <Edit2 className="w-5 h-5 text-brand-blue" />
                <h3 className="text-sm font-black text-gray-900 dark:text-gray-100 font-sans">
                  編輯 {editingResource.type === 'folder' ? '資料夾' : '外部資源'} 資訊
                </h3>
              </div>
              <button 
                onClick={() => {
                  setIsEditModalOpen(false);
                  setEditingResource(null);
                }}
                className="p-1 text-gray-400 hover:text-gray-600 dark:hover:text-gray-200 rounded-lg"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleUpdateResourceSubmit} className="space-y-4">
              <div className="space-y-1.5">
                <label className="text-[11px] font-black text-gray-400 uppercase tracking-wider">
                  {editingResource.type === 'folder' ? '資料夾名稱' : '資源項目名稱'}
                </label>
                <input
                  type="text"
                  placeholder="請輸入名稱"
                  value={editName}
                  onChange={(e) => setEditName(e.target.value)}
                  className="w-full px-4 py-2.5 bg-gray-50 dark:bg-dark-bg border border-gray-200 dark:border-dark-border rounded-xl text-xs outline-none focus:ring-1 focus:ring-brand-blue text-gray-800 dark:text-gray-200 font-bold"
                  required
                />
              </div>

              {editingResource.type === 'file' && (
                <>
                  <div className="grid grid-cols-2 gap-4">
                    <div className="space-y-1.5">
                      <label className="text-[11px] font-black text-gray-400 uppercase tracking-wider">
                        檔案類型
                      </label>
                      <select
                        value={editFileType}
                        onChange={(e: any) => setEditFileType(e.target.value)}
                        className="w-full px-3 py-2.5 bg-gray-50 dark:bg-dark-bg border border-gray-200 dark:border-dark-border rounded-xl text-xs outline-none text-gray-800 dark:text-gray-200 font-bold"
                      >
                        <option value="pdf">PDF 文件 (.pdf)</option>
                        <option value="doc">Word 教案說明 (.docx)</option>
                        <option value="slide">PowerPoint 簡報 (.ppt)</option>
                        <option value="zip">ZIP 壓縮示範檔 (.zip)</option>
                        <option value="video">教學影片 (.mp4)</option>
                        <option value="other">其他</option>
                      </select>
                    </div>

                    <div className="space-y-1.5">
                      <label className="text-[11px] font-black text-gray-400 uppercase tracking-wider">
                        存放分類
                      </label>
                      <div className="w-full px-3 py-2.5 bg-gray-100 dark:bg-dark-bg text-gray-500 font-bold text-xs rounded-xl truncate">
                        {breadcrumbs[breadcrumbs.length - 1].name}
                      </div>
                    </div>
                  </div>

                  <div className="space-y-1.5">
                    <label className="text-[11px] font-black text-gray-400 uppercase tracking-wider">
                      Google Drive 共享下載連結
                    </label>
                    <input
                      type="text"
                      placeholder="https://drive.google.com/file/d/... /view?usp=sharing"
                      value={editUrl}
                      onChange={(e) => setEditUrl(e.target.value)}
                      className="w-full px-4 py-2.5 bg-gray-50 dark:bg-dark-bg border border-gray-200 dark:border-dark-border rounded-xl text-xs outline-none focus:ring-1 focus:ring-brand-blue text-gray-800 dark:text-gray-200 font-semibold animate-fade-in"
                      required
                    />
                  </div>
                </>
              )}

              <div className="space-y-1.5">
                <label className="text-[11px] font-black text-gray-400 uppercase tracking-wider">
                  補充備註 (選填)
                </label>
                <textarea
                  placeholder="可寫入教材簡述、學習階段、對應教具等輔助提示..."
                  value={editNotes}
                  onChange={(e) => setEditNotes(e.target.value)}
                  rows={3}
                  className="w-full px-4 py-2.5 bg-gray-50 dark:bg-dark-bg border border-gray-200 dark:border-dark-border rounded-xl text-xs outline-none focus:ring-1 focus:ring-brand-blue text-gray-800 dark:text-gray-200 resize-none font-semibold"
                />
              </div>

              {renderPermissionAndSortFields()}

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => {
                    setIsEditModalOpen(false);
                    setEditingResource(null);
                  }}
                  className="px-4 py-2 bg-gray-100 hover:bg-gray-200 dark:bg-dark-bg dark:hover:bg-dark-border text-gray-600 dark:text-gray-400 rounded-xl text-xs font-black transition-all"
                >
                  取消
                </button>
                <button
                  type="submit"
                  className="px-4 py-2 bg-brand-blue text-white rounded-xl text-xs font-black transition-all shadow-md shadow-brand-blue/15"
                >
                  確認更新
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
