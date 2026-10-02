import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { 
  Receipt, 
  Plus, 
  Search, 
  Filter, 
  Upload, 
  CheckCircle2, 
  XCircle, 
  Clock, 
  DollarSign, 
  CreditCard, 
  QrCode, 
  Phone, 
  Building2, 
  User, 
  Eye, 
  X, 
  Copy, 
  ExternalLink, 
  AlertCircle, 
  FileText, 
  Send,
  Trash2,
  RefreshCw,
  Check,
  Image as ImageIcon,
  Download,
  FileDown,
  Printer,
  FileSpreadsheet,
  Award,
  Sparkles,
  Camera,
  CheckSquare,
  Square,
  FileCheck,
  Pencil,
  Calendar,
  Wallet,
  Users,
  ChevronDown,
  ChevronUp,
  TrendingUp,
  LayoutList,
  Grid,
  Layers,
  ArrowUpDown,
  CheckCheck,
  Inbox,
  ShieldCheck,
  SlidersHorizontal
} from 'lucide-react';
import { QRCodeSVG } from 'qrcode.react';
import * as XLSX from 'xlsx';
import jsPDF from 'jspdf';
import html2canvas from 'html2canvas';
import { User as UserType, UserRole, Branch, ExpenseClaim, ExpenseClaimStatus, ExpenseClaimPaymentMethod, ExpenseClaimReceiptType } from '../types';
import { supabase, handleSupabaseError, getNowTimestamp, fetchAllSupabaseRows, safeSupabaseInsert, safeSupabaseUpdate } from '../supabase';
import { MasterClaimsTable } from '../components/MasterClaimsTable';

interface ExpenseClaimsProps {
  currentUser: UserType;
  users?: UserType[];
  branches: Branch[];
  addNotification: (message: string, type: 'success' | 'error' | 'info' | 'warning') => void;
  showModal: (config: any) => void;
}

const CATEGORY_OPTIONS = [
  '教材雜費',
  '分校用品',
  '交通費',
  '活動/應酬費',
  '維修與保養',
  '其他'
];

// 正規化日期字串為 YYYY-MM
export const getNormalizedMonth = (dateStr?: string | null): string => {
  if (!dateStr) return '';
  const str = String(dateStr).trim();
  if (str.includes('/')) {
    const parts = str.split(' ')[0].split('/');
    if (parts.length === 3) {
      const [d, m, y] = parts;
      return `${y}-${m.padStart(2, '0')}`;
    }
  }
  const match = str.match(/^(\d{4})[-/](\d{1,2})/);
  if (match) {
    return `${match[1]}-${match[2].padStart(2, '0')}`;
  }
  return str.slice(0, 7);
};

// 產生簡短且不重複之 Claim 編號 (例如：CLM-2608-X8K9)
export const generateClaimNumber = (): string => {
  const date = new Date();
  const yy = String(date.getFullYear()).slice(-2);
  const mm = String(date.getMonth() + 1).padStart(2, '0');
  const chars = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
  let rand = '';
  for (let i = 0; i < 4; i++) {
    rand += chars.charAt(Math.floor(Math.random() * chars.length));
  }
  return `CLM-${yy}${mm}-${rand}`;
};

// 格式化貨幣至小數點後兩位
export const formatMoney = (val: number | string | undefined | null): string => {
  const num = Number(val) || 0;
  return (Math.round((num + Number.EPSILON) * 100) / 100).toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
  });
};

export const ExpenseClaims: React.FC<ExpenseClaimsProps> = ({
  currentUser,
  users = [],
  branches,
  addNotification,
  showModal
}) => {
  const isMaster = currentUser.role === UserRole.MASTER;
  const isHQAdmin = currentUser.role === UserRole.ADMIN && (!currentUser.branchId || currentUser.branchId === 'main');
  const isBranchAdmin = currentUser.role === UserRole.ADMIN && currentUser.branchId !== 'main';
  const isPrivilegedUser = isMaster || currentUser.role === UserRole.ADMIN;
  const isTutorRole = currentUser.role === UserRole.TUTOR || currentUser.role === UserRole.TRAINEE;

  // Master Navigation Tab: 'masterAll' (全部 Claim 錢申請 Master 總表) | 'pendingReview' (待審核) | 'myClaims' (我的報銷) | 'monthlySettlement' (月結薪資匯總)
  const [activeTab, setActiveTab] = useState<'masterAll' | 'pendingReview' | 'myClaims' | 'monthlySettlement'>(
    (isMaster || isHQAdmin) ? 'masterAll' : 'myClaims'
  );

  // Master View Mode: 'table' (總表表格檢視) | 'cards' (卡片磁貼檢視)
  const [masterViewMode, setMasterViewMode] = useState<'table' | 'cards'>('table');

  // Master Batch Selection & Sorting States
  const [selectedClaimIds, setSelectedClaimIds] = useState<Set<string>>(new Set());
  const [selectedApplicant, setSelectedApplicant] = useState<string>('all');
  const [sortField, setSortField] = useState<'createdAt' | 'amount' | 'applicantName' | 'status'>('createdAt');
  const [sortOrder, setSortOrder] = useState<'asc' | 'desc'>('desc');

  const [claims, setClaims] = useState<ExpenseClaim[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [isSyncing, setIsSyncing] = useState<boolean>(false);
  const [isExportingPDF, setIsExportingPDF] = useState<boolean>(false);
  const [isExportingAllPDFs, setIsExportingAllPDFs] = useState<boolean>(false);
  const [bulkExportProgress, setBulkExportProgress] = useState<{ current: number; total: number } | null>(null);
  const [pdfExportClaim, setPdfExportClaim] = useState<ExpenseClaim | null>(null);

  // Hidden print container refs for high-definition accounting PDF generation
  const singleVoucherPdfRef = useRef<HTMLDivElement>(null);
  const batchVoucherPdfRef = useRef<HTMLDivElement>(null);

  // Filter States - 預設顯示全部月份，避免因當前月份尚無紀錄而顯示空白
  const currentMonthStr = useMemo(() => {
    const now = new Date();
    const y = now.getFullYear();
    const m = String(now.getMonth() + 1).padStart(2, '0');
    return `${y}-${m}`;
  }, []);
  const [selectedMonth, setSelectedMonth] = useState<string>('all');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [selectedStatus, setSelectedStatus] = useState<string>('all');
  const [selectedCategory, setSelectedCategory] = useState<string>('all');
  const [selectedBranchId, setSelectedBranchId] = useState<string>('all');
  const [selectedReceiptType, setSelectedReceiptType] = useState<string>('all'); // 'all' | 'physical' | 'electronic'
  const [showTutorMonthlyBreakdown, setShowTutorMonthlyBreakdown] = useState<boolean>(false);

  // Submit / Edit Claim Modal State
  const [isSubmitModalOpen, setIsSubmitModalOpen] = useState<boolean>(false);
  const [editingClaim, setEditingClaim] = useState<ExpenseClaim | null>(null);
  const [submitting, setSubmitting] = useState<boolean>(false);

  // New Claim Form Fields
  const [formTitle, setFormTitle] = useState<string>('');
  const [formCategory, setFormCategory] = useState<string>('教材雜費');
  const [formBranchId, setFormBranchId] = useState<string>('main');
  const [formAmount, setFormAmount] = useState<string>('');
  const [formNotes, setFormNotes] = useState<string>('');
  const [formIsPhysical, setFormIsPhysical] = useState<boolean>(false); // 是否為實體單
  
  // Image Uploads for New Claim (相片/截圖)
  const [receiptUrl, setReceiptUrl] = useState<string>('');
  const [isUploadingReceipt, setIsUploadingReceipt] = useState<boolean>(false);

  const [paymentMethod, setPaymentMethod] = useState<string>('fps_phone');
  const [paymentAccountInfo, setPaymentAccountInfo] = useState<string>('');

  // Selected Detail Modal State
  const [selectedClaim, setSelectedClaim] = useState<ExpenseClaim | null>(null);

  // Submission Success Modal State (顯示 Claim 編號與列印 PDF 提醒)
  const [submittedSuccessClaim, setSubmittedSuccessClaim] = useState<ExpenseClaim | null>(null);

  // Full Screen Image Zoom Modal
  const [zoomImageUrl, setZoomImageUrl] = useState<string | null>(null);

  // Helper: Compression and Upload Handler (ImgBB with Canvas DataURL fallback)
  const processAndUploadImage = async (file: File): Promise<string> => {
    if (!file) throw new Error('請選擇有效的圖片檔案');
    
    // 1. Canvas Client Compression
    const compressedDataUrl = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = (e) => {
        const img = new Image();
        img.onload = () => {
          let width = img.width;
          let height = img.height;
          const maxDim = 1200;
          if (width > maxDim || height > maxDim) {
            if (width > height) {
              height = Math.round((height * maxDim) / width);
              width = maxDim;
            } else {
              width = Math.round((width * maxDim) / height);
              height = maxDim;
            }
          }
          const canvas = document.createElement('canvas');
          canvas.width = width;
          canvas.height = height;
          const ctx = canvas.getContext('2d');
          if (!ctx) {
            resolve(e.target?.result as string);
            return;
          }
          ctx.drawImage(img, 0, 0, width, height);
          resolve(canvas.toDataURL('image/jpeg', 0.8));
        };
        img.onerror = () => reject(new Error('無法讀取圖片內容'));
        img.src = e.target?.result as string;
      };
      reader.onerror = () => reject(new Error('檔案讀取失敗'));
      reader.readAsDataURL(file);
    });

    // 2. Try ImgBB if key exists
    const apiKey = import.meta.env.VITE_IMGBB_API_KEY;
    if (apiKey) {
      try {
        const arr = compressedDataUrl.split(',');
        const mimeMatch = arr[0].match(/:(.*?);/);
        const mime = mimeMatch ? mimeMatch[1] : 'image/jpeg';
        const bstr = atob(arr[1]);
        let n = bstr.length;
        const u8arr = new Uint8Array(n);
        while (n--) {
          u8arr[n] = bstr.charCodeAt(n);
        }
        const blob = new Blob([u8arr], { type: mime });

        const formData = new FormData();
        formData.append('image', blob, file.name || 'claim_receipt.jpg');

        const res = await fetch(`https://api.imgbb.com/1/upload?key=${apiKey}`, {
          method: 'POST',
          body: formData
        });

        if (res.ok) {
          const resJson = await res.json();
          if (resJson && resJson.success && resJson.data?.url) {
            return resJson.data.url;
          }
        }
      } catch (err) {
        console.warn('ImgBB upload failed, falling back to compressed base64 data:', err);
      }
    }

    // Fallback to compressed base64 data URL
    return compressedDataUrl;
  };

  // Local storage backup functions
  const loadLocalClaims = (): ExpenseClaim[] => {
    try {
      const stored = localStorage.getItem('icc_expense_claims_v1');
      if (stored) {
        return JSON.parse(stored);
      }
    } catch (e) {
      console.error('Failed to parse local expense claims:', e);
    }
    return [];
  };

  const saveLocalClaims = (claimsList: ExpenseClaim[]) => {
    try {
      localStorage.setItem('icc_expense_claims_v1', JSON.stringify(claimsList));
    } catch (e) {
      console.error('Failed to save local expense claims:', e);
    }
  };

  // Fetch claims from Supabase
  const loadData = useCallback(async (isManual = false, showLoading = true) => {
    if (isManual) setIsSyncing(true);
    else if (showLoading) setLoading(true);

    try {
      const { data, error } = await fetchAllSupabaseRows('expense_claims', q => q.order('created_at', { ascending: false }));

      const localClaims = loadLocalClaims();
      const localMap = new Map<string, ExpenseClaim>(localClaims.map(c => [c.id, c]));

      if (error) {
        console.warn('Supabase expense_claims query failed or table missing, falling back to local storage:', error.message);
        setClaims(localClaims);
      } else if (data && data.length > 0) {
        const mapped: ExpenseClaim[] = data.map((item: any) => {
          const localItem = localMap.get(item.id);
          const rawReceiptType = String(item.receipt_type || item.receiptType || localItem?.receiptType || '').toLowerCase().trim();
          const rawIsPhys = item.is_physical ?? item.isPhysical ?? localItem?.isPhysical;
          
          const isPhys = Boolean(
            rawIsPhys === true ||
            rawIsPhys === 'true' ||
            rawIsPhys === 1 ||
            rawIsPhys === '1' ||
            rawReceiptType === 'physical' ||
            (typeof item.notes === 'string' && (item.notes.includes('實體單') || item.notes.includes('實體紙本'))) ||
            (typeof item.title === 'string' && (item.title.includes('實體單') || item.title.includes('實體紙本'))) ||
            localItem?.isPhysical === true ||
            localItem?.receiptType === 'physical'
          );

          const receiptType: ExpenseClaimReceiptType = isPhys ? 'physical' : 'electronic';
          const claimNo = item.claim_number || item.claimNumber || (item.id && item.id.startsWith('CLM-') ? item.id : `CLM-${(item.id || '').replace(/[^A-Za-z0-9]/g, '').slice(-6).toUpperCase()}`);
          
          return {
            id: item.id,
            claimNumber: claimNo,
            applicantId: item.applicant_id || item.applicantId || localItem?.applicantId,
            applicantName: item.applicant_name || item.applicantName || localItem?.applicantName || '導師',
            applicantRole: (item.applicant_role || item.applicantRole || localItem?.applicantRole || UserRole.TUTOR) as UserRole,
            branchId: item.branch_id || item.branchId || localItem?.branchId || 'main',
            title: item.title || localItem?.title || '費用報銷',
            category: item.category || localItem?.category || '教材雜費',
            amount: Number(item.amount || localItem?.amount || 0),
            receiptUrl: item.receipt_url || item.receiptUrl || localItem?.receiptUrl,
            isPhysical: isPhys,
            receiptType: receiptType,
            physicalReceiptReceived: Boolean(item.physical_receipt_received ?? item.physicalReceiptReceived ?? localItem?.physicalReceiptReceived ?? false),
            physicalReceiptReceivedAt: item.physical_receipt_received_at || item.physicalReceiptReceivedAt || localItem?.physicalReceiptReceivedAt,
            physicalReceiptReceivedBy: item.physical_receipt_received_by || item.physicalReceiptReceivedBy || localItem?.physicalReceiptReceivedBy,
            paymentMethod: (item.payment_method || item.paymentMethod || localItem?.paymentMethod || 'fps_phone') as ExpenseClaimPaymentMethod,
            paymeQrUrl: item.payme_qr_url || item.paymeQrUrl || localItem?.paymeQrUrl,
            paymentAccountInfo: item.payment_account_info || item.paymentAccountInfo || localItem?.paymentAccountInfo,
            notes: item.notes || localItem?.notes,
            status: ((item.status || localItem?.status || 'pending') as ExpenseClaimStatus),
            rejectReason: item.reject_reason || item.rejectReason || localItem?.rejectReason,
            masterPaymentProofUrl: item.master_payment_proof_url || item.masterPaymentProofUrl || localItem?.masterPaymentProofUrl,
            masterPaidAt: item.master_paid_at || item.masterPaidAt || localItem?.masterPaidAt,
            reviewedBy: item.reviewed_by || item.reviewedBy || localItem?.reviewedBy,
            reviewedAt: item.reviewed_at || item.reviewedAt || localItem?.reviewedAt,
            createdAt: item.created_at || item.createdAt || localItem?.createdAt || getNowTimestamp(),
            updatedAt: item.updated_at || item.updatedAt || localItem?.updatedAt || getNowTimestamp()
          };
        });
        setClaims(mapped);
        saveLocalClaims(mapped);
      } else {
        if (localClaims && localClaims.length > 0) {
          setClaims(localClaims);
        } else {
          setClaims([]);
        }
      }
    } catch (err) {
      console.error('Error loading expense claims:', err);
      setClaims(loadLocalClaims());
    } finally {
      if (showLoading) setLoading(false);
      if (isManual) setIsSyncing(false);
    }
  }, []);

  useEffect(() => {
    loadData(false, true);

    const handleUpdate = () => {
      loadData(false, false);
    };

    window.addEventListener('expense-claims-updated', handleUpdate);

    const channel = supabase.channel('expense-claims-live-sync')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'expense_claims' }, () => {
        loadData(false, false);
      })
      .subscribe();

    return () => {
      window.removeEventListener('expense-claims-updated', handleUpdate);
      try {
        supabase.removeChannel(channel);
      } catch (e) {
        console.warn('Error removing expense claims channel', e);
      }
    };
  }, [loadData]);

  // Handle New Receipt Image Selected
  const handleReceiptFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setIsUploadingReceipt(true);
    try {
      addNotification(formIsPhysical ? '正在處理實體單據相片...' : '正在處理電子單據圖片...', 'info');
      const url = await processAndUploadImage(file);
      setReceiptUrl(url);
      addNotification(formIsPhysical ? '實體單據相片上傳成功！' : '電子單據上傳成功！', 'success');
    } catch (err: any) {
      addNotification('單據上傳失敗：' + (err.message || '請重新選擇圖片'), 'error');
    } finally {
      setIsUploadingReceipt(false);
      e.target.value = '';
    }
  };

  // Reset Claim Form
  const resetForm = () => {
    setEditingClaim(null);
    setFormTitle('');
    setFormCategory('教材雜費');
    setFormBranchId(currentUser.branchId || 'main');
    setFormAmount('');
    setFormNotes('');
    setFormIsPhysical(false);
    setReceiptUrl('');
    setPaymentMethod('fps_phone');
    setPaymentAccountInfo('');
  };

  // Open Edit Claim Modal (Pre-populate with existing claim data)
  const handleOpenEditModal = (claim: ExpenseClaim) => {
    setEditingClaim(claim);
    setFormTitle(claim.title || '');
    setFormCategory(claim.category || '教材雜費');
    setFormBranchId(claim.branchId || currentUser.branchId || 'main');
    setFormAmount(claim.amount !== undefined ? String(claim.amount) : '');
    // Strip [實體單] / [實體單據] prefix for clean editing experience
    const rawNotes = claim.notes || '';
    const cleanedNotes = rawNotes.replace(/\[實體單據?\]\s*/g, '').trim();
    setFormNotes(cleanedNotes);
    setFormIsPhysical(Boolean(claim.isPhysical));
    setReceiptUrl(claim.receiptUrl || '');
    setPaymentMethod(claim.paymentMethod || 'fps_phone');
    setPaymentAccountInfo(claim.paymentAccountInfo || '');
    setIsSubmitModalOpen(true);
  };

  // Submit New or Modified Claim Handler
  const handleSubmitClaim = async (e: React.FormEvent) => {
    e.preventDefault();

    if (!formTitle.trim()) {
      addNotification('請輸入報銷事由 / 項目名稱', 'error');
      return;
    }

    const numericAmount = parseFloat(formAmount);
    if (isNaN(numericAmount) || numericAmount <= 0) {
      addNotification('請輸入有效的報銷金額 (HKD)', 'error');
      return;
    }

    if (!receiptUrl) {
      addNotification(
        formIsPhysical 
          ? '必須拍攝並上傳實體單據相片！請拍照存檔後再提交。' 
          : '必須上傳電子單據！無單據相片不可提交報銷。', 
        'error'
      );
      return;
    }

    setSubmitting(true);
    const now = getNowTimestamp();
    const isPhys = Boolean(formIsPhysical);
    const receiptType: ExpenseClaimReceiptType = isPhys ? 'physical' : 'electronic';
    
    // Auto tag notes with [實體單] when physical receipt is selected to safeguard against remote schema stripping
    const baseNotes = formNotes.trim();
    const finalNotes = isPhys 
      ? (baseNotes ? (baseNotes.includes('實體單') ? baseNotes : `[實體單] ${baseNotes}`) : '[實體單據]') 
      : (baseNotes || undefined);

    // ==========================================
    // CASE A: EDITING AN EXISTING CLAIM
    // ==========================================
    if (editingClaim) {
      try {
        const isResubmit = editingClaim.status === 'rejected';
        const updatedClaim: ExpenseClaim = {
          ...editingClaim,
          branchId: formBranchId,
          title: formTitle.trim(),
          category: formCategory,
          amount: Math.round(numericAmount * 100) / 100,
          receiptUrl,
          isPhysical: isPhys,
          receiptType,
          paymentMethod: paymentMethod as any,
          paymentAccountInfo: paymentAccountInfo.trim() || undefined,
          notes: finalNotes,
          // If the claim was rejected, resubmitting turns it back to pending for Master review
          status: isResubmit ? 'pending' : editingClaim.status,
          rejectReason: isResubmit ? undefined : editingClaim.rejectReason,
          updatedAt: now
        };

        const updatePayload = {
          branch_id: updatedClaim.branchId,
          title: updatedClaim.title,
          category: updatedClaim.category,
          amount: updatedClaim.amount,
          receipt_url: updatedClaim.receiptUrl,
          is_physical: isPhys,
          receipt_type: receiptType,
          payment_method: updatedClaim.paymentMethod,
          payment_account_info: updatedClaim.paymentAccountInfo || null,
          notes: updatedClaim.notes || null,
          status: updatedClaim.status,
          reject_reason: isResubmit ? null : (updatedClaim.rejectReason || null),
          updated_at: now
        };

        const { error } = await safeSupabaseUpdate('expense_claims', updatePayload, 'id', editingClaim.id);
        if (error) {
          console.warn('Supabase update warning:', error.message);
        }

        const updatedList = claims.map(c => c.id === editingClaim.id ? updatedClaim : c);
        setClaims(updatedList);
        saveLocalClaims(updatedList);

        if (selectedClaim?.id === editingClaim.id) {
          setSelectedClaim(updatedClaim);
        }

        const claimNumberDisplay = updatedClaim.claimNumber || updatedClaim.id;
        addNotification(
          isResubmit
            ? `報銷申請已修改並重新提交審核（編號：${claimNumberDisplay}）！`
            : `已成功更新報銷申請內容（編號：${claimNumberDisplay}）！`,
          'success'
        );

        setIsSubmitModalOpen(false);
        resetForm();
      } catch (err: any) {
        console.error('Update claim error:', err);
        addNotification('修改失敗：' + (err.message || '請稍後再試'), 'error');
      } finally {
        setSubmitting(false);
      }
      return;
    }

    // ==========================================
    // CASE B: SUBMITTING A NEW CLAIM
    // ==========================================
    const claimNumber = generateClaimNumber();
    const newClaim: ExpenseClaim = {
      id: `CLAIM-${Date.now()}-${Math.random().toString(36).substr(2, 4).toUpperCase()}`,
      claimNumber,
      applicantId: currentUser.id,
      applicantName: currentUser.fullName || currentUser.username,
      applicantRole: currentUser.role,
      branchId: formBranchId,
      title: formTitle.trim(),
      category: formCategory,
      amount: Math.round(numericAmount * 100) / 100,
      receiptUrl,
      isPhysical: isPhys,
      receiptType: receiptType,
      physicalReceiptReceived: false,
      paymentMethod: paymentMethod as any,
      paymentAccountInfo: paymentAccountInfo.trim() || undefined,
      notes: finalNotes,
      status: 'pending',
      createdAt: now,
      updatedAt: now
    };

    try {
      const dbRecord = {
        id: newClaim.id,
        claim_number: newClaim.claimNumber,
        applicant_id: newClaim.applicantId,
        applicant_name: newClaim.applicantName,
        applicant_role: newClaim.applicantRole,
        branch_id: newClaim.branchId,
        title: newClaim.title,
        category: newClaim.category,
        amount: newClaim.amount,
        receipt_url: newClaim.receiptUrl,
        is_physical: isPhys,
        receipt_type: receiptType,
        physical_receipt_received: false,
        payment_method: newClaim.paymentMethod,
        payment_account_info: newClaim.paymentAccountInfo || null,
        notes: newClaim.notes || null,
        status: newClaim.status,
        created_at: newClaim.createdAt,
        updated_at: newClaim.updatedAt
      };

      const { error } = await safeSupabaseInsert('expense_claims', [dbRecord]);
      if (error) {
        console.warn('Supabase insert warning:', error.message);
      }

      const updatedList = [newClaim, ...claims];
      setClaims(updatedList);
      saveLocalClaims(updatedList);

      addNotification(
        isPhys
          ? `實體單報銷申請已建立（編號：${claimNumber}）！請列印 PDF 連同實體單據交給 Admin。`
          : `電子單報銷申請已提交（編號：${claimNumber}）！等待 Master 審核。`,
        'success'
      );
      setIsSubmitModalOpen(false);
      setSubmittedSuccessClaim(newClaim);
      resetForm();
    } catch (err: any) {
      console.error('Submit claim error:', err);
      addNotification('提交失敗：' + (err.message || '請稍後再試'), 'error');
    } finally {
      setSubmitting(false);
    }
  };

  // Toggle Claim Receipt Type (Physical <-> Electronic) for corrections
  const handleToggleClaimReceiptType = async (claim: ExpenseClaim) => {
    const newIsPhysical = !claim.isPhysical;
    const newReceiptType: ExpenseClaimReceiptType = newIsPhysical ? 'physical' : 'electronic';
    const now = getNowTimestamp();
    const currentNotes = claim.notes || '';
    const updatedNotes = newIsPhysical 
      ? (currentNotes.includes('實體單') ? currentNotes : `[實體單] ${currentNotes}`.trim())
      : currentNotes.replace(/\[實體單據?\]/g, '').trim();

    const updatedClaim: ExpenseClaim = {
      ...claim,
      isPhysical: newIsPhysical,
      receiptType: newReceiptType,
      notes: updatedNotes || undefined,
      physicalReceiptReceived: newIsPhysical ? claim.physicalReceiptReceived : false,
      updatedAt: now
    };

    try {
      await safeSupabaseUpdate('expense_claims', {
        is_physical: newIsPhysical,
        receipt_type: newReceiptType,
        notes: updatedNotes || null,
        updated_at: now
      }, 'id', claim.id);

      const updatedList = claims.map(c => c.id === claim.id ? updatedClaim : c);
      setClaims(updatedList);
      saveLocalClaims(updatedList);
      if (selectedClaim?.id === claim.id) {
        setSelectedClaim(updatedClaim);
      }
      addNotification(
        newIsPhysical
          ? `已將「${claim.title}」成功更正為【📄 實體單據】！`
          : `已將「${claim.title}」成功更正為【📱 電子單據】！`,
        'success'
      );
    } catch (err: any) {
      addNotification('更正單據類型失敗：' + (err.message || '請重試'), 'error');
    }
  };

  // Toggle Physical Receipt Received by Admin / Master
  const handleTogglePhysicalReceiptReceived = async (claim: ExpenseClaim) => {
    if (!isPrivilegedUser) return;
    const newStatus = !claim.physicalReceiptReceived;
    const now = getNowTimestamp();
    const recipient = currentUser.fullName || currentUser.username;

    const updatedClaim: ExpenseClaim = {
      ...claim,
      physicalReceiptReceived: newStatus,
      physicalReceiptReceivedAt: newStatus ? now : undefined,
      physicalReceiptReceivedBy: newStatus ? recipient : undefined,
      updatedAt: now
    };

    try {
      const { error } = await safeSupabaseUpdate('expense_claims', {
        physical_receipt_received: newStatus,
        physical_receipt_received_at: newStatus ? now : null,
        physical_receipt_received_by: newStatus ? recipient : null,
        updated_at: now
      }, 'id', claim.id);

      if (error) console.warn('Supabase physical receipt update warning:', error.message);

      const updatedList = claims.map(c => c.id === claim.id ? updatedClaim : c);
      setClaims(updatedList);
      saveLocalClaims(updatedList);
      if (selectedClaim?.id === claim.id) setSelectedClaim(updatedClaim);

      addNotification(
        newStatus 
          ? `已成功標記：已收到「${claim.applicantName}」的實體單據正本（${claim.claimNumber || claim.id}）` 
          : `已取消標記實體單據正本收件狀態`,
        'success'
      );
    } catch (err: any) {
      addNotification('更新實體單收件狀態失敗：' + (err.message || '請重試'), 'error');
    }
  };

  // Master Approval Handler - integrates directly into Monthly Payroll
  const handleApproveClaim = async (claim: ExpenseClaim) => {
    if (!isMaster) return;

    showModal({
      title: '✅ 批准此項費用報銷？',
      message: `確定批准 ${claim.applicantName} 提交的「${claim.title}」（HK$ ${claim.amount}）？\n\n📌 批准後此報銷項目將自動併入【月度薪資與打卡審計】中，隨同該月份導師薪資一同發放與結算。`,
      confirmLabel: '確認批准並併入月薪',
      cancelLabel: '取消',
      onConfirm: async () => {
        const now = getNowTimestamp();
        const updatedClaim: ExpenseClaim = {
          ...claim,
          status: 'approved',
          reviewedBy: currentUser.fullName || currentUser.username,
          reviewedAt: now,
          updatedAt: now
        };

        try {
          const { error } = await safeSupabaseUpdate('expense_claims', {
            status: 'approved',
            reviewed_by: updatedClaim.reviewedBy,
            reviewed_at: updatedClaim.reviewedAt,
            updated_at: updatedClaim.updatedAt
          }, 'id', claim.id);

          if (error) console.warn('Supabase update warning:', error.message);

          const updatedList = claims.map(c => c.id === claim.id ? updatedClaim : c);
          setClaims(updatedList);
          saveLocalClaims(updatedList);
          if (selectedClaim?.id === claim.id) setSelectedClaim(updatedClaim);

          addNotification(`已成功批准！金額 HK$ ${claim.amount} 已加入【月度薪資與打卡審計】報銷項目。`, 'success');
          return true;
        } catch (err: any) {
          addNotification('操作失敗：' + (err.message || '請重試'), 'error');
          return false;
        }
      }
    });
  };

  // Master Reject Handler
  const handleRejectClaim = async (claim: ExpenseClaim) => {
    if (!isMaster) return;

    showModal({
      title: '❌ 拒絕此項報銷申請',
      message: `請輸入拒絕 ${claim.applicantName}「${claim.title}」的原因：`,
      fields: [
        { id: 'reason', label: '拒絕原因 / 備註說明', type: 'text', placeholder: '例如：單據照片不清晰 / 項目不符報銷規定' }
      ],
      confirmLabel: '確認拒絕',
      cancelLabel: '返回',
      onConfirm: async (vals: any) => {
        const reason = vals.reason?.trim() || '未有提供詳細原因';
        const now = getNowTimestamp();
        const updatedClaim: ExpenseClaim = {
          ...claim,
          status: 'rejected',
          rejectReason: reason,
          reviewedBy: currentUser.fullName || currentUser.username,
          reviewedAt: now,
          updatedAt: now
        };

        try {
          const { error } = await safeSupabaseUpdate('expense_claims', {
            status: 'rejected',
            reject_reason: reason,
            reviewed_by: updatedClaim.reviewedBy,
            reviewed_at: updatedClaim.reviewedAt,
            updated_at: updatedClaim.updatedAt
          }, 'id', claim.id);

          if (error) console.warn('Supabase update warning:', error.message);

          const updatedList = claims.map(c => c.id === claim.id ? updatedClaim : c);
          setClaims(updatedList);
          saveLocalClaims(updatedList);
          if (selectedClaim?.id === claim.id) setSelectedClaim(updatedClaim);

          addNotification('已拒絕此項報銷申請。', 'info');
          return true;
        } catch (err: any) {
          addNotification('操作失敗：' + (err.message || '請重試'), 'error');
          return false;
        }
      }
    });
  };

  // Delete / Cancel Claim Handler
  const handleDeleteClaim = async (claim: ExpenseClaim) => {
    const isOwner = claim.applicantId === currentUser.id || claim.applicantName === currentUser.fullName || claim.applicantName === currentUser.username;
    if (!isOwner && !isMaster) {
      addNotification('權限不足：只能撤回自己的報銷申請', 'error');
      return;
    }

    if (claim.status !== 'pending' && !isMaster) {
      addNotification('已審核的報銷申請無法撤回，請聯絡 Master 處理', 'error');
      return;
    }

    const isApprovedClaim = claim.status === 'approved' || claim.status === 'claimed';

    showModal({
      title: isMaster && isApprovedClaim
        ? '🗑️ 確定刪除此已核准之報銷單據？'
        : '🗑️ 確定撤回/刪除此報銷申請？',
      message: isMaster && isApprovedClaim
        ? `將永久刪除「${claim.applicantName}」的「${claim.title}」（HK$ ${formatMoney(claim.amount)}，狀態：已核准）。此操作將自系統中移除，此動作無法復原。`
        : `將刪除「${claim.title}」（HK$ ${formatMoney(claim.amount)}）的申請紀錄，此動作無法復原。`,
      confirmLabel: '確認刪除',
      cancelLabel: '取消',
      onConfirm: async () => {
        try {
          const { error } = await supabase
            .from('expense_claims')
            .delete()
            .eq('id', claim.id);

          if (error) console.warn('Supabase delete warning:', error.message);

          const updatedList = claims.filter(c => c.id !== claim.id);
          setClaims(updatedList);
          saveLocalClaims(updatedList);
          if (selectedClaim?.id === claim.id) setSelectedClaim(null);

          addNotification(
            isApprovedClaim 
              ? `已成功刪除已核准之報銷單據（${claim.title}，HK$ ${claim.amount}）。`
              : '已成功撤回/刪除該報銷紀錄。', 
            'success'
          );
          return true;
        } catch (err: any) {
          addNotification('刪除失敗：' + (err.message || '請重試'), 'error');
          return false;
        }
      }
    });
  };

  // Helper: Generate PDF Blob for a single claim
  const generateClaimPdfBlob = async (claim: ExpenseClaim): Promise<{ blob: Blob; fileName: string }> => {
    setPdfExportClaim(claim);
    // Allow React state & DOM update
    await new Promise(r => setTimeout(r, 220));

    if (!singleVoucherPdfRef.current) {
      throw new Error('無法載入 PDF 憑證模版');
    }

    const canvas = await html2canvas(singleVoucherPdfRef.current, {
      scale: 2,
      useCORS: true,
      logging: false,
      backgroundColor: '#ffffff'
    });

    const imgData = canvas.toDataURL('image/png');
    const pdf = new jsPDF('p', 'mm', 'a4');
    const pdfWidth = pdf.internal.pageSize.getWidth(); // 210
    const pdfHeight = pdf.internal.pageSize.getHeight(); // 297
    const margin = 8;
    const availableWidth = pdfWidth - (margin * 2); // 194
    const availableHeight = pdfHeight - (margin * 2); // 281

    let renderWidth = availableWidth;
    let renderHeight = (canvas.height * availableWidth) / canvas.width;

    if (renderHeight > availableHeight) {
      renderWidth = (canvas.width * availableHeight) / canvas.height;
      renderHeight = availableHeight;
      const xOffset = margin + (availableWidth - renderWidth) / 2;
      pdf.addImage(imgData, 'PNG', xOffset, margin, renderWidth, renderHeight);
    } else {
      pdf.addImage(imgData, 'PNG', margin, margin, renderWidth, renderHeight);
    }

    const cleanTitle = claim.title.replace(/[\\/?*:[\]]/g, '_').substring(0, 18);
    const claimCode = claim.claimNumber || (claim.id.startsWith('CLM-') ? claim.id : `CLM-${claim.id.slice(-6).toUpperCase()}`);
    const typePrefix = claim.isPhysical ? '實體單交收表' : '電子單會計憑證';
    const fileName = `ICanCode_${typePrefix}_${claimCode}_${claim.applicantName}_${cleanTitle}.pdf`;

    const blob = pdf.output('blob');
    return { blob, fileName };
  };

  // Master: One-click Batch Merge and Download All Claim Form PDFs into a single unified PDF
  const handleExportAllMonthlyClaimPDFs = async () => {
    // Target claims: claims belonging to the selected month (or current month if 'all' selected)
    const targetMonth = selectedMonth === 'all' ? currentMonthStr : selectedMonth;
    const targetClaims = accessibleClaims.filter(c => {
      const m = (c.createdAt || '').slice(0, 7);
      return m === targetMonth;
    });

    if (targetClaims.length === 0) {
      addNotification(`在 ${targetMonth} 月份內沒有找到任何費用報銷單據`, 'warning');
      return;
    }

    setIsExportingAllPDFs(true);
    setBulkExportProgress({ current: 0, total: targetClaims.length });
    addNotification(`開始合併生成 ${targetMonth} 月度所有人員報銷單 PDF (共 ${targetClaims.length} 份)...`, 'info');

    try {
      const mergedPdf = new jsPDF('p', 'mm', 'a4');
      const pdfWidth = mergedPdf.internal.pageSize.getWidth();
      const pdfHeight = mergedPdf.internal.pageSize.getHeight();
      const margin = 8;
      const availableWidth = pdfWidth - (margin * 2);
      const availableHeight = pdfHeight - (margin * 2);

      for (let i = 0; i < targetClaims.length; i++) {
        const claim = targetClaims[i];
        setBulkExportProgress({ current: i + 1, total: targetClaims.length });

        setPdfExportClaim(claim);
        // Allow React state & DOM update
        await new Promise(r => setTimeout(r, 220));

        if (!singleVoucherPdfRef.current) {
          throw new Error('無法載入 PDF 憑證模版');
        }

        const canvas = await html2canvas(singleVoucherPdfRef.current, {
          scale: 2,
          useCORS: true,
          logging: false,
          backgroundColor: '#ffffff'
        });

        const imgData = canvas.toDataURL('image/png');

        if (i > 0) {
          mergedPdf.addPage();
        }

        let renderWidth = availableWidth;
        let renderHeight = (canvas.height * availableWidth) / canvas.width;

        if (renderHeight > availableHeight) {
          renderWidth = (canvas.width * availableHeight) / canvas.height;
          renderHeight = availableHeight;
          const xOffset = margin + (availableWidth - renderWidth) / 2;
          mergedPdf.addImage(imgData, 'PNG', xOffset, margin, renderWidth, renderHeight);
        } else {
          mergedPdf.addImage(imgData, 'PNG', margin, margin, renderWidth, renderHeight);
        }

        // Brief breather between frames
        await new Promise(r => setTimeout(r, 50));
      }

      const fileName = `ICanCode_費用報銷單據合輯_${targetMonth}.pdf`;
      mergedPdf.save(fileName);

      addNotification(`成功完成！已將 ${targetMonth} 全員共 ${targetClaims.length} 份 Claim Form 合併下載為單一 PDF`, 'success');
    } catch (err: any) {
      console.error('Batch merge all PDFs error:', err);
      addNotification('批量合併 PDF 失敗：' + (err.message || '請稍後重試'), 'error');
    } finally {
      setIsExportingAllPDFs(false);
      setBulkExportProgress(null);
      setPdfExportClaim(null);
    }
  };

  // Export Single Claim Accounting Voucher / Physical Claim Submission Voucher PDF
  const handleExportClaimPDF = async (claim: ExpenseClaim) => {
    setIsExportingPDF(true);
    const docTypeLabel = claim.isPhysical ? '實體單據交收憑證' : '費用報銷會計憑證';
    addNotification(`正在繪製「${claim.applicantName} - ${claim.title}」${docTypeLabel} PDF...`, 'info');

    try {
      const { blob, fileName } = await generateClaimPdfBlob(claim);
      const downloadUrl = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = downloadUrl;
      link.download = fileName;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      URL.revokeObjectURL(downloadUrl);

      addNotification(`已成功生成並下載：${fileName}`, 'success');
    } catch (err: any) {
      console.error('PDF export error:', err);
      addNotification('生成 PDF 憑證失敗：' + (err.message || '請稍後重試'), 'error');
    } finally {
      setIsExportingPDF(false);
      setPdfExportClaim(null);
    }
  };

  // Export Batch Filtered Claims Accounting Summary Report PDF
  const handleExportBatchPDF = async () => {
    if (filteredClaims.length === 0) {
      addNotification('目前篩選條件下沒有可匯出的報銷單據', 'info');
      return;
    }
    setIsExportingPDF(true);
    addNotification('正在繪製並生成會計報銷總表 PDF...', 'info');

    await new Promise(r => setTimeout(r, 250));

    try {
      if (!batchVoucherPdfRef.current) {
        throw new Error('無法載入總表 PDF 模版');
      }

      const canvas = await html2canvas(batchVoucherPdfRef.current, {
        scale: 2,
        useCORS: true,
        logging: false,
        backgroundColor: '#ffffff'
      });

      const imgData = canvas.toDataURL('image/png');
      const pdf = new jsPDF('p', 'mm', 'a4');
      const pdfWidth = pdf.internal.pageSize.getWidth();
      const pdfHeight = pdf.internal.pageSize.getHeight();
      const margin = 8;
      const imgWidth = pdfWidth - (margin * 2);
      const imgHeight = (canvas.height * imgWidth) / canvas.width;
      const pageHeight = pdfHeight - (margin * 2);

      let heightLeft = imgHeight;
      let position = margin;

      pdf.addImage(imgData, 'PNG', margin, position, imgWidth, imgHeight);
      heightLeft -= pageHeight;

      while (heightLeft > 0) {
        position = position - pageHeight;
        pdf.addPage();
        pdf.addImage(imgData, 'PNG', margin, position, imgWidth, imgHeight);
        heightLeft -= pageHeight;
      }

      const dateStr = new Date().toISOString().split('T')[0];
      const fileName = `ICanCode_費用報銷會計總表_${dateStr}.pdf`;
      pdf.save(fileName);
      addNotification(`已成功匯出會計報銷總表 PDF：${fileName}`, 'success');
    } catch (err: any) {
      console.error('Batch PDF export error:', err);
      addNotification('生成總表 PDF 失敗：' + (err.message || '請重試'), 'error');
    } finally {
      setIsExportingPDF(false);
    }
  };

  // Export Filtered Claims to Excel
  const handleExportExcel = () => {
    if (filteredClaims.length === 0) {
      addNotification('目前沒有可匯出的報銷紀錄', 'info');
      return;
    }
    const headers = ['報銷編號', '單據形式', '申請日期', '審批日期', '申請人', '角色', '所屬分校', '費用項目', '類別', '報銷金額 (HK$)', '狀態', '實體單收件狀態', '審批人', '結算方式', '備註說明'];
    const rows = filteredClaims.map(c => [
      c.claimNumber || c.id,
      c.isPhysical ? '📄 實體單據' : '📱 電子單據',
      c.createdAt,
      c.reviewedAt || '---',
      c.applicantName,
      c.applicantRole,
      getBranchName(c.branchId),
      c.title,
      c.category,
      formatMoney(c.amount),
      c.status === 'approved' || c.status === 'claimed' ? '已核准 (併入月薪)' : c.status === 'pending' ? '待審核' : '已拒絕',
      c.isPhysical ? (c.physicalReceiptReceived ? `已收到 (經手: ${c.physicalReceiptReceivedBy || 'Admin'})` : '待交收實體單') : '無需交收實體單',
      c.reviewedBy || '---',
      '已併入月度薪資審計發放',
      c.notes || '---'
    ]);
    const wb = XLSX.utils.book_new();
    const ws = XLSX.utils.aoa_to_sheet([headers, ...rows]);
    XLSX.utils.book_append_sheet(wb, ws, '費用報銷明細');
    XLSX.writeFile(wb, `ICanCode_費用報銷明細表_${new Date().toISOString().split('T')[0]}.xlsx`);
    addNotification('已成功匯出費用報銷 Excel 清單！', 'success');
  };

  // Helper to check if a claim belongs to the current user
  const isOwnClaim = useCallback((c: ExpenseClaim) => {
    if (!c) return false;
    const currentId = String(currentUser.id || '').trim();
    const currentTutorId = String(currentUser.tutorId || '').trim();
    const currentUsername = (currentUser.username || '').toLowerCase().trim();
    const currentFullName = (currentUser.fullName || '').toLowerCase().trim();

    if (c.applicantId) {
      const appUserId = String(c.applicantId).trim();
      if (appUserId && (appUserId === currentId || (currentTutorId && appUserId === currentTutorId))) return true;
      if (currentUsername && appUserId.toLowerCase() === currentUsername) return true;
    }
    if (c.applicantName) {
      const appName = String(c.applicantName).toLowerCase().trim();
      if (currentFullName && (appName === currentFullName || appName.includes(currentFullName) || currentFullName.includes(appName))) return true;
      if (currentUsername && (appName === currentUsername || appName.includes(currentUsername) || currentUsername.includes(appName))) return true;
    }
    return false;
  }, [currentUser]);

  // Base accessible claims according to user permissions
  // Master or HQ Admin: see all claims
  // Branch Admin: see all claims for their branch + their own claims
  // Terminal role: see claims for their branch
  // Tutor / Trainee: see their own claims
  const accessibleClaims = useMemo(() => {
    if (isMaster || isHQAdmin) {
      return claims;
    }
    if (isBranchAdmin) {
      return claims.filter(c => c.branchId === currentUser.branchId || isOwnClaim(c));
    }
    if (currentUser.role === UserRole.TERMINAL) {
      return claims.filter(c => c.branchId === currentUser.branchId);
    }
    return claims.filter(isOwnClaim);
  }, [claims, isMaster, isHQAdmin, isBranchAdmin, isOwnClaim, currentUser]);

  // Available Months for filtering (collected from all accessible claims + current month)
  const availableMonths = useMemo(() => {
    const monthSet = new Set<string>();
    monthSet.add(currentMonthStr);
    accessibleClaims.forEach(c => {
      if (c.createdAt) {
        const m = getNormalizedMonth(c.createdAt);
        if (/^\d{4}-\d{2}$/.test(m)) monthSet.add(m);
      }
    });
    return Array.from(monthSet).sort().reverse();
  }, [accessibleClaims, currentMonthStr]);

  // Master: Available Applicants list for dropdown filter
  const availableApplicants = useMemo(() => {
    const map = new Map<string, { id: string; name: string; role: string; branchId: string; count: number }>();
    accessibleClaims.forEach(c => {
      const key = c.applicantId || c.applicantName || 'unknown';
      const existing = map.get(key) || {
        id: key,
        name: c.applicantName || '未知申請人',
        role: c.applicantRole || '導師',
        branchId: c.branchId || 'main',
        count: 0
      };
      existing.count += 1;
      map.set(key, existing);
    });
    return Array.from(map.values()).sort((a, b) => a.name.localeCompare(b.name));
  }, [accessibleClaims]);

  // Master Institution Overall Statistics (全校所有 Claim 錢統計)
  const masterOverviewStats = useMemo(() => {
    const totalCount = accessibleClaims.length;
    const totalAmount = accessibleClaims.reduce((sum, c) => sum + (c.amount || 0), 0);

    const pendingClaims = accessibleClaims.filter(c => c.status === 'pending');
    const pendingCount = pendingClaims.length;
    const pendingAmount = pendingClaims.reduce((sum, c) => sum + (c.amount || 0), 0);

    const approvedClaims = accessibleClaims.filter(c => c.status === 'approved' || c.status === 'claimed');
    const approvedCount = approvedClaims.length;
    const approvedAmount = approvedClaims.reduce((sum, c) => sum + (c.amount || 0), 0);

    const rejectedClaims = accessibleClaims.filter(c => c.status === 'rejected');
    const rejectedCount = rejectedClaims.length;
    const rejectedAmount = rejectedClaims.reduce((sum, c) => sum + (c.amount || 0), 0);

    const physicalPendingReceiptCount = accessibleClaims.filter(c => c.isPhysical && !c.physicalReceiptReceived).length;
    const uniqueApplicantsCount = new Set(accessibleClaims.map(c => c.applicantId || c.applicantName)).size;

    return {
      totalCount,
      totalAmount,
      pendingCount,
      pendingAmount,
      approvedCount,
      approvedAmount,
      rejectedCount,
      rejectedAmount,
      physicalPendingReceiptCount,
      uniqueApplicantsCount
    };
  }, [accessibleClaims]);

  // Master Batch Selection Handlers
  const handleToggleSelectClaim = (id: string) => {
    setSelectedClaimIds(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleSelectAllVisible = () => {
    if (selectedClaimIds.size === filteredClaims.length && filteredClaims.length > 0) {
      setSelectedClaimIds(new Set());
    } else {
      setSelectedClaimIds(new Set(filteredClaims.map(c => c.id)));
    }
  };

  const handleClearSelection = () => {
    setSelectedClaimIds(new Set());
  };

  // Batch Approve selected pending claims
  const handleBatchApprove = async () => {
    if (!isMaster) return;
    const pendingSelected = filteredClaims.filter(c => selectedClaimIds.has(c.id) && c.status === 'pending');
    if (pendingSelected.length === 0) {
      addNotification('所選單據中沒有待審核的申請', 'info');
      return;
    }
    const totalAmt = pendingSelected.reduce((sum, c) => sum + c.amount, 0);

    showModal({
      title: `✅ 確定批量批准 ${pendingSelected.length} 筆報銷申請？`,
      message: `即將批准 ${pendingSelected.length} 筆待審核單據，涉及總金額 HK$ ${formatMoney(totalAmt)}。\n\n📌 批准後這些項目將自動併入【月度薪資與打卡審計】隨同月薪發放。`,
      confirmLabel: '確認批量批准',
      cancelLabel: '取消',
      onConfirm: async () => {
        const now = getNowTimestamp();
        const reviewer = currentUser.fullName || currentUser.username;
        let successCount = 0;
        const updatedList = [...claims];

        for (const claim of pendingSelected) {
          try {
            await safeSupabaseUpdate('expense_claims', {
              status: 'approved',
              reviewed_by: reviewer,
              reviewed_at: now,
              updated_at: now
            }, 'id', claim.id);

            const idx = updatedList.findIndex(c => c.id === claim.id);
            if (idx !== -1) {
              updatedList[idx] = {
                ...updatedList[idx],
                status: 'approved',
                reviewedBy: reviewer,
                reviewedAt: now,
                updatedAt: now
              };
            }
            successCount++;
          } catch (e) {
            console.error('Batch approve error for', claim.id, e);
          }
        }

        setClaims(updatedList);
        saveLocalClaims(updatedList);
        setSelectedClaimIds(new Set());
        addNotification(`成功批量批准 ${successCount} 筆報銷申請（共 HK$ ${formatMoney(totalAmt)}）！`, 'success');
        return true;
      }
    });
  };

  // Batch Reject selected pending claims
  const handleBatchReject = async () => {
    if (!isMaster) return;
    const pendingSelected = filteredClaims.filter(c => selectedClaimIds.has(c.id) && c.status === 'pending');
    if (pendingSelected.length === 0) {
      addNotification('所選單據中沒有待審核的申請', 'info');
      return;
    }

    showModal({
      title: `❌ 批量拒絕 ${pendingSelected.length} 筆報銷申請`,
      message: `請輸入拒絕原因（將套用至所選的 ${pendingSelected.length} 筆申請）：`,
      fields: [
        { id: 'reason', label: '拒絕原因 / 備註說明', type: 'text', placeholder: '例如：單據不符報銷規範 / 請補交有效憑證' }
      ],
      confirmLabel: '確認批量拒絕',
      cancelLabel: '取消',
      onConfirm: async (vals: any) => {
        const reason = vals.reason?.trim() || '未提供詳細原因';
        const now = getNowTimestamp();
        const reviewer = currentUser.fullName || currentUser.username;
        let successCount = 0;
        const updatedList = [...claims];

        for (const claim of pendingSelected) {
          try {
            await safeSupabaseUpdate('expense_claims', {
              status: 'rejected',
              reject_reason: reason,
              reviewed_by: reviewer,
              reviewed_at: now,
              updated_at: now
            }, 'id', claim.id);

            const idx = updatedList.findIndex(c => c.id === claim.id);
            if (idx !== -1) {
              updatedList[idx] = {
                ...updatedList[idx],
                status: 'rejected',
                rejectReason: reason,
                reviewedBy: reviewer,
                reviewedAt: now,
                updatedAt: now
              };
            }
            successCount++;
          } catch (e) {
            console.error('Batch reject error for', claim.id, e);
          }
        }

        setClaims(updatedList);
        saveLocalClaims(updatedList);
        setSelectedClaimIds(new Set());
        addNotification(`已批量拒絕 ${successCount} 筆報銷申請。`, 'info');
        return true;
      }
    });
  };

  // Batch Mark Physical Receipts Received
  const handleBatchMarkPhysicalReceived = async () => {
    if (!isPrivilegedUser) return;
    const physicalUnreceived = filteredClaims.filter(c => selectedClaimIds.has(c.id) && c.isPhysical && !c.physicalReceiptReceived);
    if (physicalUnreceived.length === 0) {
      addNotification('所選單據中沒有未簽收的實體單據', 'info');
      return;
    }

    const now = getNowTimestamp();
    const recipient = currentUser.fullName || currentUser.username;
    let successCount = 0;
    const updatedList = [...claims];

    for (const claim of physicalUnreceived) {
      try {
        await safeSupabaseUpdate('expense_claims', {
          physical_receipt_received: true,
          physical_receipt_received_at: now,
          physical_receipt_received_by: recipient,
          updated_at: now
        }, 'id', claim.id);

        const idx = updatedList.findIndex(c => c.id === claim.id);
        if (idx !== -1) {
          updatedList[idx] = {
            ...updatedList[idx],
            physicalReceiptReceived: true,
            physicalReceiptReceivedAt: now,
            physicalReceiptReceivedBy: recipient,
            updatedAt: now
          };
        }
        successCount++;
      } catch (e) {
        console.error('Batch receipt receive error for', claim.id, e);
      }
    }

    setClaims(updatedList);
    saveLocalClaims(updatedList);
    addNotification(`已批量標記收妥 ${successCount} 份實體單據紙本正本！`, 'success');
  };

  // Batch Export Selected to Excel
  const handleExportSelectedExcel = () => {
    const targetList = filteredClaims.filter(c => selectedClaimIds.has(c.id));
    if (targetList.length === 0) {
      addNotification('請先勾選要匯出的報銷單據', 'info');
      return;
    }
    const headers = ['報銷編號', '單據形式', '申請日期', '審批日期', '申請人', '角色', '所屬分校', '費用項目', '類別', '報銷金額 (HK$)', '狀態', '實體單收件狀態', '審批人', '結算方式', '備註說明'];
    const rows = targetList.map(c => [
      c.claimNumber || c.id,
      c.isPhysical ? '📄 實體單據' : '📱 電子單據',
      c.createdAt,
      c.reviewedAt || '---',
      c.applicantName,
      c.applicantRole,
      getBranchName(c.branchId),
      c.title,
      c.category,
      formatMoney(c.amount),
      c.status === 'approved' || c.status === 'claimed' ? '已核准 (併入月薪)' : c.status === 'pending' ? '待審核' : '已拒絕',
      c.isPhysical ? (c.physicalReceiptReceived ? `已收到 (經手: ${c.physicalReceiptReceivedBy || 'Admin'})` : '待交收實體單') : '無需交收實體單',
      c.reviewedBy || '---',
      '已併入月度薪資審計發放',
      c.notes || '---'
    ]);
    const wb = XLSX.utils.book_new();
    const ws = XLSX.utils.aoa_to_sheet([headers, ...rows]);
    XLSX.utils.book_append_sheet(wb, ws, '選取報銷明細');
    XLSX.writeFile(wb, `ICanCode_費用報銷選取明細_${new Date().toISOString().split('T')[0]}.xlsx`);
    addNotification(`已成功匯出 ${targetList.length} 筆報銷 Excel 清單！`, 'success');
  };

  // Filtered Claims (supporting activeTab, filters, and sorting)
  const filteredClaims = useMemo(() => {
    const list = accessibleClaims.filter(item => {
      // Tab filter
      if (activeTab === 'pendingReview' && item.status !== 'pending') {
        return false;
      }
      if (activeTab === 'myClaims' && !isOwnClaim(item)) {
        return false;
      }

      // Month filter
      if (selectedMonth !== 'all') {
        const itemMonth = getNormalizedMonth(item.createdAt);
        if (itemMonth !== selectedMonth) {
          return false;
        }
      }

      // Branch filter (applicable for master or when selecting a specific branch)
      if (isMaster && selectedBranchId !== 'all' && item.branchId !== selectedBranchId) {
        return false;
      }

      // Applicant filter
      if (selectedApplicant !== 'all') {
        const appKey = item.applicantId || item.applicantName;
        if (appKey !== selectedApplicant && item.applicantName !== selectedApplicant) {
          return false;
        }
      }

      // Status filter (only if not on pendingReview tab where status is forced)
      if (activeTab !== 'pendingReview' && selectedStatus !== 'all' && item.status !== selectedStatus) {
        return false;
      }

      // Category filter
      if (selectedCategory !== 'all' && item.category !== selectedCategory) {
        return false;
      }

      // Receipt Type filter (實體單 / 電子單)
      if (selectedReceiptType !== 'all') {
        if (selectedReceiptType === 'physical' && !item.isPhysical) return false;
        if (selectedReceiptType === 'electronic' && item.isPhysical) return false;
      }

      // Search query
      if (searchQuery.trim()) {
        const q = searchQuery.toLowerCase().trim();
        const titleMatch = (item.title || '').toLowerCase().includes(q);
        const nameMatch = (item.applicantName || '').toLowerCase().includes(q);
        const infoMatch = (item.paymentAccountInfo || '').toLowerCase().includes(q);
        const idMatch = (item.id || '').toLowerCase().includes(q);
        const claimNoMatch = (item.claimNumber || '').toLowerCase().includes(q);
        const notesMatch = (item.notes || '').toLowerCase().includes(q);
        if (!titleMatch && !nameMatch && !infoMatch && !idMatch && !claimNoMatch && !notesMatch) {
          return false;
        }
      }

      return true;
    });

    // Sorting
    return list.sort((a, b) => {
      let comparison = 0;
      if (sortField === 'createdAt') {
        const timeA = new Date(a.createdAt || 0).getTime();
        const timeB = new Date(b.createdAt || 0).getTime();
        comparison = timeA - timeB;
      } else if (sortField === 'amount') {
        comparison = (a.amount || 0) - (b.amount || 0);
      } else if (sortField === 'applicantName') {
        comparison = (a.applicantName || '').localeCompare(b.applicantName || '');
      } else if (sortField === 'status') {
        comparison = (a.status || '').localeCompare(b.status || '');
      }
      return sortOrder === 'desc' ? -comparison : comparison;
    });
  }, [accessibleClaims, activeTab, isOwnClaim, selectedMonth, isMaster, selectedBranchId, selectedApplicant, selectedStatus, selectedCategory, selectedReceiptType, searchQuery, sortField, sortOrder]);

  // Selected claims total amount
  const selectedTotalAmount = useMemo(() => {
    return filteredClaims
      .filter(c => selectedClaimIds.has(c.id))
      .reduce((sum, c) => sum + (c.amount || 0), 0);
  }, [filteredClaims, selectedClaimIds]);

  // Quick Seed Demo Data for testing & demonstration
  const handleSeedDemoClaims = async () => {
    const now = getNowTimestamp();
    const demoItems: ExpenseClaim[] = [
      {
        id: `CLAIM-${Date.now()}-A1`,
        claimNumber: generateClaimNumber(),
        applicantId: currentUser.id || 'demo-tutor-1',
        applicantName: currentUser.fullName || currentUser.username || '示範導師',
        applicantRole: UserRole.TUTOR,
        branchId: currentUser.branchId || 'main',
        title: '課堂用樂高機器人感應器電池更換 (AAA 24粒)',
        category: '教材雜費',
        amount: 128.5,
        receiptUrl: 'https://images.unsplash.com/photo-1554415707-9e49017a4198?w=800&auto=format&fit=crop&q=60',
        isPhysical: false,
        receiptType: 'electronic',
        physicalReceiptReceived: false,
        paymentMethod: 'fps_phone',
        paymentAccountInfo: '91234567',
        notes: '沙田分校常規課堂零件補充消耗',
        status: 'pending',
        createdAt: now,
        updatedAt: now
      },
      {
        id: `CLAIM-${Date.now()}-A2`,
        claimNumber: generateClaimNumber(),
        applicantId: currentUser.id || 'demo-tutor-2',
        applicantName: 'Alan Yam',
        applicantRole: UserRole.TUTOR,
        branchId: 'fortress_hill',
        title: '校際比賽教材展示板材料購置 (實體收據)',
        category: '分校用品',
        amount: 340.0,
        receiptUrl: 'https://images.unsplash.com/photo-1586281380349-632531db7ed4?w=800&auto=format&fit=crop&q=60',
        isPhysical: true,
        receiptType: 'physical',
        physicalReceiptReceived: true,
        physicalReceiptReceivedAt: now,
        physicalReceiptReceivedBy: 'Master Admin',
        paymentMethod: 'fps_phone',
        paymentAccountInfo: '61239876',
        notes: '已將文具店實體紙本發票正本交予炮台山分校校務處',
        status: 'approved',
        reviewedBy: 'Master Admin',
        reviewedAt: now,
        createdAt: now,
        updatedAt: now
      }
    ];

    try {
      for (const item of demoItems) {
        const dbRecord = {
          id: item.id,
          claim_number: item.claimNumber,
          applicant_id: item.applicantId,
          applicant_name: item.applicantName,
          applicant_role: item.applicantRole,
          branch_id: item.branchId,
          title: item.title,
          category: item.category,
          amount: item.amount,
          receipt_url: item.receiptUrl,
          is_physical: item.isPhysical,
          receipt_type: item.receiptType,
          physical_receipt_received: item.physicalReceiptReceived,
          physical_receipt_received_at: item.physicalReceiptReceivedAt,
          physical_receipt_received_by: item.physicalReceiptReceivedBy,
          payment_method: item.paymentMethod,
          payment_account_info: item.paymentAccountInfo,
          notes: item.notes,
          status: item.status,
          reviewed_by: item.reviewedBy,
          reviewed_at: item.reviewedAt,
          created_at: item.createdAt,
          updated_at: item.updatedAt
        };
        await safeSupabaseInsert('expense_claims', [dbRecord]);
      }
      const combined = [...demoItems, ...claims];
      setClaims(combined);
      saveLocalClaims(combined);
      addNotification('已成功建立示範報銷單據！', 'success');
    } catch (e: any) {
      addNotification('建立示範資料失敗：' + (e.message || '請重試'), 'error');
    }
  };

  // Target settlement month: defaults to current month if 'all' is selected, or follows selectedMonth
  const targetSettlementMonth = selectedMonth !== 'all' ? selectedMonth : currentMonthStr;

  // Monthly Claims Stats for CURRENT USER (採月結制，統計該月之報銷金額)
  const myMonthlyStats = useMemo(() => {
    // All claims for this user
    const myAllClaims = accessibleClaims.filter(isOwnClaim);

    // Filter by target settlement month
    const myTargetMonthClaims = myAllClaims.filter(c => {
      const m = getNormalizedMonth(c.createdAt);
      return m === targetSettlementMonth;
    });

    const approved = myTargetMonthClaims.filter(c => c.status === 'approved' || c.status === 'claimed');
    const approvedAmount = approved.reduce((sum, c) => sum + c.amount, 0);

    const pending = myTargetMonthClaims.filter(c => c.status === 'pending');
    const pendingAmount = pending.reduce((sum, c) => sum + c.amount, 0);

    const rejected = myTargetMonthClaims.filter(c => c.status === 'rejected');
    const rejectedAmount = rejected.reduce((sum, c) => sum + c.amount, 0);

    const totalSubmittedAmount = approvedAmount + pendingAmount;
    const physicalCount = myTargetMonthClaims.filter(c => c.isPhysical).length;
    const electronicCount = myTargetMonthClaims.filter(c => !c.isPhysical).length;

    // Current calendar month stats (in case target is a past month)
    const myCurrentMonthClaims = myAllClaims.filter(c => getNormalizedMonth(c.createdAt) === currentMonthStr);
    const currentMonthApprovedAmount = myCurrentMonthClaims
      .filter(c => c.status === 'approved' || c.status === 'claimed')
      .reduce((sum, c) => sum + c.amount, 0);
    const currentMonthPendingAmount = myCurrentMonthClaims
      .filter(c => c.status === 'pending')
      .reduce((sum, c) => sum + c.amount, 0);

    return {
      targetMonth: targetSettlementMonth,
      isCurrentMonth: targetSettlementMonth === currentMonthStr,
      claims: myTargetMonthClaims,
      totalCount: myTargetMonthClaims.length,
      approvedClaims: approved,
      approvedAmount,
      approvedCount: approved.length,
      pendingClaims: pending,
      pendingAmount,
      pendingCount: pending.length,
      rejectedClaims: rejected,
      rejectedAmount,
      rejectedCount: rejected.length,
      totalSubmittedAmount,
      physicalCount,
      electronicCount,
      currentMonthApprovedAmount,
      currentMonthPendingAmount,
      currentMonthTotalAmount: currentMonthApprovedAmount + currentMonthPendingAmount
    };
  }, [accessibleClaims, isOwnClaim, targetSettlementMonth, currentMonthStr]);

  // All Staff Monthly Claims Stats (for Master / HQ Admin / Branch Admin)
  const allStaffMonthlyStats = useMemo(() => {
    const monthClaims = accessibleClaims.filter(c => getNormalizedMonth(c.createdAt) === targetSettlementMonth);

    const approved = monthClaims.filter(c => c.status === 'approved' || c.status === 'claimed');
    const approvedAmount = approved.reduce((sum, c) => sum + c.amount, 0);

    const pending = monthClaims.filter(c => c.status === 'pending');
    const pendingAmount = pending.reduce((sum, c) => sum + c.amount, 0);

    const rejected = monthClaims.filter(c => c.status === 'rejected');
    const rejectedAmount = rejected.reduce((sum, c) => sum + c.amount, 0);

    const totalAmount = approvedAmount + pendingAmount;

    // Group by tutor / applicant for Master breakdown
    const tutorMap = new Map<string, {
      applicantId: string;
      applicantName: string;
      branchId: string;
      approvedAmount: number;
      approvedCount: number;
      pendingAmount: number;
      pendingCount: number;
      totalAmount: number;
      totalCount: number;
      physicalCount: number;
      electronicCount: number;
      claims: ExpenseClaim[];
    }>();

    monthClaims.forEach(c => {
      const key = c.applicantId || c.applicantName || 'unknown';
      const existing = tutorMap.get(key) || {
        applicantId: c.applicantId || key,
        applicantName: c.applicantName || '未知申請人',
        branchId: c.branchId || 'main',
        approvedAmount: 0,
        approvedCount: 0,
        pendingAmount: 0,
        pendingCount: 0,
        totalAmount: 0,
        totalCount: 0,
        physicalCount: 0,
        electronicCount: 0,
        claims: []
      };

      existing.claims.push(c);
      existing.totalCount += 1;
      existing.totalAmount += c.amount;
      if (c.isPhysical) existing.physicalCount += 1;
      else existing.electronicCount += 1;

      if (c.status === 'approved' || c.status === 'claimed') {
        existing.approvedAmount += c.amount;
        existing.approvedCount += 1;
      } else if (c.status === 'pending') {
        existing.pendingAmount += c.amount;
        existing.pendingCount += 1;
      }

      tutorMap.set(key, existing);
    });

    const tutorBreakdown = Array.from(tutorMap.values()).sort((a, b) => b.totalAmount - a.totalAmount);

    return {
      monthClaims,
      approvedAmount,
      approvedCount: approved.length,
      pendingAmount,
      pendingCount: pending.length,
      rejectedAmount,
      rejectedCount: rejected.length,
      totalAmount,
      totalCount: monthClaims.length,
      tutorBreakdown
    };
  }, [accessibleClaims, targetSettlementMonth]);

  // Overall Historical Statistics
  const stats = useMemo(() => {
    const totalClaimedAmount = accessibleClaims
      .filter(c => c.status === 'claimed')
      .reduce((sum, c) => sum + c.amount, 0);

    const pendingReviewList = accessibleClaims.filter(c => c.status === 'pending');
    const pendingReviewCount = pendingReviewList.length;
    const pendingReviewAmount = pendingReviewList.reduce((sum, c) => sum + c.amount, 0);

    const approvedList = accessibleClaims.filter(c => c.status === 'approved');
    const approvedCount = approvedList.length;
    const approvedAmount = approvedList.reduce((sum, c) => sum + c.amount, 0);

    const myPendingCount = accessibleClaims.filter(c => isOwnClaim(c) && c.status === 'pending').length;

    return {
      totalClaimedAmount,
      pendingReviewCount,
      pendingReviewAmount,
      approvedCount,
      approvedAmount,
      myPendingCount
    };
  }, [accessibleClaims, isOwnClaim]);

  const getBranchName = (bId: string) => {
    const b = branches.find(branch => branch.id === bId);
    return b ? b.name : bId;
  };

  const getStatusBadge = (status: ExpenseClaimStatus) => {
    switch (status) {
      case 'pending':
        return (
          <span className="px-2.5 py-1 bg-amber-500/10 text-amber-600 dark:text-amber-400 border border-amber-500/20 rounded-full font-black text-[10px] flex items-center gap-1 shrink-0">
            <Clock className="w-3 h-3" />
            <span>待 Master 審核</span>
          </span>
        );
      case 'approved':
      case 'claimed':
        return (
          <span className="px-2.5 py-1 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border border-emerald-500/20 rounded-full font-black text-[10px] flex items-center gap-1 shrink-0">
            <CheckCircle2 className="w-3 h-3" />
            <span>已核准 (併入月薪發放)</span>
          </span>
        );
      case 'rejected':
        return (
          <span className="px-2.5 py-1 bg-rose-500/10 text-rose-600 dark:text-rose-400 border border-rose-500/20 rounded-full font-black text-[10px] flex items-center gap-1 shrink-0">
            <XCircle className="w-3 h-3" />
            <span>已拒絕</span>
          </span>
        );
    }
  };

  return (
    <div className="space-y-6 pb-12 animate-in fade-in">
      
      {/* Header & Main Banner */}
      <div className="bg-gradient-to-r from-teal-900 via-emerald-800 to-gray-900 text-white rounded-3xl p-6 sm:p-8 shadow-xl relative overflow-hidden">
        <div className="absolute right-0 top-0 bottom-0 w-1/3 bg-white/5 skew-x-12 pointer-events-none" />
        <div className="relative z-10 space-y-3 max-w-3xl">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <div className="w-12 h-12 rounded-2xl bg-emerald-500/20 border border-emerald-400/30 flex items-center justify-center backdrop-blur-md shadow-inner">
                <Receipt className="w-6 h-6 text-emerald-300" />
              </div>
              <div>
                <h1 className="text-xl sm:text-2xl font-black tracking-tight text-white flex items-center gap-2">
                  <span>費用報銷系統</span>
                  <span className="text-xs font-black bg-emerald-500 text-gray-950 px-2 py-0.5 rounded-full uppercase">
                    支援電子單 / 實體單
                  </span>
                </h1>
                <p className="text-xs text-emerald-100/80 font-bold mt-0.5">
                  支援電子發票與實體紙本單據報銷，經 Master 審核批准後自動併入【月度薪資與打卡審計】隨同月薪發放
                </p>
              </div>
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => loadData(true)}
                className="p-2.5 bg-white/10 hover:bg-white/20 text-white rounded-xl backdrop-blur-sm transition-all"
                title="重新整理數據"
              >
                <RefreshCw className={`w-4 h-4 ${isSyncing ? 'animate-spin' : ''}`} />
              </button>
              <button
                type="button"
                onClick={() => {
                  resetForm();
                  setIsSubmitModalOpen(true);
                }}
                className="px-5 py-2.5 bg-emerald-400 hover:bg-emerald-300 text-gray-950 font-black text-xs rounded-xl shadow-lg hover:shadow-emerald-500/20 transition-all flex items-center gap-2 transform active:scale-95"
              >
                <Plus className="w-4 h-4" />
                <span>申請費用報銷</span>
              </button>
            </div>
          </div>

          <div className="bg-white/10 backdrop-blur-md border border-white/10 rounded-2xl p-3 text-xs text-emerald-50/90 font-medium flex items-start gap-2.5">
            <AlertCircle className="w-4 h-4 text-emerald-300 shrink-0 mt-0.5" />
            <div className="space-y-0.5">
              <span><strong>實體單據報銷流程：</strong> 申請時勾選「實體單」並拍照存檔 ➔ 系統產生專屬報銷編號 ➔ 導師列印 PDF 並連同實體單正本交給校務處 Admin ➔ Master 批准後併入月薪發放。</span>
            </div>
          </div>
        </div>
      </div>

      {/* 🧭 Primary Navigation Tabs: Master 全部申請總表 / 待審核 / 我的報銷 / 月結薪資 */}
      <div className="bg-white dark:bg-dark-card border border-gray-100 dark:border-dark-border rounded-2xl p-1.5 shadow-sm flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 overflow-x-auto w-full sm:w-auto">
          {/* Master All Claims Tab */}
          <button
            type="button"
            onClick={() => {
              setActiveTab('masterAll');
              setSelectedStatus('all');
            }}
            className={`px-4 py-2.5 rounded-xl font-black text-xs transition-all flex items-center gap-2 whitespace-nowrap ${
              activeTab === 'masterAll'
                ? 'bg-gradient-to-r from-emerald-600 to-teal-700 text-white shadow-md'
                : 'text-gray-600 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-dark-bg'
            }`}
          >
            <ShieldCheck className="w-4 h-4 text-emerald-300" />
            <span>📋 全部 Claim 錢申請 (Master 總表)</span>
            <span className={`px-2 py-0.5 rounded-full text-[10px] font-black ${
              activeTab === 'masterAll' ? 'bg-white/20 text-white' : 'bg-gray-100 dark:bg-dark-bg text-gray-700 dark:text-gray-300'
            }`}>
              {accessibleClaims.length}
            </span>
          </button>

          {/* Pending Master Review Tab */}
          <button
            type="button"
            onClick={() => {
              setActiveTab('pendingReview');
              setSelectedStatus('pending');
            }}
            className={`px-4 py-2.5 rounded-xl font-black text-xs transition-all flex items-center gap-2 whitespace-nowrap ${
              activeTab === 'pendingReview'
                ? 'bg-amber-500 text-white shadow-md'
                : 'text-gray-600 dark:text-gray-300 hover:bg-amber-50 dark:hover:bg-dark-bg'
            }`}
          >
            <Clock className="w-4 h-4" />
            <span>⏳ 待 Master 審核</span>
            {masterOverviewStats.pendingCount > 0 && (
              <span className={`px-2 py-0.5 rounded-full text-[10px] font-black ${
                activeTab === 'pendingReview' ? 'bg-white/25 text-white' : 'bg-amber-100 text-amber-800 dark:bg-amber-900/60 dark:text-amber-200'
              }`}>
                {masterOverviewStats.pendingCount}
              </span>
            )}
          </button>

          {/* My Claims Tab */}
          <button
            type="button"
            onClick={() => {
              setActiveTab('myClaims');
              setSelectedStatus('all');
            }}
            className={`px-4 py-2.5 rounded-xl font-black text-xs transition-all flex items-center gap-2 whitespace-nowrap ${
              activeTab === 'myClaims'
                ? 'bg-brand-blue text-white shadow-md'
                : 'text-gray-600 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-dark-bg'
            }`}
          >
            <User className="w-4 h-4" />
            <span>👤 我的報銷申請</span>
            <span className={`px-2 py-0.5 rounded-full text-[10px] font-black ${
              activeTab === 'myClaims' ? 'bg-white/20 text-white' : 'bg-gray-100 dark:bg-dark-bg text-gray-700 dark:text-gray-300'
            }`}>
              {accessibleClaims.filter(isOwnClaim).length}
            </span>
          </button>

          {/* Monthly Payroll Settlement Tab */}
          <button
            type="button"
            onClick={() => setActiveTab('monthlySettlement')}
            className={`px-4 py-2.5 rounded-xl font-black text-xs transition-all flex items-center gap-2 whitespace-nowrap ${
              activeTab === 'monthlySettlement'
                ? 'bg-purple-600 text-white shadow-md'
                : 'text-gray-600 dark:text-gray-300 hover:bg-purple-50 dark:hover:bg-dark-bg'
            }`}
          >
            <Calendar className="w-4 h-4" />
            <span>📊 月結薪資匯總</span>
            <span className={`px-2 py-0.5 rounded-full text-[10px] font-black ${
              activeTab === 'monthlySettlement' ? 'bg-white/20 text-white' : 'bg-purple-100 text-purple-800 dark:bg-purple-900/60 dark:text-purple-200'
            }`}>
              {targetSettlementMonth}
            </span>
          </button>
        </div>

        <div className="flex items-center gap-2 px-2 text-xs font-bold text-gray-500">
          <span className="hidden md:inline">結算週期：</span>
          <span className="px-2.5 py-1 bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border border-emerald-500/20 rounded-xl font-mono text-[11px] font-black">
            {targetSettlementMonth}
          </span>
        </div>
      </div>

      {/* 🌟 View 1: Master Institution Overview Board (when in masterAll or pendingReview) */}
      {(activeTab === 'masterAll' || activeTab === 'pendingReview') && (
        <div className="bg-white dark:bg-dark-card border border-emerald-500/30 dark:border-emerald-500/20 rounded-3xl p-5 sm:p-6 shadow-md space-y-4 relative overflow-hidden">
          <div className="absolute top-0 right-0 -mt-8 -mr-8 w-40 h-40 bg-gradient-to-br from-emerald-500/10 to-teal-500/5 rounded-full blur-2xl pointer-events-none" />

          {/* Master Board Header */}
          <div className="flex flex-wrap items-center justify-between gap-3 relative z-10 border-b border-gray-100 dark:border-dark-border pb-3.5">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-2xl bg-emerald-500/15 dark:bg-emerald-950/40 text-emerald-600 dark:text-emerald-400 flex items-center justify-center font-black shrink-0 shadow-inner">
                <ShieldCheck className="w-5 h-5 text-emerald-600 dark:text-emerald-400" />
              </div>
              <div>
                <div className="flex items-center gap-2 flex-wrap">
                  <h2 className="text-base sm:text-lg font-black text-gray-900 dark:text-white flex items-center gap-1.5">
                    <span>全校費用報銷 Master 總管監控看板</span>
                  </h2>
                  <span className="px-2.5 py-0.5 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border border-emerald-500/20 text-[10px] font-black rounded-full">
                    {activeTab === 'pendingReview' ? '待審核隊列' : '全體申請總覽'}
                  </span>
                </div>
                <p className="text-xs text-gray-500 dark:text-gray-400 font-medium mt-0.5">
                  集中審核與管理全校所有導師與分校之電子及實體單據報銷，核准後自動併入【月度薪資與打卡審計】隨月薪結算發放。
                </p>
              </div>
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setActiveTab('monthlySettlement')}
                className="px-3.5 py-1.5 bg-emerald-50 hover:bg-emerald-100 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 font-bold text-xs rounded-xl transition-all flex items-center gap-1.5"
                title="查看各導師當月月結清單"
              >
                <Users className="w-3.5 h-3.5" />
                <span>各導師月結清單 ({allStaffMonthlyStats.tutorBreakdown.length}位)</span>
              </button>
            </div>
          </div>

          {/* 5 Master Panorama Metric Cards */}
          <div className="grid grid-cols-2 sm:grid-cols-5 gap-3 relative z-10">
            {/* Total All Claims */}
            <div className="bg-gray-50/80 dark:bg-dark-bg/60 border border-gray-200/80 dark:border-dark-border p-3.5 rounded-2xl">
              <div className="text-[10px] font-black text-gray-500 uppercase tracking-wider flex items-center gap-1 mb-1">
                <Receipt className="w-3 h-3 text-brand-blue" />
                <span>全體申請總額</span>
              </div>
              <div className="text-lg sm:text-xl font-black text-gray-900 dark:text-white font-mono">
                HK$ {formatMoney(masterOverviewStats.totalAmount)}
              </div>
              <div className="text-[10px] text-gray-400 font-bold mt-1">
                歷史/篩選共 {masterOverviewStats.totalCount} 筆
              </div>
            </div>

            {/* Pending Master Review */}
            <div className="bg-amber-50/80 dark:bg-amber-950/20 border border-amber-300/80 dark:border-amber-900/40 p-3.5 rounded-2xl">
              <div className="text-[10px] font-black text-amber-700 dark:text-amber-300 uppercase tracking-wider flex items-center gap-1 mb-1">
                <Clock className="w-3 h-3 text-amber-500" />
                <span>待 Master 審核</span>
              </div>
              <div className="text-lg sm:text-xl font-black text-amber-600 dark:text-amber-400 font-mono">
                HK$ {formatMoney(masterOverviewStats.pendingAmount)}
              </div>
              <div className="text-[10px] text-amber-700/80 dark:text-amber-300/80 font-bold mt-1">
                共 {masterOverviewStats.pendingCount} 筆待審批
              </div>
            </div>

            {/* Approved & Settled */}
            <div className="bg-emerald-50/80 dark:bg-emerald-950/20 border border-emerald-300/80 dark:border-emerald-900/40 p-3.5 rounded-2xl">
              <div className="text-[10px] font-black text-emerald-700 dark:text-emerald-300 uppercase tracking-wider flex items-center gap-1 mb-1">
                <CheckCircle2 className="w-3 h-3 text-emerald-600" />
                <span>已核准隨薪發放</span>
              </div>
              <div className="text-lg sm:text-xl font-black text-emerald-600 dark:text-emerald-400 font-mono">
                HK$ {formatMoney(masterOverviewStats.approvedAmount)}
              </div>
              <div className="text-[10px] text-emerald-700/80 dark:text-emerald-300/80 font-bold mt-1">
                共 {masterOverviewStats.approvedCount} 筆已併入月薪
              </div>
            </div>

            {/* Physical Receipts Pending Handover */}
            <div className="bg-sky-50/80 dark:bg-sky-950/20 border border-sky-300/80 dark:border-sky-900/40 p-3.5 rounded-2xl">
              <div className="text-[10px] font-black text-sky-700 dark:text-sky-300 uppercase tracking-wider flex items-center gap-1 mb-1">
                <FileCheck className="w-3 h-3 text-sky-600" />
                <span>實體單待交正本</span>
              </div>
              <div className="text-lg sm:text-xl font-black text-sky-700 dark:text-sky-300 font-mono">
                {masterOverviewStats.physicalPendingReceiptCount} <span className="text-xs font-normal">份</span>
              </div>
              <div className="text-[10px] text-sky-700/80 dark:text-sky-300/80 font-bold mt-1">
                待導師遞交紙本發票
              </div>
            </div>

            {/* Active Staff Count */}
            <div className="bg-purple-50/80 dark:bg-purple-950/20 border border-purple-300/80 dark:border-purple-900/40 p-3.5 rounded-2xl">
              <div className="text-[10px] font-black text-purple-700 dark:text-purple-300 uppercase tracking-wider flex items-center gap-1 mb-1">
                <Users className="w-3 h-3 text-purple-600" />
                <span>申報導師/員工</span>
              </div>
              <div className="text-lg sm:text-xl font-black text-purple-700 dark:text-purple-300 font-mono">
                {masterOverviewStats.uniqueApplicantsCount} <span className="text-xs font-normal">位</span>
              </div>
              <div className="text-[10px] text-purple-700/80 dark:text-purple-300/80 font-bold mt-1">
                涵蓋全部分校導師
              </div>
            </div>
          </div>
        </div>
      )}

      {/* 👤 View 2: Personal Monthly Settlement Board (when in myClaims) */}
      {activeTab === 'myClaims' && (
        <div className="bg-white dark:bg-dark-card border border-emerald-500/30 dark:border-emerald-500/20 rounded-3xl p-5 sm:p-6 shadow-md space-y-4 relative overflow-hidden">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-gray-100 dark:border-dark-border pb-3.5">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-2xl bg-emerald-500/10 dark:bg-emerald-950/40 text-emerald-600 dark:text-emerald-400 flex items-center justify-center font-black shrink-0">
                <User className="w-5 h-5" />
              </div>
              <div>
                <h2 className="text-base sm:text-lg font-black text-gray-900 dark:text-white flex items-center gap-1.5">
                  <span>{currentUser.fullName || currentUser.username || '用戶'} • 個人報銷月結看板</span>
                </h2>
                <p className="text-xs text-gray-500 dark:text-gray-400 font-medium mt-0.5">
                  費用報銷採月結制：凡獲批准之報銷單，將自動併入【月度薪資與打卡審計】隨同月薪一同出糧發放。
                </p>
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div className="bg-emerald-50/70 dark:bg-emerald-950/30 border border-emerald-300/80 dark:border-emerald-900/40 p-4 rounded-2xl">
              <span className="text-[11px] font-black text-emerald-700 dark:text-emerald-300 uppercase tracking-wider block mb-1">
                當月已核准 (隨月薪出糧)
              </span>
              <div className="text-2xl font-black text-emerald-700 dark:text-emerald-300 font-mono">
                HK$ {formatMoney(myMonthlyStats.approvedAmount)}
              </div>
              <div className="text-[11px] text-emerald-800/80 font-bold mt-1">
                共 {myMonthlyStats.approvedCount} 筆經核准
              </div>
            </div>

            <div className="bg-amber-50/70 dark:bg-amber-950/30 border border-amber-300/80 dark:border-amber-900/40 p-4 rounded-2xl">
              <span className="text-[11px] font-black text-amber-700 dark:text-amber-300 uppercase tracking-wider block mb-1">
                當月審核中 (待 Master 批准)
              </span>
              <div className="text-2xl font-black text-amber-600 dark:text-amber-400 font-mono">
                HK$ {formatMoney(myMonthlyStats.pendingAmount)}
              </div>
              <div className="text-[11px] text-amber-800/80 font-bold mt-1">
                共 {myMonthlyStats.pendingCount} 筆等待審核
              </div>
            </div>

            <div className="bg-blue-50/70 dark:bg-blue-950/30 border border-blue-300/80 dark:border-blue-900/40 p-4 rounded-2xl">
              <span className="text-[11px] font-black text-blue-700 dark:text-blue-300 uppercase tracking-wider block mb-1">
                當月申報總額 (月度合計)
              </span>
              <div className="text-2xl font-black text-gray-900 dark:text-white font-mono">
                HK$ {formatMoney(myMonthlyStats.totalSubmittedAmount)}
              </div>
              <div className="text-[11px] text-gray-500 font-bold mt-1">
                實體: {myMonthlyStats.physicalCount} 筆 | 電子: {myMonthlyStats.electronicCount} 筆
              </div>
            </div>
          </div>
        </div>
      )}

      {/* 📊 View 3: Monthly Breakdown Table (when in monthlySettlement) */}
      {activeTab === 'monthlySettlement' && (
        <div className="bg-white dark:bg-dark-card border border-purple-500/30 dark:border-purple-500/20 rounded-3xl p-5 sm:p-6 shadow-md space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-gray-100 dark:border-dark-border pb-3.5">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-2xl bg-purple-500/10 text-purple-600 flex items-center justify-center font-black">
                <Calendar className="w-5 h-5" />
              </div>
              <div>
                <h3 className="text-base sm:text-lg font-black text-gray-900 dark:text-white">
                  各導師【{targetSettlementMonth}】月結報銷薪資發放清單 (共 {allStaffMonthlyStats.tutorBreakdown.length} 位)
                </h3>
                <p className="text-xs text-gray-500 font-medium">
                  全校月結總申報 HK$ {formatMoney(allStaffMonthlyStats.totalAmount)}，已核准隨月薪發放 HK$ {formatMoney(allStaffMonthlyStats.approvedAmount)}。
                </p>
              </div>
            </div>

            <div className="flex items-center gap-2">
              <select
                value={selectedMonth}
                onChange={(e) => setSelectedMonth(e.target.value)}
                className="px-3 py-1.5 bg-gray-50 dark:bg-dark-bg border border-gray-200 dark:border-dark-border rounded-xl text-xs font-bold"
              >
                <option value="all">所有月份</option>
                {availableMonths.map((m, idx) => (
                  <option key={`m-opt-settle-${m}-${idx}`} value={m}>📅 {m}</option>
                ))}
              </select>
            </div>
          </div>

          {allStaffMonthlyStats.tutorBreakdown.length === 0 ? (
            <p className="text-xs text-gray-400 py-8 text-center">本月尚無任何導師提交報銷申請</p>
          ) : (
            <div className="overflow-x-auto rounded-xl border border-gray-200 dark:border-dark-border">
              <table className="w-full text-left text-xs border-collapse">
                <thead>
                  <tr className="bg-gray-100/80 dark:bg-dark-bg text-[11px] font-black text-gray-700 dark:text-gray-300 border-b border-gray-200">
                    <th className="p-3">申請人 / 導師</th>
                    <th className="p-3">所屬分校</th>
                    <th className="p-3 text-right">已核准 (隨月薪發放)</th>
                    <th className="p-3 text-right">待審核金額</th>
                    <th className="p-3 text-right">本月申報總額</th>
                    <th className="p-3 text-center">單據形式</th>
                    <th className="p-3 text-center">操作</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100 dark:divide-dark-border">
                  {allStaffMonthlyStats.tutorBreakdown.map((t, idx) => (
                    <tr key={`tutor-settle-${t.applicantId}-${idx}`} className="hover:bg-gray-50 dark:hover:bg-dark-bg/60">
                      <td className="p-3 font-bold text-gray-900 dark:text-white">{t.applicantName}</td>
                      <td className="p-3 text-gray-500">{getBranchName(t.branchId)}</td>
                      <td className="p-3 text-right font-black text-emerald-600 font-mono">HK$ {formatMoney(t.approvedAmount)} ({t.approvedCount}筆)</td>
                      <td className="p-3 text-right font-black text-amber-500 font-mono">HK$ {formatMoney(t.pendingAmount)} ({t.pendingCount}筆)</td>
                      <td className="p-3 text-right font-black text-gray-900 dark:text-white font-mono">HK$ {formatMoney(t.totalAmount)} ({t.totalCount}筆)</td>
                      <td className="p-3 text-center text-[10px] text-gray-500">實體 {t.physicalCount} / 電子 {t.electronicCount}</td>
                      <td className="p-3 text-center">
                        <button
                          type="button"
                          onClick={() => {
                            setSelectedApplicant(t.applicantId);
                            setActiveTab('masterAll');
                          }}
                          className="px-2.5 py-1 bg-emerald-50 hover:bg-emerald-100 text-emerald-700 rounded-lg text-[10px] font-bold"
                        >
                          查看所有單據
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* Filter and Control Bar */}
      <div className="bg-white dark:bg-dark-card border border-gray-100 dark:border-dark-border rounded-2xl p-4 shadow-sm space-y-3">
        {/* Top Line: Search & Dropdowns */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          
          <div className="relative flex-1 min-w-[200px]">
            <Search className="w-4 h-4 text-gray-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="搜尋報銷事由、申請人或報銷編號..."
              className="w-full pl-9 pr-3 py-2 bg-gray-50 dark:bg-dark-bg border border-gray-200 dark:border-dark-border rounded-xl text-xs font-bold outline-none focus:ring-2 focus:ring-emerald-500"
            />
            {searchQuery && (
              <button
                onClick={() => setSearchQuery('')}
                className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600 text-xs font-bold"
              >
                ✕
              </button>
            )}
          </div>

          <div className="flex items-center gap-2 overflow-x-auto">
            {/* Month Filter */}
            <select
              value={selectedMonth}
              onChange={(e) => setSelectedMonth(e.target.value)}
              className="px-3 py-2 bg-gray-50 dark:bg-dark-bg border border-gray-200 dark:border-dark-border rounded-xl text-xs font-bold text-gray-700 dark:text-gray-200 outline-none focus:ring-2 focus:ring-emerald-500"
              title="篩選報銷月份"
            >
              <option value="all">所有月份</option>
              {availableMonths.map((m, idx) => (
                <option key={`month-opt-${m}-${idx}`} value={m}>
                  📅 {m} {m === currentMonthStr ? '(本月)' : ''}
                </option>
              ))}
            </select>

            {/* Receipt Type Filter */}
            <select
              value={selectedReceiptType}
              onChange={(e) => setSelectedReceiptType(e.target.value)}
              className="px-3 py-2 bg-gray-50 dark:bg-dark-bg border border-gray-200 dark:border-dark-border rounded-xl text-xs font-bold text-gray-700 dark:text-gray-200 outline-none focus:ring-2 focus:ring-emerald-500"
            >
              <option value="all">所有單據形式</option>
              <option value="physical">📄 實體單據 (需交紙本)</option>
              <option value="electronic">📱 電子單據 (電子發票)</option>
            </select>

            {/* Category Filter */}
            <select
              value={selectedCategory}
              onChange={(e) => setSelectedCategory(e.target.value)}
              className="px-3 py-2 bg-gray-50 dark:bg-dark-bg border border-gray-200 dark:border-dark-border rounded-xl text-xs font-bold text-gray-700 dark:text-gray-200 outline-none focus:ring-2 focus:ring-emerald-500"
            >
              <option value="all">所有類別</option>
              {CATEGORY_OPTIONS.map((cat, idx) => (
                <option key={`cat-opt-${cat}-${idx}`} value={cat}>{cat}</option>
              ))}
            </select>

            {/* Branch Filter (Master View) */}
            {isMaster && (
              <select
                value={selectedBranchId}
                onChange={(e) => setSelectedBranchId(e.target.value)}
                className="px-3 py-2 bg-gray-50 dark:bg-dark-bg border border-gray-200 dark:border-dark-border rounded-xl text-xs font-bold text-gray-700 dark:text-gray-200 outline-none focus:ring-2 focus:ring-emerald-500"
              >
                <option value="all">所有分校</option>
                {branches.map((b, idx) => (
                  <option key={`branch-opt-${b.id || idx}-${idx}`} value={b.id}>{b.name}</option>
                ))}
              </select>
            )}

            {/* Applicant Filter (Master & Admin View) */}
            {(isMaster || isHQAdmin) && (
              <select
                value={selectedApplicant}
                onChange={(e) => setSelectedApplicant(e.target.value)}
                className="px-3 py-2 bg-gray-50 dark:bg-dark-bg border border-gray-200 dark:border-dark-border rounded-xl text-xs font-bold text-gray-700 dark:text-gray-200 outline-none focus:ring-2 focus:ring-emerald-500"
                title="按導師 / 申請人篩選"
              >
                <option value="all">所有申請導師 ({availableApplicants.length}位)</option>
                {availableApplicants.map((app, idx) => (
                  <option key={`app-opt-${app.id}-${idx}`} value={app.id}>
                    👤 {app.name} ({app.count}筆)
                  </option>
                ))}
              </select>
            )}

            {/* Sort Field & Order */}
            <div className="flex items-center gap-1 bg-gray-50 dark:bg-dark-bg border border-gray-200 dark:border-dark-border rounded-xl px-2 py-1">
              <span className="text-[10px] text-gray-400 font-bold hidden sm:inline">排序:</span>
              <select
                value={sortField}
                onChange={(e) => setSortField(e.target.value as any)}
                className="bg-transparent text-xs font-bold text-gray-700 dark:text-gray-200 outline-none cursor-pointer"
              >
                <option value="createdAt">申請時間</option>
                <option value="amount">金額</option>
                <option value="applicantName">申請人</option>
                <option value="status">狀態</option>
              </select>
              <button
                type="button"
                onClick={() => setSortOrder(prev => prev === 'asc' ? 'desc' : 'asc')}
                className="p-1 hover:bg-gray-200 dark:hover:bg-dark-border rounded text-gray-600 dark:text-gray-300 text-xs font-bold"
                title={sortOrder === 'desc' ? "切換為升序" : "切換為降序"}
              >
                {sortOrder === 'desc' ? '↓' : '↑'}
              </button>
            </div>

            {/* Master View Mode Toggle: Table vs Cards */}
            <div className="flex items-center bg-gray-100 dark:bg-dark-bg p-1 rounded-xl border border-gray-200 dark:border-dark-border">
              <button
                type="button"
                onClick={() => setMasterViewMode('table')}
                className={`px-2.5 py-1 rounded-lg text-xs font-black transition-all flex items-center gap-1 ${
                  masterViewMode === 'table'
                    ? 'bg-white dark:bg-dark-card text-emerald-700 dark:text-emerald-300 shadow-2xs'
                    : 'text-gray-500 hover:text-gray-700'
                }`}
                title="Master 總表表格模式"
              >
                <LayoutList className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">總表</span>
              </button>
              <button
                type="button"
                onClick={() => setMasterViewMode('cards')}
                className={`px-2.5 py-1 rounded-lg text-xs font-black transition-all flex items-center gap-1 ${
                  masterViewMode === 'cards'
                    ? 'bg-white dark:bg-dark-card text-emerald-700 dark:text-emerald-300 shadow-2xs'
                    : 'text-gray-500 hover:text-gray-700'
                }`}
                title="卡片磁貼模式"
              >
                <Grid className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">卡片</span>
              </button>
            </div>

            {/* Accounting Exports */}
            <div className="flex items-center gap-1.5 border-l border-gray-200 dark:border-dark-border pl-2 shrink-0">
              {/* Master: One-Click Download Merged All Claim PDFs for the Month */}
              {isMaster && (
                <button
                  type="button"
                  onClick={handleExportAllMonthlyClaimPDFs}
                  disabled={isExportingAllPDFs || isExportingPDF}
                  className="px-3 py-2 bg-gradient-to-r from-amber-500 to-orange-500 hover:from-amber-600 hover:to-orange-600 text-white font-black text-xs rounded-xl shadow-xs transition-all flex items-center gap-1.5 disabled:opacity-50"
                  title={`一鍵合併下載 ${selectedMonth === 'all' ? currentMonthStr : selectedMonth} 月度所有員工之報銷單為單一完整 PDF 檔案`}
                >
                  {isExportingAllPDFs ? (
                    <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Download className="w-3.5 h-3.5" />
                  )}
                  <span>
                    {isExportingAllPDFs && bulkExportProgress
                      ? `合併中 (${bulkExportProgress.current}/${bulkExportProgress.total})...`
                      : `一鍵合併下載${selectedMonth === 'all' ? '本月' : selectedMonth}全員報銷單 (PDF)`}
                  </span>
                </button>
              )}

              <button
                type="button"
                onClick={handleExportBatchPDF}
                disabled={isExportingPDF || isExportingAllPDFs || filteredClaims.length === 0}
                className="px-3 py-2 bg-blue-50 hover:bg-blue-100 text-brand-blue dark:bg-blue-950/40 dark:text-blue-300 font-black text-xs rounded-xl transition-all flex items-center gap-1.5 disabled:opacity-50"
                title="匯出符合目前條件的會計報銷總表 (PDF)"
              >
                <FileDown className="w-3.5 h-3.5" />
                <span>報銷總表 (PDF)</span>
              </button>

              <button
                type="button"
                onClick={handleExportExcel}
                disabled={filteredClaims.length === 0 || isExportingAllPDFs}
                className="px-3 py-2 bg-emerald-50 hover:bg-emerald-100 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300 font-black text-xs rounded-xl transition-all flex items-center gap-1.5 disabled:opacity-50"
                title="匯出 Excel 試算表清單"
              >
                <FileSpreadsheet className="w-3.5 h-3.5" />
                <span>Excel 匯出</span>
              </button>
            </div>
          </div>
        </div>

        {/* Monthly Settlement Notice Banner */}
        <div className="flex items-center justify-between flex-wrap gap-2 text-xs bg-emerald-50/70 dark:bg-emerald-950/30 border border-emerald-200/60 dark:border-emerald-900/40 px-3.5 py-2 rounded-xl">
          <div className="flex items-center gap-2">
            <Calendar className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
            <span className="text-gray-700 dark:text-gray-300">
              <strong>月結檢視期：</strong>
              <span className="font-bold text-emerald-700 dark:text-emerald-300">【{targetSettlementMonth}】</span>
              {targetSettlementMonth === currentMonthStr ? (
                <span className="text-[10px] bg-emerald-100 text-emerald-800 dark:bg-emerald-900 dark:text-emerald-200 font-black px-1.5 py-0.5 rounded ml-1">
                  當前月結期
                </span>
              ) : (
                <span className="text-[10px] bg-gray-100 text-gray-700 dark:bg-gray-800 dark:text-gray-300 font-black px-1.5 py-0.5 rounded ml-1">
                  歷史月份
                </span>
              )}
            </span>
          </div>
          <div className="flex items-center gap-2 font-bold text-gray-600 dark:text-gray-400 text-xs">
            <span>您的當月報銷總額：</span>
            <span className="text-gray-950 dark:text-white font-black font-mono">
              HK$ {formatMoney(myMonthlyStats.totalSubmittedAmount)}
            </span>
            <span className="text-gray-300 dark:text-gray-600">|</span>
            <span>已核准隨月薪發放：</span>
            <span className="text-emerald-600 dark:text-emerald-400 font-black font-mono">
              HK$ {formatMoney(myMonthlyStats.approvedAmount)}
            </span>
            {myMonthlyStats.pendingAmount > 0 && (
              <>
                <span className="text-gray-300 dark:text-gray-600">|</span>
                <span>審核中：</span>
                <span className="text-amber-500 font-black font-mono">
                  HK$ {formatMoney(myMonthlyStats.pendingAmount)}
                </span>
              </>
            )}
          </div>
        </div>

        {/* Status Filter Tabs */}
        <div className="flex items-center gap-1.5 overflow-x-auto pt-2 border-t border-gray-100 dark:border-dark-border text-xs font-bold">
          <button
            onClick={() => setSelectedStatus('all')}
            className={`px-3.5 py-1.5 rounded-xl transition-all whitespace-nowrap ${
              selectedStatus === 'all'
                ? 'bg-gray-900 text-white dark:bg-white dark:text-gray-900 shadow-xs'
                : 'bg-gray-50 dark:bg-dark-bg text-gray-600 dark:text-gray-400 hover:bg-gray-100'
            }`}
          >
            全部單據 ({accessibleClaims.length})
          </button>
          
          <button
            onClick={() => setSelectedStatus('pending')}
            className={`px-3.5 py-1.5 rounded-xl transition-all whitespace-nowrap flex items-center gap-1.5 ${
              selectedStatus === 'pending'
                ? 'bg-amber-500 text-white shadow-xs'
                : 'bg-amber-500/10 text-amber-600 dark:text-amber-400 hover:bg-amber-500/20'
            }`}
          >
            <Clock className="w-3.5 h-3.5" />
            <span>待 Master 審核 ({accessibleClaims.filter(c => c.status === 'pending').length})</span>
          </button>

          <button
            onClick={() => setSelectedStatus('approved')}
            className={`px-3.5 py-1.5 rounded-xl transition-all whitespace-nowrap flex items-center gap-1.5 ${
              selectedStatus === 'approved'
                ? 'bg-emerald-600 text-white shadow-xs'
                : 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 hover:bg-emerald-500/20'
            }`}
          >
            <CheckCircle2 className="w-3.5 h-3.5" />
            <span>已核准 (併入月薪) ({accessibleClaims.filter(c => c.status === 'approved' || c.status === 'claimed').length})</span>
          </button>

          <button
            onClick={() => setSelectedStatus('rejected')}
            className={`px-3.5 py-1.5 rounded-xl transition-all whitespace-nowrap flex items-center gap-1.5 ${
              selectedStatus === 'rejected'
                ? 'bg-rose-600 text-white shadow-xs'
                : 'bg-rose-500/10 text-rose-600 dark:text-rose-400 hover:bg-rose-500/20'
            }`}
          >
            <XCircle className="w-3.5 h-3.5" />
            <span>已拒絕 ({accessibleClaims.filter(c => c.status === 'rejected').length})</span>
          </button>
        </div>
      </div>

      {/* Master Batch Action Toolbar (When claims are selected) */}
      {selectedClaimIds.size > 0 && (
        <div className="bg-gradient-to-r from-gray-900 to-gray-800 text-white p-3.5 sm:p-4 rounded-2xl shadow-xl border border-gray-700 flex flex-wrap items-center justify-between gap-3 animate-in fade-in slide-in-from-top-2 sticky top-4 z-30">
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded-xl bg-emerald-500/20 text-emerald-400 flex items-center justify-center font-black">
              <CheckSquare className="w-5 h-5" />
            </div>
            <div>
              <div className="text-xs font-black flex items-center gap-1.5 flex-wrap">
                <span>已勾選 <span className="text-emerald-400 font-mono text-sm">{selectedClaimIds.size}</span> 筆報銷單據</span>
                <span className="text-gray-300 text-[11px] font-mono font-bold">（總金額 HK$ {formatMoney(selectedTotalAmount)}）</span>
              </div>
              <div className="text-[10px] text-gray-400">
                可執行一鍵批量批准、簽收實體紙本單據或匯出 Excel
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2 flex-wrap">
            {isMaster && (
              <button
                type="button"
                onClick={handleBatchApprove}
                className="px-3.5 py-1.5 bg-emerald-500 hover:bg-emerald-400 text-gray-950 font-black text-xs rounded-xl shadow-xs transition-all flex items-center gap-1.5"
              >
                <Check className="w-3.5 h-3.5" />
                <span>一鍵批量批准</span>
              </button>
            )}

            {isPrivilegedUser && (
              <button
                type="button"
                onClick={handleBatchMarkPhysicalReceived}
                className="px-3.5 py-1.5 bg-amber-500/20 hover:bg-amber-500/30 text-amber-300 border border-amber-500/40 font-bold text-xs rounded-xl transition-all flex items-center gap-1.5"
              >
                <FileCheck className="w-3.5 h-3.5 text-amber-400" />
                <span>批量簽收實體單</span>
              </button>
            )}

            {isMaster && (
              <button
                type="button"
                onClick={handleBatchReject}
                className="px-3 py-1.5 bg-rose-500/20 hover:bg-rose-500/30 text-rose-300 border border-rose-500/40 font-bold text-xs rounded-xl transition-all flex items-center gap-1.5"
              >
                <XCircle className="w-3.5 h-3.5 text-rose-400" />
                <span>批量拒絕</span>
              </button>
            )}

            <button
              type="button"
              onClick={handleExportSelectedExcel}
              className="px-3 py-1.5 bg-blue-500/20 hover:bg-blue-500/30 text-blue-300 border border-blue-500/40 font-bold text-xs rounded-xl transition-all flex items-center gap-1.5"
            >
              <FileSpreadsheet className="w-3.5 h-3.5 text-blue-400" />
              <span>匯出 Excel</span>
            </button>

            <button
              type="button"
              onClick={handleClearSelection}
              className="p-1.5 hover:bg-white/10 rounded-lg text-gray-400 hover:text-white transition-colors"
              title="取消選取"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>
      )}

      {/* Claims List */}
      {loading ? (
        <div className="flex flex-col items-center justify-center p-12 bg-white dark:bg-dark-card rounded-2xl border border-gray-100 dark:border-dark-border">
          <div className="w-10 h-10 border-4 border-emerald-500/20 border-t-emerald-500 rounded-full animate-spin mb-3" />
          <p className="text-xs font-bold text-gray-500">正在加載報銷數據...</p>
        </div>
      ) : filteredClaims.length === 0 ? (
        <div className="bg-white dark:bg-dark-card border border-gray-100 dark:border-dark-border rounded-2xl p-12 text-center space-y-4">
          <div className="w-16 h-16 rounded-full bg-emerald-500/10 dark:bg-emerald-950/30 text-emerald-600 dark:text-emerald-400 flex items-center justify-center mx-auto">
            <Receipt className="w-8 h-8" />
          </div>
          
          {accessibleClaims.length > 0 ? (
            <div className="space-y-2">
              <h3 className="text-base font-black text-gray-800 dark:text-gray-200">
                目前篩選條件下無符合單據
              </h3>
              <p className="text-xs text-gray-500 dark:text-gray-400 max-w-md mx-auto">
                系統中共有 <span className="font-bold text-emerald-600 dark:text-emerald-400">{accessibleClaims.length} 筆</span> 報銷紀錄，但與您目前選擇的月份/狀態/分校篩選條件不吻合。
              </p>
              <div className="pt-2 flex flex-wrap items-center justify-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setSelectedMonth('all');
                    setSelectedStatus('all');
                    setSelectedBranchId('all');
                    setSelectedCategory('all');
                    setSelectedReceiptType('all');
                    setSearchQuery('');
                  }}
                  className="px-4 py-2 bg-gray-100 hover:bg-gray-200 dark:bg-dark-bg dark:hover:bg-dark-border text-gray-800 dark:text-gray-200 font-bold text-xs rounded-xl transition-all inline-flex items-center gap-1.5"
                >
                  <RefreshCw className="w-4 h-4" />
                  <span>清除篩選並查看全部 ({accessibleClaims.length} 筆)</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    resetForm();
                    setIsSubmitModalOpen(true);
                  }}
                  className="px-4 py-2 bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs rounded-xl shadow-md transition-all inline-flex items-center gap-1.5"
                >
                  <Plus className="w-4 h-4" />
                  <span>申請新報銷</span>
                </button>
              </div>
            </div>
          ) : (
            <div className="space-y-2">
              <h3 className="text-base font-black text-gray-800 dark:text-gray-200">
                目前尚無報銷單據紀錄
              </h3>
              <p className="text-xs text-gray-500 dark:text-gray-400 max-w-md mx-auto">
                {isTutorRole 
                  ? '您可以點擊下方按鈕填寫並提交您的第一筆電子或實體費用報銷申請。' 
                  : '目前系統資料庫內尚未有費用報銷單據。您可以新增報銷單據或匯入示範資料進行測試。'}
              </p>
              <div className="pt-2 flex flex-wrap items-center justify-center gap-2.5">
                <button
                  type="button"
                  onClick={() => {
                    resetForm();
                    setIsSubmitModalOpen(true);
                  }}
                  className="px-4 py-2 bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs rounded-xl shadow-md transition-all inline-flex items-center gap-1.5"
                >
                  <Plus className="w-4 h-4" />
                  <span>立即申請報銷</span>
                </button>
                {isPrivilegedUser && (
                  <button
                    type="button"
                    onClick={handleSeedDemoClaims}
                    className="px-4 py-2 bg-amber-500/10 hover:bg-amber-500/20 text-amber-700 dark:text-amber-300 border border-amber-500/30 font-bold text-xs rounded-xl transition-all inline-flex items-center gap-1.5"
                  >
                    <Sparkles className="w-4 h-4 text-amber-500" />
                    <span>建立示範報銷單據 (Demo)</span>
                  </button>
                )}
              </div>
            </div>
          )}
        </div>
      ) : masterViewMode === 'table' ? (
        <MasterClaimsTable
          claims={filteredClaims}
          currentUser={currentUser}
          isMaster={isMaster}
          isPrivilegedUser={isPrivilegedUser}
          branches={branches}
          selectedClaimIds={selectedClaimIds}
          onToggleSelectClaim={handleToggleSelectClaim}
          onSelectAllVisible={handleSelectAllVisible}
          onApproveClaim={handleApproveClaim}
          onRejectClaim={handleRejectClaim}
          onTogglePhysicalReceipt={handleTogglePhysicalReceiptReceived}
          onToggleReceiptType={handleToggleClaimReceiptType}
          onViewClaim={(c) => setSelectedClaim(c)}
          onExportPDF={handleExportClaimPDF}
          onEditClaim={handleOpenEditModal}
          onDeleteClaim={handleDeleteClaim}
          formatMoney={formatMoney}
          getBranchName={getBranchName}
          getStatusBadge={getStatusBadge}
        />
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {filteredClaims.map((claim, claimIdx) => {
            const isOwner = claim.applicantId === currentUser.id;
            const isSelected = selectedClaimIds.has(claim.id);
            const claimCode = claim.claimNumber || (claim.id.startsWith('CLM-') ? claim.id : `CLM-${claim.id.slice(-6).toUpperCase()}`);

            return (
              <div
                key={`claim-card-${claim.id || claimIdx}-${claimIdx}`}
                className={`bg-white dark:bg-dark-card border ${
                  isSelected ? 'ring-2 ring-emerald-500 border-emerald-500' :
                  claim.isPhysical ? 'border-amber-200 dark:border-amber-900/40' : 'border-gray-100 dark:border-dark-border'
                } rounded-2xl p-5 shadow-sm hover:shadow-md transition-all space-y-3.5 flex flex-col justify-between relative group`}
              >
                {/* Header & Status */}
                <div className="space-y-2">
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-start gap-2.5 min-w-0 flex-1">
                      <input
                        type="checkbox"
                        checked={isSelected}
                        onChange={() => handleToggleSelectClaim(claim.id)}
                        className="rounded border-gray-300 text-emerald-600 focus:ring-emerald-500 cursor-pointer mt-1"
                        title="勾選此報銷單"
                      />
                      <div className="space-y-1 min-w-0 flex-1">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          {/* Receipt Form Tag */}
                          {claim.isPhysical ? (
                            <span className="px-2 py-0.5 bg-amber-500/15 text-amber-700 dark:text-amber-300 border border-amber-500/30 rounded-md text-[10px] font-black flex items-center gap-1">
                              <span>📄 實體單</span>
                            </span>
                          ) : (
                            <span className="px-2 py-0.5 bg-sky-500/15 text-sky-700 dark:text-sky-300 border border-sky-500/30 rounded-md text-[10px] font-black flex items-center gap-1">
                              <span>📱 電子單</span>
                            </span>
                          )}
                          <span className="px-2 py-0.5 bg-gray-100 dark:bg-dark-bg text-gray-600 dark:text-gray-300 rounded-md text-[10px] font-black">
                            {claim.category}
                          </span>
                          <span className="px-2 py-0.5 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 rounded-md text-[10px] font-black">
                            {getBranchName(claim.branchId)}
                          </span>
                        </div>
                        <h3 className="font-black text-sm text-gray-900 dark:text-white line-clamp-1 leading-snug">
                          {claim.title}
                        </h3>
                        <div className="text-[10px] font-mono font-bold text-gray-400">
                          報銷編號: <span className="text-gray-700 dark:text-gray-300">{claimCode}</span>
                        </div>
                      </div>
                    </div>
                    {getStatusBadge(claim.status)}
                  </div>

                  {/* Amount Display */}
                  <div className="bg-gray-50 dark:bg-dark-bg p-3 rounded-xl border border-gray-100 dark:border-dark-border flex items-center justify-between">
                    <span className="text-[10px] font-bold text-gray-500 uppercase">報銷金額</span>
                    <span className="text-lg font-black text-emerald-600 dark:text-emerald-400 font-mono">
                      HK$ {formatMoney(claim.amount)}
                    </span>
                  </div>
                </div>

                {/* Details Section */}
                <div className="text-xs space-y-2 text-gray-600 dark:text-gray-300 border-t border-gray-50 dark:border-dark-border pt-2.5">
                  <div className="flex items-center justify-between text-[11px]">
                    <span className="text-gray-400 font-medium flex items-center gap-1">
                      <User className="w-3.5 h-3.5 text-gray-400" />
                      <span>申請人：</span>
                    </span>
                    <span className="font-bold text-gray-800 dark:text-gray-200">
                      {claim.applicantName} ({claim.applicantRole})
                    </span>
                  </div>

                  {/* Physical Receipt Handover Badge for Physical Claims */}
                  {claim.isPhysical && (
                    <div className="p-2 rounded-xl bg-amber-50/70 dark:bg-amber-950/30 border border-amber-200/70 dark:border-amber-800/40 text-[11px] flex items-center justify-between">
                      <span className="text-amber-800 dark:text-amber-300 font-bold flex items-center gap-1">
                        <FileCheck className="w-3.5 h-3.5 text-amber-600" />
                        <span>實體單正本收件:</span>
                      </span>
                      {claim.physicalReceiptReceived ? (
                        <span className="text-emerald-700 dark:text-emerald-400 font-black flex items-center gap-0.5">
                          <CheckCircle2 className="w-3 h-3 text-emerald-600" />
                          <span>已收件 (Admin簽收)</span>
                        </span>
                      ) : (
                        <span className="text-amber-600 dark:text-amber-400 font-bold">
                          ⚠️ 待導師交單給 Admin
                        </span>
                      )}
                    </div>
                  )}

                  <div className="flex items-center justify-between text-[11px]">
                    <span className="text-gray-400 font-medium flex items-center gap-1">
                      <DollarSign className="w-3.5 h-3.5 text-gray-400" />
                      <span>支薪方式：</span>
                    </span>
                    <span className="font-bold text-emerald-700 dark:text-emerald-300">
                      {claim.paymentAccountInfo ? `${claim.paymentAccountInfo}` : '併入月度薪資一同發放'}
                    </span>
                  </div>

                  <div className="flex items-center justify-between text-[10px] text-gray-400 font-medium">
                    <span>申請日期：{claim.createdAt?.split(' ')?.[0] || claim.createdAt}</span>
                    <span className="font-mono text-[9px]">{claim.id}</span>
                  </div>
                </div>

                {/* Card Action Footer */}
                <div className="pt-2 border-t border-gray-100 dark:border-dark-border flex items-center justify-between gap-2">
                  <button
                    type="button"
                    onClick={() => setSelectedClaim(claim)}
                    className="flex-1 py-1.5 px-3 bg-gray-50 hover:bg-gray-100 dark:bg-dark-bg dark:hover:bg-gray-800 text-gray-700 dark:text-gray-200 rounded-xl text-xs font-bold transition-colors flex items-center justify-center gap-1"
                  >
                    <Eye className="w-3.5 h-3.5 text-gray-500" />
                    <span>查看詳情</span>
                  </button>

                  {/* Edit Claim Button (For Owner if pending/rejected, or Master) */}
                  {(isMaster || (isOwner && (claim.status === 'pending' || claim.status === 'rejected'))) && (
                    <button
                      type="button"
                      onClick={() => handleOpenEditModal(claim)}
                      className="py-1.5 px-2.5 bg-sky-50 hover:bg-sky-100 dark:bg-sky-950/40 dark:hover:bg-sky-900/50 text-sky-700 dark:text-sky-300 rounded-xl text-xs font-bold transition-all flex items-center justify-center gap-1 shrink-0 shadow-xs"
                      title={claim.status === 'rejected' ? '此申請已被拒絕，點擊修改資料並重新提交審核' : '修改此報銷申請內容'}
                    >
                      <Pencil className="w-3.5 h-3.5 text-sky-600 dark:text-sky-400" />
                      <span>{claim.status === 'rejected' ? '更正重交' : '修改'}</span>
                    </button>
                  )}

                  {/* Print / Download PDF (Available for all physical claims and approved electronic claims) */}
                  {(claim.isPhysical || claim.status === 'approved' || claim.status === 'claimed') && (
                    <button
                      type="button"
                      onClick={() => handleExportClaimPDF(claim)}
                      disabled={isExportingPDF}
                      className={`py-1.5 px-2.5 ${
                        claim.isPhysical && claim.status === 'pending'
                          ? 'bg-amber-100 hover:bg-amber-200 dark:bg-amber-950/50 text-amber-900 dark:text-amber-200'
                          : 'bg-blue-50 hover:bg-blue-100 dark:bg-blue-950/40 text-brand-blue dark:text-blue-300'
                      } rounded-xl text-[10px] font-black transition-all flex items-center gap-1 shrink-0`}
                      title={claim.isPhysical ? "列印實體單交收憑證 (連同紙本單據交 Admin)" : "下載此報銷之會計憑證 (PDF)"}
                    >
                      <Printer className="w-3 h-3" />
                      <span>{claim.isPhysical ? '列印交收單' : '會計 PDF'}</span>
                    </button>
                  )}

                  {/* Admin / Master Physical Receipt Checkbox */}
                  {isPrivilegedUser && claim.isPhysical && (
                    <button
                      type="button"
                      onClick={() => handleTogglePhysicalReceiptReceived(claim)}
                      className={`p-1.5 rounded-xl border text-[10px] font-black transition-all flex items-center gap-1 ${
                        claim.physicalReceiptReceived
                          ? 'bg-emerald-50 text-emerald-700 border-emerald-300 dark:bg-emerald-950/40 dark:text-emerald-300'
                          : 'bg-gray-50 text-gray-600 border-gray-300 hover:bg-emerald-50 hover:text-emerald-700 hover:border-emerald-300'
                      }`}
                      title={claim.physicalReceiptReceived ? "已簽收實體單（點擊可取消）" : "Admin 點擊標記已收到實體紙本發票"}
                    >
                      {claim.physicalReceiptReceived ? (
                        <CheckSquare className="w-3.5 h-3.5 text-emerald-600" />
                      ) : (
                        <Square className="w-3.5 h-3.5 text-gray-400" />
                      )}
                      <span>{claim.physicalReceiptReceived ? '已收正本' : '簽收紙本'}</span>
                    </button>
                  )}

                  {/* Master Approval Actions */}
                  {isMaster && claim.status === 'pending' && (
                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        type="button"
                        onClick={() => handleApproveClaim(claim)}
                        className="py-1.5 px-2.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-[10px] font-black shadow-xs transition-all flex items-center gap-1"
                        title="批准此報銷並併入月薪"
                      >
                        <Check className="w-3 h-3" />
                        <span>批准</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => handleRejectClaim(claim)}
                        className="py-1.5 px-2 bg-rose-50 hover:bg-rose-100 text-rose-600 dark:bg-rose-950/40 dark:text-rose-400 rounded-xl text-[10px] font-bold transition-all"
                        title="拒絕報銷"
                      >
                        拒絕
                      </button>
                    </div>
                  )}

                  {/* Delete Button */}
                  {(isMaster || (isOwner && claim.status === 'pending')) && (
                    <button
                      type="button"
                      onClick={() => handleDeleteClaim(claim)}
                      className="p-1.5 hover:bg-rose-50 dark:hover:bg-rose-950/40 text-gray-400 hover:text-rose-500 rounded-lg transition-colors"
                      title={isMaster ? (claim.status === 'approved' || claim.status === 'claimed' ? 'Master 刪除此已核准報銷單據' : '刪除報銷單據') : '撤回/刪除報銷申請'}
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* MODAL 1: SUBMIT NEW CLAIM (電子單據 / 實體單據報銷) */}
      {isSubmitModalOpen && (
        <div className="fixed inset-0 bg-black/60 backdrop-blur-xs flex items-center justify-center p-3 sm:p-4 z-50 animate-in fade-in">
          <div className="bg-white dark:bg-dark-card border border-gray-100 dark:border-dark-border rounded-3xl w-full max-w-xl shadow-2xl overflow-hidden flex flex-col max-h-[90vh]">
            
            {/* Modal Header */}
            <div className={`p-5 border-b border-gray-100 dark:border-dark-border flex items-center justify-between ${
              editingClaim
                ? 'bg-gradient-to-r from-sky-600 to-blue-700'
                : 'bg-gradient-to-r from-emerald-600 to-teal-700'
            } text-white shrink-0`}>
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-2xl bg-white/20 flex items-center justify-center font-black">
                  {editingClaim ? <Pencil className="w-5 h-5 text-white" /> : <Receipt className="w-5 h-5 text-white" />}
                </div>
                <div>
                  <h3 className="text-base font-black text-white">
                    {editingClaim ? '修改費用報銷申請' : '申請費用報銷'}
                  </h3>
                  <p className="text-[10px] text-emerald-100 font-medium">
                    {editingClaim 
                      ? `正在編輯編號：${editingClaim.claimNumber || editingClaim.id}（${editingClaim.status === 'rejected' ? '更正資料後將重新提交審核' : '可修改單據、金額及備註'}）`
                      : '支援實體單與電子單據，批准後併入【月度薪資與打卡審計】發放'}
                  </p>
                </div>
              </div>
              <button
                onClick={() => {
                  setIsSubmitModalOpen(false);
                  resetForm();
                }}
                className="p-2 hover:bg-white/20 rounded-xl text-white transition-colors"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Modal Body */}
            <form onSubmit={handleSubmitClaim} className="p-5 overflow-y-auto space-y-4 text-xs flex-1">
              
              {/* Receipt Type Selection: Physical vs Electronic */}
              <div className="p-3.5 bg-gray-50 dark:bg-dark-bg border border-gray-200 dark:border-dark-border rounded-2xl space-y-2.5">
                <label className="font-black text-gray-800 dark:text-gray-200 flex items-center justify-between">
                  <span>單據類型 <span className="text-rose-500">*</span></span>
                  <span className="text-[10px] font-bold text-gray-500">請按單據形式選擇</span>
                </label>

                <div className="grid grid-cols-2 gap-2.5">
                  <button
                    type="button"
                    onClick={() => setFormIsPhysical(true)}
                    className={`p-3 rounded-xl border text-left transition-all flex items-start gap-2.5 ${
                      formIsPhysical
                        ? 'bg-amber-50 dark:bg-amber-950/40 border-amber-400 text-amber-950 dark:text-amber-200 ring-2 ring-amber-400/30'
                        : 'bg-white dark:bg-dark-card border-gray-200 dark:border-dark-border text-gray-600 dark:text-gray-400 hover:bg-gray-100'
                    }`}
                  >
                    <div className={`p-2 rounded-lg shrink-0 ${formIsPhysical ? 'bg-amber-500 text-white' : 'bg-gray-100 text-gray-500'}`}>
                      <FileText className="w-4 h-4" />
                    </div>
                    <div className="space-y-0.5 min-w-0">
                      <div className="font-black text-xs flex items-center gap-1">
                        <span>📄 實體單據</span>
                        {formIsPhysical && <span className="text-[10px] bg-amber-500 text-white px-1.5 py-0.2 rounded">已選</span>}
                      </div>
                      <p className="text-[10px] text-gray-500 dark:text-gray-400 leading-tight">
                        紙本發票/手寫單 (需拍照並將紙本連同 PDF 交 Admin)
                      </p>
                    </div>
                  </button>

                  <button
                    type="button"
                    onClick={() => setFormIsPhysical(false)}
                    className={`p-3 rounded-xl border text-left transition-all flex items-start gap-2.5 ${
                      !formIsPhysical
                        ? 'bg-emerald-50 dark:bg-emerald-950/40 border-emerald-500 text-emerald-950 dark:text-emerald-200 ring-2 ring-emerald-500/30'
                        : 'bg-white dark:bg-dark-card border-gray-200 dark:border-dark-border text-gray-600 dark:text-gray-400 hover:bg-gray-100'
                    }`}
                  >
                    <div className={`p-2 rounded-lg shrink-0 ${!formIsPhysical ? 'bg-emerald-600 text-white' : 'bg-gray-100 text-gray-500'}`}>
                      <Receipt className="w-4 h-4" />
                    </div>
                    <div className="space-y-0.5 min-w-0">
                      <div className="font-black text-xs flex items-center gap-1">
                        <span>📱 電子單據</span>
                        {!formIsPhysical && <span className="text-[10px] bg-emerald-600 text-white px-1.5 py-0.2 rounded">已選</span>}
                      </div>
                      <p className="text-[10px] text-gray-500 dark:text-gray-400 leading-tight">
                        電子發票 / 網上訂單付款截圖 (無需遞交紙本)
                      </p>
                    </div>
                  </button>
                </div>

                {/* Instruction banner based on selection */}
                {formIsPhysical ? (
                  <div className="p-2.5 bg-amber-100/80 dark:bg-amber-950/60 border border-amber-300 dark:border-amber-800 rounded-xl text-[11px] text-amber-900 dark:text-amber-200 space-y-1">
                    <div className="font-black flex items-center gap-1">
                      <AlertCircle className="w-3.5 h-3.5 text-amber-600 shrink-0" />
                      <span>實體單據報銷步驟：</span>
                    </div>
                    <ol className="list-decimal list-inside space-y-0.5 text-[10.5px] pl-1">
                      <li>影下實體單據相片並上傳到系統。</li>
                      <li>提交後系統會即時產生專屬 <strong>報銷編號</strong>。</li>
                      <li>導師<strong>列印生成的 PDF 憑證</strong>，連同<strong>實體單據正本</strong>一同交給 Admin 申請。</li>
                      <li>經 Master 批准後，金額自動併入月薪發放。</li>
                    </ol>
                  </div>
                ) : (
                  <div className="p-2.5 bg-emerald-100/80 dark:bg-emerald-950/60 border border-emerald-300 dark:border-emerald-800 rounded-xl text-[11px] text-emerald-900 dark:text-emerald-200 flex items-start gap-1.5">
                    <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0 mt-0.5" />
                    <span>上傳電子單據相片後即可送交 Master 審批，批准後自動併入【月度薪資與打卡審計】隨同月薪發放。</span>
                  </div>
                )}
              </div>

              {/* Basic Fields Grid */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="space-y-1 sm:col-span-2">
                  <label className="font-black text-gray-700 dark:text-gray-300">
                    報銷事由 / 項目名稱 <span className="text-rose-500">*</span>
                  </label>
                  <input
                    type="text"
                    required
                    value={formTitle}
                    onChange={(e) => setFormTitle(e.target.value)}
                    placeholder="例如：購買沙田分校教學白板筆與獎勵貼紙"
                    className="w-full p-2.5 bg-gray-50 dark:bg-dark-bg border border-gray-200 dark:border-dark-border rounded-xl font-bold focus:ring-2 focus:ring-emerald-500 outline-none"
                  />
                </div>

                <div className="space-y-1">
                  <label className="font-black text-gray-700 dark:text-gray-300">
                    報銷類別 <span className="text-rose-500">*</span>
                  </label>
                  <select
                    value={formCategory}
                    onChange={(e) => setFormCategory(e.target.value)}
                    className="w-full p-2.5 bg-gray-50 dark:bg-dark-bg border border-gray-200 dark:border-dark-border rounded-xl font-bold focus:ring-2 focus:ring-emerald-500 outline-none"
                  >
                    {CATEGORY_OPTIONS.map((cat, idx) => (
                      <option key={`form-cat-${cat}-${idx}`} value={cat}>{cat}</option>
                    ))}
                  </select>
                </div>

                <div className="space-y-1">
                  <label className="font-black text-gray-700 dark:text-gray-300">
                    報銷金額 (HKD) <span className="text-rose-500">*</span>
                  </label>
                  <input
                    type="number"
                    step="0.1"
                    min="1"
                    required
                    value={formAmount}
                    onChange={(e) => setFormAmount(e.target.value)}
                    placeholder="例如：150.5"
                    className="w-full p-2.5 bg-gray-50 dark:bg-dark-bg border border-gray-200 dark:border-dark-border rounded-xl font-black text-emerald-600 focus:ring-2 focus:ring-emerald-500 outline-none"
                  />
                </div>

                <div className="space-y-1">
                  <label className="font-black text-gray-700 dark:text-gray-300">
                    歸屬分校 <span className="text-rose-500">* (只限總校)</span>
                  </label>
                  <select
                    value={formBranchId}
                    onChange={(e) => setFormBranchId(e.target.value)}
                    className="w-full p-2.5 bg-gray-50 dark:bg-dark-bg border border-gray-200 dark:border-dark-border rounded-xl font-bold focus:ring-2 focus:ring-emerald-500 outline-none"
                  >
                    {branches.filter(b => b.id === 'main' || b.type === 'main').map((b, idx) => (
                      <option key={`form-branch-${b.id || idx}-${idx}`} value={b.id}>{b.name}</option>
                    ))}
                    {branches.filter(b => b.id === 'main' || b.type === 'main').length === 0 && (
                      <option value="main">總校 (HQ)</option>
                    )}
                  </select>
                </div>

                <div className="space-y-1">
                  <label className="font-black text-gray-700 dark:text-gray-300">
                    申請人資料 (自動代入)
                  </label>
                  <input
                    type="text"
                    disabled
                    value={`${currentUser.fullName || currentUser.username} (${currentUser.role})`}
                    className="w-full p-2.5 bg-gray-100 dark:bg-dark-bg text-gray-500 border border-gray-200 dark:border-dark-border rounded-xl font-bold cursor-not-allowed"
                  />
                </div>
              </div>

              {/* Receipt Upload Section (Physical photo or Electronic image) */}
              <div className="space-y-1.5 pt-2 border-t border-gray-100 dark:border-dark-border">
                <label className="font-black text-gray-800 dark:text-gray-200 flex items-center justify-between">
                  <span>
                    {formIsPhysical ? '影下實體單據相片上傳' : '上傳電子單據圖片'} <span className="text-rose-500">*</span>
                  </span>
                  {receiptUrl && <span className="text-emerald-600 font-bold text-[10px]">✓ 已完成上傳</span>}
                </label>

                {receiptUrl ? (
                  <div className="relative group rounded-2xl overflow-hidden border-2 border-emerald-500/30 bg-gray-50 dark:bg-dark-bg p-2 flex items-center justify-between gap-3">
                    <img
                      src={receiptUrl}
                      alt="單據相片預覽"
                      className="w-16 h-16 object-cover rounded-xl border border-gray-200 shrink-0 cursor-pointer hover:opacity-90"
                      onClick={() => setZoomImageUrl(receiptUrl)}
                    />
                    <div className="flex-1 min-w-0">
                      <p className="font-bold text-gray-800 dark:text-gray-200 truncate">
                        {formIsPhysical ? '實體單相片已成功載入' : '電子單據已成功載入'}
                      </p>
                      <p className="text-[10px] text-gray-400">點擊可放大預覽清晰度</p>
                    </div>
                    <button
                      type="button"
                      onClick={() => setReceiptUrl('')}
                      className="p-1.5 bg-rose-50 text-rose-600 hover:bg-rose-100 rounded-xl text-xs font-bold transition-colors"
                    >
                      重新拍照/上傳
                    </button>
                  </div>
                ) : (
                  <label className="border-2 border-dashed border-gray-300 dark:border-dark-border hover:border-emerald-500 rounded-2xl p-4 text-center block cursor-pointer bg-gray-50/50 dark:bg-dark-bg/50 hover:bg-emerald-500/5 transition-all">
                    <input
                      type="file"
                      accept="image/*"
                      capture="environment"
                      className="hidden"
                      onChange={handleReceiptFileChange}
                      disabled={isUploadingReceipt}
                    />
                    {isUploadingReceipt ? (
                      <div className="flex items-center justify-center gap-2 text-emerald-600 font-bold py-2">
                        <div className="w-5 h-5 border-2 border-emerald-500 border-t-transparent rounded-full animate-spin" />
                        <span>正在處理圖片上傳中...</span>
                      </div>
                    ) : (
                      <div className="space-y-1">
                        <Camera className="w-7 h-7 text-gray-400 mx-auto" />
                        <div className="font-black text-gray-700 dark:text-gray-300">
                          {formIsPhysical ? '點擊拍照或選擇實體單據相片' : '點擊選擇電子單據相片'}
                        </div>
                        <p className="text-[10px] text-gray-400 font-medium">支援手機拍照或上傳 JPEG, PNG 圖片</p>
                      </div>
                    )}
                  </label>
                )}
              </div>

              {/* Payment / Account Option */}
              <div className="space-y-2 pt-2 border-t border-gray-100 dark:border-dark-border">
                <label className="font-black text-gray-800 dark:text-gray-200 block">
                  發放方式備註 (預設隨月度薪資審計發放)
                </label>
                <div className="p-3 bg-gray-50 dark:bg-dark-bg border border-gray-200 dark:border-dark-border rounded-2xl space-y-2">
                  <div className="flex items-center gap-2 text-xs font-bold text-emerald-800 dark:text-emerald-300">
                    <CheckCircle2 className="w-4 h-4 text-emerald-600" />
                    <span>批准後將自動計入【月度薪資與打卡審計】隨月薪發放</span>
                  </div>
                  <input
                    type="text"
                    value={paymentAccountInfo}
                    onChange={(e) => setPaymentAccountInfo(e.target.value)}
                    placeholder="可選填：指定戶口/轉數快號碼備註（若留空則預設隨月薪發放）"
                    className="w-full p-2 bg-white dark:bg-dark-card border border-gray-200 dark:border-dark-border rounded-xl font-bold text-xs"
                  />
                </div>
              </div>

              {/* Optional Notes */}
              <div className="space-y-1">
                <label className="font-black text-gray-700 dark:text-gray-300">
                  額外說明備註 (選填)
                </label>
                <textarea
                  rows={2}
                  value={formNotes}
                  onChange={(e) => setFormNotes(e.target.value)}
                  placeholder="補充說明報銷用途，例如：為總校 Python 課堂採購材料"
                  className="w-full p-2.5 bg-gray-50 dark:bg-dark-bg border border-gray-200 dark:border-dark-border rounded-xl font-medium focus:ring-2 focus:ring-emerald-500 outline-none resize-none"
                />
              </div>

              {/* Modal Footer Buttons */}
              <div className="pt-3 border-t border-gray-100 dark:border-dark-border flex items-center justify-end gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => {
                    setIsSubmitModalOpen(false);
                    resetForm();
                  }}
                  className="px-4 py-2 bg-gray-100 hover:bg-gray-200 dark:bg-dark-bg dark:hover:bg-gray-800 text-gray-700 dark:text-gray-300 font-bold rounded-xl transition-colors"
                >
                  取消
                </button>
                <button
                  type="submit"
                  disabled={submitting}
                  className={`px-6 py-2 ${
                    editingClaim 
                      ? 'bg-sky-600 hover:bg-sky-700' 
                      : 'bg-emerald-600 hover:bg-emerald-700'
                  } text-white font-black rounded-xl shadow-md transition-all flex items-center gap-1.5 disabled:opacity-50`}
                >
                  {editingClaim ? <Check className="w-4 h-4" /> : <Send className="w-4 h-4" />}
                  <span>
                    {submitting 
                      ? '儲存中...' 
                      : (editingClaim 
                          ? (editingClaim.status === 'rejected' ? '儲存並重新提交審核' : '儲存修改') 
                          : '提交報銷申請')}
                  </span>
                </button>
              </div>

            </form>
          </div>
        </div>
      )}

      {/* MODAL 2: SUCCESS DIALOG WITH CLAIM NUMBER & PDF PRINT PROMPT */}
      {submittedSuccessClaim && (
        <div className="fixed inset-0 bg-black/70 backdrop-blur-xs flex items-center justify-center p-4 z-50 animate-in zoom-in-95">
          <div className="bg-white dark:bg-dark-card border border-emerald-500/40 rounded-3xl w-full max-w-lg shadow-2xl overflow-hidden text-center p-6 sm:p-8 space-y-5">
            
            <div className="w-16 h-16 bg-emerald-100 text-emerald-600 rounded-3xl mx-auto flex items-center justify-center shadow-inner">
              <CheckCircle2 className="w-10 h-10" />
            </div>

            <div className="space-y-1">
              <h3 className="text-xl font-black text-gray-900 dark:text-white">
                報銷申請已成功提交！
              </h3>
              <p className="text-xs text-gray-500">
                系統已為您建立報銷記錄並產生專屬報銷編號
              </p>
            </div>

            {/* Claim Number Box */}
            <div className="p-4 bg-gray-50 dark:bg-dark-bg border border-gray-200 dark:border-dark-border rounded-2xl space-y-1.5">
              <span className="text-[10px] uppercase font-black tracking-wider text-gray-400">
                報銷編號
              </span>
              <div className="text-2xl font-mono font-black text-emerald-600 dark:text-emerald-400 tracking-wider">
                {submittedSuccessClaim.claimNumber || submittedSuccessClaim.id}
              </div>
              <div className="text-xs font-bold text-gray-600 dark:text-gray-300">
                {submittedSuccessClaim.title} • HK$ {submittedSuccessClaim.amount.toLocaleString()}
              </div>
            </div>

            {/* Physical Claim Specific Instructions */}
            {submittedSuccessClaim.isPhysical ? (
              <div className="p-4 bg-amber-50 dark:bg-amber-950/40 border border-amber-300 dark:border-amber-800 rounded-2xl text-left text-xs text-amber-950 dark:text-amber-200 space-y-2">
                <div className="font-black text-sm flex items-center gap-1.5 text-amber-800 dark:text-amber-300">
                  <Printer className="w-4 h-4" />
                  <span>實體單重要交收指引：</span>
                </div>
                <p className="text-[11px] leading-relaxed">
                  請導師<strong>立即列印此報銷憑證 (PDF)</strong>，並<strong>連同實體單據正本一同交給校務處 Admin 申請</strong>。Admin 簽收及 Master 批準後，將與電子單一樣隨月薪發放。
                </p>
              </div>
            ) : (
              <div className="p-3 bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-800/40 rounded-2xl text-xs text-emerald-800 dark:text-emerald-300 font-bold">
                電子單據已排入 Master 審核佇列，批准後將自動併入【月度薪資與打卡審計】隨同月薪發放。
              </div>
            )}

            {/* Action Buttons */}
            <div className="flex flex-col sm:flex-row items-center justify-center gap-3 pt-2">
              <button
                type="button"
                onClick={() => handleExportClaimPDF(submittedSuccessClaim)}
                disabled={isExportingPDF}
                className="w-full sm:w-auto px-6 py-3 bg-emerald-600 hover:bg-emerald-700 text-white font-black text-xs rounded-2xl shadow-lg transition-all flex items-center justify-center gap-2"
              >
                <Printer className="w-4 h-4" />
                <span>{isExportingPDF ? '正在產生 PDF...' : '列印 / 下載 PDF 報銷憑證'}</span>
              </button>

              <button
                type="button"
                onClick={() => setSubmittedSuccessClaim(null)}
                className="w-full sm:w-auto px-5 py-3 bg-gray-100 hover:bg-gray-200 dark:bg-dark-bg dark:hover:bg-gray-800 text-gray-700 dark:text-gray-300 font-bold text-xs rounded-2xl transition-colors"
              >
                完成並關閉
              </button>
            </div>

          </div>
        </div>
      )}

      {/* MODAL 3: CLAIM DETAIL VIEW (查看報銷審核與細節) */}
      {selectedClaim && (
        <div className="fixed inset-0 bg-black/60 backdrop-blur-xs flex items-center justify-center p-3 sm:p-4 z-50 animate-in fade-in">
          <div className="bg-white dark:bg-dark-card border border-gray-100 dark:border-dark-border rounded-3xl w-full max-w-xl shadow-2xl overflow-hidden flex flex-col max-h-[90vh]">
            
            {/* Modal Header */}
            <div className="p-5 border-b border-gray-100 dark:border-dark-border flex items-center justify-between bg-gray-900 text-white shrink-0">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-2xl bg-emerald-500/20 border border-emerald-400/30 flex items-center justify-center font-black">
                  <Receipt className="w-5 h-5 text-emerald-400" />
                </div>
                <div>
                  <h3 className="text-base font-black text-white flex items-center gap-2">
                    <span>報銷單據詳情</span>
                    <span className="text-[10px] text-emerald-400 font-mono font-bold">
                      {selectedClaim.claimNumber || selectedClaim.id}
                    </span>
                  </h3>
                  <p className="text-[10px] text-gray-400">
                    {selectedClaim.isPhysical ? '📄 實體單據報銷 (需遞交紙本給 Admin)' : '📱 電子單據報銷'}
                  </p>
                </div>
              </div>
              <button
                onClick={() => setSelectedClaim(null)}
                className="p-2 hover:bg-white/10 rounded-xl text-gray-400 hover:text-white transition-colors"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Modal Body */}
            <div className="p-5 overflow-y-auto space-y-4 text-xs">
              
              {/* Status Banner */}
              <div className="flex items-center justify-between p-3.5 bg-gray-50 dark:bg-dark-bg rounded-2xl border border-gray-100 dark:border-dark-border">
                <div>
                  <span className="text-[10px] text-gray-400 font-bold block">目前處理狀態</span>
                  <div className="mt-0.5 flex flex-wrap items-center gap-2">
                    {getStatusBadge(selectedClaim.status)}
                    <span className={`px-2 py-0.5 border rounded-md text-[10px] font-black ${
                      selectedClaim.isPhysical
                        ? 'bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/30'
                        : 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/30'
                    }`}>
                      {selectedClaim.isPhysical ? '📄 實體單據' : '📱 電子單據'}
                    </span>

                    {/* Quick Switch Button between Physical and Electronic */}
                    {(isPrivilegedUser || (selectedClaim.applicantId === currentUser.id && selectedClaim.status === 'pending')) && (
                      <button
                        type="button"
                        onClick={() => handleToggleClaimReceiptType(selectedClaim)}
                        className={`px-2 py-0.5 rounded-md text-[10px] font-black border transition-all flex items-center gap-1 ${
                          selectedClaim.isPhysical
                            ? 'bg-sky-50 hover:bg-sky-100 text-sky-700 border-sky-300 dark:bg-sky-950/40 dark:text-sky-300'
                            : 'bg-amber-50 hover:bg-amber-100 text-amber-800 border-amber-300 dark:bg-amber-950/40 dark:text-amber-300'
                        }`}
                        title="若申請時誤選，點擊可立即更正單據形式"
                      >
                        <RefreshCw className="w-3 h-3" />
                        <span>切換為{selectedClaim.isPhysical ? '電子單' : '實體單'}</span>
                      </button>
                    )}
                  </div>
                </div>
                <div className="text-right">
                  <span className="text-[10px] text-gray-400 font-bold block">報銷總額</span>
                  <span className="text-xl font-black text-emerald-600 dark:text-emerald-400">
                    HK$ {selectedClaim.amount.toLocaleString()}
                  </span>
                </div>
              </div>

              {/* Physical Receipt Handover Status */}
              {selectedClaim.isPhysical && (
                <div className={`p-3 rounded-2xl border flex items-center justify-between ${
                  selectedClaim.physicalReceiptReceived
                    ? 'bg-emerald-50 dark:bg-emerald-950/30 border-emerald-300 dark:border-emerald-800 text-emerald-900 dark:text-emerald-200'
                    : 'bg-amber-50 dark:bg-amber-950/30 border-amber-300 dark:border-amber-800 text-amber-900 dark:text-amber-200'
                }`}>
                  <div className="space-y-0.5">
                    <div className="font-black flex items-center gap-1.5">
                      <FileCheck className="w-4 h-4" />
                      <span>實體紙本單據交收狀態：</span>
                      <span>{selectedClaim.physicalReceiptReceived ? '✅ 已收到正本' : '⚠️ 尚未交收實體單'}</span>
                    </div>
                    <p className="text-[10px] text-gray-500 dark:text-gray-400">
                      {selectedClaim.physicalReceiptReceived
                        ? `簽收人：${selectedClaim.physicalReceiptReceivedBy || 'Admin'} (${selectedClaim.physicalReceiptReceivedAt || '已確認'})`
                        : '導師須列印 PDF 並連同實體單交給校務處 Admin 簽收'}
                    </p>
                  </div>

                  {isPrivilegedUser && (
                    <button
                      type="button"
                      onClick={() => handleTogglePhysicalReceiptReceived(selectedClaim)}
                      className={`px-3 py-1.5 rounded-xl font-black text-[10px] border transition-all ${
                        selectedClaim.physicalReceiptReceived
                          ? 'bg-white text-gray-700 border-gray-300 hover:bg-gray-100'
                          : 'bg-emerald-600 text-white border-emerald-700 hover:bg-emerald-700 shadow-xs'
                      }`}
                    >
                      {selectedClaim.physicalReceiptReceived ? '取消簽收' : '確認收到紙本'}
                    </button>
                  )}
                </div>
              )}

              {/* Status Note for Approved */}
              {(selectedClaim.status === 'approved' || selectedClaim.status === 'claimed') && (
                <div className="bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-800/50 p-3 rounded-2xl flex items-center gap-2 text-emerald-900 dark:text-emerald-200 font-bold">
                  <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                  <span>已核准並自動併入【月度薪資與打卡審計】，隨該月薪資一同結算發放。</span>
                </div>
              )}

              {/* Reject Reason if Rejected */}
              {selectedClaim.status === 'rejected' && (
                <div className="bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-800/50 p-3.5 rounded-2xl space-y-2 text-rose-800 dark:text-rose-200">
                  <div className="space-y-1">
                    <span className="font-black text-xs block flex items-center gap-1">
                      <XCircle className="w-4 h-4 text-rose-500" />
                      <span>Master 拒絕原因：</span>
                    </span>
                    <p className="text-xs font-bold pl-5">{selectedClaim.rejectReason || '未註明原因'}</p>
                  </div>

                  {(isMaster || selectedClaim.applicantId === currentUser.id) && (
                    <div className="pt-1.5 border-t border-rose-200/60 dark:border-rose-800/40 flex items-center justify-between">
                      <span className="text-[10px] text-rose-600 dark:text-rose-300 font-medium">你可以修改資料或重新拍攝單據後重新提交審核：</span>
                      <button
                        type="button"
                        onClick={() => {
                          const target = selectedClaim;
                          setSelectedClaim(null);
                          handleOpenEditModal(target);
                        }}
                        className="px-3 py-1.5 bg-rose-600 hover:bg-rose-700 text-white text-xs font-black rounded-xl shadow-xs transition-all flex items-center gap-1"
                      >
                        <Pencil className="w-3.5 h-3.5" />
                        <span>立即修改並重交</span>
                      </button>
                    </div>
                  )}
                </div>
              )}

              {/* Info Grid */}
              <div className="grid grid-cols-2 gap-3 bg-gray-50/50 dark:bg-dark-bg/50 p-3.5 rounded-2xl border border-gray-100 dark:border-dark-border">
                <div>
                  <span className="text-gray-400 font-medium text-[10px] block">報銷編號</span>
                  <span className="font-mono font-black text-gray-900 dark:text-white text-xs">
                    {selectedClaim.claimNumber || selectedClaim.id}
                  </span>
                </div>

                <div>
                  <span className="text-gray-400 font-medium text-[10px] block">報銷事由 / 項目</span>
                  <span className="font-black text-gray-900 dark:text-white text-xs">{selectedClaim.title}</span>
                </div>

                <div>
                  <span className="text-gray-400 font-medium text-[10px] block">類別 / 歸屬分校</span>
                  <span className="font-bold text-gray-800 dark:text-gray-200 text-xs">
                    {selectedClaim.category} ({getBranchName(selectedClaim.branchId)})
                  </span>
                </div>

                <div>
                  <span className="text-gray-400 font-medium text-[10px] block">申請人</span>
                  <span className="font-bold text-gray-800 dark:text-gray-200 text-xs">
                    {selectedClaim.applicantName} ({selectedClaim.applicantRole})
                  </span>
                </div>

                <div>
                  <span className="text-gray-400 font-medium text-[10px] block">申請時間</span>
                  <span className="font-bold text-gray-800 dark:text-gray-200 text-xs">{selectedClaim.createdAt}</span>
                </div>

                <div>
                  <span className="text-gray-400 font-medium text-[10px] block">支薪方式</span>
                  <span className="font-bold text-emerald-700 dark:text-emerald-400 text-xs">
                    {selectedClaim.paymentAccountInfo || '併入月薪一同發放'}
                  </span>
                </div>
              </div>

              {/* Electronic/Physical Receipt Image View */}
              <div className="space-y-1.5">
                <span className="font-black text-gray-800 dark:text-gray-200 text-xs block">
                  {selectedClaim.isPhysical ? '實體單據照片存檔：' : '電子單據相片 (已驗證)：'}
                </span>
                <div className="relative group rounded-2xl overflow-hidden border border-gray-200 dark:border-dark-border bg-gray-900 p-2 text-center">
                  <img
                    src={selectedClaim.receiptUrl}
                    alt="單據相片"
                    className="max-h-60 mx-auto object-contain rounded-xl cursor-pointer hover:opacity-90 transition-opacity"
                    onClick={() => setZoomImageUrl(selectedClaim.receiptUrl)}
                  />
                  <div className="absolute bottom-3 right-3">
                    <button
                      type="button"
                      onClick={() => setZoomImageUrl(selectedClaim.receiptUrl)}
                      className="px-3 py-1.5 bg-black/70 hover:bg-black text-white text-[10px] font-black rounded-xl backdrop-blur-md flex items-center gap-1 shadow-lg"
                    >
                      <Eye className="w-3.5 h-3.5" />
                      <span>全螢幕檢視單據</span>
                    </button>
                  </div>
                </div>
              </div>

              {/* Reviewer Meta */}
              {selectedClaim.reviewedBy && (
                <div className="text-[10px] text-gray-400 font-medium text-right">
                  審核處理人：{selectedClaim.reviewedBy} ({selectedClaim.reviewedAt})
                </div>
              )}

              {/* Footer Actions */}
              <div className="pt-3 border-t border-gray-100 dark:border-dark-border flex items-center justify-between gap-2 shrink-0">
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setSelectedClaim(null)}
                    className="px-4 py-2 bg-gray-100 hover:bg-gray-200 dark:bg-dark-bg dark:hover:bg-gray-800 text-gray-700 dark:text-gray-300 font-bold rounded-xl transition-colors"
                  >
                    關閉
                  </button>

                  {/* Edit Button inside detail modal (Owner if pending/rejected or Master) */}
                  {(isMaster || (selectedClaim.applicantId === currentUser.id && (selectedClaim.status === 'pending' || selectedClaim.status === 'rejected'))) && (
                    <button
                      type="button"
                      onClick={() => {
                        const target = selectedClaim;
                        setSelectedClaim(null);
                        handleOpenEditModal(target);
                      }}
                      className="px-3 py-2 bg-sky-50 hover:bg-sky-100 dark:bg-sky-950/40 text-sky-700 dark:text-sky-300 font-bold text-xs rounded-xl transition-all flex items-center gap-1 shadow-xs"
                      title={selectedClaim.status === 'rejected' ? '修改資料並重新提交' : '修改此報銷申請內容'}
                    >
                      <Pencil className="w-3.5 h-3.5" />
                      <span>{selectedClaim.status === 'rejected' ? '更正重交' : '修改申請'}</span>
                    </button>
                  )}

                  {/* Print / Export PDF Button */}
                  <button
                    type="button"
                    onClick={() => handleExportClaimPDF(selectedClaim)}
                    disabled={isExportingPDF}
                    className="px-4 py-2 bg-brand-blue hover:bg-blue-700 text-white font-black text-xs rounded-xl shadow-md transition-all flex items-center gap-1.5 disabled:opacity-50"
                  >
                    <Printer className="w-4 h-4" />
                    <span>{selectedClaim.isPhysical ? '列印實體單交收憑證 (PDF)' : '下載會計報銷單據 (PDF)'}</span>
                  </button>

                  {/* Delete Button inside detail modal */}
                  {(isMaster || (selectedClaim.applicantId === currentUser.id && selectedClaim.status === 'pending')) && (
                    <button
                      type="button"
                      onClick={() => handleDeleteClaim(selectedClaim)}
                      className="px-3 py-2 bg-rose-50 hover:bg-rose-100 dark:bg-rose-950/40 text-rose-600 dark:text-rose-400 font-bold text-xs rounded-xl transition-all flex items-center gap-1"
                      title={isMaster ? (selectedClaim.status === 'approved' || selectedClaim.status === 'claimed' ? 'Master 刪除此已核准報銷單據' : '刪除此報銷單據') : '撤回此報銷申請'}
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      <span>{isMaster ? (selectedClaim.status === 'approved' || selectedClaim.status === 'claimed' ? '刪除已核准單據' : '刪除單據') : '撤回申請'}</span>
                    </button>
                  )}
                </div>

                {/* Master Action Buttons inside detail view */}
                {isMaster && selectedClaim.status === 'pending' && (
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => handleRejectClaim(selectedClaim)}
                      className="px-4 py-2 bg-rose-50 text-rose-600 hover:bg-rose-100 rounded-xl font-bold transition-colors"
                    >
                      拒絕申請
                    </button>
                    <button
                      type="button"
                      onClick={() => handleApproveClaim(selectedClaim)}
                      className="px-5 py-2 bg-emerald-600 hover:bg-emerald-700 text-white font-black rounded-xl shadow-md transition-all flex items-center gap-1"
                    >
                      <Check className="w-4 h-4" />
                      <span>批准並併入月薪發放</span>
                    </button>
                  </div>
                )}
              </div>

            </div>
          </div>
        </div>
      )}

      {/* FULL SCREEN IMAGE ZOOM LIGHTBOX */}
      {zoomImageUrl && (
        <div
          className="fixed inset-0 bg-black/90 backdrop-blur-md flex items-center justify-center p-4 z-[100] animate-in fade-in"
          onClick={() => setZoomImageUrl(null)}
        >
          <div className="relative max-w-4xl max-h-[90vh] flex flex-col items-center">
            <button
              onClick={() => setZoomImageUrl(null)}
              className="absolute -top-10 right-0 p-2 text-white/80 hover:text-white bg-white/10 hover:bg-white/20 rounded-full transition-colors"
            >
              <X className="w-6 h-6" />
            </button>
            <img
              src={zoomImageUrl}
              alt="單據高畫質預覽"
              className="max-h-[85vh] max-w-full object-contain rounded-2xl shadow-2xl border border-white/20"
              onClick={(e) => e.stopPropagation()}
            />
            <p className="text-white/70 text-xs font-bold mt-3">點擊任意位置或右上角 ✕ 可關閉預覽</p>
          </div>
        </div>
      )}

      {/* HIDDEN PRINT CONTAINER 1: SINGLE CLAIM ACCOUNTING REIMBURSEMENT VOUCHER (A4) */}
      <div className="fixed left-[-9999px] top-0 pointer-events-none z-[-50]">
        <div
          ref={singleVoucherPdfRef}
          style={{ width: '800px', backgroundColor: '#ffffff', color: '#111827', boxSizing: 'border-box' }}
          className="p-6 font-sans space-y-3"
        >
          {pdfExportClaim && (() => {
            const c = pdfExportClaim;
            const applicantUser = users.find(u => u.id === c.applicantId);
            const tutorId = applicantUser?.tutorId || '---';
            const claimCode = c.claimNumber || (c.id.startsWith('CLM-') ? c.id : `CLM-${c.id.slice(-6).toUpperCase()}`);
            const voucherNo = `EXP-${(c.id || '').replace(/-/g, '').substring(0, 8).toUpperCase()}`;
            const applyDate = (c.createdAt || '').split(' ')[0] || c.createdAt;
            const reviewDate = (c.reviewedAt || c.createdAt || '').split(' ')[0] || c.createdAt;

            return (
              <div className="space-y-3">
                {/* 1. Header Banner */}
                <div className="border-b-2 border-gray-900 pb-2.5 flex items-start justify-between">
                  <div className="space-y-0.5">
                    <div className="flex items-center gap-2">
                      <div className="w-7 h-7 rounded-lg bg-gray-900 text-white flex items-center justify-center font-black text-xs">
                        iC
                      </div>
                      <div>
                        <h1 className="text-lg font-black tracking-tight text-gray-900 leading-tight">
                          ICanCode Limited
                        </h1>
                        <div className="text-xs font-bold text-gray-700">
                          費用報銷支出憑證 / 請款傳票 ({c.isPhysical ? '實體單據交收專用' : '會計與核數專用'})
                        </div>
                      </div>
                    </div>
                    <div className="text-[9px] text-gray-500 font-mono uppercase tracking-wider pl-9">
                      {c.isPhysical
                        ? 'Official Physical Receipt Reimbursement Voucher & Admin Handover Form'
                        : 'Official Electronic Expense Reimbursement Voucher & Accounting Settlement Copy'}
                    </div>
                  </div>

                  <div className="text-right space-y-0.5">
                    <div className={`inline-block px-2.5 py-0.5 ${c.isPhysical ? 'bg-amber-100 text-amber-900 border-amber-300' : 'bg-emerald-100 text-emerald-800 border-emerald-300'} border rounded font-black text-[11px]`}>
                      {c.isPhysical ? '📄 實體單據報銷 • 連同紙本遞交 Admin' : '📱 電子單據報銷 • 隨月薪發放'}
                    </div>
                    <div className="text-xs font-mono font-bold text-gray-700">
                      報銷編號: <span className="text-gray-900 font-black text-sm">{claimCode}</span>
                    </div>
                    <div className="text-[9px] text-gray-400 font-medium">
                      傳票: {voucherNo} • 列印: {new Date().toLocaleDateString('zh-HK')}
                    </div>
                  </div>
                </div>

                {/* Physical Claim Specific Notice Banner on PDF */}
                {c.isPhysical && (
                  <div className="p-2 bg-amber-50 border border-amber-300 rounded-lg text-[10px] text-amber-900 flex items-start justify-between">
                    <div>
                      <span className="font-black">📌 導師交單指引：</span>
                      <span>請導師將本 PDF 憑證列印，並將<strong>實體紙本收據/發票正本</strong>釘附於本頁，一同交給校務處 Admin 申請審核。</span>
                    </div>
                    <div className="font-mono font-bold text-xs shrink-0 pl-2 text-amber-800">
                      [{c.physicalReceiptReceived ? '✅ Admin 已簽收正本' : '⚠️ 待 Admin 簽收'}]
                    </div>
                  </div>
                )}

                {/* 2. Compact Unified Information & Breakdown Ledger Table */}
                <div className="space-y-1">
                  <table className="w-full text-[11px] border-collapse border border-gray-300">
                    <tbody>
                      <tr className="border-b border-gray-300">
                        <td className="w-24 p-1.5 bg-gray-100 font-bold text-gray-700 border-r border-gray-300">申請人姓名</td>
                        <td className="p-1.5 font-black text-gray-900 border-r border-gray-300">{c.applicantName} ({c.applicantRole})</td>
                        <td className="w-24 p-1.5 bg-gray-100 font-bold text-gray-700 border-r border-gray-300">導師編號/分校</td>
                        <td className="p-1.5 font-bold text-gray-900">{tutorId} • {getBranchName(c.branchId)}</td>
                      </tr>
                      <tr className="border-b border-gray-300">
                        <td className="p-1.5 bg-gray-100 font-bold text-gray-700 border-r border-gray-300">報銷編號</td>
                        <td className="p-1.5 font-mono font-black text-emerald-800 border-r border-gray-300">{claimCode}</td>
                        <td className="p-1.5 bg-gray-100 font-bold text-gray-700 border-r border-gray-300">單據形式 / 類別</td>
                        <td className="p-1.5 font-bold text-gray-900">
                          {c.isPhysical ? '📄 實體紙本單據' : '📱 電子單據'} • {c.category}
                        </td>
                      </tr>
                      <tr className="border-b border-gray-300">
                        <td className="p-1.5 bg-gray-100 font-bold text-gray-700 border-r border-gray-300">申請/審核日期</td>
                        <td className="p-1.5 font-mono text-gray-800 border-r border-gray-300">申請: {applyDate} | 審核: {reviewDate}</td>
                        <td className="p-1.5 bg-emerald-50 font-black text-emerald-900 border-r border-gray-300">報銷金額</td>
                        <td className="p-1.5 font-mono font-black text-sm text-emerald-700">
                          HK$ {c.amount.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                        </td>
                      </tr>
                      <tr className="border-b border-gray-300">
                        <td className="p-1.5 bg-gray-100 font-bold text-gray-700 border-r border-gray-300">費用事由說明</td>
                        <td colSpan={3} className="p-1.5 font-bold text-gray-900">
                          {c.title} {c.notes ? `(${c.notes})` : ''}
                        </td>
                      </tr>
                      <tr>
                        <td className="p-1.5 bg-gray-100 font-bold text-gray-700 border-r border-gray-300">款項結算方式</td>
                        <td colSpan={3} className="p-1.5 font-black text-emerald-800 bg-emerald-50/50">
                          📌 經批准後自動併入【月度薪資與打卡審計】隨同月薪結算發放 (隨同當月導師薪酬一同出糧)
                        </td>
                      </tr>
                    </tbody>
                  </table>
                </div>

                {/* 3. High-Definition Expanded Electronic/Physical Receipt Section */}
                <div className="space-y-1">
                  <div className="flex items-center justify-between text-xs font-black text-gray-900 border-l-4 border-emerald-600 pl-2">
                    <span>
                      {c.isPhysical ? '實體單據照片存證 (Captured Physical Receipt Photo)' : '電子發票 / 收據相片原本 (Attached Electronic Receipt Proof)'}
                    </span>
                    <span className="text-[10px] text-gray-500 font-normal">原始單據影像核驗存檔</span>
                  </div>

                  <div className="border-2 border-gray-300 rounded-xl p-2.5 bg-gray-50/90 text-center min-h-[340px] max-h-[460px] flex flex-col items-center justify-center shadow-xs">
                    {c.receiptUrl ? (
                      <div className="w-full h-full flex flex-col items-center justify-center space-y-1.5">
                        <img
                          src={c.receiptUrl}
                          alt="單據相片原本"
                          crossOrigin="anonymous"
                          className="max-h-[400px] w-auto max-w-[730px] object-contain mx-auto border border-gray-300 rounded-lg bg-white shadow-md"
                        />
                        <div className="text-[9px] text-gray-500 font-mono tracking-wider">
                          ✓ 單據影像已正式歸檔存證 (Receipt Image Captured & Verified for Audit • Claim: {claimCode})
                        </div>
                      </div>
                    ) : (
                      <div className="py-16 text-gray-400 space-y-2">
                        <Receipt className="w-12 h-12 mx-auto text-gray-300" />
                        <p className="text-xs font-medium">申請人未有檢附單據相片</p>
                      </div>
                    )}
                  </div>
                </div>

                {/* 4. Signatures & Accounting Verification Block */}
                <div className="space-y-1 pt-0.5">
                  <div className="text-xs font-black text-gray-800 border-l-4 border-emerald-600 pl-2">
                    審批主管與會計覆核簽章 (Sign-off & Accounting Authorization)
                  </div>
                  <div className="grid grid-cols-2 gap-6 text-xs border border-gray-300 rounded-lg p-2.5 bg-gray-50/70">
                    <div className="space-y-1.5">
                      <div className="font-bold text-gray-700 text-[11px]">1. 審批主管:</div>
                      <div className="border-b border-gray-400 font-bold text-emerald-800 pb-0.5">{c.reviewedBy || '總校 Master'}</div>
                      <div className="text-[9px] text-gray-500">審批日期: {reviewDate}</div>
                    </div>

                    <div className="space-y-1.5">
                      <div className="font-bold text-gray-700 text-[11px]">2. 會計審計與出糧對帳:</div>
                      <div className="border-b border-gray-400 font-bold text-gray-800 pb-0.5">隨月薪結算發放</div>
                      <div className="text-[9px] text-gray-500">會計傳票號: {voucherNo}</div>
                    </div>
                  </div>
                </div>

                {/* 5. Footer Disclaimer */}
                <div className="pt-1 border-t border-gray-300 text-[9px] text-gray-400 text-center font-mono">
                  CLAIM ID: {claimCode} • DOC ID: {c.id} • STATUS: {c.status.toUpperCase()} • ALL RIGHTS RESERVED
                </div>

              </div>
            );
          })()}
        </div>
      </div>

      {/* HIDDEN PRINT CONTAINER 2: BATCH ACCOUNTING EXPENSE CLAIMS SUMMARY REPORT (A4) */}
      <div className="fixed left-[-9999px] top-0 pointer-events-none z-[-50]">
        <div
          ref={batchVoucherPdfRef}
          style={{ width: '800px', minHeight: '1130px', backgroundColor: '#ffffff', color: '#111827' }}
          className="p-8 font-sans space-y-6"
        >
          {/* Header */}
          <div className="border-b-2 border-gray-900 pb-3 flex items-start justify-between">
            <div>
              <div className="text-base font-black text-gray-900 leading-tight">ICanCode Limited</div>
              <div className="text-xs font-bold text-gray-700">費用報銷審批與會計結算總表 (Accounting Summary Report)</div>
              <div className="text-[10px] text-gray-500 font-mono">匯出時間: {new Date().toLocaleString('zh-HK')}</div>
            </div>
            <div className="text-right">
              <div className="text-sm font-black text-emerald-700">
                報銷總額: HK$ {filteredClaims.reduce((s, c) => s + c.amount, 0).toLocaleString()}
              </div>
              <div className="text-xs font-bold text-gray-600">共 {filteredClaims.length} 筆報銷單據</div>
            </div>
          </div>

          {/* Table */}
          <table className="w-full text-xs border-collapse border border-gray-300">
            <thead className="bg-gray-100 font-black text-gray-700 border-b border-gray-300">
              <tr>
                <th className="p-2 border-r border-gray-300 text-center w-10">#</th>
                <th className="p-2 border-r border-gray-300 text-left">申請日期</th>
                <th className="p-2 border-r border-gray-300 text-left">申請人</th>
                <th className="p-2 border-r border-gray-300 text-left">分校</th>
                <th className="p-2 border-r border-gray-300 text-left">費用項目</th>
                <th className="p-2 border-r border-gray-300 text-center">類別</th>
                <th className="p-2 border-r border-gray-300 text-center">狀態</th>
                <th className="p-2 text-right">金額 (HK$)</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-200">
              {filteredClaims.map((c, idx) => (
                <tr key={`batch-print-row-${c.id || idx}-${idx}`}>
                  <td className="p-2 border-r border-gray-300 text-center font-mono">{idx + 1}</td>
                  <td className="p-2 border-r border-gray-300 font-mono whitespace-nowrap">{c.createdAt.split(' ')[0]}</td>
                  <td className="p-2 border-r border-gray-300 font-bold">{c.applicantName}</td>
                  <td className="p-2 border-r border-gray-300">{getBranchName(c.branchId)}</td>
                  <td className="p-2 border-r border-gray-300 font-medium">{c.title}</td>
                  <td className="p-2 border-r border-gray-300 text-center">{c.category}</td>
                  <td className="p-2 border-r border-gray-300 text-center font-bold">
                    {c.status === 'approved' || c.status === 'claimed' ? '已核准(併入月薪)' : c.status === 'pending' ? '待審核' : '已拒絕'}
                  </td>
                  <td className="p-2 text-right font-mono font-bold">HK$ {c.amount.toLocaleString()}</td>
                </tr>
              ))}
              <tr className="bg-gray-100 font-black border-t-2 border-gray-400">
                <td colSpan={7} className="p-2.5 text-right text-gray-800 border-r border-gray-300">總計 (TOTAL):</td>
                <td className="p-2.5 text-right font-mono text-emerald-700 text-sm">
                  HK$ {filteredClaims.reduce((s, c) => s + c.amount, 0).toLocaleString()}
                </td>
              </tr>
            </tbody>
          </table>

          {/* Signatures */}
          <div className="pt-4 border-t-2 border-gray-300 grid grid-cols-3 gap-4 text-xs">
            <div className="space-y-4">
              <div className="font-bold text-gray-700">製表人簽署:</div>
              <div className="border-b border-gray-400 pb-1 font-mono text-gray-300">________________________</div>
            </div>
            <div className="space-y-4">
              <div className="font-bold text-gray-700">主管審批簽署:</div>
              <div className="border-b border-gray-400 pb-1 font-mono text-gray-300">________________________</div>
            </div>
            <div className="space-y-4">
              <div className="font-bold text-gray-700">會計部覆核簽署:</div>
              <div className="border-b border-gray-400 pb-1 font-mono text-gray-300">________________________</div>
            </div>
          </div>
        </div>
      </div>

    </div>
  );
};

export default ExpenseClaims;
