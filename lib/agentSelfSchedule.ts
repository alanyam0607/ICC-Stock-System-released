import {
  AgentApiError,
  agentAllows,
  agentScopePrincipal,
  requireAgentScope,
  type AgentDatabase,
  type AgentPrincipal,
  type AgentScope,
} from './agentTypes';
import { agentSessionAssignments, createAgentData, type AgentPage } from './agentData';
import { createAgentWrites } from './agentWrites';

type Query = Record<string, unknown>;
const fail = (status: number, code: string, message: string): never => {
  throw new AgentApiError(status, code, message);
};
const plain = (value: unknown): value is Record<string, any> =>
  Boolean(value) &&
  typeof value === 'object' &&
  !Array.isArray(value) &&
  [Object.prototype, null].includes(Object.getPrototypeOf(value));
const validId = (value: unknown): value is string =>
  typeof value === 'string' &&
  Boolean(value.trim()) &&
  value.length <= 128 &&
  value !== '*' &&
  !/[\u0000-\u001f\u007f]/.test(value);

/** Readable multi-session notes; raw CAS progress remains available through /course-sessions.
 * Photo URLs, nested arbitrary fields and payroll fields never enter this schedule DTO. */
export function agentLessonProgress(note: unknown): {
  format: 'text' | 'multi_session_v1';
  sections: { id: string; title: string; note: string }[];
} {
  if (note != null && typeof note !== 'string')
    return fail(503, 'DATA_UNAVAILABLE', 'Lesson progress could not be confirmed.');
  let parsed: any;
  try {
    parsed = typeof note === 'string' ? JSON.parse(note) : null;
  } catch {}
  if (
    plain(parsed) &&
    parsed.version === 'multi_session_v1' &&
    Array.isArray(parsed.sessions) &&
    parsed.sessions.length > 0
  ) {
    if (
      parsed.sessions.some(
        (section) =>
          !plain(section) ||
          (section.note != null && typeof section.note !== 'string') ||
          (section.title != null && typeof section.title !== 'string'),
      )
    ) {
      return fail(503, 'DATA_UNAVAILABLE', 'The structured lesson progress could not be confirmed.');
    }
    return {
      format: 'multi_session_v1',
      sections: parsed.sessions.map((section, index) => ({
        id: typeof section.id === 'string' && section.id ? section.id : `sub_${index + 1}`,
        title: section.title || `Session ${index + 1}`,
        note: section.note || '',
      })),
    };
  }
  return {
    format: 'text',
    sections: [{ id: 'sub_1', title: 'Session 1', note: typeof note === 'string' ? note : '' }],
  };
}

/** Personal endpoints derive identity from the verified key, never a request tutor ID.
 * Session assignments have no branch column; shift rows are restricted to the current home branch. */
export function createAgentSelfSchedule(db: AgentDatabase, principal: AgentPrincipal) {
  async function own(scope: AgentScope) {
    requireAgentScope(principal, scope);
    if (!validId(principal.ownerId))
      return fail(403, 'PERSONAL_AGENT_REQUIRED', 'A personal agent key is required for this endpoint.');
    const scoped = agentScopePrincipal(principal, scope);
    if (!agentAllows(scoped.userIds, principal.ownerId))
      return fail(403, 'SELF_SCOPE_REQUIRED', 'This key does not include its owner in the requested scope.');
    let result: any;
    try {
      result = await db
        .from('users')
        .select('id,role,branchId')
        .eq('id', principal.ownerId)
        .limit(2)
        .abortSignal(AbortSignal.timeout(10_000));
    } catch {
      return fail(503, 'OWNER_UNAVAILABLE', 'The account home branch could not be verified.');
    }
    const user = result?.data?.[0];
    if (
      result?.error ||
      !Array.isArray(result?.data) ||
      result.data.length !== 1 ||
      user?.id !== principal.ownerId ||
      !validId(user.branchId)
    )
      return fail(503, 'OWNER_UNAVAILABLE', 'The account home branch could not be verified.');
    if (!['master', 'admin', 'tutor', 'trainee'].includes(user.role))
      return fail(403, 'OWNER_ACCESS_DISABLED', 'This account cannot use a personal schedule.');
    if (!agentAllows(scoped.branchIds, user.branchId))
      return fail(403, 'HOME_BRANCH_FORBIDDEN', 'The current home branch is outside this key grant.');
    const sharedCandidateBranches = ['main', 'fortress-hill'].includes(user.branchId)
      ? ['main', 'fortress-hill'].filter((b) => agentAllows(scoped.branchIds, b))
      : [user.branchId];
    const allowedShiftBranches = sharedCandidateBranches.length ? sharedCandidateBranches : [user.branchId];
    const grant = {
      branchIds: scope === 'courses:read' ? scoped.branchIds : allowedShiftBranches,
      userIds: [principal.ownerId],
    };
    return {
      user,
      allowedShiftBranches,
      scoped: { ...scoped, ...grant, scopeGrants: { ...scoped.scopeGrants, [scope]: grant } } as AgentPrincipal,
    };
  }
  const query = (input: Query, allowed: string[]) => {
    if (!plain(input) || Object.keys(input).some((key) => !allowed.includes(key)))
      return fail(
        400,
        'INVALID_QUERY',
        'Only personal schedule filters are accepted; userId and tutorId cannot be supplied.',
      );
    return input;
  };
  return {
    async lessons(input: Query = {}): Promise<AgentPage> {
      query(input, ['sessionId', 'courseId', 'fromDate', 'toDate', 'limit', 'offset']);
      const { user, scoped } = await own('courses:read');
      const result = await createAgentData(db, scoped).courseSessions(input);
      return {
        ...result,
        data: result.data.map((row) => ({
          id: row.id,
          courseId: row.course_id,
          title: row.course_name,
          date: row.session_date,
          startTime: row.start_time,
          endTime: row.end_time,
          timeZone: 'Asia/Hong_Kong',
          assignments: agentSessionAssignments(row).filter((assignment) => assignment.userId === user.id),
          isCheckedIn: row.is_checked_in === true,
          checkInTime: row.check_in_time ?? null,
          progress: agentLessonProgress(row.progress_note),
        })),
      };
    },
    async shifts(input: Query = {}): Promise<AgentPage> {
      query(input, ['shiftId', 'branchId', 'status', 'fromDate', 'toDate', 'limit', 'offset']);
      const { scoped } = await own('shifts:read');
      return createAgentData(db, scoped).shifts(input);
    },
    async submitShift(body: unknown, idempotencyKey: unknown) {
      if (
        !plain(body) ||
        Object.keys(body).some(
          (key) => !['branchId', 'date', 'startTime', 'endTime', 'workType', 'note'].includes(key),
        )
      )
        return fail(
          400,
          'INVALID_BODY',
          'Supply your availability only; the account identity is taken from the verified key.',
        );
      const { user, allowedShiftBranches, scoped } = await own('shifts:write');
      const targetBranch = body.branchId === undefined ? user.branchId : body.branchId;
      if (typeof targetBranch !== 'string' || !allowedShiftBranches.includes(targetBranch))
        return fail(403, 'HOME_BRANCH_FORBIDDEN', 'Submit availability to your permitted home/shared branch only.');
      return createAgentWrites(db, scoped).submitShift(
        { ...body, tutorId: user.id, branchId: targetBranch },
        idempotencyKey,
      );
    },
  };
}
