import { createHash } from 'node:crypto';
import { isIP } from 'node:net';
import {
  AgentApiError,
  agentAllows,
  agentScopePrincipal,
  requireAgentScope,
  type AgentDatabase,
  type AgentPrincipal,
} from './agentTypes';
import { decodeClaimNotes, isPhysicalClaim, toDatabaseClaimPayload } from './expenseClaimMetadata';
import { voucherFileName } from './voucherFileName';

export interface AgentExpensePrint {
  id: string;
  claimNumber: string;
  applicantName: string;
  applicantRole: string;
  tutorId: string;
  branchName: string;
  title: string;
  category: string;
  amount: number;
  receiptType: 'physical' | 'electronic';
  receiptUrl: string | null;
  physicalReceiptReceived: boolean | null;
  notes: string | null;
  status: string;
  createdAt: string;
  reviewedAt: string | null;
  reviewedBy: string | null;
}

type Row = Record<string, any>;
const CATEGORIES = ['教材雜費', '分校用品', '交通費', '活動/應酬費', '維修與保養', '其他'];
const STATUSES = ['pending', 'approved', 'claimed', 'rejected'];
const READ_COLUMNS =
  'id,applicant_id,branch_id,title,category,amount,receipt_url,notes,status,reject_reason,reviewed_by,reviewed_at,master_paid_at,created_at,updated_at';
const WRITE_COLUMNS = `${READ_COLUMNS},applicant_name`;
const PRINT_COLUMNS =
  'id,applicant_id,applicant_name,applicant_role,branch_id,title,category,amount,receipt_url,notes,status,created_at,reviewed_at,reviewed_by';
const fail = (status: number, code: string, message: string): never => {
  throw new AgentApiError(status, code, message);
};
const denied = (): never =>
  fail(403, 'EXPENSE_OWNER_REQUIRED', 'Only the active owner and their current home branch are allowed.');
const unavailable = (): never => fail(503, 'EXPENSE_DATA_UNAVAILABLE', 'Expense data could not be confirmed.');

function object(value: unknown, allowed: string[]): Row {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    ![Object.prototype, null].includes(Object.getPrototypeOf(value))
  )
    return fail(400, 'INVALID_BODY', 'An object is required.');
  if (Object.keys(value).some((key) => !allowed.includes(key)))
    return fail(400, 'UNKNOWN_FIELD', 'An unsupported field was provided.');
  try {
    if (Buffer.byteLength(JSON.stringify(value)) > 32_768)
      return fail(413, 'BODY_TOO_LARGE', 'Request body is too large.');
  } catch (error) {
    if (error instanceof AgentApiError) throw error;
    return fail(400, 'INVALID_BODY', 'Valid JSON is required.');
  }
  return value as Row;
}
function text(value: unknown, name: string, max = 200, empty = false): string {
  if (
    typeof value !== 'string' ||
    value.length > max ||
    (!empty && !value.trim()) ||
    /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value)
  )
    return fail(400, 'INVALID_FIELD', `${name} is invalid.`);
  return value;
}
function identifier(value: unknown, name: string): string {
  const result = text(value, name);
  if (/[\r\n\t]/.test(result) || result === '*') return fail(400, 'INVALID_FIELD', `${name} is invalid.`);
  return result;
}
function cents(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0.01 || value > 1_000_000) return null;
  const scaled = value * 100,
    rounded = Math.round(scaled);
  return Math.abs(scaled - rounded) <= 1e-7 ? rounded : null;
}
/** HTTPS references with unsafe literal hosts rejected; no DNS, content fetch or upload occurs. */
function receiptUrl(value: unknown): string {
  const result = text(value, 'receiptUrl', 2048);
  if (/\s/.test(result)) return fail(400, 'INVALID_RECEIPT_URL', 'A public HTTPS receipt URL is required.');
  let url: URL;
  try {
    url = new URL(result);
  } catch {
    return fail(400, 'INVALID_RECEIPT_URL', 'A public HTTPS receipt URL is required.');
  }
  const host = url.hostname.toLowerCase().replace(/\.$/, '');
  if (
    url.protocol !== 'https:' ||
    url.username ||
    url.password ||
    url.hash ||
    (url.port && url.port !== '443') ||
    isIP(host) ||
    host.includes(':') ||
    !host.includes('.') ||
    /(?:^|\.)(?:localhost|local|internal|lan|home|test|invalid)$/.test(host) ||
    host === 'metadata.google.internal' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    /[\u0000-\u0020\u007f\\]/.test(result)
  ) {
    return fail(400, 'INVALID_RECEIPT_URL', 'A public HTTPS receipt URL is required.');
  }
  return result;
}
function safeStoredUrl(value: unknown): string | null {
  try {
    return receiptUrl(value);
  } catch {
    return null;
  }
}
function calendar(value: unknown): number {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value))
    return fail(400, 'INVALID_DATE_RANGE', 'Use inclusive Hong Kong dates in YYYY-MM-DD format.');
  const stamp = Date.parse(`${value}T00:00:00Z`);
  if (!Number.isFinite(stamp) || new Date(stamp).toISOString().slice(0, 10) !== value)
    return fail(400, 'INVALID_DATE_RANGE', 'Invalid calendar date.');
  return stamp;
}
async function query(builder: any, signal: AbortSignal) {
  if (signal.aborted) return { data: null, error: true };
  try {
    const result = await builder.abortSignal(signal);
    return signal.aborted || !result || typeof result !== 'object' ? { data: null, error: true } : result;
  } catch {
    return { data: null, error: true };
  }
}
async function rows(builder: any, signal: AbortSignal): Promise<Row[]> {
  const result = await query(builder, signal);
  if (result.error || !Array.isArray(result.data)) return unavailable();
  return result.data;
}
async function one(
  db: AgentDatabase,
  table: string,
  columns: string,
  id: string,
  signal: AbortSignal,
): Promise<Row | null> {
  const data = await rows(db.from(table).select(columns).eq('id', id).limit(2), signal);
  if (
    data.length > 1 ||
    data.some((row) => !row || typeof row !== 'object' || Array.isArray(row) || row.id !== id)
  )
    return unavailable();
  return data[0] ?? null;
}
function receiptMetadata(row: Row) {
  const decoded = decodeClaimNotes(row.notes),
    metadata = decoded.metadata;
  const receiptType =
    typeof metadata.is_physical === 'boolean'
      ? metadata.is_physical
        ? 'physical'
        : 'electronic'
      : ['physical', 'electronic'].includes(String(metadata.receipt_type))
        ? metadata.receipt_type
        : isPhysicalClaim({ ...row, notes: decoded.notes })
          ? 'physical'
          : null;
  return {
    decoded,
    receiptType,
    claimNumber: typeof metadata.claim_number === 'string' ? metadata.claim_number : null,
    physicalReceiptReceived:
      typeof metadata.physical_receipt_received === 'boolean' ? metadata.physical_receipt_received : null,
  };
}
function summary(row: Row) {
  const meta = receiptMetadata(row),
    amount = Number(row.amount);
  if (
    !STATUSES.includes(row.status) ||
    !['number', 'string'].includes(typeof row.amount) ||
    !Number.isFinite(amount) ||
    (typeof row.amount === 'string' && !row.amount.trim()) ||
    typeof row.id !== 'string'
  )
    return unavailable();
  return {
    id: row.id,
    claimNumber: meta.claimNumber,
    branchId: row.branch_id,
    title: row.title,
    category: row.category,
    amount,
    currency: 'HKD',
    receiptUrl: safeStoredUrl(row.receipt_url),
    receiptType: meta.receiptType,
    physicalReceiptReceived: meta.physicalReceiptReceived,
    notes: meta.decoded.notes,
    status: row.status,
    rejectReason: row.reject_reason ?? null,
    reviewedBy: row.reviewed_by ?? null,
    reviewedAt: row.reviewed_at ?? null,
    masterPaidAt: row.master_paid_at ?? null,
    createdAt: row.created_at ?? null,
    updatedAt: row.updated_at ?? null,
  };
}

// Same display alphabet and layout as ExpenseClaims.generateClaimNumber.
// The full digest remains the database identity. The short suffix is for display only.
const claimAlphabet = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
const claimMonth = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Hong_Kong',
  year: '2-digit',
  month: '2-digit',
});

function displayNumber(created: Date, digest: string): string {
  const parts = Object.fromEntries(claimMonth.formatToParts(created).map(({ type, value }) => [type, value]));
  const suffix = Array.from(
    Buffer.from(digest.slice(0, 8), 'hex'),
    (byte) => claimAlphabet[byte % claimAlphabet.length],
  ).join('');
  return `CLM-${parts.year}${parts.month}-${suffix}`;
}

function expenseDigest(principal: AgentPrincipal, idempotencyKey: unknown): string {
  if (typeof idempotencyKey !== 'string' || !/^[A-Za-z0-9_-]{16,128}$/.test(idempotencyKey)) {
    return fail(
      400,
      'IDEMPOTENCY_KEY_REQUIRED',
      'A 16–128 character Idempotency-Key is required (letters, numbers, _ or -).',
    );
  }
  return createHash('sha256')
    .update(JSON.stringify([identifier(principal.id, 'agentId'), 'EXPENSE', idempotencyKey]))
    .digest('hex');
}
function storedText(value: unknown, maximum: number, empty = false): value is string {
  return (
    typeof value === 'string' &&
    value.length <= maximum &&
    (empty || Boolean(value.trim())) &&
    !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value)
  );
}

/** Owner-only reimbursement; no approval, payment, payroll or receipt-received writes. */
export function createAgentExpenses(db: AgentDatabase, principal: AgentPrincipal, nowMs = Date.now) {
  async function owner(scope: 'expenses:read' | 'expenses:write', signal: AbortSignal): Promise<Row> {
    requireAgentScope(principal, scope);
    if (!principal.ownerId) return denied();
    const ownerId = identifier(principal.ownerId, 'ownerId');
    const grant = agentScopePrincipal(principal, scope);
    if (!agentAllows(grant.userIds, ownerId)) return denied();
    const user = await one(db, 'users', 'id,username,full_name,role,branchId,tutor_id', ownerId, signal);
    if (
      !user ||
      !['master', 'admin', 'tutor', 'trainee'].includes(user.role) ||
      typeof user.branchId !== 'string' ||
      !user.branchId ||
      !agentAllows(grant.branchIds, user.branchId)
    )
      return denied();
    return user;
  }

  async function expenses(input: Record<string, unknown> = {}) {
    const params = object(input, ['claimId', 'branchId', 'fromDate', 'toDate', 'status', 'limit', 'offset']);
    const integer = (name: string, fallback: number, minimum: number, maximum: number) => {
      const raw = params[name] ?? fallback;
      if (
        !['string', 'number'].includes(typeof raw) ||
        !/^\d+$/.test(String(raw)) ||
        Number(raw) < minimum ||
        Number(raw) > maximum
      )
        return fail(400, 'INVALID_QUERY', `${name} is invalid.`);
      return Number(raw);
    };
    const limit = integer('limit', 25, 1, 100),
      offset = integer('offset', 0, 0, 10_000);
    const claimId = params.claimId === undefined ? undefined : identifier(params.claimId, 'claimId');
    if (params.status !== undefined && !STATUSES.includes(params.status))
      return fail(400, 'INVALID_QUERY', 'Invalid expense status.');
    let range: { start: string; end: string } | null = null;
    if (!claimId || params.fromDate !== undefined || params.toDate !== undefined) {
      const start = calendar(params.fromDate),
        end = calendar(params.toDate);
      if (end < start || end - start >= 93 * 86_400_000)
        return fail(400, 'INVALID_DATE_RANGE', 'Date range must contain at most 93 days.');
      range = {
        start: new Date(start - 8 * 3_600_000).toISOString(),
        end: new Date(end + 16 * 3_600_000).toISOString(),
      };
    }
    const signal = AbortSignal.timeout(10_000),
      user = await owner('expenses:read', signal);
    if (params.branchId !== undefined && params.branchId !== user.branchId) return denied();
    let builder = db
      .from('expense_claims')
      .select(READ_COLUMNS)
      .eq('applicant_id', user.id)
      .eq('branch_id', user.branchId);
    if (claimId) builder = builder.eq('id', claimId);
    if (params.status !== undefined) builder = builder.eq('status', params.status);
    if (range) builder = builder.gte('created_at', range.start).lt('created_at', range.end);
    const data = await rows(
      builder
        .order('created_at', { ascending: true })
        .order('id', { ascending: true })
        .range(offset, offset + limit - 1),
      signal,
    );
    if (
      data.length > limit ||
      new Set(data.map((row) => row?.id)).size !== data.length ||
      data.some(
        (row) =>
          !row ||
          row.applicant_id !== user.id ||
          row.branch_id !== user.branchId ||
          (claimId !== undefined && row.id !== claimId) ||
          (params.status !== undefined && row.status !== params.status) ||
          (range &&
            (!Number.isFinite(Date.parse(row.created_at)) ||
              Date.parse(row.created_at) < Date.parse(range.start) ||
              Date.parse(row.created_at) >= Date.parse(range.end))),
      )
    )
      return unavailable();
    const nextOffset = data.length ? offset + data.length : null;
    if (nextOffset !== null && nextOffset > 10_000)
      return fail(400, 'INVALID_QUERY', 'Narrow the requested date range.');
    return { data: data.map(summary), nextOffset, asOf: new Date().toISOString() };
  }

  async function submitExpense(body: unknown, idempotencyKey: unknown) {
    const input = object(body, ['branchId', 'title', 'category', 'amount', 'receiptType', 'receiptUrl', 'notes']);
    const digest = expenseDigest(principal, idempotencyKey);
    const title = text(input.title, 'title').trim();
    if (!CATEGORIES.includes(input.category))
      return fail(400, 'INVALID_CATEGORY', 'Use an existing expense category.');
    const amountCents = cents(input.amount);
    if (amountCents === null)
      return fail(400, 'INVALID_AMOUNT', 'amount must be HKD 0.01–1000000 with at most two decimal places.');
    if (!['physical', 'electronic'].includes(input.receiptType))
      return fail(400, 'INVALID_RECEIPT_TYPE', 'receiptType must be physical or electronic.');
    const url = receiptUrl(input.receiptUrl),
      notes = input.notes === undefined ? '' : text(input.notes, 'notes', 5000, true).trim();
    if (notes.includes('[ICC_CLAIM_META_V1]'))
      return fail(400, 'INVALID_NOTES', 'Reserved claim metadata cannot be submitted in notes.');
    const signal = AbortSignal.timeout(10_000),
      user = await owner('expenses:write', signal);
    if (input.branchId !== undefined && input.branchId !== user.branchId) return denied();
    if (!(await one(db, 'branches', 'id', user.branchId, signal))) return denied();
    const id = `AGENT-EXPENSE-${digest}`,
      legacyNumber = `CLM-AG-${digest.slice(0, 16).toUpperCase()}`,
      created = new Date(nowMs()),
      claimNumber = displayNumber(created, digest),
      now = created.toISOString();
    const payload = toDatabaseClaimPayload({
      id,
      claim_number: claimNumber,
      applicant_id: user.id,
      applicant_name: user.full_name || user.username || user.id,
      applicant_role: user.role,
      branch_id: user.branchId,
      title,
      category: input.category,
      amount: amountCents / 100,
      receipt_url: url,
      receipt_type: input.receiptType,
      is_physical: input.receiptType === 'physical',
      physical_receipt_received: false,
      physical_receipt_received_at: null,
      physical_receipt_received_by: null,
      payment_method: 'fps_phone',
      payment_account_info: null,
      payme_qr_url: null,
      notes,
      status: 'pending',
      reject_reason: null,
      reviewed_by: null,
      reviewed_at: null,
      master_payment_proof_url: null,
      master_paid_at: null,
      created_at: now,
      updated_at: now,
    });
    const matches = (row: Row, fresh = false) => {
      const meta = receiptMetadata(row);
      // Replays can cross a Hong Kong month boundary or predate this format.
      const storedDate = Date.parse(row.created_at);
      const numberMatches = fresh
        ? meta.claimNumber === claimNumber
        : meta.claimNumber === legacyNumber ||
          (Number.isFinite(storedDate) && meta.claimNumber === displayNumber(new Date(storedDate), digest));
      return (
        row.id === id &&
        row.applicant_id === user.id &&
        row.branch_id === user.branchId &&
        row.title === title &&
        row.category === input.category &&
        cents(Number(row.amount)) === amountCents &&
        row.receipt_url === url &&
        numberMatches &&
        meta.receiptType === input.receiptType &&
        meta.decoded.metadata.receipt_type === input.receiptType &&
        meta.decoded.metadata.is_physical === (input.receiptType === 'physical') &&
        (meta.decoded.notes || '') === notes
      );
    };
    const confirmed = (row: Row, replayed: boolean) => {
      if (!STATUSES.includes(row.status)) return unavailable();
      const storedNumber = receiptMetadata(row).claimNumber;
      if (!storedNumber || !storedText(row.applicant_name, 500)) return unavailable();
      return {
        id,
        claimNumber: storedNumber,
        status: row.status as string,
        confirmed: true as const,
        replayed,
        pdf: {
          method: 'GET' as const,
          path: `/me/expenses/${id}/pdf`,
          fileName: voucherFileName(
            storedNumber,
            row.applicant_name,
            row.title,
            receiptMetadata(row).receiptType === 'physical',
          ),
          contentType: 'application/pdf' as const,
        },
      };
    };
    const previous = await one(db, 'expense_claims', WRITE_COLUMNS, id, signal);
    if (previous) {
      if (!matches(previous))
        return fail(409, 'IDEMPOTENCY_CONFLICT', 'The key identifies a different reimbursement.');
      return confirmed(previous, true);
    }
    const result = await query(db.from('expense_claims').insert(payload).select(WRITE_COLUMNS), signal);
    if (
      !result.error &&
      Array.isArray(result.data) &&
      result.data.length === 1 &&
      result.data[0]?.status === 'pending' &&
      matches(result.data[0], true)
    )
      return confirmed(result.data[0], false);
    let observed: Row | null;
    try {
      observed = await one(db, 'expense_claims', WRITE_COLUMNS, id, signal);
    } catch {
      return fail(
        503,
        'WRITE_UNCONFIRMED',
        'The reimbursement result is unknown. Reconcile with the same Idempotency-Key.',
      );
    }
    if (observed && matches(observed)) return confirmed(observed, true);
    if (observed) return fail(409, 'IDEMPOTENCY_CONFLICT', 'The key identifies a different stored reimbursement.');
    return fail(
      503,
      'WRITE_UNCONFIRMED',
      'The reimbursement has not been confirmed. Reconcile with the same Idempotency-Key.',
    );
  }
  async function authorizeReceiptUpload() {
    await owner('expenses:write', AbortSignal.timeout(6000));
  }

  async function printExpense(claimId: unknown, idempotencyKey: unknown): Promise<AgentExpensePrint> {
    requireAgentScope(principal, 'expenses:write');
    if (!principal.ownerId) return denied();
    const rowId = identifier(claimId, 'claimId'),
      digest = expenseDigest(principal, idempotencyKey);
    // Even Master and another personal key of the same owner cannot print a
    // claim they did not submit with this exact original request key.
    if (rowId !== `AGENT-EXPENSE-${digest}`) return denied();
    const signal = AbortSignal.timeout(10_000),
      user = await owner('expenses:write', signal);
    const records = await rows(
      db
        .from('expense_claims')
        .select(PRINT_COLUMNS)
        .eq('id', rowId)
        .eq('applicant_id', user.id)
        .eq('branch_id', user.branchId)
        .limit(2),
      signal,
    );
    if (!records.length)
      return fail(
        404,
        'EXPENSE_NOT_FOUND',
        'The original reimbursement is not available in the current owner scope.',
      );
    if (records.length !== 1) return unavailable();
    const row = records[0];
    if (!row || row.id !== rowId || row.applicant_id !== user.id || row.branch_id !== user.branchId)
      return unavailable();
    const meta = receiptMetadata(row),
      amount = Number(row.amount),
      stamp = Date.parse(row.created_at);
    if (
      !storedText(row.created_at, 100) ||
      !Number.isFinite(stamp) ||
      (meta.claimNumber !== `CLM-AG-${digest.slice(0, 16).toUpperCase()}` &&
        meta.claimNumber !== displayNumber(new Date(stamp), digest)) ||
      !storedText(row.applicant_name, 500) ||
      !['master', 'admin', 'tutor', 'trainee'].includes(row.applicant_role) ||
      !storedText(row.title, 200) ||
      !CATEGORIES.includes(row.category) ||
      !STATUSES.includes(row.status) ||
      !['number', 'string'].includes(typeof row.amount) ||
      cents(amount) === null ||
      !['physical', 'electronic'].includes(String(meta.receiptType)) ||
      meta.decoded.metadata.receipt_type !== meta.receiptType ||
      meta.decoded.metadata.is_physical !== (meta.receiptType === 'physical') ||
      (meta.decoded.notes !== null && !storedText(meta.decoded.notes, 5000, true)) ||
      (row.reviewed_at != null && !storedText(row.reviewed_at, 100, true)) ||
      (row.reviewed_by != null && !storedText(row.reviewed_by, 500, true)) ||
      (user.tutor_id != null && !storedText(user.tutor_id, 200, true))
    )
      return unavailable();
    const branch = await one(db, 'branches', 'id,name', user.branchId, signal);
    if (!branch || !storedText(branch.name, 500)) return unavailable();
    return {
      id: rowId,
      claimNumber: meta.claimNumber!,
      applicantName: row.applicant_name,
      applicantRole: row.applicant_role,
      tutorId: user.tutor_id ?? '',
      branchName: branch.name,
      title: row.title,
      category: row.category,
      amount,
      receiptType: meta.receiptType as 'physical' | 'electronic',
      receiptUrl: safeStoredUrl(row.receipt_url),
      physicalReceiptReceived: meta.physicalReceiptReceived,
      notes: meta.decoded.notes,
      status: row.status,
      createdAt: row.created_at,
      reviewedAt: row.reviewed_at || null,
      reviewedBy: row.reviewed_by || null,
    };
  }
  return { expenses, submitExpense, authorizeReceiptUpload, printExpense };
}
