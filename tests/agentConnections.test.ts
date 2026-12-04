import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
import { transformSync } from 'esbuild';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import AgentConnections, {
  AgentAccessRequests,
  AgentAccessRequestError,
  readAgentKey,
  agentPermissionDiff,
  toggleAgentPermission,
  PermissionChoices,
} from '../pages/AgentConnections';
import { AGENT_COMMENT } from '../lib/agentGuide';
import { AGENT_SCOPES, reviewReadScope, type AgentScope } from '../lib/agentTypes';
import { UserRole } from '../types';

const key = {
  id: 'fixture-key',
  label: '私人助理',
  scopes: ['directory:read'],
  createdAt: '2026-12-01T01:00:00Z',
  expiresAt: '2027-03-01T01:00:00Z',
};
const session = {
  sessionToken: 'fixture-management-only',
  expiresAt: '2030-01-01T00:00:00Z',
  availableScopes: ['directory:read'],
  user: { id: 'owner-1', name: '測試導師', role: 'tutor' },
};
const user = {
  id: 'owner-1',
  username: 'fixture-owner',
  fullName: '測試導師',
  role: UserRole.TUTOR,
  branchId: 'main',
};
function handler(name: string, context: Record<string, any>) {
  const file = fs.readFileSync(new URL('../pages/AgentConnections.tsx', import.meta.url), 'utf8');
  const source = ts.createSourceFile(
    'AgentConnections.tsx',
    file,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TSX,
  );
  let declaration = '';
  const visit = (node: ts.Node) => {
    if (ts.isFunctionDeclaration(node) && node.name?.text === name)
      declaration = node.getText(source).replace(/^export /, '');
    ts.forEachChild(node, visit);
  };
  visit(source);
  assert.ok(declaration, `Missing actual page handler ${name}`);
  const sandbox: any = { AgentAccessRequestError, readAgentKey, agentPermissionDiff, ...context };
  vm.createContext(sandbox);
  vm.runInContext(transformSync(`${declaration}\nglobalThis.invoke = ${name};`, { loader: 'tsx' }).code, sandbox);
  return sandbox;
}
function formFixture(reply: any = { key, token: 'fixture-agent-one-time-token' }) {
  const changes: string[] = [],
    state: any = { keys: [], label: 'keep this draft', created: null, uncertain: false };
  let work: Promise<void> | undefined;
  const ctx: any = {
    user,
    access: session,
    label: state.label,
    chosenScopes: ['directory:read'],
    expiresInDays: 30,
    keys: [],
    created: null,
    createUnconfirmed: false,
    requests: { call: async () => reply },
    run: (_name: string, action: () => Promise<void>) => {
      work = action();
      return work;
    },
    setCreated: (value: any) => {
      state.created = value;
      changes.push('created');
    },
    setKeys: (value: any) => {
      state.keys = typeof value === 'function' ? value(state.keys) : value;
      changes.push('keys');
    },
    setLabel: (value: any) => {
      state.label = value;
      changes.push('label');
    },
    setCreateUnconfirmed: (value: any) => {
      state.uncertain = value;
    },
    setRevokeId: () => changes.push('revoke-id'),
    notify: (_message: string, kind: string) => changes.push(`notice:${kind}`),
  };
  return { ctx, state, changes, work: () => work! };
}

test('default transport calls browser fetch with the global receiver', async (t) => {
  let calls = 0;
  // WebKit's native fetch validates its receiver; arrow-only mocks hide this failure.
  t.mock.method(
    globalThis,
    'fetch',
    async function (this: typeof globalThis, input: RequestInfo | URL, init?: RequestInit) {
      assert.equal(this, globalThis, 'native fetch must not receive the AgentAccessRequests instance');
      assert.equal(input, '/api/agent-access/v1/keys');
      assert.equal(init?.method, 'GET');
      calls++;
      return new Response(JSON.stringify({ keys: [] }), { headers: { 'Content-Type': 'application/json' } });
    },
  );
  const result = await new AgentAccessRequests().call('/keys', 'GET', undefined, 'fixture-management-only');
  assert.deepEqual(result, { keys: [] });
  assert.equal(calls, 1);
});

test('management client puts its bearer only in headers and does not cache credentials', async () => {
  let seen: { url: string; init: RequestInit } | null = null;
  const client = new AgentAccessRequests((async (url, init) => {
    seen = { url: String(url), init: init! };
    return new Response(JSON.stringify({ keys: [] }), { status: 200 });
  }) as typeof fetch);
  await client.call('/keys', 'GET', undefined, session.sessionToken);
  assert.equal(seen!.url, '/api/agent-access/v1/keys');
  assert.equal((seen!.init.headers as Record<string, string>).Authorization, `Bearer ${session.sessionToken}`);
  assert.equal(seen!.init.cache, 'no-store');
  assert.equal(seen!.init.credentials, 'omit');
  assert.equal(seen!.init.redirect, 'error');
  assert.ok(seen!.init.signal instanceof AbortSignal);
  assert.equal(seen!.url.includes(session.sessionToken), false);
});

test('logout, owner change or expiry aborts pending requests and rejects even a transport that ignores abort', async () => {
  let release!: (value: Response) => void;
  let signal: AbortSignal | null = null;
  const client = new AgentAccessRequests(((_url, init) => {
    signal = init!.signal as AbortSignal;
    return new Promise((resolve) => {
      release = resolve;
    });
  }) as typeof fetch);
  const pending = client.call('/keys', 'GET', undefined, session.sessionToken);
  client.invalidate();
  assert.equal(signal!.aborted, true);
  release(new Response(JSON.stringify({ keys: [{ ...key, label: 'Previous owner key' }] })));
  await assert.rejects(pending, (error) => error instanceof AgentAccessRequestError && error.stale);
});

test('HTML fallback, HTTP failures and malformed JSON never look like a successful empty list', async () => {
  for (const response of [
    new Response('<html>SPA fallback</html>'),
    new Response(JSON.stringify({ error: { message: 'Expired' } }), { status: 401 }),
    new Response('null'),
  ]) {
    const client = new AgentAccessRequests((async () => response) as typeof fetch);
    await assert.rejects(client.call('/keys', 'GET', undefined, 'fixture'), AgentAccessRequestError);
  }
});

test('list parser discards unexpected token/hash fields and rejects invalid expiry/revocation dates', () => {
  const safe = readAgentKey({
    ...key,
    token: 'never-retain',
    tokenHash: 'never-retain',
    sessionToken: 'never-retain',
  });
  assert.equal(JSON.stringify(safe).includes('never-retain'), false);
  assert.throws(() => readAgentKey({ ...key, expiresAt: 'invalid' }), AgentAccessRequestError);
  assert.throws(() => readAgentKey({ ...key, revokedAt: 'invalid' }), AgentAccessRequestError);
});

test('actual create handler reveals token only after confirmation and retains draft on ambiguous failure', async () => {
  const success = formFixture();
  handler('createKey', success.ctx).invoke({ preventDefault() {} });
  await success.work();
  assert.equal(success.state.created.token, 'fixture-agent-one-time-token');
  assert.equal(success.state.keys[0].id, key.id);
  assert.equal(success.state.label, '');
  assert.ok(success.changes.includes('notice:success'));

  const failure = formFixture();
  failure.ctx.requests.call = async () => {
    throw new AgentAccessRequestError('timeout');
  };
  handler('createKey', failure.ctx).invoke({ preventDefault() {} });
  await assert.rejects(failure.work(), AgentAccessRequestError);
  assert.equal(failure.state.label, 'keep this draft');
  assert.equal(failure.state.created, null);
  assert.equal(failure.state.keys.length, 0);
  assert.equal(failure.state.uncertain, true);
  assert.deepEqual(failure.changes, []);
});

test('actual create handler does not retry while a token is still displayed or creation needs reconciliation', () => {
  for (const guard of [{ created: { key, token: 'shown-once' } }, { createUnconfirmed: true }, { keys: null }]) {
    const fixture = formFixture();
    Object.assign(fixture.ctx, guard);
    handler('createKey', fixture.ctx).invoke({ preventDefault() {} });
    assert.equal(fixture.work(), undefined);
    assert.deepEqual(fixture.changes, []);
  }
});

test('actual list refresh retains confirmed list on failure and accepts authoritative empty results', async () => {
  const fixture = formFixture();
  fixture.state.keys = [key];
  fixture.ctx.requests.call = async () => {
    throw new AgentAccessRequestError('503', 503);
  };
  await assert.rejects(handler('fetchKeys', fixture.ctx).invoke(session));
  assert.equal(fixture.state.keys[0].id, key.id);
  fixture.ctx.requests.call = async () => ({ keys: [] });
  await handler('fetchKeys', fixture.ctx).invoke(session);
  assert.equal(fixture.state.keys.length, 0);
});

test('actual reauthentication rejects a successful response belonging to a different Portal user', async () => {
  const fixture = formFixture();
  let submitted: any;
  Object.assign(fixture.ctx, {
    password: 'fixture-password',
    validScopes: (scopes: unknown) => Array.isArray(scopes),
    setPassword: () => fixture.changes.push('password'),
    setAccess: () => fixture.changes.push('access'),
    setSelectedWrites: () => fixture.changes.push('writes'),
    setMode: () => fixture.changes.push('mode'),
    fetchKeys: async () => fixture.changes.push('list'),
  });
  fixture.ctx.requests.call = async (_path: string, _method: string, body: any) => {
    submitted = body;
    return { ...session, user: { ...session.user, id: 'different-owner' } };
  };
  handler('signIn', fixture.ctx).invoke({ preventDefault() {} });
  await assert.rejects(fixture.work(), AgentAccessRequestError);
  assert.equal(submitted.userId, user.id);
  assert.equal(submitted.password, 'fixture-password');
  assert.deepEqual(fixture.changes, []);
});

test('actual operation guard prevents double-submit before React rerenders', async () => {
  const requests = new AgentAccessRequests(),
    operation = { current: null as string | null };
  let release!: () => void,
    calls = 0;
  const action = () => {
    calls++;
    return new Promise<void>((resolve) => {
      release = resolve;
    });
  };
  const run = handler('run', {
    requests,
    operation,
    setPending() {},
    setError() {},
    setAccess() {},
    setKeys() {},
    setCreated() {},
    setRevokeId() {},
  }).invoke;
  const first = run('create', action);
  await run('create', action);
  assert.equal(calls, 1);
  release();
  await first;
  assert.equal(operation.current, null);
});

test('actual revoke handler never hides an active key on failed or unconfirmed DELETE', async () => {
  for (const response of [{ revoked: false }, { revoked: true }]) {
    const fixture = formFixture(response);
    fixture.state.keys = [key];
    fixture.ctx.revokeId = key.id;
    handler('revokeKey', fixture.ctx).invoke(key);
    if (!response.revoked) {
      await assert.rejects(fixture.work(), AgentAccessRequestError);
      assert.equal(fixture.state.keys[0].revoked, undefined);
      assert.deepEqual(fixture.changes, []);
    } else {
      await fixture.work();
      assert.equal(fixture.state.keys[0].revoked, true);
      assert.ok(fixture.changes.includes('notice:success'));
    }
  }
});

test('owner wrapper remounts sensitive state and initial markup only shows password reauthentication', () => {
  const first = AgentConnections({ user, notify() {} }),
    second = AgentConnections({ user: { ...user, id: 'owner-2' }, notify() {} });
  assert.equal(first.key, 'owner-1');
  assert.equal(second.key, 'owner-2');
  const html = renderToStaticMarkup(React.createElement(AgentConnections, { user, notify() {} }));
  assert.match(html, /驗證目前帳戶/);
  assert.match(html, /type="password"/);
  assert.match(html, /autocomplete="current-password"/i);
  assert.equal(html.includes('建立個人連線'), false);
  assert.equal(html.includes('fixture-management-only'), false);
});

const firstVersion = 'a'.repeat(64),
  nextVersion = 'b'.repeat(64);
const scopeKey = {
  ...key,
  version: firstVersion,
  expiresAt: '2030-01-01T00:00:00Z',
  scopes: ['directory:read', 'inventory:read'] as AgentScope[],
};
function permissionFixture(reply?: any) {
  const state: any = {
    keys: [scopeKey],
    draft: {
      baseline: scopeKey,
      scopes: ['directory:read', 'courses:read'],
      confirming: true,
      requiresReload: false,
    },
    created: { key: scopeKey, token: 'existing-token-never-reissued' },
    notices: [],
    calls: [],
  };
  let work: Promise<void> | undefined;
  const ctx: any = {
    access: { ...session, availableScopes: ['directory:read', 'inventory:read', 'courses:read'] },
    permissionDraft: state.draft,
    keys: state.keys,
    revoked: (row: any) => Boolean(row.revoked || row.revokedAt || row.status === 'revoked'),
    requests: {
      call: async (...args: any[]) => {
        state.calls.push(args);
        return (
          reply ?? { confirmed: true, key: { ...scopeKey, scopes: state.draft.scopes, version: nextVersion } }
        );
      },
    },
    run: (_name: string, action: () => Promise<void>) => {
      work = action();
      return work;
    },
    setKeys: (value: any) => {
      state.keys = typeof value === 'function' ? value(state.keys) : value;
    },
    setCreated: (value: any) => {
      state.created = typeof value === 'function' ? value(state.created) : value;
    },
    setPermissionDraft: (value: any) => {
      state.draft = typeof value === 'function' ? value(state.draft) : value;
    },
    notify: (_message: string, kind: string) => state.notices.push(kind),
  };
  return { state, ctx, work: () => work };
}

test('permission toggles keep required reads coupled and cannot add an unavailable operation', () => {
  const available: AgentScope[] = ['courses-manage:read', 'courses-manage:write', 'inventory:read'];
  assert.deepEqual(toggleAgentPermission([], 'courses-manage:write', true, available), [
    'courses-manage:read',
    'courses-manage:write',
  ]);
  assert.deepEqual(
    toggleAgentPermission(
      ['courses-manage:read', 'courses-manage:write', 'inventory:read'],
      'courses-manage:read',
      false,
      available,
    ),
    ['inventory:read'],
  );
  assert.deepEqual(toggleAgentPermission(['inventory:read'], 'expenses-review:write', true, available), [
    'inventory:read',
  ]);
  assert.deepEqual(
    toggleAgentPermission(['expenses-review:write'], 'expenses-review:write', false, available),
    [],
  );
  assert.deepEqual(agentPermissionDiff(['inventory:read', 'directory:read'], ['directory:read', 'courses:read']), {
    added: ['courses:read'],
    removed: ['inventory:read'],
  });
});

test('leave and schedule writes are independent opt-ins sharing a read that clears both when removed', () => {
  const available: AgentScope[] = [
    'courses-manage:read',
    'courses-manage:write',
    'course-leave:write',
    'inventory:read',
  ];
  assert.equal(reviewReadScope('course-leave:write'), 'courses-manage:read');
  assert.deepEqual(toggleAgentPermission([], 'course-leave:write', true, available), [
    'courses-manage:read',
    'course-leave:write',
  ]);
  assert.deepEqual(toggleAgentPermission([], 'courses-manage:write', true, available), [
    'courses-manage:read',
    'courses-manage:write',
  ]);
  const both: AgentScope[] = [
    'inventory:read',
    'courses-manage:read',
    'courses-manage:write',
    'course-leave:write',
  ];
  assert.deepEqual(toggleAgentPermission(both, 'courses-manage:read', false, available), ['inventory:read']);
  assert.deepEqual(toggleAgentPermission(both, 'courses-manage:write', false, available), [
    'inventory:read',
    'courses-manage:read',
    'course-leave:write',
  ]);
  assert.deepEqual(toggleAgentPermission(both, 'course-leave:write', false, available), [
    'inventory:read',
    'courses-manage:read',
    'courses-manage:write',
  ]);
  assert.deepEqual(toggleAgentPermission([], 'course-leave:write', true, ['course-leave:write']), []);
});

test('stock ledger is an independent read opt-in and never implicitly grants inventory or write access', () => {
  const available: AgentScope[] = ['inventory:read', 'stock-ledger:read'];
  assert.equal(reviewReadScope('stock-ledger:read'), undefined);
  assert.deepEqual(toggleAgentPermission([], 'inventory:read', true, available), ['inventory:read']);
  assert.deepEqual(toggleAgentPermission([], 'stock-ledger:read', true, available), ['stock-ledger:read']);
  assert.deepEqual(
    toggleAgentPermission(['inventory:read', 'stock-ledger:read'], 'stock-ledger:read', false, available),
    ['inventory:read'],
  );
  assert.deepEqual(toggleAgentPermission(['inventory:read'], 'stock-ledger:read', true, ['inventory:read']), [
    'inventory:read',
  ]);
});

test('stock receipt and adjustment writes are independent and removing their shared inventory read clears both', () => {
  const available: AgentScope[] = [
    'inventory:read',
    'stock-restock:write',
    'stock-adjust:write',
    'stock-ledger:read',
  ];
  for (const scope of ['stock-restock:write', 'stock-adjust:write'] as AgentScope[]) {
    assert.equal(reviewReadScope(scope), 'inventory:read');
    assert.deepEqual(toggleAgentPermission([], scope, true, available), ['inventory:read', scope]);
    assert.deepEqual(
      toggleAgentPermission([], scope, true, [scope]),
      [],
      'A write cannot be selected without its prerequisite',
    );
  }
  const both: AgentScope[] = ['inventory:read', 'stock-ledger:read', 'stock-restock:write', 'stock-adjust:write'];
  assert.deepEqual(toggleAgentPermission(both, 'inventory:read', false, available), ['stock-ledger:read']);
  assert.deepEqual(toggleAgentPermission(both, 'stock-restock:write', false, available), [
    'inventory:read',
    'stock-ledger:read',
    'stock-adjust:write',
  ]);
  assert.deepEqual(toggleAgentPermission(both, 'stock-adjust:write', false, available), [
    'inventory:read',
    'stock-ledger:read',
    'stock-restock:write',
  ]);
});

test('rendered stock writes distinguish added quantity from absolute target and disclose all-branch read without ledger expansion', () => {
  const html = renderToStaticMarkup(
    React.createElement(PermissionChoices, {
      available: ['inventory:read', 'stock-restock:write', 'stock-adjust:write'],
      selected: ['inventory:read'],
      disabled: false,
      onChange() {},
    }),
  );
  for (const label of [
    '入貨（指定分校或倉庫）',
    '調整庫存（指定分校或倉庫）',
    '正整數新增數量',
    '目標庫存，可為 0',
    '先預覽',
    '全校教材及庫存讀取',
    '流水帳仍只限本分校',
  ])
    assert.ok(html.includes(label), label);
  assert.equal((html.match(/checked=""/g) || []).length, 1, 'Neither stock write is preselected');
  const nonMaster = renderToStaticMarkup(
    React.createElement(PermissionChoices, {
      available: ['inventory:read', 'stock-ledger:read'],
      selected: ['inventory:read'],
      disabled: false,
      onChange() {},
    }),
  );
  assert.equal(nonMaster.includes('入貨（指定分校或倉庫）'), false);
  assert.equal(nonMaster.includes('調整庫存（指定分校或倉庫）'), false);
});

test('actual Master and Admin sign-in never preselects available stock ledger access', async () => {
  for (const role of ['master', 'admin']) {
    const fixture = formFixture();
    let reads: AgentScope[] = [],
      writes: AgentScope[] = [],
      mode = '';
    Object.assign(fixture.ctx, {
      password: 'fixture-password',
      validScopes: (value: unknown) =>
        Array.isArray(value) && value.every((scope) => AGENT_SCOPES.includes(scope)),
      setPassword() {},
      setAccess() {},
      setSelectedReads(value: AgentScope[]) {
        reads = value;
      },
      setSelectedWrites(value: AgentScope[]) {
        writes = value;
      },
      setMode(value: string) {
        mode = value;
      },
      fetchKeys: async () => {},
    });
    fixture.ctx.requests.call = async () => ({
      ...session,
      availableScopes: ['inventory:read', 'stock-ledger:read'],
      user: { ...session.user, role },
    });
    handler('signIn', fixture.ctx).invoke({ preventDefault() {} });
    await fixture.work();
    assert.equal(mode, 'read', role);
    assert.deepEqual(Array.from(reads), ['inventory:read'], role);
    assert.deepEqual(Array.from(writes), [], role);
  }
});

test('ledger checkbox explains Master/Admin home-branch read-only access and is absent for tutors and trainees', () => {
  const html = renderToStaticMarkup(
    React.createElement(PermissionChoices, {
      available: ['inventory:read', 'stock-ledger:read'],
      selected: ['inventory:read'],
      disabled: false,
      onChange() {},
    }),
  );
  assert.match(html, /本分校庫存流水帳/);
  assert.match(html, /只供 Master／Admin/);
  assert.match(html, /Master 亦只限本分校/);
  assert.match(html, /不會調整庫存或新增流水/);
  assert.equal((html.match(/checked=""/g) || []).length, 1, 'Only inventory is selected');
  const trainee = renderToStaticMarkup(
    React.createElement(PermissionChoices, {
      available: ['courses:read'],
      selected: [],
      disabled: false,
      onChange() {},
    }),
  );
  assert.equal(trainee.includes('本分校庫存流水帳'), false);
  const tutor = renderToStaticMarkup(
    React.createElement(PermissionChoices, {
      available: ['inventory:read', 'courses:read'],
      selected: ['inventory:read'],
      disabled: false,
      onChange() {},
    }),
  );
  assert.equal(tutor.includes('本分校庫存流水帳'), false);
});

test('actual Master sign-in still defaults to basic reads and no write scope, including new leave capability', async () => {
  const fixture = formFixture();
  const selected: { reads: AgentScope[]; writes: AgentScope[]; mode: string } = {
    reads: [],
    writes: [],
    mode: '',
  };
  Object.assign(fixture.ctx, {
    password: 'fixture-password',
    validScopes: (value: unknown) => Array.isArray(value) && value.every((scope) => AGENT_SCOPES.includes(scope)),
    setPassword() {},
    setAccess() {},
    setSelectedReads(value: AgentScope[]) {
      selected.reads = value;
    },
    setSelectedWrites(value: AgentScope[]) {
      selected.writes = value;
    },
    setMode(value: string) {
      selected.mode = value;
    },
    fetchKeys: async () => {},
  });
  fixture.ctx.requests.call = async () => ({
    ...session,
    availableScopes: [...AGENT_SCOPES],
    user: { ...session.user, role: 'master' },
  });
  handler('signIn', fixture.ctx).invoke({ preventDefault() {} });
  await fixture.work();
  assert.equal(selected.mode, 'read');
  assert.deepEqual(Array.from(selected.writes), []);
  assert.equal(selected.reads.includes('courses-manage:read'), false);
  for (const scope of [
    'course-leave:write',
    'courses-manage:write',
    'stock-restock:write',
    'stock-adjust:write',
  ] as AgentScope[])
    assert.equal(selected.writes.includes(scope), false);
});

test('rendered leave option states pending-only and pay-sensitive dependency, absent from unprivileged choices', () => {
  const html = renderToStaticMarkup(
    React.createElement(PermissionChoices, {
      available: ['courses-manage:read', 'courses-manage:write', 'course-leave:write'],
      selected: [],
      disabled: false,
      onChange() {},
    }),
  );
  assert.match(html, /代到校導師或助教請假/);
  assert.match(html, /只提交待處理請假/);
  assert.match(html, /不代表已批准、取消課堂或更換導師/);
  assert.match(html, /包含課酬/);
  assert.equal(html.includes('checked=""'), false);
  const tutor = renderToStaticMarkup(
    React.createElement(PermissionChoices, {
      available: ['courses:read'],
      selected: [],
      disabled: false,
      onChange() {},
    }),
  );
  assert.equal(tutor.includes('代到校導師或助教請假'), false);
});

test('actual permission save sends the confirmed version, publishes only acknowledged scopes, and keeps the same token', async () => {
  const fixture = permissionFixture();
  handler('savePermissions', fixture.ctx).invoke();
  await fixture.work();
  assert.equal(fixture.state.calls.length, 1);
  const [path, method, body, token] = fixture.state.calls[0];
  assert.equal(path, '/keys/fixture-key/scopes');
  assert.equal(method, 'PUT');
  assert.equal(body.expectedVersion, firstVersion);
  assert.deepEqual(body.scopes, ['directory:read', 'courses:read']);
  assert.equal(token, session.sessionToken);
  assert.equal(fixture.state.keys[0].version, nextVersion);
  assert.deepEqual(fixture.state.keys[0].scopes, ['directory:read', 'courses:read']);
  assert.equal(fixture.state.created.token, 'existing-token-never-reissued');
  assert.equal(fixture.state.created.key.version, nextVersion);
  assert.equal(fixture.state.draft, null);
  assert.deepEqual(fixture.state.notices, ['success']);
});

test('actual permission save preserves choices on ambiguous results or conflict and prevents immediate blind resend', async () => {
  for (const failure of [
    new AgentAccessRequestError('conflict', 409),
    new AgentAccessRequestError('timeout'),
    new AgentAccessRequestError('service unavailable', 503),
  ]) {
    const fixture = permissionFixture();
    fixture.ctx.requests.call = async () => {
      throw failure;
    };
    handler('savePermissions', fixture.ctx).invoke();
    await assert.rejects(fixture.work()!, AgentAccessRequestError);
    assert.equal(fixture.state.keys[0].version, firstVersion);
    assert.deepEqual(fixture.state.draft.scopes, ['directory:read', 'courses:read']);
    assert.equal(fixture.state.draft.requiresReload, true);
    assert.equal(fixture.state.draft.confirming, false);
    assert.deepEqual(fixture.state.notices, []);
    const blocked = permissionFixture();
    blocked.ctx.permissionDraft = fixture.state.draft;
    handler('savePermissions', blocked.ctx).invoke();
    assert.equal(blocked.work(), undefined);
  }
});

test('wrong key, missing confirmation/version and mismatched response scopes never become saved permissions', async () => {
  for (const response of [
    { confirmed: false, key: { ...scopeKey, version: nextVersion } },
    { confirmed: true, key: { ...scopeKey, id: 'other-key', version: nextVersion } },
    { confirmed: true, key: { ...scopeKey, version: undefined } },
    { confirmed: true, key: { ...scopeKey, scopes: ['directory:read'], version: nextVersion } },
  ]) {
    const fixture = permissionFixture(response);
    handler('savePermissions', fixture.ctx).invoke();
    await assert.rejects(fixture.work()!, AgentAccessRequestError);
    assert.equal(fixture.state.keys[0].version, firstVersion);
    assert.equal(fixture.state.draft.requiresReload, true);
    assert.deepEqual(fixture.state.notices, []);
  }
});

test('no-op, unconfirmed, stale, revoked or unavailable permission choices cannot submit', () => {
  for (const adjust of [
    (fixture: any) => {
      fixture.ctx.permissionDraft.confirming = false;
    },
    (fixture: any) => {
      fixture.ctx.permissionDraft.scopes = [...scopeKey.scopes];
    },
    (fixture: any) => {
      fixture.ctx.permissionDraft.scopes = [];
    },
    (fixture: any) => {
      fixture.ctx.permissionDraft.scopes = ['shifts-review:write'];
    },
    (fixture: any) => {
      fixture.ctx.keys = [{ ...scopeKey, version: nextVersion }];
    },
    (fixture: any) => {
      fixture.ctx.keys = [{ ...scopeKey, revoked: true }];
    },
    (fixture: any) => {
      fixture.ctx.keys = [{ ...scopeKey, expiresAt: '2020-01-01T00:00:00Z' }];
    },
  ]) {
    const fixture = permissionFixture();
    adjust(fixture);
    handler('savePermissions', fixture.ctx).invoke();
    assert.equal(fixture.work(), undefined);
    assert.deepEqual(fixture.state.calls, []);
  }
});

test('refresh after conflict keeps user choices but resets confirmation against the newly read version', async () => {
  const fixture = permissionFixture();
  fixture.ctx.permissionDraft.requiresReload = true;
  fixture.ctx.fetchKeys = async () => [{ ...scopeKey, scopes: ['directory:read'], version: nextVersion }];
  handler('refreshPermissionDraft', fixture.ctx).invoke();
  await fixture.work();
  assert.equal(fixture.state.draft.baseline.version, nextVersion);
  assert.deepEqual(fixture.state.draft.scopes, ['directory:read', 'courses:read']);
  assert.equal(fixture.state.draft.confirming, false);
  assert.equal(fixture.state.draft.requiresReload, false);
  assert.deepEqual(agentPermissionDiff(fixture.state.draft.baseline.scopes, fixture.state.draft.scopes), {
    added: ['courses:read'],
    removed: [],
  });
  assert.deepEqual(fixture.state.calls, [], 'Reading does not submit a write automatically');
});

test('download includes safe Agent comment and last confirmed scopes without issuing or persisting another token', async () => {
  let captured: Blob | undefined,
    download = '',
    clicked = false,
    revokedUrl = '';
  const notices: string[] = [];
  const fixture = handler('downloadCredential', {
    created: { key: scopeKey, token: 'one-time-test-token' },
    keys: [{ ...scopeKey, scopes: ['courses:read'], version: nextVersion }],
    apiBase: 'https://fixture.invalid/api/agent/v1',
    AGENT_COMMENT,
    Blob,
    revoked: () => false,
    URL: {
      createObjectURL(blob: Blob) {
        captured = blob;
        return 'blob:local-only';
      },
      revokeObjectURL(url: string) {
        revokedUrl = url;
      },
    },
    document: {
      createElement() {
        return {
          set href(_value: string) {},
          set download(value: string) {
            download = value;
          },
          click() {
            clicked = true;
          },
        };
      },
    },
    setTimeout(callback: () => void) {
      callback();
    },
    notify(_message: string, kind: string) {
      notices.push(kind);
    },
  });
  fixture.invoke();
  const payload = JSON.parse(await captured!.text());
  assert.equal(payload.comment, AGENT_COMMENT);
  assert.match(payload.comment, /X-Confirm-ImgBB: public/);
  assert.match(payload.comment, /submitted:false/);
  assert.match(payload.comment, /實際 PDF 檔案私下交回同一位用戶/);
  assert.match(payload.comment, /只重試領取 PDF/);
  assert.match(payload.comment, /原報銷提交 Idempotency-Key/);
  assert.match(payload.comment, /X-Receipt-Image/);

  assert.match(payload.comment, /唔好自動重試/);
  assert.equal(payload.token, 'one-time-test-token');
  assert.equal(payload.mcp.url, 'https://fixture.invalid/api/agent/v1/mcp');
  assert.equal(payload.mcp.transport, 'streamable-http');
  assert.equal(payload.mcp.auth.header, 'Authorization');
  assert.equal(JSON.stringify(payload).split(payload.token).length, 2);
  assert.deepEqual(payload.scopes, ['courses:read']);
  assert.equal(payload.discovery.identity, 'https://fixture.invalid/api/agent/v1/me');
  assert.equal(clicked, true);
  assert.equal(revokedUrl, 'blob:local-only');
  assert.match(download, /fixture-key\.json$/);
  assert.deepEqual(notices, []);
});

test('initial tutorial covers Muse/custom setup, safe prompt, live discovery and stale download semantics without a token', () => {
  const html = renderToStaticMarkup(React.createElement(AgentConnections, { user, notify() {} }));
  for (const label of [
    '連接 Muse 或自建 Agent',
    '複製 MCP 網址',
    'tools/list',
    '複製操作指引',
    '/me',
    '/openapi.json',
    'scopes 只是當時快照',
    '不含密鑰',
  ])
    assert.ok(html.includes(label), label);
  assert.equal(html.includes('one-time-test-token'), false);
  assert.equal(html.includes('agent-created-token'), false);
  assert.throws(() => readAgentKey({ ...scopeKey, version: 'malformed-version' }), AgentAccessRequestError);
});

test('upload-related permissions remain explicit opt-in and explain public sharing before key creation', () => {
  const available: AgentScope[] = ['expenses:read', 'expenses:write', 'courses:read', 'progress:write'];
  const options = { available, selected: [] as AgentScope[], disabled: false, onChange() {} };
  const html = renderToStaticMarkup(React.createElement(PermissionChoices, options));
  assert.ok(html.includes('提交本人待批報銷及上傳單據圖片'));
  assert.ok(html.includes('更新教學進度及上傳課堂圖片'));
  for (const text of [
    '公開第三方 ImgBB',
    '遮蓋單據敏感資料',
    '不代表已提交報銷',
    '私下交回實際檔案',
    '列印交收表',
    '公開課程連結',
    '不會自動簽到',
  ])
    assert.ok(html.includes(text), text);
  assert.doesNotMatch(html, /checked=""/);
  const readOnly = renderToStaticMarkup(
    React.createElement(PermissionChoices, { ...options, includeWrites: false }),
  );
  assert.ok(!readOnly.includes('上傳單據圖片'));
  assert.ok(!readOnly.includes('上傳課堂圖片'));
  assert.deepEqual(toggleAgentPermission([], 'expenses:write', true, available), ['expenses:write']);
  assert.deepEqual(toggleAgentPermission([], 'progress:write', true, available), ['progress:write']);
});
