import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { transformSync } from 'esbuild';
import { decodeClaimNotes, isPhysicalClaim } from '../lib/expenseClaimMetadata';

function fixture(read: () => Promise<any>) {
  const source = readFileSync(new URL('../pages/ExpenseClaims.tsx', import.meta.url), 'utf8');
  const start = source.indexOf('  const loadData = useCallback(');
  const marker = source.includes('  const assertClaimWritable') ? '\n  const assertClaimWritable' : '\n  useEffect(() => {';
  const code = source.slice(start, source.indexOf(marker, start));
  assert.ok(start > 0 && code.includes('claimReadVersion'));
  const state: any = { claims: [{ id: 'confirmed-current-owner', amount: 12 }], error: null };
  const sandbox: any = {
    useCallback: (fn: any) => fn, claimScope: 'current:tutor:home', claimScopeRef: { current: 'current:tutor:home' }, claimReadVersion: { current: 0 },
    fetchAllSupabaseRows: async (table: string) => { assert.equal(table, 'expense_claims'); return read(); },
    setClaims: (rows: any[]) => { state.claims = rows; }, setClaimReadError: (value: any) => { state.error = value; },
    setIsReadUnconfirmed: (value: boolean) => { state.error = value; }, setLoading() {}, setIsSyncing() {},
    localStorage: { getItem() { throw new Error('Must never read another account\'s legacy cache'); } },
    saveLocalClaims() {}, decodeClaimNotes, isPhysicalClaim,
    storedClaimField: (row: any, key: string, alias: string) => Object.hasOwn(row, key) ? row[key] : row[alias],
    UserRole: { TUTOR: 'tutor' }, getNowTimestamp: () => '2026-12-02T00:00:00Z', console: { error() {} },
  };
  vm.createContext(sandbox);
  vm.runInContext(transformSync(code + '\nglobalThis.read = loadData;', { loader: 'ts' }).code, sandbox);
  return { state, sandbox, load: sandbox.read as () => Promise<void> };
}

test('actual expense loader keeps only this mounted owner snapshot after failure and never imports legacy cache', async () => {
  for (const read of [async () => ({ data: null, error: { code: '403' } }), async () => { throw new Error('offline'); }]) {
    const f = fixture(read); await f.load();
    assert.equal(f.state.claims[0].id, 'confirmed-current-owner'); assert.ok(f.state.error);
  }
});

test('actual successful empty expense response stays empty and a fresh row never merges cached review/payment data', async () => {
  const f = fixture(async () => ({ data: [], error: null })); await f.load(); assert.equal(f.state.claims.length, 0);
  const fresh = fixture(async () => ({ data: [{ id: 'own-claim', applicant_id: 'current', amount: 0, status: 'pending', notes: null, reviewed_at: null, payment_account_info: null }], error: null }));
  await fresh.load(); assert.equal(fresh.state.claims.length, 1); assert.equal(fresh.state.claims[0].amount, 0);
  assert.equal(fresh.state.claims[0].status, 'pending'); assert.ok(!fresh.state.claims[0].reviewedAt); assert.ok(!fresh.state.claims[0].paymentAccountInfo);
});

test('actual late expense response cannot populate a different signed-in owner or an invalidated read', async () => {
  for (const changeScope of [true, false]) {
    let done!: (value: any) => void; const f = fixture(() => new Promise(resolve => { done = resolve; })); const pending = f.load();
    f.state.claims = [];
    if (changeScope) f.sandbox.claimScopeRef.current = 'other:admin:other'; else f.sandbox.claimReadVersion.current++;
    done({ data: [{ id: 'old-owner-private-claim', amount: 500 }], error: null }); await pending;
    assert.equal(f.state.claims.length, 0);
  }
});
