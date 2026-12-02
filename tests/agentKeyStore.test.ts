import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { createAgentKeyStore } from '../lib/agentKeyStore';
import { createAgentUserAccess, type AgentUserSession } from '../lib/agentUserAccess';
import { AgentApiError } from '../lib/agentTypes';
import { createClient } from '@supabase/supabase-js';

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
      const matches = (row: Row) => query.filters.every(([, column, value]) => {
        if (column === 'grant_snapshot->>scope_revision') return (row.grant_snapshot?.scope_revision ?? null) === value;
        if (column === 'scopes' && typeof value === 'string' && value.startsWith('{')) return JSON.stringify(row.scopes) === JSON.stringify(JSON.parse(`[${value.slice(1,-1)}]`));
        return (row[column] ?? null) === value;
      });
      let found: Row[];
      if (query.op === 'insert') {
        assert.equal(query.table, 'agent_access_keys', 'no writes to users/branches');
        if (data.some(row => row.id === query.payload.id || row.token_sha256 === query.payload.token_sha256)) return { data: null, error: { code: '23505' } };
        const row = clone(query.payload); data.push(row); found = [row];
      } else if (query.op === 'update') {
        assert.equal(query.table, 'agent_access_keys');
        assert.ok(JSON.stringify(Object.keys(query.payload).sort()) === JSON.stringify(['revoked_at'])
          || JSON.stringify(Object.keys(query.payload).sort()) === JSON.stringify(['grant_snapshot','scopes']), 'only revocation or scope-grant update is mutable');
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

test('scope updates preserve the token, expiry, identity and password binding; expose only confirmed public metadata', async () => {
  const f=await fixture(),created=await f.store.create(f.a,body),original=clone(f.db.data.agent_access_keys[0]);
  const scopes=['attendance:read','inventory:read']; f.db.calls=[];
  const result=await f.store.updateScopes(f.a,created.key.id,{scopes,expectedVersion:created.key.version});
  assert.equal(result.confirmed,true);assert.deepEqual(result.key.scopes,scopes);assert.match(result.key.version,/^[a-f0-9]{64}$/);assert.notEqual(result.key.version,created.key.version);
  assert.doesNotMatch(JSON.stringify(result),/icc_agent_|token_sha256|password_fingerprint|scopeGrants|grant_snapshot/);
  const stored=f.db.data.agent_access_keys[0];
  for(const field of ['id','owner_id','label','token_sha256','password_fingerprint','created_at','expires_at','revoked_at'])assert.deepEqual(stored[field],original[field]);
  assert.match(stored.grant_snapshot.scope_revision,/^[0-9a-f-]{36}$/);
  assert.deepEqual((await f.store.authenticate(`Bearer ${created.token}`)).scopes,scopes);
  const write=f.db.writes[0];assert.deepEqual(Object.keys(write.payload).sort(),['grant_snapshot','scopes']);
  assert.ok(write.filters.some(([kind,column,value])=>kind==='is'&&column==='grant_snapshot->>scope_revision'&&value===null));
  assert.equal(write.filters.some(([,column])=>['token_sha256','password_fingerprint','grant_snapshot'].includes(column)),false,'private values never enter CAS URL');
  const listed=(await f.store.list(f.a)).keys[0];assert.equal(listed.version,result.key.version);
});

test('public version is stable across timestamp representation and JSON object order, and a no-op does not write',async()=>{
 const f=await fixture(),created=await f.store.create(f.a,body),row=f.db.data.agent_access_keys[0];
 row.created_at=row.created_at.replace('.000Z','+00:00');row.expires_at=row.expires_at.replace('.000Z','+00:00');
 row.grant_snapshot=Object.fromEntries(Object.entries(row.grant_snapshot).reverse());
 const listed=(await f.store.list(f.a)).keys[0];assert.equal(listed.version,created.key.version);
 f.db.calls=[];const result=await f.store.updateScopes(f.a,created.key.id,{scopes:body.scopes,expectedVersion:created.key.version});
 assert.equal(result.confirmed,true);assert.equal(f.db.writes.length,0);assert.equal(result.key.version,created.key.version);
});

test('a no-op rechecks the key after account verification and does not confirm a concurrently revoked key',async()=>{
 const f=await fixture(),created=await f.store.create(f.a,body);f.db.calls=[];
 f.db.hook=(query,normal)=>{const result=normal();if(query.table==='users')f.db.data.agent_access_keys[0].revoked_at=new Date(NOW).toISOString();return result;};
 await assert.rejects(f.store.updateScopes(f.a,created.key.id,{scopes:body.scopes,expectedVersion:created.key.version}),code('KEY_INACTIVE'));
 assert.equal(f.db.writes.length,0);
});

test('explicitly adding a Master scope does not expand an already issued self-only scope after promotion',async()=>{
 const f=await fixture(),created=await f.store.create(f.b,body);
 f.db.data.users[1].role='master';const current=await f.access.login({userId:'owner-b',password:'fixture-owner-password-b'});
 const scopes=[...body.scopes,'courses-manage:read','courses-manage:write'];
 const updated=await f.store.updateScopes(current,created.key.id,{scopes,expectedVersion:created.key.version});assert.equal(updated.confirmed,true);
 const resolved=await f.store.authenticate(`Bearer ${created.token}`);
 assert.deepEqual(resolved.scopeGrants?.['shifts:read'],{branchIds:['branch-b'],userIds:['owner-b']});
 assert.deepEqual(resolved.scopeGrants?.['courses-manage:write'],{branchIds:['*'],userIds:['*']});
 assert.deepEqual(resolved.branchIds,['branch-b']);
});

test('branch move cannot rebind an existing key, and retained rights narrow after demotion',async()=>{
 const f=await fixture(),created=await f.store.create(f.a,body);
 f.db.data.users[0].branchId='branch-b';let current=await f.access.login({userId:'owner-a',password:'fixture-owner-password-a'});f.db.calls=[];
 await assert.rejects(f.store.updateScopes(current,created.key.id,{scopes:body.scopes,expectedVersion:created.key.version}),code('OWNER_ACCESS_DISABLED'));assert.equal(f.db.writes.length,0);
 f.db.data.users[0].branchId='branch-a';f.db.data.users[0].role='tutor';current=await f.access.login({userId:'owner-a',password:'fixture-owner-password-a'});
 const result=await f.store.updateScopes(current,created.key.id,{scopes:body.scopes,expectedVersion:created.key.version});assert.equal(result.confirmed,true);
 assert.deepEqual(f.db.data.agent_access_keys[0].grant_snapshot.scopeGrants['shifts:read'].userIds,['owner-a']);
});

test('scope update rejects forged owner/grants, unavailable scope, duplicate scope and missing Master read dependency before any key read',async()=>{
 const f=await fixture(),created=await f.store.create(f.a,body);f.db.calls=[];
 const good={scopes:['shifts:read'],expectedVersion:created.key.version};
 for(const value of [{...good,ownerId:'owner-b'},{...good,grant_snapshot:{}},{...good,token:'forged'},
   {...good,scopes:[]},{...good,scopes:['shifts:read','shifts:read']},{...good,scopes:['courses-manage:write']},
   {...good,expectedVersion:'bad'},null])await assert.rejects(f.store.updateScopes(f.a,created.key.id,value),code('INVALID_SCOPE_UPDATE'));
 assert.equal(f.db.calls.length,0);
 f.db.data.users[0].role='master';const current=await f.access.login({userId:'owner-a',password:'fixture-owner-password-a'});
 await assert.rejects(f.store.updateScopes(current,created.key.id,{...good,scopes:['courses-manage:write']}),code('INVALID_SCOPE_UPDATE'));
});

test('another owner, expired/revoked key or previous-password key cannot be updated',async()=>{
 const f=await fixture(),created=await f.store.create(f.a,body),input={scopes:['shifts:read'],expectedVersion:created.key.version};f.db.calls=[];
 await assert.rejects(f.store.updateScopes(f.b,created.key.id,input),code('KEY_NOT_FOUND'));assert.equal(f.db.writes.length,0);
 const row=f.db.data.agent_access_keys[0];
 row.revoked_at=new Date(NOW).toISOString();await assert.rejects(f.store.updateScopes(f.a,created.key.id,input),code('KEY_INACTIVE'));row.revoked_at=null;
 f.setNow(Date.parse(row.expires_at));await assert.rejects(f.store.updateScopes(f.a,created.key.id,input),code('KEY_INACTIVE'));f.setNow(NOW);
 row.password_fingerprint='earlier password';await assert.rejects(f.store.updateScopes(f.a,created.key.id,input),code('KEY_AUTH_CHANGED'));assert.equal(f.db.writes.length,0);
});

for(const committed of [false,true])test(`uncertain scope UPDATE ${committed?'committed':'not committed'} is read back exactly once and never reissued`,async()=>{
 const f=await fixture(),created=await f.store.create(f.a,body);f.db.calls=[];
 f.db.hook=(query,normal)=>{if(query.op==='update'){if(committed)normal();return{data:null,error:true};}return normal();};
 const promise=f.store.updateScopes(f.a,created.key.id,{scopes:['shifts:read'],expectedVersion:created.key.version});
 if(committed)assert.equal((await promise).confirmed,true);else await assert.rejects(promise,code('KEY_SCOPE_UPDATE_UNCONFIRMED'));
 assert.equal(f.db.writes.length,1);
});

test('unreadable scope outcome and mismatching stored grants never become successful updates',async()=>{
 for(const mode of ['read-error','wrong-grant'] as const){
  const f=await fixture(),created=await f.store.create(f.a,body);let attempted=false;f.db.calls=[];
  f.db.hook=(query,normal)=>{
   if(query.op==='update'){attempted=true;if(mode==='wrong-grant'){normal();f.db.data.agent_access_keys[0].grant_snapshot.scopeGrants['shifts:read'].userIds=['unexpected'];}return{data:null,error:true};}
   if(attempted&&mode==='read-error')return{data:null,error:true};return normal();
  };
  await assert.rejects(f.store.updateScopes(f.a,created.key.id,{scopes:['shifts:read'],expectedVersion:created.key.version}),code(mode==='read-error'?'AGENT_STORE_UNAVAILABLE':'KEY_SCOPE_CONFLICT'));
  assert.equal(f.db.writes.length,1);
 }
});

test('revision prevents concurrent overwrite and ABA; revoked state is never revived',async()=>{
 const f=await fixture(),created=await f.store.create(f.a,body);
 const first=await f.store.updateScopes(f.a,created.key.id,{scopes:['shifts:read'],expectedVersion:created.key.version});
 const second=await f.store.updateScopes(f.a,created.key.id,{scopes:body.scopes,expectedVersion:first.key.version});
 assert.notEqual(second.key.version,created.key.version);f.db.calls=[];
 await assert.rejects(f.store.updateScopes(f.a,created.key.id,{scopes:['shifts:read'],expectedVersion:created.key.version}),code('KEY_SCOPE_CONFLICT'));assert.equal(f.db.writes.length,0);
 f.db.hook=(query,normal)=>{if(query.op==='update'){f.db.data.agent_access_keys[0].grant_snapshot.scope_revision=randomUUID();}return normal();};
 await assert.rejects(f.store.updateScopes(f.a,created.key.id,{scopes:['shifts:read'],expectedVersion:second.key.version}),code('KEY_SCOPE_CONFLICT'));assert.equal(f.db.writes.length,1);
 const fresh=(await f.store.list(f.a)).keys[0];f.db.calls=[];
 f.db.hook=(query,normal)=>{if(query.op==='update')f.db.data.agent_access_keys[0].revoked_at=new Date(NOW).toISOString();return normal();};
 await assert.rejects(f.store.updateScopes(f.a,created.key.id,{scopes:['shifts:read'],expectedVersion:fresh.version}),code('KEY_INACTIVE'));
 assert.equal(f.db.data.agent_access_keys[0].revoked_at,new Date(NOW).toISOString());
});

test('fresh account ceiling is checked again even if role changes after the management-session check',async()=>{
 const f=await fixture(),created=await f.store.create(f.a,body);f.db.calls=[];
 f.db.hook=(query,normal)=>{const result=normal();if(query.op==='read'&&query.table==='agent_access_keys')f.db.data.users[0].role='tutor';return result;};
 await assert.rejects(f.store.updateScopes(f.a,created.key.id,{scopes:['attendance:read','requests:write'],expectedVersion:created.key.version}),code('KEY_SCOPE_UNAVAILABLE'));
 assert.equal(f.db.writes.length,0);
});

test('real Supabase builder encodes narrow revision/array CAS without private fingerprints, digests or full grants in URLs',async()=>{
 const f=await fixture(),created=await f.store.create(f.a,body);let row=clone(f.db.data.agent_access_keys[0]);
 const requests:{url:URL;method:string;payload?:Row}[]=[];
 const client=createClient('https://fixture.invalid','local-public-fixture',{auth:{persistSession:false,autoRefreshToken:false},global:{fetch:async(input,init)=>{
  const url=new URL(String(input)),method=init?.method??'GET';assert.equal(url.hostname,'fixture.invalid');assert.equal(url.pathname,'/rest/v1/agent_access_keys');
  const payload=init?.body?JSON.parse(String(init.body)):undefined;requests.push({url,method,payload});
  assert.equal(url.searchParams.get('id'),`eq.${row.id}`);assert.equal(url.searchParams.get('owner_id'),`eq.${row.owner_id}`);
  if(method==='PATCH'){
   assert.equal(url.searchParams.get('revoked_at'),'is.null');
   assert.equal(url.searchParams.get('scopes'),`eq.{${row.scopes.map((scope:string)=>JSON.stringify(scope)).join(',')}}`);
   assert.equal(url.searchParams.get('grant_snapshot->>scope_revision'),row.grant_snapshot.scope_revision?`eq.${row.grant_snapshot.scope_revision}`:'is.null');
   for(const field of ['password_fingerprint','token_sha256','grant_snapshot'])assert.equal(url.searchParams.has(field),false);
   assert.equal(url.href.includes(row.password_fingerprint),false);assert.equal(url.href.includes(row.token_sha256),false);
   row={...row,...clone(payload)};
  } else assert.equal(method,'GET');
  return new Response(JSON.stringify([row]),{status:200,headers:{'content-type':'application/json'}});
 }}});
 const store=createAgentKeyStore({database:client,userAccess:f.access,clock:()=>NOW});
 const first=await store.updateScopes(f.a,created.key.id,{scopes:['shifts:read'],expectedVersion:created.key.version});
 const second=await store.updateScopes(f.a,created.key.id,{scopes:body.scopes,expectedVersion:first.key.version});
 assert.equal(first.confirmed,true);assert.equal(second.confirmed,true);assert.equal(requests.filter(r=>r.method==='PATCH').length,2);
 assert.notEqual(first.key.version,second.key.version);assert.equal(row.token_sha256,digest(created.token));
});

test('Master can add and remove delegated leave independently of course edits; other owners cannot grant it', async () => {
  const f = await fixture();
  const scopes = ['courses-manage:read', 'course-leave:write'];
  for (const owner of [f.a, f.b]) {
    await assert.rejects(f.store.create(owner, {...body,scopes}),code('INVALID_KEY_REQUEST'));
  }
  f.db.data.users[0].role = 'master';
  const master = await f.access.login({userId:'owner-a', password:'fixture-owner-password-a'});
  const existing = await f.store.create(master,{...body,scopes:['courses-manage:read','courses-manage:write']});
  const header = 'Bearer ' + existing.token;
  assert.ok(!(await f.store.authenticate(header)).scopes.includes('course-leave:write'));
  const expectedVersion = existing.key.version;
  await assert.rejects(f.store.updateScopes(master,existing.key.id,{scopes:['course-leave:write'],expectedVersion}), code('INVALID_SCOPE_UPDATE'));
  const edited = await f.store.updateScopes(master,existing.key.id,{scopes,expectedVersion});
  assert.deepEqual((await f.store.authenticate(header)).scopes,scopes);
  await f.store.updateScopes(master,existing.key.id,{scopes:['courses-manage:read'],expectedVersion:edited.key.version});
  assert.deepEqual((await f.store.authenticate(header)).scopes,['courses-manage:read']);
});
