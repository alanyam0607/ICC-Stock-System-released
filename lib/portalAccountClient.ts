import { UserRole, type User, type Branch } from '../types';

export interface VerifiedTutorInvite {
  invite: { branch_id: string; role: 'tutor' | 'trainee'; expires_at: string | null };
  branch: Branch;
}
export interface PublicCourseUser { id: string; full_name?: string; username: string }
export interface TutorRegistrationInput {
  id: string; username: string; password: string; full_name: string;
  tutor_id?: string; email?: string; scrc_url?: string;
}
const invalid = () => new Error('伺服器未能確認帳戶資料，請重新載入後再試。');
const record = (value: unknown): value is Record<string, any> => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
export class PortalAccountError extends Error {
  constructor(message: string, readonly status: number, readonly code?: string) { super(message); this.name = 'PortalAccountError'; }
}

/** Explicit projection: credentials must never enter client account state. */
export function portalUserFromRow(row: unknown): User {
  if (!record(row) || typeof row.id !== 'string' || !row.id || typeof row.username !== 'string' || !row.username
    || !Object.values(UserRole).includes(row.role) || typeof row.branchId !== 'string') throw invalid();
  const user: User = { id: row.id, username: row.username, role: row.role, branchId: row.branchId };
  if (typeof row.full_name === 'string') user.fullName = row.full_name;
  if (typeof row.tutor_id === 'string') user.tutorId = row.tutor_id;
  if (typeof row.email === 'string') user.email = row.email;
  if (typeof row.scrc_url === 'string') user.scrcUrl = user.scrc_url = row.scrc_url;
  for (const [column, mapped] of [['teaching_rate', 'teachingRate'], ['admin_rate', 'adminRate']] as const) {
    const value = row[column];
    if ((typeof value === 'number' || typeof value === 'string' && value.trim() !== '') && Number.isFinite(Number(value))) user[mapped] = user[column] = Number(value);
  }
  return user;
}

export function createPortalAccountClient(request: typeof fetch = fetch) {
  async function read(path: string, options: RequestInit = {}): Promise<any> {
    let response: Response;
    try { response = await request(`/api/portal/v1/${path}`, { ...options, credentials: 'same-origin', cache: 'no-store', signal: options.signal ?? AbortSignal.timeout(20_000), headers: { 'Content-Type': 'application/json', ...options.headers } }); }
    catch { throw new Error('未能確認伺服器回應；請保留輸入，確認帳戶狀態後再試。'); }
    let body: any;
    try { body = await response.json(); } catch { throw invalid(); }
    if (!response.ok) throw new PortalAccountError(typeof body?.error?.message === 'string' ? body.error.message : '帳戶操作未獲伺服器確認，請稍後重試。', response.status, typeof body?.error?.code === 'string' ? body.error.code : undefined);
    return body;
  }
  return {
    async invite(token: string, signal?: AbortSignal): Promise<VerifiedTutorInvite> {
      if (!token) throw new Error('邀請連結缺少驗證碼，請向分校管理員索取新連結。');
      const data = await read(`invite?token=${encodeURIComponent(token)}`, { signal });
      if (!record(data?.invite) || !record(data?.branch) || !['tutor', 'trainee'].includes(data.invite.role)
        || typeof data.invite.branch_id !== 'string' || data.invite.branch_id !== data.branch.id
        || typeof data.branch.name !== 'string' || !['main', 'branch', 'warehouse'].includes(data.branch.type)
        || (data.invite.expires_at !== null && (typeof data.invite.expires_at !== 'string' || !Number.isFinite(Date.parse(data.invite.expires_at))))) throw invalid();
      return { invite: { branch_id: data.invite.branch_id, role: data.invite.role, expires_at: data.invite.expires_at },
        branch: { id: data.branch.id, name: data.branch.name, type: data.branch.type } };
    },
    async register(inviteToken: string, input: TutorRegistrationInput): Promise<User> {
      // Build the body explicitly: a URL role/branch or browser hash cannot become authority.
      const user = { id: input.id, username: input.username, password: input.password, full_name: input.full_name,
        tutor_id: input.tutor_id, email: input.email, scrc_url: input.scrc_url };
      const data = await read('register', { method: 'POST', body: JSON.stringify({ inviteToken, user }) });
      const result = portalUserFromRow(data?.user);
      if (result.id !== input.id || ![UserRole.TUTOR, UserRole.TRAINEE].includes(result.role)) throw invalid();
      return result;
    },
    async publicCourseUsers(courseId: string, signal?: AbortSignal): Promise<PublicCourseUser[]> {
      const data = await read(`public-course-users?courseId=${encodeURIComponent(courseId)}`, { signal });
      if (!Array.isArray(data?.users)) throw invalid();
      const seen = new Set<string>();
      return data.users.map((row: unknown) => {
        if (!record(row) || typeof row.id !== 'string' || !row.id || typeof row.username !== 'string' || seen.has(row.id)) throw invalid();
        seen.add(row.id);
        return { id: row.id, username: row.username, ...(typeof row.full_name === 'string' ? { full_name: row.full_name } : {}) };
      });
    },
  };
}
