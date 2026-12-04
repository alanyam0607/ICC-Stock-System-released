import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { IncomingMessage, ServerResponse } from 'node:http';
import { Duplex } from 'node:stream';
import type { Socket } from 'node:net';
import express from 'express';
import { createPortalRouter, portalMasterMiddleware, portalScheduleMiddleware } from '../lib/portalApi';
import { AgentApiError } from '../lib/agentTypes';

const origin = 'https://portal.icancode.app', base = '/api/portal/v1';
const safeUser = { id: 'self', username: 'fictional', role: 'tutor', branchId: 'main' };
function fixture(production = true, publicCourse?: Parameters<typeof createPortalRouter>[0]['publicCourse']) {
  const state = { user: { ...safeUser }, defaultPassword: false, authError: null as Error | null, accountError: null as Error | null,
    calls: [] as any[], data: [] as any[], hold: null as null | (() => Promise<void>) };
  const result = () => ({ user: { ...state.user }, requiresPasswordChange: state.defaultPassword, token: 'private-cookie-token', expiresAt: '2026-12-02T00:00:00Z', rawUser: { password: 'private-password' } });
  const auth: any = {
    rateIdentity(token:string) { if (token!=='private-cookie-token') throw new AgentApiError(401,'INVALID_SESSION','Sign in again.');return 'fixture'; },
    async login(body: any) { state.calls.push(['login', body]); if (state.authError) throw state.authError; await state.hold?.(); return result(); },
    async authenticate(token: string) {
      state.calls.push(['authenticate', token]); if (state.authError) throw state.authError;
      if (token !== 'private-cookie-token') throw new AgentApiError(401, 'PORTAL_AUTH_REQUIRED', 'Sign in again.');
      return result();
    },
    async changePassword(token: string, body: any) { await auth.authenticate(token); state.calls.push(['password', body]); state.defaultPassword = false; return result(); },
  };
  const accounts: any = {};
  for (const name of ['list', 'mutate', 'invite', 'register', 'publicCourseUsers']) accounts[name] = async (...args: any[]) => {
    state.calls.push([name, ...args]); if (state.accountError) throw state.accountError;
    if (name === 'register') return { user: safeUser };
    if (name === 'invite') return { invite: { role: 'tutor', branch_id: 'main' }, branch: { id: 'main' } };
    if (name === 'publicCourseUsers') return { users: [] };
    return state.data;
  };
  const app = express();
  app.use(base, createPortalRouter({ auth, accounts, production, publicCourse,
    business: { invalidate() {}, async handle(req,res,table,cookie) {
      assert.equal(cookie,'private-cookie-token');
      state.calls.push(['business', table, req.body]);res.json([{id:'confirmed'}]);
    }}, rateLimitConfig: { readPerMinute: 120, writePerMinute: 30, maxClients: 10_000, trustRailwayEdge: false } }));
  app.use('/legacy', portalMasterMiddleware(auth, production), (_req, res) => res.json({ confirmed: true }));
  app.post('/schedule', portalScheduleMiddleware(auth, production, ['https://portal-icancode-preview.up.railway.app']),
    (_req, res) => res.json({ branch: res.locals.scheduleUser.branchId }));
  app.use((_req, res) => res.type('html').send('<html>SPA fallback</html>'));
  return { app, state };
}
type Request = { path?: string; method?: string; body?: string; cookie?: string | null; origin?: string | null; headers?: [string, string][]; absolute?: boolean };
async function send(app: express.Express, options: Request = {}) {
  const { path = '/auth/session', method = 'GET', body, cookie = '__Host-icc_portal=private-cookie-token', origin: requestOrigin = origin, headers = [], absolute = false } = options;
  const chunks: Buffer[] = [];
  const socket = new Duplex({ read() {}, write(chunk, _encoding, callback) { chunks.push(Buffer.from(chunk)); callback(); } });
  Object.defineProperty(socket, 'remoteAddress', { value: '127.0.0.1' });
  const req = new IncomingMessage(socket as Socket); req.method = method; req.url = absolute ? path : `${base}${path}`;
  const pairs: [string, string][] = [...(cookie === null ? [] : [['Cookie', cookie] as [string, string]]),
    ...(requestOrigin === null ? [] : [['Origin', requestOrigin] as [string, string]]),
    ...(body === undefined ? [] : [['Content-Type', 'application/json'], ['Content-Length', String(Buffer.byteLength(body))]] as [string, string][]), ...headers];
  req.rawHeaders = pairs.flat(); req.headers = {};
  for (const [key, value] of pairs) if (!Object.hasOwn(req.headers, key.toLowerCase())) req.headers[key.toLowerCase()] = value;
  const res = new ServerResponse(req); res.assignSocket(socket as Socket); const done = once(res, 'finish');
  try {
    (app as any).handle(req, res); if (body !== undefined) req.push(Buffer.from(body)); req.complete = true; req.push(null); await done;
    const text = Buffer.concat(chunks).toString().split('\r\n\r\n').slice(1).join('\r\n\r\n');
    return { status: res.statusCode, headers: res.getHeaders(), text, json: text ? JSON.parse(text) : null };
  } finally { socket.destroy(); }
}

test('manual schedules accept verified branch admins on both hosts without granting Master controls', async () => {
  const { app, state } = fixture();
  const options = { path: '/schedule', method: 'POST', absolute: true };
  state.user.role = 'admin';
  for (const host of [origin, 'https://portal-icancode-preview.up.railway.app']) {
    const result = await send(app, { ...options, origin: host });
    assert.equal(result.status, 200);
    assert.deepEqual(result.json, { branch: 'main' });
  }
  assert.equal((await send(app, { ...options, path: '/legacy' })).status, 403);
  assert.equal((await send(app, { ...options, origin: null })).status, 403);
  assert.equal((await send(app, { ...options, cookie: null })).status, 401);
  state.defaultPassword = true;
  assert.equal((await send(app, options)).status, 403);
  state.defaultPassword = false;
  for (const role of ['tutor', 'trainee', 'terminal', 'resigned']) {
    state.user.role = role;
    assert.equal((await send(app, options)).status, 403);
  }
  state.user.role = 'master';
  assert.equal((await send(app, options)).status, 200);
});

test('production login uses secure host-only HttpOnly SameSite cookie and never serializes token or raw password', async () => {
  const f = fixture(), reply = await send(f.app, { method: 'POST', path: '/auth/login', cookie: null, body: '{"username":"fictional","password":"input-private"}' });
  assert.equal(reply.status, 200);
  assert.deepEqual(Object.keys(reply.json).sort(), ['user', 'requiresPasswordChange', 'expiresAt'].sort());
  assert.doesNotMatch(reply.text, /private-cookie|private-password|input-private|rawUser/);
  const cookie = String(reply.headers['set-cookie']);
  for (const flag of ['__Host-icc_portal=', 'Path=/', 'HttpOnly', 'Secure', 'SameSite=Strict', 'Max-Age=43200']) assert.ok(cookie.includes(flag));
  assert.doesNotMatch(cookie, /Domain=/); assert.equal(reply.headers['cache-control'], 'no-store');
  const local = fixture(false), localReply = await send(local.app, { method: 'POST', path: '/auth/login', cookie: null, origin: 'http://127.0.0.1:5173', body: '{}' });
  assert.match(String(localReply.headers['set-cookie']), /icc_portal_dev=/); assert.doesNotMatch(String(localReply.headers['set-cookie']), /; Secure/);
});

test('CSRF denies missing/unlisted origins before any mutation, login or logout; logout expires only its cookie', async () => {
  const f = fixture();
  for (const path of ['/auth/login', '/auth/password', '/auth/logout', '/register', '/data/users']) for (const requestOrigin of [null, 'https://evil.example.test', 'null']) {
    assert.equal((await send(f.app, { path, method: 'POST', body: '{}', origin: requestOrigin })).status, 403);
  }
  assert.equal(f.state.calls.length, 0);
  const logout = await send(f.app, { path: '/auth/logout', method: 'POST' });
  assert.equal(logout.status, 200); assert.equal(logout.json.success, true);
  assert.match(String(logout.headers['set-cookie']), /__Host-icc_portal=;/); assert.match(String(logout.headers['set-cookie']), /Expires=Thu, 01 Jan 1970/);
});

test('cookie identity is fresh, duplicated or missing cookie rejected and caller body/query cannot supply actor role', async () => {
  const f = fixture();
  for (const cookie of [null, 'user_session=master', '__Host-icc_portal=one; __Host-icc_portal=two', '__Host-icc_portal=wrong']) {
    assert.equal((await send(f.app, { path: '/data/users', cookie })).status, 401);
  }
  assert.equal(f.state.calls.some(c => c[0] === 'list'), false);
  f.state.user.role = 'admin';
  const read = await send(f.app, { path: '/data/users?role=eq.master' }); assert.equal(read.status, 200);
  const listed = f.state.calls.find(c => c[0] === 'list'); assert.equal(listed[2].user.role, 'admin'); assert.equal(listed[2].user.id, 'self');
  assert.equal((await send(f.app, { path: '/auth/session' })).json.user.role, 'admin');
  assert.equal((await send(f.app, { path: '/data/branches', cookie: null })).status, 200);
});

test('default-password session permits session display and own password change but blocks protected data operations', async () => {
  const f = fixture(); f.state.defaultPassword = true;
  assert.equal((await send(f.app)).json.requiresPasswordChange, true);
  for (const request of [{ path: '/data/users' }, { path: '/data/tutor_invites' }, { path: '/data/users?id=eq.self', method: 'PATCH', body: '{}' }]) {
    const reply = await send(f.app, request); assert.equal(reply.status, 403); assert.equal(reply.json.code, 'PASSWORD_CHANGE_REQUIRED');
  }
  assert.equal(f.state.calls.some(c => ['list', 'mutate'].includes(c[0])), false);
  const changed = await send(f.app, { path: '/auth/password', method: 'POST', body: '{"oldPassword":"icancode","newPassword":"new pass"}' });
  assert.equal(changed.status, 200); assert.equal(changed.json.requiresPasswordChange, false);
  assert.equal((await send(f.app, { path: '/data/users' })).status, 200);
});

test('account gateway table allowlist, explicit error statuses and representation behavior never fall through to SPA', async () => {
  const f = fixture();
  for (const path of ['/data/unlisted_table', '/data/users/extra', '/auth/LOGIN', '/auth/login/', '/unknown']) {
    const reply = await send(f.app, { path, method: 'POST', body: '{}' }); assert.equal(reply.status, 404); assert.doesNotMatch(reply.text, /SPA fallback/);
  }
  f.state.accountError = new AgentApiError(409, 'ACCOUNT_CHANGED', 'Read again.');
  assert.equal((await send(f.app, { path: '/data/users?id=eq.self', method: 'PATCH', body: '{}' })).status, 409);
  f.state.accountError = new Error('private SQL request password');
  const failed = await send(f.app, { path: '/data/users', method: 'POST', body: '{}' }); assert.equal(failed.status, 503); assert.doesNotMatch(failed.text, /private SQL|password/);
  f.state.accountError = null; f.state.data = [{ id: 'new' }];
  assert.equal((await send(f.app, { path: '/data/users', method: 'POST', body: '{}' })).status, 204);
  const represented = await send(f.app, { path: '/data/users', method: 'POST', body: '{}', headers: [['Prefer', 'return=representation']] });
  assert.equal(represented.status, 201); assert.deepEqual(represented.json, [{ id: 'new' }]);
  const single = await send(f.app, { path: '/data/users', headers: [['Accept', 'application/vnd.pgrst.object+json']] }); assert.deepEqual(single.json, { id: 'new' });
  f.state.data = []; assert.equal((await send(f.app, { path: '/data/users', headers: [['Accept', 'application/vnd.pgrst.object+json']] })).status, 406);
});

test('JSON parsing enforces 32KB and sanitized errors before account or password actions', async () => {
  const f = fixture();
  for (const body of ['{"private-input":', 'null', '"scalar"']) assert.equal((await send(f.app, { method: 'POST', path: '/auth/password', body })).status, 400);
  assert.equal((await send(f.app, { method: 'POST', path: '/auth/password', body: JSON.stringify({ note: 'x'.repeat(32768) }) })).status, 413);
  assert.equal(f.state.calls.length, 0);
});

test('login rate budget and global async capacity are enforced without extending success to failures', async () => {
  const f = fixture(); f.state.authError = new AgentApiError(401, 'PORTAL_AUTH_REQUIRED', 'Sign in again.');
  for (let i = 0; i < 10; i++) assert.equal((await send(f.app, { path: '/auth/login', method: 'POST', body: '{}' })).status, 401);
  const limited = await send(f.app, { path: '/auth/login', method: 'POST', body: '{}' }); assert.equal(limited.status, 429); assert.equal(limited.headers['retry-after'], '60');
  const busy = fixture(), pending: (() => void)[] = [];
  busy.state.hold = () => new Promise<void>(resolve => pending.push(resolve));
  const requests = Array.from({ length: 8 }, () => send(busy.app, { path: '/auth/login', method: 'POST', body: '{}' }));
  for (let i = 0; i < 30 && pending.length < 8; i++) await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(pending.length, 8); assert.equal((await send(busy.app)).status, 429);
  pending.forEach(resolve => resolve()); assert.ok((await Promise.all(requests)).every(reply => reply.status === 200));
  assert.equal((await send(busy.app)).status, 200);
});

test('legacy mail/settings middleware requires fresh non-default master and sanitizes unexpected authentication errors', async () => {
  const f = fixture();
  assert.equal((await send(f.app, { path: '/legacy', absolute: true })).status, 403);
  f.state.user.role = 'master'; assert.equal((await send(f.app, { path: '/legacy', absolute: true })).status, 200);
  f.state.defaultPassword = true; assert.equal((await send(f.app, { path: '/legacy', absolute: true })).status, 403);
  f.state.defaultPassword = false;
  assert.equal((await send(f.app, { path: '/legacy', absolute: true, method: 'POST', origin: null })).status, 403);
  f.state.authError = new Error('private upstream authentication SQL');
  const failed = await send(f.app, { path: '/legacy', absolute: true }); assert.equal(failed.status, 503); assert.doesNotMatch(failed.text, /private upstream|SQL/);
});

test('business requests need a signed Portal session, including writes and head requests', async () => {
 const f=fixture();
 for(const path of ['/data/attendance_logs','/data/stocks','/data/expense_claims']) {
   for(const cookie of [null,'__Host-icc_portal=unverified']){
     for(const method of ['GET','HEAD','POST']) {
       assert.equal((await send(f.app,{path,cookie,method,body:method==='POST'?'{}':undefined})).status,401);
     }
   }
 }
 assert.equal(f.state.calls.length,0);
 const body=JSON.stringify({note:'A'.repeat(40000)});
 assert.equal((await send(f.app,{path:'/data/stock_movements',method:'POST',body,origin:null})).status,403);
 const res=await send(f.app,{path:'/data/stock_movements',method:'POST',body});
 assert.equal(res.status,200); assert.equal(f.state.calls[0][2].note.length,40000);
 assert.doesNotMatch(res.text,/token/);
});

test('public document route is explicit, unauthenticated and never cacheable', async () => {
  const ref='1'.repeat(64);
  const f=fixture(true, {
    read: async () => { throw Error('unexpected'); },
    users: async () => { throw Error('unexpected'); },
    document: async (course,lesson,key) => {
      assert.deepEqual([course,lesson,key],['c1','s1',ref]);
      return {url:'https://example.test/doc'};
    },
  });
  const path='/public-course-scrc?courseId=c1&sessionId=s1&ref='+ref;
  const reply=await send(f.app,{path,cookie:null,origin:null});
  assert.equal(reply.status,200);
  assert.equal(reply.headers['cache-control'],'no-store');
  assert.equal(reply.headers['referrer-policy'],'no-referrer');
  assert.deepEqual(reply.json,{url:'https://example.test/doc'});
  assert.equal((await send(f.app,{path:path+'&userId=any',cookie:null})).status,400);
});
