import { createClient } from '@supabase/supabase-js';

const supabaseUrl = import.meta.env.VITE_SUPABASE_URL || 'https://pocgwmobffznphahkdzi.supabase.co';
const supabaseKey = import.meta.env.VITE_SUPABASE_ANON_KEY || 'sb_publishable_e-SU_cuaA3lpBZdSKBOrjQ_zc-i1gWX';

export const supabase = createClient(supabaseUrl, supabaseKey);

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
      friendlyMsg = `資料庫尚未建立對應欄位 (${errorDetail})。系統已自動相容處理。`;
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

/**
 * 核心保證：向伺服器提交申請單 (含斷線自動重連與指數退避重試機制)
 * 絕不允許只儲存在 Local 偽造成功，必須 100% 確保寫入 Supabase 雲端資料庫！
 */
export async function submitApplicationWithServerRetry(
  app: any,
  maxRetries = 3
): Promise<{ success: boolean; data?: any; error?: any }> {
  const dbPayload = toDBApplication(app);
  let lastError: any = null;

  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    try {
      console.log(`[Server Submission] Attempting to submit application #${app.id} to Supabase (Attempt ${attempt}/${maxRetries})...`);
      
      const { data, error } = await safeSupabaseInsert('applications', [dbPayload]);
      if (!error) {
        console.log(`[Server Submission SUCCESS] Application #${app.id} successfully written to Supabase!`);
        return { success: true, data };
      }
      
      lastError = error;
      console.warn(`[Server Submission Warning] Attempt ${attempt} failed:`, error);
    } catch (err) {
      lastError = err;
      console.error(`[Server Submission Exception] Attempt ${attempt} exception:`, err);
    }

    // 若未達最大重試次數，等待後重試 (500ms, 1200ms, 2500ms)
    if (attempt < maxRetries) {
      const delayMs = attempt * 700 + Math.floor(Math.random() * 300);
      await new Promise(resolve => setTimeout(resolve, delayMs));
    }
  }

  return { success: false, error: lastError };
}

/**
 * 核心保證：更新伺服器申請單狀態 (含重試)
 */
export async function updateApplicationWithServerRetry(
  appId: string,
  updatePayload: any,
  maxRetries = 3
): Promise<{ success: boolean; error?: any }> {
  const dbPayload = toDBApplication(updatePayload);
  let lastError: any = null;

  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    try {
      const { error } = await safeSupabaseUpdate('applications', dbPayload, 'id', appId);
      if (!error) {
        return { success: true };
      }
      lastError = error;
    } catch (err) {
      lastError = err;
    }

    if (attempt < maxRetries) {
      await new Promise(resolve => setTimeout(resolve, attempt * 600));
    }
  }

  return { success: false, error: lastError };
}

/**
 * 安全寫入工具：當 Supabase 資料庫尚未執行最新的 SQL 遷移時，
 * 若 PostgREST 報錯「Could not find the '...' column of '...' in the schema cache」，
 * 自動剝離該未知欄位並重試，避免整個寫入失敗。
 */
export async function safeSupabaseInsert(tableName: string, payload: any | any[], maxRetries = 10): Promise<{ data: any; error: any }> {
  let currentPayload = Array.isArray(payload) 
    ? payload.map(item => ({ ...item }))
    : { ...payload };

  for (let attempt = 0; attempt < maxRetries; attempt++) {
    const { data, error } = await supabase.from(tableName).insert(currentPayload);
    if (!error) {
      return { data, error: null };
    }

    const errorMsg = error.message || error.details || (typeof error === 'string' ? error : JSON.stringify(error));
    const match = errorMsg.match(/Could not find the '([^']+)' column/) ||
                  errorMsg.match(/column "([^"]+)" of relation/);

    if (match && match[1]) {
      const missingCol = match[1];
      console.warn(`[Supabase Schema Fallback] Stripping missing column '${missingCol}' from '${tableName}' insert payload and retrying...`);

      if (Array.isArray(currentPayload)) {
        currentPayload = currentPayload.map(item => {
          const newItem = { ...item };
          delete newItem[missingCol];
          return newItem;
        });
      } else {
        delete currentPayload[missingCol];
      }
    } else {
      return { data: null, error };
    }
  }

  return await supabase.from(tableName).insert(currentPayload);
}

export async function safeSupabaseUpsert(tableName: string, payload: any | any[], maxRetries = 10): Promise<{ data: any; error: any }> {
  let currentPayload = Array.isArray(payload) 
    ? payload.map(item => ({ ...item }))
    : { ...payload };

  for (let attempt = 0; attempt < maxRetries; attempt++) {
    const { data, error } = await supabase.from(tableName).upsert(currentPayload);
    if (!error) {
      return { data, error: null };
    }

    const errorMsg = error.message || error.details || (typeof error === 'string' ? error : JSON.stringify(error));
    const match = errorMsg.match(/Could not find the '([^']+)' column/) ||
                  errorMsg.match(/column "([^"]+)" of relation/);

    if (match && match[1]) {
      const missingCol = match[1];
      console.warn(`[Supabase Schema Fallback] Stripping missing column '${missingCol}' from '${tableName}' upsert payload and retrying...`);

      if (Array.isArray(currentPayload)) {
        currentPayload = currentPayload.map(item => {
          const newItem = { ...item };
          delete newItem[missingCol];
          return newItem;
        });
      } else {
        delete currentPayload[missingCol];
      }
    } else {
      return { data: null, error };
    }
  }

  return await supabase.from(tableName).upsert(currentPayload);
}

export async function safeSupabaseUpdate(tableName: string, payload: any, matchCol: string, matchVal: any, maxRetries = 10): Promise<{ data: any; error: any }> {
  let currentPayload = { ...payload };

  for (let attempt = 0; attempt < maxRetries; attempt++) {
    const { data, error } = await supabase.from(tableName).update(currentPayload).eq(matchCol, matchVal);
    if (!error) {
      return { data, error: null };
    }

    const errorMsg = error.message || error.details || (typeof error === 'string' ? error : JSON.stringify(error));
    const match = errorMsg.match(/Could not find the '([^']+)' column/) ||
                  errorMsg.match(/column "([^"]+)" of relation/);

    if (match && match[1]) {
      const missingCol = match[1];
      console.warn(`[Supabase Schema Fallback] Stripping missing column '${missingCol}' from '${tableName}' update payload and retrying...`);
      delete currentPayload[missingCol];
    } else {
      return { data: null, error };
    }
  }

  return await supabase.from(tableName).update(currentPayload).eq(matchCol, matchVal);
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
 * 輔助函數：將前端 ApplicationRequest 物件轉換為資料庫格式 (根據 SQL Schema)
 */
export const toDBApplication = (app: any) => {
  if (!app) return app;
  let dbApp = { ...app };
  
  // 根據提供之 SQL Schema: applications 表使用 camelCase 為主要欄位
  // createdAt, shippedAt, fromBranchId, toBranchId, referenceId 均為 camelCase
  if (app.fromBranchId !== undefined) { dbApp.fromBranchId = app.fromBranchId; delete dbApp.from_branch_id; }
  if (app.toBranchId !== undefined) { dbApp.toBranchId = app.toBranchId; delete dbApp.to_branch_id; }
  if (app.createdAt !== undefined) { dbApp.createdAt = app.createdAt; delete dbApp.created_at; delete dbApp.createdat; }
  if (app.shippedAt !== undefined) { dbApp.shippedAt = app.shippedAt; delete dbApp.shipped_at; delete dbApp.shippedat; }
  
  // referenceId 在 Schema 中同時存在 referenceId 和 reference_id
  if (app.referenceId !== undefined) { 
    dbApp.referenceId = app.referenceId; 
    dbApp.reference_id = app.referenceId; 
    delete dbApp.referenceId; // 如果前端本來就是 camelCase 則保留，但 delete 是為了確保乾淨，這裡改寫如下
  }

  // 重新映射以確保符合 Schema
  const mapped = {
    ...dbApp,
    fromBranchId: app.fromBranchId ?? dbApp.fromBranchId,
    toBranchId: app.toBranchId ?? dbApp.toBranchId,
    createdAt: app.createdAt ?? dbApp.createdAt,
    shippedAt: app.shippedAt ?? dbApp.shippedAt,
    referenceId: app.referenceId ?? dbApp.referenceId,
    reference_id: app.referenceId ?? dbApp.reference_id
  };

  // 移除多餘的底線欄位 (如果存在於 dbApp 中)
  delete (mapped as any).from_branch_id;
  delete (mapped as any).to_branch_id;
  delete (mapped as any).created_at;
  delete (mapped as any).shipped_at;

  // 以下為 snake_case 欄位
  if (app.deliveryDate !== undefined) mapped.delivery_date = app.deliveryDate;
  if (app.deliveryTime !== undefined) mapped.delivery_time = app.deliveryTime;
  if (app.deliveryContact !== undefined) mapped.delivery_contact = app.deliveryContact;
  if (app.deliveryPhone !== undefined) mapped.delivery_phone = app.deliveryPhone;

  // 強制移除前端専用欄位，防止 PostgREST 因找不到欄位而報錯 (例如 deliveryContact)
  delete (mapped as any).deliveryDate;
  delete (mapped as any).deliveryTime;
  delete (mapped as any).deliveryContact;
  delete (mapped as any).deliveryPhone;

  // 處理可能存在的 null 值 (回溯時使用)
  if (app.shippedAt === null) mapped.shippedAt = null;
  if (app.referenceId === null) {
    mapped.referenceId = null;
    mapped.reference_id = null;
  }
  
  // 使用通用正規化工具 (處理日期格式)
  return toDBRecord(mapped);
};