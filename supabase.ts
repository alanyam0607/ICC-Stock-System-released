
import { createClient } from '@supabase/supabase-js';

const supabaseUrl = 'https://pocgwmobffznphahkdzi.supabase.co';
const supabaseKey = 'sb_publishable_e-SU_cuaA3lpBZdSKBOrjQ_zc-i1gWX';

export const supabase = createClient(supabaseUrl, supabaseKey);

/**
 * 輔助函數：執行資料庫操作時的錯誤處理
 * 現在會自動將錯誤訊息複製到剪貼簿
 */
export const handleSupabaseError = (error: any, notify: (msg: string, type: any) => void) => {
  if (error) {
    const errMsg = `資料庫錯誤: ${error.message || '未知錯誤'}${error.code ? ` (代碼: ${error.code})` : ''}`;
    console.error('Supabase Error:', error);
    
    // 自動複製到剪貼簿
    if (navigator.clipboard) {
      navigator.clipboard.writeText(errMsg).catch(e => console.error("無法複製到剪貼簿", e));
    }
    
    notify(`${errMsg} [訊息已複製到剪貼簿]`, 'error');
    return true;
  }
  return false;
};
