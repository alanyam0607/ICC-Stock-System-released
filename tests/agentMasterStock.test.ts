import test from 'node:test';
import assert from 'node:assert/strict';
import { createAgentMasterStock, masterStockActions, masterStockOperation } from '../lib/agentMasterStock';
import { AgentApiError, type AgentDatabase, type AgentPrincipal } from '../lib/agentTypes';

type Row = Record<string, any>;
const grant = { branchIds: ['*'], userIds: ['*'] };
const principal: AgentPrincipal = {
  id: '00000000-0000-4000-8000-000000000001',
  ownerId: 'master-1',
  ownerRole: 'master',
  branchIds: ['main'],
  userIds: ['master-1'],
  scopes: ['inventory:read', 'stock-restock:write', 'stock-adjust:write'],
  scopeGrants: { 'inventory:read': grant, 'stock-restock:write': grant, 'stock-adjust:write': grant },
};
const intent = {
  action: 'restock',
  branchId: 'warehouse',
  itemId: 'item-1',
  quantity: 5,
  reason: 'Received physical delivery',
};
const version = 'a'.repeat(64),
  requestKey = 'stock-operation-0001';
const applyBody = { ...intent, version, confirm: true };
const code = (value: string) => (error: unknown) => error instanceof AgentApiError && error.code === value;

function fixture(behavior?: (mode: string, args: Row, result: Row) => any) {
  const calls: { name: string; key: unknown; owner: unknown; mode: string; args: Row; signal?: AbortSignal }[] =
    [];
  const db: AgentDatabase = {
    from() {
      throw Error('Master stock must use its transaction RPC, never direct table writes.');
    },
    rpc(name, params) {
      const call = {
        name,
        key: params.p_key,
        owner: params.p_owner,
        mode: String(params.p_mode),
        args: structuredClone(params.p_args) as Row,
      } as (typeof calls)[number];
      calls.push(call);
      return {
        async abortSignal(signal: AbortSignal) {
          call.signal = signal;
          const { confirm: _confirm, idempotencyKey: _key, ...payload } = call.args;
          const afterQuantity = payload.action === 'restock' ? 10 + payload.quantity : payload.quantity;
          const state = {
            ...payload,
            branchName: 'Fixture warehouse',
            itemName: 'Fixture material',
            sku: 'SKU-1',
            beforeQuantity: 10,
            afterQuantity,
            change: afterQuantity - 10,
            stockExists: true,
            version,
          };
          const result =
            call.mode === 'plan'
              ? { ...state, plannedAt: '2026-12-02T04:15:00.123Z' }
              : {
                  ...state,
                  confirmed: true,
                  replayed: call.mode === 'reconcile',
                  idempotencyKey: call.args.idempotencyKey,
                  movementId: 'AGENT-STOCK-fixture',
                  decidedAt: '2026-12-02T04:16:00.123456+00:00',
                };
          return behavior ? behavior(call.mode, call.args, result) : { data: result, error: null };
        },
      };
    },
  };
  return { db, calls, service: createAgentMasterStock(db, principal) };
}

test('plan reads one RPC, binds the exact warehouse target and projects only safe fields', async () => {
  const f = fixture((_mode, _args, result) => ({
    data: { ...result, private: 'secret', rawUser: { password: 'never expose' } },
  }));
  const result = await f.service.plan({ ...intent, reason: ` ${intent.reason} ` });
  assert.equal(result.branchId, 'warehouse');
  assert.equal(result.beforeQuantity, 10);
  assert.equal(result.afterQuantity, 15);
  assert.equal(result.change, 5);
  assert.equal(result.reason, intent.reason);
  assert.equal(result.version, version);
  assert.equal('private' in result, false);
  assert.equal('rawUser' in result, false);
  assert.equal('confirmed' in result, false);
  assert.deepEqual(
    f.calls.map((call) => call.mode),
    ['plan'],
  );
  assert.equal(f.calls[0].name, 'agent_master_stock');
  assert.equal(f.calls[0].key, principal.id);
  assert.equal(f.calls[0].owner, principal.ownerId);
  assert.ok(f.calls[0].signal instanceof AbortSignal);
  assert.deepEqual(f.calls[0].args, intent);
});

test('apply is one confirmed RPC with exact original version, reason and header key', async () => {
  const f = fixture();
  const result = await f.service.apply(applyBody, requestKey);
  assert.equal(result.confirmed, true);
  assert.equal(result.replayed, false);
  assert.equal(result.idempotencyKey, requestKey);
  assert.equal(result.movementId, 'AGENT-STOCK-fixture');
  assert.equal(result.reason, intent.reason);
  assert.equal('confirm' in result, false);
  assert.equal('plannedAt' in result, false);
  assert.deepEqual(
    f.calls.map((call) => call.mode),
    ['apply'],
  );
  assert.deepEqual(f.calls[0].args, { ...applyBody, idempotencyKey: requestKey });
});

test('restock and absolute adjustment are independent grants and require inventory read', async () => {
  for (const action of ['restock', 'adjust'] as const) {
    const allowed = {
      ...principal,
      scopes: ['inventory:read', `stock-${action}:write`] as AgentPrincipal['scopes'],
    };
    const f = fixture();
    const service = createAgentMasterStock(f.db, allowed);
    await service.plan({ ...intent, action, quantity: 3 });
    const other = action === 'restock' ? 'adjust' : 'restock';
    await assert.rejects(service.plan({ ...intent, action: other }), code('INSUFFICIENT_SCOPE'));
    const withoutRead = { ...allowed, scopes: allowed.scopes.filter((scope) => scope !== 'inventory:read') };
    await assert.rejects(
      createAgentMasterStock(f.db, withoutRead).plan({ ...intent, action }),
      code('INSUFFICIENT_SCOPE'),
    );
    assert.equal(f.calls.length, 1);
  }
});

test('legacy credentials, non-Master roles and narrowed grants cannot call the transaction', async () => {
  const actors: AgentPrincipal[] = [
    { ...principal, ownerId: undefined },
    { ...principal, ownerRole: 'admin' },
    { ...principal, ownerRole: 'tutor' },
    { ...principal, scopeGrants: undefined },
    {
      ...principal,
      scopeGrants: { ...principal.scopeGrants, 'inventory:read': { branchIds: ['main'], userIds: ['*'] } },
    },
    {
      ...principal,
      scopeGrants: {
        ...principal.scopeGrants,
        'stock-restock:write': { branchIds: ['*'], userIds: ['master-1'] },
      },
    },
  ];
  for (const actor of actors) {
    const f = fixture();
    await assert.rejects(
      createAgentMasterStock(f.db, actor).apply(applyBody, requestKey),
      code('MASTER_REQUIRED'),
    );
    assert.equal(f.calls.length, 0);
    assert.ok(!masterStockActions(actor).includes('restock'));
  }
});

test('invalid fields, negative/fractional/overflow quantities and absent confirmation cause no RPC', async () => {
  const badPlans = [
    { ...intent, action: 'transfer' },
    { ...intent, ownerId: 'someone-else' },
    { ...intent, branchId: '*' },
    { ...intent, branchId: ' warehouse' },
    { ...intent, itemId: 'item 1' },
    { ...intent, quantity: 0 },
    { ...intent, quantity: -1 },
    { ...intent, quantity: 0.5 },
    { ...intent, quantity: '5' },
    { ...intent, quantity: 2_147_483_648 },
    { ...intent, quantity: NaN },
    { ...intent, quantity: Infinity },
    { ...intent, action: 'adjust', quantity: -1 },
    { ...intent, reason: ' ' },
    { ...intent, reason: 'x'.repeat(501) },
    { ...intent, reason: 'line\nline' },
    { ...intent, version },
    null,
  ];
  const f = fixture();
  for (const body of badPlans)
    await assert.rejects(f.service.plan(body), (error) => error instanceof AgentApiError && error.status === 400);
  for (const body of [
    intent,
    { ...applyBody, confirm: false },
    { ...applyBody, version: 'old' },
    { ...applyBody, idempotencyKey: requestKey },
  ]) {
    await assert.rejects(
      f.service.apply(body, requestKey),
      (error) => error instanceof AgentApiError && error.status === 400,
    );
  }
  await assert.rejects(f.service.apply(applyBody, 'short'), code('IDEMPOTENCY_KEY_REQUIRED'));
  assert.equal(f.calls.length, 0);
});

test('adjustment to zero and repairing negative legacy stock preserve exact arithmetic', async () => {
  const zero = await fixture().service.plan({ ...intent, action: 'adjust', quantity: 0 });
  assert.equal(zero.afterQuantity, 0);
  assert.equal(zero.change, -10);
  const negative = fixture((_mode, args, result) => ({
    data: {
      ...result,
      beforeQuantity: -5,
      afterQuantity: args.action === 'restock' ? 0 : args.quantity,
      change: 5,
    },
  }));
  const result = await negative.service.plan(intent);
  assert.equal(result.beforeQuantity, -5);
  assert.equal(result.afterQuantity, 0);
  assert.equal(result.change, 5);
});

test('lost response reconciles the identical receipt without issuing a second apply', async () => {
  const f = fixture((mode, _args, result) => {
    if (mode === 'apply') throw Error('private transport details');
    return { data: result };
  });
  const result = await f.service.apply(applyBody, requestKey);
  assert.equal(result.confirmed, true);
  assert.equal(result.replayed, true);
  assert.deepEqual(
    f.calls.map((call) => call.mode),
    ['apply', 'reconcile'],
  );
  assert.deepEqual(f.calls[0].args, f.calls[1].args);
});

test('known SQL rejection never falls back to a write or receipt lookup', async () => {
  for (const sqlError of [
    'forbidden',
    'missing',
    'category',
    'ambiguous',
    'data',
    'overflow',
    'no_changes',
    'conflict',
    'busy',
    'invalid',
  ]) {
    const f = fixture(() => ({ data: { error: sqlError, detail: 'private database value' } }));
    await assert.rejects(
      f.service.apply(applyBody, requestKey),
      (error) => error instanceof AgentApiError && error.status < 500 && !error.message.includes('private'),
    );
    assert.deepEqual(
      f.calls.map((call) => call.mode),
      ['apply'],
    );
  }
});

test('uncertain or malformed receipt cannot produce success from a balance alone', async () => {
  const corruptions = [
    { confirmed: false },
    { replayed: false },
    { version: 'b'.repeat(64) },
    { idempotencyKey: 'other-request-0001' },
    { branchId: 'other' },
    { itemId: 'other' },
    { action: 'adjust' },
    { quantity: 6 },
    { reason: 'changed' },
    { change: 4 },
    { afterQuantity: 16 },
    { beforeQuantity: 9 },
    { stockExists: false },
    { movementId: '' },
    { movementId: 'bad\nvalue' },
    { decidedAt: 'yesterday' },
  ];
  for (const corruption of corruptions) {
    const f = fixture((mode, _args, result) =>
      mode === 'apply' ? { error: { message: 'private statement' } } : { data: { ...result, ...corruption } },
    );
    await assert.rejects(f.service.apply(applyBody, requestKey), code('STOCK_OPERATION_UNCONFIRMED'));
    assert.deepEqual(
      f.calls.map((call) => call.mode),
      ['apply', 'reconcile'],
    );
  }
  const missing = fixture((mode) => (mode === 'apply' ? { data: null } : { data: { error: 'missing' } }));
  await assert.rejects(missing.service.apply(applyBody, requestKey), code('STOCK_OPERATION_UNCONFIRMED'));
});

test('invalid preview math or database response is a read failure, never a confirmed plan', async () => {
  for (const corruption of [
    { afterQuantity: 14 },
    { change: 0 },
    { version: '' },
    { sku: 123 },
    { plannedAt: 'invalid' },
    { stockExists: false },
  ]) {
    const f = fixture((_mode, _args, result) => ({ data: { ...result, ...corruption } }));
    await assert.rejects(f.service.plan(intent), code('STOCK_PLAN_UNAVAILABLE'));
    assert.deepEqual(
      f.calls.map((call) => call.mode),
      ['plan'],
    );
  }
});

test('discovery schemas can expose exactly one authorized action with the right numeric meaning', () => {
  for (const action of ['restock', 'adjust'] as const) {
    const actor = {
      ...principal,
      scopes: ['inventory:read', `stock-${action}:write`] as AgentPrincipal['scopes'],
    };
    assert.deepEqual(masterStockActions(actor), [action]);
    const operation = masterStockOperation('apply', masterStockActions(actor));
    const variants = operation.requestBody.content['application/json'].schema.oneOf;
    assert.equal(variants.length, 1);
    assert.equal(variants[0].properties.action.const, action);
    assert.equal(variants[0].properties.quantity.minimum, action === 'restock' ? 1 : 0);
    assert.deepEqual(operation['x-required-scopes'], ['inventory:read', `stock-${action}:write`]);
    assert.equal(operation.parameters?.[0].name, 'Idempotency-Key');
  }
  assert.equal('parameters' in masterStockOperation('plan'), false);
});
