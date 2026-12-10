import { AgentApiError } from './agentTypes';

const DAY = 86_400_000;
const columns = [
  '報更編號',
  '分校編號',
  '日期（香港）',
  '導師編號',
  '導師姓名',
  '批准開始時間',
  '批准結束時間',
  '批准工作類別',
];
const workTypes = { teaching: '教學', misc: '雜務', both: '教學及雜務' } as const;
const unavailable = (): never => {
  throw new AgentApiError(
    503,
    'DATA_UNAVAILABLE',
    'The approved shift roster could not be confirmed. Read it again before exporting.',
  );
};
const invalid = (): never => {
  throw new AgentApiError(
    400,
    'INVALID_QUERY',
    'An exact branch and an ordered range of at most 93 Hong Kong calendar dates are required.',
  );
};
function identifier(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= 200 &&
    value !== '*' &&
    !/[\u0000-\u001f\u007f]/.test(value)
  );
}
function calendarDate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const stamp = Date.parse(`${value}T00:00:00Z`);
  return Number.isFinite(stamp) && new Date(stamp).toISOString().slice(0, 10) === value;
}
function time(value: unknown): number {
  if (typeof value !== 'string' || !/^(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d{1,6})?)?$/.test(value))
    return unavailable();
  const [hour, minute, second = '0'] = value.split(':');
  return Number(hour) * 3600 + Number(minute) * 60 + Number(second);
}
function optionalIdentity(value: unknown, name = false): string {
  if (value == null) return '';
  if (
    typeof value !== 'string' ||
    value.length > 200 ||
    /[\u0000-\u001f\u007f]/.test(value) ||
    (!name && !identifier(value))
  )
    return unavailable();
  return value;
}

/** Consumes the confirmed snake_case DTO returned by listShifts, not raw table
 * records or the separate review DTO. The caller owns authorization and complete
 * pagination. Dates/times are already Hong Kong local values, so never convert
 * them via the runtime timezone or substitute requested availability. */
export function shiftRoster(
  rows: any[],
  branchId: string,
  fromDate: string,
  toDate: string,
): { columns: string[]; rows: (string | number)[][] } {
  if (!identifier(branchId) || !calendarDate(fromDate) || !calendarDate(toDate)) return invalid();
  const start = Date.parse(`${fromDate}T00:00:00Z`),
    end = Date.parse(`${toDate}T00:00:00Z`);
  if (end < start || end - start >= 93 * DAY) return invalid();
  if (!Array.isArray(rows)) return unavailable();
  const seen = new Set<string>();
  const approved: { date: string; start: number; id: string; cells: string[] }[] = [];
  for (const row of rows) {
    if (!row || typeof row !== 'object' || Array.isArray(row) || !identifier(row.id) || seen.has(row.id))
      return unavailable();
    seen.add(row.id);
    if (
      row.branch_id !== branchId ||
      !calendarDate(row.shift_date) ||
      row.shift_date < fromDate ||
      row.shift_date > toDate
    )
      return unavailable();
    if (!['pending', 'approved', 'declined', 'cancelled'].includes(row.status)) return unavailable();
    if (row.status !== 'approved') continue;
    const approvedStart = time(row.approved_start_time),
      approvedEnd = time(row.approved_end_time);
    if (approvedEnd <= approvedStart) return unavailable();
    const workType = row.approvedWorkType;
    if (workType != null && (typeof workType !== 'string' || !Object.hasOwn(workTypes, workType)))
      return unavailable();
    approved.push({
      date: row.shift_date,
      start: approvedStart,
      id: row.id,
      cells: [
        row.id,
        row.branch_id,
        row.shift_date,
        optionalIdentity(row.tutor_id),
        optionalIdentity(row.tutor_name, true),
        row.approved_start_time,
        row.approved_end_time,
        workType == null ? '' : workTypes[workType as keyof typeof workTypes],
      ],
    });
  }
  const compare = (left: string, right: string) => (left < right ? -1 : left > right ? 1 : 0);
  approved.sort(
    (left, right) => compare(left.date, right.date) || left.start - right.start || compare(left.id, right.id),
  );
  return { columns: [...columns], rows: approved.map((row) => row.cells) };
}
