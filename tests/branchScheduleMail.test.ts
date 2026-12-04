import { createScheduleMailHandler } from '../lib/scheduleMailHandler';
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildBranchSchedules } from '../lib/branchScheduleMail';
import { AgentApiError } from '../lib/agentTypes';
import { encodeAdminNoteWithWorkType } from '../lib/tutorShiftNotes';

type Row = Record<string, any>;
type Call = {
  table: string;
  columns: string;
  filters: any[][];
  orders: string[];
  range: [number, number];
  signal?: AbortSignal;
};
const branchAdmin = { id: 'admin-home', role: 'admin', branchId: 'home' };
const scheduleBody = { startDate: '2026-12-01', endDate: '2026-12-07', tutorIds: ['tutor-1', 'trainee-2'] };
/** Fully isolated query builder; actual scope filters and lower server page caps are applied. */
function branchScheduleFixture(options: { cap?: number; hook?: (call: Call, rows: Row[]) => any } = {}) {
  const tables: Record<string, Row[]> = {
    branches: [
      { id: 'home', name: '本分校', type: 'branch' },
      { id: 'other', name: '另一分校', type: 'branch' },
    ],
    users: [
      {
        id: 'tutor-1',
        username: 'first-login',
        full_name: '導師一',
        role: 'tutor',
        branchId: 'home',
        email: 'first@example.test',
      },
      {
        id: 'trainee-2',
        username: 'trainee-login',
        full_name: null,
        role: 'trainee',
        branchId: 'home',
        email: 'trainee+schedule@example.test',
      },
      {
        id: 'other-tutor',
        username: 'other',
        full_name: '其他導師',
        role: 'tutor',
        branchId: 'other',
        email: 'other@example.test',
      },
      {
        id: 'former-tutor',
        username: 'former',
        full_name: '離職導師',
        role: 'resigned',
        branchId: 'home',
        email: 'former@example.test',
      },
    ],
    tutor_shifts: [
      {
        id: 'shift-1',
        tutor_id: 'tutor-1',
        branch_id: 'home',
        shift_date: '2026-12-01',
        status: 'approved',
        available_start_time: '08:00',
        available_end_time: '18:00',
        approved_start_time: '09:00:00',
        approved_end_time: '12:00',
        admin_note: encodeAdminNoteWithWorkType('已核准備註', 'misc'),
        tutor_note: '工作意向：教學\n\n導師備註',
      },
      {
        id: 'shift-2',
        tutor_id: 'trainee-2',
        branch_id: 'home',
        shift_date: '2026-12-07',
        status: 'approved',
        available_start_time: '14:00',
        available_end_time: '17:00',
        approved_start_time: null,
        approved_end_time: null,
        admin_note: null,
        tutor_note: '工作意向：教學及雜務\n\n見習備註',
      },
      {
        id: 'other-branch-shift',
        tutor_id: 'tutor-1',
        branch_id: 'other',
        shift_date: '2026-12-03',
        status: 'approved',
        available_start_time: '09:00',
        available_end_time: '12:00',
        approved_start_time: null,
        approved_end_time: null,
        admin_note: null,
        tutor_note: null,
      },
      {
        id: 'pending-shift',
        tutor_id: 'tutor-1',
        branch_id: 'home',
        shift_date: '2026-12-02',
        status: 'pending',
        available_start_time: '09:00',
        available_end_time: '12:00',
        approved_start_time: null,
        approved_end_time: null,
        admin_note: null,
        tutor_note: null,
      },
    ],
  };
  const calls: Call[] = [];
  const db = {
    from(table: string) {
      const call: Call = { table, columns: '', filters: [], orders: [], range: [0, Infinity] };
      const query: any = {
        select(columns: string) {
          call.columns = columns;
          return query;
        },
        eq(field: string, value: unknown) {
          call.filters.push(['eq', field, value]);
          return query;
        },
        in(field: string, values: unknown[]) {
          call.filters.push(['in', field, values]);
          return query;
        },
        gte(field: string, value: string) {
          call.filters.push(['gte', field, value]);
          return query;
        },
        lte(field: string, value: string) {
          call.filters.push(['lte', field, value]);
          return query;
        },
        order(field: string) {
          call.orders.push(field);
          return query;
        },
        range(start: number, end: number) {
          call.range = [start, end];
          return query;
        },
        abortSignal(signal: AbortSignal) {
          call.signal = signal;
          return query;
        },
        then(resolve: any, reject: any) {
          calls.push(call);
          return Promise.resolve()
            .then(() => {
              const selected = tables[table].filter((row) =>
                call.filters.every(([op, field, value]) =>
                  op === 'eq'
                    ? row[field] === value
                    : op === 'in'
                      ? value.includes(row[field])
                      : op === 'gte'
                        ? row[field] >= value
                        : row[field] <= value,
                ),
              );
              selected.sort((a, b) => {
                for (const field of call.orders) {
                  const compared = String(a[field]).localeCompare(String(b[field]));
                  if (compared) return compared;
                }
                return 0;
              });
              const rows = selected
                .slice(call.range[0], Math.min(call.range[1] + 1, call.range[0] + (options.cap ?? Infinity)))
                .map((row) =>
                  Object.fromEntries(
                    call.columns
                      .split(',')
                      .filter((field) => Object.hasOwn(row, field))
                      .map((field) => [field, structuredClone(row[field])]),
                  ),
                );
              return options.hook ? options.hook(call, rows) : { data: rows, error: null };
            })
            .then(resolve, reject);
        },
      };
      return query;
    },
  };
  return { db, tables, calls };
}
const hasCode = (code: string) => (error: unknown) => error instanceof AgentApiError && error.code === code;

test('Admin schedule uses exact registered Tutor/Trainee identities, addresses and approved home shifts only', async () => {
  const f = branchScheduleFixture({ cap: 1 });
  const result = await buildBranchSchedules(f.db, branchAdmin, scheduleBody);
  assert.deepEqual(result, {
    startDate: scheduleBody.startDate,
    endDate: scheduleBody.endDate,
    schedules: [
      {
        tutorId: 'tutor-1',
        tutorName: '導師一',
        email: 'first@example.test',
        shifts: [
          {
            date: '2026-12-01',
            startTime: '09:00',
            endTime: '12:00',
            branchName: '本分校',
            workType: 'misc',
            workTypeText: '雜務',
            adminNote: '已核准備註',
            tutorNote: '導師備註',
          },
        ],
      },
      {
        tutorId: 'trainee-2',
        tutorName: 'trainee-login',
        email: 'trainee+schedule@example.test',
        shifts: [
          {
            date: '2026-12-07',
            startTime: '14:00',
            endTime: '17:00',
            branchName: '本分校',
            workType: 'both',
            workTypeText: '上課及雜務',
            adminNote: '',
            tutorNote: '見習備註',
          },
        ],
      },
    ],
  });
  const shiftQueries = f.calls.filter((call) => call.table === 'tutor_shifts');
  assert.equal(f.calls.filter((call) => call.table === 'branches').length, 1);
  assert.deepEqual(
    f.calls.filter((call) => call.table === 'users').map((call) => call.range[0]),
    [0, 1],
  );
  assert.deepEqual(
    shiftQueries.map((call) => call.range[0]),
    [0, 1, 2],
  );
  for (const call of shiftQueries) {
    assert.ok(
      call.filters.some((filter) => JSON.stringify(filter) === JSON.stringify(['eq', 'branch_id', 'home'])),
    );
    assert.ok(
      call.filters.some((filter) => JSON.stringify(filter) === JSON.stringify(['eq', 'status', 'approved'])),
    );
    assert.ok(
      call.filters.some(
        (filter) => JSON.stringify(filter) === JSON.stringify(['in', 'tutor_id', scheduleBody.tutorIds]),
      ),
    );
    assert.deepEqual(call.orders, ['shift_date', 'id']);
  }
  assert.ok(f.calls.every((call) => call.signal instanceof AbortSignal));
  assert.equal(new Set(f.calls.map((call) => call.signal)).size, 1);
  assert.doesNotMatch(
    f.calls.map((call) => call.columns).join(','),
    /password|approved_work_type|requested_work_types|reviewed_by|reviewed_at/,
  );
});

test('roles, forged schedules/addresses/branch, aliases, duplicate IDs and invalid batch sizes fail before any read', async () => {
  const f = branchScheduleFixture();
  for (const role of ['master', 'tutor', 'trainee', 'terminal', 'resigned'])
    await assert.rejects(
      buildBranchSchedules(f.db, { ...branchAdmin, role }, scheduleBody),
      hasCode('SCHEDULE_FORBIDDEN'),
    );
  for (const body of [
    null,
    [],
    {},
    { ...scheduleBody, email: 'evil@example.test' },
    { ...scheduleBody, schedules: [] },
    { ...scheduleBody, branchId: 'other' },
    { ...scheduleBody, customResendApiKey: 'private' },
    { ...scheduleBody, fromEmail: 'evil@example.test' },
    { ...scheduleBody, tutorIds: [] },
    { ...scheduleBody, tutorIds: ['tutor-1', 'tutor-1'] },
    { ...scheduleBody, tutorIds: ['*'] },
    { ...scheduleBody, tutorIds: [' tutor-1'] },
    { ...scheduleBody, tutorIds: Array.from({ length: 101 }, (_, index) => `t-${index}`) },
  ])
    await assert.rejects(buildBranchSchedules(f.db, branchAdmin, body), hasCode('INVALID_SCHEDULE_REQUEST'));
  assert.equal(f.calls.length, 0);
});

test('calendar ranges reject rollover dates and more than 93 inclusive days, preserving exact date-only boundaries', async () => {
  const f = branchScheduleFixture();
  for (const [startDate, endDate] of [
    ['2026-02-30', '2026-03-01'],
    ['2026-12-02', '2026-12-01'],
    ['2026-12-01T00:00:00Z', '2026-12-07'],
    ['2026-01-01', '2026-04-04'],
  ])
    await assert.rejects(
      buildBranchSchedules(f.db, branchAdmin, { ...scheduleBody, startDate, endDate }),
      hasCode('INVALID_SCHEDULE_RANGE'),
    );
  assert.equal(f.calls.length, 0);
  const result = await buildBranchSchedules(f.db, branchAdmin, {
    ...scheduleBody,
    startDate: '2026-09-06',
    endDate: '2026-12-07',
  });
  assert.equal(result.schedules.length, 2);
  assert.ok(
    f.calls
      .filter((call) => call.table === 'tutor_shifts')
      .every(
        (call) =>
          call.filters.some(
            (filter) => JSON.stringify(filter) === JSON.stringify(['gte', 'shift_date', '2026-09-06']),
          ) &&
          call.filters.some(
            (filter) => JSON.stringify(filter) === JSON.stringify(['lte', 'shift_date', '2026-12-07']),
          ),
      ),
  );
});

test('foreign, inactive, non-tutor or unregistered recipients reject the complete batch without fallback aliases', async () => {
  for (const tutorId of ['other-tutor', 'former-tutor', 'missing', 'first-login', '導師一']) {
    const f = branchScheduleFixture();
    await assert.rejects(
      buildBranchSchedules(f.db, branchAdmin, { ...scheduleBody, tutorIds: ['tutor-1', tutorId] }),
      hasCode('SCHEDULE_RECIPIENT_FORBIDDEN'),
    );
    assert.equal(
      f.calls.some((call) => call.table === 'tutor_shifts'),
      false,
    );
  }
  const f = branchScheduleFixture();
  f.tables.users[0].role = 'admin';
  await assert.rejects(
    buildBranchSchedules(f.db, branchAdmin, scheduleBody),
    hasCode('SCHEDULE_RECIPIENT_FORBIDDEN'),
  );
});

test('registered email is the sole recipient source; malformed addresses or a missing final recipient block all schedules', async () => {
  for (const email of [
    null,
    '',
    'not-address',
    'Name <valid@example.test>',
    'a@example.test,b@example.test',
    'a@example.test\r\nBcc:evil@example.test',
    '.first@example.test',
    'first..last@example.test',
    'x@-bad.test',
    'x@example',
    'x@example..test',
  ]) {
    const f = branchScheduleFixture();
    f.tables.users[1].email = email;
    f.tables.users[1].username = 'valid-fallback@example.test';
    await assert.rejects(buildBranchSchedules(f.db, branchAdmin, scheduleBody), hasCode('SCHEDULE_EMAIL_INVALID'));
    assert.equal(
      f.calls.some((call) => call.table === 'tutor_shifts'),
      false,
    );
  }
});

test('duplicate registered email addresses are rejected after trim and case normalization', async () => {
  const f = branchScheduleFixture();
  f.tables.users[1].email = ' First@EXAMPLE.test ';
  await assert.rejects(buildBranchSchedules(f.db, branchAdmin, scheduleBody), hasCode('SCHEDULE_EMAIL_DUPLICATE'));
  assert.equal(
    f.calls.some((call) => call.table === 'tutor_shifts'),
    false,
  );
});

test('requested recipient without an approved in-range home shift is rejected, never silently omitted', async () => {
  const f = branchScheduleFixture();
  f.tables.tutor_shifts[1].status = 'pending';
  await assert.rejects(
    buildBranchSchedules(f.db, branchAdmin, scheduleBody),
    hasCode('SCHEDULE_NO_APPROVED_SHIFTS'),
  );
  f.tables.tutor_shifts[1].status = 'approved';
  f.tables.tutor_shifts[1].shift_date = '2026-12-08';
  await assert.rejects(
    buildBranchSchedules(f.db, branchAdmin, scheduleBody),
    hasCode('SCHEDULE_NO_APPROVED_SHIFTS'),
  );
});

test('approved/fallback times and decoded notes follow existing Portal policy without invented schema fields', async () => {
  const f = branchScheduleFixture();
  f.tables.tutor_shifts[0].approved_start_time = '';
  f.tables.tutor_shifts[0].admin_note = '[APPROVED_WORK_TYPE:teaching] legacy note';
  f.tables.tutor_shifts[1].tutor_note = 'plain note';
  let result = await buildBranchSchedules(f.db, branchAdmin, scheduleBody);
  assert.equal(result.schedules[0].shifts[0].startTime, '08:00');
  assert.equal(result.schedules[0].shifts[0].adminNote, 'legacy note');
  assert.equal(result.schedules[0].shifts[0].workType, 'teaching');
  assert.equal(result.schedules[1].shifts[0].workType, 'teaching');
  f.tables.tutor_shifts[1].tutor_note = '工作意向：雜務\r\n\r\n保留備註';
  result = await buildBranchSchedules(f.db, branchAdmin, scheduleBody);
  assert.equal(result.schedules[1].shifts[0].workType, 'misc');
  assert.equal(result.schedules[1].shifts[0].tutorNote, '保留備註');
});

test('invalid or reversed approved times block the complete batch, rather than silently using availability', async () => {
  for (const [start, end] of [
    ['25:00', '17:00'],
    ['14:00', '14:00'],
    ['17:00', '14:00'],
    ['14:00:30', '17:00'],
    ['bad', '17:00'],
  ]) {
    const f = branchScheduleFixture();
    f.tables.tutor_shifts[1].approved_start_time = start;
    f.tables.tutor_shifts[1].approved_end_time = end;
    await assert.rejects(buildBranchSchedules(f.db, branchAdmin, scheduleBody), hasCode('SCHEDULE_INVALID_SHIFT'));
  }
});

test('a late failed page or duplicate row cannot produce a partial schedule or leak database errors', async () => {
  for (const mode of ['error', 'throw', 'duplicate', 'missing-column'] as const) {
    const f = branchScheduleFixture({
      cap: 1,
      hook(call, rows) {
        if (call.table === 'tutor_shifts' && call.range[0] === 1) {
          if (mode === 'error') return { data: null, error: { message: 'private database credential' } };
          if (mode === 'throw') throw new Error('private database credential');
          if (mode === 'duplicate') return { data: [structuredClone(f.tables.tutor_shifts[0])], error: null };
          delete rows[0].approved_start_time;
        }
        return { data: rows, error: null };
      },
    });
    await assert.rejects(buildBranchSchedules(f.db, branchAdmin, scheduleBody), (error) => {
      assert.ok(error instanceof AgentApiError);
      assert.equal(error.code, 'SCHEDULE_DATA_UNAVAILABLE');
      assert.doesNotMatch(error.message, /private|credential/);
      return true;
    });
  }
});

test('returned rows are rechecked for exact branch, identity, date and approval even if a query ignores its filters', async () => {
  for (const patch of [
    { branch_id: 'other' },
    { tutor_id: 'other-tutor' },
    { status: 'pending' },
    { shift_date: '2027-01-01' },
  ]) {
    const f = branchScheduleFixture({
      hook(call, rows) {
        if (call.table === 'tutor_shifts' && rows.length) Object.assign(rows[0], patch);
        return { data: rows, error: null };
      },
    });
    await assert.rejects(
      buildBranchSchedules(f.db, branchAdmin, scheduleBody),
      hasCode('SCHEDULE_DATA_UNAVAILABLE'),
    );
  }
});

test('100 selected registered recipients are accepted without truncation under low row caps', async () => {
  const f = branchScheduleFixture({ cap: 7 });
  f.tables.users = Array.from({ length: 100 }, (_, index) => ({
    ...f.tables.users[0],
    id: `t-${index}`,
    email: `t${index}@example.test`,
  }));
  f.tables.tutor_shifts = f.tables.users.map((user, index) => ({
    ...f.tables.tutor_shifts[0],
    id: `s-${index}`,
    tutor_id: user.id,
  }));
  const result = await buildBranchSchedules(f.db, branchAdmin, {
    ...scheduleBody,
    tutorIds: f.tables.users.map((user) => user.id),
  });
  assert.equal(result.schedules.length, 100);
  assert.ok(result.schedules.every((schedule) => schedule.shifts.length === 1));
  assert.equal(f.calls.filter((call) => call.table === 'users').at(-1)!.range[0], 98);
  assert.equal(f.calls.filter((call) => call.table === 'tutor_shifts').at(-1)!.range[0], 100);
});

test('Admin batch uses separate recipients, reports confirmed provider receipts, and never resends on uncertainty', async () => {
  const { db, tables } = branchScheduleFixture();
  tables.users[0].full_name = '<示範>';
  let replies = [{ id: 'one' }, { id: 'two' }];
  const batches: any[][] = [];
  const handler = createScheduleMailHandler(db, () => 'fixture', () => ({
    batch: { send: async (messages: any[]) => {
      batches.push(messages);
      return { data: { data: replies } };
    } },
  }) as any);
  async function send(body: object) {
    const result = { status: 200, body: {} as any };
    const res = { locals: { scheduleUser: branchAdmin },
      status(value: number) { result.status = value; return this; },
      json(value: object) { result.body = value; } };
    await handler({ body } as any, res as any, () => {});
    return result;
  }
  assert.equal((await send({ ...scheduleBody, fromEmail: 'other@example.test' })).status, 400);
  assert.equal(batches.length, 0);
  assert.equal((await send(scheduleBody)).body.sentCount, 2);
  assert.deepEqual(batches[0].map(mail => mail.to), [['first@example.test'], ['trainee+schedule@example.test']]);
  assert.match(batches[0][0].html, /&lt;示範&gt;/);
  assert.match(batches[0][0].html, /09:00 - 12:00/);
  assert.doesNotMatch(batches[0][0].html, /14:00|trainee-login/);
  assert.doesNotMatch(batches[0][1].html, /09:00|示範/);
  replies = [{ id: 'one' }];
  assert.equal((await send(scheduleBody)).status, 502);
  assert.equal(batches.length, 2);
});
