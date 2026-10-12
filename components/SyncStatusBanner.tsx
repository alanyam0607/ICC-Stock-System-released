import React, { useState, useEffect } from 'react';
import { Wifi, WifiOff, RefreshCw, CheckCircle2, AlertCircle, ArrowUpCircle } from 'lucide-react';
import { getSyncQueue, startSyncWorker, PendingSyncItem } from '../syncQueue';

export const SyncStatusBanner: React.FC = () => {
  const [queue, setQueue] = useState<PendingSyncItem[]>(getSyncQueue());
  const [isOnline, setIsOnline] = useState<boolean>(typeof navigator !== 'undefined' ? navigator.onLine : true);
  const [showSuccessBanner, setShowSuccessBanner] = useState<string | null>(null);
  const [isRetryingNow, setIsRetryingNow] = useState<boolean>(false);

  useEffect(() => {
    const handleQueueUpdated = (e: any) => {
      if (e.detail?.queue) {
        setQueue([...e.detail.queue]);
      } else {
        setQueue(getSyncQueue());
      }
    };

    const handleItemSuccess = (e: any) => {
      const msg = e.detail?.message || '資料已成功重新提交至伺服器！';
      setShowSuccessBanner(msg);
      setTimeout(() => {
        setShowSuccessBanner(null);
      }, 4000);
    };

    const handleAllComplete = () => {
      setShowSuccessBanner('✅ 伺服器已恢復連線！所有暫存資料已全數同步提交完成。');
      setTimeout(() => {
        setShowSuccessBanner(null);
      }, 4000);
    };

    const handleOnline = () => {
      setIsOnline(true);
      startSyncWorker();
    };

    const handleOffline = () => {
      setIsOnline(false);
    };

    window.addEventListener('icc-sync-queue-updated', handleQueueUpdated);
    window.addEventListener('icc-sync-item-success', handleItemSuccess);
    window.addEventListener('icc-sync-all-complete', handleAllComplete);
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);

    // Initial check
    startSyncWorker();

    return () => {
      window.removeEventListener('icc-sync-queue-updated', handleQueueUpdated);
      window.removeEventListener('icc-sync-item-success', handleItemSuccess);
      window.removeEventListener('icc-sync-all-complete', handleAllComplete);
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, []);

  const pendingItems = queue.filter(q => q.status === 'pending' || q.status === 'submitting');
  const currentItem = pendingItems[0];

  const handleManualRetry = () => {
    setIsRetryingNow(true);
    startSyncWorker();
    setTimeout(() => setIsRetryingNow(false), 1200);
  };

  // If there's a recent success message and no pending items
  if (showSuccessBanner && pendingItems.length === 0) {
    return (
      <aside aria-label="連線通知" className="fixed bottom-5 right-5 z-[9999] max-w-md animate-in fade-in slide-in-from-bottom-3 duration-300">
        <div className="bg-emerald-600 text-white px-4 py-3 rounded-2xl shadow-2xl flex items-center space-x-3 border border-emerald-400/40 backdrop-blur-md">
          <CheckCircle2 className="w-5 h-5 text-white flex-shrink-0 animate-bounce" />
          <div className="text-xs font-bold leading-relaxed">{showSuccessBanner}</div>
        </div>
      </aside>
    );
  }

  // If no pending items and online, do not render banner
  if (pendingItems.length === 0) {
    return null;
  }

  return (
    <aside aria-label="離線重連提示" className="fixed bottom-5 right-5 z-[9999] max-w-lg animate-in fade-in slide-in-from-bottom-4 duration-300">
      <div className="bg-amber-600/95 dark:bg-amber-700/95 text-white p-4 rounded-2xl shadow-2xl border border-amber-400/50 backdrop-blur-lg flex flex-col space-y-3">
        <div className="flex items-start justify-between space-x-3">
          <div className="flex items-center space-x-2.5">
            <div className="relative flex items-center justify-center p-2 bg-white/20 rounded-xl">
              <RefreshCw className={`w-5 h-5 text-white ${isRetryingNow || isOnline ? 'animate-spin' : ''}`} />
            </div>
            <div>
              <div className="text-xs font-black tracking-wide flex items-center space-x-1.5">
                <span>正在重連伺服器並重新提交資料...</span>
                <span className="bg-white/25 px-2 py-0.5 rounded-full text-[10px] font-mono">
                  {pendingItems.length} 筆待同步
                </span>
              </div>
              <div className="text-[11px] text-amber-100 font-medium mt-0.5">
                {isOnline ? (
                  <span>
                    正在自動重新連線中 (重試次數: {currentItem?.retryCount || 1})
                  </span>
                ) : (
                  <span className="flex items-center space-x-1 text-rose-200">
                    <WifiOff className="w-3 h-3 inline" />
                    <span>本機網路暫時離線，偵測到連線後將自動提交</span>
                  </span>
                )}
              </div>
            </div>
          </div>

          <button
            onClick={handleManualRetry}
            disabled={isRetryingNow}
            className="flex-shrink-0 px-3 py-1.5 bg-white text-amber-800 hover:bg-amber-50 active:scale-95 text-[11px] font-black rounded-xl shadow transition-all flex items-center space-x-1"
          >
            <ArrowUpCircle className="w-3.5 h-3.5" />
            <span>{isRetryingNow ? '提交中...' : '立即重新發送'}</span>
          </button>
        </div>

        {currentItem && (
          <div className="bg-black/20 rounded-xl px-3 py-2 text-[11px] font-mono flex items-center justify-between text-amber-100">
            <span className="truncate max-w-[280px]">📌 目標: {currentItem.title}</span>
            <span className="text-[10px] bg-amber-500/40 px-1.5 py-0.5 rounded">
              {currentItem.table}
            </span>
          </div>
        )}

        <div className="text-[10px] text-amber-200/90 leading-normal flex items-center space-x-1">
          <AlertCircle className="w-3 h-3 flex-shrink-0" />
          <span>資料已完整保留於安全佇列，請勿關閉視窗，連線成功後將自動寫入資料庫。</span>
        </div>
      </div>
    </aside>
  );
};
