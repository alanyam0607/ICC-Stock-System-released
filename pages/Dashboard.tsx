
import React, { useMemo, useState } from 'react';
import { 
  Package, 
  ArrowUpRight, 
  AlertCircle,
  MapPin,
  Activity,
  PieChart as PieChartIcon,
  BarChartBig,
  Zap,
  ShieldCheck,
  ClipboardList,
  Layers,
  Megaphone,
  Edit3,
  History,
  Sparkles,
  Info,
  ChevronDown,
  ChevronUp
} from 'lucide-react';
import { 
  BarChart, 
  Bar, 
  XAxis, 
  YAxis, 
  CartesianGrid, 
  Tooltip, 
  ResponsiveContainer, 
  Cell,
  PieChart,
  Pie,
  AreaChart,
  Area
} from 'recharts';
import { Stock, Branch, User, StocktakeRecord, StockMovement, InventoryItem, UserRole, ApplicationRequest, DistributionRecord } from '../types';
import { canViewStockMovements } from '../lib/stockMovementAccess';
import { supabase, handleSupabaseError } from '../supabase';

interface DashboardProps {
  stocks: Stock[];
  branch: Branch;
  user: User;
  records: StocktakeRecord[];
  movements: StockMovement[];
  items: InventoryItem[];
  applications: ApplicationRequest[];
  distributionRecords: DistributionRecord[];
  announcement: string;
  setAnnouncement: (val: string) => void;
  notify: (msg: string, type?: 'success' | 'error' | 'info') => void;
  showModal: (config: any) => void;
}

const CustomAxisTick = (props: any) => {
  const { x, y, payload } = props;
  const isDark = document.documentElement.classList.contains('dark');
  if (!payload.value || payload.value === '__spacer__') return null;
  const parts = payload.value.split('|');
  if (parts.length < 3) return null;
  const [subName, mainProject, isDisplayCenter] = parts;

  let mainLabelX = 0;
  const projLower = mainProject.toLowerCase();
  if (projLower.includes('robokids')) mainLabelX = 20;
  else if (projLower.includes('uaro') || projLower.includes('aikrio')) mainLabelX = 28;
  
  return (
    <g transform={`translate(${x},${y})`}>
      <text x={0} y={15} textAnchor="middle" fill={isDark ? "#94a3b8" : "#64748b"} fontSize={10} fontWeight={700} className="tracking-tight">{subName}</text>
      {isDisplayCenter === 'true' && (
        <text x={mainLabelX} y={38} textAnchor="middle" fill={isDark ? "#f8fafc" : "#1e293b"} fontSize={10} fontWeight={900} className="uppercase tracking-[0.08em]">{mainProject}</text>
      )}
    </g>
  );
};

const Dashboard: React.FC<DashboardProps> = ({ 
  stocks, branch, user, records, movements, items, applications, distributionRecords, 
  announcement, setAnnouncement, notify, showModal 
}) => {
  const isMaster = user.role === UserRole.MASTER;
  const isDark = document.documentElement.classList.contains('dark');
  const [isAnnouncementExpanded, setIsAnnouncementExpanded] = useState(true);

  const currentBranchStocks = useMemo(() => {
    return stocks.filter(s => {
      const item = items.find(i => i.id === s.itemId);
      // 排除非實體物資：帳號、非監管項目、零件、考試報名、證書（保留教材課本 Textbook 等物資）
      return s.branchId === branch.id && item && !['Account', 'Certificate', 'Non-Stock', 'Part', 'Exam'].includes(item.category);
    });
  }, [stocks, branch.id, items]);

  const totalQuantity = useMemo(() => 
    currentBranchStocks.reduce((sum, s) => sum + s.quantity, 0),
    [currentBranchStocks]
  );

  const lowStockItems = useMemo(() => 
    currentBranchStocks.filter(s => s.isThresholdEnabled !== false && s.quantity < (s.minThreshold ?? 10)),
    [currentBranchStocks]
  );

  const pendingItemsCount = useMemo(() => {
    const isMainOrMaster = user.role === UserRole.MASTER || user.branchId === 'main';
    
    const ongoingApps = applications.filter(a => {
      const isMine = isMainOrMaster || a.fromBranchId === user.branchId;
      if (!isMine) return false;

      if (a.type === 'Material') return !['Shipped', 'Completed'].includes(a.status);
      if (a.type === 'Account' || a.type === 'Exam' || a.type === 'Certificate') return !['Completed', 'Confirmed'].includes(a.status);
      if (a.type === 'TQUK') return a.status !== 'Completed';
      return true;
    }).length;

    const pendingDists = distributionRecords.filter(r => 
      r.branchId === branch.id && r.status === 'Pending'
    ).length;

    return ongoingApps + pendingDists;
  }, [applications, distributionRecords, user, branch]);

  const totalMovements24h = useMemo(() => {
    const today = new Date().toLocaleDateString('en-GB');
    return movements.filter(m => m.date.startsWith(today) && (isMaster || m.branchId === branch.id)).length;
  }, [movements, isMaster, branch.id]);

  const itemChartData = useMemo(() => {
    const processed = currentBranchStocks
      .filter(s => {
        const item = items.find(i => i.id === s.itemId);
        if (!item) return false;
        if (item.category === 'Workbook' || item.category === 'Textbook') return false;
        if (item.name && /workbook/i.test(item.name)) return false;
        return true;
      })
      .map(s => {
      const item = items.find(i => i.id === s.itemId);
      const category = item?.category || 'General';
      const fullName = item?.name || '未知';
      let subName = fullName;
      let mainProject = category;
      const splitKeywords = ['Level', 'Kit', 'Set', 'Pack', '1', '2', '3', '4', '5'];
      const firstSpaceIdx = fullName.indexOf(' ');
      if (firstSpaceIdx !== -1) {
        const potentialMain = fullName.substring(0, firstSpaceIdx).trim();
        const potentialSub = fullName.substring(firstSpaceIdx + 1).trim();
        if (splitKeywords.some(k => potentialSub.includes(k))) {
          mainProject = potentialMain;
          subName = potentialSub;
        }
      }
      return { id: s.itemId, mainProject, subName, fullName, qty: s.quantity };
    });
    processed.sort((a, b) => a.mainProject.localeCompare(b.mainProject) || a.subName.localeCompare(b.subName));
    const finalData: any[] = [];
    const projects = Array.from(new Set(processed.map(p => p.mainProject)));
    projects.forEach((proj, projIdx) => {
      const group = processed.filter(p => p.mainProject === proj);
      const midIdx = Math.floor((group.length - 1) / 2);
      group.forEach((item, i) => {
        finalData.push({ ...item, displayKey: `${item.subName}|${item.mainProject}|${i === midIdx}`, barColorIndex: projIdx });
      });
      if (projIdx < projects.length - 1) finalData.push({ id: `spacer-${projIdx}`, qty: 0, displayKey: `__spacer__`, isSpacer: true });
    });
    return finalData;
  }, [currentBranchStocks, items]);

  const COLORS = ['#01abd5', '#ffda00', '#ee88a2', '#14afad', '#6366f1', '#f97316'];

  const handleEditAnnouncement = () => {
    if (!isMaster) return;
    showModal({
      title: "編輯更新摘要 (MASTER)",
      message: "此內容將實時發佈給全港分校管理員查閱。您可以編寫段落，將以多行形式顯示：",
      fields: [
        { id: 'content', label: '摘要內容', type: 'textarea', defaultValue: announcement, placeholder: "輸入更新說明，支援換行段落..." }
      ],
      confirmLabel: "發佈摘要",
      onConfirm: async (vals: any) => {
        const { content } = vals;
        if (!content?.trim()) return;
        
        const { error } = await supabase
          .from('announcements')
          .upsert({ id: 'latest', content: content.trim(), updated_at: new Date().toISOString() });

        if (!handleSupabaseError(error, notify)) {
          setAnnouncement(content.trim());
          notify("更新摘要已實時廣播", "success");
        }
      }
    });
  };

  return (
    <div className="space-y-8 animate-in fade-in duration-700 pb-12">
      {/* 系統更新摘要區塊 */}
      <div className="bg-white dark:bg-dark-card rounded-[3rem] border-2 dark:border-dark-border shadow-2xl overflow-hidden group transition-all hover:shadow-brand-yellow/10">
        <div 
          onClick={() => setIsAnnouncementExpanded(!isAnnouncementExpanded)}
          className="bg-brand-yellow/10 border-b-2 dark:border-dark-border px-8 py-5 flex items-center justify-between cursor-pointer hover:bg-brand-yellow/[0.15] transition-colors"
        >
           <div className="flex items-center space-x-3">
             <div className="w-10 h-10 bg-brand-yellow text-gray-900 rounded-2xl flex items-center justify-center shadow-lg group-hover:rotate-12 transition-transform duration-500">
               <Megaphone className="w-5 h-5" />
             </div>
             <div>
               <h3 className="text-sm font-black text-gray-900 dark:text-brand-yellow uppercase tracking-widest leading-none">ICanCode Portal 系統更新摘要</h3>
               <p className="text-[10px] font-bold text-gray-400 uppercase tracking-tighter mt-1.5 flex items-center">
                 <History className="w-3 h-3 mr-1" /> Real-time Update Monitor
               </p>
             </div>
           </div>
           <div className="flex items-center space-x-3">
             {isMaster && (
               <button 
                onClick={(e) => { e.stopPropagation(); handleEditAnnouncement(); }}
                className="p-2.5 bg-white dark:bg-dark-bg text-gray-400 hover:text-brand-blue hover:bg-brand-blue/5 rounded-xl transition-all shadow-sm border dark:border-dark-border"
                title="Master 編輯權限"
               >
                 <Edit3 className="w-4 h-4" />
               </button>
             )}
             <div className="text-gray-400">
               {isAnnouncementExpanded ? <ChevronUp className="w-5 h-5" /> : <ChevronDown className="w-5 h-5" />}
             </div>
           </div>
        </div>
        
        {isAnnouncementExpanded && (
          <div className="p-8 relative animate-in slide-in-from-top-2 duration-300">
             <div className="absolute top-0 right-0 p-8 opacity-[0.03] pointer-events-none group-hover:opacity-[0.07] transition-opacity">
                <Sparkles className="w-24 h-24 text-brand-yellow" />
             </div>
             <div className="flex items-start space-x-4">
                <div className="mt-1 flex-shrink-0">
                  <div className="w-2 h-2 rounded-full bg-brand-yellow animate-ping" />
                </div>
                <div className="flex-1">
                  <div className="text-base font-bold text-gray-700 dark:text-gray-200 leading-relaxed whitespace-pre-line">
                    {announcement || "目前暫無更新摘要"}
                  </div>
                  <div className="mt-6 flex items-center space-x-4 opacity-50">
                    <div className="flex items-center text-[9px] font-black text-gray-400 uppercase tracking-widest">
                      <Info className="w-3 h-3 mr-1.5" />
                      此內容由 Master 即時維護，適用於全港 Admin 視角
                    </div>
                  </div>
                </div>
             </div>
          </div>
        )}
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-6">
        <StatsCard title="核心物資總庫存" value={totalQuantity.toLocaleString()} icon={Package} color="text-brand-blue" bgColor="bg-brand-blue" description="排除零件、考試、帳號等" trend="+5.4%" large />
        <StatsCard title="物資低庫存預警" value={lowStockItems.length.toString()} icon={AlertCircle} color={lowStockItems.length > 5 ? "text-brand-pink" : "text-brand-yellow"} bgColor={lowStockItems.length > 5 ? "bg-brand-pink" : "bg-brand-yellow text-gray-900"} description={lowStockItems.length > 0 ? "部分核心物資急需補貨" : "核心存量充足"} trend={lowStockItems.length > 5 ? "警告" : "正常"} large />
        {canViewStockMovements(user) && <StatsCard title="今日異動次數" value={totalMovements24h.toString()} icon={Zap} color="text-brand-teal" bgColor="bg-brand-teal" description="24小時內物資流轉次數" trend="熱絡" large />}
        <StatsCard title="待處理中事項" value={pendingItemsCount.toString()} icon={ClipboardList} color={pendingItemsCount > 0 ? "text-brand-pink" : "text-green-500"} bgColor={pendingItemsCount > 0 ? "bg-brand-pink" : "bg-green-500"} description="包含申請單、考試與派發任務" trend={pendingItemsCount > 0 ? "待辦中" : "無待辦"} large />
      </div>

      <div className="hidden md:block bg-white dark:bg-dark-card p-8 rounded-[3.5rem] border-2 dark:border-dark-border shadow-2xl transition-all min-h-[400px]">
        <div className="flex flex-col md:flex-row md:items-center justify-between mb-12 gap-4">
          <div>
            <h3 className="text-xl font-black text-gray-900 dark:text-gray-100 flex items-center tracking-tight">
              <BarChartBig className="w-7 h-7 mr-3 text-brand-blue" />
              核心物資分佈圖
            </h3>
            <p className="text-xs text-gray-400 font-bold mt-1 uppercase tracking-widest">排除零件、考試報名、帳號及非監管項目（不包含 Workbook 與 Textbook）</p>
          </div>
          <div className="flex items-center space-x-2 bg-gray-50 dark:bg-dark-bg px-4 py-2 rounded-2xl border dark:border-dark-border">
            <div className="w-2.5 h-2.5 rounded-full bg-brand-blue animate-pulse" />
            <span className="text-[10px] font-black text-gray-500 uppercase tracking-tighter">Real-time Monitor</span>
          </div>
        </div>

        {itemChartData.length > 0 ? (
          <div className="h-[480px] w-full">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={itemChartData} barSize={42} margin={{ top: 20, right: 30, left: 30, bottom: 80 }}>
                <CartesianGrid strokeDasharray="3 3" vertical={false} stroke={isDark ? "#334155" : "#f1f5f9"} />
                <XAxis dataKey="displayKey" axisLine={false} tickLine={false} tick={<CustomAxisTick />} interval={0} />
                <YAxis axisLine={false} tickLine={false} tick={{fontSize: 12, fontWeight: 900, fill: '#94a3b8'}} />
                <Tooltip cursor={{fill: isDark ? 'rgba(255,255,255,0.05)' : 'rgba(0,0,0,0.02)'}} contentStyle={{ backgroundColor: isDark ? '#1e293b' : '#fff', borderRadius: '16px', border: isDark ? '2px solid #334155' : '2px solid #f1f5f9', fontWeight: 900 }} labelStyle={{ display: 'none' }} />
                <Bar dataKey="qty" radius={[14, 14, 0, 0]}>
                  {itemChartData.map((entry, index) => <Cell key={`cell-${index}`} fill={entry.isSpacer ? 'transparent' : COLORS[entry.barColorIndex % COLORS.length]} fillOpacity={0.9} />)}
                </Bar>
              </BarChart>
            </ResponsiveContainer>
          </div>
        ) : (
          <div className="h-[400px] flex flex-col items-center justify-center text-gray-300 space-y-4">
             <Layers className="w-20 h-20 opacity-10 animate-bounce" />
             <div className="text-center">
                <p className="font-black text-sm uppercase tracking-widest italic mb-2">該校區目前暫無核心物資分配數據</p>
                <p className="text-[10px] font-bold text-gray-400 uppercase tracking-[0.2em]">請確認已完成分校初始化或已有實體物資入庫</p>
             </div>
          </div>
        )}
      </div>
    </div>
  );
};

const StatsCard: React.FC<{ title: string; value: string; icon: any; color: string; bgColor: string; description?: string; trend?: string; large?: boolean; }> = ({ title, value, icon: Icon, color, bgColor, description, trend, large }) => (
  <div className="bg-white dark:bg-dark-card p-7 rounded-[3rem] border-2 dark:border-dark-border shadow-xl group relative overflow-hidden transition-all hover:shadow-2xl hover:-translate-y-1">
    <div className="flex justify-between items-start mb-5 relative z-10">
      <div className={`p-4 rounded-2xl ${bgColor} text-white shadow-lg shadow-current/20 group-hover:rotate-12 transition-all duration-500`}><Icon className="w-7 h-7" /></div>
      {trend && <div className={`flex items-center px-3 py-1.5 rounded-xl text-[10px] font-black uppercase tracking-tighter ${trend.includes('-') || trend.includes('!') || trend.includes('警告') || trend.includes('待辦') ? 'bg-brand-pink/10 text-brand-pink' : 'bg-brand-teal/10 text-brand-teal'}`}><span>{trend}</span></div>}
    </div>
    <div className="relative z-10">
      <h3 className="text-gray-400 dark:text-gray-500 text-[10px] font-black uppercase tracking-[0.2em] leading-none mb-3.5">{title}</h3>
      <p className={`font-black text-gray-900 dark:text-gray-100 tracking-tight leading-none mb-3 ${large ? 'text-4xl' : 'text-3xl'}`}>{value}</p>
      {description && <p className="text-[10px] font-bold text-gray-400 dark:text-gray-600 line-clamp-1">{description}</p>}
    </div>
  </div>
);

export default Dashboard;
