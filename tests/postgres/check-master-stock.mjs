// Local PostgreSQL only. No network or production keys.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createCourseFixture } from './course-fixture.mjs';
import { AGENT_SCOPES } from '../../lib/agentTypes.ts';
import { createAgentMasterStock } from '../../lib/agentMasterStock.ts';

process.on('uncaughtException', (e) => {
  console.error(e.message, e.where ?? '', e.stack?.split('\n').slice(-4).join('\n'));
  process.exit(1);
});
const f = await createCourseFixture();
const { db, owner, key } = f;
const rows = async (sql, args = []) => (await db.query(sql, args)).rows;
const migration = (name) => db.exec(readFileSync('docs/database/' + name + '.sql', 'utf8'));
const keys = () => rows('SELECT * FROM public.agent_access_keys');
await db.exec(`RESET ROLE;
CREATE TABLE public.inventory_items (id text PRIMARY KEY,name text NOT NULL,sku text NOT NULL,category text NOT NULL);
CREATE TABLE public.stocks(branch_id text REFERENCES public.branches,item_id text REFERENCES public.inventory_items,
 quantity int NOT NULL DEFAULT 0,min_threshold int DEFAULT 10,is_threshold_enabled boolean DEFAULT true,
 PRIMARY KEY(branch_id,item_id));
CREATE TABLE public.stock_movements(id text PRIMARY KEY,date text NOT NULL,type text NOT NULL,change int NOT NULL,
 operator text NOT NULL,note text,result_qty int,branch_id text,item_id text);
GRANT SELECT,INSERT,UPDATE ON public.stocks,public.stock_movements,public.inventory_items TO service_role;
INSERT INTO public.branches VALUES ('wh','中央倉','warehouse');
INSERT INTO public.inventory_items VALUES ('book','教材','ABC:::hidden','Textbook'),('part','零件','P','Part');
INSERT INTO public.stocks VALUES ('other','book',7,42,false), ('main','book',12,10,true);`);
await migration('master-agent-course-leave');
await migration('agent-stock-ledger');
const old = await keys();
await migration('master-agent-stock');
assert.deepEqual(await keys(), old);
for (const role of ['anon', 'authenticated']) {
  const [priv] = await rows(
    `SELECT has_function_privilege($1,'public.agent_master_stock(uuid,text,text,jsonb)','EXECUTE') AS rpc,
    has_table_privilege($1,'public.agent_stock_receipts','SELECT,INSERT,UPDATE,DELETE') AS receipt`,
    [role],
  );
  assert.deepEqual(priv, { rpc: false, receipt: false });
}
assert.deepEqual(
  await rows("SELECT relrowsecurity FROM pg_class WHERE oid='public.agent_stock_receipts'::regclass"),
  [{ relrowsecurity: true }],
);
await db.exec('SET ROLE service_role');
const selected = ['inventory:read', 'stock-restock:write', 'stock-adjust:write'];
const grants = {
  ...f.grants,
  scopeGrants: Object.fromEntries(selected.map((s) => [s, { branchIds: ['*'], userIds: ['*'] }])),
};
const grant = (s = selected, g = grants) =>
  rows('UPDATE public.agent_access_keys SET scopes=$1,grant_snapshot=$2 WHERE id=$3', [
    s,
    JSON.stringify(g),
    key,
  ]);
const call = async (mode, args, k = key, o = owner) =>
  (await rows('SELECT public.agent_master_stock($1,$2,$3,$4) AS r', [k, o, mode, JSON.stringify(args)]))[0].r;
const base = { branchId: 'other', itemId: 'book', action: 'restock', quantity: 3, reason: '測試入貨' };
const plan = (args) => call('plan', args);
const prepare = async (args, idempotencyKey) => {
  const preview = await plan(args);
  assert.match(preview.version, /^[a-f0-9]{64}$/);
  return { ...args, idempotencyKey, version: preview.version, confirm: true };
};
const apply = (body) => call('apply', body);
const snapshot = async () =>
  Promise.all(
    ['stocks', 'stock_movements', 'agent_stock_receipts'].map((table) =>
      rows('SELECT * FROM public.' + table + ' ORDER BY 1,2'),
    ),
  );
const start = await snapshot();
assert.equal((await plan(base)).error, 'forbidden');
await grant(AGENT_SCOPES);
await assert.rejects(grant(['stock-ledger:write']), /agent_access_keys_scopes_check/);
await grant(['inventory:read', 'stock-restock:write']);
assert.equal((await plan({ ...base, action: 'adjust' })).error, 'forbidden');
await grant(['inventory:read', 'stock-adjust:write']);
assert.equal((await plan(base)).error, 'forbidden');
await grant(['stock-restock:write']);
assert.equal((await plan(base)).error, 'forbidden');
for (const name of ['inventory:read', 'stock-restock:write']) {
  const limited = structuredClone(grants);
  limited.scopeGrants[name].branchIds = ['main'];
  await grant(selected, limited);
  assert.equal((await plan(base)).error, 'forbidden');
}
await grant();
const example = await plan(base);
assert.equal(example.beforeQuantity, 7);
assert.equal(example.afterQuantity, 10);
assert.equal(example.change, 3);
assert.equal(example.sku, 'ABC');
const first = await prepare(base, 'fixture-stock-0001');
const otherPlan = await prepare({ ...base, action: 'adjust', quantity: 9 }, 'fixture-stock-0002');
for (const patch of [
  { confirm: false },
  { version: '0'.repeat(64) },
  { branchId: 'main' },
  { action: 'adjust' },
  { reason: 'new' },
  { quantity: 4 },
]) {
  assert.ok((await apply({ ...first, ...patch })).error);
}
for (const patch of [
  { action: 'transfer' },
  { quantity: -1 },
  { quantity: 0 },
  { quantity: 2.2 },
  { quantity: 2147483647 },
  { branchId: '*' },
  { itemId: 'part' },
  { branchId: 'unknown' },
  { itemId: 'unknown' },
  { reason: '' },
  { action: 'adjust', quantity: 7 },
]) {
  assert.ok((await plan({ ...base, ...patch })).error);
}
for (const role of ['admin', 'tutor', 'trainee', 'resigned']) {
  await rows('UPDATE public.users SET role=$1 WHERE id=$2', [role, owner]);
  assert.equal((await apply(first)).error, 'forbidden');
}
await rows("UPDATE public.users SET role='master' WHERE id=$1", [owner]);
await rows('UPDATE public.agent_access_keys SET revoked_at=now()');
assert.equal((await apply(first)).error, 'forbidden');
await rows('UPDATE public.agent_access_keys SET revoked_at=NULL');
assert.equal((await call('apply', first, key, 'tutor')).error, 'forbidden');
await grant(['inventory:read', 'stock-adjust:write']);
assert.equal((await apply(first)).error, 'forbidden');
await grant();
assert.equal((await call('reconcile', first)).error, 'missing');
assert.deepEqual(await snapshot(), start);
console.log('Migration, preview, role, scopes, revocation, category and input checks passed');

const receipt = await apply(first);
assert.equal(receipt.confirmed, true);
assert.equal(receipt.replayed, false);
const [stocks, movements, receipts] = await snapshot();
assert.deepEqual(stocks, [start[0][0], { ...start[0][1], quantity: 10 }]);
assert.equal(receipts.length, 1);
assert.equal(movements.length, 1);
assert.equal(movements[0].id, receipt.movementId);
assert.equal(movements[0].type, 'Restock');
assert.equal(movements[0].operator, 'boss');
assert.equal(movements[0].change, 3);
assert.equal(movements[0].result_qty, 10);
assert.match(movements[0].note, /測試入貨/);
assert.equal((await apply(otherPlan)).error, 'conflict');
assert.equal((await apply({ ...first, reason: 'different' })).error, 'conflict');
for (const mode of ['apply', 'reconcile'])
  assert.deepEqual(await call(mode, first), { ...receipt, replayed: true });
await rows('UPDATE public.users SET "branchId"=$1 WHERE id=$2', ['other', owner]);
assert.equal((await call('reconcile', first)).error, 'forbidden');
await rows('UPDATE public.users SET "branchId"=$1 WHERE id=$2', ['main', owner]);
await rows("UPDATE public.agent_access_keys SET expires_at=now()-interval '1 day'");
assert.equal((await apply(first)).error, 'forbidden');
await rows("UPDATE public.agent_access_keys SET expires_at=now()+interval '1 day'");
assert.deepEqual(await snapshot(), [stocks, movements, receipts]);
const zero = await prepare({ ...base, action: 'adjust', quantity: 0 }, 'fixture-stock-0003');
assert.equal((await apply(zero)).confirmed, true);
assert.deepEqual(
  await rows("SELECT type,change,result_qty FROM public.stock_movements WHERE type='Stocktake'"),
  [{ type: 'Stocktake', change: -10, result_qty: 0 }],
);
assert.deepEqual(await apply(first), { ...receipt, replayed: true });
assert.equal((await rows("SELECT quantity FROM public.stocks WHERE branch_id='other'"))[0].quantity, 0);
const stale = await prepare(base, 'fixture-stock-0004');
await rows("UPDATE public.stocks SET quantity=1 WHERE branch_id='other'");
await rows("UPDATE public.stocks SET quantity=0 WHERE branch_id='other'");
assert.equal((await apply(stale)).error, 'conflict');
const rename = await prepare(base, 'fixture-stock-0006');
await rows("UPDATE public.inventory_items SET name='新名稱' WHERE id='book'");
assert.equal((await apply(rename)).error, 'conflict');
console.log(
  'Atomic delta/target, unrelated rows, replay, overlapping plans and intervening edit checks passed',
);

// Force failure of the last insert and verify the whole transaction rolls back.
const warehouse = { ...base, branchId: 'wh' };
const fresh = await prepare(warehouse, 'fixture-stock-0005');
const beforeFailure = await snapshot();
for (const table of ['stock_movements', 'agent_stock_receipts']) {
  await db.exec(
    'RESET ROLE; ALTER TABLE public.' +
      table +
      ' ADD CONSTRAINT test_fail CHECK(false) NOT VALID; SET ROLE service_role',
  );
  let failure;
  try {
    failure = (await apply(fresh)).error;
  } catch (e) {
    failure = e.code;
  }
  assert.ok(failure);
  assert.deepEqual(await snapshot(), beforeFailure);
  await db.exec(
    'RESET ROLE; ALTER TABLE public.' + table + ' DROP CONSTRAINT test_fail; SET ROLE service_role',
  );
}
const calls = [];
const api = createAgentMasterStock(
  {
    rpc(name, { p_key, p_owner, p_mode, p_args }) {
      assert.equal(name, 'agent_master_stock');
      return {
        async abortSignal() {
          calls.push(p_mode);
          const data = await call(p_mode, p_args, p_key, p_owner);
          if (p_mode === 'apply' && data.confirmed) throw Error('Lost response after commit');
          return { data };
        },
      };
    },
  },
  { id: key, ownerId: owner, ownerRole: 'master', scopes: selected, ...grants },
);
const preview = await api.plan(warehouse);
const res = await api.apply({ ...warehouse, version: preview.version, confirm: true }, fresh.idempotencyKey);
assert.deepEqual(calls, ['plan', 'apply', 'reconcile']);
assert.equal(res.confirmed, true);
assert.equal(res.replayed, true);
assert.equal((await rows("SELECT quantity FROM public.stocks WHERE branch_id='wh'"))[0].quantity, 3);
assert.equal((await snapshot())[1].length, 3);
console.log('Rollback, new warehouse stock and lost response recovery passed');
await db.close();
