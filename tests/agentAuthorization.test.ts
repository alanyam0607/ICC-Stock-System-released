import test from 'node:test';
import assert from 'node:assert/strict';
import { createClient } from '@supabase/supabase-js';
import { createAgentUserAccess, type StoredAgentUserGrant } from '../lib/agentUserAccess';
import { createAgentData } from '../lib/agentData';
import { createAgentSelfSchedule } from '../lib/agentSelfSchedule';
import { createAgentWrites } from '../lib/agentWrites';
import { createAgentAttendance } from '../lib/agentAttendance';
import { applicationActor } from '../lib/agentApplications';
import { assertMasterScope } from '../lib/agentMasterReview';
import { AgentApiError } from '../lib/agentTypes';
import { matchesPostgrestTerm, splitPostgrestLogic } from './postgrestLogic';

type Row = Record<string, any>;
type Role = 'master' | 'admin' | 'tutor' | 'trainee';
const roles: Role[] = ['master', 'admin', 'tutor', 'trainee'];
const dates = { fromDate: '2026-12-01', toDate: '2026-12-31' };
const forbidden = (promise: Promise<unknown>) =>
  assert.rejects(promise, (error: unknown) => error instanceof AgentApiError && error.status === 403);

/** Real SDK + real issued-grant resolution, entirely synthetic and injected transport. */
async function fixture(role: Role) {
  const data: Record<string, Row[]> = {
    branches: [
      { id: 'main', name: 'Mock HQ', type: 'main' },
      { id: 'other', name: 'Mock branch', type: 'branch' },
    ],
    users: roles
      .map<Row>((value) => ({
        id: value,
        username: value,
        full_name: value,
        role: value,
        branchId: 'main',
        password: 'mock-password',
      }))
      .concat([
        {
          id: 'outside',
          username: 'outside',
          full_name: 'outside',
          role: 'tutor',
          branchId: 'other',
          password: 'mock-password',
        },
      ]),
    stocks: [
      { branch_id: 'main', item_id: 'book', quantity: 1 },
      { branch_id: 'other', item_id: 'book', quantity: 2 },
    ],
    inventory_items: [{ id: 'book', name: 'Book', category: 'Textbook' }],
    school_course_sessions: [...roles, 'outside'].map((person) => ({
      id: 'lesson-' + person,
      course_id: 'course',
      course_name: 'Mock class',
      session_date: '2026-12-02',
      start_time: '09:00',
      end_time: '10:00',
      base_duration: 1,
      meal_break_duration: 0,
      main_tutor_id: person,
      main_tutor_status: 'assigned',
      assistant_tutor_id: null,
      assistant_tutor_status: 'not_needed',
      assistant_tutors: [],
      is_public_pool: false,
      is_checked_in: false,
      check_in_time: null,
      check_in_tutor_id: null,
      check_in_tutor_name: null,
      progress_note: null,
      progress_photos: null,
    })),
    attendance_logs: [...roles, 'outside'].map((person) => ({
      id: 'log-' + person,
      user_id: person,
      branch_id: person === 'outside' ? 'other' : 'main',
      timestamp: '2026-12-02T01:00:00Z',
      type: 'IN',
    })),
    tutor_shifts: [...roles, 'outside'].map((person) => ({
      id: 'shift-' + person,
      tutor_id: person,
      branch_id: person === 'outside' ? 'other' : 'main',
      shift_date: '2026-12-02',
      status: 'approved',
      tutor_note: null,
      admin_note: null,
    })),
    applications: [
      {
        id: 'own-request',
        type: 'Material',
        status: 'Pending',
        fromBranchId: 'main',
        toBranchId: 'other',
        createdAt: '2026-12-02T01:00:00Z',
        items: [],
      },
      {
        id: 'inbound-request',
        type: 'Material',
        status: 'Pending',
        fromBranchId: 'other',
        toBranchId: 'main',
        createdAt: '2026-12-02T01:00:00Z',
        items: [],
      },
    ],
  };
  data.attendance_logs.push({
    ...data.attendance_logs.find((row) => row.user_id === role),
    id: 'own-away-log',
    branch_id: 'other',
  });
  data.tutor_shifts.push({
    ...data.tutor_shifts.find((row) => row.tutor_id === role),
    id: 'own-away-shift',
    branch_id: 'other',
  });
  const calls: { table: string; method: string; columns: string[] }[] = [];
  const db = createClient('https://authorization-tests.invalid', 'mock-key', {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: {
      fetch: async (input, init) => {
        const url = new URL(String(input)),
          table = url.pathname.split('/').at(-1)!,
          method = init?.method ?? 'GET';
        assert.equal(url.origin, 'https://authorization-tests.invalid');
        assert.ok(Object.hasOwn(data, table));
        const columns = (url.searchParams.get('select') ?? '').split(',');
        assert.equal(columns.includes('*'), false);
        assert.ok(init?.signal instanceof AbortSignal);
        calls.push({ table, method, columns });
        let found = [...data[table]];
        for (const [field, expression] of url.searchParams) {
          if (['select', 'order', 'offset', 'limit'].includes(field)) continue;
          if (field === 'or')
            found = found.filter((row) =>
              splitPostgrestLogic(expression.slice(1, -1)).some((term) => matchesPostgrestTerm(row, term)),
            );
          else if (expression === 'is.null') found = found.filter((row) => row[field] == null);
          else if (expression.startsWith('eq.') && expression.slice(3).startsWith('['))
            found = found.filter((row) => JSON.stringify(row[field]) === expression.slice(3));
          else found = found.filter((row) => matchesPostgrestTerm(row, `${field}.${expression}`));
        }
        if (method === 'PATCH') {
          const patch = JSON.parse(String(init?.body));
          assert.equal(table, 'school_course_sessions');
          for (const row of found) Object.assign(row, patch);
        } else assert.equal(method, 'GET', 'This cross-role suite does not insert records');
        const order = (url.searchParams.get('order') ?? '')
          .split(',')
          .filter(Boolean)
          .map((value) => value.split('.'));
        found.sort((a, b) => {
          for (const [column, direction] of order) {
            const n = a[column] < b[column] ? -1 : a[column] > b[column] ? 1 : 0;
            if (n) return n * (direction === 'desc' ? -1 : 1);
          }
          return 0;
        });
        const offset = Number(url.searchParams.get('offset') ?? 0),
          limit = Number(url.searchParams.get('limit') ?? 1000);
        return Response.json(
          found
            .slice(offset, offset + limit)
            .map((row) =>
              Object.fromEntries(columns.filter((key) => Object.hasOwn(row, key)).map((key) => [key, row[key]])),
            ),
        );
      },
    },
  });
  const access = createAgentUserAccess({
    database: db,
    signingSecret: Buffer.alloc(32, 41).toString('base64url'),
    clock: () => 1000,
  });
  const login = await access.login({ userId: role, password: 'mock-password' });
  const grant: StoredAgentUserGrant = {
    id: 'key-' + role,
    ownerId: role,
    passwordFingerprint: login.passwordFingerprint,
    ...login.policy,
  };
  const principal = await access.resolvePrincipal(grant);
  calls.length = 0;
  return {
    data,
    calls,
    db,
    access,
    grant,
    principal,
    api: createAgentData(db, principal),
    self: createAgentSelfSchedule(db, principal),
  };
}

test('actual issued role policies constrain directory and inventory independently', async () => {
  for (const role of roles) {
    const f = await fixture(role);
    const users = (await f.api.users()).data.map((row) => row.id).sort();
    assert.deepEqual(
      users,
      role === 'master' ? [...roles, 'outside'].sort() : role === 'admin' ? [...roles].sort() : [role],
    );
    if (role === 'trainee') await forbidden(f.api.inventory());
    else
      assert.deepEqual(
        (await f.api.inventory()).data.map((row) => row.branch_id),
        role === 'master' ? ['main', 'other'] : ['main'],
      );
    if (role !== 'master') {
      await forbidden(f.api.users({ branchId: 'other' }));
      await forbidden(f.api.inventory({ branchId: 'other' }));
    }
    assert.equal(
      f.calls.some((call) => call.columns.includes('password')),
      false,
      'business reads never ask for credentials',
    );
  }
});

test('Admin and tutors can read only their assigned lessons; Master self endpoint remains personal', async () => {
  for (const role of roles) {
    const f = await fixture(role);
    assert.deepEqual(
      (await f.api.courseSessions(dates)).data.map((row) => row.id).sort(),
      role === 'master' ? [...roles, 'outside'].map((id) => 'lesson-' + id).sort() : ['lesson-' + role],
    );
    assert.deepEqual(
      (await f.self.lessons(dates)).data.map((row) => row.id),
      ['lesson-' + role],
    );
    await assert.rejects(f.self.lessons({ ...dates, userId: 'outside' }), (error: any) => error.status === 400);
    if (role !== 'master') {
      await forbidden(f.api.courseSessions({ ...dates, userId: 'outside' }));
      assert.deepEqual((await f.api.courseSessions({ sessionId: 'lesson-outside' })).data, []);
    }
  }
});

test('attendance and staffing rights remain home-branch bounded; self shifts do not inherit Master or Admin team rights', async () => {
  for (const role of roles) {
    const f = await fixture(role);
    const logs = (await f.api.attendance(dates)).data;
    const shifts = (await f.api.shifts(dates)).data;
    if (role === 'master') {
      assert.equal(logs.length, 6);
      assert.equal(shifts.length, 6);
    } else if (role === 'admin') {
      assert.equal(logs.length, 4);
      assert.equal(shifts.length, 4);
    } else {
      assert.deepEqual(
        logs.map((row) => row.id),
        ['log-' + role],
      );
      assert.deepEqual(
        shifts.map((row) => row.id),
        ['shift-' + role],
      );
    }
    assert.deepEqual(
      (await f.self.shifts(dates)).data.map((row) => row.id),
      ['shift-' + role],
    );
    if (role !== 'master') await forbidden(f.api.attendance({ ...dates, branchId: 'other' }));
    await forbidden(
      f.self.submitShift(
        { branchId: 'other', date: '2026-12-02', startTime: '09:00', endTime: '10:00', workType: 'teaching' },
        'mock-key-scope-isolation',
      ),
    );
    assert.equal(
      f.calls.some((call) => call.method !== 'GET'),
      false,
    );
  }
});

test('school request ownership follows origin, not receiving branch; tutors cannot obtain admin application rights', async () => {
  for (const role of roles) {
    const f = await fixture(role);
    if (role === 'master') {
      assert.deepEqual((await f.api.requests(dates)).data.map((row) => row.id).sort(), [
        'inbound-request',
        'own-request',
      ]);
      assert.equal((await applicationActor(f.db, f.principal, 'certificates:read', 'other')).branchId, 'other');
    } else if (role === 'admin') {
      assert.deepEqual(
        (await f.api.requests(dates)).data.map((row) => row.id),
        ['own-request'],
      );
      assert.deepEqual((await f.api.requests({ requestId: 'inbound-request' })).data, []);
      await forbidden(applicationActor(f.db, f.principal, 'certificates:read', 'other'));
    } else {
      await forbidden(f.api.requests(dates));
      await forbidden(applicationActor(f.db, f.principal, 'certificates:read', undefined));
    }
  }
});

test('owner-assigned progress and check-in gates do not inherit unrelated staffing or management rights', async () => {
  for (const role of roles) {
    const f = await fixture(role),
      writes = createAgentWrites(f.db, f.principal);
    const own = { tutorId: role, expectedProgressNote: null, progressNote: 'own progress' };
    assert.equal((await writes.updateProgress('lesson-' + role, own)).confirmed, true);
    await forbidden(writes.updateProgress('lesson-outside', own));
    if (role !== 'master')
      await forbidden(writes.updateProgress('lesson-outside', { ...own, tutorId: 'outside' }));
    const checkin = createAgentAttendance(f.db, f.principal, { clock: () => Date.parse('2026-12-02T03:00:00Z') });
    await forbidden(checkin.checkInLesson('lesson-outside', { confirmArrived: true }));
    assert.equal((await checkin.checkInLesson('lesson-' + role, { confirmArrived: true })).confirmed, true);
  }
});

test('fresh role downgrade narrows an existing Master key across real adapters and removes review/course-management rights', async () => {
  const f = await fixture('master');
  f.data.users.find((row) => row.id === 'master')!.role = 'tutor';
  const downgraded = await f.access.resolvePrincipal(f.grant),
    api = createAgentData(f.db, downgraded);
  assert.deepEqual(
    (await api.users()).data.map((row) => row.id),
    ['master'],
  );
  assert.deepEqual(
    (await api.courseSessions(dates)).data.map((row) => row.id),
    ['lesson-master'],
  );
  assert.deepEqual(
    (await api.inventory()).data.map((row) => row.branch_id),
    ['main'],
  );
  await forbidden(api.requests(dates));
  for (const scope of [
    'applications-review:read',
    'expenses-review:write',
    'shifts-review:write',
    'courses-manage:write',
    'course-leave:write',
  ] as const) {
    assert.throws(
      () => assertMasterScope(downgraded, scope),
      (error: any) => error.status === 403,
    );
  }
  const admin = await fixture('admin');
  admin.data.users.find((row) => row.id === 'admin')!.role = 'master';
  const promoted = await admin.access.resolvePrincipal(admin.grant);
  assert.throws(
    () => assertMasterScope(promoted, 'courses-manage:write'),
    (error: any) => error.status === 403,
  );
  assert.deepEqual(
    (await createAgentData(admin.db, promoted).courseSessions(dates)).data.map((row) => row.id),
    ['lesson-admin'],
  );
});
