
export enum UserRole {
  MASTER = 'master',
  ADMIN = 'admin',
  TUTOR = 'tutor'
}

export enum BranchType {
  WAREHOUSE = 'warehouse',
  MAIN = 'main',
  BRANCH = 'branch'
}

export interface Branch {
  id: string;
  name: string;
  type: BranchType;
}

export interface InventoryItem {
  id: string;
  name: string;
  sku: string;
  category: string;
  sortOrder?: number; // 用於自定義排序
}

export interface Stock {
  branchId: string;
  itemId: string;
  quantity: number;
  minThreshold?: number; // 分校自定義低庫存預警閾值
  isThresholdEnabled?: boolean; // 是否啟用預警功能
}

export interface StockMovement {
  id: string;
  date: string;
  branchId: string;
  itemId: string;
  type: 'Restock' | 'Transfer In' | 'Transfer Out' | 'Sale' | 'Distribution' | 'Stocktake' | 'Recovery';
  change: number;
  resultQty: number;
  operator: string;
  note?: string;
}

export interface StocktakeRecord {
  id: string;
  sessionId: string;
  branchId: string;
  itemId: string;
  date: string;
  recordedQty: number;
  actualQty: number;
  monthlyVariance: number;
  cumulativeVariance: number;
  recoveryAmount: number;
}

export interface ApplicationItem {
  itemId: string;
  requestedQty: number;
  confirmedQty: number;
  studentName?: string;
  enLastName?: string; // TQUK: 英文姓氏
  enFirstName?: string; // TQUK: 英文名字
  dob?: string; // TQUK: 出生日期
  courseName?: string; // TQUK: 課程名稱
  metaDate?: string; // Completion date for cert, Start date for account, Exam date for Exam
  isPhysical?: boolean; // 是否為實體版證書
  expectedDate?: string; // 預計派發日期
  isNonStock?: boolean; // 是否為非庫存監管項目（如傳單）
  customName?: string; // 非庫存項目的自定義名稱
  accountUser?: string; // 帳戶用戶名 (Coding Adventure 帳號)
  accountPass?: string; // 帳戶密碼
  expectedCompletionDate?: string; // 預計完成日期 (TQUK 專用)
  courseNumber?: string; // 課程編號 (TQUK 專用)
  examDate?: string; // 實際考試日期 (TQUK 專用)
}

export interface ApplicationRequest {
  id: string;
  fromBranchId: string;
  toBranchId: string;
  status: 'Pending' | 'Pending Payment' | 'Partially Confirmed' | 'Confirmed' | 'Shipped' | 'Completed';
  type: 'Material' | 'Certificate' | 'Account' | 'TQUK' | 'Exam';
  items: ApplicationItem[];
  createdAt: string;
  shippedAt?: string;
  referenceId?: string; // 總校輸入的關聯單號
}

export interface User {
  id: string;
  username: string;
  password?: string;
  role: UserRole;
  branchId: string;
}

export interface SaleRecord {
  id: string;
  orderId: string;
  branchId: string;
  itemId: string;
  qty: number;
  date: string;
}

export interface DistributionRecord {
  id: string;
  studentName: string;
  orderId: string;
  itemId: string;
  branchId: string;
  qty: number;
  status: 'Pending' | 'Distributed';
  createdAt: string;
  distributedAt?: string;
  operator?: string;
  application_id?: string; // 關聯的申請單 ID
  expectedDate?: string; // 預計派發日期
  accountUser?: string; // 實時派發時顯示的帳號
  accountPass?: string; // 實時派發時顯示的密碼
  remarks?: string; // 派發時填寫的備註
}
