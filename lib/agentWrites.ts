import { agentSessionAssignments } from './agentData';
import { createHash } from 'node:crypto';
import { AgentApiError, agentAllows, agentScopePrincipal, requireAgentScope, type AgentDatabase, type AgentPrincipal } from './agentTypes';
import { decodeShiftTutorNote, encodeShiftTutorNote } from './tutorShiftNotes';
import { validImgBBUrl } from './agentImageUrl';

type Row = Record<string, any>;
const USER_COLUMNS = 'id,username,full_name,role,branchId';
const SHIFT_COLUMNS = 'id,tutor_id,branch_id,shift_date,available_start_time,available_end_time,tutor_note,status';
const REQUEST_COLUMNS = 'id,type,status,fromBranchId,toBranchId,items,referenceId,delivery_method,recipient_name,recipient_phone,delivery_contact,delivery_phone';
const ASSIGNMENT_FIELDS = ['course_id', 'main_tutor_id', 'main_tutor_status', 'assistant_tutor_id', 'assistant_tutor_status', 'assistant_tutors'] as const;
const ASSIGNMENT_COLUMNS = `id,${ASSIGNMENT_FIELDS.join(',')}`;
const SESSION_COLUMNS = `${ASSIGNMENT_COLUMNS},progress_note,progress_photos`;
const fail = (status: number, code: string, message: string): never => { throw new AgentApiError(status, code, message); };

export function object(value: unknown, fields: string[], name = 'body'): Row {
  if (!value || typeof value !== 'object' || Array.isArray(value)
    || ![Object.prototype, null].includes(Object.getPrototypeOf(value))) return fail(400, 'INVALID_BODY', `${name} must be an object.`);
  if (Object.keys(value).some(key => !fields.includes(key))) return fail(400, 'UNKNOWN_FIELD', `${name} contains an unsupported field.`);
  try { if (Buffer.byteLength(JSON.stringify(value), 'utf8') > 65_536) return fail(413, 'BODY_TOO_LARGE', 'Request body is too large.'); }
  catch (error) { if (error instanceof AgentApiError) throw error; return fail(400, 'INVALID_BODY', 'Request body is not valid JSON.'); }
  return value as Row;
}
function text(value: unknown, name: string, max: number, empty = false): string {
  if (typeof value !== 'string' || value.length > max || (!empty && !value.trim()) || value.includes('\0')) return fail(400, 'INVALID_FIELD', `${name} is invalid.`);
  return value;
}
export function id(value: unknown, name: string): string {
  const result = text(value, name, 100);
  if (/[\u0000-\u001f\u007f]/.test(result)) return fail(400, 'INVALID_FIELD', `${name} is invalid.`);
  return result; // Match directory IDs exactly; no alias, prefix, case or whitespace normalization.
}
export function key(value: unknown): string {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{16,128}$/.test(value)) return fail(400, 'IDEMPOTENCY_KEY_REQUIRED', 'A 16–128 character Idempotency-Key is required (letters, numbers, _ or -).');
  return value;
}
export function operationId(principal: AgentPrincipal, operation: string, requestKey: string): string {
  return `AGENT-${operation}-${createHash('sha256').update(JSON.stringify([principal.id, operation, requestKey])).digest('hex')}`;
}
export function same(a: any, b: any): boolean {
  if (a === b) return true;
  if (Array.isArray(a)) return Array.isArray(b) && a.length === b.length && a.every((value, index) => same(value, b[index]));
  if (a && b && typeof a === 'object' && typeof b === 'object' && !Array.isArray(b)) {
    const keys = Object.keys(a); return keys.length === Object.keys(b).length && keys.every(key => Object.hasOwn(b, key) && same(a[key], b[key]));
  }
  return false;
}
const timeKey = (value: unknown) => typeof value === 'string' && /^\d{2}:\d{2}:00$/.test(value) ? value.slice(0, 5) : value;
export function date(value: unknown, name = 'date'): string {
  const result = text(value, name, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(result)) return fail(400, 'INVALID_DATE', 'date must be YYYY-MM-DD.');
  const parsed = new Date(`${result}T00:00:00Z`);
  if (!Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== result) return fail(400, 'INVALID_DATE', 'date is not a calendar date.');
  return result;
}
function time(value: unknown, name: string): string {
  const result = text(value, name, 5);
  if (!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(result)) return fail(400, 'INVALID_TIME', `${name} must be HH:mm.`);
  return result;
}

/** Every SDK request has its own deadline; transport errors never escape with database details. */
async function query(builder: any, signal = AbortSignal.timeout(10_000)): Promise<{ data: any; error: any }> {
  try { return await builder.abortSignal(signal); }
  catch { return { data: null, error: true }; }
}
async function readRows(builder: any, signal?: AbortSignal): Promise<Row[]> {
  const result = await query(builder, signal);
  if (result.error || !Array.isArray(result.data)) return fail(503, 'DATABASE_UNAVAILABLE', 'The database read could not be confirmed.');
  return result.data;
}
export async function readOne(db: AgentDatabase, table: string, columns: string, rowId: string): Promise<Row | null> {
  const rows = await readRows(db.from(table).select(columns).eq('id', rowId).limit(2));
  if (rows.length > 1 || (rows.length === 1 && (!rows[0] || typeof rows[0] !== 'object' || Array.isArray(rows[0]) || rows[0].id !== rowId))) {
    return fail(503, 'DATABASE_UNAVAILABLE', 'The database returned an inconsistent record.');
  }
  return rows[0] ?? null;
}
export async function requireCatalogueItems(db: AgentDatabase, itemIds: string[], category?: string): Promise<void> {
  const wanted = new Set(itemIds), found = new Set<string>();
  const signal = AbortSignal.timeout(10_000);
  let offset = 0;
  while (found.size < wanted.size) {
    let query = db.from('inventory_items').select(category ? 'id,category' : 'id').in('id', itemIds);
    if (category) query = query.eq('category', category);
    const rows = await readRows(query.order('id', { ascending: true }).range(offset, offset + itemIds.length - 1), signal);
    if (!rows.length) break;
    for (const row of rows) {
      if (!row || typeof row.id !== 'string' || !wanted.has(row.id) || found.has(row.id) || (category && row.category !== category)) return fail(503, 'DATABASE_UNAVAILABLE', 'The catalogue read could not be confirmed.');
      found.add(row.id);
    }
    offset += rows.length; // Advance by actual page size, including a low Data API row cap.
  }
  if (found.size !== wanted.size) return fail(422, 'UNKNOWN_ITEM', 'A requested catalogue item does not exist.');
}
function returnedOne(data: any, expectedId: string): Row | null {
  return Array.isArray(data) && data.length === 1 && data[0]?.id === expectedId ? data[0] : null;
}

function progressPhotos(value: unknown): string[] | null {
  if (value === null) return null;
  if (!Array.isArray(value) || value.some(photo => typeof photo !== 'string' || !photo || photo.includes('\0'))) {
    return fail(422, 'INVALID_PROGRESS', 'Existing lesson photos are malformed. Review the lesson in the Portal.');
  }
  return value;
}
function progressSections(raw: string | null): Row | null {
  let value: any;
  try { value = JSON.parse(raw ?? 'null'); } catch { return null; }
  if (value?.version !== 'multi_session_v1') return null;
  if (!Array.isArray(value.sessions) || value.sessions.length === 0 || value.sessions.length > 200) {
    return fail(422, 'INVALID_PROGRESS', 'Invalid lesson sections.');
  }
  for (const section of value.sessions) {
    if (!section || typeof section !== 'object' || Array.isArray(section)
      || (section.note != null && typeof section.note !== 'string')) return fail(422, 'INVALID_PROGRESS', 'Invalid lesson section.');
    if (Object.hasOwn(section, 'photos')) progressPhotos(section.photos);
  }
  return value;
}
function progressMetadata(value: Row | null): Row | null {
  return value && { ...value, sessions: value.sessions.map(({ note: _note, ...metadata }: Row) => metadata) };
}
function appendUnique(existing: string[], added: string[]): string[] {
  const result = [...existing], seen = new Set(existing);
  for (const photo of added) if (!seen.has(photo)) { seen.add(photo); result.push(photo); }
  return result;
}

export async function insertOnce(db: AgentDatabase, table: string, columns: string, payload: Row, matches: (row: Row) => boolean, beforeInsert?: (id: string) => Promise<void>) {
  const existing = await readOne(db, table, columns, payload.id);
  if (existing) {
    if (!matches(existing)) return fail(409, 'IDEMPOTENCY_CONFLICT', 'This Idempotency-Key already identifies a different request.');
    return { id: payload.id as string, status: String(existing.status), confirmed: true as const, replayed: true };
  }
  if (beforeInsert) await beforeInsert(payload.id);
  // INSERT only: no upsert, automatic retry, stock mutation or approval.
  const result = await query(db.from(table).insert(payload).select(columns));
  const returned = !result.error && returnedOne(result.data, payload.id);
  if (returned && matches(returned) && returned.status === payload.status) {
    return { id: payload.id as string, status: String(returned.status), confirmed: true as const, replayed: false };
  }
  let observed: Row | null;
  try { observed = await readOne(db, table, columns, payload.id); }
  catch { return fail(503, 'WRITE_UNCONFIRMED', 'The write result is unknown. Reconcile using the same Idempotency-Key.'); }
  if (observed && matches(observed)) return { id: payload.id as string, status: String(observed.status), confirmed: true as const, replayed: true };
  if (observed) return fail(409, 'IDEMPOTENCY_CONFLICT', 'This Idempotency-Key identifies a different stored request.');
  return fail(503, 'WRITE_UNCONFIRMED', 'The database has not confirmed this request. Retry only with the same Idempotency-Key.');
}

function createAgentWritesCore(db: AgentDatabase, principal: AgentPrincipal) {
  async function staff(userId: string): Promise<Row> {
    if (!agentAllows(principal.userIds, userId)) return fail(403, 'USER_NOT_ALLOWED', 'This staff account is outside the agent scope.');
    const user = await readOne(db, 'users', USER_COLUMNS, userId);
    if (!user || !['master', 'admin', 'tutor', 'trainee'].includes(user.role)) return fail(403, 'USER_NOT_ACTIVE', 'An active staff account is required.');
    return user;
  }
  async function branch(branchId: string): Promise<void> {
    if (!agentAllows(principal.branchIds, branchId)) return fail(403, 'BRANCH_NOT_ALLOWED', 'This branch is outside the agent scope.');
    if (!await readOne(db, 'branches', 'id', branchId)) return fail(422, 'UNKNOWN_BRANCH', 'The branch does not exist.');
  }
  async function submitShift(body: unknown, idempotencyKey: unknown) {
    requireAgentScope(principal, 'shifts:write');
    const requestKey = key(idempotencyKey);
    const input = object(body, ['tutorId', 'branchId', 'date', 'startTime', 'endTime', 'workType', 'note']);
    const tutorId = id(input.tutorId, 'tutorId'), branchId = id(input.branchId, 'branchId');
    const shiftDate = date(input.date), start = time(input.startTime, 'startTime'), end = time(input.endTime, 'endTime');
    if (end <= start) return fail(400, 'INVALID_TIME_RANGE', 'endTime must be later than startTime on the same day.');
    if (!['teaching', 'misc', 'both'].includes(input.workType)) return fail(400, 'INVALID_WORK_TYPE', 'workType must be teaching, misc or both.');
    const note = input.note === undefined ? '' : text(input.note, 'note', 5000, true);
    const workTypes: ('teaching' | 'misc')[] = input.workType === 'both' ? ['teaching', 'misc'] : [input.workType];
    const user = await staff(tutorId); await branch(branchId);
    const samePool = user.branchId === branchId
      || (['main', 'fortress-hill'].includes(user.branchId) && ['main', 'fortress-hill'].includes(branchId));
    if ((!principal.userIds.includes('*') || !principal.branchIds.includes('*')) && !samePool) {
      return fail(403, 'STAFF_BRANCH_MISMATCH', 'Scoped shift submissions must use the staff account home or shared-pool branch.');
    }
    const now = new Date().toISOString();
    const payload = { id: operationId(principal, 'SHIFT', requestKey), tutor_id: tutorId,
      tutor_name: user.full_name || user.username || tutorId, branch_id: branchId, shift_date: shiftDate,
      available_start_time: start, available_end_time: end, approved_start_time: null, approved_end_time: null,
      status: 'pending', tutor_note: encodeShiftTutorNote(note, workTypes), admin_note: null,
      created_at: now, updated_at: now, updated_by: `AGENT/${principal.id}` };
    return insertOnce(db, 'tutor_shifts', SHIFT_COLUMNS, payload, row => {
      const decoded = decodeShiftTutorNote(row.tutor_note);
      return row.id === payload.id && row.tutor_id === tutorId && row.branch_id === branchId && row.shift_date === shiftDate
        && timeKey(row.available_start_time) === start && timeKey(row.available_end_time) === end
        && decoded.note === note && same(decoded.workTypes, workTypes);
    });
  }

  async function createMaterialRequest(body: unknown, idempotencyKey: unknown) {
    requireAgentScope(principal, 'requests:write');
    const requestKey = key(idempotencyKey);
    const input = object(body, ['userId', 'fromBranchId', 'toBranchId', 'items', 'deliveryMethod', 'recipientName', 'recipientPhone']);
    const userId = id(input.userId, 'userId'), from = id(input.fromBranchId, 'fromBranchId'), to = id(input.toBranchId, 'toBranchId');
    if (principal.requestFromBranchIds !== undefined && !agentAllows(principal.requestFromBranchIds, from)) return fail(403, 'REQUEST_ORIGIN_NOT_ALLOWED', 'This requesting branch is outside the agent scope.');
    if (from === to) return fail(400, 'SAME_BRANCH', 'Source and destination branches must be different.');
    if (!Array.isArray(input.items) || input.items.length < 1 || input.items.length > 50) return fail(400, 'INVALID_ITEMS', 'items must contain between 1 and 50 catalogue items.');
    const items = input.items.map((raw: unknown) => {
      const item = object(raw, ['itemId', 'quantity'], 'item');
      if (!Number.isSafeInteger(item.quantity) || item.quantity < 1 || item.quantity > 10_000) return fail(400, 'INVALID_QUANTITY', 'Each quantity must be an integer between 1 and 10000.');
      return { itemId: id(item.itemId, 'itemId'), requestedQty: item.quantity as number, confirmedQty: 0 };
    }).sort((a, b) => a.itemId.localeCompare(b.itemId));
    if (new Set(items.map(item => item.itemId)).size !== items.length) return fail(400, 'DUPLICATE_ITEM', 'Each itemId must appear once.');
    const delivery = input.deliveryMethod === undefined ? 'GOGOVAN' : text(input.deliveryMethod, 'deliveryMethod', 50);
    if (!['GOGOVAN', '順豐到付'].includes(delivery)) return fail(400, 'INVALID_DELIVERY_METHOD', 'deliveryMethod must be GOGOVAN or 順豐到付.');
    const recipientName = input.recipientName === undefined ? '' : text(input.recipientName, 'recipientName', 100, true).trim();
    const recipientPhone = input.recipientPhone === undefined ? '' : text(input.recipientPhone, 'recipientPhone', 50, true).trim();
    if (delivery === '順豐到付' && (!recipientName || !recipientPhone)) return fail(400, 'RECIPIENT_REQUIRED', 'Recipient name and phone are required for 順豐到付.');
    const actor = await staff(userId);
    if (principal.ownerId) {
      // Fresh personal ownership check also protects a request whose owner was
      // demoted after bearer authentication but before this operation began.
      const owner = principal.ownerId === actor.id ? actor : await staff(principal.ownerId);
      if (!['master', 'admin'].includes(owner.role)) return fail(403, 'APPLICATION_OWNER_REQUIRED', 'An active administrator or Master owner is required.');
      if (owner.role !== 'master' && owner.branchId !== from) return fail(403, 'REQUEST_ORIGIN_NOT_ALLOWED', 'A personal administrator can request supplies only for their current home branch.');
    }
    await branch(from); await branch(to);
    if ((!principal.userIds.includes('*') || !principal.branchIds.includes('*') || principal.requestFromBranchIds && !principal.requestFromBranchIds.includes('*')) && actor.branchId !== from) {
      return fail(403, 'STAFF_BRANCH_MISMATCH', 'The requesting staff account must belong to the requesting branch.');
    }
    await requireCatalogueItems(db, items.map(item => item.itemId));
    const reference = `AGENT/${principal.id}/${userId}`;
    if (reference.length > 500) return fail(400, 'INVALID_ACTOR', 'Agent and staff identifiers are too long.');
    const payload = { id: operationId(principal, 'MAT', requestKey), fromBranchId: from, toBranchId: to,
      type: 'Material', status: 'Pending', items, createdAt: new Date().toISOString(), referenceId: reference,
      delivery_method: delivery, recipient_name: recipientName || null, recipient_phone: recipientPhone || null,
      delivery_contact: recipientName || null, delivery_phone: recipientPhone || null };
    const requested = (rows: unknown) => Array.isArray(rows) ? rows.map(row => ({ itemId: row?.itemId, requestedQty: row?.requestedQty })).sort((a, b) => String(a.itemId).localeCompare(String(b.itemId))) : null;
    return insertOnce(db, 'applications', REQUEST_COLUMNS, payload, row => row.id === payload.id
      && row.type === 'Material' && row.fromBranchId === from && row.toBranchId === to && row.referenceId === reference
      && same(requested(row.items), requested(items)) && row.delivery_method === delivery
      && (row.recipient_name ?? '') === recipientName && (row.recipient_phone ?? '') === recipientPhone
      && (row.delivery_contact ?? '') === recipientName && (row.delivery_phone ?? '') === recipientPhone);
  }

  async function assignedLesson(sessionId: unknown, tutorId: unknown, columns: string) {
    requireAgentScope(principal, 'progress:write');
    if (!principal.branchIds.includes('*') && principal.userIds.includes('*')) return fail(403, 'EXPLICIT_USER_SCOPE_REQUIRED', 'School progress requires explicit staff scope when branch scope is restricted.');
    const rowId = id(sessionId, 'sessionId'), staffId = id(tutorId, 'tutorId');
    const tutor = await staff(staffId);
    if (!agentAllows(principal.branchIds, tutor.branchId)) return fail(403, 'STAFF_BRANCH_MISMATCH', 'The staff account is outside the current branch grant.');
    const before = await readOne(db, 'school_course_sessions', columns, rowId);
    if (!before) return fail(404, 'SESSION_NOT_FOUND', 'The lesson session does not exist.');
    if (ASSIGNMENT_FIELDS.some(field => !Object.hasOwn(before, field))) return fail(503, 'DATABASE_UNAVAILABLE', 'The lesson assignment could not be confirmed.');
    const assigned = (row: Row) => agentSessionAssignments(row).some(entry => entry.userId === staffId);
    if (!assigned(before)) return fail(403, 'NOT_ASSIGNED', 'This staff account is not currently assigned to this lesson.');
    return { rowId, tutorId: staffId, before, assigned };
  }

  async function authorizePhotoUpload(sessionId: unknown, tutorId: unknown) {
    requireAgentScope(principal, 'progress:write');
    if (!principal.ownerId) return fail(403, 'PERSONAL_AGENT_REQUIRED', 'A personal agent key is required for photo upload.');
    const authorized = await assignedLesson(sessionId, tutorId, ASSIGNMENT_COLUMNS);
    return { sessionId: authorized.rowId, tutorId: authorized.tutorId, authorized: true as const };
  }

  async function updateProgress(sessionId: unknown, body: unknown) {
    requireAgentScope(principal, 'progress:write');
    const input = object(body, ['tutorId', 'expectedProgressNote', 'progressNote', 'appendPhotos', 'sectionIndex', 'confirmPublicSharing']);
    const expected = input.expectedProgressNote === null ? null : text(input.expectedProgressNote, 'expectedProgressNote', 20_000, true);
    const desired = input.progressNote === null && expected === null ? null : text(input.progressNote, 'progressNote', 20_000, true);
    if (input.confirmPublicSharing !== undefined && typeof input.confirmPublicSharing !== 'boolean') return fail(400, 'INVALID_FIELD', 'confirmPublicSharing must be a boolean.');
    let added: string[] = [];
    if (input.appendPhotos !== undefined) {
      if (!principal.ownerId) return fail(403, 'PERSONAL_AGENT_REQUIRED', 'A personal agent key is required for attaching photos.');
      if (!Array.isArray(input.appendPhotos) || input.appendPhotos.length < 1 || input.appendPhotos.length > 8
        || !input.appendPhotos.every(validImgBBUrl)) return fail(400, 'INVALID_PHOTOS', 'appendPhotos must contain 1–8 direct HTTPS ImgBB image links.');
      if (input.confirmPublicSharing !== true) return fail(400, 'PUBLIC_SHARING_CONFIRMATION_REQUIRED', 'Explicitly confirm public sharing before attaching photos.');
      added = [...new Set<string>(input.appendPhotos)];
    }
    const expectedSections = progressSections(expected), desiredSections = progressSections(desired);
    if (!same(progressMetadata(expectedSections), progressMetadata(desiredSections))) {
      return fail(422, 'PROGRESS_STRUCTURE_CHANGED', 'Keep the existing sections, photos and metadata. Edit only section notes; use appendPhotos to add photos.');
    }
    if (input.sectionIndex !== undefined && (!added.length || !desiredSections)) return fail(400, 'INVALID_SECTION', 'sectionIndex applies only when attaching photos to a structured lesson.');
    let finalNote = desired;
    if (added.length && desiredSections) {
      if (!Number.isInteger(input.sectionIndex) || input.sectionIndex < 0 || input.sectionIndex >= desiredSections.sessions.length) {
        return fail(400, 'INVALID_SECTION', 'Select the zero-based sectionIndex for the attached photos.');
      }
      const section = desiredSections.sessions[input.sectionIndex];
      section.photos = appendUnique(progressPhotos(section.photos ?? null) ?? [], added);
      finalNote = JSON.stringify(desiredSections);
      if (finalNote.length > 20_000) return fail(413, 'PROGRESS_TOO_LARGE', 'The merged lesson progress exceeds the supported size.');
    }
    const { rowId, before, assigned } = await assignedLesson(sessionId, input.tutorId, SESSION_COLUMNS);
    if (!Object.hasOwn(before, 'progress_note') || !Object.hasOwn(before, 'progress_photos')
      || (before.progress_note !== null && typeof before.progress_note !== 'string')) return fail(503, 'DATABASE_UNAVAILABLE', 'The lesson progress snapshot was incomplete.');
    const beforePhotos = progressPhotos(before.progress_photos);
    // A repeated request may observe additional photos added later. Confirm only
    // the exact requested note and the already-present requested attachments.
    const receipt = (row: Row, replayed: boolean) => ({ id: rowId, progressNote: row.progress_note as string | null,
      photoCount: new Set(progressPhotos(row.progress_photos) ?? []).size, confirmed: true as const, replayed });
    if (before.progress_note === finalNote && added.every(photo => (beforePhotos ?? []).includes(photo))) return receipt(before, true);
    if (before.progress_note !== expected) return fail(409, 'PROGRESS_CONFLICT', 'The lesson progress changed. Read it again before replacing it.');
    const sectionPhotos = desiredSections ? desiredSections.sessions.flatMap((section: Row) => progressPhotos(section.photos ?? null) ?? []) : [];
    const finalPhotos = added.length ? appendUnique(beforePhotos ?? [], [...sectionPhotos, ...added]) : beforePhotos;
    const patch: Row = { progress_note: finalNote };
    if (added.length) patch.progress_photos = finalPhotos;
    // Do not flatten structured evidence, replace null with [] on text-only edits,
    // or overwrite a photo/assignment change made since this fresh read.
    object(patch, ['progress_note', 'progress_photos'], 'merged progress');
    const casFields = ['progress_note', ...(added.length ? ['progress_photos'] : []), ...ASSIGNMENT_FIELDS];
    const casQuery = new URLSearchParams({ id: `eq.${rowId}`, select: SESSION_COLUMNS });
    for (const field of casFields) {
      const value = before[field];
      casQuery.set(field, value === null ? 'is.null' : `eq.${['assistant_tutors', 'progress_photos'].includes(field) ? JSON.stringify(value) : value}`);
    }
    // Legacy inline image payloads cannot safely fit an exact PostgREST query
    // filter. Keep them unchanged and reject before any attempted write.
    if (casQuery.toString().length > 16_384) return fail(413, 'PROGRESS_CAS_TOO_LARGE', 'The existing progress snapshot is too large for a safe conditional update. Review it in the Portal.');
    let update = db.from('school_course_sessions').update(patch).eq('id', rowId);
    for (const field of casFields) {
      const value = before[field];
      update = value === null ? update.is(field, null)
        : update.eq(field, ['assistant_tutors', 'progress_photos'].includes(field) ? JSON.stringify(value) : value);
    }
    const assignmentMatches = (row: Row) => ASSIGNMENT_FIELDS.every(field => Object.hasOwn(row, field) && same(row[field], before[field]));
    const matches = (row: Row) => row.progress_note === finalNote && (!added.length || same(row.progress_photos, finalPhotos)) && assignmentMatches(row) && assigned(row);
    const result = await query(update.select(SESSION_COLUMNS));
    const returned = !result.error && returnedOne(result.data, rowId);
    if (returned && matches(returned)) return receipt(returned, false);
    let current: Row | null;
    try { current = await readOne(db, 'school_course_sessions', SESSION_COLUMNS, rowId); }
    catch { return fail(503, 'WRITE_UNCONFIRMED', 'The progress update could not be confirmed. Read the lesson before retrying.'); }
    if (current && matches(current)) return receipt(current, true);
    if (!result.error || (current && (!assignmentMatches(current) || current.progress_note !== expected || (added.length && !same(current.progress_photos, beforePhotos))))) return fail(409, 'PROGRESS_CONFLICT', 'The lesson progress, photos or tutor assignment changed. Read it again.');
    return fail(503, 'WRITE_UNCONFIRMED', 'The progress update has not been confirmed. Read the lesson before retrying.');
  }

  return { submitShift, createMaterialRequest, updateProgress, authorizePhotoUpload };
}

/** Keep resource grants separate: staffing rights never grant stock/request access. */
export function createAgentWrites(db: AgentDatabase, principal: AgentPrincipal) {
  return {
    submitShift: (body: unknown, idempotencyKey: unknown) => createAgentWritesCore(db, agentScopePrincipal(principal, 'shifts:write')).submitShift(body, idempotencyKey),
    createMaterialRequest: (body: unknown, idempotencyKey: unknown) => createAgentWritesCore(db, agentScopePrincipal(principal, 'requests:write')).createMaterialRequest(body, idempotencyKey),
    authorizePhotoUpload: (sessionId: unknown, tutorId: unknown) => createAgentWritesCore(db, agentScopePrincipal(principal, 'progress:write')).authorizePhotoUpload(sessionId, tutorId),
    updateProgress: (sessionId: unknown, body: unknown) => createAgentWritesCore(db, agentScopePrincipal(principal, 'progress:write')).updateProgress(sessionId, body),
  };
}
