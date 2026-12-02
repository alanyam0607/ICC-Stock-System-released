import { createHmac, timingSafeEqual } from 'node:crypto';
import { assertMasterScope, digest } from './agentMasterReview';
import { params, text, dates, pick } from './agentData';
import { object, id, key } from './agentWrites';
import { AgentApiError, type AgentDatabase, type AgentPrincipal } from './agentTypes';
import { planCourse, protectedSession } from './agentCoursePlan';
import { projectCourseAssignments } from './agentCourseAssignments';

type Row = Record<string, any>;
type Snapshot = { course: Row; sessions: Row[]; version: string; asOf: string };
type Plan = ReturnType<typeof planCourse>;
const READ = 'courses-manage:read';
const WRITE = 'courses-manage:write';
const hex = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const fail = (status: number, code: string, message: string): never => {
  throw new AgentApiError(status, code, message);
};
const unconfirmed = (): never =>
  fail(503, 'COURSE_UNCONFIRMED', 'Result unconfirmed. Retry an apply only with the identical confirmed body.');
const conflict = (): never =>
  fail(409, 'COURSE_CHANGED', 'The course or plan changed. Preview it again and obtain fresh confirmation.');
const errors: Record<string, [number, string, string]> = {
  forbidden: [403, 'MASTER_REQUIRED', 'An active personal Master grant is required.'],
  staff: [422, 'TUTOR_INELIGIBLE', 'Check current eligible IDs in /master/course-tutors.'],
  overlap: [
    409,
    'SCHEDULE_OVERLAP',
    'A tutor or assistant has an overlapping school lesson or approved shift. Check assignments and times.',
  ],
  overlap_uncertain: [
    409,
    'SCHEDULE_UNCERTAIN',
    'Check ambiguous school assignments in the Portal before rescheduling.',
  ],
  protected: [409, 'LESSON_PROTECTED', 'A lesson has started or contains attendance or progress evidence.'],
  missing: [404, 'COURSE_NOT_FOUND', 'Course not found.'],
  invalid: [422, 'INVALID_COURSE_PLAN', 'The database cannot accept this plan.'],
  no_changes: [409, 'COURSE_NO_CHANGES', 'This plan would leave the course unchanged.'],
  busy: [409, 'COURSE_BUSY', 'Another edit is in progress. Recheck the course before retrying.'],
};
const summary = (row: Row) => ({
  courseId: row.id,
  title: row.course_name,
  startDate: row.start_date,
  endDate: row.end_date,
  recurrence: row.recurrence,
  weekdays: row.weekdays,
  startTime: row.start_time,
  endTime: row.end_time,
  baseDuration: row.base_duration,
  mealBreakDuration: row.meal_break_duration,
});
const course = (row: Row) => ({ ...summary(row), assignments: projectCourseAssignments(row) });
const session = (row: Row, now: Date) => ({
  sessionId: row.id,
  date: row.session_date,
  title: row.course_name,
  startTime: row.start_time,
  endTime: row.end_time,
  baseDuration: row.base_duration,
  mealBreakDuration: row.meal_break_duration,
  isPublicPool: row.is_public_pool,
  protected: protectedSession(row, now),
  assignments: projectCourseAssignments(row),
});

export function createAgentCourseManagement(
  db: AgentDatabase,
  principal: AgentPrincipal,
  signingSecret?: string,
  clock = Date.now,
) {
  async function call(mode: string, args: Row) {
    if (!db.rpc) return unconfirmed();
    let response;
    try {
      response = await db
        .rpc('agent_master_courses', {
          p_key: principal.id,
          p_owner: principal.ownerId,
          p_mode: mode,
          p_args: args,
        })
        .abortSignal(AbortSignal.timeout(8000));
    } catch {
      return unconfirmed();
    }
    if (response?.error || !response?.data) return unconfirmed();
    const { data } = response;
    if (data.error === 'conflict' || (mode === 'reconcile' && data.error === 'missing')) return conflict();
    if (data.error) {
      if (Object.hasOwn(errors, data.error)) return fail(...errors[data.error]);
      return unconfirmed();
    }
    return data;
  }
  async function load(courseId: string): Promise<Snapshot | null> {
    let data;
    try {
      data = await call('get', { courseId });
    } catch (error) {
      if (error instanceof AgentApiError && error.code === 'COURSE_NOT_FOUND') return null;
      throw error;
    }
    if (
      data.course?.id !== courseId ||
      !hex(data.version) ||
      !Array.isArray(data.sessions) ||
      data.sessions.some((row: Row) => !row?.id || row.course_id !== courseId) ||
      new Set(data.sessions.map((row: Row) => row.id)).size !== data.sessions.length
    )
      return unconfirmed();
    return data;
  }
  async function list(mode: 'staff' | 'list', input: Row) {
    const { limit, offset } = params(input, mode === 'staff' ? ['search'] : ['search', 'fromDate', 'toDate']);
    const search = text(input, 'search');
    const range = input.fromDate !== undefined || input.toDate !== undefined ? dates(input) : null;
    const result = await call(mode, {
      search,
      fromDate: range?.from,
      toDate: range?.to,
      limit: limit + 1,
      offset,
    });
    if (!Array.isArray(result.rows) || result.rows.length > limit + 1 || result.rows.some((row: Row) => !row?.id))
      return unconfirmed();
    const nextOffset = result.rows.length > limit ? offset + limit : null;
    if (nextOffset && nextOffset > 10000) return fail(400, 'INVALID_QUERY', 'Narrow the search.');
    return {
      data: result.rows
        .slice(0, limit)
        .map((row: Row) => (mode === 'staff' ? pick(row, 'id,username,full_name,role,branchId') : summary(row))),
      nextOffset,
      asOf: result.asOf,
    };
  }
  function signature(courseId: string, version: string, change: Row, plan: Plan) {
    if (!signingSecret || !/^[A-Za-z0-9_-]{43}$/.test(signingSecret)) return unconfirmed();
    return createHmac('sha256', Buffer.from(signingSecret, 'base64url'))
      .update(
        'icc-course-preview-v1:' + digest([principal.id, principal.ownerId, courseId, version, change, plan]),
      )
      .digest('hex');
  }
  function changeInput(input: Row) {
    assertMasterScope(principal, READ);
    assertMasterScope(principal, WRITE);
    const change = input.change;
    if (!change || !['create', 'edit'].includes(change.action))
      return fail(400, 'INVALID_COURSE_CHANGE', 'Choose create or edit.');
    return change as Row;
  }
  return {
    async courses(input: Row) {
      assertMasterScope(principal, READ);
      if (input.courseId === undefined) return list('list', input);
      if (Object.keys(input).length !== 1)
        return fail(400, 'INVALID_QUERY', 'Use courseId alone to get the course and sessions.');
      const result = await load(id(input.courseId, 'courseId'));
      if (!result) return fail(...errors.missing);
      const now = new Date(clock());
      return {
        course: course(result.course),
        sessions: result.sessions.map((row) => session(row, now)),
        version: result.version,
        asOf: result.asOf,
      };
    },
    async staff(input: Row) {
      assertMasterScope(principal, READ);
      return list('staff', input);
    },
    async plan(body: unknown, requestKey: string) {
      const input = object(body, ['courseId', 'change']);
      const change = changeInput(input);
      const creating = change.action === 'create';
      if (creating && input.courseId !== undefined)
        return fail(400, 'INVALID_COURSE_ID', 'Creation assigns a stable ID from the Idempotency-Key.');
      const courseId = creating
        ? 'SC-AG-' + digest([principal.id, key(requestKey)]).slice(0, 32)
        : id(input.courseId, 'courseId');
      const before = creating ? null : await load(courseId);
      if (!creating && !before) return fail(...errors.missing);
      const now = new Date(clock());
      const proposed = planCourse(change, courseId, before, now);
      const version = before?.version ?? 'new';
      const planHash = signature(courseId, version, change, proposed);
      const hash = digest([planHash, change]);
      const result = await call('validate', { courseId, version, action: change.action, hash, ...proposed });
      if (result.valid !== true) return unconfirmed();
      const previous = new Map(before?.sessions.map((row) => [row.id, row]));
      return {
        preview: true,
        courseId,
        version,
        planHash,
        timeZone: 'Asia/Hong_Kong',
        course: { before: before ? course(before.course) : null, after: course(proposed.course) },
        protectedSessionIds:
          before?.sessions.filter((row) => protectedSession(row, now)).map((row) => row.id) ?? [],
        sessions: proposed.sessions.map((row) => ({
          before: previous.has(row.id) ? session(previous.get(row.id)!, now) : null,
          after: session(row, now),
        })),
      };
    },
    async apply(body: unknown) {
      const input = object(body, ['courseId', 'change', 'version', 'planHash', 'confirm']);
      const change = changeInput(input);
      const courseId = id(input.courseId, 'courseId');
      const { version, planHash } = input;
      if (
        input.confirm !== true ||
        !hex(planHash) ||
        !(change.action === 'create' ? version === 'new' : hex(version))
      ) {
        return fail(
          400,
          'COURSE_CONFIRMATION_REQUIRED',
          'Confirm the exact signed course preview with the Master.',
        );
      }
      const args = { courseId, version, hash: digest([planHash, change]), action: change.action };
      const receipt = (value: Row, replayOnly = false) => {
        if (
          value.confirmed !== true ||
          typeof value.replayed !== 'boolean' ||
          (replayOnly && !value.replayed) ||
          value.courseId !== courseId ||
          value.version !== version ||
          value.action !== change.action ||
          !Number.isFinite(Date.parse(value.decidedAt))
        )
          return unconfirmed();
        return pick(value, 'confirmed,replayed,courseId,version,action,decidedAt');
      };
      const before = await load(courseId);
      if ((before?.version ?? 'new') !== version) return receipt(await call('reconcile', args), true);
      const proposed = planCourse(change, courseId, before, new Date(clock()));
      if (
        !timingSafeEqual(
          Buffer.from(planHash, 'hex'),
          Buffer.from(signature(courseId, version, change, proposed), 'hex'),
        )
      )
        return conflict();
      try {
        return receipt(await call('apply', { ...args, ...proposed }));
      } catch (error) {
        if (error instanceof AgentApiError && error.status < 500) throw error;
        try {
          return receipt(await call('reconcile', args), true);
        } catch {
          return unconfirmed();
        }
      }
    },
  };
}
