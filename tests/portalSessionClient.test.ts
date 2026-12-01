import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
import { transformSync } from 'esbuild';
import { changePortalPassword, clearLegacyPortalIdentity, loginPortalSession, logoutPortalSession, mapPortalUser, PortalSessionError, restorePortalSession } from '../lib/portalSessionClient';

const row = { id: 'fixture-owner', username: 'demo', role: 'tutor', branchId: 'main', full_name: '示範導師', tutor_id: 'T001', teaching_rate: '200', password: 'must-not-reach-browser-state', private_token: 'secret' };
const session = { user: row, requiresPasswordChange: false };
const reply = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json' } });

test('safe mapper drops passwords/private fields and maps only profile columns', () => {
  const user = mapPortalUser(row);
  assert.equal(user.fullName, '示範導師'); assert.equal(user.teachingRate, 200);
  assert.equal('password' in user, false); assert.equal('private_token' in user, false);
  assert.equal(mapPortalUser({ ...row, role: 'legacy-role' }).role, 'legacy-role');
  assert.throws(() => mapPortalUser({ ...row, id: null }), PortalSessionError);
});

test('legacy identity is erased without reading or trusting its value', () => {
  const removed: string[] = [];
  clearLegacyPortalIdentity({ removeItem: key => { removed.push(key); } });
  assert.deepEqual(removed, ['user_session']);
  assert.doesNotThrow(() => clearLegacyPortalIdentity({ removeItem: () => { throw new Error('blocked storage'); } }));
});

test('login and password requests use same-origin cookies and never local identity or bearer tokens', async t => {
  const calls: { path: string; init: RequestInit }[] = [];
  t.mock.method(globalThis, 'fetch', async (path: string, init: RequestInit) => { calls.push({ path, init }); return reply(session); });
  const user = await loginPortalSession({ username: 'demo', password: ' exact password ' });
  await changePortalPassword({ oldPassword: 'before', newPassword: 'after' });
  assert.equal(user.requiresPasswordChange, false); assert.equal(user.password, undefined);
  assert.deepEqual(calls.map(call => call.path), ['/api/portal/v1/auth/login', '/api/portal/v1/auth/password']);
  for (const { init } of calls) {
    assert.equal(init.credentials, 'same-origin'); assert.equal(init.cache, 'no-store'); assert.equal(init.redirect, 'error');
    assert.equal(init.method, 'POST'); assert.ok(init.signal instanceof AbortSignal);
    assert.equal((init.headers as any).Authorization, undefined);
  }
  assert.deepEqual(JSON.parse(calls[0].init.body as string), { username: 'demo', password: ' exact password ' });
});

test('only an explicit 401 restores signed-out state; outages and malformed successful sessions fail closed', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => reply({}, 401));
  assert.equal(await restorePortalSession(), null);
  for (const response of [reply({}, 503), reply({ user: row }), new Response('<html>SPA fallback</html>'), reply({ ...session, user: { ...row, role: 'resigned' } }), reply({ ...session, user: { ...row, role: 'invented-master' } })]) {
    fetch.mock.mockImplementation(async () => response);
    await assert.rejects(restorePortalSession(), PortalSessionError);
  }
});

test('server default-password flag survives independently of absent password fields', async t => {
  t.mock.method(globalThis, 'fetch', async () => reply({ ...session, requiresPasswordChange: true }));
  const user = await restorePortalSession();
  assert.equal(user?.requiresPasswordChange, true); assert.equal(user?.password, undefined);
});

test('logout requires a confirmed success response and rejects HTML or failed HTTP', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => reply({ success: true }));
  await logoutPortalSession();
  for (const response of [reply({}, 503), reply({ success: false }), new Response('<html>fallback</html>')]) {
    fetch.mock.mockImplementation(async () => response);
    await assert.rejects(logoutPortalSession(), PortalSessionError);
  }
});

test('an aborted request cannot publish even when the transport ignores cancellation', async t => {
  let release!: (response: Response) => void;
  t.mock.method(globalThis, 'fetch', () => new Promise(resolve => { release = resolve; }));
  const controller = new AbortController();
  const pending = restorePortalSession(controller.signal);
  controller.abort(); release(reply(session));
  await assert.rejects(pending);
});

function actualCallback(fileName: 'App.tsx' | 'pages/Login.tsx', name: string, context: Record<string, unknown>) {
  const file = fs.readFileSync(new URL(`../${fileName}`, import.meta.url), 'utf8');
  const source = ts.createSourceFile(fileName, file, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  let callback: ts.Expression | undefined;
  function visit(node: ts.Node) {
    if (name === 'expiryEffect' && ts.isCallExpression(node) && node.expression.getText(source) === 'useEffect' && node.arguments[0]?.getText(source).includes('icc-portal-session-expired')) callback = node.arguments[0];
    if (name === 'restoreEffect' && ts.isCallExpression(node) && node.expression.getText(source) === 'useEffect' && node.arguments[0]?.getText(source).includes('restorePortalSession(')) callback = node.arguments[0];
    if (ts.isVariableDeclaration(node) && node.name.getText(source) === name && node.initializer) {
      callback = ts.isCallExpression(node.initializer) && node.initializer.expression.getText(source) === 'useCallback' ? node.initializer.arguments[0] : node.initializer;
    }
    ts.forEachChild(node, visit);
  }
  visit(source); assert.ok(callback, `Missing actual ${name}`);
  const sandbox: any = { AbortController, TextEncoder, Error, ...context };
  vm.createContext(sandbox);
  vm.runInContext(transformSync(`globalThis.invoke = ${callback!.getText(source)};`, { loader: 'tsx' }).code, sandbox);
  return sandbox.invoke;
}
const tick = () => new Promise(resolve => setImmediate(resolve));

test('actual App restore effect waits for verification and ignores a previous mount late response', async () => {
  let release!: (user: unknown) => void; const accepted: unknown[] = [], ready: boolean[] = [];
  const version = { current: 0 }, request = { current: null as AbortController | null };
  const restore = actualCallback('App.tsx', 'restoreEffect', {
    clearLegacyPortalIdentity: () => {}, authVersionRef: version, authRequestRef: request,
    restorePortalSession: () => new Promise(resolve => { release = resolve; }),
    acceptPortalUser: (user: unknown) => accepted.push(user), setAuthReady: (value: boolean) => ready.push(value), setSessionError: () => {},
  });
  const cleanup = restore();
  assert.equal(accepted.length, 0); assert.equal(ready.length, 0);
  cleanup(); assert.equal(request.current?.signal.aborted, true);
  release(mapPortalUser(row)); await tick();
  assert.equal(accepted.length, 0); assert.equal(ready.length, 0);
});

test('actual logout clears local screen first but reports success only after server confirmation', async () => {
  const events: string[] = []; let release!: () => void;
  const context = { authVersionRef: { current: 1 }, authRequestRef: { current: null },
    clearAuthenticatedData: () => events.push('cleared'), setAuthReady: (value: boolean) => events.push(`ready:${value}`),
    setSessionError: (value: string | null) => { if (value) events.push('error'); },
    logoutPortalSession: () => new Promise<void>(resolve => { release = resolve; }),
    setLogoutUnconfirmed: (value: boolean) => events.push(`unconfirmed:${value}`), addNotification: () => events.push('confirmed'),
  };
  const run = actualCallback('App.tsx', 'handleLogout', context);
  const pending = run(); assert.deepEqual(events, ['cleared', 'ready:false']);
  release(); await pending; assert.ok(events.includes('confirmed')); assert.ok(events.includes('ready:true'));
  events.length = 0;
  await actualCallback('App.tsx', 'handleLogout', { ...context, logoutPortalSession: async () => { throw new Error('503'); } })();
  assert.ok(events.includes('unconfirmed:true')); assert.ok(events.includes('error')); assert.equal(events.includes('confirmed'), false);
});

test('actual password modal retains input on failure and ignores completion after logout', async () => {
  const user = { ...mapPortalUser(row), requiresPasswordChange: true }; let config: any; let release!: (user: unknown) => void;
  const accepted: unknown[] = [], notices: string[] = [], version = { current: 1 };
  const context = { authVersionRef: version, authRequestRef: { current: null }, currentUserRef: { current: user },
    showModal: (value: unknown) => { config = value; }, acceptPortalUser: (value: unknown) => accepted.push(value),
    addNotification: (_message: string, kind: string) => notices.push(kind), changePortalPassword: async () => { throw new Error('503'); },
  };
  actualCallback('App.tsx', 'openPasswordChange', context)(user, true);
  const fields = { oldPassword: 'before', newPassword: 'after', confirmPassword: 'after' };
  assert.equal(await config.onConfirm(fields), false); assert.equal(accepted.length, 0); assert.deepEqual(notices, ['error']);
  actualCallback('App.tsx', 'openPasswordChange', { ...context, changePortalPassword: () => new Promise(resolve => { release = resolve; }) })(user, true);
  const pending = config.onConfirm(fields); version.current += 1; release({ ...user, requiresPasswordChange: false });
  assert.equal(await pending, false); assert.equal(accepted.length, 0);
});

test('actual Login handler uses server confirmation, locks duplicate submits and retains input on failure', async () => {
  let release!: (user: unknown) => void; let calls = 0; const logins: unknown[] = [], passwords: string[] = [], errors: string[] = [];
  const context = { username: ' demo ', password: 'keep this draft', requestRef: { current: null },
    setError: (value: string) => errors.push(value), triggerShake: () => {}, setIsLoading: () => {},
    setPassword: (value: string) => passwords.push(value), onLogin: (value: unknown) => logins.push(value),
    loginPortalSession: () => { calls += 1; return new Promise(resolve => { release = resolve; }); },
  };
  const run = actualCallback('pages/Login.tsx', 'handleLogin', context);
  const pending = run(); await run(); assert.equal(calls, 1); assert.equal(logins.length, 0);
  release({ ...mapPortalUser(row), requiresPasswordChange: false }); await pending;
  assert.equal(logins.length, 1); assert.deepEqual(passwords, ['']);
  passwords.length = 0; logins.length = 0;
  await actualCallback('pages/Login.tsx', 'handleLogin', { ...context, loginPortalSession: async () => { throw new Error('unconfirmed'); } })();
  assert.equal(logins.length, 0); assert.equal(passwords.length, 0); assert.ok(errors.includes('unconfirmed'));
});

test('actual App loader starts no table requests while its authentication gate has an empty plan', async () => {
  const run = actualCallback('App.tsx', 'loadData', {
    dataScopeRef: { current: { key: 'unverified-or-password-change', tables: [] } },
    loadCoordinator: { current: { run: () => { throw new Error('must not read protected tables'); } } },
  });
  await run();
});

test('actual safe profile refresh preserves the server password-change requirement', () => {
  const file = fs.readFileSync(new URL('../App.tsx', import.meta.url), 'utf8');
  const source = ts.createSourceFile('App.tsx', file, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  let updater = '';
  function visit(node: ts.Node) {
    if (ts.isCallExpression(node) && node.expression.getText(source) === 'setCurrentUser' && node.arguments[0]?.getText(source).includes('mappedUsers.find')) updater = node.arguments[0].getText(source);
    ts.forEachChild(node, visit);
  }
  visit(source); assert.ok(updater);
  const sandbox: any = { mappedUsers: [{ ...mapPortalUser(row), fullName: 'Updated profile' }] };
  vm.createContext(sandbox); vm.runInContext(transformSync(`globalThis.update = ${updater};`, { loader: 'tsx' }).code, sandbox);
  const result = sandbox.update({ ...mapPortalUser(row), requiresPasswordChange: true });
  assert.equal(result.requiresPasswordChange, true); assert.equal(result.fullName, 'Updated profile'); assert.equal(result.password, undefined);
  assert.equal(sandbox.update(null), null);
});


test('actual expiry listener clears identity and aborts pending authentication once, without any logout POST', () => {
  let listener: (() => void) | null = null; let clears = 0, ready = 0, notices = 0, removals = 0;
  const pending = new AbortController();
  const user = { current: mapPortalUser(row) as ReturnType<typeof mapPortalUser> | null }, version = { current: 4 };
  const install = actualCallback('App.tsx', 'expiryEffect', {
    currentUserRef: user, authVersionRef: version, authRequestRef: { current: pending },
    clearAuthenticatedData: () => { clears++; user.current = null; },
    setLogoutUnconfirmed: (value: boolean) => assert.equal(value, false),
    setSessionError: (value: string) => { assert.ok(value.includes('重新登入')); notices++; },
    setAuthReady: (value: boolean) => { assert.equal(value, true); ready++; },
    window: {
      addEventListener: (name: string, callback: () => void) => { assert.equal(name, 'icc-portal-session-expired'); listener = callback; },
      removeEventListener: (name: string, callback: () => void) => { assert.equal(name, 'icc-portal-session-expired'); assert.equal(callback, listener); removals++; },
    },
    logoutPortalSession: () => { throw new Error('expiry must not issue a write'); },
  });
  const cleanup = install();
  listener!(); assert.equal(pending.signal.aborted, true); assert.equal(user.current, null);
  listener!(); assert.equal(clears, 1); assert.equal(ready, 1); assert.equal(notices, 1); assert.equal(version.current, 5);
  cleanup(); assert.equal(removals, 1);
});
