import { createHash } from 'node:crypto';
import type { Request, Response } from 'express';
import { AgentApiError, type AgentDatabase } from './agentTypes';
import { portalBusinessColumns } from './portalBusinessColumns';
import { redactStaffRow } from './portalStaffRedaction';
import type { PortalAuthentication, SafePortalUser } from './portalAuth';

type Viewer = Pick<SafePortalUser, 'role' | 'branchId' | 'id' | 'username'> & { tutorId?: string | null };
type Ticket = { token: string; user: Viewer; expires: number };
const hash = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex');
const invalid = (): never => {
  throw new AgentApiError(400, 'INVALID_DATA_QUERY', '不支援這項查詢，請重新整理。');
};
const forbidden = (): never => {
  throw new AgentApiError(403, 'DATA_DENIED', '帳戶無權執行這項操作。');
};
const unavailable = (): never => {
  throw new AgentApiError(503, 'DATA_UNCONFIRMED', '無法確認操作結果，請先重新讀取核對。');
};
const cleanStrings = (s: string) => s.split(',').map((x) => x.replace(/^"([A-Za-z_]\w*)"$/, '$1'));
const writes = new Set(['POST', 'PATCH', 'DELETE']);
const protectedFields = /rate|subsidy|assistant_tutors|salary|payment_account_info|payme_qr_url|master_payment_proof_url/;
const appSummary = ['id', 'status', 'fromBranchId', 'toBranchId', 'type', 'createdAt'];
function visibleField(table: string, field: string, user: Viewer) {
  if (user.role === 'master' || user.role === 'admin') return true;
  if (table === 'applications') return appSummary.includes(field);
  if (table === 'distribution_records') return field !== 'account_user' && field !== 'account_pass';
  return true;
}
// Never pass through arbitrary PostgREST projections, profiles, computed fields,
// aliases, embedded relations, response formats, preferences or destinations.
export function checkBusinessQuery(
  table: string,
  method: string,
  q: URLSearchParams,
  prefer: string,
  user: Viewer,
) {
  const cols = portalBusinessColumns.get(table);
  if (!cols || !['GET', 'HEAD', ...writes].includes(method) || q.toString().length > 32768) return invalid();
  const allowed = (field: string) => cols.includes(field);
  const canFilter = (field: string) =>
    allowed(field) &&
    visibleField(table, field, user) &&
    (user.role === 'master' || !protectedFields.test(field));
  const selection = q.get('select') ?? '*';
  const fields = selection === '*' ? cols : cleanStrings(selection);
  if (!fields.length || fields.some((f) => !allowed(f))) return invalid();
  const course = table === 'school_course_sessions' || table === 'school_courses';
  for (const [key, val] of q.entries()) {
    if (
      ['order', 'on_conflict', 'offset', 'limit', 'select', 'columns'].includes(key) &&
      q.getAll(key).length !== 1
    )
      return invalid();
    if (key === 'select') continue;
    if (key === 'order') {
      if (
        val.split(',').some((x) => {
          const m = /^([a-zA-Z_]\w*)(?:\.(?:asc|desc))?(?:\.nulls(?:first|last))?$/.exec(x);
          return !m || !canFilter(m[1]);
        })
      )
        return invalid();
    } else if (key === 'offset' || key === 'limit') {
      if (!/^\d{1,8}$/.test(val) || +val > (key === 'offset' ? 1000000 : 10000)) return invalid();
    } else if (key === 'columns' || key === 'on_conflict') {
      if (method !== 'POST' || cleanStrings(val).some((f) => !allowed(f))) return invalid();
    } else if (!canFilter(key) || !/^(eq|neq|is|in|gt|gte|lt|lte|like|ilike|not\.is)\./.test(val))
      return invalid();
  }
  if ((method === 'PATCH' || method === 'DELETE') && ![...q.keys()].some(allowed)) return invalid();
  const prefs = prefer
    .split(',')
    .map((x) => x.trim())
    .filter(Boolean);
  if (
    prefs.some(
      (x) =>
        !/^(count=(exact|planned|estimated)|return=(minimal|representation)|resolution=(merge-duplicates|ignore-duplicates)|missing=default)$/.test(
          x,
        ),
    )
  )
    return invalid();
  if (
    table === 'stock_movements' &&
    !['master', 'admin'].includes(user.role) &&
    (method !== 'POST' || q.has('on_conflict') || prefs.some((x) => x.startsWith('resolution=')))
  )
    return forbidden();
  const wantsRows = !writes.has(method) || prefs.includes('return=representation');
  const outgoing = prefs.filter((x) => !x.startsWith('return='));
  if (writes.has(method)) outgoing.push('return=representation');
  // Always have sufficient context to redact the other tutor's rates.
  const selected = (course || table === 'expense_claims' ? cols : fields).filter((field) => visibleField(table, field, user));
  if (!selected.length) return forbidden();
  q.set('select', selected.join(','));
  return { fields, wantsRows, prefer: outgoing.join(',') };
}

export function createPortalBusiness(options: {
  db: AgentDatabase;
  url: string;
  publicKey: string;
  authenticate: (cookie: string) => Promise<PortalAuthentication>;
  fetcher?: typeof fetch;
}) {
  // Service credentials are exclusively for minting a ticket. Business REST
  // never runs as service_role and never receives a browser Authorization header.
  const cache = new Map<string, Ticket>(),
    pending = new Map<string, Promise<Ticket>>();
  async function issue(cookie: string): Promise<Ticket> {
    const auth = await options.authenticate(cookie);
    if (auth.requiresPasswordChange)
      throw new AgentApiError(403, 'PASSWORD_CHANGE_REQUIRED', '請先更改預設密碼。');
    const { id, role, branchId, username, tutor_id } = auth.user;
    const expires = Math.min(Date.now() + 45000, auth.sessionExpiry ?? 0);
    if (expires <= Date.now()) return forbidden();
    const result = await options.db
      .rpc?.('portal_issue_ticket', {
        p_id: id,
        p_role: role,
        p_branch: branchId,
        p_password_digest: hash(auth.rawUser.password),
        p_expires: new Date(expires).toISOString(),
      })
      .abortSignal(AbortSignal.timeout(7000));
    if (!result || result.error || typeof result.data !== 'string' || !/^[a-f0-9]{64}$/.test(result.data))
      return unavailable();
    return { user: { id, role, branchId, username, tutorId: tutor_id ?? null }, token: result.data, expires };
  }
  async function ticket(cookie: string) {
    const digest = hash(cookie),
      found = cache.get(digest);
    if (found && found.expires > Date.now() + 7000) return found;
    let task = pending.get(digest);
    if (!task) {
      task = issue(cookie)
        .then((result) => {
          if (cache.size >= 2000) cache.clear();
          cache.set(digest, result);
          return result;
        })
        .finally(() => pending.delete(digest));
      pending.set(digest, task);
    }
    return task;
  }
  function invalidate(cookie: string) {
    cache.delete(hash(cookie));
  }
  function invalidateUser(userId: string) {
    for (const [key, entry] of cache) {
      if (entry.user.id === userId) cache.delete(key);
    }
  }
  async function handle(req: Request, res: Response, table: string, cookie: string): Promise<void> {
    if (!options.publicKey.startsWith('sb_publishable_')) {
      const jwt = options.publicKey.split('.');
      if (jwt.length !== 3 || JSON.parse(Buffer.from(jwt[1], 'base64url').toString()).role !== 'anon')
        return unavailable();
    }
    const { user, token } = await ticket(cookie);
    const q = new URL(req.originalUrl, 'https://portal.invalid').searchParams;
    const plan = checkBusinessQuery(table, req.method, q, req.get('prefer') ?? '', user);
    const headers = new Headers({
      apikey: options.publicKey,
      'x-icc-ticket': token,
      accept: 'application/json',
    });
    if (plan.prefer) headers.set('Prefer', plan.prefer);
    const range = req.get('range');
    if (range) {
      if (!/^\d{1,8}-\d{0,8}$/.test(range)) return invalid();
      headers.set('Range', range);
      headers.set('Range-Unit', 'items');
    }
    let body: string | undefined;
    if (req.method === 'POST' || req.method === 'PATCH') {
      const records = Array.isArray(req.body) ? req.body : [req.body],
        cols = portalBusinessColumns.get(table)!;
      if (
        !records.length ||
        records.length > 10000 ||
        records.some(
          (row) =>
            !row ||
            typeof row !== 'object' ||
            Array.isArray(row) ||
            Object.keys(row).some((key) => !cols.includes(key)),
        )
      )
        return invalid();
      body = JSON.stringify(req.body);
      headers.set('Content-Type', 'application/json');
    }
    const upstream = await (options.fetcher ?? fetch)(new URL('/rest/v1/' + table + '?' + q, options.url), {
      method: req.method,
      headers,
      body,
      redirect: 'error',
      cache: 'no-store',
      signal: AbortSignal.timeout(20000),
    });
    if (!upstream.ok) {
      const err = (await upstream.json().catch(() => null)) as any;
      if (err?.code === '42501' || [401, 403].includes(upstream.status)) {
        // Safe, PII-free diagnostic log for server operators; never returned to the browser.
        console.warn(
          '[portal-data-denied]',
          JSON.stringify({
            table,
            method: req.method,
            role: user.role,
            branchId: user.branchId,
            status: upstream.status,
            pgCode: typeof err?.code === 'string' ? err.code : null,
            pgMessage: typeof err?.message === 'string' ? err.message.slice(0, 140) : null,
          }),
        );
        invalidate(cookie);
        return forbidden();
      }
      if (upstream.status >= 500) return unavailable();
      const code = /^(?:PGRST\d{3}|[A-Z0-9]{5})$/.test(err?.code) ? err.code : 'DATA_REJECTED';
      throw new AgentApiError(upstream.status, code, '操作遭拒或資料已有變更，請重新讀取核對。');
    }
    const contentRange = upstream.headers.get('content-range');
    if (contentRange) res.setHeader('Content-Range', contentRange);
    if (req.method === 'HEAD') {
      res.type('json').status(upstream.status).end();
      return;
    }
    const rows = await upstream.json();
    if (!Array.isArray(rows)) return unavailable();
    if (writes.has(req.method) && !rows.length && !plan.prefer.includes('ignore-duplicates'))
      throw new AgentApiError(409, 'DATA_NOT_CHANGED', '沒有可修改的紀錄，請重新核對權限及版本。');
    if (!plan.wantsRows) {
      res.status(204).end();
      return;
    }
    const output = rows.map((row) => {
      const safe = redactStaffRow(table, row, user);
      if (table === 'applications' && !visibleField(table, 'items', user)) safe.items = [];
      if (table === 'distribution_records' && !visibleField(table, 'account_pass', user)) {
        delete safe.account_pass;
        delete safe.account_user;
      }
      return Object.fromEntries(plan.fields.filter((k) => Object.hasOwn(safe, k)).map((k) => [k, safe[k]]));
    });
    if (req.get('accept')?.includes('application/vnd.pgrst.object+json')) {
      if (output.length !== 1) {
        res
          .status(406)
          .json({
            code: 'PGRST116',
            message: '預期一筆資料。',
            details: 'The result contains ' + output.length + ' rows',
          });
        return;
      }
      res.json(output[0]);
      return;
    }
    res.status(upstream.status).json(output);
  }
  return { handle, invalidate, invalidateUser };
}
