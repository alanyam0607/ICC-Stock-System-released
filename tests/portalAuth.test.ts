import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import bcrypt from 'bcryptjs';
import { createPortalAuth, toSafePortalUser, PORTAL_SAFE_USER_COLUMNS } from '../lib/portalAuth';
import { AgentApiError } from '../lib/agentTypes';

const SECRET = Buffer.alloc(32, 43).toString('base64url');
const NOW = Date.parse('2026-12-01T00:00:00Z');
const user = (overrides: Record<string, any> = {}) => ({ id: 'user-a', username: 'Jackie Chan@FH', full_name: '陳導師', tutor_id: 'T-DEMO',
  role: 'tutor', branchId: 'main', email: 'fictional@example.test', scrc_url: 'https://example.test/fictional', teaching_rate: '150', admin_rate: 0,
  password: 'fictional password', ...overrides });
type Row = Record<string, any>;
interface Call { table: string; columns: string; op: 'read' | 'update'; filters: [string, any][]; offset: number; count: number; payload?: Row; signal?: AbortSignal }
function fixture(users = [user()]) {
  let now = NOW;
  const data: Record<string, Row[]> = { users: structuredClone(users), branches: [{ id: 'main', type: 'main' }, { id: 'branch-b', type: 'branch' }] };
  const state = { cap: Infinity, fail: false, calls: [] as Call[], hook: undefined as undefined | ((call: Call, normal: () => any) => any) };
  const database = { from(table: string) {
    assert.ok(Object.hasOwn(data, table));
    const call: Call = { table, columns: '', op: 'read', filters: [], offset: 0, count: Infinity };
    const q: any = {
      select(columns: string) { call.columns = columns; return q; },
      eq(column: string, value: any) { call.filters.push([column, value]); return q; },
      order(column: string) { assert.equal(column, 'id'); return q; },
      range(from: number, to: number) { call.offset = from; call.count = to - from + 1; return q; },
      limit(count: number) { call.count = count; return q; },
      update(payload: Row) { call.op = 'update'; call.payload = structuredClone(payload); return q; },
      abortSignal(signal: AbortSignal) { call.signal = signal; return q; },
      then(resolve: any, reject: any) {
        return Promise.resolve().then(() => {
          state.calls.push(call); assert.ok(call.signal instanceof AbortSignal);
          const normal = () => {
            if (state.fail) return { data: null, error: { message: 'private SQL password detail' } };
            const matching = data[table].filter(row => call.filters.every(([column, value]) => row[column] === value));
            if (call.op === 'update') {
              assert.equal(table, 'users'); assert.deepEqual(Object.keys(call.payload!), ['password']);
              matching.forEach(row => Object.assign(row, call.payload));
            }
            return { data: matching.slice().sort((a, b) => a.id.localeCompare(b.id)).slice(call.offset, call.offset + Math.min(call.count, state.cap))
              .map(row => Object.fromEntries(call.columns.split(',').map(column => [column, structuredClone(row[column] ?? null)]))), error: null };
          };
          return state.hook ? state.hook(call, normal) : normal();
        }).then(resolve, reject);
      },
    }; return q;
  } };
  const auth = createPortalAuth({ database, signingSecret: SECRET, clock: () => now });
  return { data, state, database, auth, setNow(value: number) { now = value; } };
}
const assertError = (status: number, code?: string) => (error: unknown) => {
  assert.ok(error instanceof AgentApiError); assert.equal(error.status, status);
  if (code) assert.equal(error.code, code);
  assert.doesNotMatch(error.message, /private SQL|fictional password|\$2[aby]\$/); return true;
};
const signIn = (auth: ReturnType<typeof createPortalAuth>, username = 'JackieChan', password = 'fictional password') => auth.login({ username, password });

test('safe DB-row mapper only emits known fields, preserves zero rates and excludes password/future secrets', () => {
  const result = toSafePortalUser(user({ private_key: 'never serialize', full_name: null }));
  assert.deepEqual(Object.keys(result).sort(), PORTAL_SAFE_USER_COLUMNS.split(',').sort());
  assert.equal(result.admin_rate, 0); assert.equal(result.teaching_rate, '150'); assert.equal(result.full_name, null);
  assert.doesNotMatch(JSON.stringify(result), /password|private_key|never serialize/);
  assert.throws(() => toSafePortalUser(user({ email: { secret: true } })), assertError(503));
});

test('login preserves normalized username, full-name and @ suffix compatibility without writes or broad password reads', async () => {
  const f = fixture();
  for (const name of ['Jackie Chan', ' jackie CHAN@fh ', 'JackieChan', ' 陳 導 師 ']) {
    const result = await signIn(f.auth, name);
    assert.equal(result.user.id, 'user-a'); assert.equal(result.requiresPasswordChange, false);
    assert.deepEqual(Object.keys(result).sort(), ['token', 'expiresAt', 'user', 'requiresPasswordChange'].sort());
    assert.doesNotMatch(JSON.stringify(result), /fictional password|"password"|rawUser|pwFingerprint/);
  }
  const noSuffix = fixture([user({ username: 'Jackie Chan' })]);
  assert.equal((await signIn(noSuffix.auth, 'JackieChan@SM')).user.id, 'user-a');
  assert.equal((await signIn(noSuffix.auth, '陳導師@FH')).user.id, 'user-a');
  assert.equal(f.state.calls.every(call => call.op === 'read'), true);
  const hashReads = f.state.calls.filter(call => call.columns.includes('password'));
  assert.ok(hashReads.length > 0 && hashReads.every(call => call.filters.some(([key, value]) => key === 'id' && value === 'user-a')));
  assert.equal(f.data.users[0].password, 'fictional password');
});

test('ambiguous same credentials fail generically instead of choosing the first account, including a resigned collision', async () => {
  const f = fixture([user({ id: 'a', username: 'same@FH' }), user({ id: 'b', username: 'same@YMT' })]);
  await assert.rejects(signIn(f.auth, 'same'), assertError(401, 'PORTAL_AUTH_REQUIRED'));
  f.data.users[1].role = 'resigned';
  await assert.rejects(signIn(f.auth, 'same'), assertError(401));
  f.data.users[1].password = 'another password';
  assert.equal((await signIn(f.auth, 'same')).user.id, 'a');
  assert.equal((await signIn(f.auth, 'same@FH')).user.id, 'a');
  const absent = await signIn(f.auth, 'unknown').catch(error => error);
  const wrong = await signIn(f.auth, 'same', 'wrong').catch(error => error);
  assert.equal(absent.message, wrong.message); assert.equal(absent.code, wrong.code);
});

test('directory pagination reads to empty despite low row caps and never publishes a partial/error/overlapping candidate scan', async () => {
  const f = fixture([user({ id: 'a', username: 'unrelated' }), user({ id: 'b', username: 'target' }), user({ id: 'c', username: 'third' })]);
  f.state.cap = 1;
  assert.equal((await signIn(f.auth, 'target')).user.id, 'b');
  const pages = f.state.calls.filter(call => call.columns === 'id,username,full_name');
  assert.deepEqual(pages.map(call => call.offset), [0, 1, 2, 3]);
  assert.equal(new Set(f.state.calls.map(call => call.signal)).size, 1, 'one deadline for the entire login');
  f.state.calls.length = 0;
  f.state.hook = (call, normal) => call.columns === 'id,username,full_name' && call.offset === 1 ? { data: null, error: true } : normal();
  await assert.rejects(signIn(f.auth, 'target'), assertError(503));
  assert.equal(f.state.calls.some(call => call.columns.includes('password')), false);
  f.state.hook = (call, normal) => call.columns === 'id,username,full_name' && call.offset === 1
    ? { data: [{ id: 'a', username: 'unrelated', full_name: null }], error: null } : normal();
  await assert.rejects(signIn(f.auth, 'target'), assertError(503));
});

test('candidate count, duplicate IDs and metadata changes fail closed before unbounded password comparisons', async () => {
  const crowded = fixture(Array.from({ length: 9 }, (_, i) => user({ id: `user-${i}`, username: `same@${i}` })));
  await assert.rejects(signIn(crowded.auth, 'same'), assertError(401));
  assert.equal(crowded.state.calls.some(call => call.columns.includes('password')), false);
  const duplicate = fixture([user(), user()]);
  await assert.rejects(signIn(duplicate.auth), assertError(503));
  const changed = fixture();
  changed.state.hook = (call, normal) => { if (call.columns.includes('password')) changed.data.users[0].username = 'renamed'; return normal(); };
  await assert.rejects(signIn(changed.auth), assertError(401));
});

test('async bcrypt and trimmed legacy passwords work without migration; default flag includes hash and terminal is exempt', async () => {
  const legacy = fixture([user({ password: '  legacy pass  ' })]);
  await signIn(legacy.auth, 'JackieChan', ' legacy pass ');
  const stored = await bcrypt.hash('bcrypt pass', 4);
  const encrypted = fixture([user({ password: ` ${stored} ` })]);
  await signIn(encrypted.auth, 'JackieChan', ' bcrypt pass ');
  assert.equal(encrypted.data.users[0].password, ` ${stored} `);
  for (const password of [' icancode ', await bcrypt.hash('icancode', 4)]) {
    const defaults = fixture([user({ password })]);
    assert.equal((await signIn(defaults.auth, 'JackieChan', 'icancode')).requiresPasswordChange, true);
    defaults.data.users[0].role = 'terminal';
    assert.equal((await signIn(defaults.auth, 'JackieChan', 'icancode')).requiresPasswordChange, false);
  }
  const corrupt = fixture([user({ password: '$2b$31$QMakIcruyTJKf64M3gDO5OZRVWpDqCSvfnmmtdGatBqIzSrmDHbB6' })]);
  await assert.rejects(signIn(corrupt.auth), assertError(503));
});

test('resigned/unknown roles and missing active branch cannot sign in; terminal is supported', async () => {
  for (const role of ['resigned', 'superuser']) {
    const f = fixture([user({ role })]); await assert.rejects(signIn(f.auth), assertError(401));
  }
  const f = fixture([user({ role: 'terminal' })]);
  const terminal = await signIn(f.auth); assert.equal(terminal.user.role, 'terminal');
  f.data.branches = [];
  await assert.rejects(signIn(f.auth), assertError(401));
  await assert.rejects(f.auth.authenticate(terminal.token), assertError(401));
});

test('session is 12 hours, signed and password-bound; tamper, wrong secret, expiry and future issue fail before reads', async () => {
  const f = fixture(), first = await signIn(f.auth), second = await signIn(f.auth);
  assert.notEqual(first.token, second.token); assert.equal(Date.parse(first.expiresAt) - NOW, 12 * 3600_000);
  const payload = JSON.parse(Buffer.from(first.token.slice('icc_portal_'.length).split('.')[0], 'base64url').toString());
  assert.equal(payload.exp - payload.iat, 43200); assert.doesNotMatch(JSON.stringify(payload), /fictional password/);
  f.state.calls.length = 0;
  for (const token of [first.token + '=', first.token + '\n', first.token + '.extra', first.token.replace('icc_portal_', 'icc_manage_'), first.token.slice(0, -2) + (first.token.endsWith('AA') ? 'BA' : 'AA')]) {
    await assert.rejects(f.auth.authenticate(token), assertError(401));
  }
  assert.equal(f.state.calls.length, 0);
  const rotated = createPortalAuth({ database: f.database, signingSecret: Buffer.alloc(32, 44).toString('base64url'), clock: () => NOW });
  await assert.rejects(rotated.authenticate(first.token), assertError(401));
  f.setNow(NOW + 12 * 3600_000); await assert.rejects(f.auth.authenticate(first.token), assertError(401));
  f.setNow(NOW - 1000); await assert.rejects(f.auth.authenticate(first.token), assertError(401));
  assert.equal(f.state.calls.length, 0);
  f.setNow(NOW + 12 * 3600_000 - 1); assert.equal((await f.auth.authenticate(first.token)).user.id, 'user-a');
});

test('each session authentication returns fresh role and branch, rejects password change/delete/resignation, raw row stays internal', async () => {
  const f = fixture(), { token } = await signIn(f.auth);
  f.data.users[0].role = 'admin'; f.data.users[0].branchId = 'branch-b';
  const fresh = await f.auth.authenticate(token);
  assert.equal(fresh.user.role, 'admin'); assert.equal(fresh.user.branchId, 'branch-b');
  assert.equal(fresh.rawUser.password, 'fictional password'); assert.equal('password' in fresh.user, false);
  f.data.users[0].role = 'resigned'; await assert.rejects(f.auth.authenticate(token), assertError(401));
  f.data.users[0].role = 'tutor'; f.data.users[0].password = 'changed'; await assert.rejects(f.auth.authenticate(token), assertError(401));
  f.data.users = []; await assert.rejects(f.auth.authenticate(token), assertError(401));
});

test('signed invalid payloads, missing config, forged caller role and database failures cannot mint sessions', async () => {
  const f = fixture();
  const valid = { v: 1, userId: 'user-a', pwFingerprint: 'A'.repeat(43), iat: NOW / 1000, exp: NOW / 1000 + 43200, nonce: 'A'.repeat(22) };
  const sign = (payload: any) => {
    const encoded = Buffer.from(JSON.stringify(payload)).toString('base64url');
    return `icc_portal_${encoded}.${createHmac('sha256', Buffer.from(SECRET, 'base64url')).update(`icc-portal-session-v1\0${encoded}`).digest('base64url')}`;
  };
  for (const payload of [null, [], { ...valid, role: 'master' }, { ...valid, exp: valid.exp + 1 }, { ...valid, nonce: '' }, { ...valid, v: 2 }]) {
    await assert.rejects(f.auth.authenticate(sign(payload)), assertError(401));
  }
  for (const signingSecret of [undefined, '', 'x'.repeat(32), `${SECRET}=`]) {
    const disabled = createPortalAuth({ database: f.database, signingSecret }); assert.equal(disabled.configured, false);
    await assert.rejects(signIn(disabled), assertError(503, 'PORTAL_AUTH_NOT_CONFIGURED'));
  }
  await assert.rejects(f.auth.login({ username: 'JackieChan', password: 'fictional password', role: 'master' } as any), assertError(401));
  assert.equal(f.state.calls.length, 0);
  f.state.fail = true; await assert.rejects(signIn(f.auth), assertError(503));
});

test('password change performs one id+password CAS, returns safe new session and revokes the old session fingerprint', async () => {
  const f = fixture([user({ password: 'icancode' })]), logged = await signIn(f.auth, 'JackieChan', 'icancode');
  const changed = await f.auth.changePassword(logged.token, { oldPassword: 'icancode', newPassword: '  new safe pass  ' });
  assert.equal(changed.requiresPasswordChange, false); assert.equal(changed.user.id, 'user-a');
  assert.doesNotMatch(JSON.stringify(changed), /new safe pass|"password"|rawUser/);
  const writes = f.state.calls.filter(call => call.op === 'update'); assert.equal(writes.length, 1);
  assert.deepEqual(writes[0].filters, [['id', 'user-a'], ['password', 'icancode']]);
  assert.equal(await bcrypt.compare('new safe pass', f.data.users[0].password), true);
  await assert.rejects(f.auth.authenticate(logged.token), assertError(401));
  assert.equal((await f.auth.authenticate(changed.token)).user.id, 'user-a');
  assert.equal((await signIn(f.auth, 'JackieChan', 'new safe pass')).user.id, 'user-a');
});

test('invalid/incorrect password change never writes and cannot accept forged user ID', async () => {
  const f = fixture(), { token } = await signIn(f.auth);
  for (const newPassword of ['a', ' icancode ', 'x'.repeat(73), '漢'.repeat(25)]) {
    await assert.rejects(f.auth.changePassword(token, { oldPassword: 'fictional password', newPassword }), assertError(400));
  }
  await assert.rejects(f.auth.changePassword(token, { oldPassword: 'wrong', newPassword: 'new pass' }), assertError(401));
  await assert.rejects(f.auth.changePassword(token, { oldPassword: 'fictional password', newPassword: 'new pass', userId: 'someone-else' } as any), assertError(400));
  assert.equal(f.state.calls.filter(call => call.op === 'update').length, 0);
});

for (const response of ['error', 'empty', 'throw'] as const) test(`lost ${response} password UPDATE response confirms the exact new hash with one write`, async () => {
  const f = fixture(), { token } = await signIn(f.auth);
  f.state.hook = (call, normal) => {
    const result = normal(); if (call.op !== 'update') return result;
    if (response === 'throw') throw new Error('private SQL password detail');
    return { data: response === 'empty' ? [] : null, error: response === 'error' ? true : null };
  };
  const changed = await f.auth.changePassword(token, { oldPassword: 'fictional password', newPassword: 'new pass' });
  assert.equal(changed.user.id, 'user-a'); assert.equal(f.state.calls.filter(call => call.op === 'update').length, 1);
  assert.equal((await f.auth.authenticate(changed.token)).user.id, 'user-a');
});

test('uncommitted/unknown password writes, zero-row CAS and concurrent changes never return a token or overwrite twice', async () => {
  for (const mode of ['failed', 'zero', 'concurrent', 'unreadable'] as const) {
    const f = fixture(), { token } = await signIn(f.auth); let attempted = false;
    f.state.hook = (call, normal) => {
      if (call.op === 'update') {
        attempted = true;
        if (mode === 'concurrent') f.data.users[0].password = 'another administrator update';
        return { data: mode === 'zero' || mode === 'concurrent' ? [] : null, error: mode === 'failed' || mode === 'unreadable' ? true : null };
      }
      if (attempted && mode === 'unreadable') throw new Error('private SQL password detail');
      return normal();
    };
    await assert.rejects(f.auth.changePassword(token, { oldPassword: 'fictional password', newPassword: 'new pass' }), assertError(mode === 'zero' || mode === 'concurrent' ? 409 : 503));
    assert.equal(f.state.calls.filter(call => call.op === 'update').length, 1);
    assert.equal(f.data.users[0].password, mode === 'concurrent' ? 'another administrator update' : 'fictional password');
  }
});

test('internal getUser reads exact ID only, supports resigned account administration, and rejects inconsistent responses', async () => {
  const f = fixture([user({ role: 'resigned' })]);
  const raw = await f.auth.getUser('user-a'); assert.equal(raw?.role, 'resigned'); assert.equal(raw?.password, 'fictional password');
  assert.equal(await f.auth.getUser('absent'), null);
  f.state.hook = (_call, _normal) => ({ data: [user({ id: 'other' })], error: null });
  await assert.rejects(f.auth.getUser('user-a'), assertError(503));
  f.state.hook = () => null;
  await assert.rejects(f.auth.getUser('user-a'), assertError(503));
});

test('directory traversal and expired shared deadlines are bounded and cannot produce a partial authenticated account', async () => {
  const f = fixture();
  f.state.hook = (call, normal) => call.columns === 'id,username,full_name'
    ? { data: [{ id: `row-${call.offset}`, username: 'not-matching', full_name: null }], error: null } : normal();
  await assert.rejects(signIn(f.auth, 'missing'), assertError(503));
  assert.equal(f.state.calls.length, 1000);
  assert.equal(f.state.calls.some(call => call.columns.includes('password')), false);
  const aborted = new AbortController(); aborted.abort();
  await assert.rejects(f.auth.getUser('user-a', aborted.signal), assertError(503));
  assert.equal(f.state.calls.length, 1000);
});

test('rate accounting uses only a verified session and separate logins share the same budget', async () => {
  const {auth}=fixture();
  const one=await signIn(auth), two=await signIn(auth);
  assert.equal(auth.rateIdentity(one.token),auth.rateIdentity(two.token));
  assert.match(auth.rateIdentity(one.token), /^portal:[a-f0-9]{64}$/);
  assert.throws(()=>auth.rateIdentity(one.token+'bad'));
  assert.equal((await auth.authenticate(one.token)).sessionExpiry,Date.parse(one.expiresAt));
});

test('verifyCurrentPassword checks live bcrypt hash server-side without exposing credentials', async () => {
  const { auth } = fixture();
  const { token } = await signIn(auth);
  assert.deepEqual(await auth.verifyCurrentPassword(token, { password: 'fictional password' }), { verified: true });
  await assert.rejects(auth.verifyCurrentPassword(token, { password: 'wrong password' }), assertError(401));
  await assert.rejects(auth.verifyCurrentPassword(token, { password: '' }), assertError(401));
});
