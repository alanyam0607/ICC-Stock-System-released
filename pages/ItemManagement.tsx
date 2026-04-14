import React, { useState, useMemo } from 'react';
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
  Database,
  GripVertical,
  ListOrdered,
  Save,
  FileText,
  RefreshCw,
  PenTool
} from 'lucide-react';
import { InventoryItem, User, UserRole, Branch } from '../types';
import { supabase, handleSupabaseError } from '../supabase';
import { TQUK_COURSES } from '../constants';

// 輔助函數：格式化顯示 SKU
const formatSku = (sku: string) => sku ? sku.split(':::')[0] : '';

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
    { id: 'Certificate', label: '證書管理', icon: Award, activeClass: 'bg-brand-pink shadow-brand-pink/30 text-white', hoverClass: 'hover:text-brand-pink' },
    { id: 'Account', label: '編程帳戶', icon: Smartphone, activeClass: 'bg-brand-teal shadow-brand-teal/30 text-white', hoverClass: 'hover:text-brand-teal' },
    { id: 'Exam', label: '考試報名', icon: PenTool, activeClass: 'bg-brand-blue shadow-brand-blue/30 text-white', hoverClass: 'hover:text-brand-blue' },
    { id: 'Non-Stock', label: '非監管項目', icon: FileText, activeClass: 'bg-gray-800 shadow-gray-800/30 text-white', hoverClass: 'hover:text-gray-800' }
  ];

  const [activeTab, setActiveTab] = useState<string>('Material');

  const materialSubCategories = useMemo(() => {
    const cats: string[] = Array.from(new Set(items.map(i => i.category)));
    return cats.filter(c => !['Account', 'Certificate', 'Material', 'Non-Stock', 'Part', 'Exam'].includes(c)).sort();
  }, [items]);

  if (user.role !== UserRole.MASTER) return null;

  const filteredItems = useMemo(() => {
    return items
      .filter(item => {
        const matchesSearch = item.name.toLowerCase().includes(searchTerm.toLowerCase()) || 
                              item.sku.toLowerCase().includes(searchTerm.toLowerCase());
        
        let matchesCategory = false;
        if (activeTab === 'Account') matchesCategory = item.category === 'Account';
        else if (activeTab === 'Certificate') matchesCategory = item.category === 'Certificate';
        else if (activeTab === 'Exam') matchesCategory = item.category === 'Exam';
        else if (activeTab === 'Non-Stock') matchesCategory = item.category === 'Non-Stock';
        else matchesCategory = !['Account', 'Certificate', 'Non-Stock', 'Part', 'Exam'].includes(item.category);

        return matchesSearch && matchesCategory;
      })
      .sort((a, b) => (a.sortOrder ?? 999) - (b.sortOrder ?? 999));
  }, [items, searchTerm, activeTab]);

  const toggleSortingMode = () => {
    if (!isSortingMode) {
      setLocalItems([...filteredItems]);
      setIsSortingMode(true);
      notify("已進入排序模式，可按住左側手柄拖動", "info");
    } else {
      setIsSortingMode(false);
    }
  };

  const onDragStart = (e: React.DragEvent, index: number) => {
    setDraggedItemIndex(index);
    e.dataTransfer.effectAllowed = 'move';
  };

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

  const onDragEnd = () => setDraggedItemIndex(null);

  const saveNewOrder = async () => {
    setIsSyncing(true);
    try {
      const updates = localItems.map((item, index) => ({
        id: item.id,
        name: item.name,
        sku: item.sku,
        category: item.category,
        sort_order: index
      }));

      const { error } = await supabase.from('inventory_items').upsert(updates, { onConflict: 'id' });
      if (error) throw error;

      setItems(prev => {
        const otherCategories = prev.filter(p => !localItems.find(li => li.id === p.id));
        const updatedLocalItems = localItems.map((li, idx) => ({ ...li, sortOrder: idx }));
        return [...otherCategories, ...updatedLocalItems].sort((a,b) => (a.sortOrder ?? 999) - (b.sortOrder ?? 999));
      });

      notify("排序已儲存並同步至所有裝置", "success");
      setIsSortingMode(false);
    } catch (err: any) {
      handleSupabaseError(err, notify);
    } finally {
      setIsSyncing(false);
    }
  };

  const handleOpenAddModal = () => {
    const fields: any[] = [
      { id: 'name', label: '項目名稱', type: 'text', placeholder: activeTab === 'Exam' ? '例如：Elite Coder - Basic' : (activeTab === 'Certificate' ? '例如：ICanCode 證書 - Level 1' : '例如：Robotics Level 1 Kit') }
    ];

    if (activeTab === 'Material') {
      fields.push({
        id: 'category',
        label: '選擇教材子分類',
        type: 'select',
        required: false,
        options: [
          ...materialSubCategories.map(c => ({ value: c, label: c })),
          { value: 'General', label: 'General (預設)' }
        ],
        placeholder: '選擇現有分類...'
      });
      fields.push({ id: 'newCategory', label: '或 創建新分類', type: 'text', placeholder: '若上方未選，在此輸入新分類', required: false });
    }

    if (activeTab === 'Certificate') {
      fields.push({
        id: 'linkedTqukCourse',
        label: '關聯 TQUK 課程 (可選)',
        type: 'select',
        required: false,
        options: [
          { value: '', label: '無關聯' },
          ...TQUK_COURSES.map(c => ({ value: c, label: c }))
        ],
        placeholder: '選擇關聯課程...'
      });
    }

    showModal({
      title: `新增項目模板 - ${mainCategories.find(c => c.id === activeTab)?.label}`,
      message: "請輸入新項目的基本資訊。系統將自動生成唯一 SKU 並同步至全港校區庫存。",
      fields: fields,
      confirmLabel: "發佈至總庫",
      onConfirm: async (vals: any) => {
        const { name, category, newCategory, linkedTqukCourse } = vals;
        if (!name?.trim()) { notify("請輸入名稱", "error"); return false; }

        setIsSyncing(true);
        try {
          let finalCategory = activeTab;
          if (activeTab === 'Material') {
            finalCategory = (newCategory?.trim() || category || 'General');
          }

          const maxOrder = Math.max(0, ...items.map(i => i.sortOrder ?? 0));
          const prefix = finalCategory.replace(/[^a-zA-Z0-9]/g, '').substring(0, 3).toUpperCase() || 'MAT';
          const skuSuffix = Math.random().toString(36).substr(2, 4);
          const sku = `ICC-${prefix}-${Math.floor(1000 + Math.random() * 8999)}:::${skuSuffix}`;
          
          const newItemData = {
            id: `item-${Date.now()}-${skuSuffix}`,
            name: name.trim(),
            sku: sku,
            category: finalCategory,
            sort_order: maxOrder + 1,
            linked_tquk_course: linkedTqukCourse || null
          };

          const { data: insertedData, error: itemError } = await supabase
            .from('inventory_items')
            .insert([newItemData])
            .select();
          
          if (itemError) throw itemError;
          if (!insertedData) throw new Error("數據返回異常");

          const finalItem = insertedData[0];

          // 初始化全港庫存
          const initialStocks = branches.map(b => ({
            branch_id: b.id,
            item_id: finalItem.id,
            quantity: 0,
            min_threshold: 10,
            is_threshold_enabled: true
          }));

          await supabase.from('stocks').insert(initialStocks);

          setItems(prev => [...prev, {
            id: finalItem.id,
            name: finalItem.name,
            sku: finalItem.sku,
            category: finalItem.category,
            sortOrder: finalItem.sort_order,
            linkedTqukCourse: finalItem.linked_tquk_course
          }].sort((a,b) => (a.sortOrder ?? 999) - (b.sortOrder ?? 999)));
          
          notify(`「${name}」已成功發佈至 ICanCode 雲端總庫`, "success");
          return true;
        } catch (err: any) {
          handleSupabaseError(err, notify);
          return false;
        } finally {
          setIsSyncing(false);
        }
      }
    });
  };

  const handleOpenEditModal = (item: InventoryItem) => {
    const fields: any[] = [
      { id: 'newName', label: '顯示名稱', type: 'text', placeholder: item.name, required: false }
    ];

    if (item.category === 'Certificate') {
      fields.push({
        id: 'linkedTqukCourse',
        label: '關聯 TQUK 課程 (可選)',
        type: 'select',
        required: false,
        options: [
          { value: '', label: '無關聯' },
          ...TQUK_COURSES.map(c => ({ value: c, label: c }))
        ],
        defaultValue: item.linkedTqukCourse || ''
      });
    }

    showModal({
      title: "編輯項目詳情",
      message: `正在修改「${formatSku(item.sku)}」的資訊。SKU 與分類屬性將保持不變。`,
      fields: fields,
      confirmLabel: "更新儲存",
      onConfirm: async (vals: any) => {
        const { newName, linkedTqukCourse } = vals;
        
        const updates: any = {};
        if (newName?.trim()) updates.name = newName.trim();
        if (item.category === 'Certificate') updates.linked_tquk_course = linkedTqukCourse || null;

        if (Object.keys(updates).length === 0) return false;

        setIsSyncing(true);
        try {
          const { error } = await supabase.from('inventory_items').update(updates).eq('id', item.id);
          if (error) throw error;
          
          setItems(prev => prev.map(i => i.id === item.id ? { 
            ...i, 
            name: updates.name || i.name,
            linkedTqukCourse: updates.linked_tquk_course !== undefined ? updates.linked_tquk_course : i.linkedTqukCourse
          } : i));
          notify("項目資訊已更新", "success");
          return true;
        } catch (err: any) {
          handleSupabaseError(err, notify);
          return false;
        } finally {
          setIsSyncing(false);
        }
      }
    });
  };

  const handleDeleteItem = (item: InventoryItem) => {
    showModal({ 
      title: '徹底移除物資', 
      message: `移除「${item.name}」會同時刪除全港所有校區的相關存量紀錄，確定繼續？`, 
      confirmLabel: '確認移除', 
      onConfirm: async () => { 
        setIsSyncing(true);
        try {
          await supabase.from('stocks').delete().eq('item_id', item.id);
          const { error } = await supabase.from('inventory_items').delete().eq('id', item.id);
          if (!handleSupabaseError(error, notify)) {
            setItems(prev => prev.filter(i => i.id !== item.id)); 
            notify("已從雲端網絡移除", "info"); 
          }
        } catch (e: any) {
          handleSupabaseError(e, notify);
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
                <Database className="w-3 h-3 mr-1 text-brand-teal" /> MASTER 權限：全系統物資模板管理
              </p>
            </div>
          </div>
          <div className="flex items-center space-x-3">
            {!isSortingMode ? (
              <>
                <button onClick={toggleSortingMode} className="px-5 py-3 bg-white dark:bg-dark-bg border-2 dark:border-dark-border text-gray-700 dark:text-gray-300 rounded-2xl font-black text-xs flex items-center space-x-2 shadow-sm hover:border-brand-blue hover:text-brand-blue transition-all active:scale-95">
                  <ListOrdered className="w-4 h-4" />
                  <span>自定義排序</span>
                </button>
                <button onClick={handleOpenAddModal} className="px-6 py-3 bg-brand-blue text-white rounded-2xl font-black text-sm flex items-center space-x-2 shadow-lg hover:scale-105 active:scale-95 transition-all">
                  <PlusCircle className="w-5 h-5" />
                  <span>新增項目模板</span>
                </button>
              </>
            ) : (
              <>
                <button onClick={() => setIsSortingMode(false)} className="px-5 py-3 text-gray-400 font-black text-xs uppercase tracking-widest hover:text-gray-600 transition-colors">取消</button>
                <button onClick={saveNewOrder} disabled={isSyncing} className="px-7 py-3 bg-brand-teal text-white rounded-2xl font-black text-sm flex items-center space-x-2 shadow-lg hover:opacity-90 active:scale-95 transition-all">
                  {isSyncing ? <RefreshCw className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
                  <span>保存並同步排序</span>
                </button>
              </>
            )}
          </div>
        </div>
        {!isSortingMode && (
          <div className="relative animate-in slide-in-from-top-2">
            <Search className="absolute left-4 top-1/2 -translate-y-1/2 w-5 h-5 text-gray-300 dark:text-gray-600" />
            <input type="text" placeholder="搜尋名稱或 SKU..." className="w-full pl-11 pr-5 py-3 bg-gray-50 dark:bg-dark-bg border-2 border-gray-100 dark:border-dark-border rounded-2xl text-sm font-bold outline-none focus:ring-4 focus:ring-brand-blue/10 focus:border-brand-blue transition-all shadow-inner dark:text-gray-100" value={searchTerm} onChange={(e) => setSearchTerm(e.target.value)} />
          </div>
        )}
      </div>

      <div className="bg-white dark:bg-dark-card rounded-[3rem] border-2 dark:border-dark-border shadow-2xl overflow-hidden flex flex-col">
        <div className="p-2.5">
          <div className="grid grid-cols-4 gap-1 bg-gray-100/80 dark:bg-dark-bg/50 p-1.5 rounded-[2.2rem] shadow-inner border dark:border-dark-border">
            {mainCategories.map(cat => (
              <button key={cat.id} disabled={isSortingMode} onClick={() => setActiveTab(cat.id)} className={`relative py-3.5 font-black text-[10px] flex flex-col sm:flex-row items-center justify-center sm:space-x-2 rounded-[1.8rem] transition-all duration-500 uppercase tracking-widest ${activeTab === cat.id ? `${cat.activeClass} scale-[1.02] z-10` : `text-gray-400 dark:text-gray-500 ${cat.hoverClass} hover:bg-white/50 dark:hover:bg-dark-card/50 disabled:opacity-30`}`}>
                <cat.icon className={`w-3.5 h-3.5 transition-transform duration-500 ${activeTab === cat.id ? 'scale-110' : ''}`} />
                <span className="hidden md:inline">{cat.label}</span>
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
                <tr key={item.id} draggable={isSortingMode} onDragStart={(e) => onDragStart(e, idx)} onDragOver={(e) => onDragOver(e, idx)} onDragEnd={onDragEnd} className={`transition-all duration-300 group ${isSortingMode ? 'cursor-grab active:cursor-grabbing hover:bg-brand-blue/5' : 'hover:bg-gray-50/30 dark:hover:bg-dark-bg/30'} ${draggedItemIndex === idx ? 'opacity-30 scale-95 border-2 border-brand-blue border-dashed' : 'opacity-100'}`}>
                  <td className="px-10 py-5">
                    <div className="flex items-center justify-center">
                      {isSortingMode ? (
                        <div className="p-2 text-brand-blue bg-brand-blue/10 rounded-lg animate-pulse"><GripVertical className="w-5 h-5" /></div>
                      ) : (
                        <span className="text-xs font-black text-gray-300">{idx + 1}</span>
                      )}
                    </div>
                  </td>
                  <td className="px-10 py-5"><span className="font-black text-gray-900 dark:text-gray-100 text-sm tracking-tight leading-tight">{item.name}</span></td>
                  <td className="px-10 py-5">
                    <span className="text-[9px] font-black uppercase tracking-widest px-2.5 py-1 rounded-lg bg-gray-100 dark:bg-dark-bg text-gray-500 dark:text-gray-400 border dark:border-dark-border">
                      {item.category === 'Non-Stock' ? '非監管項目' : item.category === 'Account' ? '編程帳戶' : item.category === 'Exam' ? '考試科目' : item.category === 'Certificate' ? '證書模板' : item.category}
                    </span>
                  </td>
                  <td className="px-10 py-5 text-center font-black font-mono text-xs text-brand-blue">{formatSku(item.sku)}</td>
                  {!isSortingMode && (
                    <td className="px-10 py-5 text-right flex items-center justify-end space-x-2">
                      <button onClick={() => handleOpenEditModal(item)} className="p-2 text-gray-400 dark:text-gray-500 hover:text-brand-blue hover:scale-110 transition-all duration-200"><Edit2 className="w-4 h-4" /></button>
                      <button onClick={() => handleDeleteItem(item)} disabled={isSyncing} className="p-2 text-gray-400 dark:text-gray-500 hover:text-red-500 hover:scale-110 transition-all duration-200 disabled:opacity-30"><Trash2 className="w-5 h-5" /></button>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};

export default ItemManagement;