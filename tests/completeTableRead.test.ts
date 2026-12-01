import test from 'node:test';
import assert from 'node:assert/strict';
import { readCompleteTable } from '../lib/completeTableRead';

interface PageCall {
  table: string;
  select: string;
  orders: [string, boolean][];
  filters: [string, unknown][];
  from: number;
  to: number;
  signal?: AbortSignal;
}

function fakeReader(rows: any[], options: {
  cap?: number;
  respond?: (call: PageCall, index: number) => Promise<{ data: any; error: any }> | { data: any; error: any };
} = {}) {
  const calls: PageCall[] = [];
  const client = { from(table: string) {
    const call: PageCall = { table, select: '', orders: [], filters: [], from: -1, to: -1 };
    const query: any = {
      select(value: string) { call.select = value; return query; },
      order(column: string, value: { ascending: boolean }) { call.orders.push([column, value.ascending]); return query; },
      eq(column: string, value: unknown) { call.filters.push([column, value]); return query; },
      range(from: number, to: number) { call.from = from; call.to = to; return query; },
      abortSignal(signal: AbortSignal) { call.signal = signal; return query; },
      then(resolve: (value: any) => void, reject: (error: any) => void) {
        const index = calls.length;
        calls.push(call);
        return Promise.resolve().then(() => options.respond
          ? options.respond(call, index)
          : { data: rows.slice(call.from, call.from + Math.min(options.cap ?? 1000, call.to - call.from + 1)), error: null })
          .then(resolve, reject);
      },
    };
    return query;
  } };
  return { client, calls };
}

test('complete reader follows actual 100-row server caps until confirmed empty, with stable identity order', async () => {
  const rows = Array.from({ length: 1205 }, (_, id) => ({ id: `row-${String(id).padStart(4, '0')}` }));
  const db = fakeReader(rows, { cap: 100 });
  const result = await readCompleteTable(db.client, 'users');
  assert.equal(result.error, null);
  assert.deepEqual(result.data, rows);
  assert.deepEqual(db.calls.map(call => call.from), [0, 100, 200, 300, 400, 500, 600, 700, 800, 900, 1000, 1100, 1200, 1205]);
  for (const call of db.calls) {
    assert.equal(call.to - call.from + 1, 1000);
    assert.deepEqual(call.orders, [['id', true]]);
    assert.equal(call.select, '*');
  }
});

test('stock paging uses compound identity and order, preserving identical item IDs across branches', async () => {
  const rows = [
    { branch_id: 'a', item_id: 'shared', quantity: 1 },
    { branch_id: 'b', item_id: 'shared', quantity: 2 },
    { branch_id: 'b', item_id: 'second', quantity: 3 },
  ];
  const db = fakeReader(rows, { cap: 1 });
  assert.deepEqual(await readCompleteTable(db.client, 'stocks'), { data: rows, error: null });
  assert.ok(db.calls.every(call => JSON.stringify(call.orders) === JSON.stringify([['branch_id', true], ['item_id', true]])));
});

test('custom ordering gets a stable tie-breaker and modifier filters remain on every page', async () => {
  const db = fakeReader([{ id: 'a', timestamp: 'same' }, { id: 'b', timestamp: 'same' }], { cap: 1 });
  await readCompleteTable(db.client, 'attendance_logs', query => query.eq('user_id', 'tutor'), { column: 'timestamp', ascending: false });
  for (const call of db.calls) {
    assert.deepEqual(call.orders, [['timestamp', false], ['id', true]]);
    assert.deepEqual(call.filters, [['user_id', 'tutor']]);
  }
  const stocks = fakeReader([]);
  await readCompleteTable(stocks.client, 'stocks', '*', { column: 'branch_id', ascending: false });
  assert.deepEqual(stocks.calls[0].orders, [['branch_id', false], ['item_id', true]]);
});

test('a repeated or overlapping page rejects the whole snapshot, including previously accumulated rows', async () => {
  for (const secondPage of [[{ id: 'a' }, { id: 'b' }], [{ id: 'b' }, { id: 'c' }]]) {
    const db = fakeReader([], { respond: (_call, index) => ({ data: index === 0 ? [{ id: 'a' }, { id: 'b' }] : secondPage, error: null }) });
    const result = await readCompleteTable(db.client, 'applications');
    assert.deepEqual(result.data, []);
    assert.match(result.error.message, /分頁讀取期間有變動/);
    assert.equal(db.calls.length, 2);
  }
});

test('later database or transport failure never exposes a partial successful result', async () => {
  for (const transport of [false, true]) {
    const failure = { code: '57014', message: 'query timeout' };
    const db = fakeReader([], { respond: (_call, index) => {
      if (index === 0) return { data: [{ id: 'a' }], error: null };
      if (transport) throw failure;
      return { data: [{ id: 'partial' }], error: failure };
    } });
    const result = await readCompleteTable(db.client, 'stock_movements');
    assert.deepEqual(result.data, []);
    assert.equal(result.error, failure);
    assert.equal(db.calls.length, 2);
  }
});

test('invalid response and missing row identity cannot establish completeness; confirmed empty can', async () => {
  for (const invalid of [null, {}, [{ title: 'missing-id' }], [null]]) {
    const db = fakeReader([], { respond: () => ({ data: invalid, error: null }) });
    const result = await readCompleteTable(db.client, 'inventory_items');
    assert.deepEqual(result.data, []);
    assert.ok(result.error);
    assert.equal(db.calls.length, 1);
  }
  const stocks = fakeReader([{ branch_id: 'main', quantity: 1 }]);
  assert.ok((await readCompleteTable(stocks.client, 'stocks')).error);
  assert.deepEqual(await readCompleteTable(fakeReader([]).client, 'applications'), { data: [], error: null });
});

test('abort before or during a page returns no rows and prevents later requests', async () => {
  const before = new AbortController(); before.abort();
  const untouched = fakeReader([{ id: 'a' }]);
  const beforeResult = await readCompleteTable(untouched.client, 'users', '*', undefined, before.signal);
  assert.equal(beforeResult.error.name, 'AbortError');
  assert.equal(untouched.calls.length, 0);

  const during = new AbortController();
  const db = fakeReader([], { respond: () => {
    during.abort();
    return { data: [{ id: 'stale' }], error: null };
  } });
  const result = await readCompleteTable(db.client, 'users', '*', undefined, during.signal);
  assert.deepEqual(result.data, []);
  assert.equal(result.error.name, 'AbortError');
  assert.equal(db.calls.length, 1);
  assert.equal(db.calls[0].signal, during.signal);
});
