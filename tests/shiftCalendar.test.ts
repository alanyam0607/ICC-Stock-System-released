import test from 'node:test';
import assert from 'node:assert/strict';
import { moveShiftDate, shiftMonthDays, todayInHongKong } from '../lib/shiftCalendar';

test('January 2027 starts on Friday with five December dates and ends on Sunday', () => {
  const cells = shiftMonthDays('2027-01');
  assert.deepEqual(cells[0], { dateStr: '2026-12-27', dayNum: 27, isCurrentMonth: false });
  assert.deepEqual(cells[5], { dateStr: '2027-01-01', dayNum: 1, isCurrentMonth: true });
  assert.equal(cells.length, 36);
  assert.equal(cells[35].dateStr, '2027-01-31');
  cells.forEach((cell, index) => {
    const date = new Date(cell.dateStr);
    assert.equal(date.getUTCDay(), index % 7);
    assert.equal(date.getUTCDate(), cell.dayNum);
  });
});

test('shift navigation handles month ends, leap years and Hong Kong midnight', () => {
  assert.equal(moveShiftDate('2026-12-31', 'month', 1), '2027-01-01');
  assert.equal(moveShiftDate('2027-01-01', 'day', -1), '2026-12-31');
  assert.equal(moveShiftDate('2026-12-27', 'week', 1), '2027-01-03');
  assert.equal(moveShiftDate('2027-01-31', 'month', 1), '2027-02-01');
  assert.equal(shiftMonthDays('2028-02').at(-1)?.dateStr, '2028-02-29');
  assert.equal(todayInHongKong(new Date('2026-12-31T16:00:00Z')), '2027-01-01');
});
