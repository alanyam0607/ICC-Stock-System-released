import type express from 'express';
import { createAgentImages, formats, imageLimit } from './agentImages';
import { agentSessionAssignments } from './agentData';
import { id as exactId } from './agentWrites';
import { AgentApiError, type AgentDatabase } from './agentTypes';
import type { createPortalAuth } from './portalAuth';

const FIELDS = [
  'id',
  'course_id',
  'main_tutor_id',
  'main_tutor_status',
  'assistant_tutor_id',
  'assistant_tutor_status',
  'assistant_tutors',
];
const fail = (status: number, code: string, message: string): never => {
  throw new AgentApiError(status, code, message);
};
const timeoutError = () =>
  new AgentApiError(504, 'UPLOAD_UNCONFIRMED', '未能確認上傳結果，請保留原圖片及上傳編號核對，勿自動重試。');
const validUserId = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length > 0 &&
  value.length <= 128 &&
  Boolean(value.trim()) &&
  !/[\u0000-\u001f\u007f]/.test(value);

function singleHeader(req: express.Request, name: string, required = true): string | undefined {
  const values = req.rawHeaders
    .filter((_, index) => index % 2 === 0)
    .filter((value) => value.toLowerCase() === name);
  const value = req.headers[name];
  if (values.length > 1 || (required && values.length !== 1) || (value !== undefined && typeof value !== 'string'))
    return fail(400, 'INVALID_UPLOAD_HEADERS', '圖片上傳標頭格式錯誤。');
  return value as string | undefined;
}
async function bounded<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) {
    void work.catch(() => {});
    throw timeoutError();
  }
  let stop!: () => void;
  const aborted = new Promise<never>((_, reject) => {
    stop = () => reject(timeoutError());
    signal.addEventListener('abort', stop, { once: true });
  });
  try {
    return await Promise.race([work, aborted]);
  } finally {
    signal.removeEventListener('abort', stop);
  }
}
function readImage(req: express.Request, signal: AbortSignal, timeoutMs: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let length = 0;
    const cleanup = () => {
      clearTimeout(timer);
      req.off('data', data);
      req.off('end', end);
      req.off('error', error);
      req.off('aborted', abort);
      signal.removeEventListener('abort', abort);
    };
    const error = () => finish(new AgentApiError(400, 'INVALID_IMAGE_BODY', '未能讀取圖片，請保留原圖。'));
    const abort = () => finish(timeoutError());
    const finish = (problem?: Error) => {
      cleanup();
      if (problem) {
        req.pause();
        reject(problem);
      } else resolve(Buffer.concat(chunks, length));
    };
    const data = (value: Buffer) => {
      if (!Buffer.isBuffer(value)) return error();
      length += value.length;
      if (length > imageLimit) return finish(new AgentApiError(413, 'IMAGE_TOO_LARGE', '每張圖片上限為 5 MiB。'));
      chunks.push(value);
    };
    const end = () => (length ? finish() : error());
    const timer = setTimeout(
      () => finish(new AgentApiError(408, 'IMAGE_READ_TIMEOUT', '圖片傳送逾時，尚未開始上傳。')),
      timeoutMs,
    ).unref();
    req.on('data', data);
    req.once('end', end);
    req.once('error', error);
    req.once('aborted', abort);
    signal.addEventListener('abort', abort, { once: true });
    if (signal.aborted || req.aborted) abort();
    else if (req.readableEnded) error();
  });
}

export function createPortalCoursePhotos(options: {
  database: AgentDatabase;
  auth: ReturnType<typeof createPortalAuth>;
  imgBBKey?: string;
  imageFetcher?: typeof fetch;
  diagnostic?: (event: {
    event: 'portal_photo_upload_rejected';
    requestId: string;
    providerStatus: number;
  }) => void;
  readTimeoutMs?: number;
  timeoutMs?: number;
}) {
  const upload = createAgentImages(options.imgBBKey, options.imageFetcher);
  const counts = new Map<string, number>();
  let active = 0;
  return async (req: express.Request, res: express.Response, cookie: string): Promise<void> => {
    const sessionId = exactId(req.params.id, 'sessionId');
    if (Object.keys(req.query).length)
      return fail(400, 'INVALID_UPLOAD_QUERY', '請選擇一堂課堂，不接受額外參數。');
    for (const name of ['cookie', 'origin', 'content-type', 'idempotency-key', 'x-confirm-imgbb'])
      singleHeader(req, name);
    if (singleHeader(req, 'content-encoding', false) !== undefined)
      return fail(415, 'INVALID_IMAGE_TYPE', '請直接傳送未壓縮的 JPEG、PNG 或 WebP 圖片。');
    const mime = singleHeader(req, 'content-type')!;
    if (!formats.has(mime)) return fail(415, 'INVALID_IMAGE_TYPE', '只接受 JPEG、PNG 或 WebP 圖片。');
    if (singleHeader(req, 'x-confirm-imgbb') !== 'public')
      return fail(400, 'IMGBB_CONSENT_REQUIRED', '請先確認圖片將託管於公開 ImgBB。');
    const key = singleHeader(req, 'idempotency-key')!;
    if (!/^[A-Za-z0-9_-]{16,128}$/.test(key))
      return fail(400, 'IDEMPOTENCY_KEY_REQUIRED', '請使用一個有效的圖片上傳編號。');
    const declared = singleHeader(req, 'content-length', false);
    if (declared !== undefined && (!/^\d+$/.test(declared) || Number(declared) > imageLimit))
      return fail(413, 'IMAGE_TOO_LARGE', '每張圖片上限為 5 MiB。');
    const ownerKey = options.auth.rateIdentity(cookie);
    if (active >= 6 || (counts.get(ownerKey) ?? 0) >= 2) {
      res.setHeader('Retry-After', '10');
      return fail(429, 'UPLOAD_BUSY', '同時上傳圖片較多，請稍後再試。');
    }
    active++;
    counts.set(ownerKey, (counts.get(ownerKey) ?? 0) + 1);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), Math.min(options.timeoutMs ?? 75_000, 75_000)).unref();
    const abort = () => controller.abort();
    req.once('aborted', abort);
    res.once('close', abort);
    let ownerId: string | undefined;
    const authorize = async () => {
      const readSignal = AbortSignal.any([controller.signal, AbortSignal.timeout(10_000)]);
      const actor = await options.auth.authenticate(cookie, readSignal);
      if (actor.requiresPasswordChange) return fail(403, 'PASSWORD_CHANGE_REQUIRED', '請先更改預設密碼。');
      const user = actor.user;
      if (
        !validUserId(user.id) ||
        !['master', 'admin', 'tutor', 'trainee'].includes(user.role) ||
        (ownerId && ownerId !== user.id)
      )
        return fail(403, 'COURSE_PHOTO_FORBIDDEN', '目前帳戶不能上傳這堂課的相片。');
      ownerId = user.id;
      let result: any;
      try {
        result = await options.database
          .from('school_course_sessions')
          .select(FIELDS.join(','))
          .eq('id', sessionId)
          .limit(2)
          .abortSignal(readSignal);
      } catch {
        return fail(503, 'COURSE_PHOTO_UNAVAILABLE', '未能確認課堂權限，尚未上傳。');
      }
      if (result?.error || !Array.isArray(result?.data) || result.data.length > 1)
        return fail(503, 'COURSE_PHOTO_UNAVAILABLE', '未能確認課堂權限，尚未上傳。');
      const row = result.data[0];
      if (!row) return fail(404, 'SESSION_NOT_FOUND', '找不到指定課堂。');
      if (row.id !== sessionId || FIELDS.some((field) => !Object.hasOwn(row, field)))
        return fail(503, 'COURSE_PHOTO_UNAVAILABLE', '未能確認課堂安排，尚未上傳。');
      if (
        user.role !== 'master' &&
        !agentSessionAssignments(row).some((assignment) => assignment.userId === user.id)
      )
        return fail(403, 'COURSE_PHOTO_FORBIDDEN', '只可上傳自己獲指派課堂的相片。');
    };
    try {
      // rateIdentity has verified the signed cookie before buffering. One fresh
      // user + lesson check follows the transfer, before both send and replay.
      if (!options.imgBBKey?.trim()) return fail(503, 'UPLOAD_DISABLED', '系統尚未設定圖片上傳服務。');
      const bytes = await readImage(req, controller.signal, Math.min(options.readTimeoutMs ?? 40_000, 40_000));
      const authorization = authorize();
      await bounded(authorization, controller.signal);
      const result = await bounded(
        upload({
          bytes,
          mime,
          key,
          agentId: ownerKey,
          ownerId: ownerId!,
          operation: JSON.stringify(['portal-course-photo', sessionId]),
          signal: controller.signal,
          authorize: () => authorization,
          disconnected: () => controller.signal.aborted || req.aborted || res.destroyed,
          onProviderRejected: (providerStatus) =>
            options.diagnostic?.({
              event: 'portal_photo_upload_rejected',
              requestId: res.locals.requestId,
              providerStatus,
            }),
        }),
        controller.signal,
      );
      if (!res.destroyed)
        res.status(result.replayed ? 200 : 201).json({ requestId: res.locals.requestId, ...result });
    } catch (error) {
      if (!req.complete) {
        res.setHeader('Connection', 'close');
        res.once('finish', () => req.destroy());
      }
      if (!res.destroyed) throw error;
    } finally {
      clearTimeout(timer);
      req.off('aborted', abort);
      res.off('close', abort);
      active--;
      const left = (counts.get(ownerKey) ?? 1) - 1;
      if (left) counts.set(ownerKey, left);
      else counts.delete(ownerKey);
    }
  };
}
