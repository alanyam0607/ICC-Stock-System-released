type Lesson = {
  main_tutor_id?: string | null;
  main_tutor_status?: string | null;
  assistant_tutors?: unknown;
  assistant_tutor_id?: string | null;
  assistant_tutor_status?: string | null;
  is_checked_in?: boolean;
  check_in_tutor_id?: string;
  check_in_time?: string;
  check_in_tutor_name?: string;
};

function parseAssistantSlots(raw: unknown): Record<string, any>[] | null {
  if (raw == null || raw === '') return [];
  if (typeof raw === 'string') {
    try {
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : null;
    } catch {
      return null;
    }
  }
  return Array.isArray(raw) ? raw : null;
}

const isSlotVacant = (tutorId: unknown, status: unknown) => {
  const normalized = typeof status === 'string' ? status.trim().toLowerCase() : '';
  if (normalized === 'not_needed') return false;
  return normalized === 'vacant' || tutorId == null || String(tutorId).trim() === '';
};

export function lessonLeaveEdit(session: Lesson, main: boolean, index: number) {
  const status = 'leave_requested' as const;
  if (main) return { main_tutor_status: status };
  const slots = parseAssistantSlots(session.assistant_tutors);
  if (!slots || !slots.length) {
    if (index === 0 && session.assistant_tutor_id) return { assistant_tutor_status: status };
  } else if (slots[index]?.tutor_id) {
    const legacyId = typeof session.assistant_tutor_id === 'string' ? session.assistant_tutor_id.trim() : '';
    const mirror =
      index === 0 && (!legacyId || legacyId.toLowerCase() === 'none' || legacyId === slots[0].tutor_id);
    return {
      assistant_tutors: slots.map((s, i) => (i === index ? { ...s, status } : s)),
      ...(mirror ? { assistant_tutor_status: status } : {}),
    };
  }
  throw new Error('助教安排已更改，請重新載入課堂。');
}

export function lessonClaimEdit(session: Lesson, main: boolean, index: number, userId: string) {
  const slots = parseAssistantSlots(session.assistant_tutors);
  if (main) {
    const asstStillVacant =
      slots && slots.length
        ? slots.some((s) => isSlotVacant(s?.tutor_id, s?.status))
        : Boolean(session.assistant_tutor_status === 'vacant');
    return {
      main_tutor_id: userId,
      main_tutor_status: 'assigned' as const,
      is_public_pool: asstStillVacant,
    };
  }
  const mainStillVacant = isSlotVacant(session.main_tutor_id, session.main_tutor_status);
  if (slots && slots.length) {
    if (!slots[index]) throw new Error('助教名額已更改，請重新載入課堂。');
    const nextSlots = slots.map((s, i) => (i === index ? { ...s, tutor_id: userId, status: 'assigned' as const } : s));
    const asstStillVacant = nextSlots.some((s) => isSlotVacant(s?.tutor_id, s?.status));
    return {
      assistant_tutors: nextSlots,
      ...(index === 0 ? { assistant_tutor_id: userId, assistant_tutor_status: 'assigned' as const } : {}),
      is_public_pool: mainStillVacant || asstStillVacant,
    };
  }
  if (index === 0) {
    return {
      assistant_tutor_id: userId,
      assistant_tutor_status: 'assigned' as const,
      is_public_pool: mainStillVacant,
    };
  }
  throw new Error('助教名額已更改，請重新載入課堂。');
}

export function firstCheckIn(session: Lesson, id: string, name: string, now: string) {
  if (session.is_checked_in || session.check_in_time || session.check_in_tutor_id || session.check_in_tutor_name) return {};
  return { is_checked_in: true, check_in_time: now, check_in_tutor_id: id, check_in_tutor_name: name };
}
