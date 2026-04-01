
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

export const TQUK_COURSES = [
  "Certificate in Robotics Engineering (Intermediate)",
  "Certificate in Robotics Engineering (Advanced)",
  "Certificate in Robotics Engineering (Level 1)",
  "Certificate in Introductory of Artificial Intelligence for Young Learners (Advanced)"
];
