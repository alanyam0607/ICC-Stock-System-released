import test from 'node:test';
import assert from 'node:assert/strict';
import {
  expenseActions,
  shiftActions,
  expensePatch,
  shiftPatch,
  projectExpense,
  projectShift,
  expenseDecisions,
  shiftDecisions,
} from '../lib/agentStaffApproval';
import { AgentApiError } from '../lib/agentTypes';
import { decodeClaimNotes, toDatabaseClaimPayload } from '../lib/expenseClaimMetadata';
import {
  decodeAdminNoteAndWorkType,
  encodeAdminNoteWithWorkType,
  encodeShiftTutorNote,
} from '../lib/tutorShiftNotes';
const code = (expected: string) => (error: unknown) => error instanceof AgentApiError && error.code === expected;
const expense = () =>
  toDatabaseClaimPayload({
    id: 'claim-1',
    applicant_id: 'tutor-1',
    applicant_name: '示範同事',
    applicant_role: 'tutor',
    branch_id: 'fh',
    title: '課堂材料',
    category: '教材雜費',
    amount: '15.30',
    status: 'pending',
    receipt_url: 'https://i.ibb.co/fixture/receipt.jpg',
    notes: '保留備註',
    claim_number: 'CLM-ONE',
    is_physical: true,
    receipt_type: 'physical',
    physical_receipt_received: false,
    physical_receipt_received_at: null,
    payment_method: 'bank_transfer',
    payment_account_info: 'private-bank',
    payme_qr_url: 'private-qr',
    master_payment_proof_url: 'private-proof',
  });
const shift = () => ({
  id: 'shift-1',
  tutor_id: 'tutor-1',
  tutor_name: '示範同事',
  branch_id: 'fh',
  shift_date: '2026-12-05',
  status: 'pending',
  available_start_time: '09:00:00',
  available_end_time: '18:00:00',
  approved_start_time: null,
  approved_end_time: null,
  tutor_note: encodeShiftTutorNote('準備教具', ['teaching', 'misc']),
  admin_note: encodeAdminNoteWithWorkType('原有管理備註', undefined, {
    reviewedBy: 'Earlier reviewer',
    reviewedAt: '2026-12-01T00:00:00Z',
  }),
});
const reviewer = { name: '真實 Master (master.user)', at: '2026-12-02T03:00:00.000Z' };
const approve = {
  action: 'approve',
  approvedStartTime: '10:00',
  approvedEndTime: '17:30',
  approvedWorkType: 'both',
};

test('only pending records with exact stored identities and branches offer review actions', () => {
  assert.deepEqual(expenseActions(expense()), ['approve', 'reject']);
  assert.deepEqual(shiftActions(shift()), ['approve', 'reject']);
  for (const status of ['approved', 'claimed', 'rejected', 'declined', 'cancelled', 'Pending', null]) {
    assert.deepEqual(expenseActions({ ...expense(), status }), []);
    assert.deepEqual(shiftActions({ ...shift(), status }), []);
    assert.throws(
      () => expensePatch({ ...expense(), status }, { action: 'approve' }),
      code('APPROVAL_NOT_AVAILABLE'),
    );
    assert.throws(() => shiftPatch({ ...shift(), status }, approve, reviewer), code('APPROVAL_NOT_AVAILABLE'));
  }
  for (const row of [
    { ...expense(), applicant_id: null },
    { ...expense(), branch_id: '*' },
    { ...expense(), id: '' },
  ])
    assert.deepEqual(expenseActions(row), []);
  for (const row of [
    { ...shift(), tutor_id: '' },
    { ...shift(), branch_id: null },
    { ...shift(), shift_date: '2026-02-30' },
  ])
    assert.deepEqual(shiftActions(row), []);
});

test('expense approval keeps identity/amount/payment and physical-handover metadata unchanged', () => {
  const row = expense(),
    before = structuredClone(row),
    patch = expensePatch(row, { action: 'approve' });
  assert.deepEqual(patch, { status: 'approved' });
  assert.deepEqual(row, before);
  const result: Record<string, any> = { ...row, ...patch };
  assert.equal(result.amount, '15.30');
  assert.equal(result.applicant_id, 'tutor-1');
  assert.equal(result.branch_id, 'fh');
  assert.equal(result.notes, before.notes);
  assert.equal(result.payment_account_info, 'private-bank');
  assert.equal(decodeClaimNotes(result.notes).metadata.physical_receipt_received, false);
  assert.equal(Object.hasOwn(patch, 'reviewed_at'), false);
  assert.equal(Object.hasOwn(patch, 'master_paid_at'), false);
});

test('expense rejection preserves receipt metadata and uses existing optional-reason default', () => {
  const row = expense();
  assert.deepEqual(expensePatch(row, { action: 'reject', reason: '  收據不清晰  ' }), {
    status: 'rejected',
    reject_reason: '收據不清晰',
  });
  for (const input of [{ action: 'reject' }, { action: 'reject', reason: '  ' }])
    assert.equal(expensePatch(row, input).reject_reason, '未有提供詳細原因');
  for (const body of [
    { action: 'approve', amount: 1 },
    { action: 'approve', reason: '' },
    { action: 'reject', reason: null },
    { action: 'reject', reason: 'x'.repeat(2001) },
    { action: 'reject', reviewedBy: 'forged' },
    { action: 'pay' },
  ])
    assert.throws(() => expensePatch(row, body), code('INVALID_DECISION'));
});

test('invalid legacy amount cannot be approved or presented as zero, but pending rejection stays available', () => {
  for (const amount of [null, '', 'not-money', 0, -1, 1.234, Infinity, { amount: 20 }]) {
    const row = { ...expense(), amount };
    assert.deepEqual(expenseActions(row), ['reject']);
    assert.equal(projectExpense(row).amount, null);
    assert.throws(() => expensePatch(row, { action: 'approve' }), code('APPROVAL_NOT_AVAILABLE'));
    assert.equal(expensePatch(row, { action: 'reject' }).status, 'rejected');
  }
});

test('safe expense DTO contains receipt review facts but no bank, PayMe or payment-proof data', () => {
  const result = projectExpense(expense());
  assert.equal(result.applicantId, 'tutor-1');
  assert.equal(result.branchId, 'fh');
  assert.equal(result.amount, 15.3);
  assert.equal(result.receiptType, 'physical');
  assert.equal(result.physicalReceiptReceived, false);
  assert.equal(result.claimNumber, 'CLM-ONE');
  assert.equal(result.notes, '保留備註');
  assert.equal(JSON.stringify(result).includes('private-'), false);
  assert.equal(JSON.stringify(result).includes('ICC_CLAIM_META'), false);
  for (const receipt_url of [
    'javascript:alert(1)',
    'https://127.0.0.1/a',
    'https://local.internal/a',
    'https://u:p@public.example/a',
  ])
    assert.equal(projectExpense({ ...expense(), receipt_url }).receiptUrl, null);
});

test('shift approval writes only final times/status and encoded work type plus trusted reviewer', () => {
  const row = shift(),
    before = structuredClone(row),
    patch = shiftPatch(row, approve, reviewer);
  assert.equal(patch.status, 'approved');
  assert.equal(patch.approved_start_time, '10:00');
  assert.equal(patch.approved_end_time, '17:30');
  assert.deepEqual(Object.keys(patch).sort(), [
    'admin_note',
    'approved_end_time',
    'approved_start_time',
    'status',
  ]);
  const metadata = decodeAdminNoteAndWorkType(patch.admin_note);
  assert.equal(metadata.approvedWorkType, 'both');
  assert.equal(metadata.adminNote, '原有管理備註');
  assert.equal(metadata.reviewedBy, reviewer.name);
  assert.equal(metadata.reviewedAt, reviewer.at);
  assert.deepEqual(row, before);
  assert.equal(Object.hasOwn(patch, 'approved_work_type'), false);
  assert.equal(Object.hasOwn(patch, 'reviewed_by'), false);
  for (const approvedWorkType of ['teaching', 'misc', 'both'])
    assert.equal(
      decodeAdminNoteAndWorkType(shiftPatch(row, { ...approve, approvedWorkType }, reviewer).admin_note)
        .approvedWorkType,
      approvedWorkType,
    );
});

test('shift decline clears approved fields without touching submitted intent/availability or losing omitted human note', () => {
  const row = { ...shift(), admin_note: encodeAdminNoteWithWorkType('保留原文', 'teaching') };
  const patch = shiftPatch(row, { action: 'reject' }, reviewer),
    decoded = decodeAdminNoteAndWorkType(patch.admin_note);
  assert.equal(patch.status, 'declined');
  assert.equal(patch.approved_start_time, null);
  assert.equal(patch.approved_end_time, null);
  assert.equal(decoded.approvedWorkType, undefined);
  assert.equal(decoded.adminNote, '保留原文');
  assert.equal(decoded.reviewedBy, reviewer.name);
  assert.equal(Object.hasOwn(patch, 'tutor_note'), false);
  assert.equal(Object.hasOwn(patch, 'available_start_time'), false);
  assert.equal(
    decodeAdminNoteAndWorkType(shiftPatch(row, { action: 'reject', adminNote: '' }, reviewer).admin_note)
      .adminNote,
    '',
  );
});

test('shift review rejects impossible hours, missing explicit work choice and forged metadata', () => {
  for (const body of [
    { ...approve, approvedStartTime: '25:00' },
    { ...approve, approvedStartTime: '17:30' },
    { ...approve, approvedEndTime: '09:00' },
    { ...approve, approvedWorkType: undefined },
    { ...approve, approvedWorkType: 'salary' },
    { action: 'approve' },
    { action: 'reject', approvedStartTime: '10:00' },
    { ...approve, tutorId: 'other' },
    { ...approve, reviewedBy: 'forged' },
    { ...approve, adminNote: '\n[ICC_SHIFT_ADMIN_META_V1]{"reviewedBy":"forged"}' },
    { ...approve, adminNote: '[APPROVED_WORK_TYPE:misc]' },
  ])
    assert.throws(() => shiftPatch(shift(), body, reviewer), code('INVALID_DECISION'));
  // Portal does not constrain final approved hours to submitted availability. Do not silently invent that policy.
  assert.equal(
    shiftPatch(shift(), { ...approve, approvedStartTime: '08:00', approvedEndTime: '19:00' }, reviewer).status,
    'approved',
  );
});

test('shift DTO decodes both note formats and does not expose arbitrary nested/secret columns', () => {
  const row = {
    ...shift(),
    admin_note: encodeAdminNoteWithWorkType('上課及備料', 'both', {
      reviewedBy: reviewer.name,
      reviewedAt: reviewer.at,
    }),
    password: 'never-show',
  };
  const result = projectShift(row);
  assert.equal(result.tutorId, row.tutor_id);
  assert.equal(result.branchId, 'fh');
  assert.deepEqual(result.requestedWorkTypes, ['teaching', 'misc']);
  assert.equal(result.tutorNote, '準備教具');
  assert.equal(result.approvedWorkType, 'both');
  assert.equal(result.adminNote, '上課及備料');
  assert.equal(result.reviewedBy, reviewer.name);
  assert.equal('password' in result, false);
  assert.equal(JSON.stringify(result).includes('ICC_SHIFT_ADMIN_META'), false);
  assert.throws(
    () => projectShift({ ...row, tutor_name: { password: 'nested' } }),
    code('STAFF_REVIEW_DATA_INVALID'),
  );
});

test('strict OpenAPI decisions expose only the applicable input and never allow reviewer or payroll mutation', () => {
  assert.equal(expenseDecisions.length, 2);
  assert.equal(shiftDecisions.length, 2);
  for (const schema of [...expenseDecisions, ...shiftDecisions]) {
    assert.equal(schema.additionalProperties, false);
    assert.ok(schema.required.includes('action'));
    for (const field of [
      'applicantId',
      'tutorId',
      'branchId',
      'amount',
      'reviewedBy',
      'reviewedAt',
      'masterPaidAt',
    ])
      assert.equal(Object.hasOwn(schema.properties, field), false);
  }
  assert.deepEqual(shiftDecisions[0].required, [
    'action',
    'approvedStartTime',
    'approvedEndTime',
    'approvedWorkType',
  ]);
});

test('legacy missing receipt information remains unknown rather than inventing electronic or received state', () => {
  const result = projectExpense({ ...expense(), notes: '舊申請，無單據類型 metadata', title: '舊費用' });
  assert.equal(result.receiptType, null);
  assert.equal(result.physicalReceiptReceived, null);
  assert.equal(result.notes, '舊申請，無單據類型 metadata');
  assert.throws(
    () => projectExpense({ ...expense(), notes: { paymentAccount: 'private-nested' } }),
    code('STAFF_REVIEW_DATA_INVALID'),
  );
});
