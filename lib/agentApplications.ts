import { params, text, choices, dates, rows, page, pick, applicationDatePage } from './agentData';
import { id, key, operationId, insertOnce, readOne, object, same, requireCatalogueItems } from './agentWrites';
import {
  AgentApiError,
  agentAllows,
  agentScopePrincipal,
  requireAgentScope,
  type AgentDatabase,
  type AgentPrincipal,
  type AgentScope,
} from './agentTypes';

type Row = Record<string, any>;
const applicationColumns = 'id,type,status,fromBranchId,toBranchId,createdAt,shippedAt,referenceId,items';
const forbidden = (): never => {
  throw new AgentApiError(
    403,
    'APPLICATION_FORBIDDEN',
    'An authorized personal administrator key and a permitted school branch are required.',
  );
};
const unavailable = (): never => {
  throw new AgentApiError(503, 'DATA_UNAVAILABLE', 'Could not confirm application data.');
};

/** Applications belong to the originating branch. The receiving HQ is not an ownership grant. */
export async function applicationActor(
  db: AgentDatabase,
  principal: AgentPrincipal,
  scope: AgentScope,
  requestedBranch?: unknown,
) {
  requireAgentScope(principal, scope);
  const grant = agentScopePrincipal(principal, scope);
  if (!principal.ownerId || !agentAllows(grant.userIds, principal.ownerId)) return forbidden();
  const owner = await readOne(db, 'users', 'id,username,full_name,role,branchId', principal.ownerId);
  if (
    !owner ||
    !['master', 'admin'].includes(owner.role) ||
    !owner.branchId ||
    !agentAllows(principal.branchIds, owner.branchId)
  )
    return forbidden();
  const branchId = id(requestedBranch === undefined ? owner.branchId : requestedBranch, 'branchId');
  if ((owner.role !== 'master' && branchId !== owner.branchId) || !agentAllows(grant.branchIds, branchId))
    return forbidden();
  const branch = await readOne(db, 'branches', 'id,type', branchId);
  if (!branch || !['main', 'branch'].includes(branch.type)) return forbidden();
  return {
    branchId,
    userId: principal.ownerId,
    username: String(owner.username ?? ''),
    fullName: String(owner.full_name ?? ''),
  };
}

export async function submitApplication(
  db: AgentDatabase,
  principal: AgentPrincipal,
  operation: string,
  requestKey: unknown,
  payload: Row,
  matches: (row: Row) => boolean,
  beforeInsert?: (id: string) => Promise<void>,
) {
  const record = {
    ...payload,
    id: operationId(principal, operation, key(requestKey)),
    createdAt: new Date().toISOString(),
  };
  return insertOnce(
    db,
    'applications',
    applicationColumns,
    record,
    (row) =>
      row.id === record.id &&
      row.type === payload.type &&
      row.fromBranchId === payload.fromBranchId &&
      row.toBranchId === payload.toBranchId &&
      Array.isArray(row.items) &&
      matches(row),
    beforeInsert,
  );
}

export async function listApplications(
  db: AgentDatabase,
  principal: AgentPrincipal,
  scope: AgentScope,
  input: Row,
  types: string[],
  project: (row: Row) => Row,
) {
  const { limit, offset } = params(input, ['branchId', 'requestId', 'status', 'type', 'fromDate', 'toDate']);
  const requestId = text(input, 'requestId'),
    range = dates(input, requestId);
  const type = choices(input, 'type', types);
  const status = choices(input, 'status', [
    'Pending',
    'Pending Payment',
    'Partially Confirmed',
    'Confirmed',
    'Shipped',
    'Completed',
  ]);
  const { branchId } = await applicationActor(db, principal, scope, input.branchId);
  const result = await applicationDatePage(
    () => {
      let query = db.from('applications').select(applicationColumns).eq('fromBranchId', branchId);
      query = type || types.length === 1 ? query.eq('type', type ?? types[0]) : query.in('type', types);
      if (requestId) query = query.eq('id', requestId);
      if (status) query = query.eq('status', status);
      return query;
    },
    range,
    limit,
    offset,
    (row) =>
      row.fromBranchId === branchId &&
      types.includes(row.type) &&
      (!type || row.type === type) &&
      (!requestId || requestId === row.id) &&
      (!status || status === row.status) &&
      Array.isArray(row.items),
  );
  return { ...result, data: result.data.map(project), asOf: new Date().toISOString() };
}

export async function listCatalogue(
  db: AgentDatabase,
  principal: AgentPrincipal,
  scope: AgentScope,
  input: Row,
  category: string,
) {
  const { limit, offset } = params(input, ['branchId', 'itemId']);
  await applicationActor(db, principal, scope, input.branchId);
  const itemId = text(input, 'itemId');
  const columns = 'id,name,category,series,sku,linked_tquk_course';
  let query = db.from('inventory_items').select(columns).eq('category', category);
  if (itemId) query = query.eq('id', itemId);
  const data = await rows(query.order('id', { ascending: true }).range(offset, offset + limit - 1));
  if (
    data.length > limit ||
    new Set(data.map((row) => row?.id)).size !== data.length ||
    data.some((row) => !row?.id || row.category !== category || (itemId && itemId !== row.id))
  )
    return unavailable();
  return page(
    data.map((row) => pick(row, columns)),
    offset,
    new Date().toISOString(),
  );
}

export async function submitPartRequest(
  db: AgentDatabase,
  principal: AgentPrincipal,
  body: unknown,
  requestKey: unknown,
) {
  const input = object(body, ['branchId', 'items']);
  const { branchId } = await applicationActor(db, principal, 'parts:write', input.branchId);
  if (!Array.isArray(input.items) || !input.items.length || input.items.length > 50) {
    throw new AgentApiError(400, 'INVALID_ITEMS', 'Supply 1 to 50 distinct parts.');
  }
  const items = input.items.map((entry: unknown) => {
    const item = object(entry, ['itemId', 'quantity']);
    if (!Number.isSafeInteger(item.quantity) || item.quantity < 1 || item.quantity > 10000) {
      throw new AgentApiError(400, 'INVALID_QUANTITY', 'Quantity must be an integer from 1 to 10000.');
    }
    return { itemId: id(item.itemId, 'itemId'), requestedQty: item.quantity, confirmedQty: 0 };
  });
  const ids = items.map((item) => item.itemId);
  if (new Set(ids).size !== ids.length)
    throw new AgentApiError(400, 'DUPLICATE_ITEM', 'Each part can appear once.');
  const requested = (entries: Row[]) => entries.map((item) => [item.itemId, item.requestedQty]);
  return submitApplication(
    db,
    principal,
    'PART',
    requestKey,
    { fromBranchId: branchId, toBranchId: 'main', type: 'Part', status: 'Pending', items },
    (row) => same(requested(row.items), requested(items)),
    () => requireCatalogueItems(db, ids, 'Part'),
  );
}
