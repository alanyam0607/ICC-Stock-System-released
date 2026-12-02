import { isIP } from 'node:net';
import { performance } from 'node:perf_hooks';
import type { RequestHandler } from 'express';

const WINDOW_MS = 60_000;
const COOLDOWN_MS = 60_000;
const CLIENT_TTL_MS = 15 * 60_000;

export interface ApiRateLimitConfig {
  readPerMinute: number;
  writePerMinute: number;
  maxClients: number;
  /** Deployment assertion: all traffic to this listener has a trusted ingress path. */
  trustRailwayEdge: boolean;
}

interface RequestLike {
  method: string;
  headers: Record<string, string | string[] | undefined>;
  rawHeaders?: string[];
  socket: { remoteAddress?: string };
}

function positiveSetting(env: Record<string, string | undefined>, name: string, fallback: number, max: number) {
  const raw = env[name];
  if (raw === undefined || raw === '') return fallback;
  if (!/^[1-9]\d*$/.test(raw) || !Number.isSafeInteger(Number(raw)) || Number(raw) > max) {
    throw new Error(`Invalid ${name}: expected a positive integer within the supported limit.`);
  }
  return Number(raw);
}

export function readApiRateLimitConfig(env: Record<string, string | undefined> = process.env): ApiRateLimitConfig {
  const trust = env.API_RATE_LIMIT_TRUST_RAILWAY_EDGE;
  if (trust !== undefined && trust !== '' && trust !== 'true' && trust !== 'false') {
    throw new Error('Invalid API_RATE_LIMIT_TRUST_RAILWAY_EDGE: expected true or false.');
  }
  return {
    readPerMinute: positiveSetting(env, 'API_RATE_LIMIT_GET_PER_MINUTE', 120, 100_000),
    writePerMinute: positiveSetting(env, 'API_RATE_LIMIT_WRITE_PER_MINUTE', 30, 100_000),
    maxClients: positiveSetting(env, 'API_RATE_LIMIT_MAX_CLIENTS', 10_000, 50_000),
    trustRailwayEdge: trust === 'true' && !!env.RAILWAY_SERVICE_ID && !!env.RAILWAY_ENVIRONMENT_ID
      && !env.RAILWAY_TCP_PROXY_DOMAIN,
  };
}

/** Canonical IPv4, including mapped IPv6; native IPv6 shares a /64 budget. */
export function normalizeRateLimitAddress(value: unknown): string | null {
  if (typeof value !== 'string' || value.length > 64 || value.includes('%')) return null;
  const address = value.trim();
  const family = isIP(address);
  if (family === 4) return address;
  if (family !== 6) return null;

  // URL canonicalizes compressed/expanded IPv6 and dotted IPv4 suffixes.
  const canonical = new URL(`http://[${address}]/`).hostname.slice(1, -1);
  const [left, right] = canonical.split('::');
  const head = left ? left.split(':') : [];
  const tail = right ? right.split(':') : [];
  const groups = right === undefined ? head : [...head, ...Array(8 - head.length - tail.length).fill('0'), ...tail];
  const words = groups.map(part => parseInt(part, 16));
  if (words.slice(0, 5).every(word => word === 0) && words[5] === 0xffff) {
    return [words[6] >> 8, words[6] & 255, words[7] >> 8, words[7] & 255].join('.');
  }
  return `${words.slice(0, 4).map(word => word.toString(16)).join(':')}::/64`;
}

export function apiRateLimitClientKey(request: RequestLike, trustRailwayEdge: boolean): string {
  if (trustRailwayEdge) {
    const occurrences = request.rawHeaders?.filter((_, index) => index % 2 === 0)
      .filter(name => name.toLowerCase() === 'x-real-ip').length;
    const raw = request.headers['x-real-ip'];
    // Reject duplicates, lists and malformed values rather than selecting an arbitrary address.
    const address = occurrences === undefined || occurrences === 1 ? normalizeRateLimitAddress(raw) : null;
    if (address) return `edge:${address}`;
  }
  // Never consult req.ip, X-Forwarded-For, Forwarded or CF-Connecting-IP here.
  return `peer:${normalizeRateLimitAddress(request.socket.remoteAddress) || 'unresolved'}`;
}

interface Bucket { startedAt: number; used: number; blockedUntil: number }
interface Client { lastSeen: number; read?: Bucket; write?: Bucket }
export type ApiRateLimitDecision = { allowed: true } | {
  allowed: false; retryAfterSeconds: number; reason: 'budget' | 'capacity';
};

export function createApiRateLimit(config: ApiRateLimitConfig, clock: () => number = () => performance.now()) {
  for (const value of [config.readPerMinute, config.writePerMinute, config.maxClients]) {
    if (!Number.isSafeInteger(value) || value <= 0) throw new Error('Invalid API rate limit configuration.');
  }
  const clients = new Map<string, Client>();
  let lastNow = 0;
  let nextSweep = 0;
  const sweep = (now: number) => {
    for (const [key, client] of clients) {
      if (now - client.lastSeen >= CLIENT_TTL_MS) clients.delete(key);
    }
    nextSweep = now + 30_000;
  };

  return {
    get clientCount() { return clients.size; },
    consume(request: RequestLike, verifiedBudget?:string): ApiRateLimitDecision {
      const method = request.method.toUpperCase();
      const kind = method === 'GET' || method === 'HEAD' ? 'read'
        : ['POST', 'PUT', 'PATCH', 'DELETE'].includes(method) ? 'write' : null;
      if (!kind) return { allowed: true };

      const sampled = clock();
      const now = lastNow = Math.max(lastNow, Number.isFinite(sampled) ? sampled : lastNow);
      if (now >= nextSweep) sweep(now);
      const key = verifiedBudget ?? apiRateLimitClientKey(request, config.trustRailwayEdge);
      let client = clients.get(key);
      if (!client) {
        // Do not evict an active blocked client: that would let address churn reset its budget.
        if (clients.size >= config.maxClients) return { allowed: false, retryAfterSeconds: 60, reason: 'capacity' };
        client = { lastSeen: now };
        clients.set(key, client);
      }
      client.lastSeen = now;
      let bucket = client[kind];
      if (bucket && bucket.blockedUntil > now) {
        return { allowed: false, retryAfterSeconds: Math.max(1, Math.ceil((bucket.blockedUntil - now) / 1000)), reason: 'budget' };
      }
      if (!bucket || now - bucket.startedAt >= WINDOW_MS || bucket.blockedUntil > 0) {
        bucket = client[kind] = { startedAt: now, used: 0, blockedUntil: 0 };
      }
      const limit = kind === 'read' ? config.readPerMinute : config.writePerMinute;
      if (bucket.used >= limit) {
        bucket.blockedUntil = now + COOLDOWN_MS;
        return { allowed: false, retryAfterSeconds: 60, reason: 'budget' };
      }
      bucket.used += 1;
      return { allowed: true };
    },
  };
}

/** Mount at /api before express.json(). Static assets and preflights do not consume a budget. */
export function createApiRateLimiter(config: ApiRateLimitConfig = readApiRateLimitConfig(), clock?: () => number, verifiedBudget?: (request: Parameters<RequestHandler>[0]) => string | undefined): RequestHandler {
  const limiter = createApiRateLimit(config, clock);
  return (request, response, next) => {
    const decision = limiter.consume(request, verifiedBudget?.(request));
    if (decision.allowed === true) { next(); return; }
    response.setHeader('Retry-After', String(decision.retryAfterSeconds));
    response.setHeader('Cache-Control', 'no-store');
    response.status(429).json({
      error: `請求過於頻密，請於 ${decision.retryAfterSeconds} 秒後再試。`,
      code: 'API_RATE_LIMITED',
      retryAfterSeconds: decision.retryAfterSeconds,
    });
  };
}
