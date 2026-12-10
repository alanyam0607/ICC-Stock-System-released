import {
  AgentApiError,
  agentAllows,
  agentScopePrincipal,
  requireAgentScope,
  type AgentDatabase,
  type AgentPrincipal,
} from './agentTypes';
import { id as cleanId, key as cleanKey, object } from './agentWrites';
import { encodeAdminNoteWithWorkType } from './tutorShiftNotes';

type Row = Record<string, any>;
const fail = (status: number, code: string, message: string): never => {
  throw new AgentApiError(status, code, message);
};
const plain = (value: unknown): value is Row =>
  Boolean(value) &&
  typeof value === 'object' &&
  !Array.isArray(value) &&
  [Object.prototype, null].includes(Object.getPrototypeOf(value));
const hhmm = (value: unknown): value is string =>
  typeof value === 'string' && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value);

const rpcErrors: Record<string, [number, string, string]> = {
  forbidden: [403, 'WORKFLOW_FORBIDDEN', 'This account or key is not authorized for the requested action.'],
  missing: [404, 'RECORD_NOT_FOUND', 'The target record could not be found.'],
  protected: [
    409,
    'LESSON_PROTECTED',
    'This lesson has already started or contains attendance or progress records.',
  ],
  not_assigned: [
    403,
    'NOT_ASSIGNED',
    'You do not have an active assigned slot matching this lesson leave request.',
  ],
  ambiguous_role: [
    409,
    'ROLE_REQUIRED',
    'Specify role (main or assistant) when multiple slots match this account.',
  ],
  already_requested: [
    409,
    'LEAVE_ALREADY_REQUESTED',
    'Leave has already been requested for this lesson assignment.',
  ],
  not_pending: [409, 'SHIFT_NOT_PENDING', 'Only an unreviewed pending shift can be withdrawn or reviewed.'],
  shift_overlap: [
    409,
    'SHIFT_OVERLAP',
    'An approved shift already overlaps these hours for the same tutor and date.',
  ],
  reference_required: [
    400,
    'REFERENCE_REQUIRED',
    'A reference/invoice number is required unless approving an all-electronic Certificate.',
  ],
  state_conflict: [
    409,
    'APPLICATION_STATE_CONFLICT',
    'The application is not at the required Pending or Pending Payment stage.',
  ],
  idempotency_conflict: [
    409,
    'IDEMPOTENCY_CONFLICT',
    'This Idempotency-Key was already used for a different request.',
  ],
  invalid: [400, 'INVALID_WORKFLOW_INPUT', 'The request fields could not be validated.'],
};

async function callWorkflowRpc(
  db: AgentDatabase,
  principal: AgentPrincipal,
  mode: string,
  args: Row,
): Promise<Row> {
  if (!db.rpc) {
    return fail(503, 'WORKFLOW_UNCONFIRMED', 'The database action could not be confirmed.');
  }
  let response: any;
  try {
    response = await db
      .rpc('agent_staff_workflow_action', {
        p_key: principal.id,
        p_owner: principal.ownerId,
        p_mode: mode,
        p_args: args,
      })
      .abortSignal(AbortSignal.timeout(10_000));
  } catch {
    return fail(
      503,
      'WORKFLOW_UNCONFIRMED',
      'The operation timed out or was interrupted. Retry with the exact same Idempotency-Key and body.',
    );
  }
  if (response?.error || !plain(response?.data)) {
    return fail(
      503,
      'WORKFLOW_UNCONFIRMED',
      'The result could not be confirmed. Retry only with the identical Idempotency-Key and body.',
    );
  }
  const data = response.data;
  if (typeof data.error === 'string') {
    if (Object.hasOwn(rpcErrors, data.error)) {
      return fail(...rpcErrors[data.error]);
    }
    return fail(422, 'WORKFLOW_REJECTED', 'The requested operation could not be applied.');
  }
  if (data.confirmed !== true || typeof data.replayed !== 'boolean') {
    return fail(503, 'WORKFLOW_UNCONFIRMED', 'The server receipt was incomplete.');
  }
  return data;
}

export function createAgentStaffWorkflows(db: AgentDatabase, principal: AgentPrincipal) {
  function requirePersonal() {
    if (!principal.ownerId || typeof principal.ownerId !== 'string') {
      return fail(403, 'PERSONAL_AGENT_REQUIRED', 'A personal agent key is required.');
    }
  }

  return {
    async requestMyLessonLeave(sessionIdRaw: unknown, body: unknown, requestKeyRaw: unknown) {
      requireAgentScope(principal, 'my-course-leave:write');
      requirePersonal();
      const scoped = agentScopePrincipal(principal, 'my-course-leave:write');
      if (!agentAllows(scoped.userIds, principal.ownerId!)) {
        return fail(403, 'SELF_SCOPE_REQUIRED', 'This key cannot request leave for its owner.');
      }
      const sessionId = cleanId(sessionIdRaw, 'id');
      const idempotencyKey = cleanKey(requestKeyRaw);
      const input = object(body, ['role', 'confirmLeave']);
      if (input.confirmLeave !== true) {
        return fail(400, 'CONFIRMATION_REQUIRED', 'Set confirmLeave:true after user confirmation.');
      }
      if (input.role !== undefined && !['main', 'assistant'].includes(input.role)) {
        return fail(400, 'INVALID_ROLE', 'role must be main or assistant when provided.');
      }
      return callWorkflowRpc(db, principal, 'my_lesson_leave', {
        sessionId,
        ...(input.role ? { role: input.role } : {}),
        idempotencyKey,
      });
    },

    async withdrawMyPendingShift(shiftIdRaw: unknown, body: unknown, requestKeyRaw: unknown) {
      requireAgentScope(principal, 'shifts:write');
      requirePersonal();
      const scoped = agentScopePrincipal(principal, 'shifts:write');
      if (!agentAllows(scoped.userIds, principal.ownerId!)) {
        return fail(403, 'SELF_SCOPE_REQUIRED', 'This key cannot withdraw shifts for its owner.');
      }
      const shiftId = cleanId(shiftIdRaw, 'id');
      const idempotencyKey = cleanKey(requestKeyRaw);
      const input = object(body, ['confirmWithdraw']);
      if (input.confirmWithdraw !== true) {
        return fail(400, 'CONFIRMATION_REQUIRED', 'Set confirmWithdraw:true after user confirmation.');
      }
      return callWorkflowRpc(db, principal, 'withdraw_my_shift', {
        shiftId,
        idempotencyKey,
      });
    },

    async reviewBranchShift(shiftIdRaw: unknown, body: unknown, requestKeyRaw: unknown) {
      requireAgentScope(principal, 'shifts:read');
      requireAgentScope(principal, 'branch-shifts:write');
      requirePersonal();
      if (!['master', 'admin'].includes(principal.ownerRole ?? '')) {
        return fail(403, 'ADMIN_REQUIRED', 'Only a Master or Branch Administrator can review shifts.');
      }
      const shiftId = cleanId(shiftIdRaw, 'id');
      const idempotencyKey = cleanKey(requestKeyRaw);
      const input = object(body, ['decision', 'confirm']);
      if (input.confirm !== true || !plain(input.decision)) {
        return fail(400, 'CONFIRMATION_REQUIRED', 'Provide confirm:true and a valid shift decision.');
      }
      const decision = input.decision;
      if (
        Object.keys(decision).some(
          (k) => !['action', 'approvedStartTime', 'approvedEndTime', 'approvedWorkType', 'adminNote'].includes(k),
        ) ||
        !['approve', 'reject'].includes(decision.action)
      ) {
        return fail(400, 'INVALID_DECISION', 'decision.action must be approve or reject.');
      }
      if (decision.adminNote !== undefined) {
        if (
          typeof decision.adminNote !== 'string' ||
          decision.adminNote.length > 5000 ||
          /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(decision.adminNote) ||
          decision.adminNote.includes('[ICC_SHIFT_ADMIN_META_V1]') ||
          decision.adminNote.includes('[APPROVED_WORK_TYPE:')
        ) {
          return fail(400, 'INVALID_DECISION', 'adminNote is invalid or contains reserved metadata.');
        }
      }
      if (decision.action === 'approve') {
        if (
          !hhmm(decision.approvedStartTime) ||
          !hhmm(decision.approvedEndTime) ||
          decision.approvedStartTime >= decision.approvedEndTime ||
          !['teaching', 'misc', 'both'].includes(decision.approvedWorkType)
        ) {
          return fail(
            400,
            'INVALID_DECISION',
            'Approval requires HH:mm approvedStartTime < approvedEndTime and approvedWorkType (teaching, misc or both).',
          );
        }
      } else if (
        ['approvedStartTime', 'approvedEndTime', 'approvedWorkType'].some((k) => Object.hasOwn(decision, k))
      ) {
        return fail(400, 'INVALID_DECISION', 'A reject decision cannot include approved hours or work type.');
      }
      const reviewedAt = new Date().toISOString();
      // Encode reviewer note structure identically to Portal TutorShifts.tsx; SQL fills exact reviewer name.
      const encodedPreview = encodeAdminNoteWithWorkType(
        decision.adminNote === undefined ? '' : decision.adminNote.trim(),
        decision.action === 'approve' ? decision.approvedWorkType : undefined,
        { reviewedBy: '__REVIEWER__', reviewedAt },
      );
      return callWorkflowRpc(db, principal, 'review_branch_shift', {
        shiftId,
        action: decision.action,
        approvedStartTime: decision.action === 'approve' ? decision.approvedStartTime : null,
        approvedEndTime: decision.action === 'approve' ? decision.approvedEndTime : null,
        approvedWorkType: decision.action === 'approve' ? decision.approvedWorkType : null,
        rawAdminNote: decision.adminNote === undefined ? null : decision.adminNote.trim(),
        encodedNoteTemplate: encodedPreview,
        reviewedAt,
        idempotencyKey,
      });
    },

    async reviewHeadOfficeApplication(recordIdRaw: unknown, body: unknown, requestKeyRaw: unknown) {
      requireAgentScope(principal, 'requests:read');
      requireAgentScope(principal, 'hq-applications:write');
      requirePersonal();
      if (!['master', 'admin'].includes(principal.ownerRole ?? '')) {
        return fail(403, 'HQ_ADMIN_REQUIRED', 'Only a Master or Head-Office Administrator can review HQ requests.');
      }
      const scoped = agentScopePrincipal(principal, 'hq-applications:write');
      if (!agentAllows(scoped.branchIds, 'main')) {
        return fail(403, 'HQ_ADMIN_REQUIRED', 'Head-office main branch permission is required.');
      }
      const recordId = cleanId(recordIdRaw, 'id');
      const idempotencyKey = cleanKey(requestKeyRaw);
      const input = object(body, ['decision', 'confirm']);
      if (input.confirm !== true || !plain(input.decision)) {
        return fail(400, 'CONFIRMATION_REQUIRED', 'Provide confirm:true and a valid decision.');
      }
      const decision = input.decision;
      if (!['approve', 'confirm_payment'].includes(decision.action)) {
        return fail(400, 'INVALID_DECISION', 'Only approve and confirm_payment are supported for HQ self-requests.');
      }
      let referenceId: string | null = null;
      if (decision.action === 'approve') {
        if (Object.keys(decision).some((k) => !['action', 'referenceId'].includes(k))) {
          return fail(400, 'INVALID_DECISION', 'approve accepts only action and optional referenceId.');
        }
        if (decision.referenceId !== undefined) {
          if (
            typeof decision.referenceId !== 'string' ||
            !decision.referenceId.trim() ||
            decision.referenceId.trim().length > 200 ||
            /[\u0000-\u001f\u007f]/.test(decision.referenceId)
          ) {
            return fail(400, 'INVALID_REFERENCE', 'referenceId must be 1 to 200 printable characters.');
          }
          referenceId = decision.referenceId.trim();
        }
      } else if (Object.keys(decision).length !== 1) {
        return fail(400, 'INVALID_DECISION', 'confirm_payment accepts only action.');
      }
      return callWorkflowRpc(db, principal, 'review_hq_application', {
        recordId,
        action: decision.action,
        referenceId,
        idempotencyKey,
      });
    },
  };
}

const idSchema = { type: 'string', minLength: 1, maxLength: 100 };
const idempotencyParam = {
  name: 'Idempotency-Key',
  in: 'header',
  required: true,
  description: 'Generate once per confirmed action and reuse on retry.',
  schema: { type: 'string', minLength: 16, maxLength: 128, pattern: '^[A-Za-z0-9_-]+$' },
};
const stdResponses = {
  '200': { description: 'Confirmed transactional receipt.' },
  '400': { description: 'Invalid input or missing confirmation.' },
  '401': { description: 'Agent authentication required.' },
  '403': { description: 'Insufficient role, branch or scope.' },
  '404': { description: 'Target record not found.' },
  '409': { description: 'State conflict, protected lesson, shift overlap or idempotency mismatch.' },
  '422': { description: 'Operation rejected by business validation.' },
  '429': { description: 'Rate limit reached.' },
  '503': { description: 'Result unconfirmed; retry with the exact same Idempotency-Key and body.' },
};

export const staffWorkflowPaths = {
  '/me/course-sessions/{id}/leave': {
    post: {
      operationId: 'requestMyLessonLeave',
      'x-required-scope': 'my-course-leave:write',
      'x-personal-key-only': true,
      summary:
        'Submit a pending leave request (leave_requested) for my own currently assigned school lesson slot. Does not approve leave, remove assignment or cancel the class.',
      parameters: [{ name: 'id', in: 'path', required: true, schema: idSchema }, idempotencyParam],
      requestBody: {
        required: true,
        content: {
          'application/json': {
            schema: {
              type: 'object',
              additionalProperties: false,
              required: ['confirmLeave'],
              properties: {
                role: { type: 'string', enum: ['main', 'assistant'] },
                confirmLeave: { type: 'boolean', const: true },
              },
            },
          },
        },
      },
      responses: stdResponses,
    },
  },
  '/me/shifts/{id}/withdraw': {
    post: {
      operationId: 'withdrawMyPendingShift',
      'x-required-scope': 'shifts:write',
      'x-personal-key-only': true,
      summary:
        'Withdraw (delete) my own unreviewed pending shift submission in my home or shared-pool branch. Approved or declined shifts cannot be withdrawn.',
      parameters: [{ name: 'id', in: 'path', required: true, schema: idSchema }, idempotencyParam],
      requestBody: {
        required: true,
        content: {
          'application/json': {
            schema: {
              type: 'object',
              additionalProperties: false,
              required: ['confirmWithdraw'],
              properties: {
                confirmWithdraw: { type: 'boolean', const: true },
              },
            },
          },
        },
      },
      responses: stdResponses,
    },
  },
  '/shifts/{id}/review': {
    put: {
      operationId: 'reviewBranchShift',
      'x-required-scope': 'branch-shifts:write',
      'x-personal-key-only': true,
      summary:
        'Master or Branch Administrator approves or rejects a pending shift within their permitted branch (or main/fortress-hill shared pool) with overlap protection.',
      parameters: [{ name: 'id', in: 'path', required: true, schema: idSchema }, idempotencyParam],
      requestBody: {
        required: true,
        content: {
          'application/json': {
            schema: {
              type: 'object',
              additionalProperties: false,
              required: ['decision', 'confirm'],
              properties: {
                confirm: { type: 'boolean', const: true },
                decision: {
                  oneOf: [
                    {
                      type: 'object',
                      additionalProperties: false,
                      required: ['action', 'approvedStartTime', 'approvedEndTime', 'approvedWorkType'],
                      properties: {
                        action: { type: 'string', enum: ['approve'] },
                        approvedStartTime: { type: 'string', pattern: '^(?:[01]\\d|2[0-3]):[0-5]\\d$' },
                        approvedEndTime: { type: 'string', pattern: '^(?:[01]\\d|2[0-3]):[0-5]\\d$' },
                        approvedWorkType: { type: 'string', enum: ['teaching', 'misc', 'both'] },
                        adminNote: { type: 'string', maxLength: 5000 },
                      },
                    },
                    {
                      type: 'object',
                      additionalProperties: false,
                      required: ['action'],
                      properties: {
                        action: { type: 'string', enum: ['reject'] },
                        adminNote: { type: 'string', maxLength: 5000 },
                      },
                    },
                  ],
                },
              },
            },
          },
        },
      },
      responses: stdResponses,
    },
  },
  '/hq/applications/{id}/decision': {
    put: {
      operationId: 'reviewHeadOfficeApplication',
      'x-required-scope': 'hq-applications:write',
      'x-personal-key-only': true,
      summary:
        'Head-office (main) Administrator or Master approves or confirms payment on main-branch self-originated applications (fromBranchId=main and toBranchId=main).',
      parameters: [{ name: 'id', in: 'path', required: true, schema: idSchema }, idempotencyParam],
      requestBody: {
        required: true,
        content: {
          'application/json': {
            schema: {
              type: 'object',
              additionalProperties: false,
              required: ['decision', 'confirm'],
              properties: {
                confirm: { type: 'boolean', const: true },
                decision: {
                  oneOf: [
                    {
                      type: 'object',
                      additionalProperties: false,
                      required: ['action'],
                      properties: {
                        action: { type: 'string', enum: ['approve'] },
                        referenceId: { type: 'string', minLength: 1, maxLength: 200 },
                      },
                    },
                    {
                      type: 'object',
                      additionalProperties: false,
                      required: ['action'],
                      properties: {
                        action: { type: 'string', enum: ['confirm_payment'] },
                      },
                    },
                  ],
                },
              },
            },
          },
        },
      },
      responses: stdResponses,
    },
  },
};
