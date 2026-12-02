import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createCourseFixture, futureCourse, futureSession } from './course-fixture.mjs';

const SQL_PATH = process.argv[2] || 'docs/database/master-agent-course-leave.sql';
const migration = readFileSync(SQL_PATH, 'utf8');
const SCOPES = ['courses-manage:read', 'course-leave:write'];
process.on('uncaughtException', (error) => {
  console.error(JSON.stringify({ failure: error.message, code: error.code, where: error.where }));
  process.exit(1);
});
let passed = 0;
async function fixture({ optIn = true, session = {} } = {}) {
  const f = await createCourseFixture();
  await f.db.exec('RESET ROLE');
  await f.db.exec(migration);
  await f.db.exec('SET ROLE service_role');
  const grants = {
    ...f.grants,
    scopeGrants: Object.fromEntries(SCOPES.map((scope) => [scope, { branchIds: ['*'], userIds: ['*'] }])),
  };
  if (optIn)
    await f.db.query('UPDATE public.agent_access_keys SET scopes=$1,grant_snapshot=$2 WHERE id=$3', [
      SCOPES,
      JSON.stringify(grants),
      f.key,
    ]);
  await f.insert('school_courses', {
    ...futureCourse(),
    created_at: '2026-01-01T00:00:00Z',
    created_by: 'Original Creator',
  });
  await f.insert('school_course_sessions', {
    ...futureSession(),
    main_tutor_hour_subsidy: 2,
    main_tutor_rate_subsidy: 3,
    main_tutor_extra_subsidy: 4,
    main_tutor_subsidy_reason: 'Preserve reason',
    main_tutor_rate_tiers: [{ hours: 1, rate: 200, label: 'Keep' }],
    notes: 'Preserve admin notes',
    ...session,
  });
  await f.insert('school_course_sessions', futureSession('session-2', 'course-1', '2099-01-03'));
  const leave = async (mode, args, key = f.key, owner = f.owner) =>
    (
      await f.db.query('SELECT public.agent_master_course_leave($1::uuid,$2::text,$3::text,$4::jsonb) AS result', [
        key,
        owner,
        mode,
        JSON.stringify(args),
      ])
    ).rows[0].result;
  const row = async (id = 'session-1') =>
    (await f.db.query('SELECT to_jsonb(s) AS row FROM public.school_course_sessions s WHERE id=$1', [id])).rows[0]
      ?.row;
  const events = async () =>
    (await f.db.query("SELECT * FROM public.agent_review_events WHERE kind='course-leave' ORDER BY decided_at"))
      .rows;
  const args = async (extra = {}) => {
    const version = (await f.call('get', { courseId: 'course-1' })).version;
    const input = {
      courseId: 'course-1',
      sessionId: 'session-1',
      version,
      tutorId: 'tutor',
      role: 'main',
      ...extra,
    };
    return {
      ...input,
      hash: createHash('sha256')
        .update(
          JSON.stringify([
            'course-leave-v1',
            f.key,
            f.owner,
            input.courseId,
            input.sessionId,
            input.version,
            input.tutorId,
            input.role,
          ]),
        )
        .digest('hex'),
    };
  };
  return { ...f, leave, row, events, args, leaveGrants: grants };
}
async function test(name, fn, options) {
  const f = await fixture(options);
  try {
    await fn(f);
    passed++;
    console.log(`PASS ${name}`);
  } finally {
    await f.db.close();
  }
}

await test(
  'additive migration does not opt existing keys in and requires the new write scope',
  async (f) => {
    const [stored] = (await f.db.query('SELECT scopes FROM public.agent_access_keys WHERE id=$1', [f.key])).rows;
    assert.deepEqual(stored.scopes, f.scopes);
    assert.deepEqual(await f.leave('apply', await f.args()), { error: 'forbidden' });
    assert.equal((await f.events()).length, 0);
    await assert.rejects(
      () =>
        f.db.query('UPDATE public.agent_access_keys SET scopes=$1 WHERE id=$2', [['unsupported:scope'], f.key]),
      /agent_access_keys_scopes_check/,
    );
  },
  { optIn: false },
);

await test('main leave changes only its status and keeps the course, sibling, schedule, pay and original creator', async (f) => {
  const before = await f.row(),
    sibling = await f.row('session-2'),
    course = (await f.call('get', { courseId: 'course-1' })).course;
  const input = await f.args(),
    receipt = await f.leave('apply', input);
  assert.deepEqual(
    { ...receipt, decidedAt: undefined },
    { ...input, confirmed: true, replayed: false, status: 'leave_requested', decidedAt: undefined },
  );
  assert.ok(Number.isFinite(Date.parse(receipt.decidedAt)));
  assert.deepEqual(await f.row(), { ...before, main_tutor_status: 'leave_requested' });
  assert.deepEqual(await f.row('session-2'), sibling);
  assert.deepEqual((await f.call('get', { courseId: 'course-1' })).course, course);
  const events = await f.events();
  assert.equal(events.length, 1);
  assert.equal(events[0].previous_status, 'assigned');
  assert.equal(events[0].result_status, 'leave_requested');
});

await test('exact original ledger replays even after later edits, but another hash/course/tutor/role/key cannot claim it', async (f) => {
  const input = await f.args(),
    first = await f.leave('apply', input);
  await f.db.query(
    "UPDATE public.school_course_sessions SET main_tutor_status='vacant',main_tutor_id=NULL WHERE id='session-1'",
  );
  for (const mode of ['apply', 'reconcile']) {
    const replay = await f.leave(mode, input);
    assert.equal(replay.replayed, true);
    assert.equal(replay.decidedAt, first.decidedAt);
    assert.equal(replay.hash, input.hash);
  }
  for (const patch of [
    { hash: 'b'.repeat(64) },
    { courseId: 'other-course' },
    { tutorId: 'assistant' },
    { role: 'assistant' },
  ])
    assert.deepEqual(await f.leave('reconcile', { ...input, ...patch }), { error: 'conflict' });
  const otherKey = '22222222-2222-4222-8222-222222222222';
  await f.db.query(
    'INSERT INTO public.agent_access_keys SELECT $1,owner_id,grant_snapshot,scopes,revoked_at,expires_at FROM public.agent_access_keys WHERE id=$2',
    [otherKey, f.key],
  );
  assert.deepEqual(await f.leave('apply', input, otherKey), { error: 'conflict' });
  assert.equal((await f.events()).length, 1);
});

await test('reconciliation without the original receipt never infers success from leave_requested status', async (f) => {
  const input = await f.args();
  assert.deepEqual(await f.leave('reconcile', input), { error: 'missing' });
  await f.db.query(
    "UPDATE public.school_course_sessions SET main_tutor_status='leave_requested' WHERE id='session-1'",
  );
  assert.deepEqual(await f.leave('reconcile', await f.args()), { error: 'missing' });
  assert.deepEqual(await f.leave('apply', await f.args()), { error: 'conflict' });
  assert.equal((await f.events()).length, 0);
});

for (const oldState of [null, ''])
  await test(
    `legacy main status ${oldState === null ? 'null' : 'empty'} is recognized without rewriting anything else`,
    async (f) => {
      const before = await f.row();
      assert.equal((await f.leave('apply', await f.args())).confirmed, true);
      assert.deepEqual(await f.row(), { ...before, main_tutor_status: 'leave_requested' });
    },
    { session: { main_tutor_status: oldState } },
  );

const assistants = [
  {
    id: 'slot-a',
    tutor_id: 'assistant',
    status: 'assigned',
    rate: 90,
    hour_subsidy: 1,
    rate_subsidy: 2,
    extra_subsidy: 3,
    subsidy_reason: 'Keep A',
    rate_tiers: [{ hours: 1, rate: 120, label: 'Keep A tier' }],
    unknownLegacy: { keep: true },
  },
  {
    id: 'slot-b',
    tutor_id: 'local',
    status: 'assigned',
    rate: 80,
    hour_subsidy: 4,
    rate_tiers: [{ hours: 2, rate: 99 }],
    unknownLegacy: ['keep'],
  },
];
for (const target of [0, 1])
  await test(
    `assistant slot ${target} preserves every field and only updates the first mirror when appropriate`,
    async (f) => {
      const before = await f.row(),
        input = await f.args({ tutorId: assistants[target].tutor_id, role: 'assistant' });
      const result = await f.leave('apply', input);
      assert.equal(result.confirmed, true);
      const expected = structuredClone(before);
      expected.assistant_tutors[target].status = 'leave_requested';
      if (target === 0) expected.assistant_tutor_status = 'leave_requested';
      assert.deepEqual(await f.row(), expected);
    },
    {
      session: {
        assistant_tutors: assistants,
        assistant_tutor_id: 'assistant',
        assistant_tutor_status: 'assigned',
        assistant_tutor_rate: 90,
      },
    },
  );

await test(
  'legacy JSON-string assistant arrays retain their representation and all nested values',
  async (f) => {
    const before = await f.row();
    assert.equal(
      (await f.leave('apply', await f.args({ tutorId: 'assistant', role: 'assistant' }))).confirmed,
      true,
    );
    const after = await f.row();
    assert.equal(typeof after.assistant_tutors, 'string');
    const expected = JSON.parse(before.assistant_tutors);
    expected[0].status = 'leave_requested';
    assert.deepEqual(JSON.parse(after.assistant_tutors), expected);
    assert.deepEqual(
      {
        ...after,
        assistant_tutors: before.assistant_tutors,
        assistant_tutor_status: before.assistant_tutor_status,
      },
      before,
    );
  },
  {
    session: {
      assistant_tutors: JSON.stringify(assistants),
      assistant_tutor_id: 'assistant',
      assistant_tutor_status: 'assigned',
    },
  },
);

for (const value of [null, []])
  await test(
    `legacy assistant ${value === null ? 'null' : 'empty'} arrays use the exact mirror without synthesizing new pay/default fields`,
    async (f) => {
      const before = await f.row();
      assert.equal(
        (await f.leave('apply', await f.args({ tutorId: 'assistant', role: 'assistant' }))).confirmed,
        true,
      );
      assert.deepEqual(await f.row(), { ...before, assistant_tutor_status: 'leave_requested' });
    },
    {
      session: {
        assistant_tutors: value,
        assistant_tutor_id: 'assistant',
        assistant_tutor_status: 'assigned',
        assistant_tutor_rate: 88,
        assistant_tutor_extra_subsidy: 5,
      },
    },
  );

await test('active assignment is canonical, role-specific and unique; no alias or placeholder is accepted', async (f) => {
  const input = await f.args();
  for (const tutorId of ['Teacher Fixture', 'teacher', 'missing', 'assistant'])
    assert.deepEqual(await f.leave('apply', { ...input, tutorId }), { error: 'assignment' });
  for (const tutorId of ['none', '/', '*', ' untrimmed '])
    assert.deepEqual(await f.leave('apply', { ...input, tutorId }), { error: 'invalid' });
  assert.deepEqual(await f.leave('apply', { ...input, role: 'assistant' }), { error: 'assignment' });
  await f.db.query(
    'UPDATE public.school_course_sessions SET assistant_tutors=$1,assistant_tutor_id=$2,assistant_tutor_status=$3 WHERE id=$4',
    [JSON.stringify([{ tutor_id: 'tutor', status: 'assigned' }]), 'tutor', 'assigned', 'session-1'],
  );
  assert.deepEqual(await f.leave('apply', await f.args()), { error: 'assignment' });
  assert.equal((await f.events()).length, 0);
});

await test('malformed arrays, duplicate active assistant slots and contradictory first mirrors fail closed', async (f) => {
  for (const value of [
    'not JSON',
    { unexpected: true },
    [
      { tutor_id: 'assistant', status: 'assigned' },
      { tutor_id: 'assistant', status: 'assigned' },
    ],
  ]) {
    await f.db.query(
      'UPDATE public.school_course_sessions SET assistant_tutors=$1,assistant_tutor_id=$2,assistant_tutor_status=$3 WHERE id=$4',
      [JSON.stringify(value), 'assistant', 'assigned', 'session-1'],
    );
    assert.deepEqual(await f.leave('apply', await f.args({ tutorId: 'assistant', role: 'assistant' })), {
      error: 'assignment',
    });
  }
  await f.db.query(
    'UPDATE public.school_course_sessions SET assistant_tutors=$1,assistant_tutor_id=$2 WHERE id=$3',
    [JSON.stringify(assistants), 'local', 'session-1'],
  );
  assert.deepEqual(await f.leave('apply', await f.args({ tutorId: 'assistant', role: 'assistant' })), {
    error: 'assignment',
  });
  assert.equal((await f.events()).length, 0);
});

await test('authoritative assistant array excludes a stale shadow mirror, vacant and not-needed slots', async (f) => {
  for (const status of ['vacant', 'not_needed']) {
    await f.db.query(
      'UPDATE public.school_course_sessions SET assistant_tutors=$1,assistant_tutor_id=$2,assistant_tutor_status=$3 WHERE id=$4',
      [JSON.stringify([{ tutor_id: 'assistant', status }]), 'local', 'assigned', 'session-1'],
    );
    assert.deepEqual(await f.leave('apply', await f.args({ tutorId: 'assistant', role: 'assistant' })), {
      error: 'assignment',
    });
    assert.deepEqual(await f.leave('apply', await f.args({ tutorId: 'local', role: 'assistant' })), {
      error: 'assignment',
    });
  }
  await f.db.query("UPDATE public.school_course_sessions SET main_tutor_status='vacant' WHERE id='session-1'");
  assert.deepEqual(await f.leave('apply', await f.args()), { error: 'assignment' });
});

await test('departed/non-teaching target account is blocked, while an existing active assignment may request leave after a home move', async (f) => {
  for (const role of ['resigned', 'terminal']) {
    await f.db.query('UPDATE public.users SET role=$1 WHERE id=$2', [role, 'tutor']);
    assert.deepEqual(await f.leave('apply', await f.args()), { error: 'assignment' });
  }
  await f.db.query("UPDATE public.users SET role='tutor',\"branchId\"='other' WHERE id='tutor'");
  assert.equal((await f.leave('apply', await f.args())).confirmed, true);
});

await test('stale full-course version or wrong course/session pairing cannot mutate', async (f) => {
  const stale = await f.args();
  await f.db.query("UPDATE public.school_course_sessions SET notes='changed sibling' WHERE id='session-2'");
  assert.deepEqual(await f.leave('apply', stale), { error: 'conflict' });
  const current = await f.args();
  assert.deepEqual(await f.leave('apply', { ...current, sessionId: 'missing' }), { error: 'missing' });
  assert.deepEqual(await f.leave('apply', { ...current, courseId: 'missing' }), { error: 'missing' });
  assert.equal((await f.events()).length, 0);
});

await test('started, checked-in, partial check-in and any progress/photo evidence protect the entire lesson', async (f) => {
  for (const evidence of [
    { session_date: '2020-01-02' },
    { is_checked_in: true },
    { check_in_time: 'fixture' },
    { check_in_tutor_id: 'assistant' },
    { check_in_tutor_name: 'name' },
    { progress_note: 'progress' },
    { progress_note: '{"format":"multi_session_v1","sessions":[]}' },
    { progress_photos: ['private photo'] },
    { progress_photos: { malformed: true } },
  ]) {
    await f.db.exec(
      "UPDATE public.school_course_sessions SET session_date='2099-01-02',is_checked_in=false,check_in_time=NULL,check_in_tutor_id=NULL,check_in_tutor_name=NULL,progress_note=NULL,progress_photos=NULL WHERE id='session-1'",
    );
    for (const [field, value] of Object.entries(evidence))
      await f.db.query(`UPDATE public.school_course_sessions SET ${field}=$1 WHERE id='session-1'`, [
        field === 'progress_photos' ? JSON.stringify(value) : value,
      ]);
    const before = await f.row();
    assert.deepEqual(await f.leave('apply', await f.args()), { error: 'protected' });
    assert.deepEqual(await f.row(), before);
  }
  assert.equal((await f.events()).length, 0);
});

await test('fresh Master role, owner/home ceiling, both wildcard grants and unexpired/unrevoked key are required even for replay', async (f) => {
  const input = await f.args();
  await f.leave('apply', input);
  for (const sql of [
    'UPDATE public.agent_access_keys SET revoked_at=now()',
    "UPDATE public.agent_access_keys SET expires_at=now()-interval '1 second'",
    "UPDATE public.users SET role='admin' WHERE id='master'",
    "UPDATE public.users SET \"branchId\"='other' WHERE id='master'",
    "UPDATE public.agent_access_keys SET scopes=ARRAY['course-leave:write']",
    `UPDATE public.agent_access_keys SET grant_snapshot=grant_snapshot #- '{scopeGrants,course-leave:write}'`,
  ]) {
    await f.db.exec(sql);
    assert.deepEqual(await f.leave('apply', input), { error: 'forbidden' });
    assert.deepEqual(await f.leave('reconcile', input), { error: 'forbidden' });
    await f.db.query(
      "UPDATE public.agent_access_keys SET revoked_at=NULL,expires_at=now()+interval '1 day',scopes=$1,grant_snapshot=$2",
      [SCOPES, JSON.stringify(f.leaveGrants)],
    );
    await f.db.exec("UPDATE public.users SET role='master',\"branchId\"='main' WHERE id='master'");
  }
  const narrow = structuredClone(f.leaveGrants);
  narrow.scopeGrants['course-leave:write'].userIds = ['master'];
  await f.db.query('UPDATE public.agent_access_keys SET grant_snapshot=$1', [JSON.stringify(narrow)]);
  assert.deepEqual(await f.leave('apply', input), { error: 'forbidden' });
  assert.equal((await f.events()).length, 1);
});

await test('ledger failure and trigger-induced non-status changes both roll back the entire leave update', async (f) => {
  const before = await f.row(),
    input = await f.args();
  await f.db
    .exec(`RESET ROLE; CREATE FUNCTION public.fixture_fail_leave_ledger() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'fixture ledger failure'; END $$;
    CREATE TRIGGER fixture_fail_leave_ledger BEFORE INSERT ON public.agent_review_events FOR EACH ROW EXECUTE FUNCTION public.fixture_fail_leave_ledger(); SET ROLE service_role;`);
  await assert.rejects(() => f.leave('apply', input), /fixture ledger failure/);
  assert.deepEqual(await f.row(), before);
  assert.equal((await f.events()).length, 0);
  await f.db.exec(`RESET ROLE; DROP TRIGGER fixture_fail_leave_ledger ON public.agent_review_events;
    CREATE FUNCTION public.fixture_mutate_leave_pay() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN NEW.main_tutor_rate:=999; RETURN NEW; END $$;
    CREATE TRIGGER fixture_mutate_leave_pay BEFORE UPDATE ON public.school_course_sessions FOR EACH ROW EXECUTE FUNCTION public.fixture_mutate_leave_pay(); SET ROLE service_role;`);
  await assert.rejects(async () => f.leave('apply', await f.args()), /protected snapshot/);
  assert.deepEqual(await f.row(), before);
  assert.equal((await f.events()).length, 0);
});

await test('unknown fields/modes and invalid versions are rejected; RPC is invoker-only and anonymous execution denied', async (f) => {
  const input = await f.args();
  for (const changed of [
    { ...input, actorId: 'tutor' },
    { ...input, version: 'new' },
    { ...input, hash: 'bad' },
    { ...input, role: 'owner' },
    { ...input, tutorId: 42 },
  ])
    assert.deepEqual(await f.leave('apply', changed), { error: 'invalid' });
  assert.deepEqual(await f.leave('delete', input), { error: 'invalid' });
  for (const role of ['anon', 'authenticated']) {
    await f.db.exec(`SET ROLE ${role}`);
    await assert.rejects(() => f.leave('apply', input), /permission denied for function/);
  }
  await f.db.exec('SET ROLE service_role');
  const [meta] = (
    await f.db.query(
      "SELECT prosecdef,proconfig FROM pg_proc WHERE oid='public.agent_master_course_leave(uuid,text,text,jsonb)'::regprocedure",
    )
  ).rows;
  assert.equal(meta.prosecdef, false);
  assert.ok(meta.proconfig.includes('search_path=""'));
  await assert.rejects(() => f.db.exec('DELETE FROM public.agent_review_events'), /permission denied/);
  await f.db.exec(
    'RESET ROLE; REVOKE UPDATE ON public.school_course_sessions FROM service_role; SET ROLE service_role;',
  );
  await assert.rejects(() => f.leave('apply', input), /permission denied/);
  assert.equal((await f.events()).length, 0);
});

console.log(
  JSON.stringify({
    passed,
    sql: SQL_PATH,
    sha256: createHash('sha256').update(migration).digest('hex'),
    isolated: 'in-memory PGlite only; no live DB or real multi-connection lock test',
  }),
);
