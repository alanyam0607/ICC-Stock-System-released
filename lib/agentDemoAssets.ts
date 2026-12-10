import {
  AgentApiError,
  agentAllows,
  agentScopePrincipal,
  requireAgentScope,
  type AgentDatabase,
  type AgentPrincipal,
} from './agentTypes';
import { choices, page, params, rows, text, type AgentPage } from './agentData';
import { date as cleanDate, id as cleanId, key as cleanKey, object, readOne } from './agentWrites';

type Row = Record<string, any>;
const ASSET_COLUMNS =
  'id,code,qr_code,name,type,brand,model,serial_number,status,notes,branch_id,current_location,expected_return_date,updated_at,updated_by';
const LOG_COLUMNS =
  'id,asset_id,code,from_location,to_location,from_status,to_status,notes,operator,timestamp,created_at';

const fail = (status: number, code: string, message: string): never => {
  throw new AgentApiError(status, code, message);
};
const plain = (value: unknown): value is Row =>
  Boolean(value) &&
  typeof value === 'object' &&
  !Array.isArray(value) &&
  [Object.prototype, null].includes(Object.getPrototypeOf(value));

const assetErrors: Record<string, [number, string, string]> = {
  forbidden: [403, 'DEMO_ASSET_FORBIDDEN', 'This key or role is not authorized for this branch demo asset.'],
  missing: [404, 'DEMO_ASSET_NOT_FOUND', 'The demo asset could not be found in the permitted branch.'],
  idempotency_conflict: [
    409,
    'IDEMPOTENCY_CONFLICT',
    'This Idempotency-Key was already used for a different asset action.',
  ],
  invalid: [400, 'INVALID_DEMO_ASSET_INPUT', 'The demo asset action fields are invalid.'],
};

async function callAssetRpc(db: AgentDatabase, principal: AgentPrincipal, mode: 'checkout' | 'return', args: Row) {
  if (!db.rpc) {
    return fail(503, 'DEMO_ASSET_UNCONFIRMED', 'The database action could not be confirmed.');
  }
  let response: any;
  try {
    response = await db
      .rpc('agent_demo_asset_action', {
        p_key: principal.id,
        p_owner: principal.ownerId,
        p_mode: mode,
        p_args: args,
      })
      .abortSignal(AbortSignal.timeout(10_000));
  } catch {
    return fail(
      503,
      'DEMO_ASSET_UNCONFIRMED',
      'The operation timed out. Retry with the exact same Idempotency-Key and body.',
    );
  }
  if (response?.error || !plain(response?.data)) {
    return fail(
      503,
      'DEMO_ASSET_UNCONFIRMED',
      'The result could not be confirmed. Retry with the exact same Idempotency-Key and body.',
    );
  }
  const data = response.data;
  if (typeof data.error === 'string') {
    if (Object.hasOwn(assetErrors, data.error)) {
      return fail(...assetErrors[data.error]);
    }
    return fail(422, 'DEMO_ASSET_REJECTED', 'The database rejected this demo asset update.');
  }
  return data;
}

async function resolveAssetActor(
  db: AgentDatabase,
  principal: AgentPrincipal,
  scope: 'demo-assets:read' | 'demo-assets:write',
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
  if (
    !owner ||
    !['master', 'admin', 'tutor'].includes(owner.role) ||
    typeof owner.branchId !== 'string' ||
    !owner.branchId
  ) {
    return fail(403, 'DEMO_ASSET_FORBIDDEN', 'Only Master, Admin or Tutor accounts can access demo assets.');
  }
  if (owner.role === 'master' && requestedBranchRaw === undefined) {
    if (!scoped.branchIds.includes('*')) {
      return fail(403, 'DEMO_ASSET_FORBIDDEN', 'Branch scope is restricted on this key.');
    }
    return { userId: owner.id, role: owner.role, branchId: null };
  }
  const targetBranch = cleanId(requestedBranchRaw === undefined ? owner.branchId : requestedBranchRaw, 'branchId');
  if ((owner.role !== 'master' && targetBranch !== owner.branchId) || !agentAllows(scoped.branchIds, targetBranch)) {
    return fail(403, 'DEMO_ASSET_FORBIDDEN', 'You can access only your permitted home branch demo assets.');
  }
  const branch = await readOne(db, 'branches', 'id,type', targetBranch);
  if (!branch || (owner.role !== 'master' && branch.type === 'warehouse')) {
    return fail(403, 'DEMO_ASSET_FORBIDDEN', 'Warehouse staff do not use the branch demo assets module.');
  }
  return { userId: owner.id, role: owner.role, branchId: targetBranch };
}

function projectAsset(row: Row) {
  return {
    id: row.id,
    code: row.code,
    qrCode: row.qr_code ?? row.code,
    name: row.name,
    type: row.type,
    brand: row.brand ?? null,
    model: row.model ?? null,
    serialNumber: row.serial_number ?? null,
    status: row.status,
    branchId: row.branch_id,
    currentLocation: row.current_location,
    expectedReturnDate: row.expected_return_date ?? null,
    notes: row.notes ?? null,
    updatedAt: row.updated_at ?? null,
    updatedBy: row.updated_by ?? null,
  };
}

export function createAgentDemoAssets(db: AgentDatabase, principal: AgentPrincipal) {
  return {
    async listAssets(input: Record<string, unknown> = {}): Promise<AgentPage> {
      const { limit, offset } = params(input, ['branchId', 'assetId', 'code', 'type', 'status', 'borrowedOnly']);
      const assetId = text(input, 'assetId');
      const code = text(input, 'code');
      const type = choices(input, 'type', ['kit', 'laptop']);
      const status = choices(input, 'status', ['available', 'unavailable', 'unknown']);
      const borrowedOnly = choices(input, 'borrowedOnly', ['true', 'false']) === 'true';
      const actor = await resolveAssetActor(db, principal, 'demo-assets:read', input.branchId);
      const asOf = new Date().toISOString();
      let query = db.from('demo_assets').select(ASSET_COLUMNS);
      if (actor.branchId !== null) query = query.eq('branch_id', actor.branchId);
      if (assetId !== undefined) query = query.eq('id', assetId);
      if (code !== undefined) query = query.eq('code', code.toUpperCase());
      if (type !== undefined) query = query.eq('type', type);
      if (status !== undefined) query = query.eq('status', status);
      if (borrowedOnly) query = query.not('expected_return_date', 'is', null).neq('expected_return_date', '');
      const data = await rows(
        query
          .order('code', { ascending: true })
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
            (assetId !== undefined && r.id !== assetId),
        )
      ) {
        return fail(503, 'DATA_UNAVAILABLE', 'Demo asset records could not be confirmed.');
      }
      return page(data.map(projectAsset), offset, asOf);
    },

    async listLogs(input: Record<string, unknown> = {}): Promise<AgentPage> {
      const { limit, offset } = params(input, ['branchId', 'assetId', 'code']);
      const assetId = text(input, 'assetId');
      const code = text(input, 'code');
      const actor = await resolveAssetActor(db, principal, 'demo-assets:read', input.branchId);
      const asOf = new Date().toISOString();
      const signal = AbortSignal.timeout(10_000);
      let allowedAssetIds: string[] | null = null;
      if (actor.branchId !== null) {
        let assetQuery = db.from('demo_assets').select('id,branch_id').eq('branch_id', actor.branchId);
        if (assetId !== undefined) assetQuery = assetQuery.eq('id', assetId);
        if (code !== undefined) assetQuery = assetQuery.eq('code', code.toUpperCase());
        const branchAssets = await rows(assetQuery.order('id', { ascending: true }).range(0, 999), signal);
        allowedAssetIds = branchAssets.map((a) => a.id).filter((v) => typeof v === 'string');
        if (!allowedAssetIds.length) return { data: [], nextOffset: null, asOf };
      }
      let query = db.from('demo_asset_logs').select(LOG_COLUMNS);
      if (allowedAssetIds !== null) query = query.in('asset_id', allowedAssetIds);
      if (assetId !== undefined) query = query.eq('asset_id', assetId);
      if (code !== undefined) query = query.eq('code', code.toUpperCase());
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
          (r) =>
            !r ||
            typeof r.id !== 'string' ||
            (allowedAssetIds !== null && !allowedAssetIds.includes(r.asset_id)),
        )
      ) {
        return fail(503, 'DATA_UNAVAILABLE', 'Demo asset logs could not be confirmed.');
      }
      return page(
        data.map((r) => ({
          id: r.id,
          assetId: r.asset_id,
          code: r.code,
          fromLocation: r.from_location,
          toLocation: r.to_location,
          fromStatus: r.from_status,
          toStatus: r.to_status,
          notes: r.notes ?? null,
          operator: r.operator,
          timestamp: r.timestamp,
        })),
        offset,
        asOf,
      );
    },

    async checkoutAsset(assetIdRaw: unknown, body: unknown, requestKeyRaw: unknown) {
      requireAgentScope(principal, 'demo-assets:read');
      requireAgentScope(principal, 'demo-assets:write');
      await resolveAssetActor(db, principal, 'demo-assets:write');
      const assetId = cleanId(assetIdRaw, 'id');
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(assetId)) {
        return fail(400, 'INVALID_ASSET_ID', 'Provide the exact UUID of the demo asset.');
      }
      const idempotencyKey = cleanKey(requestKeyRaw);
      const input = object(body, ['toLocation', 'expectedReturnDate', 'status', 'notes', 'confirmCheckout']);
      if (input.confirmCheckout !== true) {
        return fail(400, 'CONFIRMATION_REQUIRED', 'Set confirmCheckout:true after user confirmation.');
      }
      if (
        typeof input.toLocation !== 'string' ||
        !input.toLocation.trim() ||
        input.toLocation.trim().length > 200 ||
        /[\u0000-\u001f\u007f]/.test(input.toLocation)
      ) {
        return fail(400, 'INVALID_LOCATION', 'toLocation (borrower/venue) must be 1 to 200 printable characters.');
      }
      let expectedReturnDate: string | null = null;
      if (input.expectedReturnDate !== undefined) {
        const iso = cleanDate(input.expectedReturnDate, 'expectedReturnDate');
        // Portal DemoAssets stores expected_return_date as DD/MM/YYYY.
        const [yyyy, mm, dd] = iso.split('-');
        expectedReturnDate = `${dd}/${mm}/${yyyy}`;
      }
      if (input.status !== undefined && !['available', 'unavailable', 'unknown'].includes(input.status)) {
        return fail(400, 'INVALID_STATUS', 'status must be available, unavailable or unknown.');
      }
      let notes: string | null = null;
      if (input.notes !== undefined) {
        if (
          typeof input.notes !== 'string' ||
          input.notes.length > 1000 ||
          /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(input.notes)
        ) {
          return fail(400, 'INVALID_NOTES', 'notes must be valid text up to 1000 characters.');
        }
        notes = input.notes.trim();
      }
      return callAssetRpc(db, principal, 'checkout', {
        assetId,
        toLocation: input.toLocation.trim(),
        expectedReturnDate,
        status: input.status ?? null,
        notes,
        idempotencyKey,
      });
    },

    async returnAsset(assetIdRaw: unknown, body: unknown, requestKeyRaw: unknown) {
      requireAgentScope(principal, 'demo-assets:read');
      requireAgentScope(principal, 'demo-assets:write');
      await resolveAssetActor(db, principal, 'demo-assets:write');
      const assetId = cleanId(assetIdRaw, 'id');
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(assetId)) {
        return fail(400, 'INVALID_ASSET_ID', 'Provide the exact UUID of the demo asset.');
      }
      const idempotencyKey = cleanKey(requestKeyRaw);
      const input = object(body, ['status', 'notes', 'confirmReturn']);
      if (input.confirmReturn !== true) {
        return fail(400, 'CONFIRMATION_REQUIRED', 'Set confirmReturn:true after user confirmation.');
      }
      if (input.status !== undefined && !['available', 'unavailable', 'unknown'].includes(input.status)) {
        return fail(400, 'INVALID_STATUS', 'status must be available, unavailable or unknown.');
      }
      let notes: string | null = null;
      if (input.notes !== undefined) {
        if (
          typeof input.notes !== 'string' ||
          input.notes.length > 1000 ||
          /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(input.notes)
        ) {
          return fail(400, 'INVALID_NOTES', 'notes must be valid text up to 1000 characters.');
        }
        notes = input.notes.trim();
      }
      return callAssetRpc(db, principal, 'return', {
        assetId,
        status: input.status ?? null,
        notes,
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
        : name === 'type'
          ? { type: 'string', enum: ['kit', 'laptop'] }
          : name === 'status'
            ? { type: 'string', enum: ['available', 'unavailable', 'unknown'] }
            : name === 'borrowedOnly'
              ? { type: 'string', enum: ['true', 'false'] }
              : idSchema,
});
const stdResponses = {
  '200': { description: 'Confirmed result or transactional receipt.' },
  '400': { description: 'Invalid input or missing confirmation.' },
  '401': { description: 'Agent authentication required.' },
  '403': { description: 'Insufficient role, branch or scope.' },
  '404': { description: 'Demo asset not found.' },
  '409': { description: 'Idempotency mismatch.' },
  '422': { description: 'Operation rejected by business validation.' },
  '429': { description: 'Rate limit reached.' },
  '503': { description: 'Result unconfirmed; retry with the exact same Idempotency-Key and body.' },
};

export const demoAssetPaths = {
  '/demo-assets': {
    get: {
      operationId: 'listDemoAssets',
      'x-required-scope': 'demo-assets:read',
      'x-personal-key-only': true,
      summary:
        'List demo teaching kits and laptops for the permitted branch (or across branches for Master), including currentLocation, expectedReturnDate and operational status.',
      parameters: ['branchId', 'assetId', 'code', 'type', 'status', 'borrowedOnly', 'limit', 'offset'].map(qParam),
      responses: stdResponses,
    },
  },
  '/demo-assets/logs': {
    get: {
      operationId: 'listDemoAssetLogs',
      'x-required-scope': 'demo-assets:read',
      'x-personal-key-only': true,
      summary:
        'List append-only movement and condition audit logs (demo_asset_logs) for demo assets in the permitted branch.',
      parameters: ['branchId', 'assetId', 'code', 'limit', 'offset'].map(qParam),
      responses: stdResponses,
    },
  },
  '/demo-assets/{id}/checkout': {
    post: {
      operationId: 'checkoutDemoAsset',
      'x-required-scope': 'demo-assets:write',
      'x-personal-key-only': true,
      summary:
        'Record checkout / borrowing / venue update of a demo teaching kit or laptop (updating currentLocation, optional expectedReturnDate and condition status, and writing a demo_asset_logs audit entry).',
      parameters: [{ name: 'id', in: 'path', required: true, schema: idSchema }, idempotencyParam],
      requestBody: {
        required: true,
        content: {
          'application/json': {
            schema: {
              type: 'object',
              additionalProperties: false,
              required: ['toLocation', 'confirmCheckout'],
              properties: {
                toLocation: { type: 'string', minLength: 1, maxLength: 200 },
                expectedReturnDate: { type: 'string', format: 'date' },
                status: { type: 'string', enum: ['available', 'unavailable', 'unknown'] },
                notes: { type: 'string', maxLength: 1000 },
                confirmCheckout: { type: 'boolean', const: true },
              },
            },
          },
        },
      },
      responses: stdResponses,
    },
  },
  '/demo-assets/{id}/return': {
    post: {
      operationId: 'returnDemoAsset',
      'x-required-scope': 'demo-assets:write',
      'x-personal-key-only': true,
      summary:
        'Confirm return of a demo teaching kit or laptop back to its owning branch (resetting currentLocation to the owning branch name, clearing expectedReturnDate, and writing a demo_asset_logs audit entry).',
      parameters: [{ name: 'id', in: 'path', required: true, schema: idSchema }, idempotencyParam],
      requestBody: {
        required: true,
        content: {
          'application/json': {
            schema: {
              type: 'object',
              additionalProperties: false,
              required: ['confirmReturn'],
              properties: {
                status: { type: 'string', enum: ['available', 'unavailable', 'unknown'] },
                notes: { type: 'string', maxLength: 1000 },
                confirmReturn: { type: 'boolean', const: true },
              },
            },
          },
        },
      },
      responses: stdResponses,
    },
  },
};
