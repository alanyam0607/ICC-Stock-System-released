import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { transformSync } from 'esbuild';
import { createPortalLoadCoordinator } from '../lib/portalLoadCoordinator';
import { scopeStockMovementQuery } from '../lib/stockMovementAccess';
import { readCompleteTable } from '../lib/completeTableRead';
import { runRequestBatch } from '../lib/requestBatch';
import { getPortalDataPlan, type PortalDataTable } from '../lib/portalDataPlan';
import { UserRole } from '../types';
import { mapPortalUser } from '../lib/portalSessionClient';

// Execute the actual App callback and its mount/logout lifecycle, without importing
// its production Supabase singleton, starting React, or issuing network requests.
const source = fs.readFileSync(new URL('../App.tsx', import.meta.url), 'utf8');
function between(start: string, end: string) {
  const from = source.indexOf(start), to = source.indexOf(end, from);
  assert.ok(from >= 0 && to > from, `App extraction markers: ${start}`);
  return source.slice(from, to);
}
const code = transformSync([
  between('  const loadData = useCallback(', '\n  // Only the active page'),
  between('  // Only the active page', '\n  useEffect(() => {\n    let refreshTimer'),
  between('  const clearAuthenticatedData = useCallback(', '\n  const acceptPortalUser'),
  between('  const handleLogout = async () => {', '\n  const navGroups:'),
  'globalThis.refresh = loadData; globalThis.logout = handleLogout;',
].join('\n'), { loader: 'tsx', target: 'es2022' }).code;
const turn = () => new Promise<void>(resolve => setImmediate(resolve));
const snapshot = (value: any) => JSON.parse(JSON.stringify(value));
const tableNames = ['branches', 'users', 'inventory_items', 'applications', 'distribution_records',
  'stock_movements', 'competitions', 'competition_registrations', 'attendance_logs', 'announcements', 'stocks'];
function makeRows() {
  const data: Record<string, any[]> = Object.fromEntries(tableNames.map(table => [table, [{ id: `${table}-1` }]]));
  data.users = [{ id: 'user-1', username: 'Master', role: UserRole.MASTER, branchId: 'main' }];
  data.branches = [{ id: 'main', name: 'Main' }, { id: 'other', name: 'Other' }];
  data.inventory_items = [{ id: 'book', name: 'Book', sort_order: 0 }];
  data.applications = ['Material', 'Account', 'TQUK', 'Part'].map((type, index) => ({ id: `app-${index}`, type, createdAt: '2026-12-01' }));
  data.announcements = [{ id: 'latest', content: 'Confirmed announcement' }];
  data.stocks = [{ branch_id: 'main', item_id: 'book', quantity: 7, min_threshold: 0, is_threshold_enabled: false }];
  return data;
}
function fixture(options: { cap?: number; tables?: PortalDataTable[] } = {}) {
  let now = 0, inFlight = 0, peak = 0, hold = false;
  const rows = makeRows();
  const calls: Array<{ table: string; from: number; to: number; orders: string[]; signal?: AbortSignal }> = [];
  const held: Array<() => void> = [];
  const published: string[] = [], notices: Array<{ message: string; type: string }> = [];
  const dispatched: string[] = [];
  const state: Record<string, any> = { currentUser: { id: 'user-1', username: 'Master', role: UserRole.MASTER, branchId: 'main' }, isLoading: true, isSyncing: false };
  const coordinator = createPortalLoadCoordinator({ now: () => now, random: () => 0 });
  let fail: ((table: string, from: number) => unknown) | null = null;
  let mount!: () => () => void;
  const database = { from(table: string) {
    let from = 0, to = 999, signal: AbortSignal | undefined, single = false;
    const orders: string[] = [];
    const query: any = {
      select() { return query; },
      eq(column: string, value: string) { assert.equal(table, 'announcements'); assert.equal(column, 'id'); assert.equal(value, 'latest'); return query; },
      order(column: string, options: any) { assert.equal(options.ascending, true); orders.push(column); return query; },
      range(start: number, end: number) { from = start; to = end; return query; },
      abortSignal(value: AbortSignal) { signal = value; return query; },
      maybeSingle() { single = true; return query; },
      then(resolve: any, reject: any) {
        const perform = async () => {
          calls.push({ table, from, to, orders: [...orders], signal });
          inFlight++; peak = Math.max(peak, inFlight);
          const error = fail?.(table, from) ?? null;
          const sorted = [...rows[table]].sort((a, b) => {
            for (const key of orders) { const delta = String(a[key]).localeCompare(String(b[key])); if (delta) return delta; }
            return 0;
          });
          const data = single ? sorted[0] ?? null : sorted.slice(from, Math.min(to + 1, from + (options.cap ?? 1000)));
          const result = { data: snapshot(data), error };
          try {
            // A transport always yields; otherwise a synchronous fake makes
            // three concurrently started jobs look like serial requests.
            await Promise.resolve();
            if (hold) await new Promise<void>(yes => held.push(yes));
            return result;
          }
          finally { inFlight--; }
        };
        return perform().then(resolve, reject);
      },
    };
    return query;
  } };
  const sandbox: any = {
    useCallback: (callback: any) => callback,
    useEffect: (effect: () => () => void) => { mount = effect; },
    loadCoordinator: { current: coordinator }, readyScopeRef: { current: null }, dataScopeKey: 'full',
    dataScopeRef: { current: { key: 'full', movementViewer: state.currentUser, tables: options.tables ?? tableNames } },
    scopeStockMovementQuery, readCompleteTable, runRequestBatch, mapPortalUser, supabase: database,
    AbortController, authVersionRef: { current: 1 }, authRequestRef: { current: null },
    clearLegacyPortalIdentity() {}, logoutPortalSession: async () => {},
    Date: { now: () => now }, console: { error() {} },
    CustomEvent: class { constructor(public type: string) {} },
    window: { dispatchEvent: (event: { type: string }) => { dispatched.push(event.type); return true; } },
    localStorage: { setItem() {}, removeItem() {} },
    addNotification: (message: string, type: string) => notices.push({ message, type }),
    currentUserRef: { current: state.currentUser }, realtimeOwnerRef: { current: { stop() {} } },
    reloadTimerRef: { current: null }, wakeLockRef: { current: null }, clearTimeout,
    mapApplication: (value: any) => value, mapDistribution: (value: any) => value,
    mapMovement: (value: any) => value, mapCompetition: (value: any) => value, mapRegistration: (value: any) => value,
    parseDateTimeToTimestamp: (value: string) => Date.parse(value) || 0,
  };
  const setterNames = [...new Set(code.match(/\bset[A-Z]\w*(?=\()/g))];
  for (const name of setterNames) sandbox[name] = (value: any) => {
    const key = name.charAt(3).toLowerCase() + name.slice(4);
    state[key] = typeof value === 'function' ? value(state[key]) : value;
    if (!['isLoading', 'isSyncing', 'dataLoadError', 'isSystemUpdating', 'isRealtimeActive', 'viewingBranchId', 'readyScopeKey', 'authReady', 'sessionError', 'logoutUnconfirmed'].includes(key)) published.push(key);
  };
  vm.createContext(sandbox); vm.runInContext(code, sandbox);
  return {
    rows, state, calls, published, notices, dispatched, coordinator, sandbox,
    refresh: (manual = false, followUp = false): Promise<boolean> => sandbox.refresh(manual, followUp),
    mount: () => mount(), logout: () => sandbox.logout(),
    navigate: (key: string, tables: PortalDataTable[]) => {
      sandbox.dataScopeKey = key; sandbox.dataScopeRef.current = { key, tables, movementViewer: state.currentUser }; return mount();
    },
    advance: (milliseconds: number) => { now += milliseconds; },
    setFailure: (callback: typeof fail) => { fail = callback; },
    hold: (value: boolean) => { hold = value; }, release: () => { held.splice(0).forEach(resolve => resolve()); },
    get peak() { return peak; }, get loaded() { return sandbox.readyScopeRef.current === sandbox.dataScopeKey; },
  };
}

test('actual App merges 100 refresh triggers into one complete 11-table snapshot, with no item-ID stock batches', async () => {
  const f = fixture();
  f.rows.stocks = [
    ...Array.from({ length: 1001 }, (_, index) => ({ branch_id: index % 2 ? 'main' : 'other', item_id: `catalog-${index}`, quantity: index })),
    { branch_id: 'main', item_id: 'item-book', quantity: 7 },
    { branch_id: 'main', item_id: 'book', quantity: 9, min_threshold: 0, is_threshold_enabled: false },
    { branch_id: 'other', item_id: 'item-book', quantity: 0 },
    { branch_id: 'legacy-branch', item_id: 'not-in-catalog', quantity: -2 },
  ];
  const calls = Array.from({ length: 100 }, (_, index) => f.refresh(index === 99));
  assert.ok(calls.every(value => value === calls[0]));
  assert.ok((await Promise.all(calls)).every(Boolean));
  assert.equal(f.peak, 3); assert.deepEqual([...new Set(f.calls.map(call => call.table))].sort(), [...tableNames].sort());
  assert.deepEqual(f.calls.filter(call => call.table === 'stocks').map(call => call.from), [0, 1000, 1005]);
  assert.equal(f.calls.length, 22, 'nine short tables × two pages, stocks × three pages, one announcement');
  assert.equal(f.state.stocks.length, 1005);
  const quantity = (branch: string, item: string) => f.state.stocks.find((row: any) => row.branchId === branch && row.itemId === item)?.quantity;
  assert.equal(quantity('main', 'item-book'), 7); assert.equal(quantity('main', 'book'), 9);
  assert.equal(quantity('other', 'item-book'), 0); assert.equal(quantity('legacy-branch', 'not-in-catalog'), -2);
  const zero = f.state.stocks.find((row: any) => row.branchId === 'main' && row.itemId === 'book');
  assert.equal(zero.minThreshold, 0); assert.equal(zero.isThresholdEnabled, false);
  assert.equal(f.state.items[0].sortOrder, 0);
  assert.deepEqual(f.dispatched, ['icc-page-refresh'], 'one joined manual caller refreshes page-owned data once');
  assert.equal(f.loaded, true); assert.equal(f.state.dataLoadError, null);
});

test('actual stock mapping keeps distinct composite keys and whitespace IDs rather than merging aliases', async () => {
  const f = fixture();
  f.rows.stocks = [
    { branch_id: 'a_b', item_id: 'c', quantity: 1 },
    { branch_id: 'a', item_id: 'b_c', quantity: 2 },
    { branch_id: 'main', item_id: 'book', quantity: 3 },
    { branch_id: 'main', item_id: ' book', quantity: 4 },
  ];
  assert.equal(await f.refresh(), true);
  assert.equal(f.state.stocks.length, 4);
  for (const row of f.rows.stocks) assert.equal(f.state.stocks.find((value: any) => value.branchId === row.branch_id && value.itemId === row.item_id)?.quantity, row.quantity);
});

test('short server-capped pages still load every stock row before confirming the snapshot', async () => {
  const f = fixture({ cap: 200 });
  f.rows.stocks = Array.from({ length: 1051 }, (_, index) => ({ branch_id: 'main', item_id: `book-${index}`, quantity: index }));
  assert.equal(await f.refresh(), true);
  assert.deepEqual(f.calls.filter(call => call.table === 'stocks').map(call => call.from), [0, 200, 400, 600, 800, 1000, 1051]);
  assert.equal(f.state.stocks.length, 1051);
});

test('a failed last stock page retains every previously confirmed dataset and only a later retry may replace it', async () => {
  const f = fixture(); await f.refresh(); const previous = snapshot(f.state);
  f.advance(15_000); f.rows.branches = [{ id: 'new-branch' }];
  f.rows.stocks = Array.from({ length: 1001 }, (_, index) => ({ branch_id: 'main', item_id: `new-${index}`, quantity: 99 }));
  f.setFailure((table, from) => table === 'stocks' && from >= 1000 ? { code: '57014', message: 'last page failed' } : null);
  f.published.length = 0;
  assert.equal(await f.refresh(true), false);
  assert.deepEqual(snapshot(f.state.stocks), previous.stocks); assert.deepEqual(snapshot(f.state.branches), previous.branches);
  assert.deepEqual(f.published, []); assert.equal(f.loaded, true); assert.ok(f.state.dataLoadError);
  const count = f.calls.length; assert.equal(await f.refresh(true), false); assert.equal(f.calls.length, count);
  f.advance(30_000); f.setFailure(null);
  assert.equal(await f.refresh(true), true); assert.equal(f.state.stocks.length, 1001);
  assert.equal(f.state.branches[0].id, 'new-branch'); assert.equal(f.state.dataLoadError, null);
});

test('first-load failure does not mark empty/partial business data complete; retry recovers', async () => {
  const f = fixture(); f.setFailure(table => table === 'users' ? { code: 'PGRST003' } : null);
  assert.equal(await f.refresh(), false); assert.equal(f.loaded, false); assert.deepEqual(f.published, []);
  assert.equal(f.state.isLoading, false); assert.ok(f.state.dataLoadError);
  f.advance(30_000); f.setFailure(null); assert.equal(await f.refresh(true), true); assert.equal(f.loaded, true);
});

test('StrictMode mount cleanup aborts the old bootstrap and permits exactly one replacement snapshot', async () => {
  const f = fixture(); f.hold(true); const firstCleanup = f.mount(); await turn();
  const oldCalls = [...f.calls]; assert.equal(oldCalls.length, 3);
  firstCleanup(); assert.ok(oldCalls.every(call => call.signal?.aborted));
  f.hold(false); const cleanup = f.mount(); const replacement = f.refresh(); assert.equal(await replacement, true);
  const published = f.published.length; f.release(); await turn();
  assert.equal(f.published.length, published); assert.equal(f.loaded, true);
  assert.equal(f.calls.length, 24, 'three canceled attempts plus one 21-request complete snapshot');
  cleanup();
});

test('actual logout invalidates an in-flight snapshot so late data cannot publish after session exit', async () => {
  const f = fixture(); f.hold(true); const pending = f.refresh(true); await turn();
  const oldCalls = [...f.calls]; const logout = f.logout(); f.published.length = 0;
  assert.ok(oldCalls.every(call => call.signal?.aborted));
  f.release(); assert.equal(await pending, false); await logout; await turn();
  assert.deepEqual(f.published, []); assert.equal(f.state.currentUser, null);
  assert.equal(f.notices.some(notice => notice.type === 'success'), false);
});

test('actual navigation loads only the new page plan and never clears omitted confirmed tables', async () => {
  const f = fixture(); await f.refresh(); const previous = snapshot(f.state);
  f.calls.length = 0; f.published.length = 0;
  const attendancePlan = getPortalDataPlan({ role: UserRole.TUTOR, activeTab: 'attendance' });
  f.rows.attendance_logs = [{ id: 'new-punch', timestamp: '2026-12-01T01:00:00Z' }];
  const cleanup = f.navigate('attendance', attendancePlan);
  assert.equal(f.loaded, false, 'a cached previous page is not evidence this page is fresh');
  assert.equal(await f.refresh(), true); assert.equal(f.loaded, true);
  assert.deepEqual([...new Set(f.calls.map(call => call.table))].sort(), [...attendancePlan].sort());
  assert.equal(f.calls.length, 6);
  assert.deepEqual(snapshot(f.state.stocks), previous.stocks);
  assert.deepEqual(snapshot(f.state.items), previous.items);
  assert.deepEqual(snapshot(f.state.applications), previous.applications);
  assert.equal(f.state.attendanceLogs[0].id, 'new-punch');
  assert.equal(f.published.includes('stocks'), false); cleanup();
});

test('new-scope response wins even when an aborted old scope transport completes late', async () => {
  const f = fixture(); f.hold(true); const old = f.refresh(); await turn();
  const oldCalls = [...f.calls]; f.hold(false);
  const tables = getPortalDataPlan({ role: UserRole.TUTOR, activeTab: 'schoolCourses' });
  const cleanup = f.navigate('schoolCourses', tables);
  assert.ok(oldCalls.every(call => call.signal?.aborted));
  assert.equal(await f.refresh(), true); assert.equal(f.loaded, true);
  const publications = [...f.published]; f.release(); assert.equal(await old, false); await turn();
  assert.deepEqual(f.published, publications); assert.equal(f.state.readyScopeKey, 'schoolCourses');
  assert.equal(f.state.stocks, undefined, 'old stock responses cannot leak into the new page'); cleanup();
});

test('navigation cannot bypass failure cooldown or mark the next page ready without reading it', async () => {
  const f = fixture(); f.setFailure(table => table === 'users' ? { code: 'PGRST003' } : null);
  assert.equal(await f.refresh(), false); const calls = f.calls.length;
  const cleanup = f.navigate('attendance', ['branches', 'users', 'attendance_logs']);
  assert.equal(await f.refresh(true), false); assert.equal(f.calls.length, calls);
  assert.equal(f.loaded, false); assert.ok(f.state.dataLoadError);
  f.advance(30_000); f.setFailure(null); assert.equal(await f.refresh(true), true);
  assert.equal(f.loaded, true); cleanup();
});

test('public-course scope performs no App business-table read or false authenticated readiness', async () => {
  const f = fixture({ tables: getPortalDataPlan({ role: null, activeTab: 'dashboard', publicCourse: true }) });
  await f.refresh(); assert.equal(f.loaded, false, 'public page owns its own read; an empty auth plan cannot confirm a session');
  assert.equal(f.calls.length, 0); assert.deepEqual(f.published, []);
});
