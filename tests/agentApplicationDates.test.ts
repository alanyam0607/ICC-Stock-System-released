import test from 'node:test';
import assert from 'node:assert/strict';
import { createClient } from '@supabase/supabase-js';
import { applicationCreatedAt, createAgentData } from '../lib/agentData';
import { createAgentCertificates } from '../lib/agentCertificates';
import { AgentApiError, type AgentPrincipal } from '../lib/agentTypes';
import { matchesPostgrestTerm } from './postgrestLogic';

type Row = Record<string, any>;
const principal: AgentPrincipal = {
  id: 'fixture-key',
  ownerId: 'admin-a',
  scopes: ['requests:read', 'certificates:read'],
  branchIds: ['home'],
  userIds: ['*'],
  scopeGrants: { 'certificates:read': { branchIds: ['home'], userIds: ['admin-a'] } },
};
const record = (id: string, createdAt: string, patch: Row = {}) => ({
  id,
  createdAt,
  fromBranchId: 'home',
  toBranchId: 'main',
  type: 'Certificate',
  status: 'Pending',
  items: [
    {
      itemId: 'certificate-1',
      requestedQty: 1,
      confirmedQty: 0,
      studentName: 'Fixture',
      metaDate: '2026-01-15',
      expectedDate: '2026-01-20',
      isPhysical: false,
    },
  ],
  ...patch,
});
function fixture(
  applications: Row[],
  options: { cap?: number; failOffset?: number; ignoreDateSql?: boolean } = {},
) {
  const calls: { url: URL; table: string; signal: AbortSignal | null | undefined }[] = [];
  const seed: Record<string, Row[]> = {
    applications,
    users: [{ id: 'admin-a', role: 'admin', branchId: 'home', username: 'fixture' }],
    branches: [{ id: 'home', type: 'branch' }],
  };
  const db = createClient('https://application-dates.invalid', 'fake-key', {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: {
      fetch: async (input, init) => {
        assert.equal(init?.method ?? 'GET', 'GET');
        const url = new URL(String(input)),
          table = url.pathname.split('/').at(-1)!;
        calls.push({ url, table, signal: init?.signal });
        assert.ok(init?.signal instanceof AbortSignal);
        const offset = Number(url.searchParams.get('offset') ?? 0);
        if (table === 'applications' && options.failOffset === offset)
          return Response.json({ message: 'private SQL statement' }, { status: 503 });
        let found = [...(seed[table] ?? [])];
        for (const [field, expression] of url.searchParams) {
          if (['select', 'order', 'offset', 'limit'].includes(field)) continue;
          if (field === 'or') {
            if (!options.ignoreDateSql)
              found = found.filter((row) => matchesPostgrestTerm(row, `or${expression}`));
          } else found = found.filter((row) => matchesPostgrestTerm(row, `${field}.${expression}`));
        }
        const order = (url.searchParams.get('order') ?? '')
          .split(',')
          .filter(Boolean)
          .map((x) => x.split('.'));
        found.sort((a, b) => {
          for (const [field, dir] of order) {
            const c = a[field] < b[field] ? -1 : a[field] > b[field] ? 1 : 0;
            if (c) return dir === 'desc' ? -c : c;
          }
          return 0;
        });
        const count = Math.min(
          Number(url.searchParams.get('limit') ?? 1000),
          table === 'applications' ? (options.cap ?? 1000) : 1000,
        );
        const columns = (url.searchParams.get('select') ?? '').split(',');
        return Response.json(
          found
            .slice(offset, offset + count)
            .map((row) => Object.fromEntries(columns.map((k) => [k, row[k] ?? null]))),
        );
      },
    },
  });
  return { db, calls };
}
const code = (value: string) => (error: unknown) => error instanceof AgentApiError && error.code === value;

test('strict parser distinguishes DD/MM/YYYY HK time from UTC ISO, rejects date rollover and missing timezone ambiguities', () => {
  assert.equal(applicationCreatedAt('10/01/2026 12:30'), Date.parse('2026-01-10T04:30:00Z'));
  assert.equal(applicationCreatedAt('2026-01-10 12:30'), Date.parse('2026-01-10T04:30:00Z'));
  assert.equal(applicationCreatedAt('2026-01-10T12:30:00.123Z'), Date.parse('2026-01-10T12:30:00.123Z'));
  for (const invalid of [
    '31/02/2026 12:00',
    '2026-02-30 12:00',
    '2026-02-30T12:00:00Z',
    '01/13/2026 12:00',
    '01/01/2026 24:00',
    '2026-01-10T12:30:00',
    '12/02/26 12:00',
    '',
  ])
    assert.equal(Number.isNaN(applicationCreatedAt(invalid)), true, invalid);
});

test('both domain and general request APIs include all three deployed formats with exact inclusive HK day boundaries', async () => {
  const rows = [
    record('iso-start', '2026-01-14T16:00:00Z'),
    record('iso-end', '2026-01-15T15:59:59.999Z'),
    record('local-start', '2026-01-15 00:00'),
    record('local-end', '2026-01-15 23:59'),
    record('slash-start', '15/01/2026 00:00'),
    record('slash-end', '15/01/2026 23:59'),
    record('iso-before', '2026-01-14T15:59:59.999Z'),
    record('iso-after', '2026-01-15T16:00:00Z'),
    record('local-before', '2026-01-14 23:59'),
    record('local-after', '2026-01-16 00:00'),
    record('slash-before', '14/01/2026 23:59'),
    record('slash-after', '16/01/2026 00:00'),
    record('other-branch', '15/01/2026 12:00', { fromBranchId: 'other' }),
  ];
  for (const domain of [false, true]) {
    const f = fixture(rows, { cap: 1 });
    const api = domain ? createAgentCertificates(f.db, principal).list : createAgentData(f.db, principal).requests;
    const result = await api({ fromDate: '2026-01-15', toDate: '2026-01-15' });
    assert.deepEqual(
      result.data.map((row) => row.id).sort(),
      ['iso-start', 'iso-end', 'local-start', 'local-end', 'slash-start', 'slash-end'].sort(),
    );
    assert.equal(result.nextOffset, null);
    const reads = f.calls.filter((c) => c.table === 'applications');
    assert.ok(reads.length > 6);
    assert.equal(new Set(reads.map((c) => c.signal)).size, 1, 'single total read deadline');
    for (const call of reads) {
      const sql = call.url.searchParams.get('or')!;
      assert.match(sql, /createdAt\.gte/);
      assert.match(sql, /createdAt\.like/);
      assert.match(sql, /\/01\/2026/);
      assert.doesNotMatch(sql, /\/02\/2026/);
      assert.equal(call.url.searchParams.get('fromBranchId'), 'eq.home');
      assert.equal(call.url.searchParams.get('order'), 'createdAt.asc,id.asc');
    }
  }
});

test('candidate cursor advances past out-of-range legacy rows without dropping later matches or duplicating previous pages', async () => {
  const f = fixture(
    [
      record('early-month', '01/01/2026 09:00'),
      record('match-slash', '15/01/2026 12:00'),
      record('late-month', '20/01/2026 12:00'),
      record('match-iso', '2026-01-15T04:00:00Z'),
      record('match-local', '2026-01-15 12:00'),
    ],
    { cap: 1 },
  );
  const api = createAgentCertificates(f.db, principal);
  const range = { fromDate: '2026-01-15', toDate: '2026-01-15', limit: 1 };
  const first = await api.list(range);
  assert.equal(first.data[0].id, 'match-slash');
  assert.equal(first.nextOffset, 2, 'offset includes skipped early legacy candidate');
  const second = await api.list({ ...range, offset: first.nextOffset });
  const third = await api.list({ ...range, offset: second.nextOffset });
  const end = await api.list({ ...range, offset: third.nextOffset });
  assert.deepEqual(
    [first, second, third].flatMap((x) => x.data.map((row) => row.id)).sort(),
    ['match-slash', 'match-iso', 'match-local'].sort(),
  );
  assert.deepEqual(end.data, []);
  assert.equal(end.nextOffset, null);
});

test('month/year crossover SQL includes only touched legacy months and the postfilter rejects unrelated candidates', async () => {
  const f = fixture([
    record('dec', '31/12/2025 23:59'),
    record('jan', '01/01/2026 00:00'),
    record('outside', '20/01/2026 00:00'),
    record('oct', '10/01/2026 12:30'),
  ]);
  const result = await createAgentCertificates(f.db, principal).list({
    fromDate: '2025-12-31',
    toDate: '2026-01-01',
  });
  assert.deepEqual(result.data.map((row) => row.id).sort(), ['dec', 'jan']);
  const sql = f.calls.find((c) => c.table === 'applications')!.url.searchParams.get('or')!;
  assert.match(sql, /\/12\/2025/);
  assert.match(sql, /\/01\/2026/);
  assert.doesNotMatch(sql, /\/11\/2025/);
});

test('a later failed page returns an error instead of already-collected partial results', async () => {
  const f = fixture([record('first', '15/01/2026 09:00'), record('second', '15/01/2026 10:00')], {
    cap: 1,
    failOffset: 1,
  });
  await assert.rejects(
    createAgentCertificates(f.db, principal).list({ fromDate: '2026-01-15', toDate: '2026-01-15' }),
    code('DATA_UNAVAILABLE'),
  );
  assert.equal(f.calls.filter((c) => c.table === 'applications').length, 2);
});

test('malformed selected legacy dates fail visibly and exact-ID lookup remains available for diagnosis', async () => {
  const f = fixture([record('invalid', '31/02/2026 12:00')]);
  const api = createAgentCertificates(f.db, principal);
  await assert.rejects(api.list({ fromDate: '2026-02-01', toDate: '2026-02-28' }), code('DATA_UNAVAILABLE'));
  assert.equal((await api.list({ requestId: 'invalid' })).data[0].id, 'invalid');
});
