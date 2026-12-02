export interface PortalStaffActor {
  id: string;
  role: string;
  branchId: string;
  username: string;
}
type Row = Record<string, any>;
const activeSlot = (status: unknown) =>
  status == null || status === '' || status === 'assigned' || status === 'leave_requested';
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
  const mainOwned = row.main_tutor_id === user.id && activeSlot(row.main_tutor_status);
  if (!mainOwned) for (const field of payFields) delete result[`main_tutor_${field}`];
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
  const firstOwned = slots.length
    ? slots[0].tutor_id === user.id &&
      activeSlot(slots[0].status) &&
      (!row.assistant_tutor_id || row.assistant_tutor_id === user.id)
    : !parseFailed &&
      (assistants == null || valid) &&
      row.assistant_tutor_id === user.id &&
      activeSlot(row.assistant_tutor_status);
  if (!firstOwned) for (const field of payFields) delete result[`assistant_tutor_${field}`];
  if (slots.length) {
    result.assistant_tutors = slots.map((slot) =>
      slot.tutor_id === user.id && activeSlot(slot.status)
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
