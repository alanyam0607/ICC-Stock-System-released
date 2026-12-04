import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createHash } from 'node:crypto';
import { IncomingMessage, ServerResponse } from 'node:http';
import { Duplex } from 'node:stream';
import type { Socket } from 'node:net';
import express from 'express';
import { createAgentRouter } from '../lib/agentApi';
import { AGENT_SCOPES } from '../lib/agentTypes';

const now = Date.parse('2026-12-01T00:00:00Z');
const token = `icc_agent_${Buffer.alloc(32, 11).toString('base64url')}`;
const makeCredential = (value = token, id = 'fixture-agent', overrides = {}) => ({ id,
  tokenSha256: createHash('sha256').update(value).digest('hex'), scopes: [...AGENT_SCOPES],
  branchIds: ['*'], userIds: ['*'], expiresAt: '2027-01-01T00:00:00Z', ...overrides });
const basePath = '/api/agent/v1';

interface Call { table: string; method: string; columns?: string; filters: any[]; signal?: AbortSignal; payload?: unknown }
function database(handler: (call: Call) => any = () => ({ data: [], error: null })) {
  const calls: Call[] = [];
  return { calls, from(table: string) {
    const call: Call = { table, method: 'read', filters: [] };
    const builder: any = {
      select(columns: string) { call.columns = columns; return builder; },
      insert(payload: unknown) { call.method = 'insert'; call.payload = payload; return builder; },
      update(payload: unknown) { call.method = 'update'; call.payload = payload; return builder; },
      delete() { call.method = 'delete'; return builder; },
      abortSignal(signal: AbortSignal) { call.signal = signal; return builder; },
      then(resolve: any, reject: any) { calls.push(call); return Promise.resolve().then(() => handler(call)).then(resolve, reject); },
    };
    for (const name of ['eq', 'in', 'is', 'gte', 'lte', 'lt', 'gt', 'or', 'order', 'range', 'limit']) {
      builder[name] = (...args: any[]) => { call.filters.push([name, ...args]); return builder; };
    }
    return builder;
  } };
}

function appWith(db = database(), options: { renderVoucher?: Parameters<typeof createAgentRouter>[0]['renderVoucher']; imgBBKey?:string; imageFetcher?:typeof fetch; credentials?: string; clock?: () => number; audit?: (event: any) => void; authenticate?: Parameters<typeof createAgentRouter>[0]['authenticate'] } = {}) {
  const app = express(); const events: any[] = [];
  app.use(basePath, createAgentRouter({ database: db, credentials: JSON.stringify([makeCredential()]), clock: () => now,
    audit: event => events.push(event), ...options }));
  app.use((_req, res) => res.type('html').send('<html>SPA fallback</html>'));
  return { app, db, events };
}

interface RequestOptions { method?: string; path?: string; body?: string | Buffer; mime?: string; auth?: string | null; headers?: [string, string][] }
/** Real Express and Node HTTP message streams, no bound port, scheduler, or live database. */
async function send(app: express.Express, options: RequestOptions = {}) {
  const { method = 'GET', path = '/me', body, auth = token, headers = [] } = options;
  const chunks: Buffer[] = [];
  const socket = new Duplex({ read() {}, write(chunk, _encoding, callback) { chunks.push(Buffer.from(chunk)); callback(); } });
  Object.defineProperty(socket, 'remoteAddress', { value: '127.0.0.1' });
  const req = new IncomingMessage(socket as Socket); req.method = method; req.url = `${basePath}${path}`;
  const pairs: [string, string][] = [...(auth === null ? [] : [['Authorization', `Bearer ${auth}`] as [string, string]]),
    ...(body === undefined ? [] : [['Content-Type', options.mime ?? 'application/json'], ['Content-Length', String(Buffer.byteLength(body))]] as [string, string][]), ...headers];
  req.rawHeaders = pairs.flat(); req.headers = {};
  for (const [key, value] of pairs) if (!Object.hasOwn(req.headers, key.toLowerCase())) req.headers[key.toLowerCase()] = value;
  const res = new ServerResponse(req); res.assignSocket(socket as Socket);
  const done = once(res, 'finish');
  try {
    (app as any).handle(req, res);
    if (body !== undefined) req.push(Buffer.isBuffer(body) ? body : Buffer.from(body));
    req.complete = true; req.push(null); await done;
    const raw = Buffer.concat(chunks).toString().split('\r\n\r\n').slice(1).join('\r\n\r\n');
    return { status: res.statusCode, headers: res.getHeaders(), text: raw, json: raw && !raw.startsWith('%PDF-') ? JSON.parse(raw) : null };
  } finally { socket.destroy(); }
}
test('Master discovery describes payment and write-only Account decisions; both require a single retry key', async () => {
  const grant = { userIds: ['*'], branchIds: ['*'] };
  const { app, events } = appWith(database(), { authenticate: () => ({
    id: 'fixture-key', ownerId: 'owner', ownerRole: 'master', branchIds: ['hq'], userIds: ['owner'],
    scopes: ['applications-review:read', 'applications-review:write'],
    scopeGrants: { 'applications-review:read': grant, 'applications-review:write': grant },
  }) });
  const path = '/master/applications/decision';
  const { json: schema } = await send(app, { path: '/openapi.json' });
  const put = schema.paths[path].put;
  assert.equal(put['x-required-scope'], 'applications-review:write');
  assert.ok(put.parameters.some((p: any) => p.name === 'Idempotency-Key' && p.in === 'header'));
  for (const status of [400, 403, 409, 422, 503]) assert.ok(put.responses[status]);
  const single: [string, string] = ['Idempotency-Key', 'fixture-review-01'];
  for (const decision of [
    { action: 'confirm_payment' },
    { action: 'fill_credentials', items: [{ index: 0, username: 'fixture-student', password: 'fixture-secret' }] },
  ]) {
    const input = { branchId: 'b', recordId: 'acc', version: 'a'.repeat(64), confirm: true, decision };
    for (const headers of [[], [single, single]]) {
      const result = await send(app, { method: 'PUT', path, headers, body: JSON.stringify(input) });
      assert.equal(result.status, 400);
      assert.equal(result.json.error.code, 'IDEMPOTENCY_KEY_REQUIRED');
      assert.doesNotMatch(result.text, /fixture-secret|fixture-student/);
    }
    const result = await send(app, { method: 'PUT', path, headers: [single],
      body: JSON.stringify({ ...input, confirm: false }) });
    assert.equal(result.status, 400);
    assert.equal(result.json.error.code, 'REVIEW_CONFIRMATION_REQUIRED');
    assert.doesNotMatch(result.text, /fixture-secret|fixture-student/);
  }
  assert.doesNotMatch(JSON.stringify(events), /fixture-secret|fixture-student/);
});

const tick = () => new Promise<void>(resolve => setImmediate(resolve));
async function untilCalls(db: ReturnType<typeof database>, count: number) {
  for (let i = 0; i < 30 && db.calls.length < count; i++) await tick();
  assert.equal(db.calls.length, count);
}

test('/me requires one valid header and returns only independent agent grants; malformed config is isolated', async () => {
  const { app, db } = appWith();
  for (const options of [{ auth: null }, { auth: 'not-a-valid-token' }, { headers: [['authorization', `Bearer ${token}`] as [string, string]] }]) {
    const result = await send(app, options);
    assert.equal(result.status, 401); assert.equal(result.json.error.code, 'AGENT_UNAUTHORIZED');
    assert.equal(result.headers['www-authenticate'], 'Bearer realm="ICC Agent API"');
    assert.equal(result.headers['cache-control'], 'no-store');
  }
  const result = await send(app);
  assert.equal(result.status, 200); assert.equal(result.json.agent.id, 'fixture-agent');
  assert.deepEqual(result.json.agent.scopes, AGENT_SCOPES); assert.deepEqual(result.json.agent.branchIds, ['*']);
  assert.ok(result.headers['x-request-id']); assert.equal(result.headers['x-request-id'], result.json.requestId);
  assert.doesNotMatch(result.text, /tokenSha256|password|icc_agent_/);
  assert.doesNotMatch(result.text.replace('Authorization: Bearer header', ''), /Bearer/); assert.equal(db.calls.length, 0);
  for (const credentials of [undefined, 'malformed-secret-config']) {
    const disabled = appWith(database(), { credentials });
    const reply = await send(disabled.app);
    assert.equal(reply.status, 503); assert.equal(reply.json.error.code, 'AGENT_NOT_CONFIGURED');
    assert.doesNotMatch(reply.text, /malformed-secret-config/);
  }
});

test('unknown API paths/methods never reach SPA, and OpenAPI is protected by the same credential', async () => {
  const { app } = appWith();
  for (const options of [{ path: '/missing' }, { method: 'DELETE', path: '/me' }, { method: 'POST', path: '/users', body: '{}' }]) {
    const reply = await send(app, options);
    assert.equal(reply.status, 404); assert.equal(reply.json.error.code, 'AGENT_ENDPOINT_NOT_FOUND');
    assert.match(String(reply.headers['content-type']), /application\/json/); assert.doesNotMatch(reply.text, /SPA fallback/);
  }
  assert.equal((await send(app, { path: '/openapi.json', auth: null })).status, 401);
  const schema = await send(app, { path: '/openapi.json' });
  const profile = (await send(app, {})).json;
  assert.match(profile.comment, /scopeGrants/);
  assert.equal(schema.json.info['x-agent-comment'], profile.comment);
  assert.equal(schema.status, 200); assert.ok(schema.json.openapi); assert.ok(schema.json.paths);
  assert.equal(schema.headers['cache-control'], 'no-store'); assert.doesNotMatch(schema.text, new RegExp(token));
});

test('JSON parser returns sanitized 400/413 and releases capacity; query-string credentials are rejected', async () => {
  const { app, db } = appWith();
  for (const body of ['{"private-body-secret":', '"scalar-json"', 'null']) {
    const reply = await send(app, { method: 'POST', path: '/shifts', body });
    assert.equal(reply.status, 400); assert.equal(reply.json.error.code, 'INVALID_JSON');
    assert.doesNotMatch(reply.text, /private-body-secret|scalar-json|SyntaxError/);
  }
  const huge = await send(app, { method: 'POST', path: '/shifts', body: JSON.stringify({ note: 'x'.repeat(65536) }) });
  assert.equal(huge.status, 413); assert.equal(huge.json.error.code, 'BODY_TOO_LARGE');
  assert.equal((await send(app)).status, 200); assert.equal(db.calls.length, 0);
  const query = await send(app, { path: `/me?api_key=private-query-secret` });
  assert.equal(query.status, 400); assert.equal(query.json.error.code, 'INVALID_QUERY');
  assert.doesNotMatch(query.text, /private-query-secret/);
});

test('read and write budgets are separate 60/10 fixed windows and rejected calls do not extend the reset', async () => {
  let clock = now; const { app, db } = appWith(database(), { clock: () => clock });
  for (let i = 0; i < 60; i++) assert.equal((await send(app)).status, 200);
  const limited = await send(app);
  assert.equal(limited.status, 429); assert.equal(limited.headers['retry-after'], '60');
  assert.equal(limited.json.error.code, 'AGENT_RATE_LIMITED');
  for (let i = 0; i < 10; i++) assert.equal((await send(app, { method: 'POST', path: '/unknown', body: '{}' })).status, 404);
  assert.equal((await send(app, { method: 'POST', path: '/unknown', body: '{}' })).status, 429);
  clock += 59_999; assert.equal((await send(app)).status, 429);
  clock++; assert.equal((await send(app)).status, 200);
  assert.equal((await send(app, { method: 'POST', path: '/unknown', body: '{}' })).status, 404);
  assert.equal(db.calls.length, 0);
});

test('per-key in-flight limit holds at two and releases after database failures and success', async () => {
  const pending: ((result: any) => void)[] = [];
  const db = database(() => new Promise(resolve => pending.push(resolve)));
  const { app } = appWith(db);
  const first = send(app, { path: '/branches' }), second = send(app, { path: '/branches' });
  await untilCalls(db, 2); await tick();
  assert.equal((await send(app, { path: '/branches' })).status, 429); assert.equal(db.calls.length, 2);
  pending[0]({ error: { message: 'private-sql-bind-value' }, data: null });
  const failed = await first;
  assert.equal(failed.status, 503); assert.equal(failed.json.error.code, 'DATA_UNAVAILABLE');
  assert.doesNotMatch(failed.text, /private-sql-bind-value/);
  const third = send(app, { path: '/branches' }); await untilCalls(db, 3); await tick();
  pending[2]({ data: [], error: null }); assert.equal((await third).status, 200);
  pending[1]({ data: [], error: null }); assert.equal((await second).status, 200);
  assert.equal((await send(app)).status, 200);
});

test('global in-flight limit is eight across credentials and returns capacity when a request settles', async () => {
  const pending: ((result: any) => void)[] = [];
  const db = database(() => new Promise(resolve => pending.push(resolve)));
  const tokens = Array.from({ length: 5 }, (_, i) => `icc_agent_${Buffer.alloc(32, 20 + i).toString('base64url')}`);
  const { app } = appWith(db, { credentials: JSON.stringify(tokens.map((value, i) => makeCredential(value, `fixture-${i}`))) });
  const requests: ReturnType<typeof send>[] = [];
  for (let i = 0; i < 4; i++) for (let n = 0; n < 2; n++) requests.push(send(app, { path: '/branches', auth: tokens[i] }));
  await untilCalls(db, 8); await tick();
  assert.equal((await send(app, { auth: tokens[4] })).status, 429);
  pending[0]({ data: [], error: null }); await requests[0];
  assert.equal((await send(app, { auth: tokens[4] })).status, 200);
  for (let i = 1; i < 8; i++) pending[i]({ data: [], error: null });
  assert.ok((await Promise.all(requests)).every(reply => reply.status === 200));
});

test('authorization and idempotency validation happen without database writes and release slots on errors', async () => {
  const db = database();
  const readOnly = appWith(db, { credentials: JSON.stringify([makeCredential(token, 'fixture-agent', { scopes: ['inventory:read'] })]) });
  for (let i = 0; i < 3; i++) {
    const reply = await send(readOnly.app, { path: '/branches' });
    assert.equal(reply.status, 403); assert.equal(reply.json.error.code, 'INSUFFICIENT_SCOPE');
  }
  assert.equal(db.calls.length, 0);
  const { app } = appWith(db);
  const validKey = 'fixture-operation-1234';
  for (const headers of [[], [['Idempotency-Key', 'short']], [['Idempotency-Key', validKey], ['idempotency-key', validKey]]] as [string, string][][]) {
    const reply = await send(app, { method: 'POST', path: '/shifts', body: '{}', headers });
    assert.equal(reply.status, 400); assert.equal(reply.json.error.code, 'IDEMPOTENCY_KEY_REQUIRED');
  }
  assert.equal(db.calls.length, 0); assert.equal((await send(app)).status, 200);
});

test('allowlisted directory projection excludes sensitive DB columns even if upstream returned them', async () => {
  const db = database(() => ({ data: [{ id: 'fictional-user', username: 'fixture', full_name: 'Fictional Person', role: 'tutor', branchId: 'main',
    password: 'private-password-hash', email: 'private-email-value', scrc_url: 'private-file-url', teaching_rate: 999 }], error: null }));
  const { app } = appWith(db);
  const reply = await send(app, { path: '/users' });
  assert.equal(reply.status, 200); assert.equal(reply.json.data[0].id, 'fictional-user');
  assert.doesNotMatch(reply.text, /private-|password|email|scrc|teaching_rate/);
  assert.doesNotMatch(db.calls[0].columns || '', /password|email|scrc|teaching_rate/);
  assert.ok(db.calls[0].signal instanceof AbortSignal);
});

test('audit output contains only fixed metadata and logging exceptions cannot break confirmed responses', async () => {
  const { app, events } = appWith();
  await send(app, { path: '/me?api_key=private-query-secret', headers: [['X-Private', 'private-header-secret']] });
  await send(app, { method: 'POST', path: '/shifts', body: '{"private-body-secret":' });
  await send(app, { path: '/me', auth: 'private-invalid-token' });
  assert.equal(events.length, 3);
  const expected = ['event', 'requestId', 'agentId', 'method', 'operation', 'status', 'durationMs'].sort();
  for (const event of events) {
    assert.deepEqual(Object.keys(event).sort(), expected); assert.equal(event.event, 'agent_api');
    assert.ok(Number.isFinite(event.durationMs)); assert.ok(event.requestId);
  }
  assert.doesNotMatch(JSON.stringify(events), /private-|icc_agent_|tokenSha256|authorization|payload|body|headers/);
  const brokenAudit = appWith(database(), { audit: () => { throw Error('private audit failure'); } });
  assert.equal((await send(brokenAudit.app)).status, 200);
});

test('async personal-key authentication is awaited, bounded at eight and releases capacity after rejection without legacy-config fallback', async () => {
  const held: { resolve: (principal: any) => void; reject: (error: Error) => void }[] = [];
  const headers: unknown[] = [];
  let hold = true;
  const ownPrincipal = { id: 'personal-key', ownerId: 'owner-a', scopes: ['directory:read'], branchIds: ['main'], userIds: ['owner-a'] };
  const { app, db } = appWith(database(), { credentials: undefined, authenticate: async header => {
    headers.push(header);
    if (!hold) return ownPrincipal as any;
    return new Promise((resolve, reject) => held.push({ resolve, reject }));
  } });
  assert.equal((await send(app, { auth: null })).status, 401); assert.equal(headers.length, 0);
  const requests = Array.from({ length: 8 }, () => send(app));
  for (let i = 0; i < 30 && held.length < 8; i++) await tick();
  assert.equal(held.length, 8);
  const busy = await send(app);
  assert.equal(busy.status, 429); assert.equal(busy.json.error.code, 'AGENT_AUTH_BUSY'); assert.equal(busy.headers['retry-after'], '60');
  assert.equal(held.length, 8); assert.ok(headers.every(header => header === `Bearer ${token}`));
  held[0].reject(new Error('private authentication query detail'));
  const failed = await requests[0]; assert.equal(failed.status, 503); assert.doesNotMatch(failed.text, /private authentication/);
  hold = false;
  const succeeding = await send(app);
  assert.equal(succeeding.status, 200); assert.equal(succeeding.json.agent.ownerId, 'owner-a');
  // Settle one at a time: the independent per-key execution limit is still two.
  for (let i = 1; i < 8; i++) {
    held[i].resolve(ownPrincipal);
    assert.equal((await requests[i]).status, 200);
  }
  assert.equal(db.calls.length, 0);
});

test('discovery shows only callable methods for the effective personal key', async () => {
  const { app, db } = appWith(database(), { authenticate: () => ({
    id: 'personal-key', ownerId: 'tutor', scopes: ['courses:read', 'shifts:read', 'course-checkin:write'],
    branchIds: ['home'], userIds: ['tutor'],
  }) });
  const me = await send(app);
  const spec = (await send(app, { path: '/openapi.json' })).json.paths;
  assert.equal(spec['/me/shifts'].post, undefined);
  assert.equal(spec['/me/expenses'], undefined);
  assert.equal(spec['/account-requests'], undefined);
  assert.equal(spec['/exams/applications'], undefined);
  assert.equal(spec['/me/course-sessions/{id}/check-in'].put.operationId, 'checkInMyLesson');
  for (const operation of me.json.operations) {
    assert.equal(spec[operation.path][operation.method.toLowerCase()].operationId, operation.operationId);
  }
  assert.equal((await send(app, { path: '/me/expenses?claimId=1' })).status, 403);
  assert.equal((await send(app, { path: '/certificate-catalog' })).status, 403);
  assert.equal(db.calls.length, 0);
});

test('a Master profile does not advertise global actions under a narrow or missing read grant', async () => {
  const { app } = appWith(database(), { authenticate: () => ({
    id:'personal', ownerId:'owner', ownerRole:'master', branchIds:['hq'], userIds:['owner'],
    scopes:['courses-manage:read','courses-manage:write','expenses-review:write'],
    scopeGrants:{
      'courses-manage:read':{branchIds:['hq'],userIds:['owner']},
      'courses-manage:write':{branchIds:['*'],userIds:['*']},
      'expenses-review:write':{branchIds:['*'],userIds:['*']},
    },
  }) });
  const {json}=await send(app);
  assert.ok(!json.operations.some((op:{path:string})=>op.path.startsWith('/master/')));
});

test('delegated leave is discoverable only with an explicit personal Master leave and course-read grant', async () => {
  const path = '/master/courses/leave';
  const grant = { branchIds:['*'], userIds:['*'] };
  const body = JSON.stringify({courseId:'c',sessionId:'s',version:'a'.repeat(64),tutorId:'t',role:'main',confirm:true});
  for (const mode of ['admin','tutor','management-only','leave-only','valid'] as const) {
    const scopes: (typeof AGENT_SCOPES)[number][] = mode === 'management-only'
      ? ['courses-manage:read','courses-manage:write']
      : mode === 'leave-only' ? ['course-leave:write'] : ['courses-manage:read','course-leave:write'];
    const { app } = appWith(database(), { authenticate: () => ({
      id:'personal', ownerId:'owner', ownerRole:mode==='admin'||mode==='tutor'?mode:'master',
      branchIds:['hq'],userIds:['owner'],scopes,scopeGrants:Object.fromEntries(scopes.map(s=>[s,grant])),
    }) });
    const {json:schema} = await send(app,{path:'/openapi.json'});
    if (mode === 'valid') {
      assert.equal(schema.paths[path].put['x-required-scope'],'course-leave:write');
      assert.equal(schema.paths['/master/courses/apply'],undefined);
      assert.equal((await send(app,{method:'PUT',path:path+'?tutorId=other',body})).status,400);
    } else {
      assert.equal(schema.paths[path],undefined);
      assert.equal((await send(app,{method:'PUT',path,body})).status,403);
    }
  }
});

test('only opted-in personal Master/Admin keys discover a GET-only home ledger', async () => {
  const path = '/me/stock-ledger', grant = {branchIds:['home'], userIds:['owner']};
  for (const role of ['master','admin','tutor','trainee','inventory-only','legacy'] as const) {
    const ownerRole = role === 'inventory-only' || role === 'legacy' ? 'master' : role;
    const scope = role === 'inventory-only' ? 'inventory:read' : 'stock-ledger:read';
    const db = database(({table}) => ({ data: table === 'users' ? [{id:'owner',role:ownerRole,branchId:'home'}] : [] }));
    const { app } = appWith(db, {authenticate: () => ({
      id:'test', ownerId:role === 'legacy' ? undefined : 'owner', ownerRole,
      scopes:[scope], ...grant, scopeGrants:{[scope]:grant},
    })});
    const operation = (await send(app,{path:'/openapi.json'})).json.paths[path];
    const eligible = role === 'master' || role === 'admin';
    if (eligible) assert.deepEqual(Object.keys(operation), ['get']);
    else assert.equal(operation,undefined);
    assert.equal((await send(app,{path:path+'?movementId=demo'})).status, eligible ? 200 : 403);
    assert.equal((await send(app,{path:path+'?movementId=demo&branchId=other'})).status,403);
    assert.ok((await send(app,{path,method:'POST',body:'{}'})).status >= 400);
    assert.ok(db.calls.every(call => call.method === 'read'));
  }
});

const stockIntent = { action: 'restock', branchId: 'warehouse', itemId: 'material-1', quantity: 5, reason: 'Fixture delivery' };
const stockVersion = 'b'.repeat(64);
const stockKey = 'stock-router-fixture-0001';
function stockApp(scopes: string[] = ['inventory:read', 'stock-restock:write', 'stock-adjust:write'], ownerRole = 'master',
  behavior?: (mode: string, args: any, result: any) => any) {
  const calls: { name: string; mode: string; args: any }[] = [];
  const db = Object.assign(database(() => { throw Error('Stock routes may only use their transaction RPC.'); }), {
    rpc(name: string, payload: any) {
      const mode = payload.p_mode, args = payload.p_args;
      calls.push({ name, mode, args: structuredClone(args) });
      return { async abortSignal() {
        const { confirm: _confirm, idempotencyKey: _key, ...intent } = args;
        const after = args.action === 'restock' ? 10 + args.quantity : args.quantity;
        const state = { ...intent, branchName: 'Warehouse', itemName: 'Material', sku: 'MAT-1', beforeQuantity: 10,
          afterQuantity: after, change: after - 10, stockExists: true, version: stockVersion };
        const result = mode === 'plan' ? { ...state, plannedAt: '2026-12-02T03:00:00Z' }
          : { ...state, confirmed: true, replayed: mode === 'reconcile', idempotencyKey: args.idempotencyKey,
            movementId: 'movement-router-test', decidedAt: '2026-12-02T03:01:00Z' };
        return behavior ? behavior(mode, args, result) : { data: result, error: null };
      } };
    },
  });
  const grants = Object.fromEntries(scopes.map(scope => [scope, { branchIds: ['*'], userIds: ['*'] }]));
  return { ...appWith(db, { authenticate: () => ({ id: 'fixture-personal-key', ownerId: 'master-fixture', ownerRole,
    branchIds: ['home'], userIds: ['master-fixture'], scopes: scopes as any, scopeGrants: grants }) }), calls };
}

test('Master stock routes preview without a key and apply one exact confirmed intent with a single header', async () => {
  const { app, calls, events } = stockApp();
  const plan = await send(app, { method: 'POST', path: '/master/stock/plan', body: JSON.stringify(stockIntent) });
  assert.equal(plan.status, 200); assert.equal(plan.json.afterQuantity, 15); assert.equal(plan.json.confirmed, undefined);
  assert.equal(plan.headers['cache-control'], 'no-store'); assert.equal(plan.json.version, stockVersion);
  const applied = await send(app, { method: 'POST', path: '/master/stock/apply',
    body: JSON.stringify({ ...stockIntent, version: plan.json.version, confirm: true }), headers: [['Idempotency-Key', stockKey]] });
  assert.equal(applied.status, 200); assert.equal(applied.json.confirmed, true); assert.equal(applied.json.replayed, false);
  assert.equal(applied.json.idempotencyKey, stockKey); assert.equal(applied.json.movementId, 'movement-router-test');
  assert.deepEqual(calls.map(call => call.mode), ['plan', 'apply']);
  assert.equal(calls[1].args.idempotencyKey, stockKey);
  const logged = JSON.stringify(events);
  assert.doesNotMatch(logged, /Fixture delivery|stock-router-fixture|material-1|warehouse/);
});

test('stock route rejects missing/duplicate idempotency, query fields and unsupported methods before any RPC', async () => {
  const { app, calls } = stockApp();
  const body = JSON.stringify({ ...stockIntent, version: stockVersion, confirm: true });
  for (const headers of [[], [['Idempotency-Key', stockKey], ['idempotency-key', stockKey]], [['Idempotency-Key', 'bad']]] as [string, string][][]) {
    const response = await send(app, { method: 'POST', path: '/master/stock/apply', body, headers });
    assert.equal(response.status, 400); assert.equal(response.json.error.code, 'IDEMPOTENCY_KEY_REQUIRED');
  }
  assert.equal((await send(app, { method: 'POST', path: '/master/stock/plan?branchId=other', body: JSON.stringify(stockIntent) })).status, 400);
  assert.equal((await send(app, { method: 'PUT', path: '/master/stock/apply', body })).status, 404);
  assert.equal((await send(app, { path: '/master/stock/plan' })).status, 404);
  assert.equal(calls.length, 0);
});

test('stock discovery exposes only the selected action and requires both inventory and matching personal Master grant', async () => {
  const both = stockApp();
  const identity = (await send(both.app, { path: '/me' })).json;
  for (const operation of identity.operations.filter((entry: any) => entry.path.startsWith('/master/stock/'))) {
    assert.deepEqual(operation.requiredScopes, ['inventory:read']);
    assert.deepEqual(operation.requiredAnyScope, ['stock-restock:write', 'stock-adjust:write']);
    assert.deepEqual(operation.allowedActions, ['restock', 'adjust']);
  }
  for (const action of ['restock', 'adjust']) {
    const { app, calls } = stockApp(['inventory:read', `stock-${action}:write`]);
    const schema = (await send(app, { path: '/openapi.json' })).json;
    assert.equal(schema.info.version, '1.8.0');
    for (const path of ['/master/stock/plan', '/master/stock/apply']) {
      assert.deepEqual(Object.keys(schema.paths[path]), ['post']);
      const operation = schema.paths[path].post;
      assert.deepEqual(operation['x-allowed-actions'], [action]);
      const variants = operation.requestBody.content['application/json'].schema.oneOf;
      assert.equal(variants.length, 1); assert.equal(variants[0].properties.action.const, action);
    }
    const operation = (await send(app, { path: '/me' })).json.operations.find((entry: any) => entry.path === '/master/stock/apply');
    assert.deepEqual(operation.requiredScopes, ['inventory:read', `stock-${action}:write`]);
    assert.deepEqual(operation.requiredAnyScope, [`stock-${action}:write`]);
    assert.deepEqual(operation.allowedActions, [action]);
    const other = action === 'restock' ? 'adjust' : 'restock';
    const response = await send(app, { method: 'POST', path: '/master/stock/plan', body: JSON.stringify({ ...stockIntent, action: other }) });
    assert.equal(response.status, 403); assert.equal(calls.length, 0);
  }
  for (const [scopes, role] of [
    [['inventory:read'], 'master'], [['stock-restock:write'], 'master'],
    [['inventory:read', 'stock-restock:write'], 'admin'], [['inventory:read', 'stock-restock:write'], 'tutor'],
  ] as [string[], string][]) {
    const { app, calls } = stockApp(scopes, role);
    const schema = (await send(app, { path: '/openapi.json' })).json;
    assert.equal(schema.paths['/master/stock/plan'], undefined); assert.equal(schema.paths['/master/stock/apply'], undefined);
    const response = await send(app, { method: 'POST', path: '/master/stock/plan', body: JSON.stringify(stockIntent) });
    assert.equal(response.status, 403); assert.equal(calls.length, 0);
  }
});

test('stock API reconciles lost responses and never returns success or database details for an unconfirmed write', async () => {
  for (const recovered of [true, false]) {
    const { app, calls } = stockApp(undefined, 'master', (mode, _args, result) => {
      if (mode === 'apply') throw Error('private database credentials and business values');
      return recovered ? { data: result } : { error: { message: 'private SQL statement' } };
    });
    const response = await send(app, { method: 'POST', path: '/master/stock/apply',
      body: JSON.stringify({ ...stockIntent, version: stockVersion, confirm: true }), headers: [['Idempotency-Key', stockKey]] });
    assert.equal(response.status, recovered ? 200 : 503);
    if (recovered) { assert.equal(response.json.confirmed, true); assert.equal(response.json.replayed, true); }
    else { assert.equal(response.json.confirmed, undefined); assert.equal(response.json.error.code, 'STOCK_OPERATION_UNCONFIRMED'); }
    assert.ok(response.json.requestId); assert.doesNotMatch(response.text, /private|credentials|SQL statement/);
    assert.deepEqual(calls.map(call => call.mode), ['apply', 'reconcile']);
  }
});

test('receipt upload requires user consent, strips metadata and returns no expense or provider credentials', async () => {
  const { default: sharp } = await import('sharp');
  const bytes = await sharp({ create: { width: 4, height: 2, channels: 3, background: 'blue' } })
    .withMetadata({ orientation: 6 })
    .jpeg()
    .toBuffer();
  const owner = { id: 't1', role: 'tutor', username: 'fixture', branchId: 'local' };
  const db = database(() => ({ data: [owner], error: null }));
  let sent = 0;
  const { app, events } = appWith(db, {
    authenticate: () => ({
      id: 'key',
      ownerId: owner.id,
      ownerRole: owner.role,
      userIds: [owner.id],
      branchIds: ['local'],
      scopes: ['expenses:write'],
    }),
    imgBBKey: 'fixture-secret',
    imageFetcher: async (url, init) => {
      sent++;
      assert.equal(String(url), 'https://api.imgbb.com/1/upload');
      const form = init!.body as FormData;
      assert.equal(form.get('key'), 'fixture-secret');
      const file = form.get('image') as File;
      const meta = await sharp(Buffer.from(await file.arrayBuffer())).metadata();
      assert.equal(meta.width, 2);
      assert.equal(meta.height, 4);
      assert.equal(meta.exif, undefined);
      return Response.json({
        success: true,
        data: { url: 'https://i.ibb.co/demo/photo.jpg', delete_url: 'private-delete-link' },
      });
    },
  });
  const req: RequestOptions = {
    path: '/me/expenses/receipt-upload',
    method: 'POST',
    body: bytes,
    mime: 'image/jpeg',
    headers: [['Idempotency-Key', 'synthetic-request-001']],
  };
  assert.equal((await send(app, req)).status, 400);
  req.headers!.push(['X-Confirm-ImgBB', 'public']);
  assert.equal(
    (await send(app, { ...req, path: '/course-sessions/s1/photo-upload?tutorId=t1' })).status,
    403,
  );
  assert.equal((await send(app, { ...req, mime: 'image/png' })).status, 422);
  assert.equal(sent, 0);
  const first = await send(app, req);
  assert.equal(first.status, 201, first.text);
  assert.equal(first.json.uploaded, true);
  assert.equal(first.json.submitted, false);
  assert.equal(first.json.url, 'https://i.ibb.co/demo/photo.jpg');
  assert.ok((await send(app, req)).json.replayed);
  assert.equal((await send(app, { ...req, body: bytes.subarray(1) })).status, 409);
  owner.branchId = 'other';
  assert.equal((await send(app, req)).status, 403);
  assert.equal(sent, 1);
  assert.ok(db.calls.every((call) => call.method === 'read' && call.table === 'users'));
  assert.doesNotMatch(first.text + JSON.stringify(events), /fixture-secret|private-delete-link/);
  assert.doesNotMatch(JSON.stringify(events), /photo.jpg/);
});

test('lesson uploads need live assignment and a separate confirmed update to publish the photo', async () => {
  const { default: sharp } = await import('sharp');
  const bytes = await sharp({ create: { width: 2, height: 2, channels: 3, background: 'blue' } })
    .webp()
    .toBuffer();
  const owner = { id: 't1', role: 'tutor', username: 'fixture', branchId: 'local' };
  const session = {
    id: 's1',
    course_id: 'c1',
    main_tutor_id: 't2',
    main_tutor_status: 'assigned',
    assistant_tutor_id: null,
    assistant_tutor_status: null,
    assistant_tutors: [],
    progress_note: 'old',
    progress_photos: ['https://example.test/existing.jpg'],
    is_checked_in: false,
  };
  const db = database((call) => {
    if (call.table === 'users') return { data: [owner], error: null };
    assert.equal(call.table, 'school_course_sessions');
    if (call.method === 'update') Object.assign(session, call.payload);
    return { data: [structuredClone(session)], error: null };
  });
  let sent = 0;
  const { app } = appWith(db, {
    authenticate: () => ({
      id: 'key',
      ownerId: 't1',
      ownerRole: 'tutor',
      userIds: ['t1'],
      branchIds: ['local'],
      scopes: ['progress:write'],
    }),
    imgBBKey: 'fixture',
    imageFetcher: async () => {
      sent++;
      return Response.json({ success: true, data: { url: 'https://i.ibb.co/demo/photo.webp' } });
    },
  });
  const req: RequestOptions = {
    path: '/course-sessions/s1/photo-upload?tutorId=t1',
    method: 'POST',
    body: bytes,
    mime: 'image/webp',
    headers: [
      ['Idempotency-Key', 'synthetic-request-002'],
      ['X-Confirm-ImgBB', 'public'],
    ],
  };
  assert.equal((await send(app, req)).status, 403);
  assert.equal(sent, 0);
  session.main_tutor_id = 't1';
  const first = await send(app, req);
  assert.equal(first.status, 201, first.text);
  assert.equal(session.progress_photos.length, 1);
  const put = (confirmPublicSharing: boolean) =>
    send(app, {
      method: 'PUT',
      path: '/course-sessions/s1/progress',
      body: JSON.stringify({
        tutorId: 't1',
        expectedProgressNote: 'old',
        progressNote: 'new',
        appendPhotos: [first.json.url],
        confirmPublicSharing,
      }),
    });
  assert.equal((await put(false)).status, 400);
  const result = await put(true);
  assert.equal(result.status, 200, result.text);
  assert.equal(result.json.confirmed, true);
  assert.equal((await put(true)).json.replayed, true);
  assert.deepEqual(session.progress_photos, ['https://example.test/existing.jpg', first.json.url]);
  assert.equal(session.is_checked_in, false);
  assert.equal(sent, 1);
});

test('confirmed claim hands back a private PDF through a separate, retryable GET', async () => {
  const owner = { id: 't1', username:'fixture', role:'tutor', branchId:'local' };
  let claim: unknown, prints=0;
  const db=database(call=>{
    if(call.table==='users') return {data:[owner],error:null};
    if(call.table==='branches')return {data:[{id:'local',name:'分校'}],error:null};
    assert.equal(call.table,'expense_claims');
    if(call.method==='insert')claim=call.payload;
    return {data:claim ? [claim] : [],error:null};
  });
  const {app}=appWith(db,{
    authenticate:()=>({id:'key',ownerId:'t1',ownerRole:'tutor',userIds:['t1'],branchIds:['local'],scopes:['expenses:write']}),
    renderVoucher:async row=>{
      assert.equal(row.status,'pending');
      if(!prints++) throw new Error('printer busy');
      return {bytes:Buffer.from('%PDF-1.4\n%%EOF'),embedded:false};
    },
  });
  const headers:[string,string][]=[['Idempotency-Key','test-print-expense-001']];
  const result=await send(app,{method:'POST',path:'/me/expenses',headers,body:JSON.stringify({
    title:'車票',amount:12,category:'交通費',receiptType:'physical',receiptUrl:'https://i.ibb.co/demo/photo.jpg',
  })});
  assert.equal(result.status,201,result.text);
  assert.ok(result.json.confirmed);
  const {path}=result.json.pdf;
  assert.equal((await send(app,{path})).status,400);
  assert.equal((await send(app,{path,headers})).status,503);
  const pdf=await send(app,{path,headers});
  assert.equal(pdf.status,200,pdf.text);
  assert.equal(pdf.headers['cache-control'],'no-store');
  assert.equal(pdf.headers['content-type'],'application/pdf');
  assert.equal(pdf.headers['x-receipt-image'],'unavailable');
  assert.ok(pdf.text.startsWith('%PDF-'));
  assert.equal(db.calls.filter(call=>call.method==='insert').length,1);
});
