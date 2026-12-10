import { AgentApiError, agentAllows, agentScopePrincipal, requireAgentScope, type AgentDatabase, type AgentPrincipal } from './agentTypes';
import { decodeShiftTutorNote, decodeAdminNoteAndWorkType } from './tutorShiftNotes';

type Query = Record<string, unknown>;
export interface AgentPage<T = Record<string, unknown>> { data: T[]; nextOffset: number | null; asOf: string }
const DAY = 86_400_000;
const fields = {
  branches: 'id,name,type',
  users: 'id,username,full_name,tutor_id,role,branchId',
  stocks: 'branch_id,item_id,quantity,min_threshold,is_threshold_enabled',
  items: 'id,name,sku,category,series,sort_order,picture_url,unit_price,linked_tquk_course',
  sessions: 'id,course_id,course_name,session_date,start_time,end_time,base_duration,meal_break_duration,main_tutor_id,main_tutor_status,assistant_tutor_id,assistant_tutor_status,assistant_tutors,is_public_pool,is_checked_in,check_in_time,check_in_tutor_id,progress_note',
  attendance: 'id,user_id,username,branch_id,type,purpose,timestamp,original_timestamp,lunch_minutes,verified_by,verified_at',
  shifts: 'id,tutor_id,tutor_name,branch_id,shift_date,available_start_time,available_end_time,approved_start_time,approved_end_time,status,tutor_note,admin_note,created_at,updated_at,updated_by',
  requests: 'id,type,status,fromBranchId,toBranchId,createdAt,shippedAt,referenceId,items',
} as const;

const invalid = (message: string): never => { throw new AgentApiError(400, 'INVALID_QUERY', message); };
const denied = (): never => { throw new AgentApiError(403, 'RESOURCE_FORBIDDEN', 'The requested resource is outside this agent permission.'); };
const unavailable = (): never => { throw new AgentApiError(503, 'DATA_UNAVAILABLE', 'The requested data could not be confirmed. Try again later.'); };
export function params(input: Query, allowed: readonly string[]) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) invalid('Query must be an object.');
  for (const key of Object.keys(input)) if (!['limit', 'offset', ...allowed].includes(key)) invalid(`Unknown query parameter: ${key}`);
  const integer = (key: string, fallback: number, maximum: number, minimum: number) => {
    const raw = input[key];
    if (raw === undefined) return fallback;
    if ((typeof raw !== 'number' && typeof raw !== 'string') || !/^\d+$/.test(String(raw))) invalid(`${key} must be an integer.`);
    const value = Number(raw);
    if (!Number.isSafeInteger(value) || value < minimum || value > maximum) invalid(`${key} is out of range.`);
    return value;
  };
  return { limit: integer('limit', 25, 100, 1), offset: integer('offset', 0, 10_000, 0) };
}
export function text(input: Query, key: string): string | undefined {
  const value = input[key];
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || !value || value.length > 200 || /[\u0000-\u001f\u007f]/.test(value)) invalid(`${key} must be a nonempty string of at most 200 characters.`);
  return value as string; // IDs are exact; never normalize prefixes, case, or spaces.
}
export function choices(input: Query, key: string, allowed: readonly string[]) {
  const value = text(input, key);
  if (value !== undefined && !allowed.includes(value)) invalid(`Invalid ${key}.`);
  return value;
}
export function dates(input: Query, singleId?: string) {
  const from = text(input, 'fromDate'), to = text(input, 'toDate');
  if (!from && !to && singleId) return null;
  if (!from || !to) invalid('fromDate and toDate are required together (inclusive Hong Kong dates).');
  const epoch = (value: string) => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) invalid('Dates must use YYYY-MM-DD.');
    const stamp = Date.parse(`${value}T00:00:00Z`);
    if (!Number.isFinite(stamp) || new Date(stamp).toISOString().slice(0, 10) !== value) invalid('Invalid calendar date.');
    return stamp;
  };
  const start = epoch(from!), end = epoch(to!);
  if (end < start || end - start >= 93 * DAY) invalid('Date range must be ordered and contain at most 93 days.');
  return { from: from!, to: to!, start: new Date(start - 8 * 3_600_000).toISOString(), end: new Date(end + DAY - 8 * 3_600_000).toISOString() };
}
function ids(allowed: readonly string[], requested?: string): string[] | null {
  if (!Array.isArray(allowed) || !allowed.length) denied();
  if (requested !== undefined) {
    if (!agentAllows(allowed, requested)) denied();
    return [requested];
  }
  if (allowed.includes('*')) return null;
  if (allowed.length > 100 || allowed.some(value => typeof value !== 'string' || !value || value.length > 200 || /[\u0000-\u001f\u007f]/.test(value))) denied();
  return [...new Set(allowed)];
}
function constrain(query: any, column: string, values: string[] | null) {
  return values === null ? query : values.length === 1 ? query.eq(column, values[0]) : query.in(column, values);
}
export function pick(row: any, columns: string) {
  const out: Record<string, unknown> = {};
  for (const key of columns.split(',')) if (Object.hasOwn(row, key)) out[key] = row[key];
  return out;
}
export async function rows(query: any, signal = AbortSignal.timeout(10_000)): Promise<any[]> {
  try {
    const result = await query.abortSignal(signal);
    if (result.error || !Array.isArray(result.data)) return unavailable();
    return result.data;
  } catch (error) {
    if (error instanceof AgentApiError) throw error;
    return unavailable();
  }
}
export function page(data: any[], offset: number, asOf: string): AgentPage {
  // A short Data API page may be a server row cap. Only a confirmed empty page
  // ends traversal. This also avoids expensive exact-count queries on every GET.
  const next = data.length ? offset + data.length : null;
  if (next !== null && next > 10_000) invalid('Read window exceeded. Narrow the requested date or identifier range.');
  return { data, nextOffset: next, asOf };
}
/** applications.createdAt is legacy TEXT: UTC ISO, HK YYYY-MM-DD HH:mm,
 * and HK DD/MM/YYYY HH:mm coexist. Never let Date.parse guess a slash date. */
export function applicationCreatedAt(value: unknown): number {
  if (typeof value !== 'string') return NaN;
  const iso = /^(\d{4})-(\d{2})-(\d{2})T([01]\d|2[0-3]):([0-5]\d):([0-5]\d)(?:\.\d{1,6})?(Z|[+-](?:0\d|1[0-4]):[0-5]\d)$/i.exec(value);
  const local = /^(\d{4})-(\d{2})-(\d{2}) ([01]\d|2[0-3]):([0-5]\d)(?::([0-5]\d))?$/.exec(value);
  const slash = /^(\d{2})\/(\d{2})\/(\d{4}) ([01]\d|2[0-3]):([0-5]\d)(?::([0-5]\d))?$/.exec(value);
  const match = iso ?? local ?? slash;
  if (!match) return NaN;
  const day = slash ? `${match[3]}-${match[2]}-${match[1]}` : `${match[1]}-${match[2]}-${match[3]}`;
  const midnight = new Date(`${day}T00:00:00Z`);
  if (!Number.isFinite(midnight.getTime()) || midnight.toISOString().slice(0, 10) !== day) return NaN;
  return Date.parse(iso ? value : `${day}T${match[4]}:${match[5]}:${match[6] ?? '00'}+08:00`);
}
function applicationDateFilter(range: NonNullable<ReturnType<typeof dates>>): string {
  const months = new Set<string>();
  for (let stamp = Date.parse(`${range.from}T00:00:00Z`); stamp <= Date.parse(`${range.to}T00:00:00Z`); stamp += DAY) {
    const date = new Date(stamp).toISOString(); months.add(`${date.slice(5,7)}/${date.slice(0,4)}`);
  }
  // Bound ISO candidates by calendar dates, then check their actual instants.
  // Broad boundary days also cover ISO offset/fraction representations safely.
  const isoFrom = new Date(Date.parse(`${range.from}T00:00:00Z`) - DAY).toISOString().slice(0,10);
  const isoTo = new Date(Date.parse(`${range.to}T00:00:00Z`) + 2*DAY).toISOString().slice(0,10);
  const localEnd = new Date(Date.parse(`${range.to}T00:00:00Z`) + DAY).toISOString().slice(0,10);
  return [`and(createdAt.gte.${isoFrom}T00:00:00,createdAt.lt.${isoTo}T00:00:00)`,
    `and(createdAt.gte.${JSON.stringify(`${range.from} 00:00`)},createdAt.lt.${JSON.stringify(`${localEnd} 00:00`)})`,
    ...[...months].map(month => `createdAt.like.${JSON.stringify(`*/${month} *`)}`)].join(',');
}
/** Cursor counts SQL candidates, not just returned matches. Keeps all three date
 * formats under one bounded request budget without publishing a partial page. */
export async function applicationDatePage(makeQuery: () => any, range: ReturnType<typeof dates>, limit: number, offset: number,
  valid: (row: any) => boolean): Promise<{ data: any[]; nextOffset: number | null }> {
  const signal = AbortSignal.timeout(10_000), selected: any[] = [], seen = new Set<string>();
  const filter = range ? applicationDateFilter(range) : null;
  let cursor = offset;
  while (selected.length < limit) {
    if (cursor >= 10_000) invalid('Read window exceeded. Narrow the application date range.');
    let query = makeQuery();
    if (filter) query = query.or(filter);
    const count = range ? Math.min(100, 10_000-cursor) : limit;
    if (signal.aborted) return unavailable();
    const batch = await rows(query.order('createdAt', {ascending:true}).order('id', {ascending:true}).range(cursor,cursor+count-1),signal);
    if (signal.aborted || batch.length > count) return unavailable();
    if (!batch.length) return {data:selected,nextOffset:null};
    for (const row of batch) {
      if (!row || typeof row.id !== 'string' || seen.has(row.id) || !valid(row)) return unavailable();
      seen.add(row.id); cursor++;
      if (range) {
        const time = applicationCreatedAt(row.createdAt);
        if (!Number.isFinite(time)) return unavailable();
        if (time < Date.parse(range.start) || time >= Date.parse(range.end)) continue;
      }
      selected.push(row);
      if (selected.length === limit) break;
    }
    if (!range) return {data:selected,nextOffset:cursor};
  }
  return {data:selected,nextOffset:cursor};
}

/** Session overrides are authoritative. Do not restore an obsolete legacy assistant or historical submitter. */
export function agentSessionAssignments(row: Record<string, any>): { userId: string; role: 'main' | 'assistant'; status: 'assigned' | 'leave_requested' }[] {
  const active = (value: unknown) => value == null || value === '' || value === 'assigned' || value === 'leave_requested';
  const result: { userId: string; role: 'main' | 'assistant'; status: 'assigned' | 'leave_requested' }[] = [];
  const add = (userId: unknown, role: 'main' | 'assistant', status: unknown) => {
    if (typeof userId === 'string' && userId && active(status)) result.push({ userId, role, status: status === 'leave_requested' ? status : 'assigned' });
  };
  add(row.main_tutor_id, 'main', row.main_tutor_status);
  let assistants = row.assistant_tutors;
  if (typeof assistants === 'string') { try { assistants = JSON.parse(assistants); } catch { return result; } }
  if (Array.isArray(assistants) && assistants.length) {
    for (const assistant of assistants) if (assistant && typeof assistant === 'object') add(assistant.tutor_id, 'assistant', assistant.status);
  } else if (assistants == null || Array.isArray(assistants)) add(row.assistant_tutor_id, 'assistant', row.assistant_tutor_status);
  return result;
}

const assignmentColumns = 'id,course_id,session_date,start_time,end_time,main_tutor_id,main_tutor_status,assistant_tutor_id,assistant_tutor_status,assistant_tutors';
async function assignedSessionPage(db: AgentDatabase, allowed: string[], input: Query, limit: number, offset: number, range: ReturnType<typeof dates>): Promise<{ data: any[]; nextOffset: number | null }> {
  const signal = AbortSignal.timeout(10_000), selected: string[] = [], seen = new Set<string>();
  const sessionId = text(input, 'sessionId'), courseId = text(input, 'courseId');
  const inRange = (row: any) => (!sessionId || row.id === sessionId) && (!courseId || row.course_id === courseId)
    && (!range || typeof row.session_date === 'string' && row.session_date >= range.from && row.session_date <= range.to);
  const isAssigned = (row: any) => agentSessionAssignments(row).some(assignment => allowed.includes(assignment.userId));
  let cursor = offset, ended = false;
  // Metadata only: legacy JSON-string assistants cannot be reliably matched by JSONB containment.
  // The cursor advances across candidate rows, including those that are not assigned to this user.
  while (selected.length < limit) {
    if (cursor >= 10_000) invalid('Read window exceeded. Narrow the requested date or identifier range.');
    let query = db.from('school_course_sessions').select(assignmentColumns);
    if (sessionId) query = query.eq('id', sessionId);
    if (courseId) query = query.eq('course_id', courseId);
    if (range) query = query.gte('session_date', range.from).lte('session_date', range.to);
    const batch = await rows(query.order('session_date', { ascending: true }).order('start_time', { ascending: true }).order('id', { ascending: true }).range(cursor, Math.min(cursor + 99, 9999)), signal);
    if (!batch.length) { ended = true; break; }
    if (batch.length > 100) return unavailable();
    for (const row of batch) {
      if (!row || typeof row.id !== 'string' || seen.has(row.id) || !inRange(row)) return unavailable();
      seen.add(row.id); cursor++;
      if (isAssigned(row)) selected.push(row.id);
      if (selected.length === limit) break;
    }
  }
  const found = new Map<string, any>();
  let readOffset = 0;
  while (readOffset < selected.length) {
    const batch = await rows(db.from('school_course_sessions').select(fields.sessions).in('id', selected)
      .order('id', { ascending: true }).range(readOffset, selected.length - 1), signal);
    if (!batch.length) break;
    for (const row of batch) {
      if (!row || !selected.includes(row.id) || found.has(row.id)) return unavailable();
      if (row.progress_note != null && typeof row.progress_note !== 'string') return unavailable();
      found.set(row.id, row);
    }
    readOffset += batch.length;
  }
  // Recheck after the second read: reassignment/date edits during loading cannot publish another tutor's progress.
  return { data: selected.map(id => found.get(id)).filter(row => row && inRange(row) && isAssigned(row)), nextOffset: ended ? null : cursor };
}
function safeAssistants(value: unknown) {
  if (typeof value === 'string') { try { value = JSON.parse(value); } catch { return []; } }
  return Array.isArray(value) ? value.filter(row => row && typeof row === 'object').map(row => safeScalars(row, 'id,tutor_id,status')) : [];
}
function safeScalars(row: any, columns: string) {
  const out = pick(row, columns);
  if (Object.values(out).some(value => value !== null && !['string', 'number', 'boolean'].includes(typeof value))) return unavailable();
  return out;
}
const STUDENT_APPLICATION_TYPES = new Set(['Exam', 'Account', 'Certificate', 'TQUK']);
function projectRequestItem(type: string, item: Record<string, any>) {
  const baseFields = 'itemId,requestedQty,confirmedQty,customName,isNonStock,courseName,expectedDate';
  const isStudentApp = STUDENT_APPLICATION_TYPES.has(type);
  const out = safeScalars(item, isStudentApp ? `${baseFields},studentName` : baseFields);
  if (isStudentApp) {
    const hasAccountUser = Object.hasOwn(item, 'accountUser') && item.accountUser !== undefined;
    if (hasAccountUser) {
      const raw = item.accountUser;
      if (raw !== null && typeof raw !== 'string') return unavailable();
      const trimmed = typeof raw === 'string' ? raw.trim() : '';
      out.accountLoginId = trimmed ? trimmed : null;
    } else if (type === 'Exam' || type === 'Account') {
      out.accountLoginId = null;
    }
  }
  return out;
}

/** Bounded domain reads only. This module has no mutation method or live singleton. */
function createAgentDataCore(db: AgentDatabase, principal: AgentPrincipal) {
  return {
    async branches(input: Query = {}): Promise<AgentPage> {
      requireAgentScope(principal, 'directory:read');
      const { limit, offset } = params(input, ['branchId']), asOf = new Date().toISOString();
      const allowed = ids(principal.branchIds, text(input, 'branchId'));
      const data = await rows(constrain(db.from('branches').select(fields.branches), 'id', allowed).order('id', { ascending: true }).range(offset, offset + limit - 1));
      if (data.some(row => !row || typeof row.id !== 'string' || (allowed && !allowed.includes(row.id)))) return unavailable();
      return page(data.map(row => pick(row, fields.branches)), offset, asOf);
    },

    async users(input: Query = {}): Promise<AgentPage> {
      requireAgentScope(principal, 'directory:read');
      const { limit, offset } = params(input, ['userId', 'branchId']), asOf = new Date().toISOString();
      const allowedUsers = ids(principal.userIds, text(input, 'userId')), allowedBranches = ids(principal.branchIds, text(input, 'branchId'));
      const query = constrain(constrain(db.from('users').select(fields.users), 'id', allowedUsers), 'branchId', allowedBranches);
      const data = await rows(query.order('id', { ascending: true }).range(offset, offset + limit - 1));
      if (data.some(row => !row || typeof row.id !== 'string' || (allowedUsers && !allowedUsers.includes(row.id)) || (allowedBranches && !allowedBranches.includes(row.branchId)))) return unavailable();
      return page(data.map(row => pick(row, fields.users)), offset, asOf);
    },

    async inventory(input: Query = {}): Promise<AgentPage> {
      requireAgentScope(principal, 'inventory:read');
      const { limit, offset } = params(input, ['branchId', 'itemId']), asOf = new Date().toISOString();
      const signal = AbortSignal.timeout(10_000);
      const allowed = ids(principal.branchIds, text(input, 'branchId')), itemId = text(input, 'itemId');
      let query = constrain(db.from('stocks').select(fields.stocks), 'branch_id', allowed);
      if (itemId !== undefined) query = query.eq('item_id', itemId);
      const stockRows = await rows(query.order('branch_id', { ascending: true }).order('item_id', { ascending: true }).range(offset, offset + limit - 1), signal);
      if (stockRows.length > limit || stockRows.some(row => !row || typeof row.branch_id !== 'string' || typeof row.item_id !== 'string' || typeof row.quantity !== 'number' || !Number.isFinite(row.quantity) || (allowed && !allowed.includes(row.branch_id)) || (itemId !== undefined && row.item_id !== itemId))) return unavailable();
      if (new Set(stockRows.map(row => JSON.stringify([row.branch_id, row.item_id]))).size !== stockRows.length) return unavailable();
      const itemIds = [...new Set(stockRows.map(row => row.item_id))];
      const indexed = new Map<string, Record<string, unknown>>();
      // Join only this stock page's exact IDs. Continue a server-capped page so
      // a truncated lookup never masquerades as a missing catalogue item.
      while (indexed.size < itemIds.length) {
        const catalogue = await rows(db.from('inventory_items').select(fields.items).in('id', itemIds).order('id', { ascending: true }).range(indexed.size, itemIds.length - 1), signal);
        if (!catalogue.length) break;
        for (const row of catalogue) {
          if (!row || !itemIds.includes(row.id) || indexed.has(row.id)) return unavailable();
          indexed.set(row.id, pick(row, fields.items));
        }
      }
      return page(stockRows.map(row => ({ ...pick(row, fields.stocks), item: indexed.get(row.item_id) ?? null })), offset, asOf);
    },

    async courseSessions(input: Query = {}): Promise<AgentPage> {
      requireAgentScope(principal, 'courses:read');
      const { limit, offset } = params(input, ['sessionId', 'courseId', 'userId', 'fromDate', 'toDate']), asOf = new Date().toISOString();
      const sessionId = text(input, 'sessionId'), courseId = text(input, 'courseId'), range = dates(input, sessionId);
      // Neither school table has branch_id. A branch wildcard is required for
      // unrestricted teaching management; explicit user scope means assignments.
      if (principal.userIds.includes('*') && !principal.branchIds.includes('*')) denied();
      const allowed = ids(principal.userIds, text(input, 'userId'));
      if (allowed) {
        const result = await assignedSessionPage(db, allowed, input, limit, offset, range);
        return { ...result, asOf, data: result.data.map(row => ({ ...pick(row, fields.sessions), assistant_tutors: safeAssistants(row.assistant_tutors), progress_note: row.progress_note ?? null })) };
      }
      let query = db.from('school_course_sessions').select(fields.sessions);
      if (sessionId !== undefined) query = query.eq('id', sessionId);
      if (courseId !== undefined) query = query.eq('course_id', courseId);
      if (range) query = query.gte('session_date', range.from).lte('session_date', range.to);
      const data = await rows(query.order('session_date', { ascending: true }).order('start_time', { ascending: true }).order('id', { ascending: true }).range(offset, offset + limit - 1));
      if (data.some(row => !row || typeof row.id !== 'string')) return unavailable();
      if (data.some(row => row.progress_note != null && typeof row.progress_note !== 'string')) return unavailable();
      return page(data.map(row => ({ ...pick(row, fields.sessions), assistant_tutors: safeAssistants(row.assistant_tutors), progress_note: row.progress_note ?? null })), offset, asOf);
    },

    async attendance(input: Query = {}): Promise<AgentPage> {
      requireAgentScope(principal, 'attendance:read');
      const { limit, offset } = params(input, ['logId', 'userId', 'branchId', 'fromDate', 'toDate']), asOf = new Date().toISOString();
      const logId = text(input, 'logId'), range = dates(input, logId);
      const allowedUsers = ids(principal.userIds, text(input, 'userId')), allowedBranches = ids(principal.branchIds, text(input, 'branchId'));
      let query = constrain(constrain(db.from('attendance_logs').select(fields.attendance), 'user_id', allowedUsers), 'branch_id', allowedBranches);
      if (logId !== undefined) query = query.eq('id', logId);
      // Raw events filtered by stored timestamp. original_timestamp is returned
      // separately; this page is not a paired-session/payroll calculation.
      if (range) query = query.gte('timestamp', range.start).lt('timestamp', range.end);
      const data = await rows(query.order('timestamp', { ascending: true }).order('id', { ascending: true }).range(offset, offset + limit - 1));
      if (data.some(row => !row || typeof row.id !== 'string' || (allowedUsers && !allowedUsers.includes(row.user_id)) || (allowedBranches && !allowedBranches.includes(row.branch_id)))) return unavailable();
      return page(data.map(row => pick(row, fields.attendance)), offset, asOf);
    },

    async shifts(input: Query = {}): Promise<AgentPage> {
      requireAgentScope(principal, 'shifts:read');
      const { limit, offset } = params(input, ['shiftId', 'userId', 'branchId', 'status', 'fromDate', 'toDate']), asOf = new Date().toISOString();
      const shiftId = text(input, 'shiftId'), range = dates(input, shiftId), status = choices(input, 'status', ['pending', 'approved', 'declined', 'cancelled']);
      const allowedUsers = ids(principal.userIds, text(input, 'userId')), allowedBranches = ids(principal.branchIds, text(input, 'branchId'));
      let query = constrain(constrain(db.from('tutor_shifts').select(fields.shifts), 'tutor_id', allowedUsers), 'branch_id', allowedBranches);
      if (shiftId !== undefined) query = query.eq('id', shiftId);
      if (status !== undefined) query = query.eq('status', status);
      if (range) query = query.gte('shift_date', range.from).lte('shift_date', range.to);
      const data = await rows(query.order('shift_date', { ascending: true }).order('id', { ascending: true }).range(offset, offset + limit - 1));
      if (data.some(row => !row || typeof row.id !== 'string' || (allowedUsers && !allowedUsers.includes(row.tutor_id)) || (allowedBranches && !allowedBranches.includes(row.branch_id)))) return unavailable();
      return page(data.map(row => {
        const tutor = decodeShiftTutorNote(row.tutor_note), admin = decodeAdminNoteAndWorkType(row.admin_note);
        return { ...pick(row, fields.shifts), requestedWorkTypes: tutor.workTypes ?? null, approvedWorkType: admin.approvedWorkType ?? null };
      }), offset, asOf);
    },

    async requests(input: Query = {}): Promise<AgentPage> {
      requireAgentScope(principal, 'requests:read');
      const { limit, offset } = params(input, ['requestId', 'branchId', 'type', 'status', 'fromDate', 'toDate']), asOf = new Date().toISOString();
      // Applications have branch ownership, not an applicant user ID. Do not
      // pretend a user-limited token can be enforced by matching free-text names.
      if (!principal.userIds.includes('*')) denied();
      const requestId = text(input, 'requestId'), range = dates(input, requestId), allowed = ids(principal.branchIds, text(input, 'branchId'));
      const configuredOrigins = principal.requestFromBranchIds === undefined ? null : ids(principal.requestFromBranchIds);
      const allowedOrigins = allowed === null ? configuredOrigins : configuredOrigins === null ? allowed : allowed.filter(id => configuredOrigins.includes(id));
      if (allowedOrigins?.length === 0) denied();
      const type = choices(input, 'type', ['Material', 'Account', 'TQUK', 'Exam', 'Part', 'Certificate']);
      const status = choices(input, 'status', ['Pending', 'Pending Payment', 'Partially Confirmed', 'Confirmed', 'Shipped', 'Completed']);
      const result = await applicationDatePage(() => {
        let query = constrain(db.from('applications').select(fields.requests), 'fromBranchId', allowedOrigins);
        if (requestId !== undefined) query = query.eq('id', requestId);
        if (type !== undefined) query = query.eq('type', type);
        if (status !== undefined) query = query.eq('status', status);
        return query;
      }, range, limit, offset, row => (!allowedOrigins || allowedOrigins.includes(row.fromBranchId))
        && (!requestId || row.id === requestId) && (!type || row.type === type) && (!status || row.status === status)
        && Array.isArray(row.items) && row.items.every(item => item && typeof item === 'object' && !Array.isArray(item)));
      return { ...result, asOf, data: result.data.map(row => ({ ...pick(row, fields.requests), items: row.items.map((item: Record<string, any>) =>
        projectRequestItem(row.type, item)) })) };
    },
  };
}

/** Resolve server-derived domain grants independently for every operation. */
export function createAgentData(db: AgentDatabase, principal: AgentPrincipal) {
  return {
    branches: (input: Query = {}) => createAgentDataCore(db, agentScopePrincipal(principal, 'directory:read')).branches(input),
    users: (input: Query = {}) => createAgentDataCore(db, agentScopePrincipal(principal, 'directory:read')).users(input),
    inventory: (input: Query = {}) => createAgentDataCore(db, agentScopePrincipal(principal, 'inventory:read')).inventory(input),
    courseSessions: (input: Query = {}) => createAgentDataCore(db, agentScopePrincipal(principal, 'courses:read')).courseSessions(input),
    attendance: (input: Query = {}) => createAgentDataCore(db, agentScopePrincipal(principal, 'attendance:read')).attendance(input),
    shifts: (input: Query = {}) => createAgentDataCore(db, agentScopePrincipal(principal, 'shifts:read')).shifts(input),
    requests: (input: Query = {}) => createAgentDataCore(db, agentScopePrincipal(principal, 'requests:read')).requests(input),
  };
}
