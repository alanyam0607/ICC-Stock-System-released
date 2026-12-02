import test from 'node:test';
import assert from 'node:assert/strict';
import { createPortalPublicCourse, projectPublicCourse } from '../lib/portalPublicCourse';

function fixture(
  options: { cap?: number; failure?: string; empty?: boolean; repeat?: boolean; now?: () => number } = {},
) {
  const tables: Record<string, any[]> = {
    school_courses: options.empty
      ? []
      : [
          {
            id: 'course-1',
            course_name: '公開課程',
            main_salary: 999,
            school_contact_phone: 'private-phone',
          },
        ],
    school_course_sessions: [
      {
        id: 's1',
        course_id: 'course-1',
        course_name: '公開課程',
        session_date: '2026-12-02',
        start_time: '10:00',
        end_time: '11:00',
        main_tutor_id: 'private-u1',
        assistant_tutors: [
          { tutor_id: 'private-u2', status: 'leave_requested', salary: 500, reason: 'private-leave' },
        ],
        is_checked_in: true,
        check_in_tutor_id: 'private-checker',
        check_in_time: 'private-clock',
        main_salary: 200,
        progress_note: '已完成教學內容',
        progress_photos: ['https://example.test/class-photo.jpg'],
      },
      {
        id: 's2',
        course_id: 'course-1',
        main_tutor_id: 'private-u3',
        assistant_tutor_id: 'private-u1',
        session_date: '2026-12-03',
      },
      { id: 'unrelated', course_id: 'other', main_tutor_id: 'private-other' },
    ],
    users: ['private-u1', 'private-u2', 'private-u3', 'private-checker', 'private-other'].map((id, i) => ({
      id,
      full_name: `導師${i + 1}`,
      username: 'private-login',
      password: 'private-password',
      email: 'private-email',
      teaching_rate: 500,
    })),
  };
  const calls: { table: string; select: string; offset: number }[] = [];
  const db = {
    from(table: string) {
      let select = '',
        offset = 0,
        limit = Infinity;
      const predicates: ((row: any) => boolean)[] = [];
      const q: any = {
        select(value: string) {
          select = value;
          return q;
        },
        eq(key: string, value: string) {
          predicates.push((row) => row[key] === value);
          return q;
        },
        in(key: string, values: string[]) {
          predicates.push((row) => values.includes(row[key]));
          return q;
        },
        order() {
          return q;
        },
        range(start: number, end: number) {
          offset = start;
          limit = end - start + 1;
          return q;
        },
        limit(value: number) {
          limit = value;
          return q;
        },
        abortSignal(signal: AbortSignal) {
          assert.ok(signal);
          return q;
        },
        then(resolve: any) {
          calls.push({ table, select, offset });
          const start = options.repeat && table === 'school_course_sessions' ? 0 : offset;
          resolve({
            data: tables[table]
              .filter((row) => predicates.every((p) => p(row)))
              .slice(start, start + Math.min(options.cap ?? 100, limit)),
            error: table === options.failure ? { code: 'FIXTURE_FAIL' } : null,
          });
        },
      };
      return q;
    },
  };
  return {
    service: createPortalPublicCourse(db, options.now ? 'fixture'.repeat(8) : '', options.now),
    calls,
    tables,
  };
}

test('public endpoint completes server-capped pages and exposes only course-local people and schedule', async () => {
  const f = fixture({ cap: 1 });
  const result = await f.service.read('course-1');
  assert.equal(result.course.course_name, '公開課程');
  assert.deepEqual(
    result.sessions.map((s) => s.id),
    ['s1', 's2'],
  );
  assert.deepEqual(result.users, [
    { id: 'person-1', full_name: '導師1' },
    { id: 'person-2', full_name: '導師2' },
    { id: 'person-3', full_name: '導師3' },
  ]);
  assert.equal(result.sessions[0].assistant_tutors[0].status, 'assigned');
  assert.equal(result.sessions[1].assistant_tutor_id, result.sessions[0].main_tutor_id);
  assert.equal(result.progressVisible, true);
  assert.equal(result.sessions[0].progress_note, '已完成教學內容');
  assert.deepEqual(result.sessions[0].progress_photos, ['https://example.test/class-photo.jpg']);
  assert.doesNotMatch(
    JSON.stringify(result),
    /private-|leave_requested|salary|password|username|check_in_time/,
  );
  assert.deepEqual(
    f.calls.filter((c) => c.table === 'school_course_sessions').map((c) => c.offset),
    [0, 1, 2],
  );
  assert.deepEqual(
    f.calls.filter((c) => c.table === 'users').map((c) => c.offset),
    [0, 1, 2, 3],
  );
  assert.ok(f.calls.every((c) => !c.select.includes('*') && !c.select.includes('password')));
});

test('legacy public people endpoint uses exactly the same safe course-local projection', async () => {
  const f = fixture();
  const result = await f.service.users('course-1');
  assert.deepEqual(Object.keys(result), ['users']);
  assert.ok(result.users.every((row) => /^person-\d+$/.test(row.id)));
  assert.doesNotMatch(JSON.stringify(result), /private-|username|password|email|teaching_rate/);
  assert.ok(
    f.calls.every(
      (call) => !call.select.includes('progress_note') && !call.select.includes('progress_photos'),
    ),
  );
});

test('vacant historical IDs and absent display names cannot reveal login names or private absence status', () => {
  const result = projectPublicCourse(
    { id: 'c', course_name: 'Fixture' },
    [
      {
        id: 's',
        course_id: 'c',
        main_tutor_id: 'old-staff',
        main_tutor_status: 'vacant',
        assistant_tutor_id: 'old-helper',
        assistant_tutor_status: 'not_needed',
        assistant_tutors: [
          { tutor_id: 'private-active', status: 'leave_requested' },
          { tutor_id: 'old-slot', status: 'vacant' },
        ],
      },
    ],
    [{ id: 'private-active', username: 'private-email@example.test' }],
  );
  assert.equal(result.sessions[0].main_tutor_id, null);
  assert.equal(result.sessions[0].assistant_tutor_id, null);
  assert.deepEqual(result.users, [{ id: 'person-1', full_name: '導師' }]);
  assert.doesNotMatch(
    JSON.stringify(result),
    /old-staff|old-helper|old-slot|private-active|private-email|leave_requested/,
  );
});

test('missing course is distinct from a failed or repeated-page read and no partial result is returned', async () => {
  await assert.rejects(fixture({ empty: true }).service.read('course-1'), (e: any) => e.status === 404);
  for (const table of ['school_courses', 'school_course_sessions', 'users'])
    await assert.rejects(fixture({ failure: table }).service.read('course-1'), (e: any) => e.status === 503);
  await assert.rejects(
    fixture({ cap: 1, repeat: true }).service.read('course-1'),
    (e: any) => e.status === 503,
  );
  const f = fixture();
  await assert.rejects(f.service.read('../users'), (e: any) => e.status === 400);
  assert.equal(f.calls.length, 0);
});

test('SCRC originals load only for the selected course and assigned lesson, with current paperwork', async () => {
  let time = 3600000;
  const { service, tables, calls } = fixture({ now: () => time });
  const [main, assistant, empty, , unrelated] = tables.users;
  main.scrc_url = 'https://example.test/main.png';
  assistant.scrc_url = 'https://example.test/helper.pdf';
  unrelated.scrc_url = 'https://example.test/other.png';
  empty.scrc_url = null;
  tables.school_course_sessions[0].assistant_tutor_id = unrelated.id;
  const snapshot = await service.read('course-1');
  const [first, second, third] = snapshot.users;
  assert.equal(snapshot.users.length, 3);
  assert.equal(first.scrc_provided, true);
  assert.equal(third.scrc_provided, false);
  assert.doesNotMatch(JSON.stringify(snapshot), /main.png|helper.pdf|other.png|private-|scrc_url/);
  const legacy = await service.users('course-1');
  assert.doesNotMatch(JSON.stringify(legacy), /scrc/);
  calls.length = 0;
  const doc = (ref: unknown, lesson = 's1') => service.document('course-1', lesson, ref);
  assert.deepEqual(await doc(first.scrc_ref), { url: main.scrc_url });
  assert.deepEqual(await doc(second.scrc_ref), { url: assistant.scrc_url });
  assert.ok(calls.every((c) => !c.select.includes('progress')));
  await assert.rejects(doc(second.scrc_ref, 's2'));
  await assert.rejects(service.document('other', 's1', second.scrc_ref));
  await assert.rejects(doc(main.id));
  main.scrc_url = 'https://example.test/replaced.png';
  await assert.rejects(doc(first.scrc_ref));
  tables.school_course_sessions[0].assistant_tutors[0].tutor_id = unrelated.id;
  await assert.rejects(doc(second.scrc_ref));
  tables.school_course_sessions[0].assistant_tutors[0].tutor_id = assistant.id;
  time += 2 * 3600000;
  await assert.rejects(doc(second.scrc_ref));
});

test('invalid SCRC locations and obsolete assistant mirrors never receive document references', () => {
  for (const url of ['http://example.test/x', 'data:x', 'https://user:pass@example.test/x', 'https://']) {
    const out = projectPublicCourse(
      { id: 'c' },
      [
        {
          id: 's',
          course_id: 'c',
          main_tutor_id: 'a',
          assistant_tutors: 'bad-json',
          assistant_tutor_id: 'b',
        },
      ],
      [
        { id: 'a', scrc_url: url },
        { id: 'b', scrc_url: 'https://example.test/other.png' },
      ],
      () => {
        throw new Error('Unexpected reference');
      },
    );
    assert.deepEqual(out.users, [{ id: 'person-1', full_name: '導師' }]);
  }
});
