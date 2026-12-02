type Lesson = {
  assistant_tutors?: unknown;
  assistant_tutor_id?: string;
  is_checked_in?: boolean;
  check_in_tutor_id?: string;
  check_in_time?: string;
  check_in_tutor_name?: string;
};

export function lessonLeaveEdit(session: Lesson, main: boolean, index: number) {
  const status = 'leave_requested' as const;
  if (main) return { main_tutor_status: status };
  const raw = session.assistant_tutors;
  const slots = typeof raw === 'string' && raw ? JSON.parse(raw) : raw;
  if (!slots || (Array.isArray(slots) && !slots.length)) {
    if (index === 0 && session.assistant_tutor_id) return { assistant_tutor_status: status };
  } else if (Array.isArray(slots) && slots[index]?.tutor_id) {
    const mirror = index === 0 && (!session.assistant_tutor_id || session.assistant_tutor_id === slots[0].tutor_id);
    return {
      assistant_tutors: slots.map((s, i) => i === index ? { ...s, status } : s),
      ...(mirror ? { assistant_tutor_status: status } : {}),
    };
  }
  throw new Error('助教安排已更改，請重新載入課堂。');
}

export function firstCheckIn(session: Lesson, id: string, name: string, now: string) {
  if (session.is_checked_in || session.check_in_time || session.check_in_tutor_id || session.check_in_tutor_name) return {};
  return { is_checked_in: true, check_in_time: now, check_in_tutor_id: id, check_in_tutor_name: name };
}
