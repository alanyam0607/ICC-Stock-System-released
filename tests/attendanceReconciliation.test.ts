import test from 'node:test';
import assert from 'node:assert/strict';
import {
  attendanceBranchExportTag,
  countLinkedBranchSessions,
  defaultAttendanceHistoryBranchTab,
  filterSessionsByHistoryBranchTab,
  isLinkedAttendanceBranch,
  normalizeAttendanceBranchId,
  resolveManualAttendanceBranchId,
} from '../lib/attendanceReconciliation';

test('defaults reconciliation branch tab to current linked campus for staff/management and all for tutors', () => {
  assert.equal(isLinkedAttendanceBranch('main'), true);
  assert.equal(isLinkedAttendanceBranch('fortress-hill'), true);
  assert.equal(isLinkedAttendanceBranch('tseung-kwan-o'), false);

  assert.equal(defaultAttendanceHistoryBranchTab('main', false), 'main');
  assert.equal(defaultAttendanceHistoryBranchTab('fortress-hill', false), 'fortress-hill');
  assert.equal(defaultAttendanceHistoryBranchTab('main', true), 'all');
  assert.equal(defaultAttendanceHistoryBranchTab('fortress-hill', true), 'all');
  assert.equal(defaultAttendanceHistoryBranchTab('tseung-kwan-o', false), 'all');
});

test('separates Main HQ and Fortress Hill sessions cleanly while keeping cross-branch clock-out intact and legacy empty branch_id on Main HQ', () => {
  const sessions = [
    { id: 's-main', in: { branch_id: 'main' }, out: { branch_id: 'main' } },
    { id: 's-fh', in: { branch_id: 'fortress-hill' }, out: { branch_id: 'fortress-hill' } },
    { id: 's-fh-cross-out', in: { branch_id: 'fortress-hill' }, out: { branch_id: 'main' } },
    { id: 's-legacy-empty', in: { branch_id: '' }, out: { branch_id: '' } },
  ];

  assert.deepEqual(
    filterSessionsByHistoryBranchTab(sessions, 'main', 'main').map((s) => s.id),
    ['s-main', 's-legacy-empty'],
  );
  assert.deepEqual(
    filterSessionsByHistoryBranchTab(sessions, 'main', 'fortress-hill').map((s) => s.id),
    ['s-fh', 's-fh-cross-out'],
  );
  assert.deepEqual(
    filterSessionsByHistoryBranchTab(sessions, 'fortress-hill', 'all').map((s) => s.id),
    ['s-main', 's-fh', 's-fh-cross-out', 's-legacy-empty'],
  );
  assert.deepEqual(
    filterSessionsByHistoryBranchTab(sessions, 'tseung-kwan-o', 'main').map((s) => s.id),
    ['s-main', 's-fh', 's-fh-cross-out', 's-legacy-empty'],
  );
  assert.deepEqual(countLinkedBranchSessions(sessions), {
    main: 2,
    'fortress-hill': 2,
    all: 4,
  });
});

test('manual insertion and export filename tags follow the active linked branch tab', () => {
  assert.equal(normalizeAttendanceBranchId(undefined), 'main');
  assert.equal(resolveManualAttendanceBranchId('main', 'fortress-hill'), 'fortress-hill');
  assert.equal(resolveManualAttendanceBranchId('fortress-hill', 'main'), 'main');
  assert.equal(resolveManualAttendanceBranchId('main', 'all'), 'main');
  assert.equal(resolveManualAttendanceBranchId('tseung-kwan-o', 'main'), 'tseung-kwan-o');

  assert.equal(attendanceBranchExportTag('main', 'main'), '_總校');
  assert.equal(attendanceBranchExportTag('main', 'fortress-hill'), '_炮台山分校');
  assert.equal(attendanceBranchExportTag('fortress-hill', 'all'), '_總校及炮台山');
  assert.equal(attendanceBranchExportTag('tseung-kwan-o', 'main'), '');
});
