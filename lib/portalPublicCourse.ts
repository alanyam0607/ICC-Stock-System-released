import { createHmac, timingSafeEqual } from 'node:crypto';
import { AgentApiError, type AgentDatabase } from './agentTypes';
import { projectPublicCourse, publicCourseTutorIds, scrcDocumentUrl } from './publicCourseProjection';
export { projectPublicCourse } from './publicCourseProjection';

type Row = Record<string, any>;
const courseFields = 'id,course_name';
const sessionFields =
  'id,course_id,course_name,session_date,start_time,end_time,base_duration,main_tutor_id,main_tutor_status,assistant_tutor_id,assistant_tutor_status,assistant_tutors,is_checked_in';
const validId = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(value);
const failure = () =>
  new AgentApiError(503, 'PUBLIC_COURSE_UNAVAILABLE', '未能讀取公開課程摘要，請稍後再試。');

export function createPortalPublicCourse(db: AgentDatabase, secret = '', now = Date.now) {
  const enabled = Buffer.byteLength(secret) >= 32;
  const hour = () => Math.floor(now() / 3600000);
  const reference = (courseId: string, id: string, url: string, period = hour()) =>
    createHmac('sha256', secret)
      .update(JSON.stringify(['public-scrc-v1', courseId, id, url, period]))
      .digest('hex');
  const missing = () =>
    new AgentApiError(404, 'SCRC_UNAVAILABLE', '文件或導師安排可能已更新，請重新載入課表。');

  async function document(courseId: unknown, sessionId: unknown, ref: unknown) {
    if (!validId(courseId) || !validId(sessionId) || typeof ref !== 'string' || !/^[a-f0-9]{64}$/.test(ref))
      throw new AgentApiError(400, 'INVALID_SCRC_REQUEST', '請從課表選擇導師。');
    if (!enabled) throw missing();
    const signal = AbortSignal.timeout(10_000);
    const [course, lesson] = await Promise.all([
      db.from('school_courses').select('id').eq('id', courseId).limit(2).abortSignal(signal),
      db
        .from('school_course_sessions')
        .select(sessionFields)
        .eq('course_id', courseId)
        .eq('id', sessionId)
        .limit(2)
        .abortSignal(signal),
    ]);
    if (course.error || lesson.error) throw failure();
    if (
      course.data?.length !== 1 ||
      course.data[0]?.id !== courseId ||
      lesson.data?.length !== 1 ||
      lesson.data[0]?.course_id !== courseId ||
      lesson.data[0]?.id !== sessionId
    )
      throw missing();
    const ids = publicCourseTutorIds(lesson.data);
    if (!ids.length || ids.length > 50) throw missing();
    const result = await db
      .from('users')
      .select('id,scrc_url')
      .in('id', ids)
      .limit(ids.length)
      .abortSignal(signal);
    if (result.error || !Array.isArray(result.data)) throw failure();
    const period = hour();
    for (const person of result.data) {
      const url = scrcDocumentUrl(person.scrc_url);
      if (!url || !ids.includes(person.id)) continue;
      // Bind the reference to the current course, immutable account ID and current document.
      // No redirect, server-side fetch or persistent copy of the original.
      if (
        [period, period - 1].some((t) =>
          timingSafeEqual(Buffer.from(reference(courseId, person.id, url, t)), Buffer.from(ref)),
        )
      )
        return { url };
    }
    throw missing();
  }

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
          .select(includeProgress && enabled ? 'id,full_name,scrc_url' : 'id,full_name')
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
    return projectPublicCourse(
      courseResult.data[0],
      sessions,
      people,
      includeProgress && enabled ? (id, url) => reference(courseId, id, url) : undefined,
    );
  }
  return {
    read,
    document,
    async users(courseId: unknown) {
      return { users: (await read(courseId, false)).users };
    },
  };
}
