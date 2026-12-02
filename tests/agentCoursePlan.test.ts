import test from 'node:test';
import assert from 'node:assert/strict';
import { planCourse, protectedSession, courseChangeSchemas } from '../lib/agentCoursePlan';
import { AgentApiError } from '../lib/agentTypes';

const now = new Date('2026-12-02T04:00:00.000Z'); // HK 12:00
const courseId = 'agent_course_01234567890123456789012345678';
const code = (expected: string) => (error: unknown) => error instanceof AgentApiError && error.code === expected;
const definition = () => ({
  title: '示範編程班',
  startTime: '14:00',
  endTime: '16:00',
  baseDuration: 2,
  mealBreakDuration: 0.25,
  assignments: {
    main: {
      tutorId: 'tutor-a',
      pay: { rate: 200, hourSubsidy: 0.5, rateSubsidy: 10, extraSubsidy: 20, subsidyReason: '交通' },
    },
    assistants: [
      {
        tutorId: 'tutor-b',
        pay: {
          rate: 100,
          rateTiers: [
            { hours: 1, rate: 90 },
            { hours: 1, rate: 110 },
          ],
        },
      },
    ],
  },
});
const create = (
  schedule: Record<string, any> = { recurrence: 'specific_dates', dates: ['2026-12-03', '2026-12-05'] },
) => ({ action: 'create', course: definition(), schedule });
const snapshot = (): { course: Record<string, any>; sessions: Record<string, any>[] } => {
  const planned = planCourse(create(), courseId, null, now);
  return {
    course: { ...planned.course, created_at: '2026-11-30T01:00:00Z', created_by: 'Original Master' },
    sessions: planned.sessions,
  };
};
const edit = (value: Record<string, any>) => ({ action: 'edit', ...value });

test('create makes deterministic, independent future sessions with exact pay defaults and no unsupported date column', () => {
  const change = create(),
    before = structuredClone(change);
  const first = planCourse(change, courseId, null, now),
    again = planCourse(change, courseId, null, new Date(now.getTime() + 1000));
  assert.deepEqual(first, again);
  assert.deepEqual(change, before);
  assert.equal(first.course.recurrence, 'specific_dates');
  assert.equal(first.course.start_date, '2026-12-03');
  assert.equal(first.course.end_date, '2026-12-05');
  for (const field of [
    'specific_dates',
    'created_at',
    'created_by',
    'assistant_tutor_status',
    'main_tutor_status',
    'is_public_pool',
  ])
    assert.equal(field in first.course, false, field);
  assert.equal(first.sessions.length, 2);
  for (const session of first.sessions) {
    assert.ok(session.id.length <= 100);
    assert.equal(session.course_id, courseId);
    assert.equal(session.main_tutor_id, 'tutor-a');
    assert.equal(session.main_tutor_rate, 200);
    assert.equal(session.main_tutor_hour_subsidy, 0.5);
    assert.equal(session.main_tutor_rate_subsidy, 10);
    assert.equal(session.main_tutor_extra_subsidy, 20);
    assert.equal(session.assistant_tutors[0].tutor_id, 'tutor-b');
    assert.equal(session.assistant_tutors[0].rate, 100);
    assert.equal(session.assistant_tutors[0].rate_tiers[1].rate, 110);
    assert.equal(session.is_checked_in, false);
    assert.deepEqual(session.progress_photos, []);
    assert.equal(session.progress_note, null);
    assert.equal(session.is_public_pool, false);
    assert.notEqual(session.assistant_tutors[0].id, first.course.assistant_tutors[0].id);
  }
  assert.notEqual(first.sessions[0].assistant_tutors[0].id, first.sessions[1].assistant_tutors[0].id);
  first.sessions[0].assistant_tutors[0].rate_tiers[0].rate = 1;
  assert.equal(first.sessions[1].assistant_tutors[0].rate_tiers[0].rate, 90);
  assert.equal(first.course.assistant_tutors[0].rate_tiers[0].rate, 90);
});

test('weekly recurrence uses inclusive calendar weekdays independent of machine timezone; single makes one occurrence', () => {
  const result = planCourse(
    create({ recurrence: 'weekly', startDate: '2026-12-03', endDate: '2026-12-13', weekdays: [0, 4] }),
    courseId,
    null,
    now,
  );
  assert.deepEqual(
    result.sessions.map((row) => row.session_date),
    ['2026-12-03', '2026-12-06', '2026-12-10', '2026-12-13'],
  );
  assert.deepEqual(result.course.weekdays, [0, 4]);
  const single = planCourse(create({ recurrence: 'single', date: '2028-02-29' }), courseId, null, now);
  assert.equal(single.sessions.length, 1);
  assert.equal(single.course.start_date, single.course.end_date);
});

test('date recurrence rejects impossible dates, repeated weekdays/dates, empty weekly ranges, and more than 200 sessions', () => {
  for (const schedule of [
    { recurrence: 'single', date: '2027-02-29' },
    { recurrence: 'single', date: '2026-02-30' },
    { recurrence: 'single', date: '2026-12-03', dates: ['2026-12-03'] },
    { recurrence: 'specific_dates', dates: ['2026-12-03', '2026-12-03'] },
    { recurrence: 'specific_dates', dates: [] },
    { recurrence: 'weekly', startDate: '2026-12-03', endDate: '2026-12-02', weekdays: [4] },
    { recurrence: 'weekly', startDate: '2026-12-03', endDate: '2026-12-03', weekdays: [0] },
    { recurrence: 'weekly', startDate: '2026-12-03', endDate: '2026-12-10', weekdays: [4, 4] },
    { recurrence: 'weekly', startDate: '2026-12-03', endDate: '2026-12-10', weekdays: [7] },
  ])
    assert.throws(() => planCourse(create(schedule), courseId, null, now), code('INVALID_COURSE_CHANGE'));
  assert.throws(
    () =>
      planCourse(
        create({
          recurrence: 'weekly',
          startDate: '2026-12-03',
          endDate: '2027-12-31',
          weekdays: [0, 1, 2, 3, 4, 5, 6],
        }),
        courseId,
        null,
        now,
      ),
    code('COURSE_PLAN_TOO_LARGE'),
  );
});

test('protection uses Hong Kong lesson start, retained evidence and redacted flags; malformed evidence fails closed', () => {
  const row = snapshot().sessions[0];
  assert.equal(protectedSession({ ...row, session_date: '2026-12-02', start_time: '12:00:00' }, now), true);
  assert.equal(protectedSession({ ...row, session_date: '2026-12-02', start_time: '12:00:01' }, now), false);
  assert.equal(protectedSession(row, now), false);
  for (const evidence of [
    { is_checked_in: true },
    { is_checked_in: 'false' },
    { check_in_tutor_id: 'tutor-a' },
    { check_in_time: '2026-12-03T00:00:00Z' },
    { progress_note: '已完成第一節' },
    { progress_note: '{}' },
    { progress_note: {} },
    { progress_photos: ['photo'] },
    { progress_photos: '[]' },
    { hasCheckIn: true },
    { hasProgress: true },
    { isProtected: true },
    { hasProgress: 'false' },
    { session_date: '2026-02-30' },
    { start_time: '24:00' },
    { end_time: null },
  ])
    assert.equal(protectedSession({ ...row, ...evidence }, now), true, JSON.stringify(evidence));
  assert.equal(protectedSession(row, new Date('invalid')), true);
});

test('course-default edit never rewrites current sessions or their pay, IDs, history', () => {
  const current = snapshot(),
    before = structuredClone(current);
  current.sessions[0].progress_note = '歷史內容';
  before.sessions[0].progress_note = '歷史內容';
  const result = planCourse(
    edit({ course: { title: '新預設名稱', assignments: { main: { tutorId: 'tutor-a', pay: { rate: 250 } } } } }),
    courseId,
    current,
    now,
  );
  assert.equal(result.course.course_name, '新預設名稱');
  assert.equal(result.course.main_tutor_rate, 250);
  assert.equal(result.course.created_by, 'Original Master');
  assert.deepEqual(result.sessions, []);
  assert.deepEqual(current, before);
});

test('allUpcoming skips started and evidenced rows; explicit protected targeting rejects whole plan', () => {
  const current = snapshot();
  const protectedRows = [
    { ...structuredClone(current.sessions[0]), id: 'past', session_date: '2026-12-01' },
    { ...structuredClone(current.sessions[0]), id: 'checked', is_checked_in: true },
    { ...structuredClone(current.sessions[0]), id: 'progress', progress_note: '保留' },
    { ...structuredClone(current.sessions[0]), id: 'redacted', hasProgress: true },
  ];
  current.sessions.push(...protectedRows);
  const before = structuredClone(current);
  const result = planCourse(
    edit({
      sessions: { allUpcoming: true, patch: { title: '未來班別新名', startTime: '15:00', endTime: '17:00' } },
    }),
    courseId,
    current,
    now,
  );
  assert.equal(result.sessions.length, 2);
  assert.deepEqual(
    result.sessions.map((row) => row.id),
    current.sessions.slice(0, 2).map((row) => row.id),
  );
  assert.equal(result.course.course_name, current.course.course_name);
  for (const row of protectedRows)
    assert.throws(
      () =>
        planCourse(
          edit({ sessions: { ids: [current.sessions[0].id, row.id], patch: { title: '不應修改' } } }),
          courseId,
          current,
          now,
        ),
      code('COURSE_SESSION_PROTECTED'),
    );
  assert.deepEqual(current, before);
});

test('single reschedule retains row ID and all untouched fields; cannot collide, target foreign row, or move into past', () => {
  const current = snapshot();
  current.sessions[0].notes = '原有備註';
  const id = current.sessions[0].id;
  const result = planCourse(
    edit({
      sessions: {
        ids: [id],
        patch: {
          date: '2026-12-10',
          startTime: '10:00',
          endTime: '12:00',
          baseDuration: 1.5,
          mealBreakDuration: 0,
        },
      },
    }),
    courseId,
    current,
    now,
  );
  assert.equal(result.sessions[0].id, id);
  assert.equal(result.sessions[0].notes, '原有備註');
  assert.deepEqual(result.sessions[0].assistant_tutors, current.sessions[0].assistant_tutors);
  assert.equal(result.course.end_date, '2026-12-10');
  assert.equal(result.course.start_date, current.course.start_date);
  assert.throws(
    () =>
      planCourse(
        edit({ sessions: { ids: [id], patch: { date: current.sessions[1].session_date } } }),
        courseId,
        current,
        now,
      ),
    code('COURSE_DATE_CONFLICT'),
  );
  assert.throws(
    () =>
      planCourse(
        edit({ sessions: { ids: ['foreign-session'], patch: { title: 'wrong' } } }),
        courseId,
        current,
        now,
      ),
    code('COURSE_SESSION_NOT_FOUND'),
  );
  assert.throws(
    () =>
      planCourse(
        edit({ sessions: { ids: [id], patch: { date: '2026-12-02', startTime: '11:59' } } }),
        courseId,
        current,
        now,
      ),
    code('COURSE_SESSION_PROTECTED'),
  );
  assert.throws(
    () =>
      planCourse(edit({ sessions: { allUpcoming: true, patch: { date: '2026-12-10' } } }), courseId, current, now),
    code('INVALID_COURSE_CHANGE'),
  );
});

test('additional dates inherit resulting course defaults, preserve existing rows, and cannot recreate moved deterministic IDs', () => {
  const current = snapshot();
  const result = planCourse(
    edit({ course: { title: '加堂預設', startTime: '16:00', endTime: '18:00' }, addDates: ['2027-01-03'] }),
    courseId,
    current,
    now,
  );
  assert.equal(result.sessions.length, 1);
  assert.equal(result.sessions[0].course_name, '加堂預設');
  assert.equal(result.sessions[0].start_time, '16:00');
  assert.equal(result.course.end_date, '2027-01-03');
  assert.equal(result.course.start_date, current.course.start_date);
  assert.throws(
    () => planCourse(edit({ addDates: ['2026-12-03'] }), courseId, current, now),
    code('COURSE_DATE_CONFLICT'),
  );
  const moved = structuredClone(current);
  moved.sessions[0].session_date = '2026-12-04';
  assert.throws(
    () => planCourse(edit({ addDates: ['2026-12-03'] }), courseId, moved, now),
    code('COURSE_DATE_CONFLICT'),
  );
});

test('explicit assignment change preserves the original session identity and untouched colleague pay', () => {
  const current = snapshot(),
    before = structuredClone(current),
    original = current.sessions[0];
  const result = planCourse(
    edit({
      sessions: {
        ids: [original.id],
        patch: { assignments: { main: { tutorId: 'tutor-c', pay: { rate: 150 } } } },
      },
    }),
    courseId,
    current,
    now,
  );
  const row = result.sessions[0];
  assert.equal(row.id, original.id);
  assert.equal(row.main_tutor_id, 'tutor-c');
  assert.equal(row.main_tutor_rate, 150);
  assert.equal(row.main_tutor_hour_subsidy, 0);
  assert.equal(row.main_tutor_extra_subsidy, 0);
  assert.deepEqual(row.assistant_tutors, original.assistant_tutors);
  assert.deepEqual(current, before);
});

test('invalid/unknown input never permits history writes or implicit destructive recurrence replacement', () => {
  const current = snapshot(),
    id = current.sessions[0].id;
  for (const change of [
    edit({ deleteIds: [id] }),
    edit({ schedule: { recurrence: 'single', date: '2026-12-03' } }),
    edit({ course: { specific_dates: ['2026-12-03'] } }),
    edit({ sessions: { ids: [id], allUpcoming: true, patch: { title: 'invalid' } } }),
    edit({ sessions: { ids: [id, id], patch: { title: 'invalid' } } }),
    edit({ sessions: { ids: [id], patch: { progress_note: '不准覆蓋' } } }),
    edit({ sessions: { ids: [id], patch: { is_checked_in: false } } }),
    edit({ course: { baseDuration: '2' } }),
    edit({ course: { baseDuration: 0 } }),
    edit({ course: { mealBreakDuration: 3 } }),
    edit({ course: { endTime: '13:00' } }),
    edit({ course: {} }),
  ])
    assert.throws(() => planCourse(change, courseId, current, now), code('INVALID_COURSE_CHANGE'));
  assert.throws(() => planCourse(create(), courseId, current, now), code('COURSE_ALREADY_EXISTS'));
  assert.throws(() => planCourse(edit({ course: { title: 'x' } }), courseId, null, now), code('COURSE_NOT_FOUND'));
  assert.throws(
    () =>
      planCourse(
        edit({ course: { title: 'x' } }),
        courseId,
        { course: current.course, sessions: [{ ...current.sessions[0], course_id: 'foreign' }] },
        now,
      ),
    code('COURSE_DATA_INVALID'),
  );
});

test('unchanged selected rows are omitted and derived flags never leak to SQL proposal', () => {
  const current = snapshot();
  Object.assign(current.sessions[0], { isProtected: false, hasProgress: false, hasCheckIn: false });
  assert.throws(
    () =>
      planCourse(
        edit({ sessions: { ids: [current.sessions[0].id], patch: { title: current.sessions[0].course_name } } }),
        courseId,
        current,
        now,
      ),
    code('COURSE_NO_CHANGES'),
  );
  const unchanged = planCourse(
    edit({
      course: { title: 'Only defaults change' },
      sessions: { ids: [current.sessions[0].id], patch: { title: current.sessions[0].course_name } },
    }),
    courseId,
    current,
    now,
  );
  assert.deepEqual(unchanged.sessions, []);
  const result = planCourse(
    edit({ sessions: { ids: [current.sessions[0].id], patch: { title: 'changed' } } }),
    courseId,
    current,
    now,
  );
  for (const key of ['isProtected', 'hasProgress', 'hasCheckIn']) assert.equal(key in result.sessions[0], false);
});

test('date edits convert a broken single/weekly pattern to actual specific dates without inventing missing lessons', () => {
  const single = planCourse(create({ recurrence: 'single', date: '2026-12-03' }), courseId, null, now);
  const moved = planCourse(
    edit({ sessions: { ids: [single.sessions[0].id], patch: { date: '2026-12-04' } } }),
    courseId,
    single,
    now,
  );
  assert.equal(moved.course.recurrence, 'specific_dates');
  assert.equal(moved.course.weekdays, null);
  assert.equal(moved.sessions[0].id, single.sessions[0].id);
  const extra = planCourse(edit({ addDates: ['2026-12-04'] }), courseId, single, now);
  assert.equal(extra.course.recurrence, 'specific_dates');
  const weekly = planCourse(
    create({ recurrence: 'weekly', startDate: '2026-12-03', endDate: '2026-12-13', weekdays: [0, 4] }),
    courseId,
    null,
    now,
  );
  const dayChanged = planCourse(
    edit({ sessions: { ids: [weekly.sessions[1].id], patch: { date: '2026-12-07' } } }),
    courseId,
    weekly,
    now,
  );
  assert.equal(dayChanged.course.recurrence, 'specific_dates');
  const continuous = planCourse(edit({ addDates: ['2026-12-17'] }), courseId, weekly, now);
  assert.equal(continuous.course.recurrence, 'weekly');
  assert.deepEqual(continuous.course.weekdays, [0, 4]);
  const missingDates = planCourse(edit({ addDates: ['2026-12-24'] }), courseId, weekly, now);
  assert.equal(missingDates.course.recurrence, 'specific_dates');
  assert.equal(missingDates.course.weekdays, null);
  assert.equal(missingDates.sessions.length, 1, 'Never silently fill the missing Dec17/20 dates');
});

test('no-op course/default-only edits and all-protected selections cannot consume a version', () => {
  const current = snapshot();
  assert.throws(
    () => planCourse(edit({ course: { title: current.course.course_name } }), courseId, current, now),
    code('COURSE_NO_CHANGES'),
  );
  for (const row of current.sessions) row.hasProgress = true;
  assert.throws(
    () =>
      planCourse(
        edit({ sessions: { allUpcoming: true, patch: { title: 'not applicable' } } }),
        courseId,
        current,
        now,
      ),
    code('COURSE_NO_CHANGES'),
  );
  const result = planCourse(
    edit({
      course: { title: 'Future defaults only' },
      sessions: { allUpcoming: true, patch: { title: 'not applicable' } },
    }),
    courseId,
    current,
    now,
  );
  assert.equal(result.course.course_name, 'Future defaults only');
  assert.deepEqual(result.sessions, []);
});

test('combined edits plus additions enforce the affected-row limit, schemas expose strict nondestructive actions', () => {
  const many = planCourse(
    create({
      recurrence: 'weekly',
      startDate: '2026-12-03',
      endDate: '2027-06-20',
      weekdays: [0, 1, 2, 3, 4, 5, 6],
    }),
    courseId,
    null,
    now,
  );
  assert.equal(many.sessions.length, 200);
  assert.throws(
    () =>
      planCourse(
        edit({ sessions: { allUpcoming: true, patch: { title: 'changed' } }, addDates: ['2027-06-21'] }),
        courseId,
        many,
        now,
      ),
    code('COURSE_PLAN_TOO_LARGE'),
  );
  assert.equal(courseChangeSchemas.length, 2);
  assert.equal(courseChangeSchemas[0].additionalProperties, false);
  assert.equal(courseChangeSchemas[1].additionalProperties, false);
});
