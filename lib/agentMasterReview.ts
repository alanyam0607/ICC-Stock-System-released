import { createHash } from 'node:crypto';
import { AgentApiError, requireAgentScope, type AgentDatabase, type AgentPrincipal, type AgentScope } from './agentTypes';
import { params, choices, text } from './agentData';
import { object } from './agentWrites';
import { branchActions, branchPatch, projectBranchItems, branchDecisions } from './agentBranchApproval';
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
      const changes = row.type === 'TQUK' ? tqukPatch(row, decision) : branchPatch(row, decision);
      // PostgreSQL updates fields on the original items. Never echo account credentials to the RPC.
      return {
        status: changes.status,
        referenceId: changes.referenceId,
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
      'Full batches only. Initial approval moves to Pending Payment. TQUK registration completion and exam order confirmation are separate actions.',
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
  const grant = principal.scopeGrants?.[scope];
  if (
    !principal.ownerId ||
    principal.ownerRole !== 'master' ||
    !grant?.branchIds.includes('*') ||
    !grant.userIds.includes('*')
  )
    forbidden();
}

export function createMasterReview(db: AgentDatabase, principal: AgentPrincipal, kind: ReviewKind) {
  const domain = domains[kind];
  const read = `${kind}-review:read` as const;
  const write = `${kind}-review:write` as const;
  const branchOf = (row: Row) => (kind === 'applications' ? row.fromBranchId : row.branch_id);
  async function call(query: Row, args: Row = {}) {
    if (!db.rpc) return unavailable();
    const { data, error } = await db
      .rpc('agent_master_review', {
        p_kind: kind,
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
    if (data.error === 'conflict') return conflict();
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
      const data = result.rows.slice(0, limit).map(({ record, version, branchName, itemNames }: Row) => ({
        ...domain.project(record, itemNames),
        recordId: record.id,
        status: record.status,
        branchId: branchOf(record),
        branchName,
        version,
        allowedActions: branchName && principal.scopes.includes(write) ? domain.actions(record) : [],
      }));
      const nextOffset = result.rows.length > limit ? offset + limit : null;
      if (nextOffset && nextOffset > 10000)
        throw new AgentApiError(400, 'INVALID_QUERY', 'Narrow by branch or status.');
      return { data, nextOffset, asOf: result.asOf };
    },
    async decide(body: unknown) {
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
      const query = { recordId, branchId, limit: 2 };
      const result = await load(query);
      if (result.rows.length !== 1) return conflict();
      const current = result.rows[0];
      const args = { p_version: version, p_hash: digest(decision), p_action: decision.action };
      // A stale version may be a lost reply. With no patch SQL can only return a previous receipt.
      let patch: Row | null = null;
      if (current.version === version) {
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
        };
      };
      try {
        return receipt(await call(query, { ...args, p_patch: patch }));
      } catch (error) {
        if (!patch || (error instanceof AgentApiError && error.status < 500)) throw error;
        try {
          const prior = await call(query, args);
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
    };
    const id = { type: 'string', minLength: 1, maxLength: 200 };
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
              domain.effect,
            parameters: Object.entries(fields).map(([name, schema]) => ({ in: 'query', name, schema })),
            responses,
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
              domain.effect,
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
                      version: { type: 'string', pattern: '^[a-f0-9]{64}$' },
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
