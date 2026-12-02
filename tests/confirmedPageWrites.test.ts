import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
import { transformSync } from 'esbuild';
import { encodeShiftTutorNote, decodeShiftTutorNote, encodeAdminNoteWithWorkType, decodeAdminNoteAndWorkType } from '../lib/tutorShiftNotes';
import { decodeClaimNotes, toDatabaseClaimPayload, isPhysicalClaim } from '../lib/expenseClaimMetadata';

function callback(file: string, name: string, context: Record<string, any>) {
  const text = fs.readFileSync(new URL(`../${file}.tsx`, import.meta.url), 'utf8');
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  let code = '';
  const visit = (node: ts.Node) => {
    if (ts.isVariableDeclaration(node) && node.name.getText(source) === name) code = `const ${node.getText(source)};`;
    if (ts.isFunctionDeclaration(node) && node.name?.text === name) code = node.getText(source).replace(/^export /, '');
    ts.forEachChild(node, visit);
  };
  visit(source); assert.ok(code, `Missing actual callback ${file}:${name}`);
  const sandbox: any = { console: { log() {}, warn() {}, error() {} }, useCallback: (fn: any) => fn,
    claimScope: 'test', claimScopeRef: { current: 'test' }, claimReadVersion: { current: 0 }, shiftReadVersion: { current: 0 }, ...context };
  vm.createContext(sandbox);
  vm.runInContext(transformSync(code + `\nglobalThis.run = ${name};`, { loader: 'tsx' }).code, sandbox);
  return sandbox;
}
const claim = { id: 'fixture-claim', claimNumber: 'CLM-fixture', title: 'fixture supplies', applicantId: 'self', applicantName: 'Fixture',
  amount: 42, status: 'pending', notes: 'original note', isPhysical: true, physicalReceiptReceived: false };
function fixture() {
  const notices: any[] = [], changes: string[] = []; let dialog: any, writes = 0;
  const fail = async () => { writes++; return { success: false, data: null, error: new Error('fixture POST rejected') }; };
  const ctx: any = {
    decodeClaimNotes, toDatabaseClaimPayload, isPhysicalClaim, currentUser: { id: 'self', username: 'fixture', fullName: 'Fixture', branchId: 'main' },
    user: { id: 'self', username: 'fixture', fullName: 'Fixture', branchId: 'main' }, UserRole: { TUTOR: 'tutor' },
    isMaster: true, isMasterOrAdmin: true, isPrivilegedUser: true, claims: [claim], selectedClaim: claim,
    getNowTimestamp: () => '2026-12-01T01:00:00Z', generateClaimNumber: () => 'CLM-fixture-new', formatClaimAmount: String,
    safeSupabaseUpdate: fail, safeSupabaseInsert: fail, safeSupabaseUpsert: fail, executeWithServerResubmit: fail,
    submitApplicationWithServerRetry: fail, updateApplicationWithServerRetry: fail,
    syncShiftToSupabase: fail, deleteShiftFromSupabase: fail,
    setClaims: () => changes.push('claims'), saveLocalClaims: () => changes.push('cache'), setSelectedClaim: () => changes.push('selected'),
    setApplications: () => changes.push('applications'), setRequestBasket: () => changes.push('basket'),
    saveShiftsState: () => changes.push('shifts'), setIsReviewModalOpen: () => changes.push('review-close'), setReviewShift: () => changes.push('review-reset'),
    setIsSubmitModalOpen: () => changes.push('form-close'), resetForm: () => changes.push('form-reset'), setSubmittedSuccessClaim: () => changes.push('submitted'),
    setSubmitting() {}, setIsProcessing() {}, notify: (message: string, type: string) => notices.push({ message, type }),
    addNotification: (message: string, type: string) => notices.push({ message, type }), handleSupabaseError: () => true,
    showModal: (value: any) => { dialog = value; },
    formTitle: 'fixture expense', formAmount: '42', receiptUrl: 'data:image/png;base64,fixture', formIsPhysical: true,
    formNotes: 'keep this draft', formBranchId: 'main', formCategory: '教材雜費', paymentMethod: 'fps_phone', paymentAccountInfo: 'fixture',
    editingClaim: null, branch: { id: 'main' }, requestBasket: [{ itemId: 'fixture-item', name: 'Fixture', qty: 2 }],
    recipientName: '', recipientPhone: '', deliveryMethod: 'GOGOVAN', activeSubTab: 'Account', typeLabel: '帳號',
    onTqukPreFill: null, applications: [], checkDuplicateTQUKApp: () => null, mapApplication: (item: any) => item,
  };
  return { ctx, notices, changes, get dialog() { return dialog; }, get writes() { return writes; } };
}

for (const name of ['handleToggleClaimReceiptType', 'handleTogglePhysicalReceiptReceived', 'handleApproveClaim', 'handleRejectClaim', 'handleDeleteClaim']) {
  test(`ExpenseClaims ${name}: rejected write keeps claims/cache/detail and confirmation input`, async () => {
    const f = fixture(), c = callback('pages/ExpenseClaims', name, f.ctx);
    await c.run(claim);
    if (f.dialog) assert.equal(await f.dialog.onConfirm({ reason: 'keep rejection reason' }), false);
    assert.equal(f.writes, 1); assert.deepEqual(f.changes, []);
    assert.ok(f.notices.some(n => n.type === 'error')); assert.ok(!f.notices.some(n => n.type === 'success'));
  });
}
for (const editing of [false, true]) {
  test(`ExpenseClaims ${editing ? 'edit' : 'submit'} failure retains form and never publishes a claim`, async () => {
    const f = fixture(); f.ctx.editingClaim = editing ? claim : null;
    await callback('pages/ExpenseClaims', 'handleSubmitClaim', f.ctx).run({ preventDefault() {} });
    assert.equal(f.writes, 1); assert.deepEqual(f.changes, []); assert.equal(f.notices.at(-1).type, 'error');
  });
}
test('Expense demo batch is one confirmed write and never appends after failure', async () => {
  const f = fixture(); await callback('pages/ExpenseClaims', 'handleSeedDemoClaims', f.ctx).run();
  assert.equal(f.writes, 1); assert.deepEqual(f.changes, []); assert.equal(f.notices.at(-1).type, 'error');
});
for (const [page, name] of [['Applications', 'handleSubmitApplication'], ['AccountApps', 'handleSubmitApplication'], ['PartsApps', 'handleSubmitApplication'], ['TQUKApps', 'handleSubmit']]) {
  test(`${page} rejected submit keeps basket and confirmation open without local success`, async () => {
    const f = fixture(); callback(`pages/${page}`, name, f.ctx).run();
    assert.ok(f.dialog); assert.equal(await f.dialog.onConfirm(), false);
    assert.equal(f.writes, 1); assert.deepEqual(f.changes, []); assert.ok(!f.notices.some(n => n.type === 'success'));
  });
}
test('Tutor review rejection retains review fields and existing roster', async () => {
  const f = fixture(); Object.assign(f.ctx, { reviewShift: { id: 'shift', tutorName: 'Fixture', shiftDate: '2026-12-01' },
    reviewAction: 'approved', approvedStartTime: '09:00', approvedEndTime: '12:00', reviewApprovedWorkType: 'teaching', adminNote: 'preserve draft', shifts: [] });
  await callback('pages/TutorShifts', 'handleSaveReview', f.ctx).run();
  assert.equal(f.writes, 1); assert.deepEqual(f.changes, []); assert.equal(f.notices.at(-1).type, 'error');
});
test('Attendance rejected punch keeps scanned user/input; confirmed punch uses server-generated IDs', async () => {
  const f = fixture(); Object.assign(f.ctx, { scannedUser: { userId: 'self', username: 'Fixture', currentStatus: 'OUT' },
    isProcessing: false, isProcessingRef: { current: false }, isSplitMode: false, lunchDeduction: 0,
    setLogs: () => f.changes.push('logs'), resetUI: () => f.changes.push('reset') });
  const c = callback('pages/Attendance', 'handleAttendance', f.ctx); await c.run('上課');
  assert.equal(f.writes, 1); assert.deepEqual(f.changes, []); assert.equal(c.isProcessingRef.current, false);
  const confirmed = [{ id: 'server-id', user_id: 'self', type: 'IN' }]; let visible: any[] = [];
  c.executeWithServerResubmit = async () => ({ success: true, data: confirmed }); c.setLogs = (update: any) => { visible = update([]); };
  await c.run('上課'); assert.equal(visible[0].id, 'server-id'); assert.deepEqual(f.changes, ['reset']);
});
test('legacy queue reader exposes corruption and read failure without mutating or dropping the original bytes', () => {
  for (const raw of ['{broken', '{"wrong":"shape"}']) {
    const c = callback('components/SyncStatusBanner', 'readLegacyQueue', { LEGACY_QUEUE_KEY: 'fixture' });
    const result = c.run({ getItem: () => raw }); assert.equal(result.raw, raw); assert.ok(result.error);
  }
  const c = callback('components/SyncStatusBanner', 'readLegacyQueue', { LEGACY_QUEUE_KEY: 'fixture' });
  assert.ok(c.run({ getItem: () => { throw new Error('storage denied'); } }).error);
  assert.equal(c.run({ getItem: () => '[{"status":"failed"},{"status":"pending"}]' }).count, 2);
});
test('receipt metadata round-trips losslessly through the existing notes column, including false/null corrections', () => {
  const payload = { title: 'Fixture', amount: 0, status: 'pending', notes: 'Original note', claim_number: 'CLM-1', is_physical: false,
    receipt_type: 'electronic', physical_receipt_received: false, physical_receipt_received_at: null, physical_receipt_received_by: null };
  const db = toDatabaseClaimPayload(payload, { isPhysical: true, physicalReceiptReceived: true });
  assert.equal(db.amount, 0); assert.equal(db.status, 'pending'); assert.ok(!('is_physical' in db));
  const decoded = decodeClaimNotes(db.notes); assert.equal(decoded.notes, 'Original note');
  for (const key of Object.keys(payload).filter(k => !(k in db))) assert.deepEqual(decoded.metadata[key], payload[key]);
});

test('Expense GET failure retains visible records and successful empty GET never resurrects local claims', async () => {
  let visible: any[] = [claim], error: string | null = null;
  const c = callback('pages/ExpenseClaims', 'loadData', {
    decodeClaimNotes, isPhysicalClaim, UserRole: { TUTOR: 'tutor' },
    setLoading() {}, setIsSyncing() {}, setClaimReadError: (value: string | null) => { error = value; },
    setClaims: (value: any[]) => { visible = value; }, saveLocalClaims() {},
    localStorage: { getItem: () => { throw new Error('Legacy cache must not be read as truth'); } },
    fetchAllSupabaseRows: async () => ({ data: null, error: new Error('fixture read failure') }),
  });
  await c.run(); assert.equal(visible[0], claim); assert.ok(error);
  c.fetchAllSupabaseRows = async () => ({ data: [], error: null });
  await c.run(); assert.equal(visible.length, 0); assert.equal(error, null);
});

test('Tutor shifts failed GET retains roster; confirmed empty GET survives unavailable local cache', async () => {
  let visible: any[] = [{ id: 'confirmed-shift' }], error: string | null = null;
  let reply: any = { data: null, error: new Error('fixture read failure') };
  const query: any = { select() { return query; }, order: async () => reply };
  const c = callback('pages/TutorShifts', 'loadShifts', {
    STORAGE_KEY: 'fixture', supabase: { from: () => query }, setLoading() {},
    setShifts: (value: any[]) => { visible = value; }, setShiftReadError: (value: string | null) => { error = value; },
    localStorage: { getItem() { throw new Error('Must not read local-only roster'); }, setItem() { throw new Error('cache full'); } },
  });
  await c.run(); assert.equal(visible[0].id, 'confirmed-shift'); assert.ok(error);
  reply = { data: [], error: null }; await c.run(); assert.equal(visible.length, 0); assert.equal(error, null);
});

test('requested shift work types and full note round-trip through existing tutor_note, including native prefixes', () => {
  const note = '工作意向：教學\n\nuser text\n末行  ';
  for (const types of [['teaching'], ['misc'], ['teaching', 'misc']] as ('teaching' | 'misc')[][]) {
    const decoded = decodeShiftTutorNote(encodeShiftTutorNote(note, types));
    assert.equal(decoded.note, note); assert.deepEqual(decoded.workTypes, types);
  }
  assert.equal(decodeShiftTutorNote('legacy note').workTypes, undefined);
  assert.equal(encodeShiftTutorNote('legacy note', []), 'legacy note');
  assert.deepEqual(decodeShiftTutorNote('工作意向：雜務\r\n\r\n原備註'), { note: '原備註', workTypes: ['misc'] });
});

test('approved shift type, reviewer and exact note round-trip through existing admin_note with legacy compatibility', () => {
  const note = '  Original\n[APPROVED_WORK_TYPE:teaching] is part of this new note\n尾行  ';
  for (const type of ['teaching', 'misc', 'both'] as const) {
    const encoded = encodeAdminNoteWithWorkType(note, type, { reviewedBy: 'fixture-reviewer', reviewedAt: '2026-12-01T03:00:00Z' });
    assert.equal(encoded.match(/\[APPROVED_WORK_TYPE:(teaching|misc|both)\]/)?.[1], type, 'older clients can still read the approved type');
    assert.deepEqual(decodeAdminNoteAndWorkType(encoded), { adminNote: note, approvedWorkType: type, reviewedBy: 'fixture-reviewer', reviewedAt: '2026-12-01T03:00:00Z' });
  }
  assert.deepEqual(decodeAdminNoteAndWorkType('[APPROVED_WORK_TYPE:misc] 舊備註'), { approvedWorkType: 'misc', adminNote: '舊備註' });
  assert.equal(decodeAdminNoteAndWorkType('unknown legacy note').approvedWorkType, undefined);
  assert.equal(decodeAdminNoteAndWorkType('note\n[ICC_SHIFT_ADMIN_META_V1]{broken').adminNote, 'note\n[ICC_SHIFT_ADMIN_META_V1]{broken');
});

test('actual shift write and read retain approval facts without any unsupported deployed columns', async () => {
  const f = fixture(); let sent: any;
  Object.assign(f.ctx, { encodeShiftTutorNote, encodeAdminNoteWithWorkType, parseRequestedWorkTypes: (value: any) => value,
    executeWithServerResubmit: async ({ payload }: any) => { sent = payload; return { success: true }; } });
  const shift = { id: 'fixture-shift', tutorId: 'self', tutorName: 'Fixture', branchId: 'main', shiftDate: '2026-12-02',
    availableStartTime: '09:00', availableEndTime: '12:00', approvedStartTime: '09:30', approvedEndTime: '11:30',
    requestedWorkTypes: ['teaching', 'misc'], approvedWorkType: 'misc', status: 'approved', tutorNote: 'draft', adminNote: 'review note', reviewedBy: 'Master', reviewedAt: '2026-12-01T03:00:00Z' };
  assert.equal((await callback('pages/TutorShifts', 'syncShiftToSupabase', f.ctx).run(shift)).success, true);
  for (const field of ['approved_work_type', 'requested_work_types', 'reviewed_by', 'reviewed_at']) assert.equal(field in sent, false, field);
  let visible: any[] = [];
  const query: any = { select() { return query; }, order: async () => ({ data: [sent], error: null }) };
  await callback('pages/TutorShifts', 'loadShifts', { STORAGE_KEY: 'fixture', supabase: { from: () => query },
    decodeShiftTutorNote, decodeAdminNoteAndWorkType, parseRequestedWorkTypes: (value: any) => value,
    setLoading() {}, setShiftReadError() {}, setShifts: (rows: any[]) => { visible = rows; }, localStorage: { setItem() {} } }).run();
  assert.equal(visible[0].approvedWorkType, 'misc'); assert.equal(visible[0].reviewedBy, 'Master');
  assert.equal(visible[0].reviewedAt, shift.reviewedAt); assert.equal(visible[0].adminNote, 'review note');
  assert.deepEqual(visible[0].requestedWorkTypes, ['teaching', 'misc']);
});

for (const [page, table, callbackName, refName, stateName, errorName] of [
  ['ExpenseClaims', 'expense_claims', 'loadData', 'claimReadVersion', 'setClaims', 'setClaimReadError'],
  ['TutorShifts', 'tutor_shifts', 'loadShifts', 'shiftReadVersion', 'setShifts', 'setShiftReadError'],
]) {
  test(`${page}: a late pre-write GET cannot overwrite confirmed state or clear the read error`, async () => {
    let resolve!: (value: any) => void;
    const pending = new Promise(done => { resolve = done; });
    const ref = { current: 0 }; let changed = 0;
    const query: any = { select() { return query; }, order: () => pending };
    const context: any = { [refName]: ref, setLoading() {}, setIsSyncing() {},
      [stateName]: () => { changed++; }, [errorName]: () => { changed++; },
      fetchAllSupabaseRows: () => pending, supabase: { from: () => query } };
    const request = callback(`pages/${page}`, callbackName, context).run();
    const onWrite = callback(`pages/${page}`, 'handleConfirmedWrite', context).run;
    onWrite({ detail: { table: 'unrelated' } }); assert.equal(ref.current, 1);
    onWrite({ detail: { table } }); assert.equal(ref.current, 2);
    resolve({ data: [], error: null }); await request;
    assert.equal(changed, 0);
  });
}

test('Payroll failed expense GET keeps the entire previous snapshot; confirmed empty does not restore cached claims', async () => {
  const previous = { courses: ['old-course'], sessions: ['old-session'], logs: ['old-log'], claims: [claim] };
  const state: any = { ...previous, error: null, scope: null }; let fail = true;
  const replies: any = { school_courses: [{ id: 'server-course' }], school_course_sessions: [{ id: 'server-session' }], attendance_logs: [{ id: 'server-log' }], expense_claims: [] };
  const c = callback('pages/PayrollAudit', 'loadMonthData', {
    canAccess: true, selectedMonth: '2026-12', auditScope: 'fixture-scope', auditScopeRef: { current: 'fixture-scope' }, auditReadVersion: { current: 0 },
    decodeClaimNotes, setLoading() {}, notify() {}, setAuditReadError: (value: any) => { state.error = value; },
    setConfirmedAuditScope: (value: any) => { state.scope = value; },
    setDbSchoolCourses: (value: any) => { state.courses = value; }, setDbSchoolSessions: (value: any) => { state.sessions = value; },
    setDbAttendanceLogs: (value: any) => { state.logs = value; }, setDbExpenseClaims: (value: any) => { state.claims = value; },
    localStorage: { getItem() { throw new Error('Legacy cache must never enter payroll'); } },
    fetchAllSupabaseRows: async (table: string) => ({ data: replies[table], error: table === 'expense_claims' && fail ? new Error('503') : null }),
  });
  await c.run(); assert.ok(state.error); assert.equal(state.scope, null);
  for (const key of ['courses', 'sessions', 'logs', 'claims']) assert.equal(state[key], previous[key]);
  fail = false; await c.run(); assert.equal(state.error, null); assert.equal(state.scope, 'fixture-scope');
  assert.equal(state.courses[0].id, 'server-course'); assert.equal(state.claims.length, 0);
  replies.expense_claims = [toDatabaseClaimPayload({ id: 'server-claim', notes: 'clean note', claim_number: 'CLM-42', is_physical: false })];
  await c.run(); assert.equal(state.claims[0].notes, 'clean note'); assert.equal(state.claims[0].claim_number, 'CLM-42');
});
