import {
  AgentApiError,
  agentAllows,
  agentScopePrincipal,
  requireAgentScope,
  type AgentDatabase,
  type AgentPrincipal,
} from './agentTypes';
import { agentSessionAssignments } from './agentData';

const SCOPE = 'course-checkin:write';
const TABLE = 'school_course_sessions';
const ASSIGNMENT = [
  'main_tutor_id',
  'main_tutor_status',
  'assistant_tutor_id',
  'assistant_tutor_status',
  'assistant_tutors',
  'is_public_pool',
];
const SCHEDULE = ['course_id', 'session_date', 'start_time', 'end_time'];
const CHECK_IN = ['is_checked_in', 'check_in_time', 'check_in_tutor_id', 'check_in_tutor_name'];
const SNAPSHOT = [...ASSIGNMENT, ...SCHEDULE, ...CHECK_IN];
const COLUMNS = ['id', ...SNAPSHOT].join(',');
const USER_COLUMNS = 'id,username,full_name,role,branchId';
type Row = Record<string, any>;
const fail = (status: number, code: string, message: string): never => {
  throw new AgentApiError(status, code, message);
};
const plain = (value: unknown): value is Row =>
  Boolean(value) &&
  typeof value === 'object' &&
  !Array.isArray(value) &&
  [Object.prototype, null].includes(Object.getPrototypeOf(value));
const validId = (value: unknown): value is string =>
  typeof value === 'string' &&
  Boolean(value.trim()) &&
  value.length <= 200 &&
  value !== '*' &&
  !/[\u0000-\u001f\u007f]/.test(value);
function equal(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((v, i) => equal(v, b[i]));
  if (plain(a) && plain(b))
    return (
      Object.keys(a).length === Object.keys(b).length &&
      Object.keys(a).every((k) => Object.hasOwn(b, k) && equal(a[k], b[k]))
    );
  return false;
}
async function query(builder: any, signal: AbortSignal): Promise<{ data: any; error: any }> {
  try {
    signal.throwIfAborted();
    const result = await builder.abortSignal(signal);
    signal.throwIfAborted();
    return result;
  } catch {
    return { data: null, error: true };
  }
}
async function readOne(
  db: AgentDatabase,
  table: string,
  columns: string,
  id: string,
  signal: AbortSignal,
): Promise<Row | null> {
  const result = await query(db.from(table).select(columns).eq('id', id).limit(2), signal);
  if (
    result.error ||
    !Array.isArray(result.data) ||
    result.data.length > 1 ||
    result.data.some((row: any) => !plain(row) || row.id !== id)
  ) {
    return fail(503, 'CHECK_IN_UNAVAILABLE', 'The current account or lesson could not be confirmed.');
  }
  return result.data[0] ?? null;
}
function session(row: Row) {
  if (
    SNAPSHOT.some((key) => !Object.hasOwn(row, key)) ||
    !validId(row.course_id) ||
    typeof row.session_date !== 'string' ||
    !/^\d{4}-\d{2}-\d{2}$/.test(row.session_date) ||
    ![true, false, null].includes(row.is_checked_in)
  )
    return fail(503, 'CHECK_IN_UNAVAILABLE', 'The lesson check-in state was incomplete.');
  const date = new Date(`${row.session_date}T00:00:00Z`);
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== row.session_date)
    return fail(503, 'CHECK_IN_UNAVAILABLE', 'The lesson date could not be confirmed.');
}
function hkClock(now: number) {
  if (!Number.isFinite(now)) return fail(503, 'CHECK_IN_UNAVAILABLE', 'The server time could not be confirmed.');
  // The existing check_in_time column is display text, not attendance_logs.timestamp.
  const local = new Date(now + 8 * 3_600_000).toISOString();
  return { date: local.slice(0, 10), time: `${local.slice(0, 10)} ${local.slice(11, 19)}` };
}
function receipt(row: Row, replayed: boolean) {
  return {
    id: row.id as string,
    courseId: row.course_id as string,
    date: row.session_date as string,
    isCheckedIn: true as const,
    checkInTime: row.check_in_time as string,
    checkInTutorId: row.check_in_tutor_id as string,
    checkInTutorName: row.check_in_tutor_name as string,
    timeZone: 'Asia/Hong_Kong' as const,
    confirmed: true as const,
    replayed,
  };
}

/** Self-declared arrival for an existing assigned lesson. This is not a location
 * verification, a station punch, a payroll approval, or an attendance_logs write.
 * Notes/photos (including multi_session_v1) are never read, replaced or returned. */
export function createAgentAttendance(
  db: AgentDatabase,
  principal: AgentPrincipal,
  options: { clock?: () => number } = {},
) {
  const clock = options.clock ?? Date.now;
  return {
    async checkInLesson(sessionId: unknown, body: unknown) {
      requireAgentScope(principal, SCOPE);
      if (!validId(principal.ownerId))
        return fail(403, 'PERSONAL_AGENT_REQUIRED', 'A personal agent key is required.');
      if (!validId(sessionId)) return fail(400, 'INVALID_SESSION_ID', 'Provide the exact lesson session ID.');
      if (
        !plain(body) ||
        Object.keys(body).some((key) => key !== 'confirmArrived') ||
        body.confirmArrived !== true
      ) {
        return fail(
          400,
          'ARRIVAL_CONFIRMATION_REQUIRED',
          'Confirm that you have arrived; no actor, location, time or progress override is accepted.',
        );
      }
      const scoped = agentScopePrincipal(principal, SCOPE);
      if (!agentAllows(scoped.userIds, principal.ownerId))
        return fail(403, 'SELF_SCOPE_REQUIRED', 'The check-in grant must include this key owner.');
      // School sessions have no branch column. A wildcard never removes the
      // exact personal assignment check; narrow branch grants bind to home.
      const signal = AbortSignal.timeout(10_000);
      const owner = await readOne(db, 'users', USER_COLUMNS, principal.ownerId, signal);
      if (
        !owner ||
        !['tutor', 'trainee', 'admin', 'master'].includes(owner.role) ||
        !validId(owner.branchId) ||
        typeof owner.username !== 'string' ||
        !owner.username.trim()
      )
        return fail(403, 'OWNER_ACCESS_DISABLED', 'The current account cannot check into a lesson.');
      if (!agentAllows(scoped.branchIds, owner.branchId))
        return fail(403, 'HOME_BRANCH_FORBIDDEN', 'The current home branch is outside this grant.');
      const before = await readOne(db, TABLE, COLUMNS, sessionId, signal);
      if (!before) return fail(404, 'SESSION_NOT_FOUND', 'The lesson session does not exist.');
      session(before);
      const assigned = (row: Row) => agentSessionAssignments(row).some((entry) => entry.userId === owner.id);
      if (!assigned(before))
        return fail(403, 'NOT_ASSIGNED', 'This account is not currently assigned to this lesson.');
      const now = hkClock(clock());
      if (before.session_date > now.date)
        return fail(409, 'FUTURE_LESSON', 'A future lesson date cannot be checked in.');
      const signedByOwner = (row: Row) =>
        row.is_checked_in === true &&
        row.check_in_tutor_id === owner.id &&
        typeof row.check_in_time === 'string' &&
        Boolean(row.check_in_time.trim()) &&
        typeof row.check_in_tutor_name === 'string';
      if (before.is_checked_in === true) {
        if (signedByOwner(before)) return receipt(before, true);
        return fail(
          409,
          'LESSON_ALREADY_CHECKED_IN',
          'This lesson already has a class-level check-in. It cannot be replaced by another tutor.',
        );
      }
      if (CHECK_IN.slice(1).some((key) => before[key] != null && before[key] !== '')) {
        return fail(
          409,
          'CHECK_IN_STATE_CONFLICT',
          'Existing check-in metadata needs review in the Portal before a new check-in.',
        );
      }
      const patch = {
        is_checked_in: true,
        check_in_time: now.time,
        check_in_tutor_id: owner.id,
        check_in_tutor_name:
          typeof owner.full_name === 'string' && owner.full_name.trim() ? owner.full_name : owner.username,
      };
      let update = db.from(TABLE).update(patch).eq('id', sessionId);
      for (const key of SNAPSHOT) {
        const value = before[key];
        update =
          value == null
            ? update.is(key, null)
            : update.eq(key, key === 'assistant_tutors' ? JSON.stringify(value) : value);
      }
      const unchanged = (row: Row) => [...ASSIGNMENT, ...SCHEDULE].every((key) => equal(row[key], before[key]));
      const confirmed = (row: Row) =>
        row.id === sessionId &&
        unchanged(row) &&
        assigned(row) &&
        CHECK_IN.every((key) => equal(row[key], patch[key as keyof typeof patch]));
      const result = await query(update.select(COLUMNS), signal);
      if (
        !result.error &&
        Array.isArray(result.data) &&
        result.data.length === 1 &&
        plain(result.data[0]) &&
        confirmed(result.data[0])
      ) {
        return receipt(result.data[0], false);
      }
      // An unknown response is only reconciled by a GET. Never repeat a write.
      const current = await readOne(db, TABLE, COLUMNS, sessionId, signal);
      if (current) {
        session(current);
        if (!unchanged(current) || !assigned(current))
          return fail(
            409,
            'CHECK_IN_CONFLICT',
            'The lesson schedule or tutor assignment changed. Read the lesson again.',
          );
        if (signedByOwner(current)) return receipt(current, true);
        if (current.is_checked_in === true)
          return fail(
            409,
            'LESSON_ALREADY_CHECKED_IN',
            'Another tutor has checked in this lesson. Their record was preserved.',
          );
        if (CHECK_IN.some((key) => !equal(current[key], before[key])))
          return fail(409, 'CHECK_IN_STATE_CONFLICT', 'The check-in state changed. Review it in the Portal.');
      }
      if (!result.error)
        return fail(409, 'CHECK_IN_CONFLICT', 'The lesson changed before check-in could be confirmed.');
      return fail(
        503,
        'WRITE_UNCONFIRMED',
        'The check-in could not be confirmed. Read the lesson before retrying.',
      );
    },
  };
}
