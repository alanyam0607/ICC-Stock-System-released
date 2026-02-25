import { createClient } from '@supabase/supabase-js';

const supabaseUrl = import.meta.env.VITE_SUPABASE_URL;
const supabaseKey = import.meta.env.VITE_SUPABASE_ANON_KEY;

if (!supabaseUrl || !supabaseKey) {
  console.warn('Supabase URL or Key is missing. Please check your environment variables.');
}

export const supabase = createClient(supabaseUrl || '', supabaseKey || '');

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