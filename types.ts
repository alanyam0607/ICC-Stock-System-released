
export enum UserRole {
  MASTER = 'master',
  ADMIN = 'admin',
  TUTOR = 'tutor',
  TERMINAL = 'terminal',
  TRAINEE = 'trainee',
  RESIGNED = 'resigned'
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
  display_order?: number;
}

export interface InventoryItem {
  id: string;
  name: string;
  sku?: string;
  category: string;
  sortOrder?: number;
  series?: string;
  pictureUrl?: string;
  unitPrice?: number;
  linkedTqukCourse?: string;
  code?: string;
  unit?: string;
  minThreshold?: number;
  isThresholdEnabled?: boolean;
  isNonStock?: boolean;
  price?: number;
  imageUrl?: string;
  isInternalUse?: boolean;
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
  parentPhone?: string;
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
  examTime?: string;
}

export interface ApplicationRequest {
  id: string;
  fromBranchId: string;
  toBranchId: string;
  status: 'Pending' | 'Pending Payment' | 'Partially Confirmed' | 'Confirmed' | 'Shipped' | 'Completed';
  type: 'Material' | 'Account' | 'TQUK' | 'Exam' | 'Part' | 'Certificate';
  items: ApplicationItem[];
  createdAt: string;
  shippedAt?: string;
  referenceId?: string;
  deliveryDate?: string;
  deliveryTime?: string;
  deliveryContact?: string;
  deliveryPhone?: string;
  deliveryMethod?: 'GOGOVAN' | '順豐到付' | string;
  recipientName?: string;
  recipientPhone?: string;
  trackingNumber?: string;
  sfTrackingNo?: string;
}

export interface User {
  id: string;
  username: string;
  password?: string;
  requiresPasswordChange?: boolean;
  role: UserRole;
  branchId: string;
  tutorId?: string;
  fullName?: string;
  scrcUrl?: string;
  scrc_url?: string;
  email?: string;
  teachingRate?: number;
  adminRate?: number;
  teaching_rate?: number;
  admin_rate?: number;
}

export interface TutorInvite {
  id: string;
  branchId: string;
  role: UserRole;
  token: string;
  createdBy?: string;
  expiresAt: string | null;
  status: 'active' | 'used' | 'revoked';
  note?: string;
  usedBy?: string;
  usedAt?: string;
  createdAt: string;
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

// --- 比賽報名系統資料結構 ---

export type CompetitionFieldType = 'text' | 'select' | 'date' | 'tickbox';

export interface CompetitionField {
  id: string;
  label: string;
  type: CompetitionFieldType;
  options?: string[]; // 最終儲存的陣列
  optionsText?: string; // 編輯時用的字串，解決逗號輸入問題
  required: boolean;
  extraFee?: number;
}

export interface Competition {
  id: string;
  title: string;
  openDate: string;
  deadline: string;
  fee: number;
  quota: number;
  customFields: CompetitionField[];
  createdAt: string;
  prefix?: string;
  isShared?: boolean;
  sharedCompetitionIds?: string[];
  numberingType?: 'sequential' | 'random';
  isArchived?: boolean;
}

export interface CompetitionRegistration {
  id: string;
  competitionId: string;
  branchId: string;
  studentName: string;
  fieldData: Record<string, string>;
  status: 'Pending' | 'Pending Payment' | 'Registered';
  referenceId?: string;
  competitionNumber?: string;
  createdAt: string;
}

// --- 教學資源庫資料結構 ---
export interface TeachingResource {
  id: string;
  name: string;
  type: 'folder' | 'file';
  parentId: string | null; // null for root library
  url?: string;            // Google Drive Link (for files only)
  fileType?: 'pdf' | 'doc' | 'zip' | 'video' | 'slide' | 'other'; // file type hint
  notes?: string;          // optional description/notes
  createdAt: string;
  createdBy: string;
  allowedBranches?: string[]; // list of branch IDs allowed to read (empty or undefined means unrestricted)
  allowedRoles?: string[];    // list of roles allowed to read (empty or undefined means unrestricted)
  sortOrder?: number;         // custom sorting priority order
}

// --- 導師培訓系統資料結構 ---
export interface TutorTrainingModule {
  id: string;
  title: string;
  videoUrl?: string;
  description?: string;
  createdAt: string;
  createdBy: string;
  allowedRoles?: string[];
  allowedBranches?: string[];
}

export interface TrainingQuestion {
  id: string;
  moduleId: string;
  type: 'mc' | 'fill' | 'matching' | 'short';
  questionText: string;
  imageUrl?: string;
  options?: string; // stringified JSON array format of choices or left items
  correctAnswer?: string; // JSON answer string
  sortOrder?: number;
  requiresManualGrading?: boolean;
}

export interface TrainingSubmission {
  id: string;
  userId: string;
  moduleId: string;
  status: 'completed' | 'graded' | 'pending_review';
  answers: string; // stringified JSON questionId -> answer mapping
  score?: number;
  submittedAt: string;
  notes?: string;
}

// --- 導師報更與排班資料結構 ---
export interface TutorShift {
  id: string;
  tutorId: string;
  tutorName: string;
  branchId: string;
  shiftDate: string;             // YYYY-MM-DD
  availableStartTime: string;   // e.g. "09:00"
  availableEndTime: string;     // e.g. "18:00"
  approvedStartTime?: string;  // e.g. "10:00"
  approvedEndTime?: string;    // e.g. "17:00"
  requestedWorkTypes?: ('teaching' | 'misc')[]; // 導師意向：上課 / 雜務 (可多選)
  approvedWorkType?: 'teaching' | 'misc' | 'both'; // Master 批準決定的類型：上課 / 雜務 / 兩者皆是
  status: 'pending' | 'approved' | 'declined' | 'cancelled';
  tutorNote?: string;
  adminNote?: string;
  createdAt: string;
  updatedAt: string;
  updatedBy?: string;
  reviewedBy?: string;
  reviewedAt?: string;
}

// --- 電子與實體單據費用報銷系統 資料結構 ---
export type ExpenseClaimStatus = 'pending' | 'approved' | 'claimed' | 'rejected';
export type ExpenseClaimPaymentMethod = 'payme_qr' | 'fps_phone' | 'bank_transfer';
export type ExpenseClaimReceiptType = 'electronic' | 'physical';

export interface ExpenseClaim {
  id: string;
  claimNumber?: string; // 簡短且不重複之報銷編號 (例如 CLM-2608-X8K9)
  applicantId: string;
  applicantName: string;
  applicantRole: UserRole;
  branchId: string;
  title: string;
  category: string;
  amount: number;
  receiptUrl: string; // 單據圖片 (電子單據截圖 或 實體單拍攝相片)
  isPhysical?: boolean; // 是否為實體單
  receiptType?: ExpenseClaimReceiptType; // 'electronic' | 'physical'
  physicalReceiptReceived?: boolean; // Admin 是否已確認收到實體單據正本
  physicalReceiptReceivedAt?: string;
  physicalReceiptReceivedBy?: string;
  paymentMethod: ExpenseClaimPaymentMethod;
  paymeQrUrl?: string; // PayMe QR 圖片 (選填)
  paymentAccountInfo?: string; // 電話號碼 / 轉數快 FPS ID / 銀行號碼
  notes?: string;
  status: ExpenseClaimStatus;
  rejectReason?: string;
  masterPaymentProofUrl?: string; // Master 上傳之轉數成功圖片
  masterPaidAt?: string;
  reviewedBy?: string;
  reviewedAt?: string;
  createdAt: string;
  updatedAt: string;
}
