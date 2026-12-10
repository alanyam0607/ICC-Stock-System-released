import { AgentApiError, requireAgentScope, type AgentDatabase, type AgentPrincipal } from './agentTypes';
import { applicationCreatedAt, choices, dates, params, text, type AgentPage } from './agentData';

type Row = Record<string, any>;
type Query = Record<string, unknown>;
const SCOPE = 'stock-ledger:read';
const COLUMNS = 'id,date,branch_id,item_id,type,change,result_qty';
const ITEM_COLUMNS = 'id,name,sku,category';
const TYPES = ['Distribution', 'Recovery', 'Restock', 'Sale', 'Stocktake', 'Transfer In', 'Transfer Out'];
const DAY = 86_400_000;
const MAX_CURSOR = 10_000;
const fail = (status: number, code: string, message: string): never => {
  throw new AgentApiError(status, code, message);
};
const denied = (): never =>
  fail(
    403,
    'STOCK_LEDGER_HOME_REQUIRED',
    'A personal Master or administrator key with an exact current home-branch grant is required.',
  );
const unavailable = (): never =>
  fail(503, 'STOCK_LEDGER_UNAVAILABLE', 'The complete requested stock ledger page could not be confirmed.');
const validId = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length > 0 &&
  value.length <= 200 &&
  value.trim() === value &&
  value !== '*' &&
  !/[\u0000-\u001f\u007f]/.test(value);
const plain = (value: unknown): value is Row =>
  Boolean(value) &&
  typeof value === 'object' &&
  !Array.isArray(value) &&
  [Object.prototype, null].includes(Object.getPrototypeOf(value));

async function rows(builder: any, signal: AbortSignal): Promise<Row[]> {
  if (signal.aborted) return unavailable();
  let response: any;
  try {
    response = await builder.abortSignal(signal);
  } catch {
    return unavailable();
  }
  if (signal.aborted || response?.error || !Array.isArray(response?.data)) return unavailable();
  return response.data;
}
function dateFilter(range: NonNullable<ReturnType<typeof dates>>): string {
  const months = new Set<string>();
  for (
    let stamp = Date.parse(`${range.from}T00:00:00Z`);
    stamp <= Date.parse(`${range.to}T00:00:00Z`);
    stamp += DAY
  ) {
    const day = new Date(stamp).toISOString();
    months.add(`${day.slice(5, 7)}/${day.slice(0, 4)}`);
  }
  // SQL bounds candidates to the requested months/days. Exact instants are
  // checked below, so UTC dates around Hong Kong midnight are never omitted.
  const isoFrom = new Date(Date.parse(`${range.from}T00:00:00Z`) - DAY).toISOString().slice(0, 10);
  const isoTo = new Date(Date.parse(`${range.to}T00:00:00Z`) + 2 * DAY).toISOString().slice(0, 10);
  const localEnd = new Date(Date.parse(`${range.to}T00:00:00Z`) + DAY).toISOString().slice(0, 10);
  return [
    `and(date.gte.${isoFrom}T00:00:00,date.lt.${isoTo}T00:00:00)`,
    `and(date.gte.${JSON.stringify(`${range.from} 00:00`)},date.lt.${JSON.stringify(`${localEnd} 00:00`)})`,
    ...[...months].map((month) => `date.like.${JSON.stringify(`*/${month} *`)}`),
  ].join(',');
}

/** Personal, home-branch only and on demand. No notes, operators, customers or counterpart references are read. */
export async function readStockLedger(
  db: AgentDatabase,
  principal: AgentPrincipal,
  input: Query = {},
): Promise<AgentPage> {
  requireAgentScope(principal, SCOPE);
  if (!plain(input)) return fail(400, 'INVALID_QUERY', 'Query must contain only supported stock ledger filters.');
  const { limit, offset } = params(input, ['movementId', 'itemId', 'branchId', 'type', 'fromDate', 'toDate']);
  const movementId = text(input, 'movementId'),
    itemId = text(input, 'itemId'),
    requestedBranch = text(input, 'branchId');
  for (const value of [movementId, itemId, requestedBranch])
    if (value !== undefined && !validId(value))
      return fail(400, 'INVALID_QUERY', 'Identifiers must be exact record IDs.');
  const range = dates(input, movementId),
    type = choices(input, 'type', TYPES);
  if (!validId(principal.ownerId) || (principal.ownerRole !== 'master' && principal.ownerRole !== 'admin'))
    return denied();
  const grant = principal.scopeGrants?.[SCOPE];
  if (
    !grant ||
    !Array.isArray(grant.branchIds) ||
    grant.branchIds.length !== 1 ||
    !validId(grant.branchIds[0]) ||
    !Array.isArray(grant.userIds) ||
    grant.userIds.length !== 1 ||
    grant.userIds[0] !== principal.ownerId
  )
    return denied();
  const signal = AbortSignal.timeout(10_000);
  async function owner() {
    const found = await rows(
      db.from('users').select('id,role,branchId').eq('id', principal.ownerId).limit(2),
      signal,
    );
    if (found.length !== 1 || !plain(found[0]) || found[0].id !== principal.ownerId || !validId(found[0].branchId))
      return denied();
    if (found[0].role !== principal.ownerRole || found[0].branchId !== grant!.branchIds[0]) return denied();
    return found[0];
  }
  const user = await owner(),
    home: string = user.branchId;
  if (requestedBranch !== undefined && requestedBranch !== home) return denied();
  const asOf = new Date().toISOString(),
    selected: Row[] = [],
    seen = new Set<string>();
  const filter = range ? dateFilter(range) : null;
  let cursor = offset,
    ended = false;
  while (selected.length < limit) {
    if (cursor >= MAX_CURSOR)
      return fail(
        400,
        'STOCK_LEDGER_WINDOW_EXCEEDED',
        'Narrow the movement, item or date range; the ledger was not truncated.',
      );
    const count = Math.min(100, MAX_CURSOR - cursor);
    let query = db.from('stock_movements').select(COLUMNS).eq('branch_id', home);
    if (movementId !== undefined) query = query.eq('id', movementId);
    if (itemId !== undefined) query = query.eq('item_id', itemId);
    if (type !== undefined) query = query.eq('type', type);
    if (filter) query = query.or(filter);
    // Stable TEXT-date/id ordering; cursor counts all SQL candidates, including
    // legacy dates rejected by the exact HK range. Never treat a short cap as EOF.
    const batch = await rows(
      query
        .order('date', { ascending: true })
        .order('id', { ascending: true })
        .range(cursor, cursor + count - 1),
      signal,
    );
    if (batch.length > count) return unavailable();
    if (!batch.length) {
      ended = true;
      break;
    }
    const times = new Map<string, number>();
    // Validate the entire returned batch, even the tail beyond this output page.
    for (const row of batch) {
      if (
        !plain(row) ||
        !validId(row.id) ||
        !validId(row.item_id) ||
        seen.has(row.id) ||
        times.has(row.id) ||
        row.branch_id !== home ||
        (movementId !== undefined && row.id !== movementId) ||
        (itemId !== undefined && row.item_id !== itemId) ||
        (type !== undefined && row.type !== type) ||
        !TYPES.includes(row.type) ||
        !Number.isSafeInteger(row.change) ||
        !Number.isSafeInteger(row.result_qty)
      )
        return unavailable();
      const time = applicationCreatedAt(row.date);
      if (!Number.isFinite(time)) return unavailable();
      times.set(row.id, time);
    }
    for (const row of batch) {
      const time = times.get(row.id)!;
      seen.add(row.id);
      cursor++;
      if (range && (time < Date.parse(range.start) || time >= Date.parse(range.end))) continue;
      selected.push({
        id: row.id,
        date: new Date(time).toISOString(),
        branchId: home,
        itemId: row.item_id,
        type: row.type,
        change: row.change,
        resultQty: row.result_qty,
      });
      if (selected.length === limit) break;
    }
  }
  const wanted = [...new Set(selected.map((row) => row.itemId))],
    catalogue = new Map<string, Row>();
  let itemOffset = 0;
  while (wanted.length && catalogue.size < wanted.length) {
    const found = await rows(
      db
        .from('inventory_items')
        .select(ITEM_COLUMNS)
        .in('id', wanted)
        .order('id', { ascending: true })
        .range(itemOffset, itemOffset + wanted.length - 1),
      signal,
    );
    if (found.length > wanted.length) return unavailable();
    if (!found.length) break;
    for (const item of found) {
      if (
        !plain(item) ||
        !wanted.includes(item.id) ||
        catalogue.has(item.id) ||
        (item.name != null && typeof item.name !== 'string') ||
        (item.sku != null && typeof item.sku !== 'string') ||
        (item.category != null && typeof item.category !== 'string')
      )
        return unavailable();
      catalogue.set(item.id, {
        id: item.id,
        name: item.name ?? null,
        sku: item.sku?.split(':::')[0] ?? null,
        category: item.category ?? null,
      });
    }
    itemOffset += found.length;
  }
  // A role/branch change during pagination cannot publish the previous school's page.
  const current = await owner();
  if (current.role !== user.role || current.branchId !== home) return denied();
  return {
    data: selected.map((row) => ({ ...row, item: catalogue.get(row.itemId) ?? null })),
    nextOffset: ended ? null : cursor,
    asOf,
  };
}

const MASTER_SCOPE = 'stock-ledger-all:read';

/** Master-only all-branch & warehouse stock ledger read. Excludes operator and free-text customer notes. */
export async function readMasterStockLedger(
  db: AgentDatabase,
  principal: AgentPrincipal,
  input: Query = {},
): Promise<AgentPage> {
  requireAgentScope(principal, MASTER_SCOPE);
  if (!plain(input)) return fail(400, 'INVALID_QUERY', 'Query must contain only supported stock ledger filters.');
  const { limit, offset } = params(input, ['movementId', 'itemId', 'branchId', 'type', 'fromDate', 'toDate']);
  const movementId = text(input, 'movementId'),
    itemId = text(input, 'itemId'),
    requestedBranch = text(input, 'branchId');
  for (const value of [movementId, itemId, requestedBranch])
    if (value !== undefined && !validId(value))
      return fail(400, 'INVALID_QUERY', 'Identifiers must be exact record IDs.');
  const range = dates(input, movementId),
    type = choices(input, 'type', TYPES);
  const grant = principal.scopeGrants?.[MASTER_SCOPE];
  if (
    !validId(principal.ownerId) ||
    principal.ownerRole !== 'master' ||
    !grant ||
    !Array.isArray(grant.branchIds) ||
    !grant.branchIds.includes('*') ||
    !Array.isArray(grant.userIds) ||
    !grant.userIds.includes('*')
  ) {
    return fail(
      403,
      'MASTER_REQUIRED',
      'An active personal Master key with the global stock-ledger-all:read grant is required.',
    );
  }
  const signal = AbortSignal.timeout(10_000);
  async function verifyMaster() {
    const found = await rows(
      db.from('users').select('id,role,branchId').eq('id', principal.ownerId).limit(2),
      signal,
    );
    if (found.length !== 1 || !plain(found[0]) || found[0].id !== principal.ownerId || found[0].role !== 'master') {
      return fail(403, 'MASTER_REQUIRED', 'Current Master account verification is required.');
    }
    return found[0];
  }
  await verifyMaster();
  const asOf = new Date().toISOString(),
    selected: Row[] = [],
    seen = new Set<string>();
  const filter = range ? dateFilter(range) : null;
  let cursor = offset,
    ended = false;
  while (selected.length < limit) {
    if (cursor >= MAX_CURSOR)
      return fail(
        400,
        'STOCK_LEDGER_WINDOW_EXCEEDED',
        'Narrow the branch, movement, item or date range; the ledger was not truncated.',
      );
    const count = Math.min(100, MAX_CURSOR - cursor);
    let query = db.from('stock_movements').select(COLUMNS);
    if (requestedBranch !== undefined) query = query.eq('branch_id', requestedBranch);
    if (movementId !== undefined) query = query.eq('id', movementId);
    if (itemId !== undefined) query = query.eq('item_id', itemId);
    if (type !== undefined) query = query.eq('type', type);
    if (filter) query = query.or(filter);
    const batch = await rows(
      query
        .order('date', { ascending: true })
        .order('id', { ascending: true })
        .range(cursor, cursor + count - 1),
      signal,
    );
    if (batch.length > count) return unavailable();
    if (!batch.length) {
      ended = true;
      break;
    }
    const times = new Map<string, number>();
    for (const row of batch) {
      if (
        !plain(row) ||
        !validId(row.id) ||
        !validId(row.branch_id) ||
        !validId(row.item_id) ||
        seen.has(row.id) ||
        times.has(row.id) ||
        (requestedBranch !== undefined && row.branch_id !== requestedBranch) ||
        (movementId !== undefined && row.id !== movementId) ||
        (itemId !== undefined && row.item_id !== itemId) ||
        (type !== undefined && row.type !== type) ||
        !TYPES.includes(row.type) ||
        !Number.isSafeInteger(row.change) ||
        !Number.isSafeInteger(row.result_qty)
      )
        return unavailable();
      const time = applicationCreatedAt(row.date);
      if (!Number.isFinite(time)) return unavailable();
      times.set(row.id, time);
    }
    for (const row of batch) {
      const time = times.get(row.id)!;
      seen.add(row.id);
      cursor++;
      if (range && (time < Date.parse(range.start) || time >= Date.parse(range.end))) continue;
      selected.push({
        id: row.id,
        date: new Date(time).toISOString(),
        branchId: row.branch_id,
        itemId: row.item_id,
        type: row.type,
        change: row.change,
        resultQty: row.result_qty,
      });
      if (selected.length === limit) break;
    }
  }
  const wanted = [...new Set(selected.map((row) => row.itemId))],
    catalogue = new Map<string, Row>();
  let itemOffset = 0;
  while (wanted.length && catalogue.size < wanted.length) {
    const found = await rows(
      db
        .from('inventory_items')
        .select(ITEM_COLUMNS)
        .in('id', wanted)
        .order('id', { ascending: true })
        .range(itemOffset, itemOffset + wanted.length - 1),
      signal,
    );
    if (found.length > wanted.length) return unavailable();
    if (!found.length) break;
    for (const item of found) {
      if (
        !plain(item) ||
        !wanted.includes(item.id) ||
        catalogue.has(item.id) ||
        (item.name != null && typeof item.name !== 'string') ||
        (item.sku != null && typeof item.sku !== 'string') ||
        (item.category != null && typeof item.category !== 'string')
      )
        return unavailable();
      catalogue.set(item.id, {
        id: item.id,
        name: item.name ?? null,
        sku: item.sku?.split(':::')[0] ?? null,
        category: item.category ?? null,
      });
    }
    itemOffset += found.length;
  }
  await verifyMaster();
  return {
    data: selected.map((row) => ({ ...row, item: catalogue.get(row.itemId) ?? null })),
    nextOffset: ended ? null : cursor,
    asOf,
  };
}
