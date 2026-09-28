
import { Branch, BranchType, InventoryItem } from './types';

export const BRANCHES: Branch[] = [
  { id: 'kwai-chung', name: '葵涌中央倉庫', type: BranchType.WAREHOUSE },
  { id: 'main', name: '總校', type: BranchType.MAIN },
  { id: 'fortress-hill', name: '炮台山分校', type: BranchType.BRANCH },
  { id: 'tseung-kwan-o', name: '將軍澳分校', type: BranchType.BRANCH },
  { id: 'aberdeen', name: '香港仔分校', type: BranchType.BRANCH },
  { id: 'kowloon-bay', name: '九龍灣分校', type: BranchType.BRANCH },
  { id: 'causeway-bay', name: '銅鑼灣分校', type: BranchType.BRANCH },
  { id: 'shek-mun', name: '石門分校', type: BranchType.BRANCH },
  { id: 'creation-kids-land', name: 'Creation Kids Land', type: BranchType.BRANCH },
];

export const ITEMS: InventoryItem[] = [
  { id: 'txt-001', name: 'Scratch 初級教材', sku: 'TXT-SCR-01', category: 'Textbook' },
  { id: 'txt-002', name: 'Python 高級教材', sku: 'TXT-PY-02', category: 'Textbook' },
  { id: 'cert-001', name: '課程完成證書', sku: 'CERT-GEN', category: 'Certificate' },
  { id: 'cert-002', name: '進階編程證書', sku: 'CERT-ADV', category: 'Certificate' },
  { id: 'acc-001', name: 'Minecraft Education 帳號', sku: 'ACC-MCE-01', category: 'Account' },
  { id: 'acc-002', name: 'Roblox Studio 專業版帳號', sku: 'ACC-RBX-02', category: 'Account' },
  { id: 'kit-001', name: 'Robotics 實驗套裝', sku: 'KIT-ROB-01', category: 'Equipment' },
  { id: 'TQUK-REG', name: 'TQUK 課程登記', sku: 'TQUK-REG', category: 'TQUK' },
];

export const APP_LOGO = 'https://irp-cdn.multiscreensite.com/cdddcfe3/dms3rep/multi/logo.svg';

/**
 * 根據分校自動分配登入帳號強制尾綴：
 * 總校 (main) -> @YMT
 * 炮台山 (fortress-hill) -> @FH
 * （暫時這兩個校區會有強制尾綴，得出最後的登入帳號如 ChrisChan@YMT）
 */
export const getBranchUsernameSuffix = (branchId?: string | null, branchName?: string | null): string => {
  if (!branchId && !branchName) return '';
  const bId = (branchId || '').toLowerCase().trim();
  const bName = (branchName || '').toLowerCase().trim();

  // 總校 (油麻地 YMT)
  if (
    bId === 'main' || 
    bId === 'ymt' || 
    bName.includes('總校') || 
    bName.includes('油麻地') || 
    bName.includes('yaumatei') || 
    bName.includes('yau ma tei')
  ) {
    return '@YMT';
  }

  // 炮台山 (Fortress Hill FH)
  if (
    bId === 'fortress-hill' || 
    bId === 'fortress_hill' || 
    bId === 'fh' || 
    bName.includes('炮台山') || 
    bName.includes('fortress')
  ) {
    return '@FH';
  }

  return '';
};

/**
 * 組合並標準化最終登入帳號格式：
 * 如名字叫 Chris Chan，輸入 ChrisChan，在總校會自動得到 ChrisChan@YMT
 * 在炮台山會自動得到 ChrisChan@FH
 */
export const formatFullUsername = (rawUsername: string, suffix: string = ''): string => {
  let clean = rawUsername.trim().replace(/\s+/g, '');
  if (!clean) return '';
  if (!suffix) return clean;

  const targetSuffix = suffix.startsWith('@') ? suffix : `@${suffix}`;
  
  // 若使用者已手動輸入該尾綴（不區分大小寫）
  if (clean.toLowerCase().endsWith(targetSuffix.toLowerCase())) {
    const base = clean.slice(0, clean.length - targetSuffix.length);
    return `${base}${targetSuffix}`;
  }

  // 若使用者輸入了其他 @ 尾綴，先清除多餘的 @ 部分再接上分校強制尾綴
  if (clean.includes('@')) {
    clean = clean.split('@')[0];
  }

  return `${clean}${targetSuffix}`;
};

export const TQUK_COURSES = [
  "Certificate in Robotics Engineering (Intermediate)",
  "Certificate in Robotics Engineering (Advanced)",
  "Certificate in Robotics Engineering (Level 1)",
  "Certificate in Introductory of Artificial Intelligence for Young Learners (Advanced)"
];
