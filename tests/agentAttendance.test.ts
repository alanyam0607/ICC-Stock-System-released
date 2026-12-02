import test from 'node:test';
import assert from 'node:assert/strict';
import { createClient } from '@supabase/supabase-js';
import { createAgentAttendance } from '../lib/agentAttendance';
import { AgentApiError, type AgentPrincipal } from '../lib/agentTypes';

const owner = 'tutor-a';
const now = Date.parse('2026-12-02T04:12:34Z');
const principal = (patch: Partial<AgentPrincipal> = {}): AgentPrincipal => ({
  id: 'key-1',
  ownerId: owner,
  scopes: ['course-checkin:write'],
  branchIds: ['home'],
  userIds: [owner],
  scopeGrants: {
    'course-checkin:write': { branchIds: ['*'], userIds: [owner] },
  },
  ...patch,
});
type Row = Record<string, any>;
const lesson = (patch: Row = {}): Row => ({
  id: 'lesson-1',
  course_id: 'course-1',
  session_date: '2026-12-02',
  start_time: '14:00:00',
  end_time: '15:00:00',
  main_tutor_id: owner,
  main_tutor_status: 'assigned',
  assistant_tutor_id: null,
  assistant_tutor_status: null,
  assistant_tutors: [],
  is_public_pool: false,
  is_checked_in: false,
  check_in_time: null,
  check_in_tutor_id: null,
  check_in_tutor_name: null,
  progress_note: JSON.stringify({
    version: 'multi_session_v1',
    sessions: [{ title: '第一節', note: '原有進度', photos: ['private-photo'] }],
  }),
  progress_photos: ['private-photo'],
  main_tutor_rate: 200,
  ...patch,
});
const error = (code: string) => (err: unknown) => err instanceof AgentApiError && err.code === code;
function fixture(patch: Row = {}) {
  const rows: Record<string, Row[]> = {
    users: [
      {
        id: owner,
        username: 'fixture',
        full_name: '測試導師',
        role: 'tutor',
        branchId: 'home',
        password: 'never-read',
      },
    ],
    school_course_sessions: [lesson(patch)],
  };
  const calls: { url: URL; method: string; body?: Row }[] = [];
  let onPatch: ((apply: () => Response) => Response | Promise<Response>) | undefined;
  let failRead = false;
  const db = createClient('https://lesson-checkin.invalid', 'fake-key', {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: {
      fetch: async (input, init) => {
        const url = new URL(String(input)),
          table = url.pathname.split('/').at(-1)!,
          method = init?.method ?? 'GET';
        const columns = (url.searchParams.get('select') ?? '').split(',');
        const body = init?.body ? JSON.parse(String(init.body)) : undefined;
        calls.push({ url, method, body });
        assert.ok(init?.signal instanceof AbortSignal, 'bounded shared signal');
        assert.equal(columns.includes('*'), false);
        assert.equal(columns.includes('password'), false);
        assert.equal(columns.includes('progress_note'), false);
        assert.equal(columns.includes('progress_photos'), false);
        assert.ok(['users', 'school_course_sessions'].includes(table));
        assert.ok(['GET', 'PATCH'].includes(method), 'no insert/delete/attendance writes');
        if (failRead && method === 'GET') return Response.json({ message: 'private DB failure' }, { status: 503 });
        const apply = () => {
          let found = rows[table] ?? [];
          for (const [field, expression] of url.searchParams) {
            if (['select', 'limit'].includes(field)) continue;
            if (expression === 'is.null') found = found.filter((row) => row[field] == null);
            else if (expression.startsWith('eq.')) {
              const raw = expression.slice(3);
              const expected =
                field === 'assistant_tutors'
                  ? JSON.parse(raw)
                  : field === 'is_checked_in' || field === 'is_public_pool'
                    ? raw === 'true'
                    : raw;
              found = found.filter((row) => JSON.stringify(row[field]) === JSON.stringify(expected));
            } else assert.fail(`Unexpected condition ${field}=${expression}`);
          }
          if (method === 'PATCH') {
            assert.equal(table, 'school_course_sessions');
            found.forEach((row) => Object.assign(row, structuredClone(body)));
          }
          return Response.json(
            found
              .slice(0, Number(url.searchParams.get('limit') ?? 100))
              .map((row) => Object.fromEntries(columns.map((column) => [column, row[column]]))),
          );
        };
        return method === 'PATCH' && onPatch ? onPatch(apply) : apply();
      },
    },
  });
  return {
    db,
    rows,
    calls,
    set onPatch(fn: typeof onPatch) {
      onPatch = fn;
    },
    set failRead(value: boolean) {
      failRead = value;
    },
    api: (p = principal(), clock = now) => createAgentAttendance(db, p, { clock: () => clock }),
    get writes() {
      return calls.filter((call) => call.method === 'PATCH');
    },
  };
}

test('assigned owner checks in using server HK time; all existing progress, photos and payroll fields stay untouched', async () => {
  const f = fixture();
  const original = structuredClone(f.rows.school_course_sessions[0]);
  const result = await f.api().checkInLesson('lesson-1', { confirmArrived: true });
  assert.deepEqual(result, {
    id: 'lesson-1',
    courseId: 'course-1',
    date: '2026-12-02',
    isCheckedIn: true,
    checkInTime: '2026-12-02 12:12:34',
    checkInTutorId: owner,
    checkInTutorName: '測試導師',
    timeZone: 'Asia/Hong_Kong',
    confirmed: true,
    replayed: false,
  });
  assert.deepEqual(Object.keys(f.writes[0].body!).sort(), [
    'check_in_time',
    'check_in_tutor_id',
    'check_in_tutor_name',
    'is_checked_in',
  ]);
  for (const field of ['progress_note', 'progress_photos', 'main_tutor_rate'])
    assert.deepEqual(f.rows.school_course_sessions[0][field], original[field]);
  for (const field of [
    'main_tutor_id',
    'main_tutor_status',
    'assistant_tutor_id',
    'assistant_tutor_status',
    'assistant_tutors',
    'is_public_pool',
    'course_id',
    'session_date',
    'start_time',
    'end_time',
    'is_checked_in',
    'check_in_time',
    'check_in_tutor_id',
    'check_in_tutor_name',
  ])
    assert.ok(f.writes[0].url.searchParams.has(field), `CAS ${field}`);
  assert.equal((await f.api().checkInLesson('lesson-1', { confirmArrived: true })).replayed, true);
  assert.equal(f.writes.length, 1);
});

test('arrival confirmation is mandatory and body cannot spoof actor, time, location, notes or photos', async () => {
  for (const body of [
    {},
    null,
    { confirmArrived: false },
    { confirmArrived: true, tutorId: owner },
    { confirmArrived: true, branchId: 'home' },
    { confirmArrived: true, checkInTime: 'yesterday' },
    { confirmArrived: true, progressNote: 'overwrite' },
    { confirmArrived: true, photos: [] },
  ]) {
    const f = fixture();
    await assert.rejects(f.api().checkInLesson('lesson-1', body), error('ARRIVAL_CONFIRMATION_REQUIRED'));
    assert.equal(f.calls.length, 0);
  }
});

test('only personal explicit scope and current active account are usable; wildcard never chooses another actor', async () => {
  for (const p of [
    principal({ scopes: ['progress:write'] }),
    principal({ ownerId: undefined }),
    principal({ scopeGrants: { 'course-checkin:write': { branchIds: ['*'], userIds: ['someone-else'] } } }),
  ]) {
    const f = fixture();
    await assert.rejects(f.api(p).checkInLesson('lesson-1', { confirmArrived: true }));
    assert.equal(f.calls.length, 0);
  }
  for (const role of ['resigned', 'terminal', 'viewer']) {
    const f = fixture();
    f.rows.users[0].role = role;
    await assert.rejects(
      f.api().checkInLesson('lesson-1', { confirmArrived: true }),
      error('OWNER_ACCESS_DISABLED'),
    );
    assert.equal(f.writes.length, 0);
  }
  const f = fixture({ main_tutor_id: 'someone-else' });
  await assert.rejects(
    f
      .api(principal({ scopeGrants: { 'course-checkin:write': { branchIds: ['*'], userIds: ['*'] } } }))
      .checkInLesson('lesson-1', { confirmArrived: true }),
    error('NOT_ASSIGNED'),
  );
  const changed = fixture();
  changed.rows.users[0].branchId = 'new-home';
  await assert.rejects(
    changed
      .api(principal({ scopeGrants: { 'course-checkin:write': { branchIds: ['home'], userIds: [owner] } } }))
      .checkInLesson('lesson-1', { confirmArrived: true }),
    error('HOME_BRANCH_FORBIDDEN'),
  );
});

test('session overrides, empty legacy fallback and pending leave match the existing assignment rules', async () => {
  const allowed = [
    { main_tutor_status: 'leave_requested' },
    { main_tutor_id: 'other', assistant_tutors: [{ tutor_id: owner, status: 'assigned' }] },
    { main_tutor_id: 'other', assistant_tutors: JSON.stringify([{ tutor_id: owner, status: 'leave_requested' }]) },
    {
      main_tutor_id: 'other',
      assistant_tutors: [],
      assistant_tutor_id: owner,
      assistant_tutor_status: 'assigned',
    },
  ];
  for (const row of allowed)
    assert.equal((await fixture(row).api().checkInLesson('lesson-1', { confirmArrived: true })).confirmed, true);
  const forbidden = [
    { main_tutor_status: 'vacant' },
    { main_tutor_id: 'other', assistant_tutors: [{ tutor_id: 'replacement' }], assistant_tutor_id: owner },
    { main_tutor_id: 'other', assistant_tutors: 'bad-json', assistant_tutor_id: owner },
    { main_tutor_id: 'other', assistant_tutor_id: owner, assistant_tutor_status: 'not_needed' },
    { main_tutor_id: '測試導師' },
    { main_tutor_id: 'other', check_in_tutor_id: owner },
  ];
  for (const row of forbidden) {
    const f = fixture(row);
    await assert.rejects(f.api().checkInLesson('lesson-1', { confirmArrived: true }), error('NOT_ASSIGNED'));
    assert.equal(f.writes.length, 0);
  }
});

test('HK date boundary rejects future days and invalid dates; previous lessons retain actual server submission time', async () => {
  const f = fixture({ session_date: '2026-12-03' });
  await assert.rejects(f.api().checkInLesson('lesson-1', { confirmArrived: true }), error('FUTURE_LESSON'));
  const invalid = fixture({ session_date: '2026-02-30' });
  await assert.rejects(
    invalid.api().checkInLesson('lesson-1', { confirmArrived: true }),
    error('CHECK_IN_UNAVAILABLE'),
  );
  const boundary = fixture({ session_date: '2026-12-03' });
  const out = await boundary
    .api(principal(), Date.parse('2026-12-02T16:00:00Z'))
    .checkInLesson('lesson-1', { confirmArrived: true });
  assert.equal(out.checkInTime, '2026-12-03 00:00:00');
  const prior = fixture({ session_date: '2026-11-30' });
  assert.equal(
    (await prior.api().checkInLesson('lesson-1', { confirmArrived: true })).checkInTime,
    '2026-12-02 12:12:34',
  );
});

test('another tutor or incomplete existing metadata cannot be overwritten', async () => {
  for (const patch of [
    { is_checked_in: true, check_in_tutor_id: 'other', check_in_time: 'old-time' },
    { is_checked_in: true, check_in_tutor_id: null, check_in_time: null },
  ]) {
    const f = fixture(patch);
    await assert.rejects(
      f.api().checkInLesson('lesson-1', { confirmArrived: true }),
      error('LESSON_ALREADY_CHECKED_IN'),
    );
    assert.equal(f.writes.length, 0);
  }
  const f = fixture({ check_in_tutor_name: 'prior tutor' });
  await assert.rejects(
    f.api().checkInLesson('lesson-1', { confirmArrived: true }),
    error('CHECK_IN_STATE_CONFLICT'),
  );
  assert.equal(f.writes.length, 0);
});

test('CAS catches concurrent reassignment, rescheduling, pool change and another tutor check-in', async () => {
  for (const patch of [
    { main_tutor_id: 'replacement' },
    { assistant_tutors: [{ tutor_id: 'new-assistant' }] },
    { session_date: '2026-12-04' },
    { is_public_pool: true },
    { is_checked_in: true, check_in_tutor_id: 'other', check_in_time: 'new-time' },
  ]) {
    const f = fixture();
    f.onPatch = (apply) => {
      Object.assign(f.rows.school_course_sessions[0], patch);
      return apply();
    };
    await assert.rejects(f.api().checkInLesson('lesson-1', { confirmArrived: true }));
    assert.equal(f.writes.length, 1);
    assert.notEqual(f.rows.school_course_sessions[0].check_in_tutor_id, owner);
  }
});

test('a concurrent progress change survives check-in because progress is never in the patch', async () => {
  const f = fixture();
  f.onPatch = (apply) => {
    f.rows.school_course_sessions[0].progress_note = 'new progress';
    f.rows.school_course_sessions[0].progress_photos = ['new photo'];
    return apply();
  };
  assert.equal((await f.api().checkInLesson('lesson-1', { confirmArrived: true })).confirmed, true);
  assert.equal(f.rows.school_course_sessions[0].progress_note, 'new progress');
  assert.deepEqual(f.rows.school_course_sessions[0].progress_photos, ['new photo']);
});

test('lost committed response uses one readback and never a second write; unknown outcome remains an error', async () => {
  const committed = fixture();
  committed.onPatch = (apply) => {
    apply();
    throw new Error('lost private network response');
  };
  assert.equal((await committed.api().checkInLesson('lesson-1', { confirmArrived: true })).confirmed, true);
  assert.equal(committed.writes.length, 1);
  const unknown = fixture();
  unknown.onPatch = () => {
    throw new Error('private transport');
  };
  await assert.rejects(
    unknown.api().checkInLesson('lesson-1', { confirmArrived: true }),
    error('WRITE_UNCONFIRMED'),
  );
  assert.equal(unknown.writes.length, 1);
  assert.equal(unknown.rows.school_course_sessions[0].is_checked_in, false);
  const failed = fixture();
  failed.failRead = true;
  await assert.rejects(
    failed.api().checkInLesson('lesson-1', { confirmArrived: true }),
    error('CHECK_IN_UNAVAILABLE'),
  );
  assert.equal(failed.writes.length, 0);
});

test('same-owner concurrent request reconciles without replacing the first check-in time', async () => {
  const f = fixture();
  f.onPatch = (apply) => {
    Object.assign(f.rows.school_course_sessions[0], {
      is_checked_in: true,
      check_in_tutor_id: owner,
      check_in_tutor_name: '測試導師',
      check_in_time: '2026-12-02 12:12:33',
    });
    return apply();
  };
  const result = await f.api().checkInLesson('lesson-1', { confirmArrived: true });
  assert.equal(result.replayed, true);
  assert.equal(result.checkInTime, '2026-12-02 12:12:33');
  assert.equal(f.writes.length, 1);
});
