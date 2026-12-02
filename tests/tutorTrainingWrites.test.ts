import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { transformSync } from 'esbuild';
const source = readFileSync(new URL('../pages/TutorTraining.tsx', import.meta.url), 'utf8');
const parsed = ts.createSourceFile('TutorTraining.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
function callbacks(names: string[], context: any) {
  const found = new Map<string, string>();
  const visit = (node: ts.Node) => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && names.includes(node.name.text) && node.initializer) found.set(node.name.text, node.initializer.getText(parsed));
    ts.forEachChild(node, visit);
  };
  visit(parsed);
  for (const name of names) assert.ok(found.has(name));
  const code = names.map(name => `const ${name} = ${found.get(name)}; globalThis.${name} = ${name};`).join('\n');
  vm.runInNewContext(transformSync(code, { loader: 'tsx', format: 'cjs' }).code, context);
  return context;
}

test('actual module failure preserves form and fixed id/timestamp; no success or local cache mutation', async () => {
  const notifications: any[] = [], writes: any[] = [], changes: any[] = [];
  const context: any = { canManage: true, isMaster: true, moduleForm: { title: 'Fixture', videoUrl: '', description: 'fixture', allowedRoles: [], allowedBranches: [] },
    editingModule: null, modules: [], questions: [], submissions: [], user: { username: 'fixture' },
    pendingWriteIds: { current: {} }, crypto: { randomUUID: () => 'fixture-id' }, getNowTimestamp: () => '2026-12-01T02:00:00Z',
    serializeDescriptionPayload: (value: any) => value,
    safeSupabaseInsert: async (_table: string, payload: any) => { writes.push(payload); return { error: { message: 'unconfirmed' } }; },
    notify: (...args: any[]) => notifications.push(args), handleSupabaseError: (error: any, notify: any) => notify(error.message, 'error'),
    setModules: (value: any) => changes.push(value), setIsModuleModalOpen: (value: any) => changes.push(value),
    setEditingModule: (value: any) => changes.push(value), setModuleForm: (value: any) => changes.push(value)
  };
  const api = callbacks(['getWriteIdentity', 'handleSaveModule'], context);
  await api.handleSaveModule({ preventDefault() {} });
  context.getNowTimestamp = () => '2026-12-01T03:00:00Z';
  await api.handleSaveModule({ preventDefault() {} });
  assert.equal(changes.length, 0); assert.ok(notifications.every(row => row[1] === 'error'));
  assert.equal(writes[0][0].id, writes[1][0].id); assert.equal(writes[0][0].created_at, writes[1][0].created_at);
});

test('actual quiz failure retains answers and selected module; retry keeps same submission identity', async () => {
  const writes: any[] = [], changes: any[] = [];
  const context: any = { selectedModule: { id: 'module-fixture' }, questions: [{ id: 'q', moduleId: 'module-fixture', type: 'mc' }],
    traineeAnswers: { q: 'answer' }, checkTraineeAnswer: () => true, user: { id: 'fixture-user' }, submissions: [],
    pendingWriteIds: { current: {} }, crypto: { randomUUID: () => 'fixture-id' }, getNowTimestamp: () => '2026-12-01T02:00:00Z',
    safeSupabaseInsert: async (_table: string, payload: any) => { writes.push(payload); return { error: { message: 'unconfirmed' } }; },
    notify() {}, handleSupabaseError() {}, setSubmissions: (value: any) => changes.push(value), setSelectedModule: (value: any) => changes.push(value),
    setActiveVideoIndex: (value: any) => changes.push(value), setTraineeAnswers: (value: any) => changes.push(value), setCheckedAnswers: (value: any) => changes.push(value)
  };
  const api = callbacks(['getWriteIdentity', 'handleSubmitQuiz'], context);
  await api.handleSubmitQuiz(); await api.handleSubmitQuiz();
  assert.equal(changes.length, 0); assert.equal(writes[0][0].id, writes[1][0].id); assert.equal(writes[0][0].submitted_at, writes[1][0].submitted_at);
});

test('empty children are confirmed by GET and do not block a legitimate module delete', async () => {
  const deleted: any[] = [];
  const context: any = { fetchAllSupabaseRows: async () => ({ data: [], error: null }),
    safeSupabaseDelete: async (...args: any[]) => { deleted.push(args); return { data: [{ id: 'module-fixture' }], error: null }; },
    canManage: true, isMaster: true, modules: [{ id: 'module-fixture' }], questions: [], submissions: [],
    setModules() {}, setQuestions() {}, setSubmissions() {}, notify() {}, handleSupabaseError() {}, showModal: (config: any) => { context.modal = config; } };
  const api = callbacks(['deleteTrainingChildren', 'handleDeleteModule'], context);
  await api.handleDeleteModule('module-fixture', 'Fixture'); await context.modal.onConfirm();
  assert.deepEqual(deleted, [['tutor_training_modules', 'id', 'module-fixture']]);
});

test('bulk child delete retains module_id filter and refuses incomplete id confirmation or failed preflight', async () => {
  const calls: any[] = [];
  const context: any = { fetchAllSupabaseRows: async () => ({ data: [{ id: 'q1' }, { id: 'q2' }], error: null }),
    safeSupabaseDelete: async (...args: any[]) => { calls.push(args); return { data: [{ id: 'q1' }], error: null }; } };
  const api = callbacks(['deleteTrainingChildren'], context);
  await assert.rejects(api.deleteTrainingChildren('tutor_training_questions', 'module-fixture'), /部分子項目/);
  assert.deepEqual(calls, [['tutor_training_questions', 'module_id', 'module-fixture']]);
  context.fetchAllSupabaseRows = async () => ({ data: [], error: Error('read failed') });
  await assert.rejects(api.deleteTrainingChildren('tutor_training_questions', 'module-fixture'), /read failed/);
  assert.equal(calls.length, 1);
});

test('failed module deletion after confirmed child changes reports partial outcome without clearing UI or claiming success', async () => {
  const notices: any[] = [], changes: any[] = [];
  const context: any = { canManage: true, isMaster: true, deleteTrainingChildren: async () => 1,
    safeSupabaseDelete: async () => ({ error: { message: 'unconfirmed module delete' } }),
    modules: [], questions: [], submissions: [], setModules: (x: any) => changes.push(x), setQuestions: (x: any) => changes.push(x), setSubmissions: (x: any) => changes.push(x),
    notify: (...args: any[]) => notices.push(args), handleSupabaseError: (error: any, notify: any) => notify(error.message, 'error'),
    showModal: (config: any) => { context.modal = config; } };
  const api = callbacks(['handleDeleteModule'], context);
  await api.handleDeleteModule('module-fixture', 'Fixture'); await context.modal.onConfirm();
  assert.equal(changes.length, 0); assert.ok(notices.some(row => row[0].includes('部分題目'))); assert.ok(notices.every(row => row[1] === 'error'));
});

test('all training business mutations use confirmed helpers with no Realtime or local persistence', () => {
  assert.doesNotMatch(source, /supabase\s*\.from|\.channel\(|localStorage\.setItem|syncToLocalStorage/);
  assert.match(source, /safeSupabaseUpdate\('tutor_training_submissions', updData, 'id'/);
  assert.match(source, /safeSupabaseDelete\('tutor_training_questions', 'id'/);
});
