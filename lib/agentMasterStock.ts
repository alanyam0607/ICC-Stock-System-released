import { assertMasterScope } from './agentMasterReview';
import { object, id, key } from './agentWrites';
import { AgentApiError, type AgentDatabase, type AgentPrincipal, type AgentScope } from './agentTypes';

type Row = Record<string, any>;
export type StockAction = 'restock' | 'adjust';
const actions: readonly StockAction[] = ['restock', 'adjust'];
const READ = 'inventory:read';
const scopeFor = (action: StockAction) => `stock-${action}:write` as AgentScope;
const MAX = 2_147_483_647;
const MIN = -2_147_483_648;
const fail = (status: number, code: string, message: string): never => {
  throw new AgentApiError(status, code, message);
};
const unavailable = (mode: 'plan' | 'apply' | 'reconcile'): never =>
  fail(
    503,
    mode === 'plan' ? 'STOCK_PLAN_UNAVAILABLE' : 'STOCK_OPERATION_UNCONFIRMED',
    mode === 'plan'
      ? 'The stock preview could not be confirmed. No stock change was requested.'
      : 'The stock change could not be confirmed. Keep the identical body, version and Idempotency-Key for reconciliation; do not create a new operation to infer success.',
  );
const errors: Record<string, [number, string, string]> = {
  forbidden: [
    403,
    'MASTER_REQUIRED',
    'An active personal Master key with inventory read and the matching stock-write grant is required.',
  ],
  missing: [404, 'STOCK_TARGET_NOT_FOUND', 'The exact branch or inventory item could not be found.'],
  category: [422, 'STOCK_ITEM_UNSUPPORTED', 'This item category does not support physical stock operations.'],
  ambiguous: [409, 'STOCK_TARGET_AMBIGUOUS', 'The stock target is ambiguous and requires manual investigation.'],
  data: [409, 'STOCK_DATA_CONFLICT', 'Existing stock data cannot safely support this operation.'],
  overflow: [
    422,
    'STOCK_QUANTITY_OVERFLOW',
    'The resulting stock quantity or ledger change exceeds its supported range.',
  ],
  no_changes: [409, 'STOCK_NO_CHANGES', 'The proposed quantity does not change the current stock.'],
  conflict: [
    409,
    'STOCK_CONFLICT',
    'The version or idempotency intent changed. Reconcile the original request before obtaining a new plan and confirmation.',
  ],
  busy: [409, 'STOCK_BUSY', 'Another stock operation is in progress. Recheck the current stock before retrying.'],
  invalid: [422, 'INVALID_STOCK_OPERATION', 'The database cannot accept this stock operation.'],
};

function exactId(value: unknown, name: string): string {
  const result = id(value, name);
  if (result === '*' || /\s/.test(result))
    return fail(
      400,
      'INVALID_STOCK_TARGET',
      `${name} must be an exact record ID without whitespace or wildcards.`,
    );
  return result;
}
const int32 = (value: unknown): value is number =>
  Number.isInteger(value) && Number(value) >= MIN && Number(value) <= MAX;
const versionValid = (value: unknown): value is string =>
  typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const timestampValid = (value: unknown): value is string =>
  typeof value === 'string' &&
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})$/.test(value) &&
  Number.isFinite(Date.parse(value));

export interface StockIntent {
  action: StockAction;
  branchId: string;
  itemId: string;
  quantity: number;
  reason: string;
}
export interface MasterStockPlan extends StockIntent {
  branchName: string;
  itemName: string;
  sku: string | null;
  beforeQuantity: number;
  afterQuantity: number;
  change: number;
  stockExists: boolean;
  version: string;
  plannedAt: string;
}
export interface MasterStockReceipt extends Omit<MasterStockPlan, 'plannedAt'> {
  confirmed: true;
  replayed: boolean;
  idempotencyKey: string;
  movementId: string;
  decidedAt: string;
}

/** Discovery and handlers use the same personal-Master grant requirements. */
export function masterStockActions(principal: AgentPrincipal): StockAction[] {
  try {
    assertMasterScope(principal, READ);
  } catch {
    return [];
  }
  return actions.filter((action) => {
    try {
      assertMasterScope(principal, scopeFor(action));
      return true;
    } catch {
      return false;
    }
  });
}

export function createAgentMasterStock(db: AgentDatabase, principal: AgentPrincipal) {
  function parse(body: unknown, apply: boolean) {
    assertMasterScope(principal, READ);
    const input = object(body, [
      'action',
      'branchId',
      'itemId',
      'quantity',
      'reason',
      ...(apply ? ['version', 'confirm'] : []),
    ]);
    if (!actions.includes(input.action))
      return fail(400, 'INVALID_STOCK_ACTION', 'action must be restock or adjust.');
    const action = input.action as StockAction;
    assertMasterScope(principal, scopeFor(action));
    const branchId = exactId(input.branchId, 'branchId'),
      itemId = exactId(input.itemId, 'itemId');
    if (!int32(input.quantity) || input.quantity < (action === 'restock' ? 1 : 0)) {
      return fail(
        400,
        'INVALID_STOCK_QUANTITY',
        'Restock needs a positive integer delta; adjustment needs a non-negative integer target, at most 2147483647.',
      );
    }
    if (
      typeof input.reason !== 'string' ||
      !input.reason.trim() ||
      input.reason.trim().length > 500 ||
      /[\u0000-\u001f\u007f]/.test(input.reason)
    ) {
      return fail(
        400,
        'INVALID_STOCK_REASON',
        'Provide a non-empty reason of at most 500 characters, without control characters.',
      );
    }
    const intent: StockIntent = {
      action,
      branchId,
      itemId,
      quantity: input.quantity,
      reason: input.reason.trim(),
    };
    if (apply && (input.confirm !== true || !versionValid(input.version))) {
      return fail(
        400,
        'STOCK_CONFIRMATION_REQUIRED',
        'Obtain Master confirmation of the exact preview and supply its version with confirm:true.',
      );
    }
    return { intent, version: input.version as string | undefined };
  }
  async function call(mode: 'plan' | 'apply' | 'reconcile', args: Row): Promise<Row> {
    if (!db.rpc) return unavailable(mode);
    let result: any;
    try {
      result = await db
        .rpc('agent_master_stock', {
          p_key: principal.id,
          p_owner: principal.ownerId,
          p_mode: mode,
          p_args: { ...args },
        })
        .abortSignal(AbortSignal.timeout(8000));
    } catch {
      return unavailable(mode);
    }
    if (result?.error || !result?.data || typeof result.data !== 'object' || Array.isArray(result.data))
      return unavailable(mode);
    if (result.data.error) {
      if (typeof result.data.error === 'string' && Object.hasOwn(errors, result.data.error))
        return fail(...errors[result.data.error]);
      return unavailable(mode);
    }
    return result.data;
  }
  function confirmedState(value: Row, intent: StockIntent, mode: 'plan' | 'apply' | 'reconcile') {
    if (
      Object.entries(intent).some(([name, expected]) => value[name] !== expected) ||
      !int32(value.beforeQuantity) ||
      !int32(value.afterQuantity) ||
      value.afterQuantity < 0 ||
      !int32(value.change) ||
      value.change !== value.afterQuantity - value.beforeQuantity ||
      value.afterQuantity !==
        (intent.action === 'restock' ? value.beforeQuantity + intent.quantity : intent.quantity) ||
      value.change === 0 ||
      typeof value.stockExists !== 'boolean' ||
      (!value.stockExists && value.beforeQuantity !== 0) ||
      !versionValid(value.version) ||
      typeof value.branchName !== 'string' ||
      typeof value.itemName !== 'string' ||
      !(value.sku === null || typeof value.sku === 'string')
    )
      return unavailable(mode);
    return {
      ...intent,
      branchName: value.branchName as string,
      itemName: value.itemName as string,
      sku: value.sku as string | null,
      beforeQuantity: value.beforeQuantity as number,
      afterQuantity: value.afterQuantity as number,
      change: value.change as number,
      stockExists: value.stockExists as boolean,
      version: value.version as string,
    };
  }
  return {
    async plan(body: unknown): Promise<MasterStockPlan> {
      const { intent } = parse(body, false);
      const result = await call('plan', intent);
      const state = confirmedState(result, intent, 'plan');
      if (!timestampValid(result.plannedAt)) return unavailable('plan');
      return { ...state, plannedAt: result.plannedAt };
    },
    async apply(body: unknown, requestKey: unknown): Promise<MasterStockReceipt> {
      const { intent, version } = parse(body, true);
      const idempotencyKey = key(requestKey);
      const args = { ...intent, version: version!, confirm: true, idempotencyKey };
      const receipt = (result: Row, mode: 'apply' | 'reconcile'): MasterStockReceipt => {
        const state = confirmedState(result, intent, mode);
        if (
          result.confirmed !== true ||
          typeof result.replayed !== 'boolean' ||
          (mode === 'reconcile' && result.replayed !== true) ||
          result.idempotencyKey !== idempotencyKey ||
          result.version !== version ||
          typeof result.movementId !== 'string' ||
          !result.movementId ||
          result.movementId.length > 200 ||
          /[\s\u0000-\u001f\u007f]/.test(result.movementId) ||
          !timestampValid(result.decidedAt)
        )
          return unavailable(mode);
        return {
          ...state,
          confirmed: true,
          replayed: result.replayed,
          idempotencyKey,
          movementId: result.movementId,
          decidedAt: result.decidedAt,
        };
      };
      try {
        return receipt(await call('apply', args), 'apply');
      } catch (error) {
        if (error instanceof AgentApiError && error.status < 500) throw error;
        try {
          return receipt(await call('reconcile', args), 'reconcile');
        } catch {
          return unavailable('reconcile');
        }
      }
    },
  };
}

const idSchema = {
  type: 'string',
  minLength: 1,
  maxLength: 100,
  description:
    'Exact branch/item ID, not a name or alias. Master may choose any existing branch, including a warehouse.',
};
const responseCodes = Object.fromEntries(
  ['200', '400', '401', '403', '404', '409', '413', '422', '429', '503'].map((code) => [
    code,
    {
      description:
        code === '200'
          ? 'Validated preview or exact transactional stock-and-ledger receipt.'
          : code === '503'
            ? 'Unconfirmed result. Preserve the identical body, version and Idempotency-Key; never assume a stock change succeeded.'
            : 'No operation confirmed. Inspect error.code and requestId.',
    },
  ]),
);

/** Build a distinct schema per effective action so limited keys discover no unauthorized action. */
export function masterStockOperation(mode: 'plan' | 'apply', allowed: readonly StockAction[] = actions) {
  const applying = mode === 'apply';
  return {
    operationId: applying ? 'applyMasterStockChange' : 'previewMasterStockChange',
    'x-required-scope': allowed.length === 1 ? scopeFor(allowed[0]) : READ,
    'x-required-scopes': allowed.length === 1 ? [READ, scopeFor(allowed[0])] : [READ],
    'x-required-any-scope': allowed.map(scopeFor),
    'x-allowed-actions': [...allowed],
    summary: applying
      ? 'Apply the explicitly confirmed physical stock change with its ledger entry.'
      : 'Preview a physical stock change without writing stock.',
    description:
      'Personal Master only. Requires inventory:read and the matching action grant. Restock is a positive quantity added to stock; adjustment is the absolute non-negative target. Select an exact branch (warehouses allowed) and physical stock item. Account, Certificate, Exam, Non-Stock and Part categories are excluded. ' +
      (applying
        ? 'Show the Master the branch, item, reason and exact before/after quantities from /master/stock/plan; set confirm:true only after explicit consent. Apply the identical intent with the returned version and one stable Idempotency-Key. Stock and movement are committed together. Unknown responses reconcile the receipt without replaying the write. Replayed receipts describe the original operation, not the current stock balance.'
        : 'A preview is not a completed write. Show beforeQuantity, afterQuantity, change, branchName, itemName and reason for explicit Master confirmation. Retain the version for apply. A stale version requires a new preview and confirmation.'),
    ...(applying
      ? {
          parameters: [
            {
              name: 'Idempotency-Key',
              in: 'header',
              required: true,
              description:
                'Generate once per confirmed intent. Retain this exact key for every retry of that intent.',
              schema: { type: 'string', minLength: 16, maxLength: 128, pattern: '^[A-Za-z0-9_-]+$' },
            },
          ],
        }
      : {}),
    requestBody: {
      required: true,
      content: {
        'application/json': {
          schema: {
            oneOf: allowed.map((action) => ({
              type: 'object',
              additionalProperties: false,
              required: [
                'action',
                'branchId',
                'itemId',
                'quantity',
                'reason',
                ...(applying ? ['version', 'confirm'] : []),
              ],
              properties: {
                action: { type: 'string', const: action },
                branchId: idSchema,
                itemId: idSchema,
                quantity: {
                  type: 'integer',
                  minimum: action === 'restock' ? 1 : 0,
                  maximum: MAX,
                  description:
                    action === 'restock'
                      ? 'Positive quantity to add.'
                      : 'Absolute target quantity after adjustment.',
                },
                reason: { type: 'string', minLength: 1, maxLength: 500 },
                ...(applying
                  ? {
                      version: { type: 'string', pattern: '^[a-f0-9]{64}$' },
                      confirm: { type: 'boolean', const: true },
                    }
                  : {}),
              },
            })),
          },
        },
      },
    },
    responses: responseCodes,
  };
}
