import React from 'react';
import { 
  FileText, 
  Receipt, 
  Check, 
  Clock, 
  CheckCircle2, 
  XCircle, 
  User, 
  Building2, 
  Eye, 
  Pencil, 
  Trash2, 
  Printer, 
  CheckSquare, 
  Square, 
  DollarSign, 
  ExternalLink,
  ShieldCheck,
  Calendar
} from 'lucide-react';
import { ExpenseClaim, ExpenseClaimStatus, User as UserType, Branch } from '../types';

interface MasterClaimsTableProps {
  claims: ExpenseClaim[];
  currentUser: UserType;
  isMaster: boolean;
  isPrivilegedUser: boolean;
  branches: Branch[];
  selectedClaimIds: Set<string>;
  onToggleSelectClaim: (id: string) => void;
  onSelectAllVisible: () => void;
  onApproveClaim: (claim: ExpenseClaim) => void;
  onRejectClaim: (claim: ExpenseClaim) => void;
  onTogglePhysicalReceipt: (claim: ExpenseClaim) => void;
  onToggleReceiptType: (claim: ExpenseClaim) => void;
  onViewClaim: (claim: ExpenseClaim) => void;
  onExportPDF: (claim: ExpenseClaim) => void;
  onEditClaim: (claim: ExpenseClaim) => void;
  onDeleteClaim: (claim: ExpenseClaim) => void;
  formatMoney: (val: number | string | undefined | null) => string;
  getBranchName: (id: string) => string;
  getStatusBadge: (status: ExpenseClaimStatus) => React.ReactNode;
}

export const MasterClaimsTable: React.FC<MasterClaimsTableProps> = ({
  claims,
  currentUser,
  isMaster,
  isPrivilegedUser,
  selectedClaimIds,
  onToggleSelectClaim,
  onSelectAllVisible,
  onApproveClaim,
  onRejectClaim,
  onTogglePhysicalReceipt,
  onToggleReceiptType,
  onViewClaim,
  onExportPDF,
  onEditClaim,
  onDeleteClaim,
  formatMoney,
  getBranchName,
  getStatusBadge
}) => {
  const allVisibleSelected = claims.length > 0 && selectedClaimIds.size === claims.length;

  return (
    <div className="bg-white dark:bg-dark-card border border-gray-200 dark:border-dark-border rounded-2xl shadow-sm overflow-hidden">
      <div className="overflow-x-auto">
        <table className="w-full text-left text-xs border-collapse">
          <thead>
            <tr className="bg-gray-100/80 dark:bg-dark-bg/80 text-[11px] font-black text-gray-700 dark:text-gray-300 border-b border-gray-200 dark:border-dark-border select-none">
              <th className="p-3 w-10 text-center">
                <input
                  type="checkbox"
                  checked={allVisibleSelected}
                  onChange={onSelectAllVisible}
                  className="rounded border-gray-300 text-emerald-600 focus:ring-emerald-500 cursor-pointer"
                  title="全選 / 取消全選本頁單據"
                />
              </th>
              <th className="p-3 whitespace-nowrap">報銷編號 / 形式</th>
              <th className="p-3 whitespace-nowrap">申請日期</th>
              <th className="p-3 whitespace-nowrap">申請人 / 分校</th>
              <th className="p-3 min-w-[180px]">事由 / 項目</th>
              <th className="p-3 whitespace-nowrap">類別</th>
              <th className="p-3 text-right whitespace-nowrap">金額 (HK$)</th>
              <th className="p-3 whitespace-nowrap">支薪方式 / 帳號</th>
              <th className="p-3 text-center whitespace-nowrap">憑證照片</th>
              <th className="p-3 text-center whitespace-nowrap">實體單紙本正本</th>
              <th className="p-3 text-center whitespace-nowrap">審批狀態</th>
              <th className="p-3 text-center whitespace-nowrap">Master 審核操作</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-gray-100 dark:divide-dark-border">
            {claims.map((claim, idx) => {
              const isOwner = claim.applicantId === currentUser.id;
              const isSelected = selectedClaimIds.has(claim.id);
              const claimCode = claim.claimNumber || (claim.id.startsWith('CLM-') ? claim.id : `CLM-${claim.id.slice(-6).toUpperCase()}`);

              return (
                <tr 
                  key={`master-claim-row-${claim.id || idx}-${idx}`}
                  className={`hover:bg-emerald-50/40 dark:hover:bg-dark-bg/50 transition-colors ${
                    isSelected ? 'bg-emerald-50/60 dark:bg-emerald-950/20' : ''
                  }`}
                >
                  {/* Select Checkbox */}
                  <td className="p-3 text-center">
                    <input
                      type="checkbox"
                      checked={isSelected}
                      onChange={() => onToggleSelectClaim(claim.id)}
                      className="rounded border-gray-300 text-emerald-600 focus:ring-emerald-500 cursor-pointer"
                    />
                  </td>

                  {/* Claim Number & Form */}
                  <td className="p-3 whitespace-nowrap">
                    <div className="font-mono font-black text-gray-900 dark:text-white">
                      {claimCode}
                    </div>
                    <div className="flex items-center gap-1 mt-0.5">
                      {claim.isPhysical ? (
                        <span className="px-1.5 py-0.2 bg-amber-500/15 text-amber-700 dark:text-amber-300 border border-amber-500/30 rounded text-[9px] font-black inline-flex items-center gap-0.5">
                          <span>📄 實體單</span>
                        </span>
                      ) : (
                        <span className="px-1.5 py-0.2 bg-sky-500/15 text-sky-700 dark:text-sky-300 border border-sky-500/30 rounded text-[9px] font-black inline-flex items-center gap-0.5">
                          <span>📱 電子單</span>
                        </span>
                      )}
                      {isPrivilegedUser && (
                        <button
                          type="button"
                          onClick={() => onToggleReceiptType(claim)}
                          className="text-[9px] text-gray-400 hover:text-gray-600 underline ml-0.5"
                          title="切換實體/電子單據類型"
                        >
                          更正
                        </button>
                      )}
                    </div>
                  </td>

                  {/* Application Date */}
                  <td className="p-3 whitespace-nowrap text-gray-600 dark:text-gray-400 font-mono text-[11px]">
                    <div>{claim.createdAt?.split(' ')?.[0] || claim.createdAt}</div>
                    {claim.reviewedAt && (
                      <div className="text-[10px] text-emerald-600 dark:text-emerald-400">
                        審批: {claim.reviewedAt.split(' ')?.[0] || claim.reviewedAt}
                      </div>
                    )}
                  </td>

                  {/* Applicant & Branch */}
                  <td className="p-3 whitespace-nowrap">
                    <div className="font-bold text-gray-900 dark:text-white flex items-center gap-1">
                      <span>{claim.applicantName}</span>
                      {isOwner && (
                        <span className="px-1 py-0.2 bg-emerald-100 text-emerald-800 dark:bg-emerald-900 dark:text-emerald-200 text-[9px] font-black rounded">
                          本人
                        </span>
                      )}
                    </div>
                    <div className="text-[10px] text-gray-400 flex items-center gap-1 mt-0.5">
                      <span className="px-1.5 py-0.2 bg-gray-100 dark:bg-dark-bg rounded text-gray-600 dark:text-gray-300 font-bold">
                        {getBranchName(claim.branchId)}
                      </span>
                      <span>({claim.applicantRole})</span>
                    </div>
                  </td>

                  {/* Title & Notes */}
                  <td className="p-3">
                    <div className="font-black text-gray-900 dark:text-white line-clamp-2 leading-snug">
                      {claim.title}
                    </div>
                    {claim.notes && (
                      <div className="text-[10px] text-gray-500 dark:text-gray-400 line-clamp-1 mt-0.5 italic">
                        備註: {claim.notes}
                      </div>
                    )}
                    {claim.rejectReason && claim.status === 'rejected' && (
                      <div className="text-[10px] text-rose-600 font-bold mt-0.5">
                        原因: {claim.rejectReason}
                      </div>
                    )}
                  </td>

                  {/* Category */}
                  <td className="p-3 whitespace-nowrap">
                    <span className="px-2 py-0.5 bg-gray-100 dark:bg-dark-bg text-gray-700 dark:text-gray-300 font-bold rounded-md text-[10px]">
                      {claim.category}
                    </span>
                  </td>

                  {/* Amount */}
                  <td className="p-3 text-right whitespace-nowrap font-mono font-black text-emerald-600 dark:text-emerald-400 text-sm">
                    HK$ {formatMoney(claim.amount)}
                  </td>

                  {/* Payment Method / Account */}
                  <td className="p-3 whitespace-nowrap text-gray-600 dark:text-gray-300 font-mono text-[11px]">
                    <div className="font-bold text-gray-800 dark:text-gray-200">
                      {claim.paymentAccountInfo ? claim.paymentAccountInfo : '併入月薪發放'}
                    </div>
                    <div className="text-[10px] text-gray-400">
                      {claim.paymentMethod === 'fps_phone' ? '轉數快 (FPS)' :
                       claim.paymentMethod === 'payme_qr' ? 'PayMe' :
                       claim.paymentMethod === 'bank_transfer' ? '銀行轉帳' : '隨月薪出糧'}
                    </div>
                  </td>

                  {/* Receipt Thumbnail */}
                  <td className="p-3 text-center whitespace-nowrap">
                    {claim.receiptUrl ? (
                      <button
                        type="button"
                        onClick={() => onViewClaim(claim)}
                        className="inline-block relative group"
                        title="查看單據截圖與完整資料"
                      >
                        <img 
                          src={claim.receiptUrl} 
                          alt="憑證截圖" 
                          className="w-9 h-9 object-cover rounded-lg border border-gray-200 dark:border-dark-border group-hover:scale-105 transition-transform shadow-2xs" 
                        />
                      </button>
                    ) : (
                      <span className="text-gray-300 dark:text-gray-600 text-[10px]">無相片</span>
                    )}
                  </td>

                  {/* Physical Receipt Handover Status */}
                  <td className="p-3 text-center whitespace-nowrap">
                    {claim.isPhysical ? (
                      isPrivilegedUser ? (
                        <button
                          type="button"
                          onClick={() => onTogglePhysicalReceipt(claim)}
                          className={`px-2 py-1 rounded-lg border text-[10px] font-black transition-all inline-flex items-center gap-1 ${
                            claim.physicalReceiptReceived
                              ? 'bg-emerald-50 text-emerald-700 border-emerald-300 dark:bg-emerald-950/40 dark:text-emerald-300'
                              : 'bg-amber-50 text-amber-700 border-amber-300 dark:bg-amber-950/40 dark:text-amber-300 hover:bg-emerald-50 hover:text-emerald-700'
                          }`}
                          title={claim.physicalReceiptReceived ? "已收正本（點擊可取消）" : "點擊標記已收到實體紙本單據正本"}
                        >
                          {claim.physicalReceiptReceived ? (
                            <>
                              <CheckSquare className="w-3 h-3 text-emerald-600" />
                              <span>已收正本</span>
                            </>
                          ) : (
                            <>
                              <Square className="w-3 h-3 text-amber-600" />
                              <span>待交收正本</span>
                            </>
                          )}
                        </button>
                      ) : (
                        <span className={`px-2 py-0.5 rounded text-[10px] font-black inline-flex items-center gap-1 ${
                          claim.physicalReceiptReceived 
                            ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900/60 dark:text-emerald-200' 
                            : 'bg-amber-100 text-amber-800 dark:bg-amber-900/60 dark:text-amber-200'
                        }`}>
                          {claim.physicalReceiptReceived ? '已收正本' : '待交收正本'}
                        </span>
                      )
                    ) : (
                      <span className="text-gray-400 text-[10px]">電子單無需交收</span>
                    )}
                  </td>

                  {/* Status Badge */}
                  <td className="p-3 text-center whitespace-nowrap">
                    {getStatusBadge(claim.status)}
                  </td>

                  {/* Master Actions */}
                  <td className="p-3 text-center whitespace-nowrap">
                    <div className="flex items-center justify-center gap-1">
                      {/* Master Approve / Reject buttons */}
                      {isMaster && claim.status === 'pending' && (
                        <>
                          <button
                            type="button"
                            onClick={() => onApproveClaim(claim)}
                            className="px-2 py-1 bg-emerald-600 hover:bg-emerald-700 text-white font-black rounded-lg text-[10px] shadow-2xs transition-all flex items-center gap-0.5"
                            title="批准此報銷並併入月薪"
                          >
                            <Check className="w-3 h-3" />
                            <span>批准</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => onRejectClaim(claim)}
                            className="px-1.5 py-1 bg-rose-50 hover:bg-rose-100 text-rose-600 dark:bg-rose-950/40 dark:text-rose-400 font-bold rounded-lg text-[10px] transition-all"
                            title="拒絕此報銷"
                          >
                            拒絕
                          </button>
                        </>
                      )}

                      {/* View Details */}
                      <button
                        type="button"
                        onClick={() => onViewClaim(claim)}
                        className="p-1.5 bg-gray-100 hover:bg-gray-200 dark:bg-dark-bg text-gray-700 dark:text-gray-300 rounded-lg text-[10px] transition-colors"
                        title="查看詳情"
                      >
                        <Eye className="w-3.5 h-3.5" />
                      </button>

                      {/* Print Voucher / PDF */}
                      {(claim.isPhysical || claim.status === 'approved' || claim.status === 'claimed') && (
                        <button
                          type="button"
                          onClick={() => onExportPDF(claim)}
                          className="p-1.5 bg-blue-50 hover:bg-blue-100 text-brand-blue dark:bg-blue-950/40 dark:text-blue-300 rounded-lg text-[10px] transition-colors"
                          title={claim.isPhysical ? "列印實體單交收憑證" : "下載會計憑證 (PDF)"}
                        >
                          <Printer className="w-3.5 h-3.5" />
                        </button>
                      )}

                      {/* Edit Claim */}
                      {(isMaster || (isOwner && (claim.status === 'pending' || claim.status === 'rejected'))) && (
                        <button
                          type="button"
                          onClick={() => onEditClaim(claim)}
                          className="p-1.5 bg-sky-50 hover:bg-sky-100 text-sky-700 dark:bg-sky-950/40 dark:text-sky-300 rounded-lg text-[10px] transition-colors"
                          title="修改報銷資料"
                        >
                          <Pencil className="w-3.5 h-3.5" />
                        </button>
                      )}

                      {/* Delete Claim */}
                      {(isMaster || (isOwner && claim.status === 'pending')) && (
                        <button
                          type="button"
                          onClick={() => onDeleteClaim(claim)}
                          className="p-1.5 hover:bg-rose-50 text-gray-400 hover:text-rose-600 rounded-lg transition-colors"
                          title={isMaster ? 'Master 刪除此單據' : '撤回申請'}
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
};
