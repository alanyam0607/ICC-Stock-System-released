import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createAgentExpenses } from '../lib/agentExpenses';
import { AgentApiError, type AgentPrincipal } from '../lib/agentTypes';
import { decodeClaimNotes, toDatabaseClaimPayload } from '../lib/expenseClaimMetadata';
import { voucherFileName } from '../lib/voucherFileName';

type Row = Record<string, any>;
const principal: AgentPrincipal = {
  id: 'expense-agent',
  ownerId: 'tutor-1',
  scopes: ['expenses:read', 'expenses:write'],
  userIds: ['*'],
  branchIds: ['*'],
};
const body = {
  title: '課堂材料',
  category: '教材雜費',
  amount: 28.8,
  receiptType: 'physical',
  receiptUrl: 'https://i.ibb.co/fixture/receipt.jpg',
  notes: '課堂收據',
};
const key = 'expense-fixture-request-key';
const clone = <T>(v: T): T => structuredClone(v);
const code = (expected: string) => (error: unknown) => error instanceof AgentApiError && error.code === expected;
class Query {
  operation: 'read' | 'insert' = 'read';
  columns = '';
  payload: Row = {};
  filters: [string, string, any][] = [];
  offset = 0;
  size = Infinity;
  orders: string[] = [];
  signal?: AbortSignal;
  constructor(
    readonly db: Database,
    readonly table: string,
  ) {}
  select(columns: string) {
    this.columns = columns;
    return this;
  }
  eq(field: string, value: any) {
    this.filters.push(['eq', field, value]);
    return this;
  }
  gte(field: string, value: any) {
    this.filters.push(['gte', field, value]);
    return this;
  }
  lt(field: string, value: any) {
    this.filters.push(['lt', field, value]);
    return this;
  }
  limit(size: number) {
    this.size = size;
    return this;
  }
  range(start: number, end: number) {
    this.offset = start;
    this.size = end - start + 1;
    return this;
  }
  order(field: string) {
    this.orders.push(field);
    return this;
  }
  insert(payload: Row) {
    this.operation = 'insert';
    this.payload = clone(payload);
    return this;
  }
  abortSignal(signal: AbortSignal) {
    this.signal = signal;
    return this;
  }
  then(resolve: any, reject: any) {
    return this.db.execute(this).then(resolve, reject);
  }
}
class Database {
  calls: Query[] = [];
  cap = Infinity;
  data: Record<string, Row[]> = {
    users: [
      {
        id: 'tutor-1',
        username: 'self',
        full_name: '假資料導師',
        role: 'tutor',
        branchId: 'fh',
        tutor_id: 'T-FIXTURE',
        password: 'never-read',
      },
    ],
    branches: [
      { id: 'fh', name: '假資料分校' },
      { id: 'main', name: '假資料總校' },
    ],
    expense_claims: [],
  };
  hook?: (q: Query, normal: () => any) => any;
  from(table: string) {
    return new Query(this, table);
  }
  async execute(q: Query) {
    assert.ok(q.signal instanceof AbortSignal);
    this.calls.push(q);
    const normal = () => {
      let selected = this.data[q.table] ?? [];
      if (q.operation === 'insert') {
        if (selected.some((row) => row.id === q.payload.id))
          return { data: null, error: { code: '23505', message: 'private database detail' } };
        selected.push(clone(q.payload));
        selected = [selected.at(-1)!];
      } else {
        selected = selected.filter((row) =>
          q.filters.every(([op, field, value]) =>
            op === 'eq'
              ? row[field] === value
              : op === 'gte'
                ? Date.parse(row[field]) >= Date.parse(value)
                : Date.parse(row[field]) < Date.parse(value),
          ),
        );
        selected.sort((a, b) => {
          for (const field of q.orders) {
            const order = String(a[field]).localeCompare(String(b[field]));
            if (order) return order;
          }
          return 0;
        });
        selected = selected.slice(q.offset, q.offset + Math.min(q.size, this.cap));
      }
      return {
        data: selected.map((row) =>
          Object.fromEntries(q.columns.split(',').map((field) => [field, row[field] ?? null])),
        ),
        error: null,
      };
    };
    return this.hook ? this.hook(q, normal) : normal();
  }
  get writes() {
    return this.calls.filter((q) => q.operation === 'insert');
  }
}
function saved(id: string, changes: Row = {}): Row {
  return toDatabaseClaimPayload({
    id,
    applicant_id: 'tutor-1',
    branch_id: 'fh',
    title: '自己的費用',
    category: '教材雜費',
    amount: 2,
    receipt_url: body.receiptUrl,
    receipt_type: 'electronic',
    is_physical: false,
    physical_receipt_received: false,
    status: 'pending',
    created_at: '2026-12-01T16:00:00.000Z',
    notes: '原備註',
    ...changes,
  });
}

test('submission derives exact owner/current home branch and writes pending schema-compatible receipt metadata only', async () => {
  const db = new Database(),
    result = await createAgentExpenses(db, principal).submitExpense(body, key);
  assert.equal(result.confirmed, true);
  assert.equal(result.replayed, false);
  assert.equal(result.status, 'pending');
  const row = db.data.expense_claims[0],
    decoded = decodeClaimNotes(row.notes);
  assert.equal(row.applicant_id, 'tutor-1');
  assert.equal(row.applicant_name, '假資料導師');
  assert.equal(row.branch_id, 'fh');
  assert.equal(row.amount, 28.8);
  assert.match(row.created_at, /^\d{4}-\d{2}-\d{2}T/);
  assert.equal(row.payment_method, 'fps_phone');
  assert.equal(row.payment_account_info, null);
  assert.equal(row.payme_qr_url, null);
  for (const field of ['reviewed_by', 'reviewed_at', 'master_payment_proof_url', 'master_paid_at'])
    assert.equal(row[field], null);
  for (const field of ['claim_number', 'is_physical', 'receipt_type', 'physical_receipt_received'])
    assert.equal(Object.hasOwn(row, field), false);
  assert.equal(decoded.metadata.receipt_type, 'physical');
  assert.equal(decoded.metadata.physical_receipt_received, false);
  assert.equal(decoded.metadata.physical_receipt_received_at, null);
  assert.equal(decoded.metadata.physical_receipt_received_by, null);
  assert.equal(decoded.metadata.claim_number, result.claimNumber);
  assert.equal(decoded.notes, body.notes);
  assert.deepEqual([...new Set(db.writes.map((q) => q.table))], ['expense_claims']);
  assert.equal(
    db.calls.some((q) => q.columns.split(',').includes('password')),
    false,
  );
});

test('new claim numbers use the Portal alphabet and Hong Kong month/year at exact calendar boundaries', async () => {
  for (const [stamp, period] of [
    ['2026-01-31T15:59:59.999Z', '2601'],
    ['2026-01-31T16:00:00.000Z', '2602'],
    ['2026-12-31T15:59:59.999Z', '2612'],
    ['2026-12-31T16:00:00.000Z', '2701'],
    ['2028-02-29T15:59:59.999Z', '2802'],
    ['2028-02-29T16:00:00.000Z', '2803'],
  ]) {
    const db = new Database();
    const result = await createAgentExpenses(db, principal, () => Date.parse(stamp)).submitExpense(body, key);
    assert.match(result.claimNumber!, new RegExp(`^CLM-${period}-[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{4}$`), stamp);
    assert.equal(decodeClaimNotes(db.data.expense_claims[0].notes).metadata.claim_number, result.claimNumber);
    assert.equal(db.data.expense_claims[0].created_at, stamp);
  }
});

test('new four-character claim suffixes never include ambiguous characters or use the legacy AG format', async () => {
  const db = new Database();
  const api = createAgentExpenses(db, principal, () => Date.parse('2026-12-02T00:00:00Z'));
  for (let index = 0; index < 32; index++) {
    const result = await api.submitExpense(body, `${key}-alphabet-${index}`);
    assert.match(result.claimNumber!, /^CLM-2612-[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{4}$/);
  }
  assert.equal(db.data.expense_claims.length, 32);
});

test('a retry after the Hong Kong year boundary preserves the original claim number and creation date', async () => {
  const db = new Database();
  let now = Date.parse('2026-12-31T15:59:59.999Z');
  const api = createAgentExpenses(db, principal, () => now);
  const first = await api.submitExpense(body, key);
  assert.match(first.claimNumber!, /^CLM-2612-/);
  const originalRow = clone(db.data.expense_claims[0]);
  now = Date.parse('2026-12-31T16:00:00.000Z');
  const replay = await api.submitExpense(body, key);
  assert.equal(replay.replayed, true);
  assert.equal(replay.id, first.id);
  assert.equal(replay.claimNumber, first.claimNumber);
  assert.deepEqual(db.data.expense_claims[0], originalRow);
  assert.equal(db.writes.length, 1);
  const next = await api.submitExpense(body, `${key}-next-month`);
  assert.match(next.claimNumber!, /^CLM-2701-/);
  assert.notEqual(next.id, first.id);
});

test('a committed response lost across a month boundary retains the stored month on retry', async () => {
  const db = new Database();
  let now = Date.parse('2026-11-30T15:59:59.999Z');
  let committed = false;
  db.hook = (query, normal) => {
    if (query.operation === 'insert') {
      normal();
      committed = true;
      return { data: null, error: true };
    }
    if (committed && query.table === 'expense_claims') return { data: null, error: true };
    return normal();
  };
  const api = createAgentExpenses(db, principal, () => now);
  await assert.rejects(api.submitExpense(body, key), code('WRITE_UNCONFIRMED'));
  const storedNumber = decodeClaimNotes(db.data.expense_claims[0].notes).metadata.claim_number;
  assert.ok(typeof storedNumber === 'string');
  assert.match(storedNumber, /^CLM-2611-[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{4}$/);
  now = Date.parse('2026-11-30T16:00:00.000Z');
  db.hook = undefined;
  const replay = await api.submitExpense(body, key);
  assert.equal(replay.confirmed, true);
  assert.equal(replay.replayed, true);
  assert.equal(replay.claimNumber, storedNumber);
  assert.equal(db.writes.length, 1);
});

test('existing CLM-AG digest claim numbers remain unchanged on read and replay, including after approval', async () => {
  const db = new Database();
  let now = Date.parse('2026-11-30T04:00:00Z');
  const api = createAgentExpenses(db, principal, () => now);
  const first = await api.submitExpense(body, key),
    row = db.data.expense_claims[0];
  const digest = createHash('sha256')
    .update(JSON.stringify([principal.id, 'EXPENSE', key]))
    .digest('hex');
  assert.equal(first.id, `AGENT-EXPENSE-${digest}`);
  const legacyNumber = `CLM-AG-${digest.slice(0, 16).toUpperCase()}`;
  Object.assign(row, toDatabaseClaimPayload({ claim_number: legacyNumber }, row), { status: 'approved' });
  const storedRow = clone(row);
  now = Date.parse('2027-01-01T00:00:00Z');
  const replay = await api.submitExpense(body, key);
  assert.equal(replay.claimNumber, legacyNumber);
  assert.equal(replay.status, 'approved');
  assert.equal(replay.confirmed, true);
  assert.equal(replay.replayed, true);
  assert.equal((await api.expenses({ claimId: first.id })).data[0].claimNumber, legacyNumber);
  assert.deepEqual(row, storedRow);
  assert.equal(db.writes.length, 1);
  await assert.rejects(api.submitExpense({ ...body, amount: body.amount + 1 }, key), code('IDEMPOTENCY_CONFLICT'));
});

test('same key returns stored status after approval/receipt handoff without duplicate submission or payment data', async () => {
  const db = new Database(),
    api = createAgentExpenses(db, principal);
  const first = await api.submitExpense(body, key),
    row = db.data.expense_claims[0];
  Object.assign(
    row,
    toDatabaseClaimPayload(
      {
        notes: row.notes,
        physical_receipt_received: true,
        physical_receipt_received_by: 'admin',
        physical_receipt_received_at: '2026-12-02T01:00:00Z',
      },
      row,
    ),
  );
  row.status = 'approved';
  row.reviewed_by = 'admin';
  row.payment_account_info = 'private-bank';
  db.data.users[0].full_name = 'Changed name';
  const replay = await api.submitExpense(body, key);
  assert.equal(replay.id, first.id);
  assert.equal(replay.replayed, true);
  assert.equal(replay.status, 'approved');
  assert.equal(db.writes.length, 1);
  assert.equal(JSON.stringify(replay).includes('private-bank'), false);
});

test('same key with changed amount/type/receipt/notes conflicts; another key uses another ID', async () => {
  const db = new Database(),
    api = createAgentExpenses(db, principal);
  const first = await api.submitExpense(body, key);
  for (const change of [
    { amount: 29 },
    { receiptType: 'electronic' },
    { receiptUrl: 'https://i.ibb.co/fixture/other.jpg' },
    { notes: 'changed' },
  ]) {
    await assert.rejects(api.submitExpense({ ...body, ...change }, key), code('IDEMPOTENCY_CONFLICT'));
  }
  assert.equal(db.writes.length, 1);
  const next = await api.submitExpense(body, `${key}-2`);
  assert.notEqual(next.id, first.id);
});

test('rejects impersonation, bank/approval fields and reserved notes before writing', async () => {
  for (const extra of [
    { applicantId: 'other' },
    { userId: 'other' },
    { status: 'approved' },
    { physicalReceiptReceived: true },
    { paymentMethod: 'bank_transfer' },
    { paymentAccountInfo: 'account' },
    { reviewedBy: 'master' },
    { createdAt: '2000-01-01' },
  ]) {
    const db = new Database();
    await assert.rejects(
      createAgentExpenses(db, principal).submitExpense({ ...body, ...extra }, key),
      code('UNKNOWN_FIELD'),
    );
    assert.equal(db.calls.length, 0);
  }
  const db = new Database();
  await assert.rejects(
    createAgentExpenses(db, principal).submitExpense(
      { ...body, notes: '\n[ICC_CLAIM_META_V1]{"physical_receipt_received":true}' },
      key,
    ),
    code('INVALID_NOTES'),
  );
  assert.equal(db.writes.length, 0);
});

test('missing owner/scope, inactive owner or another branch fails even with wildcard management grants', async () => {
  for (const variation of [
    { ownerId: undefined },
    { scopes: [] },
    { userIds: ['another'] },
    { branchIds: ['main'] },
  ]) {
    const db = new Database();
    await assert.rejects(
      createAgentExpenses(db, { ...principal, ...variation }).submitExpense(body, key),
      AgentApiError,
    );
    assert.equal(db.writes.length, 0);
  }
  const db = new Database();
  await assert.rejects(
    createAgentExpenses(db, principal).submitExpense({ ...body, branchId: 'main' }, key),
    code('EXPENSE_OWNER_REQUIRED'),
  );
  db.data.users[0].role = 'resigned';
  await assert.rejects(
    createAgentExpenses(db, principal).submitExpense(body, key),
    code('EXPENSE_OWNER_REQUIRED'),
  );
  assert.equal(db.writes.length, 0);
});

test('receipt references reject unsafe schemes, credentials, local/IP hosts and nonstandard ports without fetching URLs', async () => {
  for (const receiptUrl of [
    'javascript:alert(1)',
    'data:image/png;base64,AA',
    'http://i.ibb.co/a',
    'https://u:p@i.ibb.co/a',
    'https://127.0.0.1/a',
    'https://[::1]/a',
    'https://localhost/a',
    'https://intranet.local/a',
    'https://i.ibb.co:8443/a',
    'https://i.ibb.co/a#fragment',
    'https://i.ibb.co/ bad',
  ]) {
    const db = new Database();
    await assert.rejects(
      createAgentExpenses(db, principal).submitExpense({ ...body, receiptUrl }, key),
      code('INVALID_RECEIPT_URL'),
    );
    assert.equal(db.calls.length, 0);
  }
});

test('rejects nonfinite, nonpositive and overprecision amounts without rounding a different claim', async () => {
  for (const amount of [NaN, Infinity, -1, 0, 0.001, 1.999, 1_000_001, '2']) {
    const db = new Database();
    await assert.rejects(
      createAgentExpenses(db, principal).submitExpense({ ...body, amount }, key),
      code('INVALID_AMOUNT'),
    );
    assert.equal(db.writes.length, 0);
  }
  const db = new Database();
  await createAgentExpenses(db, principal).submitExpense({ ...body, amount: 0.29 }, key);
  assert.equal(db.data.expense_claims[0].amount, 0.29);
});

for (const mode of ['lost', 'empty', 'throw'] as const)
  test(`${mode} INSERT result confirms only matching readback and never retries writes`, async () => {
    const db = new Database();
    db.hook = (q, normal) => {
      const result = normal();
      if (q.operation !== 'insert') return result;
      if (mode === 'throw') throw new Error('private transport details');
      return { data: mode === 'empty' ? [] : null, error: mode === 'lost' ? true : null };
    };
    const result = await createAgentExpenses(db, principal).submitExpense(body, key);
    assert.equal(result.confirmed, true);
    assert.equal(result.replayed, true);
    assert.equal(db.writes.length, 1);
  });

test('absent/readback-failed writes never fabricate success, and original input can retry exactly once later', async () => {
  const db = new Database();
  db.hook = (q, normal) =>
    q.operation === 'insert' ? { data: null, error: { message: 'private details' } } : normal();
  await assert.rejects(createAgentExpenses(db, principal).submitExpense(body, key), code('WRITE_UNCONFIRMED'));
  assert.equal(db.writes.length, 1);
  assert.equal(db.data.expense_claims.length, 0);
  db.hook = undefined;
  const retry = await createAgentExpenses(db, principal).submitExpense(body, key);
  assert.equal(retry.confirmed, true);
  assert.equal(db.data.expense_claims.length, 1);
  const broken = new Database();
  let attempted = false;
  broken.hook = (q, normal) => {
    if (q.operation === 'insert') {
      attempted = true;
      normal();
      return { data: null, error: true };
    }
    return attempted ? { data: null, error: true } : normal();
  };
  await assert.rejects(createAgentExpenses(broken, principal).submitExpense(body, key), code('WRITE_UNCONFIRMED'));
  assert.equal(broken.writes.length, 1);
});

test('concurrent identical requests race on one deterministic INSERT ID without upsert/overwrite', async () => {
  const db = new Database(),
    api = createAgentExpenses(db, principal);
  const [a, b] = await Promise.all([api.submitExpense(body, key), api.submitExpense(body, key)]);
  assert.equal(a.id, b.id);
  assert.equal(db.data.expense_claims.length, 1);
  assert.equal(a.confirmed && b.confirmed, true);
});

test('reads only owner/current branch, uses Hong Kong date bounds and preserves capped-page continuation', async () => {
  const db = new Database();
  db.cap = 1;
  db.data.expense_claims = [
    saved('a'),
    saved('b'),
    saved('other', { applicant_id: 'other' }),
    saved('old-branch', { branch_id: 'main' }),
    saved('yesterday', { created_at: '2026-12-01T15:59:59Z' }),
  ];
  const api = createAgentExpenses(db, principal),
    params = { fromDate: '2026-12-02', toDate: '2026-12-02', limit: 100 };
  const first = await api.expenses(params),
    second = await api.expenses({ ...params, offset: first.nextOffset! });
  assert.deepEqual(
    first.data.map((row) => row.id),
    ['a'],
  );
  assert.equal(first.nextOffset, 1);
  assert.deepEqual(
    second.data.map((row) => row.id),
    ['b'],
  );
  assert.equal(second.nextOffset, 2);
  assert.deepEqual((await api.expenses({ ...params, offset: 2 })).data, []);
  assert.equal((await api.expenses({ ...params, offset: 2 })).nextOffset, null);
  assert.equal(db.writes.length, 0);
  const read = db.calls.find((q) => q.table === 'expense_claims')!;
  assert.deepEqual(read.orders, ['created_at', 'id']);
  assert.ok(
    read.filters.some(
      ([op, field, value]) => op === 'gte' && field === 'created_at' && value === '2026-12-01T16:00:00.000Z',
    ),
  );
  assert.ok(
    read.filters.some(
      ([op, field, value]) => op === 'lt' && field === 'created_at' && value === '2026-12-02T16:00:00.000Z',
    ),
  );
});

test('own read strips financial payment data, decodes receipt state and never relabels pending as approved', async () => {
  const db = new Database();
  db.data.expense_claims = [
    saved('a', {
      payment_account_info: 'private-account',
      payme_qr_url: 'private-qr',
      master_payment_proof_url: 'private-proof',
    }),
  ];
  const response = await createAgentExpenses(db, principal).expenses({ claimId: 'a' });
  assert.equal(response.data[0].status, 'pending');
  assert.equal(response.data[0].receiptType, 'electronic');
  assert.equal(response.data[0].physicalReceiptReceived, false);
  assert.equal(response.data[0].notes, '原備註');
  assert.equal(JSON.stringify(response).includes('private-'), false);
  assert.equal(
    db.calls.some((q) => /payment_account_info|payme_qr_url|password/.test(q.columns)),
    false,
  );
});

test('read errors and inconsistent rows fail closed instead of returning false empty data', async () => {
  for (const leak of [false, true]) {
    const db = new Database();
    db.hook = (q, normal) =>
      q.table !== 'expense_claims'
        ? normal()
        : leak
          ? { data: [saved('a', { applicant_id: 'another' })], error: null }
          : { data: null, error: true };
    await assert.rejects(
      createAgentExpenses(db, principal).expenses({ claimId: 'a' }),
      code('EXPENSE_DATA_UNAVAILABLE'),
    );
  }
  const db = new Database();
  db.hook = (q, normal) =>
    q.table === 'users' ? { data: [{ ...db.data.users[0], id: 'wrong-id' }], error: null } : normal();
  await assert.rejects(
    createAgentExpenses(db, principal).submitExpense(body, key),
    code('EXPENSE_DATA_UNAVAILABLE'),
  );
  assert.equal(db.writes.length, 0);
});

test('fresh owner branch is authoritative and independent expense grants cannot borrow another scope wildcard', async () => {
  const db = new Database(),
    api = createAgentExpenses(db, principal);
  db.data.users[0].branchId = 'main';
  const saved = await api.submitExpense(body, key);
  assert.equal(db.data.expense_claims[0].branch_id, 'main');
  assert.equal((await api.expenses({ claimId: saved.id })).data.length, 1);
  await assert.rejects(api.expenses({ claimId: saved.id, branchId: 'fh' }), code('EXPENSE_OWNER_REQUIRED'));
  const restricted = {
    ...principal,
    scopeGrants: { 'expenses:write': { branchIds: ['fh'], userIds: ['tutor-1'] } },
  };
  await assert.rejects(
    createAgentExpenses(db, restricted).submitExpense(body, `${key}-new`),
    code('EXPENSE_OWNER_REQUIRED'),
  );
  assert.equal(db.writes.length, 1);
});

test('invalid date/page queries and malformed successful reads never masquerade as an empty or zero claim', async () => {
  const db = new Database(),
    api = createAgentExpenses(db, principal);
  for (const params of [
    {},
    { fromDate: '2026-02-30', toDate: '2026-03-01' },
    { fromDate: '2026-01-01', toDate: '2026-04-04' },
    { claimId: 'a', offset: -1 },
    { claimId: 'a', limit: 101 },
    { claimId: 'a', applicantId: 'another' },
  ]) {
    await assert.rejects(api.expenses(params), AgentApiError);
  }
  assert.equal(db.calls.length, 0);
  db.hook = (q, normal) => (q.table === 'expense_claims' ? undefined : normal());
  await assert.rejects(api.expenses({ claimId: 'a' }), code('EXPENSE_DATA_UNAVAILABLE'));
  db.hook = undefined;
  db.data.expense_claims = [saved('a', { amount: '' })];
  await assert.rejects(api.expenses({ claimId: 'a' }), code('EXPENSE_DATA_UNAVAILABLE'));
});

test('confirmed and replayed submissions describe the formal voucher using the original stored name and number', async () => {
  for (const receiptType of ['physical', 'electronic']) {
    const db = new Database(),
      api = createAgentExpenses(db, principal);
    const first = await api.submitExpense({ ...body, receiptType }, key);
    assert.deepEqual(first.pdf, {
      method: 'GET',
      path: `/me/expenses/${first.id}/pdf`,
      contentType: 'application/pdf',
      fileName: voucherFileName(first.claimNumber, '假資料導師', body.title, receiptType === 'physical'),
    });
    db.data.users[0].full_name = 'Renamed current profile';
    const replay = await api.submitExpense({ ...body, receiptType }, key);
    assert.deepEqual(replay.pdf, first.pdf);
    assert.equal(replay.replayed, true);
    assert.equal(db.writes.length, 1);
    assert.equal(JSON.stringify(first.pdf).includes(key), false);
  }
});

test('print returns a safe formal voucher projection, stored applicant identity and current branch metadata', async () => {
  const db = new Database(),
    api = createAgentExpenses(db, principal, () => Date.parse('2026-12-02T00:00:00Z'));
  const created = await api.submitExpense(body, key),
    row = db.data.expense_claims[0];
  row.payment_account_info = 'private-bank';
  row.payme_qr_url = 'private-payment-qr';
  row.master_payment_proof_url = 'private-proof';
  db.data.users[0].full_name = 'New profile name';
  const writesBefore = db.writes.length,
    callsBefore = db.calls.length;
  const result = await api.printExpense(created.id, key);
  assert.deepEqual(result, {
    id: created.id,
    claimNumber: created.claimNumber,
    applicantName: '假資料導師',
    applicantRole: 'tutor',
    tutorId: 'T-FIXTURE',
    branchName: '假資料分校',
    title: body.title,
    category: body.category,
    amount: body.amount,
    receiptType: 'physical',
    receiptUrl: body.receiptUrl,
    physicalReceiptReceived: false,
    notes: body.notes,
    status: 'pending',
    createdAt: '2026-12-02T00:00:00.000Z',
    reviewedAt: null,
    reviewedBy: null,
  });
  const calls = db.calls.slice(callsBefore);
  assert.equal(
    calls.some((q) => /password|payment_account|payme_qr|master_payment_proof/.test(q.columns)),
    false,
  );
  assert.equal(db.writes.length, writesBefore);
  const claimRead = calls.find((q) => q.table === 'expense_claims')!;
  assert.deepEqual(claimRead.filters, [
    ['eq', 'id', created.id],
    ['eq', 'applicant_id', principal.ownerId],
    ['eq', 'branch_id', 'fh'],
  ]);
  assert.equal(new Set(calls.map((q) => q.signal)).size, 1, 'one bounded deadline for the entire read');
});

test('print requires the original submitting personal key and original idempotency key, even for Master', async () => {
  const db = new Database(),
    original = await createAgentExpenses(db, principal).submitExpense(body, key);
  const readsBefore = db.calls.length;
  for (const p of [
    { ...principal, ownerId: undefined },
    { ...principal, scopes: ['expenses:read'] as AgentPrincipal['scopes'] },
    { ...principal, id: 'different-key-same-owner' },
    { ...principal, id: 'master-key', ownerId: 'master-owner' },
  ])
    await assert.rejects(createAgentExpenses(db, p).printExpense(original.id, key), AgentApiError);
  await assert.rejects(
    createAgentExpenses(db, principal).printExpense(original.id, `${key}-other`),
    code('EXPENSE_OWNER_REQUIRED'),
  );
  await assert.rejects(
    createAgentExpenses(db, principal).printExpense(original.id, ''),
    code('IDEMPOTENCY_KEY_REQUIRED'),
  );
  assert.equal(db.calls.length, readsBefore, 'mismatched identity/key denied before reading any claim');
  assert.equal(db.writes.length, 1);
});

test('print rechecks live owner/home and cannot borrow wildcard management scope or expose mismatched response rows', async () => {
  for (const change of ['inactive', 'branch', 'owner', 'grant', 'wrong-response'] as const) {
    const db = new Database(),
      api = createAgentExpenses(db, principal),
      created = await api.submitExpense(body, key);
    if (change === 'inactive') db.data.users[0].role = 'resigned';
    if (change === 'branch') db.data.users[0].branchId = 'main';
    if (change === 'owner') db.data.expense_claims[0].applicant_id = 'another-owner';
    if (change === 'wrong-response')
      db.hook = (q, normal) =>
        q.table === 'expense_claims'
          ? { data: [{ ...db.data.expense_claims[0], applicant_id: 'another-owner' }], error: null }
          : normal();
    const scoped =
      change === 'grant'
        ? createAgentExpenses(db, {
            ...principal,
            scopeGrants: { 'expenses:write': { branchIds: ['main'], userIds: ['tutor-1'] } },
          })
        : api;
    await assert.rejects(
      scoped.printExpense(created.id, key),
      code(
        change === 'wrong-response'
          ? 'EXPENSE_DATA_UNAVAILABLE'
          : change === 'branch' || change === 'owner'
            ? 'EXPENSE_NOT_FOUND'
            : 'EXPENSE_OWNER_REQUIRED',
      ),
    );
    assert.equal(db.writes.length, 1);
  }
});

test('print preserves approved status and legacy AG number without fabricating verification or new writes', async () => {
  const db = new Database(),
    api = createAgentExpenses(db, principal);
  const created = await api.submitExpense({ ...body, notes: '' }, key),
    row = db.data.expense_claims[0];
  const digest = createHash('sha256')
    .update(JSON.stringify([principal.id, 'EXPENSE', key]))
    .digest('hex');
  const legacyNumber = `CLM-AG-${digest.slice(0, 16).toUpperCase()}`;
  Object.assign(row, toDatabaseClaimPayload({ claim_number: legacyNumber }, row), {
    status: 'approved',
    reviewed_by: 'Stored reviewer',
    reviewed_at: '2026-12-02T02:00:00Z',
  });
  const result = await api.printExpense(created.id, key);
  assert.equal(result.claimNumber, legacyNumber);
  assert.equal(result.status, 'approved');
  assert.equal(result.reviewedBy, 'Stored reviewer');
  assert.equal(result.reviewedAt, row.reviewed_at);
  assert.equal(result.notes, null);
  assert.equal(result.physicalReceiptReceived, false);
  const replay = await api.submitExpense({ ...body, notes: '' }, key);
  assert.equal(replay.pdf.fileName, voucherFileName(legacyNumber, row.applicant_name, row.title, true));
  assert.equal(db.writes.length, 1);
});

test('print refuses malformed claim data and wrong derived numbers while unsafe receipt URLs are omitted', async () => {
  for (const change of [
    { amount: -1 },
    { amount: '' },
    { amount: 'NaN' },
    { status: 'invented' },
    { applicant_name: null },
    { created_at: 'not-a-date' },
    { title: '' },
    { applicant_role: 'invented' },
    { notes: 'broken metadata' },
  ]) {
    const db = new Database(),
      api = createAgentExpenses(db, principal),
      created = await api.submitExpense(body, key);
    Object.assign(db.data.expense_claims[0], change);
    await assert.rejects(api.printExpense(created.id, key), code('EXPENSE_DATA_UNAVAILABLE'));
    assert.equal(db.writes.length, 1);
  }
  for (const claimNumber of ['../../unsafe', 'CLM-2612-2222', 'CLM-AG-0000000000000000']) {
    const db = new Database(),
      api = createAgentExpenses(db, principal),
      created = await api.submitExpense(body, key);
    const row = db.data.expense_claims[0];
    Object.assign(row, toDatabaseClaimPayload({ claim_number: claimNumber }, row));
    await assert.rejects(api.printExpense(created.id, key), code('EXPENSE_DATA_UNAVAILABLE'));
  }
  const db = new Database(),
    api = createAgentExpenses(db, principal),
    created = await api.submitExpense(body, key);
  db.data.expense_claims[0].receipt_url = 'https://127.0.0.1/private';
  assert.equal((await api.printExpense(created.id, key)).receiptUrl, null);
  assert.equal(db.writes.length, 1);
});

test('print fails closed for missing branch, malformed GET response and read errors', async () => {
  for (const mode of ['missing-branch', 'duplicate', 'read-error'] as const) {
    const db = new Database(),
      api = createAgentExpenses(db, principal),
      created = await api.submitExpense(body, key);
    if (mode === 'missing-branch') db.data.branches = [];
    else
      db.hook = (q, normal) =>
        q.table !== 'expense_claims'
          ? normal()
          : mode === 'duplicate'
            ? { data: [db.data.expense_claims[0], db.data.expense_claims[0]], error: null }
            : { data: null, error: { message: 'private connection details' } };
    await assert.rejects(api.printExpense(created.id, key), (error) => {
      assert.ok(code('EXPENSE_DATA_UNAVAILABLE')(error));
      assert.doesNotMatch(String(error), /private connection/);
      return true;
    });
    assert.equal(db.writes.length, 1);
  }
});
