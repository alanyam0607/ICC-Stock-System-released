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

const credentialPresent = (value: unknown) => typeof value === 'string' && Boolean(value.trim());
const accountItems = (row: Row) =>
  Array.isArray(row.items) &&
  row.items.length > 0 &&
  row.items.every(
    (item: unknown) =>
      plain(item) &&
      validId(item.itemId) &&
      [item.accountUser, item.accountPass].every((value) => value == null || typeof value === 'string'),
  );

/** These extra actions require a currently verified head-office Master in the caller and SQL. */
export const applicationCompletionActions = ['confirm_payment', 'fill_credentials', 'distribute', 'ship'] as const;
export const isApplicationCompletionAction = (
  action: unknown,
): action is (typeof applicationCompletionActions)[number] =>
  typeof action === 'string' &&
  applicationCompletionActions.includes(action as (typeof applicationCompletionActions)[number]);

function credentialPatch(row: Row, body: Row): Row {
  if (
    Object.keys(body).some((key) => !['action', 'items'].includes(key)) ||
    !Array.isArray(body.items) ||
    body.items.length < 1 ||
    body.items.length > 100
  )
    return fail(400, 'INVALID_CREDENTIALS', 'Provide 1 to 100 indexed credential entries only.');
  const seen = new Set<number>();
  const items = body.items.map((entry: unknown) => {
    if (
      !plain(entry) ||
      Object.keys(entry).some((key) => !['index', 'username', 'password'].includes(key)) ||
      !Number.isSafeInteger(entry.index) ||
      entry.index < 0 ||
      entry.index >= row.items.length ||
      seen.has(entry.index) ||
      (!Object.hasOwn(entry, 'username') && !Object.hasOwn(entry, 'password'))
    )
      return fail(
        400,
        'INVALID_CREDENTIALS',
        'Each valid item index must occur once and include a credential field.',
      );
    seen.add(entry.index);
    const current = row.items[entry.index];
    const patch: Row = { index: entry.index };
    let fillsMissing = false;
    for (const [client, stored] of [
      ['username', 'accountUser'],
      ['password', 'accountPass'],
    ]) {
      if (!Object.hasOwn(entry, client)) continue;
      const value = entry[client];
      if (
        typeof value !== 'string' ||
        !value ||
        value.length > 200 ||
        value !== value.trim() ||
        /[\u0000-\u001f\u007f]/.test(value)
      )
        return fail(
          400,
          'INVALID_CREDENTIALS',
          'Credentials require 1 to 200 characters without control characters or surrounding whitespace.',
        );
      if (credentialPresent(current[stored])) {
        return fail(
          409,
          'CREDENTIALS_ALREADY_SET',
          'Omit every existing credential field. Existing values cannot be compared or replaced through this API.',
        );
      } else {
        patch[stored] = value;
        fillsMissing = true;
      }
    }
    if (!fillsMissing)
      return fail(409, 'CREDENTIALS_ALREADY_SET', 'Each selected student must have a missing credential to fill.');
    if (
      !credentialPresent(patch.accountUser ?? current.accountUser) ||
      !credentialPresent(patch.accountPass ?? current.accountPass)
    )
      return fail(
        400,
        'INCOMPLETE_CREDENTIALS',
        'Each selected student must have both a username and password after filling.',
      );
    return patch;
  });
  return { status: row.status, items };
}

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
  if (!plain(row) || !TYPES.includes(row.type)) return [];
  if (row.status === 'Pending' && initialItems(row)) return ['approve'];
  if (
    row.status === 'Pending Payment' &&
    Array.isArray(row.items) &&
    row.items.length > 0 &&
    row.items.every(plain)
  )
    return ['confirm_payment'];
  if (row.type === 'Account' && row.status === 'Partially Confirmed' && accountItems(row)) {
    const complete = row.items.every(
      (item: Row) => credentialPresent(item.accountUser) && credentialPresent(item.accountPass),
    );
    return complete ? ['distribute'] : ['fill_credentials'];
  }
  if (
    (row.type === 'Certificate' || row.type === 'Exam') &&
    row.status === 'Partially Confirmed' &&
    Array.isArray(row.items) &&
    row.items.length > 0 &&
    row.items.every((item: unknown) => plain(item) && validId(item.itemId))
  ) {
    return ['distribute'];
  }
  if (
    (row.type === 'Material' || row.type === 'Part') &&
    row.status === 'Partially Confirmed' &&
    Array.isArray(row.items) &&
    row.items.length > 0 &&
    row.items.every((item: unknown) => plain(item) && validId(item.itemId))
  ) {
    return ['ship'];
  }
  return [];
}

/** Pure application patches. Approval preserves item metadata internally, payment
 * changes only status, and credential filling returns only explicit missing fields.
 * No split, stock, shipment or distribution. Never return patches as public DTOs. */
export function branchPatch(row: Row, body: unknown): Row {
  if (plain(body) && isApplicationCompletionAction(body.action)) {
    if (body.action === 'distribute') {
      if (Object.keys(body).length !== 1)
        return fail(400, 'INVALID_DECISION', 'Distribution accepts only the action field.');
      if (!['Account', 'Certificate', 'Exam'].includes(row.type) || row.status !== 'Partially Confirmed')
        return fail(
          409,
          'ACCOUNT_DISTRIBUTION_UNAVAILABLE',
          'Distribution requires a Partially Confirmed Account, Certificate or Exam application.',
        );
      if (!branchActions(row).includes('distribute'))
        return fail(
          422,
          'ACCOUNT_CREDENTIALS_INCOMPLETE',
          'Every account item must have a stored username and password before distribution.',
        );
      return { status: 'Shipped' };
    }
    if (body.action === 'ship') {
      if (Object.keys(body).some((key) => !['action', 'trackingNumber'].includes(key)))
        return fail(400, 'INVALID_DECISION', 'Shipment accepts only action and optional trackingNumber.');
      if (!['Material', 'Part'].includes(row.type) || !branchActions(row).includes('ship'))
        return fail(409, 'SHIP_UNAVAILABLE', 'Shipment requires a Partially Confirmed Material or Part application.');
      let trackingNumber: string | undefined;
      if (body.trackingNumber !== undefined) {
        if (
          typeof body.trackingNumber !== 'string' ||
          !body.trackingNumber.trim() ||
          body.trackingNumber.trim().length > 100 ||
          /[\u0000-\u001f\u007f]/.test(body.trackingNumber)
        )
          return fail(400, 'INVALID_TRACKING', 'trackingNumber must be 1 to 100 printable characters.');
        trackingNumber = body.trackingNumber.trim();
      }
      return {
        status: 'Shipped',
        ...(trackingNumber === undefined ? {} : { trackingNumber }),
      };
    }
    if (!branchActions(row).includes(body.action))
      return fail(409, 'APPROVAL_NOT_AVAILABLE', 'The requested action is no longer available for this record.');
    if (body.action === 'fill_credentials') return credentialPatch(row, body);
    if (Object.keys(body).length !== 1)
      return fail(400, 'INVALID_DECISION', 'Payment confirmation accepts only the action field.');
    return { status: 'Partially Confirmed' };
  }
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

const readAccountLoginId = (item: Row): { present: boolean; value: string | null } => {
  if (!Object.hasOwn(item, 'accountUser') || item.accountUser === undefined) {
    return { present: false, value: null };
  }
  const raw = item.accountUser;
  if (raw === null) return { present: true, value: null };
  if (typeof raw !== 'string') {
    return fail(503, 'APPLICATION_DATA_INVALID', 'An application field has an unexpected format.');
  }
  const trimmed = raw.trim();
  return { present: true, value: trimmed ? trimmed : null };
};

/** Queue DTO: project type-specific safe fields including accountLoginId from
 * the application form. Never expose passwords, birth dates, contact details or
 * arbitrary nested data even when a legacy application contains those fields. */
export function projectBranchItems(row: Row): Row[] {
  if (!plain(row) || !TYPES.includes(row.type) || !Array.isArray(row.items))
    return fail(503, 'APPLICATION_DATA_INVALID', 'Application items could not be confirmed.');
  return row.items.map((item: unknown, index: number) => {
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
    if (row.type === 'Exam' || row.type === 'Account' || row.type === 'Certificate') {
      const login = readAccountLoginId(item);
      if (row.type === 'Exam' || row.type === 'Account' || login.present) {
        safe.accountLoginId = login.value;
      }
    }
    if (row.type === 'Account') {
      safe.index = index;
      safe.hasAccountUser = credentialPresent(item.accountUser);
      safe.hasAccountPass = credentialPresent(item.accountPass);
      safe.credentialsComplete = safe.hasAccountUser && safe.hasAccountPass;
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
      'Master-only authorization is enforced by the approval endpoint. This action approves the whole batch only and does not confirm payment or fulfil the request.',
  },
  {
    type: 'object',
    additionalProperties: false,
    required: ['action'],
    properties: { action: { type: 'string', enum: ['confirm_payment'] } },
    description:
      'Head-office Master only. Explicitly confirm received payment for Pending Payment. Material, Part, Certificate, Account and Exam become Partially Confirmed. TQUK becomes Confirmed. No stock movement, shipment, distribution or credential generation.',
  },
  {
    type: 'object',
    additionalProperties: false,
    required: ['action', 'items'],
    properties: {
      action: { type: 'string', enum: ['fill_credentials'] },
      items: {
        type: 'array',
        minItems: 1,
        maxItems: 100,
        items: {
          type: 'object',
          additionalProperties: false,
          required: ['index'],
          anyOf: [{ required: ['username'] }, { required: ['password'] }],
          properties: {
            index: { type: 'integer', minimum: 0 },
            username: { type: 'string', minLength: 1, maxLength: 200, writeOnly: true },
            password: { type: 'string', minLength: 1, maxLength: 200, writeOnly: true },
          },
        },
      },
    },
    description:
      'Head-office Master only. Account applications at Partially Confirmed. Choose any subset of zero-based item indices. Each entry must fill at least one currently missing field and leave a complete pair. Omit all already-filled fields. Supplying an existing field is rejected without comparing its value, even when it matches. No leading/trailing whitespace or control characters. Stores only supplied missing credentials, without sending or distributing accounts, generating defaults, or changing status. Passwords never appear in list responses or receipts, and submitted credentials never appear in decision receipts.',
  },
  {
    type: 'object',
    additionalProperties: false,
    required: ['action'],
    properties: { action: { type: 'string', enum: ['distribute'] } },
    description:
      'Head-office Master only. Dispatches a Partially Confirmed Account (requires credentialsComplete on every item), Certificate or Exam application into Pending distribution_records for the requesting branch and marks the application Shipped in one audited transaction. Branch handover to students is separate.',
  },
  {
    type: 'object',
    additionalProperties: false,
    required: ['action'],
    properties: {
      action: { type: 'string', enum: ['ship'] },
      trackingNumber: { type: 'string', minLength: 1, maxLength: 100 },
    },
    description:
      'Head-office Master only. Ships a Partially Confirmed Material or Part application (marking status Shipped with optional trackingNumber). For Material applications, physical stock items are atomically transferred from the supplier branch to the requesting branch with Transfer Out / Transfer In ledger movements.',
  },
];
