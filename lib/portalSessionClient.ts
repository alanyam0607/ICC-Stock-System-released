import { UserRole, type User } from '../types';

const AUTH_BASE = '/api/portal/v1/auth';

export class PortalSessionError extends Error {
  constructor(message: string, readonly status = 0, readonly code = 'SESSION_REQUEST_FAILED') {
    super(message);
    this.name = 'PortalSessionError';
  }
}

/** Only safe profile fields enter browser state, even if a server regresses. */
export function mapPortalUser(value: unknown): User {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new PortalSessionError('登入資料格式不正確，請重新登入。');
  const row = value as Record<string, unknown>;
  if (typeof row.id !== 'string' || !row.id || typeof row.username !== 'string' || !row.username ||
      typeof row.branchId !== 'string' || typeof row.role !== 'string' || !row.role) {
    throw new PortalSessionError('登入資料格式不正確，請重新登入。');
  }
  const text = (key: string) => typeof row[key] === 'string' ? row[key] as string : undefined;
  const rate = (key: string) => row[key] !== null && row[key] !== undefined && Number.isFinite(Number(row[key])) ? Number(row[key]) : undefined;
  return {
    id: row.id, username: row.username, role: row.role as UserRole, branchId: row.branchId,
    fullName: text('full_name'), tutorId: text('tutor_id'), email: text('email'),
    scrcUrl: text('scrc_url'), scrc_url: text('scrc_url'),
    teachingRate: rate('teaching_rate'), adminRate: rate('admin_rate'),
    teaching_rate: rate('teaching_rate'), admin_rate: rate('admin_rate'),
  };
}

export function clearLegacyPortalIdentity(storage?: Pick<Storage, 'removeItem'>): void {
  try { (storage ?? (typeof localStorage === 'undefined' ? undefined : localStorage))?.removeItem('user_session'); } catch { /* Storage can be unavailable; it is never an identity source. */ }
}

async function authRequest(path: string, body?: unknown, signal?: AbortSignal, allowSignedOut = false): Promise<unknown> {
  const controller = new AbortController();
  const abort = () => controller.abort(signal?.reason);
  if (signal?.aborted) abort();
  else signal?.addEventListener('abort', abort, { once: true });
  const timeout = setTimeout(() => controller.abort(), 20_000);
  try {
    const response = await fetch(`${AUTH_BASE}/${path}`, {
      method: body === undefined ? 'GET' : 'POST', credentials: 'same-origin', cache: 'no-store', redirect: 'error',
      headers: { Accept: 'application/json', ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: controller.signal,
    });
    if (controller.signal.aborted) throw new DOMException('Request aborted', 'AbortError');
    if (allowSignedOut && response.status === 401) return null;
    if (!response.ok) {
      // Never surface raw database/HTML errors, user records, or credentials.
      const message = response.status === 401 ? '帳號或密碼不正確，或登入已失效，請重新登入。'
        : response.status === 429 ? '嘗試次數太多，請稍後再試。'
        : response.status === 400 ? '資料未能通過驗證，請檢查輸入後重試。'
        : response.status === 403 ? '此帳戶暫時無法執行此操作。'
        : response.status === 409 ? '帳戶資料已變更，請重新登入後再試。'
        : path === 'password' ? '未能確認密碼是否已更新，請先重新登入核對，再更改密碼。'
        : '未能連接登入服務，請稍後再試。';
      throw new PortalSessionError(message, response.status);
    }
    if (path === 'logout' && response.status === 204) return null;
    try {
      const payload = await response.json();
      if (controller.signal.aborted) throw new DOMException('Request aborted', 'AbortError');
      if (path === 'logout' && payload?.success !== true) throw new Error('Unconfirmed logout');
      return payload;
    }
    catch { throw new PortalSessionError('登入服務回應不完整，請重新登入。'); }
  } catch (error) {
    if (error instanceof PortalSessionError) throw error;
    if (signal?.aborted) throw error;
    throw new PortalSessionError('未能確認登入服務回應，請檢查連線後重試。');
  } finally {
    clearTimeout(timeout);
    signal?.removeEventListener('abort', abort);
  }
}

function sessionUser(response: unknown): User {
  if (!response || typeof response !== 'object' || typeof (response as any).requiresPasswordChange !== 'boolean') {
    throw new PortalSessionError('登入服務回應不完整，請重新登入。');
  }
  const user = mapPortalUser((response as any).user);
  if (user.role === UserRole.RESIGNED || !Object.values(UserRole).includes(user.role)) throw new PortalSessionError('此帳戶已停用。', 403);
  return { ...user, requiresPasswordChange: (response as any).requiresPasswordChange };
}

export async function restorePortalSession(signal?: AbortSignal): Promise<User | null> {
  const response = await authRequest('session', undefined, signal, true);
  return response === null ? null : sessionUser(response);
}

export async function loginPortalSession(credentials: { username: string; password: string }, signal?: AbortSignal): Promise<User> {
  return sessionUser(await authRequest('login', credentials, signal));
}

export async function changePortalPassword(passwords: { oldPassword: string; newPassword: string }, signal?: AbortSignal): Promise<User> {
  return sessionUser(await authRequest('password', passwords, signal));
}

export async function verifyPortalPassword(password: string, signal?: AbortSignal): Promise<boolean> {
  if (!password || !password.trim()) return false;
  try {
    const response = await authRequest('verify-password', { password }, signal);
    return Boolean(response && typeof response === 'object' && (response as any).verified === true);
  } catch (error) {
    if (error instanceof PortalSessionError && error.status === 401) return false;
    throw error;
  }
}

export async function logoutPortalSession(signal?: AbortSignal): Promise<void> {
  await authRequest('logout', {}, signal);
}
