import { AgentApiError, type AgentDatabase, type AgentPrincipal } from './agentTypes';
import { applicationActor, listApplications, listCatalogue, submitApplication } from './agentApplications';
import { object, date, requireCatalogueItems } from './agentWrites';

type Row = Record<string, any>;
const fail = (status: number, code: string, message: string): never => {
  throw new AgentApiError(status, code, message);
};
function text(value: unknown, name: string, max: number): string {
  if (typeof value !== 'string' || !value.trim() || value.length > max || /[\u0000-\u001f\u007f]/.test(value))
    return fail(400, 'INVALID_FIELD', `${name} is invalid.`);
  return value;
}
function requested(row: Row) {
  return {
    itemId: row.itemId,
    requestedQty: row.requestedQty,
    studentName: row.studentName,
    metaDate: row.metaDate,
    expectedDate: row.expectedDate,
  };
}
function projection(row: Row) {
  if (
    !Array.isArray(row.items) ||
    row.items.some(
      (item: Row) =>
        !item ||
        typeof item !== 'object' ||
        Array.isArray(item) ||
        typeof item.itemId !== 'string' ||
        !['studentName', 'metaDate', 'expectedDate', 'accountUser'].every(
          (key) => item[key] == null || typeof item[key] === 'string',
        ) ||
        !['requestedQty', 'confirmedQty'].every(
          (key) =>
            item[key] == null ||
            (typeof item[key] === 'number' && Number.isFinite(item[key])) ||
            (typeof item[key] === 'string' && /^\d+(?:\.\d+)?$/.test(item[key])),
        ),
    )
  )
    return fail(503, 'DATABASE_UNAVAILABLE', 'Account request items could not be confirmed.');
  return {
    id: row.id,
    type: row.type,
    status: row.status,
    branchId: row.fromBranchId,
    toBranchId: row.toBranchId,
    createdAt: row.createdAt,
    shippedAt: row.shippedAt ?? null,
    items: row.items.map((item: Row) => ({
      itemId: item.itemId,
      studentName: item.studentName ?? null,
      accountLoginId:
        typeof item.accountUser === 'string' && item.accountUser.trim() ? item.accountUser.trim() : null,
      requestedQty: item.requestedQty,
      confirmedQty: item.confirmedQty ?? null,
      effectiveDate: item.metaDate ?? null,
      expectedDate: item.expectedDate ?? null,
    })),
  };
}

/** Programming-account requests only. Fulfilment, credentials, payment and stock remain in Portal. */
export function createAgentAccounts(db: AgentDatabase, principal: AgentPrincipal) {
  return {
    catalog: (query: Record<string, unknown> = {}) =>
      listCatalogue(db, principal, 'accounts:read', query, 'Account'),
    accounts: (query: Record<string, unknown> = {}) =>
      listApplications(db, principal, 'accounts:read', query, ['Account'], projection),
    async submitAccountRequest(body: unknown, key: unknown) {
      const input = object(body, ['branchId', 'items']);
      if (typeof key !== 'string' || !/^[A-Za-z0-9_-]{16,128}$/.test(key))
        return fail(
          400,
          'IDEMPOTENCY_KEY_REQUIRED',
          'A 16–128 character Idempotency-Key is required (letters, numbers, _ or -).',
        );
      if (!Array.isArray(input.items) || input.items.length < 1 || input.items.length > 50)
        return fail(400, 'INVALID_ITEMS', 'Provide between 1 and 50 account request items.');
      const items = input.items.map((value: unknown) => {
        const item = object(value, ['itemId', 'studentName', 'quantity', 'effectiveDate', 'expectedDate']);
        const quantity = item.quantity ?? 1;
        if (!Number.isSafeInteger(quantity) || quantity < 1 || quantity > 10_000)
          return fail(400, 'INVALID_QUANTITY', 'quantity must be an integer from 1 to 10000.');
        return {
          itemId: text(item.itemId, 'itemId', 100),
          studentName: text(item.studentName, 'studentName', 200).trim(),
          requestedQty: quantity,
          confirmedQty: 0,
          metaDate: date(item.effectiveDate, 'effectiveDate'),
          expectedDate: date(item.expectedDate, 'expectedDate'),
          isPhysical: false,
        };
      });
      const actor = await applicationActor(db, principal, 'accounts:write', input.branchId);
      // The existing Portal sends Account requests to HQ, including HQ's own requests.
      const payload = {
        type: 'Account',
        status: 'Pending',
        fromBranchId: actor.branchId,
        toBranchId: 'main',
        items,
      };
      return submitApplication(
        db,
        principal,
        'ACCOUNT',
        key,
        payload,
        (row) =>
          Array.isArray(row.items) &&
          row.items.length === items.length &&
          row.items.every(
            (item: Row, index: number) =>
              item && JSON.stringify(requested(item)) === JSON.stringify(requested(items[index])),
          ),
        () =>
          requireCatalogueItems(
            db,
            items.map((item) => item.itemId),
            'Account',
          ),
      );
    },
  };
}
