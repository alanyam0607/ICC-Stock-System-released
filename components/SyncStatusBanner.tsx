import React, { useState, useEffect } from 'react';
import { AlertCircle, Download } from 'lucide-react';

const LEGACY_QUEUE_KEY = 'icc_offline_sync_queue_v2';
export function readLegacyQueue(storage?: Pick<Storage, 'getItem'>) {
  let raw: string | null = null;
  try {
    raw = (storage ?? window.localStorage).getItem(LEGACY_QUEUE_KEY);
    if (!raw) return { raw, count: 0, error: null };
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) throw new Error('invalid queue');
    return { raw, count: parsed.length, error: null };
  } catch {
    return { raw, count: 0, error: '未能讀取舊待提交資料；不能確認其儲存狀態。' };
  }
}

/** Legacy local entries are evidence to review, never permission to replay writes. */
export const SyncStatusBanner: React.FC = () => {
  const [snapshot, setSnapshot] = useState(() => readLegacyQueue());
  const [downloadError, setDownloadError] = useState<string | null>(null);
  useEffect(() => {
    const refresh = () => setSnapshot(readLegacyQueue());
    const onStorage = (event: StorageEvent) => {
      if (event.key === LEGACY_QUEUE_KEY || event.key === null) refresh();
    };
    window.addEventListener('icc-sync-queue-updated', refresh);
    window.addEventListener('storage', onStorage);
    return () => {
      window.removeEventListener('icc-sync-queue-updated', refresh);
      window.removeEventListener('storage', onStorage);
    };
  }, []);

  const downloadBackup = () => {
    try {
      const latest = readLegacyQueue();
      setSnapshot(latest);
      if (latest.raw === null) throw new Error('未能取得舊資料，沒有建立空白備份。');
      const blob = new Blob([JSON.stringify({
        exportedAt: new Date().toISOString(),
        status: 'unconfirmed-review-required',
        notice: '待核對，未確認伺服器儲存；此備份不代表已提交，亦不應自動重送。',
        rawQueue: latest.raw,
      }, null, 2)], { type: 'application/json;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `icc-unconfirmed-queue-${new Date().toISOString().slice(0, 10)}.json`;
      document.body.appendChild(link);
      try { link.click(); } finally { link.remove(); setTimeout(() => URL.revokeObjectURL(url), 1000); }
      setDownloadError(null);
    } catch (error: any) {
      setDownloadError(error?.message || '無法下載備份；舊資料未刪除。');
    }
  };

  if (!snapshot.count && !snapshot.error && !downloadError) return null;
  return (
    <aside aria-label="舊待提交資料核對" className="fixed bottom-5 right-5 left-5 sm:left-auto z-[9999] max-w-lg">
      <div className="bg-amber-600/95 dark:bg-amber-700/95 text-white p-4 rounded-2xl shadow-2xl border border-amber-400/50 flex flex-col gap-3">
        <div className="flex items-start gap-3">
          <AlertCircle className="w-5 h-5 shrink-0" aria-hidden="true" />
          <div role="status" className="text-xs leading-relaxed">
            <strong>待核對，未確認伺服器儲存</strong>
            {snapshot.count > 0 && <span className="ml-2">舊資料 {snapshot.count} 筆</span>}
            <p className="mt-1 text-amber-100">自動重送已停用。請先查閱伺服器紀錄，再逐筆核對；本機資料仍然保留。</p>
            {snapshot.error && <p role="alert" className="mt-1">{snapshot.error}</p>}
            {downloadError && <p role="alert" className="mt-1">{downloadError}</p>}
          </div>
        </div>
        <button type="button" onClick={downloadBackup} disabled={snapshot.raw === null}
          className="self-start flex items-center gap-2 min-h-[44px] px-3 py-2 bg-white text-amber-900 rounded-xl text-xs font-bold disabled:opacity-50">
          <Download className="w-4 h-4" aria-hidden="true" />下載舊資料 JSON 備份
        </button>
      </div>
    </aside>
  );
};
