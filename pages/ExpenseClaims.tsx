import React, { useState, useEffect, useMemo, useCallback } from 'react';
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
  Image as ImageIcon
} from 'lucide-react';
import { User as UserType, UserRole, Branch, ExpenseClaim, ExpenseClaimStatus, ExpenseClaimPaymentMethod } from '../types';
import { supabase, handleSupabaseError, getNowTimestamp } from '../supabase';

interface ExpenseClaimsProps {
  currentUser: UserType;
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

export const ExpenseClaims: React.FC<ExpenseClaimsProps> = ({
  currentUser,
  branches,
  addNotification,
  showModal
}) => {
  const isMaster = currentUser.role === UserRole.MASTER;

  const [claims, setClaims] = useState<ExpenseClaim[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [isSyncing, setIsSyncing] = useState<boolean>(false);

  // Filter States
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [selectedStatus, setSelectedStatus] = useState<string>('all');
  const [selectedCategory, setSelectedCategory] = useState<string>('all');
  const [selectedBranchId, setSelectedBranchId] = useState<string>('all');

  // Submit Claim Modal State
  const [isSubmitModalOpen, setIsSubmitModalOpen] = useState<boolean>(false);
  const [submitting, setSubmitting] = useState<boolean>(false);

  // New Claim Form Fields
  const [formTitle, setFormTitle] = useState<string>('');
  const [formCategory, setFormCategory] = useState<string>('教材雜費');
  const [formBranchId, setFormBranchId] = useState<string>('main');
  const [formAmount, setFormAmount] = useState<string>('');
  const [formNotes, setFormNotes] = useState<string>('');
  
  // Image Uploads for New Claim
  const [receiptUrl, setReceiptUrl] = useState<string>('');
  const [isUploadingReceipt, setIsUploadingReceipt] = useState<boolean>(false);

  const [paymentMethod, setPaymentMethod] = useState<ExpenseClaimPaymentMethod>('payme_qr');
  const [paymeQrUrl, setPaymeQrUrl] = useState<string>('');
  const [isUploadingPaymeQr, setIsUploadingPaymeQr] = useState<boolean>(false);
  const [paymentAccountInfo, setPaymentAccountInfo] = useState<string>('');

  // Selected Detail Modal State
  const [selectedClaim, setSelectedClaim] = useState<ExpenseClaim | null>(null);

  // Master Payment Proof Modal State
  const [isPaymentProofModalOpen, setIsPaymentProofModalOpen] = useState<boolean>(false);
  const [claimToPay, setClaimToPay] = useState<ExpenseClaim | null>(null);
  const [masterProofUrl, setMasterProofUrl] = useState<string>('');
  const [isUploadingMasterProof, setIsUploadingMasterProof] = useState<boolean>(false);
  const [processingPayment, setProcessingPayment] = useState<boolean>(false);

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
  const loadData = useCallback(async (isManual = false) => {
    if (isManual) setIsSyncing(true);
    else setLoading(true);

    try {
      const { data, error } = await supabase
        .from('expense_claims')
        .select('*')
        .order('created_at', { ascending: false });

      if (error) {
        console.warn('Supabase expense_claims query failed or table missing, falling back to local storage:', error.message);
        setClaims(loadLocalClaims());
      } else if (data) {
        const mapped: ExpenseClaim[] = data.map((item: any) => ({
          id: item.id,
          applicantId: item.applicant_id,
          applicantName: item.applicant_name,
          applicantRole: item.applicant_role as UserRole,
          branchId: item.branch_id,
          title: item.title,
          category: item.category,
          amount: Number(item.amount || 0),
          receiptUrl: item.receipt_url,
          paymentMethod: item.payment_method as ExpenseClaimPaymentMethod,
          paymeQrUrl: item.payme_qr_url,
          paymentAccountInfo: item.payment_account_info,
          notes: item.notes,
          status: item.status as ExpenseClaimStatus,
          rejectReason: item.reject_reason,
          masterPaymentProofUrl: item.master_payment_proof_url,
          masterPaidAt: item.master_paid_at,
          reviewedBy: item.reviewed_by,
          reviewedAt: item.reviewed_at,
          createdAt: item.created_at,
          updatedAt: item.updated_at
        }));
        setClaims(mapped);
        saveLocalClaims(mapped);
      }
    } catch (err) {
      console.error('Error loading expense claims:', err);
      setClaims(loadLocalClaims());
    } finally {
      setLoading(false);
      setIsSyncing(false);
    }
  }, []);

  useEffect(() => {
    loadData();
  }, [loadData]);

  // Handle New Receipt Image Selected
  const handleReceiptFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setIsUploadingReceipt(true);
    try {
      addNotification('正在處理電子單據圖片...', 'info');
      const url = await processAndUploadImage(file);
      setReceiptUrl(url);
      addNotification('電子單據上傳成功！', 'success');
    } catch (err: any) {
      addNotification('單據上傳失敗：' + (err.message || '請重新選擇圖片'), 'error');
    } finally {
      setIsUploadingReceipt(false);
      e.target.value = '';
    }
  };

  // Handle PayMe QR Code File Selected
  const handlePaymeQrFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setIsUploadingPaymeQr(true);
    try {
      addNotification('正在上傳 PayMe QR Code 圖片...', 'info');
      const url = await processAndUploadImage(file);
      setPaymeQrUrl(url);
      addNotification('PayMe QR Code 上傳成功！', 'success');
    } catch (err: any) {
      addNotification('PayMe QR 上傳失敗：' + (err.message || '請重新選擇圖片'), 'error');
    } finally {
      setIsUploadingPaymeQr(false);
      e.target.value = '';
    }
  };

  // Handle Master Payment Proof File Selected
  const handleMasterProofFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setIsUploadingMasterProof(true);
    try {
      addNotification('正在上傳轉數證明截圖...', 'info');
      const url = await processAndUploadImage(file);
      setMasterProofUrl(url);
      addNotification('轉數證明圖片上傳成功！', 'success');
    } catch (err: any) {
      addNotification('圖片上傳失敗：' + (err.message || '請重試'), 'error');
    } finally {
      setIsUploadingMasterProof(false);
      e.target.value = '';
    }
  };

  // Reset New Claim Form
  const resetForm = () => {
    setFormTitle('');
    setFormCategory('教材雜費');
    setFormBranchId(currentUser.branchId || 'main');
    setFormAmount('');
    setFormNotes('');
    setReceiptUrl('');
    setPaymentMethod('payme_qr');
    setPaymeQrUrl('');
    setPaymentAccountInfo('');
  };

  // Submit New Claim Handler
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
      addNotification('必須上傳電子單據！無電子單據不可提交報銷', 'error');
      return;
    }

    if (paymentMethod === 'payme_qr' && !paymeQrUrl && !paymentAccountInfo.trim()) {
      addNotification('請上傳 PayMe QR Code 圖片或填寫電話號碼', 'error');
      return;
    }

    if ((paymentMethod === 'fps_phone' || paymentMethod === 'bank_transfer') && !paymentAccountInfo.trim()) {
      addNotification('請填寫轉數快/電話號碼/銀行戶口資料', 'error');
      return;
    }

    setSubmitting(true);
    const now = getNowTimestamp();
    const newClaim: ExpenseClaim = {
      id: `CLAIM-${Date.now()}-${Math.random().toString(36).substr(2, 4).toUpperCase()}`,
      applicantId: currentUser.id,
      applicantName: currentUser.fullName || currentUser.username,
      applicantRole: currentUser.role,
      branchId: formBranchId,
      title: formTitle.trim(),
      category: formCategory,
      amount: Math.round(numericAmount * 100) / 100,
      receiptUrl,
      paymentMethod,
      paymeQrUrl: paymentMethod === 'payme_qr' ? paymeQrUrl : undefined,
      paymentAccountInfo: paymentAccountInfo.trim() || undefined,
      notes: formNotes.trim() || undefined,
      status: 'pending',
      createdAt: now,
      updatedAt: now
    };

    try {
      const dbRecord = {
        id: newClaim.id,
        applicant_id: newClaim.applicantId,
        applicant_name: newClaim.applicantName,
        applicant_role: newClaim.applicantRole,
        branch_id: newClaim.branchId,
        title: newClaim.title,
        category: newClaim.category,
        amount: newClaim.amount,
        receipt_url: newClaim.receiptUrl,
        payment_method: newClaim.paymentMethod,
        payme_qr_url: newClaim.paymeQrUrl || null,
        payment_account_info: newClaim.paymentAccountInfo || null,
        notes: newClaim.notes || null,
        status: newClaim.status,
        created_at: newClaim.createdAt,
        updated_at: newClaim.updatedAt
      };

      const { error } = await supabase.from('expense_claims').insert([dbRecord]);
      if (error) {
        console.warn('Supabase insert warning:', error.message);
      }

      const updatedList = [newClaim, ...claims];
      setClaims(updatedList);
      saveLocalClaims(updatedList);

      addNotification('報銷申請已成功提交！等待 Master 審核。', 'success');
      setIsSubmitModalOpen(false);
      resetForm();
    } catch (err: any) {
      console.error('Submit claim error:', err);
      addNotification('提交失敗：' + (err.message || '請稍後再試'), 'error');
    } finally {
      setSubmitting(false);
    }
  };

  // Master Approval Handler
  const handleApproveClaim = async (claim: ExpenseClaim) => {
    if (!isMaster) return;

    showModal({
      title: '✅ 批准此項報銷申請？',
      message: `確定批准 ${claim.applicantName} 提交的「${claim.title}」（HK$ ${claim.amount}）？\n批准後將進入「待付款 / 待轉數」狀態，需由 Master 完成轉數並上傳截圖。`,
      confirmLabel: '確認批准',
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
          const { error } = await supabase
            .from('expense_claims')
            .update({
              status: 'approved',
              reviewed_by: updatedClaim.reviewedBy,
              reviewed_at: updatedClaim.reviewedAt,
              updated_at: updatedClaim.updatedAt
            })
            .eq('id', claim.id);

          if (error) console.warn('Supabase update warning:', error.message);

          const updatedList = claims.map(c => c.id === claim.id ? updatedClaim : c);
          setClaims(updatedList);
          saveLocalClaims(updatedList);
          if (selectedClaim?.id === claim.id) setSelectedClaim(updatedClaim);

          addNotification('已成功批准此項報銷！現可於「待轉數」頁面安排轉數。', 'success');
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
          const { error } = await supabase
            .from('expense_claims')
            .update({
              status: 'rejected',
              reject_reason: reason,
              reviewed_by: updatedClaim.reviewedBy,
              reviewed_at: updatedClaim.reviewedAt,
              updated_at: updatedClaim.updatedAt
            })
            .eq('id', claim.id);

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

  // Open Payment Proof Modal
  const openPaymentProofModal = (claim: ExpenseClaim) => {
    setClaimToPay(claim);
    setMasterProofUrl('');
    setIsPaymentProofModalOpen(true);
  };

  // Master Mark Paid & Upload Proof Handler
  const handleConfirmMasterPayment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!claimToPay || !isMaster) return;

    if (!masterProofUrl) {
      addNotification('必須上傳轉數成功截圖/照片方可完成報銷！', 'error');
      return;
    }

    setProcessingPayment(true);
    const now = getNowTimestamp();

    const updatedClaim: ExpenseClaim = {
      ...claimToPay,
      status: 'claimed',
      masterPaymentProofUrl: masterProofUrl,
      masterPaidAt: now,
      reviewedBy: currentUser.fullName || currentUser.username,
      reviewedAt: now,
      updatedAt: now
    };

    try {
      const { error } = await supabase
        .from('expense_claims')
        .update({
          status: 'claimed',
          master_payment_proof_url: masterProofUrl,
          master_paid_at: now,
          reviewed_by: updatedClaim.reviewedBy,
          reviewed_at: updatedClaim.reviewedAt,
          updated_at: updatedClaim.updatedAt
        })
        .eq('id', claimToPay.id);

      if (error) console.warn('Supabase update warning:', error.message);

      const updatedList = claims.map(c => c.id === claimToPay.id ? updatedClaim : c);
      setClaims(updatedList);
      saveLocalClaims(updatedList);
      if (selectedClaim?.id === claimToPay.id) setSelectedClaim(updatedClaim);

      addNotification('已成功完成轉數及上傳證明！此單據狀態已轉為「已完成報銷」。', 'success');
      setIsPaymentProofModalOpen(false);
      setClaimToPay(null);
      setMasterProofUrl('');
    } catch (err: any) {
      addNotification('操作失敗：' + (err.message || '請重試'), 'error');
    } finally {
      setProcessingPayment(false);
    }
  };

  // Delete / Cancel Claim Handler (for applicant in pending status)
  const handleDeleteClaim = async (claim: ExpenseClaim) => {
    const isOwner = claim.applicantId === currentUser.id;
    if (!isOwner && !isMaster) {
      addNotification('權限不足：只能撤回自己的報銷申請', 'error');
      return;
    }

    if (claim.status !== 'pending' && !isMaster) {
      addNotification('已審核的報銷申請無法撤回，請聯絡 Master 處理', 'error');
      return;
    }

    showModal({
      title: '🗑️ 確定撤回/刪除此報銷申請？',
      message: `將刪除「${claim.title}」（HK$ ${claim.amount}）的申請紀錄，此動作無法復原。`,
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

          addNotification('已成功刪除報銷紀錄。', 'success');
          return true;
        } catch (err: any) {
          addNotification('刪除失敗：' + (err.message || '請重試'), 'error');
          return false;
        }
      }
    });
  };

  // Filtered Claims
  const filteredClaims = useMemo(() => {
    return claims.filter(item => {
      // Branch filter (if non-master, automatically restrict to user's branch unless master)
      if (!isMaster && item.applicantId !== currentUser.id && item.branchId !== currentUser.branchId) {
        return false;
      }
      if (selectedBranchId !== 'all' && item.branchId !== selectedBranchId) {
        return false;
      }

      // Status filter
      if (selectedStatus !== 'all' && item.status !== selectedStatus) {
        return false;
      }

      // Category filter
      if (selectedCategory !== 'all' && item.category !== selectedCategory) {
        return false;
      }

      // Search query
      if (searchQuery.trim()) {
        const q = searchQuery.toLowerCase().trim();
        const titleMatch = item.title.toLowerCase().includes(q);
        const nameMatch = item.applicantName.toLowerCase().includes(q);
        const infoMatch = (item.paymentAccountInfo || '').toLowerCase().includes(q);
        const idMatch = item.id.toLowerCase().includes(q);
        if (!titleMatch && !nameMatch && !infoMatch && !idMatch) {
          return false;
        }
      }

      return true;
    });
  }, [claims, isMaster, currentUser, selectedBranchId, selectedStatus, selectedCategory, searchQuery]);

  // Statistics
  const stats = useMemo(() => {
    const totalClaimedAmount = claims
      .filter(c => c.status === 'claimed')
      .reduce((sum, c) => sum + c.amount, 0);

    const pendingReviewList = claims.filter(c => c.status === 'pending');
    const pendingReviewCount = pendingReviewList.length;
    const pendingReviewAmount = pendingReviewList.reduce((sum, c) => sum + c.amount, 0);

    const approvedList = claims.filter(c => c.status === 'approved');
    const approvedCount = approvedList.length;
    const approvedAmount = approvedList.reduce((sum, c) => sum + c.amount, 0);

    const myPendingCount = claims.filter(c => c.applicantId === currentUser.id && c.status === 'pending').length;

    return {
      totalClaimedAmount,
      pendingReviewCount,
      pendingReviewAmount,
      approvedCount,
      approvedAmount,
      myPendingCount
    };
  }, [claims, currentUser]);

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
        return (
          <span className="px-2.5 py-1 bg-blue-500/10 text-blue-600 dark:text-blue-400 border border-blue-500/20 rounded-full font-black text-[10px] flex items-center gap-1 shrink-0">
            <CreditCard className="w-3 h-3" />
            <span>已批准 (待轉數)</span>
          </span>
        );
      case 'claimed':
        return (
          <span className="px-2.5 py-1 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border border-emerald-500/20 rounded-full font-black text-[10px] flex items-center gap-1 shrink-0">
            <CheckCircle2 className="w-3 h-3" />
            <span>已完成報銷 (已轉數)</span>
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
                  <span>電子單據費用報銷</span>
                  <span className="text-xs font-black bg-emerald-500 text-gray-950 px-2 py-0.5 rounded-full uppercase">
                    總校專用
                  </span>
                </h1>
                <p className="text-xs text-emerald-100/80 font-bold mt-0.5">
                  只限電子單據，支援 PayMe / 轉數快 (FPS) 報銷，經 Master 審核批准及撥款轉數憑證上傳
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
                <span>申請報銷 (電子單)</span>
              </button>
            </div>
          </div>

          <div className="bg-white/10 backdrop-blur-md border border-white/10 rounded-2xl p-3 text-xs text-emerald-50/90 font-medium flex items-center gap-2.5">
            <AlertCircle className="w-4 h-4 text-emerald-300 shrink-0" />
            <span>
              <strong>溫馨提示：</strong> 所有報銷申請<strong>必須附上電子單據照片</strong>。Master 批准後將安排轉數，並會上傳轉數成功截圖供審計備查。
            </span>
          </div>
        </div>
      </div>

      {/* Summary Statistics Cards */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-3 sm:gap-4">
        <div className="bg-white dark:bg-dark-card border border-gray-100 dark:border-dark-border p-4 rounded-2xl shadow-sm space-y-1">
          <div className="text-[10px] font-black text-gray-400 uppercase tracking-wider flex items-center gap-1">
            <CheckCircle2 className="w-3.5 h-3.5 text-emerald-500" />
            <span>累積已報銷總額</span>
          </div>
          <div className="text-xl sm:text-2xl font-black text-emerald-600 dark:text-emerald-400">
            HK$ {stats.totalClaimedAmount.toLocaleString()}
          </div>
          <div className="text-[10px] text-gray-400 font-bold">已轉數完成並結算</div>
        </div>

        <div className="bg-white dark:bg-dark-card border border-gray-100 dark:border-dark-border p-4 rounded-2xl shadow-sm space-y-1">
          <div className="text-[10px] font-black text-amber-500 uppercase tracking-wider flex items-center gap-1">
            <Clock className="w-3.5 h-3.5" />
            <span>待 Master 審核</span>
          </div>
          <div className="text-xl sm:text-2xl font-black text-amber-500">
            {stats.pendingReviewCount} <span className="text-xs font-normal text-gray-400">筆</span>
          </div>
          <div className="text-[10px] text-gray-400 font-bold">
            涉及 HK$ {stats.pendingReviewAmount.toLocaleString()}
          </div>
        </div>

        <div className="bg-white dark:bg-dark-card border border-gray-100 dark:border-dark-border p-4 rounded-2xl shadow-sm space-y-1">
          <div className="text-[10px] font-black text-blue-500 uppercase tracking-wider flex items-center gap-1">
            <CreditCard className="w-3.5 h-3.5" />
            <span>待付款 / 轉數</span>
          </div>
          <div className="text-xl sm:text-2xl font-black text-blue-600 dark:text-blue-400">
            {stats.approvedCount} <span className="text-xs font-normal text-gray-400">筆</span>
          </div>
          <div className="text-[10px] text-gray-400 font-bold">
            共需轉數 HK$ {stats.approvedAmount.toLocaleString()}
          </div>
        </div>

        <div className="bg-white dark:bg-dark-card border border-gray-100 dark:border-dark-border p-4 rounded-2xl shadow-sm space-y-1">
          <div className="text-[10px] font-black text-gray-400 uppercase tracking-wider flex items-center gap-1">
            <User className="w-3.5 h-3.5 text-brand-blue" />
            <span>我的待審核單據</span>
          </div>
          <div className="text-xl sm:text-2xl font-black text-gray-800 dark:text-gray-200">
            {stats.myPendingCount} <span className="text-xs font-normal text-gray-400">筆</span>
          </div>
          <div className="text-[10px] text-gray-400 font-bold">本人提交之申請</div>
        </div>
      </div>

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
              placeholder="搜尋報銷事由、申請人、電話或單號..."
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
            {/* Category Filter */}
            <select
              value={selectedCategory}
              onChange={(e) => setSelectedCategory(e.target.value)}
              className="px-3 py-2 bg-gray-50 dark:bg-dark-bg border border-gray-200 dark:border-dark-border rounded-xl text-xs font-bold text-gray-700 dark:text-gray-200 outline-none focus:ring-2 focus:ring-emerald-500"
            >
              <option value="all">所有類別</option>
              {CATEGORY_OPTIONS.map(cat => (
                <option key={cat} value={cat}>{cat}</option>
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
                {branches.map(b => (
                  <option key={b.id} value={b.id}>{b.name}</option>
                ))}
              </select>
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
            全部單據 ({claims.length})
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
            <span>待 Master 審核 ({claims.filter(c => c.status === 'pending').length})</span>
          </button>

          <button
            onClick={() => setSelectedStatus('approved')}
            className={`px-3.5 py-1.5 rounded-xl transition-all whitespace-nowrap flex items-center gap-1.5 ${
              selectedStatus === 'approved'
                ? 'bg-blue-600 text-white shadow-xs'
                : 'bg-blue-500/10 text-blue-600 dark:text-blue-400 hover:bg-blue-500/20'
            }`}
          >
            <CreditCard className="w-3.5 h-3.5" />
            <span>待轉數 / 付款 ({claims.filter(c => c.status === 'approved').length})</span>
          </button>

          <button
            onClick={() => setSelectedStatus('claimed')}
            className={`px-3.5 py-1.5 rounded-xl transition-all whitespace-nowrap flex items-center gap-1.5 ${
              selectedStatus === 'claimed'
                ? 'bg-emerald-600 text-white shadow-xs'
                : 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 hover:bg-emerald-500/20'
            }`}
          >
            <CheckCircle2 className="w-3.5 h-3.5" />
            <span>已完成報銷 ({claims.filter(c => c.status === 'claimed').length})</span>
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
            <span>已拒絕 ({claims.filter(c => c.status === 'rejected').length})</span>
          </button>
        </div>
      </div>

      {/* Claims List */}
      {loading ? (
        <div className="flex flex-col items-center justify-center p-12 bg-white dark:bg-dark-card rounded-2xl border border-gray-100 dark:border-dark-border">
          <div className="w-10 h-10 border-4 border-emerald-500/20 border-t-emerald-500 rounded-full animate-spin mb-3" />
          <p className="text-xs font-bold text-gray-500">正在加載報銷數據...</p>
        </div>
      ) : filteredClaims.length === 0 ? (
        <div className="bg-white dark:bg-dark-card border border-gray-100 dark:border-dark-border rounded-2xl p-12 text-center space-y-3">
          <div className="w-16 h-16 rounded-full bg-gray-50 dark:bg-dark-bg text-gray-400 flex items-center justify-center mx-auto">
            <Receipt className="w-8 h-8" />
          </div>
          <h3 className="text-sm font-black text-gray-800 dark:text-gray-200">未有符合條件的報銷單據</h3>
          <p className="text-xs text-gray-400 max-w-sm mx-auto">
            可以點擊右上角「申請報銷」提交您的第一筆電子單據報銷申請。
          </p>
          <button
            type="button"
            onClick={() => {
              resetForm();
              setIsSubmitModalOpen(true);
            }}
            className="px-4 py-2 bg-emerald-600 hover:bg-emerald-700 text-white font-black text-xs rounded-xl shadow-md transition-all inline-flex items-center gap-1.5"
          >
            <Plus className="w-4 h-4" />
            <span>立即申請報銷</span>
          </button>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {filteredClaims.map((claim) => {
            const isOwner = claim.applicantId === currentUser.id;

            return (
              <div
                key={claim.id}
                className="bg-white dark:bg-dark-card border border-gray-100 dark:border-dark-border rounded-2xl p-5 shadow-sm hover:shadow-md transition-all space-y-3.5 flex flex-col justify-between relative group"
              >
                {/* Header & Status */}
                <div className="space-y-2">
                  <div className="flex items-start justify-between gap-2">
                    <div className="space-y-1 min-w-0">
                      <div className="flex items-center gap-1.5 flex-wrap">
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
                    </div>
                    {getStatusBadge(claim.status)}
                  </div>

                  {/* Amount Display */}
                  <div className="bg-gray-50 dark:bg-dark-bg p-3 rounded-xl border border-gray-100 dark:border-dark-border flex items-center justify-between">
                    <span className="text-[10px] font-bold text-gray-500 uppercase">報銷金額</span>
                    <span className="text-lg font-black text-emerald-600 dark:text-emerald-400">
                      HK$ {claim.amount.toLocaleString()}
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

                  <div className="flex items-center justify-between text-[11px]">
                    <span className="text-gray-400 font-medium flex items-center gap-1">
                      <CreditCard className="w-3.5 h-3.5 text-gray-400" />
                      <span>收款方式：</span>
                    </span>
                    <span className="font-bold text-gray-800 dark:text-gray-200">
                      {claim.paymentMethod === 'payme_qr' ? 'PayMe QR Code' : claim.paymentMethod === 'fps_phone' ? '轉數快 / 電話' : '銀行戶口'}
                      {claim.paymentAccountInfo ? ` (${claim.paymentAccountInfo})` : ''}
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
                    <span>查看單據與詳情</span>
                  </button>

                  {/* Master Actions */}
                  {isMaster && claim.status === 'pending' && (
                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        type="button"
                        onClick={() => handleApproveClaim(claim)}
                        className="py-1.5 px-2.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-[10px] font-black shadow-xs transition-all"
                        title="批准此報銷"
                      >
                        批准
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

                  {isMaster && claim.status === 'approved' && (
                    <button
                      type="button"
                      onClick={() => openPaymentProofModal(claim)}
                      className="py-1.5 px-3 bg-blue-600 hover:bg-blue-700 text-white rounded-xl text-xs font-black shadow-xs transition-all flex items-center gap-1 shrink-0"
                    >
                      <Upload className="w-3.5 h-3.5" />
                      <span>上傳轉數憑證</span>
                    </button>
                  )}

                  {/* Applicant Delete (Pending state) */}
                  {(isOwner || isMaster) && claim.status === 'pending' && (
                    <button
                      type="button"
                      onClick={() => handleDeleteClaim(claim)}
                      className="p-1.5 hover:bg-rose-50 text-gray-400 hover:text-rose-500 rounded-lg transition-colors"
                      title="撤回/刪除報銷申請"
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

      {/* MODAL 1: SUBMIT NEW CLAIM (電子單據報銷) */}
      {isSubmitModalOpen && (
        <div className="fixed inset-0 bg-black/60 backdrop-blur-xs flex items-center justify-center p-3 sm:p-4 z-50 animate-in fade-in">
          <div className="bg-white dark:bg-dark-card border border-gray-100 dark:border-dark-border rounded-3xl w-full max-w-xl shadow-2xl overflow-hidden flex flex-col max-h-[90vh]">
            
            {/* Modal Header */}
            <div className="p-5 border-b border-gray-100 dark:border-dark-border flex items-center justify-between bg-gradient-to-r from-emerald-600 to-teal-700 text-white shrink-0">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-2xl bg-white/20 flex items-center justify-center font-black">
                  <Receipt className="w-5 h-5 text-white" />
                </div>
                <div>
                  <h3 className="text-base font-black text-white">申請電子單據費用報銷</h3>
                  <p className="text-[10px] text-emerald-100 font-medium">只限總校電子單據，需經 Master 審核批准</p>
                </div>
              </div>
              <button
                onClick={() => setIsSubmitModalOpen(false)}
                className="p-2 hover:bg-white/20 rounded-xl text-white transition-colors"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Modal Body */}
            <form onSubmit={handleSubmitClaim} className="p-5 overflow-y-auto space-y-4 text-xs flex-1">
              
              {/* Mandatory Notice */}
              <div className="bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-800/50 p-3 rounded-2xl flex items-start gap-2.5">
                <AlertCircle className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
                <div className="space-y-0.5 text-emerald-900 dark:text-emerald-200">
                  <span className="font-black text-xs block">單據規範聲明：</span>
                  <p className="text-[11px] leading-relaxed">
                    本系統<strong>只限電子單據</strong>（例如：電子發票、線上付款截圖、掃描單據）。提交後將送交 Master 審核，批准後由 Master 安排轉數並上傳轉數成功截圖。
                  </p>
                </div>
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
                    {CATEGORY_OPTIONS.map(cat => (
                      <option key={cat} value={cat}>{cat}</option>
                    ))}
                  </select>
                </div>

                <div className="space-y-1">
                  <label className="font-black text-gray-700 dark:text-gray-300">
                    報銷銀碼 (HKD) <span className="text-rose-500">*</span>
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
                    {branches.filter(b => b.id === 'main' || b.type === 'main').map(b => (
                      <option key={b.id} value={b.id}>{b.name}</option>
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

              {/* Electronic Receipt Upload Section */}
              <div className="space-y-1.5 pt-2 border-t border-gray-100 dark:border-dark-border">
                <label className="font-black text-gray-800 dark:text-gray-200 flex items-center justify-between">
                  <span>上傳電子單據圖片 <span className="text-rose-500">* (只限電子單)</span></span>
                  {receiptUrl && <span className="text-emerald-600 font-bold text-[10px]">✓ 已完成上傳</span>}
                </label>

                {receiptUrl ? (
                  <div className="relative group rounded-2xl overflow-hidden border-2 border-emerald-500/30 bg-gray-50 dark:bg-dark-bg p-2 flex items-center justify-between gap-3">
                    <img
                      src={receiptUrl}
                      alt="電子單據預覽"
                      className="w-16 h-16 object-cover rounded-xl border border-gray-200 shrink-0 cursor-pointer hover:opacity-90"
                      onClick={() => setZoomImageUrl(receiptUrl)}
                    />
                    <div className="flex-1 min-w-0">
                      <p className="font-bold text-gray-800 dark:text-gray-200 truncate">電子單據已成功載入</p>
                      <p className="text-[10px] text-gray-400">可點擊圖片放大預覽審核效果</p>
                    </div>
                    <button
                      type="button"
                      onClick={() => setReceiptUrl('')}
                      className="p-1.5 bg-rose-50 text-rose-600 hover:bg-rose-100 rounded-xl text-xs font-bold transition-colors"
                    >
                      重新上傳
                    </button>
                  </div>
                ) : (
                  <label className="border-2 border-dashed border-gray-300 dark:border-dark-border hover:border-emerald-500 rounded-2xl p-4 text-center block cursor-pointer bg-gray-50/50 dark:bg-dark-bg/50 hover:bg-emerald-500/5 transition-all">
                    <input
                      type="file"
                      accept="image/*"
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
                        <Upload className="w-7 h-7 text-gray-400 mx-auto" />
                        <div className="font-black text-gray-700 dark:text-gray-300">點擊選擇單據圖片 / 相片</div>
                        <p className="text-[10px] text-gray-400 font-medium">支援 JPEG, PNG, WebP 電子發票或購物截圖</p>
                      </div>
                    )}
                  </label>
                )}
              </div>

              {/* Payment Method / Collection Info */}
              <div className="space-y-2 pt-2 border-t border-gray-100 dark:border-dark-border">
                <label className="font-black text-gray-800 dark:text-gray-200 block">
                  選擇收款方式 (Master 將以此方式轉數給您) <span className="text-rose-500">*</span>
                </label>

                <div className="grid grid-cols-3 gap-2">
                  <button
                    type="button"
                    onClick={() => setPaymentMethod('payme_qr')}
                    className={`p-2.5 rounded-xl border text-center font-black transition-all flex flex-col items-center gap-1 ${
                      paymentMethod === 'payme_qr'
                        ? 'border-emerald-500 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 shadow-xs'
                        : 'border-gray-200 dark:border-dark-border text-gray-600 dark:text-gray-400 hover:bg-gray-50'
                    }`}
                  >
                    <QrCode className="w-4 h-4" />
                    <span>PayMe QR Code</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => setPaymentMethod('fps_phone')}
                    className={`p-2.5 rounded-xl border text-center font-black transition-all flex flex-col items-center gap-1 ${
                      paymentMethod === 'fps_phone'
                        ? 'border-emerald-500 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 shadow-xs'
                        : 'border-gray-200 dark:border-dark-border text-gray-600 dark:text-gray-400 hover:bg-gray-50'
                    }`}
                  >
                    <Phone className="w-4 h-4" />
                    <span>轉數快 (FPS) / 電話</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => setPaymentMethod('bank_transfer')}
                    className={`p-2.5 rounded-xl border text-center font-black transition-all flex flex-col items-center gap-1 ${
                      paymentMethod === 'bank_transfer'
                        ? 'border-emerald-500 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 shadow-xs'
                        : 'border-gray-200 dark:border-dark-border text-gray-600 dark:text-gray-400 hover:bg-gray-50'
                    }`}
                  >
                    <Building2 className="w-4 h-4" />
                    <span>銀行戶口轉帳</span>
                  </button>
                </div>

                {/* Sub-inputs based on payment method */}
                {paymentMethod === 'payme_qr' && (
                  <div className="p-3 bg-gray-50 dark:bg-dark-bg border border-gray-200 dark:border-dark-border rounded-2xl space-y-3">
                    <div className="space-y-1">
                      <label className="font-bold text-gray-700 dark:text-gray-300 text-[11px] block">
                        上傳 PayMe QR Code 圖片
                      </label>
                      {paymeQrUrl ? (
                        <div className="flex items-center gap-3">
                          <img
                            src={paymeQrUrl}
                            alt="PayMe QR Code"
                            className="w-14 h-14 object-cover rounded-xl border border-gray-300 cursor-pointer"
                            onClick={() => setZoomImageUrl(paymeQrUrl)}
                          />
                          <button
                            type="button"
                            onClick={() => setPaymeQrUrl('')}
                            className="px-2.5 py-1 bg-rose-50 text-rose-600 rounded-lg text-xs font-bold"
                          >
                            移除並重新上傳
                          </button>
                        </div>
                      ) : (
                        <label className="px-3 py-2 bg-white dark:bg-dark-card border border-gray-200 dark:border-dark-border rounded-xl text-center block cursor-pointer hover:border-emerald-500 transition-all font-bold text-gray-700 dark:text-gray-300">
                          <input
                            type="file"
                            accept="image/*"
                            className="hidden"
                            onChange={handlePaymeQrFileChange}
                            disabled={isUploadingPaymeQr}
                          />
                          {isUploadingPaymeQr ? '上傳 PayMe QR 中...' : '+ 點擊選擇 PayMe QR Code 圖片'}
                        </label>
                      )}
                    </div>

                    <div className="space-y-1">
                      <label className="font-bold text-gray-700 dark:text-gray-300 text-[11px] block">
                        PayMe 聯絡電話 / 備註資訊 (選填)
                      </label>
                      <input
                        type="text"
                        value={paymentAccountInfo}
                        onChange={(e) => setPaymentAccountInfo(e.target.value)}
                        placeholder="例如：61234567 (Chan Tai Man)"
                        className="w-full p-2 bg-white dark:bg-dark-card border border-gray-200 dark:border-dark-border rounded-xl font-bold"
                      />
                    </div>
                  </div>
                )}

                {(paymentMethod === 'fps_phone' || paymentMethod === 'bank_transfer') && (
                  <div className="p-3 bg-gray-50 dark:bg-dark-bg border border-gray-200 dark:border-dark-border rounded-2xl space-y-1">
                    <label className="font-bold text-gray-700 dark:text-gray-300 text-[11px] block">
                      {paymentMethod === 'fps_phone' ? '轉數快電話號碼 / FPS ID' : '銀行名稱、分行與戶口號碼'} <span className="text-rose-500">*</span>
                    </label>
                    <input
                      type="text"
                      required
                      value={paymentAccountInfo}
                      onChange={(e) => setPaymentAccountInfo(e.target.value)}
                      placeholder={
                        paymentMethod === 'fps_phone' 
                          ? '例如：91234567 (轉數快電話) 或 12345678 (FPS ID)' 
                          : '例如：恆生銀行 123-456789-001 (Chan Tai Man)'
                      }
                      className="w-full p-2.5 bg-white dark:bg-dark-card border border-gray-200 dark:border-dark-border rounded-xl font-bold focus:ring-2 focus:ring-emerald-500 outline-none"
                    />
                  </div>
                )}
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
                  placeholder="補充說明報銷用途，例如：為沙田分校 Python 課堂採購材料"
                  className="w-full p-2.5 bg-gray-50 dark:bg-dark-bg border border-gray-200 dark:border-dark-border rounded-xl font-medium focus:ring-2 focus:ring-emerald-500 outline-none resize-none"
                />
              </div>

              {/* Modal Footer Buttons */}
              <div className="pt-3 border-t border-gray-100 dark:border-dark-border flex items-center justify-end gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => setIsSubmitModalOpen(false)}
                  className="px-4 py-2 bg-gray-100 hover:bg-gray-200 dark:bg-dark-bg dark:hover:bg-gray-800 text-gray-700 dark:text-gray-300 font-bold rounded-xl transition-colors"
                >
                  取消
                </button>
                <button
                  type="submit"
                  disabled={submitting}
                  className="px-6 py-2 bg-emerald-600 hover:bg-emerald-700 text-white font-black rounded-xl shadow-md transition-all flex items-center gap-1.5 disabled:opacity-50"
                >
                  <Send className="w-4 h-4" />
                  <span>{submitting ? '提交申請中...' : '提交報銷申請'}</span>
                </button>
              </div>

            </form>
          </div>
        </div>
      )}

      {/* MODAL 2: CLAIM DETAIL VIEW (查看報銷審核與細節) */}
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
                    <span className="text-[10px] text-gray-400 font-mono font-normal">#{selectedClaim.id}</span>
                  </h3>
                  <p className="text-[10px] text-gray-400">查看單據細節、轉數號碼與審核證明</p>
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
                  <div className="mt-0.5">{getStatusBadge(selectedClaim.status)}</div>
                </div>
                <div className="text-right">
                  <span className="text-[10px] text-gray-400 font-bold block">報銷總額</span>
                  <span className="text-xl font-black text-emerald-600 dark:text-emerald-400">
                    HK$ {selectedClaim.amount.toLocaleString()}
                  </span>
                </div>
              </div>

              {/* Reject Reason if Rejected */}
              {selectedClaim.status === 'rejected' && selectedClaim.rejectReason && (
                <div className="bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-800/50 p-3 rounded-2xl space-y-1 text-rose-800 dark:text-rose-200">
                  <span className="font-black text-xs block flex items-center gap-1">
                    <XCircle className="w-4 h-4 text-rose-500" />
                    <span>Master 拒絕原因：</span>
                  </span>
                  <p className="text-xs font-bold pl-5">{selectedClaim.rejectReason}</p>
                </div>
              )}

              {/* Info Grid */}
              <div className="grid grid-cols-2 gap-3 bg-gray-50/50 dark:bg-dark-bg/50 p-3.5 rounded-2xl border border-gray-100 dark:border-dark-border">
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
              </div>

              {/* Payment Info Box for Master Transfer */}
              <div className="p-3.5 bg-blue-50/60 dark:bg-blue-950/20 border border-blue-200 dark:border-blue-900/40 rounded-2xl space-y-2">
                <div className="flex items-center justify-between">
                  <span className="font-black text-blue-900 dark:text-blue-300 flex items-center gap-1.5 text-xs">
                    <CreditCard className="w-4 h-4 text-blue-600" />
                    <span>申請人指定之轉數收款資料：</span>
                  </span>
                  <span className="px-2 py-0.5 bg-blue-600 text-white font-black rounded-md text-[10px]">
                    {selectedClaim.paymentMethod === 'payme_qr' ? 'PayMe' : selectedClaim.paymentMethod === 'fps_phone' ? '轉數快 FPS' : '銀行轉帳'}
                  </span>
                </div>

                <div className="text-xs space-y-2 text-blue-900 dark:text-blue-200">
                  {selectedClaim.paymentAccountInfo && (
                    <div className="flex items-center justify-between bg-white dark:bg-dark-card p-2.5 rounded-xl border border-blue-100 dark:border-dark-border">
                      <span className="font-mono font-bold text-sm text-gray-900 dark:text-white">
                        {selectedClaim.paymentAccountInfo}
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          navigator.clipboard.writeText(selectedClaim.paymentAccountInfo || '');
                          addNotification('已複製號碼至剪貼簿！', 'success');
                        }}
                        className="px-2.5 py-1 bg-blue-600 hover:bg-blue-700 text-white rounded-lg text-[10px] font-black flex items-center gap-1"
                      >
                        <Copy className="w-3 h-3" />
                        <span>複製號碼</span>
                      </button>
                    </div>
                  )}

                  {selectedClaim.paymeQrUrl && (
                    <div className="space-y-1">
                      <span className="text-[10px] font-bold text-blue-700 dark:text-blue-300 block">PayMe QR Code 圖片：</span>
                      <img
                        src={selectedClaim.paymeQrUrl}
                        alt="PayMe QR Code"
                        className="w-32 h-32 object-cover rounded-xl border-2 border-blue-300 cursor-pointer shadow-sm hover:opacity-90"
                        onClick={() => setZoomImageUrl(selectedClaim.paymeQrUrl || null)}
                      />
                      <span className="text-[9px] text-gray-400 block">(可點擊圖片放大掃碼)</span>
                    </div>
                  )}
                </div>
              </div>

              {/* Electronic Receipt Image View */}
              <div className="space-y-1.5">
                <span className="font-black text-gray-800 dark:text-gray-200 text-xs block">
                  電子單據相片 (已驗證)：
                </span>
                <div className="relative group rounded-2xl overflow-hidden border border-gray-200 dark:border-dark-border bg-gray-900 p-2 text-center">
                  <img
                    src={selectedClaim.receiptUrl}
                    alt="電子單據相片"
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

              {/* Master Payment Proof View (If Claimed) */}
              {selectedClaim.status === 'claimed' && selectedClaim.masterPaymentProofUrl && (
                <div className="space-y-1.5 p-3.5 bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-800/50 rounded-2xl">
                  <span className="font-black text-emerald-900 dark:text-emerald-200 text-xs flex items-center gap-1">
                    <CheckCircle2 className="w-4 h-4 text-emerald-600" />
                    <span>Master 轉數成功證明截圖 (完成於 {selectedClaim.masterPaidAt})：</span>
                  </span>
                  <div className="relative rounded-xl overflow-hidden border border-emerald-300 bg-gray-900 p-2 text-center">
                    <img
                      src={selectedClaim.masterPaymentProofUrl}
                      alt="轉數憑證截圖"
                      className="max-h-48 mx-auto object-contain rounded-lg cursor-pointer hover:opacity-90"
                      onClick={() => setZoomImageUrl(selectedClaim.masterPaymentProofUrl || null)}
                    />
                  </div>
                </div>
              )}

              {/* Reviewer Meta */}
              {selectedClaim.reviewedBy && (
                <div className="text-[10px] text-gray-400 font-medium text-right">
                  審核處理人：{selectedClaim.reviewedBy} ({selectedClaim.reviewedAt})
                </div>
              )}

              {/* Footer Actions */}
              <div className="pt-3 border-t border-gray-100 dark:border-dark-border flex items-center justify-between gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => setSelectedClaim(null)}
                  className="px-4 py-2 bg-gray-100 hover:bg-gray-200 dark:bg-dark-bg dark:hover:bg-gray-800 text-gray-700 dark:text-gray-300 font-bold rounded-xl transition-colors"
                >
                  關閉
                </button>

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
                      <span>批准此項報銷</span>
                    </button>
                  </div>
                )}

                {isMaster && selectedClaim.status === 'approved' && (
                  <button
                    type="button"
                    onClick={() => {
                      const c = selectedClaim;
                      setSelectedClaim(null);
                      openPaymentProofModal(c);
                    }}
                    className="px-5 py-2 bg-blue-600 hover:bg-blue-700 text-white font-black rounded-xl shadow-md transition-all flex items-center gap-1.5"
                  >
                    <Upload className="w-4 h-4" />
                    <span>上傳轉數截圖並完成報銷</span>
                  </button>
                )}
              </div>

            </div>
          </div>
        </div>
      )}

      {/* MODAL 3: MASTER UPLOAD TRANSFER PROOF (Master 上傳轉數截圖) */}
      {isPaymentProofModalOpen && claimToPay && (
        <div className="fixed inset-0 bg-black/60 backdrop-blur-xs flex items-center justify-center p-3 sm:p-4 z-50 animate-in fade-in">
          <div className="bg-white dark:bg-dark-card border border-gray-100 dark:border-dark-border rounded-3xl w-full max-w-lg shadow-2xl overflow-hidden flex flex-col">
            
            <div className="p-5 border-b border-gray-100 dark:border-dark-border flex items-center justify-between bg-blue-600 text-white shrink-0">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-2xl bg-white/20 flex items-center justify-center font-black">
                  <CreditCard className="w-5 h-5 text-white" />
                </div>
                <div>
                  <h3 className="text-base font-black text-white">上傳轉數成功證明 (確認撥款)</h3>
                  <p className="text-[10px] text-blue-100 font-medium">給 {claimToPay.applicantName}「{claimToPay.title}」</p>
                </div>
              </div>
              <button
                onClick={() => setIsPaymentProofModalOpen(false)}
                className="p-2 hover:bg-white/20 rounded-xl text-white transition-colors"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleConfirmMasterPayment} className="p-5 space-y-4 text-xs">
              
              <div className="bg-blue-50 dark:bg-blue-950/30 p-3.5 rounded-2xl border border-blue-200 dark:border-blue-900/40 space-y-2">
                <div className="flex items-center justify-between font-black text-blue-900 dark:text-blue-200">
                  <span>需轉數總金額：</span>
                  <span className="text-lg text-emerald-600 dark:text-emerald-400">HK$ {claimToPay.amount}</span>
                </div>
                <div className="text-[11px] text-blue-800 dark:text-blue-300 space-y-1 border-t border-blue-200/60 pt-2">
                  <div><strong>收款方式：</strong>{claimToPay.paymentMethod === 'payme_qr' ? 'PayMe' : claimToPay.paymentMethod === 'fps_phone' ? '轉數快' : '銀行轉帳'}</div>
                  <div><strong>收款號碼/戶口：</strong><span className="font-mono font-bold">{claimToPay.paymentAccountInfo || '已上傳 PayMe QR Code'}</span></div>
                </div>
              </div>

              {/* Upload Proof Area */}
              <div className="space-y-1.5">
                <label className="font-black text-gray-800 dark:text-gray-200 block">
                  請上傳轉數成功圖片/螢幕截圖 <span className="text-rose-500">*</span>
                </label>

                {masterProofUrl ? (
                  <div className="relative group rounded-2xl overflow-hidden border-2 border-emerald-500/30 bg-gray-50 dark:bg-dark-bg p-2 flex items-center justify-between gap-3">
                    <img
                      src={masterProofUrl}
                      alt="轉數截圖預覽"
                      className="w-16 h-16 object-cover rounded-xl border border-gray-200 shrink-0 cursor-pointer"
                      onClick={() => setZoomImageUrl(masterProofUrl)}
                    />
                    <div className="flex-1 min-w-0">
                      <p className="font-bold text-gray-800 dark:text-gray-200 truncate">轉數證明已成功上傳</p>
                      <p className="text-[10px] text-emerald-600 font-bold">按「確認完成」將狀態轉為已完成報銷</p>
                    </div>
                    <button
                      type="button"
                      onClick={() => setMasterProofUrl('')}
                      className="p-1.5 bg-rose-50 text-rose-600 hover:bg-rose-100 rounded-xl text-xs font-bold transition-colors"
                    >
                      重新上傳
                    </button>
                  </div>
                ) : (
                  <label className="border-2 border-dashed border-gray-300 dark:border-dark-border hover:border-blue-500 rounded-2xl p-5 text-center block cursor-pointer bg-gray-50/50 dark:bg-dark-bg/50 hover:bg-blue-500/5 transition-all">
                    <input
                      type="file"
                      accept="image/*"
                      className="hidden"
                      onChange={handleMasterProofFileChange}
                      disabled={isUploadingMasterProof}
                    />
                    {isUploadingMasterProof ? (
                      <div className="flex items-center justify-center gap-2 text-blue-600 font-bold py-2">
                        <div className="w-5 h-5 border-2 border-blue-500 border-t-transparent rounded-full animate-spin" />
                        <span>正在上傳證明截圖...</span>
                      </div>
                    ) : (
                      <div className="space-y-1">
                        <Upload className="w-7 h-7 text-gray-400 mx-auto" />
                        <div className="font-black text-gray-700 dark:text-gray-300">選擇轉數成功照片 / PayMe 付款截圖</div>
                        <p className="text-[10px] text-gray-400 font-medium">作為會計稽核與撥款存證記錄</p>
                      </div>
                    )}
                  </label>
                )}
              </div>

              {/* Submit Buttons */}
              <div className="pt-3 border-t border-gray-100 dark:border-dark-border flex items-center justify-end gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => setIsPaymentProofModalOpen(false)}
                  className="px-4 py-2 bg-gray-100 hover:bg-gray-200 dark:bg-dark-bg dark:hover:bg-gray-800 text-gray-700 dark:text-gray-300 font-bold rounded-xl transition-colors"
                >
                  取消
                </button>
                <button
                  type="submit"
                  disabled={processingPayment || !masterProofUrl}
                  className="px-6 py-2 bg-emerald-600 hover:bg-emerald-700 text-white font-black rounded-xl shadow-md transition-all flex items-center gap-1.5 disabled:opacity-50"
                >
                  <CheckCircle2 className="w-4 h-4" />
                  <span>{processingPayment ? '處理轉數中...' : '確認完成轉數並更新狀態'}</span>
                </button>
              </div>

            </form>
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

    </div>
  );
};

export default ExpenseClaims;
