import React from 'react';

export interface Voucher {
  id: string;
  claimNumber?: string;
  applicantName: string;
  applicantRole: string;
  isPhysical?: boolean;
  title: string;
  category: string;
  status: string;
  amount: number;
  createdAt: string;
  reviewedAt?: string | null;
  reviewedBy?: string | null;
  physicalReceiptReceived?: boolean | null;
  receiptUrl?: string | null;
  notes?: string | null;
}

function dateOnly(raw?: string | null) {
  if (!raw) return '—';
  if (raw.includes('T') && Number.isFinite(Date.parse(raw)))
    return new Date(raw).toLocaleDateString('zh-HK', { timeZone: 'Asia/Hong_Kong' });
  return raw.split(' ')[0];
}

// The official single-claim print template for browser, monthly batch and Agent exports.
export function ClaimVoucher({
  c,
  tutorId,
  branchName,
  elementRef,
}: {
  c: Voucher;
  tutorId: string;
  branchName: string;
  elementRef?: React.Ref<HTMLDivElement>;
}) {
  const claimCode = c.claimNumber || (c.id.startsWith('CLM-') ? c.id : `CLM-${c.id.slice(-6).toUpperCase()}`);
  const voucherNo =
    'EXP-' +
    (c.id.startsWith('AGENT-EXPENSE-') ? c.id.slice(-8) : c.id.replace(/-/g, '').slice(0, 8)).toUpperCase();
  const applyDate = dateOnly(c.createdAt);
  const reviewDate = c.status === 'pending' ? '待審核' : dateOnly(c.reviewedAt);
  return (
    <div
      ref={elementRef}
      style={{
        width: '800px',
        backgroundColor: '#ffffff',
        color: '#111827',
        boxSizing: 'border-box',
        overflowWrap: 'anywhere',
      }}
      className="p-6 font-sans space-y-3"
    >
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
            <div
              className={`inline-block px-2.5 py-0.5 ${c.isPhysical ? 'bg-amber-100 text-amber-900 border-amber-300' : 'bg-emerald-100 text-emerald-800 border-emerald-300'} border rounded font-black text-[11px]`}
            >
              {c.isPhysical ? '📄 實體單據報銷 • 連同紙本遞交 Admin' : '📱 電子單據報銷 • 隨月薪發放'}
            </div>
            <div className="text-xs font-mono font-bold text-gray-700">
              報銷編號: <span className="text-gray-900 font-black text-sm">{claimCode}</span>
            </div>
            <div className="text-[9px] text-gray-400 font-medium">
              傳票: {voucherNo} • 列印:{' '}
              {new Date().toLocaleDateString('zh-HK', { timeZone: 'Asia/Hong_Kong' })}
            </div>
          </div>
        </div>

        {/* Physical Claim Specific Notice Banner on PDF */}
        {c.isPhysical && (
          <div className="p-2 bg-amber-50 border border-amber-300 rounded-lg text-[10px] text-amber-900 flex items-start justify-between">
            <div>
              <span className="font-black">📌 導師交單指引：</span>
              <span>
                請導師將本 PDF 憑證列印，並將<strong>實體紙本收據/發票正本</strong>釘附於本頁，一同交給校務處
                Admin 申請審核。
              </span>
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
                <td className="w-24 p-1.5 bg-gray-100 font-bold text-gray-700 border-r border-gray-300">
                  申請人姓名
                </td>
                <td className="p-1.5 font-black text-gray-900 border-r border-gray-300">
                  {c.applicantName} ({c.applicantRole})
                </td>
                <td className="w-24 p-1.5 bg-gray-100 font-bold text-gray-700 border-r border-gray-300">
                  導師編號/分校
                </td>
                <td className="p-1.5 font-bold text-gray-900">
                  {tutorId} • {branchName}
                </td>
              </tr>
              <tr className="border-b border-gray-300">
                <td className="p-1.5 bg-gray-100 font-bold text-gray-700 border-r border-gray-300">
                  報銷編號
                </td>
                <td className="p-1.5 font-mono font-black text-emerald-800 border-r border-gray-300">
                  {claimCode}
                </td>
                <td className="p-1.5 bg-gray-100 font-bold text-gray-700 border-r border-gray-300">
                  單據形式 / 類別
                </td>
                <td className="p-1.5 font-bold text-gray-900">
                  {c.isPhysical ? '📄 實體紙本單據' : '📱 電子單據'} • {c.category}
                </td>
              </tr>
              <tr className="border-b border-gray-300">
                <td className="p-1.5 bg-gray-100 font-bold text-gray-700 border-r border-gray-300">
                  申請/審核日期
                </td>
                <td className="p-1.5 font-mono text-gray-800 border-r border-gray-300">
                  申請: {applyDate} | 審核: {reviewDate}
                </td>
                <td className="p-1.5 bg-emerald-50 font-black text-emerald-900 border-r border-gray-300">
                  報銷金額
                </td>
                <td className="p-1.5 font-mono font-black text-sm text-emerald-700">
                  HK${' '}
                  {c.amount.toLocaleString('en-HK', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                </td>
              </tr>
              <tr className="border-b border-gray-300">
                <td className="p-1.5 bg-gray-100 font-bold text-gray-700 border-r border-gray-300">
                  費用事由說明
                </td>
                <td colSpan={3} className="p-1.5 font-bold text-gray-900">
                  {c.title} {c.notes ? `(${c.notes})` : ''}
                </td>
              </tr>
              <tr>
                <td className="p-1.5 bg-gray-100 font-bold text-gray-700 border-r border-gray-300">
                  款項結算方式
                </td>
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
              {c.isPhysical
                ? '實體單據照片存證 (Captured Physical Receipt Photo)'
                : '電子發票 / 收據相片原本 (Attached Electronic Receipt Proof)'}
            </span>
            <span className="text-[10px] text-gray-500 font-normal">單據影像</span>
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
                  單據影像 (Receipt Image • Claim: {claimCode})
                </div>
              </div>
            ) : (
              <div className="py-16 text-gray-400 space-y-2">
                <svg
                  aria-hidden="true"
                  className="w-12 h-12 mx-auto text-gray-300"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.6"
                >
                  <path d="M5 21V3h14v18l-3-2-4 2-4-2Z M8 8h8 M8 12h8" />
                </svg>
                <p className="text-xs font-medium">未能顯示單據影像，請另附單據副本。</p>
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
              <div className="border-b border-gray-400 font-bold text-emerald-800 pb-0.5">
                {c.status === 'pending' ? '待審核' : c.reviewedBy || '—'}
              </div>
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
    </div>
  );
}
