import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { createAgentKeyStore } from '../lib/agentKeyStore';
import { createAgentUserAccess, type AgentUserSession } from '../lib/agentUserAccess';
import { AgentApiError } from '../lib/agentTypes';

type Row = Record<string, any>;
const clone = <T>(value: T): T => structuredClone(value);
const NOW = Date.parse('2026-12-01T00:00:00.000Z');
const body = { label: '  Local fixture agent  ', scopes: ['attendance:read', 'shifts:read'], expiresInDays: 30 };
const digest = (value: string) => createHash('sha256').update(value).digest('hex');
const code = (expected: string) => (error: unknown) => {
  assert.ok(error instanceof AgentApiError); assert.equal(error.code, expected);
  assert.doesNotMatch(error.message, /private database|credential detail|fixture-owner-password|token_sha256/); return true;
};

class Query {
  op: 'read' | 'insert' | 'update' = 'read'; columns = ''; filters: [string, string, any][] = [];
  payload: Row = {}; offset = 0; count = Infinity; orders: [string, boolean][] = []; signal?: AbortSignal;
  constructor(readonly db: Database, readonly table: string) {}
  select(columns: string) { this.columns = columns; return this; }
  eq(column: string, value: any) { this.filters.push(['eq', column, value]); return this; }
  is(column: string, value: any) { this.filters.push(['is', column, value]); return this; }
  order(column: string, options: { ascending?: boolean } = {}) { this.orders.push([column, options.ascending !== false]); return this; }
  limit(count: number) { this.count = count; return this; }
  range(from: number, to: number) { this.offset = from; this.count = to - from + 1; return this; }
  insert(payload: Row) { this.op = 'insert'; this.payload = clone(payload); return this; }
  update(payload: Row) { this.op = 'update'; this.payload = clone(payload); return this; }
  abortSignal(signal: AbortSignal) { this.signal = signal; return this; }
  then(resolve: any, reject: any) { return this.db.execute(this).then(resolve, reject); }
}
class Database {
  calls: Query[] = []; maxRows = Infinity;
  data: Record<string, Row[]> = {
    users: [
      { id: 'owner-a', username: 'owner.a', full_name: 'Owner A', role: 'admin', branchId: 'branch-a', password: 'fixture-owner-password-a' },
      { id: 'owner-b', username: 'owner.b', full_name: 'Owner B', role: 'tutor', branchId: 'branch-b', password: 'fixture-owner-password-b' },
    ],
    branches: [{ id: 'branch-a', name: 'Branch A', type: 'branch' }, { id: 'branch-b', name: 'Branch B', type: 'branch' }],
    agent_access_keys: [],
  };
  hook?: (query: Query, normal: () => any) => any;
  from(table: string) { assert.ok(Object.hasOwn(this.data, table), 'explicit fixture tables only'); return new Query(this, table); }
  async execute(query: Query) {
    assert.ok(query.signal instanceof AbortSignal, 'every database operation has a deadline');
    this.calls.push(query);
    const normal = () => {
      const data = this.data[query.table];
      const matches = (row: Row) => query.filters.every(([, column, value]) => (row[column] ?? null) === value);
      let found: Row[];
      if (query.op === 'insert') {
        assert.equal(query.table, 'agent_access_keys', 'no writes to users/branches');
        if (data.some(row => row.id === query.payload.id || row.token_sha256 === query.payload.token_sha256)) return { data: null, error: { code: '23505' } };
        const row = clone(query.payload); data.push(row); found = [row];
      } else if (query.op === 'update') {
        assert.equal(query.table, 'agent_access_keys');
        assert.deepEqual(Object.keys(query.payload), ['revoked_at'], 'only revocation is mutable');
        found = data.filter(matches); found.forEach(row => Object.assign(row, clone(query.payload)));
      } else {
        found = data.filter(matches);
        found.sort((a, b) => { for (const [column, asc] of query.orders) { const c = a[column] < b[column] ? -1 : a[column] > b[column] ? 1 : 0; if (c) return c * (asc ? 1 : -1); } return 0; });
        found = found.slice(query.offset, query.offset + Math.min(query.count, query.table === 'agent_access_keys' ? this.maxRows : Infinity));
      }
      return { data: found.map(row => Object.fromEntries(query.columns.split(',').map(column => [column, clone(row[column] ?? null)]))), error: null };
    };
    return this.hook ? this.hook(query, normal) : normal();
  }
  get writes() { return this.calls.filter(query => query.op !== 'read'); }
}
async function fixture() {
  const db = new Database(); let now = NOW;
  const access = createAgentUserAccess({ database: db, signingSecret: Buffer.alloc(32, 17).toString('base64url'), clock: () => now });
  const a = await access.login({ userId: 'owner-a', password: 'fixture-owner-password-a' });
  const b = await access.login({ userId: 'owner-b', password: 'fixture-owner-password-b' });
  db.calls = [];
  return { db, access, a, b, store: createAgentKeyStore({ database: db, userAccess: access, clock: () => now }), setNow(value: number) { now = value; } };
}
function seed(db: Database, session: AgentUserSession, count: number, extra: Row = {}) {
  for (let index = 0; index < count; index++) db.data.agent_access_keys.push({ id: randomUUID(), owner_id: session.user.id,
    label: `Fixture ${index}`, scopes: ['attendance:read'], created_at: new Date(NOW - index * 1000).toISOString(),
    expires_at: new Date(NOW + 86400000).toISOString(), revoked_at: null, token_sha256: digest(`fixture-${session.user.id}-${index}`),
    password_fingerprint: session.passwordFingerprint, grant_snapshot: { branchIds: session.policy.branchIds, userIds: session.policy.userIds, scopeGrants: session.policy.scopeGrants }, ...extra });
}

test('key creation returns the secret once; list and storage never expose/store the bearer secret', async () => {
  const f = await fixture(), created = await f.store.create(f.a, body);
  assert.match(created.token, /^icc_agent_[A-Za-z0-9_-]{43}$/); assert.equal(created.key.label, 'Local fixture agent');
  const row = f.db.data.agent_access_keys[0];
  assert.equal(row.owner_id, 'owner-a'); assert.equal(row.token_sha256, digest(created.token));
  assert.equal(JSON.stringify(row).includes(created.token), false);
  assert.equal(Date.parse(row.expires_at) - Date.parse(row.created_at), 30 * 86400000);
  const listed = await f.store.list(f.a);
  assert.equal(listed.keys.length, 1); assert.deepEqual(listed.keys[0], created.key);
  assert.doesNotMatch(JSON.stringify(listed), /token_sha256|password_fingerprint|grant_snapshot|icc_agent_/);
  assert.equal((await f.store.authenticate(`Bearer ${created.token}`)).ownerId, 'owner-a');
});

test('list and revoke are owner-isolated and another owner cannot revoke or discover a key', async () => {
  const f = await fixture(), created = await f.store.create(f.a, body);
  assert.deepEqual(await f.store.list(f.b), { keys: [] });
  await assert.rejects(f.store.revoke(f.b, created.key.id), code('KEY_NOT_FOUND'));
  assert.equal(f.db.data.agent_access_keys[0].revoked_at, null);
  assert.equal((await f.store.authenticate(`Bearer ${created.token}`)).ownerId, 'owner-a');
  for (const call of f.db.calls.filter(call => call.op === 'update')) assert.ok(call.filters.some(([, column, value]) => column === 'owner_id' && value === 'owner-b'));
  assert.deepEqual(await f.store.revoke(f.a, created.key.id), { revoked: true });
  assert.deepEqual(await f.store.revoke(f.a, created.key.id), { revoked: true }, 'confirmed revoke is idempotent');
  await assert.rejects(f.store.authenticate(`Bearer ${created.token}`), code('AGENT_UNAUTHORIZED'));
});

test('expired and malformed bearer credentials fail closed; malformed tokens do not reach the database', async () => {
  const f = await fixture(), created = await f.store.create(f.a, body);
  f.db.calls = [];
  for (const header of [null, created.token, `Bearer ${created.token},another`, `Bearer ${created.token}=`, `Bearer ${created.token}\n`, `Bearer ${'x'.repeat(100)}`, `Basic ${created.token}`]) {
    await assert.rejects(f.store.authenticate(header), code('AGENT_UNAUTHORIZED'));
  }
  assert.equal(f.db.calls.length, 0);
  f.setNow(Date.parse(created.key.expiresAt));
  await assert.rejects(f.store.authenticate(`Bearer ${created.token}`), code('AGENT_UNAUTHORIZED'));
  f.setNow(Date.parse(created.key.expiresAt) - 1);
  assert.equal((await f.store.authenticate(`Bearer ${created.token}`)).ownerId, 'owner-a');
});

test('real user-access resolution invalidates password changes and narrows a key after demotion', async () => {
  const f = await fixture();
  const created = await f.store.create(f.a, { ...body, scopes: ['attendance:read', 'inventory:read', 'shifts:read', 'requests:write'] });
  f.db.data.users[0].role = 'tutor';
  const limited = await f.store.authenticate(`Bearer ${created.token}`);
  assert.equal(limited.scopes.includes('requests:write'), false);
  assert.deepEqual(limited.scopeGrants?.['shifts:read']?.userIds, ['owner-a']);
  assert.deepEqual(limited.scopeGrants?.['inventory:read']?.branchIds, ['branch-a']);
  f.db.data.users[0].password = 'new fixture password';
  await assert.rejects(f.store.authenticate(`Bearer ${created.token}`), code('OWNER_AUTH_REQUIRED'));
});

test('promotion cannot expand issued self-only grants and unrecognized stored scopes are denied', async () => {
  const f = await fixture(), created = await f.store.create(f.b, body);
  f.db.data.users[1].role = 'master';
  const promoted = await f.store.authenticate(`Bearer ${created.token}`);
  assert.deepEqual(promoted.scopeGrants?.['shifts:read']?.userIds, ['owner-b']);
  assert.deepEqual(promoted.scopes, body.scopes);
  f.db.data.agent_access_keys[0].scopes.push('root:all');
  await assert.rejects(f.store.authenticate(`Bearer ${created.token}`), code('OWNER_ACCESS_DISABLED'));
});

test('self-service create rejects forged owner, role, raw token, scope grants and unsupported scopes', async () => {
  const f = await fixture();
  for (const input of [
    { ...body, ownerId: 'owner-b' }, { ...body, owner_id: 'owner-b' }, { ...body, role: 'master' },
    { ...body, token: 'caller-selected-secret' }, { ...body, scopeGrants: { 'shifts:read': { userIds: ['*'], branchIds: ['*'] } } },
    { ...body, scopes: ['root:all'] }, { ...body, scopes: ['requests:write'] }, { ...body, scopes: ['shifts:read', 'shifts:read'] },
    { ...body, expiresInDays: 365 }, { ...body, label: 'x\nprivate' },
  ]) await assert.rejects(f.store.create(f.b, input), code('INVALID_KEY_REQUEST'));
  assert.equal(f.db.calls.length, 0); assert.equal(f.db.writes.length, 0);
});

for (const mode of ['error', 'empty', 'throw'] as const) test(`lost INSERT ${mode} reconciles its original ID without a second INSERT`, async () => {
  const f = await fixture();
  f.db.hook = (query, normal) => {
    const result = normal();
    if (query.op !== 'insert') return result;
    if (mode === 'throw') throw new Error('private database credential detail');
    return { data: mode === 'empty' ? [] : null, error: mode === 'error' ? { message: 'private database' } : null };
  };
  const created = await f.store.create(f.a, body);
  assert.equal(f.db.writes.length, 1); assert.equal(f.db.data.agent_access_keys.length, 1);
  assert.equal(f.db.data.agent_access_keys[0].token_sha256, digest(created.token));
  const recovery = f.db.calls.find(query => query.op === 'read' && query.table === 'agent_access_keys' && query.filters.some(([, column]) => column === 'id'))!;
  assert.ok(recovery.filters.some(([, column, value]) => column === 'id' && value === created.key.id));
  assert.ok(recovery.filters.some(([, column, value]) => column === 'owner_id' && value === 'owner-a'));
});

test('absent or unreadable INSERT outcome never yields a token or attempts another insert', async () => {
  for (const unreadable of [false, true]) {
    const f = await fixture(); let attempted = false;
    f.db.hook = (query, normal) => {
      if (query.op === 'insert') { attempted = true; return { data: null, error: true }; }
      if (attempted && unreadable) throw new Error('private database credential detail');
      return normal();
    };
    await assert.rejects(f.store.create(f.a, body), code(unreadable ? 'AGENT_STORE_UNAVAILABLE' : 'KEY_CREATION_UNCONFIRMED'));
    assert.equal(f.db.writes.length, 1); assert.equal(f.db.data.agent_access_keys.length, 0);
  }
});

test('creation must confirm the exact grant snapshot, not merely the token hash and scope names', async () => {
  const f = await fixture();
  f.db.hook = (query, normal) => {
    if (query.op === 'insert') query.payload.grant_snapshot.scopeGrants['shifts:read'].userIds = ['unexpected-user'];
    return normal();
  };
  await assert.rejects(f.store.create(f.a, body), code('KEY_CREATION_UNCONFIRMED'));
  assert.equal(f.db.writes.length, 1);
});

test('revocation lost response needs matching read-back; a failed update never reports success', async () => {
  for (const committed of [false, true]) {
    const f = await fixture(), created = await f.store.create(f.a, body); f.db.calls = [];
    f.db.hook = (query, normal) => {
      if (query.op === 'update') { if (committed) normal(); return { data: null, error: true }; }
      return normal();
    };
    if (committed) assert.deepEqual(await f.store.revoke(f.a, created.key.id), { revoked: true });
    else await assert.rejects(f.store.revoke(f.a, created.key.id), code('KEY_REVOCATION_UNCONFIRMED'));
    assert.equal(f.db.writes.length, 1);
  }
});

test('list follows capped pages to a confirmed end and returns neither private metadata nor other owners', async () => {
  const f = await fixture(); f.db.maxRows = 2;
  seed(f.db, f.a, 7); seed(f.db, f.b, 3);
  const listed = await f.store.list(f.a);
  assert.equal(listed.keys.length, 7);
  assert.deepEqual(f.db.calls.map(query => query.offset), [0, 2, 4, 6, 7]);
  assert.doesNotMatch(JSON.stringify(listed), /token_sha256|password_fingerprint|grant_snapshot|owner_id/);
  assert.ok(f.db.calls.every(query => query.filters.some(([, column, value]) => column === 'owner_id' && value === 'owner-a')));
});

test('active-key limit counts later capped pages and blocks creation before INSERT', async () => {
  const f = await fixture(); f.db.maxRows = 2;
  seed(f.db, f.a, 20);
  await assert.rejects(f.store.create(f.a, body), code('AGENT_KEY_LIMIT'));
  assert.equal(f.db.writes.length, 0);
});

test('revoked/expired keys do not consume active quota, but full-list overflow is explicit', async () => {
  const f = await fixture();
  seed(f.db, f.a, 20, { revoked_at: new Date(NOW - 1000).toISOString() });
  seed(f.db, f.a, 20, { expires_at: new Date(NOW).toISOString() });
  assert.ok((await f.store.create(f.a, body)).token);
  const overflow = await fixture(); seed(overflow.db, overflow.a, 1001, { revoked_at: new Date(NOW).toISOString() });
  await assert.rejects(overflow.store.list(overflow.a), code('AGENT_KEY_HISTORY_LIMIT'));
});

test('a later list failure or a wrong-owner database response never becomes a partial successful list', async () => {
  const f = await fixture(); f.db.maxRows = 2; seed(f.db, f.a, 4);
  f.db.hook = (query, normal) => query.offset > 0 ? { data: null, error: { message: 'private database credential detail' } } : normal();
  await assert.rejects(f.store.list(f.a), code('AGENT_STORE_UNAVAILABLE'));
  const crossed = await fixture(); seed(crossed.db, crossed.b, 1);
  crossed.db.hook = () => ({ data: crossed.db.data.agent_access_keys, error: null });
  await assert.rejects(crossed.store.list(crossed.a), code('AGENT_STORE_UNAVAILABLE'));
});

test('authentication database errors fail closed and do not return upstream SQL details', async () => {
  const f = await fixture(), created = await f.store.create(f.a, body);
  f.db.hook = () => { throw new Error('private database credential detail'); };
  await assert.rejects(f.store.authenticate(`Bearer ${created.token}`), code('AGENT_STORE_UNAVAILABLE'));
});

test('only a Master can grant review rights with matching read access; demotion removes them', async () => {
  const f = await fixture();
  const request = { ...body, scopes: ['directory:read','expenses-review:read','expenses-review:write','courses-manage:read','courses-manage:write'] };
  await assert.rejects(f.store.create(f.a,request),code('INVALID_KEY_REQUEST'));
  f.db.data.users[0].role = 'master';
  const session = await f.access.login({ userId:'owner-a', password:'fixture-owner-password-a' });
  await assert.rejects(f.store.create(session,{...request,scopes:['expenses-review:write']}),code('INVALID_KEY_REQUEST'));
  await assert.rejects(f.store.create(session,{...request,scopes:['courses-manage:write']}),code('INVALID_KEY_REQUEST'));
  const created = await f.store.create(session,request);
  const header = 'Bearer ' + created.token;
  assert.equal((await f.store.authenticate(header)).ownerRole, 'master');
  f.db.data.users[0].role = 'admin';
  assert.deepEqual((await f.store.authenticate(header)).scopes,['directory:read']);
});
