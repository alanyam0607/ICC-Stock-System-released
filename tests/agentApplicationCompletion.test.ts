import test from 'node:test';
import assert from 'node:assert/strict';
import { branchActions, branchPatch, projectBranchItems } from '../lib/agentBranchApproval';
import { tqukActions, tqukPatch } from '../lib/agentTqukApproval';
import { createMasterReview, digest, reviewPaths } from '../lib/agentMasterReview';
import { AgentApiError, type AgentPrincipal } from '../lib/agentTypes';

type Row = Record<string, any>;
const row = (overrides: Row = {}): Row => ({
  id: 'account-1',
  type: 'Account',
  status: 'Partially Confirmed',
  fromBranchId: 'branch-a',
  toBranchId: 'hq',
  referenceId: 'INV-1',
  items: [
    {
      itemId: 'course',
      requestedQty: 1,
      confirmedQty: 1,
      studentName: 'Student A',
      accountUser: 'existing-private-login',
      legacy: { preserve: true },
    },
    { itemId: 'course', requestedQty: 1, confirmedQty: 1, studentName: 'Student B' },
  ],
  ...overrides,
});
const key = 'payment-test-key-0001';
const version = 'a'.repeat(64);
const principal: AgentPrincipal = {
  id: 'key-1',
  ownerId: 'owner-1',
  ownerRole: 'master',
  branchIds: ['*'],
  userIds: ['*'],
  scopes: ['applications-review:read', 'applications-review:write'],
  scopeGrants: {
    'applications-review:read': { branchIds: ['*'], userIds: ['*'] },
    'applications-review:write': { branchIds: ['*'], userIds: ['*'] },
  },
};
const intent = (decision: Row, overrides: Row = {}): Row => ({
  recordId: 'account-1',
  branchId: 'branch-a',
  version,
  confirm: true,
  decision,
  ...overrides,
});
const code = (expected: string) => (error: unknown) => error instanceof AgentApiError && error.code === expected;

test('payment mirrors all six Portal transitions without changing items, stock or dispatch data', () => {
  for (const type of ['Material', 'Part', 'Certificate', 'Account', 'Exam', 'TQUK']) {
    const source = row({ type, status: 'Pending Payment' });
    const before = structuredClone(source);
    const actions = type === 'TQUK' ? tqukActions : branchActions;
    const patch = type === 'TQUK' ? tqukPatch : branchPatch;
    assert.deepEqual(actions(source), ['confirm_payment']);
    assert.deepEqual(patch(source, { action: 'confirm_payment' }), {
      status: type === 'TQUK' ? 'Confirmed' : 'Partially Confirmed',
    });
    assert.deepEqual(source, before);
    for (const extra of [{ status: 'Shipped' }, { items: [] }, { paidBy: 'other' }, { referenceId: 'replace' }])
      assert.throws(
        () => patch(source, { action: 'confirm_payment', ...extra }),
        (error) => error instanceof AgentApiError && error.status === 400,
      );
    for (const status of ['Pending', 'Partially Confirmed', 'Confirmed', 'Shipped', 'Completed'])
      assert.ok(!actions({ ...source, status }).includes('confirm_payment'));
  }
});

test('credential subsets fill only missing fields and preserve indices, existing secrets and metadata', () => {
  const source = row();
  const original = structuredClone(source);
  assert.deepEqual(branchActions(source), ['fill_credentials']);
  assert.deepEqual(
    branchPatch(source, { action: 'fill_credentials', items: [{ index: 0, password: 'new-private-password' }] }),
    {
      status: 'Partially Confirmed',
      items: [{ index: 0, accountPass: 'new-private-password' }],
    },
  );
  assert.deepEqual(
    branchPatch(source, {
      action: 'fill_credentials',
      items: [{ index: 1, username: 'new-user', password: 'new-pass' }],
    }),
    {
      status: 'Partially Confirmed',
      items: [{ index: 1, accountUser: 'new-user', accountPass: 'new-pass' }],
    },
  );
  assert.deepEqual(source, original);
  const projected = projectBranchItems(source);
  assert.deepEqual(
    projected.map((item) => [
      item.index,
      item.accountLoginId,
      item.hasAccountUser,
      item.hasAccountPass,
      item.credentialsComplete,
    ]),
    [
      [0, 'existing-private-login', true, false, false],
      [1, null, false, false, false],
    ],
  );
  assert.doesNotMatch(JSON.stringify(projected), /accountUser|accountPass|legacy/);
});

test('credential writes reject value probes, overwrites, incomplete pairs, extra fields, duplicate/out-of-range indices and whitespace', () => {
  const source = row();
  for (const username of ['existing-private-login', 'replacement'])
    assert.throws(
      () => branchPatch(source, { action: 'fill_credentials', items: [{ index: 0, username, password: 'new' }] }),
      code('CREDENTIALS_ALREADY_SET'),
    );
  assert.throws(
    () => branchPatch(source, { action: 'fill_credentials', items: [{ index: 1, username: 'only' }] }),
    code('INCOMPLETE_CREDENTIALS'),
  );
  for (const items of [
    [],
    [{ index: 2, password: 'x' }],
    [{ index: -1, password: 'x' }],
    [{ index: '0', password: 'x' }],
    [{ index: 0 }],
    [{ index: 0, accountPass: 'x' }],
    [{ index: 0, password: 'x', studentName: 'changed' }],
    [
      { index: 0, password: 'x' },
      { index: 0, password: 'y' },
    ],
  ])
    assert.throws(() => branchPatch(source, { action: 'fill_credentials', items }), code('INVALID_CREDENTIALS'));
  for (const password of ['', ' ', ' leading', 'trailing ', 'line\nbreak', 'x'.repeat(201), 5, null])
    assert.throws(
      () => branchPatch(source, { action: 'fill_credentials', items: [{ index: 0, password }] }),
      code('INVALID_CREDENTIALS'),
    );
  for (const type of ['Exam', 'Material', 'Certificate', 'TQUK'])
    assert.ok(!branchActions({ ...source, type }).includes('fill_credentials'));
  for (const status of ['Pending', 'Pending Payment', 'Confirmed', 'Shipped', 'Completed'])
    assert.ok(!branchActions({ ...source, status }).includes('fill_credentials'));
  assert.ok(
    !branchActions(row({ items: [{ itemId: 'course', accountUser: 'u', accountPass: 'p' }] })).includes(
      'fill_credentials',
    ),
  );
});

function fixture(record = row(), owner = principal) {
  const calls: { name: string; args: Row }[] = [];
  const state = {
    record: structuredClone(record),
    version,
    isHeadOfficeMaster: true,
    reviewerBranchId: 'hq',
    loseReply: false,
    unavailable: false,
    badReceipt: {} as Row,
    receipts: new Map<string, Row>(),
    writeError: '',
  };
  const api = createMasterReview(
    {
      from() {
        throw Error('No direct table access permitted');
      },
      rpc(name, args: Row) {
        calls.push({ name, args: structuredClone(args) });
        return {
          async abortSignal(signal: AbortSignal) {
            assert.ok(signal instanceof AbortSignal);
            assert.equal(name, 'agent_master_application_action');
            assert.equal(args.p_kind, undefined);
            if (state.unavailable) throw Error('private database details');
            if (!args.p_version)
              return {
                data: {
                  asOf: '2026-12-04T00:00:00Z',
                  reviewer: 'Master',
                  isHeadOfficeMaster: state.isHeadOfficeMaster,
                  reviewerBranchId: state.reviewerBranchId,
                  rows: [{ record: state.record, version: state.version, branchName: 'Branch A' }],
                },
              };
            assert.deepEqual(args.p_query, { recordId: 'account-1', branchId: 'branch-a' });
            if (state.writeError) return { data: { error: state.writeError } };
            const previous = state.receipts.get(args.p_idempotency_key);
            if (previous)
              return {
                data:
                  previous.hash === args.p_hash && previous.version === args.p_version
                    ? { ...previous, replayed: true, ...state.badReceipt }
                    : { error: 'conflict' },
              };
            if (!args.p_patch || args.p_version !== state.version) return { data: { error: 'conflict' } };
            const receipt = {
              confirmed: true,
              replayed: false,
              recordId: state.record.id,
              branchId: state.record.fromBranchId,
              version: args.p_version,
              action: args.p_action,
              status: args.p_patch.status,
              decidedAt: '2026-12-04T00:00:00Z',
              idempotencyKey: args.p_idempotency_key,
              hash: args.p_hash,
            };
            state.receipts.set(args.p_idempotency_key, receipt);
            if (args.p_patch.items)
              for (const { index, ...patch } of args.p_patch.items)
                Object.assign(state.record.items[index], patch);
            state.record.status = args.p_patch.status;
            state.version = 'b'.repeat(64);
            if (state.loseReply) throw Error('response lost');
            return { data: { ...receipt, ...state.badReceipt } };
          },
        };
      },
    },
    owner,
    'applications',
  );
  return { api, calls, state };
}

test('new actions require fresh HQ and destination verification and both scopes; read-only queues never offer writes', async () => {
  for (const change of [{ isHeadOfficeMaster: false }, { reviewerBranchId: 'other-hq' }]) {
    const f = fixture();
    Object.assign(f.state, change);
    assert.deepEqual((await f.api.list({})).data[0].allowedActions, []);
    await assert.rejects(
      f.api.decide(intent({ action: 'fill_credentials', items: [{ index: 0, password: 'new' }] }), key),
      code('MASTER_REQUIRED'),
    );
    assert.ok(f.calls.every((call) => !call.args.p_version));
  }
  const readOnly = fixture(row(), { ...principal, scopes: ['applications-review:read'] });
  assert.deepEqual((await readOnly.api.list({})).data[0].allowedActions, []);
  await assert.rejects(
    readOnly.api.decide(intent({ action: 'fill_credentials', items: [] }), key),
    code('INSUFFICIENT_SCOPE'),
  );
  const narrowed = fixture(row(), {
    ...principal,
    scopeGrants: {
      ...principal.scopeGrants,
      'applications-review:write': { branchIds: ['branch-a'], userIds: ['*'] },
    },
  });
  assert.deepEqual((await narrowed.api.list({})).data[0].allowedActions, []);
  await assert.rejects(
    narrowed.api.decide(intent({ action: 'fill_credentials', items: [] }), key),
    code('MASTER_REQUIRED'),
  );
  const f = fixture();
  for (const invalidKey of [undefined, 'short', 'x'.repeat(129), 'x'.repeat(16) + '.'])
    await assert.rejects(
      f.api.decide(intent({ action: 'fill_credentials', items: [] }), invalidKey),
      code('IDEMPOTENCY_KEY_REQUIRED'),
    );
  assert.equal(f.calls.length, 0);
});

test('SQL errors remain sanitized and busy recovery never repeats a write', async () => {
  for (const [sql, expected, status] of [
    ['invalid', 'INVALID_REVIEW', 400],
    ['forbidden', 'MASTER_REQUIRED', 403],
    ['conflict', 'REVIEW_CONFLICT', 409],
    ['missing', 'REVIEW_CONFLICT', 409],
    ['busy', 'REVIEW_UNCONFIRMED', 503],
  ] as const) {
    const f = fixture(row({ status: 'Pending Payment' }));
    f.state.writeError = sql;
    await assert.rejects(
      f.api.decide(intent({ action: 'confirm_payment' }), key),
      (error) => error instanceof AgentApiError && error.code === expected && error.status === status,
    );
    assert.equal(f.calls.filter((call) => call.args.p_patch).length, 1);
    assert.equal(
      f.calls.filter((call) => call.args.p_version && !call.args.p_patch).length,
      sql === 'busy' ? 1 : 0,
    );
  }
});

test('a lost credential write response reconciles once with no second patch; no existing or new secrets escape the receipt', async () => {
  const f = fixture();
  f.state.loseReply = true;
  const decision = { action: 'fill_credentials', items: [{ index: 0, password: 'new-private-password' }] };
  const result = await f.api.decide(intent(decision), key);
  assert.equal(result.replayed, true);
  assert.equal(result.idempotencyKey, key);
  assert.doesNotMatch(JSON.stringify(result), /private|password|accountPass|accountUser|hash|items/);
  const writes = f.calls.filter((call) => call.args.p_patch);
  assert.equal(writes.length, 1);
  assert.deepEqual(writes[0].args.p_patch, {
    status: 'Partially Confirmed',
    items: [{ index: 0, accountPass: 'new-private-password' }],
  });
  assert.doesNotMatch(JSON.stringify(writes), /existing-private-login|legacy/);
  assert.equal(f.calls.at(-1)?.args.p_hash, digest({ idempotencyKey: key, decision }));
  assert.notEqual(f.calls.at(-1)?.args.p_hash, digest(decision));
  assert.equal(f.calls.at(-1)?.args.p_idempotency_key, key);
  assert.equal(f.calls.at(-1)?.args.p_patch, undefined);
  assert.equal((await f.api.decide(intent(decision), key)).replayed, true);
  assert.equal(f.calls.filter((call) => call.args.p_patch).length, 1);
  await assert.rejects(
    f.api.decide(intent({ ...decision, items: [{ index: 0, password: 'changed-intent' }] }), key),
    code('REVIEW_CONFLICT'),
  );
});

test('payment replay is bound to the original version, key and exact action and never retries an unknown write', async () => {
  const f = fixture(row({ type: 'TQUK', status: 'Pending Payment' }));
  const result = await f.api.decide(intent({ action: 'confirm_payment' }), key);
  assert.equal(result.status, 'Confirmed');
  assert.equal(result.replayed, false);
  assert.deepEqual(f.calls.find((call) => call.args.p_patch)?.args.p_patch, { status: 'Confirmed' });
  assert.equal((await f.api.decide(intent({ action: 'confirm_payment' }), key)).replayed, true);
  await assert.rejects(f.api.decide(intent({ action: 'confirm_payment' }), key + '-new'), code('REVIEW_CONFLICT'));
  for (const mismatch of [{ idempotencyKey: 'other' }, { hash: '0'.repeat(64) }, { status: 'Shipped' }]) {
    const bad = fixture(row({ status: 'Pending Payment' }));
    bad.state.badReceipt = mismatch;
    await assert.rejects(bad.api.decide(intent({ action: 'confirm_payment' }), key), code('REVIEW_UNCONFIRMED'));
    assert.equal(bad.calls.filter((call) => call.args.p_patch).length, 1);
    assert.equal(bad.calls.filter((call) => call.args.p_version && !call.args.p_patch).length, 1);
  }
});

test('application discovery documents the conditional header, safe flags, action enum and immutable credentials', () => {
  const path: any = reviewPaths['/master/applications'];
  const schema = path.get.responses['200'].content['application/json'].schema;
  assert.deepEqual(schema.required, ['requestId', 'data', 'nextOffset', 'asOf']);
  const record = schema.properties.data.items.properties;
  assert.ok(record.allowedActions.items.enum.includes('confirm_payment'));
  assert.ok(record.allowedActions.items.enum.includes('fill_credentials'));
  assert.equal(record.items.items.properties.hasAccountPass.type, 'boolean');
  assert.deepEqual(record.items.items.properties.accountLoginId.type, ['string', 'null']);
  assert.match(path.get.description, /accountLoginId/);
  const put: any = reviewPaths['/master/applications/decision'].put;
  assert.equal(put.parameters[0].name, 'Idempotency-Key');
  assert.equal(put.parameters[0].required, false);
  const schemas = put.requestBody.content['application/json'].schema.properties.decision.oneOf;
  const credentials = schemas.find((item: any) => item.properties.action.enum.includes('fill_credentials'));
  assert.equal(credentials.properties.items.items.properties.password.writeOnly, true);
  assert.match(credentials.description, /Omit all already-filled fields/);
});
