import { registeredEmail } from './scheduleEmailAddress';
import { AgentApiError, type AgentDatabase } from './agentTypes';
import type { SafePortalUser } from './portalAuth';
import { decodeAdminNoteAndWorkType, decodeShiftTutorNote } from './tutorShiftNotes';

type Row = Record<string, unknown>;
type Actor = Pick<SafePortalUser, 'id' | 'role' | 'branchId'>;
type WorkType = 'teaching' | 'misc' | 'both';
export interface BranchSchedule {
  tutorId: string;
  tutorName: string;
  email: string;
  shifts: {
    date: string;
    startTime: string;
    endTime: string;
    branchName: string;
    workType: WorkType;
    workTypeText: string;
    adminNote: string;
    tutorNote: string;
  }[];
}

const USER_COLUMNS = 'id,username,full_name,role,branchId,email';
const SHIFT_COLUMNS =
  'id,tutor_id,branch_id,shift_date,status,available_start_time,available_end_time,approved_start_time,approved_end_time,admin_note,tutor_note';
const fail = (status: number, code: string, message: string): never => {
  throw new AgentApiError(status, code, message);
};
const unavailable = (): never =>
  fail(503, 'SCHEDULE_DATA_UNAVAILABLE', '未能完整核對分校課表，沒有寄出郵件。請重新讀取後再試。');
const plain = (value: unknown): value is Row =>
  Boolean(value) &&
  typeof value === 'object' &&
  !Array.isArray(value) &&
  [Object.prototype, null].includes(Object.getPrototypeOf(value));
const validId = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length > 0 &&
  value.length <= 128 &&
  value.trim() === value &&
  value !== '*' &&
  !/[\u0000-\u001f\u007f]/.test(value);
function calendarDate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}
function displayName(value: unknown): string | null {
  return typeof value === 'string' &&
    value.trim().length > 0 &&
    value.length <= 200 &&
    !/[\u0000-\u001f\u007f]/.test(value)
    ? value.trim()
    : null;
}
function time(value: unknown): string {
  if (typeof value !== 'string' || !/^(?:[01]\d|2[0-3]):[0-5]\d(?::00)?$/.test(value))
    return fail(422, 'SCHEDULE_INVALID_SHIFT', '已核准更份的時間無效，請先修正課表；沒有寄出郵件。');
  return value.slice(0, 5);
}
function storedNote(value: unknown): string {
  if (value === null) return '';
  if (
    typeof value !== 'string' ||
    value.length > 20_000 ||
    /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value)
  )
    return unavailable();
  return value;
}

/** Read every page even under a lower Data API cap; never return a partial snapshot. */
async function rows(
  db: AgentDatabase,
  table: string,
  columns: string,
  filter: (builder: any) => any,
  signal: AbortSignal,
  maximum: number,
  dateOrder = false,
  exactCount?: number,
): Promise<Row[]> {
  const result: Row[] = [],
    seen = new Set<string>();
  for (;;) {
    if (signal.aborted) return unavailable();
    let page: any;
    try {
      let builder = filter(db.from(table).select(columns));
      if (dateOrder) builder = builder.order('shift_date', { ascending: true });
      page = await builder
        .order('id', { ascending: true })
        .range(result.length, result.length + 199)
        .abortSignal(signal);
    } catch {
      return unavailable();
    }
    if (signal.aborted || page?.error || !Array.isArray(page?.data)) return unavailable();
    if (page.data.length === 0) return result;
    for (const row of page.data) {
      if (
        !plain(row) ||
        !validId(row.id) ||
        seen.has(row.id) ||
        columns.split(',').some((column) => !Object.hasOwn(row, column))
      )
        return unavailable();
      seen.add(row.id);
      result.push(row);
      if (result.length > maximum)
        return fail(413, 'SCHEDULE_TOO_LARGE', '課表資料超過安全範圍，請縮短日期或減少導師；沒有寄出郵件。');
    }
    // Exact primary-key lookups are complete once every requested unique key is present.
    if (exactCount !== undefined && result.length === exactCount) return result;
  }
}

/** Admin input selects registered identities only. Addresses, branch, shifts and names are reconstructed on the server. */
export async function buildBranchSchedules(
  db: AgentDatabase,
  user: Actor,
  body: unknown,
): Promise<{
  startDate: string;
  endDate: string;
  schedules: BranchSchedule[];
}> {
  if (!user || user.role !== 'admin' || !validId(user.id) || !validId(user.branchId))
    return fail(403, 'SCHEDULE_FORBIDDEN', '只有分校管理員可以寄送所屬分校的導師課表。');
  if (
    !plain(body) ||
    Object.keys(body).length !== 3 ||
    Object.keys(body).some((key) => !['startDate', 'endDate', 'tutorIds'].includes(key)) ||
    !Array.isArray(body.tutorIds) ||
    body.tutorIds.length < 1 ||
    body.tutorIds.length > 100 ||
    body.tutorIds.some((value) => !validId(value)) ||
    new Set(body.tutorIds).size !== body.tutorIds.length
  )
    return fail(400, 'INVALID_SCHEDULE_REQUEST', '請只提供日期範圍及 1–100 個不重複的已登記導師 ID。');
  const { startDate, endDate } = body;
  if (
    !calendarDate(startDate) ||
    !calendarDate(endDate) ||
    endDate < startDate ||
    (Date.parse(`${endDate}T00:00:00Z`) - Date.parse(`${startDate}T00:00:00Z`)) / 86_400_000 >= 93
  )
    return fail(400, 'INVALID_SCHEDULE_RANGE', '請提供有效日期，日期範圍最多為 93 日。');
  const tutorIds = body.tutorIds as string[],
    selected = new Set(tutorIds);
  const signal = AbortSignal.timeout(10_000);
  const branchRows = await rows(
    db,
    'branches',
    'id,name,type',
    (query) => query.eq('id', user.branchId),
    signal,
    1,
    false,
    1,
  );
  const branch = branchRows[0];
  if (
    !branch ||
    branch.id !== user.branchId ||
    !['main', 'branch', 'warehouse'].includes(String(branch.type)) ||
    !displayName(branch.name)
  )
    return unavailable();
  const recipients = await rows(
    db,
    'users',
    USER_COLUMNS,
    (query) => query.in('id', tutorIds).eq('branchId', user.branchId).in('role', ['tutor', 'trainee']),
    signal,
    100,
    false,
    tutorIds.length,
  );
  if (recipients.length !== tutorIds.length)
    return fail(
      403,
      'SCHEDULE_RECIPIENT_FORBIDDEN',
      '所選導師必須是所屬分校已登記及仍在職的 Tutor 或 Trainee；沒有寄出郵件。',
    );
  const groups = new Map<string, BranchSchedule>(),
    addresses = new Set<string>();
  for (const recipient of recipients) {
    if (
      !selected.has(String(recipient.id)) ||
      recipient.branchId !== user.branchId ||
      !['tutor', 'trainee'].includes(String(recipient.role))
    )
      return unavailable();
    const email = registeredEmail(recipient.email);
    if (!email)
      return fail(
        422,
        'SCHEDULE_EMAIL_INVALID',
        '所選導師有無效或未登記的電郵，請先在帳戶管理修正；沒有寄出郵件。',
      );
    if (addresses.has(email.toLowerCase()))
      return fail(
        422,
        'SCHEDULE_EMAIL_DUPLICATE',
        '所選導師有重複的已登記電郵，請先核對個人收件地址；沒有寄出郵件。',
      );
    addresses.add(email.toLowerCase());
    const tutorName = displayName(recipient.full_name) || displayName(recipient.username);
    if (!tutorName) return unavailable();
    groups.set(recipient.id as string, { tutorId: recipient.id as string, tutorName, email, shifts: [] });
  }
  const shifts = await rows(
    db,
    'tutor_shifts',
    SHIFT_COLUMNS,
    (query) =>
      query
        .eq('branch_id', user.branchId)
        .eq('status', 'approved')
        .in('tutor_id', tutorIds)
        .gte('shift_date', startDate)
        .lte('shift_date', endDate),
    signal,
    10_000,
    true,
  );
  for (const shift of shifts) {
    const group = groups.get(String(shift.tutor_id));
    if (
      !group ||
      shift.branch_id !== user.branchId ||
      shift.status !== 'approved' ||
      !calendarDate(shift.shift_date) ||
      shift.shift_date < startDate ||
      shift.shift_date > endDate
    )
      return unavailable();
    const startTime = time(shift.approved_start_time || shift.available_start_time);
    const endTime = time(shift.approved_end_time || shift.available_end_time);
    if (endTime <= startTime)
      return fail(422, 'SCHEDULE_INVALID_SHIFT', '已核准更份的時間範圍無效，請先修正課表；沒有寄出郵件。');
    const admin = decodeAdminNoteAndWorkType(storedNote(shift.admin_note));
    const tutor = decodeShiftTutorNote(storedNote(shift.tutor_note));
    const workType: WorkType =
      admin.approvedWorkType || (tutor.workTypes?.length === 2 ? 'both' : tutor.workTypes?.[0]) || 'teaching';
    group.shifts.push({
      date: shift.shift_date,
      startTime,
      endTime,
      branchName: displayName(branch.name)!,
      workType,
      workTypeText: workType === 'teaching' ? '上課' : workType === 'misc' ? '雜務' : '上課及雜務',
      adminNote: admin.adminNote,
      tutorNote: tutor.note,
    });
  }
  const schedules = tutorIds.map((tutorId) => groups.get(tutorId)!);
  if (schedules.some((schedule) => schedule.shifts.length === 0))
    return fail(422, 'SCHEDULE_NO_APPROVED_SHIFTS', '所選導師在日期範圍內沒有已核准的本分校更份；沒有寄出郵件。');
  for (const schedule of schedules)
    schedule.shifts.sort(
      (a, b) =>
        a.date.localeCompare(b.date) ||
        a.startTime.localeCompare(b.startTime) ||
        a.endTime.localeCompare(b.endTime),
    );
  return { startDate, endDate, schedules };
}
