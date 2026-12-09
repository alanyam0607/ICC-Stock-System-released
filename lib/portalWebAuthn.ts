import { randomBytes, randomUUID } from 'node:crypto';
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
  type AuthenticationResponseJSON,
  type AuthenticatorTransport,
  type RegistrationResponseJSON,
} from '@simplewebauthn/server';
import { AgentApiError, type AgentDatabase } from './agentTypes';
import type { PortalAuthentication, createPortalAuth } from './portalAuth';
import { parseDeviceLabel, type createPortalSessionStore, type IssuedPortalSession } from './portalSessions';

const PASSKEY_TABLE = 'portal_passkeys';
const CHALLENGE_TABLE = 'portal_webauthn_challenges';
const PASSKEY_ID_RE = /^pk_[A-Za-z0-9_-]{22}$/;
const MAX_PASSKEYS_PER_USER_RP = 10;
const CHALLENGE_TTL_MS = 5 * 60_000;
const RP_NAME = 'ICanCode Portal';

export interface PublicPortalPasskey {
  publicId: string;
  label: string;
  rpId: string;
  deviceType: 'singleDevice' | 'multiDevice';
  backedUp: boolean;
  createdAt: string;
  lastUsedAt: string | null;
}

const fail = (status: number, code: string, message: string): never => {
  throw new AgentApiError(status, code, message);
};
const unavailable = (): never => fail(503, 'PASSKEY_UNAVAILABLE', 'Passkey 驗證服務暫時無法使用，請稍後再試。');
const unauthorized = (message = 'Passkey 驗證未通過，請重試或使用密碼登入。'): never =>
  fail(401, 'PASSKEY_AUTH_FAILED', message);

export function encodeBytea(bytes: Uint8Array): string {
  return `\\x${Buffer.from(bytes).toString('hex')}`;
}

export function decodeBytea(value: unknown): Uint8Array {
  if (value instanceof Uint8Array) return value;
  if (Buffer.isBuffer(value)) return new Uint8Array(value);
  if (typeof value === 'string') {
    if (value.startsWith('\\x') || value.startsWith('\\X')) {
      return new Uint8Array(Buffer.from(value.slice(2), 'hex'));
    }
    return new Uint8Array(Buffer.from(value, 'base64'));
  }
  return unavailable();
}

export function resolveWebAuthnContext(originHeader: string | undefined, allowedOrigins: Set<string>): { origin: string; rpId: string } {
  if (!originHeader || !allowedOrigins.has(originHeader)) {
    fail(403, 'PORTAL_ORIGIN_DENIED', '請從受信任的 Portal 網址使用 Passkey。');
  }
  let parsed: URL;
  try {
    parsed = new URL(originHeader);
  } catch {
    fail(403, 'PORTAL_ORIGIN_DENIED', '無效的來源網址。');
  }
  return { origin: parsed.origin, rpId: parsed.hostname };
}

function sanitizeLabel(raw: unknown, fallbackUa?: string | null): string {
  if (typeof raw === 'string') {
    const cleaned = raw.replace(/[\u0000-\u001f\u007f]/g, ' ').trim();
    if (cleaned.length >= 1 && cleaned.length <= 60) return cleaned;
    if (cleaned.length > 60) return cleaned.slice(0, 60);
  }
  return parseDeviceLabel(fallbackUa).slice(0, 60);
}

function extractChallengeFromResponse(response: { response?: { clientDataJSON?: unknown } }): string | null {
  const b64 = response?.response?.clientDataJSON;
  if (typeof b64 !== 'string' || b64.length > 8192) return null;
  try {
    const parsed = JSON.parse(Buffer.from(b64, 'base64url').toString('utf8'));
    return typeof parsed?.challenge === 'string' && /^[A-Za-z0-9_-]{32,128}$/.test(parsed.challenge)
      ? parsed.challenge
      : null;
  } catch {
    return null;
  }
}

export function createPortalWebAuthn(options: {
  database: AgentDatabase;
  auth: ReturnType<typeof createPortalAuth>;
  sessions: ReturnType<typeof createPortalSessionStore>;
  allowedOrigins: Set<string>;
  clock?: () => number;
}) {
  const db = options.database;
  const auth = options.auth;
  const sessions = options.sessions;
  const clock = options.clock ?? Date.now;

  async function saveChallenge(entry: {
    challenge: string;
    purpose: 'register' | 'login' | 'stepup';
    rpId: string;
    userId: string | null;
    rememberMe: boolean;
    signal: AbortSignal;
  }): Promise<string> {
    const challenge = entry.challenge;
    if (!/^[A-Za-z0-9_-]{32,128}$/.test(challenge)) return unavailable();
    const nowMs = clock();
    const expiresIso = new Date(nowMs + CHALLENGE_TTL_MS).toISOString();
    const createdIso = new Date(nowMs).toISOString();
    try {
      await db.from(CHALLENGE_TABLE).delete().lt('expires_at', createdIso).abortSignal(entry.signal);
    } catch {
      // Best-effort sweep
    }
    let res: any;
    try {
      res = await db
        .from(CHALLENGE_TABLE)
        .insert([
          {
            id: randomUUID(),
            challenge,
            purpose: entry.purpose,
            rp_id: entry.rpId,
            user_id: entry.userId,
            remember_me: entry.rememberMe,
            expires_at: expiresIso,
            created_at: createdIso,
          },
        ])
        .select('challenge')
        .abortSignal(entry.signal);
    } catch {
      return unavailable();
    }
    if (!res || res.error || !Array.isArray(res.data) || res.data.length !== 1) return unavailable();
    return challenge;
  }

  async function consumeChallenge(
    challenge: string,
    purpose: 'register' | 'login' | 'stepup',
    rpId: string,
    signal: AbortSignal,
  ): Promise<{ id: string; userId: string | null; rememberMe: boolean }> {
    let res: any;
    try {
      res = await db
        .rpc?.('portal_consume_webauthn_challenge', {
          p_challenge: challenge,
          p_purpose: purpose,
          p_rp_id: rpId,
        })
        .abortSignal(signal);
    } catch {
      return unavailable();
    }
    if (!res || res.error || !Array.isArray(res.data)) return unavailable();
    if (res.data.length !== 1) return unauthorized('驗證挑戰已過期或已使用，請重試。');
    const row = res.data[0];
    return { id: row.id, userId: row.user_id ?? null, rememberMe: Boolean(row.remember_me) };
  }

  async function listPasskeys(
    userId: string,
    originHeader: string | undefined,
    signal = AbortSignal.timeout(10_000),
  ): Promise<PublicPortalPasskey[]> {
    const { rpId } = resolveWebAuthnContext(originHeader, options.allowedOrigins);
    let res: any;
    try {
      res = await db
        .from(PASSKEY_TABLE)
        .select('public_id,label,rp_id,device_type,backed_up,created_at,last_used_at')
        .eq('user_id', userId)
        .eq('rp_id', rpId)
        .order('created_at', { ascending: false })
        .limit(MAX_PASSKEYS_PER_USER_RP + 5)
        .abortSignal(signal);
    } catch {
      return unavailable();
    }
    if (!res || res.error || !Array.isArray(res.data)) return unavailable();
    return res.data.map((row: any) => ({
      publicId: row.public_id,
      label: row.label,
      rpId: row.rp_id,
      deviceType: row.device_type === 'multiDevice' ? 'multiDevice' : 'singleDevice',
      backedUp: Boolean(row.backed_up),
      createdAt: row.created_at,
      lastUsedAt: row.last_used_at ?? null,
    }));
  }

  async function beginRegistration(
    authenticated: PortalAuthentication,
    originHeader: string | undefined,
    signal = AbortSignal.timeout(10_000),
  ) {
    if (authenticated.requiresPasswordChange) {
      fail(403, 'PASSWORD_CHANGE_REQUIRED', '請先更改預設密碼，才可綁定 Face ID / Passkey。');
    }
    const { rpId } = resolveWebAuthnContext(originHeader, options.allowedOrigins);
    let existingRes: any;
    try {
      existingRes = await db
        .from(PASSKEY_TABLE)
        .select('credential_id,transports')
        .eq('user_id', authenticated.user.id)
        .eq('rp_id', rpId)
        .limit(MAX_PASSKEYS_PER_USER_RP + 1)
        .abortSignal(signal);
    } catch {
      return unavailable();
    }
    if (!existingRes || existingRes.error || !Array.isArray(existingRes.data)) return unavailable();
    if (existingRes.data.length >= MAX_PASSKEYS_PER_USER_RP) {
      fail(400, 'PASSKEY_LIMIT_REACHED', `每個帳戶最多只可綁定 ${MAX_PASSKEYS_PER_USER_RP} 組 Passkey，請先移除舊裝置。`);
    }

    const opts = await generateRegistrationOptions({
      rpName: RP_NAME,
      rpID: rpId,
      userName: authenticated.user.username,
      userID: new TextEncoder().encode(authenticated.user.id),
      userDisplayName: authenticated.user.full_name || authenticated.user.username,
      timeout: 60_000,
      attestationType: 'none',
      excludeCredentials: existingRes.data.map((row: any) => ({
        id: row.credential_id,
        transports: Array.isArray(row.transports) ? row.transports : undefined,
      })),
      authenticatorSelection: {
        residentKey: 'required',
        userVerification: 'required',
      },
    });
    await saveChallenge({
      challenge: opts.challenge,
      purpose: 'register',
      rpId,
      userId: authenticated.user.id,
      rememberMe: true,
      signal,
    });
    return { options: opts };
  }

  async function finishRegistration(
    authenticated: PortalAuthentication,
    originHeader: string | undefined,
    body: unknown,
    meta: { userAgent?: string | null; signal?: AbortSignal } = {},
  ): Promise<PublicPortalPasskey> {
    if (authenticated.requiresPasswordChange) {
      fail(403, 'PASSWORD_CHANGE_REQUIRED', '請先更改預設密碼，才可綁定 Face ID / Passkey。');
    }
    const signal = meta.signal ?? AbortSignal.timeout(10_000);
    const { origin, rpId } = resolveWebAuthnContext(originHeader, options.allowedOrigins);
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      fail(400, 'INVALID_PASSKEY_REQUEST', 'Passkey 註冊資料格式錯誤。');
    }
    const { response, label } = body as { response?: RegistrationResponseJSON; label?: string };
    if (!response || typeof response !== 'object') {
      fail(400, 'INVALID_PASSKEY_REQUEST', '缺少 Passkey 註冊回應。');
    }
    const presentedChallenge = extractChallengeFromResponse(response);
    if (!presentedChallenge) fail(400, 'INVALID_PASSKEY_REQUEST', '無法讀取驗證挑戰，請重試。');

    const consumed = await consumeChallenge(presentedChallenge, 'register', rpId, signal);
    if (consumed.userId !== authenticated.user.id) {
      return unauthorized('驗證挑戰與目前帳戶不符，請重試。');
    }

    let verified;
    try {
      verified = await verifyRegistrationResponse({
        response,
        expectedChallenge: presentedChallenge,
        expectedOrigin: origin,
        expectedRPID: rpId,
        requireUserVerification: true,
      });
    } catch (err) {
      console.warn('[portal-passkey-register-verify]', { rpId, reason: err instanceof Error ? err.message.slice(0, 140) : 'unknown' });
      return unauthorized('無法驗證裝置 Passkey，請確認已通過 Face ID / Touch ID 驗證。');
    }
    if (!verified.verified || !verified.registrationInfo) {
      return unauthorized('裝置 Passkey 驗證失敗。');
    }

    const { credential, credentialDeviceType, credentialBackedUp } = verified.registrationInfo;
    const publicId = `pk_${randomBytes(16).toString('base64url')}`;
    const cleanLabel = sanitizeLabel(label, meta.userAgent);
    const transports = Array.isArray(credential.transports)
      ? credential.transports.filter((t): t is AuthenticatorTransport => typeof t === 'string').slice(0, 8)
      : [];
    const createdIso = new Date(clock()).toISOString();

    let insertRes: any;
    try {
      insertRes = await db
        .from(PASSKEY_TABLE)
        .insert([
          {
            public_id: publicId,
            user_id: authenticated.user.id,
            rp_id: rpId,
            credential_id: credential.id,
            public_key: encodeBytea(credential.publicKey),
            counter: credential.counter,
            device_type: credentialDeviceType === 'multiDevice' ? 'multiDevice' : 'singleDevice',
            backed_up: Boolean(credentialBackedUp),
            transports,
            label: cleanLabel,
            created_at: createdIso,
          },
        ])
        .select('public_id,label,rp_id,device_type,backed_up,created_at,last_used_at')
        .abortSignal(signal);
    } catch {
      return unavailable();
    }
    if (!insertRes || insertRes.error || !Array.isArray(insertRes.data) || insertRes.data.length !== 1) {
      if (insertRes?.error?.code === '23505') {
        fail(409, 'PASSKEY_ALREADY_REGISTERED', '此裝置 Passkey 已經綁定，無須重複登記。');
      }
      return unavailable();
    }
    const row = insertRes.data[0];
    return {
      publicId: row.public_id,
      label: row.label,
      rpId: row.rp_id,
      deviceType: row.device_type === 'multiDevice' ? 'multiDevice' : 'singleDevice',
      backedUp: Boolean(row.backed_up),
      createdAt: row.created_at,
      lastUsedAt: row.last_used_at ?? null,
    };
  }

  async function renamePasskey(
    userId: string,
    publicId: string,
    label: unknown,
    signal = AbortSignal.timeout(10_000),
  ): Promise<{ publicId: string; label: string }> {
    if (!PASSKEY_ID_RE.test(publicId)) fail(400, 'INVALID_PASSKEY_ID', '無效的 Passkey 識別碼。');
    if (typeof label !== 'string' || !label.trim() || label.trim().length > 60) {
      throw new AgentApiError(400, 'INVALID_PASSKEY_LABEL', '裝置名稱須為 1 至 60 個字元。');
    }
    const cleanLabel = label.replace(/[\u0000-\u001f\u007f]/g, ' ').trim();
    let res: any;
    try {
      res = await db
        .from(PASSKEY_TABLE)
        .update({ label: cleanLabel })
        .eq('public_id', publicId)
        .eq('user_id', userId)
        .select('public_id,label')
        .abortSignal(signal);
    } catch {
      return unavailable();
    }
    if (!res || res.error || !Array.isArray(res.data)) return unavailable();
    if (res.data.length !== 1) fail(404, 'PASSKEY_NOT_FOUND', '找不到此 Passkey。');
    return { publicId: res.data[0].public_id, label: res.data[0].label };
  }

  async function deletePasskey(
    userId: string,
    publicId: string,
    signal = AbortSignal.timeout(10_000),
  ): Promise<{ deleted: boolean }> {
    if (!PASSKEY_ID_RE.test(publicId)) fail(400, 'INVALID_PASSKEY_ID', '無效的 Passkey 識別碼。');
    let res: any;
    try {
      res = await db
        .from(PASSKEY_TABLE)
        .delete()
        .eq('public_id', publicId)
        .eq('user_id', userId)
        .select('public_id')
        .abortSignal(signal);
    } catch {
      return unavailable();
    }
    if (!res || res.error || !Array.isArray(res.data)) return unavailable();
    return { deleted: res.data.length === 1 };
  }

  async function beginLogin(
    originHeader: string | undefined,
    body: unknown,
    signal = AbortSignal.timeout(10_000),
  ) {
    const { rpId } = resolveWebAuthnContext(originHeader, options.allowedOrigins);
    const rememberMe =
      body && typeof body === 'object' && !Array.isArray(body) && typeof (body as any).rememberMe === 'boolean'
        ? (body as any).rememberMe
        : true;
    const opts = await generateAuthenticationOptions({
      rpID: rpId,
      timeout: 60_000,
      userVerification: 'required',
    });
    await saveChallenge({
      challenge: opts.challenge,
      purpose: 'login',
      rpId,
      userId: null,
      rememberMe,
      signal,
    });
    return { options: opts };
  }

  async function finishLogin(
    originHeader: string | undefined,
    body: unknown,
    meta: { userAgent?: string | null; clientIp?: string | null; signal?: AbortSignal } = {},
  ): Promise<IssuedPortalSession> {
    const signal = meta.signal ?? AbortSignal.timeout(10_000);
    const { origin, rpId } = resolveWebAuthnContext(originHeader, options.allowedOrigins);
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      fail(400, 'INVALID_PASSKEY_REQUEST', 'Passkey 登入資料格式錯誤。');
    }
    const { response, rememberMe: requestedRemember } = body as { response?: AuthenticationResponseJSON; rememberMe?: boolean };
    if (!response || typeof response !== 'object' || typeof response.id !== 'string' || !response.id) {
      fail(400, 'INVALID_PASSKEY_REQUEST', '缺少 Passkey 登入憑證。');
    }
    const presentedChallenge = extractChallengeFromResponse(response);
    if (!presentedChallenge) return unauthorized('無法讀取登入挑戰，請重試。');

    const consumed = await consumeChallenge(presentedChallenge, 'login', rpId, signal);

    let keyRes: any;
    try {
      keyRes = await db
        .from(PASSKEY_TABLE)
        .select('id,public_id,user_id,rp_id,credential_id,public_key,counter,transports')
        .eq('credential_id', response.id)
        .eq('rp_id', rpId)
        .limit(2)
        .abortSignal(signal);
    } catch {
      return unavailable();
    }
    if (!keyRes || keyRes.error || !Array.isArray(keyRes.data)) return unavailable();
    if (keyRes.data.length !== 1) return unauthorized('此裝置尚未於本網站綁定 Passkey，請先用密碼登入並綁定。');
    const stored = keyRes.data[0];

    let verified;
    try {
      verified = await verifyAuthenticationResponse({
        response,
        expectedChallenge: presentedChallenge,
        expectedOrigin: origin,
        expectedRPID: rpId,
        credential: {
          id: stored.credential_id,
          publicKey: decodeBytea(stored.public_key),
          counter: Number(stored.counter) || 0,
          transports: Array.isArray(stored.transports) ? stored.transports : undefined,
        },
        requireUserVerification: true,
      });
    } catch (err) {
      console.warn('[portal-passkey-login-verify]', { rpId, reason: err instanceof Error ? err.message.slice(0, 140) : 'unknown' });
      return unauthorized();
    }
    if (!verified.verified) return unauthorized();

    const storedCounter = Number(stored.counter) || 0;
    const newCounter = Number(verified.authenticationInfo.newCounter) || 0;
    if (storedCounter > 0 && newCounter > 0 && newCounter <= storedCounter) {
      return unauthorized('偵測到異常的憑證計數器，已拒絕登入。');
    }

    // Freshly verify live account role, branch, and non-resigned status before creating a session
    const validated = await auth.validateUserById(stored.user_id, signal);
    const nowIso = new Date(clock()).toISOString();
    try {
      await db
        .from(PASSKEY_TABLE)
        .update({ counter: Math.max(storedCounter, newCounter), last_used_at: nowIso })
        .eq('id', stored.id)
        .abortSignal(signal);
    } catch {
      // Non-blocking audit update
    }

    const rememberMe = typeof requestedRemember === 'boolean' ? requestedRemember : consumed.rememberMe;
    return sessions.createSession(validated, {
      rememberMe,
      authMethod: 'passkey',
      userAgent: meta.userAgent,
      clientIp: meta.clientIp,
      signal,
    });
  }

  async function beginStepUp(
    authenticated: PortalAuthentication,
    originHeader: string | undefined,
    signal = AbortSignal.timeout(10_000),
  ) {
    const { rpId } = resolveWebAuthnContext(originHeader, options.allowedOrigins);
    let keysRes: any;
    try {
      keysRes = await db
        .from(PASSKEY_TABLE)
        .select('credential_id,transports')
        .eq('user_id', authenticated.user.id)
        .eq('rp_id', rpId)
        .limit(MAX_PASSKEYS_PER_USER_RP)
        .abortSignal(signal);
    } catch {
      return unavailable();
    }
    if (!keysRes || keysRes.error || !Array.isArray(keysRes.data)) return unavailable();
    if (!keysRes.data.length) {
      fail(404, 'NO_PASSKEY_REGISTERED', '目前帳戶尚未於本網站綁定 Passkey。');
    }
    const opts = await generateAuthenticationOptions({
      rpID: rpId,
      timeout: 60_000,
      userVerification: 'required',
      allowCredentials: keysRes.data.map((row: any) => ({
        id: row.credential_id,
        transports: Array.isArray(row.transports) ? row.transports : undefined,
      })),
    });
    await saveChallenge({
      challenge: opts.challenge,
      purpose: 'stepup',
      rpId,
      userId: authenticated.user.id,
      rememberMe: false,
      signal,
    });
    return { options: opts };
  }

  async function finishStepUp(
    authenticated: PortalAuthentication,
    originHeader: string | undefined,
    body: unknown,
    signal = AbortSignal.timeout(10_000),
  ): Promise<{ verified: true }> {
    const { origin, rpId } = resolveWebAuthnContext(originHeader, options.allowedOrigins);
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      fail(400, 'INVALID_PASSKEY_REQUEST', 'Passkey 二次驗證資料格式錯誤。');
    }
    const { response } = body as { response?: AuthenticationResponseJSON };
    if (!response || typeof response !== 'object' || typeof response.id !== 'string') {
      fail(400, 'INVALID_PASSKEY_REQUEST', '缺少 Passkey 驗證憑證。');
    }
    const presentedChallenge = extractChallengeFromResponse(response);
    if (!presentedChallenge) return unauthorized('無法讀取二次驗證挑戰，請重試。');

    const consumed = await consumeChallenge(presentedChallenge, 'stepup', rpId, signal);
    if (consumed.userId !== authenticated.user.id) return unauthorized();

    let keyRes: any;
    try {
      keyRes = await db
        .from(PASSKEY_TABLE)
        .select('id,credential_id,public_key,counter,transports')
        .eq('credential_id', response.id)
        .eq('user_id', authenticated.user.id)
        .eq('rp_id', rpId)
        .limit(2)
        .abortSignal(signal);
    } catch {
      return unavailable();
    }
    if (!keyRes || keyRes.error || !Array.isArray(keyRes.data) || keyRes.data.length !== 1) return unauthorized();
    const stored = keyRes.data[0];

    let verified;
    try {
      verified = await verifyAuthenticationResponse({
        response,
        expectedChallenge: presentedChallenge,
        expectedOrigin: origin,
        expectedRPID: rpId,
        credential: {
          id: stored.credential_id,
          publicKey: decodeBytea(stored.public_key),
          counter: Number(stored.counter) || 0,
          transports: Array.isArray(stored.transports) ? stored.transports : undefined,
        },
        requireUserVerification: true,
      });
    } catch (err) {
      console.warn('[portal-passkey-stepup-verify]', { rpId, reason: err instanceof Error ? err.message.slice(0, 140) : 'unknown' });
      return unauthorized();
    }
    if (!verified.verified) return unauthorized();

    const storedCounter = Number(stored.counter) || 0;
    const newCounter = Number(verified.authenticationInfo.newCounter) || 0;
    if (storedCounter > 0 && newCounter > 0 && newCounter <= storedCounter) {
      return unauthorized('偵測到異常的憑證計數器，已拒絕驗證。');
    }
    try {
      await db
        .from(PASSKEY_TABLE)
        .update({ counter: Math.max(storedCounter, newCounter), last_used_at: new Date(clock()).toISOString() })
        .eq('id', stored.id)
        .abortSignal(signal);
    } catch {
      // Non-blocking audit update
    }
    return { verified: true };
  }

  return Object.freeze({
    listPasskeys,
    beginRegistration,
    finishRegistration,
    renamePasskey,
    deletePasskey,
    beginLogin,
    finishLogin,
    beginStepUp,
    finishStepUp,
  });
}
