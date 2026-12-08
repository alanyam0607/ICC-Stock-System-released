export interface PortalStaffActor {
  id: string;
  role: string;
  branchId: string;
  username: string;
  tutorId?: string | null;
}
type Row = Record<string, any>;
const normalizedStatus = (status: unknown) => (typeof status === 'string' ? status.trim().toLowerCase() : '');
const activeSlot = (status: unknown) => {
  const s = normalizedStatus(status);
  return s === '' || s === 'assigned' || s === 'leave_requested';
};
const emptyId = (value: unknown) => value == null || String(value).trim() === '';
const openPublicSlot = (isPublicPool: boolean, tutorId: unknown, status: unknown) => {
  if (!isPublicPool || !emptyId(tutorId)) return false;
  const s = normalizedStatus(status);
  return s === '' || s === 'vacant';
};
const actorMatches = (candidate: unknown, user: PortalStaffActor) => {
  if (candidate == null) return false;
  const c = String(candidate).trim().toLowerCase();
  if (!c) return false;
  return [user.id, user.username, user.tutorId].some(
    (identity) => typeof identity === 'string' && identity.trim().toLowerCase() === c,
  );
};
const payFields = ['rate', 'hour_subsidy', 'rate_subsidy', 'extra_subsidy', 'subsidy_reason', 'rate_tiers'];

/** RLS selects rows. This server-only projection protects other tutors' pay in a shared lesson. */
export function redactStaffRow(table: string, row: Row, user: PortalStaffActor): Row {
  if (!user?.id || !['master', 'admin', 'tutor', 'trainee', 'terminal'].includes(user.role)) return {};
  const result = { ...row };
  if (user.role === 'master') return result;
  if (table === 'expense_claims' && row.applicant_id !== user.id) {
    delete result.payment_account_info;
    delete result.payme_qr_url;
    delete result.master_payment_proof_url;
  }
  if (table !== 'school_courses' && table !== 'school_course_sessions') return result;
  const isPublicPool = table === 'school_course_sessions' && row.is_public_pool === true;
  const mainOwned = actorMatches(row.main_tutor_id, user) && activeSlot(row.main_tutor_status);
  const mainPublicOpen = openPublicSlot(isPublicPool, row.main_tutor_id, row.main_tutor_status);
  if (!mainOwned && !mainPublicOpen) for (const field of payFields) delete result[`main_tutor_${field}`];
  let assistants: unknown = row.assistant_tutors;
  let parseFailed = false;
  if (typeof assistants === 'string') {
    try {
      assistants = JSON.parse(assistants);
    } catch {
      parseFailed = true;
      assistants = null;
    }
  }
  const valid =
    Array.isArray(assistants) &&
    assistants.every((slot) => slot && typeof slot === 'object' && !Array.isArray(slot));
  const slots: Row[] = valid ? (assistants as Row[]) : [];
  const legacyId = typeof row.assistant_tutor_id === 'string' ? row.assistant_tutor_id.trim() : '';
  const firstOwned = slots.length
    ? actorMatches(slots[0].tutor_id, user) &&
      activeSlot(slots[0].status) &&
      (!legacyId || legacyId.toLowerCase() === 'none' || actorMatches(legacyId, user))
    : !parseFailed &&
      (assistants == null || valid) &&
      actorMatches(row.assistant_tutor_id, user) &&
      activeSlot(row.assistant_tutor_status);
  const firstPublicOpen = slots.length
    ? openPublicSlot(isPublicPool, slots[0].tutor_id, slots[0].status)
    : !parseFailed &&
      (assistants == null || valid) &&
      isPublicPool &&
      emptyId(row.assistant_tutor_id) &&
      normalizedStatus(row.assistant_tutor_status) === 'vacant';
  if (!firstOwned && !firstPublicOpen) for (const field of payFields) delete result[`assistant_tutor_${field}`];
  if (slots.length) {
    result.assistant_tutors = slots.map((slot) =>
      (actorMatches(slot.tutor_id, user) && activeSlot(slot.status)) ||
      openPublicSlot(isPublicPool, slot.tutor_id, slot.status)
        ? { ...slot }
        : Object.fromEntries(
            ['id', 'tutor_id', 'status'].filter((key) => Object.hasOwn(slot, key)).map((key) => [key, slot[key]]),
          ),
    );
  } else if (row.assistant_tutors != null) {
    // Normalize legacy JSON strings; malformed values must not leak unparsed pay.
    result.assistant_tutors = [];
  }
  return result;
}
