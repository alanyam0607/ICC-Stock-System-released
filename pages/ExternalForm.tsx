
import React, { useState } from 'react';
import { ExternalLink, Wrench, ArrowUpRight, ShieldCheck, AlertCircle, Sparkles, Globe } from 'lucide-react';

interface ExternalFormProps {
  url: string;
  title: string;
  description?: string;
}

const ExternalForm: React.FC<ExternalFormProps> = ({ url, title, description }) => {
  const handleOpenExternal = () => {
    window.open(url, '_blank', 'noopener,noreferrer');
  };

  return (
    <div className="flex flex-col min-h-[calc(100vh-200px)] space-y-4 md:space-y-6 animate-in fade-in duration-700">
      {/* 頂部導航欄位 - 優化手機端顯示 */}
      <div className="bg-white/80 dark:bg-dark-card/80 backdrop-blur-md p-5 md:p-6 rounded-[2rem] md:rounded-[2.5rem] border-2 dark:border-dark-border shadow-xl flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div className="flex items-center space-x-4">
          <div className="p-3 bg-brand-blue/10 rounded-2xl text-brand-blue shadow-inner shrink-0">
            <Wrench className="w-6 h-6 md:w-7 md:h-7" />
          </div>
          <div className="min-w-0">
            <h2 className="text-lg md:text-xl font-black text-gray-900 dark:text-gray-100 leading-tight truncate">{title}</h2>
            <p className="text-[10px] text-gray-400 font-black uppercase tracking-widest mt-1 flex items-center">
              <Globe className="w-3 h-3 mr-1.5 text-brand-teal" /> 
              ICanCode 外部資源網關
            </p>
          </div>
        </div>
        
        <button 
          onClick={handleOpenExternal}
          className="hidden md:flex items-center justify-center space-x-2 px-8 py-3 bg-brand-blue text-white rounded-2xl text-sm font-black shadow-lg shadow-brand-blue/20 hover:scale-105 active:scale-95 transition-all group"
        >
          <span>在新視窗開啟</span>
          <ArrowUpRight className="w-4 h-4 group-hover:translate-x-0.5 group-hover:-translate-y-0.5 transition-transform" />
        </button>
      </div>

      {/* 主內容區：Mobile 優化介面 */}
      <div className="flex-1 bg-white dark:bg-dark-card rounded-[2.5rem] md:rounded-[3.5rem] border-2 dark:border-dark-border shadow-2xl overflow-hidden relative flex flex-col items-center justify-center p-6 md:p-12 overflow-hidden">
        {/* 背景裝飾元素 */}
        <div className="absolute top-0 left-0 w-full h-1.5 bg-gradient-to-r from-brand-blue via-brand-teal to-brand-pink opacity-40" />
        <div className="absolute -top-24 -right-24 w-64 h-64 bg-brand-blue/5 rounded-full blur-3xl" />
        <div className="absolute -bottom-24 -left-24 w-64 h-64 bg-brand-pink/5 rounded-full blur-3xl" />
        
        <div className="max-w-md w-full text-center space-y-8 relative z-10 py-6">
          <div className="relative inline-block mb-2">
             <div className="absolute inset-0 bg-brand-blue/10 blur-3xl rounded-full animate-pulse" />
             <div className="relative bg-white dark:bg-dark-bg p-6 md:p-10 rounded-[3rem] border-2 dark:border-dark-border shadow-inner group">
               <div className="w-20 h-20 md:w-24 md:h-24 bg-gray-50 dark:bg-dark-card rounded-full flex items-center justify-center mx-auto mb-6 shadow-xl group-hover:rotate-12 transition-transform duration-500">
                 <ExternalLink className="w-10 h-10 md:w-12 md:h-12 text-brand-blue" />
               </div>
               
               <div className="space-y-2">
                 <h3 className="text-xl font-black text-gray-900 dark:text-gray-100 tracking-tight">零件與配件申請系統</h3>
                 <div className="flex items-center justify-center space-x-2">
                    <span className="w-1.5 h-1.5 rounded-full bg-brand-teal animate-pulse" />
                    <p className="text-[11px] font-black text-brand-teal uppercase tracking-widest">Google Forms 安全連接中</p>
                 </div>
               </div>

               <div className="mt-6 pt-6 border-t dark:border-dark-border/50 text-xs text-gray-500 font-bold leading-relaxed px-2 space-y-3">
                 <div className="flex items-start space-x-3 text-left">
                   <ShieldCheck className="w-4 h-4 text-brand-teal mt-0.5 shrink-0" />
                   <span>此連結已通過安全驗證，可放心提交申請資料。</span>
                 </div>
                 <div className="flex items-start space-x-3 text-left">
                   <AlertCircle className="w-4 h-4 text-brand-pink mt-0.5 shrink-0" />
                   <span>填寫完畢後請關閉視窗，返回 Portal 繼續其他作業。</span>
                 </div>
               </div>
             </div>
          </div>

          <div className="space-y-4 px-2">
            <button 
              onClick={handleOpenExternal}
              className="w-full py-5 bg-gray-900 dark:bg-gray-100 dark:text-gray-900 text-white rounded-[2rem] font-black text-lg shadow-2xl hover:bg-brand-blue hover:text-white transition-all transform hover:-translate-y-1 active:scale-95 flex items-center justify-center space-x-3"
            >
              <Sparkles className="w-5 h-5" />
              <span>立即開啟申請表</span>
              <ArrowUpRight className="w-5 h-5 opacity-50" />
            </button>
            
            <p className="text-[9px] text-gray-400 font-black uppercase tracking-[0.3em]">
              ICanCode Internal Service Gateway
            </p>
          </div>
        </div>
      </div>
    </div>
  );
};

export default ExternalForm;
