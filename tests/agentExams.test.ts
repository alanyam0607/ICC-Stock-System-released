import test from 'node:test';
import assert from 'node:assert/strict';
import { createAgentExams as createExams, examItemsHash } from '../lib/agentExams';
import { examPaths } from '../lib/agentExamsSpec';
import { TQUK_COURSES } from '../constants';
import { AgentApiError, type AgentPrincipal } from '../lib/agentTypes';
import { same } from '../lib/agentWrites';

type Row = Record<string, any>;
const createAgentExams = (db: FakeDB, principal: AgentPrincipal) =>
  createExams(db, principal, () => Date.parse('2026-12-02T02:00:00Z'));
class Query {
  method = 'read';
  columns = '';
  payload: Row = {};
  filters: [string, string, any][] = [];
  orders: [string, boolean][] = [];
  offset = 0;
  count = 1000;
  constructor(
    readonly db: FakeDB,
    readonly table: string,
  ) {}
  select(value: string) {
    this.columns = value;
    return this;
  }
  insert(value: Row) {
    this.method = 'insert';
    this.payload = structuredClone(value);
    return this;
  }
  update(value: Row) {
    this.method = 'update';
    this.payload = structuredClone(value);
    return this;
  }
  eq(key: string, value: any) {
    this.filters.push(['eq', key, value]);
    return this;
  }
  in(key: string, value: any) {
    this.filters.push(['in', key, value]);
    return this;
  }
  gte(key: string, value: any) {
    this.filters.push(['gte', key, value]);
    return this;
  }
  lte(key: string, value: any) {
    this.filters.push(['lte', key, value]);
    return this;
  }
  lt(key: string, value: any) {
    this.filters.push(['lt', key, value]);
    return this;
  }
  limit(value: number) {
    this.count = value;
    return this;
  }
  range(from: number, to: number) {
    this.offset = from;
    this.count = to - from + 1;
    return this;
  }
  order(key: string, options?: { ascending?: boolean }) {
    this.orders.push([key, options?.ascending !== false]);
    return this;
  }
  abortSignal(signal: AbortSignal) {
    assert.ok(signal instanceof AbortSignal);
    return this;
  }
  then(resolve: any, reject: any) {
    return this.db.execute(this).then(resolve, reject);
  }
}
class FakeDB {
  calls: Query[] = [];
  maxRows = 1000;
  failTable = '';
  loseInsert = false;
  loseUpdate = false;
  rejectUpdate = false;
  throwUpdate = false;
  race = false;
  data: Record<string, Row[]> = {
    users: [{ id: 'owner', username: 'fake-admin', full_name: 'Fake', role: 'admin', branchId: 'home' }],
    branches: [
      { id: 'home', type: 'branch' },
      { id: 'main', type: 'main' },
      { id: 'warehouse', type: 'warehouse' },
      { id: 'other', type: 'branch' },
    ],
    inventory_items: [
      { id: 'exam-1', name: 'Exam A', category: 'Exam', secret: 'do-not-return' },
      { id: 'exam-2', name: 'Exam B', category: 'Exam' },
      { id: 'not-exam', name: 'Book', category: 'Textbook' },
    ],
    applications: [],
    tquk_exam_dates: [
      {
        date_str: '2026-12-20',
        start_time: '09:00:00',
        end_time: '18:00:00',
        restricted_slots: [{ label: 'Lunch', start: '12:00', end: '13:00' }],
      },
    ],
  };
  from(table: string) {
    return new Query(this, table);
  }
  get writes() {
    return this.calls.filter((call) => call.method !== 'read');
  }
  async execute(query: Query): Promise<{ data: any; error: any }> {
    this.calls.push(query);
    assert.equal(query.columns.includes('*'), false);
    assert.equal(query.columns.includes('password'), false);
    if (this.failTable === query.table)
      return { data: null, error: { code: '57014', message: 'secret SQL literal' } };
    if (this.race && query.method === 'update')
      this.data.applications[0].items[0].courseNumber = 'concurrent edit';
    const matches = (row: Row) =>
      query.filters.every(([op, key, value]) => {
        if (op === 'eq')
          return same(row[key], key === 'items' && typeof value === 'string' ? JSON.parse(value) : value);
        if (op === 'in') return value.includes(row[key]);
        if (op === 'gte') return row[key] >= value;
        if (op === 'lte') return row[key] <= value;
        if (op === 'lt') return row[key] < value;
        return false;
      });
    let selected: Row[];
    if (query.method === 'insert') {
      assert.equal(query.table, 'applications');
      if (this.data.applications.some((row) => row.id === query.payload.id))
        return { data: null, error: { code: '23505' } };
      this.data.applications.push(structuredClone(query.payload));
      selected = [query.payload];
      if (this.loseInsert) throw new Error('lost reply private address');
    } else if (query.method === 'update') {
      assert.equal(query.table, 'applications');
      if (this.throwUpdate) throw new Error('connection failed');
      if (this.rejectUpdate) return { data: null, error: { code: '57014' } };
      selected = this.data.applications.filter(matches);
      selected.forEach((row) => Object.assign(row, structuredClone(query.payload)));
      if (this.loseUpdate) throw new Error('lost reply');
    } else {
      selected = [...(this.data[query.table] ?? [])].filter(matches);
      selected.sort((a, b) => {
        for (const [key, ascending] of query.orders) {
          const n = a[key] < b[key] ? -1 : a[key] > b[key] ? 1 : 0;
          if (n) return ascending ? n : -n;
        }
        return 0;
      });
      selected = selected.slice(query.offset, query.offset + Math.min(query.count, this.maxRows));
    }
    return {
      data: selected.map((row) =>
        Object.fromEntries(
          query.columns
            .split(',')
            .filter((key) => key in row)
            .map((key) => [key, structuredClone(row[key])]),
        ),
      ),
      error: null,
    };
  }
}
const principal = (patch: Partial<AgentPrincipal> = {}): AgentPrincipal => ({
  id: 'agent-key',
  ownerId: 'owner',
  scopes: ['exams:read', 'exams:write'],
  branchIds: ['home'],
  userIds: ['owner'],
  scopeGrants: {
    'exams:read': { branchIds: ['home'], userIds: ['*'] },
    'exams:write': { branchIds: ['home'], userIds: ['owner'] },
  },
  ...patch,
});
const exam = {
  kind: 'Exam',
  items: [{ itemId: 'exam-1', studentName: 'FAKE STUDENT', accountUser: 'test-account', examDate: '2026-12-20' }],
};
const registration = {
  kind: 'TQUK',
  items: [
    {
      studentName: '虛構學生',
      enLastName: 'FAKE',
      enFirstName: 'STUDENT',
      dob: '2016-01-02',
      parentPhone: '00000000',
      courseName: TQUK_COURSES[0],
    },
  ],
};
const key = 'fixed-request-key-123456';
const code = (expected: string) => (error: unknown) => error instanceof AgentApiError && error.code === expected;
function registered(db: FakeDB): Row {
  const row = {
    id: 'registered-1',
    type: 'TQUK',
    status: 'Completed',
    fromBranchId: 'home',
    toBranchId: 'main',
    createdAt: '2026-12-01T00:00:00Z',
    items: [
      {
        itemId: 'TQUK-REG',
        requestedQty: 1,
        confirmedQty: 0,
        ...registration.items[0],
        courseNumber: 'MOCK-COURSE',
        expectedCompletionDate: '2026-12-19',
        preservedLegacy: 'keep',
      },
    ],
  };
  db.data.applications.push(row);
  return row;
}
const signup = (row: Row, patch: Row = {}) => ({
  expectedItemsHash: examItemsHash(row.items),
  examDate: '2026-12-20',
  examTime: '14:00',
  ...patch,
});

test('exam roles, current home branch and explicit scopes are enforced independently', async () => {
  const db = new FakeDB();
  const api = createAgentExams(db, principal());
  await assert.rejects(api.catalog({ branchId: 'other' }), code('APPLICATION_FORBIDDEN'));
  db.data.users[0].role = 'tutor';
  await assert.rejects(api.submit(exam, key), code('APPLICATION_FORBIDDEN'));
  assert.equal(db.writes.length, 0);
  await assert.rejects(createAgentExams(db, principal({ scopes: [] })).catalog(), code('INSUFFICIENT_SCOPE'));
  db.data.users[0].role = 'master';
  const master = createAgentExams(
    db,
    principal({
      scopeGrants: {
        'exams:read': { branchIds: ['*'], userIds: ['*'] },
        'exams:write': { branchIds: ['*'], userIds: ['*'] },
      },
    }),
  );
  assert.equal((await master.submit({ ...exam, branchId: 'other' }, key)).confirmed, true);
  assert.equal(db.data.applications[0].fromBranchId, 'other');
  await assert.rejects(master.catalog({ branchId: 'warehouse' }), code('APPLICATION_FORBIDDEN'));
});

test('catalog and official dates expose only intended fields, scoped by role and bounded dates', async () => {
  const db = new FakeDB();
  const api = createAgentExams(db, principal());
  assert.deepEqual(
    (await api.catalog()).data.map((row) => row.id),
    ['exam-1', 'exam-2'],
  );
  assert.equal((await api.tqukCourses()).data.length, TQUK_COURSES.length);
  const result = await api.dates({ fromDate: '2026-12-20', toDate: '2026-12-20' });
  assert.deepEqual(result.data[0], {
    date: '2026-12-20',
    dateISO: '2026-12-20',
    startTime: '09:00',
    endTime: '18:00',
    restrictedSlots: [{ start: '12:00', end: '13:00' }],
    timeZone: 'Asia/Hong_Kong',
  });
  await assert.rejects(api.dates({ fromDate: '2026-02-30', toDate: '2026-03-01' }), code('INVALID_QUERY'));
});

test('new Exam uses exact catalogue, Pending/zero-confirmed quantities and same-ID confirmation after a lost response', async () => {
  const db = new FakeDB();
  db.maxRows = 1;
  db.loseInsert = true;
  const api = createAgentExams(db, principal());
  const body = {
    ...exam,
    items: [...exam.items, { ...exam.items[0], itemId: 'exam-2', studentName: 'SECOND FAKE' }],
  };
  const first = await api.submit(body, key);
  assert.equal(first.confirmed, true);
  assert.equal(first.replayed, true);
  assert.equal(db.writes.length, 1);
  assert.equal(db.data.applications[0].status, 'Pending');
  assert.equal(db.data.applications[0].toBranchId, 'main');
  assert.equal(db.data.applications[0].items[1].courseName, 'Exam B');
  assert.equal(db.data.applications[0].items[0].confirmedQty, 0);
  assert.equal(db.data.applications[0].items[0].metaDate, '20/12/2026');
  db.data.applications[0].status = 'Pending Payment';
  assert.equal((await api.submit(body, key)).id, first.id);
  assert.equal(db.writes.length, 1);
  await assert.rejects(
    api.submit({ ...exam, status: 'Confirmed' }, 'different-key-123456'),
    code('UNKNOWN_FIELD'),
  );
  await assert.rejects(
    api.submit({ ...exam, items: [{ ...exam.items[0], itemId: 'not-exam' }] }, 'different-key-123456'),
    code('UNKNOWN_EXAM'),
  );
});

test('TQUK validates choices and duplicate students without blocking the original-ID retry', async () => {
  const db = new FakeDB();
  const api = createAgentExams(db, principal());
  const first = await api.submit(registration, key);
  assert.equal(first.confirmed, true);
  assert.equal(db.data.applications[0].type, 'TQUK');
  assert.equal(db.data.applications[0].items[0].itemId, 'TQUK-REG');
  assert.equal((await api.submit(registration, key)).id, first.id);
  assert.equal(db.writes.length, 1);
  await assert.rejects(api.submit(registration, 'another-request-key-1234'), code('DUPLICATE_REGISTRATION'));
  await assert.rejects(
    api.submit(
      { ...registration, items: [...registration.items, { ...registration.items[0], enLastName: ' fake ' }] },
      'another-request-key-1234',
    ),
    code('DUPLICATE_REGISTRATION'),
  );
  await assert.rejects(
    api.submit(
      { ...registration, items: [{ ...registration.items[0], courseName: 'invented course' }] },
      'another-request-key-1234',
    ),
    code('INVALID_EXAM_REQUEST'),
  );
  assert.equal(db.writes.length, 1);
});

test('status lookup is originating-branch only, exposes accountLoginId, and strips passwords/PII/nested data', async () => {
  const db = new FakeDB();
  const row = registered(db);
  row.items[0].accountPass = 'must-not-return';
  row.items[0].accountUser = 'CA-exam-student';
  db.data.applications.push({ ...structuredClone(row), id: 'foreign', fromBranchId: 'other', toBranchId: 'home' });
  const api = createAgentExams(db, principal());
  const own = await api.applications({ requestId: row.id });
  assert.equal(own.data[0].itemsHash, examItemsHash(row.items));
  assert.equal(own.data[0].items[0].accountLoginId, 'CA-exam-student');
  assert.doesNotMatch(JSON.stringify(own), /must-not-return|accountPass|accountUser|preservedLegacy|parentPhone|dob|00000000/);
  assert.deepEqual((await api.applications({ requestId: 'foreign' })).data, []);
  assert.equal(examItemsHash([{ a: 1, b: 2 }]), examItemsHash([{ b: 2, a: 1 }]));
});

test('all-batch official signup is one CAS preserving original fields and status remains awaiting review', async () => {
  const db = new FakeDB();
  const row = registered(db);
  const body = signup(row);
  db.loseUpdate = true;
  const api = createAgentExams(db, principal());
  const result = await api.signup(row.id, body);
  assert.equal(result.confirmed, true);
  assert.equal(result.replayed, true);
  assert.equal(row.status, 'Partially Confirmed');
  assert.equal(row.items[0].examDate, body.examDate);
  assert.equal(row.items[0].preservedLegacy, 'keep');
  assert.equal(db.writes.length, 1);
  assert.equal(
    db.writes[0].filters.some(([op, field]) => op === 'eq' && field === 'items'),
    true,
  );
  assert.equal((await api.signup(row.id, body)).replayed, true);
  assert.equal(db.writes.length, 1);
  assert.equal(db.data.applications.length, 1, 'no cross-row split');
});

test('official signup rejects bad state/version, nonexistent dates, inclusive blocked times and late completion', async () => {
  for (const [patch, expected] of [
    [{ examTime: '12:00' }, 'EXAM_TIME_UNAVAILABLE'],
    [{ examTime: '13:00' }, 'EXAM_TIME_UNAVAILABLE'],
    [{ examTime: '08:59' }, 'EXAM_TIME_UNAVAILABLE'],
    [{ examDate: '2026-12-21' }, 'EXAM_DATE_UNAVAILABLE'],
    [{ expectedItemsHash: '0'.repeat(64) }, 'EXAM_APPLICATION_CHANGED'],
  ] as const) {
    const db = new FakeDB();
    const row = registered(db);
    await assert.rejects(createAgentExams(db, principal()).signup(row.id, signup(row, patch)), code(expected));
    assert.equal(db.writes.length, 0);
  }
  const db = new FakeDB();
  const row = registered(db);
  row.items[0].expectedCompletionDate = '21/12/2026';
  await assert.rejects(
    createAgentExams(db, principal()).signup(row.id, signup(row)),
    code('COURSE_NOT_COMPLETED'),
  );
  row.status = 'Pending';
  await assert.rejects(
    createAgentExams(db, principal()).signup(row.id, signup(row)),
    code('EXAM_APPLICATION_CHANGED'),
  );
  assert.equal(db.writes.length, 0);
});

test('CAS conflict or rejected write cannot claim success, drop a student or retry mutation', async () => {
  const conflict = new FakeDB();
  const row = registered(conflict);
  const body = signup(row);
  conflict.race = true;
  await assert.rejects(
    createAgentExams(conflict, principal()).signup(row.id, body),
    code('EXAM_APPLICATION_CHANGED'),
  );
  assert.equal(row.status, 'Completed');
  assert.equal(row.items[0].examDate, undefined);
  assert.equal(conflict.writes.length, 1);
  const failed = new FakeDB();
  const other = registered(failed);
  failed.rejectUpdate = true;
  await assert.rejects(
    createAgentExams(failed, principal()).signup(other.id, signup(other)),
    code('EXAM_WRITE_UNCONFIRMED'),
  );
  assert.equal(failed.writes.length, 1);
  assert.equal(other.status, 'Completed');
  const unknown = new FakeDB();
  const third = registered(unknown);
  unknown.throwUpdate = true;
  await assert.rejects(
    createAgentExams(unknown, principal()).signup(third.id, signup(third)),
    code('EXAM_WRITE_UNCONFIRMED'),
  );
  assert.equal(unknown.writes.length, 1);
});

test('database errors remain sanitized and no exam operation approves or sends mail', async () => {
  const db = new FakeDB();
  db.failTable = 'inventory_items';
  await assert.rejects(
    createAgentExams(db, principal()).submit(exam, key),
    (error) => error instanceof AgentApiError && !error.message.includes('secret'),
  );
  assert.equal(db.writes.length, 0);
  for (const path of Object.values(examPaths))
    for (const [method, operation] of Object.entries(path)) {
      assert.equal((operation as any)['x-required-scope'], method === 'get' ? 'exams:read' : 'exams:write');
    }
});

test('legacy official dates filter by HK calendar and signup preserves the original DD/MM/YYYY storage', async () => {
  const db = new FakeDB();
  db.maxRows = 1;
  db.data.tquk_exam_dates = [
    { date_str: '01/01/2027', start_time: '09:00', end_time: '18:00', restricted_slots: [] },
    {
      date_str: '20/12/2026',
      start_time: '09:00',
      end_time: '18:00',
      restricted_slots: [{ start: '12:00', end: '13:00', label: 'another branch private explanation' }],
    },
    { date_str: '30/11/2026', start_time: '09:00', end_time: '18:00', restricted_slots: [] },
  ];
  const api = createAgentExams(db, principal());
  const result = await api.dates({ fromDate: '2026-12-01', toDate: '2026-12-31' });
  assert.equal(result.data.length, 1);
  assert.equal(result.data[0].date, '20/12/2026');
  assert.equal(result.data[0].dateISO, '2026-12-20');
  assert.doesNotMatch(JSON.stringify(result), /private explanation|another branch|label/);
  const row = registered(db);
  row.items[0].expectedCompletionDate = '9/12/2026';
  assert.equal((await api.signup(row.id, signup(row))).confirmed, true);
  assert.equal(row.items[0].examDate, '20/12/2026');
  assert.equal((await api.signup(row.id, signup(row, { examDate: '20/12/2026' }))).replayed, true);
});

test('ambiguous legacy years require review instead of assuming a century; past signup does not write', async () => {
  const db = new FakeDB();
  const row = registered(db);
  row.items[0].expectedCompletionDate = '9/12/26';
  await assert.rejects(
    createAgentExams(db, principal()).signup(row.id, signup(row)),
    code('INVALID_EXAM_REQUEST'),
  );
  await assert.rejects(
    createAgentExams(db, principal()).signup(row.id, signup(row, { examDate: '01/12/2026' })),
    code('EXAM_DATE_PAST'),
  );
  row.items[0].dob = '2/1/16';
  await assert.rejects(
    createAgentExams(db, principal()).submit(registration, 'same-child-new-key-1234'),
    code('DUPLICATE_REGISTRATION'),
  );
  assert.equal(db.writes.length, 0);
});

test('duplicate official representations remain ambiguous under a low Data API row cap', async () => {
  const db = new FakeDB();
  db.maxRows = 1;
  db.data.tquk_exam_dates.push({ ...structuredClone(db.data.tquk_exam_dates[0]), date_str: '20/12/2026' });
  const row = registered(db);
  await assert.rejects(
    createAgentExams(db, principal()).signup(row.id, signup(row)),
    code('EXAM_DATE_UNAVAILABLE'),
  );
  assert.equal(db.writes.length, 0);
});

test('original fixed-ID Exam replay does not depend on a catalogue that changed after the confirmed submission', async () => {
  const db = new FakeDB();
  const api = createAgentExams(db, principal());
  const first = await api.submit(exam, key);
  db.data.inventory_items = [];
  db.failTable = 'inventory_items';
  assert.equal((await api.submit(exam, key)).id, first.id);
  assert.equal(db.writes.length, 1);
});

test('same date/time cannot confirm the original exam intent after someone replaced the student baseline', async () => {
  const db = new FakeDB();
  const row = registered(db);
  const body = signup(row);
  const api = createAgentExams(db, principal());
  await api.signup(row.id, body);
  row.items[0].studentName = 'Different student';
  await assert.rejects(api.signup(row.id, body), code('EXAM_APPLICATION_CHANGED'));
  assert.equal(db.writes.length, 1);
});
