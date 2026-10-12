import bcrypt from 'bcryptjs';

/**
 * 判斷字串是否符合標準 Bcrypt Hash 格式
 * bcrypt hash 格式為 $2a$, $2b$, 或 $2y$，長度固定為 60 字元
 */
export const isBcryptHash = (str?: string | null): boolean => {
  if (!str || typeof str !== 'string') return false;
  const trimmed = str.trim();
  return /^\$2[aby]\$\d{2}\$[./A-Za-z0-9]{53}$/.test(trimmed);
};

/**
 * 將明文密碼透過 Bcrypt (10 rounds salt) 轉換為 Hash
 */
export const hashPassword = (password: string): string => {
  const clean = password.trim();
  const salt = bcrypt.genSaltSync(10);
  return bcrypt.hashSync(clean, salt);
};

/**
 * 雙軌無感密碼驗證
 * 1. 若資料庫中的密碼為 Bcrypt Hash，使用 bcrypt.compareSync 驗證
 * 2. 若為舊版明文密碼，支援去除首尾空白及原始比對
 */
export const verifyPassword = (inputPassword: string, storedPassword?: string | null): boolean => {
  if (!storedPassword || !inputPassword) return false;
  const raw = inputPassword;
  const rawTrimmed = inputPassword.trim();
  const stored = String(storedPassword);
  const storedTrimmed = stored.trim();

  // 若資料庫內已是 Bcrypt Hash
  if (isBcryptHash(storedTrimmed)) {
    try {
      return (
        bcrypt.compareSync(raw, storedTrimmed) ||
        bcrypt.compareSync(rawTrimmed, storedTrimmed)
      );
    } catch (e) {
      console.warn('[AuthSecurity] bcrypt compare failed:', e);
      return false;
    }
  }

  // 舊版明文相容比對
  return (
    stored === raw ||
    stored === rawTrimmed ||
    storedTrimmed === rawTrimmed
  );
};

/**
 * 檢查目前密碼是否為新員工預設密碼 'icancode'
 * 支援比對明文 'icancode' 與已加密的 hash
 */
export const isDefaultPassword = (storedPassword?: string | null): boolean => {
  if (!storedPassword) return false;
  return verifyPassword('icancode', storedPassword);
};
