
import React, { useMemo } from 'react';
import { 
  Package, 
  ArrowUpRight, 
  AlertCircle,
  MapPin,
  Activity,
  PieChart as PieChartIcon,
  BarChart3,
  Zap,
  ShieldCheck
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
import { Stock, Branch, User, StocktakeRecord, StockMovement, InventoryItem, UserRole } from '../types';

interface DashboardProps {
  stocks: Stock[];
  branch: Branch;
  user: User;
  records: StocktakeRecord[];
  movements: StockMovement[];
  items: InventoryItem[];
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

const Dashboard: React.FC<DashboardProps> = ({ stocks, branch, user, records, movements, items }) => {
  const isMaster = user.role === UserRole.MASTER;
  const isDark = document.documentElement.classList.contains('dark');

  // 過濾掉非實體教材（排除證書、帳號以及 Textbook 類別）
  const currentBranchStocks = useMemo(() => {
    return stocks.filter(s => {
      const item = items.find(i => i.id === s.itemId);
      return s.branchId === branch.id && item && !['Certificate', 'Account', 'Textbook'].includes(item.category);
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

  const healthScore = useMemo(() => {
    if (currentBranchStocks.length === 0) return 100;
    const lowRatio = lowStockItems.length / currentBranchStocks.length;
    return Math.max(0, Math.floor(100 - (lowRatio * 150))); 
  }, [lowStockItems, currentBranchStocks]);

  const totalMovements24h = useMemo(() => {
    const today = new Date().toLocaleDateString('en-GB');
    return movements.filter(m => m.date.startsWith(today) && (isMaster || m.branchId === branch.id)).length;
  }, [movements, isMaster, branch.id]);

  const itemChartData = useMemo(() => {
    const processed = currentBranchStocks.map(s => {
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

  const branchComparisonData = useMemo(() => {
    if (!isMaster) return [];
    return Array.from(new Set(stocks.map(s => s.branchId))).map(bId => {
      const branchTotal = stocks
        .filter(s => {
          const item = items.find(i => i.id === s.itemId);
          return s.branchId === bId && item && !['Certificate', 'Account', 'Textbook'].includes(item.category);
        })
        .reduce((sum, s) => sum + s.quantity, 0);
      return { name: bId, total: branchTotal };
    });
  }, [stocks, isMaster, items]);

  const categoryData = useMemo(() => {
    const categories: Record<string, number> = {};
    currentBranchStocks.forEach(s => {
      const item = items.find(i => i.id === s.itemId);
      if (item) categories[item.category] = (categories[item.category] || 0) + s.quantity;
    });
    return Object.entries(categories).map(([name, value]) => ({ name, value }));
  }, [currentBranchStocks, items]);

  const COLORS = ['#01abd5', '#ffda00', '#ee88a2', '#14afad', '#6366f1', '#f97316'];

  return (
    <div className="space-y-8 animate-in fade-in duration-700 pb-12">
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-6">
        <StatsCard title="核心物資總庫存" value={totalQuantity.toLocaleString()} icon={Package} color="text-brand-blue" bgColor="bg-brand-blue" description="排除證書、帳號及教材類別" trend="+5.4%" large />
        <StatsCard title="物資低庫存預警" value={lowStockItems.length.toString()} icon={AlertCircle} color={lowStockItems.length > 5 ? "text-brand-pink" : "text-brand-yellow"} bgColor={lowStockItems.length > 5 ? "bg-brand-pink" : "bg-brand-yellow text-gray-900"} description={lowStockItems.length > 0 ? "部分核心物資急需補貨" : "核心存量充足"} trend={lowStockItems.length > 5 ? "警告" : "正常"} large />
        <StatsCard title="今日異動次數" value={totalMovements24h.toString()} icon={Zap} color="text-brand-teal" bgColor="bg-brand-teal" description="24小時內物資流轉次數" trend="熱絡" large />
        <StatsCard title="供應鏈健康度" value={`${healthScore}%`} icon={ShieldCheck} color={healthScore > 80 ? "text-green-500" : "text-brand-pink"} bgColor={healthScore > 80 ? "bg-green-500" : "bg-brand-pink"} description="全校區核心物資評估" trend={healthScore > 80 ? "優秀" : "關注"} large />
      </div>

      <div className="hidden md:block bg-white dark:bg-dark-card p-8 rounded-[3.5rem] border-2 dark:border-dark-border shadow-2xl transition-all">
        <div className="flex flex-col md:flex-row md:items-center justify-between mb-12 gap-4">
          <div>
            <h3 className="text-xl font-black text-gray-900 dark:text-gray-100 flex items-center tracking-tight">
              <BarChart3 className="w-7 h-7 mr-3 text-brand-blue" />
              核心物資分佈圖
            </h3>
            <p className="text-xs text-gray-400 font-bold mt-1 uppercase tracking-widest">排除證書、編程帳號與 Textbook 教材</p>
          </div>
          <div className="flex items-center space-x-2 bg-gray-50 dark:bg-dark-bg px-4 py-2 rounded-2xl border dark:border-dark-border">
            <div className="w-2.5 h-2.5 rounded-full bg-brand-blue animate-pulse" />
            <span className="text-[10px] font-black text-gray-500 uppercase tracking-tighter">Real-time Monitor</span>
          </div>
        </div>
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
      </div>
    </div>
  );
};

const StatsCard: React.FC<{ title: string; value: string; icon: any; color: string; bgColor: string; description?: string; trend?: string; large?: boolean; }> = ({ title, value, icon: Icon, color, bgColor, description, trend, large }) => (
  <div className="bg-white dark:bg-dark-card p-7 rounded-[3rem] border-2 dark:border-dark-border shadow-xl group relative overflow-hidden transition-all hover:shadow-2xl hover:-translate-y-1">
    <div className="flex justify-between items-start mb-5 relative z-10">
      <div className={`p-4 rounded-2xl ${bgColor} text-white shadow-lg shadow-current/20 group-hover:rotate-12 transition-all duration-500`}><Icon className="w-7 h-7" /></div>
      {trend && <div className={`flex items-center px-3 py-1.5 rounded-xl text-[10px] font-black uppercase tracking-tighter ${trend.includes('-') || trend.includes('!') ? 'bg-brand-pink/10 text-brand-pink' : 'bg-brand-teal/10 text-brand-teal'}`}><span>{trend}</span></div>}
    </div>
    <div className="relative z-10">
      <h3 className="text-gray-400 dark:text-gray-500 text-[10px] font-black uppercase tracking-[0.2em] leading-none mb-3.5">{title}</h3>
      <p className={`font-black text-gray-900 dark:text-gray-100 tracking-tight leading-none mb-3 ${large ? 'text-4xl' : 'text-3xl'}`}>{value}</p>
      {description && <p className="text-[10px] font-bold text-gray-400 dark:text-gray-600 line-clamp-1">{description}</p>}
    </div>
  </div>
);

export default Dashboard;
