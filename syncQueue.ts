import { 
  supabase, 
  checkServerConnection, 
  safeSupabaseInsert, 
  safeSupabaseUpdate, 
  safeSupabaseUpsert, 
  toDBApplication 
} from './supabase';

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
let isWorkerRunning = false;
let syncWorkerTimer: any = null;

/**
 * 讀取待發送佇列
 */
export const getSyncQueue = (): PendingSyncItem[] => {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    return JSON.parse(raw);
  } catch (e) {
    console.warn('[SyncQueue] Failed to parse stored sync queue:', e);
    return [];
  }
};

/**
 * 儲存待發送佇列
 */
const saveSyncQueue = (queue: PendingSyncItem[]) => {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(queue));
    notifyQueueUpdated(queue);
  } catch (e) {
    console.error('[SyncQueue] Failed to save sync queue:', e);
  }
};

/**
 * 廣播佇列變更事件給全系統 UI
 */
const notifyQueueUpdated = (queue = getSyncQueue()) => {
  const pendingItems = queue.filter(q => q.status === 'pending' || q.status === 'submitting');
  window.dispatchEvent(
    new CustomEvent('icc-sync-queue-updated', {
      detail: {
        total: queue.length,
        pendingCount: pendingItems.length,
        queue,
        current: pendingItems[0] || null
      }
    })
  );
};

/**
 * 加入待發送佇列
 */
export const addToSyncQueue = (
  item: Omit<PendingSyncItem, 'id' | 'createdAt' | 'retryCount' | 'status'>
): PendingSyncItem => {
  const queue = getSyncQueue();
  
  // 若已存在相同目標更新，直接覆蓋
  const existingIdx = queue.findIndex(
    q => q.table === item.table && 
         q.matchField === item.matchField && 
         q.matchValue !== undefined && 
         q.matchValue === item.matchValue &&
         q.type === item.type
  );

  const newItem: PendingSyncItem = {
    ...item,
    id: `sync_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
    createdAt: Date.now(),
    retryCount: 0,
    status: 'pending'
  };

  if (existingIdx !== -1) {
    queue[existingIdx] = { ...newItem, id: queue[existingIdx].id };
  } else {
    queue.push(newItem);
  }

  saveSyncQueue(queue);
  console.log(`[SyncQueue] Added item to queue (${newItem.title}). Total pending: ${queue.length}`);
  
  // 立即觸發後台重新提交工作器
  startSyncWorker();
  return newItem;
};

/**
 * 移除已完成的項目
 */
export const removeFromSyncQueue = (id: string) => {
  const queue = getSyncQueue();
  const next = queue.filter(q => q.id !== id);
  saveSyncQueue(next);
};

/**
 * 檢查網路或伺服器通訊錯誤是否可判定為暫時斷線/未連線
 */
export const isNetworkOrOfflineError = (err: any): boolean => {
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    return true;
  }
  if (!err) return false;
  
  const msg = typeof err === 'string' ? err : (err.message || err.details || err.hint || JSON.stringify(err));
  const lower = msg.toLowerCase();
  
  return (
    lower.includes('failed to fetch') ||
    lower.includes('networkerror') ||
    lower.includes('network request failed') ||
    lower.includes('timeout') ||
    lower.includes('timed out') ||
    lower.includes('connection refused') ||
    lower.includes('websocket') ||
    lower.includes('abort') ||
    err.code === 'PGRST000' ||
    err.status === 0 ||
    err.status === 502 ||
    err.status === 503 ||
    err.status === 504
  );
};

/**
 * 單一項目執行提交
 */
const executeSyncItem = async (item: PendingSyncItem): Promise<{ success: boolean; error?: any }> => {
  try {
    if (item.type === 'application_submit') {
      const dbPayload = toDBApplication(item.payload);
      const { error } = await safeSupabaseInsert('applications', [dbPayload]);
      if (error) return { success: false, error };
      window.dispatchEvent(new CustomEvent('applications-updated', { detail: item.payload }));
      return { success: true };
    }

    if (item.type === 'application_update') {
      const dbPayload = toDBApplication(item.payload);
      const { error } = await safeSupabaseUpdate('applications', dbPayload, item.matchField || 'id', item.matchValue);
      if (error) return { success: false, error };
      window.dispatchEvent(new CustomEvent('applications-updated', { detail: { ...item.payload, id: item.matchValue } }));
      return { success: true };
    }

    if (item.type === 'insert') {
      const { error } = await safeSupabaseInsert(item.table, Array.isArray(item.payload) ? item.payload : [item.payload]);
      if (error) return { success: false, error };
      window.dispatchEvent(new CustomEvent(`${item.table}-updated`, { detail: item.payload }));
      return { success: true };
    }

    if (item.type === 'upsert') {
      const { error } = await safeSupabaseUpsert(item.table, item.payload);
      if (error) return { success: false, error };
      window.dispatchEvent(new CustomEvent(`${item.table}-updated`, { detail: item.payload }));
      return { success: true };
    }

    if (item.type === 'update') {
      const { error } = await safeSupabaseUpdate(item.table, item.payload, item.matchField || 'id', item.matchValue);
      if (error) return { success: false, error };
      window.dispatchEvent(new CustomEvent(`${item.table}-updated`, { detail: item.payload }));
      return { success: true };
    }

    if (item.type === 'delete') {
      const { error } = await supabase.from(item.table).delete().eq(item.matchField || 'id', item.matchValue);
      if (error) return { success: false, error };
      window.dispatchEvent(new CustomEvent(`${item.table}-updated`, { detail: { id: item.matchValue, deleted: true } }));
      return { success: true };
    }

    return { success: false, error: 'Unknown sync operation' };
  } catch (e) {
    return { success: false, error: e };
  }
};

/**
 * 背景重連與自動重提工作器 (Background Resubmission Worker)
 */
export const runSyncWorkerLoop = async () => {
  if (isWorkerRunning) return;
  const queue = getSyncQueue();
  const pending = queue.filter(q => q.status === 'pending' || q.status === 'submitting');

  if (pending.length === 0) {
    if (syncWorkerTimer) {
      clearTimeout(syncWorkerTimer);
      syncWorkerTimer = null;
    }
    return;
  }

  isWorkerRunning = true;
  console.log(`[SyncWorker] Running resubmit loop for ${pending.length} pending items...`);

  try {
    // 1. 先檢驗伺服器連線
    const isConnected = await checkServerConnection();
    if (!isConnected) {
      console.warn('[SyncWorker] Server ping failed, will retry in 3 seconds...');
      // 標註所有項目正在等待重連
      notifyQueueUpdated();
      return;
    }

    // 2. 伺服器已恢復連線，逐筆重發
    for (const item of pending) {
      item.status = 'submitting';
      item.retryCount += 1;
      saveSyncQueue(getSyncQueue());

      const res = await executeSyncItem(item);
      if (res.success) {
        console.log(`[SyncWorker SUCCESS] Resubmitted: ${item.title}`);
        removeFromSyncQueue(item.id);
        
        window.dispatchEvent(
          new CustomEvent('icc-sync-item-success', {
            detail: {
              item,
              message: `已重新連線至伺服器，「${item.title}」已成功提交！`
            }
          })
        );
      } else {
        console.warn(`[SyncWorker Retrying] ${item.title} failed:`, res.error);
        item.status = 'pending';
        item.lastError = res.error?.message || String(res.error);
        saveSyncQueue(getSyncQueue());

        // 若仍是斷線錯誤，中斷本輪，稍後再試
        if (isNetworkOrOfflineError(res.error)) {
          break;
        }
      }
    }

    // 檢查剩餘數量
    const remaining = getSyncQueue().filter(q => q.status === 'pending' || q.status === 'submitting');
    if (remaining.length === 0) {
      console.log('[SyncWorker] All queued items successfully resubmitted!');
      window.dispatchEvent(new CustomEvent('icc-sync-all-complete'));
    }
  } catch (err) {
    console.error('[SyncWorker Exception]', err);
  } finally {
    isWorkerRunning = false;
    const remaining = getSyncQueue().filter(q => q.status === 'pending' || q.status === 'submitting');
    if (remaining.length > 0) {
      // 3.5 秒後繼續下一輪重試
      if (syncWorkerTimer) clearTimeout(syncWorkerTimer);
      syncWorkerTimer = setTimeout(runSyncWorkerLoop, 3500);
    }
  }
};

/**
 * 啟動或重啟同步工作器
 */
export const startSyncWorker = () => {
  if (syncWorkerTimer) clearTimeout(syncWorkerTimer);
  syncWorkerTimer = setTimeout(runSyncWorkerLoop, 500);
};

/**
 * 監聽瀏覽器上線事件
 */
if (typeof window !== 'undefined') {
  window.addEventListener('online', () => {
    console.log('[SyncQueue] Network online detected. Starting sync worker...');
    startSyncWorker();
  });
}
