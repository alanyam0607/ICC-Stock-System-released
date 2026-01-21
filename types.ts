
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
  sortOrder?: number;
  series?: string; // 零件系列
  pictureUrl?: string; // 零件圖片 URL
  unitPrice?: number; // 零件單價
}

export interface Stock {
  branchId: string;
  itemId: string;
  quantity: number;
  minThreshold?: number;
  isThresholdEnabled?: boolean;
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

export interface ApplicationItem {
  itemId: string;
  requestedQty: number;
  confirmedQty: number;
  studentName?: string;
  enLastName?: string;
  enFirstName?: string;
  dob?: string;
  courseName?: string;
  metaDate?: string;
  isPhysical?: boolean;
  expectedDate?: string;
  isNonStock?: boolean;
  customName?: string;
  accountUser?: string;
  accountPass?: string;
  expectedCompletionDate?: string;
  courseNumber?: string;
  examDate?: string;
}

export interface ApplicationRequest {
  id: string;
  fromBranchId: string;
  toBranchId: string;
  status: 'Pending' | 'Pending Payment' | 'Partially Confirmed' | 'Confirmed' | 'Shipped' | 'Completed';
  type: 'Material' | 'Certificate' | 'Account' | 'TQUK' | 'Exam' | 'Part';
  items: ApplicationItem[];
  createdAt: string;
  shippedAt?: string;
  referenceId?: string;
}

export interface User {
  id: string;
  username: string;
  password?: string;
  role: UserRole;
  branchId: string;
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
  application_id?: string;
  expectedDate?: string;
  accountUser?: string;
  accountPass?: string;
  remarks?: string;
}

// Fix: Add missing StocktakeRecord interface to resolve import errors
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
