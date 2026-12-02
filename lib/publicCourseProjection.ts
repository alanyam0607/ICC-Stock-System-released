type Row = Record<string, any>;
const validId = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(value);
const tutorId = (id: unknown) => (validId(id) && !['none', 'vacant'].includes(id) ? id : null);
const assignedTutor = (id: unknown, status: unknown) =>
  ['vacant', 'not_needed'].includes(String(status)) ? null : tutorId(id);
function assistantsFor(row: Row) {
  let source = row.assistant_tutors;
  if (typeof source === 'string') {
    try {
      source = JSON.parse(source);
    } catch {
      source = [];
    }
  }
  return Array.isArray(source)
    ? source
        .filter((a) => a && typeof a === 'object')
        .map((a) => ({
          tutor_id: assignedTutor(a.tutor_id, a.status),
          status: assignedTutor(a.tutor_id, a.status) ? 'assigned' : 'vacant',
        }))
    : [];
}

/** Public shares preserve approved progress/photo sharing, excluding payroll and private account/check-in identity. */
export function projectPublicCourse(course: Row, sessions: Row[], people: Row[]) {
  const assigned = new Set<string>();
  const pick = (row: Row, keys: string[]) =>
    Object.fromEntries(keys.filter((key) => row[key] !== undefined).map((key) => [key, row[key]]));
  const publicSessions = sessions
    .filter((row) => row.course_id === course.id)
    .map((row) => {
      const assistants = assistantsFor(row);
      const main = assignedTutor(row.main_tutor_id, row.main_tutor_status),
        assistant = assignedTutor(row.assistant_tutor_id, row.assistant_tutor_status);
      [main, assistant, ...assistants.map((a) => a.tutor_id)].forEach((id) => {
        if (id) assigned.add(id);
      });
      return {
        ...pick(row, ['course_name', 'session_date', 'start_time', 'end_time', 'base_duration']),
        id: row.id,
        course_id: row.course_id,
        main_tutor_id: main,
        assistant_tutor_id: assistant,
        assistant_tutors: assistants,
        is_checked_in: row.is_checked_in === true,
        progress_note: typeof row.progress_note === 'string' ? row.progress_note : null,
        progress_photos: Array.isArray(row.progress_photos) ? row.progress_photos.filter((photo: unknown) => typeof photo === 'string') : [],
      };
    });
  const localIds = new Map([...assigned].map((id, index) => [id, `person-${index + 1}`]));
  const users = [...assigned].map((id) => {
    const person = people.find((row) => row.id === id);
    return {
      id: localIds.get(id)!,
      full_name:
        typeof person?.full_name === 'string' && person.full_name.trim() && person.full_name !== '/'
          ? person.full_name
          : '導師',
    };
  });
  return {
    course: pick(course, ['id', 'course_name']),
    sessions: publicSessions.map((row) => ({
      ...row,
      main_tutor_id: row.main_tutor_id ? localIds.get(row.main_tutor_id) : null,
      assistant_tutor_id: row.assistant_tutor_id ? localIds.get(row.assistant_tutor_id) : null,
      assistant_tutors: row.assistant_tutors.map((a) => ({
        ...a,
        tutor_id: a.tutor_id ? localIds.get(a.tutor_id) : null,
      })),
    })),
    users,
    progressVisible: true as const,
  };
}

export function publicCourseTutorIds(sessions: Row[]): string[] {
  return [
    ...new Set(
      sessions
        .flatMap((row) => [
          assignedTutor(row.main_tutor_id, row.main_tutor_status),
          assignedTutor(row.assistant_tutor_id, row.assistant_tutor_status),
          ...assistantsFor(row).map((a) => a.tutor_id),
        ])
        .filter((id): id is string => !!id),
    ),
  ];
}
