import { AgentApiError } from './agentTypes';

type Row = Record<string, any>;
const TYPES = ['Material', 'Part', 'Certificate', 'Account', 'Exam'];
const plain = (value: unknown): value is Row =>
  Boolean(value) &&
  typeof value === 'object' &&
  !Array.isArray(value) &&
  [Object.prototype, null].includes(Object.getPrototypeOf(value));
const fail = (status: number, code: string, message: string): never => {
  throw new AgentApiError(status, code, message);
};
const validId = (value: unknown) =>
  typeof value === 'string' &&
  Boolean(value.trim()) &&
  value.length <= 200 &&
  !/[\u0000-\u001f\u007f]/.test(value);

function initialItems(row: Row): boolean {
  if (!Array.isArray(row.items) || row.items.length === 0) return false;
  return row.items.every((item: unknown) => {
    if (
      !plain(item) ||
      !validId(item.itemId) ||
      !Number.isSafeInteger(item.requestedQty) ||
      item.requestedQty <= 0
    )
      return false;
    if (item.isPhysical != null && typeof item.isPhysical !== 'boolean') return false;
    if (item.isNonStock != null && typeof item.isNonStock !== 'boolean') return false;
    const confirmed = item.confirmedQty ?? 0;
    // Existing Exam submissions begin with one requested AND one confirmed.
    // Other nonzero confirmations may be partial or rolled back: leave them in Portal.
    return confirmed === 0 || (row.type === 'Exam' && item.requestedQty === 1 && confirmed === 1);
  });
}

/** Available domain transitions only. Authentication, Master permission, branch
 * ownership, full-row version checks and database confirmation belong to caller. */
export function branchActions(row: Row): string[] {
  return plain(row) && TYPES.includes(row.type) && row.status === 'Pending' && initialItems(row)
    ? ['approve']
    : [];
}

/** Pure full approval. No split, stock, payment, fulfilment or credential mutation.
 * Preserve all stored item metadata internally; never return this patch as a DTO. */
export function branchPatch(row: Row, body: unknown): Row {
  if (
    !plain(body) ||
    Object.keys(body).some((key) => !['action', 'referenceId'].includes(key)) ||
    body.action !== 'approve'
  ) {
    return fail(
      400,
      'INVALID_DECISION',
      'Only a full approve decision with an optional referenceId is supported.',
    );
  }
  if (!branchActions(row).includes('approve'))
    return fail(
      409,
      'APPROVAL_NOT_AVAILABLE',
      'Only an untouched pending application can be approved. Review other states in Portal.',
    );
  let reference: string | undefined;
  if (body.referenceId !== undefined) {
    if (
      typeof body.referenceId !== 'string' ||
      !body.referenceId.trim() ||
      body.referenceId.length > 200 ||
      /[\u0000-\u001f\u007f]/.test(body.referenceId)
    )
      return fail(400, 'INVALID_REFERENCE', 'referenceId must contain 1 to 200 printable characters.');
    reference = body.referenceId.trim();
  }
  const electronic = row.type === 'Certificate' && row.items.every((item: Row) => item.isPhysical !== true);
  if (!electronic && !reference)
    return fail(
      400,
      'REFERENCE_REQUIRED',
      'A reference/invoice number is required for this application. Only entirely electronic certificates are exempt.',
    );
  return {
    status: 'Pending Payment',
    items: row.items.map((item: Row) => ({ ...structuredClone(item), confirmedQty: item.requestedQty })),
    ...(reference === undefined ? {} : { referenceId: reference }),
  };
}

const ITEM_FIELDS: Record<string, readonly string[]> = {
  Material: ['itemId', 'requestedQty', 'confirmedQty', 'customName', 'isNonStock', 'courseName', 'expectedDate'],
  Part: ['itemId', 'requestedQty', 'confirmedQty', 'customName', 'isNonStock'],
  Certificate: [
    'itemId',
    'requestedQty',
    'confirmedQty',
    'studentName',
    'courseName',
    'metaDate',
    'expectedDate',
    'isPhysical',
  ],
  Account: ['itemId', 'requestedQty', 'confirmedQty', 'studentName', 'courseName', 'metaDate', 'expectedDate'],
  Exam: [
    'itemId',
    'requestedQty',
    'confirmedQty',
    'studentName',
    'courseName',
    'metaDate',
    'expectedDate',
    'examDate',
    'examTime',
  ],
};

/** Queue DTO: omit login identifiers/passwords, birth dates, contact details and
 * arbitrary nested data even when a legacy application contains those fields. */
export function projectBranchItems(row: Row): Row[] {
  if (!plain(row) || !TYPES.includes(row.type) || !Array.isArray(row.items))
    return fail(503, 'APPLICATION_DATA_INVALID', 'Application items could not be confirmed.');
  return row.items.map((item: unknown) => {
    if (!plain(item)) return fail(503, 'APPLICATION_DATA_INVALID', 'Application items could not be confirmed.');
    const safe: Row = {};
    for (const field of ITEM_FIELDS[row.type]) {
      if (!Object.hasOwn(item, field)) continue;
      const value = item[field];
      if (
        (value !== null && !['string', 'number', 'boolean'].includes(typeof value)) ||
        (typeof value === 'number' && !Number.isFinite(value))
      )
        return fail(503, 'APPLICATION_DATA_INVALID', 'An application field has an unexpected format.');
      safe[field] = value;
    }
    return safe;
  });
}

export const branchDecisions = [
  {
    type: 'object',
    additionalProperties: false,
    required: ['action'],
    properties: {
      action: {
        type: 'string',
        enum: ['approve'],
        description: 'Approve all requested quantities once, from Pending to Pending Payment only.',
      },
      referenceId: {
        type: 'string',
        minLength: 1,
        maxLength: 200,
        description:
          'Required for Material, Part, Account, Exam and physical/mixed Certificate applications. Optional only for all-electronic Certificates.',
      },
    },
    description:
      'Master-only authorization is enforced by the approval endpoint. No partial approval, payment confirmation, shipment, stock movement or credential provisioning.',
  },
];
