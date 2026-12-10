import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import bcrypt from 'bcryptjs';
import { AGENT_SCOPES, AgentApiError, type AgentDatabase, type AgentPrincipal, type AgentScope, type AgentScopeGrant } from './agentTypes';

const SESSION_SECONDS = 300;
const USER_COLUMNS = 'id,username,full_name,role,branchId,password';
const DUMMY_HASH = '$2b$10$QMakIcruyTJKf64M3gDO5OZRVWpDqCSvfnmmtdGatBqIzSrmDHbB6';
const SESSION_PREFIX = 'icc_manage_';
const personalRoles = new Set(['master', 'admin', 'tutor', 'trainee']);

export interface AgentOwnerProfile {
  id: string;
  username: string;
  fullName: string;
  role: 'master' | 'admin' | 'tutor' | 'trainee';
  branchId: string;
}
export interface AgentOwnerBranch { id: string; name: string; type: 'main' | 'branch' | 'warehouse' }
export interface AgentUserPolicy {
  scopes: AgentScope[];
  branchIds: string[];
  userIds: string[];
  scopeGrants: Partial<Record<AgentScope, AgentScopeGrant>>;
}
export interface StoredAgentUserGrant extends AgentUserPolicy { id: string; ownerId: string; passwordFingerprint: string }
export interface AgentOwnerAccess { user: AgentOwnerProfile; policy: AgentUserPolicy }
/** Internal server value: routes must project public fields and never return this fingerprint. */
export interface AgentUserSession extends AgentOwnerAccess { passwordFingerprint: string }
export interface AgentManagementLogin extends AgentUserSession { sessionToken: string; expiresAt: string; availableScopes: AgentScope[] }
export type OwnedAgentPrincipal = AgentPrincipal & { ownerId: string; scopeGrants: Partial<Record<AgentScope, AgentScopeGrant>> };

const unauthorized = (): never => { throw new AgentApiError(401, 'OWNER_AUTH_REQUIRED', 'Verify your Portal account and password again.'); };
const unavailable = (): never => { throw new AgentApiError(503, 'OWNER_AUTH_UNAVAILABLE', 'Account verification is temporarily unavailable.'); };
const disabled = (): never => { throw new AgentApiError(503, 'AGENT_MANAGEMENT_NOT_CONFIGURED', 'Personal agent management is not configured.'); };
const forbidden = (): never => { throw new AgentApiError(403, 'OWNER_ACCESS_DISABLED', 'This account cannot manage or use personal agents.'); };
const requirePasswordChange = (): never => { throw new AgentApiError(403, 'PASSWORD_CHANGE_REQUIRED', 'Change the default password in Portal before using personal agents.'); };
const validId = (value: unknown): value is string => typeof value === 'string' && value.length > 0 && value.length <= 128
  && Boolean(value.trim()) && value !== '*' && !/[\u0000-\u001f\u007f]/.test(value);
const object = (value: unknown): value is Record<string, any> => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const digest = (value: string) => createHash('sha256').update(value, 'utf8').digest();
const constantEqual = (left: string, right: string) => timingSafeEqual(digest(left), digest(right));

/** Match the existing password's whitespace compatibility without synchronous bcrypt or migration writes. */
async function verifyPassword(input: string, stored: string): Promise<boolean> {
  const trimmedInput = input.trim(), trimmedStored = stored.trim();
  if (/^\$2[aby]\$\d{2}\$[./A-Za-z0-9]{53}$/.test(trimmedStored)) {
    const cost = Number(trimmedStored.slice(4, 6));
    // A corrupt/malicious high-cost hash must not occupy the Node process indefinitely.
    if (cost < 4 || cost > 14) return unavailable();
    try {
      if (await bcrypt.compare(input, trimmedStored)) return true;
      return input !== trimmedInput && await bcrypt.compare(trimmedInput, trimmedStored);
    } catch { return unavailable(); }
  }
  // Evaluate all comparisons. Hashing equalizes lengths before timingSafeEqual.
  const raw = Number(constantEqual(stored, input));
  const trimmed = Number(constantEqual(stored, trimmedInput));
  const both = Number(constantEqual(trimmedStored, trimmedInput));
  return Boolean(raw | trimmed | both);
}

/** Portal capabilities differ by domain. A shared branch/user wildcard must never broaden another domain. */
export function deriveAgentUserPolicy(user: AgentOwnerProfile, branch: AgentOwnerBranch): AgentUserPolicy {
  if (!object(user) || !validId(user.id) || !personalRoles.has(user.role) || !validId(user.branchId)
    || !object(branch) || branch.id !== user.branchId || !['main', 'branch', 'warehouse'].includes(branch.type)
    || typeof branch.name !== 'string') return forbidden();
  const scopeGrants: Partial<Record<AgentScope, AgentScopeGrant>> = {};
  const set = (scope: AgentScope, branchIds: string[], userIds: string[], fromBranchIds?: string[]) => {
    scopeGrants[scope] = { branchIds: [...branchIds], userIds: [...userIds], ...(fromBranchIds ? { fromBranchIds: [...fromBranchIds] } : {}) };
  };
  if (user.role === 'master') {
    for (const scope of AGENT_SCOPES) set(scope, ['*'], ['*'], scope.startsWith('requests:') ? ['*'] : undefined);
    for (const scope of ['expenses:read', 'expenses:write', 'course-checkin:write', 'my-course-leave:write', 'stock-ledger:read'] as const) set(scope, [user.branchId], [user.id]);
    return { scopes: [...AGENT_SCOPES], branchIds: [user.branchId], userIds: [user.id], scopeGrants };
  }
  const home = [user.branchId], self = [user.id];
  const branchId = user.branchId.toLowerCase();
  const schoolAccess = branch.type === 'main' || ['main', 'fortress-hill', 'fortress_hill', 'fh'].includes(branchId)
    || branch.name.includes('炮台山');
  const sharedStaffBranches = schoolAccess ? Array.from(new Set([user.branchId, 'main', 'fortress-hill'])) : home;
  const isAdmin = user.role === 'admin';
  const visiblePeople = isAdmin ? ['*'] : self;
  const scopes: AgentScope[] = ['directory:read', 'attendance:read', 'shifts:read', 'shifts:write',
    'courses:read', 'expenses:read', 'expenses:write', 'course-checkin:write', 'my-course-leave:write'];
  for (const scope of ['directory:read', 'attendance:read', 'shifts:read', 'shifts:write'] as const) {
    set(scope, sharedStaffBranches, visiblePeople);
  }
  for (const scope of ['courses:read', 'expenses:read', 'expenses:write', 'course-checkin:write', 'my-course-leave:write'] as const) {
    set(scope, home, self);
  }
  if (isAdmin) {
    scopes.push('stock-ledger:read');
    set('stock-ledger:read', home, self);
    if (branch.type === 'warehouse') {
      scopes.push('requests:read');
      set('requests:read', home, ['*'], ['*']);
    }
  }
  if (user.role !== 'trainee') {
    scopes.push('inventory:read');
    set('inventory:read', home, self);
    if (branch.type !== 'warehouse') {
      for (const scope of ['distributions:read', 'distributions:write', 'demo-assets:read', 'demo-assets:write'] as const) {
        scopes.push(scope);
        set(scope, home, self);
      }
    }
  }
  if (isAdmin && branch.type !== 'warehouse') {
    scopes.push('branch-shifts:write');
    set('branch-shifts:write', sharedStaffBranches, ['*']);
    for (const scope of [
      'accounts:read', 'accounts:write',
      'certificates:read', 'certificates:write',
      'exams:read', 'exams:write',
      'parts:write',
      'sales:write',
      'competitions:read', 'competitions:write',
    ] as const) {
      scopes.push(scope);
      set(scope, home, self);
    }
    scopes.push('requests:read', 'requests:write');
    set('requests:read', home, ['*'], home);
    // Supplies can come from another branch. Only the owner's branch can originate a request.
    set('requests:write', ['*'], self, home);
    if (branch.type === 'main') {
      scopes.push('hq-applications:write');
      set('hq-applications:write', home, ['*']);
    }
  }
  if (schoolAccess) {
    scopes.push('progress:write');
    set('progress:write', home, self);
  }
  return {
    scopes: AGENT_SCOPES.filter(scope => scopes.includes(scope)),
    branchIds: [user.branchId], userIds: [user.id], scopeGrants,
  };
}

function grantIds(value: unknown): value is string[] {
  return Array.isArray(value) && value.length <= 256 && value.every(id => id === '*' || validId(id))
    && new Set(value).size === value.length && (!value.includes('*') || value.length === 1);
}
function intersectIds(saved: string[], current: string[]): string[] {
  if (saved.includes('*')) return [...current];
  return current.includes('*') ? [...saved] : saved.filter(id => current.includes(id));
}
function secretBytes(secret: unknown): Buffer | null {
  if (typeof secret !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(secret)) return null;
  const bytes = Buffer.from(secret, 'base64url');
  return bytes.length === 32 && bytes.toString('base64url') === secret ? bytes : null;
}
function canonicalDecode(value: string): Buffer | null {
  if (!/^[A-Za-z0-9_-]+$/.test(value)) return null;
  const decoded = Buffer.from(value, 'base64url');
  return decoded.toString('base64url') === value ? decoded : null;
}

/** Server-only, dependency-injected account verification. This module only reads users/branches. */
export function createAgentUserAccess(options: { database: AgentDatabase; signingSecret?: string; clock?: () => number }) {
  const { database } = options, secret = secretBytes(options.signingSecret), clock = options.clock ?? Date.now;
  function ready(): Buffer { if (!secret) return disabled(); return secret; }
  function nowSeconds(): number {
    let now: number;
    try { now = clock(); } catch { return unavailable(); }
    if (!Number.isSafeInteger(now) || now < 0) return unavailable();
    return Math.floor(now / 1000);
  }
  const mac = (domain: string, value: string) => createHmac('sha256', ready()).update(`${domain}\0${value}`, 'utf8').digest();
  const passwordFingerprint = (ownerId: string, password: string) => mac('icc-owner-password-v1', JSON.stringify([ownerId, password])).toString('base64url');
  async function one(table: string, columns: string, id: string): Promise<Record<string, any> | null> {
    try {
      const result = await database.from(table).select(columns).eq('id', id).limit(2).abortSignal(AbortSignal.timeout(10_000));
      if (result.error || !Array.isArray(result.data) || result.data.length > 1
        || result.data.some((row: unknown) => !object(row) || row.id !== id)) return unavailable();
      return result.data[0] ?? null;
    } catch { return unavailable(); }
  }
  async function ownerRow(ownerId: string) {
    const row = await one('users', USER_COLUMNS, ownerId);
    if (row && (typeof row.username !== 'string' || !row.username || typeof row.password !== 'string'
      || !row.password.trim() || row.password.length > 4096 || typeof row.role !== 'string')) return unavailable();
    return row;
  }
  async function ownerAccess(row: Record<string, any>): Promise<AgentOwnerAccess> {
    if (!personalRoles.has(row.role)) return forbidden();
    if (!validId(row.branchId)) return forbidden();
    const branch = await one('branches', 'id,name,type', row.branchId);
    if (!branch) return forbidden();
    const user: AgentOwnerProfile = { id: row.id, username: row.username, fullName: typeof row.full_name === 'string' ? row.full_name : row.username,
      role: row.role, branchId: row.branchId };
    return { user, policy: deriveAgentUserPolicy(user, branch as AgentOwnerBranch) };
  }
  return Object.freeze({
    configured: Boolean(secret),
    async login(input: { userId: string; password: string }): Promise<AgentManagementLogin> {
      ready();
      if (!object(input) || Object.keys(input).some(key => !['userId', 'password'].includes(key)) || !validId(input.userId)
        || typeof input.password !== 'string' || !input.password.trim() || input.password.length > 1024) return unauthorized();
      const row = await ownerRow(input.userId);
      if (!row) { await bcrypt.compare(input.password, DUMMY_HASH); return unauthorized(); }
      if (!await verifyPassword(input.password, row.password)) return unauthorized();
      if (await verifyPassword('icancode', row.password)) return requirePasswordChange();
      const access = await ownerAccess(row), iat = nowSeconds(), exp = iat + SESSION_SECONDS;
      const payload = { v: 1, ownerId: row.id, ownerRole: access.user.role, ownerBranchId: access.user.branchId,
        pwFingerprint: passwordFingerprint(row.id, row.password), iat, exp, nonce: randomBytes(16).toString('base64url') };
      const encoded = Buffer.from(JSON.stringify(payload)).toString('base64url');
      return { ...access, passwordFingerprint: payload.pwFingerprint, availableScopes: [...access.policy.scopes], sessionToken: `${SESSION_PREFIX}${encoded}.${mac('icc-owner-session-v1', encoded).toString('base64url')}`, expiresAt: new Date(exp * 1000).toISOString() };
    },
    async authenticateSession(token: string): Promise<AgentUserSession> {
      ready();
      if (typeof token !== 'string' || token.length > 4096 || !token.startsWith(SESSION_PREFIX)) return unauthorized();
      const parts = token.slice(SESSION_PREFIX.length).split('.');
      if (parts.length !== 2) return unauthorized();
      const payloadBytes = canonicalDecode(parts[0]), signature = canonicalDecode(parts[1]);
      if (!payloadBytes || !signature || signature.length !== 32 || !timingSafeEqual(signature, mac('icc-owner-session-v1', parts[0]))) return unauthorized();
      let payload: Record<string, any>;
      try { payload = JSON.parse(payloadBytes.toString('utf8')); } catch { return unauthorized(); }
      const now = nowSeconds();
      if (!object(payload) || Object.keys(payload).length !== 8 || Object.keys(payload).some(key => !['v', 'ownerId', 'ownerRole', 'ownerBranchId', 'pwFingerprint', 'iat', 'exp', 'nonce'].includes(key))
        || payload.v !== 1 || !validId(payload.ownerId) || !Number.isSafeInteger(payload.iat) || payload.iat < 0 || payload.iat > now
        || !personalRoles.has(payload.ownerRole) || !validId(payload.ownerBranchId)
        || payload.exp !== payload.iat + SESSION_SECONDS || now >= payload.exp
        || typeof payload.pwFingerprint !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(payload.pwFingerprint)
        || typeof payload.nonce !== 'string' || !/^[A-Za-z0-9_-]{22}$/.test(payload.nonce)) return unauthorized();
      const row = await ownerRow(payload.ownerId);
      if (!row || !constantEqual(payload.pwFingerprint, passwordFingerprint(row.id, row.password))
        || row.role !== payload.ownerRole || row.branchId !== payload.ownerBranchId) return unauthorized();
      return { ...await ownerAccess(row), passwordFingerprint: payload.pwFingerprint };
    },
    async resolvePrincipal(grant: StoredAgentUserGrant): Promise<OwnedAgentPrincipal> {
      ready();
      if (!object(grant) || !validId(grant.id) || !validId(grant.ownerId) || !Array.isArray(grant.scopes)
        || !grant.scopes.length || new Set(grant.scopes).size !== grant.scopes.length || grant.scopes.some(scope => !AGENT_SCOPES.includes(scope))
        || typeof grant.passwordFingerprint !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(grant.passwordFingerprint)
        || !grantIds(grant.branchIds) || !grantIds(grant.userIds) || !object(grant.scopeGrants)
        || Object.keys(grant.scopeGrants).some(scope => !AGENT_SCOPES.includes(scope as AgentScope))) return forbidden();
      for (const [scope, saved] of Object.entries(grant.scopeGrants)) {
        if (!object(saved) || Object.keys(saved).some(key => !['branchIds', 'userIds', 'fromBranchIds'].includes(key))
          || !grantIds(saved.branchIds) || !grantIds(saved.userIds) || (saved.fromBranchIds !== undefined && !grantIds(saved.fromBranchIds))
          || (scope.startsWith('requests:') && saved.fromBranchIds === undefined)) return forbidden();
      }
      const row = await ownerRow(grant.ownerId);
      if (!row) return unauthorized();
      if (!constantEqual(grant.passwordFingerprint, passwordFingerprint(row.id, row.password))) return unauthorized();
      if (await verifyPassword('icancode', row.password)) return requirePasswordChange();
      const { policy } = await ownerAccess(row);
      const eligibleScopes = grant.scopes.filter(scope => policy.scopes.includes(scope));
      const branchIds = intersectIds(grant.branchIds, policy.branchIds), userIds = intersectIds(grant.userIds, policy.userIds);
      if (!branchIds.length || !userIds.length) return forbidden();
      const scopes: AgentScope[] = [], scopeGrants: Partial<Record<AgentScope, AgentScopeGrant>> = {};
      for (const scope of eligibleScopes) {
        // Missing per-scope issuance grants fall back only to the narrow saved baseline.
        const saved = grant.scopeGrants[scope] ?? { branchIds: grant.branchIds, userIds: grant.userIds };
        const current = policy.scopeGrants[scope]!;
        const scoped: AgentScopeGrant = { branchIds: intersectIds(saved.branchIds, current.branchIds), userIds: intersectIds(saved.userIds, current.userIds) };
        if (scope.startsWith('requests:')) scoped.fromBranchIds = intersectIds(saved.fromBranchIds ?? saved.branchIds, current.fromBranchIds ?? current.branchIds);
        if (!scoped.branchIds.length || !scoped.userIds.length || scoped.fromBranchIds?.length === 0) continue;
        scopes.push(scope); scopeGrants[scope] = scoped;
      }
      if (!scopes.length) return forbidden();
      return { id: grant.id, ownerId: grant.ownerId, ownerRole: row.role, scopes, branchIds, userIds, scopeGrants };
    },
  });
}
