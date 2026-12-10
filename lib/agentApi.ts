import { renderAgentVoucher } from './agentVoucher';
import { checkMcpTransport, readMcp, dispatchMcp, mcpResult, mcpVoucher } from './agentMcp';
import { reply as mcpReply } from './agentMcpProtocol';
import { buildMasterReport } from './agentDailyReports';
import { readMasterStockLedger, readStockLedger } from './agentStockLedger';
import { createAgentMasterStock } from './agentMasterStock';
import { requestCourseLeave } from './agentCourseLeave';
import { AGENT_COMMENT, agentRoleSummary } from './agentGuide';
import { createAgentCourseManagement } from './agentCourseManagement';
import { createMasterReview, reviewKinds } from './agentMasterReview';
import { isApplicationCompletionAction } from './agentBranchApproval';
import express from 'express';
import { randomUUID } from 'node:crypto';
import { createAgentAuthenticator } from './agentAuth';
import { createAgentData } from './agentData';
import { createAgentWrites } from './agentWrites';
import { createAgentImages, imageLimit, formats } from './agentImages';
import { AgentApiError, requireAgentScope, type AgentDatabase, type AgentPrincipal } from './agentTypes';
import { agentDiscovery, dailyReportPaths } from './agentOpenApi';
import { createAgentSelfSchedule } from './agentSelfSchedule';
import { createAgentAttendance } from './agentAttendance';
import { createAgentExpenses } from './agentExpenses';
import { createAgentAccounts } from './agentAccounts';
import { createAgentCertificates } from './agentCertificates';
import { createAgentExams } from './agentExams';
import { listCatalogue, submitPartRequest } from './agentApplications';
import { createAgentStaffWorkflows } from './agentStaffWorkflows';
import { createAgentLogistics } from './agentLogistics';
import { createAgentCompetitions } from './agentCompetitions';
import { createAgentDemoAssets } from './agentDemoAssets';

interface AgentAuditEvent {
  event: 'agent_api'; requestId: string; agentId: string | null;
  method: string; operation: string; status: number; durationMs: number;
}
interface Options {
  database: AgentDatabase;
  credentials?: string;
  signingSecret?: string;
  renderVoucher?: typeof renderAgentVoucher;
  imgBBKey?: string;
  imageFetcher?: typeof fetch;
  authenticate?: (header: unknown) => Promise<AgentPrincipal> | AgentPrincipal;
  clock?: () => number;
  audit?: (event: AgentAuditEvent) => void;
}

/** Independent server credentials; never trust a Portal localStorage user/role. */
export function createAgentRouter(options: Options) {
  const router = express.Router();
  const clock = options.clock ?? Date.now;
  const auth = createAgentAuthenticator(options.credentials, clock);
  const authenticate = options.authenticate ?? auth.authenticate;
  let authenticating = 0;
  const buckets = new Map<string, { start: number; reads: number; writes: number; active: number; mcp: number }>();
  let active = 0;
  const audit = options.audit ?? (event => console.info(JSON.stringify(event)));

  router.use((req, res, next) => {
    const started = clock();
    const requestId = randomUUID();
    res.locals.requestId = requestId;
    res.setHeader('X-Request-ID', requestId);
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.once('finish', () => {
      try {
        audit({ event: 'agent_api', requestId, agentId: res.locals.principal?.id ?? null,
          method: req.method, operation: req.route?.path ?? 'unmatched', status: res.locals.toolStatus ?? res.statusCode,
          durationMs: Math.max(0, clock() - started) });
      } catch { /* Logging failures must not change a confirmed database result. */ }
    });
    next();
  });
  router.all('/mcp', checkMcpTransport);
  router.use(async (req, res, next) => {
    try {
      const headers = req.rawHeaders.filter((_, index) => index % 2 === 0);
      if (headers.filter(name => name.toLowerCase() === 'authorization').length !== 1) {
        throw new AgentApiError(401, 'AGENT_UNAUTHORIZED', 'A single Bearer Authorization header is required.');
      }
      if (authenticating >= 8) {
        res.setHeader('Retry-After', '60');
        throw new AgentApiError(429, 'AGENT_AUTH_BUSY', 'Agent verification is busy. Retry after 60 seconds.');
      }
      authenticating++;
      try { res.locals.principal = await authenticate(req.headers.authorization); }
      finally { authenticating--; }
      if (Object.keys(req.query).some(key => /token|api.?key|authorization/i.test(key))) {
        throw new AgentApiError(400, 'INVALID_QUERY', 'Credentials are only accepted in the Authorization header.');
      }
      next();
    } catch (error) { next(error); }
  });

  router.use((req, res, next) => {
    const id = (res.locals.principal as AgentPrincipal).id;
    const now = clock();
    let bucket = buckets.get(id);
    if (!bucket) {
      bucket = { start: now, reads: 0, writes: 0, active: 0, mcp: 0 };
      buckets.set(id, bucket);
    }
    if (now - bucket.start >= 60_000) {
      bucket.start = now; bucket.reads = 0; bucket.writes = 0; bucket.mcp = 0;
    }
    const limited = () => {
      res.setHeader('Retry-After', '60');
      throw new AgentApiError(429, 'AGENT_RATE_LIMITED', 'Agent request budget exceeded. Retry after 60 seconds.');
    };
    const charge = (method: string) => {
      const read = method === 'GET' || method === 'HEAD';
      const kind = read ? 'reads' : 'writes';
      if (bucket![kind] >= (read ? 60 : 10)) limited();
      bucket![kind]++;
    };
    if (bucket.active >= 2 || active >= 8) limited();
    if (res.locals.mcpTransport) {
      // Bound even malformed envelopes before parsing. Charge valid calls by
      // their actual operation, since every MCP request arrives as a POST.
      if (bucket.mcp >= 70) limited();
      bucket.mcp++;
      res.locals.chargeMcp = charge;
    } else {
      charge(req.method);
    }
    bucket.active++; active++;
    let released = false;
    res.locals.release = () => {
      if (released) return;
      released = true; bucket!.active--; active--;
    };
    const releaseIdle = () => { if (!res.locals.inFlight) res.locals.release(); };
    res.once('finish', releaseIdle);
    res.once('close', releaseIdle);
    next();
  });

  router.post('/mcp', readMcp, dispatchMcp);
  const reply = (res: express.Response, result: unknown, status = 200) => {
    const payload = { requestId: res.locals.requestId, ...result as object };
    if (res.locals.mcp) return mcpResult(res, payload);
    res.status(status).json(payload);
  };
  const principal = (res: express.Response) => res.locals.principal as AgentPrincipal;
  const perform = async (res: express.Response, action: () => Promise<any>, created = false) => {
    res.locals.inFlight = true;
    try {
      const result = await action();
      reply(res, result, created && !result.replayed ? 201 : 200);
    } finally {
      res.locals.inFlight = false;
      res.locals.release();
    }
  };
  const key = (req: express.Request): string => {
    const occurrences = req.rawHeaders.filter((_, index) => index % 2 === 0)
      .filter(name => name.toLowerCase() === 'idempotency-key').length;
    const value = req.headers['idempotency-key'];
    if (occurrences !== 1 || typeof value !== 'string' || !/^[A-Za-z0-9_-]{16,128}$/.test(value)) {
      throw new AgentApiError(400, 'IDEMPOTENCY_KEY_REQUIRED', 'Use one Idempotency-Key header with 16–128 letters, digits, underscores or hyphens.');
    }
    return value;
  };

  const uploadImage = createAgentImages(options.imgBBKey, options.imageFetcher, clock);
  const readImage = express.raw({ type: () => true, limit: imageLimit, inflate: false });
  let uploads = 0;
  for (const [path, receipt] of [
    ['/me/expenses/receipt-upload', true],
    ['/course-sessions/:id/photo-upload', false],
  ] as const) {
    router.post(path, async (req, res) =>
      perform(
        res,
        async () => {
          const user = principal(res);
          requireAgentScope(user, receipt ? 'expenses:write' : 'progress:write');
          if (!user.ownerId)
            throw new AgentApiError(403, 'PERSONAL_KEY_REQUIRED', 'Use a personal Portal Agent key.');
          if (req.get('X-Confirm-ImgBB') !== 'public')
            throw new AgentApiError(
              400,
              'IMGBB_CONSENT_REQUIRED',
              'Confirm public hosting with the user before uploading.',
            );
          const requestKey = key(req);
          const tutorId = req.query.tutorId,
            sessionId = 'id' in req.params ? String(req.params.id) : '';
          if (
            receipt
              ? Object.keys(req.query).length !== 0
              : Object.keys(req.query).length !== 1 || typeof tutorId !== 'string' || !tutorId
          )
            throw new AgentApiError(
              400,
              'INVALID_UPLOAD_QUERY',
              'Specify the lesson and assigned tutor for course images only.',
            );
          const mime = req.get('Content-Type') ?? '';
          if (!formats.has(mime) || req.get('Content-Encoding'))
            throw new AgentApiError(
              415,
              'INVALID_IMAGE_TYPE',
              'Send raw JPEG, PNG or WebP bytes without compression.',
            );
          if (uploads >= 2) throw new AgentApiError(429, 'UPLOAD_BUSY', 'Too many concurrent image uploads.');
          uploads++;
          try {
            if (!res.locals.mcp) await new Promise<void>((resolve, reject) => {
              const deadline = setTimeout(() => {
                reject(
                  new AgentApiError(408, 'IMAGE_READ_TIMEOUT', 'Image transfer timed out before upload.'),
                );
                req.destroy();
              }, 30_000).unref();
              readImage(req, res, (error) => {
                clearTimeout(deadline);
                if (!error) return resolve();
                reject(
                  new AgentApiError(
                    error.status === 413 ? 413 : 400,
                    'INVALID_IMAGE_BODY',
                    'Send one image up to 5 MiB.',
                  ),
                );
              });
            });
            return await uploadImage({
              bytes: req.body,
              mime,
              agentId: user.id,
              ownerId: user.ownerId,
              key: requestKey,
              operation: JSON.stringify([path, sessionId, tutorId]),
              disconnected: () => req.aborted || res.destroyed,
              authorize: receipt
                ? () => createAgentExpenses(options.database, user).authorizeReceiptUpload()
                : () => createAgentWrites(options.database, user).authorizePhotoUpload(sessionId, tutorId),
            });
          } finally {
            uploads--;
          }
        },
        true,
      ),
    );
  }
  router.use(express.json({ limit: '64kb', strict: true }));

  router.get('/me', (_req, res) => reply(res, { agent: principal(res), apiVersion: '1', comment: AGENT_COMMENT,
    roleSummary: agentRoleSummary(principal(res).ownerRole),
    operations: agentDiscovery(principal(res)).operations,
    limits: { readsPerMinute: 60, writesPerMinute: 10, concurrentRequests: 2 }, serverTime: new Date(clock()).toISOString() }));
  router.get('/openapi.json', (_req, res) => {
    const schema = agentDiscovery(principal(res)).schema;
    if (res.locals.mcp) return mcpResult(res, schema);
    res.json(schema);
  });
  for (const [path, method] of Object.entries({
    '/branches': 'branches', '/users': 'users', '/inventory': 'inventory',
    '/course-sessions': 'courseSessions', '/attendance': 'attendance',
    '/shifts': 'shifts', '/requests': 'requests',
  } as const)) {
    router.get(path, async (req, res) => {
      const data = createAgentData(options.database, principal(res));
      await perform(res, () => data[method](req.query));
    });
  }
  const db = options.database;
  for (const [path, { get }] of Object.entries(dailyReportPaths)) {
    router.get(path, async (req, res) => {
      const owner = principal(res);
      const data = createAgentData(db, owner);
      res.locals.inFlight = true;
      try {
        let pages = 0;
        const report = await buildMasterReport(get.operationId, owner, req.query, (name, params) => {
          if (res.destroyed) throw new AgentApiError(408, 'REPORT_CANCELLED', 'The client disconnected.');
          if (pages++ > 0) res.locals.chargeMcp?.('GET');
          const query = Object.fromEntries(Object.entries(params).map(([k, v]) => [k, String(v)]));
          return name === 'listInventory' ? data.inventory(query) : data.shifts(query);
        });
        if (res.locals.mcp) mcpReply(res, report);
        else res.status(200).json({ requestId: res.locals.requestId, ...report });
      } finally {
        res.locals.inFlight = false;
        res.locals.release();
      }
    });
  }
  router.get('/me/stock-ledger', (req, res) => perform(res, () => readStockLedger(db, principal(res), req.query)));
  router.get('/master/stock-ledger', (req, res) => perform(res, () => readMasterStockLedger(db, principal(res), req.query)));
  router.post('/master/stock/plan', (req, res) => {
    if (Object.keys(req.query).length) throw new AgentApiError(400, 'INVALID_QUERY', 'Supply the stock plan in the request body.');
    return perform(res, () => createAgentMasterStock(db, principal(res)).plan(req.body));
  });
  router.post('/master/stock/apply', (req, res) => {
    if (Object.keys(req.query).length) throw new AgentApiError(400, 'INVALID_QUERY', 'Supply the confirmed stock change in the request body.');
    return perform(res, () => createAgentMasterStock(db, principal(res)).apply(req.body, key(req)));
  });
  router.post('/master/stock/transfer-plan', (req, res) => {
    if (Object.keys(req.query).length) throw new AgentApiError(400, 'INVALID_QUERY', 'Supply the stock transfer plan in the request body.');
    return perform(res, () => createAgentLogistics(db, principal(res)).previewStockTransfer(req.body));
  });
  router.post('/master/stock/transfer-apply', (req, res) => {
    if (Object.keys(req.query).length) throw new AgentApiError(400, 'INVALID_QUERY', 'Supply the confirmed stock transfer in the request body.');
    return perform(res, () => createAgentLogistics(db, principal(res)).applyStockTransfer(req.body, key(req)));
  });
  router.get('/master/competitions', (req, res) => perform(res, () => createAgentCompetitions(db, principal(res)).masterListRegistrations(req.query)));
  router.put('/master/competitions/decision', (req, res) => {
    if (Object.keys(req.query).length) throw new AgentApiError(400, 'INVALID_QUERY', 'Specify the exact decision in the request body.');
    return perform(res, () => createAgentCompetitions(db, principal(res)).masterDecideRegistration(req.body, key(req)));
  });
  const courseManagement = (res: express.Response) =>
    createAgentCourseManagement(db, principal(res), options.signingSecret, clock);
  router.get('/master/courses', (req, res) => perform(res, () => courseManagement(res).courses(req.query)));
  router.get('/master/course-tutors', (req, res) => perform(res, () => courseManagement(res).staff(req.query)));
  router.post('/master/courses/plan', (req, res) => {
    if (Object.keys(req.query).length) throw new AgentApiError(400, 'INVALID_QUERY', 'Provide the plan in the body.');
    return perform(res, () => courseManagement(res).plan(req.body, key(req)));
  });
  router.put('/master/courses/leave', (req, res) => {
    if (Object.keys(req.query).length) throw new AgentApiError(400, 'INVALID_QUERY', 'Supply the confirmed leave request in the body.');
    return perform(res, () => requestCourseLeave(db, principal(res), req.body));
  });
  router.put('/master/courses/apply', (req, res) => {
    if (Object.keys(req.query).length) throw new AgentApiError(400, 'INVALID_QUERY', 'Provide the confirmed plan in the body.');
    return perform(res, () => courseManagement(res).apply(req.body));
  });
  for (const kind of reviewKinds) {
    router.get('/master/' + kind, async (req, res) => {
      await perform(res, () => createMasterReview(db, principal(res), kind).list(req.query));
    });
    router.put('/master/' + kind + '/decision', async (req, res) => {
      if (Object.keys(req.query).length) throw new AgentApiError(400, 'INVALID_QUERY', 'Specify the exact decision in the request body.');
      const idempotencyKey = kind === 'applications' && isApplicationCompletionAction(req.body?.decision?.action)
        ? key(req) : undefined;
      await perform(res, () => createMasterReview(db, principal(res), kind).decide(req.body, idempotencyKey));
    });
  }
  const personalReads = {
    '/me/course-sessions': (owner: AgentPrincipal) => createAgentSelfSchedule(db, owner).lessons,
    '/me/shifts': (owner: AgentPrincipal) => createAgentSelfSchedule(db, owner).shifts,
    '/me/expenses': (owner: AgentPrincipal) => createAgentExpenses(db, owner).expenses,
    '/part-catalog': (owner: AgentPrincipal) => (query: express.Request['query']) => listCatalogue(db, owner, 'requests:read', query, 'Part'),
    '/account-catalog': (owner: AgentPrincipal) => createAgentAccounts(db, owner).catalog,
    '/account-requests': (owner: AgentPrincipal) => createAgentAccounts(db, owner).accounts,
    '/certificate-catalog': (owner: AgentPrincipal) => createAgentCertificates(db, owner).catalog,
    '/certificate-applications': (owner: AgentPrincipal) => createAgentCertificates(db, owner).list,
    '/exams/catalog': (owner: AgentPrincipal) => createAgentExams(db, owner).catalog,
    '/exams/tquk-courses': (owner: AgentPrincipal) => createAgentExams(db, owner).tqukCourses,
    '/exams/dates': (owner: AgentPrincipal) => createAgentExams(db, owner).dates,
    '/exams/applications': (owner: AgentPrincipal) => createAgentExams(db, owner).applications,
    '/distributions': (owner: AgentPrincipal) => createAgentLogistics(db, owner).listDistributions,
    '/competitions': (owner: AgentPrincipal) => createAgentCompetitions(db, owner).listCompetitions,
    '/competition-registrations': (owner: AgentPrincipal) => createAgentCompetitions(db, owner).listRegistrations,
    '/demo-assets': (owner: AgentPrincipal) => createAgentDemoAssets(db, owner).listAssets,
    '/demo-assets/logs': (owner: AgentPrincipal) => createAgentDemoAssets(db, owner).listLogs,
  };
  for (const [path, read] of Object.entries(personalReads)) {
    router.get(path, async (req, res) => perform(res, () => read(principal(res))(req.query)));
  }
  router.get('/me/expenses/:id/pdf', async (req,res)=>{
    if(req.method!=='GET')throw new AgentApiError(405,'METHOD_NOT_ALLOWED','Use GET to download a claim PDF.');
    if(Object.keys(req.query).length)throw new AgentApiError(400,'INVALID_QUERY','No query parameters are accepted.');
    res.locals.inFlight=true;
    try {
      const expense=await createAgentExpenses(db,principal(res)).printExpense(req.params.id,key(req));
      const result=await (options.renderVoucher ?? renderAgentVoucher)(expense);
      if (res.locals.mcp) return mcpVoucher(res, expense.claimNumber, result.bytes, result.embedded);
      res.setHeader('Content-Disposition',`attachment; filename="ICanCode_${expense.claimNumber}.pdf"`);
      res.setHeader('X-Receipt-Image',result.embedded?'embedded':'unavailable');
      res.setHeader('Referrer-Policy','no-referrer');
      res.setHeader('X-Robots-Tag','noindex, noarchive');
      res.setHeader('Content-Type','application/pdf');
      res.setHeader('Content-Length',result.bytes.length);
      res.end(result.bytes);
    } finally {
      res.locals.inFlight=false;
      res.locals.release();
    }
  });
  const submissions = {
    '/me/shifts': (owner: AgentPrincipal) => createAgentSelfSchedule(db, owner).submitShift,
    '/me/expenses': (owner: AgentPrincipal) => createAgentExpenses(db, owner).submitExpense,
    '/part-requests': (owner: AgentPrincipal) => (body: unknown, key: string) => submitPartRequest(db, owner, body, key),
    '/account-requests': (owner: AgentPrincipal) => createAgentAccounts(db, owner).submitAccountRequest,
    '/certificate-applications': (owner: AgentPrincipal) => createAgentCertificates(db, owner).submit,
    '/exams/applications': (owner: AgentPrincipal) => createAgentExams(db, owner).submit,
    '/sales': (owner: AgentPrincipal) => createAgentLogistics(db, owner).recordMaterialSale,
    '/competition-registrations': (owner: AgentPrincipal) => createAgentCompetitions(db, owner).submitRegistration,
  };
  for (const [path, submit] of Object.entries(submissions)) {
    router.post(path, async (req, res) => perform(res, () => submit(principal(res))(req.body, key(req)), true));
  }
  router.post('/me/course-sessions/:id/leave', async (req, res) => {
    if (Object.keys(req.query).length) throw new AgentApiError(400, 'INVALID_QUERY', 'No query parameters are accepted.');
    await perform(res, () => createAgentStaffWorkflows(db, principal(res)).requestMyLessonLeave(String(req.params.id), req.body, key(req)));
  });
  router.post('/me/shifts/:id/withdraw', async (req, res) => {
    if (Object.keys(req.query).length) throw new AgentApiError(400, 'INVALID_QUERY', 'No query parameters are accepted.');
    await perform(res, () => createAgentStaffWorkflows(db, principal(res)).withdrawMyPendingShift(String(req.params.id), req.body, key(req)));
  });
  router.put('/shifts/:id/review', async (req, res) => {
    if (Object.keys(req.query).length) throw new AgentApiError(400, 'INVALID_QUERY', 'No query parameters are accepted.');
    await perform(res, () => createAgentStaffWorkflows(db, principal(res)).reviewBranchShift(String(req.params.id), req.body, key(req)));
  });
  router.put('/hq/applications/:id/decision', async (req, res) => {
    if (Object.keys(req.query).length) throw new AgentApiError(400, 'INVALID_QUERY', 'No query parameters are accepted.');
    await perform(res, () => createAgentStaffWorkflows(db, principal(res)).reviewHeadOfficeApplication(String(req.params.id), req.body, key(req)));
  });
  router.post('/distributions/:id/confirm', async (req, res) => {
    if (Object.keys(req.query).length) throw new AgentApiError(400, 'INVALID_QUERY', 'No query parameters are accepted.');
    await perform(res, () => createAgentLogistics(db, principal(res)).confirmDistributionHandover(String(req.params.id), req.body, key(req)));
  });
  router.post('/demo-assets/:id/checkout', async (req, res) => {
    if (Object.keys(req.query).length) throw new AgentApiError(400, 'INVALID_QUERY', 'No query parameters are accepted.');
    await perform(res, () => createAgentDemoAssets(db, principal(res)).checkoutAsset(String(req.params.id), req.body, key(req)));
  });
  router.post('/demo-assets/:id/return', async (req, res) => {
    if (Object.keys(req.query).length) throw new AgentApiError(400, 'INVALID_QUERY', 'No query parameters are accepted.');
    await perform(res, () => createAgentDemoAssets(db, principal(res)).returnAsset(String(req.params.id), req.body, key(req)));
  });
  router.put('/me/course-sessions/:id/check-in', async (req, res) => {
    await perform(res, () => createAgentAttendance(db, principal(res)).checkInLesson(String(req.params.id), req.body));
  });
  router.put('/exams/applications/:id/exam-date', async (req, res) => {
    await perform(res, () => createAgentExams(db, principal(res)).signup(String(req.params.id), req.body));
  });
  router.post('/shifts', async (req, res) => {
    await perform(res, () => createAgentWrites(options.database, principal(res)).submitShift(req.body, key(req)), true);
  });
  router.post('/material-requests', async (req, res) => {
    await perform(res, () => createAgentWrites(options.database, principal(res)).createMaterialRequest(req.body, key(req)), true);
  });
  router.put('/course-sessions/:id/progress', async (req, res) => {
    await perform(res, () => createAgentWrites(options.database, principal(res)).updateProgress(String(req.params.id), req.body));
  });
  router.use((_req, _res, next) => next(new AgentApiError(404, 'AGENT_ENDPOINT_NOT_FOUND', 'Unknown Agent API endpoint or method.')));
  router.use((error: any, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    const known = error instanceof AgentApiError;
    const status = known ? error.status : error.type === 'entity.too.large' ? 413 : error instanceof SyntaxError ? 400 : 503;
    const code = known ? error.code : status === 413 ? 'BODY_TOO_LARGE' : status === 400 ? 'INVALID_JSON' : 'AGENT_UNAVAILABLE';
    if (status === 401) res.setHeader('WWW-Authenticate', 'Bearer realm="ICC Agent API"');
    const payload = { requestId: res.locals.requestId, error: { code,
      message: known ? error.message : status === 413 ? 'Request body exceeds 64 KB.' : status === 400 ? 'Invalid JSON body.' : 'Request could not be confirmed. Retry reads later; reconcile writes before retrying.' } };
    if (res.locals.mcp?.tool && code !== 'AGENT_RATE_LIMITED') {
      res.locals.toolStatus = status;
      return mcpResult(res, { status, ...payload }, true);
    }
    if (res.locals.mcpTransport) {
      res.status(status).json({
        jsonrpc: '2.0', id: res.locals.mcp?.id ?? null,
        error: { code: -32000, message: payload.error.message, data: { code, requestId: payload.requestId } },
      });
      return;
    }
    res.status(status).json(payload);
  });
  return router;
}
