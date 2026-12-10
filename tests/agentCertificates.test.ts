import test from 'node:test';
import assert from 'node:assert/strict';
import { createClient } from '@supabase/supabase-js';
import { createAgentCertificates } from '../lib/agentCertificates';
import { certificatePaths } from '../lib/agentCertificatesSpec';
import { AgentApiError, type AgentPrincipal } from '../lib/agentTypes';

type Row = Record<string, any>;
const principal = (patch: Partial<AgentPrincipal> = {}): AgentPrincipal => ({
  id: 'key-a',
  ownerId: 'admin-a',
  scopes: ['certificates:read', 'certificates:write'],
  branchIds: ['home'],
  userIds: ['admin-a'],
  scopeGrants: {
    'certificates:read': { branchIds: ['home'], userIds: ['admin-a'] },
    'certificates:write': { branchIds: ['home'], userIds: ['admin-a'] },
  },
  ...patch,
});
const entry = (patch: Row = {}) => ({
  itemId: 'cert-a',
  studentName: '學生甲',
  completionDate: '2026-12-01',
  expectedDate: '2026-12-10',
  ...patch,
});
const requestKey = 'certificate-fixture-key-0001';
const error = (code: string) => (err: unknown) => err instanceof AgentApiError && err.code === code;
function fixture() {
  const data: Record<string, Row[]> = {
    users: [
      {
        id: 'admin-a',
        username: 'fixture',
        full_name: '測試管理員',
        role: 'admin',
        branchId: 'home',
        password: 'private',
      },
    ],
    branches: [
      { id: 'home', type: 'branch' },
      { id: 'main', type: 'main' },
      { id: 'other', type: 'branch' },
      { id: 'wh', type: 'warehouse' },
    ],
    inventory_items: [
      {
        id: 'cert-a',
        name: '證書 A',
        category: 'Certificate',
        series: 'A',
        sku: 'CERT-A',
        linked_tquk_course: 'optional link',
      },
      { id: 'cert-b', name: '證書 B', category: 'Certificate' },
      { id: 'account-a', name: '帳戶 A', category: 'Account' },
    ],
    applications: [],
  };
  const calls: { url: URL; method: string; body?: Row }[] = [];
  let cap = 1000;
  let failCatalogOffset: number | undefined;
  let onPost: ((apply: () => Response) => Response | Promise<Response>) | undefined;
  const db = createClient('https://certificates.invalid', 'fixture-key', {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: {
      fetch: async (input, init) => {
        const url = new URL(String(input)),
          table = url.pathname.split('/').at(-1)!,
          method = init?.method ?? 'GET';
        const columns = (url.searchParams.get('select') ?? '').split(','),
          body = init?.body ? JSON.parse(String(init.body)) : undefined;
        calls.push({ url, method, body });
        assert.ok(init?.signal instanceof AbortSignal);
        assert.ok(['GET', 'POST'].includes(method));
        assert.equal(columns.includes('*'), false);
        assert.equal(columns.includes('password'), false);
        assert.ok(['users', 'branches', 'inventory_items', 'applications'].includes(table));
        const offset = Number(url.searchParams.get('offset') ?? 0);
        if (table === 'inventory_items' && failCatalogOffset === offset)
          return Response.json({ message: 'private database failure' }, { status: 503 });
        const apply = () => {
          let found = [...(data[table] ?? [])];
          if (method === 'POST') {
            assert.equal(table, 'applications');
            assert.equal(body.status, 'Pending');
            assert.equal(body.type, 'Certificate');
            data[table].push(structuredClone(body));
            return Response.json([Object.fromEntries(columns.map((k) => [k, body[k] ?? null]))], { status: 201 });
          }
          for (const [field, expression] of url.searchParams) {
            if (['select', 'limit', 'offset', 'order'].includes(field)) continue;
            if (expression.startsWith('eq.'))
              found = found.filter((row) => String(row[field]) === expression.slice(3));
            else if (expression.startsWith('in.('))
              found = found.filter((row) =>
                expression
                  .slice(4, -1)
                  .split(',')
                  .map((s) => s.replace(/^"|"$/g, ''))
                  .includes(row[field]),
              );
            else if (expression.startsWith('gte.'))
              found = found.filter((row) => row[field] >= expression.slice(4));
            else if (expression.startsWith('lt.')) found = found.filter((row) => row[field] < expression.slice(3));
            else assert.fail(`Unexpected condition ${field}`);
          }
          const order = (url.searchParams.get('order') ?? '')
            .split(',')
            .filter(Boolean)
            .map((s) => s.split('.'));
          found.sort((a, b) => {
            for (const [field, dir] of order) {
              const cmp = a[field] < b[field] ? -1 : a[field] > b[field] ? 1 : 0;
              if (cmp) return dir === 'desc' ? -cmp : cmp;
            }
            return 0;
          });
          return Response.json(
            found
              .slice(offset, offset + Math.min(Number(url.searchParams.get('limit') ?? 1000), cap))
              .map((row) => Object.fromEntries(columns.map((k) => [k, row[k] ?? null]))),
          );
        };
        return method === 'POST' && onPost ? onPost(apply) : apply();
      },
    },
  });
  return {
    db,
    data,
    calls,
    api: (p = principal()) => createAgentCertificates(db, p),
    set cap(n: number) {
      cap = n;
    },
    set failCatalogOffset(n: number) {
      failCatalogOffset = n;
    },
    set onPost(fn: typeof onPost) {
      onPost = fn;
    },
    get writes() {
      return calls.filter((c) => c.method === 'POST');
    },
  };
}

test('creates the exact pending Portal certificate shape without downstream actions; physical and zero confirmed defaults remain', async () => {
  const f = fixture();
  const result = await f
    .api()
    .submit({ items: [entry(), entry({ studentName: '學生乙', isPhysical: true, quantity: 2 })] }, requestKey);
  assert.equal(result.confirmed, true);
  assert.equal(result.status, 'Pending');
  assert.equal(f.writes.length, 1);
  const stored = f.data.applications[0];
  assert.equal(stored.fromBranchId, 'home');
  assert.equal(stored.toBranchId, 'main');
  assert.equal(stored.type, 'Certificate');
  assert.match(stored.id, /^AGENT-CERT-/);
  assert.deepEqual(stored.items, [
    {
      itemId: 'cert-a',
      studentName: '學生甲',
      requestedQty: 1,
      confirmedQty: 0,
      metaDate: '2026-12-01',
      expectedDate: '2026-12-10',
      isPhysical: false,
    },
    {
      itemId: 'cert-a',
      studentName: '學生乙',
      requestedQty: 2,
      confirmedQty: 0,
      metaDate: '2026-12-01',
      expectedDate: '2026-12-10',
      isPhysical: true,
    },
  ]);
  assert.equal(
    f.calls.filter((c) => c.url.pathname.endsWith('/inventory_items')).length,
    1,
    'repeated item IDs for different students remain valid and share lookup',
  );
  assert.doesNotMatch(JSON.stringify(stored), /accountUser|accountPass|tquk|payment|approved/);
});

test('admin branch ownership and active role are DB bound despite forged wildcard scopes', async () => {
  const f = fixture();
  await assert.rejects(
    f.api().submit({ branchId: 'other', items: [entry()] }, requestKey),
    error('APPLICATION_FORBIDDEN'),
  );
  for (const role of ['tutor', 'trainee', 'terminal', 'resigned']) {
    const g = fixture();
    g.data.users[0].role = role;
    await assert.rejects(
      g
        .api(
          principal({
            branchIds: ['*'],
            userIds: ['*'],
            scopeGrants: { 'certificates:write': { branchIds: ['*'], userIds: ['*'] } },
          }),
        )
        .submit({ items: [entry()] }, requestKey),
      error('APPLICATION_FORBIDDEN'),
    );
    assert.equal(g.writes.length, 0);
  }
  const retired = fixture();
  retired.data.users[0].branchId = 'other';
  await assert.rejects(retired.api().submit({ items: [entry()] }, requestKey), error('APPLICATION_FORBIDDEN'));
  assert.equal(f.writes.length, 0);
});

test('master can explicitly choose an allowed school branch, never warehouse; personal owner and scope are required', async () => {
  const f = fixture();
  f.data.users[0].role = 'master';
  const p = principal({
    scopeGrants: {
      'certificates:read': { branchIds: ['*'], userIds: ['admin-a'] },
      'certificates:write': { branchIds: ['*'], userIds: ['admin-a'] },
    },
  });
  assert.equal((await f.api(p).submit({ branchId: 'other', items: [entry()] }, requestKey)).confirmed, true);
  assert.equal(f.data.applications[0].fromBranchId, 'other');
  await assert.rejects(
    f.api(p).submit({ branchId: 'wh', items: [entry()] }, `${requestKey}-wh`),
    error('APPLICATION_FORBIDDEN'),
  );
  await assert.rejects(
    f.api(principal({ ownerId: undefined })).submit({ items: [entry()] }, requestKey),
    error('APPLICATION_FORBIDDEN'),
  );
  await assert.rejects(
    f.api(principal({ scopes: ['certificates:read'] })).submit({ items: [entry()] }, requestKey),
    error('INSUFFICIENT_SCOPE'),
  );
});

test('strict date, quantity, boolean and allowed-field validation rejects spoofed approval and actor data before writes', async () => {
  const badEntries = [
    entry({ quantity: 0 }),
    entry({ quantity: null }),
    entry({ quantity: 1.5 }),
    entry({ quantity: 10001 }),
    entry({ studentName: ' ' }),
    entry({ completionDate: '2026-02-30' }),
    entry({ expectedDate: '02/12/2026' }),
    entry({ isPhysical: 'false' }),
    entry({ confirmedQty: 1 }),
    entry({ accountPass: 'secret' }),
  ];
  for (const item of badEntries) {
    const f = fixture();
    await assert.rejects(f.api().submit({ items: [item] }, requestKey));
    assert.equal(f.writes.length, 0);
  }
  for (const patch of [
    { userId: 'other' },
    { status: 'Completed' },
    { toBranchId: 'other' },
    { type: 'Account' },
  ]) {
    const f = fixture();
    await assert.rejects(f.api().submit({ items: [entry()], ...patch }, requestKey), error('UNKNOWN_FIELD'));
    assert.equal(f.calls.length, 0);
  }
});

test('complete paginated category validation catches missing or wrong final catalogue item before insert', async () => {
  const good = fixture();
  good.cap = 1;
  assert.equal(
    (await good.api().submit({ items: [entry(), entry({ itemId: 'cert-b' })] }, requestKey)).confirmed,
    true,
  );
  assert.equal(good.calls.filter((c) => c.url.pathname.endsWith('/inventory_items')).length, 2);
  for (const itemId of ['missing', 'account-a']) {
    const f = fixture();
    f.cap = 1;
    await assert.rejects(
      f.api().submit({ items: [entry(), entry({ itemId })] }, requestKey),
      error('UNKNOWN_ITEM'),
    );
    assert.equal(f.writes.length, 0);
  }
  const failed = fixture();
  failed.cap = 1;
  failed.failCatalogOffset = 1;
  await assert.rejects(
    failed.api().submit({ items: [entry(), entry({ itemId: 'cert-b' })] }, requestKey),
    error('DATABASE_UNAVAILABLE'),
  );
  assert.equal(failed.writes.length, 0);
});

test('lost insert response is read back once; same key retries later status without recreating or revalidating removed catalogue', async () => {
  const f = fixture();
  f.onPost = (apply) => {
    apply();
    throw new Error('lost response');
  };
  assert.equal((await f.api().submit({ items: [entry()] }, requestKey)).replayed, true);
  assert.equal(f.writes.length, 1);
  f.data.applications[0].status = 'Completed';
  f.data.applications[0].items[0].confirmedQty = 1;
  f.data.inventory_items = [];
  assert.equal((await f.api().submit({ items: [entry()] }, requestKey)).status, 'Completed');
  assert.equal(f.writes.length, 1);
  await assert.rejects(
    f.api().submit({ items: [entry({ studentName: 'Different' })] }, requestKey),
    error('IDEMPOTENCY_CONFLICT'),
  );
  assert.equal(f.writes.length, 1);
  const unknown = fixture();
  unknown.onPost = () => {
    throw new Error('private error');
  };
  await assert.rejects(unknown.api().submit({ items: [entry()] }, requestKey), error('WRITE_UNCONFIRMED'));
  assert.equal(unknown.writes.length, 1);
});

test('catalogue and status reads scope by branch/type, project accountLoginId if filled, and never expose passwords or nested data', async () => {
  const f = fixture();
  await f.api().submit({ items: [entry()] }, requestKey);
  const row = f.data.applications[0];
  Object.assign(row.items[0], {
    accountUser: 'CA-cert-student',
    accountPass: 'credential-pass',
    arbitrary: { secret: 'nested' },
  });
  f.data.applications.push({ ...structuredClone(row), id: 'other-branch', fromBranchId: 'other' });
  const result = await f.api().list({ requestId: row.id });
  assert.equal(result.data.length, 1);
  assert.equal(result.data[0].items[0].completionDate, '2026-12-01');
  assert.equal(result.data[0].items[0].accountLoginId, 'CA-cert-student');
  assert.doesNotMatch(JSON.stringify(result), /credential-pass|accountPass|accountUser|arbitrary|secret/);
  const catalog = await f.api().catalog();
  assert.deepEqual(
    catalog.data.map((x) => x.id),
    ['cert-a', 'cert-b'],
  );
  for (const c of f.calls.filter(
    (c) =>
      c.url.pathname.endsWith('/applications') && c.method === 'GET' && c.url.searchParams.has('fromBranchId'),
  )) {
    assert.equal(c.url.searchParams.get('fromBranchId'), 'eq.home');
    assert.equal(c.url.searchParams.get('type'), 'eq.Certificate');
  }
  await assert.rejects(f.api().list({ requestId: row.id, branchId: 'other' }), error('APPLICATION_FORBIDDEN'));
  await assert.rejects(f.api().catalog({ password: 'x' }), error('INVALID_QUERY'));
});

test('certificate projection fails closed on nested values in supposedly scalar fields', async () => {
  const f = fixture();
  await f.api().submit({ items: [entry()] }, requestKey);
  const row = f.data.applications[0];
  row.items[0].studentName = { password: 'not-a-name' };
  await assert.rejects(f.api().list({ requestId: row.id }), error('DATA_UNAVAILABLE'));
});

test('spec requires dedicated read/write scopes and an idempotency key; no issuance/payment action', () => {
  assert.equal(certificatePaths['/certificate-catalog'].get['x-required-scope'], 'certificates:read');
  assert.equal(certificatePaths['/certificate-applications'].get['x-required-scope'], 'certificates:read');
  const post = certificatePaths['/certificate-applications'].post;
  assert.equal(post['x-required-scope'], 'certificates:write');
  assert.equal(post.parameters[0].name, 'Idempotency-Key');
  assert.equal(post.requestBody.content['application/json'].schema.additionalProperties, false);
});
