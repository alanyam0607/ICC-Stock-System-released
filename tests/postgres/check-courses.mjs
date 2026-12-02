import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createCourseFixture, futureCourse, futureSession, KEY, GRANTS, SQL_PATH } from './course-fixture.mjs';
process.on('uncaughtException', (error) => {
  console.error(JSON.stringify({ failure: error.message, code: error.code, where: error.where }));
  process.exit(1);
});
let passed = 0;
const HASH = 'a'.repeat(64);
const createArgs = (id = 'course-1', sessions = [futureSession('session-1', id)], course = futureCourse(id)) => ({
  courseId: id,
  action: 'create',
  version: 'new',
  hash: HASH,
  course,
  sessions,
});
const clean = (session) =>
  Object.fromEntries(
    Object.entries(session).filter(([key]) => !['hasProgress', 'hasCheckIn', 'isProtected'].includes(key)),
  );
const editArgs = (snapshot) => ({
  courseId: snapshot.course.id,
  action: 'edit',
  version: snapshot.version,
  hash: HASH,
  course: snapshot.course,
  sessions: [],
});
const get = (f, id = 'course-1') => f.call('get', { courseId: id });
const count = async (f, table) => (await f.db.query(`SELECT count(*)::int AS n FROM public.${table}`)).rows[0].n;
async function test(name, fn) {
  const f = await createCourseFixture(process.argv[2] || SQL_PATH);
  try {
    await fn(f);
    passed++;
    console.log(`PASS ${name}`);
  } finally {
    await f.db.close();
  }
}

await test('staff eligibility and projection follow exact Portal role and HQ/FH rules', async (f) => {
  const result = await f.call('staff', {});
  assert.deepEqual(
    result.rows.map((x) => x.id),
    ['assistant', 'master', 'tutor'],
  );
  assert.ok(
    result.rows.every((row) => Object.keys(row).sort().join(',') === 'branchId,full_name,id,role,username'),
  );
  assert.deepEqual(
    (await f.call('staff', { userIds: ['tutor', 'local'] })).rows.map((x) => x.id),
    ['tutor'],
  );
  assert.deepEqual(
    (await f.call('staff', { search: 'ASSISTANT' })).rows.map((x) => x.id),
    ['assistant'],
  );
  assert.deepEqual(await f.call('staff', { limit: 102 }), { error: 'invalid' });
});
await test('validate has zero writes; create is one atomic course/session/ledger transaction and exact replay', async (f) => {
  const args = createArgs();
  args.course.created_by = 'forged';
  args.course.created_at = '1900-01-01';
  assert.equal((await f.call('validate', args)).valid, true);
  for (const t of ['school_courses', 'school_course_sessions', 'agent_review_events'])
    assert.equal(await count(f, t), 0);
  const result = await f.call('apply', args);
  assert.equal(result.confirmed, true);
  assert.equal(result.replayed, false);
  const snapshot = await get(f);
  assert.equal(snapshot.course.created_by, 'Master Fixture');
  assert.match(snapshot.course.created_at, /^20/);
  assert.match(snapshot.version, /^[a-f0-9]{64}$/);
  assert.equal(snapshot.sessions.length, 1);
  const replay = await f.call('apply', args);
  assert.equal(replay.replayed, true);
  assert.equal(replay.decidedAt, result.decidedAt);
  assert.equal(
    (await f.call('reconcile', { courseId: 'course-1', action: 'create', version: 'new', hash: HASH })).replayed,
    true,
  );
  assert.deepEqual(await f.call('apply', { ...args, hash: 'b'.repeat(64) }), { error: 'conflict' });
  assert.equal(await count(f, 'agent_review_events'), 1);
});
await test('course listing has inclusive overlap, literal title search and bounded pagination', async (f) => {
  await f.call('apply', createArgs());
  assert.equal(
    (await f.call('list', { fromDate: '2099-12-31', toDate: '2100-01-01', search: 'fictional' })).rows.length,
    1,
  );
  assert.equal((await f.call('list', { fromDate: '2100-01-01' })).rows.length, 0);
  assert.equal((await f.call('list', { search: '%' })).rows.length, 0);
  assert.deepEqual(await f.call('list', { fromDate: '2099-02-30' }), { error: 'invalid' });
  assert.deepEqual(await f.call('list', { offset: 10001 }), { error: 'invalid' });
  assert.deepEqual(await f.call('get', { courseId: 'missing' }), { error: 'missing' });
});
await test('get redacts attendance/progress evidence but hashes it and exposes protection flags', async (f) => {
  await f.call('apply', createArgs());
  const before = await get(f);
  await f.db.query(
    'UPDATE public.school_course_sessions SET progress_note=$1,progress_photos=$2,check_in_tutor_name=$3 WHERE id=$4',
    [
      '{"format":"multi_session_v1","sessions":[{"note":"secret fixture"}]}',
      JSON.stringify(['https://invalid.local/private-photo']),
      'Private fixture',
      'session-1',
    ],
  );
  const after = await get(f);
  assert.notEqual(after.version, before.version);
  const row = after.sessions[0];
  assert.equal(row.hasProgress, true);
  assert.equal(row.hasCheckIn, true);
  assert.equal(row.isProtected, true);
  for (const key of [
    'progress_note',
    'progress_photos',
    'is_checked_in',
    'check_in_time',
    'check_in_tutor_id',
    'check_in_tutor_name',
  ])
    assert.equal(Object.hasOwn(row, key), false);
  assert.equal(JSON.stringify(after).includes('secret fixture'), false);
  assert.equal(JSON.stringify(after).includes('private-photo'), false);
  const args = editArgs(before);
  args.sessions = [{ ...clean(before.sessions[0]), start_time: '11:00', end_time: '12:00' }];
  assert.deepEqual(await f.call('apply', args), { error: 'conflict' });
});
await test('selective edit preserves untouched historical rows, evidence, ids and server creator metadata', async (f) => {
  await f.call('apply', createArgs());
  const history = {
    ...futureSession('history', 'course-1', '2020-01-02'),
    progress_note: 'Historical fixture',
    progress_photos: ['https://invalid.local/history'],
    is_checked_in: true,
    check_in_tutor_id: 'departed',
  };
  await f.insert('school_course_sessions', history);
  const before = await get(f);
  const storedBefore = (
    await f.db.query('SELECT to_jsonb(s) AS row FROM public.school_course_sessions s WHERE id=$1', ['history'])
  ).rows[0].row;
  const args = editArgs(before);
  args.course.created_by = 'forged';
  args.sessions = [
    { ...clean(before.sessions.find((s) => s.id === 'session-1')), start_time: '11:00', end_time: '12:00' },
  ];
  assert.equal((await f.call('apply', args)).confirmed, true);
  const after = await get(f);
  assert.equal(after.course.created_by, 'Master Fixture');
  assert.equal(after.course.created_at, before.course.created_at);
  assert.deepEqual(
    (await f.db.query('SELECT to_jsonb(s) AS row FROM public.school_course_sessions s WHERE id=$1', ['history']))
      .rows[0].row,
    storedBefore,
  );
  assert.equal(after.sessions.find((s) => s.id === 'session-1').start_time, '11:00');
});
await test('every attendance/progress evidence form and started HK lesson blocks mutation', async (f) => {
  await f.call('apply', createArgs());
  for (const evidence of [
    { is_checked_in: true },
    { check_in_time: 'fixture' },
    { check_in_tutor_id: 'tutor' },
    { check_in_tutor_name: 'fixture' },
    { progress_note: 'fixture' },
    { progress_note: '{"format":"multi_session_v1","sessions":[]}' },
    { progress_photos: ['fixture'] },
    { progress_photos: { unexpected: true } },
    { session_date: '2020-01-02' },
  ]) {
    await f.db.query(
      `UPDATE public.school_course_sessions SET is_checked_in=false,check_in_time=NULL,check_in_tutor_id=NULL,check_in_tutor_name=NULL,progress_note=NULL,progress_photos=NULL,session_date='2099-01-02' WHERE id='session-1'`,
    );
    const entries = Object.entries(evidence);
    for (const [key, value] of entries)
      await f.db.query(`UPDATE public.school_course_sessions SET ${key}=$1 WHERE id='session-1'`, [
        key === 'progress_photos' ? JSON.stringify(value) : value,
      ]);
    const before = await get(f),
      args = editArgs(before);
    args.sessions = [{ ...clean(before.sessions[0]), main_tutor_rate: 110 }];
    assert.deepEqual(await f.call('apply', args), { error: 'protected' }, JSON.stringify(evidence));
  }
  const row = futureSession();
  row.session_date = '2026-12-02';
  row.start_time = '12:00';
  const at = async (stamp) =>
    (
      await f.db.query('SELECT public.agent_course_protected($1::jsonb,$2::timestamptz) AS result', [
        JSON.stringify(row),
        stamp,
      ])
    ).rows[0].result;
  assert.equal(await at('2026-12-02T03:59:59Z'), false);
  assert.equal(await at('2026-12-02T04:00:00Z'), true);
});
await test('request cannot inject evidence, delete rows, move ownership or add unsupported columns', async (f) => {
  await f.call('apply', createArgs());
  const before = await get(f);
  for (const change of [
    { progress_note: 'forged' },
    { is_checked_in: true },
    { course_id: 'other' },
    { unknown: 'drop me' },
  ]) {
    const args = editArgs(before);
    args.sessions = [{ ...clean(before.sessions[0]), ...change }];
    assert.ok(['protected', 'invalid'].includes((await f.call('apply', args)).error));
  }
  const args = editArgs(before);
  args.course.specific_dates = ['2099-01-02'];
  assert.deepEqual(await f.call('apply', args), { error: 'invalid' });
  assert.equal(await count(f, 'school_course_sessions'), 1);
  assert.deepEqual(
    await f.call('apply', {
      ...createArgs('new-course'),
      sessions: [{ ...futureSession('new-session', 'new-course'), progress_photos: ['forged'] }],
    }),
    { error: 'protected' },
  );
});
await test('new or reassigned staff require exact active eligible accounts; unchanged departed template may remain', async (f) => {
  for (const tutor of ['departed', 'terminal', 'local', 'Tutor Fixture', 'teacher', 'missing']) {
    const args = createArgs();
    args.course.main_tutor_id = tutor;
    args.sessions[0].main_tutor_id = tutor;
    assert.deepEqual(await f.call('apply', args), { error: 'staff' }, tutor);
  }
  await f.call('apply', createArgs());
  await f.db.query("UPDATE public.school_courses SET main_tutor_id='departed' WHERE id='course-1'");
  const before = await get(f),
    args = editArgs(before);
  args.sessions = [{ ...clean(before.sessions[0]), main_tutor_rate: 110 }];
  assert.equal((await f.call('apply', args)).confirmed, true);
  assert.equal((await get(f)).course.main_tutor_id, 'departed');
});
await test('overlapping main, assistant, leave-requested and legacy assistant assignments are blocked', async (f) => {
  await f.call('apply', createArgs());
  const variants = [
    { main_tutor_id: 'tutor' },
    { main_tutor_id: null, assistant_tutors: [{ tutor_id: 'tutor', status: 'assigned' }] },
    { main_tutor_id: null, assistant_tutors: JSON.stringify([{ tutor_id: 'tutor', status: 'leave_requested' }]) },
    { main_tutor_id: null, assistant_tutors: [], assistant_tutor_id: 'tutor', assistant_tutor_status: 'assigned' },
  ];
  for (const assignment of variants) {
    const args = createArgs(
      'other',
      [{ ...futureSession('other-session', 'other'), ...assignment }],
      futureCourse('other'),
    );
    assert.deepEqual(await f.call('apply', args), { error: 'overlap' }, JSON.stringify(assignment));
  }
  const args = createArgs(
    'adjacent',
    [{ ...futureSession('adjacent-session', 'adjacent'), start_time: '11:00', end_time: '12:00' }],
    futureCourse('adjacent'),
  );
  assert.equal((await f.call('apply', args)).confirmed, true);
});
await test('authoritative assistant arrays override legacy slots; vacant/not-needed roles do not conflict', async (f) => {
  await f.call('apply', createArgs());
  const args = createArgs(
    'other',
    [
      {
        ...futureSession('other-session', 'other'),
        main_tutor_id: 'tutor',
        main_tutor_status: 'vacant',
        assistant_tutor_id: 'tutor',
        assistant_tutor_status: 'assigned',
        assistant_tutors: [{ tutor_id: 'assistant', status: 'assigned' }],
      },
    ],
    futureCourse('other'),
  );
  assert.equal((await f.call('apply', args)).confirmed, true);
});
await test('approved center shifts block lessons; requested/pending shifts do not', async (f) => {
  await f.insert('tutor_shifts', {
    id: 'shift',
    tutor_id: 'tutor',
    branch_id: 'other',
    shift_date: '2099-01-02',
    status: 'approved',
    available_start_time: '09:00:00',
    available_end_time: '12:00:00',
  });
  assert.deepEqual(await f.call('apply', createArgs()), { error: 'overlap' });
  await f.db.query("UPDATE public.tutor_shifts SET status='pending' WHERE id='shift'");
  assert.equal((await f.call('apply', createArgs())).confirmed, true);
});
await test('malformed and unresolved legacy assignments or shift times fail closed', async (f) => {
  await f.insert('school_courses', futureCourse('legacy'));
  await f.insert('school_course_sessions', {
    ...futureSession('legacy-session', 'legacy'),
    main_tutor_id: 'Teacher Display Alias',
  });
  assert.deepEqual(await f.call('apply', createArgs()), { error: 'overlap_uncertain' });
  await f.db.query("DELETE FROM public.school_course_sessions WHERE id='legacy-session'");
  await f.insert('tutor_shifts', {
    id: 'shift',
    tutor_id: 'tutor',
    branch_id: 'other',
    shift_date: '2099-01-02',
    status: 'approved',
    available_start_time: null,
    available_end_time: '12:00',
  });
  assert.deepEqual(await f.call('apply', createArgs()), { error: 'overlap_uncertain' });
});
await test('within-plan duplicate dates and conflicting new lessons are rejected before any writes', async (f) => {
  const args = createArgs();
  args.sessions.push({ ...futureSession('another'), start_time: '12:00', end_time: '13:00' });
  assert.deepEqual(await f.call('apply', args), { error: 'overlap' });
  assert.equal(await count(f, 'school_courses'), 0);
  const malformed = createArgs();
  malformed.sessions[0].assistant_tutors = 'not JSON';
  assert.deepEqual(await f.call('apply', malformed), { error: 'invalid' });
  const negative = createArgs();
  negative.sessions[0].main_tutor_rate = -1;
  assert.deepEqual(await f.call('apply', negative), { error: 'invalid' });
});
await test('empty edit produces no receipt and a vacant slot does not claim unrelated tutor time', async (f) => {
  await f.call('apply', createArgs());
  const before = await get(f);
  assert.deepEqual(await f.call('apply', editArgs(before)), { error: 'no_changes' });
  assert.equal(await count(f, 'agent_review_events'), 1);
  await f.insert('school_courses', futureCourse('legacy'));
  await f.insert('school_course_sessions', {
    ...futureSession('legacy-session', 'legacy'),
    main_tutor_id: 'Legacy display alias',
  });
  const args = createArgs(
    'vacant',
    [{ ...futureSession('vacant-session', 'vacant'), main_tutor_id: null, main_tutor_status: 'vacant' }],
    { ...futureCourse('vacant'), main_tutor_id: null },
  );
  assert.equal((await f.call('apply', args)).confirmed, true);
});
await test('unchanged submitted session remains in conflict detection against another changed session', async (f) => {
  await f.call(
    'apply',
    createArgs('course-1', [futureSession(), futureSession('second', 'course-1', '2099-01-03')]),
  );
  const before = await get(f),
    args = editArgs(before);
  args.sessions = before.sessions.map((s) => ({
    ...clean(s),
    ...(s.id === 'second' ? { session_date: '2099-01-02' } : {}),
  }));
  assert.deepEqual(await f.call('apply', args), { error: 'overlap' });
});
await test('revoked/expired keys, demoted owners and missing grants cannot read, apply or reconcile', async (f) => {
  await f.call('apply', createArgs());
  for (const change of [
    'UPDATE public.agent_access_keys SET revoked_at=now()',
    "UPDATE public.agent_access_keys SET expires_at=now()-interval '1 second'",
    "UPDATE public.users SET role='admin' WHERE id='master'",
    `UPDATE public.agent_access_keys SET grant_snapshot=grant_snapshot #- '{scopeGrants,courses-manage:write}'`,
  ]) {
    await f.db.exec(change);
    assert.deepEqual(
      await f.call('reconcile', { courseId: 'course-1', action: 'create', version: 'new', hash: HASH }),
      { error: 'forbidden' },
    );
    await f.db.query(
      "UPDATE public.agent_access_keys SET revoked_at=NULL,expires_at=now()+interval '1 day',grant_snapshot=$1",
      [JSON.stringify(GRANTS)],
    );
    await f.db.exec("UPDATE public.users SET role='master' WHERE id='master'");
  }
  await f.db.query('UPDATE public.agent_access_keys SET scopes=$1', [['courses-manage:read']]);
  assert.equal((await f.call('get', { courseId: 'course-1' })).course.id, 'course-1');
  assert.deepEqual(await f.call('validate', createArgs('other')), { error: 'forbidden' });
});
await test('ledger error rolls back all course and session writes', async (f) => {
  await f.db
    .exec(`RESET ROLE; CREATE FUNCTION public.fail_course_ledger() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'fixture ledger failure'; END $$;
 CREATE TRIGGER fail_course_ledger BEFORE INSERT ON public.agent_review_events FOR EACH ROW EXECUTE FUNCTION public.fail_course_ledger(); SET ROLE service_role;`);
  await assert.rejects(() => f.call('apply', createArgs()), /fixture ledger failure/);
  for (const t of ['school_courses', 'school_course_sessions', 'agent_review_events'])
    assert.equal(await count(f, t), 0);
});
await test('session insert error rolls back parent and earlier sessions', async (f) => {
  await f.db
    .exec(`RESET ROLE; CREATE FUNCTION public.fail_second_session() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.id='second' THEN RAISE EXCEPTION 'fixture session failure'; END IF; RETURN NEW; END $$;
 CREATE TRIGGER fail_second_session BEFORE INSERT ON public.school_course_sessions FOR EACH ROW EXECUTE FUNCTION public.fail_second_session(); SET ROLE service_role;`);
  const args = createArgs();
  args.sessions.push(futureSession('second', 'course-1', '2099-01-03'));
  await assert.rejects(() => f.call('apply', args), /fixture session failure/);
  for (const t of ['school_courses', 'school_course_sessions', 'agent_review_events'])
    assert.equal(await count(f, t), 0);
});
await test('RPC and helpers are service-only invoker functions and never grant ledger overwrite', async (f) => {
  for (const role of ['anon', 'authenticated']) {
    await f.db.exec(`SET ROLE ${role}`);
    await assert.rejects(() => f.call('staff', {}), /permission denied/);
    await assert.rejects(
      () => f.db.query('SELECT public.agent_course_snapshot($1)', ['course-1']),
      /permission denied/,
    );
  }
  await f.db.exec('SET ROLE service_role');
  await assert.rejects(() => f.db.exec('DELETE FROM public.agent_review_events'), /permission denied/);
  const funcs = (
    await f.db.query(
      "SELECT proname,prosecdef,proconfig FROM pg_proc WHERE proname LIKE 'agent_course%' OR proname='agent_master_courses'",
    )
  ).rows;
  assert.ok(funcs.length >= 7);
  assert.ok(funcs.every((row) => row.prosecdef === false && row.proconfig.includes('search_path=""')));
  await f.db.exec('RESET ROLE; REVOKE INSERT ON public.school_courses FROM service_role; SET ROLE service_role;');
  await assert.rejects(() => f.call('apply', createArgs()), /permission denied/);
  assert.equal(await count(f, 'agent_review_events'), 0);
});
console.log(
  JSON.stringify({
    passed,
    sql: process.argv[2] || SQL_PATH,
    sha256: createHash('sha256')
      .update(readFileSync(process.argv[2] || SQL_PATH))
      .digest('hex'),
    isolated: 'in-memory PGlite only; no real concurrent connections',
  }),
);
