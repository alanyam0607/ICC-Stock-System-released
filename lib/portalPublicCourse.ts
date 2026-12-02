import { AgentApiError, type AgentDatabase } from './agentTypes';
import { projectPublicCourse, publicCourseTutorIds } from './publicCourseProjection';
export { projectPublicCourse } from './publicCourseProjection';

type Row = Record<string, any>;
const courseFields = 'id,course_name';
const sessionFields =
  'id,course_id,course_name,session_date,start_time,end_time,base_duration,main_tutor_id,main_tutor_status,assistant_tutor_id,assistant_tutor_status,assistant_tutors,is_checked_in';
const validId = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(value);
const failure = () => new AgentApiError(503, 'PUBLIC_COURSE_UNAVAILABLE', '未能讀取公開課程摘要，請稍後再試。');

export function createPortalPublicCourse(db: AgentDatabase) {
  async function read(courseId: unknown, includeProgress = true) {
    if (!validId(courseId)) throw new AgentApiError(400, 'INVALID_COURSE', '課程格式錯誤。');
    const signal = AbortSignal.timeout(10_000);
    const courseResult = await db
      .from('school_courses')
      .select(courseFields)
      .eq('id', courseId)
      .limit(2)
      .abortSignal(signal);
    if (courseResult.error || !Array.isArray(courseResult.data)) throw failure();
    if (!courseResult.data.length) throw new AgentApiError(404, 'COURSE_NOT_FOUND', '找不到課程。');
    if (courseResult.data.length !== 1 || courseResult.data[0]?.id !== courseId) throw failure();
    const sessions: Row[] = [],
      seen = new Set<string>();
    for (;;) {
      signal.throwIfAborted();
      const result = await db
        .from('school_course_sessions')
        .select(sessionFields + (includeProgress ? ',progress_note,progress_photos' : ''))
        .eq('course_id', courseId)
        .order('session_date')
        .order('id')
        .range(sessions.length, sessions.length + 99)
        .abortSignal(signal);
      if (result.error || !Array.isArray(result.data)) throw failure();
      if (!result.data.length) break;
      for (const row of result.data) {
        if (!validId(row?.id) || row.course_id !== courseId || seen.has(row.id)) throw failure();
        seen.add(row.id);
        sessions.push(row);
      }
      if (sessions.length > 2000) throw failure();
    }
    const ids = publicCourseTutorIds(sessions);
    const people: Row[] = [];
    for (let batch = 0; batch < ids.length; batch += 50) {
      const chunk = ids.slice(batch, batch + 50),
        found = new Set<string>();
      for (;;) {
        signal.throwIfAborted();
        const result = await db
          .from('users')
          .select('id,full_name')
          .in('id', chunk)
          .order('id')
          .range(found.size, found.size + 49)
          .abortSignal(signal);
        if (result.error || !Array.isArray(result.data)) throw failure();
        if (!result.data.length) break;
        for (const row of result.data) {
          if (!row || !chunk.includes(row.id) || found.has(row.id)) throw failure();
          found.add(row.id);
          people.push(row);
        }
      }
    }
    return projectPublicCourse(courseResult.data[0], sessions, people);
  }
  return {
    read,
    async users(courseId: unknown) {
      return { users: (await read(courseId, false)).users };
    },
  };
}
