import { scrcDocumentUrl } from './publicCourseProjection';

export interface PublicCoursePerson {
  id: string;
  full_name?: string;
  username?: string;
  scrc_provided?: boolean;
  scrc_ref?: string;
}

export const validPublicScrcRef = (value: unknown): value is string =>
  typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);

export function publicScrcStatus(value: unknown): string {
  return value === true ? '已提供' : value === false ? '未提供' : '狀態未知';
}

/** Resolve only after an explicit document click. Nothing is stored or prefetched. */
class PublicScrcError extends Error {}

export async function fetchPublicCourseScrc(
  request: { courseId: string; sessionId: string; ref: string },
  signal?: AbortSignal,
  fetcher: typeof fetch = (input, init) => globalThis.fetch(input, init),
): Promise<string> {
  if (
    ![request.courseId, request.sessionId].every((id) => /^[A-Za-z0-9_-]{1,128}$/.test(id)) ||
    !validPublicScrcRef(request.ref)
  ) {
    throw new PublicScrcError('文件連結資料不完整，請重新整理課程後再試。');
  }
  signal?.throwIfAborted();
  const controller = new AbortController();
  const abort = () => controller.abort();
  signal?.addEventListener('abort', abort, { once: true });
  const timeout = setTimeout(abort, 20_000);
  try {
    const params = new URLSearchParams(request);
    const response = await fetcher(`/api/portal/v1/public-course-scrc?${params}`, {
      method: 'GET',
      credentials: 'same-origin',
      cache: 'no-store',
      redirect: 'error',
      signal: controller.signal,
      headers: { accept: 'application/json' },
    });
    controller.signal.throwIfAborted();
    if ([403, 404, 409, 410].includes(response.status))
      throw new PublicScrcError('此課堂的文件連結已更新或不可用，請重新整理課程後再試。');
    if (!response.ok) throw new PublicScrcError('暫時未能讀取 SCRC 文件，請稍後再試。');
    const data = await response.json();
    controller.signal.throwIfAborted();
    const url = scrcDocumentUrl(data?.url);
    if (!url) throw new PublicScrcError('文件連結格式無效，暫時無法開啟。');
    return url;
  } catch (error) {
    signal?.throwIfAborted();
    if (controller.signal.aborted) throw new PublicScrcError('讀取文件逾時，請關閉後重試。');
    if (error instanceof PublicScrcError) throw error;
    throw new PublicScrcError('暫時未能讀取 SCRC 文件，請稍後再試。');
  } finally {
    clearTimeout(timeout);
    signal?.removeEventListener('abort', abort);
  }
}
