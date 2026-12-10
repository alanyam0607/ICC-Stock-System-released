import { createHash } from 'node:crypto';
import {
  AgentApiError,
  requireAgentScope,
  type AgentDatabase,
  type AgentPrincipal,
  type AgentScope,
} from './agentTypes';
import { params, choices, text } from './agentData';
import { object } from './agentWrites';
import {
  branchActions,
  branchPatch,
  projectBranchItems,
  branchDecisions,
  isApplicationCompletionAction,
} from './agentBranchApproval';
import { tqukActions, tqukPatch, projectTqukItems, tqukDecisions } from './agentTqukApproval';
import {
  expenseActions,
  expensePatch,
  projectExpense,
  expenseDecisions,
  shiftActions,
  shiftPatch,
  projectShift,
  shiftDecisions,
} from './agentStaffApproval';

type Row = Record<string, any>;
const applicationTypes = ['Material', 'Part', 'Certificate', 'Account', 'Exam', 'TQUK'];
export const reviewKinds = ['applications', 'expenses', 'shifts'] as const;
type ReviewKind = (typeof reviewKinds)[number];
const domains = {
  applications: {
    statuses: ['Pending', 'Pending Payment', 'Partially Confirmed', 'Confirmed', 'Shipped', 'Completed'],
    actions: (row: Row) => (row.type === 'TQUK' ? tqukActions(row) : branchActions(row)),
    project: (row: Row, names?: Row) => ({
      type: row.type,
      toBranchId: row.toBranchId,
      referenceId: row.referenceId ?? row.reference_id,
      createdAt: row.createdAt,
      items:
        row.type === 'TQUK'
          ? projectTqukItems(row)
          : projectBranchItems(row).map((item) => ({
              ...item,
              catalogName:
                names && Object.hasOwn(names, item.itemId) && typeof names[item.itemId] === 'string'
                  ? names[item.itemId]
                  : null,
            })),
    }),
    patch: (row: Row, decision: Row) => {
      const changes =
        row.type === 'TQUK' && !['distribute', 'ship'].includes(decision.action)
          ? tqukPatch(row, decision)
          : branchPatch(row, decision);
      // PostgreSQL preserves the original items. Only explicitly supplied NEW credentials may cross this boundary.
      return {
        status: changes.status,
        ...(changes.referenceId === undefined ? {} : { referenceId: changes.referenceId }),
        ...(changes.trackingNumber === undefined ? {} : { trackingNumber: changes.trackingNumber }),
        ...(decision.action === 'fill_credentials' ? { items: changes.items } : {}),
        ...(decision.action === 'complete_registration'
          ? {
              items: changes.items.map((item: Row) => ({
                courseNumber: item.courseNumber,
                expectedCompletionDate: item.expectedCompletionDate,
              })),
            }
          : {}),
      };
    },
    decisions: [...branchDecisions, ...tqukDecisions],
    effect:
      'Initial approval covers the full batch and moves to Pending Payment. Head-office Master may confirm payment only for requests addressed to their head office. This moves TQUK to Confirmed and other types to Partially Confirmed. Account credentials may then fill selected missing fields without overwriting existing values or changing status. Complete Account, Certificate and Exam applications at Partially Confirmed can be dispatched (distribute) to the requesting branch distribution queue (status Shipped); Material and Part applications at Partially Confirmed can be shipped (ship, moving physical stock for Material). TQUK registration completion and exam order confirmation remain separate actions.',
  },
  expenses: {
    statuses: ['pending', 'approved', 'rejected', 'claimed'],
    actions: expenseActions,
    project: projectExpense,
    patch: expensePatch,
    decisions: expenseDecisions,
    effect:
      'Approval includes the claim in the payroll report for its application month. Receipt handover and payment are separate.',
  },
  shifts: {
    statuses: ['pending', 'approved', 'declined', 'cancelled'],
    actions: shiftActions,
    project: projectShift,
    patch: shiftPatch,
    decisions: shiftDecisions,
    effect:
      'Approval schedules work. Check availability, date and existing roster with the Master before approving.',
  },
};
export const digest = (value: unknown) =>
  createHash('sha256')
    .update(
      JSON.stringify(value, (_key, entry) => {
        if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return entry;
        return Object.fromEntries(
          Object.keys(entry)
            .sort()
            .map((key) => [key, entry[key]]),
        );
      }),
    )
    .digest('hex');
const conflict = (): never => {
  throw new AgentApiError(409, 'REVIEW_CONFLICT', 'Read the latest record and obtain a fresh confirmation.');
};
const forbidden = (): never => {
  throw new AgentApiError(
    403,
    'MASTER_REQUIRED',
    'A current personal Master key with the appropriate review grants is required.',
  );
};
const unavailable = (): never => {
  throw new AgentApiError(
    503,
    'REVIEW_UNCONFIRMED',
    'No result confirmed. Reconcile with exactly the same version and decision.',
  );
};
const validVersion = (value: unknown) => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);

export function assertMasterScope(principal: AgentPrincipal, scope: AgentScope) {
  requireAgentScope(principal, scope);
  if (!hasMasterScope(principal, scope)) forbidden();
}
function hasMasterScope(principal: AgentPrincipal, scope: AgentScope): boolean {
  const grant = principal.scopeGrants?.[scope];
  return Boolean(
    principal.scopes.includes(scope) &&
      principal.ownerId &&
      principal.ownerRole === 'master' &&
      grant?.branchIds.includes('*') &&
      grant.userIds.includes('*'),
  );
}

export function createMasterReview(db: AgentDatabase, principal: AgentPrincipal, kind: ReviewKind) {
  const domain = domains[kind];
  const read = `${kind}-review:read` as const;
  const write = `${kind}-review:write` as const;
  const branchOf = (row: Row) => (kind === 'applications' ? row.fromBranchId : row.branch_id);
  const isCompletion = (action: unknown) => kind === 'applications' && isApplicationCompletionAction(action);
  const completionAllowed = (result: Row, record: Row) =>
    result.isHeadOfficeMaster === true &&
    typeof result.reviewerBranchId === 'string' &&
    Boolean(result.reviewerBranchId) &&
    (record.toBranchId === result.reviewerBranchId ||
      (record.type === 'Material' &&
        Array.isArray(result.warehouseBranchIds) &&
        result.warehouseBranchIds.includes(record.toBranchId)));
  async function call(query: Row, args: Row = {}) {
    if (!db.rpc) return unavailable();
    const completionRpc = kind === 'applications' && (!args.p_version || isCompletion(args.p_action));
    const { data, error } = await db
      .rpc(completionRpc ? 'agent_master_application_action' : 'agent_master_review', {
        ...(completionRpc ? {} : { p_kind: kind }),
        p_key: principal.id,
        p_owner: principal.ownerId,
        p_query: query,
        ...args,
      })
      .abortSignal(AbortSignal.timeout(8000));
    if (error || !data) return unavailable();
    if (data.error === 'forbidden') return forbidden();
    if (data.error === 'shift_overlap')
      throw new AgentApiError(409, 'SHIFT_OVERLAP', 'An approved shift overlaps these hours. Review the roster.');
    if (data.error === 'conflict' || (completionRpc && data.error === 'missing')) return conflict();
    if (completionRpc && data.error === 'busy') return unavailable();
    if (completionRpc && data.error === 'already_distributed')
      throw new AgentApiError(
        409,
        'ACCOUNT_ALREADY_DISTRIBUTED',
        'This application has already been dispatched to the branch distribution queue.',
      );
    if (completionRpc && data.error === 'distribution_unavailable')
      throw new AgentApiError(
        409,
        'ACCOUNT_DISTRIBUTION_UNAVAILABLE',
        'Distribution is not available for this application or linked catalogue item.',
      );
    if (completionRpc && data.error === 'credentials_incomplete')
      throw new AgentApiError(
        422,
        'ACCOUNT_CREDENTIALS_INCOMPLETE',
        'Every account item must have a stored username and password before distribution.',
      );
    if (completionRpc && data.error === 'ship_unavailable')
      throw new AgentApiError(
        409,
        'SHIP_UNAVAILABLE',
        'Shipment is not available for this application or physical stock item.',
      );
    if (completionRpc && data.error === 'invalid')
      throw new AgentApiError(400, 'INVALID_REVIEW', 'The application decision contains invalid fields.');
    if (data.error) throw new AgentApiError(422, 'INVALID_REVIEW', 'The review is not available for this record.');
    return data;
  }
  async function load(query: Row) {
    const result = await call(query);
    if (!result.asOf || !result.reviewer || !Array.isArray(result.rows) || result.rows.length > query.limit)
      return unavailable();
    for (const { record, version } of result.rows) {
      if (
        !record?.id ||
        !validVersion(version) ||
        (query.recordId && record.id !== query.recordId) ||
        (query.branchId && branchOf(record) !== query.branchId) ||
        (query.type && record.type !== query.type) ||
        (query.status && query.status !== 'all' && record.status !== query.status)
      )
        return unavailable();
    }
    return result;
  }
  return {
    async list(input: Row) {
      assertMasterScope(principal, read);
      const { limit, offset } = params(input, [
        'branchId',
        'recordId',
        'status',
        ...(kind === 'applications' ? ['type'] : []),
      ]);
      const result = await load({
        branchId: text(input, 'branchId'),
        recordId: text(input, 'recordId'),
        status: choices(input, 'status', ['all', ...domain.statuses]),
        type: choices(input, 'type', applicationTypes),
        limit: limit + 1,
        offset,
      });
      const data = result.rows
        .slice(0, limit)
        .map(({ record, version, branchName, itemNames, distributionBlocked }: Row) => ({
          ...domain.project(record, itemNames),
          recordId: record.id,
          status: record.status,
          branchId: branchOf(record),
          branchName,
          version,
          allowedActions:
            branchName && hasMasterScope(principal, write)
              ? domain
                  .actions(record)
                  .filter(
                    (action) =>
                      (!isCompletion(action) || completionAllowed(result, record)) &&
                      !(action === 'distribute' && distributionBlocked === true),
                  )
              : [],
        }));
      const nextOffset = result.rows.length > limit ? offset + limit : null;
      if (nextOffset && nextOffset > 10000)
        throw new AgentApiError(400, 'INVALID_QUERY', 'Narrow by branch or status.');
      return { data, nextOffset, asOf: result.asOf };
    },
    async decide(body: unknown, idempotencyKey?: string) {
      assertMasterScope(principal, read);
      assertMasterScope(principal, write);
      const input = object(body, ['recordId', 'branchId', 'version', 'decision', 'confirm']);
      const recordId = text(input, 'recordId'),
        branchId = text(input, 'branchId');
      const { decision, version } = input;
      if (
        input.confirm !== true ||
        !recordId ||
        !branchId ||
        !validVersion(version) ||
        !decision ||
        typeof decision.action !== 'string' ||
        Array.isArray(decision)
      ) {
        throw new AgentApiError(
          400,
          'REVIEW_CONFIRMATION_REQUIRED',
          'Confirm the exact record, branch, version and decision with the Master.',
        );
      }
      const completion = isCompletion(decision.action);
      if (completion && (typeof idempotencyKey !== 'string' || !/^[A-Za-z0-9_-]{16,128}$/.test(idempotencyKey)))
        throw new AgentApiError(
          400,
          'IDEMPOTENCY_KEY_REQUIRED',
          'Use one Idempotency-Key with 16 to 128 letters, digits, underscores or hyphens.',
        );
      const query = { recordId, branchId, limit: 2 };
      const result = await load(query);
      if (result.rows.length !== 1) return conflict();
      const current = result.rows[0];
      if (completion && !completionAllowed(result, current.record)) return forbidden();
      const args = {
        p_version: version,
        p_hash: digest(completion ? { idempotencyKey, decision } : decision),
        p_action: decision.action,
        ...(completion ? { p_idempotency_key: idempotencyKey } : {}),
      };
      const writeQuery = completion ? { recordId, branchId } : query;
      // A stale version may be a lost reply. With no patch SQL can only return a previous receipt.
      let patch: Row | null = null;
      if (current.version === version) {
        if (decision.action === 'distribute' && current.distributionBlocked === true) {
          throw new AgentApiError(
            409,
            'ACCOUNT_ALREADY_DISTRIBUTED',
            'This application has already been dispatched to the branch distribution queue.',
          );
        }
        if (!current.branchName || !domain.actions(current.record).includes(decision.action)) return conflict();
        patch = domain.patch(current.record, decision, { name: result.reviewer, at: result.asOf });
      }
      const receipt = (value: Row) => {
        if (
          value.confirmed !== true ||
          typeof value.replayed !== 'boolean' ||
          value.recordId !== recordId ||
          value.branchId !== branchId ||
          value.version !== version ||
          value.action !== decision.action ||
          (completion && (value.idempotencyKey !== idempotencyKey || value.hash !== args.p_hash)) ||
          typeof value.decidedAt !== 'string' ||
          !domain.statuses.includes(value.status) ||
          (patch && value.status !== patch.status) ||
          (!patch && !value.replayed)
        )
          return unavailable();
        return {
          confirmed: true,
          replayed: value.replayed,
          recordId,
          branchId,
          action: decision.action,
          status: value.status,
          decidedAt: value.decidedAt,
          version,
          ...(completion ? { idempotencyKey } : {}),
          ...(decision.action === 'distribute' && Array.isArray(value.distributionIds)
            ? { distributionCount: value.distributionIds.length, distributionIds: value.distributionIds }
            : {}),
          ...(decision.action === 'ship'
            ? {
                ...(Array.isArray(value.movementIds) ? { movementIds: value.movementIds } : {}),
                ...(typeof value.trackingNumber === 'string' && value.trackingNumber
                  ? { trackingNumber: value.trackingNumber }
                  : {}),
              }
            : {}),
        };
      };
      try {
        return receipt(await call(writeQuery, { ...args, p_patch: patch }));
      } catch (error) {
        if (!patch || (error instanceof AgentApiError && error.status < 500)) throw error;
        try {
          const prior = await call(writeQuery, args);
          if (prior.replayed === true) return receipt(prior);
        } catch {
          /* No second write. Never infer success from status alone. */
        }
        return unavailable();
      }
    },
  };
}

export const reviewPaths = Object.fromEntries(
  reviewKinds.flatMap((kind) => {
    const domain = domains[kind];
    const responses = {
      '200': {
        description:
          'Bounded page or confirmed decision receipt. A replay describes the original decision at decidedAt.',
      },
      '403': { description: 'Master permission required.' },
      '409': { description: 'Conflict. Read the latest state and confirm again.' },
      '503': { description: 'Unconfirmed. Repeat only the identical confirmed intent.' },
      ...(kind === 'applications'
        ? {
            '200': {
              description:
                'Confirmed receipt with requestId, confirmed=true, replayed, branchId, recordId, action, status, decidedAt and the submitted version. Payment and credential receipts also include idempotencyKey. Replays refer to the original decision. GET the record again for its current version and allowedActions before a new decision.',
            },
            '401': { description: 'AGENT_UNAUTHORIZED. A valid personal Bearer key is required.' },
            '413': { description: 'The JSON request exceeds 64 KiB.' },
            '429': { description: 'Request limit reached. Respect Retry-After and retain the original intent.' },
            '400': {
              description:
                'IDEMPOTENCY_KEY_REQUIRED for missing/duplicate/invalid key. REVIEW_CONFIRMATION_REQUIRED, INVALID_DECISION, INVALID_CREDENTIALS, INCOMPLETE_CREDENTIALS or INVALID_REVIEW for unsupported or incomplete input.',
            },
            '403': {
              description:
                'MASTER_REQUIRED or INSUFFICIENT_SCOPE. New actions additionally require the current head-office Master and a request addressed to that head office.',
            },
            '409': {
              description:
                'REVIEW_CONFLICT for stale version or a reused key with different intent. CREDENTIALS_ALREADY_SET rejects supplied existing fields without comparison. APPROVAL_NOT_AVAILABLE or TQUK_STATE_CONFLICT for an unavailable stage. Read the latest state and obtain fresh confirmation.',
            },
            '422': {
              description: 'INVALID_REVIEW. The selected action cannot be applied to the confirmed record.',
            },
            '503': {
              description:
                'REVIEW_UNCONFIRMED. Reconcile only the identical record, branch, version, decision and original Idempotency-Key. Never assume payment or account delivery from this response.',
            },
          }
        : {}),
    };
    const id = { type: 'string', minLength: 1, maxLength: 200 };
    const versionSchema = { type: 'string', pattern: '^[a-f0-9]{64}$' };
    const applicationActions = [
      'approve',
      'complete_registration',
      'confirm_exam_order',
      'confirm_payment',
      'fill_credentials',
      'distribute',
      'ship',
    ];
    const listResponses =
      kind !== 'applications'
        ? responses
        : {
            ...responses,
            '200': {
              description:
                'Server-confirmed page. Passwords are never returned. Student accountLoginId is included directly from the application form when filled (never inferred). New actions appear only for the currently verified head-office Master and requests addressed to that head office.',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    required: ['requestId', 'data', 'nextOffset', 'asOf'],
                    properties: {
                      requestId: { type: 'string' },
                      asOf: { type: 'string', format: 'date-time' },
                      nextOffset: { type: ['integer', 'null'], minimum: 0 },
                      data: {
                        type: 'array',
                        maxItems: 100,
                        items: {
                          type: 'object',
                          required: [
                            'recordId',
                            'branchId',
                            'version',
                            'status',
                            'type',
                            'items',
                            'allowedActions',
                          ],
                          properties: {
                            recordId: id,
                            branchId: id,
                            toBranchId: id,
                            branchName: { type: ['string', 'null'] },
                            version: versionSchema,
                            type: { type: 'string', enum: applicationTypes },
                            status: { type: 'string', enum: domain.statuses },
                            referenceId: { type: ['string', 'null'] },
                            createdAt: { type: ['string', 'null'] },
                            allowedActions: {
                              type: 'array',
                              uniqueItems: true,
                              items: { type: 'string', enum: applicationActions },
                            },
                            items: {
                              type: 'array',
                              items: {
                                type: 'object',
                                description:
                                  'Type-specific safe item fields. Student applications (Exam, Account, Certificate, TQUK) include accountLoginId sourced directly from the application form when filled (never inferred). Account rows also include index and credential-presence booleans. Passwords are never returned.',
                                properties: {
                                  index: { type: 'integer', minimum: 0 },
                                  itemId: id,
                                  studentName: { type: ['string', 'null'] },
                                  accountLoginId: {
                                    type: ['string', 'null'],
                                    description:
                                      'Student account login ID exactly as entered on the application form (e.g. CA-xxxx-tko); never inferred and never includes passwords.',
                                  },
                                  catalogName: { type: ['string', 'null'] },
                                  requestedQty: { type: 'number' },
                                  confirmedQty: { type: 'number' },
                                  hasAccountUser: { type: 'boolean' },
                                  hasAccountPass: { type: 'boolean' },
                                  credentialsComplete: { type: 'boolean' },
                                },
                              },
                            },
                          },
                        },
                      },
                    },
                  },
                },
              },
            },
          };
    const fields = {
      recordId: id,
      branchId: id,
      status: { type: 'string', enum: ['all', ...domain.statuses] },
      ...(kind === 'applications' ? { type: { type: 'string', enum: applicationTypes } } : {}),
      limit: { type: 'integer', minimum: 1, maximum: 100 },
      offset: { type: 'integer', minimum: 0, maximum: 10000 },
    };
    return [
      [
        '/master/' + kind,
        {
          get: {
            operationId: 'masterList_' + kind,
            'x-required-scope': kind + '-review:read',
            description:
              'Pending across all schools by default. Filter by branch or request a recordId in any state. Follow nextOffset to null. ' +
              (kind === 'applications'
                ? 'Student application items (Exam, Account, Certificate, TQUK) include accountLoginId directly from the application form when filled (never inferred, never passwords). '
                : '') +
              domain.effect,
            parameters: Object.entries(fields).map(([name, schema]) => ({ in: 'query', name, schema })),
            responses: listResponses,
          },
        },
      ],
      [
        '/master/' + kind + '/decision',
        {
          put: {
            operationId: 'masterDecide_' + kind,
            'x-required-scope': kind + '-review:write',
            description:
              'Requires matching read scope. Show the Master the branch, record, items, amounts or times and intended effect. Obtain explicit confirmation for this record and version. Use allowedActions. ' +
              domain.effect +
              (kind === 'applications'
                ? ' confirm_payment, fill_credentials, distribute and ship require a single Idempotency-Key header, retained with the exact intent and original version for reconciliation. Other actions retain their existing version-bound receipt behavior. Credentials must never be quoted into messages, logs or downloaded audit records.'
                : ''),
            ...(kind === 'applications'
              ? {
                  parameters: [
                    {
                      in: 'header',
                      name: 'Idempotency-Key',
                      required: false,
                      description:
                        'Required for confirm_payment, fill_credentials, distribute and ship only. A new random key for each confirmed intent. Preserve it for reconciliation after an unknown result.',
                      schema: {
                        type: 'string',
                        minLength: 16,
                        maxLength: 128,
                        pattern: '^[A-Za-z0-9_-]{16,128}$',
                      },
                    },
                  ],
                }
              : {}),
            requestBody: {
              required: true,
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    additionalProperties: false,
                    required: ['branchId', 'recordId', 'version', 'confirm', 'decision'],
                    properties: {
                      branchId: id,
                      recordId: id,
                      version: versionSchema,
                      confirm: { type: 'boolean', const: true },
                      decision: { oneOf: domain.decisions },
                    },
                  },
                },
              },
            },
            responses,
          },
        },
      ],
    ];
  }),
);
