import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { IncomingMessage, ServerResponse } from 'node:http';
import { Duplex } from 'node:stream';
import type { Socket } from 'node:net';
import express from 'express';
import sharp from 'sharp';
import { createPortalRouter } from '../lib/portalApi';
import { AgentApiError } from '../lib/agentTypes';
import { imageLimit } from '../lib/agentImages';

const origin = 'https://portal.icancode.app';
const sessionId = 'lesson@legacy.example';
const path = '/api/portal/v1/course-sessions/' + encodeURIComponent(sessionId) + '/photo-upload';
const token = 'fixture-cookie';
const requestKey = 'fixture-photo-key-0001';
const baseLesson = () => ({
  id: sessionId,
  course_id: 'course-1',
  main_tutor_id: 'tutor@example.test',
  main_tutor_status: 'assigned',
  assistant_tutor_id: null,
  assistant_tutor_status: null,
  assistant_tutors: [],
});
const image = (format: 'png' | 'jpeg' | 'webp' = 'png') =>
  sharp({ create: { width: 3, height: 3, channels: 3, background: 'blue' } })
    [format]()
    .toBuffer();
const provider = () =>
  Response.json({
    success: true,
    data: { url: 'https://i.ibb.co/fixture/lesson.png', delete_url: 'never-return' },
  });
function fixture(edits: Record<string, any> = {}) {
  const state = {
    user: { id: 'tutor@example.test', username: 'fixture', role: 'tutor', branchId: 'another-school' },
    lesson: baseLesson() as any,
    passwordChange: false,
    authError: null as Error | null,
    databaseError: false,
    calls: [] as any[],
    uploads: 0,
    diagnostics: [] as any[],
    provider: async (_url: unknown, _init?: RequestInit) => provider(),
  };
  const auth: any = {
    rateIdentity(cookie: string) {
      state.calls.push(['envelope', cookie]);
      if (cookie !== token && !/^cookie-\d+$/.test(cookie))
        throw new AgentApiError(401, 'PORTAL_AUTH_REQUIRED', '請重新登入。');
      return 'owner:' + cookie;
    },
    async authenticate(cookie: string, signal: AbortSignal) {
      state.calls.push(['auth', cookie]);
      assert.ok(signal instanceof AbortSignal);
      if (state.authError) throw state.authError;
      return {
        user: { ...state.user, id: cookie === token ? state.user.id : cookie },
        requiresPasswordChange: state.passwordChange,
      };
    },
  };
  const database: any = {
    from(table: string) {
      state.calls.push(['table', table]);
      assert.equal(table, 'school_course_sessions');
      const chain: any = {
        select(columns: string) {
          state.calls.push(['select', columns]);
          assert.doesNotMatch(columns, /progress|photos|password|email/);
          return chain;
        },
        eq(column: string, value: string) {
          state.calls.push(['eq', column, value]);
          assert.equal(column, 'id');
          assert.equal(value, sessionId);
          return chain;
        },
        limit(n: number) {
          assert.equal(n, 2);
          return chain;
        },
        async abortSignal(signal: AbortSignal) {
          assert.ok(signal instanceof AbortSignal);
          return state.databaseError
            ? { error: { message: 'private database detail' } }
            : { data: state.lesson ? [{ ...state.lesson }] : [], error: null };
        },
      };
      return chain;
    },
  };
  const app = express();
  app.use(
    '/api/portal/v1',
    createPortalRouter({
      auth,
      accounts: {} as any,
      production: true,
      allowedOrigins: [origin, 'https://portal-icancode-preview.up.railway.app'],
      rateLimitConfig: { readPerMinute: 120, writePerMinute: 30, maxClients: 10000, trustRailwayEdge: false },
      coursePhotos: {
        database,
        imgBBKey: 'fixture-server-only-secret',
        imageFetcher: async (url, init) => {
          state.uploads++;
          assert.equal(url, 'https://api.imgbb.com/1/upload');
          return state.provider(url, init);
        },
        diagnostic: (event) => state.diagnostics.push(event),
        ...edits,
      },
    }),
  );
  return { app, state };
}
async function send(
  app: express.Express,
  options: {
    method?: string;
    url?: string;
    body?: Buffer;
    cookie?: string | null;
    origin?: string | null;
    headers?: [string, string][];
    omit?: string[];
    autoEnd?: boolean;
  } = {},
) {
  const chunks: Buffer[] = [];
  const socket = new Duplex({
    read() {},
    write(chunk, _encoding, callback) {
      chunks.push(Buffer.from(chunk));
      callback();
    },
  });
  Object.defineProperty(socket, 'remoteAddress', { value: '127.0.0.1' });
  const req = new IncomingMessage(socket as Socket);
  req.method = options.method ?? 'POST';
  req.url = options.url ?? path;
  req.httpVersionMajor = 1;
  req.httpVersionMinor = 0;
  const headers: [string, string][] = [
    ['Origin', options.origin ?? origin],
    ['Cookie', '__Host-icc_portal=' + (options.cookie ?? token)],
    ['Content-Type', 'image/png'],
    ['X-Confirm-ImgBB', 'public'],
    ['Idempotency-Key', requestKey],
    ...(options.body ? ([['Content-Length', String(options.body.length)]] as [string, string][]) : []),
  ];
  const remove = new Set([
    ...(options.omit ?? []),
    ...(options.origin === null ? ['origin'] : []),
    ...(options.cookie === null ? ['cookie'] : []),
  ]);
  const pairs = [...headers.filter(([key]) => !remove.has(key.toLowerCase())), ...(options.headers ?? [])];
  req.rawHeaders = pairs.flat();
  req.headers = {};
  for (const [key, value] of pairs)
    if (!Object.hasOwn(req.headers, key.toLowerCase())) req.headers[key.toLowerCase()] = value;
  const res = new ServerResponse(req);
  res.assignSocket(socket as Socket);
  const done = once(res, 'finish');
  try {
    (app as any).handle(req, res);
    if (options.autoEnd !== false) {
      if (options.body) req.push(options.body);
      req.complete = true;
      req.push(null);
    }
    await done;
    const text = Buffer.concat(chunks).toString().split('\r\n\r\n').slice(1).join('\r\n\r\n');
    return { status: res.statusCode, headers: res.getHeaders(), json: text ? JSON.parse(text) : null, text };
  } finally {
    socket.destroy();
  }
}
const errorIs = (reply: Awaited<ReturnType<typeof send>>, status: number, code: string) => {
  assert.equal(reply.status, status, reply.text);
  assert.equal(reply.json.error.code, code);
  assert.equal(typeof reply.json.error.message, 'string');
  assert.equal(typeof reply.json.requestId, 'string');
  assert.match(String(reply.headers['cache-control']), /no-store/);
};

test('Portal raw upload supports legacy IDs and all three formats with one fresh identity + lesson read, without saving progress', async () => {
  for (const format of ['png', 'jpeg', 'webp'] as const) {
    const f = fixture();
    const bytes = await image(format);
    f.state.provider = async (_url, init) => {
      assert.equal(init?.redirect, 'error');
      const form = init?.body as FormData;
      assert.equal(form.get('key'), 'fixture-server-only-secret');
      assert.ok(form.get('image') instanceof Blob);
      return provider();
    };
    const reply = await send(f.app, {
      body: bytes,
      omit: ['content-type'],
      headers: [['Content-Type', 'image/' + format]],
    });
    assert.equal(reply.status, 201, reply.text);
    assert.deepEqual(reply.json, {
      requestId: reply.json.requestId,
      uploaded: true,
      submitted: false,
      url: 'https://i.ibb.co/fixture/lesson.png',
      replayed: false,
    });
    assert.equal(f.state.uploads, 1);
    assert.equal(f.state.calls.filter((c) => c[0] === 'auth').length, 1);
    assert.equal(f.state.calls.filter((c) => c[0] === 'table').length, 1);
    assert.doesNotMatch(reply.text, /delete_url|server-only-secret/);
  }
});

test('signed cookie and trusted Origin required; no bearer or caller tutor override can grant access', async () => {
  const f = fixture();
  const bytes = await image();
  for (const [options, status, code] of [
    [{ cookie: null }, 401, 'PORTAL_LOGIN_REQUIRED'],
    [{ cookie: 'forged' }, 401, 'PORTAL_AUTH_REQUIRED'],
    [{ origin: null }, 403, 'PORTAL_ORIGIN_DENIED'],
    [{ origin: 'https://evil.test' }, 403, 'PORTAL_ORIGIN_DENIED'],
    [{ url: path + '?tutorId=another' }, 400, 'INVALID_UPLOAD_QUERY'],
    [{ method: 'GET' }, 405, 'METHOD_NOT_ALLOWED'],
  ] as const)
    errorIs(await send(f.app, { body: bytes, ...options }), status, code);
  assert.equal(f.state.uploads, 0);
  assert.equal(f.state.calls.filter((c) => c[0] === 'auth').length, 0);
});

test('fresh role and exact active assignments match Portal SQL including assistants and leave_requested', async () => {
  const bytes = await image();
  for (const role of ['admin', 'tutor', 'trainee', 'master']) {
    const f = fixture();
    f.state.user.role = role;
    if (role === 'master') f.state.lesson.main_tutor_id = 'other';
    assert.equal((await send(f.app, { body: bytes })).status, 201);
  }
  for (const lesson of [
    {
      main_tutor_id: 'other',
      assistant_tutor_id: 'tutor@example.test',
      assistant_tutor_status: 'leave_requested',
    },
    {
      main_tutor_id: 'other',
      assistant_tutors: JSON.stringify([{ tutor_id: 'tutor@example.test', status: 'assigned' }]),
    },
    { main_tutor_status: 'leave_requested' },
  ]) {
    const f = fixture();
    Object.assign(f.state.lesson, lesson);
    assert.equal((await send(f.app, { body: bytes })).status, 201);
  }
  for (const [role, patch] of [
    ['terminal', {}],
    ['resigned', {}],
    ['tutor', { main_tutor_id: 'Tutor@example.test' }],
    ['admin', { main_tutor_status: 'vacant' }],
    ['tutor', { main_tutor_id: 'other', assistant_tutor_id: 'tutor@example.test', assistant_tutors: 'malformed' }],
  ] as const) {
    const f = fixture();
    f.state.user.role = role;
    Object.assign(f.state.lesson, patch);
    errorIs(await send(f.app, { body: bytes }), 403, 'COURSE_PHOTO_FORBIDDEN');
    assert.equal(f.state.uploads, 0);
  }
  const f = fixture();
  f.state.passwordChange = true;
  errorIs(await send(f.app, { body: bytes }), 403, 'PASSWORD_CHANGE_REQUIRED');
  assert.equal(f.state.uploads, 0);
});

test('missing, malformed and failed lesson reads reject before provider without diagnostic leakage', async () => {
  const bytes = await image();
  for (const mode of ['missing', 'schema', 'database'] as const) {
    const f = fixture();
    if (mode === 'missing') f.state.lesson = null;
    if (mode === 'schema') delete f.state.lesson.assistant_tutors;
    if (mode === 'database') f.state.databaseError = true;
    const reply = await send(f.app, { body: bytes });
    assert.equal(reply.status, mode === 'missing' ? 404 : 503);
    assert.equal(f.state.uploads, 0);
    assert.doesNotMatch(reply.text, /private database detail/);
  }
});

test('consent, duplicate headers, exact MIME, compression and declared/streamed 5 MiB bounds fail before provider', async () => {
  const bytes = await image();
  for (const options of [
    { omit: ['x-confirm-imgbb'] },
    { omit: ['x-confirm-imgbb'], headers: [['X-Confirm-ImgBB', 'private']] },
    { headers: [['Idempotency-Key', requestKey]] },
    { headers: [['Cookie', '__Host-icc_portal=other']] },
    { omit: ['idempotency-key'], headers: [['Idempotency-Key', 'short']] },
    { headers: [['Content-Encoding', 'gzip']] },
    { omit: ['content-type'], headers: [['Content-Type', 'image/png; charset=utf-8']] },
    { omit: ['content-length'], headers: [['Content-Length', String(imageLimit + 1)]] },
  ] as any[]) {
    const f = fixture();
    assert.ok((await send(f.app, { body: bytes, ...options })).status >= 400);
    assert.equal(f.state.uploads, 0);
  }
  const f = fixture();
  errorIs(
    await send(f.app, { body: Buffer.alloc(imageLimit + 1), omit: ['content-length'] }),
    413,
    'IMAGE_TOO_LARGE',
  );
  assert.equal(f.state.uploads, 0);
  const invalid = fixture();
  errorIs(await send(invalid.app, { body: Buffer.from('not a valid png image') }), 422, 'INVALID_IMAGE');
  assert.equal(invalid.state.uploads, 0);
});

test('same-image replay rechecks live rights and changed image/key intent conflicts without another upload', async () => {
  const f = fixture(),
    bytes = await image();
  assert.equal((await send(f.app, { body: bytes })).status, 201);
  const replay = await send(f.app, { body: bytes });
  assert.equal(replay.status, 200);
  assert.equal(replay.json.replayed, true);
  assert.equal(f.state.uploads, 1);
  f.state.lesson.main_tutor_id = 'other';
  errorIs(await send(f.app, { body: bytes }), 403, 'COURSE_PHOTO_FORBIDDEN');
  assert.equal(f.state.uploads, 1);
  f.state.lesson.main_tutor_id = f.state.user.id;
  const altered = Buffer.from(bytes);
  altered[altered.length - 1] ^= 1;
  errorIs(await send(f.app, { body: altered }), 409, 'UPLOAD_CONFLICT');
  assert.equal(f.state.uploads, 1);
});

test('provider rejection logs only status/request ID and unknown outcome is not blindly uploaded again', async () => {
  const f = fixture(),
    bytes = await image();
  f.state.provider = async () => new Response('private-key-provider-body', { status: 429 });
  for (let attempt = 0; attempt < 2; attempt++) {
    const reply = await send(f.app, { body: bytes });
    errorIs(reply, 502, 'UPLOAD_UNCONFIRMED');
    assert.doesNotMatch(reply.text, /private-key|provider-body|fixture-server/);
  }
  assert.equal(f.state.uploads, 1);
  assert.equal(f.state.diagnostics.length, 1);
  assert.deepEqual(Object.keys(f.state.diagnostics[0]).sort(), ['event', 'providerStatus', 'requestId']);
  assert.equal(f.state.diagnostics[0].providerStatus, 429);
});

test('body deadline performs no database/provider work and provider deadline aborts once without retry', async () => {
  const f = fixture({ readTimeoutMs: 10 });
  errorIs(await send(f.app, { autoEnd: false }), 408, 'IMAGE_READ_TIMEOUT');
  assert.equal(f.state.uploads, 0);
  assert.equal(f.state.calls.filter((c) => c[0] === 'auth').length, 0);
  const slow = fixture({ timeoutMs: 500 });
  let signal: AbortSignal | null = null;
  slow.state.provider = async (_url, init) => {
    signal = init?.signal as AbortSignal;
    return new Promise<Response>((_resolve, reject) =>
      signal!.addEventListener('abort', () => reject(Error('private transport detail')), { once: true }),
    );
  };
  const bytes = await image();
  errorIs(await send(slow.app, { body: bytes }), 504, 'UPLOAD_UNCONFIRMED');
  assert.equal(slow.state.uploads, 1);
  assert.equal(signal?.aborted, true);
  errorIs(await send(slow.app, { body: bytes }), 502, 'UPLOAD_UNCONFIRMED');
  assert.equal(slow.state.uploads, 1);
});

test('six global and two per signed owner are bounded, with released capacity after a response', async () => {
  const f = fixture();
  f.state.user.role = 'master';
  const bytes = await image();
  const releases: (() => void)[] = [];
  // Wait for actual provider calls, independent of native image decoder scheduling.
  const started = Array.from({ length: 7 }, () => {
    let notify!: () => void;
    const ready = new Promise<void>((resolve) => { notify = resolve; });
    return { ready, notify };
  });
  f.state.provider = async () => new Promise<Response>((resolve) => {
    releases.push(() => resolve(provider()));
    started[releases.length - 1].notify();
  });
  const begin = (i: number) =>
    send(f.app, {
      body: bytes,
      cookie: 'cookie-' + Math.floor(i / 2),
      omit: ['idempotency-key'],
      headers: [['Idempotency-Key', 'fixture-photo-key-' + i.toString().padStart(4, '0')]],
    });
  const pending = [begin(0), begin(1)];
  await started[1].ready;
  assert.equal(releases.length, 2);
  errorIs(await send(f.app, { body: bytes, cookie: 'cookie-0' }), 429, 'UPLOAD_BUSY');
  pending.push(...[2, 3, 4, 5].map(begin));
  await started[5].ready;
  assert.equal(releases.length, 6);
  const busy = await send(f.app, { body: bytes, cookie: 'cookie-3' });
  errorIs(busy, 429, 'UPLOAD_BUSY');
  assert.equal(busy.headers['retry-after'], '10');
  releases[0]();
  await Promise.race(pending);
  const ownerBusy = await send(f.app, { body: bytes, cookie: 'cookie-1' });
  errorIs(ownerBusy, 429, 'UPLOAD_BUSY');
  const next = send(f.app, { body: bytes, cookie: 'cookie-3' });
  await started[6].ready;
  assert.equal(releases.length, 7);
  releases.slice(1).forEach((release) => release());
  const results = await Promise.all([...pending, next]);
  assert.ok(results.every((reply) => reply.status === 201));
  assert.equal(f.state.uploads, 7);
});
