import express, { type RequestHandler, type Response } from 'express';
import { dispatchProtocol, fail, origins } from './agentMcpProtocol';
export { mcpResult, mcpVoucher } from './agentMcpProtocol';

const parse = express.json({
  limit: '7mb', inflate: false,
  verify: (_req, res, bytes) => { (res as Response).locals.mcpBytes = bytes.length; },
});

export const checkMcpTransport: RequestHandler = (req, res, next) => {
  if (req.headers.origin !== undefined && !origins.has(req.headers.origin)) {
    return fail(res, 403, -32000, 'Untrusted Origin.');
  }
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return fail(res, 405, -32600, 'Use Streamable HTTP POST.');
  }
  if (req.url.includes('?')) return fail(res, 400, -32600, 'Query parameters are not accepted.');
  res.locals.mcpTransport = true;
  next();
};

// The request has already passed the same authentication and concurrency gates as REST.
export const readMcp: RequestHandler = (req, res, next) => {
  if (!req.is('application/json') || req.get('Content-Encoding'))
    return fail(res, 415, -32600, 'Use uncompressed application/json.');
  const deadline = setTimeout(() => req.destroy(), 30_000).unref();
  parse(req, res, error => {
    clearTimeout(deadline);
    if (error) return fail(res, error.status === 413 ? 413 : 400, -32700, 'Invalid or oversized JSON.');
    next();
  });
};

export const dispatchMcp: RequestHandler = (req, res, next) => {
  const plan = dispatchProtocol(req, res);
  if (!plan) return;
  // Continue through the same REST handlers in-process.
  if (plan.idempotencyKey) {
    req.rawHeaders.push('Idempotency-Key', plan.idempotencyKey);
    req.headers['idempotency-key'] = plan.idempotencyKey;
  }
  if (plan.mimeType) {
    req.headers['content-type'] = plan.mimeType;
    req.headers['x-confirm-imgbb'] = 'public';
  }
  req.url = plan.url;
  req.method = plan.method;
  req.body = plan.body;
  next();
};
