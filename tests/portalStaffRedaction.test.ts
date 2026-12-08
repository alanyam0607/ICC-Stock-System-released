import test from 'node:test';
import assert from 'node:assert/strict';
import { redactStaffRow } from '../lib/portalStaffRedaction';

const actor = (role = 'tutor') => ({ id: 'self', role, branchId: 'home', username: 'self' });
const row = () => ({
  id: 'lesson',
  main_tutor_id: 'other',
  main_tutor_status: 'assigned',
  main_tutor_rate: 900,
  main_tutor_rate_tiers: [{ rate: 999 }],
  assistant_tutor_id: 'other',
  assistant_tutor_rate: 800,
  assistant_tutors: [
    {
      id: 'slot-other',
      tutor_id: 'other',
      status: 'assigned',
      rate: 800,
      subsidy_reason: 'Private',
      rate_tiers: [{ rate: 888 }],
    },
    { id: 'slot-self', tutor_id: 'self', status: 'leave_requested', rate: 100, rate_tiers: [{ rate: 111 }] },
  ],
  progress_note: 'Shared progress',
  progress_photos: ['https://example.invalid/lesson'],
});

test('personal shared-lesson projection retains own pay and progress but removes every other tutor pay surface', () => {
  for (const table of ['school_courses', 'school_course_sessions']) {
    const source = row();
    const baseline = structuredClone(source);
    const result = redactStaffRow(table, source, actor());
    assert.equal(result.main_tutor_rate, undefined);
    assert.equal(result.main_tutor_rate_tiers, undefined);
    assert.equal(result.assistant_tutor_rate, undefined);
    assert.deepEqual(result.assistant_tutors[0], { id: 'slot-other', tutor_id: 'other', status: 'assigned' });
    assert.equal(result.assistant_tutors[1].rate, 100);
    assert.deepEqual(result.assistant_tutors[1].rate_tiers, [{ rate: 111 }]);
    assert.equal(result.progress_note, 'Shared progress');
    assert.deepEqual(source, baseline);
  }
});

test('Admin has personal course pay only; Master projection preserves current full data', () => {
  assert.equal(redactStaffRow('school_courses', row(), actor('admin')).main_tutor_rate, undefined);
  assert.deepEqual(redactStaffRow('school_courses', row(), actor('master')), row());
  assert.deepEqual(redactStaffRow('school_courses', row(), actor('resigned')), {});
});

test('authoritative assistant array and vacant state cannot fall back to a legacy pay alias', () => {
  for (const assistants of [
    row().assistant_tutors,
    [{ tutor_id: 'self', status: 'vacant', rate: 999 }],
    '{}',
    'broken-json',
    [null],
  ]) {
    const result = redactStaffRow(
      'school_course_sessions',
      { ...row(), assistant_tutor_id: 'self', assistant_tutors: assistants },
      actor(),
    );
    assert.equal(result.assistant_tutor_rate, undefined);
    assert.ok(!JSON.stringify(result.assistant_tutors).includes('999'));
  }
});

test('legacy empty arrays and well-formed JSON strings preserve only exact active own pay', () => {
  for (const assistants of [null, [], '[]']) {
    const result = redactStaffRow(
      'school_course_sessions',
      { ...row(), assistant_tutor_id: 'self', assistant_tutors: assistants },
      actor(),
    );
    assert.equal(result.assistant_tutor_rate, 800);
  }
  const result = redactStaffRow(
    'school_course_sessions',
    { ...row(), assistant_tutors: JSON.stringify(row().assistant_tutors) },
    actor(),
  );
  assert.ok(Array.isArray(result.assistant_tutors));
  assert.equal(result.assistant_tutors[0].rate, undefined);
  assert.equal(result.assistant_tutors[1].rate, 100);
});

test('same-branch expense review omits another person payment credentials without altering own claim', () => {
  const claim = {
    id: 'expense',
    applicant_id: 'other',
    title: 'Receipt',
    payment_account_info: 'private',
    payme_qr_url: 'private-qr',
    master_payment_proof_url: 'private-proof',
    receipt_url: 'receipt',
  };
  const result = redactStaffRow('expense_claims', claim, actor('admin'));
  assert.deepEqual(result, { id: 'expense', applicant_id: 'other', title: 'Receipt', receipt_url: 'receipt' });
  assert.deepEqual(redactStaffRow('expense_claims', { ...claim, applicant_id: 'self' }, actor()), {
    ...claim,
    applicant_id: 'self',
  });
});

test('public-pool vacant slots show offered pay while still hiding other assigned tutors pay', () => {
  const poolRow = {
    ...row(),
    is_public_pool: true,
    main_tutor_id: null,
    main_tutor_status: 'vacant',
    main_tutor_rate: 160,
    assistant_tutors: [
      { id: 'slot-other', tutor_id: 'other', status: 'assigned', rate: 800 },
      { id: 'slot-open', tutor_id: null, status: 'vacant', rate: 95 },
    ],
  };
  const result = redactStaffRow('school_course_sessions', poolRow, actor());
  assert.equal(result.main_tutor_rate, 160);
  assert.deepEqual(result.assistant_tutors[0], { id: 'slot-other', tutor_id: 'other', status: 'assigned' });
  assert.equal(result.assistant_tutors[1].rate, 95);
});
