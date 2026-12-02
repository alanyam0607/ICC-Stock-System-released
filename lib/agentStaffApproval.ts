import { isIP } from 'node:net';
import { AgentApiError } from './agentTypes';
import { decodeClaimNotes, isPhysicalClaim } from './expenseClaimMetadata';
import { decodeAdminNoteAndWorkType, decodeShiftTutorNote, encodeAdminNoteWithWorkType } from './tutorShiftNotes';

type Row = Record<string, any>;
type Reviewer = { name: string; at: string };
const plain = (value: unknown): value is Row =>
  Boolean(value) &&
  typeof value === 'object' &&
  !Array.isArray(value) &&
  [Object.prototype, null].includes(Object.getPrototypeOf(value));
const validId = (value: unknown): value is string =>
  typeof value === 'string' &&
  Boolean(value.trim()) &&
  value !== '*' &&
  value.length <= 200 &&
  !/[\u0000-\u001f\u007f]/.test(value);
const fail = (status: number, code: string, message: string): never => {
  throw new AgentApiError(status, code, message);
};
const unavailable = (): never =>
  fail(503, 'STAFF_REVIEW_DATA_INVALID', 'Staff review data could not be confirmed.');
const optionalText = (value: unknown, name: string, max: number): string | undefined => {
  if (value === undefined) return undefined;
  if (
    typeof value !== 'string' ||
    value.length > max ||
    /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value)
  )
    return fail(400, 'INVALID_DECISION', `${name} is invalid.`);
  return value.trim();
};
const money = (value: unknown): number | null => {
  if (typeof value !== 'number' && !(typeof value === 'string' && /^\d+(?:\.\d+)?$/.test(value))) return null;
  const amount = Number(value);
  return Number.isFinite(amount) &&
    amount > 0 &&
    Number.isSafeInteger(Math.round(amount * 100)) &&
    Math.abs(amount * 100 - Math.round(amount * 100)) <= 1e-7
    ? amount
    : null;
};
const time = (value: unknown): value is string =>
  typeof value === 'string' && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value);
const date = (value: unknown): boolean =>
  typeof value === 'string' &&
  /^\d{4}-\d{2}-\d{2}$/.test(value) &&
  Number.isFinite(Date.parse(`${value}T00:00:00Z`)) &&
  new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value;
function decision(value: unknown, fields: string[]): Row {
  if (
    !plain(value) ||
    Object.keys(value).some((key) => !fields.includes(key)) ||
    !['approve', 'reject'].includes(value.action)
  )
    return fail(400, 'INVALID_DECISION', 'Provide an approve or reject decision with only its supported fields.');
  return value;
}
function scalars(row: Row, mapping: Record<string, string>): Row {
  if (!plain(row)) return unavailable();
  const output: Row = {};
  for (const [target, source] of Object.entries(mapping)) {
    const value = row[source] ?? null;
    if (
      (value !== null && !['string', 'number', 'boolean'].includes(typeof value)) ||
      (typeof value === 'number' && !Number.isFinite(value))
    )
      return unavailable();
    output[target] = value;
  }
  return output;
}
function safeReceipt(value: unknown): string | null {
  if (typeof value !== 'string' || value.length > 2048 || /[\s\u0000-\u001f\u007f\\]/.test(value)) return null;
  try {
    const url = new URL(value),
      host = url.hostname.toLowerCase().replace(/\.$/, '');
    if (
      url.protocol !== 'https:' ||
      url.username ||
      url.password ||
      url.hash ||
      (url.port && url.port !== '443') ||
      isIP(host) ||
      host.includes(':') ||
      !host.includes('.') ||
      /(?:^|\.)(?:localhost|local|internal|lan|home|test|invalid)$/.test(host)
    )
      return null;
    return value;
  } catch {
    return null;
  }
}

/** Domain eligibility only. Caller must authenticate a current Master and CAS the
 * exact source record, including applicant/tutor, branch, amount/time and notes. */
export function expenseActions(row: Row): string[] {
  if (
    !plain(row) ||
    row.status !== 'pending' ||
    !validId(row.id) ||
    !validId(row.applicant_id) ||
    !validId(row.branch_id)
  )
    return [];
  return money(row.amount) === null ? ['reject'] : ['approve', 'reject'];
}
export function shiftActions(row: Row): string[] {
  return plain(row) &&
    row.status === 'pending' &&
    validId(row.id) &&
    validId(row.tutor_id) &&
    validId(row.branch_id) &&
    date(row.shift_date)
    ? ['approve', 'reject']
    : [];
}

/** Safe review DTO. Receipt handover and reimbursement approval are independent;
 * payment account, PayMe QR and master payment proof are never exposed here. */
export function projectExpense(row: Row): Row {
  const output = scalars(row, {
    id: 'id',
    applicantId: 'applicant_id',
    applicantName: 'applicant_name',
    applicantRole: 'applicant_role',
    branchId: 'branch_id',
    title: 'title',
    category: 'category',
    status: 'status',
    rejectReason: 'reject_reason',
    reviewedBy: 'reviewed_by',
    reviewedAt: 'reviewed_at',
    createdAt: 'created_at',
    updatedAt: 'updated_at',
  });
  if (row.notes != null && typeof row.notes !== 'string') return unavailable();
  const decoded = decodeClaimNotes(row.notes),
    stored: Row = { ...row, ...decoded.metadata, notes: decoded.notes };
  const hasReceiptType =
    ['electronic', 'physical'].includes(stored.receipt_type) ||
    [true, false, 'true', 'false', 0, 1, '0', '1'].includes(stored.is_physical);
  const amount = money(row.amount),
    physical = isPhysicalClaim(stored);
  return {
    ...output,
    amount,
    currency: 'HKD',
    claimNumber: typeof decoded.metadata.claim_number === 'string' ? decoded.metadata.claim_number : null,
    receiptUrl: safeReceipt(row.receipt_url),
    receiptType: physical ? 'physical' : hasReceiptType ? 'electronic' : null,
    notes: decoded.notes,
    physicalReceiptReceived:
      typeof decoded.metadata.physical_receipt_received === 'boolean'
        ? decoded.metadata.physical_receipt_received
        : null,
    physicalReceiptReceivedAt:
      typeof decoded.metadata.physical_receipt_received_at === 'string'
        ? decoded.metadata.physical_receipt_received_at
        : null,
    physicalReceiptReceivedBy:
      typeof decoded.metadata.physical_receipt_received_by === 'string'
        ? decoded.metadata.physical_receipt_received_by
        : null,
  };
}
export function projectShift(row: Row): Row {
  const output = scalars(row, {
    id: 'id',
    tutorId: 'tutor_id',
    tutorName: 'tutor_name',
    branchId: 'branch_id',
    date: 'shift_date',
    availableStartTime: 'available_start_time',
    availableEndTime: 'available_end_time',
    approvedStartTime: 'approved_start_time',
    approvedEndTime: 'approved_end_time',
    status: 'status',
    createdAt: 'created_at',
    updatedAt: 'updated_at',
    updatedBy: 'updated_by',
  });
  if (
    (row.tutor_note != null && typeof row.tutor_note !== 'string') ||
    (row.admin_note != null && typeof row.admin_note !== 'string')
  )
    return unavailable();
  const tutor = decodeShiftTutorNote(row.tutor_note),
    admin = decodeAdminNoteAndWorkType(row.admin_note);
  return {
    ...output,
    tutorNote: tutor.note,
    requestedWorkTypes: tutor.workTypes ?? null,
    adminNote: admin.adminNote,
    approvedWorkType: admin.approvedWorkType ?? null,
    reviewedBy: admin.reviewedBy ?? null,
    reviewedAt: admin.reviewedAt ?? null,
  };
}

/** Patch only decision fields. Never update amount, applicant, branch, receipt
 * metadata, payment status or created_at; server supplies reviewer/time separately. */
export function expensePatch(row: Row, input: unknown): Row {
  const body = decision(input, ['action', 'reason']);
  if (body.action === 'approve' && Object.hasOwn(body, 'reason'))
    return fail(400, 'INVALID_DECISION', 'An approve decision does not accept a rejection reason.');
  if (!expenseActions(row).includes(body.action))
    return fail(409, 'APPROVAL_NOT_AVAILABLE', 'Only an eligible pending expense can be reviewed.');
  if (body.action === 'approve') return { status: 'approved' };
  return { status: 'rejected', reject_reason: optionalText(body.reason, 'reason', 2000) || '未有提供詳細原因' };
}
export function shiftPatch(row: Row, input: unknown, reviewer?: Reviewer): Row {
  const body = decision(input, [
    'action',
    'approvedStartTime',
    'approvedEndTime',
    'approvedWorkType',
    'adminNote',
  ]);
  if (!shiftActions(row).includes(body.action))
    return fail(409, 'APPROVAL_NOT_AVAILABLE', 'Only an eligible pending shift can be reviewed.');
  if (
    body.action === 'reject' &&
    ['approvedStartTime', 'approvedEndTime', 'approvedWorkType'].some((key) => Object.hasOwn(body, key))
  )
    return fail(400, 'INVALID_DECISION', 'A rejection does not accept approved time or work type.');
  if (
    body.action === 'approve' &&
    (!time(body.approvedStartTime) ||
      !time(body.approvedEndTime) ||
      body.approvedStartTime >= body.approvedEndTime ||
      !['teaching', 'misc', 'both'].includes(body.approvedWorkType))
  )
    return fail(
      400,
      'INVALID_DECISION',
      'Approval requires HH:mm start/end on the same day, end after start, and a final work type.',
    );
  if (row.admin_note != null && typeof row.admin_note !== 'string') return unavailable();
  const previous = decodeAdminNoteAndWorkType(row.admin_note),
    note = optionalText(body.adminNote, 'adminNote', 5000);
  if (note?.includes('[ICC_SHIFT_ADMIN_META_V1]') || note?.includes('[APPROVED_WORK_TYPE:'))
    return fail(400, 'INVALID_DECISION', 'Reserved review metadata cannot be supplied in adminNote.');
  if (
    reviewer &&
    (!plain(reviewer) ||
      !validId(reviewer.name) ||
      typeof reviewer.at !== 'string' ||
      !Number.isFinite(Date.parse(reviewer.at)))
  )
    return unavailable();
  const review = reviewer
    ? { reviewedBy: reviewer.name, reviewedAt: reviewer.at }
    : { reviewedBy: previous.reviewedBy, reviewedAt: previous.reviewedAt };
  const approved = body.action === 'approve';
  return {
    status: approved ? 'approved' : 'declined',
    approved_start_time: approved ? body.approvedStartTime : null,
    approved_end_time: approved ? body.approvedEndTime : null,
    admin_note: encodeAdminNoteWithWorkType(
      note === undefined ? previous.adminNote : note,
      approved ? body.approvedWorkType : undefined,
      review,
    ),
  };
}

const strict = (properties: Row, required: string[]) => ({
  type: 'object',
  additionalProperties: false,
  properties,
  required,
});
const action = (value: string) => ({ type: 'string', enum: [value] });
const hhmm = { type: 'string', pattern: '^(?:[01]\\d|2[0-3]):[0-5]\\d$' };
export const expenseDecisions = [
  {
    ...strict({ action: action('approve') }, ['action']),
    description:
      'Approve a pending claim for inclusion in its application-month payroll. Does not mark paid or acknowledge a physical receipt.',
  },
  {
    ...strict({ action: action('reject'), reason: { type: 'string', maxLength: 2000 } }, ['action']),
    description: 'Reject a pending claim. Omitted/empty reason uses the existing Portal default.',
  },
];
export const shiftDecisions = [
  {
    ...strict(
      {
        action: action('approve'),
        approvedStartTime: hhmm,
        approvedEndTime: hhmm,
        approvedWorkType: { type: 'string', enum: ['teaching', 'misc', 'both'] },
        adminNote: { type: 'string', maxLength: 5000 },
      },
      ['action', 'approvedStartTime', 'approvedEndTime', 'approvedWorkType'],
    ),
    description:
      'Approve a pending shift with explicit final hours/work type. Does not clock in or approve salary. Existing reminder jobs may subsequently include this shift.',
  },
  {
    ...strict({ action: action('reject'), adminNote: { type: 'string', maxLength: 5000 } }, ['action']),
    description:
      'Decline a pending shift and clear approved hours/work type. Omitted adminNote preserves the prior human note.',
  },
];
