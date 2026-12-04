// Format Date object to local YYYY-MM-DD
export const formatLocalDate = (d: Date): string => {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
};

// Parse local YYYY-MM-DD to Date object at local noon
export const parseLocalDate = (dateStr: string): Date => {
  if (!dateStr) return new Date();
  const [y, m, d] = dateStr.split('-').map(Number);
  return new Date(y, (m || 1) - 1, d || 1, 12, 0, 0);
};

// Use Hong Kong time for the current day. Calendar arithmetic works on dates at local noon.
const hkDate = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Asia/Hong_Kong', year: 'numeric', month: '2-digit', day: '2-digit',
});

export function todayInHongKong(now = new Date()): string {
  return hkDate.format(now);
}

export function shiftMonthDays(month: string) {
  const first = parseLocalDate(`${month}-01`);
  const cursor = new Date(first);
  cursor.setDate(1 - first.getDay());
  const nextMonth = new Date(first);
  nextMonth.setMonth(first.getMonth() + 1);
  const days = [];
  while (cursor < nextMonth) {
    days.push({
      dateStr: formatLocalDate(cursor),
      dayNum: cursor.getDate(),
      isCurrentMonth: cursor >= first,
    });
    cursor.setDate(cursor.getDate() + 1);
  }
  return days;
}

export function moveShiftDate(date: string, unit: 'month' | 'week' | 'day', direction: -1 | 1) {
  const next = parseLocalDate(date);
  if (unit === 'month') next.setMonth(next.getMonth() + direction, 1);
  else next.setDate(next.getDate() + direction * (unit === 'week' ? 7 : 1));
  return formatLocalDate(next);
}
