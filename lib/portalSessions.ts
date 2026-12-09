import { createHash, randomBytes } from 'node:crypto';
import { AgentApiError, type AgentDatabase } from './agentTypes';
import type { PortalAuthentication, createPortalAuth } from './portalAuth';

const TABLE = 'portal_sessions';
const REFRESH_PREFIX = 'icc_rt_';
const SESSION_KEY_RE = /^ses_[A-Za-z0-9_-]{22}$/;
const REFRESH_SECRET_RE = /^[A-Za-z0-9_-]{43}$/;
const ACCESS_TTL_SECONDS = 15 * 60;
const GRACE_SECONDS = 15;
const POSITIVE_CACHE_TTL_MS = 20_000;
const POSITIVE_CACHE_MAX = 4000;
const MAX_ACTIVE_SESSIONS_PER_USER = 20;

export interface SessionLifetimePolicy {
  isPersistent: boolean;
  idleSeconds: number;
  absoluteSeconds: number;
}

export interface IssuedPortalSession {
  accessToken: string;
  accessMaxAgeMs: number | null;
  refreshToken: string | null;
  refreshMaxAgeMs: number | null;
  isPersistent: boolean;
  sessionKey: string;
  authMethod: 'password' | 'passkey';
  expiresAt: string;
  idleExpiresAt: string;
  absoluteExpiresAt: string;
  user: PortalAuthentication['user'];
  requiresPasswordChange: boolean;
}

export interface PortalSessionSummary {
  sessionKey: string;
  deviceLabel: string;
  ipPrefix: string | null;
  authMethod: 'password' | 'passkey';
  isPersistent: boolean;
  createdAt: string;
  lastSeenAt: string;
  idleExpiresAt: string;
  absoluteExpiresAt: string;
  isCurrent: boolean;
}

const sha256Hex = (value: string) => createHash('sha256').update(value, 'utf8').digest('hex');
const fail = (status: number, code: string, message: string): never => {
  throw new AgentApiError(status, code, message);
};
const unauthorized = (): never => fail(401, 'PORTAL_AUTH_REQUIRED', '登入狀態已失效，請重新登入。');
const unavailable = (): never => fail(503, 'PORTAL_SESSION_UNAVAILABLE', '登入裝置服務暫時無法使用，請稍後再試。');

/**
 * Tiered role-based session lifetime policy:
 * - Unchecked ("shared device"): 8h session cookie (clears when browser closes)
 * - Master: 14-day sliding idle, 30-day hard max
 * - Terminal: 90-day sliding idle, 180-day hard max
 * - Admin / Tutor / Trainee: 30-day sliding idle, 90-day hard max
 */
export function sessionPolicyForRole(role: string, rememberMe: boolean): SessionLifetimePolicy {
  if (!rememberMe) {
    return { isPersistent: false, idleSeconds: 8 * 3600, absoluteSeconds: 8 * 3600 };
  }
  const normalized = String(role || '').trim().toLowerCase();
  if (normalized === 'master') {
    return { isPersistent: true, idleSeconds: 14 * 86400, absoluteSeconds: 30 * 86400 };
  }
  if (normalized === 'terminal') {
    return { isPersistent: true, idleSeconds: 90 * 86400, absoluteSeconds: 180 * 86400 };
  }
  return { isPersistent: true, idleSeconds: 30 * 86400, absoluteSeconds: 90 * 86400 };
}

/** Parses a User-Agent header into a concise, privacy-safe human-readable device label. */
export function parseDeviceLabel(userAgent?: string | null): string {
  const ua = String(userAgent || '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 512);
  if (!ua) return '網頁瀏覽器';
  let os = '電腦裝置';
  if (/iPhone/i.test(ua)) os = 'iPhone';
  else if (/iPad/i.test(ua)) os = 'iPad';
  else if (/Android/i.test(ua)) os = /Mobile/i.test(ua) ? 'Android 手機' : 'Android 平板';
  else if (/Macintosh|Mac OS X/i.test(ua)) os = 'Mac';
  else if (/Windows/i.test(ua)) os = 'Windows';
  else if (/CrOS/i.test(ua)) os = 'Chromebook';
  else if (/Linux/i.test(ua)) os = 'Linux';

  let browser = '瀏覽器';
  if (/EdgA?|Edge\//i.test(ua)) browser = 'Edge';
  else if (/CriOS|Chrome\//i.test(ua)) browser = 'Chrome';
  else if (/FxiOS|Firefox\//i.test(ua)) browser = 'Firefox';
  else if (/Safari\//i.test(ua) && !/Chrome|Chromium/i.test(ua)) browser = 'Safari';
  else if (/AppleWebKit/i.test(ua) && (os === 'iPhone' || os === 'iPad')) browser = 'PWA App';

  return `${os} · ${browser}`.slice(0, 120);
}

/** Anonymizes a client IP into a /24 (IPv4) or /64 (IPv6) prefix for safe session display. */
export function anonymizeIpPrefix(rawIp?: string | null): string | null {
  if (!rawIp) return null;
  let ip = String(rawIp).trim().replace(/^::ffff:/i, '');
  if (!ip || ip.length > 64 || /[\u0000-\u001f\u007f]/.test(ip)) return null;
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(ip);
  if (v4) {
    if (v4.slice(1).some((part) => Number(part) > 255)) return null;
    return `${v4[1]}.${v4[2]}.${v4[3]}.0/24`;
  }
  if (ip.includes(':')) {
    const groups = ip.split(':').filter((part) => part.length > 0).slice(0, 4);
    if (!groups.length) return null;
    return `${groups.join(':')}::/64`;
  }
  return null;
}

export function parseRefreshToken(token: string): { sessionKey: string; secret: string; hash: string } | null {
  if (typeof token !== 'string' || token.length > 256 || !token.startsWith(REFRESH_PREFIX)) return null;
  const rest = token.slice(REFRESH_PREFIX.length);
  const dot = rest.indexOf('.');
  if (dot <= 0) return null;
  const sessionKey = rest.slice(0, dot);
  const secret = rest.slice(dot + 1);
  if (!SESSION_KEY_RE.test(sessionKey) || !REFRESH_SECRET_RE.test(secret)) return null;
  return { sessionKey, secret, hash: sha256Hex(token) };
}

export function createPortalSessionStore(options: {
  database: AgentDatabase;
  auth: ReturnType<typeof createPortalAuth>;
  onUserRevoked?: (userId: string) => void;
  clock?: () => number;
}) {
  const db = options.database;
  const auth = options.auth;
  const clock = options.clock ?? Date.now;
  // Short-lived positive session check cache (evicted immediately on local revoke)
  const activeCache = new Map<string, { userId: string; untilMs: number }>();

  function cacheActive(sessionKey: string, userId: string) {
    if (activeCache.size >= POSITIVE_CACHE_MAX) activeCache.clear();
    activeCache.set(sessionKey, { userId, untilMs: clock() + POSITIVE_CACHE_TTL_MS });
  }

  function evictSession(sessionKey: string) {
    activeCache.delete(sessionKey);
  }

  function evictUser(userId: string) {
    for (const [key, entry] of activeCache) {
      if (entry.userId === userId) activeCache.delete(key);
    }
    options.onUserRevoked?.(userId);
  }

  async function revokeDbTickets(userId: string, signal: AbortSignal) {
    try {
      await db.rpc?.('portal_revoke_user_tickets', { p_user_id: userId }).abortSignal(signal);
    } catch {
      // Best-effort ticket purge; DB session revocation is already authoritative.
    }
  }

  async function pruneExcessSessions(userId: string, signal: AbortSignal) {
    try {
      const res = await db
        .from(TABLE)
        .select('id,session_key')
        .eq('user_id', userId)
        .is('revoked_at', null)
        .order('last_seen_at', { ascending: false })
        .range(MAX_ACTIVE_SESSIONS_PER_USER, MAX_ACTIVE_SESSIONS_PER_USER + 20)
        .abortSignal(signal);
      if (res?.error || !Array.isArray(res?.data) || !res.data.length) return;
      const nowIso = new Date(clock()).toISOString();
      const staleKeys = res.data.map((r: any) => r.session_key).filter(Boolean);
      if (!staleKeys.length) return;
      await db
        .from(TABLE)
        .update({ revoked_at: nowIso, revoke_reason: 'session_limit_pruned' })
        .in('session_key', staleKeys)
        .abortSignal(signal);
      for (const key of staleKeys) evictSession(key);
    } catch {
      // Non-critical housekeeping
    }
  }

  async function createSession(
    authenticated: PortalAuthentication,
    meta: { rememberMe?: boolean; authMethod?: 'password' | 'passkey'; userAgent?: string | null; clientIp?: string | null; signal?: AbortSignal } = {},
  ): Promise<IssuedPortalSession> {
    const signal = meta.signal ?? AbortSignal.timeout(10_000);
    const rememberMe = meta.rememberMe !== false;
    const authMethod = meta.authMethod ?? 'password';
    const policy = sessionPolicyForRole(authenticated.user.role, rememberMe);
    const nowMs = clock();
    const sessionKey = `ses_${randomBytes(16).toString('base64url')}`;
    const refreshToken = `${REFRESH_PREFIX}${sessionKey}.${randomBytes(32).toString('base64url')}`;
    const refreshHash = sha256Hex(refreshToken);
    const createdIso = new Date(nowMs).toISOString();
    const idleIso = new Date(nowMs + policy.idleSeconds * 1000).toISOString();
    const absIso = new Date(nowMs + policy.absoluteSeconds * 1000).toISOString();
    const deviceLabel = parseDeviceLabel(meta.userAgent);
    const ipPrefix = anonymizeIpPrefix(meta.clientIp);
    const pwFingerprint = auth.passwordFingerprint(authenticated.rawUser);

    let insertRes: any;
    try {
      insertRes = await db
        .from(TABLE)
        .insert([
          {
            session_key: sessionKey,
            user_id: authenticated.user.id,
            password_fingerprint: pwFingerprint,
            refresh_token_sha256: refreshHash,
            device_label: deviceLabel,
            ip_prefix: ipPrefix,
            auth_method: authMethod,
            is_persistent: policy.isPersistent,
            idle_ttl_seconds: policy.idleSeconds,
            created_at: createdIso,
            last_seen_at: createdIso,
            idle_expires_at: idleIso,
            absolute_expires_at: absIso,
          },
        ])
        .select('session_key')
        .abortSignal(signal);
    } catch {
      return unavailable();
    }
    if (!insertRes || insertRes.error || !Array.isArray(insertRes.data) || insertRes.data.length !== 1) {
      return unavailable();
    }

    cacheActive(sessionKey, authenticated.user.id);
    void pruneExcessSessions(authenticated.user.id, AbortSignal.timeout(5_000));

    const access = auth.issueAccessToken(authenticated, sessionKey, authMethod, Math.min(ACCESS_TTL_SECONDS, policy.idleSeconds));
    return {
      accessToken: access.token,
      accessMaxAgeMs: policy.isPersistent ? ACCESS_TTL_SECONDS * 1000 : null,
      refreshToken,
      refreshMaxAgeMs: policy.isPersistent ? policy.idleSeconds * 1000 : null,
      isPersistent: policy.isPersistent,
      sessionKey,
      authMethod,
      expiresAt: access.expiresAt,
      idleExpiresAt: idleIso,
      absoluteExpiresAt: absIso,
      user: authenticated.user,
      requiresPasswordChange: authenticated.requiresPasswordChange,
    };
  }

  async function refreshSession(
    rawRefreshToken: string,
    meta: { clientIp?: string | null; signal?: AbortSignal } = {},
  ): Promise<IssuedPortalSession> {
    const parsed = parseRefreshToken(rawRefreshToken);
    if (!parsed) return unauthorized();
    const signal = meta.signal ?? AbortSignal.timeout(10_000);

    // Pre-read session owner so we can freshly validate live role, branch, and password fingerprint before rotating
    let lookupRes: any;
    try {
      lookupRes = await db
        .from(TABLE)
        .select('session_key,user_id,revoked_at')
        .eq('session_key', parsed.sessionKey)
        .limit(2)
        .abortSignal(signal);
    } catch {
      return unavailable();
    }
    if (!lookupRes || lookupRes.error || !Array.isArray(lookupRes.data)) return unavailable();
    if (lookupRes.data.length !== 1) return unauthorized();
    const row = lookupRes.data[0];
    if (row.revoked_at) {
      evictSession(parsed.sessionKey);
      return unauthorized();
    }

    const validated = await auth.validateUserById(row.user_id, signal);
    const expectedFp = auth.passwordFingerprint(validated.rawUser);
    const nextRefreshToken = `${REFRESH_PREFIX}${parsed.sessionKey}.${randomBytes(32).toString('base64url')}`;
    const nextRefreshHash = sha256Hex(nextRefreshToken);
    const ipPrefix = anonymizeIpPrefix(meta.clientIp);

    let rpcRes: any;
    try {
      rpcRes = await db
        .rpc?.('portal_rotate_session', {
          p_session_key: parsed.sessionKey,
          p_presented_hash: parsed.hash,
          p_next_hash: nextRefreshHash,
          p_expected_pw_fingerprint: expectedFp,
          p_ip_prefix: ipPrefix,
          p_grace_seconds: GRACE_SECONDS,
        })
        .abortSignal(signal);
    } catch {
      return unavailable();
    }
    if (!rpcRes || rpcRes.error || !Array.isArray(rpcRes.data) || rpcRes.data.length !== 1) {
      return unavailable();
    }
    const result = rpcRes.data[0];
    if (result.outcome === 'reuse_detected') {
      evictUser(validated.user.id);
      await revokeDbTickets(validated.user.id, signal);
      return unauthorized();
    }
    if (result.outcome !== 'rotated' && result.outcome !== 'grace') {
      evictSession(parsed.sessionKey);
      return unauthorized();
    }

    const isPersistent = Boolean(result.is_persistent);
    const authMethod: 'password' | 'passkey' = result.auth_method === 'passkey' ? 'passkey' : 'password';
    const remainingMs = Math.max(60_000, Date.parse(result.idle_expires_at) - clock());
    const accessTtlSeconds = Math.max(60, Math.min(ACCESS_TTL_SECONDS, Math.floor(remainingMs / 1000)));
    const access = auth.issueAccessToken(validated, parsed.sessionKey, authMethod, accessTtlSeconds);
    cacheActive(parsed.sessionKey, validated.user.id);

    return {
      accessToken: access.token,
      accessMaxAgeMs: isPersistent ? accessTtlSeconds * 1000 : null,
      // Inside 15s concurrent-tab grace window, keep the already-rotated cookie instead of overwriting it
      refreshToken: result.outcome === 'rotated' ? nextRefreshToken : null,
      refreshMaxAgeMs: isPersistent ? remainingMs : null,
      isPersistent,
      sessionKey: parsed.sessionKey,
      authMethod,
      expiresAt: access.expiresAt,
      idleExpiresAt: result.idle_expires_at,
      absoluteExpiresAt: result.absolute_expires_at,
      user: validated.user,
      requiresPasswordChange: validated.requiresPasswordChange,
    };
  }

  async function isSessionActive(sessionKey: string, signal = AbortSignal.timeout(8_000)): Promise<boolean> {
    if (!SESSION_KEY_RE.test(sessionKey)) return false;
    const nowMs = clock();
    const cached = activeCache.get(sessionKey);
    if (cached && cached.untilMs > nowMs) return true;
    let res: any;
    try {
      res = await db
        .from(TABLE)
        .select('user_id,revoked_at,idle_expires_at,absolute_expires_at')
        .eq('session_key', sessionKey)
        .limit(2)
        .abortSignal(signal);
    } catch {
      return unavailable();
    }
    if (!res || res.error || !Array.isArray(res.data)) return unavailable();
    if (res.data.length !== 1) return false;
    const row = res.data[0];
    if (row.revoked_at) return false;
    const idleMs = Date.parse(row.idle_expires_at);
    const absMs = Date.parse(row.absolute_expires_at);
    if (!Number.isFinite(idleMs) || !Number.isFinite(absMs) || idleMs <= nowMs || absMs <= nowMs) return false;
    cacheActive(sessionKey, row.user_id);
    return true;
  }

  async function listUserSessions(
    userId: string,
    currentSessionKey?: string | null,
    signal = AbortSignal.timeout(10_000),
  ): Promise<PortalSessionSummary[]> {
    const nowIso = new Date(clock()).toISOString();
    let res: any;
    try {
      res = await db
        .from(TABLE)
        .select('session_key,device_label,ip_prefix,auth_method,is_persistent,created_at,last_seen_at,idle_expires_at,absolute_expires_at')
        .eq('user_id', userId)
        .is('revoked_at', null)
        .gt('idle_expires_at', nowIso)
        .gt('absolute_expires_at', nowIso)
        .order('last_seen_at', { ascending: false })
        .limit(30)
        .abortSignal(signal);
    } catch {
      return unavailable();
    }
    if (!res || res.error || !Array.isArray(res.data)) return unavailable();
    return res.data.map((row: any) => ({
      sessionKey: row.session_key,
      deviceLabel: row.device_label,
      ipPrefix: row.ip_prefix ?? null,
      authMethod: row.auth_method === 'passkey' ? 'passkey' : 'password',
      isPersistent: Boolean(row.is_persistent),
      createdAt: row.created_at,
      lastSeenAt: row.last_seen_at,
      idleExpiresAt: row.idle_expires_at,
      absoluteExpiresAt: row.absolute_expires_at,
      isCurrent: Boolean(currentSessionKey && row.session_key === currentSessionKey),
    }));
  }

  async function revokeSession(
    actor: { userId: string; role: string },
    sessionKey: string,
    reason = 'user_revoked',
    signal = AbortSignal.timeout(10_000),
  ): Promise<{ revoked: boolean }> {
    if (!SESSION_KEY_RE.test(sessionKey)) {
      fail(400, 'INVALID_SESSION_KEY', '無效的裝置識別碼。');
    }
    let lookup: any;
    try {
      lookup = await db.from(TABLE).select('session_key,user_id,revoked_at').eq('session_key', sessionKey).limit(2).abortSignal(signal);
    } catch {
      return unavailable();
    }
    if (!lookup || lookup.error || !Array.isArray(lookup.data)) return unavailable();
    if (lookup.data.length !== 1) return { revoked: false };
    const row = lookup.data[0];
    if (row.user_id !== actor.userId && actor.role !== 'master') {
      fail(403, 'SESSION_FORBIDDEN', '您無權登出其他人的裝置。');
    }
    if (!row.revoked_at) {
      let upd: any;
      try {
        upd = await db
          .from(TABLE)
          .update({ revoked_at: new Date(clock()).toISOString(), revoke_reason: reason })
          .eq('session_key', sessionKey)
          .is('revoked_at', null)
          .select('session_key')
          .abortSignal(signal);
      } catch {
        return unavailable();
      }
      if (!upd || upd.error) return unavailable();
    }
    evictSession(sessionKey);
    evictUser(row.user_id);
    await revokeDbTickets(row.user_id, signal);
    return { revoked: true };
  }

  async function revokeAllSessions(
    targetUserId: string,
    opts: { exceptSessionKey?: string | null; reason?: string; signal?: AbortSignal } = {},
  ): Promise<{ revokedCount: number }> {
    const signal = opts.signal ?? AbortSignal.timeout(10_000);
    const nowIso = new Date(clock()).toISOString();
    let query = db
      .from(TABLE)
      .update({ revoked_at: nowIso, revoke_reason: opts.reason ?? 'logout_all' })
      .eq('user_id', targetUserId)
      .is('revoked_at', null);
    if (opts.exceptSessionKey && SESSION_KEY_RE.test(opts.exceptSessionKey)) {
      query = query.neq('session_key', opts.exceptSessionKey);
    }
    let res: any;
    try {
      res = await query.select('session_key').abortSignal(signal);
    } catch {
      return unavailable();
    }
    if (!res || res.error || !Array.isArray(res.data)) return unavailable();
    evictUser(targetUserId);
    await revokeDbTickets(targetUserId, signal);
    return { revokedCount: res.data.length };
  }

  return Object.freeze({
    createSession,
    refreshSession,
    isSessionActive,
    listUserSessions,
    revokeSession,
    revokeAllSessions,
    evictSession,
    evictUser,
  });
}
