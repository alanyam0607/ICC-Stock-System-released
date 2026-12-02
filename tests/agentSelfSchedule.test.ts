import test from 'node:test';
import assert from 'node:assert/strict';
import { createClient } from '@supabase/supabase-js';
import { agentLessonProgress, createAgentSelfSchedule } from '../lib/agentSelfSchedule';
import { createAgentData } from '../lib/agentData';
import { createAgentWrites } from '../lib/agentWrites';
import { AgentApiError, type AgentPrincipal } from '../lib/agentTypes';

const owner = 'owner-1';
const period = { fromDate: '2026-12-01', toDate: '2026-12-31' };
const principal = (patch: Partial<AgentPrincipal> = {}): AgentPrincipal => ({
  id: 'key-1',
  ownerId: owner,
  scopes: ['courses:read', 'shifts:read', 'shifts:write'],
  branchIds: ['home'],
  userIds: [owner],
  scopeGrants: {
    'courses:read': { branchIds: ['*'], userIds: [owner] },
    'shifts:read': { branchIds: ['home'], userIds: [owner] },
    'shifts:write': { branchIds: ['home'], userIds: [owner] },
  },
  ...patch,
});
type Row = Record<string, any>;
const lesson = (id: string, patch: Row = {}): Row => ({
  id,
  course_id: 'same-course',
  course_name: 'Mock class',
  session_date: '2026-12-02',
  start_time: '23:30:00',
  end_time: '23:59:00',
  main_tutor_id: owner,
  main_tutor_status: 'assigned',
  assistant_tutors: [],
  progress_note: '',
  ...patch,
});
const shift = (id: string, patch: Row = {}): Row => ({
  id,
  tutor_id: owner,
  branch_id: 'home',
  shift_date: '2026-12-02',
  status: 'pending',
  available_start_time: '09:00:00',
  available_end_time: '12:00:00',
  approved_start_time: null,
  approved_end_time: null,
  tutor_note: null,
  admin_note: null,
  ...patch,
});
function fixture(
  seed: Record<string, Row[]> = {},
  options: { cap?: number; fail?: string; race?: boolean; lostInsert?: boolean } = {},
) {
  const data: Record<string, Row[]> = {
    users: [{ id: owner, role: 'tutor', branchId: 'home', username: 'mock', full_name: 'Mock tutor' }],
    branches: [{ id: 'home' }, { id: 'other' }],
    tutor_shifts: [],
    school_course_sessions: [],
    ...structuredClone(seed),
  };
  const calls: { url: URL; method: string; columns: string[] }[] = [];
  let writes = 0;
  const db = createClient('https://self-schedule.invalid', 'test-key', {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: {
      fetch: async (input, init) => {
        const url = new URL(String(input)),
          table = url.pathname.split('/').at(-1)!,
          method = init?.method ?? 'GET';
        const columns = (url.searchParams.get('select') ?? '').split(',');
        calls.push({ url, method, columns });
        assert.equal(columns.includes('*'), false);
        assert.equal(columns.includes('password'), false);
        assert.ok(init?.signal instanceof AbortSignal);
        if (options.fail === table)
          return new Response(JSON.stringify({ message: 'private database value' }), { status: 503 });
        if (method === 'POST') {
          writes++;
          const row = JSON.parse(String(init?.body));
          assert.equal(table, 'tutor_shifts');
          data[table].push(row);
          if (options.lostInsert) throw new Error('private connection details');
          return Response.json([Object.fromEntries(columns.map((key) => [key, row[key]]))], { status: 201 });
        }
        assert.equal(method, 'GET');
        if (options.race && table === 'school_course_sessions' && columns.includes('progress_note'))
          data[table] = data[table].map((row) => ({ ...row, main_tutor_id: 'replacement' }));
        let found = [...(data[table] ?? [])];
        for (const [key, expression] of url.searchParams) {
          if (['select', 'order', 'offset', 'limit'].includes(key)) continue;
          if (expression.startsWith('eq.'))
            found = found.filter((row) => String(row[key]) === expression.slice(3));
          else if (expression.startsWith('in.('))
            found = found.filter((row) =>
              expression
                .slice(4, -1)
                .split(',')
                .map((v) => v.replace(/^"|"$/g, ''))
                .includes(row[key]),
            );
          else if (expression.startsWith('gte.')) found = found.filter((row) => row[key] >= expression.slice(4));
          else if (expression.startsWith('lte.')) found = found.filter((row) => row[key] <= expression.slice(4));
          else assert.fail(`Unexpected test predicate: ${key}`);
        }
        const order = (url.searchParams.get('order') ?? '')
          .split(',')
          .filter(Boolean)
          .map((value) => value.split('.'));
        found.sort((a, b) => {
          for (const [key, direction] of order) {
            const n = a[key] < b[key] ? -1 : a[key] > b[key] ? 1 : 0;
            if (n) return direction === 'desc' ? -n : n;
          }
          return 0;
        });
        const offset = Number(url.searchParams.get('offset') ?? 0),
          count = Math.min(Number(url.searchParams.get('limit') ?? 1000), options.cap ?? 1000);
        return Response.json(
          found
            .slice(offset, offset + count)
            .map((row) => Object.fromEntries(columns.filter((key) => key in row).map((key) => [key, row[key]]))),
        );
      },
    },
  });
  return {
    db,
    data,
    calls,
    get writes() {
      return writes;
    },
  };
}
const rejects = (action: Promise<unknown>, code: string) =>
  assert.rejects(action, (error) => error instanceof AgentApiError && error.code === code);

test('own lessons use session overrides, active main/assistants and pending leave; never historical check-in/name aliases', async () => {
  const f = fixture(
    {
      school_course_sessions: [
        lesson('a-main'),
        lesson('b-leave', { main_tutor_status: 'leave_requested' }),
        lesson('c-json-assistant', {
          main_tutor_id: 'other',
          assistant_tutors: JSON.stringify([{ tutor_id: owner, status: 'assigned', rate: 500 }]),
        }),
        lesson('d-legacy', { main_tutor_id: 'other', assistant_tutor_id: owner, assistant_tutors: [] }),
        lesson('e-overridden', {
          main_tutor_id: 'other',
          assistant_tutor_id: owner,
          assistant_tutors: [{ tutor_id: 'replacement' }],
          progress_note: 'not yours',
        }),
        lesson('f-vacant', { main_tutor_status: 'vacant' }),
        lesson('g-submit-only', { main_tutor_id: 'replacement', check_in_tutor_id: owner }),
        lesson('h-alias', { main_tutor_id: 'Mock tutor' }),
        lesson('i-not-needed', {
          main_tutor_id: 'other',
          assistant_tutor_id: owner,
          assistant_tutor_status: 'not_needed',
        }),
      ],
    },
    { cap: 1 },
  );
  const result = await createAgentSelfSchedule(f.db, principal()).lessons(period);
  assert.deepEqual(
    result.data.map((row) => row.id),
    ['a-main', 'b-leave', 'c-json-assistant', 'd-legacy'],
  );
  assert.equal((result.data[1].assignments as any)[0].status, 'leave_requested');
  assert.equal(result.nextOffset, null);
  assert.equal(f.writes, 0);
  for (const call of f.calls.filter((call) => call.columns.includes('progress_note')))
    assert.equal(call.url.searchParams.get('id'), 'in.(a-main,b-leave,c-json-assistant,d-legacy)');
  assert.doesNotMatch(JSON.stringify(result), /rate|not yours|replacement|photos/);
});

test('multiple lessons of the same course and structured progress sections stay separate without private nested fields', async () => {
  const note = JSON.stringify({
    version: 'multi_session_v1',
    sessions: [
      { id: 'part-a', title: '第一節', note: '完成A', photos: ['private-url'] },
      { title: '第二節', note: '完成B', rate: 100 },
    ],
  });
  const f = fixture({
    school_course_sessions: [
      lesson('first', { progress_note: note }),
      lesson('second', { start_time: '08:00:00', session_date: '2026-12-03' }),
    ],
  });
  const result = await createAgentSelfSchedule(f.db, principal()).lessons(period);
  assert.equal(result.data.length, 2);
  assert.equal(result.data[0].courseId, result.data[1].courseId);
  assert.deepEqual(result.data[0].progress, {
    format: 'multi_session_v1',
    sections: [
      { id: 'part-a', title: '第一節', note: '完成A' },
      { id: 'sub_2', title: '第二節', note: '完成B' },
    ],
  });
  assert.doesNotMatch(JSON.stringify(result), /private-url|rate|photos/);
  assert.deepEqual(agentLessonProgress('legacy text').sections[0].note, 'legacy text');
});

test('assignment is rechecked before publishing progress after an in-flight reassignment', async () => {
  const f = fixture(
    { school_course_sessions: [lesson('reassigned', { progress_note: 'private progress' })] },
    { race: true },
  );
  const result = await createAgentSelfSchedule(f.db, principal()).lessons(period);
  assert.deepEqual(result.data, []);
  assert.doesNotMatch(JSON.stringify(result), /private progress/);
});

test('HK calendar dates include both boundary days without UTC shifting, and candidate pagination is resumable', async () => {
  const f = fixture({
    school_course_sessions: [
      lesson('before', { session_date: '2026-11-30' }),
      lesson('start', { session_date: '2026-12-01', start_time: '00:00:00' }),
      lesson('end', { session_date: '2026-12-31' }),
      lesson('after', { session_date: '2027-01-01' }),
    ],
  });
  const api = createAgentSelfSchedule(f.db, principal());
  const first = await api.lessons({ ...period, limit: 1 });
  const second = await api.lessons({ ...period, limit: 1, offset: first.nextOffset });
  assert.equal(first.data[0].id, 'start');
  assert.equal(second.data[0].id, 'end');
  assert.equal(first.data[0].timeZone, 'Asia/Hong_Kong');
  assert.equal((await api.lessons({ ...period, offset: second.nextOffset })).nextOffset, null);
  await rejects(api.lessons({ fromDate: '2026-02-30', toDate: '2026-03-01' }), 'INVALID_QUERY');
  await rejects(api.lessons({ fromDate: '2026-01-01', toDate: '2026-04-04' }), 'INVALID_QUERY');
});

test('self shift list preserves all states and requested/approved times but excludes other users or branches', async () => {
  const f = fixture({
    tutor_shifts: ['pending', 'approved', 'declined', 'cancelled']
      .map((status) => shift(status, { status, approved_start_time: status === 'approved' ? '10:00:00' : null }))
      .concat([
        shift('foreign-branch', { branch_id: 'other' }),
        shift('foreign-user', { tutor_id: 'other-user' }),
      ]),
  });
  const result = await createAgentSelfSchedule(f.db, principal()).shifts(period);
  assert.deepEqual(result.data.map((row) => row.status).sort(), ['approved', 'cancelled', 'declined', 'pending']);
  assert.equal(result.data.find((row) => row.status === 'approved')!.approved_start_time, '10:00:00');
  await rejects(
    createAgentSelfSchedule(f.db, principal()).shifts({ ...period, userId: 'other-user' }),
    'INVALID_QUERY',
  );
});

test('self submission derives home/owner, preserves fixed-ID recovery and refuses caller-controlled identities', async () => {
  const f = fixture({}, { lostInsert: true });
  const api = createAgentSelfSchedule(f.db, principal());
  const body = {
    date: '2026-12-02',
    startTime: '09:00',
    endTime: '12:00',
    workType: 'both',
    note: 'Mock availability',
  };
  const result = await api.submitShift(body, 'same-intent-key-1234');
  assert.equal(result.confirmed, true);
  assert.equal(result.replayed, true);
  assert.equal(f.writes, 1);
  assert.equal(f.data.tutor_shifts[0].tutor_id, owner);
  assert.equal(f.data.tutor_shifts[0].branch_id, 'home');
  assert.equal(f.data.tutor_shifts[0].status, 'pending');
  assert.equal((await api.submitShift(body, 'same-intent-key-1234')).id, result.id);
  assert.equal(f.writes, 1);
  await rejects(api.submitShift({ ...body, tutorId: 'other-user' }, 'other-intent-key-1234'), 'INVALID_BODY');
  await rejects(api.submitShift({ ...body, branchId: 'other' }, 'other-intent-key-1234'), 'HOME_BRANCH_FORBIDDEN');
  await rejects(api.submitShift({ ...body, endTime: '08:00' }, 'other-intent-key-1234'), 'INVALID_TIME_RANGE');
  assert.equal(f.writes, 1);
});

test('missing owner/scopes, changed home and failed reads fail closed', async () => {
  const f = fixture();
  await rejects(
    createAgentSelfSchedule(f.db, principal({ ownerId: undefined })).lessons(period),
    'PERSONAL_AGENT_REQUIRED',
  );
  await rejects(createAgentSelfSchedule(f.db, principal({ scopes: [] })).shifts(period), 'INSUFFICIENT_SCOPE');
  assert.equal(f.calls.length, 0);
  f.data.users[0].branchId = 'other';
  await rejects(createAgentSelfSchedule(f.db, principal()).shifts(period), 'HOME_BRANCH_FORBIDDEN');
  const unavailable = fixture({}, { fail: 'users' });
  await rejects(createAgentSelfSchedule(unavailable.db, principal()).shifts(period), 'OWNER_UNAVAILABLE');
});

test('generic scoped shift submit rejects mixed staff/home even when both IDs individually fit the grants', async () => {
  const f = fixture({ users: [{ id: owner, role: 'tutor', branchId: 'other', username: 'mock' }] });
  const scoped = principal({ scopeGrants: { 'shifts:write': { branchIds: ['home'], userIds: ['*'] } } });
  await rejects(
    createAgentWrites(f.db, scoped).submitShift(
      {
        tutorId: owner,
        branchId: 'home',
        date: '2026-12-02',
        startTime: '09:00',
        endTime: '12:00',
        workType: 'teaching',
      },
      'mixed-home-key-1234',
    ),
    'STAFF_BRANCH_MISMATCH',
  );
  assert.equal(f.writes, 0);
});

test('the generic restricted course route also applies array-over-legacy ownership before reading progress', async () => {
  const f = fixture({
    school_course_sessions: [
      lesson('overridden', {
        main_tutor_id: 'other',
        assistant_tutor_id: owner,
        assistant_tutors: [{ tutor_id: 'replacement' }],
        progress_note: 'private',
      }),
    ],
  });
  const result = await createAgentData(f.db, principal()).courseSessions(period);
  assert.deepEqual(result.data, []);
  assert.equal(
    f.calls.some((call) => call.columns.includes('progress_note')),
    false,
  );
});
