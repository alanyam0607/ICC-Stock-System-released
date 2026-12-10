import { AgentApiError } from './agentTypes';

type Row = Record<string, any>;
const fail = (status: number, code: string, message: string): never => {
  throw new AgentApiError(status, code, message);
};
const plain = (value: unknown): value is Row =>
  Boolean(value) &&
  typeof value === 'object' &&
  !Array.isArray(value) &&
  [Object.prototype, null].includes(Object.getPrototypeOf(value));
const validItems = (row: unknown): row is Row =>
  plain(row) && row.type === 'TQUK' && Array.isArray(row.items) && row.items.length > 0 && row.items.every(plain);
const cleanText = (value: unknown, name: string): string => {
  if (typeof value !== 'string' || !value.trim() || value.length > 200 || /[\u0000-\u001f\u007f]/.test(value)) {
    return fail(400, 'INVALID_TQUK_DECISION', `${name} must be nonempty text of at most 200 characters.`);
  }
  return value.trim();
};
function validDate(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const input = value.trim(),
    legacy = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(input);
  const iso = legacy ? `${legacy[3]}-${legacy[2].padStart(2, '0')}-${legacy[1].padStart(2, '0')}` : input;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) return false;
  const stamp = Date.parse(`${iso}T00:00:00Z`);
  return Number.isFinite(stamp) && new Date(stamp).toISOString().slice(0, 10) === iso;
}
const completionDate = (value: unknown): string => {
  if (!validDate(value))
    return fail(
      400,
      'INVALID_TQUK_DECISION',
      'expectedCompletionDate requires a valid YYYY-MM-DD or D/M/YYYY date with a four-digit year.',
    );
  return value.trim();
};
function input(value: unknown, fields: string[]): Row {
  if (!plain(value) || Object.keys(value).some((key) => !fields.includes(key)))
    return fail(400, 'INVALID_TQUK_DECISION', 'The TQUK decision contains unsupported fields.');
  return value;
}

/** Availability only. The caller must separately enforce Master authentication and exact-row CAS. */
export function tqukActions(row: unknown): string[] {
  if (!validItems(row)) return [];
  if (row.status === 'Pending') return ['complete_registration'];
  if (row.status === 'Partially Confirmed') return ['confirm_exam_order'];
  if (row.status === 'Pending Payment') return ['confirm_payment'];
  return [];
}

/** Pure minimal patches for registration completion, exam-order confirmation or
 * explicit payment confirmation. Never ship students, certificates or stock. */
export function tqukPatch(row: unknown, body: unknown): Row {
  if (!validItems(row)) return fail(409, 'TQUK_STATE_CONFLICT', 'A valid nonempty TQUK registration is required.');
  if (!plain(body) || !['complete_registration', 'confirm_exam_order', 'confirm_payment'].includes(body.action)) {
    return fail(400, 'INVALID_TQUK_DECISION', 'Select an available TQUK decision.');
  }
  if (!tqukActions(row).includes(body.action))
    return fail(409, 'TQUK_STATE_CONFLICT', 'The TQUK registration is no longer at the selected approval stage.');
  if (body.action === 'confirm_payment') {
    input(body, ['action']);
    return { status: 'Confirmed' };
  }
  if (body.action === 'confirm_exam_order') {
    const decision = input(body, ['action', 'orderId']);
    const orderId = cleanText(decision.orderId, 'orderId');
    if (
      row.items.some(
        (item: Row) =>
          !validDate(item.examDate) ||
          typeof item.examTime !== 'string' ||
          !/^(?:[01]\d|2[0-3]):[0-5]\d(?::00)?$/.test(item.examTime),
      )
    ) {
      return fail(
        409,
        'INCOMPLETE_TQUK_EXAM',
        'Every student must have a valid selected exam date and time before confirming the order.',
      );
    }
    return { status: 'Pending Payment', referenceId: orderId };
  }
  const decision = input(body, ['action', 'items']);
  if (!Array.isArray(decision.items) || decision.items.length > row.items.length)
    return fail(400, 'INVALID_TQUK_DECISION', 'Provide an items patch array for this registration.');
  const patches = new Map<number, Row>();
  for (const raw of decision.items) {
    const entry = input(raw, ['index', 'expectedCompletionDate', 'courseNumber']);
    if (
      !Number.isSafeInteger(entry.index) ||
      entry.index < 0 ||
      entry.index >= row.items.length ||
      patches.has(entry.index) ||
      (!Object.hasOwn(entry, 'expectedCompletionDate') && !Object.hasOwn(entry, 'courseNumber'))
    ) {
      return fail(
        400,
        'INVALID_TQUK_DECISION',
        'Each item index must occur once and provide at least one registration field.',
      );
    }
    const patch: Row = {};
    if (Object.hasOwn(entry, 'expectedCompletionDate'))
      patch.expectedCompletionDate = completionDate(entry.expectedCompletionDate);
    if (Object.hasOwn(entry, 'courseNumber')) patch.courseNumber = cleanText(entry.courseNumber, 'courseNumber');
    patches.set(entry.index, patch);
  }
  const items = row.items.map((item: Row, index: number) => ({ ...item, ...patches.get(index) }));
  if (
    items.some(
      (item: Row) =>
        !validDate(item.expectedCompletionDate) ||
        typeof item.courseNumber !== 'string' ||
        !item.courseNumber.trim() ||
        item.courseNumber.length > 200 ||
        /[\u0000-\u001f\u007f]/.test(item.courseNumber),
    )
  ) {
    return fail(
      409,
      'INCOMPLETE_TQUK_REGISTRATION',
      'Every student requires a nonempty course number and a valid four-digit-year completion date. Existing values were not cleared.',
    );
  }
  return { status: 'Completed', items };
}

/** A list/draft projection only; raw rows must stay server-side for CAS and mutation preservation. */
export function projectTqukItems(row: unknown): Row[] {
  if (!validItems(row)) return fail(503, 'TQUK_DATA_UNAVAILABLE', 'The TQUK student list could not be confirmed.');
  const fields = [
    'itemId',
    'requestedQty',
    'confirmedQty',
    'studentName',
    'enLastName',
    'enFirstName',
    'courseName',
    'expectedCompletionDate',
    'courseNumber',
    'examDate',
    'examTime',
  ];
  return row.items.map((item: Row, index: number) => {
    const result: Row = { index };
    for (const field of fields) {
      if (!Object.hasOwn(item, field)) continue;
      const value = item[field];
      if (
        (value !== null && !['string', 'number', 'boolean'].includes(typeof value)) ||
        (typeof value === 'number' && !Number.isFinite(value))
      ) {
        return fail(503, 'TQUK_DATA_UNAVAILABLE', 'The TQUK student list has an invalid field.');
      }
      result[field] = value;
    }
    if (Object.hasOwn(item, 'accountUser') && item.accountUser !== undefined) {
      const raw = item.accountUser;
      if (raw !== null && typeof raw !== 'string') {
        return fail(503, 'TQUK_DATA_UNAVAILABLE', 'The TQUK student list has an invalid field.');
      }
      const trimmed = typeof raw === 'string' ? raw.trim() : '';
      result.accountLoginId = trimmed ? trimmed : null;
    }
    return result;
  });
}

const dateSchema = {
  type: 'string',
  minLength: 8,
  maxLength: 10,
  pattern: '^(?:[0-9]{4}-[0-9]{2}-[0-9]{2}|[0-9]{1,2}/[0-9]{1,2}/[0-9]{4})$',
  description: 'Valid calendar date; four-digit year required. Existing omitted values are preserved.',
};
/** Decision schemas only: the parent route owns its { decision, expectedVersion, ... } envelope. */
export const tqukDecisions = [
  {
    type: 'object',
    additionalProperties: false,
    required: ['action', 'items'],
    properties: {
      action: { type: 'string', enum: ['complete_registration'] },
      items: {
        type: 'array',
        minItems: 0,
        description: 'Only changed registration fields; all resulting students must have both required values.',
        items: {
          type: 'object',
          additionalProperties: false,
          required: ['index'],
          anyOf: [{ required: ['expectedCompletionDate'] }, { required: ['courseNumber'] }],
          properties: {
            index: { type: 'integer', minimum: 0 },
            expectedCompletionDate: dateSchema,
            courseNumber: { type: 'string', minLength: 1, maxLength: 200, pattern: '.*\\S.*' },
          },
        },
      },
    },
  },
  {
    type: 'object',
    additionalProperties: false,
    required: ['action', 'orderId'],
    properties: {
      action: { type: 'string', enum: ['confirm_exam_order'] },
      orderId: { type: 'string', minLength: 1, maxLength: 200, pattern: '.*\\S.*' },
    },
    description:
      'Confirm the submitted exam order and move to Pending Payment. Does not confirm receipt of payment.',
  },
];
