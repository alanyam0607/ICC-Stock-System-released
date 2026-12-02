import test from 'node:test';
import assert from 'node:assert/strict';
import { createClient } from '@supabase/supabase-js';
import { readStockLedger } from '../lib/agentStockLedger';
import { AgentApiError, type AgentPrincipal } from '../lib/agentTypes';
import { matchesPostgrestTerm } from './postgrestLogic';

type Row = Record<string, any>;
const principal: AgentPrincipal = {
  id: 'mock-key',
  ownerId: 'owner',
  ownerRole: 'admin',
  scopes: ['stock-ledger:read'],
  branchIds: ['home'],
  userIds: ['owner'],
  scopeGrants: { 'stock-ledger:read': { branchIds: ['home'], userIds: ['owner'] } },
};
const day = { fromDate: '2026-12-02', toDate: '2026-12-02' };
const record = (id: string, date = '2026-12-02T01:00:00Z', patch: Row = {}): Row => ({
  id,
  date,
  branch_id: 'home',
  item_id: 'item-1',
  type: 'Sale',
  change: -1,
  result_qty: 0,
  note: 'Private customer; other-branch; request INV-111',
  operator: 'Private Name',
  ...patch,
});
const code = (expected: string) => (error: unknown) => error instanceof AgentApiError && error.code === expected;
type Options = {
  cap?: number;
  itemCap?: number;
  fail?: (table: string, offset: number) => boolean;
  bypassLedgerFilters?: boolean;
  role?: string;
  rawRows?: boolean;
  mutate?: (table: string, columns: string[], data: Record<string, Row[]>) => void;
};
function fixture(ledger: Row[] = [record('MOV-1')], options: Options = {}) {
  const data: Record<string, Row[]> = {
    users: [{ id: 'owner', role: options.role ?? 'admin', branchId: 'home', password: 'private-password' }],
    stock_movements: structuredClone(ledger),
    inventory_items: [
      {
        id: 'item-1',
        name: 'Book',
        sku: 'BOOK-1:::private catalogue metadata',
        category: 'Textbook',
        unit_price: 999,
        internalSecret: 'private-price',
      },
      { id: 'item-2', name: 'Kit', sku: null, category: 'Material' },
    ],
  };
  const calls: { table: string; columns: string[]; url: URL; signal?: AbortSignal | null }[] = [];
  const db = createClient('https://stock-ledger-tests.invalid', 'test-key', {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: {
      fetch: async (input, init) => {
        const url = new URL(String(input)),
          table = url.pathname.split('/').at(-1)!,
          columns = (url.searchParams.get('select') ?? '').split(',');
        assert.equal(url.origin, 'https://stock-ledger-tests.invalid');
        assert.equal(init?.method ?? 'GET', 'GET');
        assert.ok(Object.hasOwn(data, table));
        assert.ok(init?.signal instanceof AbortSignal);
        assert.equal(columns.includes('*'), false);
        assert.equal(columns.includes('password'), false);
        if (table === 'stock_movements') {
          assert.deepEqual(columns, ['id', 'date', 'branch_id', 'item_id', 'type', 'change', 'result_qty']);
          assert.equal(
            url.searchParams.get('branch_id'),
            'eq.home',
            'every ledger request has server home-branch equality',
          );
        }
        if (table === 'inventory_items') assert.deepEqual(columns, ['id', 'name', 'sku', 'category']);
        calls.push({ table, columns, url, signal: init?.signal });
        options.mutate?.(table, columns, data);
        const offset = Number(url.searchParams.get('offset') ?? 0);
        if (options.fail?.(table, offset))
          return Response.json({ message: 'private SQL/customer payload' }, { status: 503 });
        let found = [...data[table]];
        if (!(table === 'stock_movements' && options.bypassLedgerFilters))
          for (const [field, expression] of url.searchParams) {
            if (['select', 'order', 'offset', 'limit'].includes(field)) continue;
            found = found.filter((row) =>
              matchesPostgrestTerm(row, field === 'or' ? `or${expression}` : `${field}.${expression}`),
            );
          }
        const order = (url.searchParams.get('order') ?? '')
          .split(',')
          .filter(Boolean)
          .map((value) => value.split('.'));
        found.sort((a, b) => {
          for (const [column, direction] of order) {
            const n = a[column] < b[column] ? -1 : a[column] > b[column] ? 1 : 0;
            if (n) return n * (direction === 'desc' ? -1 : 1);
          }
          return 0;
        });
        const limit = Math.min(
          Number(url.searchParams.get('limit') ?? 1000),
          table === 'stock_movements'
            ? (options.cap ?? Infinity)
            : table === 'inventory_items'
              ? (options.itemCap ?? Infinity)
              : Infinity,
        );
        const page = found.slice(offset, offset + limit);
        return Response.json(
          options.rawRows
            ? page
            : page.map((row) =>
                Object.fromEntries(columns.filter((key) => Object.hasOwn(row, key)).map((key) => [key, row[key]])),
              ),
        );
      },
    },
  });
  return {
    data,
    calls,
    db,
    read: (query: Record<string, unknown> = day, actor = principal) => readStockLedger(db, actor, query),
  };
}

test('personal Master and Admin both read only exact fresh home ledger with safe item metadata', async () => {
  for (const role of ['master', 'admin']) {
    const f = fixture([record('MOV-home'), record('MOV-away', undefined, { branch_id: 'other' })], {
      role,
      rawRows: true,
    });
    const result = await f.read(day, { ...principal, ownerRole: role });
    assert.deepEqual(result.data, [
      {
        id: 'MOV-home',
        date: '2026-12-02T01:00:00.000Z',
        branchId: 'home',
        itemId: 'item-1',
        type: 'Sale',
        change: -1,
        resultQty: 0,
        item: { id: 'item-1', name: 'Book', sku: 'BOOK-1', category: 'Textbook' },
      },
    ]);
    assert.equal(result.nextOffset, null);
    assert.ok(Number.isFinite(Date.parse(result.asOf)));
    assert.doesNotMatch(JSON.stringify(result), /private|Private|INV-111|other-branch|unit_price|operator|note/);
    await assert.rejects(f.read({ ...day, branchId: 'other' }), code('STOCK_LEDGER_HOME_REQUIRED'));
  }
});

test('Tutor, Trainee, retired and shared terminal accounts cannot use this API even with a scope', async () => {
  for (const role of ['tutor', 'trainee', 'resigned', 'terminal', 'unknown']) {
    const f = fixture(undefined, { role });
    await assert.rejects(f.read(), code('STOCK_LEDGER_HOME_REQUIRED'));
    assert.equal(
      f.calls.some((call) => call.table === 'stock_movements'),
      false,
    );
  }
});

test('missing scope, nonpersonal identity and broad or mismatched grants fail before ledger reads', async () => {
  for (const actor of [
    { ...principal, scopes: [] },
    { ...principal, ownerId: undefined },
    { ...principal, scopeGrants: undefined },
    ...[
      { branchIds: ['*'], userIds: ['owner'] },
      { branchIds: ['home', 'other'], userIds: ['owner'] },
      { branchIds: ['home'], userIds: ['*'] },
      { branchIds: ['home'], userIds: ['owner', 'other'] },
      { branchIds: ['other'], userIds: ['owner'] },
    ].map((grant) => ({ ...principal, scopeGrants: { 'stock-ledger:read': grant } })),
  ] as AgentPrincipal[]) {
    const f = fixture();
    await assert.rejects(
      f.read(day, actor),
      (error: unknown) => error instanceof AgentApiError && error.status === 403,
    );
    assert.equal(
      f.calls.some((call) => call.table === 'stock_movements'),
      false,
    );
  }
});

test('fresh account home overrides caller claims and a change during pagination rejects the entire page', async () => {
  const moved = fixture();
  moved.data.users[0].branchId = 'other';
  await assert.rejects(moved.read(), code('STOCK_LEDGER_HOME_REQUIRED'));
  assert.equal(
    moved.calls.some((call) => call.table === 'stock_movements'),
    false,
  );
  for (const patch of [{ branchId: 'other' }, { role: 'tutor' }, { role: 'master' }]) {
    const race = fixture(undefined, {
      mutate(table, _columns, data) {
        if (table === 'inventory_items') Object.assign(data.users[0], patch);
      },
    });
    await assert.rejects(race.read(), code('STOCK_LEDGER_HOME_REQUIRED'));
  }
});

test('query fields and inclusive calendar range are strict; no actor, select or arbitrary SQL filters', async () => {
  const f = fixture();
  for (const query of [
    {},
    { ...day, userId: 'owner' },
    { ...day, select: '*' },
    { ...day, operator: 'person' },
    { ...day, note: 'text' },
    { ...day, limit: 101 },
    { ...day, offset: 10001 },
    { ...day, branchId: ['home'] },
    { ...day, itemId: ' item-1' },
    { ...day, type: 'All' },
    { ...day, movementId: '*' },
    { fromDate: '2026-02-30', toDate: '2026-03-01' },
    { fromDate: '2026-01-01', toDate: '2026-04-05' },
    { fromDate: '2026-12-03', toDate: '2026-12-02' },
  ]) {
    await assert.rejects(f.read(query), code('INVALID_QUERY'));
  }
  assert.equal(f.calls.length, 0);
});

test('legacy DD/MM dates and UTC ISO boundaries are filtered by exact Hong Kong day, not lexical or guessed dates', async () => {
  const f = fixture(
    [
      record('before', '2026-12-01T15:59:59Z'),
      record('start', '2026-12-01T16:00:00Z'),
      record('end', '2026-12-02T15:59:59.999999Z'),
      record('after', '2026-12-02T16:00:00Z'),
      record('slash-before', '01/12/2026 23:59'),
      record('slash-in', '02/12/2026 00:00'),
      record('slash-after', '03/12/2026 00:00'),
      record('iso-offset', '2026-12-02T23:59:59+08:00'),
      record('local', '2026-12-02 11:20'),
      record('dmy-not-mdy', '12/02/2026 11:20'),
    ],
    { cap: 1 },
  );
  const result = await f.read();
  assert.deepEqual(result.data.map((row) => row.id).sort(), ['end', 'iso-offset', 'local', 'slash-in', 'start']);
  assert.equal(result.nextOffset, null);
  const ledgerCalls = f.calls.filter((call) => call.table === 'stock_movements');
  assert.ok(ledgerCalls.length > result.data.length);
  assert.ok(ledgerCalls.every((call) => call.url.searchParams.has('or')));
  assert.ok(ledgerCalls.every((call) => !call.url.searchParams.get('or')!.includes('02/2026')));
});

test('candidate cursor spans filtered legacy rows and low server caps without gaps or duplicate page data', async () => {
  const f = fixture(
    [
      record('skip-first', '01/12/2026 10:00'),
      record('a', '02/12/2026 10:00'),
      record('b', '02/12/2026 10:01'),
      record('c', '2026-12-02T03:00:00Z'),
      record('skip-last', '31/12/2026 10:00'),
    ],
    { cap: 1 },
  );
  const first = await f.read({ ...day, limit: 2 });
  assert.deepEqual(
    first.data.map((row) => row.id),
    ['a', 'b'],
  );
  assert.equal(first.nextOffset, 3);
  const second = await f.read({ ...day, limit: 2, offset: first.nextOffset });
  assert.deepEqual(
    second.data.map((row) => row.id),
    ['c'],
  );
  assert.equal(second.nextOffset, null);
});

test('single movement ID is usable without a date range and still uses home, type and exact item filters', async () => {
  const f = fixture([
    record('chosen', '01/02/2026 08:00'),
    record('other', '01/02/2026 08:00', { branch_id: 'other' }),
  ]);
  const result = await f.read({ movementId: 'chosen', itemId: 'item-1', type: 'Sale', branchId: 'home' });
  assert.equal(result.data.length, 1);
  assert.equal(result.data[0].date, '2026-02-01T00:00:00.000Z');
  assert.deepEqual((await f.read({ movementId: 'other' })).data, []);
});

test('returned foreign, wrong-ID or wrong-type rows fail closed even if the upstream filter is ignored', async () => {
  for (const patch of [{ branch_id: 'other' }, { id: 'wrong' }, { item_id: 'wrong' }, { type: 'Restock' }]) {
    const f = fixture([record('expected', undefined, patch)], { bypassLedgerFilters: true });
    await assert.rejects(
      f.read({ movementId: 'expected', itemId: 'item-1', type: 'Sale' }),
      code('STOCK_LEDGER_UNAVAILABLE'),
    );
    assert.equal(
      f.calls.some((call) => call.table === 'inventory_items'),
      false,
    );
  }
});

test('malformed or duplicate ledger rows never invent balances or hide unparseable selected dates', async () => {
  for (const patch of [
    { change: null },
    { change: 0.5 },
    { result_qty: null },
    { result_qty: '0' },
    { date: '32/12/2026 10:00' },
    { type: 'Customer Jane' },
    { item_id: { secret: 'no' } },
  ]) {
    const f = fixture([record('broken', undefined, patch)]);
    await assert.rejects(f.read({ movementId: 'broken' }), code('STOCK_LEDGER_UNAVAILABLE'));
  }
  const duplicate = fixture([record('duplicate'), record('duplicate')]);
  await assert.rejects(duplicate.read(), code('STOCK_LEDGER_UNAVAILABLE'));
  const negative = fixture([record('negative', undefined, { change: 0, result_qty: -2 })]);
  assert.equal((await negative.read()).data[0].resultQty, -2);
});

test('an out-of-branch tail beyond the requested limit still rejects the complete upstream batch', async () => {
  const f = fixture([record('a'), record('z', undefined, { branch_id: 'other' })], { bypassLedgerFilters: true });
  await assert.rejects(f.read({ ...day, limit: 1 }), code('STOCK_LEDGER_UNAVAILABLE'));
});

test('catalogue reads page exact item IDs under a low cap and preserve missing historical items explicitly', async () => {
  const f = fixture(
    [
      record('a'),
      record('b', undefined, { item_id: 'item-2' }),
      record('c', undefined, { item_id: 'deleted-item' }),
    ],
    { itemCap: 1 },
  );
  const result = await f.read();
  assert.equal((result.data[0].item as Row).name, 'Book');
  assert.equal((result.data[1].item as Row).name, 'Kit');
  assert.equal((result.data[1].item as Row).sku, null);
  assert.equal(result.data[2].item, null);
  assert.deepEqual(
    f.calls.filter((call) => call.table === 'inventory_items').map((call) => call.url.searchParams.get('offset')),
    ['0', '1', '2'],
  );
});

test('late ledger/catalogue errors reject the complete response without partial rows or private diagnostics', async () => {
  for (const options of [
    { cap: 1, fail: (table: string, offset: number) => table === 'stock_movements' && offset === 1 },
    { itemCap: 1, fail: (table: string, offset: number) => table === 'inventory_items' && offset === 1 },
    { fail: (table: string) => table === 'users' },
  ]) {
    const f = fixture([record('a'), record('b', undefined, { item_id: 'item-2' })], options);
    await assert.rejects(
      f.read(),
      (error: unknown) =>
        error instanceof AgentApiError &&
        error.code === 'STOCK_LEDGER_UNAVAILABLE' &&
        !error.message.includes('private'),
    );
  }
});

test('all owner, ledger and catalogue pages share one bounded deadline and no queued/background work exists', async () => {
  const timeout = AbortSignal.timeout,
    durations: number[] = [];
  AbortSignal.timeout = ((duration: number) => {
    durations.push(duration);
    return new AbortController().signal;
  }) as typeof AbortSignal.timeout;
  try {
    const f = fixture([record('a'), record('b', undefined, { item_id: 'item-2' })], { cap: 1, itemCap: 1 });
    assert.equal(f.calls.length, 0, 'constructing the fake client does not load ledger data');
    await f.read();
    assert.deepEqual(durations, [10_000]);
    assert.equal(new Set(f.calls.map((call) => call.signal)).size, 1);
  } finally {
    AbortSignal.timeout = timeout;
  }
});

test('candidate scan ceiling reports an explicit error instead of pretending the history ended', async () => {
  const f = fixture();
  await assert.rejects(f.read({ ...day, offset: 10_000 }), code('STOCK_LEDGER_WINDOW_EXCEEDED'));
  assert.equal(f.calls.filter((call) => call.table === 'stock_movements').length, 0);
});
