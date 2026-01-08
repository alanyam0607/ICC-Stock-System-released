
import React, { useState } from 'react';
import { ExternalLink, RefreshCw, Loader2, Wrench, ArrowUpRight, ShieldCheck } from 'lucide-react';

interface ExternalFormProps {
  url: string;
  title: string;
  description?: string;
}

const ExternalForm: React.FC<ExternalFormProps> = ({ url, title, description }) => {
  const [isLoading, setIsLoading] = useState(true);
  const [hasError, setHasError] = useState(false);

  const handleOpenExternal = () => {
    window.open(url, '_blank', 'noopener,noreferrer');
  };

  return (
    <div className="flex flex-col h-[calc(100vh-180px)] space-y-6 animate-in fade-in duration-700">
      {/* 頂部標題列 */}
      <div className="bg-white dark:bg-dark-card p-6 rounded-[2.5rem] border-2 dark:border-dark-border shadow-xl flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div className="flex items-center space-x-4">
          <div className="p-3 bg-brand-blue/10 rounded-2xl text-brand-blue shadow-inner">
            <Wrench className="w-7 h-7" />
          </div>
          <div>
            <h2 className="text-xl font-black text-gray-900 dark:text-gray-100 leading-none tracking-tight">{title}</h2>
            <p className="text-[10px] text-gray-500 dark:text-gray-400 font-black uppercase tracking-widest mt-2 flex items-center">
              <ShieldCheck className="w-3 h-3 mr-1 text-brand-teal" /> 安全的外部連結
            </p>
          </div>
        </div>
        
        <button 
          onClick={handleOpenExternal}
          className="flex items-center justify-center space-x-2 px-8 py-3 bg-brand-blue text-white rounded-2xl text-sm font-black shadow-lg shadow-brand-blue/20 hover:scale-105 active:scale-95 transition-all group"
        >
          <span>在新視窗開啟</span>
          <ArrowUpRight className="w-4 h-4 group-hover:translate-x-0.5 group-hover:-translate-y-0.5 transition-transform" />
        </button>
      </div>

      {/* 主內容區：網關介面 */}
      <div className="flex-1 bg-white dark:bg-dark-card rounded-[3.5rem] border-2 dark:border-dark-border shadow-2xl overflow-hidden relative flex flex-col items-center justify-center p-8">
        {/* 背景裝飾 */}
        <div className="absolute top-0 left-0 w-full h-1 bg-gradient-to-r from-brand-blue via-brand-teal to-brand-pink opacity-50" />
        
        <div className="max-w-md w-full text-center space-y-8 relative z-10">
          <div className="relative inline-block">
             <div className="absolute inset-0 bg-brand-blue/20 blur-3xl rounded-full" />
             <div className="relative bg-white dark:bg-dark-bg p-8 rounded-[2.5rem] border-2 dark:border-dark-border shadow-inner">
               <ExternalLink className="w-16 h-16 text-brand-blue mx-auto mb-4" />
               <h3 className="text-lg font-black text-gray-900 dark:text-gray-100 mb-2">Google Forms 零件申請系統</h3>
               <p className="text-xs text-gray-500 font-bold leading-relaxed px-4">
                 基於瀏覽器安全政策，Google 表單將在受信任的新視窗中開啟，以確保提交功能正常運作。
               </p>
             </div>
          </div>

          <div className="space-y-4">
            <button 
              onClick={handleOpenExternal}
              className="w-full py-5 bg-gray-900 dark:bg-gray-100 dark:text-gray-900 text-white rounded-[2rem] font-black text-lg shadow-2xl hover:bg-brand-blue hover:text-white transition-all transform hover:-translate-y-1 active:scale-95"
            >
              立即前往填寫表單
            </button>
            <p className="text-[10px] text-gray-400 font-black uppercase tracking-[0.2em]">
              ICanCode Internal Application System
            </p>
          </div>
        </div>

        {/* 隱藏的 iframe，作為備援或未來相容性使用 */}
        <div className="absolute bottom-0 opacity-0 pointer-events-none">
          <iframe
            src={url}
            className="w-1 h-1"
            title={title}
          ></iframe>
        </div>
      </div>
    </div>
  );
};

export default ExternalForm;
