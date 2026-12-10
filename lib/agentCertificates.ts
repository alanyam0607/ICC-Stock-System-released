import { AgentApiError, type AgentDatabase, type AgentPrincipal } from './agentTypes';
import { applicationActor, listApplications, listCatalogue, submitApplication } from './agentApplications';
import { id, key, object, same, date, requireCatalogueItems } from './agentWrites';

type Row = Record<string, any>;
const fail = (status: number, code: string, message: string): never => {
  throw new AgentApiError(status, code, message);
};
function studentName(value: unknown): string {
  if (typeof value !== 'string' || !value.trim() || value.length > 200 || /[\u0000-\u001f\u007f]/.test(value))
    return fail(400, 'INVALID_STUDENT_NAME', 'Provide a student name of 1 to 200 characters.');
  return value.trim();
}
function requested(item: Row) {
  return {
    itemId: item.itemId,
    studentName: item.studentName,
    requestedQty: item.requestedQty,
    metaDate: item.metaDate,
    expectedDate: item.expectedDate,
    isPhysical: item.isPhysical,
  };
}
function safeItem(item: Row) {
  const result: Row = {
    itemId: item.itemId,
    studentName: item.studentName ?? null,
    requestedQty: item.requestedQty,
    confirmedQty: item.confirmedQty ?? null,
    completionDate: item.metaDate ?? null,
    expectedDate: item.expectedDate ?? null,
    isPhysical: item.isPhysical ?? false,
  };
  if (Object.hasOwn(item, 'accountUser') && item.accountUser !== undefined) {
    const raw = item.accountUser;
    if (raw !== null && typeof raw !== 'string') {
      return fail(503, 'DATA_UNAVAILABLE', 'Certificate application fields could not be confirmed.');
    }
    const trimmed = typeof raw === 'string' ? raw.trim() : '';
    result.accountLoginId = trimmed ? trimmed : null;
  }
  if (
    Object.values(result).some(
      (value) => value !== null && !['string', 'number', 'boolean'].includes(typeof value),
    )
  )
    return fail(503, 'DATA_UNAVAILABLE', 'Certificate application fields could not be confirmed.');
  return result;
}
function project(row: Row) {
  if (
    !Array.isArray(row.items) ||
    row.items.some((item: unknown) => !item || typeof item !== 'object' || Array.isArray(item))
  )
    return fail(503, 'DATA_UNAVAILABLE', 'Certificate application items could not be confirmed.');
  return {
    id: row.id,
    type: row.type,
    status: row.status,
    branchId: row.fromBranchId,
    toBranchId: row.toBranchId,
    createdAt: row.createdAt,
    shippedAt: row.shippedAt ?? null,
    items: row.items.map(safeItem),
  };
}

/** Pending certificate requests only. Creation never fulfils certificates, charges
 * payment, changes stock, issues credentials or starts the separate TQUK workflow. */
export function createAgentCertificates(db: AgentDatabase, principal: AgentPrincipal) {
  return {
    catalog: (query: Record<string, unknown> = {}) =>
      listCatalogue(db, principal, 'certificates:read', query, 'Certificate'),
    list: (query: Record<string, unknown> = {}) =>
      listApplications(db, principal, 'certificates:read', query, ['Certificate'], project),
    async submit(body: unknown, idempotencyKey: unknown) {
      const input = object(body, ['branchId', 'items']);
      key(idempotencyKey);
      if (!Array.isArray(input.items) || !input.items.length || input.items.length > 50)
        return fail(400, 'INVALID_ITEMS', 'Provide 1 to 50 certificate entries.');
      const items = input.items.map((entry: unknown) => {
        const item = object(entry, [
          'itemId',
          'studentName',
          'quantity',
          'completionDate',
          'expectedDate',
          'isPhysical',
        ]);
        const quantity = item.quantity === undefined ? 1 : item.quantity;
        if (!Number.isSafeInteger(quantity) || quantity < 1 || quantity > 10_000)
          return fail(400, 'INVALID_QUANTITY', 'quantity must be an integer from 1 to 10000.');
        if (item.isPhysical !== undefined && typeof item.isPhysical !== 'boolean')
          return fail(400, 'INVALID_PHYSICAL', 'isPhysical must be true or false.');
        return {
          itemId: id(item.itemId, 'itemId'),
          requestedQty: quantity,
          confirmedQty: 0,
          studentName: studentName(item.studentName),
          metaDate: date(item.completionDate, 'completionDate'),
          expectedDate: date(item.expectedDate, 'expectedDate'),
          isPhysical: item.isPhysical ?? false,
        };
      });
      // Repeated catalogue IDs for different students are valid Portal basket rows.
      const actor = await applicationActor(db, principal, 'certificates:write', input.branchId);
      return submitApplication(
        db,
        principal,
        'CERT',
        idempotencyKey,
        { fromBranchId: actor.branchId, toBranchId: 'main', type: 'Certificate', status: 'Pending', items },
        (row) =>
          Array.isArray(row.items) &&
          row.items.every((item: unknown) => item && typeof item === 'object' && !Array.isArray(item)) &&
          same(row.items.map(requested), items.map(requested)),
        () => requireCatalogueItems(db, [...new Set(items.map((item) => item.itemId))], 'Certificate'),
      );
    },
  };
}
