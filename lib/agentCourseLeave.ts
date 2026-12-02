import { assertMasterScope, digest } from './agentMasterReview';
import { object, id } from './agentWrites';
import { AgentApiError, type AgentDatabase, type AgentPrincipal, type AgentScope } from './agentTypes';

type Row = Record<string, any>;
const READ = 'courses-manage:read';
const WRITE = 'course-leave:write' as AgentScope;
const fail = (status: number, code: string, message: string): never => {
  throw new AgentApiError(status, code, message);
};
const unconfirmed = (): never =>
  fail(
    503,
    'COURSE_LEAVE_UNCONFIRMED',
    'The leave request result is unknown. Keep the identical course, session, version, tutor and role; do not submit a different request to infer success.',
  );
const errors: Record<string, [number, string, string]> = {
  forbidden: [
    403,
    'MASTER_REQUIRED',
    'An active personal Master key with both course-management read and course-leave write grants is required.',
  ],
  missing: [404, 'COURSE_LEAVE_NOT_FOUND', 'The selected course or lesson could not be found.'],
  conflict: [
    409,
    'COURSE_LEAVE_CONFLICT',
    'The course version or leave request changed. Read the latest course and obtain fresh Master confirmation.',
  ],
  protected: [409, 'LESSON_PROTECTED', 'This lesson has started or contains attendance or progress evidence.'],
  assignment: [
    409,
    'COURSE_LEAVE_ASSIGNMENT_CHANGED',
    'The exact tutor and role are not uniquely assigned to this lesson. Read the latest assignments before proceeding.',
  ],
  invalid: [422, 'INVALID_COURSE_LEAVE', 'The database cannot accept this leave request.'],
  busy: [409, 'COURSE_BUSY', 'Another edit is in progress. Recheck the course before retrying.'],
};
const exactId = (value: unknown, name: string) => {
  const result = id(value, name);
  if (result === '*' || result !== result.trim())
    return fail(400, 'INVALID_COURSE_LEAVE', `${name} must be an exact record ID.`);
  return result;
};

export interface CourseLeaveReceipt {
  confirmed: true;
  replayed: boolean;
  courseId: string;
  sessionId: string;
  version: string;
  tutorId: string;
  role: 'main' | 'assistant';
  hash: string;
  status: 'leave_requested';
  decidedAt: string;
}

/** One transactional request, followed only by ledger reconciliation on an uncertain reply. */
export async function requestCourseLeave(
  db: AgentDatabase,
  principal: AgentPrincipal,
  body: unknown,
): Promise<CourseLeaveReceipt> {
  assertMasterScope(principal, READ);
  assertMasterScope(principal, WRITE);
  const input = object(body, ['courseId', 'sessionId', 'version', 'tutorId', 'role', 'confirm']);
  const courseId = exactId(input.courseId, 'courseId');
  const sessionId = exactId(input.sessionId, 'sessionId');
  const tutorId = exactId(input.tutorId, 'tutorId');
  if (
    input.confirm !== true ||
    !['main', 'assistant'].includes(input.role) ||
    typeof input.version !== 'string' ||
    !/^[a-f0-9]{64}$/.test(input.version)
  ) {
    return fail(
      400,
      'COURSE_LEAVE_CONFIRMATION_REQUIRED',
      'Confirm the exact course version, lesson, tutor ID and main/assistant role with the Master.',
    );
  }
  const version: string = input.version;
  const role: 'main' | 'assistant' = input.role;
  const hash = digest([
    'course-leave-v1',
    principal.id,
    principal.ownerId,
    courseId,
    sessionId,
    version,
    tutorId,
    role,
  ]);
  const args = { courseId, sessionId, version, tutorId, role, hash };
  async function call(mode: 'apply' | 'reconcile'): Promise<Row> {
    if (!db.rpc) return unconfirmed();
    let response: any;
    try {
      response = await db
        .rpc('agent_master_course_leave', {
          p_key: principal.id,
          p_owner: principal.ownerId,
          p_mode: mode,
          p_args: { ...args },
        })
        .abortSignal(AbortSignal.timeout(8000));
    } catch {
      return unconfirmed();
    }
    if (response?.error || !response?.data || typeof response.data !== 'object' || Array.isArray(response.data))
      return unconfirmed();
    const value: Row = response.data;
    if (value.error) {
      if (typeof value.error === 'string' && Object.hasOwn(errors, value.error))
        return fail(...errors[value.error]);
      return unconfirmed();
    }
    return value;
  }
  function receipt(value: Row, replayOnly: boolean): CourseLeaveReceipt {
    if (
      value.confirmed !== true ||
      typeof value.replayed !== 'boolean' ||
      (replayOnly && value.replayed !== true) ||
      Object.entries(args).some(([field, expected]) => value[field] !== expected) ||
      value.status !== 'leave_requested' ||
      typeof value.decidedAt !== 'string' ||
      !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})$/.test(value.decidedAt) ||
      !Number.isFinite(Date.parse(value.decidedAt))
    )
      return unconfirmed();
    return {
      confirmed: true,
      replayed: value.replayed,
      ...args,
      status: 'leave_requested',
      decidedAt: value.decidedAt,
    };
  }
  try {
    return receipt(await call('apply'), false);
  } catch (error) {
    if (error instanceof AgentApiError && error.status < 500) throw error;
    try {
      return receipt(await call('reconcile'), true);
    } catch {
      return unconfirmed();
    }
  }
}

const idSchema = {
  type: 'string',
  minLength: 1,
  maxLength: 100,
  description: 'Exact canonical record ID; no aliases or display names.',
};
export const leaveOperation = {
  operationId: 'requestMasterCourseLeave',
  'x-required-scope': 'course-leave:write',
  'x-required-scopes': ['courses-manage:read', 'course-leave:write'],
  summary: 'Master submits a leave request for one currently assigned lesson tutor.',
  description:
    'Personal Master only. First GET /master/courses?courseId=... and retain its version. Verify the exact lesson, canonical tutor ID and main/assistant role against the returned assignment slots. For an assistant, identify the one matching active slot; ambiguous or duplicate assignments are rejected. Show the Master the lesson date/time and tutor/role, and obtain explicit consent before setting confirm:true. This marks only that assignment leave_requested; it does not approve absence, remove/reassign a tutor, change pay, check in, or edit progress. Protected or started lessons cannot change. On an uncertain response keep the identical complete body: recovery uses the matching operation ledger, never a status-only guess. A changed course version requires a fresh read and confirmation.',
  requestBody: {
    required: true,
    content: {
      'application/json': {
        schema: {
          type: 'object',
          additionalProperties: false,
          required: ['courseId', 'sessionId', 'version', 'tutorId', 'role', 'confirm'],
          properties: {
            courseId: idSchema,
            sessionId: idSchema,
            tutorId: idSchema,
            version: {
              type: 'string',
              pattern: '^[a-f0-9]{64}$',
              description: 'Current full-course version from GET /master/courses?courseId=...',
            },
            role: { type: 'string', enum: ['main', 'assistant'] },
            confirm: {
              type: 'boolean',
              const: true,
              description: 'Set only after the Master confirms this exact lesson, tutor and role.',
            },
          },
        },
      },
    },
  },
  responses: {
    '200': {
      description:
        'Exact confirmed leave-request ledger receipt, including replayed, version, hash and decidedAt.',
    },
    '400': {
      description: 'Missing confirmation, malformed IDs/version or unsupported fields; no write attempted.',
    },
    '401': { description: 'Authentication required.' },
    '403': { description: 'Current personal Master and both required grants are required.' },
    '404': { description: 'Course or lesson missing.' },
    '409': {
      description:
        'Stale course version, changed/ambiguous assignment, protected lesson or concurrent edit. Read again and obtain fresh confirmation.',
    },
    '413': { description: 'Request body exceeds the allowed size.' },
    '422': { description: 'The database rejected the leave request.' },
    '429': { description: 'Request rate limit exceeded.' },
    '503': {
      description:
        'No exact result confirmed. Preserve the identical body for reconciliation; never infer success from leave_requested status alone.',
    },
  },
};
