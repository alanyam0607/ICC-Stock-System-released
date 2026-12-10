import { createHash } from 'node:crypto';
import { TQUK_COURSES } from '../constants';
import { AgentApiError, type AgentDatabase, type AgentPrincipal } from './agentTypes';
import { applicationActor, listApplications, listCatalogue, submitApplication } from './agentApplications';
import { dates, page, params, pick, rows } from './agentData';
import { id, object, same } from './agentWrites';

type Row = Record<string, any>;
const APP = 'id,type,status,fromBranchId,toBranchId,createdAt,shippedAt,referenceId,items';
const DATE = 'date_str,start_time,end_time,restricted_slots';
const ITEM =
  'itemId,requestedQty,confirmedQty,studentName,enLastName,enFirstName,courseName,metaDate,expectedDate,expectedCompletionDate,courseNumber,examDate,examTime';
const fail = (status: number, code: string, message: string): never => {
  throw new AgentApiError(status, code, message);
};
const invalid = (message: string): never => fail(400, 'INVALID_EXAM_REQUEST', message);
const unavailable = (): never => fail(503, 'EXAM_DATA_UNAVAILABLE', 'Exam data could not be confirmed.');
const text = (value: unknown, name: string, optional = false): string => {
  if (optional && value == null) return '';
  if (
    typeof value !== 'string' ||
    value.length > 200 ||
    (!optional && !value.trim()) ||
    /[\u0000-\u001f\u007f]/.test(value)
  )
    return invalid(`${name} must be valid text of at most 200 characters.`);
  return value.trim();
};
function calendar(value: unknown, name: string) {
  const date = text(value, name);
  if (
    !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
    !Number.isFinite(Date.parse(`${date}T00:00:00Z`)) ||
    new Date(`${date}T00:00:00Z`).toISOString().slice(0, 10) !== date
  )
    return invalid(`${name} must be a calendar date in YYYY-MM-DD.`);
  return date;
}
function time(value: unknown) {
  const result = text(value, 'examTime');
  if (!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(result)) return invalid('examTime must use HH:mm.');
  return result;
}
const normalize = (value: unknown) =>
  typeof value === 'string' ? value.trim().toLowerCase().replace(/\s+/g, '') : '';
function legacyDate(value: unknown): string {
  if (typeof value !== 'string' || !value.trim() || value === '未知') return '';
  const trimmed = value.trim(),
    match = /^(\d{1,2})\/(\d{1,2})\/(\d{4})(?:\s|$)/.exec(trimmed);
  return match ? `${match[3]}-${match[2].padStart(2, '0')}-${match[1].padStart(2, '0')}` : trimmed.slice(0, 10);
}
const portalDate = (iso: string) => iso.split('-').reverse().join('/');
function dobMayMatch(a: unknown, b: unknown): boolean {
  if (legacyDate(a) === legacyDate(b)) return true;
  const short = (v: unknown) => (typeof v === 'string' ? /^(\d{1,2})\/(\d{1,2})\/(\d{2})$/.exec(v.trim()) : null);
  const parts = (v: unknown) => {
    const match = short(v);
    if (match) return `${match[1].padStart(2, '0')}/${match[2].padStart(2, '0')}/${match[3]}`;
    const iso = legacyDate(v);
    return /^\d{4}-\d{2}-\d{2}$/.test(iso) ? `${iso.slice(8)}/${iso.slice(5, 7)}/${iso.slice(2, 4)}` : '';
  };
  return Boolean((short(a) || short(b)) && parts(a) && parts(a) === parts(b));
}
function duplicate(a: Row, b: Row) {
  const cn = normalize(a.studentName),
    other = normalize(b.studentName);
  const sameName =
    (cn && !['未知', 'null'].includes(cn) && cn === other) ||
    (normalize(a.enLastName) &&
      normalize(a.enFirstName) &&
      normalize(a.enLastName) === normalize(b.enLastName) &&
      normalize(a.enFirstName) === normalize(b.enFirstName));
  return sameName && normalize(a.courseName) === normalize(b.courseName) && dobMayMatch(a.dob, b.dob);
}
function canonical(value: any): any {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object')
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((key) => [key, canonical(value[key])]),
    );
  return value;
}
/** Bind the complete registration/student baseline, excluding only the two fields this action sets.
 * The same hash can reconcile a recorded date without treating a changed student list as success. */
export const examItemsHash = (items: unknown): string =>
  createHash('sha256')
    .update(
      JSON.stringify(
        canonical(
          Array.isArray(items)
            ? items.map((item) =>
                item && typeof item === 'object' && !Array.isArray(item)
                  ? Object.fromEntries(
                      Object.entries(item).filter(([field]) => !['examDate', 'examTime'].includes(field)),
                    )
                  : item,
              )
            : items,
        ),
      ),
    )
    .digest('hex');
function project(row: Row) {
  if (
    !Array.isArray(row.items) ||
    row.items.some((item) => !item || typeof item !== 'object' || Array.isArray(item))
  )
    return unavailable();
  return {
    ...pick(
      row,
      APP.split(',')
        .filter((key) => key !== 'items')
        .join(','),
    ),
    itemsHash: examItemsHash(row.items),
    items: row.items.map((item) => {
      const result = pick(item, ITEM);
      if (
        Object.values(result).some(
          (value) => value != null && !['string', 'number', 'boolean'].includes(typeof value),
        )
      )
        return unavailable();
      const hasAccountUser = Object.hasOwn(item, 'accountUser') && item.accountUser !== undefined;
      if (hasAccountUser) {
        const raw = item.accountUser;
        if (raw !== null && typeof raw !== 'string') return unavailable();
        const trimmed = typeof raw === 'string' ? raw.trim() : '';
        result.accountLoginId = trimmed ? trimmed : null;
      } else if (row.type === 'Exam') {
        result.accountLoginId = null;
      }
      return result;
    }),
  };
}
function officialDate(row: Row) {
  const dateISO = calendar(legacyDate(row.date_str), 'date_str');
  const parseTime = (value: unknown, fallback?: string) => {
    if (value == null && fallback) return fallback;
    if (typeof value !== 'string' || !/^(?:[01]\d|2[0-3]):[0-5]\d(?::00)?$/.test(value)) return unavailable();
    return value.slice(0, 5);
  };
  const start = parseTime(row.start_time, '09:00'),
    end = parseTime(row.end_time, '18:00');
  if (start > end || (row.restricted_slots != null && !Array.isArray(row.restricted_slots))) return unavailable();
  const restricted = (row.restricted_slots ?? []).map((slot: any) => {
    if (!slot || typeof slot !== 'object') return unavailable();
    const start = parseTime(slot.start),
      end = parseTime(slot.end);
    if (start > end) return unavailable();
    return { start, end };
  });
  return {
    date: row.date_str,
    dateISO,
    startTime: start,
    endTime: end,
    restrictedSlots: restricted,
    timeZone: 'Asia/Hong_Kong',
  };
}

/** Exam workflows stop at pending registration / pending exam-date review; no approval, payment or splitting. */
export function createAgentExams(db: AgentDatabase, principal: AgentPrincipal, clock: () => number = Date.now) {
  const one = async (requestId: string, branchId: string) => {
    const data = await rows(
      db
        .from('applications')
        .select(APP)
        .eq('id', requestId)
        .eq('fromBranchId', branchId)
        .eq('type', 'TQUK')
        .limit(2),
    );
    if (
      data.length > 1 ||
      data.some(
        (row) =>
          row.id !== requestId ||
          row.fromBranchId !== branchId ||
          row.type !== 'TQUK' ||
          !Array.isArray(row.items),
      )
    )
      return unavailable();
    return data[0] ?? null;
  };
  return {
    catalog: (input: Row = {}) => listCatalogue(db, principal, 'exams:read', input, 'Exam'),
    async tqukCourses(input: Row = {}) {
      params(input, ['branchId']);
      if (input.limit !== undefined || input.offset !== undefined)
        return invalid('TQUK course choices do not use pagination.');
      await applicationActor(db, principal, 'exams:read', input.branchId);
      return { data: TQUK_COURSES.map((name) => ({ name })), asOf: new Date().toISOString() };
    },
    async dates(input: Row = {}) {
      const { limit, offset } = params(input, ['branchId', 'fromDate', 'toDate']);
      const range = dates(input)!;
      await applicationActor(db, principal, 'exams:read', input.branchId);
      const found = new Map<string, ReturnType<typeof officialDate>>(),
        signal = AbortSignal.timeout(10_000);
      let scan = 0;
      for (;;) {
        const batch = await rows(
          db
            .from('tquk_exam_dates')
            .select(DATE)
            .order('date_str', { ascending: true })
            .range(scan, scan + 99),
          signal,
        );
        if (!batch.length) break;
        for (const row of batch) {
          if (!row || found.has(row.date_str)) return unavailable();
          found.set(row.date_str, officialDate(row));
        }
        scan += batch.length;
        if (scan >= 2000)
          return fail(503, 'EXAM_DATE_READ_LIMIT', 'Official date history exceeds the safe read window.');
      }
      const data = [...found.values()]
        .filter((day) => day.dateISO >= range.from && day.dateISO <= range.to)
        .sort((a, b) => a.dateISO.localeCompare(b.dateISO) || a.date.localeCompare(b.date));
      return page(data.slice(offset, offset + limit), offset, new Date().toISOString());
    },
    applications: (input: Row = {}) =>
      listApplications(db, principal, 'exams:read', input, ['Exam', 'TQUK'], project),
    async submit(body: unknown, requestKey: unknown) {
      const input = object(body, ['kind', 'branchId', 'items']);
      if (
        !['Exam', 'TQUK'].includes(input.kind) ||
        !Array.isArray(input.items) ||
        input.items.length < 1 ||
        input.items.length > 50
      )
        return invalid('Supply kind Exam or TQUK and 1 to 50 students.');
      const actor = await applicationActor(db, principal, 'exams:write', input.branchId);
      let items: Row[];
      let validateCatalog: (() => Promise<void>) | undefined;
      if (input.kind === 'Exam') {
        items = input.items.map((raw: unknown) => {
          const item = object(raw, ['itemId', 'studentName', 'accountUser', 'examDate']);
          return {
            itemId: id(item.itemId, 'itemId'),
            studentName: text(item.studentName, 'studentName'),
            accountUser: text(item.accountUser, 'accountUser'),
            metaDate: portalDate(calendar(legacyDate(item.examDate), 'examDate')),
            requestedQty: 1,
            confirmedQty: 0,
            expectedDate: 'N/A',
          };
        });
        validateCatalog = async () => {
          const ids = [...new Set(items.map((item) => item.itemId))],
            catalog = new Map<string, Row>(),
            signal = AbortSignal.timeout(10_000);
          let offset = 0;
          while (catalog.size < ids.length) {
            const batch = await rows(
              db
                .from('inventory_items')
                .select('id,name,category')
                .in('id', ids)
                .eq('category', 'Exam')
                .order('id')
                .range(offset, ids.length - 1),
              signal,
            );
            if (!batch.length) break;
            for (const row of batch) {
              if (
                !ids.includes(row.id) ||
                row.category !== 'Exam' ||
                typeof row.name !== 'string' ||
                catalog.has(row.id)
              )
                return unavailable();
              catalog.set(row.id, row);
            }
            offset += batch.length;
          }
          if (catalog.size !== ids.length)
            return fail(422, 'UNKNOWN_EXAM', 'Select existing exam IDs from the exam catalog.');
          // The confirmed single INSERT receives this same array; no catalogue dependency on a fixed-ID replay.
          for (const item of items) item.courseName = catalog.get(item.itemId)!.name;
        };
      } else {
        items = input.items.map((raw: unknown) => {
          const item = object(raw, [
            'studentName',
            'enLastName',
            'enFirstName',
            'dob',
            'parentPhone',
            'courseName',
          ]);
          const courseName = text(item.courseName, 'courseName');
          if (!TQUK_COURSES.includes(courseName)) return invalid('Select a course from the TQUK course choices.');
          return {
            itemId: 'TQUK-REG',
            requestedQty: 1,
            confirmedQty: 0,
            studentName: text(item.studentName, 'studentName', true) || '未知',
            enLastName: text(item.enLastName, 'enLastName'),
            enFirstName: text(item.enFirstName, 'enFirstName'),
            dob:
              item.dob == null || item.dob === '' || item.dob === '未知'
                ? '未知'
                : calendar(legacyDate(item.dob), 'dob'),
            parentPhone: text(item.parentPhone, 'parentPhone', true),
            courseName,
          };
        });
        if (items.some((item, index) => items.slice(0, index).some((other) => duplicate(item, other))))
          return fail(
            409,
            'DUPLICATE_REGISTRATION',
            'This batch contains a duplicate student/course/date-of-birth registration.',
          );
      }
      const immutable =
        input.kind === 'Exam'
          ? 'itemId,studentName,accountUser,metaDate,requestedQty'
          : 'itemId,studentName,enLastName,enFirstName,dob,parentPhone,courseName,requestedQty';
      const requested = (entries: Row[]) => entries.map((item) => pick(item, immutable));
      return submitApplication(
        db,
        principal,
        `EXAMS-${input.kind}`,
        requestKey,
        { type: input.kind, status: 'Pending', fromBranchId: actor.branchId, toBranchId: 'main', items },
        (row) => same(requested(row.items), requested(items)),
        input.kind === 'TQUK'
          ? async (recordId) => {
              const signal = AbortSignal.timeout(10_000),
                seen = new Set<string>();
              let offset = 0;
              for (;;) {
                const batch = await rows(
                  db
                    .from('applications')
                    .select('id,status,items')
                    .eq('type', 'TQUK')
                    .eq('fromBranchId', actor.branchId)
                    .order('id')
                    .range(offset, offset + 99),
                  signal,
                );
                if (!batch.length) break;
                for (const row of batch) {
                  if (!row?.id || seen.has(row.id) || !Array.isArray(row.items)) return unavailable();
                  seen.add(row.id);
                  if (
                    row.id !== recordId &&
                    row.status !== 'Cancelled' &&
                    row.items.some((existing: Row) => existing && items.some((item) => duplicate(item, existing)))
                  )
                    return fail(
                      409,
                      'DUPLICATE_REGISTRATION',
                      'An existing registration matches this student, course and date of birth. Review it in Portal.',
                    );
                }
                offset += batch.length;
                if (offset >= 10_000)
                  return fail(
                    503,
                    'REGISTRATION_READ_LIMIT',
                    'Duplicate checking exceeded its read window. Review in Portal.',
                  );
              }
            }
          : validateCatalog,
      );
    },
    async signup(requestId: unknown, body: unknown) {
      const recordId = id(requestId, 'requestId'),
        input = object(body, ['branchId', 'expectedItemsHash', 'examDate', 'examTime']);
      if (typeof input.expectedItemsHash !== 'string' || !/^[a-f0-9]{64}$/.test(input.expectedItemsHash))
        return invalid('Use the itemsHash from a fresh application lookup.');
      const examDate = calendar(legacyDate(input.examDate), 'examDate'),
        examTime = time(input.examTime);
      if (examDate < new Date(clock() + 8 * 3_600_000).toISOString().slice(0, 10))
        return fail(422, 'EXAM_DATE_PAST', 'Select an official exam date that is not in the past in Hong Kong.');
      const actor = await applicationActor(db, principal, 'exams:write', input.branchId),
        before = await one(recordId, actor.branchId);
      if (!before)
        return fail(404, 'EXAM_APPLICATION_NOT_FOUND', 'No TQUK registration was found in this branch.');
      if (
        !before.items.length ||
        before.items.length > 50 ||
        before.items.some((item: unknown) => !item || typeof item !== 'object' || Array.isArray(item))
      )
        return unavailable();
      if (
        ['Partially Confirmed', 'Pending Payment', 'Confirmed', 'Shipped'].includes(before.status) &&
        examItemsHash(before.items) === input.expectedItemsHash &&
        before.items.every((item: Row) => legacyDate(item.examDate) === examDate && item.examTime === examTime)
      )
        return { id: recordId, status: before.status, confirmed: true, replayed: true };
      if (before.status !== 'Completed' || examItemsHash(before.items) !== input.expectedItemsHash)
        return fail(
          409,
          'EXAM_APPLICATION_CHANGED',
          'The registration changed or is not completed. Read it again before requesting an exam date.',
        );
      const official: Row[] = [],
        dateSignal = AbortSignal.timeout(10_000);
      while (official.length < 2) {
        const batch = await rows(
          db
            .from('tquk_exam_dates')
            .select(DATE)
            .in('date_str', [examDate, portalDate(examDate)])
            .order('date_str')
            .range(official.length, 1),
          dateSignal,
        );
        if (!batch.length) break;
        official.push(...batch);
      }
      if (official.length !== 1 || legacyDate(official[0].date_str) !== examDate)
        return fail(422, 'EXAM_DATE_UNAVAILABLE', 'Choose an unambiguous existing official exam date.');
      const day = officialDate(official[0]);
      const desired = before.items.map((item: Row) => ({ ...item, examDate: official[0].date_str, examTime }));
      if (
        examTime < day.startTime ||
        examTime > day.endTime ||
        day.restrictedSlots.some((slot: Row) => examTime >= slot.start && examTime <= slot.end)
      )
        return fail(
          422,
          'EXAM_TIME_UNAVAILABLE',
          'The time is outside the official range or within a restricted slot.',
        );
      for (const item of before.items) {
        const completion = legacyDate(item.expectedCompletionDate);
        if (completion && calendar(completion, 'expectedCompletionDate') > examDate)
          return fail(
            422,
            'COURSE_NOT_COMPLETED',
            'At least one student is expected to finish after the selected exam date.',
          );
      }
      let updated: any;
      try {
        updated = await db
          .from('applications')
          .update({ items: desired, status: 'Partially Confirmed' })
          .eq('id', recordId)
          .eq('type', 'TQUK')
          .eq('fromBranchId', actor.branchId)
          .eq('toBranchId', before.toBranchId)
          .eq('status', 'Completed')
          .eq('items', JSON.stringify(before.items))
          .select(APP)
          .abortSignal(AbortSignal.timeout(10_000));
      } catch {}
      const matches = (row: any) =>
        row?.id === recordId &&
        row.type === 'TQUK' &&
        row.fromBranchId === actor.branchId &&
        row.toBranchId === before.toBranchId &&
        ['Partially Confirmed', 'Pending Payment', 'Confirmed', 'Shipped'].includes(row.status) &&
        same(row.items, desired);
      if (!updated?.error && Array.isArray(updated?.data) && updated.data.length === 1 && matches(updated.data[0]))
        return { id: recordId, status: updated.data[0].status, confirmed: true, replayed: false };
      let current: Row | null;
      try {
        current = await one(recordId, actor.branchId);
      } catch {
        return fail(
          503,
          'EXAM_WRITE_UNCONFIRMED',
          'Exam date submission could not be confirmed. Read the application before retrying.',
        );
      }
      if (matches(current)) return { id: recordId, status: current!.status, confirmed: true, replayed: true };
      const knownZero = updated && !updated.error && Array.isArray(updated.data) && updated.data.length === 0;
      return fail(
        knownZero ? 409 : 503,
        knownZero ? 'EXAM_APPLICATION_CHANGED' : 'EXAM_WRITE_UNCONFIRMED',
        'Exam date submission was not confirmed. Read the application before retrying.',
      );
    },
  };
}
