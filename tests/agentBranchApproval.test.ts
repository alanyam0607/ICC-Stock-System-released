import test from 'node:test';
import assert from 'node:assert/strict';
import { branchActions, branchPatch, projectBranchItems, branchDecisions } from '../lib/agentBranchApproval';
import { AgentApiError } from '../lib/agentTypes';

type Row = Record<string, any>;
const item = (patch: Row = {}): Row => ({ itemId: 'exact:item-A', requestedQty: 3, confirmedQty: 0, ...patch });
const row = (type = 'Material', patch: Row = {}) => ({
  id: 'request-a',
  type,
  status: 'Pending',
  fromBranchId: 'home',
  toBranchId: 'main',
  items: [item()],
  ...patch,
});
const code = (value: string) => (error: unknown) => error instanceof AgentApiError && error.code === value;

test('all five Portal types have only the initial full approve transition to Pending Payment', () => {
  for (const type of ['Material', 'Part', 'Certificate', 'Account', 'Exam']) {
    const source = row(type);
    const before = structuredClone(source);
    assert.deepEqual(branchActions(source), ['approve']);
    assert.deepEqual(branchPatch(source, { action: 'approve', referenceId: ' INV-001 ' }), {
      status: 'Pending Payment',
      referenceId: 'INV-001',
      items: [item({ confirmedQty: 3 })],
    });
    assert.deepEqual(source, before, 'pure patch must not mutate the stored snapshot');
  }
});

test('reference is required for non-certificates and physical or mixed certificates; all-electronic waiver is exact', () => {
  for (const source of [
    row('Material'),
    row('Part'),
    row('Account'),
    row('Exam'),
    row('Certificate', { items: [item({ isPhysical: true })] }),
    row('Certificate', { items: [item({ isPhysical: false }), item({ isPhysical: true })] }),
  ]) {
    assert.throws(() => branchPatch(source, { action: 'approve' }), code('REFERENCE_REQUIRED'));
  }
  for (const isPhysical of [false, null, undefined]) {
    const source = row('Certificate', { items: [item({ isPhysical })], referenceId: 'old-note' });
    const patch = branchPatch(source, { action: 'approve' });
    assert.equal(patch.status, 'Pending Payment');
    assert.equal(
      'referenceId' in patch,
      false,
      'omission preserves existing reference rather than silently clearing',
    );
  }
  assert.deepEqual(
    branchActions(row('Certificate', { items: [item({ isPhysical: 'false' })] })),
    [],
    'ambiguous legacy truthiness cannot bypass invoice requirement',
  );
});

test('existing Exam baseline requested=1 confirmed=1 remains approvable without treating other partial rows as initial', () => {
  const source = row('Exam', {
    items: [item({ requestedQty: 1, confirmedQty: 1, accountUser: 'private-adventure-login' })],
  });
  assert.deepEqual(branchActions(source), ['approve']);
  const patch = branchPatch(source, { action: 'approve', referenceId: 'EXAM-INV' });
  assert.equal(patch.items[0].confirmedQty, 1);
  assert.equal(patch.items[0].accountUser, 'private-adventure-login', 'stored login survives internal patch');
  const projectedExam = projectBranchItems({ ...source, ...patch })[0];
  assert.equal(projectedExam.accountLoginId, 'private-adventure-login', 'queue exposes form login ID as accountLoginId');
  assert.equal('accountUser' in projectedExam, false, 'queue does not expose raw accountUser key');
  for (const type of ['Material', 'Part', 'Certificate', 'Account', 'Exam'])
    assert.deepEqual(branchActions(row(type, { items: [item({ confirmedQty: 2 })] })), []);
});

test('never split, drop or reorder students/non-stock rows, and preserve zero/default metadata exactly', () => {
  const source = row('Material', {
    items: [
      item({ requestedQty: 2, isNonStock: false, customName: '物資' }),
      item({ requestedQty: 4, isNonStock: true, customName: '服務', extras: { retained: [0, false, null] } }),
      item({ requestedQty: 1 }),
    ],
  });
  const patch = branchPatch(source, { action: 'approve', referenceId: 'INV' });
  assert.equal(patch.items.length, 3);
  assert.deepEqual(
    patch.items.map((i: Row) => i.confirmedQty),
    [2, 4, 1],
  );
  assert.deepEqual(patch.items[1].extras, { retained: [0, false, null] });
  patch.items[1].extras.retained.push('changed');
  assert.deepEqual(source.items[1].extras.retained, [0, false, null]);
  assert.deepEqual(Object.keys(patch).sort(), ['items', 'referenceId', 'status']);
  const students = row('Certificate', {
    items: [
      item({ studentName: '同名學生', isPhysical: false }),
      item({ studentName: '同名學生', isPhysical: false }),
    ],
  });
  assert.equal(branchPatch(students, { action: 'approve' }).items.length, 2);
});

test('non-pending states, unsupported types, malformed quantities and mixed partial rows have no automatic action', () => {
  assert.deepEqual(branchActions(row('Material', { status: 'Partially Confirmed' })), ['ship']);
  assert.throws(
    () => branchPatch(row('Material', { status: 'Partially Confirmed' }), { action: 'approve', referenceId: 'INV' }),
    code('APPROVAL_NOT_AVAILABLE'),
  );
  for (const status of ['Confirmed', 'Shipped', 'Completed', 'pending', null]) {
    const source = row('Material', { status });
    assert.deepEqual(branchActions(source), []);
    assert.throws(
      () => branchPatch(source, { action: 'approve', referenceId: 'INV' }),
      code('APPROVAL_NOT_AVAILABLE'),
    );
  }
  for (const source of [
    row('TQUK'),
    row('Unknown'),
    row('Material', { items: [] }),
    row('Material', { items: null }),
    row('Material', { items: [null] }),
    row('Material', { items: [item({ requestedQty: 0 })] }),
    row('Material', { items: [item({ requestedQty: -1 })] }),
    row('Material', { items: [item({ requestedQty: 1.2 })] }),
    row('Material', { items: [item({ requestedQty: '2' })] }),
    row('Material', { items: [item({ confirmedQty: '0' })] }),
    row('Material', { items: [item(), item({ confirmedQty: 1 })] }),
  ])
    assert.deepEqual(branchActions(source), []);
});

test('body cannot provide quantities, action aliases, payment, credentials, status or actor overrides', () => {
  for (const body of [
    null,
    [],
    {},
    { action: 'paid' },
    { action: 'cancel' },
    { action: 'ship', extra: true },
    { action: 'approve', items: [] },
    { action: 'approve', confirmedQty: 1 },
    { action: 'approve', status: 'Completed' },
    { action: 'approve', accountPass: 'secret' },
    { action: 'approve', userId: 'master' },
    { action: 'approve', fromBranchId: 'other' },
  ])
    assert.throws(() => branchPatch(row(), body), code('INVALID_DECISION'));
  for (const referenceId of ['', ' ', null, 123, 'line\nbreak', 'x'.repeat(201)])
    assert.throws(() => branchPatch(row(), { action: 'approve', referenceId }), code('INVALID_REFERENCE'));
  assert.throws(() => branchPatch(row(), { action: 'ship' }), code('SHIP_UNAVAILABLE'));
});

test('queue projection includes type-specific safe scalars and accountLoginId without leaking passwords, contacts or arbitrary nested data', () => {
  for (const type of ['Material', 'Part', 'Certificate', 'Account', 'Exam']) {
    const source = row(type, {
      items: [
        item({
          studentName: '學生',
          courseName: '課程',
          metaDate: '2026-12-02',
          isPhysical: false,
          isNonStock: false,
          accountUser: ' CA-student-tko ',
          accountPass: 'private-pass',
          password: 'private',
          dob: 'private-date',
          parentPhone: 'private-phone',
          enFirstName: 'private-name',
          nested: { password: 'private' },
        }),
      ],
    });
    const result = projectBranchItems(source);
    assert.equal(result[0].confirmedQty, 0);
    assert.doesNotMatch(
      JSON.stringify(result),
      /private|accountUser|accountPass|password|dob|parentPhone|nested|enFirstName/,
    );
    if (type === 'Exam' || type === 'Account' || type === 'Certificate') {
      assert.equal(result[0].accountLoginId, 'CA-student-tko');
    } else {
      assert.equal('accountLoginId' in result[0], false);
    }
    if (type === 'Material') assert.equal(result[0].isNonStock, false);
    if (type === 'Certificate') assert.equal(result[0].isPhysical, false);
  }
  assert.equal(projectBranchItems(row('Exam', { items: [item({ studentName: 'No ID' })] }))[0].accountLoginId, null);
  assert.equal(projectBranchItems(row('Account', { items: [item({ studentName: 'Pending' })] }))[0].accountLoginId, null);
  assert.equal('accountLoginId' in projectBranchItems(row('Certificate', { items: [item({ studentName: 'Cert' })] }))[0], false);
  assert.throws(
    () => projectBranchItems(row('Exam', { items: [item({ accountUser: { secret: 'nested' } })] })),
    code('APPLICATION_DATA_INVALID'),
  );
  assert.throws(
    () => projectBranchItems(row('Certificate', { items: [item({ studentName: { accountPass: 'private' } })] })),
    code('APPLICATION_DATA_INVALID'),
  );
  assert.throws(
    () => projectBranchItems(row('Material', { items: [item({ requestedQty: Infinity })] })),
    code('APPLICATION_DATA_INVALID'),
  );
});

test('OpenAPI initial approve remains strict and separate from the payment and credential actions', () => {
  assert.equal(branchDecisions.length, 5);
  const spec = branchDecisions[0];
  assert.equal(spec.additionalProperties, false);
  assert.deepEqual(spec.required, ['action']);
  assert.deepEqual(spec.properties.action.enum, ['approve']);
  assert.deepEqual(Object.keys(spec.properties).sort(), ['action', 'referenceId']);
});
