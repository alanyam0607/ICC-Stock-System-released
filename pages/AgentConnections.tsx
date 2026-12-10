import React, { useEffect, useRef, useState } from 'react';
import {
  Bot,
  KeyRound,
  ShieldCheck,
  RefreshCw,
  Plus,
  Copy,
  Download,
  X,
  AlertCircle,
  Check,
  Loader2,
  SlidersHorizontal,
  ArrowRight,
  BookOpen,
  LockKeyhole,
  Plug,
  AlertTriangle,
  Wrench,
} from 'lucide-react';
import { AGENT_SCOPES, reviewReadScope, type AgentScope } from '../lib/agentTypes';
import { AGENT_COMMENT, agentRoleSummary } from '../lib/agentGuide';
import type { User } from '../types';

type KeyRecord = {
  id: string;
  label: string;
  scopes: AgentScope[];
  createdAt: string;
  expiresAt: string;
  revokedAt?: string | null;
  revoked?: boolean;
  status?: string;
  version?: string;
};
type PermissionDraft = { baseline: KeyRecord; scopes: AgentScope[]; confirming: boolean; requiresReload: boolean };
type AccessSession = {
  sessionToken: string;
  expiresAt: string;
  availableScopes: AgentScope[];
  user: { id: string; name: string; role: string };
};
type CreatedKey = { key: KeyRecord; token: string };
type Props = { user: User; notify: (message: string, type: 'success' | 'error' | 'info') => void };
const MANAGEMENT_URL = '/api/agent-access/v1';
const scopeNames: Record<AgentScope, string> = {
  'courses-manage:read': '全校到校課程、可指派導師及課酬',
  'courses-manage:write': '新增及修改到校課程、安排導師與助教',
  'course-leave:write': '代到校導師或助教請假',
  'accounts:read': '編程帳號申請',
  'accounts:write': '申請編程帳號',
  'certificates:read': '證書申請',
  'certificates:write': '申請證書',
  'exams:read': '考試、TQUK 登記與考期',
  'exams:write': '申請考試、登記 TQUK 及選考期',
  'applications-review:read': '全校分校申請及待批清單',
  'applications-review:write': '批核分校申請及 TQUK 訂單、確認收款、填入帳密、派發帳號／證書／考試及物料零件發貨',
  'expenses-review:read': '全校報銷及單據',
  'expenses-review:write': '批准或拒絕全校報銷（影響薪資）',
  'shifts-review:read': '全校報更及更表',
  'shifts-review:write': '批准或拒絕全校報更',
  'competitions-review:read': '全校比賽報名及待批清單',
  'competitions-review:write': '批核全校比賽報名及確認收款',
  'parts:write': '提交待批零件申請',
  'expenses:read': '本人報銷紀錄',
  'expenses:write': '提交本人待批報銷及上傳單據圖片',
  'course-checkin:write': '填寫本人到校課堂簽到',
  'my-course-leave:write': '提交本人獲派到校課堂請假申請',
  'directory:read': '帳戶及分校',
  'inventory:read': '教材及庫存',
  'stock-ledger:read': '本分校庫存流水帳',
  'stock-ledger-all:read': '全校分校及倉庫庫存流水帳',
  'stock-restock:write': '入貨（指定分校或倉庫）',
  'stock-adjust:write': '調整庫存（指定分校或倉庫）',
  'stock-transfer:write': '跨分校／倉庫庫存調配',
  'sales:write': '記錄本分校教材銷售及建立待派發紀錄',
  'distributions:read': '本分校學員待派發／已派發清單',
  'distributions:write': '確認本分校學員領取教材／帳號／證書／考試',
  'competitions:read': '比賽清單及本分校報名紀錄',
  'competitions:write': '為本分校學員提交比賽報名',
  'demo-assets:read': '本分校示範教具與手提電腦及借還紀錄',
  'demo-assets:write': '登記本分校示範教具與手提電腦借出／歸還',
  'courses:read': '課堂及進度',
  'attendance:read': '打卡紀錄',
  'shifts:read': '報更紀錄',
  'requests:read': '申請紀錄',
  'progress:write': '更新教學進度及上傳課堂圖片',
  'shifts:write': '提交待批報更及撤回本人待審報更',
  'branch-shifts:write': '批核或拒絕本分校（及共用員工池）報更',
  'requests:write': '提交待批物料申請',
  'hq-applications:write': '批核及確認總校內部申請收款',
};
const panel = 'liquid-glass rounded-3xl border border-white/70 bg-white/85 shadow-sm backdrop-blur-xl dark:border-dark-border dark:bg-dark-card/90';
const inputClass =
  'min-h-[44px] w-full rounded-xl border border-gray-200 dark:border-dark-border bg-white/95 dark:bg-dark-bg px-3.5 py-2 text-sm text-gray-900 dark:text-gray-100 focus:outline-none focus:ring-2 focus:ring-brand-blue/40 focus:border-brand-blue disabled:opacity-60 transition-colors';
const secondaryButton =
  'inline-flex min-h-[44px] items-center justify-center gap-2 rounded-xl border border-gray-200 dark:border-dark-border bg-white/90 dark:bg-dark-bg px-3.5 py-2 text-sm font-bold text-gray-700 dark:text-gray-200 hover:bg-gray-50 hover:border-brand-blue/40 dark:hover:bg-slate-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-blue focus-visible:ring-offset-2 dark:focus-visible:ring-offset-dark-card disabled:opacity-50 transition-all';
const primaryButton =
  'inline-flex min-h-[44px] items-center justify-center gap-2 rounded-xl bg-brand-blue px-4 py-2 text-sm font-bold text-white shadow-sm shadow-brand-blue/20 hover:brightness-95 active:scale-[0.99] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-blue focus-visible:ring-offset-2 dark:focus-visible:ring-offset-dark-card disabled:opacity-50 transition-all';

export class AgentAccessRequestError extends Error {
  constructor(
    message: string,
    public status = 0,
    public stale = false,
  ) {
    super(message);
  }
}

/** Memory-only request lifetime. An old owner, expired session or unmounted page cannot publish a late response. */
export class AgentAccessRequests {
  private generation = 0;
  private controllers = new Set<AbortController>();
  constructor(private fetcher: typeof fetch = (input, init) => globalThis.fetch(input, init)) {}
  get version() {
    return this.generation;
  }
  current(version: number) {
    return version === this.generation;
  }
  invalidate() {
    this.generation++;
    this.controllers.forEach((controller) => controller.abort());
    this.controllers.clear();
  }
  async call(path: string, method: string, body?: object, sessionToken?: string): Promise<any> {
    const version = this.generation,
      controller = new AbortController();
    this.controllers.add(controller);
    const timeout = setTimeout(() => controller.abort(), 20_000);
    try {
      const response = await this.fetcher(`${MANAGEMENT_URL}${path}`, {
        method,
        cache: 'no-store',
        credentials: 'omit',
        redirect: 'error',
        signal: controller.signal,
        headers: {
          Accept: 'application/json',
          ...(body ? { 'Content-Type': 'application/json' } : {}),
          ...(sessionToken ? { Authorization: `Bearer ${sessionToken}` } : {}),
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
      const payload = await response.json().catch(() => null);
      if (!this.current(version)) throw new AgentAccessRequestError('', 0, true);
      if (!response.ok) {
        const message =
          typeof payload?.error?.message === 'string'
            ? payload.error.message.slice(0, 500)
            : '未能完成操作，請稍後再試。';
        throw new AgentAccessRequestError(message, response.status);
      }
      if (!payload || typeof payload !== 'object' || Array.isArray(payload))
        throw new AgentAccessRequestError('服務回應不完整，未能確認結果。');
      return payload;
    } catch (error) {
      if (!this.current(version)) throw new AgentAccessRequestError('', 0, true);
      if (error instanceof AgentAccessRequestError) throw error;
      throw new AgentAccessRequestError('連線中斷或逾時，未能確認操作結果。');
    } finally {
      clearTimeout(timeout);
      this.controllers.delete(controller);
    }
  }
}

function validScopes(value: unknown): value is AgentScope[] {
  return Array.isArray(value) && value.every((scope) => AGENT_SCOPES.includes(scope));
}
export function readAgentKey(value: any): KeyRecord {
  if (
    !value ||
    typeof value.id !== 'string' ||
    !value.id ||
    typeof value.label !== 'string' ||
    !validScopes(value.scopes) ||
    typeof value.createdAt !== 'string' ||
    !Number.isFinite(Date.parse(value.createdAt)) ||
    typeof value.expiresAt !== 'string' ||
    !Number.isFinite(Date.parse(value.expiresAt)) ||
    (value.revokedAt != null &&
      (typeof value.revokedAt !== 'string' || !Number.isFinite(Date.parse(value.revokedAt)))) ||
    (value.version != null && (typeof value.version !== 'string' || !/^[a-f0-9]{64}$/.test(value.version)))
  ) {
    throw new AgentAccessRequestError('連線資料回應不完整，請重新讀取。');
  }
  // Never keep an unexpected secret field from a list response in component state.
  return {
    id: value.id,
    label: value.label,
    scopes: [...new Set<AgentScope>(value.scopes)],
    createdAt: value.createdAt,
    expiresAt: value.expiresAt,
    revokedAt: value.revokedAt,
    revoked: value.revoked === true,
    status: typeof value.status === 'string' ? value.status : undefined,
    ...(value.version ? { version: value.version } : {}),
  };
}
export function agentPermissionDiff(before: AgentScope[], after: AgentScope[]) {
  return {
    added: after.filter((scope) => !before.includes(scope)),
    removed: before.filter((scope) => !after.includes(scope)),
  };
}
export function toggleAgentPermission(
  selected: AgentScope[],
  scope: AgentScope,
  checked: boolean,
  available: AgentScope[],
): AgentScope[] {
  if (checked && !available.includes(scope)) return selected;
  const next = new Set(selected);
  if (checked) {
    next.add(scope);
    const required = reviewReadScope(scope);
    if (required) {
      if (!available.includes(required)) return selected;
      next.add(required);
    }
  } else {
    next.delete(scope);
    for (const write of next) if (reviewReadScope(write) === scope) next.delete(write);
  }
  return AGENT_SCOPES.filter((candidate) => next.has(candidate));
}
const revoked = (key: KeyRecord) => Boolean(key.revoked || key.revokedAt || key.status === 'revoked');
const formatDate = (value: string) =>
  new Intl.DateTimeFormat('zh-HK', {
    timeZone: 'Asia/Hong_Kong',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(new Date(value));

export function PermissionChoices({
  available,
  selected,
  disabled,
  includeWrites = true,
  onChange,
}: {
  available: AgentScope[];
  selected: AgentScope[];
  disabled: boolean;
  includeWrites?: boolean;
  onChange: (value: AgentScope[]) => void;
}) {
  const choices = AGENT_SCOPES.filter((scope) => available.includes(scope) || selected.includes(scope));
  return (
    <div className="space-y-4">
      {[
        { title: '允許讀取', suffix: ':read' },
        ...(includeWrites ? [{ title: '允許寫入或批核', suffix: ':write' }] : []),
      ].map((group) => (
        <fieldset key={group.suffix} className="min-w-0">
          <legend className="mb-2 text-sm font-semibold text-gray-800 dark:text-gray-100">{group.title}</legend>
          <div className="grid gap-2 sm:grid-cols-2">
            {choices
              .filter((scope) => scope.endsWith(group.suffix))
              .map((scope) => {
                const checked = selected.includes(scope),
                  unavailable = !available.includes(scope);
                return (
                  <label
                    key={scope}
                    className={`flex min-h-[48px] cursor-pointer items-start gap-3 rounded-xl border px-3 py-3 text-sm leading-5 ${checked ? 'border-brand-blue/35 bg-brand-blue/5 dark:bg-brand-blue/10' : 'border-gray-200 bg-white dark:border-dark-border dark:bg-dark-bg'}`}
                  >
                    <input
                      type="checkbox"
                      className="mt-0.5 h-4 w-4 shrink-0 accent-brand-blue"
                      checked={checked}
                      disabled={disabled || (unavailable && !checked)}
                      onChange={(event) =>
                        onChange(toggleAgentPermission(selected, scope, event.currentTarget.checked, available))
                      }
                    />
                    <span className="min-w-0 text-gray-800 dark:text-gray-100">
                      {scopeNames[scope]}
                      {scope === 'expenses:write' && (
                        <span className="mt-1 block text-xs leading-5 text-gray-600 dark:text-gray-400">
                          只限本人及所屬分校。上傳前須逐次確認同意公開第三方 ImgBB
                          儲存，先遮蓋單據敏感資料。上傳圖片不代表已提交報銷。提交確認後，Agent 會領取 PDF
                          並私下交回實際檔案，實體報銷須列印交收表及交回正本。
                        </span>
                      )}
                      {scope === 'progress:write' && (
                        <span className="mt-1 block text-xs leading-5 text-gray-600 dark:text-gray-400">
                          沿用現有課堂指派權限。上傳與附相前須確認公開分享，圖片會存於第三方
                          ImgBB，並可經公開課程連結查看。保留既有照片，不會自動簽到。
                        </span>
                      )}
                      {scope === 'stock-restock:write' && (
                        <span className="mt-1 block text-xs leading-5 text-gray-600 dark:text-gray-400">
                          只供
                          Master。填寫正整數新增數量，先預覽變更前後庫存，再明確確認。會同時開啟全校教材及庫存讀取，流水帳仍只限本分校。
                        </span>
                      )}
                      {scope === 'stock-adjust:write' && (
                        <span className="mt-1 block text-xs leading-5 text-gray-600 dark:text-gray-400">
                          只供 Master。填寫調整後的目標庫存，可為
                          0，並說明原因。先預覽再確認，會同時開啟全校教材及庫存讀取，流水帳仍只限本分校。
                        </span>
                      )}
                      {scope === 'stock-ledger:read' && (
                        <span className="mt-1 block text-xs leading-5 text-gray-600 dark:text-gray-400">
                          只供 Master／Admin，獨立讀取本人所屬分校的庫存變動紀錄。Master
                          亦只限本分校，不會調整庫存或新增流水。
                        </span>
                      )}
                      {scope === 'course-leave:write' && (
                        <span className="mt-1 block text-xs leading-5 text-gray-600 dark:text-gray-400">
                          只提交待處理請假，不代表已批准、取消課堂或更換導師。勾選時會同時開啟包含課酬的全校課程讀取權限。
                        </span>
                      )}
                      {unavailable && (
                        <span className="mt-1 block text-xs text-amber-700 dark:text-amber-300">
                          目前身份或分校已不可再授予，請取消此項。
                        </span>
                      )}
                    </span>
                  </label>
                );
              })}
          </div>
        </fieldset>
      ))}
    </div>
  );
}

function PermissionChanges({ diff }: { diff: ReturnType<typeof agentPermissionDiff> }) {
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      {[
        {
          title: '新增權限',
          items: diff.added,
          className: 'border-teal-200 bg-teal-50 dark:border-teal-900 dark:bg-teal-950/30',
        },
        {
          title: '移除權限',
          items: diff.removed,
          className: 'border-rose-200 bg-rose-50 dark:border-rose-900 dark:bg-rose-950/30',
        },
      ].map((group) => (
        <div key={group.title} className={`rounded-xl border p-4 ${group.className}`}>
          <h4 className="text-sm font-bold text-gray-900 dark:text-white">
            {group.title} · {group.items.length}
          </h4>
          {group.items.length ? (
            <ul className="mt-2 space-y-2 text-sm leading-5 text-gray-700 dark:text-gray-200">
              {group.items.map((scope) => (
                <li key={scope}>{scopeNames[scope]}</li>
              ))}
            </ul>
          ) : (
            <p className="mt-2 text-sm text-gray-500 dark:text-gray-400">沒有變更</p>
          )}
        </div>
      ))}
    </div>
  );
}

function AgentConnectionAccount({ user, notify }: Props) {
  const [requests] = useState(() => new AgentAccessRequests());
  const operation = useRef<string | null>(null);
  const [password, setPassword] = useState('');
  const [access, setAccess] = useState<AccessSession | null>(null);
  const [keys, setKeys] = useState<KeyRecord[] | null>(null);
  const [pending, setPending] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [label, setLabel] = useState('');
  const [expiresInDays, setExpiresInDays] = useState<7 | 30 | 90>(30);
  const [mode, setMode] = useState<'read' | 'write'>('read');
  const [selectedReads, setSelectedReads] = useState<AgentScope[]>([]);
  const [selectedWrites, setSelectedWrites] = useState<AgentScope[]>([]);
  const [created, setCreated] = useState<CreatedKey | null>(null);
  const [revokeId, setRevokeId] = useState<string | null>(null);
  const [createUnconfirmed, setCreateUnconfirmed] = useState(false);
  const [permissionDraft, setPermissionDraft] = useState<PermissionDraft | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const apiBase = typeof window === 'undefined' ? '/api/agent/v1' : `${window.location.origin}/api/agent/v1`;
  const mcpUrl = `${apiBase}/mcp`;
  const busy = pending !== null;
  const readScopes = access?.availableScopes.filter((scope) => scope.endsWith(':read')) ?? [];
  const writeScopes = access?.availableScopes.filter((scope) => scope.endsWith(':write')) ?? [];
  const chosenScopes = [
    ...selectedReads.filter((scope) => readScopes.includes(scope)),
    ...(mode === 'write' ? selectedWrites.filter((scope) => writeScopes.includes(scope)) : []),
  ];

  useEffect(
    () => () => {
      requests.invalidate();
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    },
    [requests],
  );
  useEffect(() => {
    if (!access) return;
    const expire = () => {
      requests.invalidate();
      operation.current = null;
      setPending(null);
      setAccess(null);
      setKeys(null);
      setCreated(null);
      setRevokeId(null);
      setPassword('');
      setPermissionDraft(null);
      setError('管理驗證已到期，請重新輸入密碼。已建立的 Agent 連線仍按其到期日運作。');
    };
    const remaining = Date.parse(access.expiresAt) - Date.now();
    if (remaining <= 0) {
      expire();
      return;
    }
    const timer = setTimeout(expire, Math.min(remaining, 2_147_483_647));
    return () => clearTimeout(timer);
  }, [access, requests]);

  async function run(name: string, action: () => Promise<void>) {
    if (operation.current) return;
    operation.current = name;
    setPending(name);
    setError(null);
    const version = requests.version;
    try {
      await action();
    } catch (cause) {
      if (!requests.current(version) || (cause instanceof AgentAccessRequestError && cause.stale)) return;
      if (cause instanceof AgentAccessRequestError && cause.status === 401) {
        requests.invalidate();
        operation.current = null;
        setPending(null);
        setAccess(null);
        setKeys(null);
        setCreated(null);
        setRevokeId(null);
        setPermissionDraft(null);
      }
      setError(cause instanceof Error ? cause.message : '未能完成操作，請稍後再試。');
    } finally {
      if (requests.current(version)) {
        operation.current = null;
        setPending(null);
      }
    }
  }
  async function fetchKeys(session: AccessSession) {
    const result = await requests.call('/keys', 'GET', undefined, session.sessionToken);
    if (!Array.isArray(result.keys)) throw new AgentAccessRequestError('未能讀取連線列表。現有資料未更新。');
    const confirmed = result.keys.map(readAgentKey);
    setKeys(confirmed);
    setCreateUnconfirmed(false);
    return confirmed as KeyRecord[];
  }
  function signIn(event: React.FormEvent) {
    event.preventDefault();
    if (!password) return;
    void run('login', async () => {
      const result = await requests.call('/session', 'POST', { userId: user.id, password });
      if (
        typeof result.sessionToken !== 'string' ||
        !result.sessionToken ||
        !Number.isFinite(Date.parse(result.expiresAt)) ||
        Date.parse(result.expiresAt) <= Date.now() ||
        !validScopes(result.availableScopes) ||
        result.user?.id !== user.id
      ) {
        throw new AgentAccessRequestError('未能確認目前帳戶的管理驗證，請重新登入。');
      }
      const session: AccessSession = {
        sessionToken: result.sessionToken,
        expiresAt: result.expiresAt,
        availableScopes: result.availableScopes,
        user: {
          id: result.user.id,
          name: String(result.user.name || user.username),
          role: String(result.user.role || ''),
        },
      };
      setSelectedReads(
        session.availableScopes.filter((scope) =>
          [
            'directory:read',
            'inventory:read',
            'courses:read',
            'attendance:read',
            'shifts:read',
            'requests:read',
          ].includes(scope),
        ),
      );
      setPassword('');
      setAccess(session);
      setSelectedWrites([]);
      setMode('read');
      setCreated(null);
      setKeys(null);
      await fetchKeys(session);
    });
  }
  function createKey(event: React.FormEvent) {
    event.preventDefault();
    if (!access || !label.trim() || !chosenScopes.length || created || createUnconfirmed || keys === null) return;
    void run('create', async () => {
      let result: any;
      try {
        result = await requests.call(
          '/keys',
          'POST',
          { label: label.trim(), scopes: chosenScopes, expiresInDays },
          access.sessionToken,
        );
      } catch (cause) {
        if (
          cause instanceof AgentAccessRequestError &&
          !cause.stale &&
          (cause.status === 0 || cause.status >= 500)
        )
          setCreateUnconfirmed(true);
        throw cause;
      }
      let confirmedKey: KeyRecord;
      try {
        confirmedKey = readAgentKey(result.key);
      } catch (cause) {
        setCreateUnconfirmed(true);
        throw cause;
      }
      if (typeof result.token !== 'string' || !result.token) {
        setCreateUnconfirmed(true);
        throw new AgentAccessRequestError('建立結果缺少 token，請先重新讀取列表核對。不要重複提交。');
      }
      setCreated({ key: confirmedKey, token: result.token });
      setKeys((previous) => [confirmedKey, ...(previous ?? []).filter((key) => key.id !== confirmedKey.id)]);
      setLabel('');
      setRevokeId(null);
      notify('已建立個人 Agent 連線，請先複製或下載 token。', 'success');
    });
  }
  function revokeKey(record: KeyRecord) {
    if (!access) return;
    void run(`revoke:${record.id}`, async () => {
      const result = await requests.call(
        `/keys/${encodeURIComponent(record.id)}`,
        'DELETE',
        undefined,
        access.sessionToken,
      );
      if (result.revoked !== true) throw new AgentAccessRequestError('未能確認撤銷結果，請重新讀取列表核對。');
      setKeys(
        (previous) => previous?.map((key) => (key.id === record.id ? { ...key, revoked: true } : key)) ?? null,
      );
      if (created?.key.id === record.id) setCreated(null);
      setRevokeId(null);
      notify('已撤銷這條 Agent 連線。', 'success');
    });
  }
  function beginPermissionEdit(record: KeyRecord) {
    if (!access || busy || revoked(record) || Date.parse(record.expiresAt) <= Date.now()) return;
    if (!record.version) {
      setError('請先重新讀取連線，取得最新權限版本後再修改。');
      return;
    }
    setError(null);
    setRevokeId(null);
    setPermissionDraft({ baseline: record, scopes: [...record.scopes], confirming: false, requiresReload: false });
  }
  function refreshPermissionDraft() {
    if (!access || !permissionDraft) return;
    const draft = permissionDraft;
    void run('permissions-refresh', async () => {
      const confirmed = await fetchKeys(access);
      const record = confirmed.find((key) => key.id === draft.baseline.id);
      if (!record?.version || revoked(record) || Date.parse(record.expiresAt) <= Date.now())
        throw new AgentAccessRequestError('這條連線已無法編輯。請核對最新狀態，或建立新連線。');
      // Retain the owner's choices, but require a new diff confirmation against this new baseline.
      setPermissionDraft({ ...draft, baseline: record, confirming: false, requiresReload: false });
      notify('已重新讀取。你的選擇已保留，請再次核對新增及移除的權限。', 'info');
    });
  }
  function savePermissions() {
    if (
      !access ||
      !permissionDraft?.confirming ||
      permissionDraft.requiresReload ||
      !permissionDraft.baseline.version
    )
      return;
    const draft = permissionDraft;
    const current = keys?.find((record) => record.id === draft.baseline.id);
    const diff = agentPermissionDiff(draft.baseline.scopes, draft.scopes);
    if (
      !current ||
      current.version !== draft.baseline.version ||
      revoked(current) ||
      Date.parse(current.expiresAt) <= Date.now() ||
      !draft.scopes.length ||
      draft.scopes.some((scope) => !access.availableScopes.includes(scope)) ||
      (!diff.added.length && !diff.removed.length)
    )
      return;
    void run(`permissions:${draft.baseline.id}`, async () => {
      let result: any;
      try {
        result = await requests.call(
          `/keys/${encodeURIComponent(draft.baseline.id)}/scopes`,
          'PUT',
          { scopes: draft.scopes, expectedVersion: draft.baseline.version },
          access.sessionToken,
        );
        const confirmed = readAgentKey(result.key);
        const unexpected = agentPermissionDiff(draft.scopes, confirmed.scopes);
        if (
          result.confirmed !== true ||
          confirmed.id !== draft.baseline.id ||
          !confirmed.version ||
          revoked(confirmed) ||
          unexpected.added.length ||
          unexpected.removed.length
        )
          throw new AgentAccessRequestError('未能確認權限更新結果。請重新讀取並核對。');
        setKeys((previous) => previous?.map((key) => (key.id === confirmed.id ? confirmed : key)) ?? null);
        setCreated((previous) => (previous?.key.id === confirmed.id ? { ...previous, key: confirmed } : previous));
        setPermissionDraft(null);
        notify('權限已更新。請讓 Agent 重新讀取 tools/list（或 /me 及 /openapi.json）。原 token 不變。', 'success');
      } catch (cause) {
        if (
          cause instanceof AgentAccessRequestError &&
          !cause.stale &&
          (cause.status === 0 || cause.status === 409 || cause.status >= 500)
        ) {
          setPermissionDraft((previous) =>
            previous?.baseline.id === draft.baseline.id
              ? { ...previous, confirming: false, requiresReload: true }
              : previous,
          );
        }
        throw cause;
      }
    });
  }
  async function copy(value: string, keyTag: string) {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedKey(keyTag);
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
      copyTimerRef.current = setTimeout(() => setCopiedKey(null), 2000);
    } catch {
      notify('未能使用剪貼簿，請選取畫面文字手動複製。', 'error');
    }
  }
  function downloadCredential() {
    if (!created) return;
    try {
      const current = keys?.find((key) => key.id === created.key.id) ?? created.key;
      if (revoked(current)) throw new Error('Revoked');
      const blob = new Blob(
        [
          JSON.stringify(
            {
              comment: AGENT_COMMENT,
              baseUrl: apiBase,
              token: created.token,
              expiresAt: current.expiresAt,
              scopes: current.scopes,
              keyId: current.id,
              discovery: { identity: apiBase + '/me', operations: apiBase + '/openapi.json' },
              mcp: {
                url: apiBase + '/mcp',
                transport: 'streamable-http',
                method: 'POST',
                auth: {
                  type: 'bearer',
                  header: 'Authorization',
                  format: 'Bearer <YOUR_PERSONAL_AGENT_TOKEN>',
                  requiresCustomHeaders: true,
                  note: '請使用此檔上方 token 填入支援自訂 HTTP Header 的 MCP 平台私密設定（mcp 區塊不重複 token，亦不含 Portal 密碼）。切勿貼到對話、公開程式或網址。連線後以 tools/list 讀取目前獲授權工具。正式站與 Preview 共用真實資料，每筆寫入須經本人明確確認。',
                },
              },
            },
            null,
            2,
          ),
        ],
        { type: 'application/json' },
      );
      const url = URL.createObjectURL(blob),
        anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = `icancode-agent-${created.key.id.replace(/[^A-Za-z0-9_-]/g, '_')}.json`;
      try {
        anchor.click();
      } finally {
        setTimeout(() => URL.revokeObjectURL(url), 1000);
      }
    } catch {
      notify('未能下載設定，請先複製 token。', 'error');
    }
  }

  return (
    <section
      className="mx-auto max-w-5xl space-y-5 pb-8 text-gray-900 dark:text-gray-100"
      aria-labelledby="agent-connections-title"
    >
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div className="flex items-center gap-3.5 min-w-0">
          <div className="rounded-2xl bg-brand-blue/15 p-3 text-brand-blue shadow-xs shrink-0">
            <Bot size={24} aria-hidden="true" />
          </div>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h1 id="agent-connections-title" className="text-xl sm:text-2xl font-black text-gray-900 dark:text-white tracking-tight">
                我的 AI Agent（Beta）
              </h1>
            </div>
            <p className="mt-1 text-sm text-gray-600 dark:text-gray-300">
              把日常工作交給自己的助手，權限由你逐項決定。支援 Remote MCP 與 REST API。
            </p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2 max-w-full">
          <span className="max-w-full break-all rounded-full border border-brand-blue/25 bg-brand-blue/10 px-3 py-1.5 text-xs font-black text-brand-blue">
            {user.fullName || user.username}
          </span>
        </div>
      </header>

      <section className={`${panel} overflow-hidden`} aria-labelledby="agent-guide-title">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-brand-blue/10 bg-gradient-to-r from-brand-blue/10 via-brand-teal/10 to-transparent px-4 py-4 sm:px-6">
          <div>
            <h2 id="agent-guide-title" className="flex items-center gap-2 text-base font-bold">
              <BookOpen size={19} className="text-brand-blue" />
              連接 Muse 或自建 Agent
            </h2>
            <p className="mt-1 text-xs leading-5 text-gray-600 dark:text-gray-400">
              已有 Key 可直接沿用。新增 Remote MCP 時，平台需支援自訂 Authorization 標頭。
            </p>
          </div>
          <button
            type="button"
            className={secondaryButton}
            onClick={() =>
              void copy(
                `ICC Portal MCP (Streamable HTTP): ${mcpUrl}\nICC Portal REST API: ${apiBase}\n\n${AGENT_COMMENT}`,
                'guide-prompt',
              )
            }
          >
            {copiedKey === 'guide-prompt' ? <Check size={15} /> : <Copy size={15} />}
            <span aria-live="polite">{copiedKey === 'guide-prompt' ? '已複製操作指引' : '複製操作指引'}</span>
          </button>
        </div>
        <div className="space-y-3 p-4 sm:px-6">
          {/* MCP URL 一按複製區 */}
          <div className="rounded-2xl border border-brand-blue/25 bg-white/80 dark:bg-dark-bg/70 p-3.5 sm:p-4 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-black text-gray-700 dark:text-gray-200">
                MCP 伺服器（Streamable HTTP · POST）
              </span>
              <span className="text-[11px] font-bold text-gray-500 dark:text-gray-400">
                <code className="font-mono text-brand-blue">Authorization: Bearer &lt;token&gt;</code>
              </span>
            </div>
            <div className="flex flex-col sm:flex-row sm:items-center gap-2.5">
              <code
                data-testid="agent-mcp-url"
                className="flex-1 min-w-0 break-all rounded-xl border border-gray-200/90 dark:border-dark-border bg-gray-50/90 dark:bg-dark-card px-3.5 py-2.5 font-mono text-xs sm:text-sm font-semibold text-gray-900 dark:text-gray-100 select-all"
              >
                {mcpUrl}
              </code>
              <button
                type="button"
                className={`${primaryButton} shrink-0 w-full sm:w-auto`}
                onClick={() => void copy(mcpUrl, 'mcp-top')}
              >
                {copiedKey === 'mcp-top' ? <Check size={16} aria-hidden="true" /> : <Copy size={16} aria-hidden="true" />}
                <span aria-live="polite">{copiedKey === 'mcp-top' ? '已複製 MCP 網址' : '複製 MCP 網址'}</span>
              </button>
            </div>
          </div>

          <p className="flex items-start gap-2 text-sm leading-6 text-amber-900 dark:text-amber-200">
            <AlertTriangle size={16} className="mt-1 shrink-0" aria-hidden="true" />
            正式站同 Preview 共用真實資料。請設定 Agent 每次寫入前先向你確認，並將 Key 存喺平台嘅私密設定。
          </p>
        </div>
        <details className="border-t border-gray-100 px-4 dark:border-dark-border sm:px-6">
          <summary className="min-h-[44px] cursor-pointer py-3 text-sm font-semibold">
            逐步連線教學與安全設定（MCP 及 REST）
          </summary>
          <ol className="grid gap-4 pb-5 sm:grid-cols-3 sm:gap-5">
            {[
              {
                title: '建立自己的連線',
                text: '驗證 Portal 密碼，為助手命名。先選必要讀取，再按需要開啟提交或管理操作。',
              },
              {
                title: '安全交付設定',
                text: '下載連線設定（同時附 REST 及 MCP 資訊），只將 token 存入 Agent 的私密設定或 secrets。不要貼到對話、公開程式或網址。',
              },
              {
                title: '先核對，再開始',
                text: 'MCP 先讀 tools/list，再用 getAgentIdentity 核對身份。REST 先讀 /me 和 /openapi.json。提交前展示改動，收到伺服器確認後才報告成功。',
              },
            ].map((step, index) => (
              <li key={step.title} className="flex gap-3">
                <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-brand-blue/10 text-xs font-bold text-brand-blue">
                  {index + 1}
                </span>
                <div className="min-w-0">
                  <h3 className="text-sm font-bold">{step.title}</h3>
                  <p className="mt-1.5 text-xs leading-5 text-gray-600 dark:text-gray-400">{step.text}</p>
                </div>
              </li>
            ))}
          </ol>
          <div className="space-y-4 pb-5 text-sm leading-6 text-gray-600 dark:text-gray-300">
            <p>
              <strong className="text-gray-900 dark:text-white">Remote MCP 平台 </strong>
              新增 Streamable HTTP 伺服器網址並設定單一{' '}
              <code className="rounded bg-gray-100 px-1.5 py-0.5 font-mono text-xs dark:bg-dark-bg">Authorization: Bearer &lt;token&gt;</code>
              ，連線後透過 <code className="rounded bg-gray-100 px-1.5 py-0.5 font-mono text-xs dark:bg-dark-bg">tools/list</code> 取得你目前獲授權的工具。
            </p>
            <p>
              <strong className="text-gray-900 dark:text-white">Muse／其他現成 Agent </strong>使用支援 HTTP
              工具及秘密儲存的設定位置，填入 API 位址和 Bearer
              token，再加入上方操作指引。各平台入口不同。本設定檔不代表平台已自動安裝工具。
            </p>
            <p>
              <strong className="text-gray-900 dark:text-white">自建 Agent </strong>將 baseUrl 與 token
              分開保存。請求使用單一 Authorization: Bearer header，停用轉址。由即時 /openapi.json
              設定允許呼叫的方法及欄位。
            </p>
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="rounded-xl border border-gray-200/80 dark:border-dark-border bg-gray-50 p-3 dark:bg-dark-bg">
                <span className="block text-xs font-bold text-brand-teal">MCP 網址（Streamable HTTP）</span>
                <code className="mt-1 block break-all text-xs">{mcpUrl}</code>
              </div>
              <div className="rounded-xl border border-gray-200/80 dark:border-dark-border bg-gray-50 p-3 dark:bg-dark-bg">
                <span className="block text-xs font-bold text-brand-blue">REST API 位址</span>
                <code className="mt-1 block break-all text-xs">{apiBase}</code>
              </div>
            </div>
            <p className="flex items-start gap-2">
              <LockKeyhole size={17} className="mt-1 shrink-0 text-brand-blue" />
              <span>
                操作指引不含密鑰，可以複製給 Agent。連線設定檔含 token（mcp 區塊不重複 token，亦不含 Portal 密碼），請只放在你信任的私密設定。任何人取得 token
                都可能使用該連線權限。
              </span>
            </p>
            <p>
              權限可在下方獨立編輯。舊下載檔的 scopes 只是當時快照。每次連線及權限變更後，Agent 都要重新讀取 tools/list 或 /me 與
              /openapi.json。Preview 與正式版共用真實資料。
            </p>
            <details>
              <summary className="min-h-[44px] cursor-pointer py-2 text-sm font-semibold text-gray-800 dark:text-gray-100">
                查看可複製的操作指引（不含密鑰）
              </summary>
              <pre className="max-h-72 overflow-auto whitespace-pre-wrap break-words rounded-xl border border-gray-200 p-3 text-xs leading-6 dark:border-dark-border">
                {AGENT_COMMENT}
              </pre>
            </details>
          </div>
        </details>
      </section>

      {error && (
        <div
          role="alert"
          className="flex gap-3 rounded-2xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-200"
        >
          <AlertCircle size={20} className="shrink-0" />
          <span className="min-w-0 break-words">{error}</span>
        </div>
      )}

      {!access ? (
        <div className={`${panel} p-5 sm:p-6`}>
          <div className="mb-5 flex items-center gap-2 text-gray-900 dark:text-white">
            <ShieldCheck size={21} className="text-brand-blue" />
            <h2 className="text-lg font-bold">驗證目前帳戶</h2>
          </div>
          <p className="mb-5 max-w-2xl text-sm leading-6 text-gray-500 dark:text-gray-400">
            管理連線前，請重新輸入自己的 Portal 密碼。驗證只在本頁短暫有效，不會儲存到瀏覽器。
          </p>
          <form onSubmit={signIn} className="max-w-md space-y-4">
            <label className="block text-sm font-medium">
              帳戶
              <input className={`${inputClass} mt-2`} value={user.username} readOnly autoComplete="username" />
            </label>
            <label className="block text-sm font-medium" htmlFor="agent-password">
              Portal 密碼
              <input
                id="agent-password"
                type="password"
                autoComplete="current-password"
                className={`${inputClass} mt-2`}
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                disabled={busy}
                required
              />
            </label>
            <button type="submit" className={primaryButton} disabled={busy || !password}>
              {pending === 'login' ? <Loader2 size={17} className="animate-spin" /> : <KeyRound size={17} />}
              驗證並管理連線
            </button>
          </form>
        </div>
      ) : (
        <>
          {created && (
            <div
              className="liquid-glass rounded-3xl border border-brand-blue/35 bg-blue-50/85 p-4 dark:bg-blue-950/35 sm:p-6 space-y-4"
              role="region"
              aria-labelledby="agent-token-title"
            >
              <div className="flex items-start justify-between gap-3">
                <div>
                  <h2 id="agent-token-title" className="flex items-center gap-2 text-lg font-black text-gray-900 dark:text-white">
                    <Check size={20} className="shrink-0 text-brand-blue" />
                    連線已建立 {created.key.label}
                  </h2>
                  <p className="mt-1.5 text-sm leading-6 text-gray-700 dark:text-gray-200">
                    Token 只在這次顯示，關閉後無法再次查看。請先複製或下載設定到私密位置（下載檔已附 REST 與 MCP 連線設定，MCP 區塊不重複 token，亦不含 Portal 密碼）。
                  </p>
                </div>
              </div>
              <div>
                <label
                  htmlFor="agent-created-token"
                  className="block text-xs font-black text-gray-700 dark:text-gray-200"
                >
                  個人 Agent token（只限填入平台私密設定）
                </label>
                <textarea
                  id="agent-created-token"
                  className={`${inputClass} mt-2 min-h-[84px] resize-y break-all font-mono text-xs`}
                  value={created.token}
                  readOnly
                  spellCheck={false}
                  autoComplete="off"
                />
              </div>
              <div className="rounded-2xl border border-brand-teal/25 bg-white/80 dark:bg-dark-bg/70 p-3 space-y-1.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-black text-brand-teal">MCP Streamable HTTP 網址</span>
                  <span className="text-[11px] font-bold text-gray-500 dark:text-gray-400">
                    需支援自訂 Authorization: Bearer Header
                  </span>
                </div>
                <div className="flex flex-col sm:flex-row sm:items-center gap-2">
                  <code className="flex-1 min-w-0 break-all font-mono text-xs text-gray-800 dark:text-gray-200">
                    {mcpUrl}
                  </code>
                  <button
                    className={`${secondaryButton} shrink-0`}
                    type="button"
                    onClick={() => void copy(mcpUrl, 'mcp-created')}
                  >
                    {copiedKey === 'mcp-created' ? <Check size={15} /> : <Copy size={15} />}
                    <span aria-live="polite">{copiedKey === 'mcp-created' ? '已複製' : '複製 MCP 網址'}</span>
                  </button>
                </div>
              </div>
              <div className="flex flex-wrap gap-2">
                <button
                  className={primaryButton}
                  type="button"
                  onClick={() => void copy(created.token, 'created-token')}
                >
                  {copiedKey === 'created-token' ? <Check size={16} /> : <Copy size={16} />}
                  <span aria-live="polite">{copiedKey === 'created-token' ? '已複製 token' : '複製 token'}</span>
                </button>
                <button className={secondaryButton} type="button" onClick={downloadCredential}>
                  <Download size={16} />
                  下載連線設定（含 REST + MCP）
                </button>
                <button className={secondaryButton} type="button" onClick={() => setCreated(null)}>
                  <X size={16} />
                  已儲存，關閉
                </button>
              </div>
            </div>
          )}

          <details className={panel} open={keys?.length === 0 || createUnconfirmed}>
            <summary className="min-h-[56px] cursor-pointer p-5 font-bold sm:px-6">
              建立新連線
              <span className="ml-3 text-xs font-normal text-gray-500 dark:text-gray-400">
                每個助手可用獨立名稱及權限
              </span>
            </summary>
            <div className="px-5 pb-5 sm:px-6 sm:pb-6">
              <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
                <p className="text-sm text-gray-500 dark:text-gray-400">
                  預設只讀。需要 Agent 代為提交時，再選擇可用操作。
                </p>
                <span className="text-xs text-gray-500">管理驗證至 {formatDate(access.expiresAt)}</span>
              </div>
              <form onSubmit={createKey} className="space-y-4">
                <div className="grid gap-4 sm:grid-cols-[1fr_160px]">
                  <label className="block text-sm font-medium" htmlFor="agent-label">
                    連線名稱
                    <input
                      id="agent-label"
                      className={`${inputClass} mt-2`}
                      value={label}
                      onChange={(event) => setLabel(event.target.value)}
                      maxLength={60}
                      placeholder="例如 我的教學助理"
                      disabled={busy || Boolean(created)}
                      required
                    />
                  </label>
                  <label className="block text-sm font-medium" htmlFor="agent-expiry">
                    有效期
                    <select
                      id="agent-expiry"
                      className={`${inputClass} mt-2`}
                      value={expiresInDays}
                      onChange={(event) => setExpiresInDays(Number(event.target.value) as 7 | 30 | 90)}
                      disabled={busy || Boolean(created)}
                    >
                      <option value={7}>7 日</option>
                      <option value={30}>30 日</option>
                      <option value={90}>90 日</option>
                    </select>
                  </label>
                </div>
                <div
                  role="group"
                  aria-label="連線操作權限"
                  className="inline-flex max-w-full flex-wrap gap-1 rounded-2xl bg-gray-100 p-1 dark:bg-dark-bg"
                >
                  <button
                    type="button"
                    aria-pressed={mode === 'read'}
                    disabled={busy || Boolean(created)}
                    onClick={() => setMode('read')}
                    className={`min-h-[44px] rounded-xl px-4 text-sm font-bold ${mode === 'read' ? 'bg-white text-brand-blue shadow-sm dark:bg-dark-card' : 'text-gray-500'}`}
                  >
                    只讀
                  </button>
                  <button
                    type="button"
                    aria-pressed={mode === 'write'}
                    disabled={busy || Boolean(created) || !writeScopes.length}
                    onClick={() => setMode('write')}
                    className={`min-h-[44px] rounded-xl px-4 text-sm font-bold ${mode === 'write' ? 'bg-white text-brand-blue shadow-sm dark:bg-dark-card' : 'text-gray-500'}`}
                  >
                    讀取與指定操作
                  </button>
                </div>
                <PermissionChoices
                  available={access.availableScopes}
                  selected={[...selectedReads, ...selectedWrites]}
                  includeWrites={mode === 'write'}
                  disabled={busy || Boolean(created)}
                  onChange={(value) => {
                    setSelectedReads(value.filter((scope) => scope.endsWith(':read')));
                    setSelectedWrites(value.filter((scope) => scope.endsWith(':write')));
                  }}
                />
                <p className="text-xs leading-5 text-gray-500">
                  {access.user.role === 'master'
                    ? 'Master 可為每次庫存操作明確選擇分校或倉庫。入貨與調整庫存分開勾選，均會開啟全校庫存讀取，提交前需要預覽確認。流水帳讀取仍只限本分校。代請假與管理課程分開勾選，兩者均需要包含課酬的課程讀取權限。'
                    : '分校資料限所屬分校，到校課堂限本人目前獲派的課堂。'}
                  報更、報銷及申請按原有流程審批。到校簽到由本人確認到場後即時記錄。
                </p>
                {createUnconfirmed && (
                  <p role="status" className="text-sm text-amber-700 dark:text-amber-300">
                    建立結果未確認。請先重新讀取下方列表核對。如已有新連線但未取得 token，可撤銷後再建立。
                  </p>
                )}
                <button
                  type="submit"
                  className={primaryButton}
                  disabled={
                    busy ||
                    !label.trim() ||
                    !chosenScopes.length ||
                    Boolean(created) ||
                    createUnconfirmed ||
                    keys === null
                  }
                >
                  {pending === 'create' ? <Loader2 size={17} className="animate-spin" /> : <Plus size={17} />}
                  建立個人連線
                </button>
              </form>
            </div>
          </details>

          <div className={`${panel} overflow-hidden`}>
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-gray-100 p-5 dark:border-dark-border sm:px-6">
              <div>
                <h2 className="text-lg font-bold">我的連線</h2>
                <p className="mt-1 text-xs leading-5 text-gray-500 dark:text-gray-400">
                  獨立調整每條連線。已下載檔案不會跟隨權限變更。
                </p>
                <p className="mt-2 max-w-2xl text-sm leading-6 text-gray-600 dark:text-gray-300">
                  {agentRoleSummary(access.user.role)}
                </p>
                <p className="mt-1 max-w-2xl text-xs leading-5 text-gray-500 dark:text-gray-400">
                  下方是已設定項目，實際可用範圍以 /me
                  為準。若身份或分校已改變，原連線未必可沿用，請按提示重新建立。
                </p>
              </div>
              <button
                type="button"
                className={secondaryButton}
                disabled={busy}
                onClick={() =>
                  void run('list', async () => {
                    await fetchKeys(access);
                  })
                }
              >
                <RefreshCw size={16} className={pending === 'list' ? 'animate-spin' : ''} />
                重新讀取
              </button>
            </div>
            {keys === null ? (
              <p className="p-6 text-sm text-gray-500" role="status">
                {busy ? '正在讀取連線…' : '尚未成功讀取連線，請按重新讀取。'}
              </p>
            ) : keys.length === 0 ? (
              <div className="p-8 text-center">
                <KeyRound size={26} className="mx-auto mb-3 text-gray-400" />
                <h3 className="font-bold">尚未建立連線</h3>
                <p className="mt-2 text-sm text-gray-500">為自己的 Agent 建立一條只讀連線，隨時可以在這裏撤銷。</p>
              </div>
            ) : (
              <ul className="divide-y divide-gray-100 dark:divide-dark-border">
                {keys.map((record) => {
                  const isRevoked = revoked(record),
                    expired = Date.parse(record.expiresAt) <= Date.now();
                  const draft = permissionDraft?.baseline.id === record.id ? permissionDraft : null;
                  const diff = draft ? agentPermissionDiff(draft.baseline.scopes, draft.scopes) : null;
                  const stale = Boolean(
                    draft &&
                      (draft.requiresReload || record.version !== draft.baseline.version || isRevoked || expired),
                  );
                  const invalid = Boolean(
                    draft &&
                      (!draft.scopes.length ||
                        draft.scopes.some((scope) => !access.availableScopes.includes(scope))),
                  );
                  const changed = Boolean(diff && (diff.added.length || diff.removed.length));
                  return (
                    <li key={record.id} className="space-y-3 p-5 sm:px-6" data-testid={`agent-key-${record.id}`}>
                      <div className="flex flex-wrap items-start justify-between gap-3">
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-2">
                            <h3 className="break-all font-bold">{record.label}</h3>
                            <span
                              className={`rounded-full px-2 py-1 text-[11px] font-bold ${isRevoked || expired ? 'bg-gray-100 text-gray-500 dark:bg-dark-bg' : 'bg-teal-50 text-teal-700 dark:bg-teal-950/40 dark:text-teal-300'}`}
                            >
                              {isRevoked ? '已撤銷' : expired ? '已到期' : '使用中'}
                            </span>
                          </div>
                          <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-gray-500 dark:text-gray-400">
                            <span>建立 {formatDate(record.createdAt)}</span>
                            <span>到期 {formatDate(record.expiresAt)}</span>
                            {record.revokedAt && <span>撤銷 {formatDate(record.revokedAt)}</span>}
                          </div>
                        </div>
                        {!isRevoked && !expired && revokeId !== record.id && (
                          <div className="flex flex-wrap gap-2">
                            <button
                              type="button"
                              className={secondaryButton}
                              disabled={busy}
                              aria-expanded={Boolean(draft)}
                              aria-controls={`agent-permissions-${record.id}`}
                              onClick={() => beginPermissionEdit(record)}
                            >
                              <SlidersHorizontal size={15} />
                              編輯權限
                            </button>
                            <button
                              type="button"
                              className={`${secondaryButton} text-red-600 dark:text-red-400`}
                              disabled={busy}
                              onClick={() => {
                                setPermissionDraft(null);
                                setRevokeId(record.id);
                              }}
                            >
                              撤銷連線
                            </button>
                          </div>
                        )}
                      </div>
                      <details>
                        <summary className="min-h-[44px] cursor-pointer py-2 text-xs font-semibold text-gray-600 dark:text-gray-300">
                          已設定權限 · {record.scopes.filter((scope) => scope.endsWith(':read')).length} 項讀取 /{' '}
                          {record.scopes.filter((scope) => scope.endsWith(':write')).length} 項操作
                        </summary>
                        <div className="flex flex-wrap gap-1.5 pb-2">
                          {record.scopes.map((scope) => (
                            <span
                              key={scope}
                              className={`rounded-lg px-2 py-1 text-xs ${scope.endsWith(':write') ? 'bg-blue-50 text-brand-blue dark:bg-blue-950/40' : 'bg-gray-50 text-gray-600 dark:bg-dark-bg dark:text-gray-300'}`}
                            >
                              {scopeNames[scope]}
                            </span>
                          ))}
                        </div>
                      </details>
                      {draft && diff && (
                        <section
                          id={`agent-permissions-${record.id}`}
                          className="space-y-4 rounded-2xl border border-brand-blue/25 bg-gray-50 p-4 dark:bg-dark-bg sm:p-5"
                          aria-label={`編輯 ${record.label} 的權限`}
                        >
                          <div className="flex flex-wrap items-start justify-between gap-3">
                            <div>
                              <h4 className="font-bold">
                                {draft.confirming ? '核對這次權限變更' : '選擇這條連線可做的事'}
                              </h4>
                              <p className="mt-1 text-xs leading-5 text-gray-600 dark:text-gray-400">
                                只修改「{record.label}」。原 token 及有效期不變。持有這個 token 的所有 Agent
                                都會共用新權限，其他連線不受影響。
                              </p>
                            </div>
                            <button
                              type="button"
                              className={secondaryButton}
                              disabled={busy}
                              onClick={() => setPermissionDraft(null)}
                            >
                              <X size={15} />
                              取消編輯
                            </button>
                          </div>
                          {stale && (
                            <div
                              role="status"
                              className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm leading-6 text-amber-900 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-200"
                            >
                              版本或提交結果需要核對。你的選擇仍保留。請重新讀取最新版本，再查看差異。
                              <div className="mt-2">
                                <button
                                  type="button"
                                  className={secondaryButton}
                                  disabled={busy || isRevoked || expired}
                                  onClick={refreshPermissionDraft}
                                >
                                  <RefreshCw size={15} />
                                  重新讀取並核對
                                </button>
                              </div>
                            </div>
                          )}
                          {!draft.confirming && (
                            <PermissionChoices
                              available={access.availableScopes}
                              selected={draft.scopes}
                              disabled={busy}
                              onChange={(scopes) =>
                                setPermissionDraft((previous) =>
                                  previous?.baseline.id === record.id
                                    ? { ...previous, scopes, confirming: false }
                                    : previous,
                                )
                              }
                            />
                          )}
                          {draft.confirming && (
                            <>
                              <PermissionChanges diff={diff} />
                              <p className="rounded-xl border border-gray-200 bg-white p-3 text-sm leading-6 text-gray-600 dark:border-dark-border dark:bg-dark-card dark:text-gray-300">
                                確認後，此 token 將按新權限處理後續請求。舊下載檔不會自動更新。請讓 Agent 重新讀取
                                /me 及 /openapi.json。新增寫入或批核前，請確認你確實希望這個助手執行相關操作。
                              </p>
                            </>
                          )}
                          {invalid && (
                            <p role="status" className="text-sm text-amber-700 dark:text-amber-300">
                              至少保留一項權限，並移除目前帳戶已不可授予的項目。
                            </p>
                          )}
                          <div className="flex flex-wrap items-center justify-between gap-3">
                            <p className="text-xs text-gray-500 dark:text-gray-400">
                              新增 {diff.added.length} 項 · 移除 {diff.removed.length} 項
                              {!changed ? ' · 尚未變更' : ''}
                            </p>
                            <div className="flex flex-wrap gap-2">
                              {draft.confirming ? (
                                <>
                                  <button
                                    type="button"
                                    className={secondaryButton}
                                    disabled={busy}
                                    onClick={() =>
                                      setPermissionDraft((previous) =>
                                        previous ? { ...previous, confirming: false } : null,
                                      )
                                    }
                                  >
                                    返回修改
                                  </button>
                                  <button
                                    type="button"
                                    className={primaryButton}
                                    disabled={busy || stale || invalid || !changed}
                                    onClick={savePermissions}
                                  >
                                    {pending === `permissions:${record.id}` ? (
                                      <Loader2 size={16} className="animate-spin" />
                                    ) : (
                                      <Check size={16} />
                                    )}
                                    確認更新權限
                                  </button>
                                </>
                              ) : (
                                <button
                                  type="button"
                                  className={primaryButton}
                                  disabled={busy || stale || invalid || !changed}
                                  onClick={() =>
                                    setPermissionDraft((previous) =>
                                      previous ? { ...previous, confirming: true } : null,
                                    )
                                  }
                                >
                                  核對變更
                                  <ArrowRight size={16} />
                                </button>
                              )}
                            </div>
                          </div>
                        </section>
                      )}
                      {revokeId === record.id && (
                        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-red-50 p-3 dark:bg-red-950/20">
                          <p className="text-sm text-red-700 dark:text-red-300">
                            確定撤銷？使用此 token 的 Agent 將失去連線權限。
                          </p>
                          <div className="flex gap-2">
                            <button
                              type="button"
                              className={secondaryButton}
                              disabled={busy}
                              onClick={() => setRevokeId(null)}
                            >
                              取消
                            </button>
                            <button
                              type="button"
                              className="min-h-[44px] rounded-xl bg-red-600 px-3 py-2 text-sm font-bold text-white disabled:opacity-50"
                              disabled={busy}
                              onClick={() => revokeKey(record)}
                            >
                              {pending === `revoke:${record.id}` ? '撤銷中…' : '確認撤銷'}
                            </button>
                          </div>
                        </div>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <div className={`${panel} p-4 sm:p-5 text-sm space-y-2.5`}>
              <div className="flex items-center justify-between gap-2">
                <p className="font-black text-gray-900 dark:text-white flex items-center gap-2">
                  <Plug size={16} className="text-brand-teal shrink-0" aria-hidden="true" />
                  <span>MCP Streamable HTTP 網址</span>
                </p>
                <span className="rounded-full bg-brand-teal/10 px-2 py-0.5 text-[10px] font-black text-brand-teal">
                  需自訂 Header
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <code className="flex-1 min-w-0 break-all rounded-xl bg-gray-50 dark:bg-dark-bg px-3 py-2 text-xs text-gray-700 dark:text-gray-200 border border-gray-200/70 dark:border-dark-border">
                  {mcpUrl}
                </code>
                <button
                  type="button"
                  className={secondaryButton}
                  onClick={() => void copy(mcpUrl, 'mcp-bottom')}
                >
                  {copiedKey === 'mcp-bottom' ? <Check size={14} /> : <Copy size={14} />}
                  <span aria-live="polite">{copiedKey === 'mcp-bottom' ? '已複製' : '複製 MCP'}</span>
                </button>
              </div>
              <p className="text-xs leading-5 text-gray-500 dark:text-gray-400">
                以單一 Authorization: Bearer Header 連線，由 tools/list 讀取目前授權工具。
              </p>
            </div>

            <div className={`${panel} p-4 sm:p-5 text-sm space-y-2.5`}>
              <p className="font-black text-gray-900 dark:text-white flex items-center gap-2">
                <Wrench size={16} className="text-brand-blue shrink-0" aria-hidden="true" />
                <span>REST Agent API 位址</span>
              </p>
              <div className="flex flex-wrap items-center gap-2">
                <code className="flex-1 min-w-0 break-all rounded-xl bg-gray-50 dark:bg-dark-bg px-3 py-2 text-xs text-gray-700 dark:text-gray-200 border border-gray-200/70 dark:border-dark-border">
                  {apiBase}
                </code>
                <button
                  type="button"
                  className={secondaryButton}
                  onClick={() => void copy(apiBase, 'rest-bottom')}
                >
                  {copiedKey === 'rest-bottom' ? <Check size={14} /> : <Copy size={14} />}
                  <span aria-live="polite">{copiedKey === 'rest-bottom' ? '已複製' : '複製位址'}</span>
                </button>
              </div>
              <p className="text-xs leading-5 text-gray-500 dark:text-gray-400">
                使用 Bearer token 連線。先讀取 /me 核對自己的權限，再從 /openapi.json 取得操作說明。
              </p>
            </div>
          </div>
        </>
      )}
    </section>
  );
}

// A changed Portal owner remounts all sensitive state before the new owner's UI renders.
export default function AgentConnections(props: Props) {
  return <AgentConnectionAccount key={props.user.id} {...props} />;
}
