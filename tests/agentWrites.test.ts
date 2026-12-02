import test from 'node:test';
import assert from 'node:assert/strict';
import { createAgentWrites } from '../lib/agentWrites';
import { AgentApiError, type AgentPrincipal } from '../lib/agentTypes';
import { decodeShiftTutorNote } from '../lib/tutorShiftNotes';

const principal: AgentPrincipal = { id: 'fixture-agent', scopes: ['shifts:write', 'requests:write', 'progress:write'], branchIds: ['*'], userIds: ['*'] };
const shift = { tutorId: 'tutor-1', branchId: 'main', date: '2026-12-02', startTime: '09:00', endTime: '12:00', workType: 'both', note: '原備註\n第二行' };
const request = { userId: 'tutor-1', fromBranchId: 'main', toBranchId: 'ymt', items: [{ itemId: 'item-1', quantity: 3 }], deliveryMethod: 'GOGOVAN' };
const clone = <T>(value: T): T => structuredClone(value);
const requestKey = (label: string) => `fixture-${label}-request-key`;
const errorCode = (code: string) => (error: unknown) => error instanceof AgentApiError && error.code === code;

test('personal shift grants require the actual home branch and reject another actor', async () => {
  const db = new FakeDatabase();
  const scoped: AgentPrincipal = { ...principal, ownerId: 'tutor-1', branchIds: ['main'], userIds: ['tutor-1'], scopeGrants: {
    'shifts:write': { branchIds: ['*'], userIds: ['tutor-1'] },
  } };
  const api = createAgentWrites(db, scoped);
  await assert.rejects(api.submitShift({ ...shift, branchId: 'ymt' }, requestKey('own-cross-branch')), errorCode('STAFF_BRANCH_MISMATCH'));
  assert.equal((await api.submitShift(shift, requestKey('own-home-branch'))).confirmed, true);
  const count = db.calls.length;
  await assert.rejects(api.submitShift({ ...shift, tutorId: 'tutor-2' }, requestKey('other-actor')), errorCode('USER_NOT_ALLOWED'));
  assert.equal(db.calls.length, count, 'unauthorized actor rejected before database access');
  assert.equal(db.writes.length, 1);
});

test('request origin and actor grants constrain a broad supplier branch grant before DB access', async () => {
  const db = new FakeDatabase();
  db.rows.users[0].role = 'admin';
  const scoped: AgentPrincipal = { ...principal, ownerId: 'tutor-1', branchIds: ['*'], userIds: ['*'], scopeGrants: {
    'requests:write': { branchIds: ['*'], userIds: ['tutor-1'], fromBranchIds: ['main'] },
  } };
  const api = createAgentWrites(db, scoped);
  await assert.rejects(api.createMaterialRequest({ ...request, fromBranchId: 'ymt', toBranchId: 'main' }, requestKey('spoof-origin')), errorCode('REQUEST_ORIGIN_NOT_ALLOWED'));
  await assert.rejects(api.createMaterialRequest({ ...request, userId: 'tutor-2' }, requestKey('spoof-actor')), errorCode('USER_NOT_ALLOWED'));
  assert.equal(db.calls.length, 0);
  assert.equal((await api.createMaterialRequest(request, requestKey('allowed-origin'))).confirmed, true);
  assert.equal(db.rows.applications[0].fromBranchId, 'main'); assert.equal(db.rows.applications[0].toBranchId, 'ymt');
  assert.equal(db.rows.applications[0].referenceId, 'AGENT/fixture-agent/tutor-1');
  assert.equal(db.writes.length, 1);
});

test('personal material requests recheck current administrator role and origin even with a stale broad grant', async () => {
  const db = new FakeDatabase();
  const api = createAgentWrites(db, { ...principal, ownerId: 'tutor-1' });
  for (const role of ['tutor', 'trainee']) {
    db.rows.users[0].role = role;
    await assert.rejects(api.createMaterialRequest(request, requestKey('demoted-' + role)), errorCode('APPLICATION_OWNER_REQUIRED'));
  }
  db.rows.users[0].role = 'admin';
  await assert.rejects(api.createMaterialRequest({ ...request, userId: 'tutor-2', fromBranchId: 'ymt', toBranchId: 'main' }, requestKey('admin-other-home')), errorCode('REQUEST_ORIGIN_NOT_ALLOWED'));
  assert.equal(db.writes.length, 0);
  db.rows.users[0].role = 'master';
  assert.equal((await api.createMaterialRequest({ ...request, userId: 'tutor-2', fromBranchId: 'ymt', toBranchId: 'main' }, requestKey('master-other-home'))).confirmed, true);
  assert.equal(db.rows.applications[0].fromBranchId, 'ymt');
});

test('independent progress grant keeps an admin staffing grant from editing other tutors lessons', async () => {
  const db = new FakeDatabase();
  const scoped: AgentPrincipal = { ...principal, ownerId: 'tutor-1', branchIds: ['*'], userIds: ['*'], scopeGrants: {
    'shifts:write': { branchIds: ['*'], userIds: ['*'] },
    'progress:write': { branchIds: ['*'], userIds: ['tutor-1'] },
  } };
  const api = createAgentWrites(db, scoped);
  assert.equal((await api.submitShift({ ...shift, tutorId: 'tutor-2', branchId: 'ymt' }, requestKey('delegated-shift'))).confirmed, true);
  const count = db.calls.length;
  await assert.rejects(api.updateProgress('session-1', { tutorId: 'tutor-2', expectedProgressNote: null, progressNote: 'spoofed' }), errorCode('USER_NOT_ALLOWED'));
  assert.equal(db.calls.length, count);
  assert.equal((await api.updateProgress('session-1', { tutorId: 'tutor-1', expectedProgressNote: null, progressNote: 'own lesson' })).confirmed, true);
  assert.equal(db.rows.school_course_sessions[0].progress_note, 'own lesson');
});

type Row = Record<string, any>;
class Query {
  op: 'read' | 'insert' | 'update' = 'read'; columns = ''; payload: Row = {}; filters: [string, string, any][] = []; count = Infinity; offset = 0; orderField = ''; signal?: AbortSignal;
  constructor(readonly db: FakeDatabase, readonly table: string) {}
  select(columns: string) { this.columns = columns; return this; }
  insert(payload: Row) { this.op = 'insert'; this.payload = clone(payload); return this; }
  update(payload: Row) { this.op = 'update'; this.payload = clone(payload); return this; }
  eq(field: string, value: any) { this.filters.push(['eq', field, value]); return this; }
  is(field: string, value: any) { this.filters.push(['is', field, value]); return this; }
  in(field: string, value: any) { this.filters.push(['in', field, value]); return this; }
  limit(count: number) { this.count = count; return this; }
  order(field: string) { this.orderField = field; return this; }
  range(from: number, to: number) { this.offset = from; this.count = to - from + 1; return this; }
  abortSignal(signal: AbortSignal) { this.signal = signal; return this; }
  then(resolve: any, reject: any) { return this.db.execute(this).then(resolve, reject); }
}
class FakeDatabase {
  calls: Query[] = [];
  maxRows = Infinity;
  rows: Record<string, Row[]> = {
    users: [{ id: 'tutor-1', username: 'fixture', full_name: '虛構導師', role: 'tutor', branchId: 'main', password: 'never-return-this' },
      { id: 'tutor-2', username: 'second', role: 'trainee', branchId: 'ymt' }],
    branches: [{ id: 'main' }, { id: 'ymt' }], inventory_items: [{ id: 'item-1' }, { id: 'item-2' }],
    tutor_shifts: [], applications: [], school_course_sessions: [{ id: 'session-1', course_id: 'course-1', main_tutor_id: 'tutor-1', main_tutor_status: 'assigned',
      assistant_tutor_id: null, assistant_tutor_status: 'not_needed', assistant_tutors: [], progress_note: null, progress_photos: ['existing-photo'], is_checked_in: false }],
  };
  hook?: (query: Query, normal: () => any) => any;
  from(table: string) { return new Query(this, table); }
  async execute(query: Query) {
    assert.ok(query.signal instanceof AbortSignal, 'Every database call must carry a deadline');
    this.calls.push(query);
    const normal = () => {
      const rows = this.rows[query.table] ?? [];
      const matches = (row: Row) => query.filters.every(([operator, field, raw]) => {
        const value = ['assistant_tutors', 'progress_photos'].includes(field) && operator === 'eq' ? JSON.parse(raw) : raw;
        if (operator === 'in') return value.includes(row[field]);
        return JSON.stringify(row[field] ?? null) === JSON.stringify(value);
      });
      let selected: Row[];
      if (query.op === 'insert') {
        if (rows.some(row => row.id === query.payload.id)) return { data: null, error: { code: '23505', message: 'private database details' } };
        rows.push(clone(query.payload)); this.rows[query.table] = rows; selected = [rows.at(-1)!];
      } else if (query.op === 'update') {
        selected = rows.filter(matches); selected.forEach(row => Object.assign(row, clone(query.payload)));
      } else {
        selected = rows.filter(matches);
        if (query.orderField) selected.sort((a, b) => String(a[query.orderField]).localeCompare(String(b[query.orderField])));
        selected = selected.slice(query.offset, query.offset + Math.min(query.count, this.maxRows));
      }
      return { data: selected.map(row => Object.fromEntries(query.columns.split(',').map(column => [column, clone(row[column] ?? null)]))), error: null };
    };
    return this.hook ? this.hook(query, normal) : normal();
  }
  get writes() { return this.calls.filter(query => query.op !== 'read'); }
}

test('shift inserts a pending schema-compatible row once and replays after administrator approval', async () => {
  const db = new FakeDatabase(), api = createAgentWrites(db, principal);
  const first = await api.submitShift(shift, requestKey('shift-one'));
  assert.equal(first.confirmed, true); assert.equal(first.replayed, false); assert.equal(first.status, 'pending');
  const row = db.rows.tutor_shifts[0];
  assert.match(row.created_at, /^\d{4}-\d{2}-\d{2}T/); assert.equal(row.approved_start_time, null);
  for (const field of ['requested_work_types', 'approved_work_type', 'reviewed_by']) assert.equal(field in row, false);
  assert.deepEqual(decodeShiftTutorNote(row.tutor_note), { note: shift.note, workTypes: ['teaching', 'misc'] });
  row.status = 'approved'; row.approved_start_time = '10:00'; row.updated_at = '2030-01-01T00:00:00Z';
  db.rows.users[0].full_name = 'Changed display name';
  const replay = await api.submitShift(shift, requestKey('shift-one'));
  assert.equal(replay.id, first.id); assert.equal(replay.status, 'approved'); assert.equal(replay.replayed, true);
  assert.equal(db.writes.length, 1); assert.equal(JSON.stringify(replay).includes('password'), false);
});

test('same shift key with changed business input conflicts; agent and operation namespaces are separate', async () => {
  const db = new FakeDatabase(), api = createAgentWrites(db, principal);
  const first = await api.submitShift(shift, requestKey('same-key'));
  for (const change of [{ note: 'different' }, { workType: 'misc' }, { tutorId: 'tutor-2' }, { branchId: 'ymt' }]) {
    await assert.rejects(api.submitShift({ ...shift, ...change }, requestKey('same-key')), errorCode('IDEMPOTENCY_CONFLICT'));
  }
  const second = await createAgentWrites(db, { ...principal, id: 'another-agent' }).submitShift(shift, requestKey('same-key'));
  const material = await api.createMaterialRequest(request, requestKey('same-key'));
  assert.notEqual(first.id, second.id); assert.notEqual(first.id, material.id); assert.equal(db.rows.tutor_shifts.length, 2);
});

for (const kind of ['lost-after-commit', 'empty-after-commit', 'throw-after-commit'] as const) {
  test(`shift ${kind} requires matching read-back and never sends a second INSERT`, async () => {
    const db = new FakeDatabase();
    db.hook = (query, normal) => {
      const result = normal();
      if (query.op !== 'insert') return result;
      if (kind === 'throw-after-commit') throw new Error('network private detail');
      return kind === 'lost-after-commit' ? { data: null, error: true } : { data: [], error: null };
    };
    const result = await createAgentWrites(db, principal).submitShift(shift, requestKey('lost-key'));
    assert.equal(result.confirmed, true); assert.equal(result.replayed, true, 'read-back cannot claim a fresh creation');
    assert.equal(db.writes.length, 1); assert.equal(db.rows.tutor_shifts.length, 1);
  });
}

test('absent or unreadable result never reports success and never blindly retries INSERT', async () => {
  for (const unreadable of [false, true]) {
    const db = new FakeDatabase(); let attempted = false;
    db.hook = (query, normal) => {
      if (query.op === 'insert') { attempted = true; return { data: null, error: { message: 'server credential detail' } }; }
      if (unreadable && attempted && query.table === 'tutor_shifts') throw new Error('lost GET');
      return normal();
    };
    await assert.rejects(createAgentWrites(db, principal).submitShift(shift, requestKey('unknown-key')), error => {
      assert.ok(errorCode('WRITE_UNCONFIRMED')(error)); assert.equal(String(error).includes('credential'), false); return true;
    });
    assert.equal(db.writes.length, 1); assert.equal(db.rows.tutor_shifts.length, 0);
  }
});

test('racing inserts with the same key converge to one row; different payload is a conflict', async () => {
  const db = new FakeDatabase(), api = createAgentWrites(db, principal);
  db.hook = (query, normal) => {
    if (query.op === 'insert') {
      db.rows.tutor_shifts.push({ ...query.payload, tutor_note: '工作意向：教學\n\ndifferent request' });
    }
    return normal();
  };
  await assert.rejects(api.submitShift(shift, requestKey('racing-key')), errorCode('IDEMPOTENCY_CONFLICT'));
  assert.equal(db.rows.tutor_shifts.length, 1); assert.equal(db.writes.length, 1);
});

test('two simultaneous requests with one key both confirm the same single row', async () => {
  const db = new FakeDatabase(), api = createAgentWrites(db, principal);
  const results = await Promise.all([api.submitShift(shift, requestKey('concurrent-key')), api.submitShift(shift, requestKey('concurrent-key'))]);
  assert.equal(results[0].id, results[1].id); assert.equal(results.every(result => result.confirmed), true);
  assert.equal(db.rows.tutor_shifts.length, 1); assert.ok(db.writes.length <= 2);
});

test('material request uses known exact item IDs, zero confirmed quantities and no stock changes', async () => {
  const db = new FakeDatabase(), api = createAgentWrites(db, principal);
  const body = { ...request, deliveryMethod: '順豐到付', recipientName: 'Fixture Recipient', recipientPhone: '12345678' };
  const result = await api.createMaterialRequest(body, requestKey('material-one'));
  const row = db.rows.applications[0];
  assert.equal(row.status, 'Pending'); assert.equal(row.type, 'Material'); assert.equal(row.items[0].confirmedQty, 0);
  assert.equal(row.referenceId, 'AGENT/fixture-agent/tutor-1'); assert.equal(row.delivery_contact, body.recipientName);
  row.status = 'Completed'; row.items[0].confirmedQty = 3;
  assert.equal((await api.createMaterialRequest(body, requestKey('material-one'))).replayed, true);
  await assert.rejects(api.createMaterialRequest({ ...body, userId: 'tutor-2' }, requestKey('material-one')), errorCode('IDEMPOTENCY_CONFLICT'));
  await assert.rejects(api.createMaterialRequest({ ...body, items: [{ itemId: 'item-1', quantity: 4 }] }, requestKey('material-one')), errorCode('IDEMPOTENCY_CONFLICT'));
  assert.equal(db.writes.length, 1); assert.deepEqual(Object.keys(result).sort(), ['confirmed', 'id', 'replayed', 'status']);
  assert.ok(db.calls.every(query => !['stocks', 'stock_movements', 'distribution_records'].includes(query.table)));
});

test('low server row cap pages the complete requested catalogue under one shared deadline', async () => {
  const db = new FakeDatabase(); db.maxRows = 2;
  db.rows.inventory_items = Array.from({ length: 5 }, (_, index) => ({ id: `item-${index + 1}` }));
  const items = db.rows.inventory_items.map(item => ({ itemId: item.id, quantity: 1 }));
  assert.equal((await createAgentWrites(db, principal).createMaterialRequest({ ...request, items }, requestKey('low-cap'))).confirmed, true);
  const reads = db.calls.filter(query => query.table === 'inventory_items');
  assert.deepEqual(reads.map(query => query.offset), [0, 2, 4]);
  assert.equal(new Set(reads.map(query => query.signal)).size, 1);
  assert.equal(db.rows.applications[0].items.length, 5);
});

test('wrong-ID or malformed single-row responses cannot authorize staff or confirm an existing request', async () => {
  for (const table of ['users', 'branches', 'tutor_shifts']) {
    const db = new FakeDatabase();
    db.hook = (query, normal) => query.op === 'read' && query.table === table
      ? { data: [{ id: 'wrong-id', role: 'tutor', status: 'pending' }], error: null } : normal();
    await assert.rejects(createAgentWrites(db, principal).submitShift(shift, requestKey('wrong-row')), errorCode('DATABASE_UNAVAILABLE'));
    assert.equal(db.writes.length, 0);
  }
});

test('malformed fields, impossible dates, unknown items, wrong scopes and inactive staff stop before writing', async () => {
  const db = new FakeDatabase(), api = createAgentWrites(db, principal);
  const invalidShifts = [{ ...shift, status: 'approved' }, { ...shift, date: '2026-02-30' }, { ...shift, endTime: '08:00' }, { ...shift, workType: 'ADMIN' }];
  for (const body of invalidShifts) await assert.rejects(api.submitShift(body, requestKey('validation')), AgentApiError);
  for (const invalidKey of ['', 'a'.repeat(15), 'a'.repeat(129), 'fixture:key-with-colon', 'fixture.key-with-dot', 'fixture key space']) {
    await assert.rejects(api.submitShift(shift, invalidKey), errorCode('IDEMPOTENCY_KEY_REQUIRED'));
  }
  for (const items of [[{ itemId: 'item-1', quantity: 0 }], [{ itemId: 'item-1', quantity: 1.5 }], [{ itemId: 'item-1', quantity: 1, confirmedQty: 1 }], [{ itemId: 'unknown', quantity: 1 }], [{ itemId: 'item-1', quantity: 1 }, { itemId: 'item-1', quantity: 2 }]]) {
    await assert.rejects(api.createMaterialRequest({ ...request, items }, requestKey('invalid-items')), AgentApiError);
  }
  await assert.rejects(createAgentWrites(db, { ...principal, scopes: [] }).submitShift(shift, requestKey('scope')), errorCode('INSUFFICIENT_SCOPE'));
  await assert.rejects(createAgentWrites(db, { ...principal, userIds: ['tutor-2'] }).submitShift(shift, requestKey('user')), errorCode('USER_NOT_ALLOWED'));
  await assert.rejects(createAgentWrites(db, { ...principal, userIds: ['tutor-1'] }).submitShift({ ...shift, tutorId: ' tutor-1 ' }, requestKey('exact-id')), errorCode('USER_NOT_ALLOWED'));
  await assert.rejects(createAgentWrites(db, { ...principal, branchIds: ['ymt'] }).submitShift(shift, requestKey('branch')), errorCode('BRANCH_NOT_ALLOWED'));
  db.rows.users[0].role = 'resigned'; await assert.rejects(api.submitShift(shift, requestKey('inactive')), errorCode('USER_NOT_ACTIVE'));
  assert.equal(db.writes.length, 0);
});

test('progress replaces exact structured note with CAS and never changes check-in, photos or assignment', async () => {
  const db = new FakeDatabase(), row = db.rows.school_course_sessions[0];
  const old = JSON.stringify({ version: 'multi_session_v1', sessions: [{ title: 'Session 1', note: 'original' }] }); row.progress_note = old;
  const api = createAgentWrites(db, principal);
  await assert.rejects(api.updateProgress(row.id, { tutorId: 'tutor-1', expectedProgressNote: old, progressNote: 'flattened' }), errorCode('PROGRESS_STRUCTURE_CHANGED'));
  const updated = old.replace('original', 'updated');
  const result = await api.updateProgress(row.id, { tutorId: 'tutor-1', expectedProgressNote: old, progressNote: updated });
  assert.equal(result.confirmed, true); assert.equal(row.progress_note, updated); assert.equal(row.is_checked_in, false);
  assert.deepEqual(row.progress_photos, ['existing-photo']); assert.equal(row.main_tutor_id, 'tutor-1');
  assert.deepEqual(db.writes[0].payload, { progress_note: updated });
  for (const field of ['progress_note', 'main_tutor_id', 'main_tutor_status', 'assistant_tutor_id', 'assistant_tutor_status', 'assistant_tutors', 'course_id']) assert.ok(db.writes[0].filters.some(filter => filter[1] === field), field);
  assert.equal((await api.updateProgress(row.id, { tutorId: 'tutor-1', expectedProgressNote: old, progressNote: updated })).replayed, true);
  assert.equal(db.writes.length, 1);
});

for (const change of ['progress', 'main', 'assistant', 'status'] as const) {
  test(`concurrent ${change} change prevents stale progress mutation and returns conflict`, async () => {
    const db = new FakeDatabase(), row = db.rows.school_course_sessions[0];
    db.hook = (query, normal) => {
      if (query.op === 'update') {
        if (change === 'progress') row.progress_note = 'someone else';
        if (change === 'main') row.main_tutor_id = 'tutor-2';
        if (change === 'assistant') row.assistant_tutors = [{ tutor_id: 'tutor-2', status: 'assigned' }];
        if (change === 'status') row.main_tutor_status = 'vacant';
      }
      return normal();
    };
    await assert.rejects(createAgentWrites(db, principal).updateProgress(row.id, { tutorId: 'tutor-1', expectedProgressNote: null, progressNote: 'new' }), errorCode('PROGRESS_CONFLICT'));
    assert.notEqual(row.progress_note, 'new'); assert.equal(db.writes.length, 1);
  });
}

test('progress lost response can be confirmed by exact read-back, but failed/zero writes cannot fake success', async () => {
  for (const mode of ['committed', 'failed', 'zero', 'unreadable'] as const) {
    const db = new FakeDatabase(); let attempted = false;
    db.hook = (query, normal) => {
      if (query.op === 'update') {
        attempted = true;
        if (mode === 'committed') normal();
        return { data: [], error: mode === 'zero' ? null : true };
      }
      if (attempted && mode === 'unreadable' && query.table === 'school_course_sessions') throw new Error('read unavailable');
      return normal();
    };
    const work = createAgentWrites(db, principal).updateProgress('session-1', { tutorId: 'tutor-1', expectedProgressNote: null, progressNote: 'new' });
    if (mode === 'committed') assert.equal((await work).confirmed, true);
    else await assert.rejects(work, errorCode(mode === 'zero' ? 'PROGRESS_CONFLICT' : 'WRITE_UNCONFIRMED'));
    assert.equal(db.writes.length, 1);
  }
});

test('progress requires canonical assigned staff; assistant JSON takes precedence over stale legacy assistant ID', async () => {
  const db = new FakeDatabase(), row = db.rows.school_course_sessions[0], api = createAgentWrites(db, principal);
  row.main_tutor_id = 'someone-else'; row.assistant_tutor_id = 'tutor-1'; row.assistant_tutor_status = 'assigned';
  row.assistant_tutors = [{ tutor_id: 'tutor-2', status: 'assigned' }];
  await assert.rejects(api.updateProgress(row.id, { tutorId: 'tutor-1', expectedProgressNote: null, progressNote: 'new' }), errorCode('NOT_ASSIGNED'));
  assert.equal((await api.updateProgress(row.id, { tutorId: 'tutor-2', expectedProgressNote: null, progressNote: 'assistant report' })).confirmed, true);
  assert.equal(db.writes.length, 1);
});

test('branch-limited progress requires an explicit user in the authorized branch', async () => {
  const db = new FakeDatabase(), body = { tutorId: 'tutor-1', expectedProgressNote: null, progressNote: 'new' };
  await assert.rejects(createAgentWrites(db, { ...principal, branchIds: ['ymt'] }).updateProgress('session-1', body), errorCode('EXPLICIT_USER_SCOPE_REQUIRED'));
  await assert.rejects(createAgentWrites(db, { ...principal, branchIds: ['ymt'], userIds: ['tutor-1'] }).updateProgress('session-1', body), errorCode('STAFF_BRANCH_MISMATCH'));
});

const personal: AgentPrincipal = { ...principal, ownerId: 'tutor-1', userIds: ['tutor-1'], branchIds: ['main'] };
const photoA = 'https://i.ibb.co/fixtureA/lesson-a.jpg';
const photoB = 'https://i.ibb.co.com/fixtureB/lesson-b.png';
const photoC = 'https://i.ibb.co/fixtureC/lesson-c.webp';
const photoBody = (extra: Row = {}) => ({ tutorId: 'tutor-1', expectedProgressNote: null, progressNote: null,
  appendPhotos: [photoA], confirmPublicSharing: true, ...extra });

test('photo-only append preserves null notes, deduplicates new links and confirms the final state', async () => {
  const db = new FakeDatabase(), row = db.rows.school_course_sessions[0]; row.progress_photos = null;
  const api = createAgentWrites(db, personal), body = photoBody({ appendPhotos: [photoA, photoA, photoB] });
  const result = await api.updateProgress(row.id, body);
  assert.deepEqual(result, { id: row.id, progressNote: null, photoCount: 2, confirmed: true, replayed: false });
  assert.deepEqual(row.progress_photos, [photoA, photoB]); assert.equal(row.progress_note, null);
  assert.deepEqual(db.writes[0].payload, { progress_note: null, progress_photos: [photoA, photoB] });
  assert.ok(db.writes[0].filters.some(([op, field, value]) => op === 'is' && field === 'progress_photos' && value === null));
  assert.equal((await api.updateProgress(row.id, body)).replayed, true);
  assert.equal(db.writes.length, 1);
});

test('structured append keeps all section identities, unrelated metadata and legacy photos in one CAS write', async () => {
  const db = new FakeDatabase(), row = db.rows.school_course_sessions[0];
  const original = { version: 'multi_session_v1', customEvidence: 'keep', sessions: [
    { id: 'first', title: '活動一', note: 'first note', photos: ['legacy-inline-photo'], extra: { keep: true } },
    { id: 'second', title: '活動二', note: 'second note', photos: [photoA], attended: true },
  ] };
  row.progress_note = JSON.stringify(original); row.progress_photos = ['existing-global-photo'];
  const desired = clone(original); desired.sessions[1].note = 'updated second note';
  const body = photoBody({ expectedProgressNote: row.progress_note, progressNote: JSON.stringify(desired), sectionIndex: 1, appendPhotos: [photoA, photoB] });
  const api = createAgentWrites(db, personal), result = await api.updateProgress(row.id, body);
  desired.sessions[1].photos = [photoA, photoB];
  assert.deepEqual(JSON.parse(row.progress_note), desired);
  assert.equal(result.progressNote, JSON.stringify(desired)); assert.equal(result.photoCount, 4);
  assert.deepEqual(row.progress_photos, ['existing-global-photo', 'legacy-inline-photo', photoA, photoB]);
  assert.equal(row.is_checked_in, false); assert.equal(row.main_tutor_id, 'tutor-1');
  assert.deepEqual(Object.keys(db.writes[0].payload).sort(), ['progress_note', 'progress_photos']);
  assert.ok(db.writes[0].filters.some(([op, field, value]) => op === 'eq' && field === 'progress_photos' && value === '["existing-global-photo"]'));
  assert.equal((await api.updateProgress(row.id, body)).replayed, true); assert.equal(db.writes.length, 1);
});

test('attachments require personal credentials, explicit public sharing and bounded direct ImgBB URLs', async () => {
  const db = new FakeDatabase(), api = createAgentWrites(db, personal);
  await assert.rejects(createAgentWrites(db, principal).updateProgress('session-1', photoBody()), errorCode('PERSONAL_AGENT_REQUIRED'));
  for (const confirmPublicSharing of [undefined, false]) await assert.rejects(api.updateProgress('session-1', photoBody({ confirmPublicSharing })), errorCode('PUBLIC_SHARING_CONFIRMATION_REQUIRED'));
  for (const appendPhotos of [[], Array(9).fill(photoA), ['https://ibb.co/viewer'], ['https://other.example/a.jpg'], ['http://i.ibb.co/a/b.jpg'], [null], ['https://i.ibb.co/fixture/image.jpg?key=secret']]) {
    await assert.rejects(api.updateProgress('session-1', photoBody({ appendPhotos })), errorCode('INVALID_PHOTOS'));
  }
  await assert.rejects(api.updateProgress('session-1', photoBody({ sectionIndex: 0 })), errorCode('INVALID_SECTION'));
  await assert.rejects(api.updateProgress('session-1', photoBody({ expectedProgressNote: 'old', progressNote: null })), errorCode('INVALID_FIELD'));
  assert.equal(db.writes.length, 0); assert.equal(db.calls.length, 0);
});

test('structured attachment needs an exact section and cannot replace photos or metadata through progressNote', async () => {
  const db = new FakeDatabase(), row = db.rows.school_course_sessions[0], api = createAgentWrites(db, personal);
  const original = { version: 'multi_session_v1', sessions: [{ id: 'keep', title: 'keep title', note: '', photos: [photoA] }] };
  row.progress_note = JSON.stringify(original);
  const body = photoBody({ expectedProgressNote: row.progress_note, progressNote: row.progress_note });
  for (const sectionIndex of [undefined, -1, 1, 0.5, '0']) await assert.rejects(api.updateProgress(row.id, { ...body, sectionIndex }), errorCode('INVALID_SECTION'));
  for (const changes of [{ title: 'changed title' }, { photos: [] }, { id: 'replacement' }]) {
    const changed = { ...original, sessions: [{ ...original.sessions[0], ...changes }] };
    await assert.rejects(api.updateProgress(row.id, { ...body, sectionIndex: 0, progressNote: JSON.stringify(changed) }), errorCode('PROGRESS_STRUCTURE_CHANGED'));
  }
  assert.equal(db.writes.length, 0);
});

for (const change of ['global-photos', 'section-photos', 'assignment'] as const) {
  test(`photo CAS rejects concurrent ${change} without overwriting or reissuing a write`, async () => {
    const db = new FakeDatabase(), row = db.rows.school_course_sessions[0];
    const old = JSON.stringify({ version: 'multi_session_v1', sessions: [{ id: 's', title: 'lesson', note: '', photos: [] }] });
    row.progress_note = old;
    db.hook = (q, normal) => {
      if (q.op === 'update') {
        if (change === 'global-photos') row.progress_photos.push(photoC);
        if (change === 'section-photos') row.progress_note = old.replace('"photos":[]', `"photos":["${photoC}"]`);
        if (change === 'assignment') row.main_tutor_status = 'vacant';
      }
      return normal();
    };
    await assert.rejects(createAgentWrites(db, personal).updateProgress(row.id, photoBody({ expectedProgressNote: old, progressNote: old, sectionIndex: 0 })), errorCode('PROGRESS_CONFLICT'));
    assert.equal(db.writes.length, 1); assert.equal(row.progress_photos.includes(photoA), false);
    if (change === 'global-photos') assert.equal(row.progress_photos.includes(photoC), true);
    if (change === 'section-photos') assert.ok(row.progress_note.includes(photoC));
  });
}

test('attachment readback confirms exact committed photos and never claims incomplete or unreadable outcomes', async () => {
  for (const mode of ['committed', 'missing-photo', 'failed', 'unreadable'] as const) {
    const db = new FakeDatabase(), row = db.rows.school_course_sessions[0]; let attempted = false;
    db.hook = (q, normal) => {
      if (q.op === 'update') {
        attempted = true;
        if (mode === 'committed' || mode === 'missing-photo') normal();
        if (mode === 'missing-photo') row.progress_photos = ['other-new-photo'];
        return { data: null, error: true };
      }
      if (attempted && mode === 'unreadable' && q.table === 'school_course_sessions') throw new Error('private transport details');
      return normal();
    };
    const work = createAgentWrites(db, personal).updateProgress(row.id, photoBody({ progressNote: 'new note' }));
    if (mode === 'committed') { const result = await work; assert.equal(result.confirmed, true); assert.equal(result.replayed, true); assert.equal(result.photoCount, 2); }
    else await assert.rejects(work, errorCode(mode === 'missing-photo' ? 'PROGRESS_CONFLICT' : 'WRITE_UNCONFIRMED'));
    assert.equal(db.writes.length, 1);
  }
});

test('note-only edits preserve null or large inline photos and do not unnecessarily CAS unrelated photos', async () => {
  for (const photos of [null, ['data:image/jpeg;base64,' + 'A'.repeat(70_000)]]) {
    const db = new FakeDatabase(), row = db.rows.school_course_sessions[0]; row.progress_photos = photos;
    const result = await createAgentWrites(db, personal).updateProgress(row.id, { tutorId: 'tutor-1', expectedProgressNote: null, progressNote: 'text edit' });
    assert.equal(result.confirmed, true); assert.deepEqual(row.progress_photos, photos);
    assert.equal(Object.hasOwn(db.writes[0].payload, 'progress_photos'), false);
    assert.equal(db.writes[0].filters.some(([, field]) => field === 'progress_photos'), false);
  }
  const db = new FakeDatabase(), row = db.rows.school_course_sessions[0];
  db.hook = (q, normal) => { if (q.op === 'update') row.progress_photos.push(photoC); return normal(); };
  const result = await createAgentWrites(db, personal).updateProgress(row.id, { tutorId: 'tutor-1', expectedProgressNote: null, progressNote: 'new text' });
  assert.equal(result.photoCount, 2); assert.equal(row.progress_photos.includes(photoC), true);
});

test('malformed stored photos and oversized conditional writes fail before mutation, never discard evidence', async () => {
  for (const photos of [{ url: photoA }, [null], ['']]) {
    const db = new FakeDatabase(), row = db.rows.school_course_sessions[0]; row.progress_photos = photos;
    await assert.rejects(createAgentWrites(db, personal).updateProgress(row.id, photoBody()), errorCode('INVALID_PROGRESS'));
    assert.equal(db.writes.length, 0); assert.deepEqual(row.progress_photos, photos);
  }
  for (const size of [17_000, 70_000]) {
    const db = new FakeDatabase(), row = db.rows.school_course_sessions[0]; row.progress_photos = ['data:image/png;base64,' + 'A'.repeat(size)];
    await assert.rejects(createAgentWrites(db, personal).updateProgress(row.id, photoBody()), errorCode(size > 65_536 ? 'BODY_TOO_LARGE' : 'PROGRESS_CAS_TOO_LARGE'));
    assert.equal(db.writes.length, 0); assert.equal(row.progress_photos.length, 1);
  }
  const db = new FakeDatabase(), row = db.rows.school_course_sessions[0];
  row.progress_note = JSON.stringify({ version: 'multi_session_v1', sessions: [{ note: 'x'.repeat(19_900), photos: [] }] });
  await assert.rejects(createAgentWrites(db, personal).updateProgress(row.id, photoBody({ expectedProgressNote: row.progress_note, progressNote: row.progress_note, appendPhotos: [photoA, photoB], sectionIndex: 0 })), errorCode('PROGRESS_TOO_LARGE'));
  assert.equal(db.writes.length, 0);
});

test('photo upload authorization uses exact personal assignment and scoped metadata without reading progress or photos', async () => {
  const db = new FakeDatabase(), api = createAgentWrites(db, personal);
  assert.deepEqual(await api.authorizePhotoUpload('session-1', 'tutor-1'), { sessionId: 'session-1', tutorId: 'tutor-1', authorized: true });
  const sessionReads = db.calls.filter(q => q.table === 'school_course_sessions');
  assert.equal(sessionReads.length, 1); assert.doesNotMatch(sessionReads[0].columns, /progress_note|progress_photos|rate|password/);
  await assert.rejects(createAgentWrites(db, principal).authorizePhotoUpload('session-1', 'tutor-1'), errorCode('PERSONAL_AGENT_REQUIRED'));
  await assert.rejects(createAgentWrites(db, { ...personal, scopes: [] }).authorizePhotoUpload('session-1', 'tutor-1'), errorCode('INSUFFICIENT_SCOPE'));
  await assert.rejects(api.authorizePhotoUpload('session-1', 'tutor-2'), errorCode('USER_NOT_ALLOWED'));
  await assert.rejects(createAgentWrites(db, { ...personal, branchIds: ['ymt'] }).authorizePhotoUpload('session-1', 'tutor-1'), errorCode('STAFF_BRANCH_MISMATCH'));
  db.rows.school_course_sessions[0].main_tutor_status = 'vacant';
  await assert.rejects(api.authorizePhotoUpload('session-1', 'tutor-1'), errorCode('NOT_ASSIGNED'));
  assert.equal(db.writes.length, 0);
});
