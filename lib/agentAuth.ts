import { createHash, timingSafeEqual } from 'node:crypto';
import { AGENT_SCOPES, AgentApiError, type AgentPrincipal, type AgentScope } from './agentTypes';

const MAX_CONFIG_BYTES = 64 * 1024;
const MAX_KEYS = 20;
const MAX_ALLOWED_IDS = 256;
const allowedFields = new Set(['id', 'tokenSha256', 'scopes', 'branchIds', 'userIds', 'expiresAt', 'disabled']);
const allowedScopes = new Set<string>(AGENT_SCOPES);

interface ConfiguredKey {
  principal: AgentPrincipal;
  digest: Buffer;
  expiresAt: number;
  disabled: boolean;
}

function allowedIds(value: unknown): string[] | null {
  if (!Array.isArray(value) || value.length > MAX_ALLOWED_IDS) return null;
  if (value.some(id => typeof id !== 'string' || !id.length || id.length > 128
    || id !== id.trim() || /[\u0000-\u0020\u007f]/.test(id))) return null;
  if (new Set(value).size !== value.length) return null;
  if (value.includes('*') && value.length !== 1) return null;
  return [...value];
}

/** Date.parse alone accepts impossible calendar dates such as February 30. */
function expiryTimestamp(value: unknown): number | null {
  if (typeof value !== 'string') return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.exec(value);
  if (!match) return null;
  const [, yearText, monthText, dayText, hourText, minuteText, secondText] = match;
  const year = Number(yearText), month = Number(monthText), day = Number(dayText);
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  if (month < 1 || month > 12 || day < 1 || day > days[month - 1]
    || Number(hourText) > 23 || Number(minuteText) > 59 || Number(secondText) > 59) return null;
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) ? timestamp : null;
}

/** Invalid configuration disables this integration only. Never log or echo raw environment values. */
function parseKeys(raw: string | undefined): ConfiguredKey[] | null {
  if (typeof raw !== 'string' || !raw.trim() || Buffer.byteLength(raw, 'utf8') > MAX_CONFIG_BYTES) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed) || parsed.length < 1 || parsed.length > MAX_KEYS) return null;
    const ids = new Set<string>(), digests = new Set<string>();
    const keys: ConfiguredKey[] = [];
    for (const entry of parsed) {
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)
        || Object.keys(entry).some(field => !allowedFields.has(field))) return null;
      const { id, tokenSha256, scopes, branchIds, userIds, expiresAt, disabled } = entry;
      if (typeof id !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(id) || ids.has(id)) return null;
      if (typeof tokenSha256 !== 'string' || !/^[a-fA-F0-9]{64}$/.test(tokenSha256)) return null;
      const digest = tokenSha256.toLowerCase();
      if (digests.has(digest)) return null;
      if (!Array.isArray(scopes) || !scopes.length || scopes.length > AGENT_SCOPES.length
        || scopes.some(scope => typeof scope !== 'string' || !allowedScopes.has(scope))
        || new Set(scopes).size !== scopes.length) return null;
      if (disabled !== undefined && typeof disabled !== 'boolean') return null;
      const branches = allowedIds(branchIds), users = allowedIds(userIds), expiry = expiryTimestamp(expiresAt);
      if (!branches || !users || expiry === null) return null;
      ids.add(id); digests.add(digest);
      keys.push({
        principal: { id, scopes: [...scopes] as AgentScope[], branchIds: branches, userIds: users },
        digest: Buffer.from(digest, 'hex'), expiresAt: expiry, disabled: disabled === true,
      });
    }
    return keys;
  } catch { return null; }
}

const unauthorized = () => new AgentApiError(401, 'AGENT_UNAUTHORIZED', 'Invalid or expired agent credential.');

export interface AgentAuthenticator {
  /** Valid configuration exists; individual credentials can still be expired or disabled. */
  readonly configured: boolean;
  authenticate(authHeader: unknown): AgentPrincipal;
}

export function createAgentAuthenticator(configRaw?: string, clock: () => number = Date.now): AgentAuthenticator {
  const keys = parseKeys(configRaw);
  return Object.freeze({
    configured: keys !== null,
    authenticate(authHeader: unknown): AgentPrincipal {
      if (!keys) throw new AgentApiError(503, 'AGENT_NOT_CONFIGURED', 'Agent integration is not configured.');
      if (typeof authHeader !== 'string' || authHeader.length > 80) throw unauthorized();
      const match = /^([A-Za-z]+) (icc_agent_([A-Za-z0-9_-]{43}))$/.exec(authHeader);
      if (!match || match[1].toLowerCase() !== 'bearer') throw unauthorized();
      const token = match[2], encoded = match[3];
      const decoded = Buffer.from(encoded, 'base64url');
      if (decoded.length !== 32 || decoded.toString('base64url') !== encoded) throw unauthorized();
      let now: number;
      try { now = clock(); } catch { throw new AgentApiError(503, 'AGENT_UNAVAILABLE', 'Agent authentication is unavailable.'); }
      if (!Number.isFinite(now)) throw new AgentApiError(503, 'AGENT_UNAVAILABLE', 'Agent authentication is unavailable.');
      const candidate = createHash('sha256').update(token, 'utf8').digest();
      let matched: ConfiguredKey | null = null;
      // Always compare the complete configured list, including disabled/expired entries.
      for (const key of keys) {
        const equal = timingSafeEqual(candidate, key.digest);
        if (equal && !key.disabled && now < key.expiresAt) matched = key;
      }
      if (!matched) throw unauthorized();
      // Callers cannot mutate another request's grants or obtain the stored credential digest.
      return {
        id: matched.principal.id,
        scopes: [...matched.principal.scopes],
        branchIds: [...matched.principal.branchIds],
        userIds: [...matched.principal.userIds],
      };
    },
  });
}
