import test from 'node:test';
import { matchesPostgrestTerm } from './postgrestLogic';
import assert from 'node:assert/strict';
import { createClient } from '@supabase/supabase-js';
import { createAgentData } from '../lib/agentData';
import { AGENT_SCOPES, AgentApiError, type AgentPrincipal } from '../lib/agentTypes';
import { encodeShiftTutorNote, encodeAdminNoteWithWorkType } from '../lib/tutorShiftNotes';

const principal = (patch: Partial<AgentPrincipal> = {}): AgentPrincipal => ({ id: 'test-agent', scopes: [...AGENT_SCOPES], branchIds: ['*'], userIds: ['*'], ...patch });
const november = { fromDate: '2026-11-01', toDate: '2026-11-30' };
const schema: Record<string, string> = {
  branches: 'id,name,type',
  users: 'id,username,full_name,tutor_id,role,branchId',
  stocks: 'branch_id,item_id,quantity,min_threshold,is_threshold_enabled',
  inventory_items: 'id,name,sku,category,series,sort_order,picture_url,unit_price,linked_tquk_course',
  school_course_sessions: 'id,course_id,course_name,session_date,start_time,end_time,base_duration,meal_break_duration,main_tutor_id,main_tutor_status,assistant_tutor_id,assistant_tutor_status,assistant_tutors,is_public_pool,is_checked_in,check_in_time,check_in_tutor_id,progress_note',
  attendance_logs: 'id,user_id,username,branch_id,type,purpose,timestamp,original_timestamp,lunch_minutes,verified_by,verified_at',
  tutor_shifts: 'id,tutor_id,tutor_name,branch_id,shift_date,available_start_time,available_end_time,approved_start_time,approved_end_time,status,tutor_note,admin_note,created_at,updated_at,updated_by',
  applications: 'id,type,status,fromBranchId,toBranchId,createdAt,shippedAt,referenceId,items',
};

// Exercise the real installed Supabase/PostgREST builder, with an injected fetch
// that can only serve these synthetic fixtures. No live client or DB singleton.
function splitLogic(value: string): string[] {
  const result: string[] = []; let depth = 0, quoted = false, escaped = false, start = 0;
  for (let i = 0; i < value.length; i++) {
    const c = value[i];
    if (quoted) { if (escaped) escaped = false; else if (c === '\\') escaped = true; else if (c === '"') quoted = false; continue; }
    if (c === '"') quoted = true;
    else if ('([{'.includes(c)) depth++;
    else if (')]}'.includes(c)) depth--;
    else if (c === ',' && depth === 0) { result.push(value.slice(start, i)); start = i + 1; }
  }
  result.push(value.slice(start)); return result;
}
function scalar(value: string): string { return value.startsWith('"') ? JSON.parse(value) : value; }
function matches(value: any, expression: string): boolean {
  const dot = expression.indexOf('.'), operator = expression.slice(0, dot), operand = expression.slice(dot + 1);
  if (operator === 'eq') return String(value) === operand;
  if (operator === 'in') return splitLogic(operand.slice(1, -1)).map(scalar).includes(String(value));
  if (operator === 'cs') {
    const expected = JSON.parse(scalar(operand));
    return Array.isArray(value) && expected.every((entry: any) => value.some((row: any) => Object.keys(entry).every(key => row[key] === entry[key])));
  }
  if (operator === 'gte') return value >= operand;
  if (operator === 'lte') return value <= operand;
  if (operator === 'lt') return value < operand;
  throw new Error(`Unexpected fixture filter ${operator}`);
}
function fixture(data: Record<string, any[]>, options: { cap?: number; fail?: string; ignoreFilters?: boolean; rawRows?: boolean } = {}) {
  const calls: { table: string; url: URL; signal: AbortSignal | null | undefined }[] = [];
  const db = createClient('https://agent-tests.invalid', 'public-test-key', {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: { fetch: async (input, init) => {
      const url = new URL(String(input)), table = url.pathname.split('/').at(-1)!;
      assert.equal(init?.method ?? 'GET', 'GET', 'read adapter must never mutate');
      assert.ok(schema[table], 'explicit table allowlist');
      calls.push({ table, url, signal: init?.signal });
      const selected = url.searchParams.get('select')!.split(',');
      assert.equal(selected.includes('*'), false);
      for (const column of selected) assert.ok(schema[table].split(',').includes(column), `${table}.${column} exists in deployed schema`);
      if (options.fail === table) return new Response(JSON.stringify({ code: '57014', message: 'SQL literal secret-student-value' }), { status: 503 });
      let result = [...(data[table] ?? [])];
      if (!options.ignoreFilters) for (const [key, expression] of url.searchParams) {
        if (['select', 'order', 'offset', 'limit'].includes(key)) continue;
        if (key === 'or') {
          const terms = splitLogic(expression.slice(1, -1));
          result = result.filter(row => terms.some(term => matchesPostgrestTerm(row, term)));
        } else result = result.filter(row => matches(row[key], expression));
      }
      const orders = (url.searchParams.get('order') ?? '').split(',').filter(Boolean).map(value => value.split('.'));
      result.sort((a, b) => { for (const [column, direction] of orders) { const comparison = a[column] < b[column] ? -1 : a[column] > b[column] ? 1 : 0; if (comparison) return comparison * (direction === 'desc' ? -1 : 1); } return 0; });
      const offset = Number(url.searchParams.get('offset') ?? 0), limit = Math.min(Number(url.searchParams.get('limit') ?? 1000), options.cap ?? Infinity);
      result = result.slice(offset, offset + limit);
      if (!options.rawRows) result = result.map(row => Object.fromEntries(selected.filter(key => Object.hasOwn(row, key)).map(key => [key, row[key]])));
      return new Response(JSON.stringify(result), { status: 200, headers: { 'content-type': 'application/json' } });
    } },
  });
  return { db, calls };
}
async function rejectsCode(promise: Promise<unknown>, code: string) { await assert.rejects(promise, error => error instanceof AgentApiError && error.code === code); }

test('all domain methods require explicit scope before any query', async () => {
  const f = fixture({}), api = createAgentData(f.db, principal({ scopes: [] }));
  for (const method of Object.values(api)) await rejectsCode(method({}), 'INSUFFICIENT_SCOPE');
  assert.equal(f.calls.length, 0);
});

test('directory reads intersect exact branch/user scope and omit all private user fields', async () => {
  const f = fixture({ branches: [{ id: 'A', name: 'A branch', type: 'branch', display_order: 1 }], users: [
    { id: 'u1', username: 'login', full_name: 'Tutor', tutor_id: 'T1', branchId: 'A', role: 'tutor', password: 'secret', email: 'private', teaching_rate: 200 },
    { id: 'u2', username: 'other', branchId: 'A' }, { id: 'u1-other-branch', branchId: 'B' },
  ] }, { rawRows: true });
  const api = createAgentData(f.db, principal({ branchIds: ['A'], userIds: ['u1'] }));
  assert.deepEqual((await api.branches()).data, [{ id: 'A', name: 'A branch', type: 'branch' }]);
  assert.deepEqual((await api.users()).data, [{ id: 'u1', username: 'login', full_name: 'Tutor', tutor_id: 'T1', branchId: 'A', role: 'tutor' }]);
  await rejectsCode(api.users({ userId: 'u2' }), 'RESOURCE_FORBIDDEN');
  await rejectsCode(api.branches({ branchId: 'B' }), 'RESOURCE_FORBIDDEN');
  assert.equal(f.calls.length, 2);
});

test('inventory preserves exact composite keys, zero/negative quantity and threshold false', async () => {
  const f = fixture({ stocks: [
    { branch_id: 'branch-A', item_id: 'item-X', quantity: 0, min_threshold: 0, is_threshold_enabled: false },
    { branch_id: 'branch-A', item_id: 'X', quantity: -2 },
    { branch_id: 'A', item_id: 'item-X', quantity: 99 },
  ], inventory_items: [{ id: 'item-X', name: 'Prefixed', unit_price: 0 }, { id: 'X', name: 'Plain' }] });
  const api = createAgentData(f.db, principal({ branchIds: ['branch-A'] }));
  const result = await api.inventory();
  assert.equal(result.data.length, 2);
  assert.equal(result.data[0].quantity, -2); assert.equal((result.data[0].item as any).name, 'Plain');
  assert.equal(result.data[1].quantity, 0); assert.equal(result.data[1].min_threshold, 0); assert.equal(result.data[1].is_threshold_enabled, false);
  assert.equal((result.data[1].item as any).name, 'Prefixed');
  assert.deepEqual(f.calls.map(call => call.table), ['stocks', 'inventory_items']);
  assert.equal(f.calls[0].signal, f.calls[1].signal, 'lookup shares total deadline');
  assert.equal(result.nextOffset, 2); assert.ok(Number.isFinite(Date.parse(result.asOf)));
});

test('catalogue lookup completes server-capped pages and fails the entire response on lookup error', async () => {
  const f = fixture({ stocks: [{ branch_id: 'A', item_id: 'one', quantity: 1 }, { branch_id: 'A', item_id: 'two', quantity: 2 }], inventory_items: [{ id: 'one', name: 'One' }, { id: 'two', name: 'Two' }] });
  // Change only catalogue pages to a cap of one, using a small delegating builder.
  const originalFrom = f.db.from.bind(f.db);
  const db = { from(table: string) { const query = originalFrom(table); if (table === 'inventory_items') { const select = query.select.bind(query); query.select = ((...args: any[]) => { const builder = select(...args); const range = builder.range.bind(builder); builder.range = ((from: number, to: number) => range(from, Math.min(from, to))) as any; return builder; }) as any; } return query; } };
  const result = await createAgentData(db, principal()).inventory();
  assert.deepEqual(result.data.map(row => (row.item as any)?.name), ['One', 'Two']);
  assert.equal(f.calls.length, 3);
  const broken = fixture({ stocks: [{ branch_id: 'A', item_id: 'one', quantity: 1 }] }, { fail: 'inventory_items' });
  await rejectsCode(createAgentData(broken.db, principal()).inventory(), 'DATA_UNAVAILABLE');
});

test('inventory rejects duplicate composite keys and null quantity rather than inventing stock', async () => {
  for (const stocks of [[{ branch_id: 'A', item_id: 'one', quantity: null }], [{ branch_id: 'A', item_id: 'one', quantity: 1 }, { branch_id: 'A', item_id: 'one', quantity: 2 }]]) {
    const f = fixture({ stocks }); await rejectsCode(createAgentData(f.db, principal()).inventory(), 'DATA_UNAVAILABLE'); assert.equal(f.calls.length, 1);
  }
});

test('course sessions deny branch-only ownership and apply exact assistant assignment before pagination', async () => {
  const id = 'u),main_tutor_id.not.is.null,("\\';
  const f = fixture({ school_course_sessions: [
    { id: 's0', session_date: '2026-11-01', main_tutor_id: 'another', assistant_tutors: [] },
    { id: 's1', course_id: 'c1', session_date: '2026-11-02', main_tutor_id: 'another', assistant_tutors: [{ id: 'a1', tutor_id: id, status: 'assigned', rate: 999, extra_subsidy: 400 }], progress_note: '', progress_photos: ['secret-photo'], main_tutor_rate: 400 },
  ] }, { rawRows: true });
  await rejectsCode(createAgentData(f.db, principal({ branchIds: ['A'] })).courseSessions(november), 'RESOURCE_FORBIDDEN');
  const result = await createAgentData(f.db, principal({ branchIds: ['A'], userIds: [id] })).courseSessions({ ...november, limit: 1 });
  assert.equal(result.data[0].id, 's1'); assert.equal(result.data[0].progress_note, '');
  assert.deepEqual(result.data[0].assistant_tutors, [{ id: 'a1', tutor_id: id, status: 'assigned' }]);
  assert.equal('progress_photos' in result.data[0], false); assert.equal('main_tutor_rate' in result.data[0], false);
  assert.equal(f.calls[0].url.searchParams.get('select')!.includes('progress_note'), false);
  assert.equal(f.calls[1].url.searchParams.get('id'), 'in.(s1)', 'only the confirmed assigned session gets a progress read');
  assert.equal(f.calls.length, 2);
});

test('a single session read exposes nullable progress_note and never leaks out-of-scope fallback rows', async () => {
  const f = fixture({ school_course_sessions: [{ id: 's1', main_tutor_id: 'u1', assistant_tutors: [], progress_note: null }] });
  const result = await createAgentData(f.db, principal({ userIds: ['u1'], branchIds: ['A'] })).courseSessions({ sessionId: 's1' });
  assert.equal(result.data[0].progress_note, null);
  const escaped = fixture({ school_course_sessions: [{ id: 's1', main_tutor_id: 'u2', assistant_tutors: [] }] }, { ignoreFilters: true });
  assert.deepEqual((await createAgentData(escaped.db, principal({ userIds: ['u1'] })).courseSessions({ sessionId: 's1' })).data, []);
  assert.equal(escaped.calls.some(call => call.url.searchParams.get('select')!.includes('progress_note')), false);
});

test('attendance uses inclusive HK dates with a strict upper boundary and no nonexistent created_at', async () => {
  const logs = [
    ['before', '2026-10-31T15:59:59.999Z'], ['start', '2026-10-31T16:00:00.000Z'],
    ['end', '2026-11-30T15:59:59.999Z'], ['after', '2026-11-30T16:00:00.000Z'],
  ].map(([id, timestamp]) => ({ id, user_id: 'u1', branch_id: 'A', timestamp, original_timestamp: timestamp, type: 'IN', verified_at: null }));
  const f = fixture({ attendance_logs: logs });
  const result = await createAgentData(f.db, principal({ userIds: ['u1'], branchIds: ['A'] })).attendance(november);
  assert.deepEqual(result.data.map(row => row.id), ['start', 'end']);
  assert.deepEqual(f.calls[0].url.searchParams.getAll('timestamp'), ['gte.2026-10-31T16:00:00.000Z', 'lt.2026-11-30T16:00:00.000Z']);
  assert.equal(f.calls[0].url.searchParams.get('select')!.includes('created_at'), false);
  assert.equal(result.data[0].verified_at, null, 'raw events, no automatic settlement/verification');
});

test('shifts use existing columns and decode work types without assuming a missing database field', async () => {
  const f = fixture({ tutor_shifts: [{ id: 'shift1', tutor_id: 'u1', branch_id: 'A', shift_date: '2026-11-04', status: 'approved', tutor_note: encodeShiftTutorNote('Optional note', ['teaching']), admin_note: encodeAdminNoteWithWorkType('Confirmed', 'misc') }] });
  const result = await createAgentData(f.db, principal({ userIds: ['u1'], branchIds: ['A'] })).shifts({ ...november, status: 'approved' });
  assert.deepEqual(result.data[0].requestedWorkTypes, ['teaching']); assert.equal(result.data[0].approvedWorkType, 'misc');
  assert.equal(f.calls[0].url.searchParams.get('select')!.includes('requested_work_types'), false);
  await rejectsCode(createAgentData(f.db, principal()).shifts({ ...november, status: 'rejected' }), 'INVALID_QUERY');
});

test('requests require home origin and redact student details, credentials and arbitrary nested payloads', async () => {
  const f = fixture({ applications: [{ id: 'r1', fromBranchId: 'A', toBranchId: 'B', type: 'Material', status: 'Pending', createdAt: '2026-11-04T02:00:00.000Z', referenceId: 'stable-reference', recipient_phone: 'private', items: [{ itemId: 'i1', requestedQty: 2, confirmedQty: 0, studentName: 'private student', accountUser: 'secret user', accountPass: 'secret pass', dob: 'private', parentPhone: 'private', customName: 'Book', isNonStock: false }] }, { id: 'r2', fromBranchId: 'C', toBranchId: 'D', items: [] }] }, { rawRows: true });
  assert.deepEqual((await createAgentData(f.db, principal({ branchIds: ['B'] })).requests({ requestId: 'r1' })).data, []);
  const result = await createAgentData(f.db, principal({ branchIds: ['A'] })).requests({ requestId: 'r1' });
  assert.deepEqual(result.data[0].items, [{ itemId: 'i1', requestedQty: 2, confirmedQty: 0, customName: 'Book', isNonStock: false }]);
  assert.equal(result.data[0].referenceId, 'stable-reference'); assert.equal('recipient_phone' in result.data[0], false);
  assert.equal(f.calls[1].url.searchParams.get('fromBranchId'), 'eq.A');
  await rejectsCode(createAgentData(f.db, principal({ userIds: ['u1'] })).requests({ requestId: 'r1' }), 'RESOURCE_FORBIDDEN');
  const malformed = fixture({ applications: [{ id: 'r3', items: [{ itemId: { accountPass: 'secret' } }] }] });
  await rejectsCode(createAgentData(malformed.db, principal()).requests({ requestId: 'r3' }), 'DATA_UNAVAILABLE');
});

test('requests expose studentName and accountLoginId for student application types without leaking passwords or PII', async () => {
  const f = fixture({
    applications: [
      {
        id: 'EXAM-848794',
        fromBranchId: 'tseung-kwan-o',
        toBranchId: 'main',
        type: 'Exam',
        status: 'Partially Confirmed',
        createdAt: '2026-11-04T02:00:00.000Z',
        items: [
          {
            itemId: 'item-exam',
            requestedQty: 1,
            confirmedQty: 1,
            studentName: 'LEUNG MING YUET',
            courseName: 'Elite Coder - Basic',
            expectedDate: 'N/A',
            accountUser: 'CA-leungmingyuet-tko',
            accountPass: 'secret-pass',
          },
        ],
      },
      {
        id: 'ACC-986119',
        fromBranchId: 'shek-mun',
        toBranchId: 'main',
        type: 'Account',
        status: 'Completed',
        createdAt: '2026-11-04T02:00:00.000Z',
        items: [
          {
            itemId: 'item-acc',
            requestedQty: 1,
            confirmedQty: 1,
            studentName: 'Lee Yan Ho',
            expectedDate: '29/01/2026',
            accountUser: 'CA-leeyanho-sm',
            accountPass: 'secret-pass',
          },
          {
            itemId: 'item-acc-2',
            requestedQty: 1,
            confirmedQty: 0,
            studentName: 'Pending Student',
            expectedDate: '30/01/2026',
          },
        ],
      },
      {
        id: 'CERT-1',
        fromBranchId: 'shek-mun',
        toBranchId: 'main',
        type: 'Certificate',
        status: 'Pending',
        createdAt: '2026-11-04T02:00:00.000Z',
        items: [
          { itemId: 'item-cert', requestedQty: 1, confirmedQty: 0, studentName: 'Cert Student', expectedDate: '2026-12-20' },
          { itemId: 'item-cert-2', requestedQty: 1, confirmedQty: 0, studentName: 'Cert With ID', accountUser: 'CA-cert-01', accountPass: 'secret-pass' },
        ],
      },
      {
        id: 'TQUK-1',
        fromBranchId: 'shek-mun',
        toBranchId: 'main',
        type: 'TQUK',
        status: 'Pending',
        createdAt: '2026-11-04T02:00:00.000Z',
        items: [
          { itemId: 'TQUK-REG', requestedQty: 1, confirmedQty: 0, studentName: 'TQUK Student', courseName: 'Course', dob: '2016-01-01', parentPhone: '99999999', accountUser: 'CA-tquk-01', accountPass: 'secret-pass' },
        ],
      },
    ],
  }, { rawRows: true });
  const api = createAgentData(f.db, principal());
  const exam = await api.requests({ requestId: 'EXAM-848794', type: 'Exam' });
  assert.deepEqual(exam.data[0].items, [{
    itemId: 'item-exam',
    requestedQty: 1,
    confirmedQty: 1,
    studentName: 'LEUNG MING YUET',
    courseName: 'Elite Coder - Basic',
    expectedDate: 'N/A',
    accountLoginId: 'CA-leungmingyuet-tko',
  }]);
  const acc = await api.requests({ requestId: 'ACC-986119', type: 'Account' });
  assert.equal(acc.data[0].items[0].studentName, 'Lee Yan Ho');
  assert.equal(acc.data[0].items[0].accountLoginId, 'CA-leeyanho-sm');
  assert.equal(acc.data[0].items[1].accountLoginId, null);
  const cert = await api.requests({ requestId: 'CERT-1', type: 'Certificate' });
  assert.equal(cert.data[0].items[0].studentName, 'Cert Student');
  assert.equal('accountLoginId' in cert.data[0].items[0], false);
  assert.equal(cert.data[0].items[1].accountLoginId, 'CA-cert-01');
  const tquk = await api.requests({ requestId: 'TQUK-1', type: 'TQUK' });
  assert.equal(tquk.data[0].items[0].studentName, 'TQUK Student');
  assert.equal(tquk.data[0].items[0].accountLoginId, 'CA-tquk-01');
  assert.doesNotMatch(JSON.stringify([exam, acc, cert, tquk]), /secret-pass|accountPass|accountUser|parentPhone|dob|99999999/);
  const bad = fixture({ applications: [{ id: 'bad-login', fromBranchId: 'A', type: 'Exam', items: [{ itemId: 'i1', accountUser: { secret: 1 } }] }] }, { rawRows: true });
  await rejectsCode(createAgentData(bad.db, principal()).requests({ requestId: 'bad-login' }), 'DATA_UNAVAILABLE');
});

test('unknown filters and invalid pagination/date intervals reject before any query', async () => {
  const f = fixture({}), api = createAgentData(f.db, principal());
  for (const query of [{ select: '*' }, { limit: 101 }, { offset: 10001 }, { limit: 0 }, { offset: -1 }, { limit: 1.5 }, { branchId: ['A'] }, { offset: '1e2' }]) await rejectsCode(api.inventory(query), 'INVALID_QUERY');
  for (const query of [{}, { fromDate: '2026-11-01' }, { fromDate: '2026-02-30', toDate: '2026-03-01' }, { fromDate: '2026-11-02', toDate: '2026-11-01' }, { fromDate: '2026-01-01', toDate: '2026-04-04' }]) await rejectsCode(api.attendance(query), 'INVALID_QUERY');
  assert.equal(f.calls.length, 0);
  await api.attendance({ fromDate: '2026-01-01', toDate: '2026-04-03' }); // Exactly 93 inclusive days.
  await api.attendance({ logId: 'single-event' });
  assert.equal(f.calls.length, 2);
});

test('pagination uses actual capped row count until confirmed empty and has a bounded offset window', async () => {
  const f = fixture({ branches: [{ id: 'A' }, { id: 'B' }] }, { cap: 1 }), api = createAgentData(f.db, principal());
  const first = await api.branches({ limit: 100 }); assert.equal(first.nextOffset, 1);
  const second = await api.branches({ limit: 100, offset: first.nextOffset }); assert.equal(second.nextOffset, 2);
  const empty = await api.branches({ offset: second.nextOffset }); assert.equal(empty.nextOffset, null); assert.deepEqual(empty.data, []);
  assert.ok(f.calls.every(call => call.signal instanceof AbortSignal));
});

test('database errors expose neither SQL literals nor partial data', async () => {
  const f = fixture({}, { fail: 'attendance_logs' });
  await assert.rejects(createAgentData(f.db, principal()).attendance(november), error => {
    assert.ok(error instanceof AgentApiError); assert.equal(error.code, 'DATA_UNAVAILABLE'); assert.equal(error.status, 503);
    assert.equal(error.message.includes('secret'), false); assert.equal(error.message.includes('57014'), false); return true;
  });
});

test('personal tutor grants permit own cross-branch attendance without broadening home inventory', async () => {
  const f = fixture({ attendance_logs: [
    { id: 'own-A', user_id: 'u1', branch_id: 'A', timestamp: '2026-11-02T01:00:00Z' },
    { id: 'own-B', user_id: 'u1', branch_id: 'B', timestamp: '2026-11-03T01:00:00Z' },
    { id: 'other-B', user_id: 'u2', branch_id: 'B', timestamp: '2026-11-03T01:00:00Z' },
  ], stocks: [{ branch_id: 'A', item_id: 'book', quantity: 1 }, { branch_id: 'B', item_id: 'book', quantity: 10 }], inventory_items: [{ id: 'book', name: 'Book' }] });
  const api = createAgentData(f.db, principal({ ownerId: 'u1', branchIds: ['A'], userIds: ['u1'], scopeGrants: {
    'attendance:read': { branchIds: ['*'], userIds: ['u1'] },
    'inventory:read': { branchIds: ['A'], userIds: ['u1'] },
  } }));
  assert.deepEqual((await api.attendance(november)).data.map(row => row.id), ['own-A', 'own-B']);
  assert.deepEqual((await api.inventory()).data.map(row => row.branch_id), ['A']);
  await rejectsCode(api.inventory({ branchId: 'B' }), 'RESOURCE_FORBIDDEN');
  await rejectsCode(api.attendance({ ...november, userId: 'u2' }), 'RESOURCE_FORBIDDEN');
});

test('admin global staffing grant does not widen own assigned course scope', async () => {
  const f = fixture({ school_course_sessions: [
    { id: 'own-class', session_date: '2026-11-03', main_tutor_id: 'admin-1', assistant_tutors: [] },
    { id: 'other-class', session_date: '2026-11-03', main_tutor_id: 'u2', assistant_tutors: [] },
  ], tutor_shifts: [
    { id: 'shift-A', tutor_id: 'u1', branch_id: 'A', shift_date: '2026-11-03' },
    { id: 'shift-B', tutor_id: 'u2', branch_id: 'B', shift_date: '2026-11-03' },
  ] });
  const api = createAgentData(f.db, principal({ ownerId: 'admin-1', branchIds: ['A'], userIds: ['*'], scopeGrants: {
    'courses:read': { branchIds: ['*'], userIds: ['admin-1'] },
    'shifts:read': { branchIds: ['*'], userIds: ['*'] },
  } }));
  assert.deepEqual((await api.courseSessions(november)).data.map(row => row.id), ['own-class']);
  assert.deepEqual((await api.shifts(november)).data.map(row => row.id), ['shift-A', 'shift-B']);
  await rejectsCode(api.courseSessions({ ...november, userId: 'u2' }), 'RESOURCE_FORBIDDEN');
});

test('request origins are an additional restriction, not an origin-or-supplier bypass', async () => {
  const rows = [
    { id: 'own-request', fromBranchId: 'A', toBranchId: 'B', createdAt: '2026-11-03T01:00:00Z', items: [] },
    { id: 'inbound-request', fromBranchId: 'B', toBranchId: 'A', createdAt: '2026-11-03T01:00:00Z', items: [] },
  ];
  const scoped = principal({ ownerId: 'admin-1', scopeGrants: { 'requests:read': { branchIds: ['*'], userIds: ['*'], fromBranchIds: ['A'] } } });
  const f = fixture({ applications: rows });
  assert.deepEqual((await createAgentData(f.db, scoped).requests(november)).data.map(row => row.id), ['own-request']);
  assert.equal(f.calls[0].url.searchParams.get('fromBranchId'), 'eq.A');
  const bypass = fixture({ applications: [rows[1]] }, { ignoreFilters: true });
  await rejectsCode(createAgentData(bypass.db, scoped).requests({ requestId: 'inbound-request' }), 'DATA_UNAVAILABLE');
  const disabled = fixture({ applications: rows });
  await rejectsCode(createAgentData(disabled.db, principal({ scopeGrants: { 'requests:read': { branchIds: ['*'], userIds: ['*'], fromBranchIds: [] } } })).requests(november), 'RESOURCE_FORBIDDEN');
  assert.equal(disabled.calls.length, 0);
});

test('a scope grant never creates permission absent from principal scopes', async () => {
  const f = fixture({});
  await rejectsCode(createAgentData(f.db, principal({ scopes: [], scopeGrants: { 'attendance:read': { branchIds: ['*'], userIds: ['*'] } } })).attendance(november), 'INSUFFICIENT_SCOPE');
  assert.equal(f.calls.length, 0);
});
