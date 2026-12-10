import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import bcrypt from 'bcryptjs';
import { createAgentUserAccess, deriveAgentUserPolicy, type AgentOwnerProfile, type AgentOwnerBranch, type StoredAgentUserGrant } from '../lib/agentUserAccess';
import { AGENT_SCOPES, AgentApiError } from '../lib/agentTypes';

const secret = Buffer.alloc(32, 31).toString('base64url');
const baseOwner = { id: 'owner-1', username: 'demo.owner', full_name: 'Demo Owner', role: 'tutor', branchId: 'main', password: 'correct test password' };
const branch = { id: 'main', name: 'Demo HQ', type: 'main' };
function fixture() {
  let now = 0;
  const state = { user: { ...baseOwner } as any, branch: { ...branch } as any, error: false, wrongId: false, duplicate: false, calls: [] as any[] };
  const database = {
    from(table: string) {
      const call: any = { table }; state.calls.push(call);
      const query: any = {
        select(columns: string) { call.columns = columns; return query; },
        eq(column: string, value: string) { call[column] = value; return query; },
        limit(limit: number) { call.limit = limit; return query; },
        async abortSignal(signal: AbortSignal) {
          call.signal = signal;
          if (state.error) return { data: null, error: { message: 'private SQL and password must never leak' } };
          const row = table === 'users' ? state.user : state.branch;
          const data = row && row.id === call.id ? [{ ...row, ...(state.wrongId ? { id: 'other' } : {}) }] : [];
          return { data: state.duplicate ? [...data, ...data] : data, error: null };
        },
      };
      return query;
    },
  };
  const access = createAgentUserAccess({ database, signingSecret: secret, clock: () => now });
  return { state, access, database, setNow(value: number) { now = value; } };
}
const rejects = (promise: Promise<unknown>, status: number, code?: string) => assert.rejects(promise, (error: unknown) => {
  assert.ok(error instanceof AgentApiError);
  assert.equal(error.status, status);
  if (code) assert.equal(error.code, code);
  assert.doesNotMatch(error.message, /private SQL|correct test password/);
  return true;
});
const profile = (role: AgentOwnerProfile['role'] = 'tutor', branchId = 'main'): AgentOwnerProfile => ({ id: baseOwner.id, username: baseOwner.username, fullName: baseOwner.full_name, role, branchId });
const policyBranch = (id = 'main', type: AgentOwnerBranch['type'] = 'main', name = 'Demo branch'): AgentOwnerBranch => ({ id, type, name });
const fingerprint = (password = baseOwner.password) => createHmac('sha256', Buffer.from(secret, 'base64url'))
  .update(`icc-owner-password-v1\0${JSON.stringify([baseOwner.id, password])}`).digest('base64url');
const grant = (overrides: Partial<StoredAgentUserGrant> = {}): StoredAgentUserGrant => ({ id: 'key-1', ownerId: baseOwner.id,
  passwordFingerprint: fingerprint(), ...deriveAgentUserPolicy(profile('master'), policyBranch()), ...overrides });

test('exact owner ID login verifies database password, returns sanitized profile and unpredictable 5 minute session', async () => {
  const { access, state } = fixture();
  const login = await access.login({ userId: baseOwner.id, password: baseOwner.password });
  const second = await access.login({ userId: baseOwner.id, password: baseOwner.password });
  assert.equal(access.configured, true);
  assert.equal(login.expiresAt, '1970-01-01T00:05:00.000Z');
  assert.notEqual(login.sessionToken, second.sessionToken);
  assert.deepEqual(login.user, profile());
  assert.doesNotMatch(JSON.stringify(login), /correct test password|password"|passwordHash/);
  const payload = JSON.parse(Buffer.from(login.sessionToken.slice('icc_manage_'.length).split('.')[0], 'base64url').toString());
  assert.deepEqual(Object.keys(payload).sort(), ['exp', 'iat', 'nonce', 'ownerBranchId', 'ownerId', 'ownerRole', 'pwFingerprint', 'v']);
  assert.equal(payload.ownerRole, 'tutor'); assert.equal(payload.ownerBranchId, 'main');
  assert.equal(payload.exp - payload.iat, 300);
  assert.doesNotMatch(JSON.stringify(payload), /correct test password/);
  assert.equal(state.calls.filter(call => call.table === 'users').every(call => call.id === baseOwner.id && call.limit === 2 && call.signal instanceof AbortSignal), true);
  assert.equal(state.calls.every(call => !call.columns.includes('*')), true);
  await rejects(access.login({ userId: baseOwner.username, password: baseOwner.password }), 401);
  await rejects(access.login({ userId: ` ${baseOwner.id}`, password: baseOwner.password }), 401);
});

test('legacy trimming and asynchronous bcrypt password compatibility do not issue password migration writes', async () => {
  const { access, state } = fixture();
  state.user.password = '  old password  ';
  await access.login({ userId: baseOwner.id, password: ' old password ' });
  state.user.password = await bcrypt.hash('bcrypt password', 4);
  await access.login({ userId: baseOwner.id, password: ' bcrypt password ' });
  await rejects(access.login({ userId: baseOwner.id, password: 'wrong' }), 401);
  assert.equal(state.calls.every(call => ['users', 'branches'].includes(call.table)), true);
});

test('default password, shared terminal, resigned or unknown role cannot issue personal sessions', async () => {
  const { access, state } = fixture();
  for (const password of [' icancode ', await bcrypt.hash('icancode', 4)]) {
    state.user.password = password;
    await rejects(access.login({ userId: baseOwner.id, password: 'icancode' }), 403, 'PASSWORD_CHANGE_REQUIRED');
  }
  state.user.password = baseOwner.password;
  for (const role of ['terminal', 'resigned', 'owner', null]) {
    state.user.role = role;
    await rejects(access.login({ userId: baseOwner.id, password: baseOwner.password }), role === null ? 503 : 403);
  }
});

test('missing/invalid signing secret disables only this module and invalid caller role/input is never trusted', async () => {
  const { database, state, access } = fixture();
  for (const signingSecret of [undefined, '', 'x'.repeat(32), `${secret}=`, ' '.repeat(43)]) {
    const disabled = createAgentUserAccess({ database, signingSecret });
    assert.equal(disabled.configured, false);
    await rejects(disabled.login({ userId: baseOwner.id, password: baseOwner.password }), 503, 'AGENT_MANAGEMENT_NOT_CONFIGURED');
  }
  assert.equal(state.calls.length, 0);
  for (const input of [null, { userId: baseOwner.id, password: baseOwner.password, role: 'master' }, { userId: baseOwner.id, password: 'x'.repeat(1025) }, { userId: 'x\n', password: 'x' }]) {
    await rejects(access.login(input as any), 401);
  }
  assert.equal(state.calls.length, 0);
});

test('HMAC, token format, expiry and future-issued sessions fail before any database request', async () => {
  const { access, state, setNow } = fixture();
  const { sessionToken } = await access.login({ userId: baseOwner.id, password: baseOwner.password });
  state.calls.length = 0;
  for (const value of [null, `${sessionToken}\n`, `${sessionToken}.extra`, `${sessionToken}=`, sessionToken.replace('icc_manage_', 'Bearer '), sessionToken.slice(0, -2) + 'AA', 'x'.repeat(4097)]) {
    await rejects(access.authenticateSession(value as any), 401);
  }
  assert.equal(state.calls.length, 0);
  setNow(300_000);
  await rejects(access.authenticateSession(sessionToken), 401);
  assert.equal(state.calls.length, 0);
  setNow(299_999);
  assert.equal((await access.authenticateSession(sessionToken)).user.id, baseOwner.id);
  setNow(600_000);
  const future = await access.login({ userId: baseOwner.id, password: baseOwner.password });
  setNow(599_000);
  await rejects(access.authenticateSession(future.sessionToken), 401);
});

test('validly signed but malformed/extended session payloads are rejected', async () => {
  const { access, setNow } = fixture(); setNow(1000);
  const token = (payload: any) => {
    const encoded = Buffer.from(JSON.stringify(payload)).toString('base64url');
    const sig = createHmac('sha256', Buffer.from(secret, 'base64url')).update(`icc-owner-session-v1\0${encoded}`).digest('base64url');
    return `icc_manage_${encoded}.${sig}`;
  };
  const good = { v: 1, ownerId: baseOwner.id, ownerRole: 'tutor', ownerBranchId: 'main', pwFingerprint: 'A'.repeat(43), iat: 1, exp: 301, nonce: 'A'.repeat(22) };
  for (const payload of [null, [], { ...good, exp: 999 }, { ...good, role: 'master' }, { ...good, ownerRole: 'root' }, { ...good, ownerBranchId: '*' }, { ...good, ownerRole: undefined }, { ...good, ownerBranchId: undefined }, { ...good, v: 2 }, { ...good, iat: 1.5 }, { ...good, ownerId: '*' }, { ...good, nonce: '' }]) {
    await rejects(access.authenticateSession(token(payload)), 401);
  }
});

test('management session role or home branch changes require fresh verification, including promotions', async () => {
  const { access, state } = fixture();
  const { sessionToken } = await access.login({ userId: baseOwner.id, password: baseOwner.password });
  state.user.role = 'admin';
  await rejects(access.authenticateSession(sessionToken), 401);
  const admin = await access.login({ userId: baseOwner.id, password: baseOwner.password });
  assert.equal((await access.authenticateSession(admin.sessionToken)).user.role, 'admin');
  state.user.branchId = 'branch-2'; state.branch = { id: 'branch-2', name: 'Demo 2', type: 'branch' };
  await rejects(access.authenticateSession(admin.sessionToken), 401);
  const movedLogin = await access.login({ userId: baseOwner.id, password: baseOwner.password });
  const moved = await access.authenticateSession(movedLogin.sessionToken);
  assert.deepEqual(moved.policy.branchIds, ['branch-2']);
  assert.equal(moved.policy.scopes.includes('courses:read'), true);
  state.user.role = 'resigned';
  await rejects(access.authenticateSession(movedLogin.sessionToken), 401);
  state.user.role = 'tutor'; state.user.password = 'a changed password';
  await rejects(access.authenticateSession(sessionToken), 401);
  state.user = null;
  await rejects(access.authenticateSession(sessionToken), 401);
});

test('Master demotion or promotion cannot reuse a previously verified management session', async () => {
  const { access, state } = fixture();
  state.user.role = 'master';
  const master = await access.login({ userId: baseOwner.id, password: baseOwner.password });
  for (const role of ['admin', 'tutor', 'trainee', 'resigned']) {
    state.user.role = role;
    await rejects(access.authenticateSession(master.sessionToken), 401);
  }
  state.user.role = 'admin';
  const admin = await access.login({ userId: baseOwner.id, password: baseOwner.password });
  state.user.role = 'master';
  await rejects(access.authenticateSession(admin.sessionToken), 401);
});

test('database errors, inconsistent rows and unknown branches fail closed without leaking upstream errors', async () => {
  const { access, state } = fixture();
  state.error = true;
  await rejects(access.login({ userId: baseOwner.id, password: baseOwner.password }), 503);
  state.error = false; state.duplicate = true;
  await rejects(access.login({ userId: baseOwner.id, password: baseOwner.password }), 503);
  state.duplicate = false; state.wrongId = true;
  await rejects(access.login({ userId: baseOwner.id, password: baseOwner.password }), 503);
  state.wrongId = false; state.branch = null;
  await rejects(access.login({ userId: baseOwner.id, password: baseOwner.password }), 403);
  state.user.password = '$2b$31$QMakIcruyTJKf64M3gDO5OZRVWpDqCSvfnmmtdGatBqIzSrmDHbB6';
  await rejects(access.login({ userId: baseOwner.id, password: baseOwner.password }), 503);
});

test('domain policies follow Portal roles and restrict branch-visible data to the home branch', () => {
  assert.deepEqual(deriveAgentUserPolicy(profile('master'), policyBranch()).scopes, [...AGENT_SCOPES]);
  const admin = deriveAgentUserPolicy(profile('admin'), policyBranch());
  assert.deepEqual(admin.branchIds, ['main']); assert.deepEqual(admin.userIds, [baseOwner.id]);
  assert.deepEqual(admin.scopeGrants['courses:read'], { branchIds: ['main'], userIds: [baseOwner.id] });
  assert.deepEqual(admin.scopeGrants['progress:write'], { branchIds: ['main'], userIds: [baseOwner.id] });
  assert.deepEqual(admin.scopeGrants['attendance:read'], { branchIds: ['main', 'fortress-hill'], userIds: ['*'] });
  assert.deepEqual(admin.scopeGrants['shifts:read'], { branchIds: ['main', 'fortress-hill'], userIds: ['*'] });
  assert.deepEqual(admin.scopeGrants['directory:read'], { branchIds: ['main', 'fortress-hill'], userIds: ['*'] });
  assert.deepEqual(admin.scopeGrants['requests:read'], { branchIds: ['main'], userIds: ['*'], fromBranchIds: ['main'] });
  assert.deepEqual(admin.scopeGrants['requests:write'], { branchIds: ['*'], userIds: [baseOwner.id], fromBranchIds: ['main'] });
  const normalAdmin = deriveAgentUserPolicy(profile('admin', 'branch-2'), policyBranch('branch-2', 'branch'));
  assert.equal(normalAdmin.scopes.includes('courses:read'), true);
  assert.equal(normalAdmin.scopes.includes('requests:write'), true);
  assert.deepEqual(normalAdmin.scopeGrants['requests:read']?.fromBranchIds, ['branch-2']);
  assert.deepEqual(normalAdmin.scopeGrants['attendance:read']?.branchIds, ['branch-2']);
  const customHQ = deriveAgentUserPolicy(profile('admin', 'other-hq'), policyBranch('other-hq', 'main'));
  assert.deepEqual(customHQ.scopeGrants['requests:read']?.fromBranchIds, ['other-hq']);
  const warehouseAdmin = deriveAgentUserPolicy(profile('admin', 'store'), policyBranch('store', 'warehouse'));
  assert.equal(warehouseAdmin.scopes.includes('requests:read'), true);
  assert.deepEqual(warehouseAdmin.scopeGrants['requests:read'], { branchIds: ['store'], userIds: ['*'], fromBranchIds: ['*'] });
  assert.equal(warehouseAdmin.scopes.includes('requests:write'), false);
  for (const scope of ['accounts:write', 'certificates:write', 'exams:write', 'parts:write'] as const) {
    assert.equal(warehouseAdmin.scopes.includes(scope), false);
    assert.deepEqual(normalAdmin.scopeGrants[scope], { branchIds: ['branch-2'], userIds: [baseOwner.id] });
  }
  for (const role of ['tutor', 'trainee'] as const) {
    const own = deriveAgentUserPolicy(profile(role), policyBranch());
    assert.deepEqual(own.userIds, [baseOwner.id]); assert.deepEqual(own.branchIds, ['main']);
    assert.equal(own.scopes.some(scope => /^(requests|parts|accounts|exams|certificates):/.test(scope)), false);
    for (const scope of ['course-checkin:write', 'expenses:read', 'expenses:write'] as const) {
      assert.deepEqual(own.scopeGrants[scope], { branchIds: ['main'], userIds: [baseOwner.id] });
    }
    assert.equal(own.scopes.includes('inventory:read'), role === 'tutor');
    assert.deepEqual(own.scopeGrants['attendance:read'], { branchIds: ['main', 'fortress-hill'], userIds: [baseOwner.id] });
    assert.deepEqual(own.scopeGrants['shifts:write'], { branchIds: ['main', 'fortress-hill'], userIds: [baseOwner.id] });
    assert.deepEqual(own.scopeGrants['directory:read'], { branchIds: ['main', 'fortress-hill'], userIds: [baseOwner.id] });
  }
  for (const id of ['fortress-hill', 'fortress_hill', 'fh']) {
    assert.equal(deriveAgentUserPolicy(profile('tutor', id), policyBranch(id, 'branch')).scopes.includes('courses:read'), true);
  }
  assert.equal(deriveAgentUserPolicy(profile('tutor', 'custom'), policyBranch('custom', 'branch', '炮台山中心')).scopes.includes('courses:read'), true);
  assert.throws(() => deriveAgentUserPolicy(profile('tutor'), policyBranch('other')), AgentApiError);
});

test('each agent request intersects saved issuance grants with fresh current role and branch, never expanding on promotion', async () => {
  const { access, state } = fixture();
  state.user.role = 'master';
  const all = await access.resolvePrincipal(grant());
  assert.deepEqual(all.branchIds, ['main']); assert.equal(all.ownerId, baseOwner.id);
  assert.deepEqual(all.scopeGrants['courses:read'], { branchIds: ['*'], userIds: ['*'] });
  const homeLedger = { branchIds: ['main'], userIds: [baseOwner.id] };
  assert.deepEqual(all.scopeGrants['stock-ledger:read'], homeLedger);
  const inventoryOnly = await access.resolvePrincipal(grant({ scopes: ['inventory:read'], scopeGrants: {} }));
  assert.equal(inventoryOnly.scopes.includes('stock-ledger:read'), false);
  state.user.role = 'tutor';
  const downgraded = await access.resolvePrincipal(grant());
  assert.deepEqual(downgraded.userIds, [baseOwner.id]); assert.deepEqual(downgraded.branchIds, ['main']);
  assert.equal(downgraded.scopes.includes('requests:write'), false);
  const priorAdmin = grant(deriveAgentUserPolicy(profile('admin'), policyBranch()));
  state.user.role = 'master';
  const promoted = await access.resolvePrincipal(priorAdmin);
  assert.equal(downgraded.scopes.includes('stock-ledger:read'), false);
  assert.deepEqual(promoted.scopeGrants['stock-ledger:read'], homeLedger);
  assert.deepEqual(promoted.scopeGrants['courses:read']?.userIds, [baseOwner.id]); assert.deepEqual(promoted.branchIds, ['main']);
  assert.deepEqual(promoted.scopeGrants['requests:write']?.fromBranchIds, ['main']);
  state.user.role = 'tutor'; state.user.branchId = 'branch-2'; state.branch = { id: 'branch-2', type: 'branch', name: 'Demo 2' };
  await rejects(access.resolvePrincipal(priorAdmin), 403);
  state.user = null;
  await rejects(access.resolvePrincipal(grant()), 401);
});

test('stored malformed grants, empty intersections and a newly default password are denied; scopes cannot be caller-created', async () => {
  const { access, state } = fixture();
  for (const invalid of [grant({ scopes: ['root:all' as any] }), grant({ scopes: [] }), grant({ userIds: ['other'], scopeGrants: {} }), grant({ branchIds: [], scopeGrants: {} }),
    grant({ scopeGrants: undefined as any }), grant({ userIds: ['*', baseOwner.id] }), grant({ scopes: ['directory:read', 'directory:read'] }),
    grant({ scopeGrants: { 'requests:write': { branchIds: ['*'], userIds: [baseOwner.id] } } }),
    grant({ scopeGrants: { 'inventory:read': { branchIds: ['*'], userIds: [baseOwner.id], evil: true } } as any })]) {
    await rejects(access.resolvePrincipal(invalid), 403);
  }
  const narrow = await access.resolvePrincipal(grant({ scopes: ['directory:read'], scopeGrants: {} }));
  assert.deepEqual(narrow.scopes, ['directory:read']);
  assert.deepEqual(narrow.scopeGrants['directory:read'], { branchIds: ['main'], userIds: [baseOwner.id] });
  state.user.password = 'icancode';
  await rejects(access.resolvePrincipal(grant()), 401);
  await rejects(access.resolvePrincipal(grant({ passwordFingerprint: fingerprint('icancode') })), 403, 'PASSWORD_CHANGE_REQUIRED');
});

test('branch transfer invalidates a previously issued key even with old wildcard grants', async () => {
  const { access, state } = fixture();
  const old = grant();
  state.user.role = 'admin'; state.user.branchId = 'new-branch'; state.branch = { id: 'new-branch', type: 'branch', name: 'Demo new branch' };
  await rejects(access.resolvePrincipal(old), 403);
});

test('an existing wildcard grant is narrowed to the current branch and never gains new scopes', async () => {
  const { access, state } = fixture();
  state.user.role = 'tutor';
  const prior = grant({ scopes: ['shifts:read','attendance:read','directory:read'] });
  const current = await access.resolvePrincipal(prior);
  assert.deepEqual(current.scopes, prior.scopes);
  for (const scope of current.scopes) assert.deepEqual(current.scopeGrants[scope], { branchIds:['main', 'fortress-hill'], userIds:[baseOwner.id] });
});

test('bad injected clock is sanitized and password fingerprints cannot be reused under another signing secret', async () => {
  const { database, access } = fixture();
  for (const clock of [() => NaN, () => -1, () => { throw new Error('private SQL'); }]) {
    const badClock = createAgentUserAccess({ database, signingSecret: secret, clock });
    await rejects(badClock.login({ userId: baseOwner.id, password: baseOwner.password }), 503);
  }
  const { sessionToken } = await access.login({ userId: baseOwner.id, password: baseOwner.password });
  const rotated = createAgentUserAccess({ database, signingSecret: Buffer.alloc(32, 32).toString('base64url'), clock: () => 0 });
  await rejects(rotated.authenticateSession(sessionToken), 401);
});

test('stock writes are Master-only opt-ins, independent from each other and home ledger', async () => {
  const { access, state } = fixture();
  state.user.role = 'master';
  const writes = ['stock-restock:write', 'stock-adjust:write'] as const;
  for (const scope of writes) {
    const issued = grant({scopes: ['inventory:read', scope, 'stock-ledger:read']});
    const current = await access.resolvePrincipal(issued);
    assert.deepEqual(current.scopes, issued.scopes);
    assert.deepEqual(current.scopeGrants[scope], {branchIds:['*'],userIds:['*']});
    assert.deepEqual(current.scopeGrants['stock-ledger:read']?.branchIds, ['main']);
    for (const role of ['admin','tutor']) {
      state.user.role = role;
      const downgraded = await access.resolvePrincipal(issued);
      for (const write of writes) assert.equal(downgraded.scopes.includes(write), false);
    }
    state.user.role = 'master';
  }
  const old = await access.resolvePrincipal(grant({scopes:['inventory:read']}));
  assert.deepEqual(old.scopes,['inventory:read']);
});
