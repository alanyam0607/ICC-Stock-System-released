import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { reviewReadScope, AgentApiError, type AgentDatabase, type AgentPrincipal, type AgentScope } from './agentTypes';
import { createAgentUserAccess, type AgentUserSession } from './agentUserAccess';

const TABLE = 'agent_access_keys';
const PUBLIC_COLUMNS = 'id,owner_id,label,scopes,created_at,expires_at,revoked_at';
const AUTH_COLUMNS = `${PUBLIC_COLUMNS},token_sha256,grant_snapshot,password_fingerprint`;
const problem = (status: number, code: string, message: string): never => { throw new AgentApiError(status, code, message); };
const unauthorized = () => problem(401, 'AGENT_UNAUTHORIZED', 'Invalid, expired or revoked agent credential.');
const unavailable = () => problem(503, 'AGENT_STORE_UNAVAILABLE', 'Personal agent credentials could not be verified.');
const hash = (value: string) => createHash('sha256').update(value).digest('hex');
function sameJson(left: any, right: any): boolean {
  if (left === right) return true;
  if (Array.isArray(left)) return Array.isArray(right) && left.length === right.length && left.every((v, i) => sameJson(v, right[i]));
  if (left && right && typeof left === 'object' && typeof right === 'object' && !Array.isArray(right)) {
    const keys = Object.keys(left);
    return keys.length === Object.keys(right).length && keys.every(key => Object.hasOwn(right, key) && sameJson(left[key], right[key]));
  }
  return false;
}
const publicKey = (row: any) => ({ id: row.id, label: row.label, scopes: row.scopes,
  createdAt: row.created_at, expiresAt: row.expires_at, revokedAt: row.revoked_at });
function bearer(header: unknown): string {
  if (typeof header !== 'string' || header.length > 80) return unauthorized();
  const match = /^Bearer (icc_agent_([A-Za-z0-9_-]{43}))$/i.exec(header);
  if (!match || !match[1].startsWith('icc_agent_')) return unauthorized();
  const decoded = Buffer.from(match[2], 'base64url');
  if (decoded.length !== 32 || decoded.toString('base64url') !== match[2]) return unauthorized();
  return match[1];
}
async function result(query: any) {
  try { return await query.abortSignal(AbortSignal.timeout(10_000)); }
  catch { return { data: null, error: true }; }
}
async function rows(query: any): Promise<any[]> {
  const response = await result(query);
  if (response.error || !Array.isArray(response.data)) return unavailable();
  return response.data;
}

/** This database must be a server-only privileged client; no anon fallback. */
export function createAgentKeyStore(options: {
  database: AgentDatabase;
  userAccess: ReturnType<typeof createAgentUserAccess>;
  clock?: () => number;
}) {
  const { database: db, userAccess } = options;
  const clock = options.clock ?? Date.now;
  async function list(session: AgentUserSession) {
    const data: any[] = [], seen = new Set<string>(), signal = AbortSignal.timeout(10_000);
    for (;;) {
      let response: any;
      try {
        response = await db.from(TABLE).select(PUBLIC_COLUMNS).eq('owner_id', session.user.id)
          .order('created_at', { ascending: false }).order('id', { ascending: false })
          .range(data.length, data.length + 49).abortSignal(signal);
      } catch { return unavailable(); }
      if (response.error || !Array.isArray(response.data)) return unavailable();
      if (!response.data.length) return { keys: data.map(publicKey) };
      for (const row of response.data) {
        if (row?.owner_id !== session.user.id || typeof row.id !== 'string' || seen.has(row.id)) return unavailable();
        seen.add(row.id); data.push(row);
      }
      if (data.length > 1000) return problem(503, 'AGENT_KEY_HISTORY_LIMIT', 'Key history exceeds the management read window. Contact your administrator.');
    }
  }
  async function create(session: AgentUserSession, body: unknown) {
    if (!body || typeof body !== 'object' || Array.isArray(body)
      || Object.keys(body).some(key => !['label', 'scopes', 'expiresInDays'].includes(key))) {
      return problem(400, 'INVALID_KEY_REQUEST', 'Provide a label, scopes and expiry only.');
    }
    const { label, scopes, expiresInDays } = body as any;
    if (typeof label !== 'string' || !label.trim() || label.trim().length > 60 || /[\u0000-\u001f\u007f]/.test(label)
      || !Array.isArray(scopes) || !scopes.length || new Set(scopes).size !== scopes.length
      || scopes.some(scope => !session.policy.scopes.includes(scope)) || ![7, 30, 90].includes(expiresInDays)) {
      return problem(400, 'INVALID_KEY_REQUEST', 'Select permitted scopes and an expiry of 7, 30 or 90 days.');
    }
    if (scopes.some((scope: AgentScope) => reviewReadScope(scope) && !scopes.includes(reviewReadScope(scope)))) {
      return problem(400, 'INVALID_KEY_REQUEST', 'Master write access requires the matching read permission.');
    }
    const current = await list(session);
    if (current.keys.filter(key => !key.revokedAt && Date.parse(key.expiresAt) > clock()).length >= 20) {
      return problem(409, 'AGENT_KEY_LIMIT', 'Revoke an unused key before creating another one.');
    }
    const id = randomUUID(), token = `icc_agent_${randomBytes(32).toString('base64url')}`;
    const scopeGrants = Object.fromEntries((scopes as AgentScope[]).map(scope => [scope, session.policy.scopeGrants[scope]]));
    const row = { id, owner_id: session.user.id, label: label.trim(), scopes: [...scopes],
      token_sha256: hash(token), password_fingerprint: session.passwordFingerprint,
      grant_snapshot: { branchIds: session.policy.branchIds, userIds: session.policy.userIds, scopeGrants },
      created_at: new Date(clock()).toISOString(), expires_at: new Date(clock() + expiresInDays * 86400000).toISOString(), revoked_at: null };
    const write = await result(db.from(TABLE).insert(row).select(AUTH_COLUMNS));
    const same = (stored: any) => stored?.id === id && stored.owner_id === session.user.id
      && stored.token_sha256 === row.token_sha256 && stored.revoked_at === null
      && stored.password_fingerprint === row.password_fingerprint && stored.expires_at
      && Date.parse(stored.expires_at) === Date.parse(row.expires_at)
      && stored.label === row.label && sameJson(stored.scopes, row.scopes)
      && sameJson(stored.grant_snapshot, row.grant_snapshot);
    if (!write.error && Array.isArray(write.data) && write.data.length === 1 && same(write.data[0])) {
      return { key: publicKey(write.data[0]), token };
    }
    // Recover a lost INSERT response while the secret is still held in this request.
    // Never create a second credential or claim an unconfirmed token is usable.
    const stored = await rows(db.from(TABLE).select(AUTH_COLUMNS).eq('id', id).eq('owner_id', session.user.id).limit(2));
    if (stored.length === 1 && same(stored[0])) return { key: publicKey(stored[0]), token };
    return problem(503, 'KEY_CREATION_UNCONFIRMED', 'Key creation was not confirmed. Refresh the key list before trying again.');
  }
  async function revoke(session: AgentUserSession, keyId: string) {
    if (!/^[0-9a-f-]{36}$/i.test(keyId)) return problem(400, 'INVALID_KEY_ID', 'Invalid key ID.');
    const stamp = new Date(clock()).toISOString();
    const updated = await result(db.from(TABLE).update({ revoked_at: stamp })
      .eq('id', keyId).eq('owner_id', session.user.id).is('revoked_at', null).select(PUBLIC_COLUMNS));
    const isRevoked = (row: any) => row?.id === keyId && row.owner_id === session.user.id
      && typeof row.revoked_at === 'string' && Number.isFinite(Date.parse(row.revoked_at));
    if (!updated.error && Array.isArray(updated.data) && updated.data.length === 1 && isRevoked(updated.data[0])) return { revoked: true };
    const stored = await rows(db.from(TABLE).select(PUBLIC_COLUMNS).eq('id', keyId).eq('owner_id', session.user.id).limit(2));
    if (!stored.length) return problem(404, 'KEY_NOT_FOUND', 'This key does not belong to the verified account.');
    if (stored.length === 1 && isRevoked(stored[0])) return { revoked: true };
    return problem(503, 'KEY_REVOCATION_UNCONFIRMED', 'Revocation was not confirmed. Refresh the key list.');
  }
  async function authenticate(header: unknown): Promise<AgentPrincipal> {
    const digest = hash(bearer(header));
    const data = await rows(db.from(TABLE).select(AUTH_COLUMNS).eq('token_sha256', digest).limit(2));
    if (data.length !== 1) return unauthorized();
    const key = data[0];
    if (!key || typeof key.token_sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(key.token_sha256)
      || !timingSafeEqual(Buffer.from(digest, 'hex'), Buffer.from(key.token_sha256, 'hex'))
      || key.revoked_at !== null || !Number.isFinite(Date.parse(key.expires_at)) || clock() >= Date.parse(key.expires_at)
      || !key.grant_snapshot || typeof key.grant_snapshot !== 'object') return unauthorized();
    return userAccess.resolvePrincipal({ id: key.id, ownerId: key.owner_id, passwordFingerprint: key.password_fingerprint,
      scopes: key.scopes, branchIds: key.grant_snapshot.branchIds, userIds: key.grant_snapshot.userIds, scopeGrants: key.grant_snapshot.scopeGrants });
  }
  return { list, create, revoke, authenticate };
}
