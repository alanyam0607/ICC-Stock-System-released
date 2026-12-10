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
import { date as cleanDate, id as cleanId, key as cleanKey, object, readOne } from './agentWrites';

type Row = Record<string, any>;
// Never select account_pass from distribution_records in any Agent query.
const DIST_COLUMNS =
  'id,studentName,orderId,item_id,branch_id,qty,status,created_at,distributed_at,application_id,expected_date,account_user,remarks';
const ITEM_COLUMNS = 'id,name,sku,category';

const fail = (status: number, code: string, message: string): never => {
  throw new AgentApiError(status, code, message);
};
const plain = (value: unknown): value is Row =>
  Boolean(value) &&
  typeof value === 'object' &&
  !Array.isArray(value) &&
  [Object.prototype, null].includes(Object.getPrototypeOf(value));

const logisticsErrors: Record<string, [number, string, string]> = {
  forbidden: [403, 'LOGISTICS_FORBIDDEN', 'This key or role is not authorized for the requested branch or action.'],
  missing: [404, 'RECORD_NOT_FOUND', 'The target record, branch or item could not be found.'],
  already_distributed: [409, 'ALREADY_DISTRIBUTED', 'This distribution record has already been marked Distributed.'],
  recovery_locked: [
    409,
    'RECOVERY_RECORD_LOCKED',
    'Stocktake recovery records cannot be handed over through the distribution endpoint.',
  ],
  category: [
    422,
    'ITEM_CATEGORY_UNSUPPORTED',
    'Only physical stock items are supported (Account, Certificate, Exam, Non-Stock and Part are excluded).',
  ],
  same_branch: [400, 'SAME_BRANCH', 'fromBranchId and toBranchId must be different branches.'],
  insufficient_stock: [
    409,
    'INSUFFICIENT_STOCK',
    'Insufficient physical stock for sale. Pass allowNegativeStock:true only after explicit user confirmation.',
  ],
  conflict: [
    409,
    'STOCK_TRANSFER_CONFLICT',
    'Stock quantities changed or Idempotency-Key conflicts. Obtain a fresh transfer preview and confirmation.',
  ],
  idempotency_conflict: [
    409,
    'IDEMPOTENCY_CONFLICT',
    'This Idempotency-Key was already used for a different operation.',
  ],
  invalid: [400, 'INVALID_LOGISTICS_INPUT', 'The request contains invalid fields or quantities.'],
};

async function callRpc(
  db: AgentDatabase,
  rpcName: string,
  rpcArgs: Row,
): Promise<Row> {
  if (!db.rpc) {
    return fail(503, 'LOGISTICS_UNCONFIRMED', 'The database action could not be confirmed.');
  }
  let response: any;
  try {
    response = await db.rpc(rpcName, rpcArgs).abortSignal(AbortSignal.timeout(10_000));
  } catch {
    return fail(
      503,
      'LOGISTICS_UNCONFIRMED',
      'The operation timed out or was interrupted. Reconcile using the exact same Idempotency-Key and body.',
    );
  }
  if (response?.error || !plain(response?.data)) {
    return fail(
      503,
      'LOGISTICS_UNCONFIRMED',
      'The result could not be confirmed. Reconcile using the exact same Idempotency-Key and body.',
    );
  }
  const data = response.data;
  if (typeof data.error === 'string') {
    if (Object.hasOwn(logisticsErrors, data.error)) {
      return fail(...logisticsErrors[data.error]);
    }
    return fail(422, 'LOGISTICS_REJECTED', 'The database rejected this operation.');
  }
  return data;
}

async function resolveBranchActor(
  db: AgentDatabase,
  principal: AgentPrincipal,
  scope: 'distributions:read' | 'distributions:write' | 'sales:write',
  allowedRoles: readonly string[],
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
  const owner = await readOne(db, 'users', 'id,username,full_name,role,branchId', principal.ownerId);
  if (!owner || !allowedRoles.includes(owner.role) || typeof owner.branchId !== 'string' || !owner.branchId) {
    return fail(403, 'LOGISTICS_FORBIDDEN', 'An eligible active account is required.');
  }
  if (owner.role === 'master' && requestedBranchRaw === undefined) {
    if (!scoped.branchIds.includes('*')) {
      return fail(403, 'LOGISTICS_FORBIDDEN', 'Branch scope is restricted on this key.');
    }
    return { userId: owner.id, role: owner.role, branchId: null };
  }
  const targetBranch = cleanId(requestedBranchRaw === undefined ? owner.branchId : requestedBranchRaw, 'branchId');
  if ((owner.role !== 'master' && targetBranch !== owner.branchId) || !agentAllows(scoped.branchIds, targetBranch)) {
    return fail(403, 'LOGISTICS_FORBIDDEN', 'You can access only your permitted home branch.');
  }
  const branch = await readOne(db, 'branches', 'id,type', targetBranch);
  if (!branch || branch.type === 'warehouse') {
    return fail(403, 'LOGISTICS_FORBIDDEN', 'A non-warehouse school branch is required.');
  }
  return { userId: owner.id, role: owner.role, branchId: targetBranch };
}

function parseLineItems(rawItems: unknown): { itemId: string; quantity: number }[] {
  if (!Array.isArray(rawItems) || rawItems.length < 1 || rawItems.length > 50) {
    return fail(400, 'INVALID_ITEMS', 'Provide 1 to 50 line items.');
  }
  return rawItems.map((entry) => {
    const item = object(entry, ['itemId', 'quantity'], 'item');
    if (!Number.isSafeInteger(item.quantity) || item.quantity < 1 || item.quantity > 10_000) {
      return fail(400, 'INVALID_QUANTITY', 'quantity must be an integer from 1 to 10000.');
    }
    const itemId = cleanId(item.itemId, 'itemId');
    if (itemId === '*' || /\s/.test(itemId)) {
      return fail(400, 'INVALID_ITEM_ID', 'itemId must be an exact item identifier.');
    }
    return { itemId, quantity: item.quantity };
  });
}

export function createAgentLogistics(db: AgentDatabase, principal: AgentPrincipal) {
  return {
    async listDistributions(input: Record<string, unknown> = {}): Promise<AgentPage> {
      const { limit, offset } = params(input, [
        'branchId',
        'distributionId',
        'applicationId',
        'orderId',
        'status',
      ]);
      const distributionId = text(input, 'distributionId');
      const applicationId = text(input, 'applicationId');
      const orderId = text(input, 'orderId');
      const status = choices(input, 'status', ['Pending', 'Distributed']);
      const actor = await resolveBranchActor(
        db,
        principal,
        'distributions:read',
        ['master', 'admin', 'tutor'],
        input.branchId,
      );
      const asOf = new Date().toISOString();
      const signal = AbortSignal.timeout(10_000);
      let query = db.from('distribution_records').select(DIST_COLUMNS);
      if (actor.branchId !== null) query = query.eq('branch_id', actor.branchId);
      if (distributionId !== undefined) query = query.eq('id', distributionId);
      if (applicationId !== undefined) query = query.eq('application_id', applicationId);
      if (orderId !== undefined) query = query.eq('orderId', orderId);
      if (status !== undefined) query = query.eq('status', status);
      const data = await rows(
        query
          .order('created_at', { ascending: false })
          .order('id', { ascending: true })
          .range(offset, offset + limit - 1),
        signal,
      );
      if (
        data.length > limit ||
        data.some(
          (row) =>
            !row ||
            typeof row.id !== 'string' ||
            (actor.branchId !== null && row.branch_id !== actor.branchId) ||
            (distributionId !== undefined && row.id !== distributionId) ||
            (applicationId !== undefined && row.application_id !== applicationId) ||
            (orderId !== undefined && row.orderId !== orderId) ||
            (status !== undefined && row.status !== status),
        )
      ) {
        return fail(503, 'DATA_UNAVAILABLE', 'Distribution records could not be confirmed.');
      }
      const itemIds = [...new Set(data.map((r) => r.item_id).filter((v) => typeof v === 'string' && v))];
      const catalogue = new Map<string, Row>();
      let readOffset = 0;
      while (itemIds.length && catalogue.size < itemIds.length) {
        const batch = await rows(
          db
            .from('inventory_items')
            .select(ITEM_COLUMNS)
            .in('id', itemIds)
            .order('id', { ascending: true })
            .range(readOffset, itemIds.length - 1),
          signal,
        );
        if (!batch.length) break;
        for (const item of batch) {
          if (!item || typeof item.id !== 'string' || catalogue.has(item.id)) {
            return fail(503, 'DATA_UNAVAILABLE', 'Catalogue metadata could not be confirmed.');
          }
          catalogue.set(item.id, {
            id: item.id,
            name: item.name ?? null,
            sku: typeof item.sku === 'string' ? item.sku.split(':::')[0] : null,
            category: item.category ?? null,
          });
        }
        readOffset += batch.length;
      }
      const includeLoginId = actor.role === 'master' || actor.role === 'admin';
      const projected = data.map((row) => {
        const login =
          includeLoginId && typeof row.account_user === 'string' && row.account_user.trim()
            ? row.account_user.trim()
            : null;
        return {
          id: row.id,
          studentName: row.studentName ?? null,
          orderId: row.orderId ?? null,
          applicationId: row.application_id ?? null,
          itemId: row.item_id ?? null,
          branchId: row.branch_id ?? null,
          qty: row.qty,
          status: row.status,
          expectedDate: row.expected_date ?? null,
          createdAt: row.created_at ?? null,
          distributedAt: row.distributed_at ?? null,
          remarks: row.remarks ?? null,
          ...(includeLoginId ? { accountLoginId: login } : {}),
          item: row.item_id ? (catalogue.get(row.item_id) ?? null) : null,
        };
      });
      return page(projected, offset, asOf);
    },

    async confirmDistributionHandover(distributionIdRaw: unknown, body: unknown, requestKeyRaw: unknown) {
      requireAgentScope(principal, 'distributions:read');
      requireAgentScope(principal, 'distributions:write');
      if (!principal.ownerId) {
        return fail(403, 'PERSONAL_AGENT_REQUIRED', 'A personal agent key is required.');
      }
      const distributionId = cleanId(distributionIdRaw, 'id');
      if (distributionId.startsWith('DIST-REC-')) {
        return fail(409, 'RECOVERY_RECORD_LOCKED', 'Stocktake recovery records cannot be handed over.');
      }
      const idempotencyKey = cleanKey(requestKeyRaw);
      const input = object(body, ['remarks', 'confirmHandover']);
      if (input.confirmHandover !== true) {
        return fail(400, 'CONFIRMATION_REQUIRED', 'Set confirmHandover:true after user confirmation.');
      }
      let remarks: string | null = null;
      if (input.remarks !== undefined) {
        if (
          typeof input.remarks !== 'string' ||
          input.remarks.length > 1000 ||
          /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(input.remarks)
        ) {
          return fail(400, 'INVALID_REMARKS', 'remarks must be valid text up to 1000 characters.');
        }
        remarks = input.remarks.trim();
      }
      const data = await callRpc(db, 'agent_distribution_handover', {
        p_key: principal.id,
        p_owner: principal.ownerId,
        p_args: { distributionId, remarks, idempotencyKey },
      });
      if (data.confirmed !== true) {
        return fail(503, 'LOGISTICS_UNCONFIRMED', 'Distribution handover receipt was incomplete.');
      }
      return data;
    },

    async previewStockTransfer(body: unknown) {
      assertMasterScope(principal, 'inventory:read');
      assertMasterScope(principal, 'stock-transfer:write');
      const input = object(body, ['fromBranchId', 'toBranchId', 'items', 'reason']);
      const fromBranchId = cleanId(input.fromBranchId, 'fromBranchId');
      const toBranchId = cleanId(input.toBranchId, 'toBranchId');
      if (fromBranchId === '*' || toBranchId === '*' || /\s/.test(fromBranchId) || /\s/.test(toBranchId)) {
        return fail(400, 'INVALID_BRANCH', 'Supply exact branch IDs without whitespace or wildcards.');
      }
      if (fromBranchId === toBranchId) {
        return fail(400, 'SAME_BRANCH', 'fromBranchId and toBranchId must be different branches.');
      }
      const items = parseLineItems(input.items);
      if (new Set(items.map((i) => i.itemId)).size !== items.length) {
        return fail(400, 'DUPLICATE_ITEM', 'Each itemId can appear once in a transfer.');
      }
      if (
        typeof input.reason !== 'string' ||
        !input.reason.trim() ||
        input.reason.trim().length > 500 ||
        /[\u0000-\u001f\u007f]/.test(input.reason)
      ) {
        return fail(400, 'INVALID_REASON', 'Provide a reason of 1 to 500 printable characters.');
      }
      return callRpc(db, 'agent_master_stock_transfer', {
        p_key: principal.id,
        p_owner: principal.ownerId,
        p_mode: 'plan',
        p_args: { fromBranchId, toBranchId, items, reason: input.reason.trim() },
      });
    },

    async applyStockTransfer(body: unknown, requestKeyRaw: unknown) {
      assertMasterScope(principal, 'inventory:read');
      assertMasterScope(principal, 'stock-transfer:write');
      const idempotencyKey = cleanKey(requestKeyRaw);
      const input = object(body, ['fromBranchId', 'toBranchId', 'items', 'reason', 'version', 'confirm']);
      if (
        input.confirm !== true ||
        typeof input.version !== 'string' ||
        !/^[a-f0-9]{64}$/.test(input.version)
      ) {
        return fail(
          400,
          'TRANSFER_CONFIRMATION_REQUIRED',
          'Obtain Master confirmation of the preview and supply its 64-hex version and confirm:true.',
        );
      }
      const fromBranchId = cleanId(input.fromBranchId, 'fromBranchId');
      const toBranchId = cleanId(input.toBranchId, 'toBranchId');
      if (fromBranchId === toBranchId) {
        return fail(400, 'SAME_BRANCH', 'fromBranchId and toBranchId must be different branches.');
      }
      const items = parseLineItems(input.items);
      if (new Set(items.map((i) => i.itemId)).size !== items.length) {
        return fail(400, 'DUPLICATE_ITEM', 'Each itemId can appear once in a transfer.');
      }
      if (
        typeof input.reason !== 'string' ||
        !input.reason.trim() ||
        input.reason.trim().length > 500 ||
        /[\u0000-\u001f\u007f]/.test(input.reason)
      ) {
        return fail(400, 'INVALID_REASON', 'Provide a reason of 1 to 500 printable characters.');
      }
      const args = {
        fromBranchId,
        toBranchId,
        items,
        reason: input.reason.trim(),
        version: input.version,
        confirm: true,
        idempotencyKey,
      };
      try {
        return await callRpc(db, 'agent_master_stock_transfer', {
          p_key: principal.id,
          p_owner: principal.ownerId,
          p_mode: 'apply',
          p_args: args,
        });
      } catch (error) {
        if (error instanceof AgentApiError && error.status < 500) throw error;
        const reconciled = await callRpc(db, 'agent_master_stock_transfer', {
          p_key: principal.id,
          p_owner: principal.ownerId,
          p_mode: 'reconcile',
          p_args: args,
        });
        if (reconciled.replayed !== true) {
          return fail(503, 'LOGISTICS_UNCONFIRMED', 'Transfer result could not be confirmed.');
        }
        return reconciled;
      }
    },

    async recordMaterialSale(body: unknown, requestKeyRaw: unknown) {
      requireAgentScope(principal, 'inventory:read');
      requireAgentScope(principal, 'sales:write');
      if (!principal.ownerId || !['master', 'admin'].includes(principal.ownerRole ?? '')) {
        return fail(403, 'LOGISTICS_FORBIDDEN', 'Only a Master or non-warehouse Branch Administrator can record sales.');
      }
      const idempotencyKey = cleanKey(requestKeyRaw);
      const input = object(body, [
        'branchId',
        'studentName',
        'orderId',
        'expectedDate',
        'allowNegativeStock',
        'confirmSale',
        'items',
      ]);
      if (input.confirmSale !== true) {
        return fail(400, 'CONFIRMATION_REQUIRED', 'Set confirmSale:true after user confirmation.');
      }
      if (
        typeof input.studentName !== 'string' ||
        !input.studentName.trim() ||
        input.studentName.trim().length > 200 ||
        /[\u0000-\u001f\u007f]/.test(input.studentName)
      ) {
        return fail(400, 'INVALID_STUDENT_NAME', 'studentName must be 1 to 200 printable characters.');
      }
      if (
        typeof input.orderId !== 'string' ||
        !input.orderId.trim() ||
        input.orderId.trim().length > 200 ||
        /[\u0000-\u001f\u007f]/.test(input.orderId)
      ) {
        return fail(400, 'INVALID_ORDER_ID', 'orderId (invoice/receipt number) must be 1 to 200 printable characters.');
      }
      const expectedDate =
        input.expectedDate === undefined ? null : cleanDate(input.expectedDate, 'expectedDate');
      if (input.allowNegativeStock !== undefined && typeof input.allowNegativeStock !== 'boolean') {
        return fail(400, 'INVALID_FIELD', 'allowNegativeStock must be true or false.');
      }
      const actor = await resolveBranchActor(
        db,
        principal,
        'sales:write',
        ['master', 'admin'],
        input.branchId,
      );
      if (!actor.branchId) {
        return fail(400, 'BRANCH_REQUIRED', 'Specify branchId for the sale.');
      }
      const items = parseLineItems(input.items);
      return callRpc(db, 'agent_record_material_sale', {
        p_key: principal.id,
        p_owner: principal.ownerId,
        p_args: {
          branchId: actor.branchId,
          studentName: input.studentName.trim(),
          orderId: input.orderId.trim(),
          expectedDate,
          allowNegativeStock: input.allowNegativeStock === true,
          items,
          idempotencyKey,
        },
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
const queryParam = (name: string) => ({
  name,
  in: 'query',
  required: false,
  schema:
    name === 'limit'
      ? { type: 'integer', minimum: 1, maximum: 100, default: 25 }
      : name === 'offset'
        ? { type: 'integer', minimum: 0, maximum: 10000, default: 0 }
        : name === 'status'
          ? { type: 'string', enum: ['Pending', 'Distributed'] }
          : idSchema,
});
const stdResponses = {
  '200': { description: 'Confirmed result or transactional receipt.' },
  '400': { description: 'Invalid input or missing confirmation.' },
  '401': { description: 'Agent authentication required.' },
  '403': { description: 'Insufficient role, branch or scope.' },
  '404': { description: 'Record, branch or item not found.' },
  '409': { description: 'State conflict, insufficient stock or idempotency mismatch.' },
  '422': { description: 'Unsupported item category or invalid business state.' },
  '429': { description: 'Rate limit reached.' },
  '503': { description: 'Result unconfirmed; retry with the exact same Idempotency-Key and body.' },
};
const lineItemsSchema = {
  type: 'array',
  minItems: 1,
  maxItems: 50,
  items: {
    type: 'object',
    additionalProperties: false,
    required: ['itemId', 'quantity'],
    properties: {
      itemId: idSchema,
      quantity: { type: 'integer', minimum: 1, maximum: 10000 },
    },
  },
};

export const logisticsPaths = {
  '/distributions': {
    get: {
      operationId: 'listDistributions',
      'x-required-scope': 'distributions:read',
      'x-personal-key-only': true,
      summary:
        'List pending or completed student handover records (distribution_records) for the permitted branch. Master/Admin responses include accountLoginId when present; account passwords are never returned.',
      parameters: ['branchId', 'distributionId', 'applicationId', 'orderId', 'status', 'limit', 'offset'].map(
        queryParam,
      ),
      responses: stdResponses,
    },
  },
  '/distributions/{id}/confirm': {
    post: {
      operationId: 'confirmDistributionHandover',
      'x-required-scope': 'distributions:write',
      'x-personal-key-only': true,
      summary:
        'Confirm handover of a Pending distribution record to the student (marking status Distributed, logging a zero-delta Distribution ledger entry, and completing the linked application when all items are distributed). Does not deduct stock again.',
      parameters: [{ name: 'id', in: 'path', required: true, schema: idSchema }, idempotencyParam],
      requestBody: {
        required: true,
        content: {
          'application/json': {
            schema: {
              type: 'object',
              additionalProperties: false,
              required: ['confirmHandover'],
              properties: {
                remarks: { type: 'string', maxLength: 1000 },
                confirmHandover: { type: 'boolean', const: true },
              },
            },
          },
        },
      },
      responses: stdResponses,
    },
  },
  '/master/stock/transfer-plan': {
    post: {
      operationId: 'previewMasterStockTransfer',
      'x-required-scope': 'stock-transfer:write',
      'x-personal-key-only': true,
      summary:
        'Master-only read-only preview of a cross-branch or warehouse physical stock transfer, returning before/after quantities on both branches and a version hash.',
      requestBody: {
        required: true,
        content: {
          'application/json': {
            schema: {
              type: 'object',
              additionalProperties: false,
              required: ['fromBranchId', 'toBranchId', 'items', 'reason'],
              properties: {
                fromBranchId: idSchema,
                toBranchId: idSchema,
                items: lineItemsSchema,
                reason: { type: 'string', minLength: 1, maxLength: 500 },
              },
            },
          },
        },
      },
      responses: stdResponses,
    },
  },
  '/master/stock/transfer-apply': {
    post: {
      operationId: 'applyMasterStockTransfer',
      'x-required-scope': 'stock-transfer:write',
      'x-personal-key-only': true,
      summary:
        'Master-only atomic application of a confirmed cross-branch or warehouse stock transfer, updating both branches and writing Transfer Out / Transfer In ledger movements.',
      parameters: [idempotencyParam],
      requestBody: {
        required: true,
        content: {
          'application/json': {
            schema: {
              type: 'object',
              additionalProperties: false,
              required: ['fromBranchId', 'toBranchId', 'items', 'reason', 'version', 'confirm'],
              properties: {
                fromBranchId: idSchema,
                toBranchId: idSchema,
                items: lineItemsSchema,
                reason: { type: 'string', minLength: 1, maxLength: 500 },
                version: { type: 'string', pattern: '^[a-f0-9]{64}$' },
                confirm: { type: 'boolean', const: true },
              },
            },
          },
        },
      },
      responses: stdResponses,
    },
  },
  '/sales': {
    post: {
      operationId: 'recordMaterialSale',
      'x-required-scope': 'sales:write',
      'x-personal-key-only': true,
      summary:
        'Master or non-warehouse Branch Administrator records a physical material/textbook sale, atomically deducting branch stock, writing Sale ledger movements, and creating Pending student distribution records.',
      parameters: [idempotencyParam],
      requestBody: {
        required: true,
        content: {
          'application/json': {
            schema: {
              type: 'object',
              additionalProperties: false,
              required: ['studentName', 'orderId', 'items', 'confirmSale'],
              properties: {
                branchId: idSchema,
                studentName: { type: 'string', minLength: 1, maxLength: 200 },
                orderId: { type: 'string', minLength: 1, maxLength: 200 },
                expectedDate: { type: 'string', format: 'date' },
                allowNegativeStock: { type: 'boolean', default: false },
                confirmSale: { type: 'boolean', const: true },
                items: lineItemsSchema,
              },
            },
          },
        },
      },
      responses: { ...stdResponses, '201': { description: 'Confirmed sale and pending distribution creation.' } },
    },
  },
};
