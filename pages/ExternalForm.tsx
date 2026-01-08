
import React, { useState } from 'react';
import { ExternalLink, RefreshCw, Loader2 } from 'lucide-react';

interface ExternalFormProps {
  url: string;
  title: string;
  description?: string;
}

const ExternalForm: React.FC<ExternalFormProps> = ({ url, title, description }) => {
  const [isLoading, setIsLoading] = useState(true);
  const [key, setKey] = useState(0); // 用於重新整理 iframe

  const handleRefresh = () => {
    setIsLoading(true);
    setKey(prev => prev + 1);
  };

  return (
    <div className="flex flex-col h-[calc(100vh-180px)] space-y-4 animate-in fade-in duration-700">
      <div className="bg-white dark:bg-dark-card p-6 rounded-[2.5rem] border-2 dark:border-dark-border shadow-xl flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div className="flex items-center space-x-4">
          <div className="p-3 bg-brand-teal/10 rounded-2xl text-brand-teal shadow-inner">
            <ExternalLink className="w-6 h-6" />
          </div>
          <div>
            <h2 className="text-lg font-black text-gray-900 dark:text-gray-100 leading-none tracking-tight">{title}</h2>
            <p className="text-[10px] text-gray-500 dark:text-gray-400 font-black uppercase tracking-widest mt-1.5">
              {description || "外部系統連接中"}
            </p>
          </div>
        </div>
        
        <button 
          onClick={handleRefresh}
          className="flex items-center justify-center space-x-2 px-6 py-2.5 bg-gray-900 dark:bg-gray-100 dark:text-gray-900 text-white rounded-xl text-xs font-black shadow-lg hover:scale-105 active:scale-95 transition-all"
        >
          <RefreshCw className={`w-4 h-4 ${isLoading ? 'animate-spin' : ''}`} />
          <span>重新整理表單</span>
        </button>
      </div>

      <div className="flex-1 bg-white dark:bg-dark-card rounded-[3rem] border-2 dark:border-dark-border shadow-2xl overflow-hidden relative">
        {isLoading && (
          <div className="absolute inset-0 flex flex-col items-center justify-center bg-white/50 dark:bg-dark-card/50 backdrop-blur-sm z-10">
            <Loader2 className="w-10 h-10 text-brand-blue animate-spin mb-4" />
            <p className="text-xs font-black text-gray-400 uppercase tracking-[0.2em]">正在加載外部表單...</p>
          </div>
        )}
        <iframe
          key={key}
          src={url}
          className="w-full h-full border-none"
          onLoad={() => setIsLoading(false)}
          title={title}
          allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
          allowFullScreen
        ></iframe>
      </div>
    </div>
  );
};

export default ExternalForm;
