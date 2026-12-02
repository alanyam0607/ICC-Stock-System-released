import assert from 'node:assert/strict';
import test from 'node:test';
import { createPortalBusiness, checkBusinessQuery } from '../lib/portalBusiness';
import { PORTAL_BUSINESS_TABLES } from '../lib/portalBusinessTables';
import { portalBusinessColumns } from '../lib/portalBusinessColumns';
const user = { role: 'tutor', id: 't1', branchId: 'b1', username: 'Tutor' };
test('business allowlists agree and preserve simple pagination, filters, stock upserts', () => {
  assert.deepEqual([...portalBusinessColumns.keys()].sort(), [...PORTAL_BUSINESS_TABLES].sort());
  const q = new URLSearchParams(
    'order=id.asc&limit=1000&offset=4000&session_date=gte.2026-12-01&session_date=lte.2026-12-07&select=id',
  );
  const plan = checkBusinessQuery('school_course_sessions', 'GET', q, '', user);
  assert.deepEqual(plan.fields, ['id']);
  assert.ok(q.get('select')?.includes('main_tutor_id'));
  assert.deepEqual(q.getAll('session_date'), ['gte.2026-12-01', 'lte.2026-12-07']);
  const up = checkBusinessQuery(
    'stocks',
    'POST',
    new URLSearchParams('on_conflict=branch_id,item_id&columns="branch_id","item_id","quantity"'),
    'resolution=merge-duplicates,return=representation',
    user,
  );
  assert.equal(up.wantsRows, true);
});
test('only plain reviewed columns, methods and filters can reach RLS', () => {
  for (const query of [
    'select=account:assistant_tutors',
    'select=users(*)',
    'order=main_tutor_rate',
    'main_tutor_rate=eq.20',
    'select=*&select=id',
    'select=not_reviewed',
    'or=(id.eq.1)',
    'limit=-1',
  ])
    assert.throws(() => checkBusinessQuery('school_courses', 'GET', new URLSearchParams(query), '', user));
  for (const [table, method, prefer] of [
    ['users', 'GET', ''],
    ['stocks', 'DELETE', ''],
    ['stocks', 'PUT', ''],
    ['stock_movements', 'POST', 'resolution=merge-duplicates'],
    ['stock_movements', 'GET', ''],
    ['stocks', 'POST', 'tx=rollback'],
  ])
    assert.throws(() => checkBusinessQuery(table, method, new URLSearchParams(), prefer, user));
});
function fixture(response = () => Response.json([{ id: 's', extra: 'NOT_VISIBLE' }])) {
  const calls: any[] = [];
  let mints = 0;
  const business = createPortalBusiness({
    url: 'https://db.invalid',
    publicKey: 'sb_publishable_fixture',
    authenticate: async (cookie) => {
      assert.equal(cookie, 'verified');
      return { user, sessionExpiry: Date.now() + 60000, rawUser: { password: 'fake' } } as any;
    },
    db: {
      rpc(name: string, args: any) {
        assert.equal(name, 'portal_issue_ticket');
        assert.equal(args.p_id, user.id);
        assert.equal(args.p_role, user.role);
        assert.equal(args.p_password_digest.length, 64);
        mints++;
        return { abortSignal: async () => ({ data: 'b'.repeat(64) }) };
      },
    } as any,
    fetcher: async (url, init) => {
      calls.push({ url: String(url), ...init });
      return response();
    },
  });
  const send = async (method = 'GET', query = 'select=id', cookie = 'verified') => {
    const res: any = {
      status(code: number) {
        res.code = code;
        return res;
      },
      json(obj: any) {
        res.data = obj;
      },
      setHeader() {},
      end() {},
    };
    const h: any = {
      authorization: 'NOT_FORWARDED',
      cookie: 'NOT_FORWARDED',
      'x-icc-ticket': 'NOT_FORWARDED',
    };
    await business.handle(
      {
        originalUrl: '/api/portal/v1/data/tutor_shifts?' + query,
        get: (name: string) => h[name],
        method,
        body: { tutor_note: 'note' },
      } as any,
      res,
      'tutor_shifts',
      cookie,
    );
    return res;
  };
  return {
    send,
    calls,
    get mints() {
      return mints;
    },
  };
}
test('parallel pages share a server ticket and never forward credentials or leak upstream fields', async () => {
  const f = fixture();
  for (const res of await Promise.all([f.send(), f.send()])) assert.deepEqual(res.data, [{ id: 's' }]);
  assert.equal(f.mints, 1);
  for (const call of f.calls) {
    assert.equal(call.headers.get('x-icc-ticket'), 'b'.repeat(64));
    assert.equal(call.headers.has('cookie'), false);
    assert.equal(call.headers.has('authorization'), false);
    assert.equal(call.redirect, 'error');
  }
  await assert.rejects(f.send('GET', 'select=id', 'invalid'));
  assert.equal(f.calls.length, 2);
});
test('stale permissions invalidate cache, sanitizer hides SQL and an empty write is never success', async () => {
  const denied = fixture(() => Response.json({ code: '42501', details: 'secret' }, { status: 403 }));
  for (let i = 0; i < 2; i++)
    await assert.rejects(denied.send(), (e: any) => e.status === 403 && !e.message.includes('secret'));
  assert.equal(denied.mints, 2);
  const missing = fixture(() => Response.json([]));
  await assert.rejects(missing.send('PATCH', 'id=eq.s'), (e: any) => e.status === 409);
  assert.equal(missing.calls.length, 1);
});
