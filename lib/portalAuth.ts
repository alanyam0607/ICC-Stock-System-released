import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import bcrypt from 'bcryptjs';
import { AgentApiError, type AgentDatabase } from './agentTypes';

export const PORTAL_SAFE_USER_COLUMNS = 'id,username,full_name,tutor_id,role,branchId,email,scrc_url,teaching_rate,admin_rate';
const AUTH_COLUMNS = `${PORTAL_SAFE_USER_COLUMNS},password`;
const DIRECTORY_COLUMNS = 'id,username,full_name';
const TOKEN_PREFIX = 'icc_portal_';
const SESSION_SECONDS = 12 * 60 * 60;
const ACCESS_TOKEN_SECONDS = 15 * 60;
const SESSION_KEY_RE = /^ses_[A-Za-z0-9_-]{22}$/;
const MAX_DIRECTORY_ROWS = 10_000;
const MAX_CANDIDATES = 8;
const DUMMY_HASH = '$2b$10$QMakIcruyTJKf64M3gDO5OZRVWpDqCSvfnmmtdGatBqIzSrmDHbB6';
const activeRoles = new Set(['master', 'admin', 'tutor', 'trainee', 'terminal']);

export interface SafePortalUser {
  id: string; username: string; role: string; branchId: string;
  full_name: string | null; tutor_id: string | null; email: string | null; scrc_url: string | null;
  teaching_rate: number | string | null; admin_rate: number | string | null;
}
/** Internal server row. Never spread or serialize this value in an HTTP response. */
export interface RawPortalUser extends SafePortalUser { password: string }
export interface PortalAuthentication {
  sessionExpiry?: number;
  sessionKey?: string;
  authMethod?: 'password' | 'passkey';
  user: SafePortalUser;
  rawUser: RawPortalUser;
  requiresPasswordChange: boolean;
}
export interface PortalLoginResult { token: string; expiresAt: string; user: SafePortalUser; requiresPasswordChange: boolean }

const fail = (status: number, code: string, message: string): never => { throw new AgentApiError(status, code, message); };
const unauthorized = (): never => fail(401, 'PORTAL_AUTH_REQUIRED', 'The account or password could not be verified. Sign in again.');
const unavailable = (): never => fail(503, 'PORTAL_AUTH_UNAVAILABLE', 'Account verification is temporarily unavailable.');
const object = (value: unknown): value is Record<string, any> => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const validId = (value: unknown): value is string => typeof value === 'string' && value.length > 0 && value.length <= 128
  && Boolean(value.trim()) && !/[\u0000-\u001f\u007f]/.test(value);
const hash = (value: string) => createHash('sha256').update(value, 'utf8').digest();
const equal = (left: string, right: string) => timingSafeEqual(hash(left), hash(right));
const normalize = (value: unknown) => typeof value === 'string' ? value.trim().replace(/\s+/g, '').toLowerCase() : '';

/** Explicit DB-column mapper: excludes password and every unrecognized/private future column. */
export function toSafePortalUser(row: unknown): SafePortalUser {
  if (!object(row) || !validId(row.id) || typeof row.username !== 'string' || !row.username.trim()
    || typeof row.role !== 'string' || !validId(row.branchId)) return unavailable();
  const safe: Record<string, any> = { id: row.id, username: row.username, role: row.role, branchId: row.branchId };
  for (const key of ['full_name', 'tutor_id', 'email', 'scrc_url']) {
    if (row[key] != null && typeof row[key] !== 'string') return unavailable();
    safe[key] = row[key] ?? null;
  }
  for (const key of ['teaching_rate', 'admin_rate']) {
    if (row[key] != null && !['string', 'number'].includes(typeof row[key])) return unavailable();
    if (typeof row[key] === 'number' && !Number.isFinite(row[key])) return unavailable();
    safe[key] = row[key] ?? null;
  }
  return safe as SafePortalUser;
}

function matchesLogin(row: Record<string, any>, input: string): boolean {
  const username = normalize(row.username), fullName = normalize(row.full_name);
  const base = input.includes('@') ? input.split('@')[0] : input;
  return username === input || Boolean(fullName && fullName === input)
    || (!input.includes('@') && username.startsWith(`${input}@`))
    || (input.includes('@') && (username === base || Boolean(fullName && fullName === base)));
}

async function verifyPassword(input: string, stored: string): Promise<boolean> {
  const inputTrimmed = input.trim(), storedTrimmed = stored.trim();
  if (/^\$2[aby]\$\d{2}\$[./A-Za-z0-9]{53}$/.test(storedTrimmed)) {
    const cost = Number(storedTrimmed.slice(4, 6));
    if (cost < 4 || cost > 14) return unavailable();
    try {
      if (await bcrypt.compare(input, storedTrimmed)) return true;
      return input !== inputTrimmed && await bcrypt.compare(inputTrimmed, storedTrimmed);
    } catch { return unavailable(); }
  }
  const raw = Number(equal(stored, input)), trimmed = Number(equal(stored, inputTrimmed)), both = Number(equal(storedTrimmed, inputTrimmed));
  return Boolean(raw | trimmed | both);
}
function decodeCanonical(value: string): Buffer | null {
  if (!/^[A-Za-z0-9_-]+$/.test(value)) return null;
  const bytes = Buffer.from(value, 'base64url');
  return bytes.toString('base64url') === value ? bytes : null;
}
function secretBytes(value: unknown): Buffer | null {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(value)) return null;
  const bytes = decodeCanonical(value);
  return bytes?.length === 32 ? bytes : null;
}

/** Server-only account/session service. Login is read-only; password changes use one confirmed CAS write. */
export function createPortalAuth(options: {
  database: AgentDatabase;
  signingSecret?: string;
  clock?: () => number;
  isSessionActive?: (sessionKey: string, signal: AbortSignal) => Promise<boolean>;
}) {
  const db = options.database, secret = secretBytes(options.signingSecret), clock = options.clock ?? Date.now;
  function ready(): Buffer {
    if (!secret) return fail(503, 'PORTAL_AUTH_NOT_CONFIGURED', 'Portal sign-in is not configured.');
    return secret;
  }
  function nowSeconds(): number {
    let now: number;
    try { now = clock(); } catch { return unavailable(); }
    if (!Number.isSafeInteger(now) || now < 0) return unavailable();
    return Math.floor(now / 1000);
  }
  const mac = (domain: string, value: string) => createHmac('sha256', ready()).update(`${domain}\0${value}`, 'utf8').digest();
  const fingerprint = (row: RawPortalUser) => mac('icc-portal-password-v1', JSON.stringify([row.id, row.password])).toString('base64url');
  function withinDeadline(signal: AbortSignal) { if (signal.aborted) return unavailable(); }
  async function rows(query: any, signal: AbortSignal): Promise<Record<string, any>[]> {
    withinDeadline(signal);
    let result: any;
    try { result = await query.abortSignal(signal); } catch { return unavailable(); }
    withinDeadline(signal);
    if (!object(result) || result.error || !Array.isArray(result.data) || result.data.some((row: unknown) => !object(row))) return unavailable();
    return result.data;
  }
  async function getUser(id: string, signal = AbortSignal.timeout(10_000)): Promise<RawPortalUser | null> {
    ready();
    if (!validId(id)) return unauthorized();
    const data = await rows(db.from('users').select(AUTH_COLUMNS).eq('id', id).limit(2), signal);
    if (data.length > 1 || data.some(row => row.id !== id)) return unavailable();
    if (!data.length) return null;
    const row = data[0];
    if (typeof row.password !== 'string' || !row.password.trim() || row.password.length > 4096) return unavailable();
    return { ...toSafePortalUser(row), password: row.password };
  }
  async function validateUser(row: RawPortalUser, signal: AbortSignal): Promise<PortalAuthentication> {
    if (!activeRoles.has(row.role)) return unauthorized();
    const branches = await rows(db.from('branches').select('id,type').eq('id', row.branchId).limit(2), signal);
    if (branches.length !== 1 || branches[0].id !== row.branchId || !['main', 'branch', 'warehouse'].includes(branches[0].type)) return unauthorized();
    const requiresPasswordChange = row.role !== 'terminal' && await verifyPassword('icancode', row.password);
    withinDeadline(signal);
    return { user: toSafePortalUser(row), rawUser: row, requiresPasswordChange };
  }
  function issue(auth: PortalAuthentication): PortalLoginResult {
    const iat = nowSeconds(), exp = iat + SESSION_SECONDS;
    const payload = { v: 1, userId: auth.user.id, pwFingerprint: fingerprint(auth.rawUser), iat, exp, nonce: randomBytes(16).toString('base64url') };
    const encoded = Buffer.from(JSON.stringify(payload)).toString('base64url');
    return { token: `${TOKEN_PREFIX}${encoded}.${mac('icc-portal-session-v1', encoded).toString('base64url')}`,
      expiresAt: new Date(exp * 1000).toISOString(), user: auth.user, requiresPasswordChange: auth.requiresPasswordChange };
  }
  function issueAccessToken(
    auth: PortalAuthentication,
    sessionKey: string,
    authMethod: 'password' | 'passkey' = 'password',
    ttlSeconds = ACCESS_TOKEN_SECONDS,
  ): PortalLoginResult {
    ready();
    if (!SESSION_KEY_RE.test(sessionKey)) return unavailable();
    const boundedTtl = Math.max(60, Math.min(ACCESS_TOKEN_SECONDS, Math.floor(ttlSeconds)));
    const iat = nowSeconds(), exp = iat + boundedTtl;
    const payload = {
      v: 2,
      userId: auth.user.id,
      pwFingerprint: fingerprint(auth.rawUser),
      sid: sessionKey,
      amr: authMethod,
      iat,
      exp,
      nonce: randomBytes(16).toString('base64url'),
    };
    const encoded = Buffer.from(JSON.stringify(payload)).toString('base64url');
    return {
      token: `${TOKEN_PREFIX}${encoded}.${mac('icc-portal-session-v1', encoded).toString('base64url')}`,
      expiresAt: new Date(exp * 1000).toISOString(),
      user: auth.user,
      requiresPasswordChange: auth.requiresPasswordChange,
    };
  }
  function verifiedEnvelope(token: string) {
    ready();
    if (typeof token !== 'string' || token.length > 4096 || !token.startsWith(TOKEN_PREFIX)) return unauthorized();
    const parts = token.slice(TOKEN_PREFIX.length).split('.');
    if (parts.length !== 2) return unauthorized();
    const bytes = decodeCanonical(parts[0]), signature = decodeCanonical(parts[1]);
    if (!bytes || !signature || signature.length !== 32 || !timingSafeEqual(signature, mac('icc-portal-session-v1', parts[0]))) return unauthorized();
    let payload: any;
    try { payload = JSON.parse(bytes.toString('utf8')); } catch { return unauthorized(); }
    const now = nowSeconds();
    if (!object(payload) || !validId(payload.userId) || !Number.isSafeInteger(payload.iat) || payload.iat < 0 || payload.iat > now
      || !Number.isSafeInteger(payload.exp) || now >= payload.exp
      || typeof payload.pwFingerprint !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(payload.pwFingerprint)
      || typeof payload.nonce !== 'string' || !/^[A-Za-z0-9_-]{22}$/.test(payload.nonce)) return unauthorized();
    if (payload.v === 1) {
      if (Object.keys(payload).length !== 6 || Object.keys(payload).some(key => !['v', 'userId', 'pwFingerprint', 'iat', 'exp', 'nonce'].includes(key))
        || payload.exp !== payload.iat + SESSION_SECONDS) return unauthorized();
      return payload;
    }
    if (payload.v === 2) {
      const ttl = payload.exp - payload.iat;
      if (Object.keys(payload).length !== 8 || Object.keys(payload).some(key => !['v', 'userId', 'pwFingerprint', 'sid', 'amr', 'iat', 'exp', 'nonce'].includes(key))
        || !SESSION_KEY_RE.test(payload.sid) || !['password', 'passkey'].includes(payload.amr)
        || ttl < 60 || ttl > ACCESS_TOKEN_SECONDS) return unauthorized();
      return payload;
    }
    return unauthorized();
  }
  // For rate accounting only. Never use the envelope alone to authorize data.
  function rateIdentity(token: string): string {
    return 'portal:' + hash(verifiedEnvelope(token).userId).toString('hex');
  }
  async function authenticate(token: string, signal = AbortSignal.timeout(10_000)): Promise<PortalAuthentication> {
    const payload = verifiedEnvelope(token);
    if (payload.v === 2 && options.isSessionActive) {
      const active = await options.isSessionActive(payload.sid, signal);
      if (!active) return unauthorized();
    }
    const user = await getUser(payload.userId, signal);
    if (!user || !equal(payload.pwFingerprint, fingerprint(user))) return unauthorized();
    return {
      ...await validateUser(user, signal),
      sessionExpiry: payload.exp * 1000,
      ...(payload.v === 2 ? { sessionKey: payload.sid, authMethod: payload.amr } : {}),
    };
  }
  async function validateUserById(userId: string, signal = AbortSignal.timeout(10_000)): Promise<PortalAuthentication> {
    const user = await getUser(userId, signal);
    if (!user) return unauthorized();
    return validateUser(user, signal);
  }
  async function verifyCredentials(input: { username: string; password: string }, signal = AbortSignal.timeout(10_000)): Promise<PortalAuthentication> {
    ready();
    if (!object(input) || Object.keys(input).some(key => !['username', 'password', 'rememberMe'].includes(key))
      || typeof input.username !== 'string' || input.username.length > 256 || !normalize(input.username)
      || typeof input.password !== 'string' || !input.password.trim() || input.password.length > 1024) return unauthorized();
    const target = normalize(input.username);
    const seen = new Set<string>(), candidates: string[] = [];
    // Preserve legacy aliases without a broad read of password hashes. Read until empty even under API row caps.
    let complete = false;
    for (let page = 0; page < 1000; page++) {
      const data = await rows(db.from('users').select(DIRECTORY_COLUMNS).order('id', { ascending: true }).range(seen.size, seen.size + 199), signal);
      if (!data.length) { complete = true; break; }
      for (const row of data) {
        if (!validId(row.id) || seen.has(row.id) || typeof row.username !== 'string' || (row.full_name != null && typeof row.full_name !== 'string')) return unavailable();
        seen.add(row.id);
        if (seen.size > MAX_DIRECTORY_ROWS) return unavailable();
        if (matchesLogin(row, target)) candidates.push(row.id);
        if (candidates.length > MAX_CANDIDATES) return unauthorized();
      }
    }
    if (!complete) return unavailable();
    if (!candidates.length) { await bcrypt.compare(input.password, DUMMY_HASH); return unauthorized(); }
    let matched: RawPortalUser | null = null;
    for (const id of candidates) {
      const row = await getUser(id, signal);
      if (!row || !matchesLogin(row, target)) return unauthorized();
      const correct = await verifyPassword(input.password, row.password);
      withinDeadline(signal);
      if (correct) {
        if (matched) return unauthorized(); // Never choose an arbitrary account sharing a name and credentials.
        matched = row;
      }
    }
    if (!matched) return unauthorized();
    return validateUser(matched, signal);
  }
  async function login(input: { username: string; password: string }): Promise<PortalLoginResult> {
    if (!object(input) || Object.keys(input).some(key => !['username', 'password'].includes(key))) return unauthorized();
    return issue(await verifyCredentials(input));
  }
  async function changePassword(token: string, input: { oldPassword: string; newPassword: string }): Promise<PortalLoginResult> {
    ready();
    if (!object(input) || Object.keys(input).some(key => !['oldPassword', 'newPassword'].includes(key))
      || typeof input.oldPassword !== 'string' || !input.oldPassword.trim() || input.oldPassword.length > 1024
      || typeof input.newPassword !== 'string') return fail(400, 'INVALID_PASSWORD', 'Provide the current password and a new password.');
    const next = input.newPassword.trim();
    if (next.length < 4 || Buffer.byteLength(next, 'utf8') > 72 || next === 'icancode') {
      return fail(400, 'INVALID_PASSWORD', 'Use at least 4 characters, at most 72 UTF-8 bytes, and a non-default password.');
    }
    const signal = AbortSignal.timeout(10_000), current = await authenticate(token, signal);
    if (!await verifyPassword(input.oldPassword, current.rawUser.password)) return unauthorized();
    withinDeadline(signal);
    const newHash = await bcrypt.hash(next, 10);
    withinDeadline(signal);
    let result: any;
    try {
      result = await db.from('users').update({ password: newHash }).eq('id', current.user.id).eq('password', current.rawUser.password)
        .select(AUTH_COLUMNS).abortSignal(signal);
    } catch { /* The response can be lost after commit. Confirm this exact new hash; never write twice. */ }
    let confirmed: RawPortalUser | null = null;
    if (!result?.error && Array.isArray(result?.data) && result.data.length === 1
      && result.data[0]?.id === current.user.id && result.data[0]?.password === newHash) {
      confirmed = { ...toSafePortalUser(result.data[0]), password: newHash };
    } else {
      try { confirmed = await getUser(current.user.id, signal); }
      catch { return fail(503, 'PASSWORD_WRITE_UNCONFIRMED', 'The password change could not be confirmed. Try signing in before changing it again.'); }
    }
    if (confirmed?.password !== newHash) {
      if (confirmed && confirmed.password !== current.rawUser.password || (!result?.error && Array.isArray(result?.data) && result.data.length === 0)) {
        return fail(409, 'PASSWORD_CONFLICT', 'The account changed. Sign in again before changing its password.');
      }
      return fail(503, 'PASSWORD_WRITE_UNCONFIRMED', 'The password change could not be confirmed. Try signing in before changing it again.');
    }
    return issue(await validateUser(confirmed, signal));
  }
  async function verifyCurrentPassword(token: string, input: { password: string }): Promise<{ verified: true }> {
    ready();
    if (!object(input) || Object.keys(input).some(key => key !== 'password')
      || typeof input.password !== 'string' || !input.password.trim() || input.password.length > 1024) {
      return unauthorized();
    }
    const signal = AbortSignal.timeout(10_000), current = await authenticate(token, signal);
    if (!await verifyPassword(input.password, current.rawUser.password)) return unauthorized();
    return { verified: true };
  }
  return Object.freeze({
    configured: Boolean(secret),
    login,
    verifyCredentials,
    validateUserById,
    issueAccessToken,
    passwordFingerprint: fingerprint,
    authenticate,
    changePassword,
    verifyCurrentPassword,
    getUser,
    rateIdentity,
  });
}
