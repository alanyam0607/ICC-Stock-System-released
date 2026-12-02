import React, { useEffect, useRef, useState } from 'react';
import { Bot, KeyRound, ShieldCheck, RefreshCw, Plus, Copy, Download, X, AlertCircle, Check, Loader2 } from 'lucide-react';
import { AGENT_SCOPES, reviewReadScope, type AgentScope } from '../lib/agentTypes';
import type { User } from '../types';

type KeyRecord = { id: string; label: string; scopes: AgentScope[]; createdAt: string; expiresAt: string; revokedAt?: string | null; revoked?: boolean; status?: string };
type AccessSession = { sessionToken: string; expiresAt: string; availableScopes: AgentScope[]; user: { id: string; name: string; role: string } };
type CreatedKey = { key: KeyRecord; token: string };
type Props = { user: User; notify: (message: string, type: 'success' | 'error' | 'info') => void };
const MANAGEMENT_URL = '/api/agent-access/v1';
const scopeNames: Record<AgentScope, string> = {
  'courses-manage:read': '全校到校課程、可指派導師及課酬', 'courses-manage:write': '新增及修改到校課程、安排導師與助教',
  'accounts:read': '編程帳號申請', 'accounts:write': '申請編程帳號',
  'certificates:read': '證書申請', 'certificates:write': '申請證書',
  'exams:read': '考試、TQUK 登記與考期', 'exams:write': '申請考試、登記 TQUK 及選考期',
  'applications-review:read': '全校分校申請及待批清單', 'applications-review:write': '批核全校分校申請及 TQUK 訂單',
  'expenses-review:read': '全校報銷及單據', 'expenses-review:write': '批准或拒絕全校報銷（影響薪資）',
  'shifts-review:read': '全校報更及更表', 'shifts-review:write': '批准或拒絕全校報更',
  'parts:write': '提交待批零件申請',
  'expenses:read': '本人報銷紀錄', 'expenses:write': '提交本人待批報銷', 'course-checkin:write': '填寫本人到校課堂簽到',
  'directory:read': '帳戶及分校', 'inventory:read': '教材及庫存', 'courses:read': '課堂及進度',
  'attendance:read': '打卡紀錄', 'shifts:read': '報更紀錄', 'requests:read': '申請紀錄',
  'progress:write': '更新教學進度', 'shifts:write': '提交待批報更', 'requests:write': '提交待批物料申請',
};
const panel = 'rounded-3xl border border-white/70 dark:border-dark-border bg-white/90 dark:bg-dark-card shadow-sm';
const inputClass = 'min-h-[44px] w-full rounded-xl border border-gray-200 dark:border-dark-border bg-white dark:bg-dark-bg px-3 py-2 text-sm text-gray-900 dark:text-gray-100 focus:outline-none focus:ring-2 focus:ring-brand-blue/40 disabled:opacity-60';
const secondaryButton = 'inline-flex min-h-[44px] items-center justify-center gap-2 rounded-xl border border-gray-200 dark:border-dark-border bg-white/80 dark:bg-dark-bg px-3 py-2 text-sm font-bold text-gray-700 dark:text-gray-200 hover:bg-gray-50 dark:hover:bg-gray-800 focus-visible:outline focus-visible:outline-2 focus-visible:outline-brand-blue disabled:opacity-50';
const primaryButton = 'inline-flex min-h-[44px] items-center justify-center gap-2 rounded-xl bg-brand-blue px-4 py-2 text-sm font-bold text-white shadow-sm hover:brightness-95 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-blue disabled:opacity-50';

export class AgentAccessRequestError extends Error {
  constructor(message: string, public status = 0, public stale = false) { super(message); }
}

/** Memory-only request lifetime. An old owner, expired session or unmounted page cannot publish a late response. */
export class AgentAccessRequests {
  private generation = 0;
  private controllers = new Set<AbortController>();
  constructor(private fetcher: typeof fetch = (input, init) => globalThis.fetch(input, init)) {}
  get version() { return this.generation; }
  current(version: number) { return version === this.generation; }
  invalidate() {
    this.generation++;
    this.controllers.forEach(controller => controller.abort());
    this.controllers.clear();
  }
  async call(path: string, method: string, body?: object, sessionToken?: string): Promise<any> {
    const version = this.generation, controller = new AbortController();
    this.controllers.add(controller);
    const timeout = setTimeout(() => controller.abort(), 20_000);
    try {
      const response = await this.fetcher(`${MANAGEMENT_URL}${path}`, {
        method, cache: 'no-store', credentials: 'omit', redirect: 'error', signal: controller.signal,
        headers: { Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}),
          ...(sessionToken ? { Authorization: `Bearer ${sessionToken}` } : {}) },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
      const payload = await response.json().catch(() => null);
      if (!this.current(version)) throw new AgentAccessRequestError('', 0, true);
      if (!response.ok) {
        const message = typeof payload?.error?.message === 'string' ? payload.error.message.slice(0, 500) : '未能完成操作，請稍後再試。';
        throw new AgentAccessRequestError(message, response.status);
      }
      if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw new AgentAccessRequestError('服務回應不完整，未能確認結果。');
      return payload;
    } catch (error) {
      if (!this.current(version)) throw new AgentAccessRequestError('', 0, true);
      if (error instanceof AgentAccessRequestError) throw error;
      throw new AgentAccessRequestError('連線中斷或逾時，未能確認操作結果。');
    } finally { clearTimeout(timeout); this.controllers.delete(controller); }
  }
}

function validScopes(value: unknown): value is AgentScope[] {
  return Array.isArray(value) && value.every(scope => AGENT_SCOPES.includes(scope));
}
export function readAgentKey(value: any): KeyRecord {
  if (!value || typeof value.id !== 'string' || !value.id || typeof value.label !== 'string' || !validScopes(value.scopes)
    || typeof value.createdAt !== 'string' || !Number.isFinite(Date.parse(value.createdAt))
    || typeof value.expiresAt !== 'string' || !Number.isFinite(Date.parse(value.expiresAt))
    || (value.revokedAt != null && (typeof value.revokedAt !== 'string' || !Number.isFinite(Date.parse(value.revokedAt))))) {
    throw new AgentAccessRequestError('連線資料回應不完整，請重新讀取。');
  }
  // Never keep an unexpected secret field from a list response in component state.
  return { id: value.id, label: value.label, scopes: [...new Set<AgentScope>(value.scopes)], createdAt: value.createdAt, expiresAt: value.expiresAt,
    revokedAt: value.revokedAt, revoked: value.revoked === true, status: typeof value.status === 'string' ? value.status : undefined };
}
const revoked = (key: KeyRecord) => Boolean(key.revoked || key.revokedAt || key.status === 'revoked');
const formatDate = (value: string) => new Intl.DateTimeFormat('zh-HK', {
  timeZone: 'Asia/Hong_Kong', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false,
}).format(new Date(value));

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
  const apiBase = typeof window === 'undefined' ? '/api/agent/v1' : `${window.location.origin}/api/agent/v1`;
  const busy = pending !== null;
  const readScopes = access?.availableScopes.filter(scope => scope.endsWith(':read')) ?? [];
  const writeScopes = access?.availableScopes.filter(scope => scope.endsWith(':write')) ?? [];
  const chosenScopes = [...selectedReads.filter(scope => readScopes.includes(scope)), ...(mode === 'write' ? selectedWrites.filter(scope => writeScopes.includes(scope)) : [])];

  useEffect(() => () => { requests.invalidate(); }, [requests]);
  useEffect(() => {
    if (!access) return;
    const expire = () => {
      requests.invalidate(); operation.current = null; setPending(null);
      setAccess(null); setKeys(null); setCreated(null); setRevokeId(null); setPassword('');
      setError('管理驗證已到期，請重新輸入密碼。已建立的 Agent 連線仍按其到期日運作。');
    };
    const remaining = Date.parse(access.expiresAt) - Date.now();
    if (remaining <= 0) { expire(); return; }
    const timer = setTimeout(expire, Math.min(remaining, 2_147_483_647));
    return () => clearTimeout(timer);
  }, [access, requests]);

  async function run(name: string, action: () => Promise<void>) {
    if (operation.current) return;
    operation.current = name; setPending(name); setError(null);
    const version = requests.version;
    try { await action(); }
    catch (cause) {
      if (!requests.current(version) || (cause instanceof AgentAccessRequestError && cause.stale)) return;
      if (cause instanceof AgentAccessRequestError && cause.status === 401) {
        requests.invalidate(); operation.current = null; setPending(null);
        setAccess(null); setKeys(null); setCreated(null); setRevokeId(null);
      }
      setError(cause instanceof Error ? cause.message : '未能完成操作，請稍後再試。');
    } finally {
      if (requests.current(version)) { operation.current = null; setPending(null); }
    }
  }
  async function fetchKeys(session: AccessSession) {
    const result = await requests.call('/keys', 'GET', undefined, session.sessionToken);
    if (!Array.isArray(result.keys)) throw new AgentAccessRequestError('未能讀取連線列表；現有資料未更新。');
    const confirmed = result.keys.map(readAgentKey);
    setKeys(confirmed); setCreateUnconfirmed(false);
  }
  function signIn(event: React.FormEvent) {
    event.preventDefault();
    if (!password) return;
    void run('login', async () => {
      const result = await requests.call('/session', 'POST', { userId: user.id, password });
      if (typeof result.sessionToken !== 'string' || !result.sessionToken || !Number.isFinite(Date.parse(result.expiresAt))
        || Date.parse(result.expiresAt) <= Date.now() || !validScopes(result.availableScopes) || result.user?.id !== user.id) {
        throw new AgentAccessRequestError('未能確認目前帳戶的管理驗證，請重新登入。');
      }
      const session: AccessSession = { sessionToken: result.sessionToken, expiresAt: result.expiresAt,
        availableScopes: result.availableScopes, user: { id: result.user.id, name: String(result.user.name || user.username), role: String(result.user.role || '') } };
      setSelectedReads(session.availableScopes.filter(scope =>
        ['directory:read', 'inventory:read', 'courses:read', 'attendance:read', 'shifts:read', 'requests:read'].includes(scope)));
      setPassword(''); setAccess(session); setSelectedWrites([]); setMode('read'); setCreated(null); setKeys(null);
      await fetchKeys(session);
    });
  }
  function createKey(event: React.FormEvent) {
    event.preventDefault();
    if (!access || !label.trim() || !chosenScopes.length || created || createUnconfirmed || keys === null) return;
    void run('create', async () => {
      let result: any;
      try { result = await requests.call('/keys', 'POST', { label: label.trim(), scopes: chosenScopes, expiresInDays }, access.sessionToken); }
      catch (cause) {
        if (cause instanceof AgentAccessRequestError && !cause.stale && (cause.status === 0 || cause.status >= 500)) setCreateUnconfirmed(true);
        throw cause;
      }
      let confirmedKey: KeyRecord;
      try { confirmedKey = readAgentKey(result.key); }
      catch (cause) { setCreateUnconfirmed(true); throw cause; }
      if (typeof result.token !== 'string' || !result.token) {
        setCreateUnconfirmed(true);
        throw new AgentAccessRequestError('建立結果缺少 token，請先重新讀取列表核對；不要重複提交。');
      }
      setCreated({ key: confirmedKey, token: result.token });
      setKeys(previous => [confirmedKey, ...(previous ?? []).filter(key => key.id !== confirmedKey.id)]);
      setLabel(''); setRevokeId(null); notify('已建立個人 Agent 連線，請先複製或下載 token。', 'success');
    });
  }
  function revokeKey(record: KeyRecord) {
    if (!access) return;
    void run(`revoke:${record.id}`, async () => {
      const result = await requests.call(`/keys/${encodeURIComponent(record.id)}`, 'DELETE', undefined, access.sessionToken);
      if (result.revoked !== true) throw new AgentAccessRequestError('未能確認撤銷結果，請重新讀取列表核對。');
      setKeys(previous => previous?.map(key => key.id === record.id ? { ...key, revoked: true } : key) ?? null);
      if (created?.key.id === record.id) setCreated(null);
      setRevokeId(null); notify('已撤銷這條 Agent 連線。', 'success');
    });
  }
  async function copy(value: string, description: string) {
    try { await navigator.clipboard.writeText(value); notify(`已複製${description}。`, 'success'); }
    catch { notify('未能使用剪貼簿，請選取畫面文字手動複製。', 'error'); }
  }
  function downloadCredential() {
    if (!created) return;
    try {
      const blob = new Blob([JSON.stringify({ baseUrl: apiBase, token: created.token, expiresAt: created.key.expiresAt,
        scopes: created.key.scopes, keyId: created.key.id, discovery: { identity: apiBase + '/me', operations: apiBase + '/openapi.json' } }, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob), anchor = document.createElement('a');
      anchor.href = url; anchor.download = `icancode-agent-${created.key.id.replace(/[^A-Za-z0-9_-]/g, '_')}.json`;
      try { anchor.click(); } finally { setTimeout(() => URL.revokeObjectURL(url), 1000); }
    } catch { notify('未能下載設定，請先複製 token。', 'error'); }
  }

  return <section className="mx-auto max-w-5xl space-y-5 pb-8" aria-labelledby="agent-connections-title">
    <header className="flex flex-wrap items-start justify-between gap-4">
      <div className="flex items-center gap-3">
        <div className="rounded-2xl bg-brand-blue/10 p-3 text-brand-blue"><Bot size={24} aria-hidden="true" /></div>
        <div><h1 id="agent-connections-title" className="text-2xl font-bold text-gray-900 dark:text-white">我的 AI Agent</h1>
          <p className="mt-1 text-sm text-gray-500 dark:text-gray-400">連接自己的 Agent，使用自己帳戶獲准的資料與操作。</p></div>
      </div>
      <span className="max-w-full break-all rounded-full border border-brand-blue/20 bg-brand-blue/5 px-3 py-2 text-xs font-bold text-brand-blue">{user.fullName || user.username}</span>
    </header>

    {error && <div role="alert" className="flex gap-3 rounded-2xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-200"><AlertCircle size={20} className="shrink-0" /><span className="min-w-0 break-words">{error}</span></div>}

    {!access ? <div className={`${panel} p-5 sm:p-6`}>
      <div className="mb-5 flex items-center gap-2 text-gray-900 dark:text-white"><ShieldCheck size={21} className="text-brand-blue" /><h2 className="text-lg font-bold">驗證目前帳戶</h2></div>
      <p className="mb-5 max-w-2xl text-sm leading-6 text-gray-500 dark:text-gray-400">管理連線前，請重新輸入自己的 Portal 密碼。驗證只在本頁短暫有效，不會儲存到瀏覽器。</p>
      <form onSubmit={signIn} className="max-w-md space-y-4">
        <label className="block text-sm font-medium">帳戶<input className={`${inputClass} mt-2`} value={user.username} readOnly autoComplete="username" /></label>
        <label className="block text-sm font-medium" htmlFor="agent-password">Portal 密碼<input id="agent-password" type="password" autoComplete="current-password" className={`${inputClass} mt-2`} value={password} onChange={event => setPassword(event.target.value)} disabled={busy} required /></label>
        <button type="submit" className={primaryButton} disabled={busy || !password}>{pending === 'login' ? <Loader2 size={17} className="animate-spin" /> : <KeyRound size={17} />}驗證並管理連線</button>
      </form>
    </div> : <>
      {created && <div className="rounded-3xl border border-brand-blue/30 bg-blue-50/90 p-5 dark:bg-blue-950/30 sm:p-6" role="region" aria-labelledby="agent-token-title">
        <div className="flex items-start justify-between gap-3"><div><h2 id="agent-token-title" className="flex items-center gap-2 text-lg font-bold"><Check size={20} className="text-brand-blue" />連線已建立：{created.key.label}</h2><p className="mt-2 text-sm text-gray-600 dark:text-gray-300">Token 只在這次顯示。請交給自己的 Agent，勿貼到公開對話；關閉後無法再次查看。</p></div></div>
        <label htmlFor="agent-created-token" className="mt-4 block text-xs font-bold text-gray-600 dark:text-gray-300">個人 Agent token</label>
        <textarea id="agent-created-token" className={`${inputClass} mt-2 min-h-[88px] resize-y break-all font-mono text-xs`} value={created.token} readOnly spellCheck={false} autoComplete="off" />
        <div className="mt-4 flex flex-wrap gap-2"><button className={primaryButton} type="button" onClick={() => void copy(created.token, 'token')}><Copy size={16} />複製 token</button><button className={secondaryButton} type="button" onClick={downloadCredential}><Download size={16} />下載連線設定</button><button className={secondaryButton} type="button" onClick={() => setCreated(null)}><X size={16} />已儲存，關閉</button></div>
      </div>}

      <div className={`${panel} p-5 sm:p-6`}>
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3"><div><h2 className="text-lg font-bold">建立連線</h2><p className="mt-1 text-sm text-gray-500 dark:text-gray-400">預設只讀。需要 Agent 代為提交時，再選擇可用操作。</p></div><span className="text-xs text-gray-500">管理驗證至 {formatDate(access.expiresAt)}</span></div>
        <form onSubmit={createKey} className="space-y-4">
          <div className="grid gap-4 sm:grid-cols-[1fr_160px]"><label className="block text-sm font-medium" htmlFor="agent-label">連線名稱<input id="agent-label" className={`${inputClass} mt-2`} value={label} onChange={event => setLabel(event.target.value)} maxLength={60} placeholder="例如：我的教學助理" disabled={busy || Boolean(created)} required /></label>
            <label className="block text-sm font-medium" htmlFor="agent-expiry">有效期<select id="agent-expiry" className={`${inputClass} mt-2`} value={expiresInDays} onChange={event => setExpiresInDays(Number(event.target.value) as 7 | 30 | 90)} disabled={busy || Boolean(created)}><option value={7}>7 日</option><option value={30}>30 日</option><option value={90}>90 日</option></select></label></div>
          <div role="group" aria-label="連線操作權限" className="inline-flex max-w-full flex-wrap gap-1 rounded-2xl bg-gray-100 p-1 dark:bg-dark-bg"><button type="button" aria-pressed={mode === 'read'} disabled={busy || Boolean(created)} onClick={() => setMode('read')} className={`min-h-[44px] rounded-xl px-4 text-sm font-bold ${mode === 'read' ? 'bg-white text-brand-blue shadow-sm dark:bg-dark-card' : 'text-gray-500'}`}>只讀</button><button type="button" aria-pressed={mode === 'write'} disabled={busy || Boolean(created) || !writeScopes.length} onClick={() => setMode('write')} className={`min-h-[44px] rounded-xl px-4 text-sm font-bold ${mode === 'write' ? 'bg-white text-brand-blue shadow-sm dark:bg-dark-card' : 'text-gray-500'}`}>讀取與指定操作</button></div>
          {[
            { title: '允許讀取', scopes: readScopes, selected: selectedReads, update: setSelectedReads },
            ...(mode === 'write' ? [{ title: '允許寫入或批核', scopes: writeScopes, selected: selectedWrites, update: setSelectedWrites }] : []),
          ].map(group => (
            <fieldset key={group.title} className="min-w-0">
              <legend className="mb-2 text-sm font-semibold">{group.title}</legend>
              <div className="grid gap-2 sm:grid-cols-2">
                {group.scopes.map(scope => (
                  <label key={scope} className="flex min-h-[44px] cursor-pointer items-center gap-3 rounded-xl border border-gray-200 px-3 py-2 text-sm dark:border-dark-border">
                    <input type="checkbox" className="h-4 w-4 shrink-0 accent-brand-blue"
                      checked={group.selected.includes(scope)} disabled={busy || Boolean(created)}
                      onChange={event => {
                        const checked = event.currentTarget.checked;
                        const required = reviewReadScope(scope);
                        if (checked && required) setSelectedReads(previous => previous.includes(required) ? previous : [...previous, required]);
                        if (!checked && scope.endsWith(':read')) {
                          setSelectedWrites(previous => previous.filter(write => reviewReadScope(write) !== scope));
                        }
                        group.update(previous => checked ? [...previous, scope] : previous.filter(value => value !== scope));
                      }} />
                    <span>{scopeNames[scope]}</span>
                  </label>
                ))}
              </div>
            </fieldset>
          ))}
          <p className="text-xs leading-5 text-gray-500">
            {access.user.role === 'master' ? 'Master 管理權限涵蓋全校。批核或管理課程會同時開啟相應讀取權限。更改排堂前，請核對課堂、導師、助教及課酬。' : '分校資料限所屬分校，到校課堂限本人目前獲派的課堂。'}
            報更、報銷及申請按原有流程審批。到校簽到由本人確認到場後即時記錄。
          </p>
          {createUnconfirmed && <p role="status" className="text-sm text-amber-700 dark:text-amber-300">建立結果未確認。請先重新讀取下方列表核對；如已有新連線但未取得 token，可撤銷後再建立。</p>}
          <button type="submit" className={primaryButton} disabled={busy || !label.trim() || !chosenScopes.length || Boolean(created) || createUnconfirmed || keys === null}>{pending === 'create' ? <Loader2 size={17} className="animate-spin" /> : <Plus size={17} />}建立個人連線</button>
        </form>
      </div>

      <div className={`${panel} overflow-hidden`}>
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-gray-100 p-5 dark:border-dark-border sm:px-6"><div><h2 className="text-lg font-bold">我的連線</h2><p className="mt-1 text-xs text-gray-500">只顯示由目前帳戶建立的連線。</p></div><button type="button" className={secondaryButton} disabled={busy} onClick={() => void run('list', () => fetchKeys(access))}><RefreshCw size={16} className={pending === 'list' ? 'animate-spin' : ''} />重新讀取</button></div>
        {keys === null ? <p className="p-6 text-sm text-gray-500" role="status">{busy ? '正在讀取連線…' : '尚未成功讀取連線，請按重新讀取。'}</p> : keys.length === 0 ? <div className="p-8 text-center"><KeyRound size={26} className="mx-auto mb-3 text-gray-400" /><h3 className="font-bold">尚未建立連線</h3><p className="mt-2 text-sm text-gray-500">為自己的 Agent 建立一條只讀連線，隨時可以在這裏撤銷。</p></div> : <ul className="divide-y divide-gray-100 dark:divide-dark-border">{keys.map(record => {
          const isRevoked = revoked(record), expired = Date.parse(record.expiresAt) <= Date.now();
          return <li key={record.id} className="space-y-3 p-5 sm:px-6"><div className="flex flex-wrap items-start justify-between gap-3"><div className="min-w-0"><div className="flex flex-wrap items-center gap-2"><h3 className="break-all font-bold">{record.label}</h3><span className={`rounded-full px-2 py-1 text-[11px] font-bold ${isRevoked || expired ? 'bg-gray-100 text-gray-500 dark:bg-dark-bg' : 'bg-teal-50 text-teal-700 dark:bg-teal-950/40 dark:text-teal-300'}`}>{isRevoked ? '已撤銷' : expired ? '已到期' : '使用中'}</span></div><div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-gray-500"><span>建立 {formatDate(record.createdAt)}</span><span>到期 {formatDate(record.expiresAt)}</span>{record.revokedAt && <span>撤銷 {formatDate(record.revokedAt)}</span>}</div></div>
            {!isRevoked && !expired && revokeId !== record.id && <button type="button" className={`${secondaryButton} text-red-600 dark:text-red-400`} disabled={busy} onClick={() => setRevokeId(record.id)}>撤銷連線</button>}</div>
            <div className="flex flex-wrap gap-1.5">{record.scopes.map(scope => <span key={scope} className={`rounded-lg px-2 py-1 text-xs ${scope.endsWith(':write') ? 'bg-blue-50 text-brand-blue dark:bg-blue-950/40' : 'bg-gray-50 text-gray-500 dark:bg-dark-bg'}`}>{scopeNames[scope]}</span>)}</div>
            {revokeId === record.id && <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-red-50 p-3 dark:bg-red-950/20"><p className="text-sm text-red-700 dark:text-red-300">確定撤銷？使用此 token 的 Agent 將失去連線權限。</p><div className="flex gap-2"><button type="button" className={secondaryButton} disabled={busy} onClick={() => setRevokeId(null)}>取消</button><button type="button" className="min-h-[44px] rounded-xl bg-red-600 px-3 py-2 text-sm font-bold text-white disabled:opacity-50" disabled={busy} onClick={() => revokeKey(record)}>{pending === `revoke:${record.id}` ? '撤銷中…' : '確認撤銷'}</button></div></div>}
          </li>;
        })}</ul>}
      </div>
      <div className="rounded-2xl border border-gray-200/70 bg-white/40 p-4 text-sm dark:border-dark-border dark:bg-dark-card/50"><p className="font-bold">Agent API 位址</p><div className="mt-2 flex flex-wrap items-center gap-2"><code className="min-w-0 break-all text-xs text-gray-600 dark:text-gray-300">{apiBase}</code><button type="button" className={secondaryButton} onClick={() => void copy(apiBase, 'API 位址')}><Copy size={14} />複製位址</button></div><p className="mt-2 text-xs leading-5 text-gray-500">使用 Bearer token 連線；先讀取 /me 核對自己的權限，再從 /openapi.json 取得操作說明。</p></div>
    </>}
  </section>;
}

// A changed Portal owner remounts all sensitive state before the new owner's UI renders.
export default function AgentConnections(props: Props) { return <AgentConnectionAccount key={props.user.id} {...props} />; }
