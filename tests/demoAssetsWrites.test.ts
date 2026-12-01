import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
import { transformSync } from 'esbuild';

const source = fs.readFileSync(new URL('../pages/DemoAssets.tsx', import.meta.url), 'utf8');
const tree = ts.createSourceFile('DemoAssets.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
const names = ['mapAssetToDB', 'recordAssetLog', 'persistAssetAction', 'performAddAsset', 'handleAddAsset',
  'runAssetMutation', 'performUpdateAssetInline', 'performBatchReturnSelected', 'performBatchLocationUpdate',
  'handleDeleteAsset', 'handleUpdateAssetInline', 'handleBatchReturnSelected', 'executeBatchLocationUpdate'];
const parts: string[] = [];
function walk(node: ts.Node) {
  if (ts.isVariableDeclaration(node) && names.includes(node.name.getText(tree))) parts.push(`const ${node.getText(tree)};`);
  ts.forEachChild(node, walk);
}
walk(tree);
const code = transformSync(parts.join('\n') + `\nglobalThis.handlers = {${names.join(',')}};`, { loader: 'tsx', target: 'es2022' }).code;
const copy = (value: any) => JSON.parse(JSON.stringify(value));
const event = { preventDefault() {} };
function fixture() {
  let seq = 0;
  const calls: Array<{ operation: string; table: string; payload: any }> = [], notices: Array<{ message: string; type: string }> = [], cached: any[] = [];
  let response = async (_operation: string, _table: string, payload: any): Promise<any> => ({ data: Array.isArray(payload) ? payload : [payload], error: null });
  const write = async (operation: string, table: string, payload: any) => {
    calls.push({ operation, table, payload: copy(payload) }); return response(operation, table, payload);
  };
  const assets = ['A', 'B'].map((code, index) => ({ id: `asset-${index}`, code, name: code, branchId: 'main', status: 'available', currentLocation: 'School', notes: '', type: 'laptop' }));
  const sandbox: any = {
    crypto: { randomUUID: () => `fixed-${++seq}` }, console: { warn() {}, error() {} },
    assets, logs: [], user: { username: 'Tutor', id: 'tutor-1' }, branch: { id: 'main', name: 'Main' },
    selectedViewBranchId: 'main', selectedReturnIds: ['asset-0', 'asset-1'], editingAsset: assets[0],
    formCode: 'NEW', formName: 'New asset', formType: 'laptop', formKitItemId: 'kit', formConvertFromStock: false,
    formBrand: 'Brand', formModel: 'Model', formSerialNumber: '', formNotes: 'Preserve input', formQrCode: '',
    formLocationSelect: 'Main', formLocationCustom: '', formStatus: 'available', formExpectedReturnDate: '',
    items: [{ id: 'kit', name: 'Kit' }], stocks: [{ branchId: 'main', itemId: 'kit', quantity: 5 }],
    batchCodesInput: 'A B', scannedCodes: [], batchNewLocation: 'New School', batchStatusUpdate: 'none',
    batchNotesUpdate: 'Preserve batch input', batchExpectedReturnDate: '', scanning: false,
    isAssetForSelectedBranch: (branchId: string) => branchId === 'main',
    safeSupabaseInsert: (table: string, payload: any) => write('insert', table, payload),
    safeSupabaseUpdate: (table: string, payload: any) => write('update', table, payload),
    safeSupabaseDelete: (table: string, _column: string, id: string) => write('delete', table, { id }),
    supabase: { from(table: string) {
      const query: any = { update(payload: any) { query.payload = payload; return query; },
        eq() { return query; }, select() { return query; },
        then(resolve: any, reject: any) { return write('stock-cas', table, query.payload).then(resolve, reject); } };
      return query;
    } },
    recordMovement: (payload: any) => write('movement', 'stock_movements', payload).then(result => { if (result.error) throw result.error; }),
    notify: (message: string, type: string) => notices.push({ message, type }),
    handleSupabaseError: (error: any, notify: any) => notify(error.message || 'Failed', 'error'),
    getNowTimestamp: () => '2026-12-01T01:00:00Z',
    saveLocalStorageAssets: (data: any) => cached.push(copy(data)),
    CustomEvent: class { constructor(public type: string) {} }, window: { dispatchEvent() {} },
    loadAssets: async () => {}, stopCameraScanner: async () => {},
  };
  for (const match of code.matchAll(/\b(\w+Ref)\.current/g)) sandbox[match[1]] = { current: false };
  for (const name of new Set(code.match(/\bset[A-Z]\w*(?=\()/g))) sandbox[name] = (value: any) => {
    const key = name.charAt(3).toLowerCase() + name.slice(4);
    sandbox[key] = typeof value === 'function' ? value(sandbox[key]) : value;
  };
  vm.createContext(sandbox); vm.runInContext(code, sandbox);
  return { sandbox, calls, notices, cached, handlers: sandbox.handlers,
    respond: (callback: typeof response) => { response = callback; } };
}

test('asset persistence failure does not publish local success or alter the edit form', async () => {
  const f = fixture(); f.respond(async () => ({ error: { message: '57014' }, data: null }));
  const before = copy(f.sandbox.assets);
  assert.equal(await f.handlers.handleUpdateAssetInline({ ...f.sandbox.assets[0], currentLocation: 'Changed' }), false);
  assert.deepEqual(copy(f.sandbox.assets), before); assert.equal(f.cached.length, 0);
  assert.equal(f.sandbox.editingAsset.id, 'asset-0'); assert.equal(f.calls.length, 1);
  assert.equal(f.notices.some(notice => notice.type === 'success'), false);
});

test('rapid add clicks share the synchronous guard and an unconfirmed insert cannot be blindly resubmitted', async () => {
  const f = fixture(); let complete!: (value: any) => void;
  f.respond(async () => new Promise(resolve => { complete = resolve; }));
  const first = f.handlers.handleAddAsset(event); await Promise.resolve();
  await f.handlers.handleAddAsset(event); assert.equal(f.calls.length, 1);
  complete({ error: { message: 'connection lost' }, data: null }); await first;
  await f.handlers.handleAddAsset(event); assert.equal(f.calls.length, 1);
  assert.equal(f.sandbox.formCode, 'NEW'); assert.equal(f.sandbox.addNeedsReviewRef.current, true);
  assert.equal(f.notices.some(notice => notice.type === 'success'), false);
});

test('confirmed stock deduction followed by a ledger failure stops before creating an asset and blocks repeat deduction', async () => {
  const f = fixture(); f.sandbox.formType = 'kit'; f.sandbox.formConvertFromStock = true;
  f.respond(async (_operation, table, payload) => table === 'stock_movements'
    ? { error: { message: 'ledger failed' }, data: null } : { error: null, data: [payload] });
  await f.handlers.handleAddAsset(event);
  assert.deepEqual(f.calls.map(call => call.table), ['stocks', 'stock_movements']);
  assert.equal(f.sandbox.stockConvertedRef.current, true); assert.equal(f.sandbox.addNeedsReviewRef.current, true);
  await f.handlers.handleAddAsset(event); assert.equal(f.calls.length, 2);
  assert.equal(f.sandbox.formCode, 'NEW'); assert.equal(f.notices.some(notice => notice.type === 'success'), false);
});

test('an asset saved before its log fails remains visible but the form is retained and no full success is announced', async () => {
  const f = fixture(); f.respond(async (_operation, table, payload) => table === 'demo_asset_logs'
    ? { error: { message: 'log not confirmed' }, data: null } : { error: null, data: payload });
  await f.handlers.handleAddAsset(event);
  assert.equal(f.sandbox.assets.length, 3); assert.equal(f.sandbox.logs.length, 0);
  assert.equal(f.sandbox.formCode, 'NEW'); assert.equal(f.sandbox.addNeedsReviewRef.current, true);
  assert.equal(f.notices.some(notice => notice.type === 'success'), false);
});

test('batch return stops on a later failed row, preserves selections and only publishes confirmed rows', async () => {
  const f = fixture(); f.respond(async (_operation, table, payload) => table === 'demo_assets' && payload.id === 'asset-1'
    ? { error: { message: 'second update failed' }, data: null } : { error: null, data: [payload] });
  await f.handlers.handleBatchReturnSelected();
  assert.equal(f.sandbox.assets[0].currentLocation, 'Main'); assert.equal(f.sandbox.assets[1].currentLocation, 'School');
  assert.equal(f.sandbox.selectedReturnIds.length, 2); assert.equal(f.calls.length, 3);
  assert.equal(f.notices.some(notice => notice.type === 'success'), false);
});

test('batch location failure keeps typed codes and notes and never publishes a failed row', async () => {
  const f = fixture(); f.respond(async () => ({ error: { message: 'update failed' }, data: null }));
  await f.handlers.executeBatchLocationUpdate();
  assert.equal(f.calls.length, 1); assert.equal(f.sandbox.batchCodesInput, 'A B');
  assert.equal(f.sandbox.batchNotesUpdate, 'Preserve batch input'); assert.equal(f.sandbox.assets[0].currentLocation, 'School');
  assert.equal(f.notices.some(notice => notice.type === 'success'), false);
});

test('inline and batch mutations reject rapid duplicate clicks and prevent an add while a write is in flight', async () => {
  for (const name of ['handleUpdateAssetInline', 'handleBatchReturnSelected', 'executeBatchLocationUpdate']) {
    const f = fixture(); let complete!: (value: any) => void;
    f.respond(async () => new Promise(resolve => { complete = resolve; }));
    const input = { ...f.sandbox.assets[0], currentLocation: 'Changed' };
    const first = f.handlers[name](input); await Promise.resolve();
    assert.equal(await f.handlers[name](input), false, name);
    await f.handlers.handleAddAsset(event);
    assert.equal(f.calls.length, 1, name);
    complete({ error: { message: 'not confirmed' }, data: null }); await first;
    assert.equal(f.sandbox.mutationBusyRef.current, false, name);
    assert.equal(f.notices.some(notice => notice.type === 'success'), false, name);
  }
});
