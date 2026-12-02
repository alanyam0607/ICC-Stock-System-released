import express from 'express';
import { randomUUID } from 'node:crypto';
import { AgentApiError } from './agentTypes';
import { createAgentUserAccess } from './agentUserAccess';
import { createAgentKeyStore } from './agentKeyStore';
import { apiRateLimitClientKey, type ApiRateLimitConfig } from './apiRateLimit';

export function createAgentAccessRouter(options: {
  userAccess: ReturnType<typeof createAgentUserAccess>;
  keys: ReturnType<typeof createAgentKeyStore>;
  assertProtected: () => Promise<void>;
  rateLimitConfig: ApiRateLimitConfig;
  clock?: () => number;
  audit?: (event: Record<string, unknown>) => void;
}) {
  const router = express.Router({ caseSensitive: true, strict: true }), clock = options.clock ?? Date.now;
  const audit = options.audit ?? (event => console.info(JSON.stringify(event)));
  const attempts = new Map<string, { started: number; count: number }>();
  let running = 0;
  router.use((req, res, next) => {
    res.locals.requestId = randomUUID();
    res.setHeader('X-Request-ID', res.locals.requestId);
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.once('finish', () => {
      try { audit({ event: 'agent_access', requestId: res.locals.requestId, ownerId: res.locals.ownerId ?? null,
        operation: req.route?.path ?? 'unmatched', method: req.method, status: res.statusCode,
        ...(res.locals.keyId ? { keyId: res.locals.keyId } : {}) }); } catch {}
    });
    if (req.method === 'POST' && req.path === '/session') {
      const now = clock(), client = apiRateLimitClientKey(req, options.rateLimitConfig.trustRailwayEdge);
      for (const [key, bucket] of attempts) if (now - bucket.started >= 60_000) attempts.delete(key);
      const bucket = attempts.get(client) ?? { started: now, count: 0 };
      if (attempts.size >= 10_000 && !attempts.has(client) || bucket.count >= 5) {
        res.setHeader('Retry-After', '60');
        next(new AgentApiError(429, 'OWNER_AUTH_RATE_LIMITED', 'Wait 60 seconds before verifying your password again.')); return;
      }
      bucket.count++; attempts.set(client, bucket);
    }
    next();
  });
  router.use(express.json({ limit: '8kb', strict: true }));
  const run = async (res: express.Response, action: () => Promise<unknown>, status = 200) => {
    if (running >= 4) {
      res.setHeader('Retry-After', '60');
      throw new AgentApiError(429, 'OWNER_AUTH_BUSY', 'Account verification is busy. Retry after 60 seconds.');
    }
    running++;
    try {
      await options.assertProtected();
      res.status(status).json({ requestId: res.locals.requestId, ...await action() as object });
    } finally { running--; }
  };
  const session = async (req: express.Request, res: express.Response) => {
    const count = req.rawHeaders.filter((_, i) => i % 2 === 0).filter(name => name.toLowerCase() === 'authorization').length;
    const header = req.headers.authorization;
    if (count !== 1 || typeof header !== 'string' || !/^Bearer [^\s]+$/i.test(header)) {
      throw new AgentApiError(401, 'OWNER_AUTH_REQUIRED', 'Verify your Portal account and password again.');
    }
    const verified = await options.userAccess.authenticateSession(header.slice(7));
    res.locals.ownerId = verified.user.id;
    return verified;
  };
  router.post('/session', async (req, res) => run(res, async () => {
    const verified = await options.userAccess.login(req.body);
    res.locals.ownerId = verified.user.id;
    // Do not serialize the password fingerprint or internal policy snapshot.
    return { sessionToken: verified.sessionToken, expiresAt: verified.expiresAt, availableScopes: verified.availableScopes,
      user: { id: verified.user.id, name: verified.user.fullName || verified.user.username, username: verified.user.username, role: verified.user.role } };
  }));
  router.get('/keys', async (req, res) => run(res, async () => options.keys.list(await session(req, res))));
  router.post('/keys', async (req, res) => run(res, async () => options.keys.create(await session(req, res), req.body), 201));
  router.put('/keys/:id/scopes', async (req, res) => run(res, async () => {
    const updated = await options.keys.updateScopes(await session(req, res), String(req.params.id), req.body);
    if (updated.confirmed && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(updated.key.id)) res.locals.keyId = updated.key.id;
    return updated;
  }));
  router.delete('/keys/:id', async (req, res) => run(res, async () => options.keys.revoke(await session(req, res), String(req.params.id))));
  router.use((_req, _res, next) => next(new AgentApiError(404, 'AGENT_ENDPOINT_NOT_FOUND', 'Unknown connection management endpoint.')));
  router.use((error: any, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    const known = error instanceof AgentApiError;
    const status = known ? error.status : error.type === 'entity.too.large' ? 413 : error instanceof SyntaxError ? 400 : 503;
    res.status(status).json({ requestId: res.locals.requestId, error: { code: known ? error.code : status === 413 ? 'BODY_TOO_LARGE' : status === 400 ? 'INVALID_JSON' : 'AGENT_MANAGEMENT_UNAVAILABLE',
      message: known ? error.message : 'Connection management could not be confirmed. Refresh the key list before retrying.' } });
  });
  return router;
}
