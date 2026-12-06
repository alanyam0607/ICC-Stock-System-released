import { createHash, randomUUID } from 'node:crypto';
import { validImgBBUrl } from './agentImageUrl';
import { AgentApiError } from './agentTypes';

export const imageLimit = 5 * 1024 * 1024;
export const formats = new Map([
  ['image/jpeg', 'jpeg'],
  ['image/png', 'png'],
  ['image/webp', 'webp'],
]);
const invalid = () =>
  new AgentApiError(
    422,
    'INVALID_IMAGE',
    'Provide a valid static JPEG, PNG or WebP image up to 5 MiB and 25 megapixels.',
  );
const unknown = () =>
  new AgentApiError(
    502,
    'UPLOAD_UNCONFIRMED',
    'ImgBB upload could not be confirmed. No claim or lesson was saved. Do not automatically retry.',
  );
const tooLarge = () =>
  new AgentApiError(413, 'IMAGE_TOO_LARGE', 'Reduce the image size before sending it again.');

// Restrict decoder input before parsing. Rotate according to EXIF, then drop metadata.
async function sanitize(bytes: Buffer, mime: string): Promise<Buffer> {
  if (!Buffer.isBuffer(bytes) || bytes.length < 12) throw invalid();
  if (bytes.length > imageLimit) throw tooLarge();
  const type = formats.get(mime);
  if (
    !(type === 'jpeg' && bytes.subarray(0, 3).toString('hex') === 'ffd8ff') &&
    !(type === 'png' && bytes.subarray(0, 8).toString('hex') === '89504e470d0a1a0a') &&
    !(
      type === 'webp' &&
      bytes.toString('latin1', 0, 4) === 'RIFF' &&
      bytes.toString('latin1', 8, 12) === 'WEBP'
    )
  )
    throw invalid();
  // libpng may otherwise read just the first frame of an APNG.
  if (type === 'png') {
    for (let i = 8; i + 12 <= bytes.length; i += 12 + bytes.readUInt32BE(i)) {
      if (bytes.toString('latin1', i + 4, i + 8) === 'acTL') throw invalid();
    }
  }
  const { default: sharp } = await import('sharp');
  let clean: Buffer;
  try {
    const img = sharp(bytes, { limitInputPixels: 25_000_000, failOn: 'warning' });
    const meta = await img.metadata();
    if (meta.format !== type || (meta.pages ?? 1) !== 1 || meta.width * meta.height > 25_000_000)
      throw invalid();
    const oriented = img.rotate().timeout({ seconds: 6 });
    clean = await (
      type === 'png'
        ? oriented.png()
        : type === 'webp'
          ? oriented.webp({ quality: 94 })
          : oriented.jpeg({ quality: 95 })
    ).toBuffer();
  } catch {
    throw invalid();
  }
  if (clean.length > 8 * 1024 * 1024) throw tooLarge();
  return clean;
}

async function imageResponse(response: Response) {
  if (!response.ok || !response.body) {
    await response.body?.cancel();
    throw unknown();
  }
  const reader = response.body.getReader();
  const parts: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const chunk = await reader.read();
    if (chunk.done) break;
    total += chunk.value.length;
    if (total > 65536) {
      await reader.cancel();
      throw unknown();
    }
    parts.push(chunk.value);
  }
  const data = JSON.parse(Buffer.concat(parts).toString('utf8'));
  if (data?.success !== true || !validImgBBUrl(data?.data?.url)) throw unknown();
  return data.data.url as string;
}

type Entry = { digest: string; expires: number; url?: string; pending: boolean };
type ImageRequest = {
  agentId: string;
  ownerId: string;
  operation: string;
  key: string;
  mime: string;
  bytes: Buffer;
  authorize: () => Promise<unknown>;
  disconnected: () => boolean;
  signal?: AbortSignal;
  onProviderRejected?: (status: number) => void;
};

export function createAgentImages(
  apiKey?: string,
  fetcher: typeof fetch = fetch,
  now: () => number = Date.now,
) {
  // Best-effort reconciliation for one running instance. No file bytes or provider deletion links retained.
  const recent = new Map<string, Entry>();
  const ttl = 10 * 60_000;
  const receipt = (url: string, replayed: boolean) => ({ uploaded: true, submitted: false, url, replayed });
  return async function upload(req: ImageRequest) {
    if (!apiKey?.trim()) throw new AgentApiError(503, 'UPLOAD_DISABLED', 'ImgBB is not configured.');
    if (!Buffer.isBuffer(req.bytes)) throw invalid();
    await req.authorize();
    const id = JSON.stringify([req.agentId, req.ownerId, req.key]);
    const digest = createHash('sha256')
      .update(JSON.stringify([req.operation, req.mime]))
      .update(req.bytes)
      .digest('hex');
    const prior = recent.get(id);
    if (prior && prior.expires > now()) {
      if (prior.digest !== digest)
        throw new AgentApiError(
          409,
          'UPLOAD_CONFLICT',
          'This upload key belongs to a different image or operation.',
        );
      if (prior.pending) throw new AgentApiError(409, 'UPLOAD_PENDING', 'This upload is still in progress.');
      if (!prior.url) throw unknown();
      return receipt(prior.url, true);
    }
    if (recent.size >= 2000)
      throw new AgentApiError(429, 'UPLOAD_BUSY', 'Upload capacity reached. Try later.');
    const entry: Entry = { digest, expires: now() + ttl, pending: true };
    recent.set(id, entry);
    let sent = false;
    try {
      const clean = await sanitize(req.bytes, req.mime);
      if (req.disconnected()) throw new AgentApiError(400, 'UPLOAD_CANCELLED', 'Upload cancelled.');
      const form = new FormData();
      form.set('key', apiKey.trim());
      form.set(
        'image',
        new Blob([new Uint8Array(clean)], { type: req.mime }),
        randomUUID() + '.' + formats.get(req.mime),
      );
      sent = true;
      const response = await fetcher('https://api.imgbb.com/1/upload', {
        method: 'POST',
        body: form,
        redirect: 'error',
        signal: req.signal ? AbortSignal.any([req.signal, AbortSignal.timeout(18000)]) : AbortSignal.timeout(18000),
      });
      try { entry.url = await imageResponse(response); }
      catch (error) {
        // Diagnostics contain status only, never provider text, URLs or keys.
        try { req.onProviderRejected?.(response.status); } catch { /* telemetry is non-authoritative */ }
        throw error;
      }
      return receipt(entry.url, false);
    } catch (error) {
      if (sent) throw unknown();
      recent.delete(id);
      throw error;
    } finally {
      entry.pending = false;
      if (sent) {
        entry.expires = now() + ttl;
        setTimeout(() => {
          if (recent.get(id) === entry) recent.delete(id);
        }, ttl).unref();
      }
    }
  };
}
