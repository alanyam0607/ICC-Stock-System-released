import test from 'node:test';
import assert from 'node:assert/strict';
import bcrypt from 'bcryptjs';
import { createPortalAccounts } from '../lib/portalAccounts';
import { createPortalAuth, toSafePortalUser, type PortalAuthentication } from '../lib/portalAuth';
import { AgentApiError } from '../lib/agentTypes';

type Row = Record<string, any>;
const SECRET = Buffer.alloc(32, 53).toString('base64url');
const row = (id: string, role = 'tutor', branchId = 'main') => ({ id, username: id, full_name: id, tutor_id: `T-${id}`, role, branchId,
  password: 'fictional password', email: 'private-email', scrc_url: 'https://example.test/private-scrc', teaching_rate: 150, admin_rate: 0 });
const code = (expected: string | number) => (error: unknown) => { assert.ok(error instanceof AgentApiError); assert.equal(typeof expected === 'number' ? error.status : error.code, expected); assert.doesNotMatch(error.message, /private SQL|fictional password/); return true; };
function fixture() {
  const data: Record<string, Row[]> = { users: [row('master', 'master'), row('admin', 'admin'), row('self'), row('other', 'tutor', 'elsewhere'), row('other-master', 'master')],
    branches: [{ id: 'main', name: 'HQ', type: 'main' }, { id: 'elsewhere', name: 'Branch', type: 'branch' }], tutor_invites: [] };
  const state = { calls: [] as any[], hook: undefined as undefined | ((call: any, normal: () => any) => any), rpc: undefined as undefined | ((name: string, args: any) => any) };
  const db = {
    from(table: string) {
      assert.ok(Object.hasOwn(data, table));
      const call: any = { table, op: 'read', filters: [], offset: 0, count: Infinity };
      const q: any = { select(columns: string) { call.columns = columns; return q; },
        eq(col: string, value: any) { call.filters.push(['eq', col, value]); return q; }, in(col: string, value: any) { call.filters.push(['in', col, value]); return q; },
        order() { return q; }, limit(n: number) { call.count = n; return q; }, range(a: number, b: number) { call.offset = a; call.count = b - a + 1; return q; },
        insert(payload: Row) { call.op = 'insert'; call.payload = structuredClone(payload); return q; }, update(payload: Row) { call.op = 'update'; call.payload = structuredClone(payload); return q; },
        abortSignal(signal: AbortSignal) { call.signal = signal; return q; },
        then(resolve: any, reject: any) { return Promise.resolve().then(() => {
          state.calls.push(call); assert.ok(call.signal instanceof AbortSignal);
          const normal = () => {
            const matches = (r: Row) => call.filters.every(([op, col, value]: any[]) => op === 'eq' ? r[col] === value : value.includes(r[col]));
            let rows: Row[];
            if (call.op === 'insert') {
              if (data[table].some(r => r.id === call.payload.id)) return { data: null, error: { code: '23505' } };
              data[table].push(structuredClone(call.payload)); rows = [data[table].at(-1)!];
            } else { rows = data[table].filter(matches); if (call.op === 'update') rows.forEach(r => Object.assign(r, call.payload)); }
            return { data: rows.slice(call.offset, call.offset + call.count).map(r => Object.fromEntries(call.columns.split(',').map((c: string) => [c, structuredClone(r[c] ?? null)]))), error: null };
          }; return state.hook ? state.hook(call, normal) : normal();
        }).then(resolve, reject); },
      }; return q;
    },
    rpc(name: string, args: any) { return { async abortSignal(signal: AbortSignal) { assert.ok(signal instanceof AbortSignal); state.calls.push({ rpc: name, args }); return state.rpc?.(name, args) ?? { data: null, error: true }; } }; },
  };
  const auth = createPortalAuth({ database: db, signingSecret: SECRET });
  const accounts = createPortalAccounts({ database: db, auth, signingSecret: SECRET });
  const actor = (id: string): PortalAuthentication => { const r = data.users.find(r => r.id === id)!; return { user: toSafePortalUser(r), rawUser: r as any, requiresPasswordChange: false }; };
  return { data, state, accounts, actor };
}
const params = (value = '') => new URLSearchParams(value);

test('directory never returns passwords and limits private details to self, master or same-branch non-master admin targets', async () => {
  const f = fixture();
  const tutor = await f.accounts.list('users', f.actor('self'), params('select=*'));
  assert.equal(tutor.find(r => r.id === 'self').email, 'private-email');
  for (const r of tutor.filter(r => r.id !== 'self')) for (const key of ['email', 'scrc_url', 'teaching_rate', 'admin_rate']) assert.equal(key in r, false);
  const admin = await f.accounts.list('users', f.actor('admin'), params());
  assert.equal(admin.find(r => r.id === 'self').teaching_rate, 150);
  assert.equal(admin.some(r => r.id === 'other'), false); assert.equal(tutor.some(r => r.id === 'other'), false); assert.equal('email' in admin.find(r => r.id === 'master'), false);
  const master = await f.accounts.list('users', f.actor('master'), params());
  assert.ok(master.every(r => r.email === 'private-email'));
  assert.doesNotMatch(JSON.stringify([tutor, admin, master]), /fictional password|"password"/);
  await assert.rejects(f.accounts.list('users', null, params()), code(403));
  assert.deepEqual(await f.accounts.list('branches', null, params()), f.data.branches);
});

test('Main and Fortress Hill admin/terminal share safe attendance directory while keeping cross-branch private fields and edits blocked', async () => {
  const f = fixture();
  f.data.branches.push({ id: 'fortress-hill', name: 'Fortress Hill', type: 'branch' });
  f.data.users.push(
    row('fh-admin', 'admin', 'fortress-hill'),
    row('fh-term', 'terminal', 'fortress-hill'),
    row('fh-tutor', 'tutor', 'fortress-hill'),
    row('main-term', 'terminal', 'main'),
  );
  for (const actorId of ['admin', 'main-term', 'fh-admin', 'fh-term']) {
    const list = await f.accounts.list('users', f.actor(actorId), params());
    assert.ok(list.some(r => r.id === 'self'), `${actorId} should see main staff`);
    assert.ok(list.some(r => r.id === 'fh-tutor'), `${actorId} should see fortress-hill staff`);
    assert.equal(list.some(r => r.id === 'other'), false, `${actorId} must not see unrelated branch staff`);
  }
  const mainAdminList = await f.accounts.list('users', f.actor('admin'), params());
  const fhRowSeenByMain = mainAdminList.find(r => r.id === 'fh-tutor');
  for (const key of ['email', 'scrc_url', 'teaching_rate', 'admin_rate']) assert.equal(key in fhRowSeenByMain, false);
  await assert.rejects(f.accounts.mutate('users', 'PATCH', f.actor('admin'), params('id=eq.fh-tutor'), { email: 'x' }), code(403));
  await assert.rejects(f.accounts.mutate('users', 'PATCH', f.actor('fh-admin'), params('id=eq.self'), { email: 'x' }), code(403));
});

test('query language is allowlisted; password, nested selection, OR filters, duplicate params and bulk mutations are rejected', async () => {
  const f = fixture(), master = f.actor('master');
  for (const query of ['select=password', 'select=users(*)', 'or=(role.eq.master)', 'order=password.asc', 'id=neq.self', 'role=eq.tutor&role=eq.master', 'limit=1001', 'offset=10001']) {
    await assert.rejects(f.accounts.list('users', master, params(query)), code(400));
  }
  for (const query of ['', 'id=in.(self,other)', 'id=eq.self&id=eq.other', 'id=eq.self&role=eq.tutor']) {
    await assert.rejects(f.accounts.mutate('users', 'PATCH', master, params(query), { email: 'new@example.test' }), code(400));
  }
  await assert.rejects(f.accounts.mutate('users', 'POST', master, params(), [row('a'), row('b')]), code(400));
  assert.equal(f.state.calls.filter(c => c.op !== 'read').length, 0);
});

test('self updates allow contact fields only; admin cannot cross branch, edit master, promote master or transfer self', async () => {
  const f = fixture();
  const updated = await f.accounts.mutate('users', 'PATCH', f.actor('self'), params('id=eq.self'), { email: 'self@example.test' });
  assert.equal(updated[0].email, 'self@example.test');
  await assert.rejects(f.accounts.mutate('users', 'PATCH', f.actor('self'), params('id=eq.self'), { role: 'master' }), code(403));
  for (const [target, body] of [['other', { email: 'x' }], ['master', { email: 'x' }], ['self', { role: 'master' }], ['self', { branchId: 'elsewhere' }]] as const) {
    await assert.rejects(f.accounts.mutate('users', 'PATCH', f.actor('admin'), params(`id=eq.${target}`), body), code(403));
  }
  await assert.rejects(f.accounts.mutate('users', 'PATCH', f.actor('admin'), params('id=eq.admin'), { role: 'resigned' }), code(409));
  await assert.rejects(f.accounts.mutate('users', 'PATCH', f.actor('master'), params('id=eq.master'), { password: 'new pass' }), code(409));
  await assert.rejects(f.accounts.mutate('users', 'DELETE', f.actor('master'), params('id=eq.other-master'), null), code(409));
});

test('user deletion is resignation with CAS and concurrent branch transfer prevents old-branch admin writes', async () => {
  const f = fixture();
  const removed = await f.accounts.mutate('users', 'DELETE', f.actor('admin'), params('id=eq.self'), null);
  assert.equal(removed[0].role, 'resigned'); assert.equal(f.data.users.find(r => r.id === 'self')?.role, 'resigned');
  assert.equal(f.data.users.length, 5);
  const moved = fixture();
  moved.state.hook = (call, normal) => { if (call.op === 'update') moved.data.users.find(r => r.id === 'self')!.branchId = 'elsewhere'; return normal(); };
  await assert.rejects(moved.accounts.mutate('users', 'PATCH', moved.actor('admin'), params('id=eq.self'), { email: 'must-not-write' }), code(409));
  assert.equal(moved.data.users.find(r => r.id === 'self')!.email, 'private-email');
});

test('account creation hashes plaintext only on server; unsupported fields and failed/zero-row writes never report success', async () => {
  const f = fixture(), body = { id: 'new-tutor', username: 'new.tutor', branchId: 'main', role: 'tutor', password: 'new pass', full_name: 'New Tutor', teaching_rate: 0 };
  const created = await f.accounts.mutate('users', 'POST', f.actor('admin'), params(), body);
  assert.equal(created[0].id, body.id); assert.equal(await bcrypt.compare('new pass', f.data.users.at(-1)!.password), true);
  assert.equal('password' in created[0], false); assert.equal(body.password, 'new pass');
  await assert.rejects(f.accounts.mutate('users', 'POST', f.actor('admin'), params(), { ...body, id: 'escalate', role: 'master' }), code(403));
  await assert.rejects(f.accounts.mutate('users', 'POST', f.actor('master'), params(), { ...body, id: 'bad', unrecognized: true }), code(400));
  for (const response of [{ data: null, error: { message: 'private SQL' } }, { data: [], error: null }]) {
    f.state.hook = (call, normal) => call.op === 'update' ? response : normal();
    await assert.rejects(f.accounts.mutate('users', 'PATCH', f.actor('admin'), params('id=eq.self'), { email: 'unconfirmed' }), code(response.error ? 503 : 409));
  }
});

test('only master mutates branches; deletion calls atomic service RPC and uncertain failures never claim confirmed success', async () => {
  const f = fixture();
  await assert.rejects(f.accounts.mutate('branches', 'POST', f.actor('admin'), params(), { id: 'x', name: 'X', type: 'branch' }), code(403));
  f.state.rpc = (name, args) => { assert.equal(name, 'portal_delete_unused_branch'); assert.deepEqual(args, { p_id: 'elsewhere' }); return { data: [f.data.branches[1]], error: null }; };
  const deleted = await f.accounts.mutate('branches', 'DELETE', f.actor('master'), params('id=eq.elsewhere'), null);
  assert.equal(deleted[0].id, 'elsewhere');
  f.state.rpc = () => ({ data: null, error: { message: 'private SQL transport failure' } });
  await assert.rejects(f.accounts.mutate('branches', 'DELETE', f.actor('master'), params('id=eq.elsewhere'), null), error => {
    assert.ok(error instanceof AgentApiError); assert.notEqual(error.status, 200); assert.doesNotMatch(error.message, /private SQL|未有刪除任何資料/); return true;
  });
  f.state.rpc = () => { f.data.branches = f.data.branches.filter(r => r.id !== 'elsewhere'); return { data: null, error: true }; };
  const reconciled = await f.accounts.mutate('branches', 'DELETE', f.actor('master'), params('id=eq.elsewhere'), null);
  assert.equal(reconciled[0].id, 'elsewhere', 'lost commit response is confirmed by exact-ID absence');
});

test('same-ID stale representations cannot confirm user or branch field changes', async () => {
  const f = fixture();
  f.state.hook = (call, normal) => call.op === 'update' ? { data: call.table === 'users'
    ? [toSafePortalUser(f.data.users.find(r => r.id === 'self'))] : [f.data.branches[1]], error: null } : normal();
  await assert.rejects(f.accounts.mutate('users', 'PATCH', f.actor('admin'), params('id=eq.self'), { email: 'new@example.test' }), code(409));
  await assert.rejects(f.accounts.mutate('branches', 'PATCH', f.actor('master'), params('id=eq.elsewhere'), { name: 'New branch name', type: 'branch' }), code(409));
});

test('invite management is administrator-only, scoped by branch, and rejects invalid stored role or expiry', async () => {
  const f = fixture(), token = `inv_${'A'.repeat(43)}`;
  await assert.rejects(f.accounts.list('tutor_invites', f.actor('self'), params()), code(403));
  const payload = { id: 'invite-1', token, branch_id: 'main', role: 'tutor', expires_at: null, status: 'used', created_by: 'forged' };
  const created = await f.accounts.mutate('tutor_invites', 'POST', f.actor('admin'), params(), payload);
  assert.equal(created[0].status, 'active'); assert.equal(created[0].created_by, 'admin');
  await assert.rejects(f.accounts.mutate('tutor_invites', 'POST', f.actor('admin'), params(), { ...payload, id: 'invite-2', branch_id: 'elsewhere' }), code(403));
  f.data.tutor_invites.push({ ...created[0], id: 'foreign', token: `inv_${'B'.repeat(43)}`, branch_id: 'elsewhere' });
  const own = await f.accounts.list('tutor_invites', f.actor('admin'), params()); assert.equal(own.length, 1);
  assert.deepEqual(await f.accounts.invite(token), { invite: { branch_id: 'main', role: 'tutor', expires_at: null }, branch: f.data.branches[0] });
  f.data.tutor_invites[0].role = 'master'; await assert.rejects(f.accounts.invite(token), error => error instanceof AgentApiError);
  f.data.tutor_invites[0].role = 'tutor'; f.data.tutor_invites[0].expires_at = 'not-a-date'; await assert.rejects(f.accounts.invite(token), error => error instanceof AgentApiError);
});

test('registration derives role/branch from invite, hashes server-side and requires matching atomic RPC confirmation', async () => {
  const f = fixture(), token = `inv_${'C'.repeat(43)}`;
  f.data.tutor_invites.push({ id: 'inv', token, branch_id: 'main', role: 'trainee', expires_at: null, status: 'active' });
  const body = { inviteToken: token, user: { id: 'registered', username: 'registered', full_name: 'Fictional new', password: 'new password' } };
  f.state.rpc = async (name, args) => {
    assert.equal(name, 'portal_register_from_invite'); assert.equal(args.p_token, token);
    assert.equal(args.p_user.role, 'trainee'); assert.equal(args.p_user.branchId, 'main'); assert.match(args.p_fingerprint, /^[a-f0-9]{64}$/);
    assert.equal(await bcrypt.compare('new password', args.p_user.password), true);
    return { data: [args.p_user], error: null };
  };
  const created = await f.accounts.register(body); assert.equal(created.user.id, 'registered'); assert.equal('password' in created.user, false);
  await assert.rejects(f.accounts.register({ ...body, user: { ...body.user, role: 'master' } }), code(400));
  f.state.rpc = () => ({ data: [], error: null }); await assert.rejects(f.accounts.register(body), code(409));
});
