import {
  AgentApiError,
  agentAllows,
  agentScopePrincipal,
  requireAgentScope,
  type AgentDatabase,
  type AgentPrincipal,
} from './agentTypes';
import { choices, page, params, rows, text, type AgentPage } from './agentData';
import { assertMasterScope } from './agentMasterReview';
import { id as cleanId, key as cleanKey, object, readOne } from './agentWrites';

type Row = Record<string, any>;
const COMP_COLUMNS = 'id,title,deadline,fee,quota,custom_fields,created_at';
const REG_COLUMNS = 'id,competition_id,branch_id,student_name,field_data,status,reference_id,created_at';

const fail = (status: number, code: string, message: string): never => {
  throw new AgentApiError(status, code, message);
};
const plain = (value: unknown): value is Row =>
  Boolean(value) &&
  typeof value === 'object' &&
  !Array.isArray(value) &&
  [Object.prototype, null].includes(Object.getPrototypeOf(value));

const compErrors: Record<string, [number, string, string]> = {
  forbidden: [403, 'COMPETITION_FORBIDDEN', 'This key or role is not authorized for competition operations.'],
  missing: [404, 'COMPETITION_NOT_FOUND', 'The competition or registration could not be found.'],
  archived: [409, 'COMPETITION_ARCHIVED', 'This competition is archived and closed to new registrations.'],
  closed: [409, 'COMPETITION_CLOSED', 'This competition is outside its open registration dates or deadline.'],
  quota_full: [409, 'COMPETITION_QUOTA_FULL', 'This competition has reached its registration quota.'],
  missing_required_field: [
    400,
    'MISSING_CUSTOM_FIELD',
    'A required competition custom field is missing or invalid.',
  ],
  conflict: [
    409,
    'REVIEW_CONFLICT',
    'The registration version changed or conflicts with a previous decision. Read the latest record first.',
  ],
  state_conflict: [
    409,
    'REGISTRATION_STATE_CONFLICT',
    'The registration is not at the required Pending or Pending Payment stage.',
  ],
  idempotency_conflict: [
    409,
    'IDEMPOTENCY_CONFLICT',
    'This Idempotency-Key was already used for a different competition request.',
  ],
  invalid: [400, 'INVALID_COMPETITION_INPUT', 'The competition request fields are invalid.'],
};

async function callCompetitionRpc(db: AgentDatabase, principal: AgentPrincipal, mode: string, args: Row) {
  if (!db.rpc) {
    return fail(503, 'COMPETITION_UNCONFIRMED', 'The database action could not be confirmed.');
  }
  let response: any;
  try {
    response = await db
      .rpc('agent_competition_action', {
        p_key: principal.id,
        p_owner: principal.ownerId,
        p_mode: mode,
        p_args: args,
      })
      .abortSignal(AbortSignal.timeout(10_000));
  } catch {
    return fail(
      503,
      'COMPETITION_UNCONFIRMED',
      'The operation timed out. Retry with the exact same Idempotency-Key and body.',
    );
  }
  if (response?.error || !plain(response?.data)) {
    return fail(
      503,
      'COMPETITION_UNCONFIRMED',
      'The result could not be confirmed. Retry with the exact same Idempotency-Key and body.',
    );
  }
  const data = response.data;
  if (typeof data.error === 'string') {
    if (Object.hasOwn(compErrors, data.error)) {
      return fail(...compErrors[data.error]);
    }
    return fail(422, 'COMPETITION_REJECTED', 'The database rejected this competition operation.');
  }
  return data;
}

function projectCompetition(row: Row) {
  const custom = row.custom_fields;
  const isLegacyArray = Array.isArray(custom);
  const envelope = !isLegacyArray && plain(custom) ? custom : {};
  const rawFields = isLegacyArray ? custom : Array.isArray(envelope.fields) ? envelope.fields : [];
  const customFields = rawFields
    .filter((f: unknown) => plain(f) && typeof f.id === 'string' && typeof f.label === 'string')
    .map((f: Row) => ({
      id: f.id,
      label: f.label,
      type: typeof f.type === 'string' ? f.type : 'text',
      required: Boolean(f.required),
      options: Array.isArray(f.options) ? f.options.filter((o: unknown) => typeof o === 'string') : [],
      extraFee: typeof f.extraFee === 'number' && Number.isFinite(f.extraFee) ? f.extraFee : 0,
    }));
  return {
    id: row.id,
    title: row.title,
    openDate: typeof envelope.open_date === 'string' && envelope.open_date ? envelope.open_date : row.deadline,
    deadline: row.deadline,
    fee: Number(row.fee ?? 0),
    quota: Number(row.quota ?? 0),
    prefix: typeof envelope.prefix === 'string' && envelope.prefix ? envelope.prefix : 'COMP',
    numberingType: envelope.numbering_type === 'random' ? 'random' : 'sequential',
    isShared: Boolean(envelope.is_shared),
    sharedCompetitionIds: Array.isArray(envelope.shared_competition_ids)
      ? envelope.shared_competition_ids.filter((v: unknown) => typeof v === 'string')
      : [],
    isArchived: Boolean(envelope.is_archived),
    customFields,
    createdAt: row.created_at ?? null,
  };
}

function projectRegistration(row: Row) {
  const fd = plain(row.field_data) ? row.field_data : {};
  const rawValues = plain(fd.values) ? fd.values : fd;
  const fieldValues: Record<string, string> = {};
  for (const [k, v] of Object.entries(rawValues)) {
    if (k === 'competition_number') continue;
    if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') {
      fieldValues[k] = String(v);
    }
  }
  return {
    id: row.id,
    competitionId: row.competition_id ?? null,
    branchId: row.branch_id ?? null,
    studentName: row.student_name,
    competitionNumber: typeof fd.competition_number === 'string' ? fd.competition_number : null,
    fieldValues,
    status: row.status ?? 'Pending',
    referenceId: row.reference_id ?? null,
    createdAt: row.created_at ?? null,
  };
}

async function resolveCompActor(
  db: AgentDatabase,
  principal: AgentPrincipal,
  scope: 'competitions:read' | 'competitions:write',
  requestedBranchRaw?: unknown,
): Promise<{ userId: string; role: string; branchId: string | null }> {
  requireAgentScope(principal, scope);
  if (!principal.ownerId) {
    return fail(403, 'PERSONAL_AGENT_REQUIRED', 'A personal agent key is required.');
  }
  const scoped = agentScopePrincipal(principal, scope);
  if (!agentAllows(scoped.userIds, principal.ownerId)) {
    return fail(403, 'SELF_SCOPE_REQUIRED', 'This key does not permit the current owner.');
  }
  const owner = await readOne(db, 'users', 'id,role,branchId', principal.ownerId);
  if (!owner || !['master', 'admin'].includes(owner.role) || typeof owner.branchId !== 'string' || !owner.branchId) {
    return fail(403, 'COMPETITION_FORBIDDEN', 'Only a Master or non-warehouse Branch Administrator is allowed.');
  }
  if (owner.role === 'master' && requestedBranchRaw === undefined) {
    if (!scoped.branchIds.includes('*')) {
      return fail(403, 'COMPETITION_FORBIDDEN', 'Branch scope is restricted on this key.');
    }
    return { userId: owner.id, role: owner.role, branchId: null };
  }
  const targetBranch = cleanId(requestedBranchRaw === undefined ? owner.branchId : requestedBranchRaw, 'branchId');
  if ((owner.role !== 'master' && targetBranch !== owner.branchId) || !agentAllows(scoped.branchIds, targetBranch)) {
    return fail(403, 'COMPETITION_FORBIDDEN', 'You can access only your permitted home branch.');
  }
  const branch = await readOne(db, 'branches', 'id,type', targetBranch);
  if (!branch || branch.type === 'warehouse') {
    return fail(403, 'COMPETITION_FORBIDDEN', 'Warehouse branches do not participate in competitions.');
  }
  return { userId: owner.id, role: owner.role, branchId: targetBranch };
}

export function createAgentCompetitions(db: AgentDatabase, principal: AgentPrincipal) {
  return {
    async listCompetitions(input: Record<string, unknown> = {}): Promise<AgentPage> {
      const { limit, offset } = params(input, ['competitionId', 'includeArchived']);
      const competitionId = text(input, 'competitionId');
      const includeArchived = choices(input, 'includeArchived', ['true', 'false']) === 'true';
      const actor = await resolveCompActor(db, principal, 'competitions:read');
      if (includeArchived && actor.role !== 'master') {
        return fail(403, 'COMPETITION_FORBIDDEN', 'Only Master can list archived competitions.');
      }
      const asOf = new Date().toISOString();
      let query = db.from('competitions').select(COMP_COLUMNS);
      if (competitionId !== undefined) query = query.eq('id', competitionId);
      const data = await rows(
        query
          .order('created_at', { ascending: false })
          .order('id', { ascending: true })
          .range(offset, offset + limit - 1),
      );
      if (data.some((r) => !r || typeof r.id !== 'string')) {
        return fail(503, 'DATA_UNAVAILABLE', 'Competition records could not be confirmed.');
      }
      const mapped = data.map(projectCompetition).filter((c) => includeArchived || !c.isArchived);
      return page(mapped, offset, asOf);
    },

    async listRegistrations(input: Record<string, unknown> = {}): Promise<AgentPage> {
      const { limit, offset } = params(input, ['branchId', 'competitionId', 'registrationId', 'status']);
      const competitionId = text(input, 'competitionId');
      const registrationId = text(input, 'registrationId');
      const status = choices(input, 'status', ['Pending', 'Pending Payment', 'Registered']);
      const actor = await resolveCompActor(db, principal, 'competitions:read', input.branchId);
      const asOf = new Date().toISOString();
      let query = db.from('competition_registrations').select(REG_COLUMNS);
      if (actor.branchId !== null) query = query.eq('branch_id', actor.branchId);
      if (competitionId !== undefined) query = query.eq('competition_id', competitionId);
      if (registrationId !== undefined) query = query.eq('id', registrationId);
      if (status !== undefined) query = query.eq('status', status);
      const data = await rows(
        query
          .order('created_at', { ascending: false })
          .order('id', { ascending: true })
          .range(offset, offset + limit - 1),
      );
      if (
        data.length > limit ||
        data.some(
          (r) =>
            !r ||
            typeof r.id !== 'string' ||
            (actor.branchId !== null && r.branch_id !== actor.branchId) ||
            (competitionId !== undefined && r.competition_id !== competitionId) ||
            (registrationId !== undefined && r.id !== registrationId) ||
            (status !== undefined && r.status !== status),
        )
      ) {
        return fail(503, 'DATA_UNAVAILABLE', 'Competition registrations could not be confirmed.');
      }
      return page(data.map(projectRegistration), offset, asOf);
    },

    async submitRegistration(body: unknown, requestKeyRaw: unknown) {
      requireAgentScope(principal, 'competitions:read');
      requireAgentScope(principal, 'competitions:write');
      const idempotencyKey = cleanKey(requestKeyRaw);
      const input = object(body, ['competitionId', 'branchId', 'studentName', 'fieldValues', 'confirmRegistration']);
      if (input.confirmRegistration !== true) {
        return fail(400, 'CONFIRMATION_REQUIRED', 'Set confirmRegistration:true after user confirmation.');
      }
      const competitionId = cleanId(input.competitionId, 'competitionId');
      if (
        typeof input.studentName !== 'string' ||
        !input.studentName.trim() ||
        input.studentName.trim().length > 200 ||
        /[\u0000-\u001f\u007f]/.test(input.studentName)
      ) {
        return fail(400, 'INVALID_STUDENT_NAME', 'studentName must be 1 to 200 printable characters.');
      }
      const fieldValues: Record<string, string> = {};
      if (input.fieldValues !== undefined) {
        if (!plain(input.fieldValues) || Object.keys(input.fieldValues).length > 50) {
          return fail(400, 'INVALID_FIELD_VALUES', 'fieldValues must be an object of at most 50 scalar entries.');
        }
        for (const [k, v] of Object.entries(input.fieldValues)) {
          if (
            !k ||
            k.length > 100 ||
            /[\u0000-\u001f\u007f]/.test(k) ||
            !['string', 'boolean', 'number'].includes(typeof v)
          ) {
            return fail(400, 'INVALID_FIELD_VALUES', 'Each fieldValues entry must be a scalar string, boolean or number.');
          }
          const textValue = String(v).trim();
          if (textValue.length > 500 || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(textValue)) {
            return fail(400, 'INVALID_FIELD_VALUES', 'Field value exceeds 500 characters or contains control characters.');
          }
          fieldValues[k] = textValue;
        }
      }
      const actor = await resolveCompActor(db, principal, 'competitions:write', input.branchId);
      if (!actor.branchId) {
        return fail(400, 'BRANCH_REQUIRED', 'Specify branchId when registering as Master.');
      }
      return callCompetitionRpc(db, principal, 'submit', {
        competitionId,
        branchId: actor.branchId,
        studentName: input.studentName.trim(),
        fieldValues,
        idempotencyKey,
      });
    },

    async masterListRegistrations(input: Record<string, unknown> = {}) {
      assertMasterScope(principal, 'competitions-review:read');
      const { limit, offset } = params(input, ['recordId', 'competitionId', 'branchId', 'status']);
      const recordId = text(input, 'recordId');
      const competitionId = text(input, 'competitionId');
      const branchId = text(input, 'branchId');
      const status = choices(input, 'status', ['all', 'Pending', 'Pending Payment', 'Registered']);
      const data = await callCompetitionRpc(db, principal, 'list_review', {
        recordId,
        competitionId,
        branchId,
        status,
        limit,
        offset,
      });
      if (!Array.isArray(data.rows) || typeof data.asOf !== 'string') {
        return fail(503, 'COMPETITION_UNCONFIRMED', 'Competition review queue could not be confirmed.');
      }
      const canDecide = principal.scopes.includes('competitions-review:write');
      return {
        data: data.rows.map((entry: Row) => ({
          ...projectRegistration(entry.record),
          recordId: entry.record.id,
          competitionTitle: entry.competitionTitle ?? null,
          branchName: entry.branchName ?? null,
          version: entry.version,
          allowedActions: !canDecide
            ? []
            : entry.record.status === 'Pending'
              ? ['approve']
              : entry.record.status === 'Pending Payment'
                ? ['confirm_payment']
                : [],
        })),
        nextOffset: data.nextOffset ?? null,
        asOf: data.asOf,
      };
    },

    async masterDecideRegistration(body: unknown, requestKeyRaw: unknown) {
      assertMasterScope(principal, 'competitions-review:read');
      assertMasterScope(principal, 'competitions-review:write');
      const idempotencyKey = cleanKey(requestKeyRaw);
      const input = object(body, ['recordId', 'branchId', 'version', 'decision', 'confirm']);
      const recordId = cleanId(input.recordId, 'recordId');
      const branchId = cleanId(input.branchId, 'branchId');
      if (
        input.confirm !== true ||
        typeof input.version !== 'string' ||
        !/^[a-f0-9]{64}$/.test(input.version) ||
        !plain(input.decision)
      ) {
        return fail(400, 'REVIEW_CONFIRMATION_REQUIRED', 'Confirm the exact recordId, branchId, version and decision.');
      }
      const decision = input.decision;
      if (!['approve', 'confirm_payment'].includes(decision.action)) {
        return fail(400, 'INVALID_DECISION', 'decision.action must be approve or confirm_payment.');
      }
      let referenceId: string | null = null;
      if (decision.action === 'approve') {
        if (
          Object.keys(decision).some((k) => !['action', 'referenceId'].includes(k)) ||
          typeof decision.referenceId !== 'string' ||
          !decision.referenceId.trim() ||
          decision.referenceId.trim().length > 200 ||
          /[\u0000-\u001f\u007f]/.test(decision.referenceId)
        ) {
          return fail(400, 'REFERENCE_REQUIRED', 'approve requires a printable referenceId of 1 to 200 characters.');
        }
        referenceId = decision.referenceId.trim();
      } else if (Object.keys(decision).length !== 1) {
        return fail(400, 'INVALID_DECISION', 'confirm_payment accepts only action.');
      }
      return callCompetitionRpc(db, principal, 'decide', {
        recordId,
        branchId,
        version: input.version,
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
const qParam = (name: string) => ({
  name,
  in: 'query',
  required: false,
  schema:
    name === 'limit'
      ? { type: 'integer', minimum: 1, maximum: 100, default: 25 }
      : name === 'offset'
        ? { type: 'integer', minimum: 0, maximum: 10000, default: 0 }
        : name === 'includeArchived'
          ? { type: 'string', enum: ['true', 'false'] }
          : name === 'status'
            ? { type: 'string', enum: ['Pending', 'Pending Payment', 'Registered'] }
            : idSchema,
});
const stdResponses = {
  '200': { description: 'Confirmed result or transactional receipt.' },
  '400': { description: 'Invalid input or missing required field/confirmation.' },
  '401': { description: 'Agent authentication required.' },
  '403': { description: 'Insufficient role, branch or scope.' },
  '404': { description: 'Competition or registration not found.' },
  '409': { description: 'Competition closed, quota full, version conflict or idempotency mismatch.' },
  '422': { description: 'Operation rejected by business validation.' },
  '429': { description: 'Rate limit reached.' },
  '503': { description: 'Result unconfirmed; retry with the exact same Idempotency-Key and body.' },
};

export const competitionPaths = {
  '/competitions': {
    get: {
      operationId: 'listCompetitions',
      'x-required-scope': 'competitions:read',
      'x-personal-key-only': true,
      summary:
        'List active competitions with open/deadline dates, fee, quota and custom registration field definitions.',
      parameters: ['competitionId', 'includeArchived', 'limit', 'offset'].map(qParam),
      responses: stdResponses,
    },
  },
  '/competition-registrations': {
    get: {
      operationId: 'listCompetitionRegistrations',
      'x-required-scope': 'competitions:read',
      'x-personal-key-only': true,
      summary:
        'List competition registrations for the permitted branch (or across branches for Master), including assigned competitionNumber and status.',
      parameters: ['branchId', 'competitionId', 'registrationId', 'status', 'limit', 'offset'].map(qParam),
      responses: stdResponses,
    },
    post: {
      operationId: 'submitCompetitionRegistration',
      'x-required-scope': 'competitions:write',
      'x-personal-key-only': true,
      summary:
        'Submit a Pending competition registration for a student in the permitted non-warehouse branch, atomically checking quota and assigning a race-free competitionNumber.',
      parameters: [idempotencyParam],
      requestBody: {
        required: true,
        content: {
          'application/json': {
            schema: {
              type: 'object',
              additionalProperties: false,
              required: ['competitionId', 'studentName', 'confirmRegistration'],
              properties: {
                competitionId: idSchema,
                branchId: idSchema,
                studentName: { type: 'string', minLength: 1, maxLength: 200 },
                fieldValues: {
                  type: 'object',
                  additionalProperties: { type: ['string', 'boolean', 'number'] },
                },
                confirmRegistration: { type: 'boolean', const: true },
              },
            },
          },
        },
      },
      responses: { ...stdResponses, '201': { description: 'Confirmed pending competition registration.' } },
    },
  },
  '/master/competitions': {
    get: {
      operationId: 'masterList_competitions',
      'x-required-scope': 'competitions-review:read',
      'x-personal-key-only': true,
      summary:
        'Master-only cross-branch competition registration review queue with version hashes and allowedActions.',
      parameters: [
        qParam('recordId'),
        qParam('competitionId'),
        qParam('branchId'),
        {
          name: 'status',
          in: 'query',
          required: false,
          schema: { type: 'string', enum: ['all', 'Pending', 'Pending Payment', 'Registered'] },
        },
        qParam('limit'),
        qParam('offset'),
      ],
      responses: stdResponses,
    },
  },
  '/master/competitions/decision': {
    put: {
      operationId: 'masterDecide_competitions',
      'x-required-scope': 'competitions-review:write',
      'x-personal-key-only': true,
      summary:
        'Master-only decision to approve a Pending competition registration (with referenceId -> Pending Payment) or confirm payment (Pending Payment -> Registered).',
      parameters: [idempotencyParam],
      requestBody: {
        required: true,
        content: {
          'application/json': {
            schema: {
              type: 'object',
              additionalProperties: false,
              required: ['recordId', 'branchId', 'version', 'confirm', 'decision'],
              properties: {
                recordId: idSchema,
                branchId: idSchema,
                version: { type: 'string', pattern: '^[a-f0-9]{64}$' },
                confirm: { type: 'boolean', const: true },
                decision: {
                  oneOf: [
                    {
                      type: 'object',
                      additionalProperties: false,
                      required: ['action', 'referenceId'],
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
