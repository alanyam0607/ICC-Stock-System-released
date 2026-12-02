import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { reviewReadScope, AgentApiError, type AgentDatabase, type AgentPrincipal, type AgentScope } from './agentTypes';
import { createAgentUserAccess, type AgentUserSession } from './agentUserAccess';

const TABLE = 'agent_access_keys';
const PUBLIC_COLUMNS = 'id,owner_id,label,scopes,created_at,expires_at,revoked_at';
const MANAGEMENT_COLUMNS = `${PUBLIC_COLUMNS},grant_snapshot,password_fingerprint`;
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
function stable(value: any): any {
  if (Array.isArray(value)) return value.map(stable);
  if (value && typeof value === 'object') return Object.fromEntries(Object.keys(value).sort().map(key => [key, stable(value[key])]));
  return value;
}
const timestamp = (value: unknown) => typeof value === 'string' && Number.isFinite(Date.parse(value)) ? new Date(Date.parse(value)).toISOString() : value;
const keyVersion = (row: any) => hash(JSON.stringify(stable({ v: 1, id: row.id, owner: row.owner_id, label: row.label, scopes: row.scopes,
  created: timestamp(row.created_at), expires: timestamp(row.expires_at), revoked: timestamp(row.revoked_at), grants: row.grant_snapshot })));
const publicKey = (row: any) => ({ id: row.id, label: row.label, scopes: row.scopes,
  createdAt: row.created_at, expiresAt: row.expires_at, revokedAt: row.revoked_at, version: keyVersion(row) });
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
        response = await db.from(TABLE).select(`${PUBLIC_COLUMNS},grant_snapshot`).eq('owner_id', session.user.id)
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
  async function updateScopes(session: AgentUserSession, keyId: string, body: unknown) {
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(keyId)) return problem(400, 'INVALID_KEY_ID', 'Invalid key ID.');
    if (!body || typeof body !== 'object' || Array.isArray(body)
      || Object.keys(body).some(key => !['scopes', 'expectedVersion'].includes(key))) {
      return problem(400, 'INVALID_SCOPE_UPDATE', 'Provide selected scopes and the displayed key version only.');
    }
    const { scopes, expectedVersion } = body as { scopes?: unknown; expectedVersion?: unknown };
    if (!Array.isArray(scopes) || !scopes.length || new Set(scopes).size !== scopes.length
      || scopes.some(scope => typeof scope !== 'string' || !session.policy.scopes.includes(scope as AgentScope))
      || typeof expectedVersion !== 'string' || !/^[a-f0-9]{64}$/.test(expectedVersion)
      || scopes.some((scope: AgentScope) => reviewReadScope(scope) && !scopes.includes(reviewReadScope(scope)))) {
      return problem(400, 'INVALID_SCOPE_UPDATE', 'Select currently permitted scopes, matching Master read permissions, and a valid key version.');
    }
    const read = async () => {
      const found = await rows(db.from(TABLE).select(MANAGEMENT_COLUMNS).eq('id', keyId).eq('owner_id', session.user.id).limit(2));
      if (!found.length) return problem(404, 'KEY_NOT_FOUND', 'This key does not belong to the verified account.');
      if (found.length !== 1 || found[0]?.id !== keyId || found[0].owner_id !== session.user.id) return unavailable();
      return found[0];
    };
    const active = (row: any) => {
      if (row.revoked_at !== null || !Number.isFinite(Date.parse(row.expires_at)) || Date.parse(row.expires_at) <= clock()) {
        return problem(409, 'KEY_INACTIVE', 'Expired or revoked keys cannot be edited. Create a new key if needed.');
      }
      if (row.password_fingerprint !== session.passwordFingerprint) {
        return problem(409, 'KEY_AUTH_CHANGED', 'This key belongs to an earlier password. Create a new key after verifying your current account.');
      }
    };
    const before = await read(); active(before);
    if (keyVersion(before) !== expectedVersion) return problem(409, 'KEY_SCOPE_CONFLICT', 'The key changed. Refresh its current permissions before confirming again.');
    if (!Array.isArray(before.scopes) || !before.grant_snapshot || typeof before.grant_snapshot !== 'object'
      || Array.isArray(before.grant_snapshot) || before.grant_snapshot.scope_revision != null
      && !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(before.grant_snapshot.scope_revision)) return unavailable();
    const prior = before.grant_snapshot, savedGrants = prior.scopeGrants ?? {};
    const requestedGrants = Object.fromEntries((scopes as AgentScope[]).map(scope => [scope,
      before.scopes.includes(scope)
        ? savedGrants[scope] ?? { branchIds: prior.branchIds, userIds: prior.userIds,
          ...(scope.startsWith('requests:') ? { fromBranchIds: prior.branchIds } : {}) }
        : session.policy.scopeGrants[scope],
    ]));
    // Re-read the actual account/password/branch, intersect each retained grant,
    // and allow explicitly added scopes only under the current account ceiling.
    // The original narrow baseline stays bound to the original owner/home.
    const resolved = await userAccess.resolvePrincipal({ id: keyId, ownerId: session.user.id, passwordFingerprint: before.password_fingerprint,
      scopes: scopes as AgentScope[], branchIds: prior.branchIds, userIds: prior.userIds, scopeGrants: requestedGrants });
    if (resolved.scopes.length !== scopes.length || scopes.some(scope => !resolved.scopes.includes(scope))) {
      return problem(409, 'KEY_SCOPE_UNAVAILABLE', 'One or more selected permissions no longer fit this account or the original key grant. Refresh permissions or create a new key.');
    }
    if (resolved.ownerRole !== session.user.role || !resolved.branchIds.includes(session.user.branchId)) {
      return problem(401, 'OWNER_AUTH_REQUIRED', 'Your role or branch changed. Verify your Portal account again.');
    }
    const grant = { branchIds: resolved.branchIds, userIds: resolved.userIds, scopeGrants: resolved.scopeGrants };
    active(before);
    if (sameJson(scopes, before.scopes) && sameJson(grant, { branchIds: prior.branchIds, userIds: prior.userIds, scopeGrants: prior.scopeGrants })) {
      const current = await read(); active(current);
      if (keyVersion(current) !== expectedVersion) return problem(409, 'KEY_SCOPE_CONFLICT', 'The key changed. Refresh its current permissions before confirming again.');
      return { confirmed: true as const, key: publicKey(current) };
    }
    const updatedGrant = { ...prior, ...grant, scope_revision: randomUUID() };
    let update = db.from(TABLE).update({ scopes: [...scopes], grant_snapshot: updatedGrant })
      .eq('id', keyId).eq('owner_id', session.user.id).is('revoked_at', null)
      .eq('expires_at', before.expires_at).eq('created_at', before.created_at).eq('label', before.label)
      .eq('scopes', `{${before.scopes.map((scope: string) => JSON.stringify(scope)).join(',')}}`);
    update = prior.scope_revision == null
      ? update.is('grant_snapshot->>scope_revision', null)
      : update.eq('grant_snapshot->>scope_revision', prior.scope_revision);
    const exact = (row: any) => row?.id === keyId && row.owner_id === session.user.id && row.revoked_at === null
      && row.password_fingerprint === before.password_fingerprint && row.label === before.label
      && timestamp(row.created_at) === timestamp(before.created_at) && timestamp(row.expires_at) === timestamp(before.expires_at)
      && sameJson(row.scopes, scopes) && sameJson(row.grant_snapshot, updatedGrant);
    const response = await result(update.select(MANAGEMENT_COLUMNS));
    if (!response.error && Array.isArray(response.data) && response.data.length === 1 && exact(response.data[0])) {
      active(response.data[0]); return { confirmed: true as const, key: publicKey(response.data[0]) };
    }
    // An uncertain UPDATE is only read back, never replayed. Revision prevents
    // A->B->A edits from making an old management screen valid again.
    const stored = await read(); active(stored);
    if (exact(stored)) return { confirmed: true as const, key: publicKey(stored) };
    if (keyVersion(stored) !== expectedVersion) return problem(409, 'KEY_SCOPE_CONFLICT', 'The key changed during this update. Refresh its permissions before confirming again.');
    return problem(503, 'KEY_SCOPE_UPDATE_UNCONFIRMED', 'The permission update could not be confirmed. Refresh the key list before retrying.');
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
  return { list, create, revoke, updateScopes, authenticate };
}
