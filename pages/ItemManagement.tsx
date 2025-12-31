
import React, { useState, useMemo, useRef } from 'react';
import { 
  Settings, 
  PlusCircle, 
  Trash2,
  Edit2,
  Search,
  Award,
  Smartphone,
  Layers,
  BookOpen,
  X,
  ChevronDown,
  Database,
  Info,
  Check,
  ChevronUp,
  MoveVertical,
  GripVertical,
  ListOrdered,
  Save
} from 'lucide-react';
import { InventoryItem, User, UserRole, Branch } from '../types';
import { supabase, handleSupabaseError } from '../supabase';

interface ItemManagementProps {
  items: InventoryItem[];
  setItems: React.Dispatch<React.SetStateAction<InventoryItem[]>>;
  branches: Branch[];
  user: User;
  notify: (msg: string, type?: 'success' | 'error' | 'info') => void;
  showModal: (config: any) => void;
}

const ItemManagement: React.FC<ItemManagementProps> = ({ items, setItems, branches, user, notify, showModal }) => {
  const [searchTerm, setSearchTerm] = useState('');
  const [isSyncing, setIsSyncing] = useState(false);
  const [isSortingMode, setIsSortingMode] = useState(false);
  const [draggedItemIndex, setDraggedItemIndex] = useState<number | null>(null);
  const [localItems, setLocalItems] = useState<InventoryItem[]>([]);
  
  const mainCategories = [
    { id: 'Material', label: '教材物資', icon: BookOpen, activeClass: 'bg-brand-blue shadow-brand-blue/30 text-white', hoverClass: 'hover:text-brand-blue' },
    { id: 'Certificate', label: '證書模板', icon: Award, activeClass: 'bg-brand-pink shadow-brand-pink/30 text-white', hoverClass: 'hover:text-brand-pink' },
    { id: 'Account', label: '編程帳戶', icon: Smartphone, activeClass: 'bg-brand-teal shadow-brand-teal/30 text-white', hoverClass: 'hover:text-brand-teal' }
  ];

  const [activeTab, setActiveTab] = useState<string>('Material');
  const [isAddModalOpen, setIsAddModalOpen] = useState(false);
  const [isEditModalOpen, setIsEditModalOpen] = useState(false);
  const [editingItem, setEditingItem] = useState<InventoryItem | null>(null);
  const [editName, setEditName] = useState('');

  const [newItemName, setNewItemName] = useState('');
  const [itemType, setItemType] = useState<'Certificate' | 'Account' | 'Material'>('Material');
  const [selectedMaterialCategory, setSelectedMaterialCategory] = useState('');
  const [customCategory, setCustomCategory] = useState('');

  const materialSubCategories = useMemo(() => {
    const cats: string[] = Array.from(new Set(items.map(i => i.category)));
    return cats.filter(c => c !== 'Certificate' && c !== 'Account' && c !== 'Material');
  }, [items]);

  if (user.role !== UserRole.MASTER) return null;

  // 基礎過濾與排序的項目清單
  const filteredItems = useMemo(() => {
    return items
      .filter(item => {
        const matchesSearch = item.name.toLowerCase().includes(searchTerm.toLowerCase()) || 
                              item.sku.toLowerCase().includes(searchTerm.toLowerCase());
        
        let matchesCategory = false;
        if (activeTab === 'Certificate') matchesCategory = item.category === 'Certificate';
        else if (activeTab === 'Account') matchesCategory = item.category === 'Account';
        else matchesCategory = item.category !== 'Certificate' && item.category !== 'Account';

        return matchesSearch && matchesCategory;
      })
      .sort((a, b) => (a.sortOrder ?? 999) - (b.sortOrder ?? 999));
  }, [items, searchTerm, activeTab]);

  // 切換排序模式
  const toggleSortingMode = () => {
    if (!isSortingMode) {
      setLocalItems([...filteredItems]);
      setIsSortingMode(true);
      notify("已進入排序模式，可按住左側手柄拖動", "info");
    } else {
      setIsSortingMode(false);
    }
  };

  // 拖拽開始
  const onDragStart = (e: React.DragEvent, index: number) => {
    setDraggedItemIndex(index);
    e.dataTransfer.effectAllowed = 'move';
    // 設置一個透明的預覽圖
    const ghost = document.createElement('div');
    ghost.style.visibility = 'hidden';
    document.body.appendChild(ghost);
    e.dataTransfer.setDragImage(ghost, 0, 0);
  };

  // 拖拽經過
  const onDragOver = (e: React.DragEvent, index: number) => {
    e.preventDefault();
    if (draggedItemIndex === null || draggedItemIndex === index) return;

    const newList = [...localItems];
    const draggedItem = newList[draggedItemIndex];
    newList.splice(draggedItemIndex, 1);
    newList.splice(index, 0, draggedItem);
    
    setDraggedItemIndex(index);
    setLocalItems(newList);
  };

  const onDragEnd = () => {
    setDraggedItemIndex(null);
  };

  // 保存排序到資料庫
  const saveNewOrder = async () => {
    setIsSyncing(true);
    try {
      const updates = localItems.map((item, index) => ({
        id: item.id,
        name: item.name,
        sku: item.sku,
        category: item.category,
        sort_order: index // 直接以目前的索引作為新的權重
      }));

      // 批量更新 Supabase
      const { error } = await supabase.from('inventory_items').upsert(updates);
      
      if (error) throw error;

      // 更新本地全域狀態
      setItems(prev => {
        const otherCategories = prev.filter(p => !localItems.find(li => li.id === p.id));
        const updatedLocalItems = localItems.map((li, idx) => ({ ...li, sortOrder: idx }));
        return [...otherCategories, ...updatedLocalItems];
      });

      notify("新排序已成功同步至全校區", "success");
      setIsSortingMode(false);
    } catch (err: any) {
      notify(err.message || "同步排序失敗", "error");
    } finally {
      setIsSyncing(false);
    }
  };

  const handleOpenAddModal = () => {
    setItemType('Material');
    setNewItemName('');
    setSelectedMaterialCategory(materialSubCategories[0] || 'Textbook');
    setCustomCategory('');
    setIsAddModalOpen(true);
  };

  const handleOpenEditModal = (item: InventoryItem) => {
    setEditingItem(item);
    setEditName(item.name);
    setIsEditModalOpen(true);
  };

  const handleUpdateItemName = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingItem || !editName.trim() || isSyncing) return;

    setIsSyncing(true);
    try {
      const { error } = await supabase
        .from('inventory_items')
        .update({ name: editName.trim() })
        .eq('id', editingItem.id);

      if (error) throw error;

      setItems(prev => prev.map(i => i.id === editingItem.id ? { ...i, name: editName.trim() } : i));
      notify(`已更新「${editName}」名稱`, "success");
      setIsEditModalOpen(false);
    } catch (err: any) {
      notify(err.message || "更新失敗", "error");
    } finally {
      setIsSyncing(false);
    }
  };

  const handleAddItemSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSyncing) return;

    if (!newItemName.trim()) return notify("請輸入項目名稱", "error");
    
    let finalCategory = '';
    if (itemType === 'Certificate') finalCategory = 'Certificate';
    else if (itemType === 'Account') finalCategory = 'Account';
    else {
      finalCategory = (selectedMaterialCategory === 'NEW' ? customCategory.trim() : selectedMaterialCategory) || 'General';
    }

    setIsSyncing(true);
    try {
      const maxOrder = Math.max(0, ...items.map(i => i.sortOrder ?? 0));
      const prefix = finalCategory.replace(/[^a-zA-Z0-9]/g, '').substring(0, 3).toUpperCase() || 'MAT';
      const sku = `ICC-${prefix}-${Math.floor(1000 + Math.random() * 8999)}`;
      
      const newItem: InventoryItem = {
        id: `item-${Date.now()}`,
        name: newItemName.trim(),
        sku: sku,
        category: finalCategory,
        sortOrder: maxOrder + 1
      };

      const { error: itemError } = await supabase.from('inventory_items').insert([{
        id: newItem.id,
        name: newItem.name,
        sku: newItem.sku,
        category: newItem.category,
        sort_order: newItem.sortOrder
      }]);
      
      if (itemError) throw itemError;

      const initialStocks = branches.map(b => ({
        branchId: b.id,
        itemId: newItem.id,
        quantity: 0
      }));

      await supabase.from('stocks').insert(initialStocks);

      setItems(prev => [...prev, newItem]);
      notify(`「${newItemName}」已發佈至 ICanCode 雲端總庫`, "success");
      setIsAddModalOpen(false);
      setActiveTab(itemType); 

    } catch (err: any) {
      notify(err.message || "儲存失敗", "error");
    } finally {
      setIsSyncing(false);
    }
  };

  const handleDeleteItem = async (item: InventoryItem) => {
    showModal({ 
      title: '徹底移除物資', 
      message: `移除「${item.name}」會同時刪除全港所有校區的相關存量紀錄，確定繼續？`, 
      confirmLabel: '確認移除', 
      onConfirm: async () => { 
        setIsSyncing(true);
        try {
          await supabase.from('stocks').delete().eq('itemId', item.id);
          const { error } = await supabase.from('inventory_items').delete().eq('id', item.id);
          
          if (!handleSupabaseError(error, notify)) {
            setItems(prev => prev.filter(i => i.id !== item.id)); 
            notify("已從網絡移除", "info"); 
          }
        } catch (e: any) {
          notify(`刪除失敗: ${e.message}`, "error");
        } finally {
          setIsSyncing(false);
        }
      } 
    });
  };

  const displayItems = isSortingMode ? localItems : filteredItems;

  return (
    <div className="space-y-6 animate-in fade-in duration-700">
      <div className="bg-white dark:bg-dark-card p-8 rounded-[3rem] border-2 dark:border-dark-border shadow-2xl space-y-6">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-6">
          <div className="flex items-center space-x-4">
            <div className="p-3 bg-gray-900 dark:bg-gray-100 text-white dark:text-gray-900 rounded-2xl shadow-xl"><Settings className="w-6 h-6" /></div>
            <div>
              <h2 className="text-lg font-black text-gray-900 dark:text-gray-100 leading-none tracking-tight">物資主控總庫</h2>
              <p className="text-[10px] text-gray-500 dark:text-gray-400 font-black uppercase tracking-[0.15em] mt-1.5 flex items-center">
                <Database className="w-3 h-3 mr-1 text-brand-teal" /> MASTER 權限：教材、證書與編程帳戶管理
              </p>
            </div>
          </div>
          
          <div className="flex items-center space-x-3">
            {!isSortingMode ? (
              <>
                <button 
                  onClick={toggleSortingMode}
                  className="px-5 py-3 bg-white dark:bg-dark-bg border-2 dark:border-dark-border text-gray-700 dark:text-gray-300 rounded-2xl font-black text-xs flex items-center space-x-2 shadow-sm hover:border-brand-blue hover:text-brand-blue transition-all active:scale-95"
                >
                  <ListOrdered className="w-4 h-4" />
                  <span>自定義排序</span>
                </button>
                <button 
                  onClick={handleOpenAddModal}
                  className="px-6 py-3 bg-brand-blue text-white rounded-2xl font-black text-sm flex items-center space-x-2 shadow-lg hover:scale-105 active:scale-95 transition-all"
                >
                  <PlusCircle className="w-5 h-5" />
                  <span>新增物資模板</span>
                </button>
              </>
            ) : (
              <>
                <button 
                  onClick={() => setIsSortingMode(false)}
                  className="px-5 py-3 text-gray-400 font-black text-xs uppercase tracking-widest hover:text-gray-600 transition-colors"
                >
                  取消
                </button>
                <button 
                  onClick={saveNewOrder}
                  disabled={isSyncing}
                  className="px-7 py-3 bg-brand-teal text-white rounded-2xl font-black text-sm flex items-center space-x-2 shadow-lg hover:opacity-90 active:scale-95 transition-all"
                >
                  {isSyncing ? <div className="w-4 h-4 border-2 border-white/30 border-t-white rounded-full animate-spin" /> : <Save className="w-4 h-4" />}
                  <span>保存並同步排序</span>
                </button>
              </>
            )}
          </div>
        </div>
        
        {!isSortingMode && (
          <div className="relative animate-in slide-in-from-top-2">
            <Search className="absolute left-4 top-1/2 -translate-y-1/2 w-5 h-5 text-gray-300 dark:text-gray-600" />
            <input 
              type="text" 
              placeholder="搜尋名稱或 SKU..." 
              className="w-full pl-11 pr-5 py-3 bg-gray-50 dark:bg-dark-bg border-2 border-gray-100 dark:border-dark-border rounded-2xl text-sm font-bold outline-none focus:ring-4 focus:ring-brand-blue/5 transition-all shadow-inner dark:text-gray-100" 
              value={searchTerm} 
              onChange={(e) => setSearchTerm(e.target.value)} 
            />
          </div>
        )}
      </div>

      <div className="bg-white dark:bg-dark-card rounded-[3rem] border-2 dark:border-dark-border shadow-2xl overflow-hidden flex flex-col">
        <div className="p-2.5">
          <div className="grid grid-cols-3 gap-1 bg-gray-100/80 dark:bg-dark-bg/50 p-1.5 rounded-[2.2rem] shadow-inner border dark:border-dark-border">
            {mainCategories.map(cat => (
              <button 
                key={cat.id}
                disabled={isSortingMode}
                onClick={() => setActiveTab(cat.id)} 
                className={`
                  relative py-3.5 font-black text-[11px] flex items-center justify-center space-x-2 rounded-[1.8rem] transition-all duration-500 uppercase tracking-widest
                  ${activeTab === cat.id 
                    ? `${cat.activeClass} scale-[1.02] z-10` 
                    : `text-gray-400 dark:text-gray-500 ${cat.hoverClass} hover:bg-white/50 dark:hover:bg-dark-card/50 disabled:opacity-30`
                  }
                `}
              >
                <cat.icon className={`w-4 h-4 transition-transform duration-500 ${activeTab === cat.id ? 'scale-110' : ''}`} />
                <span className="hidden sm:inline">{cat.label}</span>
                <span className="sm:hidden">{cat.label.slice(0, 2)}</span>
              </button>
            ))}
          </div>
        </div>
        
        <div className="overflow-x-auto">
          <table className="w-full text-left">
            <thead className="bg-gray-50/50 dark:bg-dark-bg/40 text-gray-400 dark:text-gray-500 text-[10px] font-black uppercase tracking-widest border-y-2 dark:border-dark-border">
              <tr>
                <th className="px-10 py-4 w-16">{isSortingMode ? '拖動' : '順序'}</th>
                <th className="px-10 py-4">項目名稱</th>
                <th className="px-10 py-4">分類</th>
                <th className="px-10 py-4 text-center">SKU</th>
                {!isSortingMode && <th className="px-10 py-4 text-right">管理</th>}
              </tr>
            </thead>
            <tbody className="divide-y-2 divide-gray-100 dark:divide-dark-border">
              {displayItems.map((item, idx) => (
                <tr 
                  key={item.id} 
                  draggable={isSortingMode}
                  onDragStart={(e) => onDragStart(e, idx)}
                  onDragOver={(e) => onDragOver(e, idx)}
                  onDragEnd={onDragEnd}
                  className={`
                    transition-all duration-300 group
                    ${isSortingMode ? 'cursor-grab active:cursor-grabbing hover:bg-brand-blue/5' : 'hover:bg-gray-50/30 dark:hover:bg-dark-bg/30'}
                    ${draggedItemIndex === idx ? 'opacity-30 scale-95 border-2 border-brand-blue border-dashed' : 'opacity-100'}
                  `}
                >
                  <td className="px-10 py-5">
                     <div className="flex items-center justify-center">
                        {isSortingMode ? (
                          <div className="p-2 text-brand-blue bg-brand-blue/10 rounded-lg animate-pulse">
                            <GripVertical className="w-5 h-5" />
                          </div>
                        ) : (
                          <span className="text-xs font-black text-gray-300">{idx + 1}</span>
                        )}
                     </div>
                  </td>
                  <td className="px-10 py-5">
                    <span className="font-black text-gray-900 dark:text-gray-100 text-sm tracking-tight leading-tight">{item.name}</span>
                  </td>
                  <td className="px-10 py-5">
                    <span className="text-[9px] font-black uppercase tracking-widest px-2.5 py-1 rounded-lg bg-gray-100 dark:bg-dark-bg text-gray-500 dark:text-gray-400 border dark:border-dark-border">
                      {item.category === 'Account' ? '編程帳戶' : item.category}
                    </span>
                  </td>
                  <td className="px-10 py-5 text-center font-black font-mono text-xs text-brand-blue">
                    {item.sku}
                  </td>
                  {!isSortingMode && (
                    <td className="px-10 py-5 text-right flex items-center justify-end space-x-2">
                      <button 
                        onClick={() => handleOpenEditModal(item)} 
                        className="p-2 text-gray-400 dark:text-gray-500 hover:text-brand-blue hover:scale-110 transition-all duration-200"
                      >
                        <Edit2 className="w-4 h-4" />
                      </button>
                      <button 
                        onClick={() => handleDeleteItem(item)} 
                        disabled={isSyncing}
                        className="p-2 text-gray-400 dark:text-gray-500 hover:text-red-500 hover:scale-110 transition-all duration-200 disabled:opacity-30"
                      >
                        <Trash2 className="w-5 h-5" />
                      </button>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {displayItems.length === 0 && (
          <div className="py-24 text-center text-gray-300 dark:text-gray-700">
             <Layers className="w-16 h-16 mx-auto mb-3 opacity-10" />
             <p className="font-black italic text-sm uppercase tracking-widest">目前此類別下暫無模板</p>
          </div>
        )}
      </div>

      {/* 新增物資 Modal */}
      {isAddModalOpen && (
        <div className="fixed inset-0 z-[150] flex items-center justify-center p-6 bg-black/60 backdrop-blur-md animate-in fade-in duration-300">
          <div className="bg-white dark:bg-dark-card rounded-[3rem] p-10 w-full max-w-lg shadow-2xl animate-in zoom-in duration-300 border-2 dark:border-dark-border overflow-hidden">
            <div className="flex justify-between items-center mb-8">
              <div className="flex items-center space-x-3">
                <PlusCircle className="w-6 h-6 text-brand-blue" />
                <h3 className="text-2xl font-black text-gray-900 dark:text-gray-100">新增物資模板</h3>
              </div>
              <button onClick={() => setIsAddModalOpen(false)} className="text-gray-400 hover:text-gray-900 dark:hover:text-gray-100 transition-colors"><X className="w-6 h-6" /></button>
            </div>
            
            <form onSubmit={handleAddItemSubmit} className="space-y-6">
              <div className="space-y-2">
                <label className="text-[10px] font-black uppercase text-gray-400 dark:text-gray-500 tracking-widest ml-1">項目名稱</label>
                <input 
                  autoFocus
                  type="text" 
                  disabled={isSyncing}
                  className="w-full px-5 py-3.5 bg-gray-50 dark:bg-dark-bg border-2 border-gray-100 dark:border-dark-border rounded-2xl outline-none focus:ring-4 focus:ring-brand-blue/10 focus:border-brand-blue font-bold dark:text-gray-100 shadow-sm disabled:opacity-50"
                  placeholder="例如：Scratch 基礎教材"
                  value={newItemName}
                  onChange={(e) => setNewItemName(e.target.value)}
                />
              </div>

              <div className="space-y-3">
                <label className="text-[10px] font-black uppercase text-gray-400 dark:text-gray-500 tracking-widest ml-1">類型</label>
                <div className="grid grid-cols-3 gap-2">
                  {[
                    { id: 'Certificate', label: '證書', icon: Award, color: 'text-brand-pink' },
                    { id: 'Account', label: '帳戶', icon: Smartphone, color: 'text-brand-blue' },
                    { id: 'Material', label: '教材', icon: BookOpen, color: 'text-brand-teal' }
                  ].map(type => (
                    <button
                      key={type.id}
                      type="button"
                      disabled={isSyncing}
                      onClick={() => setItemType(type.id as any)}
                      className={`flex flex-col items-center justify-center p-4 rounded-2xl border-2 transition-all ${itemType === type.id ? `border-gray-900 dark:border-gray-100 bg-gray-900 dark:bg-gray-100 text-white dark:text-gray-900` : `border-gray-50 dark:border-dark-border bg-gray-50/50 dark:bg-dark-bg/30`}`}
                    >
                      <type.icon className={`w-6 h-6 mb-2 ${itemType === type.id ? 'text-current' : type.color}`} />
                      <span className={`text-[10px] font-black uppercase tracking-widest`}>{type.label}</span>
                    </button>
                  ))}
                </div>
              </div>

              {itemType === 'Material' && (
                <div className="space-y-4 animate-in slide-in-from-top-2">
                  <div className="space-y-2">
                    <label className="text-[10px] font-black uppercase text-gray-400 dark:text-gray-500 tracking-widest ml-1">細分分類</label>
                    <div className="relative">
                      <select 
                        disabled={isSyncing}
                        className="w-full px-5 py-3.5 bg-gray-50 dark:bg-dark-bg border-2 border-gray-100 dark:border-dark-border rounded-2xl outline-none appearance-none font-bold dark:text-gray-100 pr-12 shadow-sm"
                        value={selectedMaterialCategory}
                        onChange={(e) => setSelectedMaterialCategory(e.target.value)}
                      >
                        {materialSubCategories.map(cat => (
                          <option key={cat} value={cat}>{cat}</option>
                        ))}
                        <option value="NEW">+ 新增自定義分類...</option>
                      </select>
                      <ChevronDown className="absolute right-4 top-1/2 -translate-y-1/2 w-5 h-5 text-gray-400 pointer-events-none" />
                    </div>
                  </div>

                  {selectedMaterialCategory === 'NEW' && (
                    <div className="space-y-2 animate-in slide-in-from-top-2">
                      <div className="flex justify-between items-center">
                        <label className="text-[10px] font-black uppercase text-brand-pink tracking-widest ml-1">自定義分類名稱</label>
                        <span className="text-[8px] bg-brand-pink/10 text-brand-pink px-2 py-0.5 rounded-full font-black">核心權限</span>
                      </div>
                      <input 
                        type="text" 
                        disabled={isSyncing}
                        className="w-full px-5 py-3.5 bg-gray-50 dark:bg-dark-bg border-2 border-brand-pink/30 rounded-2xl outline-none focus:ring-4 focus:ring-brand-pink/10 focus:border-brand-pink font-bold dark:text-gray-100 shadow-sm"
                        placeholder="例如：Robotics"
                        value={customCategory}
                        onChange={(e) => setCustomCategory(e.target.value)}
                      />
                    </div>
                  )}
                </div>
              )}

              <div className="flex space-x-4 pt-4">
                <button 
                  type="button"
                  disabled={isSyncing}
                  onClick={() => setIsAddModalOpen(false)} 
                  className="flex-1 py-4 text-gray-400 font-black hover:bg-gray-50 dark:hover:bg-dark-bg rounded-2xl transition-all text-xs uppercase tracking-widest"
                >
                  取消
                </button>
                <button 
                  type="submit"
                  disabled={isSyncing}
                  className="flex-1 py-4 bg-gray-900 dark:bg-gray-100 dark:text-gray-900 text-white font-black rounded-2xl shadow-xl hover:scale-[1.02] active:scale-95 transition-all text-xs uppercase tracking-widest flex items-center justify-center space-x-2"
                >
                  {isSyncing ? (
                    <div className="w-4 h-4 border-2 border-white/30 border-t-white rounded-full animate-spin" />
                  ) : (
                    <>
                      <Database className="w-4 h-4" />
                      <span>確認儲存並發佈</span>
                    </>
                  )}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* 編輯名稱 Modal */}
      {isEditModalOpen && editingItem && (
        <div className="fixed inset-0 z-[150] flex items-center justify-center p-6 bg-black/60 backdrop-blur-md animate-in fade-in duration-300">
          <div className="bg-white dark:bg-dark-card rounded-[3rem] p-10 w-full max-w-md shadow-2xl animate-in zoom-in duration-300 border-2 dark:border-dark-border">
            <div className="flex justify-between items-center mb-8">
              <div className="flex items-center space-x-3">
                <Edit2 className="w-6 h-6 text-brand-blue" />
                <h3 className="text-xl font-black text-gray-900 dark:text-gray-100">修改物資名稱</h3>
              </div>
              <button onClick={() => setIsEditModalOpen(false)} className="text-gray-400 hover:text-gray-900 transition-colors"><X className="w-6 h-6" /></button>
            </div>
            
            <form onSubmit={handleUpdateItemName} className="space-y-6">
              <div className="space-y-2">
                <div className="flex justify-between">
                  <label className="text-[10px] font-black uppercase text-gray-400 tracking-widest ml-1">項目名稱</label>
                  <span className="text-[9px] font-mono text-gray-400">{editingItem.sku}</span>
                </div>
                <input 
                  autoFocus
                  type="text" 
                  disabled={isSyncing}
                  className="w-full px-5 py-3.5 bg-gray-50 dark:bg-dark-bg border-2 border-gray-100 dark:border-dark-border rounded-2xl outline-none focus:ring-4 focus:ring-brand-blue/10 focus:border-brand-blue font-bold dark:text-gray-100"
                  value={editName}
                  onChange={(e) => setEditName(e.target.value)}
                />
              </div>

              <div className="flex space-x-4 pt-2">
                <button 
                  type="button"
                  onClick={() => setIsEditModalOpen(false)} 
                  className="flex-1 py-3 text-gray-400 font-black text-xs uppercase tracking-widest"
                >
                  取消
                </button>
                <button 
                  type="submit"
                  disabled={isSyncing}
                  className="flex-1 py-3 bg-brand-blue text-white font-black rounded-xl shadow-lg transition-all flex items-center justify-center space-x-2"
                >
                  {isSyncing ? (
                    <div className="w-4 h-4 border-2 border-white/30 border-t-white rounded-full animate-spin" />
                  ) : (
                    <>
                      <Check className="w-4 h-4" />
                      <span>儲存修改</span>
                    </>
                  )}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};

export default ItemManagement;
