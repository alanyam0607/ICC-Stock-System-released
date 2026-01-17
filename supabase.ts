
import { createClient } from '@supabase/supabase-js';

const supabaseUrl = 'https://pocgwmobffznphahkdzi.supabase.co';
const supabaseKey = 'sb_publishable_e-SU_cuaA3lpBZdSKBOrjQ_zc-i1gWX';

export const supabase = createClient(supabaseUrl, supabaseKey);

/**
 * 輔助函數：執行資料庫操作時的錯誤處理
 * 確保分校 Admin 看到的是明確的操作提示，而非技術性的 [object Object]
 */
export const handleSupabaseError = (error: any, notify: (msg: string, type: any) => void) => {
  if (error) {
    console.error('Supabase Error Detailed:', error);
    
    let errorDetail = '';
    
    // 優先提取最直覺的錯誤訊息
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
        // 如果是複雜物件且無法直接解析，嘗試 JSON 化
        const stringified = JSON.stringify(error);
        errorDetail = stringified === '{}' ? '發生未知的操作異常' : stringified;
      } catch (e) {
        errorDetail = '通訊或伺服器處理異常';
      }
    }

    // 最終防線：防止 [object Object]
    if (errorDetail === '[object Object]' || !errorDetail) {
      errorDetail = error.code ? `系統處理失敗 (錯誤代碼: ${error.code})` : '連線逾時或權限不足';
    }

    // 過濾掉對管理員無意義的底層資訊，轉換為較溫和的提示
    const friendlyMsg = errorDetail.includes('violates foreign key constraint') 
      ? '此項目目前受保護，無法執行該操作 (請檢查關聯數據)' 
      : errorDetail;

    const errMsg = `系統提示: ${friendlyMsg}`;
    
    // 自動備份錯誤資訊至剪貼簿，方便管理員報修
    if (navigator.clipboard && typeof errMsg === 'string') {
      navigator.clipboard.writeText(errMsg).catch(() => {});
    }
    
    notify(errMsg, 'error');
    return true;
  }
  return false;
};
