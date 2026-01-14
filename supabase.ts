
import { createClient } from '@supabase/supabase-js';

const supabaseUrl = 'https://pocgwmobffznphahkdzi.supabase.co';
const supabaseKey = 'sb_publishable_e-SU_cuaA3lpBZdSKBOrjQ_zc-i1gWX';

export const supabase = createClient(supabaseUrl, supabaseKey);

/**
 * 輔助函數：執行資料庫操作時的錯誤處理
 * 解決 [object Object] 顯示問題，並自動複製錯誤到剪貼簿
 */
export const handleSupabaseError = (error: any, notify: (msg: string, type: any) => void) => {
  if (error) {
    console.error('Supabase Error Detailed:', error);
    
    // 提取錯誤訊息，防止顯示 [object Object]
    let errorDetail = '';
    if (typeof error === 'string') {
      errorDetail = error;
    } else if (error.message) {
      errorDetail = error.message;
    } else {
      try {
        errorDetail = JSON.stringify(error);
      } catch (e) {
        errorDetail = '未知結構錯誤';
      }
    }

    const errMsg = `資料庫錯誤: ${errorDetail}${error.code ? ` (代碼: ${error.code})` : ''}`;
    
    // 自動複製到剪貼簿方便調試
    if (navigator.clipboard) {
      navigator.clipboard.writeText(errMsg).catch(e => console.error("無法複製到剪貼簿", e));
    }
    
    notify(`${errMsg} [錯誤碼已複製]`, 'error');
    return true;
  }
  return false;
};
