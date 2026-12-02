import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { IncomingMessage, ServerResponse } from 'node:http';
import { Duplex } from 'node:stream';
import type { Socket } from 'node:net';
import express from 'express';
import { createAgentAccessRouter } from '../lib/agentAccessApi';
import { createAgentUserAccess } from '../lib/agentUserAccess';
import { createAgentKeyStore } from '../lib/agentKeyStore';
import { AgentApiError } from '../lib/agentTypes';

const basePath = '/api/agent-access';
const NOW = Date.parse('2026-12-01T00:00:00Z');
const keyBody = { label: 'Fictional agent', scopes: ['shifts:read'], expiresInDays: 7 };
type Row = Record<string, any>;
interface Call { table: string; op: 'read' | 'insert' | 'update'; columns: string; filters: [string, any][]; offset: number; count: number; payload?: Row; signal?: AbortSignal }

function database() {
  const data: Record<string, Row[]> = {
    users: [
      { id: 'owner-a', username: 'fixture.a', full_name: 'Fictional A', role: 'tutor', branchId: 'main', password: 'fictional-password-a' },
      { id: 'owner-b', username: 'fixture.b', full_name: 'Fictional B', role: 'admin', branchId: 'branch-b', password: 'fictional-password-b' },
    ],
    branches: [{ id: 'main', name: 'Fictional HQ', type: 'main' }, { id: 'branch-b', name: 'Fictional branch', type: 'branch' }],
    agent_access_keys: [],
  };
  const calls: Call[] = [];
  const db = { data, calls, fail: false, failWrites: false, from(table: string) {
    assert.ok(Object.hasOwn(data, table));
    const call: Call = { table, op: 'read', columns: '', filters: [], offset: 0, count: Infinity };
    const q: any = {
      select(columns: string) { call.columns = columns; return q; },
      eq(column: string, value: any) { call.filters.push([column, value]); return q; },
      is(column: string, value: any) { call.filters.push([column, value]); return q; },
      limit(count: number) { call.count = count; return q; },
      range(from: number, to: number) { call.offset = from; call.count = to - from + 1; return q; },
      order() { return q; },
      insert(payload: Row) { call.op = 'insert'; call.payload = structuredClone(payload); return q; },
      update(payload: Row) { call.op = 'update'; call.payload = structuredClone(payload); return q; },
      abortSignal(signal: AbortSignal) { call.signal = signal; return q; },
      then(resolve: any, reject: any) {
        return Promise.resolve().then(() => {
          calls.push(call); assert.ok(call.signal instanceof AbortSignal);
          if (db.fail) return { data: null, error: { message: 'private upstream SQL password detail' } };
          if(db.failWrites&&call.op!=='read')return{data:null,error:{message:'private write detail'}};
          const matches = (row: Row) => call.filters.every(([column, value]) => {
            if (column === 'grant_snapshot->>scope_revision') return (row.grant_snapshot?.scope_revision ?? null) === value;
            if (column === 'scopes' && typeof value === 'string' && value.startsWith('{')) return JSON.stringify(row.scopes) === JSON.stringify(JSON.parse(`[${value.slice(1,-1)}]`));
            return (row[column] ?? null) === value;
          });
          let found: Row[];
          if (call.op === 'insert') {
            assert.equal(table, 'agent_access_keys');
            const row = structuredClone(call.payload!); data[table].push(row); found = [row];
          } else if (call.op === 'update') {
            assert.equal(table, 'agent_access_keys'); assert.ok(['revoked_at','grant_snapshot,scopes'].includes(Object.keys(call.payload!).sort().join(',')));
            found = data[table].filter(matches); found.forEach(row => Object.assign(row, call.payload));
          } else found = data[table].filter(matches).slice(call.offset, call.offset + call.count);
          return { data: found.map(row => Object.fromEntries(call.columns.split(',').map(column => [column, structuredClone(row[column] ?? null)]))), error: null };
        }).then(resolve, reject);
      },
    };
    return q;
  } };
  return db;
}

function fixture(options: { guard?: () => Promise<void>; audit?: (event: any) => void; signingSecret?: string } = {}) {
  let now = NOW, guardCalls = 0;
  const db = database(), events: any[] = [];
  const userAccess = createAgentUserAccess({ database: db, signingSecret: options.signingSecret ?? Buffer.alloc(32, 23).toString('base64url'), clock: () => now });
  const keys = createAgentKeyStore({ database: db, userAccess, clock: () => now });
  const app = express();
  app.use(basePath, createAgentAccessRouter({ userAccess, keys, clock: () => now,
    assertProtected: async () => { guardCalls++; await options.guard?.(); },
    rateLimitConfig: { readPerMinute: 120, writePerMinute: 30, maxClients: 10_000, trustRailwayEdge: false },
    audit: options.audit ?? (event => events.push(event)),
  }));
  app.use((_req, res) => res.type('html').send('<html>SPA fallback</html>'));
  return { app, db, userAccess, keys, events, setNow(value: number) { now = value; }, get guardCalls() { return guardCalls; } };
}

interface RequestOptions { method?: string; path?: string; body?: string; auth?: string | null; peer?: string; headers?: [string, string][] }
/** Actual Express/Node HTTP handling without a bound port, production server, scheduler or cloud. */
async function send(app: express.Express, { method = 'GET', path = '/keys', body, auth = null, peer = '127.0.0.1', headers = [] }: RequestOptions = {}) {
  const chunks: Buffer[] = [];
  const socket = new Duplex({ read() {}, write(chunk, _encoding, callback) { chunks.push(Buffer.from(chunk)); callback(); } });
  Object.defineProperty(socket, 'remoteAddress', { value: peer });
  const req = new IncomingMessage(socket as Socket); req.method = method; req.url = `${basePath}${path}`;
  const pairs: [string, string][] = [...(auth === null ? [] : [['Authorization', `Bearer ${auth}`] as [string, string]]),
    ...(body === undefined ? [] : [['Content-Type', 'application/json'], ['Content-Length', String(Buffer.byteLength(body))]] as [string, string][]), ...headers];
  req.rawHeaders = pairs.flat(); req.headers = {};
  for (const [key, value] of pairs) if (!Object.hasOwn(req.headers, key.toLowerCase())) req.headers[key.toLowerCase()] = value;
  const res = new ServerResponse(req); res.assignSocket(socket as Socket);
  const done = once(res, 'finish');
  try {
    (app as any).handle(req, res);
    if (body !== undefined) req.push(Buffer.from(body));
    req.complete = true; req.push(null); await done;
    const text = Buffer.concat(chunks).toString().split('\r\n\r\n').slice(1).join('\r\n\r\n');
    return { status: res.statusCode, headers: res.getHeaders(), text, json: text ? JSON.parse(text) : null };
  } finally { socket.destroy(); }
}
const login = (app: express.Express, userId = 'owner-a', password = 'fictional-password-a', extra: RequestOptions = {}) =>
  send(app, { method: 'POST', path: '/session', body: JSON.stringify({ userId, password }), ...extra });
const tick = () => new Promise<void>(resolve => setImmediate(resolve));

test('login uses exact server-verified account and projects only public session fields, never internal policy/fingerprint', async () => {
  const f = fixture(), reply = await login(f.app);
  assert.equal(reply.status, 200);
  assert.deepEqual(Object.keys(reply.json).sort(), ['availableScopes', 'expiresAt', 'requestId', 'sessionToken', 'user']);
  assert.deepEqual(reply.json.user, { id: 'owner-a', name: 'Fictional A', username: 'fixture.a', role: 'tutor' });
  assert.match(reply.json.sessionToken, /^icc_manage_/);
  assert.doesNotMatch(reply.text, /fictional-password|passwordFingerprint|pwFingerprint|scopeGrants|policy|signingSecret/);
  assert.equal(reply.headers['cache-control'], 'no-store'); assert.equal(reply.headers['x-content-type-options'], 'nosniff');
  assert.equal(reply.headers['x-request-id'], reply.json.requestId); assert.equal(f.guardCalls, 1);
  assert.equal(f.db.calls.some(call => call.op !== 'read'), false);
  assert.equal((await login(f.app, 'owner-b', 'fictional-password-a')).status, 401);
  assert.equal((await login(f.app, 'fixture.a', 'fictional-password-a')).status, 401);
  assert.equal((await login(f.app, 'owner-a', 'fictional-password-a', { body: JSON.stringify({ userId: 'owner-a', password: 'fictional-password-a', currentUserId: 'owner-b', role: 'master' }) })).status, 401);
  const unconfigured = fixture({ signingSecret: '' });
  const unavailable = await login(unconfigured.app);
  assert.equal(unavailable.status, 503); assert.equal(unconfigured.db.calls.length, 0);
});

test('keys require a single management-session Bearer, not browser identity, query token, agent token or duplicate headers', async () => {
  const f = fixture(), session = (await login(f.app)).json.sessionToken;
  f.db.calls.length = 0;
  for (const request of [
    {}, { path: `/keys?currentUserId=owner-a&token=${session}` }, { auth: 'icc_agent_' + 'A'.repeat(43) },
    { auth: session, headers: [['authorization', `Bearer ${session}`] as [string, string]] },
    { auth: session + '\n' }, { headers: [['Authorization', 'Basic private-header']] as [string, string][] },
  ]) assert.equal((await send(f.app, request)).status, 401);
  assert.equal(f.db.calls.length, 0);
  const list = await send(f.app, { auth: session, path: '/keys?currentUserId=owner-b&ownerId=owner-b' });
  assert.equal(list.status, 200); assert.deepEqual(list.json.keys, []);
  const reads = f.db.calls.filter(call => call.table === 'agent_access_keys');
  assert.ok(reads.length > 0 && reads.every(call => call.filters.some(([column, value]) => column === 'owner_id' && value === 'owner-a')));
});

test('guard failure blocks password reads and every key CRUD before credentials are touched; unknown errors are sanitized', async () => {
  let blocked = false;
  const f = fixture({ guard: async () => { if (blocked) throw new Error('private guard SQL role secret'); } });
  const session = (await login(f.app)).json.sessionToken;
  blocked = true; f.db.calls.length = 0;
  for (const request of [
    { method: 'POST', path: '/session', body: JSON.stringify({ userId: 'owner-a', password: 'fictional-password-a' }) },
    { auth: session }, { auth: session, method: 'POST', body: JSON.stringify(keyBody) },
    { auth: session, method: 'DELETE', path: '/keys/00000000-0000-4000-8000-000000000001' },
    { auth: session, method: 'PUT', path: '/keys/00000000-0000-4000-8000-000000000001/scopes', body: JSON.stringify({scopes:['shifts:read'],expectedVersion:'a'.repeat(64)}) },
  ]) {
    const reply = await send(f.app, request);
    assert.equal(reply.status, 503); assert.equal(reply.json.error.code, 'AGENT_MANAGEMENT_UNAVAILABLE');
    assert.doesNotMatch(reply.text, /private guard|fictional-password|role secret/);
  }
  assert.equal(f.db.calls.length, 0); assert.equal(f.db.data.agent_access_keys.length, 0);
  blocked = false;
  assert.equal((await send(f.app, { auth: session })).status, 200, 'failed guard releases concurrency');
});

test('create returns bearer once, subsequent list/revoke remain owner-isolated, and forged owner/grants are rejected', async () => {
  const f = fixture(), a = (await login(f.app)).json.sessionToken;
  const b = (await login(f.app, 'owner-b', 'fictional-password-b')).json.sessionToken;
  const created = await send(f.app, { method: 'POST', auth: a, body: JSON.stringify(keyBody) });
  assert.equal(created.status, 201); assert.match(created.json.token, /^icc_agent_[A-Za-z0-9_-]{43}$/);
  assert.doesNotMatch(created.text, /token_sha256|password_fingerprint|grant_snapshot/);
  assert.equal(f.db.data.agent_access_keys[0].owner_id, 'owner-a');
  const listed = await send(f.app, { auth: a });
  assert.equal(listed.json.keys.length, 1); assert.equal(listed.json.keys[0].id, created.json.key.id);
  assert.doesNotMatch(listed.text, /icc_agent_|token_sha256|password_fingerprint|grant_snapshot/);
  assert.deepEqual((await send(f.app, { auth: b })).json.keys, []);
  const deny = await send(f.app, { method: 'DELETE', path: `/keys/${created.json.key.id}`, auth: b });
  assert.equal(deny.status, 404); assert.equal(f.db.data.agent_access_keys[0].revoked_at, null);
  for (const extra of [{ ownerId: 'owner-b' }, { currentUserId: 'owner-b' }, { role: 'master' }, { token: 'caller-private-token' }, { scopeGrants: {} }, { scopes: ['requests:write'] }]) {
    const reply = await send(f.app, { method: 'POST', auth: a, body: JSON.stringify({ ...keyBody, ...extra }) });
    assert.equal(reply.status, 400);
  }
  assert.equal(f.db.data.agent_access_keys.length, 1);
  const revoked = await send(f.app, { method: 'DELETE', path: `/keys/${created.json.key.id}`, auth: a });
  assert.equal(revoked.status, 200); assert.equal(revoked.json.revoked, true);
  assert.doesNotMatch(revoked.text, /icc_agent_|token_sha256|password_fingerprint|grant_snapshot/);
});

test('management session freshly rechecks password, role and expiry before key actions', async () => {
  const f = fixture(), session = (await login(f.app)).json.sessionToken;
  f.db.data.users[0].password = 'changed fictional password';
  assert.equal((await send(f.app, { auth: session, method: 'POST', body: JSON.stringify(keyBody) })).status, 401);
  f.db.data.users[0].password = 'fictional-password-a'; f.db.data.users[0].role = 'resigned';
  assert.equal((await send(f.app, { auth: session })).status, 401, 'a changed role invalidates the previously verified management session');
  f.db.data.users[0].role = 'tutor'; f.setNow(NOW + 300_000);
  assert.equal((await send(f.app, { auth: session })).status, 401);
  assert.equal(f.db.data.agent_access_keys.length, 0);
});

test('login has a five-attempt IP window including rejected passwords; equivalent paths cannot bypass it and spoofed XFF is ignored', async () => {
  const f = fixture();
  for (let i = 0; i < 5; i++) assert.equal((await login(f.app, 'owner-a', 'wrong')).status, 401);
  const limited = await login(f.app);
  assert.equal(limited.status, 429); assert.equal(limited.json.error.code, 'OWNER_AUTH_RATE_LIMITED'); assert.equal(limited.headers['retry-after'], '60');
  for (const path of ['/SESSION', '/Session', '/session/', '/SESSION/?x=1']) {
    const reply = await login(f.app, 'owner-a', 'fictional-password-a', { path });
    assert.ok([404, 429].includes(reply.status), `${path} must not bypass the login budget`);
  }
  assert.equal((await login(f.app, 'owner-a', 'fictional-password-a', { headers: [['X-Forwarded-For', '192.0.2.12'], ['X-Real-IP', '192.0.2.13']] })).status, 429);
  assert.equal((await login(f.app, 'owner-a', 'fictional-password-a', { peer: '127.0.0.2' })).status, 200);
  f.setNow(NOW + 59_999); assert.equal((await login(f.app)).status, 429);
  f.setNow(NOW + 60_000); assert.equal((await login(f.app)).status, 200);
});

test('four global management operations retain capacity through async guard and release it after both guard errors and success', async () => {
  const pending: { resolve: () => void; reject: (error: Error) => void }[] = [];
  let hold = false;
  const f = fixture({ guard: async () => { if (hold) await new Promise<void>((resolve, reject) => pending.push({ resolve, reject })); } });
  const session = (await login(f.app)).json.sessionToken; hold = true;
  const requests = Array.from({ length: 4 }, () => send(f.app, { auth: session }));
  for (let i = 0; i < 30 && pending.length < 4; i++) await tick();
  assert.equal(pending.length, 4);
  const busy = await send(f.app, { auth: session });
  assert.equal(busy.status, 429); assert.equal(busy.json.error.code, 'OWNER_AUTH_BUSY'); assert.equal(busy.headers['retry-after'], '60');
  assert.equal(pending.length, 4);
  pending[0].reject(new AgentApiError(503, 'IDENTITY_UNSAFE', 'Identity protection is required.'));
  assert.equal((await requests[0]).status, 503);
  const next = send(f.app, { auth: session });
  for (let i = 0; i < 30 && pending.length < 5; i++) await tick();
  assert.equal(pending.length, 5); pending[4].resolve(); assert.equal((await next).status, 200);
  for (let i = 1; i < 4; i++) pending[i].resolve();
  assert.ok((await Promise.all(requests.slice(1))).every(reply => reply.status === 200));
  hold = false; assert.equal((await send(f.app, { auth: session })).status, 200);
});

test('8KB JSON boundary, sanitized parse/database errors and unmatched routes never reach the SPA', async () => {
  const f = fixture();
  for (const body of ['{"private-input":', 'null', '"scalar"']) {
    const reply = await send(f.app, { method: 'POST', path: '/session', body });
    assert.equal(reply.status, 400); assert.equal(reply.json.error.code, 'INVALID_JSON'); assert.doesNotMatch(reply.text, /private-input|SyntaxError/);
  }
  const tooLarge = await send(f.app, { method: 'POST', path: '/session', body: JSON.stringify({ password: 'x'.repeat(8192) }) });
  assert.equal(tooLarge.status, 413); assert.equal(tooLarge.json.error.code, 'BODY_TOO_LARGE');
  assert.equal(f.guardCalls, 0); assert.equal(f.db.calls.length, 0);
  for (const request of [{ path: '/missing' }, { method: 'GET', path: '/session' }, { method: 'PUT', path: '/keys', body: '{}' }]) {
    const reply = await send(f.app, request);
    assert.equal(reply.status, 404); assert.equal(reply.json.error.code, 'AGENT_ENDPOINT_NOT_FOUND'); assert.doesNotMatch(reply.text, /SPA fallback/);
    assert.match(String(reply.headers['content-type']), /application\/json/);
  }
  f.db.fail = true;
  const unavailable = await login(f.app);
  assert.equal(unavailable.status, 503); assert.doesNotMatch(unavailable.text, /private upstream|SQL|fictional-password/);
});

test('audit records only fixed metadata, never credentials/body/query, and audit errors cannot invalidate a response', async () => {
  const f = fixture();
  const session = (await login(f.app)).json.sessionToken;
  await send(f.app, { auth: session, path: '/keys?currentUserId=private-query', headers: [['X-Private', 'private-header']] });
  await send(f.app, { auth: 'private-invalid-token' });
  await send(f.app, { method: 'POST', path: '/keys', auth: session, body: '{"private-body":' });
  for (const event of f.events) assert.deepEqual(Object.keys(event).sort(), ['event', 'requestId', 'ownerId', 'operation', 'method', 'status'].sort());
  assert.doesNotMatch(JSON.stringify(f.events), /private-|icc_manage_|icc_agent_|fictional-password|fingerprint|authorization|headers|body/);
  const broken = fixture({ audit: () => { throw new Error('private audit error'); } });
  assert.equal((await login(broken.app)).status, 200);
});

test('PUT key scopes verifies the owner session and confirms only public metadata without changing the bearer',async()=>{
 const f=fixture(),session=(await login(f.app)).json.sessionToken;
 const created=await send(f.app,{auth:session,method:'POST',body:JSON.stringify(keyBody)});
 assert.match(created.json.key.version,/^[a-f0-9]{64}$/);
 const originalHash=f.db.data.agent_access_keys[0].token_sha256;
 const path=`/keys/${created.json.key.id}/scopes`,payload={scopes:['shifts:read','attendance:read'],expectedVersion:created.json.key.version};
 const unauth=await send(f.app,{method:'PUT',path,body:JSON.stringify(payload)});assert.equal(unauth.status,401);
 const reply=await send(f.app,{auth:session,method:'PUT',path,body:JSON.stringify(payload)});
 assert.equal(reply.status,200);assert.equal(reply.json.confirmed,true);assert.deepEqual(reply.json.key.scopes,payload.scopes);
 assert.match(reply.json.key.version,/^[a-f0-9]{64}$/);assert.notEqual(reply.json.key.version,created.json.key.version);
 assert.doesNotMatch(reply.text,/icc_agent_|scopeGrants|grant_snapshot|password_fingerprint|token_sha256/);assert.equal(reply.headers['cache-control'],'no-store');
 assert.equal(f.db.data.agent_access_keys[0].token_sha256,originalHash);
 assert.deepEqual((await f.keys.authenticate(`Bearer ${created.json.token}`)).scopes,payload.scopes);
 const listed=await send(f.app,{auth:session});assert.equal(listed.json.keys[0].version,reply.json.key.version);
 const stale=await send(f.app,{auth:session,method:'PUT',path,body:JSON.stringify(payload)});assert.equal(stale.status,409);assert.equal(stale.json.error.code,'KEY_SCOPE_CONFLICT');
 const event=f.events.find(e=>e.operation==='/keys/:id/scopes'&&e.status===200);assert.equal(event?.ownerId,'owner-a');assert.equal(event?.keyId,created.json.key.id);
 assert.deepEqual(Object.keys(event).sort(),['event','keyId','method','operation','ownerId','requestId','status']);
 assert.equal(f.events.find(e=>e.operation==='/keys/:id/scopes'&&e.status===409)?.keyId,undefined);
});

test('scope endpoint cannot edit another owner, accept forged grants, or bypass fresh role/home/password checks',async()=>{
 const f=fixture(),a=(await login(f.app)).json.sessionToken,b=(await login(f.app,'owner-b','fictional-password-b')).json.sessionToken;
 const created=await send(f.app,{auth:a,method:'POST',body:JSON.stringify(keyBody)}),path=`/keys/${created.json.key.id}/scopes`;
 const payload={scopes:['shifts:read','attendance:read'],expectedVersion:created.json.key.version};
 assert.equal((await send(f.app,{auth:b,method:'PUT',path,body:JSON.stringify(payload)})).status,404);
 for(const extra of [{ownerId:'owner-b'},{currentUserId:'owner-b'},{grant_snapshot:{}},{token:'replace-token'},{scopes:['courses-manage:write']}]){
  assert.equal((await send(f.app,{auth:a,method:'PUT',path,body:JSON.stringify({...payload,...extra})})).status,400);
 }
 assert.equal((await send(f.app,{auth:a,method:'PUT',path,body:JSON.stringify(payload),headers:[['authorization',`Bearer ${a}`]]})).status,401);
 for(const changed of [{role:'master'},{branchId:'branch-b'},{password:'changed fixture password'}]){
  Object.assign(f.db.data.users[0],changed);const reply=await send(f.app,{auth:a,method:'PUT',path,body:JSON.stringify(payload)});assert.equal(reply.status,401);
  Object.assign(f.db.data.users[0],{role:'tutor',branchId:'main',password:'fictional-password-a'});
 }
 assert.equal(f.db.calls.filter(call=>call.op==='update').length,0);
});

test('scope endpoint returns failure for an unconfirmed write, oversized body and expired management session',async()=>{
 const f=fixture(),session=(await login(f.app)).json.sessionToken;
 const created=await send(f.app,{auth:session,method:'POST',body:JSON.stringify(keyBody)}),path=`/keys/${created.json.key.id}/scopes`;
 const payload={scopes:['shifts:read','attendance:read'],expectedVersion:created.json.key.version};
 f.db.failWrites=true;const failed=await send(f.app,{auth:session,method:'PUT',path,body:JSON.stringify(payload)});
 assert.equal(failed.status,503);assert.equal(failed.json.error.code,'KEY_SCOPE_UPDATE_UNCONFIRMED');assert.doesNotMatch(failed.text,/private write/);
 assert.deepEqual(f.db.data.agent_access_keys[0].scopes,keyBody.scopes);
 assert.equal((await send(f.app,{auth:session,method:'PUT',path,body:JSON.stringify({...payload,extra:'x'.repeat(8192)})})).status,413);
 f.setNow(NOW+300000);assert.equal((await send(f.app,{auth:session,method:'PUT',path,body:JSON.stringify(payload)})).status,401);
});
