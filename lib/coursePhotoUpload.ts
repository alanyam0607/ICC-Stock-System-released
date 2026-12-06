import { validImgBBUrl } from './agentImageUrl';

// Only messages created here are safe to display. Never render provider responses.
export class CoursePhotoError extends Error {}

const MiB = 1024 * 1024;
const unreadable = () => new CoursePhotoError('讀取相片失敗。請先下載原圖，或轉成 JPEG 再選取。');

async function preparePhoto(file: File, signal: AbortSignal): Promise<Blob> {
  if (!file.size) throw unreadable();
  if (file.size > 32 * MiB) throw new CoursePhotoError('原圖超過 32 MB，請先縮細相片。');
  const image = new Image();
  const canvas = document.createElement('canvas');
  const url = URL.createObjectURL(file);
  let cancel: () => void;
  const interrupted = new Promise<never>((_, reject) => {
    cancel = () => reject(unreadable());
    signal.addEventListener('abort', cancel, { once: true });
  });
  try {
    // Let the browser decode camera formats and apply EXIF orientation. Drawing
    // to a fresh canvas also keeps the original filename and GPS metadata local.
    const loaded = new Promise<void>((resolve, reject) => {
      image.onload = () => resolve();
      image.onerror = () => reject(unreadable());
      image.src = url;
    });
    await Promise.race([loaded, interrupted]);
    if (signal.aborted || !image.naturalWidth || !image.naturalHeight) throw unreadable();
    const scale = Math.min(1, 2400 / Math.max(image.naturalWidth, image.naturalHeight));
    canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
    const context = canvas.getContext('2d');
    if (!context) throw unreadable();
    context.fillStyle = '#fff';
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    for (const quality of [0.9, 0.75]) {
      const encoded = new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/jpeg', quality));
      const jpeg = await Promise.race([encoded, interrupted]);
      if (signal.aborted || !jpeg?.size || jpeg.type !== 'image/jpeg') throw unreadable();
      if (jpeg.size <= 5 * MiB) return jpeg;
    }
    throw new CoursePhotoError('壓縮後仍超過 5 MB，請先縮細相片。');
  } finally {
    signal.removeEventListener('abort', cancel!);
    image.onload = image.onerror = null;
    image.removeAttribute('src');
    URL.revokeObjectURL(url);
    canvas.width = canvas.height = 0;
  }
}

function rejected(status: number, code: unknown): string {
  if (status === 401) return '登入已過期，請先保留進度內容再重新登入。';
  if (status === 403) return '請核對登入帳戶及這堂課的導師安排。';
  if (status === 408) return '傳送相片逾時，請檢查網絡後再選取這張相片。';
  if (status === 413) return '相片太大，請縮細後再選取。';
  if (status === 415 || status === 422) return '相片格式未能處理，請轉成 JPEG。';
  if (status === 429) return '上傳繁忙，請稍後再選取這張相片。';
  if (code === 'UPLOAD_DISABLED') return '相片服務未啟用，請聯絡管理員。';
  if (code === 'UPLOAD_UNCONFIRMED') return 'ImgBB 未確認上傳結果，請先核對再重試。';
  return 'Portal 未確認上傳結果，請先核對再重試。';
}

export async function uploadCoursePhoto(file: File, sessionId: string, signal: AbortSignal): Promise<string> {
  const controller = new AbortController();
  const cancel = () => controller.abort();
  signal.addEventListener('abort', cancel, { once: true });
  let sent = false;
  const timer = setTimeout(cancel, 90_000);
  try {
    if (signal.aborted || !sessionId) throw unreadable();
    const jpeg = await preparePhoto(file, controller.signal);
    const key = crypto.randomUUID();
    sent = true;
    const response = await fetch(`/api/portal/v1/course-sessions/${encodeURIComponent(sessionId)}/photo-upload`, {
      method: 'POST',
      credentials: 'same-origin',
      redirect: 'error',
      signal: controller.signal,
      headers: { 'Content-Type': jpeg.type, 'Idempotency-Key': key, 'X-Confirm-ImgBB': 'public' },
      body: jpeg,
    });
    const result = await response.json().catch(() => null);
    if (response.ok && result?.uploaded === true && result.submitted === false && validImgBBUrl(result.url))
      return result.url;

    const id = response.headers.get('X-Request-ID');
    const ref = id && /^[0-9a-f-]{36}$/i.test(id) ? ` · ${id}` : '';
    throw new CoursePhotoError(`${rejected(response.status, result?.error?.code ?? result?.code)}（${response.status}${ref}）`);
  } catch (error) {
    if (error instanceof CoursePhotoError) throw error;
    if (!sent) throw unreadable();
    throw new CoursePhotoError('連線中斷或逾時，上傳結果未確認。請先核對再重試。');
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', cancel);
  }
}
