import test from 'node:test';
import { matchesPostgrestTerm } from './postgrestLogic';
import assert from 'node:assert/strict';
import { createAgentAccounts } from '../lib/agentAccounts';
import { submitPartRequest } from '../lib/agentApplications';
import { accountPaths } from '../lib/agentAccountsSpec';
import { AgentApiError, type AgentPrincipal } from '../lib/agentTypes';

type Row = Record<string, any>;
const principal: AgentPrincipal = {
  id: 'account-key',
  ownerId: 'admin-1',
  scopes: ['accounts:read', 'accounts:write', 'parts:write'],
  userIds: ['*'],
  branchIds: ['*'],
};
const body = {
  items: [{ itemId: 'account-1', studentName: '學生甲', effectiveDate: '2026-12-10', expectedDate: '2026-12-08' }],
};
const key = 'account-request-fixture-key';
const clone = <T>(value: T): T => structuredClone(value);
const code = (expected: string) => (error: unknown) => error instanceof AgentApiError && error.code === expected;
class Query {
  operation = 'read';
  columns = '';
  filters: [string, string, any][] = [];
  offset = 0;
  size = Infinity;
  orders: string[] = [];
  payload: Row = {};
  signal?: AbortSignal;
  constructor(
    readonly db: Database,
    readonly table: string,
  ) {}
  select(columns: string) {
    this.columns = columns;
    return this;
  }
  eq(field: string, value: unknown) {
    this.filters.push(['eq', field, value]);
    return this;
  }
  in(field: string, value: unknown[]) {
    this.filters.push(['in', field, value]);
    return this;
  }
  gte(field: string, value: unknown) {
    this.filters.push(['gte', field, value]);
    return this;
  }
  lt(field: string, value: unknown) {
    this.filters.push(['lt', field, value]);
    return this;
  }
  or(value: string) {
    this.filters.push(['or', '', value]);
    return this;
  }
  order(field: string) {
    this.orders.push(field);
    return this;
  }
  range(start: number, end: number) {
    this.offset = start;
    this.size = end - start + 1;
    return this;
  }
  limit(size: number) {
    this.size = size;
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
    users: [{ id: 'admin-1', username: 'local-admin', full_name: '測試管理員', role: 'admin', branchId: 'fh' }],
    branches: [
      { id: 'fh', type: 'branch' },
      { id: 'main', type: 'main' },
      { id: 'warehouse', type: 'warehouse' },
    ],
    inventory_items: [
      { id: 'account-1', name: '編程課程 A', category: 'Account' },
      { id: 'account-2', name: '編程課程 B', category: 'Account' },
      { id: 'part-1', category: 'Part' },
      { id: 'part-2', category: 'Part' },
    ],
    applications: [],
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
          return { data: null, error: { code: '23505', message: 'private detail' } };
        selected.push(clone(q.payload));
        selected = [selected.at(-1)!];
      } else {
        selected = selected.filter((row) =>
          q.filters.every(([op, field, value]) =>
            op === 'or'
              ? matchesPostgrestTerm(row, `or(${value})`)
              : op === 'eq'
                ? row[field] === value
                : op === 'in'
                  ? value.includes(row[field])
                  : op === 'gte'
                    ? Date.parse(row[field]) >= Date.parse(value)
                    : Date.parse(row[field]) < Date.parse(value),
          ),
        );
        selected.sort((a, b) => {
          for (const field of q.orders) {
            const n = String(a[field]).localeCompare(String(b[field]));
            if (n) return n;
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
const item = (itemId = 'account-1') => ({
  itemId,
  requestedQty: 1,
  confirmedQty: 0,
  studentName: '學生甲',
  metaDate: '2026-12-10',
  expectedDate: '2026-12-08',
});
function record(id: string, changes: Row = {}) {
  return {
    id,
    type: 'Account',
    status: 'Pending',
    fromBranchId: 'fh',
    toBranchId: 'main',
    items: [item()],
    createdAt: '2026-12-02T00:00:00Z',
    ...changes,
  };
}

test('programming request follows Portal schema: selected school to HQ, pending, zero confirmed and no downstream writes', async () => {
  const db = new Database(),
    result = await createAgentAccounts(db, principal).submitAccountRequest(body, key);
  assert.equal(result.confirmed, true);
  assert.equal(result.status, 'Pending');
  const saved = db.data.applications[0];
  assert.equal(saved.type, 'Account');
  assert.equal(saved.fromBranchId, 'fh');
  assert.equal(saved.toBranchId, 'main');
  assert.deepEqual(saved.items, [{ ...item(), isPhysical: false }]);
  assert.ok(Date.parse(saved.createdAt));
  assert.equal(Object.hasOwn(saved.items[0], 'accountUser'), false);
  assert.equal(Object.hasOwn(saved.items[0], 'accountPass'), false);
  assert.deepEqual([...new Set(db.writes.map((q) => q.table))], ['applications']);
});

test('replay confirms after approval/credentials/catalog deletion without leaking or overwriting fulfilment', async () => {
  const db = new Database(),
    api = createAgentAccounts(db, principal);
  const first = await api.submitAccountRequest(body, key);
  const row = db.data.applications[0];
  row.status = 'Shipped';
  row.referenceId = 'payment-reference';
  row.items[0].confirmedQty = 1;
  row.items[0].accountUser = 'private-user';
  row.items[0].accountPass = 'private-pass';
  db.data.inventory_items = [];
  const again = await api.submitAccountRequest(body, key);
  assert.equal(again.id, first.id);
  assert.equal(again.replayed, true);
  assert.equal(again.status, 'Shipped');
  assert.equal(db.writes.length, 1);
  assert.equal(JSON.stringify(again).includes('private-'), false);
  await assert.rejects(
    api.submitAccountRequest({ items: [{ ...body.items[0], studentName: '其他學生' }] }, key),
    code('IDEMPOTENCY_CONFLICT'),
  );
});

test('role, exact home branch, warehouse and independent scope restrictions match Portal navigation', async () => {
  for (const role of ['tutor', 'trainee', 'terminal', 'resigned']) {
    const db = new Database();
    db.data.users[0].role = role;
    await assert.rejects(
      createAgentAccounts(db, principal).submitAccountRequest(body, key),
      code('APPLICATION_FORBIDDEN'),
    );
    assert.equal(db.writes.length, 0);
  }
  const db = new Database(),
    api = createAgentAccounts(db, principal);
  await assert.rejects(
    api.submitAccountRequest({ ...body, branchId: 'main' }, key),
    code('APPLICATION_FORBIDDEN'),
  );
  db.data.users[0].role = 'master';
  await assert.rejects(
    api.submitAccountRequest({ ...body, branchId: 'warehouse' }, key),
    code('APPLICATION_FORBIDDEN'),
  );
  const limited = { ...principal, scopeGrants: { 'accounts:write': { branchIds: ['fh'], userIds: ['admin-1'] } } };
  await assert.rejects(
    createAgentAccounts(db, limited).submitAccountRequest({ ...body, branchId: 'main' }, key),
    code('APPLICATION_FORBIDDEN'),
  );
  await api.submitAccountRequest({ ...body, branchId: 'main' }, key);
  assert.equal(db.data.applications[0].fromBranchId, 'main');
});

test('account request validates only Account catalogue, honours low server caps, and rejects unknown fields/dates/quantities', async () => {
  const db = new Database();
  db.cap = 1;
  await createAgentAccounts(db, principal).submitAccountRequest(
    { items: [body.items[0], { ...body.items[0], itemId: 'account-2', studentName: '學生乙' }] },
    key,
  );
  assert.equal(db.data.applications[0].items.length, 2);
  for (const [change, expected] of [
    [{ itemId: 'part-1' }, 'UNKNOWN_ITEM'],
    [{ itemId: 'unknown' }, 'UNKNOWN_ITEM'],
    [{ quantity: 0 }, 'INVALID_QUANTITY'],
    [{ quantity: 1.5 }, 'INVALID_QUANTITY'],
    [{ effectiveDate: '2026-02-30' }, 'INVALID_DATE'],
    [{ accountPass: 'secret' }, 'UNKNOWN_FIELD'],
  ] as const) {
    const local = new Database();
    await assert.rejects(
      createAgentAccounts(local, principal).submitAccountRequest(
        { items: [{ ...body.items[0], ...change }] },
        key,
      ),
      code(expected),
    );
    assert.equal(local.writes.length, 0);
  }
  await assert.rejects(
    createAgentAccounts(new Database(), principal).submitAccountRequest({ ...body, status: 'Confirmed' }, key),
    code('UNKNOWN_FIELD'),
  );
});

for (const mode of ['lost', 'failed'] as const)
  test(`account ${mode} response performs no blind retry and only confirms matching server rows`, async () => {
    const db = new Database();
    db.hook = (q, normal) => {
      if (q.operation !== 'insert') return normal();
      if (mode === 'lost') normal();
      return { data: null, error: true };
    };
    const result = createAgentAccounts(db, principal).submitAccountRequest(body, key);
    if (mode === 'lost') {
      assert.equal((await result).replayed, true);
      assert.equal(db.data.applications.length, 1);
    } else {
      await assert.rejects(result, code('WRITE_UNCONFIRMED'));
      assert.equal(db.data.applications.length, 0);
    }
    assert.equal(db.writes.length, 1);
  });

test('account status read selects exact origin/type, returns accountLoginId, and never returns account passwords', async () => {
  const db = new Database();
  db.data.applications = [
    record('own'),
    record('other', { fromBranchId: 'main' }),
    record('cert', { type: 'Certificate' }),
  ];
  db.data.applications[0].items[0].accountPass = 'private-pass';
  db.data.applications[0].items[0].accountUser = 'CA-student-fh';
  const response = await createAgentAccounts(db, principal).accounts({
    fromDate: '2026-12-02',
    toDate: '2026-12-02',
  });
  assert.deepEqual(
    response.data.map((row: Row) => row.id),
    ['own'],
  );
  assert.equal(response.data[0].items[0].accountLoginId, 'CA-student-fh');
  assert.doesNotMatch(JSON.stringify(response), /private-pass|accountPass|accountUser/);
  await assert.rejects(
    createAgentAccounts(db, principal).accounts({ requestId: 'other', branchId: 'main' }),
    code('APPLICATION_FORBIDDEN'),
  );
  assert.equal(db.writes.length, 0);
});

test('catalogue returns only Account entries and paginates even when server cap is one', async () => {
  const db = new Database();
  db.cap = 1;
  const api = createAgentAccounts(db, principal);
  const a = await api.catalog({ limit: 100 }),
    b = await api.catalog({ limit: 100, offset: a.nextOffset! });
  assert.deepEqual(
    a.data.map((row: Row) => row.id),
    ['account-1'],
  );
  assert.deepEqual(
    b.data.map((row: Row) => row.id),
    ['account-2'],
  );
  assert.equal(a.nextOffset, 1);
  assert.equal((await api.catalog({ offset: 2 })).nextOffset, null);
});

test('parts remain pending with no stock write, replay survives later fulfilment and unknown/wrong-category IDs fail', async () => {
  const db = new Database(),
    partBody = { items: [{ itemId: 'part-1', quantity: 2 }] };
  const first = await submitPartRequest(db, principal, partBody, key);
  assert.deepEqual(db.data.applications[0].items, [{ itemId: 'part-1', requestedQty: 2, confirmedQty: 0 }]);
  assert.equal(db.data.applications[0].type, 'Part');
  db.data.applications[0].status = 'Shipped';
  db.data.applications[0].items[0].confirmedQty = 2;
  db.data.inventory_items = [];
  const replay = await submitPartRequest(db, principal, partBody, key);
  assert.equal(replay.id, first.id);
  assert.equal(replay.replayed, true);
  assert.equal(replay.status, 'Shipped');
  await assert.rejects(
    submitPartRequest(db, principal, { items: [{ itemId: 'part-1', quantity: 3 }] }, key),
    code('IDEMPOTENCY_CONFLICT'),
  );
  assert.equal(db.writes.length, 1);
  assert.deepEqual([...new Set(db.writes.map((q) => q.table))], ['applications']);
  for (const itemId of ['account-1', 'unknown'])
    await assert.rejects(
      submitPartRequest(new Database(), principal, { items: [{ itemId, quantity: 1 }] }, key),
      code('UNKNOWN_ITEM'),
    );
});

test('parts validate duplicate/invalid quantities, role/branch scope, and catalogue server cap', async () => {
  const db = new Database();
  db.cap = 1;
  await submitPartRequest(
    db,
    principal,
    {
      items: [
        { itemId: 'part-1', quantity: 2 },
        { itemId: 'part-2', quantity: 3 },
      ],
    },
    key,
  );
  assert.equal(db.data.applications[0].items.length, 2);
  for (const [items, expected] of [
    [[{ itemId: 'part-1', quantity: 0 }], 'INVALID_QUANTITY'],
    [
      [
        { itemId: 'part-1', quantity: 1 },
        { itemId: 'part-1', quantity: 2 },
      ],
      'DUPLICATE_ITEM',
    ],
  ] as const) {
    await assert.rejects(submitPartRequest(new Database(), principal, { items }, key), code(expected));
  }
  const denied = new Database();
  denied.data.users[0].role = 'tutor';
  await assert.rejects(
    submitPartRequest(denied, principal, { items: [{ itemId: 'part-1', quantity: 1 }] }, key),
    code('APPLICATION_FORBIDDEN'),
  );
  const scoped = { ...principal, scopeGrants: { 'parts:write': { branchIds: ['main'], userIds: ['admin-1'] } } };
  await assert.rejects(
    submitPartRequest(new Database(), scoped, { items: [{ itemId: 'part-1', quantity: 1 }] }, key),
    code('APPLICATION_FORBIDDEN'),
  );
});

test('parts unknown result must not claim success or retry, while lost committed response confirms readback', async () => {
  for (const commit of [false, true]) {
    const db = new Database();
    db.hook = (q, normal) => {
      if (q.operation !== 'insert') return normal();
      if (commit) normal();
      return { data: null, error: true };
    };
    const result = submitPartRequest(db, principal, { items: [{ itemId: 'part-1', quantity: 1 }] }, key);
    if (commit) assert.equal((await result).replayed, true);
    else await assert.rejects(result, code('WRITE_UNCONFIRMED'));
    assert.equal(db.writes.length, 1);
  }
});

test('account OpenAPI methods declare accurate scopes and do not accept credential fields', () => {
  assert.equal(accountPaths['/account-catalog'].get['x-required-scope'], 'accounts:read');
  assert.equal(accountPaths['/account-requests'].get['x-required-scope'], 'accounts:read');
  const spec = accountPaths['/account-requests'].post;
  assert.equal(spec['x-required-scope'], 'accounts:write');
  const schema = spec.requestBody.content['application/json'].schema as Row;
  assert.equal(schema.additionalProperties, false);
  assert.deepEqual(Object.keys(schema.properties), ['branchId', 'items']);
  assert.equal(schema.properties.items.items.additionalProperties, false);
  assert.equal(Object.hasOwn(schema.properties.items.items.properties, 'accountPass'), false);
});

test('malformed nested account fields cannot leak credential objects in otherwise safe status output', async () => {
  const db = new Database();
  const row = record('bad');
  row.items[0].studentName = { accountPass: 'private-nested' } as any;
  db.data.applications = [row];
  await assert.rejects(
    createAgentAccounts(db, principal).accounts({ requestId: 'bad' }),
    code('DATABASE_UNAVAILABLE'),
  );
});
