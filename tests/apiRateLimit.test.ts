import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { once } from 'node:events';
import { IncomingMessage, ServerResponse } from 'node:http';
import { Duplex } from 'node:stream';
import type { Socket } from 'node:net';
import vm from 'node:vm';
import express from 'express';
import { transformSync } from 'esbuild';
import { apiRateLimitClientKey, createApiRateLimit, createApiRateLimiter, normalizeRateLimitAddress, readApiRateLimitConfig } from '../lib/apiRateLimit';

const config = (overrides = {}) => ({ readPerMinute: 2, writePerMinute: 1, maxClients: 100, trustRailwayEdge: false, ...overrides });
const request = (method = 'GET', address = '192.0.2.1', headers = {}) => ({ method, socket: { remoteAddress: address }, headers });

test('defaults and environment overrides are bounded; trust requires explicit Railway-only opt-in without a TCP proxy', () => {
  assert.deepEqual(readApiRateLimitConfig({}), { readPerMinute: 120, writePerMinute: 30, maxClients: 10000, trustRailwayEdge: false });
  const railway = { RAILWAY_SERVICE_ID: 'fixture-service', RAILWAY_ENVIRONMENT_ID: 'fixture-environment' };
  assert.equal(readApiRateLimitConfig(railway).trustRailwayEdge, false);
  assert.equal(readApiRateLimitConfig({ API_RATE_LIMIT_TRUST_RAILWAY_EDGE: 'true' }).trustRailwayEdge, false);
  assert.equal(readApiRateLimitConfig({ ...railway, API_RATE_LIMIT_TRUST_RAILWAY_EDGE: 'true' }).trustRailwayEdge, true);
  assert.equal(readApiRateLimitConfig({ ...railway, API_RATE_LIMIT_TRUST_RAILWAY_EDGE: 'true', RAILWAY_TCP_PROXY_DOMAIN: 'tcp.example' }).trustRailwayEdge, false);
  const custom = readApiRateLimitConfig({ API_RATE_LIMIT_GET_PER_MINUTE: '40', API_RATE_LIMIT_WRITE_PER_MINUTE: '8', API_RATE_LIMIT_MAX_CLIENTS: '50' });
  assert.equal(custom.readPerMinute, 40); assert.equal(custom.writePerMinute, 8); assert.equal(custom.maxClients, 50);
  for (const value of ['0', '-1', 'NaN', 'Infinity', '1.5', '100001', 'sensitive-invalid-value']) {
    assert.throws(() => readApiRateLimitConfig({ API_RATE_LIMIT_GET_PER_MINUTE: value }), error => {
      assert.ok(!String(error).includes(value === '0' ? 'value 0' : value)); return true;
    });
  }
  assert.throws(() => readApiRateLimitConfig({ API_RATE_LIMIT_MAX_CLIENTS: '50001' }));
  assert.throws(() => readApiRateLimitConfig({ API_RATE_LIMIT_TRUST_RAILWAY_EDGE: 'yes' }));
});

test('address normalization merges mapped IPv4 and canonical IPv6 /64 without accepting ports, lists or zones', () => {
  assert.equal(normalizeRateLimitAddress('::ffff:192.0.2.1'), '192.0.2.1');
  assert.equal(normalizeRateLimitAddress('::FFFF:c000:201'), '192.0.2.1');
  assert.equal(normalizeRateLimitAddress('2001:0DB8:0001:0002:0000:0000:0000:0001'), '2001:db8:1:2::/64');
  assert.equal(normalizeRateLimitAddress('2001:db8:1:2::ffff'), '2001:db8:1:2::/64');
  assert.notEqual(normalizeRateLimitAddress('2001:db8:1:3::1'), normalizeRateLimitAddress('2001:db8:1:2::1'));
  for (const value of ['192.0.2.1:1234', '192.0.2.1, 192.0.2.2', 'fe80::1%eth0', '[2001:db8::1]', 'invalid', '', ['192.0.2.1']]) {
    assert.equal(normalizeRateLimitAddress(value), null);
  }
});

test('local identity ignores spoofed forwarding headers; Railway accepts exactly one valid X-Real-IP', () => {
  const headers = { 'x-real-ip': '198.51.100.5', 'x-forwarded-for': '203.0.113.8', 'cf-connecting-ip': '203.0.113.9', forwarded: 'for=203.0.113.10' };
  assert.equal(apiRateLimitClientKey(request('GET', '192.0.2.1', headers), false), 'peer:192.0.2.1');
  assert.equal(apiRateLimitClientKey({ ...request('GET', '192.0.2.1', headers), rawHeaders: ['X-Real-IP', '198.51.100.5'] }, true), 'edge:198.51.100.5');
  for (const raw of ['198.51.100.5, 198.51.100.6', ['198.51.100.5'], undefined, 'bad']) {
    assert.equal(apiRateLimitClientKey(request('GET', '192.0.2.1', { ...headers, 'x-real-ip': raw }), true), 'peer:192.0.2.1');
  }
  const duplicate = { ...request('GET', '192.0.2.1', headers), rawHeaders: ['X-Real-IP', '198.51.100.5', 'x-ReAl-Ip', '198.51.100.6'] };
  assert.equal(apiRateLimitClientKey(duplicate, true), 'peer:192.0.2.1');
});

test('GET and HEAD share the read budget; all mutation verbs share a separate budget; OPTIONS is free', () => {
  const limiter = createApiRateLimit(config(), () => 0);
  assert.equal(limiter.consume(request('GET')).allowed, true);
  assert.equal(limiter.consume(request('HEAD')).allowed, true);
  assert.equal(limiter.consume(request('GET')).allowed, false);
  assert.equal(limiter.consume(request('POST')).allowed, true);
  for (const method of ['PATCH', 'DELETE', 'PUT']) assert.equal(limiter.consume(request(method)).allowed, false);
  for (let i = 0; i < 100; i++) assert.equal(limiter.consume(request('OPTIONS', '192.0.2.2')).allowed, true);
  assert.equal(limiter.clientCount, 1);
  assert.equal(limiter.consume(request('GET', '192.0.2.2')).allowed, true);
});

test('default budgets allow precisely 120 reads and 30 mutations before a short rejection', () => {
  const limiter = createApiRateLimit(readApiRateLimitConfig({}), () => 0);
  for (let i = 0; i < 120; i++) assert.equal(limiter.consume(request()).allowed, true);
  assert.deepEqual(limiter.consume(request()), { allowed: false, retryAfterSeconds: 60, reason: 'budget' });
  for (let i = 0; i < 30; i++) assert.equal(limiter.consume(request('POST')).allowed, true);
  assert.equal(limiter.consume(request('POST')).allowed, false);
});

test('a shared network regains access after 60 seconds; rejected traffic never extends the cooldown', () => {
  let now = 0; const limiter = createApiRateLimit(config({ readPerMinute: 1 }), () => now);
  assert.equal(limiter.consume(request()).allowed, true);
  now = 1000; assert.deepEqual(limiter.consume(request()), { allowed: false, retryAfterSeconds: 60, reason: 'budget' });
  for (now = 2000; now < 61000; now += 1000) assert.equal(limiter.consume(request()).allowed, false);
  now = 60500; assert.deepEqual(limiter.consume(request()), { allowed: false, retryAfterSeconds: 1, reason: 'budget' });
  now = 61000; assert.equal(limiter.consume(request()).allowed, true);
  now = 121000; assert.equal(limiter.consume(request()).allowed, true);
});

test('equivalent IPv4 and rotating IPv6 interface addresses cannot reset their network budget', () => {
  const limiter = createApiRateLimit(config({ readPerMinute: 1 }), () => 0);
  assert.equal(limiter.consume(request('GET', '192.0.2.1')).allowed, true);
  assert.equal(limiter.consume(request('GET', '::ffff:192.0.2.1')).allowed, false);
  assert.equal(limiter.consume(request('GET', '2001:db8:1:2::1')).allowed, true);
  assert.equal(limiter.consume(request('GET', '2001:0db8:0001:0002::99')).allowed, false);
});

test('memory capacity does not evict live blocked clients; idle entries expire without background timers', () => {
  let now = 0; const limiter = createApiRateLimit(config({ readPerMinute: 1, maxClients: 2 }), () => now);
  limiter.consume(request('GET', '192.0.2.1')); limiter.consume(request('GET', '192.0.2.2'));
  assert.deepEqual(limiter.consume(request('GET', '192.0.2.3')), { allowed: false, retryAfterSeconds: 60, reason: 'capacity' });
  assert.equal(limiter.clientCount, 2);
  assert.equal(limiter.consume(request('GET', '192.0.2.1')).allowed, false);
  now = 15 * 60000 + 1;
  assert.equal(limiter.consume(request('GET', '192.0.2.3')).allowed, true);
  assert.equal(limiter.clientCount, 1);
});

test('Express rejects before parsing JSON or invoking the route, with Retry-After and no-store; assets and OPTIONS bypass it', async () => {
  const app = express(); let writes = 0;
  app.use('/api', createApiRateLimiter(config({ readPerMinute: 1 }), () => 0));
  app.use(express.json({ limit: 32 }));
  app.post('/api/settings', (_req, res) => { writes++; res.json({ success: true }); });
  app.get('/api/settings', (_req, res) => res.json({ ok: true }));
  app.options('/api/settings', (_req, res) => res.sendStatus(204));
  app.get('/assets/example.js', (_req, res) => res.send('example'));
  // Real Express + Node HTTP streams, without opening a port or importing the production server.
  async function send(method: string, url: string, body?: string) {
    const chunks: Buffer[] = [];
    const socket = new Duplex({ read() {}, write(chunk, _encoding, callback) { chunks.push(Buffer.from(chunk)); callback(); } });
    Object.defineProperty(socket, 'remoteAddress', { value: '127.0.0.1' });
    const req = new IncomingMessage(socket as Socket); req.method = method; req.url = url;
    req.headers = { 'x-real-ip': '192.0.2.77', ...(body === undefined ? {} : { 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(body)) }) };
    const res = new ServerResponse(req); res.assignSocket(socket as Socket);
    const done = once(res, 'finish');
    try {
      (app as any).handle(req, res);
      if (body !== undefined) req.push(Buffer.from(body));
      req.push(null); await done;
      return { status: res.statusCode, headers: res.getHeaders(), body: Buffer.concat(chunks).toString().split('\r\n\r\n').slice(1).join('\r\n\r\n') };
    } finally { socket.destroy(); }
  }
  assert.equal((await send('POST', '/api/settings', '{}')).status, 200);
  const blocked = await send('POST', '/api/settings', '{invalid');
  assert.equal(blocked.status, 429); assert.equal(blocked.headers['retry-after'], '60'); assert.equal(blocked.headers['cache-control'], 'no-store');
  assert.equal(JSON.parse(blocked.body).code, 'API_RATE_LIMITED'); assert.equal(writes, 1);
  for (const path of ['/assets/example.js', '/assets/example.js']) assert.equal((await send('GET', path)).status, 200);
  assert.equal((await send('OPTIONS', '/api/settings')).status, 204);
  assert.equal((await send('GET', '/api/settings')).status, 200);
  assert.equal((await send('HEAD', '/api/settings')).status, 429);
  const source = readFileSync(new URL('../server.ts', import.meta.url), 'utf8');
  assert.ok(source.indexOf("app.use('/api', createApiRateLimiter") < source.indexOf('app.use(express.json'));
});

function settingsCallback(file: string, name: string, endMarker: string, reply: any) {
  const source = readFileSync(new URL(`../pages/${file}.tsx`, import.meta.url), 'utf8');
  const start = source.indexOf(`  const ${name} = useCallback(`), end = source.indexOf(endMarker, start);
  assert.ok(start >= 0 && end > start);
  const notifications: { message: string; type: string }[] = [];
  let calls = 0;
  const context: any = { useCallback: (callback: any) => callback, localStorage: { setItem() {} },
    isMaster: true, autoReminderEnabled: true, autoReminderDay: '1', autoReminderTime: '20:00',
    autoSchoolPayrollEnabled: true, autoSchoolPayrollDay: '28', autoSchoolPayrollTime: '20:00', customResendApiKey: '',
    notify: (message: string, type: string) => notifications.push({ message, type }),
    fetch: async () => { calls++; if (reply instanceof Error) throw reply; return reply; } };
  vm.createContext(context);
  vm.runInContext(transformSync(`${source.slice(start, end)}\nglobalThis.run = ${name};`, { loader: 'tsx' }).code, context);
  return { run: () => context.run(), notifications, calls: () => calls };
}

for (const [file, name, endMarker] of [
  ['TutorShifts', 'handleSaveAutoReminderSetting', '  // Helper to get grouped schedules'],
  ['SchoolCourses', 'handleSaveAutoSchoolPayrollSetting', '  // Compute tutors with payroll'],
]) {
  test(`${file} actual settings save never claims success or retries a 429, 500 or ambiguous transport failure`, async () => {
    for (const reply of [{ ok: false, status: 429, headers: { get: () => '27' } }, { ok: false, status: 500, headers: { get: () => null } }, new Error('connection lost')]) {
      const f = settingsCallback(file, name, endMarker, reply); await f.run();
      assert.equal(f.calls(), 1); assert.equal(f.notifications.length, 1); assert.equal(f.notifications[0].type, 'error');
      assert.doesNotMatch(f.notifications[0].message, /已成功|功能已關閉/);
      if (!(reply instanceof Error) && reply.status === 429) assert.match(f.notifications[0].message, /27 秒/);
    }
    const f = settingsCallback(file, name, endMarker, { ok: true, status: 200 }); await f.run();
    assert.equal(f.calls(), 1); assert.equal(f.notifications[0].type, 'success');
  });
}
