import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';

const db = new PGlite();
const tables = ['attendance_logs', 'tutor_shifts', 'expense_claims', 'school_courses', 'school_course_sessions'];
let passed = 0;
const check = async (name, run) => {
  await run();
  passed++;
  console.log(`PASS ${name}`);
};
const denied = async (sql, args = []) => assert.rejects(db.query(sql, args), (error) => error.code === '42501');
const actor = async (id, role, branchId = 'home') => {
  await db.exec('RESET ROLE');
  await db.query("SELECT set_config('test.actor',$1,false)", [
    id ? JSON.stringify({ id, role, branchId, username: id }) : '',
  ]);
  await db.exec('SET ROLE anon');
};
const rows = async (sql) => (await db.query(sql)).rows;
const insert = async (table, data) =>
  db.query(
    `INSERT INTO public.${table} SELECT * FROM jsonb_populate_record(NULL::public.${table},$1::jsonb) RETURNING id`,
    [JSON.stringify(data)],
  );
const stamp = '2026-12-02T04:00:00Z';
const shift = (id, tutor = 't1', branch = 'home') => ({
  id,
  tutor_id: tutor,
  tutor_name: tutor,
  branch_id: branch,
  shift_date: '2099-01-02',
  available_start_time: '09:00',
  available_end_time: '18:00',
  status: 'pending',
  tutor_note: 'work',
  admin_note: '\n[ICC_SHIFT_ADMIN_META_V1]{}',
  created_at: stamp,
  updated_at: stamp,
  updated_by: tutor,
});
const claim = (id, tutor = 't1', branch = 'home') => ({
  id,
  applicant_id: tutor,
  applicant_name: tutor,
  applicant_role: 'tutor',
  branch_id: branch,
  title: 'Fictional receipt',
  category: '交通費',
  amount: 12,
  receipt_url: 'https://example.invalid/receipt',
  payment_method: 'payme',
  notes: 'note\n[ICC_CLAIM_META_V1]{"claim_number":"fixture","physical_receipt_received":false}',
  status: 'pending',
  created_at: stamp,
  updated_at: stamp,
});
const session = (id, main = 't1') => ({
  id,
  course_id: 'course',
  course_name: 'Fictional',
  session_date: '2099-01-02',
  start_time: '10:00',
  end_time: '11:00',
  main_tutor_id: main,
  main_tutor_status: 'assigned',
  main_tutor_rate: 101,
  base_duration: 1,
  meal_break_duration: 0,
  assistant_tutor_id: 't2',
  assistant_tutor_status: 'assigned',
  assistant_tutor_rate: 51,
  assistant_tutors: [
    { id: 'slot-1', tutor_id: 't2', status: 'assigned', rate: 51 },
    { id: 'slot-2', tutor_id: 't1', status: 'assigned', rate: 41 },
  ],
  is_checked_in: false,
  progress_note: '',
  progress_photos: [],
});
try {
  await db.exec(`CREATE ROLE anon NOLOGIN; CREATE ROLE service_role NOLOGIN BYPASSRLS;
    CREATE SCHEMA portal_guard; GRANT USAGE ON SCHEMA portal_guard,public TO anon,service_role;
    CREATE FUNCTION portal_guard.actor() RETURNS jsonb LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('test.actor',true),'')::jsonb $$;`);
  await db.exec(readFileSync(new URL('./portal-schema.sql', import.meta.url), 'utf8'));
  await db.exec(readFileSync(new URL('../../docs/database/portal-staff.sql', import.meta.url), 'utf8'));
  await db.exec(`GRANT SELECT,INSERT,UPDATE,DELETE ON ALL TABLES IN SCHEMA public TO service_role;
    INSERT INTO public.users(id,username,role,"branchId",full_name,tutor_id) VALUES
    ('m','m','master','home','m',NULL),('a','a','admin','home','a',NULL),('t1','t1','tutor','home','Tutor One','T001'),
    ('t2','t2','tutor','home','t2','T002'),('tr','tr','trainee','home','tr',NULL),('foreign','foreign','tutor','away','foreign',NULL),('term','term','terminal','home','term',NULL),
    ('main-admin','main-admin','admin','main','Main Admin',NULL),('main-term','main-term','terminal','main','Main Terminal',NULL),('main-tutor','main-tutor','tutor','main','Main Tutor','TM01'),
    ('fh-admin','fh-admin','admin','fortress-hill','FH Admin',NULL),('fh-term','fh-term','terminal','fortress-hill','FH Terminal',NULL),('fh-tutor','fh-tutor','tutor','fortress-hill','FH Tutor','TF01');`);
  for (const table of tables)
    await db.exec(
      `ALTER TABLE public.${table} ENABLE ROW LEVEL SECURITY; GRANT SELECT,INSERT,UPDATE,DELETE ON public.${table} TO anon;`,
    );
  await insert('school_courses', {
    id: 'course',
    course_name: 'Fictional',
    main_tutor_id: 'foreign',
    main_tutor_rate: 999,
  });
  await insert('school_course_sessions', session('own'));
  await insert('school_course_sessions', {
    ...session('foreign-session', 'foreign'),
    assistant_tutors: [],
    assistant_tutor_id: null,
  });
  await insert('school_course_sessions', {
    ...session('alias', 'Tutor One'),
    assistant_tutors: [],
    assistant_tutor_id: null,
  });
  await insert('school_course_sessions', {
    ...session('vacant'),
    main_tutor_status: 'vacant',
    assistant_tutors: [],
    assistant_tutor_id: null,
    check_in_tutor_id: 't1',
  });
  await insert('school_course_sessions', {
    ...session('legacy', 'foreign'),
    assistant_tutors: [],
    assistant_tutor_id: 't1',
  });
  await insert('tutor_shifts', shift('own-shift'));
  await insert('tutor_shifts', shift('other-shift', 't2'));
  await insert('tutor_shifts', shift('away-shift', 'foreign', 'away'));
  await insert('expense_claims', claim('own-claim'));
  await insert('expense_claims', { ...claim('approved', 't2'), status: 'approved' });
  await insert('expense_claims', claim('away-claim', 'foreign', 'away'));
  await insert('expense_claims', {
    ...claim('rejected'),
    status: 'rejected',
    reject_reason: 'Please clarify',
    reviewed_by: 'm',
  });
  for (const [id, user_id, branch_id] of [
    ['11111111-1111-4111-8111-111111111111', 't1', 'home'],
    ['22222222-2222-4222-8222-222222222222', 't2', 'home'],
    ['33333333-3333-4333-8333-333333333333', 'foreign', 'away'],
  ]) {
    await insert('attendance_logs', {
      id,
      user_id,
      username: user_id,
      branch_id,
      type: 'IN',
      timestamp: stamp,
      original_timestamp: stamp,
      purpose: 'work',
    });
  }
  await check('unsigned/null actor reads no staff rows and cannot insert', async () => {
    await actor(null);
    for (const table of tables) assert.equal((await rows(`SELECT id FROM public.${table}`)).length, 0, table);
    await denied("INSERT INTO public.tutor_shifts(id) VALUES('forged')");
  });
  await check(
    'Tutor reads home self and canonical assigned lessons only; no alias or historical-signer bypass',
    async () => {
      await actor('t1', 'tutor');
      assert.deepEqual(
        (await rows('SELECT id FROM public.tutor_shifts')).map((r) => r.id),
        ['own-shift'],
      );
      assert.equal((await rows('SELECT id FROM public.attendance_logs')).length, 1);
      assert.deepEqual(
        (await rows('SELECT id FROM public.expense_claims ORDER BY id')).map((r) => r.id),
        ['own-claim', 'rejected'],
      );
      assert.deepEqual(
        (await rows('SELECT id FROM public.school_course_sessions ORDER BY id')).map((r) => r.id),
        ['legacy', 'own'],
      );
      assert.equal((await rows('SELECT id FROM public.school_courses')).length, 1);
      await denied(
        "INSERT INTO public.attendance_logs(id,user_id,branch_id,type,timestamp) VALUES('44444444-4444-4444-8444-444444444444','t1','home','IN',now())",
      );
    },
  );
  await check('Terminal home scanner split insert remains possible; review/edit/delete is denied', async () => {
    await actor('term', 'terminal');
    assert.equal((await rows('SELECT id FROM public.attendance_logs')).length, 2);
    for (const table of tables.filter((t) => t !== 'attendance_logs'))
      assert.equal((await rows(`SELECT id FROM public.${table}`)).length, 0);
    await db.exec(`INSERT INTO public.attendance_logs(id,user_id,username,branch_id,type,timestamp,original_timestamp,lunch_minutes) VALUES
      ('44444444-4444-4444-8444-444444444441','t1','t1','home','OUT','2026-12-02T05:00Z','2026-12-02T05:00Z',0),
      ('44444444-4444-4444-8444-444444444442','t1','t1','home','IN','2026-12-02T05:00Z','2026-12-02T05:00Z',0),
      ('44444444-4444-4444-8444-444444444443','t1','t1','home','OUT','2026-12-02T07:00Z','2026-12-02T07:00Z',30)`);
    assert.equal((await rows("UPDATE public.attendance_logs SET purpose='forged' RETURNING id")).length, 0);
    assert.equal((await rows('DELETE FROM public.attendance_logs RETURNING id')).length, 0);
    await denied(
      "INSERT INTO public.attendance_logs(id,user_id,username,branch_id,type,timestamp,verified_by) VALUES('55555555-5555-4555-8555-555555555555','t1','t1','home','IN',now(),'m')",
    );
    await denied(
      "INSERT INTO public.attendance_logs(id,user_id,username,branch_id,type,timestamp) VALUES('55555555-5555-4555-8555-555555555555','foreign','foreign','home','IN',now())",
    );
  });
  await check('Main and Fortress Hill share attendance and shifts staff pool in both directions without widening unrelated branches', async () => {
    await actor('fh-term', 'terminal', 'fortress-hill');
    await db.exec(`INSERT INTO public.attendance_logs(id,user_id,username,branch_id,type,timestamp,original_timestamp,lunch_minutes) VALUES
      ('66666666-6666-4666-8666-666666666661','main-tutor','main-tutor','fortress-hill','IN','2026-12-08T01:00Z','2026-12-08T01:00Z',0)`);
    await denied(
      "INSERT INTO public.attendance_logs(id,user_id,username,branch_id,type,timestamp) VALUES('66666666-6666-4666-8666-666666666669','foreign','foreign','fortress-hill','IN',now())",
    );
    await actor('main-term', 'terminal', 'main');
    assert.equal(
      (await rows("SELECT id FROM public.attendance_logs WHERE id='66666666-6666-4666-8666-666666666661'")).length,
      1,
      'main terminal sees linked fortress-hill punch for clock-out continuity',
    );
    await db.exec(`INSERT INTO public.attendance_logs(id,user_id,username,branch_id,type,timestamp,original_timestamp,lunch_minutes) VALUES
      ('66666666-6666-4666-8666-666666666662','fh-tutor','fh-tutor','main','IN','2026-12-08T02:00Z','2026-12-08T02:00Z',0)`);
    await actor('main-tutor', 'tutor', 'main');
    assert.equal(
      (await rows("SELECT id FROM public.attendance_logs WHERE id='66666666-6666-4666-8666-666666666661'")).length,
      1,
      'main tutor reads own punch recorded at fortress-hill',
    );
    await actor('fh-admin', 'admin', 'fortress-hill');
    await db.exec(
      "UPDATE public.attendance_logs SET purpose='Admin',verified_by='FH Admin',verified_at='2026-12-08T03:00Z' WHERE id='66666666-6666-4666-8666-666666666662'",
    );
    // Shared Main <-> Fortress Hill staff pool works for shifts too, while unrelated branches stay denied
    await db.exec(
      "INSERT INTO public.tutor_shifts(id,tutor_id,tutor_name,branch_id,shift_date,status,updated_by) VALUES('shared-fh-shift','main-tutor','main-tutor','fortress-hill','2026-12-09','approved','fh-admin')",
    );
    await denied(
      "INSERT INTO public.tutor_shifts(id,tutor_id,tutor_name,branch_id,shift_date,status,updated_by) VALUES('foreign-shift','foreign','foreign','fortress-hill','2026-12-09','pending','fh-admin')",
    );
    // Non-main branch tutor can submit, read, and edit own expense claim filed under HQ ('main'), while unrelated branches remain blocked
    await actor('fh-tutor', 'tutor', 'fortress-hill');
    await insert('expense_claims', claim('fh-hq-claim', 'fh-tutor', 'main'));
    assert.equal((await rows("SELECT id FROM public.expense_claims WHERE id='fh-hq-claim'")).length, 1);
    await denied("UPDATE public.expense_claims SET branch_id='away' WHERE id='fh-hq-claim'");
    await actor('main-admin', 'admin', 'main');
    assert.equal((await rows("SELECT id FROM public.expense_claims WHERE id='fh-hq-claim'")).length, 1);
    await actor('a', 'admin', 'home');
    assert.equal((await rows("SELECT id FROM public.expense_claims WHERE id='fh-hq-claim'")).length, 0);
  });
  await check('self pending shifts cannot forge approval, pay metadata, branch or another tutor', async () => {
    await actor('t1', 'tutor');
    await insert('tutor_shifts', shift('new-shift'));
    await db.exec("UPDATE public.tutor_shifts SET tutor_note='new note' WHERE id='new-shift'");
    await denied(
      "UPDATE public.tutor_shifts SET status='approved',approved_start_time='09:00',approved_end_time='18:00' WHERE id='new-shift'",
    );
    await denied("UPDATE public.tutor_shifts SET status=NULL WHERE id='new-shift'");
    await denied("UPDATE public.tutor_shifts SET admin_note='[APPROVED_WORK_TYPE:misc]' WHERE id='new-shift'");
    await denied("UPDATE public.tutor_shifts SET branch_id='away' WHERE id='new-shift'");
    await denied("UPDATE public.tutor_shifts SET tutor_id='t2' WHERE id='new-shift'");
    assert.equal((await rows("DELETE FROM public.tutor_shifts WHERE id='new-shift' RETURNING id")).length, 1);
  });
  await check('Admin home review works while cross-branch and identity changes fail', async () => {
    await actor('a', 'admin');
    await db.exec(
      "UPDATE public.tutor_shifts SET status='approved',approved_start_time='09:00',approved_end_time='18:00',admin_note='reviewed',updated_by='a' WHERE id='own-shift'",
    );
    assert.equal(
      (await rows("UPDATE public.tutor_shifts SET status='approved' WHERE id='away-shift' RETURNING id")).length,
      0,
    );
    await denied("UPDATE public.tutor_shifts SET tutor_id='foreign' WHERE id='own-shift'");
    await db.exec(
      "UPDATE public.attendance_logs SET verified_by='a',verified_at=now() WHERE id='11111111-1111-4111-8111-111111111111'",
    );
    await denied(
      "UPDATE public.attendance_logs SET verified_by='m' WHERE id='11111111-1111-4111-8111-111111111111'",
    );
  });
  await check(
    'expense owner can submit/edit but cannot approve or forge receipt-collection metadata',
    async () => {
      await actor('t1', 'tutor');
      await insert('expense_claims', claim('new-claim'));
      await db.exec("UPDATE public.expense_claims SET amount=15 WHERE id='new-claim'");
      await denied("UPDATE public.expense_claims SET status='approved' WHERE id='new-claim'");
      await denied("UPDATE public.expense_claims SET reviewed_by='m' WHERE id='new-claim'");
      await denied("UPDATE public.expense_claims SET notes=$1 WHERE id='new-claim'", [
        'note\n[ICC_CLAIM_META_V1]{"physical_receipt_received":true,"physical_receipt_received_by":"a"}',
      ]);
      await denied("UPDATE public.expense_claims SET branch_id='away' WHERE id='new-claim'");
      await db.exec("UPDATE public.expense_claims SET title='Receipt type correction' WHERE id='rejected'");
      await denied("UPDATE public.expense_claims SET reject_reason='' WHERE id='rejected'");
      await db.exec("UPDATE public.expense_claims SET status='pending',reject_reason='' WHERE id='rejected'");
    },
  );
  await check('Admin receipt collection is separate from Master-only monetary approval', async () => {
    await actor('a', 'admin');
    await db.query("UPDATE public.expense_claims SET notes=$1 WHERE id='approved'", [
      'note\n[ICC_CLAIM_META_V1]{"claim_number":"fixture","physical_receipt_received":true,"physical_receipt_received_by":"a","physical_receipt_received_at":"2026-12-02T04:00Z"}',
    ]);
    await denied("UPDATE public.expense_claims SET amount=999 WHERE id='approved'");
    await denied("UPDATE public.expense_claims SET notes=$1 WHERE id='approved'", [
      'Altered claim text\n[ICC_CLAIM_META_V1]{"claim_number":"fixture","physical_receipt_received":true,"physical_receipt_received_by":"a","physical_receipt_received_at":"2026-12-02T04:00Z"}',
    ]);
    await db.query("UPDATE public.expense_claims SET notes=$1 WHERE id='approved'", [
      '[實體單] note\n[ICC_CLAIM_META_V1]{"claim_number":"fixture","is_physical":true,"physical_receipt_received":true,"physical_receipt_received_by":"a","physical_receipt_received_at":"2026-12-02T04:00Z"}',
    ]);
    await denied("UPDATE public.expense_claims SET notes=$1 WHERE id='approved'", [
      'note\n[ICC_CLAIM_META_V1]{"claim_number":"fixture","physical_receipt_received":"maybe"}',
    ]);
    await denied("UPDATE public.expense_claims SET status='approved',reviewed_by='a' WHERE id='new-claim'");
    assert.equal((await rows("DELETE FROM public.expense_claims WHERE id='approved' RETURNING id")).length, 0);
  });
  await check(
    'personal lesson update preserves pay and exact assignments, including redacted assistant slots',
    async () => {
      await actor('t1', 'tutor');
      await denied("UPDATE public.school_course_sessions SET main_tutor_rate=999 WHERE id='own'");
      await denied("UPDATE public.school_course_sessions SET main_tutor_id='t2' WHERE id='own'");
      await denied("UPDATE public.school_course_sessions SET main_tutor_status=NULL WHERE id='own'");
      await denied("UPDATE public.school_course_sessions SET assistant_tutors=$1 WHERE id='own'", [
        JSON.stringify([
          { id: 'slot-1', tutor_id: 't2', status: 'assigned' },
          { id: 'slot-2', tutor_id: 't1', status: null, rate: 41 },
        ]),
      ]);
      await db.query("UPDATE public.school_course_sessions SET assistant_tutors=$1 WHERE id='own'", [
        JSON.stringify([
          { id: 'slot-1', tutor_id: 't2', status: 'assigned' },
          { id: 'slot-2', tutor_id: 't1', status: 'leave_requested', rate: 41 },
        ]),
      ]);
      const stored = (await rows("SELECT assistant_tutors FROM public.school_course_sessions WHERE id='own'"))[0]
        .assistant_tutors;
      assert.equal(stored[0].rate, 51);
      assert.equal(stored[1].rate, 41);
      assert.equal(stored[1].status, 'leave_requested');
      await denied("UPDATE public.school_course_sessions SET assistant_tutors=$1 WHERE id='own'", [
        JSON.stringify([
          { id: 'slot-1', tutor_id: 't2', status: 'leave_requested', rate: 51 },
          { id: 'slot-2', tutor_id: 't1', status: 'leave_requested', rate: 41 },
        ]),
      ]);
      await db.exec(
        "UPDATE public.school_course_sessions SET assistant_tutor_status='leave_requested' WHERE id='legacy'",
      );
      assert.equal(
        (await rows("SELECT assistant_tutors FROM public.school_course_sessions WHERE id='legacy'"))[0]
          .assistant_tutors.length,
        0,
      );
    },
  );
  await check(
    'public pool vacancies are readable and safely claimable once without rewriting pay or progress',
    async () => {
      await actor('m', 'master');
      await insert('school_course_sessions', {
        ...session('own-main', 't1'),
        main_tutor_status: 'assigned',
        assistant_tutors: [],
        assistant_tutor_id: null,
      });
      await insert('school_course_sessions', {
        ...session('pool-open', null),
        main_tutor_id: null,
        main_tutor_status: 'vacant',
        main_tutor_rate: 160,
        assistant_tutor_id: null,
        assistant_tutor_status: 'vacant',
        assistant_tutors: [{ id: 'open-asst', tutor_id: null, status: 'vacant', rate: 90 }],
        is_public_pool: true,
      });
      await insert('school_course_sessions', {
        ...session('tutor-code-alias', 'T001'),
        main_tutor_status: 'assigned',
        assistant_tutors: [],
        assistant_tutor_id: null,
      });
      await actor('t1', 'tutor');
      await db.exec(
        "UPDATE public.school_course_sessions SET main_tutor_status='leave_requested' WHERE id='own-main'",
      );
      assert.equal(
        (await rows("SELECT main_tutor_status FROM public.school_course_sessions WHERE id='own-main'"))[0].main_tutor_status,
        'leave_requested',
      );
      assert.equal((await rows("SELECT id FROM public.school_course_sessions WHERE id='pool-open'")).length, 1);
      // Cannot write progress before claiming
      await denied("UPDATE public.school_course_sessions SET progress_note='forged' WHERE id='pool-open'");
      // Cannot inflate rate while claiming
      await denied(
        "UPDATE public.school_course_sessions SET main_tutor_id='t1',main_tutor_status='assigned',main_tutor_rate=999 WHERE id='pool-open'",
      );
      // Valid main claim keeps is_public_pool true because assistant slot is still vacant
      await db.exec(
        "UPDATE public.school_course_sessions SET main_tutor_id='t1',main_tutor_status='assigned',is_public_pool=false WHERE id='pool-open'",
      );
      const afterMain = (
        await rows("SELECT main_tutor_id,main_tutor_status,is_public_pool FROM public.school_course_sessions WHERE id='pool-open'")
      )[0];
      assert.equal(afterMain.main_tutor_id, 't1');
      assert.equal(afterMain.main_tutor_status, 'assigned');
      assert.equal(afterMain.is_public_pool, true, 'server recomputes is_public_pool while assistant remains vacant');
      // Unique tutor_id alias leave works (while full_name 'Tutor One' alias remains blocked above)
      await db.exec(
        "UPDATE public.school_course_sessions SET main_tutor_status='leave_requested' WHERE id='tutor-code-alias'",
      );
      // Second tutor cannot hijack already-claimed main slot, but can claim vacant assistant slot
      await actor('t2', 'tutor');
      await denied(
        "UPDATE public.school_course_sessions SET main_tutor_id='t2',main_tutor_status='assigned' WHERE id='pool-open'",
      );
      await db.query(
        "UPDATE public.school_course_sessions SET assistant_tutors=$1,assistant_tutor_id='t2',assistant_tutor_status='assigned',is_public_pool=false WHERE id='pool-open'",
        [JSON.stringify([{ id: 'open-asst', tutor_id: 't2', status: 'assigned', rate: 90 }])],
      );
      const afterAsst = (
        await rows("SELECT assistant_tutor_id,is_public_pool FROM public.school_course_sessions WHERE id='pool-open'")
      )[0];
      assert.equal(afterAsst.assistant_tutor_id, 't2');
      assert.equal(afterAsst.is_public_pool, false);
    },
  );
  await check(
    'progress edits preserve the first check-in actor and cannot change lesson pay or others leave status',
    async () => {
      await actor('t1', 'tutor');
      await db.exec(
        "UPDATE public.school_course_sessions SET is_checked_in=true,check_in_time='2026/12/02 12:00:00',check_in_tutor_id='t1',check_in_tutor_name='Tutor One',progress_note='Initial progress' WHERE id='own'",
      );
      await actor('t2', 'tutor');
      await db.exec(
        "UPDATE public.school_course_sessions SET progress_note='Shared assigned lesson update' WHERE id='own'",
      );
      await denied(
        "UPDATE public.school_course_sessions SET check_in_tutor_id='t2',check_in_tutor_name='t2' WHERE id='own'",
      );
      await denied("UPDATE public.school_course_sessions SET main_tutor_status='leave_requested' WHERE id='own'");
      assert.equal((await rows('UPDATE public.school_courses SET main_tutor_rate=1 RETURNING id')).length, 0);
    },
  );
  await check('private definer helpers reject a caller-forged actor; service role remains unchanged', async () => {
    await actor('t1', 'tutor');
    const forged = { id: 'm', role: 'master', branchId: 'home', username: 'm' };
    assert.equal(
      (
        await db.query("SELECT portal_guard.staff_subject($1::jsonb,'foreign','away',NULL) AS allowed", [
          JSON.stringify(forged),
        ])
      ).rows[0].allowed,
      false,
    );
    assert.equal(
      (await db.query("SELECT portal_guard.staff_actor_name($1::jsonb,'m') AS allowed", [JSON.stringify(forged)]))
        .rows[0].allowed,
      false,
    );
    await db.exec('RESET ROLE; SET ROLE service_role');
    await db.exec("UPDATE public.school_course_sessions SET main_tutor_rate=777 WHERE id='own'");
    assert.equal(
      (await rows("SELECT main_tutor_rate FROM public.school_course_sessions WHERE id='own'"))[0].main_tutor_rate,
      '777',
    );
  });
  console.log(`${passed} isolated staff permission groups passed`);
} finally {
  await db.close();
}
