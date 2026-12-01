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
function params(input: Query, allowed: readonly string[]) {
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
function text(input: Query, key: string): string | undefined {
  const value = input[key];
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || !value || value.length > 200 || /[\u0000-\u001f\u007f]/.test(value)) invalid(`${key} must be a nonempty string of at most 200 characters.`);
  return value as string; // IDs are exact; never normalize prefixes, case, or spaces.
}
function choices(input: Query, key: string, allowed: readonly string[]) {
  const value = text(input, key);
  if (value !== undefined && !allowed.includes(value)) invalid(`Invalid ${key}.`);
  return value;
}
function dates(input: Query, singleId?: string) {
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
function pick(row: any, columns: string) {
  const out: Record<string, unknown> = {};
  for (const key of columns.split(',')) if (Object.hasOwn(row, key)) out[key] = row[key];
  return out;
}
async function rows(query: any, signal = AbortSignal.timeout(10_000)): Promise<any[]> {
  try {
    const result = await query.abortSignal(signal);
    if (result.error || !Array.isArray(result.data)) return unavailable();
    return result.data;
  } catch (error) {
    if (error instanceof AgentApiError) throw error;
    return unavailable();
  }
}
function page(data: any[], offset: number, asOf: string): AgentPage {
  // A short Data API page may be a server row cap. Only a confirmed empty page
  // ends traversal. This also avoids expensive exact-count queries on every GET.
  const next = data.length ? offset + data.length : null;
  if (next !== null && next > 10_000) invalid('Read window exceeded. Narrow the requested date or identifier range.');
  return { data, nextOffset: next, asOf };
}
const quote = (value: string) => JSON.stringify(value);
function branchOr(values: string[] | null) {
  if (values === null) return null;
  const list = values.map(quote).join(',');
  return `fromBranchId.in.(${list}),toBranchId.in.(${list})`;
}
function assistantIds(value: unknown): string[] {
  if (typeof value === 'string') {
    try { value = JSON.parse(value); } catch { return []; }
  }
  return Array.isArray(value) ? value.filter(row => row && typeof row === 'object' && typeof row.tutor_id === 'string').map(row => row.tutor_id) : [];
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
      let query = db.from('school_course_sessions').select(fields.sessions);
      if (sessionId !== undefined) query = query.eq('id', sessionId);
      if (courseId !== undefined) query = query.eq('course_id', courseId);
      if (range) query = query.gte('session_date', range.from).lte('session_date', range.to);
      if (allowed) {
        const list = allowed.map(quote).join(',');
        query = query.or([`main_tutor_id.in.(${list})`, `assistant_tutor_id.in.(${list})`,
          ...allowed.map(id => `assistant_tutors.cs.${quote(JSON.stringify([{ tutor_id: id }]))}`)].join(','));
      }
      const data = await rows(query.order('session_date', { ascending: true }).order('start_time', { ascending: true }).order('id', { ascending: true }).range(offset, offset + limit - 1));
      if (data.some(row => !row || typeof row.id !== 'string' || (allowed && ![row.main_tutor_id, row.assistant_tutor_id, ...assistantIds(row.assistant_tutors)].some(id => allowed.includes(id))))) return unavailable();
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
      const allowedOrigins = principal.requestFromBranchIds === undefined ? null : ids(principal.requestFromBranchIds);
      const type = choices(input, 'type', ['Material', 'Account', 'TQUK', 'Exam', 'Part', 'Certificate']);
      const status = choices(input, 'status', ['Pending', 'Pending Payment', 'Partially Confirmed', 'Confirmed', 'Shipped', 'Completed']);
      let query = db.from('applications').select(fields.requests);
      query = constrain(query, 'fromBranchId', allowedOrigins);
      if (requestId !== undefined) query = query.eq('id', requestId);
      const filter = branchOr(allowed); if (filter) query = query.or(filter);
      if (type !== undefined) query = query.eq('type', type);
      if (status !== undefined) query = query.eq('status', status);
      if (range) query = query.gte('createdAt', range.start).lt('createdAt', range.end);
      const data = await rows(query.order('createdAt', { ascending: true }).order('id', { ascending: true }).range(offset, offset + limit - 1));
      if (data.some(row => !row || typeof row.id !== 'string' || (allowedOrigins && !allowedOrigins.includes(row.fromBranchId)) || (allowed && !allowed.includes(row.fromBranchId) && !allowed.includes(row.toBranchId)))) return unavailable();
      if (data.some(row => !Array.isArray(row.items) || row.items.some(item => !item || typeof item !== 'object' || Array.isArray(item)))) return unavailable();
      return page(data.map(row => ({ ...pick(row, fields.requests), items: row.items.map(item =>
        safeScalars(item, 'itemId,requestedQty,confirmedQty,customName,isNonStock,courseName,expectedDate')) })), offset, asOf);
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
