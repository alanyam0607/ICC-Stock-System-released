import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { transformSync } from 'esbuild';
import * as confirmedModule from '../lib/confirmedWrite';
import { createPortalProtectedFetch } from '../lib/portalProtectedFetch';
import { performConfirmedWrite, writePayloadMatches, createWriteNotifyingFetch } from '../lib/confirmedWrite';

const fixture = { id: 'APP-FIXED-1', status: 'Pending', items: [{ itemId: 'fixture', quantity: 2 }], createdAt: '2026-12-01T02:00:00.000Z' };
const lost = { error: { message: 'Failed to fetch' }, data: null };
function mockClient(responses: any[]) {
  const calls: any[] = [];
  return {
    calls,
    from(table: string) {
      const call: any = { table, method: 'read', filters: [] };
      const query: any = {
        insert(payload: any) { call.method = 'insert'; call.payload = structuredClone(payload); return query; },
        upsert(payload: any) { call.method = 'upsert'; call.payload = structuredClone(payload); return query; },
        update(payload: any) { call.method = 'update'; call.payload = structuredClone(payload); return query; },
        delete() { call.method = 'delete'; return query; },
        select(columns: string) { call.select = columns; return query; },
        eq(key: string, value: any) { call.filters.push(['eq', key, value]); return query; },
        in(key: string, value: any) { call.filters.push(['in', key, value]); return query; },
        limit(n: number) { call.limit = n; return query; },
        then(resolve: any, reject: any) {
          calls.push(call);
          const next = responses.shift();
          if (next === undefined) throw new Error('Unexpected extra database request');
          return (next instanceof Error ? Promise.reject(next) : Promise.resolve(next)).then(resolve, reject);
        }
      };
      return query;
    }
  };
}
const appOptions = { table: 'applications', type: 'insert' as const, payload: fixture, retryAbsentApplication: true };
const ok = (data: any[]) => ({ data, error: null });

function actualSupabaseModule(client: any) {
  const source = readFileSync(new URL('../supabase.ts', import.meta.url), 'utf8');
  const code = transformSync(source, { loader: 'ts', format: 'cjs', define: { 'import.meta.env': '{}' } }).code;
  const sandbox: any = { module: { exports: {} }, URL, Request, console,
    require: (id: string) => id === '@supabase/supabase-js' ? { createClient: () => client } : id === './lib/confirmedWrite' ? confirmedModule : id === './lib/portalProtectedFetch' ? { createPortalProtectedFetch } : id === './lib/portalBusinessTables' ? { disablePortalRealtime: (value: any) => value } : {} };
  vm.runInNewContext(code, sandbox);
  return sandbox.module.exports;
}

test('application lost response readback uses actual mapper and PostgreSQL timestamp representation', async () => {
  const client = mockClient([]); const api = actualSupabaseModule(client);
  const payload = api.toDBApplication(fixture);
  // JSON transport omits undefined fields from the real mapper.
  const stored = { ...JSON.parse(JSON.stringify(payload)), createdAt: '2026-12-01T02:00:00+00:00' };
  const run = mockClient([lost, ok([stored])]);
  const result = await actualSupabaseModule(run).submitApplicationWithServerRetry(fixture, 99);
  assert.equal(result.success, true); assert.equal(result.writeOutcome, 'confirmed');
  assert.deepEqual(run.calls.map(call => call.method), ['insert', 'read']);
  assert.deepEqual(run.calls[1].filters, [['in', 'id', [fixture.id]]]);
});

test('one retry uses the identical stable id only after confirmed empty GET', async () => {
  const client = mockClient([lost, ok([]), ok([fixture])]);
  assert.equal((await performConfirmedWrite(client, appOptions)).success, true);
  assert.deepEqual(client.calls.map(call => call.method), ['insert', 'read', 'insert']);
  assert.deepEqual(client.calls[0].payload, client.calls[2].payload);
});

test('delayed first insert and retry duplicate are reconciled without a third POST', async () => {
  const client = mockClient([lost, ok([]), { error: { code: '23505' } }, ok([fixture])]);
  assert.equal((await performConfirmedWrite(client, appOptions)).success, true);
  assert.deepEqual(client.calls.map(call => call.method), ['insert', 'read', 'insert', 'read']);
});

test('second lost response remains unknown after empty read; never queues or repeats indefinitely', async () => {
  const client = mockClient([lost, ok([]), lost, ok([])]);
  const result = await performConfirmedWrite(client, appOptions);
  assert.equal(result.success, false); assert.equal(result.requiresReview, true); assert.equal(result.queued, false);
  assert.equal(client.calls.filter(call => call.method === 'insert').length, 2);
});

test('a definite rejection on second attempt cannot prove the uncertain first attempt did not commit', async () => {
  const client = mockClient([lost, ok([]), { error: { code: '57014' } }, ok([])]);
  const result = await performConfirmedWrite(client, appOptions);
  assert.equal(result.writeOutcome, 'unknown'); assert.equal(result.requiresReview, true);
});

test('conflicting id, partial batch, and failed verification never trigger another write', async () => {
  for (const verification of [ok([{ ...fixture, items: [{ itemId: 'fixture', quantity: 3 }] }]), lost]) {
    const client = mockClient([lost, verification]);
    const result = await performConfirmedWrite(client, appOptions);
    assert.equal(result.success, false); assert.equal(result.requiresReview, true); assert.equal(client.calls.length, 2);
  }
  const client = mockClient([lost, ok([fixture])]);
  assert.equal((await performConfirmedWrite(client, { ...appOptions, payload: [fixture, { ...fixture, id: 'APP-FIXED-2' }] })).success, false);
  assert.equal(client.calls.length, 2);
});

test('clear database rejection does not retry, verify, or strip business fields', async () => {
  for (const error of [{ code: '57014' }, { code: 'PGRST003' }, { code: '42501' },
    { code: 'PGRST204', message: "Could not find the 'items' column of 'applications' in the schema cache" }]) {
    const client = mockClient([{ error }]);
    const result = await performConfirmedWrite(client, appOptions);
    assert.equal(result.success, false); assert.equal(result.writeOutcome, 'rejected'); assert.equal(client.calls.length, 1);
  }
});

test('transport error codes remain unknown; update read-back must identify the original row', async () => {
  for (const code of ['ETIMEDOUT', 'ECONN', 'ABORT']) {
    const client = mockClient([{ error: { code } }]);
    const result = await performConfirmedWrite(client, { table: 'attendance_logs', type: 'insert', payload: { type: 'IN' } });
    assert.equal(result.writeOutcome, 'unknown');
  }
  const client = mockClient([lost, ok([{ id: 'another-id', status: 'Approved' }])]);
  const result = await performConfirmedWrite(client, { table: 'applications', type: 'update', matchValue: fixture.id, payload: { status: 'Approved' } });
  assert.equal(result.success, false); assert.equal(result.requiresReview, true);
});

test('lossless duplicate reference alias fallback keeps the reference value; lone alias cannot be stripped', async () => {
  const error = { code: 'PGRST204', message: "Could not find the 'reference_id' column of 'applications' in the schema cache" };
  const client = mockClient([{ error }, ok([{ ...fixture, referenceId: 'parent-1' }])]);
  assert.equal((await performConfirmedWrite(client, { ...appOptions, payload: { ...fixture, referenceId: 'parent-1', reference_id: 'parent-1' } })).success, true);
  assert.deepEqual(client.calls[1].payload, [{ ...fixture, referenceId: 'parent-1' }]);
  const critical = mockClient([{ error }]);
  assert.equal((await performConfirmedWrite(critical, { ...appOptions, payload: { ...fixture, reference_id: 'parent-1' } })).success, false);
  assert.equal(critical.calls.length, 1);
});

test('legacy pending shift null placeholder is compatible; meaningful approved work type cannot be dropped', async () => {
  const error = { code: 'PGRST204', message: "Could not find the 'approved_work_type' column of 'tutor_shifts' in the schema cache" };
  const row = { id: 'shift-1', status: 'pending', requested_work_types: '["teaching"]' };
  const client = mockClient([{ error }, ok([row])]);
  assert.equal((await performConfirmedWrite(client, { table: 'tutor_shifts', type: 'upsert', payload: { ...row, approved_work_type: null } })).success, true);
  const critical = mockClient([{ error }]);
  assert.equal((await performConfirmedWrite(critical, { table: 'tutor_shifts', type: 'update', matchValue: row.id, payload: { approved_work_type: 'teaching' } })).success, false);
});

test('unknown update/upsert/delete read-confirm only; changed/missing state never replays', async () => {
  for (const type of ['update', 'upsert', 'delete'] as const) {
    const client = mockClient([lost, ok(type === 'delete' ? [{ id: fixture.id }] : [])]);
    const result = await performConfirmedWrite(client, { table: 'applications', type, payload: fixture, matchValue: fixture.id });
    assert.equal(result.success, false); assert.equal(result.writeOutcome, 'unknown');
    assert.deepEqual(client.calls.map(call => call.method), [type, 'read']);
  }
  const update = mockClient([lost, ok([fixture])]);
  assert.equal((await performConfirmedWrite(update, { table: 'applications', type: 'update', payload: { status: fixture.status }, matchValue: fixture.id })).success, true);
  const deletion = mockClient([lost, ok([])]);
  assert.equal((await performConfirmedWrite(deletion, { table: 'applications', type: 'delete', matchValue: fixture.id })).success, true);
});

test('zero-row update/delete and missing filter cannot produce false success', async () => {
  for (const type of ['update', 'delete'] as const) {
    const client = mockClient([ok([])]);
    const result = await performConfirmedWrite(client, { table: 'applications', type, payload: fixture, matchValue: fixture.id });
    assert.equal(result.error.code, 'WRITE_NO_ROWS'); assert.equal(result.success, false);
    assert.equal(client.calls.length, 1);
  }
  const client = mockClient([]);
  assert.equal((await performConfirmedWrite(client, { table: 'applications', type: 'update', payload: { status: 'Done' } })).success, false);
  assert.equal(client.calls.length, 0);
});

test('attendance without caller-generated id confirms server returned id or reports unknown without retry', async () => {
  const row = { user_id: 'fictional-user', type: 'IN', timestamp: fixture.createdAt };
  const success = mockClient([ok([{ ...row, id: 'server-id' }])]);
  const result = await actualSupabaseModule(success).executeWithServerResubmit({ title: 'fixture', table: 'attendance_logs', type: 'insert', payload: row });
  assert.equal(result.success, true); assert.equal(result.data[0].id, 'server-id');
  const unknown = mockClient([lost]);
  const failed = await performConfirmedWrite(unknown, { table: 'attendance_logs', type: 'insert', payload: row });
  assert.equal(failed.requiresReview, true); assert.equal(unknown.calls.length, 1);
  const missing = mockClient([]);
  assert.equal((await performConfirmedWrite(missing, { ...appOptions, payload: { status: 'Pending' } })).error.code, 'WRITE_STABLE_ID_REQUIRED');
});

test('comparison keeps JSON/quantities/null strict while accepting database time formatting', () => {
  assert.equal(writePayloadMatches({ start_time: '09:30:00' }, { start_time: '09:30' }), true);
  assert.equal(writePayloadMatches({ quantity: '2' }, { quantity: 2 }), false);
  assert.equal(writePayloadMatches({ note: '' }, { note: null }), false);
  assert.equal(writePayloadMatches({ items: [{ quantity: 2, id: 'x' }] }, { items: [{ id: 'x', quantity: 2 }] }), true);
  assert.equal(writePayloadMatches({ items: [{ quantity: 3, id: 'x' }] }, { items: [{ id: 'x', quantity: 2 }] }), false);
});

test('actual application mapper confirms SQL delivery_time HH:mm:ss for HTML time input HH:mm', async () => {
  const client = mockClient([ok([{ ...fixture, delivery_time: '14:00:00' }])]);
  const result = await actualSupabaseModule(client).submitApplicationWithServerRetry({ ...fixture, deliveryTime: '14:00' });
  assert.equal(result.success, true); assert.equal(client.calls.length, 1);
  assert.equal(writePayloadMatches({ delivery_time: '14:01:00' }, { delivery_time: '14:00' }), false);
});

test('REST notification fetch preserves response/body and excludes reads, errors, RPC, Auth, Storage and other origins', async () => {
  const events: string[] = []; let response = new Response('{"ok":true}'); let requests = 0;
  const fetcher = createWriteNotifyingFetch('https://fixture.supabase.co', async () => { requests++; return response; }, table => events.push(table));
  const url = 'https://fixture.supabase.co/rest/v1/applications?id=eq.fixture';
  assert.equal(await fetcher(url, { method: 'POST' }), response);
  assert.equal(response.bodyUsed, false); assert.deepEqual(events, ['applications']);
  for (const method of ['GET', 'HEAD', 'OPTIONS']) await fetcher(url, { method });
  for (const path of ['/rest/v1/rpc/operation', '/auth/v1/token', '/storage/v1/object/file']) await fetcher(`https://fixture.supabase.co${path}`, { method: 'POST' });
  await fetcher('https://another.supabase.co/rest/v1/applications', { method: 'POST' });
  response = new Response('{}', { status: 500 }); await fetcher(url, { method: 'PATCH' });
  assert.deepEqual(events, ['applications']); assert.equal(requests, 9);
  response = new Response('{}'); await fetcher(new Request(url, { method: 'DELETE' }));
  assert.deepEqual(events, ['applications', 'applications']);
  const throws = createWriteNotifyingFetch('https://fixture.supabase.co', async () => response, () => { throw Error('UI failure'); });
  assert.equal(await throws(url, { method: 'POST' }), response);
});

test('legacy queue remains byte-for-byte preserved, exposes export, and never starts network/timers/online listeners', async () => {
  const code = transformSync(readFileSync(new URL('../syncQueue.ts', import.meta.url), 'utf8'), { loader: 'ts', format: 'cjs' }).code;
  const original = ' [ {"id":"legacy", "type":"insert", "table":"fixture", "payload":{"id":"old"}, "status":"pending"} ] ';
  const events: any[] = [];
  const sandbox: any = { module: { exports: {} },
    localStorage: { getItem: () => original, setItem() { throw Error('Unexpected storage mutation'); }, removeItem() { throw Error('Unexpected removal'); } },
    window: { dispatchEvent: (event: any) => events.push(event), addEventListener() { throw Error('Unexpected listener'); } },
    CustomEvent: class { constructor(public type: string, public options: any) {} },
    fetch() { throw Error('Unexpected network'); }, setTimeout() { throw Error('Unexpected timer'); }, require() { throw Error('Unexpected import'); } };
  vm.runInNewContext(code, sandbox);
  const api = sandbox.module.exports;
  api.startSyncWorker(); await api.runSyncWorkerLoop(); api.removeFromSyncQueue('legacy');
  assert.throws(() => api.addToSyncQueue({ table: 'fixture', payload: {} }), /已停用/);
  assert.equal(api.exportSyncQueue(), original); assert.equal(api.getSyncQueue().length, 1);
  assert.equal(events.length, 2); assert.ok(events.every(event => event.type === 'icc-sync-queue-updated' && event.options.detail.autoRetry === false));
  sandbox.localStorage.getItem = () => 'malformed legacy JSON';
  assert.equal(api.getSyncQueue().length, 0); assert.equal(api.exportSyncQueue(), 'malformed legacy JSON');
});
