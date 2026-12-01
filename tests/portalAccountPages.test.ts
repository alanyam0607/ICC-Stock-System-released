import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { webcrypto } from 'node:crypto';
import ts from 'typescript';
import { transformSync } from 'esbuild';
import { UserRole } from '../types';
import { portalUserFromRow } from '../lib/portalAccountClient';

function actual(path: string, name: string): string {
  const source = fs.readFileSync(new URL(path, import.meta.url), 'utf8');
  const tree = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  let found = '';
  function visit(node: ts.Node) {
    if (ts.isVariableDeclaration(node) && node.name.getText(tree) === name) { assert.equal(found, '', 'unique handler'); found = `const ${node.getText(tree)};`; }
    ts.forEachChild(node, visit);
  }
  visit(tree); assert.ok(found, name);
  return transformSync(`${found}\nglobalThis.actualHandler = ${name};`, { loader: 'tsx', target: 'es2022', define: { 'import.meta.env': '{}' } }).code;
}
const safe = { id: 'u-fixture', username: 'fixture', role: UserRole.TUTOR, branchId: 'main', full_name: 'Fixture', teaching_rate: 0, admin_rate: 0 };
function registerHarness() {
  const attempts: any[] = [], registered: any[] = [], messages: any[] = [], states: Record<string, unknown> = {};
  const context: any = {
    crypto: webcrypto, console: { error() {}, warn() {} }, targetBranch: { id: 'main', name: 'Main' }, verifiedInvite: { invite: { role: 'tutor', branch_id: 'main' } }, inviteLoading: false,
    submitBusyRef: { current: false }, registrationIdRef: { current: null }, registrationPayloadRef: { current: null },
    inviteParams: { token: 'verified-token', role: 'master', branchId: 'spoofed' }, isExpired: false,
    finalUsername: 'fixture', fullName: 'Fixture', usernameCheck: { valid: true }, password: 'initial secret', confirmPassword: 'initial secret', agreeTerms: true,
    scrcFile: null, scrcUrl: '', email: '', tutorId: '', phone: 'must not be submitted',
    accountClient: { async register(token: string, input: any) { attempts.push({ token, input: { ...input } }); if (attempts.length === 1) throw new Error('Unknown write outcome'); return portalUserFromRow({ ...safe, id: input.id }); } },
    notify: (...args: any[]) => messages.push(args),
    setRegisteredUser: (value: unknown) => registered.push(value),
  };
  for (const key of ['Error', 'IsSubmitting', 'IsUploadingScrc', 'Password', 'ConfirmPassword', 'IsSuccess', 'ScrcUrl', 'RegistrationPending']) context[`set${key}`] = (value: unknown) => { states[key] = value; };
  vm.createContext(context); vm.runInContext(actual('../pages/TutorRegister.tsx', 'handleSubmit'), context);
  return { context, attempts, registered, messages, states, submit: () => context.actualHandler({ preventDefault() {} }) };
}

test('actual registration handler retains fixed ID and original payload after uncertain submission', async () => {
  const f = registerHarness();
  await f.submit(); assert.equal(f.registered.length, 0); assert.equal(f.states.IsSuccess, undefined);
  assert.match(f.context.registrationIdRef.current, /^u-[a-f0-9-]{36}$/);
  f.context.fullName = 'Changed after uncertainty'; f.context.password = f.context.confirmPassword = 'new changed secret';
  await f.submit();
  assert.deepEqual(f.attempts[1], f.attempts[0]); assert.equal(f.attempts[0].input.password, 'initial secret');
  assert.equal('role' in f.attempts[0].input, false); assert.equal('branchId' in f.attempts[0].input, false); assert.equal('phone' in f.attempts[0].input, false);
  assert.equal(f.registered.length, 1); assert.equal(f.states.Password, ''); assert.equal(f.states.ConfirmPassword, ''); assert.equal(f.states.IsSuccess, true);
  assert.equal(f.messages.filter(message => message[1] === 'success').length, 1);
});

test('actual registration handler blocks unverified invites and overlapping submissions', async () => {
  const unverified = registerHarness(); unverified.context.verifiedInvite = null;
  await unverified.submit(); assert.equal(unverified.attempts.length, 0);
  const f = registerHarness(); let release!: () => void; let calls = 0;
  f.context.accountClient.register = async (_token: string, input: any) => { calls++; await new Promise<void>(resolve => { release = resolve; }); return portalUserFromRow({ ...safe, id: input.id }); };
  const first = f.submit(); await f.submit(); assert.equal(calls, 1); release(); await first;
});

test('only a definite pre-write rejection unlocks registration corrections', async () => {
  const f = registerHarness();
  f.context.accountClient.register = async () => { throw Object.assign(new Error('Username exists'), { status: 409, code: 'ACCOUNT_ALREADY_EXISTS' }); };
  await f.submit();
  const id = f.context.registrationIdRef.current;
  assert.equal(f.context.registrationPayloadRef.current, null); assert.equal(f.states.RegistrationPending, false);
  f.context.accountClient.register = async (_token: string, input: any) => { f.attempts.push(input); return portalUserFromRow({ ...safe, id: input.id, username: input.username }); };
  f.context.finalUsername = 'corrected'; await f.submit();
  assert.equal(f.attempts[0].id, id); assert.equal(f.attempts[0].username, 'corrected');
});

function managementHarness(name: string, mode: 'ok' | 'error' | 'empty' = 'ok') {
  const calls: any[] = [], states: any[] = [], notifications: any[] = []; let modal: any;
  const context: any = {
    UserRole, crypto: webcrypto, portalUserFromRow, isMaster: true,
    user: { id: 'admin', role: UserRole.MASTER, username: 'admin', branchId: 'main' },
    branch: { id: 'main', name: 'Main' }, branches: [{ id: 'main', name: 'Main' }], users: [],
    getBranchUsernameSuffix: () => '', formatFullUsername: (name: string) => name,
    notify: (...args: any[]) => notifications.push(args), showModal: (value: any) => { modal = value; },
    handleSupabaseError: (error: unknown) => Boolean(error), setUsers: (fn: any) => states.push(fn([])),
    supabase: { from(table: string) {
      const call: any = { table }; calls.push(call);
      const query: any = { insert(payload: any) { call.payload = payload[0]; call.op = 'insert'; return query; },
        update(payload: any) { call.payload = payload; call.op = 'update'; return query; },
        eq(column: string, value: any) { call[column] = value; return query; },
        async select() { return mode === 'error' ? { error: { message: 'denied' }, data: null } : { error: null, data: mode === 'empty' ? [] : [{ ...safe, ...call.payload, id: call.id ?? call.payload.id, password: '$server-hash' }] }; } };
      return query;
    } },
  };
  vm.createContext(context); vm.runInContext(actual('../pages/UserManagement.tsx', name), context);
  return { context, calls, states, notifications, open: (...args: any[]) => { context.actualHandler(...args); return modal; } };
}

test('actual admin create uses server password hashing, confirmed response and stable per-form ID', async () => {
  const f = managementHarness('handleAddUser'), modal = f.open();
  const input = { username: 'fixture', role: 'tutor', fullName: 'Fixture', targetBranchId: 'main' };
  await modal.onConfirm(input); await modal.onConfirm(input);
  assert.equal(f.calls[0].payload.password, 'icancode'); assert.equal(f.calls[0].payload.id, f.calls[1].payload.id);
  assert.equal(f.states.length, 2); assert.equal('password' in f.states[0][0], false);
  for (const mode of ['error', 'empty'] as const) {
    const bad = managementHarness('handleAddUser', mode); const result = await bad.open().onConfirm(input);
    assert.equal(result, false); assert.equal(bad.states.length, 0); assert.equal(bad.notifications.some(n => n[1] === 'success'), false);
  }
});

test('actual password reset submits raw input and never stores a password in client account state', async () => {
  const f = managementHarness('handleResetUserPassword');
  await f.open({ ...safe }).onConfirm({ newPassword: ' a new secret ', confirmPassword: ' a new secret ' });
  assert.deepEqual(JSON.parse(JSON.stringify(f.calls[0].payload)), { password: ' a new secret ' });
  assert.equal(f.states.length, 0);
  const bad = managementHarness('handleResetUserPassword', 'empty');
  assert.equal(await bad.open({ ...safe }).onConfirm({ newPassword: 'new secret', confirmPassword: 'new secret' }), false);
  assert.equal(bad.notifications.some(n => n[1] === 'success'), false);
});

test('actual invitation handler publishes no link or success until a stored row is confirmed', async () => {
  for (const confirmed of [false, true]) {
    const notifications: any[] = [], state: any = {}, writes: any[] = [];
    const context: any = { crypto: webcrypto, URLSearchParams, window: { location: { origin: 'https://fixture.invalid', pathname: '/' } },
      user: { id: 'master', username: 'Master' }, inviteBusyRef: { current: false },
      notify: (...args: any[]) => notifications.push(args),
      supabase: { from(table: string) { assert.equal(table, 'tutor_invites'); return { insert(payload: any[]) { writes.push(payload[0]); return { async select() { return confirmed ? { data: [payload[0]], error: null } : { data: null, error: { message: 'Not confirmed' } }; } }; } }; } },
    };
    for (const name of ['IsGeneratingInvite', 'GeneratedInviteUrl', 'GeneratedInviteToken', 'InviteCopied', 'InviteMessageCopied']) context[`set${name}`] = (value: unknown) => { state[name] = value; };
    context.setInviteHistory = (fn: any) => { state.history = fn([]); };
    vm.createContext(context); vm.runInContext(actual('../pages/UserManagement.tsx', 'handleGenerateInvite'), context);
    await context.actualHandler('main', 'trainee', 7, 'Fixture invite');
    assert.equal(writes.length, 1); assert.match(writes[0].token, /^inv_[a-f0-9]{64}$/); assert.equal(writes[0].note, 'Fixture invite');
    assert.equal(notifications.some(n => n[1] === 'success'), confirmed);
    assert.equal(Boolean(state.GeneratedInviteUrl), confirmed); assert.equal(Boolean(state.history), confirmed);
    assert.equal(context.inviteBusyRef.current, false);
  }
});

test('actual branch removal delegates the sole mutation to the server without deleting stock first', async () => {
  let modal: any; const calls: string[] = [];
  const context: any = { isMaster: true, showModal: (value: unknown) => { modal = value; }, notify() {}, setIsProcessing() {}, setBranches() {},
    handleSupabaseError: (error: unknown) => Boolean(error),
    supabase: { from(table: string) { calls.push(table); return { delete() { return { async eq() { return { error: { code: 'BRANCH_IN_USE' } }; } }; } }; } },
  };
  vm.createContext(context); vm.runInContext(actual('../pages/UserManagement.tsx', 'handleDeleteBranch'), context);
  context.actualHandler({ id: 'fixture-branch', name: 'Fixture' }); await modal.onConfirm();
  assert.deepEqual(calls, ['branches']);
});

test('public page and registration no longer query protected account tables or auto-login a created account', () => {
  const publicSource = fs.readFileSync(new URL('../pages/PublicCourseView.tsx', import.meta.url), 'utf8');
  const registerSource = fs.readFileSync(new URL('../pages/TutorRegister.tsx', import.meta.url), 'utf8');
  assert.doesNotMatch(publicSource, /\.from\(['"]users['"]\)/);
  assert.doesNotMatch(registerSource, /\.from\(['"](?:users|tutor_invites)['"]\)/);
  assert.doesNotMatch(registerSource, /onRegisterSuccess\(registeredUser\)/);
  assert.doesNotMatch(publicSource, /scrc_url|scrcUrl|SCRC PREVIEW/);
});
