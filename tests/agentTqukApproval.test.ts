import test from 'node:test';
import assert from 'node:assert/strict';
import { tqukActions, tqukPatch, projectTqukItems, tqukDecisions } from '../lib/agentTqukApproval';
import { AgentApiError } from '../lib/agentTypes';

type Row = Record<string, any>;
const item = (patch: Row = {}): Row => ({
  itemId: 'TQUK-REG',
  requestedQty: 1,
  confirmedQty: 0,
  studentName: 'Mock student',
  enLastName: 'MOCK',
  enFirstName: 'STUDENT',
  courseName: 'Mock course',
  dob: '2016-01-01',
  parentPhone: 'private phone',
  accountUser: 'private login',
  accountPass: 'private password',
  expectedCompletionDate: '20/12/2026',
  courseNumber: 'CN-OLD',
  ...patch,
});
const application = (patch: Row = {}): Row => ({
  id: 'mock-registration',
  type: 'TQUK',
  status: 'Pending',
  fromBranchId: 'branch',
  toBranchId: 'main',
  referenceId: 'previous-reference',
  items: [item()],
  ...patch,
});
const code = (expected: string) => (error: unknown) => error instanceof AgentApiError && error.code === expected;

test('actions mirror only initial registration and submitted exam-order stages', () => {
  assert.deepEqual(tqukActions(application()), ['complete_registration']);
  assert.deepEqual(tqukActions(application({ status: 'Partially Confirmed' })), ['confirm_exam_order']);
  assert.deepEqual(tqukActions(application({ status: 'Pending Payment' })), ['confirm_payment']);
  for (const status of ['Completed', 'Confirmed', 'Shipped', 'Cancelled', 'unknown'])
    assert.deepEqual(tqukActions(application({ status })), []);
  for (const row of [
    null,
    {},
    application({ type: 'Exam' }),
    application({ items: [] }),
    application({ items: [null] }),
  ])
    assert.deepEqual(tqukActions(row), []);
});

test('registration patches only explicitly supplied fields and retains all original student data without mutating input', () => {
  const row = application({
    items: [item({ legacy: { nested: 'preserve' } }), item({ studentName: 'Second', courseNumber: 'CN-SECOND' })],
  });
  const original = structuredClone(row);
  const patch = tqukPatch(row, {
    action: 'complete_registration',
    items: [
      { index: 0, expectedCompletionDate: '2027-01-02' },
      { index: 1, courseNumber: ' CN-NEW ' },
    ],
  });
  assert.deepEqual(row, original);
  assert.deepEqual(Object.keys(patch).sort(), ['items', 'status']);
  assert.equal(patch.status, 'Completed');
  assert.equal(patch.items[0].courseNumber, 'CN-OLD');
  assert.equal(patch.items[0].expectedCompletionDate, '2027-01-02');
  assert.deepEqual(patch.items[0].legacy, original.items[0].legacy);
  assert.equal(patch.items[0].accountPass, 'private password');
  assert.equal(patch.items[1].expectedCompletionDate, '20/12/2026');
  assert.equal(patch.items[1].courseNumber, 'CN-NEW');
  assert.equal(patch.items[1].studentName, 'Second');
  assert.equal(patch.items[0].confirmedQty, 0);
  assert.notEqual(patch.items, row.items);
  assert.notEqual(patch.items[0], row.items[0]);
});

test('already complete registration fields may be preserved; blank or ambiguous incomplete results cannot be approved', () => {
  const row = application();
  assert.deepEqual(tqukPatch(row, { action: 'complete_registration', items: [] }), {
    status: 'Completed',
    items: row.items,
  });
  for (const patch of [
    { courseNumber: '' },
    { expectedCompletionDate: '' },
    { expectedCompletionDate: '9/12/26' },
    { expectedCompletionDate: '31/02/2026' },
  ]) {
    assert.throws(
      () => tqukPatch(application({ items: [item(patch)] }), { action: 'complete_registration', items: [] }),
      code('INCOMPLETE_TQUK_REGISTRATION'),
    );
  }
  assert.equal(
    tqukPatch(application({ items: [item({ expectedCompletionDate: '', courseNumber: '' })] }), {
      action: 'complete_registration',
      items: [{ index: 0, expectedCompletionDate: '29/2/2028', courseNumber: 'CN-1' }],
    }).status,
    'Completed',
  );
});

test('decision rejects index confusion, absent fields, empty values and arbitrary changes', () => {
  const invalid = [
    {},
    { action: 'complete_registration' },
    { action: 'complete_registration', items: null },
    { action: 'complete_registration', items: [{ index: 0 }] },
    { action: 'complete_registration', items: [{ index: '0', courseNumber: 'CN' }] },
    { action: 'complete_registration', items: [{ index: 1, courseNumber: 'CN' }] },
    { action: 'complete_registration', items: [{ index: 0, courseNumber: '' }] },
    { action: 'complete_registration', items: [{ index: 0, courseNumber: ' \t ' }] },
    { action: 'complete_registration', items: [{ index: 0, expectedCompletionDate: '29/2/2027' }] },
    { action: 'complete_registration', items: [{ index: 0, expectedCompletionDate: '2/3/27' }] },
    { action: 'complete_registration', items: [{ index: 0, studentName: 'Replacement', courseNumber: 'CN' }] },
    { action: 'complete_registration', items: [], status: 'Confirmed' },
    { action: 'ship' },
  ];
  for (const body of invalid) assert.throws(() => tqukPatch(application(), body), code('INVALID_TQUK_DECISION'));
  assert.throws(
    () =>
      tqukPatch(application({ items: [item(), item()] }), {
        action: 'complete_registration',
        items: [
          { index: 0, courseNumber: 'A' },
          { index: 0, courseNumber: 'B' },
        ],
      }),
    code('INVALID_TQUK_DECISION'),
  );
});

test('exam approval only records an order number and transitions to awaiting payment', () => {
  const row = application({
    status: 'Partially Confirmed',
    items: [item({ examDate: '20/12/2026', examTime: '14:00' })],
  });
  const original = structuredClone(row);
  assert.deepEqual(tqukPatch(row, { action: 'confirm_exam_order', orderId: ' ORDER-1 ' }), {
    status: 'Pending Payment',
    referenceId: 'ORDER-1',
  });
  assert.deepEqual(row, original);
  for (const body of [
    { action: 'confirm_exam_order' },
    { action: 'confirm_exam_order', orderId: '' },
    { action: 'confirm_exam_order', orderId: 'X', examDate: '2027-01-01' },
    { action: 'confirm_exam_order', orderId: 'X', paid: true },
  ]) {
    assert.throws(() => tqukPatch(row, body), code('INVALID_TQUK_DECISION'));
  }
  for (const change of [{ examDate: '' }, { examDate: '20/12/26' }, { examTime: '' }, { examTime: '24:00' }]) {
    assert.throws(
      () =>
        tqukPatch(
          application({
            status: 'Partially Confirmed',
            items: [item({ examDate: '20/12/2026', examTime: '14:00', ...change })],
          }),
          { action: 'confirm_exam_order', orderId: 'ORDER' },
        ),
      code('INCOMPLETE_TQUK_EXAM'),
    );
  }
});

test('stale or non-TQUK stages cannot be approved by either action', () => {
  assert.throws(
    () => tqukPatch(application({ status: 'Completed' }), { action: 'complete_registration', items: [] }),
    code('TQUK_STATE_CONFLICT'),
  );
  assert.throws(
    () => tqukPatch(application(), { action: 'confirm_exam_order', orderId: 'ORDER' }),
    code('TQUK_STATE_CONFLICT'),
  );
  assert.throws(
    () =>
      tqukPatch(application({ status: 'Pending Payment' }), { action: 'confirm_exam_order', orderId: 'ORDER' }),
    code('TQUK_STATE_CONFLICT'),
  );
  assert.throws(
    () => tqukPatch(application({ type: 'Exam' }), { action: 'complete_registration', items: [] }),
    code('TQUK_STATE_CONFLICT'),
  );
});

test('safe draft items expose stable indices and exact existing values (plus accountLoginId if filled) without leaking personal identifiers, passwords or arbitrary fields', () => {
  const row = application({
    items: [
      item({ accountUser: 'CA-tquk-01', privateNested: { password: 'hidden' }, note: 'private note' }),
      (() => {
        const second = item({ studentName: 'Second', expectedCompletionDate: null });
        delete second.accountUser;
        return second;
      })(),
    ],
  });
  const result = projectTqukItems(row);
  assert.deepEqual(
    result.map((entry) => entry.index),
    [0, 1],
  );
  assert.equal(result[0].confirmedQty, 0);
  assert.equal(result[0].accountLoginId, 'CA-tquk-01');
  assert.equal('accountLoginId' in result[1], false);
  assert.equal(result[1].expectedCompletionDate, null);
  assert.doesNotMatch(JSON.stringify(result), /dob|parentPhone|accountUser|accountPass|private|password|note/);
  assert.equal(result[0].studentName, 'Mock student');
  assert.equal(result[0].expectedCompletionDate, '20/12/2026');
  assert.throws(
    () => projectTqukItems(application({ items: [item({ accountUser: { secret: 'nested' } })] })),
    code('TQUK_DATA_UNAVAILABLE'),
  );
  assert.throws(
    () => projectTqukItems(application({ items: [item({ courseNumber: { password: 'hidden' } })] })),
    code('TQUK_DATA_UNAVAILABLE'),
  );
  assert.throws(() => projectTqukItems(application({ items: [] })), code('TQUK_DATA_UNAVAILABLE'));
});

test('schemas are strict decision objects and contain no payment or shipment action', () => {
  assert.equal(tqukDecisions.length, 2);
  for (const schema of tqukDecisions) {
    assert.equal(schema.additionalProperties, false);
    assert.ok(schema.required.includes('action'));
  }
  assert.deepEqual(
    tqukDecisions.map((schema) => schema.properties.action.enum[0]),
    ['complete_registration', 'confirm_exam_order'],
  );
});
