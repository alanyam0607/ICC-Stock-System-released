import type { PublicCoursePerson } from './publicCourseScrc';

export interface PublicCourseSnapshot {
  course: { id: string; course_name: string } | null;
  sessions: any[];
  users: PublicCoursePerson[];
  progressVisible: true;
}

/** One public, privacy-filtered endpoint. Never fall back to protected tables or browser caches. */
export async function readPublicCourseSnapshot(
  courseId: string,
  signal?: AbortSignal,
  fetcher: typeof fetch = (input, init) => globalThis.fetch(input, init),
): Promise<PublicCourseSnapshot> {
  const response = await fetcher(`/api/portal/v1/public-course?courseId=${encodeURIComponent(courseId)}`, {
    credentials: 'same-origin',
    cache: 'no-store',
    redirect: 'error',
    signal,
    headers: { accept: 'application/json' },
  });
  signal?.throwIfAborted();
  if (response.status === 404) return { course: null, sessions: [], users: [], progressVisible: true };
  if (!response.ok) throw new Error('未能確認公開課程摘要，請稍後重試。');
  const data = await response.json();
  signal?.throwIfAborted();
  if (
    !data ||
    data.course?.id !== courseId ||
    !Array.isArray(data.sessions) ||
    !Array.isArray(data.users) ||
    data.sessions.some((row: any) => !row || typeof row.id !== 'string' || row.course_id !== courseId) ||
    data.users.some((row: any) => !row || typeof row.id !== 'string') ||
    data.progressVisible !== true
  ) {
    throw new Error('公開課程摘要不完整，請重新載入。');
  }
  return data;
}
