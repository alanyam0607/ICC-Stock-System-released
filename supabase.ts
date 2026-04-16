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

    // 針對外鍵約束錯誤進行友善化，但保留代碼
    const friendlyMsg = errorDetail.includes('violates foreign key constraint') 
      ? `此項目目前受保護 (FK Error)，無法執行操作。請確保相關項目 ID 存在於總庫中。` 
      : errorDetail;

    const errMsg = `系統提示: ${friendlyMsg}`;
    
    // 此處僅負責通知，App.tsx 的 addNotification 會負責複製到剪貼簿
    notify(errMsg, 'error');
    return true;
  }
  return false;
};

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
  const dateFields = ['created_at', 'createdat', 'shipped_at', 'shippedat', 'distributed_at', 'expected_date', 'delivery_date', 'exam_date', 'date'];
  dateFields.forEach(field => {
    if (dbRecord[field] !== undefined && dbRecord[field] !== null) {
      dbRecord[field] = normalizeDate(dbRecord[field]);
    }
  });

  return dbRecord;
};

/**
 * 輔助函數：將前端 ApplicationRequest 物件轉換為資料庫 snake_case 格式
 */
export const toDBApplication = (app: any) => {
  if (!app) return app;
  let dbApp = { ...app };
  
  // 映射 camelCase 到 snake_case (注意：部分欄位在資料庫中可能沒有底線)
  if (app.fromBranchId !== undefined) { dbApp.from_branch_id = app.fromBranchId; delete dbApp.fromBranchId; }
  if (app.toBranchId !== undefined) { dbApp.to_branch_id = app.toBranchId; delete dbApp.toBranchId; }
  if (app.createdAt !== undefined) { dbApp.createdat = app.createdAt; delete dbApp.createdAt; }
  if (app.shippedAt !== undefined) { dbApp.shippedat = app.shippedAt; delete dbApp.shippedAt; }
  if (app.referenceId !== undefined) { dbApp.reference_id = app.referenceId; delete dbApp.referenceId; }
  if (app.deliveryDate !== undefined) { dbApp.delivery_date = app.deliveryDate; delete dbApp.deliveryDate; }
  if (app.deliveryTime !== undefined) { dbApp.delivery_time = app.deliveryTime; delete dbApp.deliveryTime; }
  if (app.deliveryContact !== undefined) { dbApp.delivery_contact = app.deliveryContact; delete dbApp.deliveryContact; }
  if (app.deliveryPhone !== undefined) { dbApp.delivery_phone = app.deliveryPhone; delete dbApp.deliveryPhone; }
  
  // 使用通用正規化工具
  dbApp = toDBRecord(dbApp);

  // 處理可能存在的 null 值 (回溯時使用)
  if (app.shippedAt === null) dbApp.shippedat = null;
  if (app.referenceId === null) dbApp.reference_id = null;

  return dbApp;
};