type Row = Record<string, any>;
const validId = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(value);
const tutorId = (id: unknown) => (validId(id) && !['none', 'vacant'].includes(id) ? id : null);
const assignedTutor = (id: unknown, status: unknown) =>
  [null, undefined, '', 'assigned', 'leave_requested'].includes(status as string) ? tutorId(id) : null;
// A populated assistant list supersedes the legacy mirror, including vacant slots.
function legacyAssistant(row: Row) {
  let raw = row.assistant_tutors;
  if (typeof raw === 'string' && raw) {
    try {
      raw = JSON.parse(raw);
    } catch {
      return null;
    }
  }
  if (raw != null && raw !== '' && (!Array.isArray(raw) || raw.length)) return null;
  return assignedTutor(row.assistant_tutor_id, row.assistant_tutor_status);
}

export function scrcDocumentUrl(value: unknown): string | null {
  if (
    typeof value !== 'string' ||
    value.length > 2048 ||
    !value.startsWith('https://') ||
    /[\u0000-\u0020\u007f\\]/.test(value)
  )
    return null;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && url.hostname && !url.username && !url.password ? url.href : null;
  } catch {
    return null;
  }
}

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
export function projectPublicCourse(
  course: Row,
  sessions: Row[],
  people: Row[],
  reference?: (id: string, url: string) => string,
) {
  const assigned = new Set<string>();
  const pick = (row: Row, keys: string[]) =>
    Object.fromEntries(keys.filter((key) => row[key] !== undefined).map((key) => [key, row[key]]));
  const publicSessions = sessions
    .filter((row) => row.course_id === course.id)
    .map((row) => {
      const assistants = assistantsFor(row);
      const main = assignedTutor(row.main_tutor_id, row.main_tutor_status),
        assistant = legacyAssistant(row);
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
        progress_photos: Array.isArray(row.progress_photos)
          ? row.progress_photos.filter((photo: unknown) => typeof photo === 'string')
          : [],
      };
    });
  const localIds = new Map([...assigned].map((id, index) => [id, `person-${index + 1}`]));
  const users = [...assigned].map((id) => {
    const person = people.find((row) => row.id === id);
    const url = scrcDocumentUrl(person?.scrc_url);
    return {
      id: localIds.get(id)!,
      ...(reference && person && (url || !person.scrc_url) ? { scrc_provided: !!url } : {}),
      ...(reference && url ? { scrc_ref: reference(id, url) } : {}),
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
          legacyAssistant(row),
          ...assistantsFor(row).map((a) => a.tutor_id),
        ])
        .filter((id): id is string => !!id),
    ),
  ];
}
