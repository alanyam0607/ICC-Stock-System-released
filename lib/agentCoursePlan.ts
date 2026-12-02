import { createHash } from 'node:crypto';
import { AgentApiError } from './agentTypes';
import {
  courseAssignmentsSchema,
  inheritCourseAssignments,
  planCourseAssignments,
} from './agentCourseAssignments';

type Row = Record<string, any>;
type Snapshot = { course: Row; sessions: Row[] };
const MAX_SESSIONS = 200;
const own = (row: Row, key: string) => Object.prototype.hasOwnProperty.call(row, key);
const plain = (value: unknown): value is Row =>
  Boolean(value) &&
  typeof value === 'object' &&
  !Array.isArray(value) &&
  [Object.prototype, null].includes(Object.getPrototypeOf(value));
const fail = (code: string, message: string, status = 400): never => {
  throw new AgentApiError(status, code, message);
};
function object(value: unknown, allowed: readonly string[], required: readonly string[] = []): Row {
  if (
    !plain(value) ||
    Object.keys(value).some((key) => !allowed.includes(key)) ||
    required.some((key) => !own(value, key))
  )
    return fail('INVALID_COURSE_CHANGE', 'Provide only the documented course change fields.');
  return value;
}
function identifier(value: unknown): string {
  if (
    typeof value !== 'string' ||
    !value.trim() ||
    value !== value.trim() ||
    value.length > 100 ||
    value === '*' ||
    /[\u0000-\u001f\u007f]/.test(value)
  )
    return fail(
      'INVALID_COURSE_CHANGE',
      'Course and session identifiers must be exact nonempty strings of at most 100 characters.',
    );
  return value;
}
function validDate(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    /^\d{4}-\d{2}-\d{2}$/.test(value) &&
    value >= '1900-01-01' &&
    Number.isFinite(Date.parse(`${value}T00:00:00Z`)) &&
    new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value
  );
}
function date(value: unknown): string {
  if (!validDate(value))
    return fail('INVALID_COURSE_CHANGE', 'Dates must be real YYYY-MM-DD calendar dates, from year 1900 onward.');
  return value;
}
function minutes(value: unknown, stored = false): number | null {
  if (
    typeof value !== 'string' ||
    !(stored ? /^(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d{1,6})?)?$/ : /^(?:[01]\d|2[0-3]):[0-5]\d$/).test(
      value,
    )
  )
    return null;
  const [hours, mins, seconds = '0'] = value.split(':');
  return Number(hours) * 60 + Number(mins) + Number(seconds) / 60;
}
function startEpoch(row: Row): number | null {
  const mins = minutes(row.start_time, true);
  if (!validDate(row.session_date) || mins === null) return null;
  return Date.parse(`${row.session_date}T00:00:00+08:00`) + mins * 60_000;
}
function evidence(value: unknown): boolean {
  return value !== undefined && value !== null && value !== '';
}

/** Also accepts the redacted evidence flags from the management read RPC.
 * Missing/invalid date or clock values are protected, never guessed editable. */
export function protectedSession(row: Row, now: Date): boolean {
  if (!plain(row) || !(now instanceof Date) || !Number.isFinite(now.getTime())) return true;
  if (
    ['isProtected', 'hasProgress', 'hasCheckIn'].some(
      (key) => own(row, key) && row[key] !== false && row[key] !== null,
    )
  )
    return true;
  const start = startEpoch(row);
  if (start === null || start <= now.getTime() || minutes(row.end_time, true) === null) return true;
  if (evidence(row.is_checked_in) && row.is_checked_in !== false) return true;
  if (Object.keys(row).some((key) => key.startsWith('check_in_') && evidence(row[key]))) return true;
  if (evidence(row.progress_note)) return true;
  if (
    row.progress_photos !== undefined &&
    row.progress_photos !== null &&
    (!Array.isArray(row.progress_photos) || row.progress_photos.length > 0)
  )
    return true;
  return false;
}
function clean(row: Row): Row {
  const result = structuredClone(row);
  delete result.isProtected;
  delete result.hasProgress;
  delete result.hasCheckIn;
  return result;
}
function validateSchedule(row: Row): void {
  const start = minutes(row.start_time, true),
    end = minutes(row.end_time, true);
  const duration = Number(row.base_duration),
    meal = Number(row.meal_break_duration ?? 0);
  if (
    start === null ||
    end === null ||
    end <= start ||
    !Number.isFinite(duration) ||
    duration <= 0 ||
    duration > 24 ||
    !Number.isFinite(meal) ||
    meal < 0 ||
    meal > duration
  )
    fail(
      'INVALID_COURSE_CHANGE',
      'Use a same-day end time after its start, a positive base duration up to 24 hours, and a meal break between zero and that duration.',
    );
}
const fields = ['title', 'startTime', 'endTime', 'baseDuration', 'mealBreakDuration', 'assignments'] as const;
function patch(row: Row, input: unknown, target: 'course' | 'session', seed: string, create = false): Row {
  const data = object(
    input,
    target === 'session' ? [...fields, 'date'] : fields,
    create ? ['title', 'startTime', 'endTime', 'baseDuration'] : [],
  );
  if (!create && Object.keys(data).length === 0)
    fail('INVALID_COURSE_CHANGE', 'An edit patch must contain at least one field.');
  const result = clean(row);
  if (own(data, 'title')) {
    if (
      typeof data.title !== 'string' ||
      !data.title.trim() ||
      data.title.trim().length > 200 ||
      /[\u0000-\u001f\u007f]/.test(data.title)
    )
      fail('INVALID_COURSE_CHANGE', 'Course title must contain 1–200 characters without control characters.');
    result.course_name = data.title.trim();
  }
  for (const [api, db] of [
    ['startTime', 'start_time'],
    ['endTime', 'end_time'],
  ] as const) {
    if (own(data, api)) {
      if (minutes(data[api]) === null) fail('INVALID_COURSE_CHANGE', 'Times must use HH:mm.');
      result[db] = data[api];
    }
  }
  for (const [api, db] of [
    ['baseDuration', 'base_duration'],
    ['mealBreakDuration', 'meal_break_duration'],
  ] as const) {
    if (own(data, api)) {
      if (typeof data[api] !== 'number' || !Number.isFinite(data[api]))
        fail('INVALID_COURSE_CHANGE', 'Durations must be finite numbers of hours.');
      result[db] = data[api];
    }
  }
  if (own(data, 'date')) result.session_date = date(data.date);
  if (create || own(data, 'assignments'))
    Object.assign(result, planCourseAssignments(create ? null : row, data.assignments, { target, seed }));
  validateSchedule(result);
  return result;
}
function dates(value: unknown): string[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_SESSIONS)
    return fail('INVALID_COURSE_CHANGE', 'Provide between 1 and 200 distinct dates.');
  const result = value.map(date);
  if (new Set(result).size !== result.length) fail('INVALID_COURSE_CHANGE', 'Dates must not be repeated.');
  return result.sort();
}
function recurrence(input: unknown): { recurrence: string; dates: string[]; weekdays: number[] | null } {
  if (!plain(input)) return fail('INVALID_COURSE_CHANGE', 'Provide a recurrence schedule.');
  if (input.recurrence === 'single') {
    const value = object(input, ['recurrence', 'date'], ['date']);
    return { recurrence: 'single', dates: [date(value.date)], weekdays: null };
  }
  if (input.recurrence === 'specific_dates') {
    const value = object(input, ['recurrence', 'dates'], ['dates']);
    return { recurrence: 'specific_dates', dates: dates(value.dates), weekdays: null };
  }
  if (input.recurrence !== 'weekly')
    return fail('INVALID_COURSE_CHANGE', 'Recurrence must be single, weekly, or specific_dates.');
  const value = object(
    input,
    ['recurrence', 'startDate', 'endDate', 'weekdays'],
    ['startDate', 'endDate', 'weekdays'],
  );
  const start = date(value.startDate),
    end = date(value.endDate);
  if (
    end < start ||
    !Array.isArray(value.weekdays) ||
    value.weekdays.length === 0 ||
    value.weekdays.length > 7 ||
    value.weekdays.some((day: unknown) => !Number.isInteger(day) || Number(day) < 0 || Number(day) > 6) ||
    new Set(value.weekdays).size !== value.weekdays.length
  )
    fail(
      'INVALID_COURSE_CHANGE',
      'Weekly schedules require a valid inclusive date range and distinct weekdays from 0 (Sunday) to 6 (Saturday).',
    );
  const generated: string[] = [];
  for (
    let day = Date.parse(`${start}T00:00:00Z`), until = Date.parse(`${end}T00:00:00Z`);
    day <= until;
    day += 86_400_000
  ) {
    if (value.weekdays.includes(new Date(day).getUTCDay()))
      generated.push(new Date(day).toISOString().slice(0, 10));
    if (generated.length > MAX_SESSIONS)
      fail('COURSE_PLAN_TOO_LARGE', 'A course plan may affect at most 200 sessions.');
  }
  if (generated.length === 0) fail('INVALID_COURSE_CHANGE', 'The weekly schedule does not contain an occurrence.');
  return { recurrence: 'weekly', dates: generated, weekdays: [...value.weekdays].sort() };
}
function newSession(course: Row, sessionDate: string, now: Date): Row {
  const id = `agent_session_${createHash('sha256').update(`${course.id}\0${sessionDate}`).digest('hex').slice(0, 40)}`;
  const row: Row = {
    id,
    course_id: course.id,
    course_name: course.course_name,
    session_date: sessionDate,
    start_time: course.start_time,
    end_time: course.end_time,
    base_duration: course.base_duration,
    meal_break_duration: course.meal_break_duration ?? 0,
    ...inheritCourseAssignments(course, id),
    notes: '',
    is_checked_in: false,
    check_in_time: null,
    check_in_tutor_id: null,
    check_in_tutor_name: null,
    progress_note: null,
    progress_photos: [],
  };
  validateSchedule(row);
  if (protectedSession(row, now))
    fail(
      'COURSE_SESSION_PROTECTED',
      'New or rescheduled sessions must start in the future in Hong Kong time.',
      409,
    );
  return row;
}
function same(left: unknown, right: unknown): boolean {
  const stable = (value: any): any =>
    Array.isArray(value)
      ? value.map(stable)
      : plain(value)
        ? Object.fromEntries(
            Object.keys(value)
              .sort()
              .map((key) => [key, stable(value[key])]),
          )
        : value;
  return JSON.stringify(stable(left)) === JSON.stringify(stable(right));
}
function followsRecurrence(course: Row, rows: Row[]): boolean {
  if (course.recurrence === 'specific_dates') return true;
  if (!validDate(course.start_date) || !validDate(course.end_date) || course.end_date < course.start_date)
    return false;
  const actualDates = rows.map((row) => row.session_date);
  if (actualDates.some((day) => !validDate(day)) || new Set(actualDates).size !== actualDates.length) return false;
  if (course.recurrence === 'single')
    return (
      actualDates.length === 1 && actualDates[0] === course.start_date && course.start_date === course.end_date
    );
  const days = course.weekdays;
  if (
    course.recurrence !== 'weekly' ||
    !Array.isArray(days) ||
    days.length === 0 ||
    days.some((day) => !Number.isInteger(day) || day < 0 || day > 6) ||
    new Set(days).size !== days.length
  )
    return false;
  const first = Date.parse(`${course.start_date}T00:00:00Z`),
    last = Date.parse(`${course.end_date}T00:00:00Z`);
  const span = Math.round((last - first) / 86_400_000) + 1;
  let expectedCount = Math.floor(span / 7) * days.length;
  for (let offset = 0; offset < span % 7; offset++)
    if (days.includes(new Date(first + offset * 86_400_000).getUTCDay())) expectedCount++;
  return (
    actualDates.length === expectedCount &&
    actualDates.every(
      (day) =>
        day >= course.start_date &&
        day <= course.end_date &&
        days.includes(new Date(`${day}T00:00:00Z`).getUTCDay()),
    )
  );
}

/** Pure proposal only: no persistence, hidden roster reads, deletions or retries.
 * `course` changes defaults; existing sessions change only through explicit selection.
 * addDates extends the course bounds and materializes extra dates without removing old rows. */
export function planCourse(
  change: unknown,
  courseId: string,
  current: Snapshot | null,
  now: Date,
): { course: Row; sessions: Row[] } {
  identifier(courseId);
  if (!(now instanceof Date) || !Number.isFinite(now.getTime()))
    fail('INVALID_COURSE_CHANGE', 'A valid server clock is required.');
  if (!plain(change) || !['create', 'edit'].includes(change.action))
    return fail('INVALID_COURSE_CHANGE', 'Course action must be create or edit.');
  if (change.action === 'create') {
    object(change, ['action', 'course', 'schedule'], ['course', 'schedule']);
    if (current !== null) fail('COURSE_ALREADY_EXISTS', 'This course already exists.', 409);
    const generated = recurrence(change.schedule);
    const course = patch({ id: courseId, meal_break_duration: 0 }, change.course, 'course', courseId, true);
    Object.assign(course, {
      recurrence: generated.recurrence,
      weekdays: generated.weekdays,
      start_date: change.schedule.recurrence === 'weekly' ? change.schedule.startDate : generated.dates[0],
      end_date: change.schedule.recurrence === 'weekly' ? change.schedule.endDate : generated.dates.at(-1),
    });
    return { course, sessions: generated.dates.map((day) => newSession(course, day, now)) };
  }
  object(change, ['action', 'course', 'sessions', 'addDates']);
  if (!current || !plain(current.course) || current.course.id !== courseId || !Array.isArray(current.sessions))
    fail('COURSE_NOT_FOUND', 'The current course could not be confirmed.', 409);
  const existing = new Map<string, Row>();
  for (const row of current.sessions) {
    if (!plain(row) || typeof row.id !== 'string' || row.course_id !== courseId || existing.has(row.id))
      fail('COURSE_DATA_INVALID', 'The current course sessions could not be confirmed.', 503);
    existing.set(row.id, row);
  }
  if (!own(change, 'course') && !own(change, 'sessions') && !own(change, 'addDates'))
    fail('INVALID_COURSE_CHANGE', 'Provide a course patch, selected session patch, or additional dates.');
  let course = own(change, 'course')
    ? patch(current.course, change.course, 'course', courseId)
    : clean(current.course);
  const changed = new Map<string, Row>();
  let datesChanged = false;
  if (own(change, 'sessions')) {
    const selection = object(change.sessions, ['ids', 'allUpcoming', 'patch'], ['patch']);
    if (
      own(selection, 'ids') === own(selection, 'allUpcoming') ||
      (own(selection, 'allUpcoming') && selection.allUpcoming !== true)
    )
      fail('INVALID_COURSE_CHANGE', 'Select explicit session ids or allUpcoming: true, not both.');
    let selected: Row[];
    if (own(selection, 'ids')) {
      if (
        !Array.isArray(selection.ids) ||
        selection.ids.length === 0 ||
        selection.ids.length > MAX_SESSIONS ||
        new Set(selection.ids).size !== selection.ids.length
      )
        fail('INVALID_COURSE_CHANGE', 'Select between 1 and 200 distinct session ids.');
      selected = selection.ids.map((id: unknown) => {
        const row = existing.get(identifier(id));
        if (!row)
          return fail('COURSE_SESSION_NOT_FOUND', 'A selected session does not belong to this course.', 409);
        if (protectedSession(row, now))
          return fail(
            'COURSE_SESSION_PROTECTED',
            'A selected session has started or contains attendance/progress evidence.',
            409,
          );
        return row;
      });
    } else selected = current.sessions.filter((row) => !protectedSession(row, now));
    const sessionPatch = object(selection.patch, [...fields, 'date']);
    if (Object.keys(sessionPatch).length === 0)
      fail('INVALID_COURSE_CHANGE', 'An edit patch must contain at least one field.');
    if (own(sessionPatch, 'date') && (!own(selection, 'ids') || selection.ids.length !== 1))
      fail('INVALID_COURSE_CHANGE', 'Date rescheduling requires exactly one explicit session id.');
    for (const before of selected) {
      const after = patch(before, sessionPatch, 'session', before.id);
      if (protectedSession(after, now))
        fail(
          'COURSE_SESSION_PROTECTED',
          'Rescheduled sessions must still start in the future in Hong Kong time.',
          409,
        );
      if (
        after.session_date !== before.session_date &&
        current.sessions.some((row) => row.id !== after.id && row.session_date === after.session_date)
      )
        fail('COURSE_DATE_CONFLICT', 'Another session of this course already uses the requested date.', 409);
      if (after.session_date !== before.session_date) datesChanged = true;
      if (!same(clean(before), after)) changed.set(after.id, after);
    }
  }
  if (own(change, 'addDates')) {
    for (const day of dates(change.addDates)) {
      const finalRows = [...existing.values()].map((row) => changed.get(row.id) ?? row);
      if (finalRows.some((row) => row.session_date === day))
        fail('COURSE_DATE_CONFLICT', 'This course already has a session on an additional date.', 409);
      const row = newSession(course, day, now);
      if (existing.has(row.id) || changed.has(row.id))
        fail(
          'COURSE_DATE_CONFLICT',
          'The deterministic session id already exists; select that session explicitly.',
          409,
        );
      changed.set(row.id, row);
      datesChanged = true;
    }
  }
  if (changed.size > MAX_SESSIONS) fail('COURSE_PLAN_TOO_LARGE', 'A course plan may affect at most 200 sessions.');
  // Expand bounds to cover rescheduled/new lessons, never erase historical bounds.
  for (const row of changed.values()) {
    if (!validDate(course.start_date) || row.session_date < course.start_date)
      course.start_date = row.session_date;
    if (!validDate(course.end_date) || row.session_date > course.end_date) course.end_date = row.session_date;
  }
  if (datesChanged) {
    const finalRows = [...existing.values()]
      .map((row) => changed.get(row.id) ?? row)
      .concat([...changed.values()].filter((row) => !existing.has(row.id)));
    if (!followsRecurrence(course, finalRows)) {
      course.recurrence = 'specific_dates';
      course.weekdays = null;
    }
  }
  if (changed.size === 0 && same(clean(current.course), course))
    fail('COURSE_NO_CHANGES', 'The proposal does not change the course or any editable session.', 409);
  return { course, sessions: [...changed.values()] };
}

const dateSchema = {
  type: 'string',
  format: 'date',
  pattern: '^\\d{4}-\\d{2}-\\d{2}$',
  description: 'Real calendar date from 1900 onward; new sessions must start in the future (Asia/Hong_Kong).',
};
const patchProperties = {
  title: { type: 'string', minLength: 1, maxLength: 200 },
  startTime: { type: 'string', pattern: '^(?:[01]\\d|2[0-3]):[0-5]\\d$' },
  endTime: {
    type: 'string',
    pattern: '^(?:[01]\\d|2[0-3]):[0-5]\\d$',
    description: 'After startTime on the same day.',
  },
  baseDuration: {
    type: 'number',
    exclusiveMinimum: 0,
    maximum: 24,
    description: 'Existing payroll base hours; explicitly chosen, not inferred from wall-clock time.',
  },
  mealBreakDuration: { type: 'number', minimum: 0, maximum: 24, description: 'At most baseDuration.' },
  assignments: courseAssignmentsSchema,
};
const patchSchema = { type: 'object', additionalProperties: false, minProperties: 1, properties: patchProperties };
const dateListSchema = {
  type: 'array',
  items: dateSchema,
  minItems: 1,
  maxItems: MAX_SESSIONS,
  uniqueItems: true,
};
export const courseChangeSchemas = [
  {
    type: 'object',
    additionalProperties: false,
    required: ['action', 'course', 'schedule'],
    properties: {
      action: { type: 'string', const: 'create' },
      course: { ...patchSchema, required: ['title', 'startTime', 'endTime', 'baseDuration'] },
      schedule: {
        oneOf: [
          {
            type: 'object',
            additionalProperties: false,
            required: ['recurrence', 'date'],
            properties: { recurrence: { const: 'single' }, date: dateSchema },
          },
          {
            type: 'object',
            additionalProperties: false,
            required: ['recurrence', 'dates'],
            properties: { recurrence: { const: 'specific_dates' }, dates: dateListSchema },
          },
          {
            type: 'object',
            additionalProperties: false,
            required: ['recurrence', 'startDate', 'endDate', 'weekdays'],
            properties: {
              recurrence: { const: 'weekly' },
              startDate: dateSchema,
              endDate: dateSchema,
              weekdays: {
                type: 'array',
                minItems: 1,
                maxItems: 7,
                uniqueItems: true,
                items: { type: 'integer', minimum: 0, maximum: 6 },
              },
            },
          },
        ],
      },
    },
  },
  {
    type: 'object',
    additionalProperties: false,
    required: ['action'],
    anyOf: [{ required: ['course'] }, { required: ['sessions'] }, { required: ['addDates'] }],
    properties: {
      action: { type: 'string', const: 'edit' },
      course: patchSchema,
      sessions: {
        type: 'object',
        additionalProperties: false,
        required: ['patch'],
        oneOf: [
          { required: ['ids'], not: { required: ['allUpcoming'] } },
          { required: ['allUpcoming'], not: { required: ['ids'] } },
        ],
        properties: {
          ids: {
            type: 'array',
            minItems: 1,
            maxItems: MAX_SESSIONS,
            uniqueItems: true,
            items: { type: 'string', minLength: 1, maxLength: 100 },
          },
          allUpcoming: { const: true },
          patch: {
            ...patchSchema,
            properties: {
              ...patchProperties,
              date: {
                ...dateSchema,
                description: 'Only with exactly one explicit session id. Original id/history are retained.',
              },
            },
          },
        },
      },
      addDates: dateListSchema,
    },
    description:
      'Changes course defaults and/or selected future sessions only. allUpcoming skips locked history; explicit locked ids reject. Additional dates use the resulting defaults. A date change that no longer matches the complete single/weekly schedule converts it to specific_dates. No existing session is deleted. At most 200 changed/new sessions; unchanged proposals reject.',
  },
] as const;
