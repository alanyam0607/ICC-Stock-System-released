import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { IncomingMessage, ServerResponse } from 'node:http';
import { Duplex } from 'node:stream';
import type { Socket } from 'node:net';
import express from 'express';
import { createPortalAuth } from '../lib/portalAuth';
import { createPortalRouter } from '../lib/portalApi';
import {
  anonymizeIpPrefix,
  createPortalSessionStore,
  parseDeviceLabel,
  parseRefreshToken,
  sessionPolicyForRole,
} from '../lib/portalSessions';
import { createPortalWebAuthn, decodeBytea, encodeBytea, resolveWebAuthnContext } from '../lib/portalWebAuthn';
import { AgentApiError } from '../lib/agentTypes';

const SECRET = Buffer.alloc(32, 77).toString('base64url');
const ORIGIN_PROD = 'https://portal.icancode.app';
const ORIGIN_PREVIEW = 'https://portal-icancode-preview.up.railway.app';

type Row = Record<string, any>;

function createSessionFixture() {
  let now = Date.parse('2026-12-09T03:00:00Z');
  let nextSessionId = 1;
  let nextPasskeyId = 1;
  const revokedTicketUsers: string[] = [];

  const tables: Record<string, Row[]> = {
    branches: [{ id: 'main', type: 'main' }],
    users: [
      {
        id: 'u-tutor',
        username: 'tutor1',
        full_name: '陳導師',
        tutor_id: 'T001',
        role: 'tutor',
        branchId: 'main',
        email: 'tutor1@example.test',
        scrc_url: null,
        teaching_rate: 180,
        admin_rate: 120,
        password: 'strong-password-1',
      },
      {
        id: 'u-master',
        username: 'master1',
        full_name: '總校校長',
        tutor_id: 'M001',
        role: 'master',
        branchId: 'main',
        email: 'master@example.test',
        scrc_url: null,
        teaching_rate: 0,
        admin_rate: 0,
        password: 'master-password-1',
      },
    ],
    portal_sessions: [],
    portal_passkeys: [],
    portal_webauthn_challenges: [],
  };

  const database: any = {
    from(table: string) {
      assert.ok(Object.hasOwn(tables, table), `unexpected table ${table}`);
      const filters: Array<(row: Row) => boolean> = [];
      let op: 'select' | 'insert' | 'update' | 'delete' = 'select';
      let payload: any;
      let orderCol: string | null = null;
      let orderAsc = true;
      let rangeStart = 0;
      let rangeEnd = Infinity;
      let lim = Infinity;
      const q: any = {
        select() { return q; },
        eq(col: string, val: any) { filters.push((r) => r[col] === val); return q; },
        neq(col: string, val: any) { filters.push((r) => r[col] !== val); return q; },
        is(col: string, val: any) { filters.push((r) => (val === null ? r[col] == null : r[col] === val)); return q; },
        in(col: string, vals: any[]) { filters.push((r) => vals.includes(r[col])); return q; },
        gt(col: string, val: any) { filters.push((r) => String(r[col]) > String(val)); return q; },
        lt(col: string, val: any) { filters.push((r) => String(r[col]) < String(val)); return q; },
        order(col: string, opts?: { ascending?: boolean }) { orderCol = col; orderAsc = opts?.ascending !== false; return q; },
        range(from: number, to: number) { rangeStart = from; rangeEnd = to; return q; },
        limit(count: number) { lim = count; return q; },
        insert(rows: Row[]) { op = 'insert'; payload = rows; return q; },
        update(patch: Row) { op = 'update'; payload = patch; return q; },
        delete() { op = 'delete'; return q; },
        abortSignal() { return q; },
        then(resolve: any, reject: any) {
          return Promise.resolve().then(() => {
            const list = tables[table];
            if (op === 'insert') {
              const inserted = (payload as Row[]).map((raw) => {
                const row = structuredClone(raw);
                if (table === 'portal_sessions') row.id = nextSessionId++;
                if (table === 'portal_passkeys') row.id = nextPasskeyId++;
                list.push(row);
                return structuredClone(row);
              });
              return { data: inserted, error: null };
            }
            const matching = list.filter((row) => filters.every((fn) => fn(row)));
            if (op === 'update') {
              for (const row of matching) Object.assign(row, structuredClone(payload));
              return { data: matching.map((r) => structuredClone(r)), error: null };
            }
            if (op === 'delete') {
              const remaining = list.filter((row) => !matching.includes(row));
              tables[table] = remaining;
              return { data: matching.map((r) => structuredClone(r)), error: null };
            }
            let out = matching.slice();
            if (orderCol) {
              out.sort((a, b) => {
                const cmp = String(a[orderCol!] ?? '').localeCompare(String(b[orderCol!] ?? ''));
                return orderAsc ? cmp : -cmp;
              });
            }
            if (Number.isFinite(rangeEnd)) out = out.slice(rangeStart, rangeEnd + 1);
            if (Number.isFinite(lim)) out = out.slice(0, lim);
            return { data: out.map((r) => structuredClone(r)), error: null };
          }).then(resolve, reject);
        },
      };
      return q;
    },
    rpc(name: string, args: Record<string, any>) {
      const q: any = {
        abortSignal() { return q; },
        then(resolve: any, reject: any) {
          return Promise.resolve().then(() => {
            if (name === 'portal_revoke_user_tickets') {
              revokedTicketUsers.push(args.p_user_id);
              return { data: 1, error: null };
            }
            if (name === 'portal_consume_webauthn_challenge') {
              const nowIso = new Date(now).toISOString();
              const idx = tables.portal_webauthn_challenges.findIndex(
                (c) => c.challenge === args.p_challenge && c.purpose === args.p_purpose && c.rp_id === args.p_rp_id && c.expires_at >= nowIso,
              );
              if (idx === -1) return { data: [], error: null };
              const [hit] = tables.portal_webauthn_challenges.splice(idx, 1);
              return { data: [{ id: hit.id, user_id: hit.user_id, remember_me: hit.remember_me }], error: null };
            }
            if (name === 'portal_rotate_session') {
              const rec = tables.portal_sessions.find((s) => s.session_key === args.p_session_key);
              if (!rec) return { data: [{ outcome: 'not_found' }], error: null };
              if (rec.revoked_at) return { data: [{ outcome: 'revoked', session_key: rec.session_key, user_id: rec.user_id }], error: null };
              if (Date.parse(rec.idle_expires_at) <= now || Date.parse(rec.absolute_expires_at) <= now) {
                rec.revoked_at = new Date(now).toISOString();
                rec.revoke_reason = 'expired';
                return { data: [{ outcome: 'expired', session_key: rec.session_key, user_id: rec.user_id }], error: null };
              }
              if (args.p_expected_pw_fingerprint && rec.password_fingerprint !== args.p_expected_pw_fingerprint) {
                rec.revoked_at = new Date(now).toISOString();
                rec.revoke_reason = 'password_changed';
                return { data: [{ outcome: 'password_changed', session_key: rec.session_key, user_id: rec.user_id }], error: null };
              }
              if (rec.refresh_token_sha256 === args.p_presented_hash) {
                const nextIdleMs = Math.min(Date.parse(rec.absolute_expires_at), now + rec.idle_ttl_seconds * 1000);
                rec.prev_refresh_token_sha256 = rec.refresh_token_sha256;
                rec.prev_token_grace_until = new Date(now + (args.p_grace_seconds ?? 15) * 1000).toISOString();
                rec.refresh_token_sha256 = args.p_next_hash;
                rec.last_seen_at = new Date(now).toISOString();
                rec.idle_expires_at = new Date(nextIdleMs).toISOString();
                return {
                  data: [{
                    outcome: 'rotated',
                    session_key: rec.session_key,
                    user_id: rec.user_id,
                    auth_method: rec.auth_method,
                    is_persistent: rec.is_persistent,
                    idle_expires_at: rec.idle_expires_at,
                    absolute_expires_at: rec.absolute_expires_at,
                  }],
                  error: null,
                };
              }
              if (rec.prev_refresh_token_sha256 === args.p_presented_hash && rec.prev_token_grace_until && Date.parse(rec.prev_token_grace_until) >= now) {
                return {
                  data: [{
                    outcome: 'grace',
                    session_key: rec.session_key,
                    user_id: rec.user_id,
                    auth_method: rec.auth_method,
                    is_persistent: rec.is_persistent,
                    idle_expires_at: rec.idle_expires_at,
                    absolute_expires_at: rec.absolute_expires_at,
                  }],
                  error: null,
                };
              }
              rec.revoked_at = new Date(now).toISOString();
              rec.revoke_reason = 'token_reuse_detected';
              return { data: [{ outcome: 'reuse_detected', session_key: rec.session_key, user_id: rec.user_id }], error: null };
            }
            throw new Error(`Unknown RPC: ${name}`);
          }).then(resolve, reject);
        },
      };
      return q;
    },
  };

  const checkRef: { fn?: (sid: string, signal: AbortSignal) => Promise<boolean> } = {};
  const auth = createPortalAuth({
    database,
    signingSecret: SECRET,
    clock: () => now,
    isSessionActive: (sid, sig) => checkRef.fn ? checkRef.fn(sid, sig) : Promise.resolve(true),
  });
  const sessions = createPortalSessionStore({ database, auth, clock: () => now });
  checkRef.fn = sessions.isSessionActive;
  const allowedOrigins = new Set([ORIGIN_PROD, ORIGIN_PREVIEW]);
  const passkeys = createPortalWebAuthn({ database, auth, sessions, allowedOrigins, clock: () => now });

  const app = express();
  app.use('/api/portal/v1', createPortalRouter({
    auth,
    accounts: {} as any,
    sessions,
    passkeys,
    production: true,
    allowedOrigins: [ORIGIN_PROD, ORIGIN_PREVIEW],
    rateLimitConfig: { readPerMinute: 120, writePerMinute: 30, maxClients: 10_000, trustRailwayEdge: false },
  }));

  return {
    app,
    auth,
    sessions,
    passkeys,
    tables,
    revokedTicketUsers,
    advanceMs(ms: number) { now += ms; },
  };
}

async function sendReq(
  app: express.Express,
  options: { method?: string; path: string; origin?: string | null; cookies?: string[]; body?: unknown; userAgent?: string; referer?: string },
) {
  const chunks: Buffer[] = [];
  const socket = new Duplex({ read() {}, write(chunk, _enc, cb) { chunks.push(Buffer.from(chunk)); cb(); } });
  Object.defineProperty(socket, 'remoteAddress', { value: '203.0.113.42' });
  const req = new IncomingMessage(socket as Socket);
  req.method = options.method ?? 'GET';
  req.url = `/api/portal/v1${options.path}`;
  const rawBody = options.body !== undefined ? JSON.stringify(options.body) : undefined;
  const pairs: [string, string][] = [];
  if (options.cookies?.length) pairs.push(['Cookie', options.cookies.join('; ')]);
  if (options.origin !== null) pairs.push(['Origin', options.origin ?? ORIGIN_PREVIEW]);
  if (options.referer) pairs.push(['Referer', options.referer]);
  if (options.userAgent) pairs.push(['User-Agent', options.userAgent]);
  if (rawBody !== undefined) {
    pairs.push(['Content-Type', 'application/json']);
    pairs.push(['Content-Length', String(Buffer.byteLength(rawBody))]);
  }
  req.rawHeaders = pairs.flat();
  req.headers = {};
  for (const [k, v] of pairs) req.headers[k.toLowerCase()] = v;
  const res = new ServerResponse(req);
  res.assignSocket(socket as Socket);
  const done = once(res, 'finish');
  try {
    (app as any).handle(req, res);
    if (rawBody !== undefined) req.push(Buffer.from(rawBody));
    req.complete = true;
    req.push(null);
    await done;
    const text = Buffer.concat(chunks).toString().split('\r\n\r\n').slice(1).join('\r\n\r\n');
    const setCookies = ([] as string[]).concat((res.getHeader('set-cookie') as any) ?? []);
    return { status: res.statusCode, headers: res.getHeaders(), setCookies, json: text ? JSON.parse(text) : null };
  } finally {
    socket.destroy();
  }
}

function cookieMap(setCookies: string[]): Record<string, string> {
  const map: Record<string, string> = {};
  for (const line of setCookies) {
    const first = line.split(';')[0];
    const eq = first.indexOf('=');
    if (eq > 0) map[first.slice(0, eq)] = first.slice(eq + 1);
  }
  return map;
}

test('role-based session lifetime policy, UA parsing, IP anonymization, and bytea helpers follow spec', () => {
  // Unchecked shared device -> non-persistent 8h session cookie
  assert.deepEqual(sessionPolicyForRole('tutor', false), { isPersistent: false, idleSeconds: 8 * 3600, absoluteSeconds: 8 * 3600 });
  assert.deepEqual(sessionPolicyForRole('master', false), { isPersistent: false, idleSeconds: 8 * 3600, absoluteSeconds: 8 * 3600 });
  // Persistent tiered role lifetimes
  assert.deepEqual(sessionPolicyForRole('tutor', true), { isPersistent: true, idleSeconds: 30 * 86400, absoluteSeconds: 90 * 86400 });
  assert.deepEqual(sessionPolicyForRole('admin', true), { isPersistent: true, idleSeconds: 30 * 86400, absoluteSeconds: 90 * 86400 });
  assert.deepEqual(sessionPolicyForRole('master', true), { isPersistent: true, idleSeconds: 14 * 86400, absoluteSeconds: 30 * 86400 });
  assert.deepEqual(sessionPolicyForRole('terminal', true), { isPersistent: true, idleSeconds: 90 * 86400, absoluteSeconds: 180 * 86400 });

  assert.equal(parseDeviceLabel('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1'), 'iPhone · Safari');
  assert.equal(parseDeviceLabel('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Chrome/131.0.0.0 Safari/537.36'), 'Mac · Chrome');
  assert.equal(anonymizeIpPrefix('203.0.113.42'), '203.0.113.0/24');
  assert.equal(anonymizeIpPrefix('2001:db8:abcd:12:34:56:78:90'), '2001:db8:abcd:12::/64');

  const sampleBytes = new Uint8Array([0x01, 0xab, 0xff, 0x00, 0x42]);
  assert.deepEqual(decodeBytea(encodeBytea(sampleBytes)), sampleBytes);
  assert.equal(parseRefreshToken('invalid'), null);
});

test('Scheme B full lifecycle: dual cookies, transparent GET /auth/session auto-refresh, 15s grace window, reuse lockout, and remote revocation', async () => {
  const f = createSessionFixture();

  // 0. Legacy login omitting rememberMe (unchanged Production UI) preserves 12h v:1 cookie with zero 15m expiry regression
  const legacyLogin = await sendReq(f.app, {
    method: 'POST',
    path: '/auth/login',
    origin: ORIGIN_PROD,
    body: { username: 'tutor1', password: 'strong-password-1' },
  });
  assert.equal(legacyLogin.status, 200);
  const legacyCookies = cookieMap(legacyLogin.setCookies);
  assert.ok(legacyCookies['__Host-icc_portal']);
  assert.equal(legacyCookies['__Secure-icc_portal_rt'], undefined);
  assert.ok(legacyLogin.setCookies.some((c) => c.includes('__Host-icc_portal=') && c.includes('Max-Age=43200')));

  // 1. Login with rememberMe=true -> emits __Host-icc_portal (15m) + __Secure-icc_portal_rt (30d, Path=/api/portal/v1/auth)
  const login = await sendReq(f.app, {
    method: 'POST',
    path: '/auth/login',
    body: { username: 'tutor1', password: 'strong-password-1', rememberMe: true },
    userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Safari/604.1',
  });
  assert.equal(login.status, 200);
  assert.equal(login.json.isPersistent, true);
  assert.match(login.json.sessionKey, /^ses_/);
  const cookies1 = cookieMap(login.setCookies);
  assert.ok(cookies1['__Host-icc_portal']);
  assert.ok(cookies1['__Secure-icc_portal_rt']);
  assert.ok(login.setCookies.some((c) => c.includes('__Secure-icc_portal_rt=') && c.includes('Path=/api/portal/v1/auth') && c.includes('Max-Age=2592000')));

  // 2. Non-persistent login (shared computer) sets session cookies WITHOUT Max-Age
  const sharedLogin = await sendReq(f.app, {
    method: 'POST',
    path: '/auth/login',
    body: { username: 'tutor1', password: 'strong-password-1', rememberMe: false },
    userAgent: 'Mozilla/5.0 (Windows NT 10.0) Chrome/131.0',
  });
  assert.equal(sharedLogin.status, 200);
  assert.equal(sharedLogin.json.isPersistent, false);
  assert.ok(sharedLogin.setCookies.every((c) => !c.includes('Max-Age=')));

  // 3. List active devices shows both devices and marks current session
  const listRes = await sendReq(f.app, {
    path: '/auth/sessions',
    cookies: [`__Host-icc_portal=${cookies1['__Host-icc_portal']}`],
  });
  assert.equal(listRes.status, 200);
  assert.equal(listRes.json.sessions.length, 2);
  assert.equal(listRes.json.sessions.filter((s: any) => s.isCurrent).length, 1);

  // 4. Advance clock 20 minutes (past 15-min Access Cookie expiry) -> GET /auth/session transparently rotates via Refresh Cookie!
  f.advanceMs(20 * 60_000);
  const restored = await sendReq(f.app, {
    path: '/auth/session',
    cookies: [
      `__Host-icc_portal=${cookies1['__Host-icc_portal']}`,
      `__Secure-icc_portal_rt=${cookies1['__Secure-icc_portal_rt']}`,
    ],
  });
  assert.equal(restored.status, 200);
  assert.equal(restored.json.user.id, 'u-tutor');
  const cookies2 = cookieMap(restored.setCookies);
  assert.ok(cookies2['__Host-icc_portal'] && cookies2['__Host-icc_portal'] !== cookies1['__Host-icc_portal']);
  assert.ok(cookies2['__Secure-icc_portal_rt'] && cookies2['__Secure-icc_portal_rt'] !== cookies1['__Secure-icc_portal_rt']);

  // 5. Concurrent tab presenting old refresh token within 15s grace window gets fresh access token without breaking the new refresh token
  f.advanceMs(5_000);
  const graceRefresh = await sendReq(f.app, {
    method: 'POST',
    path: '/auth/refresh',
    body: {},
    cookies: [`__Secure-icc_portal_rt=${cookies1['__Secure-icc_portal_rt']}`],
  });
  assert.equal(graceRefresh.status, 200);
  const graceCookies = cookieMap(graceRefresh.setCookies);
  assert.ok(graceCookies['__Host-icc_portal']);
  assert.equal(graceCookies['__Secure-icc_portal_rt'], undefined);

  // 6. After 15s grace window expires, replaying the stale token triggers token_reuse_detected and revokes the entire session!
  f.advanceMs(20_000);
  const replay = await sendReq(f.app, {
    method: 'POST',
    path: '/auth/refresh',
    body: {},
    cookies: [`__Secure-icc_portal_rt=${cookies1['__Secure-icc_portal_rt']}`],
  });
  assert.equal(replay.status, 401);
  assert.ok(f.revokedTicketUsers.includes('u-tutor'));

  // Even the newer token from that compromised session is now permanently locked out
  const afterReuse = await sendReq(f.app, {
    method: 'POST',
    path: '/auth/refresh',
    body: {},
    cookies: [`__Secure-icc_portal_rt=${cookies2['__Secure-icc_portal_rt']}`],
  });
  assert.equal(afterReuse.status, 401);

  // 7. Master can remotely force-revoke all sessions of a staff member
  const masterLogin = await sendReq(f.app, {
    method: 'POST',
    path: '/auth/login',
    body: { username: 'master1', password: 'master-password-1', rememberMe: true },
  });
  const masterCookies = cookieMap(masterLogin.setCookies);
  const revokeRes = await sendReq(f.app, {
    method: 'POST',
    path: '/auth/users/u-tutor/revoke-sessions',
    body: {},
    cookies: [`__Host-icc_portal=${masterCookies['__Host-icc_portal']}`],
  });
  assert.equal(revokeRes.status, 200);
  assert.equal(revokeRes.json.revokedCount, 1);

  // Shared session access token is immediately rejected without waiting 15 minutes
  const sharedCookies = cookieMap(sharedLogin.setCookies);
  const kickedCheck = await sendReq(f.app, {
    path: '/auth/session',
    cookies: [`__Host-icc_portal=${sharedCookies['__Host-icc_portal']}`],
  });
  assert.equal(kickedCheck.status, 401);
});

test('Scheme C WebAuthn RP-ID isolation, single-use challenges, and default-password registration block', async () => {
  const f = createSessionFixture();
  const allowed = new Set([ORIGIN_PROD, ORIGIN_PREVIEW]);
  assert.deepEqual(resolveWebAuthnContext(ORIGIN_PROD, allowed), { origin: ORIGIN_PROD, rpId: 'portal.icancode.app' });
  assert.deepEqual(resolveWebAuthnContext(ORIGIN_PREVIEW, allowed), { origin: ORIGIN_PREVIEW, rpId: 'portal-icancode-preview.up.railway.app' });
  assert.throws(() => resolveWebAuthnContext('https://evil.example.test', allowed), (err: unknown) => err instanceof AgentApiError && err.status === 403);

  // Login options store challenge bound to Preview RP ID
  const loginOpts = await sendReq(f.app, {
    method: 'POST',
    path: '/auth/passkeys/login/options',
    origin: ORIGIN_PREVIEW,
    body: { rememberMe: true },
  });
  assert.equal(loginOpts.status, 200);
  assert.equal(loginOpts.json.options.rpId, 'portal-icancode-preview.up.railway.app');
  assert.equal(loginOpts.json.options.userVerification, 'required');
  assert.equal(f.tables.portal_webauthn_challenges.length, 1);
  assert.equal(loginOpts.json.options.challenge, f.tables.portal_webauthn_challenges[0].challenge);

  // Default-password account cannot register a Passkey until password is changed
  f.tables.users[0].password = 'icancode';
  const defaultLogin = await sendReq(f.app, {
    method: 'POST',
    path: '/auth/login',
    origin: ORIGIN_PREVIEW,
    body: { username: 'tutor1', password: 'icancode', rememberMe: true },
  });
  assert.equal(defaultLogin.status, 200);
  assert.equal(defaultLogin.json.requiresPasswordChange, true);
  const defCookies = cookieMap(defaultLogin.setCookies);
  const blockedReg = await sendReq(f.app, {
    method: 'POST',
    path: '/auth/passkeys/register/options',
    origin: ORIGIN_PREVIEW,
    body: {},
    cookies: [`__Host-icc_portal=${defCookies['__Host-icc_portal']}`],
  });
  assert.equal(blockedReg.status, 403);
  assert.equal(blockedReg.json.code, 'PASSWORD_CHANGE_REQUIRED');

  // Non-default account can initiate registration and list passkeys via Referer on GET
  f.tables.users[0].password = 'strong-password-2';
  const okLogin = await sendReq(f.app, {
    method: 'POST',
    path: '/auth/login',
    origin: ORIGIN_PREVIEW,
    body: { username: 'tutor1', password: 'strong-password-2', rememberMe: true },
  });
  const okCookies = cookieMap(okLogin.setCookies);
  const regOpts = await sendReq(f.app, {
    method: 'POST',
    path: '/auth/passkeys/register/options',
    origin: ORIGIN_PREVIEW,
    body: {},
    cookies: [`__Host-icc_portal=${okCookies['__Host-icc_portal']}`],
  });
  assert.equal(regOpts.status, 200);
  assert.equal(regOpts.json.options.rp.id, 'portal-icancode-preview.up.railway.app');
  assert.equal(regOpts.json.options.authenticatorSelection.residentKey, 'required');
  assert.equal(regOpts.json.options.challenge, f.tables.portal_webauthn_challenges[1].challenge);

  const listPk = await sendReq(f.app, {
    path: '/auth/passkeys',
    origin: null,
    referer: `${ORIGIN_PREVIEW}/`,
    cookies: [`__Host-icc_portal=${okCookies['__Host-icc_portal']}`],
  });
  assert.equal(listPk.status, 200);
  assert.deepEqual(listPk.json, { passkeys: [] });
});
