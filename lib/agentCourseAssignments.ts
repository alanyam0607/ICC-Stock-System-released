import { createHash } from 'node:crypto';
import { AgentApiError } from './agentTypes';

type Row = Record<string, any>;
type Options = { target: 'course' | 'session'; seed: string };
const has = (row: Row, key: string) => Object.prototype.hasOwnProperty.call(row, key);
const clone = <T>(value: T): T => structuredClone(value);
const bad = (message: string): never => {
  throw new AgentApiError(400, 'INVALID_COURSE_ASSIGNMENTS', message);
};
const conflict = (message: string): never => {
  throw new AgentApiError(409, 'COURSE_ASSIGNMENTS_INVALID', message);
};
const payKeys = ['rate', 'hourSubsidy', 'rateSubsidy', 'extraSubsidy', 'subsidyReason', 'rateTiers'];
const dbPay: Record<string, string> = {
  rate: 'rate',
  hourSubsidy: 'hour_subsidy',
  rateSubsidy: 'rate_subsidy',
  extraSubsidy: 'extra_subsidy',
  subsidyReason: 'subsidy_reason',
  rateTiers: 'rate_tiers',
};
const zeroPay = () => ({
  rate: 0,
  hour_subsidy: 0,
  rate_subsidy: 0,
  extra_subsidy: 0,
  subsidy_reason: '',
  rate_tiers: null,
});
const active = (status: unknown) =>
  status == null || status === '' || status === 'assigned' || status === 'leave_requested';

function object(value: unknown, allowed: string[], label: string): Row {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    ![Object.prototype, null].includes(Object.getPrototypeOf(value)) ||
    Object.keys(value).some((key) => !allowed.includes(key))
  )
    bad(`Invalid ${label} fields.`);
  return value as Row;
}
function identifier(value: unknown, label: string): string {
  if (
    typeof value !== 'string' ||
    !value.length ||
    value.length > 200 ||
    value.trim() !== value ||
    /[\s\u0000-\u001f\u007f]/u.test(value) ||
    ['*', '/', '-', 'null', 'undefined'].includes(value)
  ) {
    return bad(`${label} must be an exact account or slot ID.`);
  }
  return value;
}
function tutor(value: unknown): string | null {
  return value === null ? null : identifier(value, 'tutorId');
}
function number(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1_000_000)
    return bad(`${label} must be a non-negative finite number.`);
  return value;
}
function pay(value: unknown): Row {
  const input = object(value, payKeys, 'pay');
  const output: Row = {};
  for (const key of ['rate', 'hourSubsidy', 'rateSubsidy', 'extraSubsidy']) {
    if (has(input, key)) output[dbPay[key]] = number(input[key], key);
  }
  if (has(input, 'subsidyReason')) {
    if (
      typeof input.subsidyReason !== 'string' ||
      input.subsidyReason.length > 1000 ||
      /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/u.test(input.subsidyReason)
    )
      bad('Invalid subsidyReason.');
    output.subsidy_reason = input.subsidyReason;
  }
  if (has(input, 'rateTiers')) {
    if (input.rateTiers === null) output.rate_tiers = null;
    else {
      if (!Array.isArray(input.rateTiers) || input.rateTiers.length < 1 || input.rateTiers.length > 20)
        bad('rateTiers must be null or 1–20 tiers.');
      output.rate_tiers = input.rateTiers.map((value: unknown) => {
        const tier = object(value, ['hours', 'rate', 'label'], 'rate tier');
        const result: Row = { hours: number(tier.hours, 'hours'), rate: number(tier.rate, 'rate') };
        if (has(tier, 'label')) {
          if (typeof tier.label !== 'string' || tier.label.length > 200 || /[\u0000-\u001f]/u.test(tier.label))
            bad('Invalid tier label.');
          result.label = tier.label;
        }
        return result;
      });
    }
  }
  return output;
}
function parseTiers(value: unknown): unknown {
  if (typeof value !== 'string') return value;
  try {
    return JSON.parse(value);
  } catch {
    return conflict('Stored rate tiers require correction before editing assignments.');
  }
}
function existingPay(row: Row, prefix = ''): Row {
  const result: Row = {};
  for (const field of Object.values(dbPay)) {
    if (has(row, prefix + field))
      result[field] = clone(field === 'rate_tiers' ? parseTiers(row[prefix + field]) : row[prefix + field]);
  }
  return result;
}
function mainPay(row: Row, fields: Row): Row {
  return Object.fromEntries(Object.entries(fields).map(([key, value]) => ['main_tutor_' + key, value]));
}
function slotId(seed: string, index: number) {
  return (
    'agent-asst-' +
    createHash('sha256')
      .update(JSON.stringify([seed, index]))
      .digest('hex')
      .slice(0, 24)
  );
}
function assistants(row: Row): Row[] {
  let value = row.assistant_tutors;
  if (typeof value === 'string') {
    try {
      value = JSON.parse(value);
    } catch {
      return conflict('Stored assistant assignments require correction.');
    }
  }
  if (value != null && !Array.isArray(value)) return conflict('Stored assistant assignments require correction.');
  if (Array.isArray(value) && value.length) {
    const ids = new Set<string>();
    return value.map((slot, index) => {
      if (!slot || typeof slot !== 'object' || Array.isArray(slot))
        return conflict('Stored assistant assignments require correction.');
      const id = slot.id ?? `asst_${index + 1}`;
      if (typeof id !== 'string' || !id || ids.has(id))
        return conflict('Stored assistant slot IDs are ambiguous.');
      ids.add(id);
      return { ...clone(slot), id };
    });
  }
  if (row.assistant_tutor_status === 'not_needed') return [];
  // Templates have no status column. Explicit empty JSON + empty legacy mirrors means no assistant.
  const legacyTiers = parseTiers(row.assistant_tutor_rate_tiers);
  const noLegacyPay =
    ['rate', 'hour_subsidy', 'rate_subsidy', 'extra_subsidy'].every(
      (field) => row['assistant_tutor_' + field] == null || Number(row['assistant_tutor_' + field]) === 0,
    ) &&
    !row.assistant_tutor_subsidy_reason &&
    (legacyTiers == null || (Array.isArray(legacyTiers) && legacyTiers.length === 0));
  if (Array.isArray(value) && !row.assistant_tutor_id && !row.assistant_tutor_status && noLegacyPay) return [];
  if (row.assistant_tutor_id || row.assistant_tutor_rate !== undefined || row.assistant_tutor_status) {
    return [
      {
        id: 'asst_1',
        tutor_id: row.assistant_tutor_id ?? null,
        status: row.assistant_tutor_status || (row.assistant_tutor_id ? 'assigned' : 'vacant'),
        ...existingPay(row, 'assistant_tutor_'),
      },
    ];
  }
  return [];
}
function ensureUnique(mainId: unknown, mainStatus: unknown, slots: Row[]) {
  const users = new Set<string>();
  if (mainId && active(mainStatus)) users.add(mainId as string);
  for (const slot of slots) {
    if (!slot.tutor_id || !active(slot.status)) continue;
    if (users.has(slot.tutor_id)) bad('A tutor cannot occupy more than one role in the same lesson.');
    users.add(slot.tutor_id);
  }
}
function mirrorAssistants(slots: Row[], target: Options['target']): Row {
  const primary = slots[0];
  const result: Row = { assistant_tutors: clone(slots), assistant_tutor_id: primary?.tutor_id ?? null };
  const fields = primary ? { ...zeroPay(), ...existingPay(primary) } : zeroPay();
  for (const [field, value] of Object.entries(fields))
    result['assistant_tutor_' + field] =
      value ?? (field === 'rate_tiers' ? null : field === 'subsidy_reason' ? '' : 0);
  if (target === 'session')
    result.assistant_tutor_status =
      primary?.status || (primary?.tutor_id ? 'assigned' : primary ? 'vacant' : 'not_needed');
  return result;
}

/** Pure patch. No roster lookups: the transaction must verify current staff eligibility. */
export function planCourseAssignments(before: Row | null, value: unknown, options: Options): Row {
  identifier(options.seed, 'seed');
  if (!['course', 'session'].includes(options.target)) bad('Invalid assignment target.');
  const input = value === undefined ? {} : object(value, ['main', 'assistants'], 'assignments');
  const previous = before ?? {};
  const result: Row = before
    ? {}
    : { main_tutor_id: null, ...mainPay(previous, zeroPay()), ...mirrorAssistants([], options.target) };
  if (!before && options.target === 'session') result.main_tutor_status = 'vacant';
  let finalMain = previous.main_tutor_id ?? null;
  let finalMainStatus = previous.main_tutor_status || (finalMain ? 'assigned' : 'vacant');
  let finalAssistants = assistants(previous);

  if (has(input, 'main')) {
    const main = object(input.main, ['tutorId', 'pay'], 'main assignment');
    const nextId = tutor(main.tutorId);
    const same = nextId !== null && nextId === previous.main_tutor_id && active(previous.main_tutor_status);
    const providedPay = has(main, 'pay') ? pay(main.pay) : {};
    if (nextId && !same && !has(providedPay, 'rate')) bad('A new main tutor requires explicit pay.rate.');
    result.main_tutor_id = nextId;
    Object.assign(result, mainPay(previous, same ? providedPay : { ...zeroPay(), ...providedPay }));
    finalMain = nextId;
    finalMainStatus = same ? finalMainStatus : nextId ? 'assigned' : 'vacant';
    if (options.target === 'session') result.main_tutor_status = finalMainStatus;
  }
  if (has(input, 'assistants')) {
    if (!Array.isArray(input.assistants) || input.assistants.length > 20)
      bad('assistants must be a complete list of at most 20 slots.');
    const oldById = new Map(finalAssistants.map((slot) => [slot.id, slot]));
    const usedIds = new Set<string>();
    finalAssistants = input.assistants.map((entry: unknown, index: number) => {
      const assignment = object(entry, ['id', 'tutorId', 'pay', 'status'], 'assistant assignment');
      const id = has(assignment, 'id') ? identifier(assignment.id, 'id') : slotId(options.seed, index);
      if (usedIds.has(id)) bad('Assistant slot IDs must be unique.');
      usedIds.add(id);
      const old = has(assignment, 'id') ? oldById.get(id) : undefined;
      if (has(assignment, 'id') && !old)
        bad('An existing assistant slot ID must belong to this record. Omit id for a new slot.');
      const nextId = tutor(assignment.tutorId);
      const same = nextId !== null && nextId === old?.tutor_id && active(old?.status);
      const providedPay = has(assignment, 'pay') ? pay(assignment.pay) : {};
      if (nextId && !same && !has(providedPay, 'rate')) bad('A new assistant requires explicit pay.rate.');
      if (has(assignment, 'status') && !['assigned', 'vacant', 'not_needed'].includes(assignment.status))
        bad('Invalid assistant status.');
      const status = assignment.status ?? (same ? old?.status || 'assigned' : nextId ? 'assigned' : 'vacant');
      if (nextId ? !active(status) : !['vacant', 'not_needed'].includes(status))
        bad('Assistant status must agree with tutorId.');
      const next: Row = same ? { ...clone(old), ...providedPay } : { ...zeroPay(), ...providedPay };
      Object.assign(next, { id, tutor_id: nextId, status });
      if (!same || has(providedPay, 'rate_tiers'))
        next.use_tiered_rate = Array.isArray(next.rate_tiers) && next.rate_tiers.length > 0;
      return next;
    });
    Object.assign(result, mirrorAssistants(finalAssistants, options.target));
  }
  ensureUnique(finalMain, finalMainStatus, finalAssistants);
  if (options.target === 'session' && (!before || has(input, 'main') || has(input, 'assistants'))) {
    result.is_public_pool =
      !finalMain ||
      finalMainStatus === 'vacant' ||
      finalAssistants.some((slot) => slot.status !== 'not_needed' && (!slot.tutor_id || slot.status === 'vacant'));
  }
  return result;
}

/** New lessons inherit the exact template's people/pay, with independent stable slot IDs. */
export function inheritCourseAssignments(course: Row, seed: string): Row {
  identifier(seed, 'seed');
  const slots = assistants(course).map((slot, index) => {
    const tutorId = active(slot.status) ? (slot.tutor_id ?? null) : null;
    return {
      ...clone(slot),
      id: slotId(seed, index),
      tutor_id: tutorId,
      status: slot.status === 'not_needed' ? 'not_needed' : tutorId ? 'assigned' : 'vacant',
    };
  });
  const mainId = active(course.main_tutor_status) ? (course.main_tutor_id ?? null) : null;
  const result: Row = {
    main_tutor_id: mainId,
    ...mainPay(course, { ...zeroPay(), ...existingPay(course, 'main_tutor_') }),
    main_tutor_status: mainId ? 'assigned' : 'vacant',
    ...mirrorAssistants(slots, 'session'),
  };
  ensureUnique(result.main_tutor_id, result.main_tutor_status, slots);
  result.is_public_pool =
    !result.main_tutor_id || slots.some((slot) => slot.status !== 'not_needed' && !slot.tutor_id);
  return result;
}

export function assignmentTutorIds(value: unknown): string[] {
  const input = object(value, ['main', 'assistants'], 'assignments');
  const ids: string[] = [];
  if (has(input, 'main')) {
    const entry = object(input.main, ['tutorId', 'pay'], 'main assignment');
    if (entry.tutorId !== null) ids.push(identifier(entry.tutorId, 'tutorId'));
  }
  if (has(input, 'assistants')) {
    if (!Array.isArray(input.assistants)) bad('Invalid assistants.');
    for (const entry of input.assistants) {
      const slot = object(entry, ['id', 'tutorId', 'pay', 'status'], 'assistant assignment');
      if (slot.tutorId !== null) ids.push(identifier(slot.tutorId, 'tutorId'));
    }
  }
  return [...new Set(ids)];
}

function projectPay(row: Row, prefix = ''): Row {
  const result: Row = {};
  for (const [key, field] of Object.entries(dbPay)) {
    const value = row[prefix + field];
    if (key === 'rateTiers') {
      const tiers = parseTiers(value);
      result[key] =
        tiers == null
          ? null
          : Array.isArray(tiers)
            ? tiers.map((tier) => {
                if (
                  !tier ||
                  typeof tier !== 'object' ||
                  !Number.isFinite(tier.hours) ||
                  !Number.isFinite(tier.rate)
                )
                  return conflict('Stored tiers are invalid.');
                return {
                  hours: tier.hours,
                  rate: tier.rate,
                  ...(typeof tier.label === 'string' ? { label: tier.label } : {}),
                };
              })
            : conflict('Stored tiers are invalid.');
    } else {
      if (
        value != null &&
        (key === 'subsidyReason'
          ? typeof value !== 'string'
          : typeof value !== 'number' || !Number.isFinite(value))
      )
        return conflict('Stored pay fields are invalid.');
      result[key] = value ?? null;
    }
  }
  result.monthlyCover =
    typeof row[prefix + 'subsidy_reason'] === 'string' && row[prefix + 'subsidy_reason'].includes('月薪');
  return result;
}
/** Whitelist only; never expose arbitrary JSON fields in historical assistant objects. */
export function projectCourseAssignments(row: Row): Row {
  const visibleIdentity = (value: unknown) =>
    value == null ? null : typeof value === 'string' ? value : conflict('Stored tutor IDs are invalid.');
  const visibleStatus = (value: unknown, tutorId: unknown) =>
    value == null || value === ''
      ? tutorId
        ? 'assigned'
        : 'vacant'
      : ['assigned', 'vacant', 'not_needed', 'leave_requested'].includes(value as string)
        ? value
        : conflict('Stored status is invalid.');
  return {
    main: {
      tutorId: visibleIdentity(row.main_tutor_id),
      status: visibleStatus(row.main_tutor_status, row.main_tutor_id),
      pay: projectPay(row, 'main_tutor_'),
    },
    assistants: assistants(row).map((slot) => ({
      id: slot.id,
      tutorId: visibleIdentity(slot.tutor_id),
      status: visibleStatus(slot.status, slot.tutor_id),
      pay: projectPay(slot),
    })),
    ...(typeof row.is_public_pool === 'boolean' ? { isPublicPool: row.is_public_pool } : {}),
  };
}

const amount = { type: 'number', minimum: 0, maximum: 1_000_000 };
export const courseAssignmentPaySchema = {
  type: 'object',
  additionalProperties: false,
  description:
    'New/replaced tutors require rate. Omitted fields preserve pay only for the unchanged person in the same slot; otherwise subsidies reset to zero and tiers clear. A subsidyReason containing 月薪 means this lesson has zero additional pay under the existing Portal policy.',
  properties: {
    rate: amount,
    hourSubsidy: amount,
    rateSubsidy: amount,
    extraSubsidy: amount,
    subsidyReason: { type: 'string', maxLength: 1000 },
    rateTiers: {
      anyOf: [
        { type: 'null' },
        {
          type: 'array',
          minItems: 1,
          maxItems: 20,
          items: {
            type: 'object',
            additionalProperties: false,
            required: ['hours', 'rate'],
            properties: { hours: amount, rate: amount, label: { type: 'string', maxLength: 200 } },
          },
        },
      ],
    },
  },
};
export const courseAssignmentsSchema = {
  type: 'object',
  additionalProperties: false,
  description:
    'Omitted main/assistants remain unchanged. assistants is the complete replacement list: use existing slot IDs to retain the same tutor pay; omit id for new slots. [] removes all assistants. Exact canonical tutor IDs only; null removes a person. Main-to-assistant swaps require explicit pay for each new role.',
  properties: {
    main: {
      type: 'object',
      additionalProperties: false,
      required: ['tutorId'],
      properties: {
        tutorId: { type: ['string', 'null'], minLength: 1, maxLength: 200 },
        pay: courseAssignmentPaySchema,
      },
    },
    assistants: {
      type: 'array',
      maxItems: 20,
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['tutorId'],
        properties: {
          id: { type: 'string', minLength: 1, maxLength: 200 },
          tutorId: { type: ['string', 'null'], minLength: 1, maxLength: 200 },
          status: { type: 'string', enum: ['assigned', 'vacant', 'not_needed'] },
          pay: courseAssignmentPaySchema,
        },
      },
    },
  },
};
