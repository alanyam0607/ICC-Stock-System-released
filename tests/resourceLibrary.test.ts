import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { transformSync } from 'esbuild';

const source = readFileSync(new URL('../pages/ResourceLibrary.tsx', import.meta.url), 'utf8');
const parsed = ts.createSourceFile('ResourceLibrary.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
function callbacks(names: string[], values: any) {
  const found = new Map<string, string>();
  const visit = (node: ts.Node) => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && names.includes(node.name.text) && node.initializer) {
      found.set(node.name.text, node.initializer.getText(parsed));
    }
    ts.forEachChild(node, visit);
  };
  visit(parsed);
  for (const name of names) assert.ok(found.has(name), `Actual callback ${name} exists`);
  const code = names.map(name => `const ${name} = ${found.get(name)}; globalThis.${name} = ${name};`).join('\n');
  vm.runInNewContext(transformSync(code, { loader: 'tsx', format: 'cjs' }).code, values);
  return values;
}
const row = { id: 'fixture-file', name: 'Fictional guide', type: 'file', parentId: null, url: 'https://example.com/guide', createdAt: '2026-12-01T02:00:00Z', createdBy: 'Fixture', allowedBranches: [], allowedRoles: [], sortOrder: 0 };
const db = { id: row.id, name: row.name, type: row.type, parent_id: null, url: row.url, created_at: row.createdAt, created_by: row.createdBy, sort_order: 0 };
function harness(extra: any = {}) {
  let resources: any[] = [row]; const notices: any[] = []; const flags: any[] = [];
  const values: any = {
    resources, isMaster: true, dbConnected: true, mutationLock: { current: false }, readSequence: { current: 0 }, readInFlight: { current: null },
    setWriting: (value: any) => flags.push(value),
    setResources: (value: any) => { resources = typeof value === 'function' ? value(resources) : value; },
    notify: (...value: any[]) => notices.push(value), handleSupabaseError: (error: any, notify: any) => notify(error.message || 'failed', 'error'),
    ...extra
  };
  return { values, notices, flags, state: () => resources };
}

test('actual save callback waits for confirmed rows and never modifies resources on rejection', async () => {
  let finish!: (result: any) => void;
  const h = harness({ safeSupabaseInsert: () => new Promise(resolve => { finish = resolve; }) });
  const api = callbacks(['resourceFromDB', 'withResourceMutation', 'saveResource'], h.values);
  const pending = api.saveResource({ ...row, id: 'new-file' });
  assert.equal(h.state().length, 1); assert.deepEqual(h.flags, [true]);
  finish({ error: { message: 'unconfirmed' } });
  assert.equal(await pending, false); assert.equal(h.state().length, 1); assert.equal(h.notices[0][1], 'error');
  h.values.safeSupabaseInsert = async () => ({ data: [{ ...db, id: 'new-file' }], error: null });
  assert.equal(await api.saveResource({ ...row, id: 'new-file' }), true);
  assert.equal(h.state().length, 2);
});

test('actual mutation guard prevents concurrent submissions and denies unavailable initial read', async () => {
  let finish!: (result: any) => void; let writes = 0;
  const h = harness({ safeSupabaseInsert: () => { writes++; return new Promise(resolve => { finish = resolve; }); } });
  const api = callbacks(['resourceFromDB', 'withResourceMutation', 'saveResource'], h.values);
  const first = api.saveResource(row);
  assert.equal(await api.saveResource(row), false); assert.equal(writes, 1);
  finish({ error: { message: 'unknown' } }); await first;
  h.values.dbConnected = false;
  assert.equal(await api.saveResource(row), false); assert.equal(writes, 1);
});

test('actual create handlers preserve input, open form and stable original id/timestamp after failure', async () => {
  for (const kind of ['Folder', 'File']) {
    const submitted: any[] = []; const changes: any[] = [];
    const values: any = { isMaster: true, notify() {}, currentFolderId: null, newFolderName: 'Fixture', newFileName: 'Fixture',
      newFileUrl: 'https://example.com/file', newFileNotes: 'fixture', newFileType: 'pdf',
      user: { username: 'fixture' }, selectedBranches: [], selectedRoles: [], sortOrderValue: 0,
      draftIdentity: { current: {} }, crypto: { randomUUID: () => 'fixed-fixture-id' }, getNowTimestamp: () => '2026-12-01T02:00:00Z',
      saveResource: async (value: any) => { submitted.push(value); return false; },
      setNewFolderName: (value: any) => changes.push(value), setIsFolderModalOpen: (value: any) => changes.push(value),
      setNewFileName: (value: any) => changes.push(value), setNewFileUrl: (value: any) => changes.push(value),
      setNewFileNotes: (value: any) => changes.push(value), setNewFileType: (value: any) => changes.push(value), setIsFileModalOpen: (value: any) => changes.push(value)
    };
    const api = callbacks([`handleCreate${kind}`], values);
    await api[`handleCreate${kind}`]({ preventDefault() {} });
    values.getNowTimestamp = () => '2026-12-01T03:00:00Z';
    await api[`handleCreate${kind}`]({ preventDefault() {} });
    assert.equal(changes.length, 0); assert.equal(submitted[0].id, submitted[1].id); assert.equal(submitted[0].createdAt, submitted[1].createdAt);
  }
});

test('actual edit submit preserves modal and editing row when update fails', async () => {
  const changes: any[] = []; const notices: any[] = [];
  const api = callbacks(['handleUpdateResourceSubmit'], { isMaster: true, editingResource: row, editName: 'Changed', editUrl: row.url,
    editFileType: 'pdf', editNotes: '', selectedBranches: [], selectedRoles: [], sortOrderValue: 0,
    updateResource: async () => false, notify: (...args: any[]) => notices.push(args),
    setEditingResource: (value: any) => changes.push(value), setIsEditModalOpen: (value: any) => changes.push(value) });
  await api.handleUpdateResourceSubmit({ preventDefault() {} });
  assert.equal(changes.length, 0); assert.equal(notices.length, 0);
});

test('recursive delete removes confirmed child only and reports partial failure without claiming total success', async () => {
  const child = { ...row, id: 'child', parentId: 'parent' }; const parent = { ...row, id: 'parent', type: 'folder' };
  const calls: string[] = [];
  const h = harness({ resources: [parent, child], safeSupabaseDelete: async (_table: string, _key: string, id: string) => {
    calls.push(id); return id === 'child' ? { data: [{ id }], error: null } : { error: { message: 'unknown parent deletion' } };
  } });
  h.values.setResources = (value: any) => { h.values.resources = value(h.values.resources); };
  const api = callbacks(['withResourceMutation', 'deleteResourceRecursive'], h.values);
  assert.equal(await api.deleteResourceRecursive('parent'), false);
  assert.deepEqual(calls, ['child', 'parent']); assert.equal(h.values.resources.length, 1); assert.equal(h.values.resources[0].id, 'parent');
  assert.ok(h.notices.some(item => item[0].includes('部分項目'))); assert.ok(h.notices.every(item => item[1] !== 'success'));
});

test('actual GET failure preserves confirmed state; success with [] clears it; parallel refreshes coalesce', async () => {
  let finish!: (result: any) => void; let reads = 0; const errors: string[] = []; const loaded: boolean[] = [];
  const h = harness({ useCallback: (fn: any) => fn, setLoading() {}, setDbConnected() {}, setHasLoaded: (value: boolean) => loaded.push(value),
    setReadError: (value: string) => errors.push(value), fetchAllSupabaseRows: () => { reads++; return new Promise(resolve => { finish = resolve; }); } });
  const api = callbacks(['resourceFromDB', 'fetchResources'], h.values);
  const first = api.fetchResources(); const second = api.fetchResources(false);
  assert.equal(reads, 1); assert.equal(first, second);
  finish({ data: [], error: { message: 'read failed' } }); await first;
  assert.equal(h.state().length, 1); assert.equal(loaded.length, 0); assert.ok(errors[0]);
  const next = api.fetchResources(); finish({ data: [], error: null }); await next;
  assert.equal(h.state().length, 0); assert.equal(loaded[0], true); assert.equal(errors.at(-1), '');
});

test('a GET started before a mutation cannot overwrite its confirmed local merge', async () => {
  let finish!: (result: any) => void;
  const h = harness({ useCallback: (fn: any) => fn, setLoading() {}, setDbConnected() {}, setHasLoaded() {}, setReadError() {},
    fetchAllSupabaseRows: () => new Promise(resolve => { finish = resolve; }) });
  const api = callbacks(['resourceFromDB', 'fetchResources'], h.values);
  const pending = api.fetchResources();
  h.values.readSequence.current++; h.values.setResources([{ ...row, name: 'Confirmed changed title' }]);
  finish({ data: [db], error: null }); await pending;
  assert.equal(h.state()[0].name, 'Confirmed changed title');
});

test('resource workspace has manual refresh lifecycle and no Realtime, broadcasts or business localStorage writes', () => {
  assert.doesNotMatch(source, /supabase\.channel|\.subscribe\(|triggerRealtimeBroadcast|localStorage\.(setItem|getItem)/);
  assert.match(source, /addEventListener\('icc-page-refresh'/); assert.match(source, /removeEventListener\('icc-page-refresh'/);
  assert.match(source, /if \(!await deleteResourceRecursive\(target.id\)\) return false/);
});
