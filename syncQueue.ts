/** Historical queue reader only. Existing bytes are retained for manual server reconciliation. */
export interface PendingSyncItem {
  id: string;
  title: string;
  type: 'application_submit' | 'application_update' | 'insert' | 'update' | 'upsert' | 'delete';
  table: string;
  payload: any;
  matchField?: string;
  matchValue?: any;
  createdAt: number;
  retryCount: number;
  status: 'pending' | 'submitting' | 'failed' | 'success';
  lastError?: string;
}

const STORAGE_KEY = 'icc_offline_sync_queue_v2';

export const getSyncQueue = (): PendingSyncItem[] => {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch { return []; }
};

/** Exact original JSON, including malformed legacy data, can be exported without editing it. */
export const exportSyncQueue = (): string => {
  try { return localStorage.getItem(STORAGE_KEY) || '[]'; }
  catch { return '[]'; }
};

const notifyQueueUpdated = () => {
  if (typeof window === 'undefined') return;
  const queue = getSyncQueue();
  const pending = queue.filter(item => item?.status !== 'success');
  window.dispatchEvent(new CustomEvent('icc-sync-queue-updated', {
    detail: { total: queue.length, pendingCount: pending.length, queue, current: pending[0] || null, requiresReview: true, autoRetry: false }
  }));
};

/** Compatibility export: reject new queued requests instead of pretending they were submitted. */
export const addToSyncQueue = (_item: Omit<PendingSyncItem, 'id' | 'createdAt' | 'retryCount' | 'status'>): never => {
  throw Object.assign(new Error('離線自動重送已停用；請核對伺服器資料，未有儲存新的本機業務請求。'), { code: 'OFFLINE_QUEUE_DISABLED' });
};

/** Retained API never erases legacy evidence, including calls from an old completion handler. */
export const removeFromSyncQueue = (_id: string): false => false;

export const isNetworkOrOfflineError = (error: any): boolean => {
  if (!error) return false;
  const message = String(typeof error === 'string' ? error : error.message || '').toLowerCase();
  return /failed to fetch|network|timeout|timed out|connection refused|abort/.test(message)
    || [0, 502, 503, 504].includes(error.status) || error.code === 'PGRST000';
};

/** No network calls, timer, storage mutation, online listener, or completion/success event. */
export const runSyncWorkerLoop = async (): Promise<void> => { notifyQueueUpdated(); };
export const startSyncWorker = (): void => { notifyQueueUpdated(); };
