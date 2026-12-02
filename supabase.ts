import { createClient } from '@supabase/supabase-js';
import { Competition } from './types';
import { createPortalProtectedFetch } from './lib/portalProtectedFetch';
import { disablePortalRealtime } from './lib/portalBusinessTables';
import { readCompleteTable } from './lib/completeTableRead';
import { performConfirmedWrite, createWriteNotifyingFetch, type ConfirmedWriteResult } from './lib/confirmedWrite';

const supabaseUrl = import.meta.env.VITE_SUPABASE_URL || 'https://pocgwmobffznphahkdzi.supabase.co';
const supabaseKey = import.meta.env.VITE_SUPABASE_ANON_KEY || 'sb_publishable_e-SU_cuaA3lpBZdSKBOrjQ_zc-i1gWX';

export const supabase = disablePortalRealtime(createClient(supabaseUrl, supabaseKey, {
  auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  global: {
    fetch: createWriteNotifyingFetch(supabaseUrl, createPortalProtectedFetch(supabaseUrl), table => {
      if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent('icc-cloud-write-complete', { detail: { table } }));
    })
  }
}));

/**
 * 輔助函數：執行資料庫操作時的錯誤處理
 */
export const handleSupabaseError = (error: any, notify: (msg: string, type: any) => void) => {
  if (error) {
    console.error('Supabase Error Detailed:', error);
    
    let errorDetail = '';
    
    if (typeof error === 'string') {
      errorDetail = error;
    } else if (error.error_description) {
      errorDetail = error.error_description;
    } else if (error.message) {
      errorDetail = error.message;
    } else if (error.details) {
      errorDetail = error.details;
    } else if (error.hint) {
      errorDetail = error.hint;
    } else {
      try {
        const stringified = JSON.stringify(error);
        errorDetail = stringified === '{}' ? '發生未知的操作異常' : stringified;
      } catch (e) {
        errorDetail = '通訊或伺服器處理異常';
      }
    }

    if (errorDetail === '[object Object]' || !errorDetail) {
      errorDetail = error.code ? `系統處理失敗 (代碼: ${error.code})` : '連線逾時或權限不足';
    }

    // 針對外鍵及唯一性限制等約束錯誤進行友善化
    let friendlyMsg = errorDetail;
    if (errorDetail.includes('violates foreign key constraint')) {
      friendlyMsg = `此項目目前受保護 (FK Error)，無法執行操作。請確保相關項目 ID 存在於總庫中。`;
    } else if (errorDetail.includes('users_username_key')) {
      friendlyMsg = `此用戶帳號 (Username) 已存在！請重新設定一個不重複的帳號名稱。`;
    } else if (errorDetail.includes('users_role_check')) {
      friendlyMsg = `資料庫缺少「已離職 (resigned)」身份組權限。請在 Supabase SQL Editor 執行以下 SQL 修正：\n\nALTER TABLE users DROP CONSTRAINT IF EXISTS users_role_check;\nALTER TABLE users ADD CONSTRAINT users_role_check CHECK (role IN ('master', 'admin', 'tutor', 'terminal', 'trainee', 'resigned'));`;
    } else if (errorDetail.includes('violates unique constraint')) {
      friendlyMsg = `資料重複：此欄位內容已在資料庫中存在，不允許重複新增！`;
    } else if (errorDetail.includes("Could not find the '")) {
      friendlyMsg = `資料庫尚未建立對應欄位 (${errorDetail})，未有確認儲存；請先核對資料格式。`;
    }

    const errMsg = `系統提示: ${friendlyMsg}`;
    
    // 此處僅負責通知，App.tsx 的 addNotification 會負責複製到剪貼簿
    notify(errMsg, 'error');
    return true;
  }
  return false;
};

/**
 * 檢查與 Supabase 伺服器的連線狀態
 */
export async function checkServerConnection(): Promise<boolean> {
  try {
    const { error } = await supabase.from('branches').select('id').limit(1);
    return !error;
  } catch (e) {
    console.warn('[Server Connection Check Failed]', e);
    return false;
  }
}

/** A stable application id permits one insert retry, only after an empty scoped GET. */
export async function submitApplicationWithServerRetry(app: any, _maxRetries = 2): Promise<ConfirmedWriteResult> {
  return performConfirmedWrite(supabase, {
    table: 'applications', type: 'insert', payload: toDBApplication(app), retryAbsentApplication: true
  });
}

/** Updates never blindly replay: a lost response is checked against the existing row. */
export async function updateApplicationWithServerRetry(appId: string, updatePayload: any, _maxRetries = 2): Promise<ConfirmedWriteResult> {
  return safeSupabaseUpdate('applications', toDBApplication(updatePayload), 'id', appId);
}

/** Legacy name retained for callers; no offline queue, timer, reconnect dependency, or blind replay. */
export async function executeWithServerResubmit(options: {
  title: string;
  table: string;
  type: 'insert' | 'update' | 'upsert' | 'delete';
  payload?: any;
  matchField?: string;
  matchValue?: any;
}): Promise<ConfirmedWriteResult> {
  return performConfirmedWrite(supabase, options);
}

export async function safeSupabaseInsert(tableName: string, payload: any | any[], _maxRetries = 10): Promise<ConfirmedWriteResult> {
  return performConfirmedWrite(supabase, { table: tableName, type: 'insert', payload });
}

export async function safeSupabaseUpsert(tableName: string, payload: any | any[], _maxRetries = 10): Promise<ConfirmedWriteResult> {
  return performConfirmedWrite(supabase, { table: tableName, type: 'upsert', payload });
}

export async function safeSupabaseUpdate(tableName: string, payload: any, matchCol: string, matchVal: any, _maxRetries = 10): Promise<ConfirmedWriteResult> {
  return performConfirmedWrite(supabase, { table: tableName, type: 'update', payload, matchField: matchCol, matchValue: matchVal });
}

export async function safeSupabaseDelete(tableName: string, matchCol: string, matchVal: any): Promise<ConfirmedWriteResult> {
  return performConfirmedWrite(supabase, { table: tableName, type: 'delete', matchField: matchCol, matchValue: matchVal });
}

/**
 * 輔助函數：獲取當前時間的 ISO 字串 (用於資料庫)
 */
export const getNowTimestamp = () => {
  return new Date().toISOString();
};

/**
 * 輔助函數：將前端物件轉換為資料庫 snake_case 格式並正規化日期
 */
export const toDBRecord = (record: any) => {
  if (!record) return record;
  const dbRecord = { ...record };

  const normalizeDate = (dateStr: any) => {
    if (typeof dateStr !== 'string') return dateStr;
    if (dateStr.includes('/')) {
      const parts = dateStr.split(' ')[0].split('/');
      if (parts.length === 3) {
        const [d, m, y] = parts;
        const timePart = dateStr.split(' ')[1] || '';
        // 轉換為 YYYY-MM-DD
        const normalized = `${y}-${m.padStart(2, '0')}-${d.padStart(2, '0')}`;
        return timePart ? `${normalized} ${timePart}` : normalized;
      }
    }
    return dateStr;
  };

  // 常見的日期欄位
  const dateFields = ['createdAt', 'created_at', 'createdat', 'shippedAt', 'shipped_at', 'shippedat', 'distributed_at', 'expected_date', 'delivery_date', 'exam_date', 'date'];
  dateFields.forEach(field => {
    if (dbRecord[field] !== undefined && dbRecord[field] !== null) {
      dbRecord[field] = normalizeDate(dbRecord[field]);
    }
  });

  return dbRecord;
};

/**
 * 健壯日期時間解析：支援 ISO (2026-08-26T07:15:32.092Z), YYYY-MM-DD, DD/MM/YYYY, DD/MM/YYYY HH:mm:ss
 * 回傳精確 epoch timestamp (毫秒) 用於排序，確保最新提交的申請始終排在最前！
 */
export const parseDateTimeToTimestamp = (dateStr: string | null | undefined): number => {
  if (!dateStr) return 0;
  const str = String(dateStr).trim();
  if (!str) return 0;

  // 處理 DD/MM/YYYY 或 DD/MM/YYYY HH:mm(:ss)
  if (str.includes('/')) {
    const [dPart, tPart] = str.split(' ');
    const parts = dPart.split('/');
    if (parts.length === 3) {
      const [d, m, y] = parts;
      const isoFormatted = `${y}-${m.padStart(2, '0')}-${d.padStart(2, '0')}${tPart ? `T${tPart}` : 'T00:00:00'}`;
      const time = new Date(isoFormatted).getTime();
      if (!isNaN(time)) return time;
    }
  }

  // 處理 ISO 或標準解析
  const time = new Date(str).getTime();
  return isNaN(time) ? 0 : time;
};

/**
 * 高性能分頁抓取工具 (自動跨分頁，徹底解除 PostgREST 預設 1000 筆上限)
 * 保證完整獲取所有資料（包含申請單、庫存、調撥、打卡日誌等），絕不遺漏任何最新或歷史紀錄！
 */
export async function fetchAllSupabaseRows(
  tableName: string,
  selectOrModifier: string | ((query: any) => any) = '*',
  orderOptions?: { column: string; ascending?: boolean }
): Promise<{ data: any[]; error: any }> {
  return readCompleteTable(supabase, tableName, selectOrModifier, orderOptions);
}

/**
 * 輔助函數：將前端 ApplicationRequest 物件轉換為資料庫格式 (根據 SQL Schema)
 */
export const toDBApplication = (app: any) => {
  if (!app) return app;
  let dbApp = { ...app };
  
  // 根據提供之 SQL Schema: applications 表使用 camelCase 為主要欄位
  // createdAt, shippedAt, fromBranchId, toBranchId, referenceId 均為 camelCase
  if (app.fromBranchId !== undefined) { dbApp.fromBranchId = app.fromBranchId; }
  if (app.toBranchId !== undefined) { dbApp.toBranchId = app.toBranchId; }
  if (app.createdAt !== undefined) { dbApp.createdAt = app.createdAt; }
  if (app.shippedAt !== undefined) { dbApp.shippedAt = app.shippedAt; }
  if (app.referenceId !== undefined) { 
    dbApp.referenceId = app.referenceId; 
    dbApp.reference_id = app.referenceId; 
  }

  // 重新映射以確保符合 Schema
  const mapped: any = {
    ...dbApp,
    fromBranchId: app.fromBranchId ?? dbApp.fromBranchId,
    toBranchId: app.toBranchId ?? dbApp.toBranchId,
    createdAt: app.createdAt ?? dbApp.createdAt,
    shippedAt: app.shippedAt ?? dbApp.shippedAt,
    referenceId: app.referenceId ?? dbApp.referenceId,
    reference_id: app.referenceId ?? dbApp.reference_id
  };

  // 移除多餘的底線欄位 (如果存在於 dbApp 中)
  delete mapped.from_branch_id;
  delete mapped.to_branch_id;
  delete mapped.created_at;
  delete mapped.shipped_at;

  // 以下為 snake_case 欄位
  if (app.deliveryDate !== undefined) mapped.delivery_date = app.deliveryDate;
  if (app.deliveryTime !== undefined) mapped.delivery_time = app.deliveryTime;
  if (app.deliveryContact !== undefined) mapped.delivery_contact = app.deliveryContact;
  if (app.deliveryPhone !== undefined) mapped.delivery_phone = app.deliveryPhone;
  if (app.deliveryMethod !== undefined) mapped.delivery_method = app.deliveryMethod;
  if (app.recipientName !== undefined) mapped.recipient_name = app.recipientName;
  if (app.recipientPhone !== undefined) mapped.recipient_phone = app.recipientPhone;
  if (app.trackingNumber !== undefined) mapped.tracking_number = app.trackingNumber;
  else if (app.sfTrackingNo !== undefined) mapped.tracking_number = app.sfTrackingNo;

  // 強制移除前端専用欄位，防止 PostgREST 因找不到欄位而報錯 (例如 deliveryContact)
  delete mapped.deliveryDate;
  delete mapped.deliveryTime;
  delete mapped.deliveryContact;
  delete mapped.deliveryPhone;
  delete mapped.deliveryMethod;
  delete mapped.recipientName;
  delete mapped.recipientPhone;
  delete mapped.trackingNumber;
  delete mapped.sfTrackingNo;

  // 處理可能存在的 null 值 (回溯時使用)
  if (app.shippedAt === null) mapped.shippedAt = null;
  if (app.referenceId === null) {
    mapped.referenceId = null;
    mapped.reference_id = null;
  }
  
  // 使用通用正規化工具 (處理日期格式)
  return toDBRecord(mapped);
};

/**
 * 輔助函數：將 Supabase 競賽資料庫記錄轉換為標準前端 Competition 資料結構
 */
export const mapCompetition = (c: any): Competition => {
  const customData = c.custom_fields || {};
  const isOldArray = Array.isArray(customData);
  
  return {
    id: c.id,
    title: c.title,
    openDate: isOldArray ? c.deadline : (customData.open_date || c.deadline),
    deadline: c.deadline,
    fee: Number(c.fee),
    quota: Number(c.quota),
    customFields: isOldArray ? customData : (customData.fields || []),
    prefix: isOldArray ? undefined : customData.prefix,
    isShared: isOldArray ? undefined : customData.is_shared,
    sharedCompetitionIds: isOldArray ? [] : (customData.shared_competition_ids || customData.sharedCompetitionIds || []),
    numberingType: isOldArray ? 'sequential' : (customData.numbering_type || customData.numberingType || 'sequential'),
    isArchived: isOldArray ? false : (customData.is_archived || false),
    createdAt: c.created_at
  };
};
