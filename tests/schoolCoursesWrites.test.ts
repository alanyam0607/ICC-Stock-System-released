import { firstCheckIn, lessonClaimEdit, lessonLeaveEdit } from '../lib/portalLessonEdits';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
import { transformSync } from 'esbuild';
import { deleteSchoolRows } from '../lib/schoolCourseMutation';

// Actual page handlers, extracted without importing the live Supabase singleton.
const source = fs.readFileSync(new URL('../pages/SchoolCourses.tsx', import.meta.url), 'utf8');
const tree = ts.createSourceFile('SchoolCourses.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
const names = ['allowSchoolWrite', 'generateSessionDates', 'handleSaveCourse', 'handleDeleteCourse',
  'handleRequestLeave', 'handleAssignTutorDirectly', 'handlePushToPublicPool', 'handleClaimSession',
  'handleAddSessionAssistantSlot', 'handleRemoveSessionAssistantSlot', 'handleUpdateSessionSalary',
  'handleRescheduleSession', 'handleDeleteSingleSession', 'handleSaveCheckIn'];
function extract(selected: readonly string[]) {
  const parts: string[] = [];
  function walk(node: ts.Node) {
    if (ts.isFunctionDeclaration(node) && node.name?.text === 'getAssistantTutors') parts.push(node.getText(tree).replace(/^export /, ''));
    if (ts.isVariableDeclaration(node) && selected.includes(node.name.getText(tree))) parts.push(`const ${node.getText(tree)};`);
    ts.forEachChild(node, walk);
  }
  walk(tree);
  return transformSync(parts.join('\n') + `\nglobalThis.handlers = {${selected.join(',')}};`, { loader: 'tsx', target: 'es2022' }).code;
}
const code = extract(names);
const copy = (value: any) => JSON.parse(JSON.stringify(value));
const event = { preventDefault() {} };
function fixture(realLoader = false) {
  const activeCode = realLoader ? extract([...names, 'loadData']) : code;
  const session = { id: 'session-1', course_id: 'course-1', course_name: 'Course', session_date: '2026-12-01',
    start_time: '09:00', end_time: '10:00', base_duration: 1, main_tutor_id: 'tutor-1', main_tutor_rate: 100,
    assistant_tutors: [{ id: 'assistant-1', tutor_id: 'tutor-2', status: 'assigned', rate: 80, rate_tiers: [{ hours: 1, rate: 80 }] }] };
  const notices: Array<{ message: string; type: string }> = [], calls: any[] = [], local: any[] = [];
  let mutationResult: any = { error: { code: '57014', message: 'Not confirmed' }, data: null };
  let writeOverride: ((operation: string, table: string, payload: any) => any) | undefined;
  let modal: any = null, closed = 0, reloads = 0;
  const write = async (operation: string, table: string, payload: any) => {
    calls.push({ operation, table, payload: copy(payload) });
    return writeOverride ? writeOverride(operation, table, payload) : mutationResult;
  };
  const sandbox: any = {
    navigator: { onLine: true }, console: { error() {}, warn() {} },
    isUsingOffline: false, hasLoadedData: true, isSubmittingCheckIn: false,
    isUploadingPhoto: false, photoBatch: { current: null }, checkInSaving: { current: false },
    user: { id: 'tutor-1', username: 'Tutor' }, tutorUsers: [{ id: 'tutor-3', fullName: 'New Tutor' }],
    sessions: [session], courses: [{ id: 'course-1', course_name: 'Course' }], selectedSession: session,
    firstCheckIn, lessonClaimEdit, lessonLeaveEdit, checkInSession: session, checkInSubSessions: [{ title: 'Session 1', note: 'Keep this draft', photos: ['photo'] }],
    editingCourseId: null, courseSaveIdRef: { current: null }, readVersionRef: { current: 0 }, courseName: 'New Course',
    useCallback: (callback: any) => callback,
    startDate: '2026-12-01', endDate: '2026-12-01', recurrence: 'single', selectedWeekdays: [], selectedSpecificDates: [],
    startTime: '09:00', endTime: '10:00', baseDuration: 1, mealBreakDuration: 0,
    assistantTutorsList: [], mainTutorId: 'tutor-1', mainTutorRate: 100, mainTutorHourSubsidy: 0,
    mainTutorRateSubsidy: 0, mainTutorExtraSubsidy: 0, mainTutorSubsidyReason: '', useMainTieredRate: false, mainRateTiers: [],
    safeSupabaseUpdate: (table: string, payload: any) => write('update', table, payload),
    safeSupabaseInsert: (table: string, payload: any) => write('insert', table, payload),
    safeSupabaseUpsert: (table: string, payload: any) => write('upsert', table, payload),
    deleteSchoolRows,
    supabase: { from(table: string) {
      const query: any = { delete() { return query; }, eq(column: string, value: string) { query.column = column; query.value = value; return query; },
        select(columns: string) { assert.equal(columns, 'id'); return query; },
        then(resolve: any, reject: any) { return write('delete', table, { [query.column]: query.value }).then(resolve, reject); } };
      return query;
    } },
    notify: (message: string, type: string) => notices.push({ message, type }),
    handleSupabaseError: (error: any, notify: any) => notify(error.message || 'Error', 'error'),
    showModal: (value: any) => { modal = value; },
    saveLocalCourses: (value: any) => local.push(['courses', copy(value)]),
    saveLocalSessions: (value: any) => local.push(['sessions', copy(value)]),
    loadData: () => { reloads++; return Promise.resolve(true); }, closeForm: () => { closed++; },
    openWhatsappModalForSession: () => { throw new Error('must not share an unconfirmed assignment'); },
    calculateTutorPayment: () => ({ total: 100 }), getNowTimestamp: () => '2026-12-01T01:00:00.000Z',
    setTimeout: (callback: () => void) => { callback(); return 1; },
  };
  const state: Record<string, any> = {};
  for (const name of new Set(activeCode.match(/\bset[A-Z]\w*(?=\()/g))) sandbox[name] = (value: any) => {
    const key = name.charAt(3).toLowerCase() + name.slice(4);
    state[key] = typeof value === 'function' ? value(sandbox[key]) : value;
    sandbox[key] = state[key];
  };
  vm.createContext(sandbox); vm.runInContext(activeCode, sandbox);
  return { sandbox, state, session, calls, local, notices, handlers: sandbox.handlers,
    confirm: () => modal.onConfirm(), result: (value: any) => { mutationResult = value; },
    override: (callback: typeof writeOverride) => { writeOverride = callback; },
    get closed() { return closed; }, get reloads() { return reloads; } };
}

const operations: Array<[string, (f: ReturnType<typeof fixture>) => Promise<any>]> = [
  ['save course', f => f.handlers.handleSaveCourse(event)],
  ['delete course', async f => { f.handlers.handleDeleteCourse('course-1'); return f.confirm(); }],
  ['request leave', async f => { await f.handlers.handleRequestLeave(f.session, false); return f.confirm(); }],
  ['assign assistant', f => f.handlers.handleAssignTutorDirectly(f.session, 'assistant', 'tutor-3')],
  ['public pool', f => f.handlers.handlePushToPublicPool(f.session, 'assistant')],
  ['claim session', async f => { await f.handlers.handleClaimSession(f.session, 'assistant'); return f.confirm(); }],
  ['add assistant', f => f.handlers.handleAddSessionAssistantSlot(f.session)],
  ['remove assistant', f => f.handlers.handleRemoveSessionAssistantSlot(f.session, 0)],
  ['salary', f => f.handlers.handleUpdateSessionSalary(f.session, 'assistant', 0, { rate: 200 })],
  ['reschedule', f => f.handlers.handleRescheduleSession(f.session, '2026-12-02', '10:00', '11:00', 1)],
  ['delete session', async f => { await f.handlers.handleDeleteSingleSession(f.session); return f.confirm(); }],
  ['progress', f => f.handlers.handleSaveCheckIn(event)],
];

test('all twelve database mutation paths refuse offline writes without changing confirmed data or closing drafts', async () => {
  for (const [name, perform] of operations) {
    const f = fixture(); f.sandbox.isUsingOffline = true; const before = copy(f.session);
    await perform(f);
    assert.equal(f.calls.length, 0, name); assert.deepEqual(f.local, [], name);
    assert.deepEqual(f.session, before, name); assert.equal(f.closed, 0, name);
    assert.equal(f.notices.some(notice => notice.type === 'success'), false, name);
  }
});

test('failed writes keep forms, selected sessions and nested assistant data intact on all twelve paths', async () => {
  for (const [name, perform] of operations) {
    const f = fixture(), before = copy(f.session); await perform(f);
    assert.equal(f.calls.length, 1, name); assert.deepEqual(f.local, [], name);
    assert.deepEqual(f.session, before, name); assert.equal(f.closed, 0, name);
    assert.equal(f.sandbox.selectedSession, f.session, name);
    assert.notEqual(f.state.isCheckInModalOpen, false, name);
    assert.equal(f.notices.some(notice => notice.type === 'success'), false, name);
    assert.equal(f.state.loading, false, name);
  }
});

test('salary changes and progress only publish after a confirmed write, preserving intentional zero values', async () => {
  const f = fixture(); f.result({ data: [{ id: 'session-1' }], error: null });
  assert.equal(await f.handlers.handleUpdateSessionSalary(f.session, 'assistant', 0, { rate: 0 }), true);
  assert.equal(f.sandbox.sessions[0].assistant_tutors[0].rate, 0);
  assert.equal(f.session.assistant_tutors[0].rate, 80, 'the prior confirmed object is not mutated');
  assert.equal(f.notices.filter(notice => notice.type === 'success').length, 1);
  const checkIn = fixture(); checkIn.result({ data: [{ id: 'session-1' }], error: null });
  await checkIn.handlers.handleSaveCheckIn(event);
  assert.equal(checkIn.calls.length, 1); assert.equal(checkIn.state.isCheckInModalOpen, false);
  assert.equal(checkIn.sandbox.sessions[0].progress_note, 'Keep this draft');
});

test('course deletion/replacement stops before parent write when child deletion fails', async () => {
  for (const edit of [false, true]) {
    const f = fixture(); f.sandbox.editingCourseId = edit ? 'course-1' : null;
    if (edit) await f.handlers.handleSaveCourse(event);
    else { f.handlers.handleDeleteCourse('course-1'); assert.equal(await f.confirm(), false); }
    assert.deepEqual(f.calls.map(call => [call.operation, call.table]), [['delete', 'school_course_sessions']]);
    assert.equal(f.closed, 0);
  }
});

test('partial course creation retains the form and fixed course ID, blocks retry until a confirming reload', async () => {
  const f = fixture(); f.override((_operation, table) => table === 'school_courses'
    ? { data: [{ id: 'course' }], error: null } : { error: { message: 'sessions failed' } });
  assert.equal(await f.handlers.handleSaveCourse(event), false);
  assert.equal(f.calls.length, 2); const fixedId = f.calls[0].payload.id;
  assert.equal(f.sandbox.courseSaveIdRef.current, fixedId);
  assert.equal(f.sandbox.isUsingOffline, true); assert.equal(f.closed, 0); assert.deepEqual(f.local, []);
  await f.handlers.handleSaveCourse(event); assert.equal(f.calls.length, 2);
  f.sandbox.isUsingOffline = false;
  await f.handlers.handleSaveCourse(event); assert.equal(f.calls[2].payload.id, fixedId);
});

test('specific-date courses preserve every chosen session date without sending a nonexistent course column', async () => {
  const f = fixture(); f.sandbox.recurrence = 'specific_dates';
  f.sandbox.selectedSpecificDates = ['2026-12-03', '2026-12-01'];
  f.override((_operation, table, payload) => {
    if (table === 'school_courses') {
      assert.equal(Object.hasOwn(payload, 'specific_dates'), false);
      assert.equal(Object.hasOwn(payload, 'custom_dates'), false);
      assert.equal(payload.recurrence, 'specific_dates');
    }
    return { data: Array.isArray(payload) ? payload : [payload], error: null };
  });
  await f.handlers.handleSaveCourse(event);
  assert.deepEqual(f.calls[1].payload.map((row: any) => row.session_date), ['2026-12-01', '2026-12-03']);
  assert.equal(f.closed, 1); assert.equal(f.notices.some(notice => notice.type === 'success'), true);
});

test('clearing main or assistant assignments sends explicit null through JSON instead of dropping the old stored ID', async () => {
  const main = fixture(); await main.handlers.handleAssignTutorDirectly(main.session, 'main', '');
  assert.equal(main.calls[0].payload.main_tutor_id, null);
  const assistant = fixture(); await assistant.handlers.handleAssignTutorDirectly(assistant.session, 'assistant', 'none');
  assert.equal(assistant.calls[0].payload.assistant_tutor_id, null);
  assert.equal(assistant.calls[0].payload.assistant_tutors[0].tutor_id, null);
  const pool = fixture(); await pool.handlers.handlePushToPublicPool(pool.session, 'main');
  assert.equal(pool.calls[0].payload.main_tutor_id, null);
  const removed = fixture(); await removed.handlers.handleRemoveSessionAssistantSlot(removed.session, 0);
  assert.equal(removed.calls[0].payload.assistant_tutor_id, null);
  assert.equal(removed.calls[0].payload.assistant_tutor_status, 'not_needed');
});

test('delete response must confirm the requested single row; child list may be legitimately empty', async () => {
  const f = fixture(); f.result({ data: [], error: null });
  await assert.rejects(deleteSchoolRows(f.sandbox.supabase, 'school_courses', 'id', 'course-1'), /未能確認/);
  await deleteSchoolRows(f.sandbox.supabase, 'school_course_sessions', 'course_id', 'course-1');
  f.result({ data: null, error: null });
  await assert.rejects(deleteSchoolRows(f.sandbox.supabase, 'school_course_sessions', 'course_id', 'course-1'), /未能確認/);
});

test('page has no Realtime subscription or offline-local success path and salary forms wait for server confirmation', () => {
  assert.equal(source.includes("supabase.channel('school-courses-live-sync')"), false);
  assert.equal(source.includes('if (!isUsingOffline)'), false);
  assert.match(source, /if \(await handleUpdateSessionSalary\(selectedSession, 'main'/);
  assert.match(source, /if \(await handleUpdateSessionSalary\(selectedSession, 'assistant'/);
  assert.match(source, /if \(!hasLoadedData\) return/);
});

test('actual complete loader keeps a confirmed snapshot on refresh failure and rejects late older reads', async () => {
  const code = extract(['loadData']);
  const state: any = { courses: ['confirmed-course'], sessions: ['confirmed-session'], hasLoadedData: true };
  let results: any[] = [{ data: [], error: null }, { data: [], error: { message: 'read failed' } }];
  const sandbox: any = { useCallback: (callback: any) => callback, readVersionRef: { current: 0 }, console: { error() {} },
    fetchAllSupabaseRows: () => Promise.resolve(results.shift()), notify() {}, saveLocalCourses() {}, saveLocalSessions() {} };
  for (const name of new Set(code.match(/\bset[A-Z]\w*(?=\()/g))) sandbox[name] = (value: any) => { state[name.charAt(3).toLowerCase() + name.slice(4)] = value; };
  vm.createContext(sandbox); vm.runInContext(code, sandbox);
  assert.equal(await sandbox.handlers.loadData(), false);
  assert.deepEqual(state.courses, ['confirmed-course']); assert.deepEqual(state.sessions, ['confirmed-session']);
  assert.equal(state.hasLoadedData, true); assert.equal(state.isUsingOffline, true);
  results = [{ data: [], error: null }, { data: [], error: null }];
  assert.equal(await sandbox.handlers.loadData(), true); assert.equal(state.courses.length, 0); assert.equal(state.hasLoadedData, true);
  const old = sandbox.handlers.loadData(); sandbox.readVersionRef.current++;
  assert.equal(await old, false); assert.equal(state.isUsingOffline, false);
});

test('a pre-write refresh cannot clear the partial-course-save review state when its response arrives late', async () => {
  const f = fixture(true), replies: Array<(value: any) => void> = [];
  f.sandbox.fetchAllSupabaseRows = () => new Promise(resolve => { replies.push(resolve); });
  const old = f.handlers.loadData(true); assert.equal(replies.length, 2);
  await f.handlers.handleSaveCourse(event);
  const reviewMessage = f.sandbox.loadError;
  assert.equal(f.sandbox.isUsingOffline, true); assert.ok(reviewMessage);
  replies.forEach(resolve => resolve({ data: [], error: null }));
  assert.equal(await old, false);
  assert.equal(f.sandbox.isUsingOffline, true); assert.equal(f.sandbox.loadError, reviewMessage);
  assert.equal(f.sandbox.courses.length, 1); assert.equal(f.sandbox.loading, false);
});

test('a refresh begun during a course write cannot clear that write failure when it arrives afterward', async () => {
  const f = fixture(true), replies: Array<(value: any) => void> = [];
  let finishWrite!: (value: any) => void;
  f.override(() => new Promise(resolve => { finishWrite = resolve; }));
  f.sandbox.fetchAllSupabaseRows = () => new Promise(resolve => { replies.push(resolve); });
  const writing = f.handlers.handleSaveCourse(event);
  const reading = f.handlers.loadData(false);
  finishWrite({ error: { message: 'unknown outcome' }, data: null }); await writing;
  const warning = f.sandbox.loadError;
  replies.forEach(resolve => resolve({ data: [], error: null }));
  assert.equal(await reading, false); assert.equal(f.sandbox.isUsingOffline, true);
  assert.equal(f.sandbox.loadError, warning);
});

test('pending leave stays visible to the assigned tutor and Master, without opening a private class', () => {
  const filters = extract(['filteredSessions', 'leaveRequestsSessions']);
  const pending = { main_tutor_id: 'teacher', main_tutor_status: 'leave_requested',
    assistant_tutors: [{ id: 'slot', tutor_id: 'assistant', status: 'assigned' }] };
  const sessions = [
    { id: 'private', ...pending }, { id: 'public', ...pending, is_public_pool: true },
    { id: 'vacancy', ...pending, assistant_tutors: [{ id: 'open', tutor_id: null, status: 'vacant' }] },
    { id: 'assistant-leave', ...pending, main_tutor_status: 'assigned',
      assistant_tutors: [{ id: 'slot', tutor_id: 'assistant', status: 'leave_requested' }] },
  ];
  function visible(user: string, tutorViewScope: string) {
    const scope: any = { sessions, user, tutorViewScope, isMaster: user === 'master', selectedTutorFilter: 'all',
      useMemo: (f: () => unknown) => f(), isUserMatch: (id: string, who: string) => id === who };
    vm.runInNewContext(filters, scope);
    if (user === 'master') assert.equal(scope.handlers.leaveRequestsSessions.length, 4);
    return copy(scope.handlers.filteredSessions).map((s: {id:string}) => s.id);
  }
  assert.deepEqual(visible('other', 'all'), ['public', 'vacancy']);
  assert.deepEqual(visible('other', 'pool'), ['public', 'vacancy']);
  assert.deepEqual(visible('assistant', 'mine'), ['private', 'public', 'assistant-leave']);
  assert.equal(visible('teacher', 'mine').length, 4);
  assert.equal(visible('master', 'all').length, 4);
});
