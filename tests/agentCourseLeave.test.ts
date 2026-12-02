import test from 'node:test';
import assert from 'node:assert/strict';
import { requestCourseLeave, leaveOperation } from '../lib/agentCourseLeave';
import { digest } from '../lib/agentMasterReview';
import { AgentApiError, type AgentPrincipal, type AgentDatabase } from '../lib/agentTypes';

const principal: AgentPrincipal = {
  id: 'key-1',
  ownerId: 'master-1',
  ownerRole: 'master',
  branchIds: ['home'],
  userIds: ['master-1'],
  scopes: ['courses-manage:read', 'course-leave:write'] as AgentPrincipal['scopes'],
  scopeGrants: {
    'courses-manage:read': { branchIds: ['*'], userIds: ['*'] },
    'course-leave:write': { branchIds: ['*'], userIds: ['*'] },
  } as AgentPrincipal['scopeGrants'],
};
const body = {
  courseId: 'course-1',
  sessionId: 'session-1',
  version: 'a'.repeat(64),
  tutorId: 'tutor-1',
  role: 'main',
  confirm: true,
};
type Row = Record<string, any>;
type Behavior = (mode: 'apply' | 'reconcile', args: Row, receipt: Row) => unknown;
const code = (expected: string) => (error: unknown) => error instanceof AgentApiError && error.code === expected;
function fixture(behavior?: Behavior) {
  const calls: {
    name: string;
    mode: 'apply' | 'reconcile';
    args: Row;
    key: string;
    owner: string;
    signal?: AbortSignal;
  }[] = [];
  const db: AgentDatabase = {
    from() {
      throw Error('Leave requests must not issue direct table operations.');
    },
    rpc(name, input) {
      const call = {
        name,
        mode: input.p_mode,
        args: structuredClone(input.p_args),
        key: input.p_key,
        owner: input.p_owner,
      } as (typeof calls)[number];
      calls.push(call);
      return {
        async abortSignal(signal: AbortSignal) {
          call.signal = signal;
          const receipt = {
            confirmed: true,
            replayed: call.mode === 'reconcile',
            ...call.args,
            status: 'leave_requested',
            decidedAt: '2026-12-02T10:15:30.123Z',
          };
          return behavior ? behavior(call.mode, call.args, receipt) : { data: receipt, error: null };
        },
      };
    },
  };
  return { db, calls, run: (input: unknown = body, actor = principal) => requestCourseLeave(db, actor, input) };
}

test('one Master apply binds exact lesson, version, tutor and role; returns only whitelisted receipt fields', async () => {
  const f = fixture((_mode, _args, receipt) => ({
    data: { ...receipt, credentials: 'private', rawSession: { salary: 999 } },
  }));
  const result = await f.run();
  assert.deepEqual(result, {
    confirmed: true,
    replayed: false,
    courseId: body.courseId,
    sessionId: body.sessionId,
    version: body.version,
    tutorId: body.tutorId,
    role: body.role,
    hash: digest([
      'course-leave-v1',
      principal.id,
      principal.ownerId,
      body.courseId,
      body.sessionId,
      body.version,
      body.tutorId,
      body.role,
    ]),
    status: 'leave_requested',
    decidedAt: '2026-12-02T10:15:30.123Z',
  });
  assert.equal(f.calls.length, 1);
  assert.equal(f.calls[0].name, 'agent_master_course_leave');
  assert.equal(f.calls[0].mode, 'apply');
  assert.equal(f.calls[0].key, principal.id);
  assert.equal(f.calls[0].owner, principal.ownerId);
  assert.ok(f.calls[0].signal instanceof AbortSignal);
  assert.equal(f.calls[0].signal!.aborted, false);
  assert.deepEqual(Object.keys(f.calls[0].args).sort(), [
    'courseId',
    'hash',
    'role',
    'sessionId',
    'tutorId',
    'version',
  ]);
});

test('hash is stable across body property order and changes for each decision, owner or key', async () => {
  const f = fixture();
  const first = await f.run();
  assert.equal((await f.run(Object.fromEntries(Object.entries(body).reverse()))).hash, first.hash);
  for (const patch of [
    { courseId: 'course-2' },
    { sessionId: 'session-2' },
    { tutorId: 'tutor-2' },
    { role: 'assistant' },
    { version: 'b'.repeat(64) },
  ]) {
    assert.notEqual((await f.run({ ...body, ...patch })).hash, first.hash);
  }
  assert.notEqual((await f.run(body, { ...principal, id: 'key-2' })).hash, first.hash);
  assert.notEqual((await f.run(body, { ...principal, ownerId: 'master-2' })).hash, first.hash);
});

test('personal Master plus both explicit unrestricted scope grants are required before any RPC', async () => {
  const f = fixture();
  const actors: AgentPrincipal[] = [
    { ...principal, ownerId: undefined },
    { ...principal, ownerRole: 'admin' },
    { ...principal, ownerRole: 'tutor' },
    { ...principal, scopes: ['courses-manage:read'] },
    { ...principal, scopes: ['course-leave:write'] as AgentPrincipal['scopes'] },
    { ...principal, scopeGrants: undefined },
    {
      ...principal,
      scopeGrants: { ...principal.scopeGrants, 'courses-manage:read': { branchIds: ['home'], userIds: ['*'] } },
    },
    {
      ...principal,
      scopeGrants: {
        ...principal.scopeGrants,
        'course-leave:write': { branchIds: ['*'], userIds: ['master-1'] },
      } as AgentPrincipal['scopeGrants'],
    },
  ];
  for (const actor of actors)
    await assert.rejects(
      f.run(body, actor),
      (error: unknown) => error instanceof AgentApiError && error.status === 403,
    );
  assert.equal(f.calls.length, 0);
});

test('strict input rejects missing confirmation, unsupported fields, display aliases, invalid version and role without RPC', async () => {
  const f = fixture();
  const invalid = [
    null,
    [],
    {},
    { ...body, confirm: false },
    { ...body, confirm: 'true' },
    { ...body, role: 'assistant-1' },
    { ...body, role: null },
    { ...body, version: 'new' },
    { ...body, version: 'A'.repeat(64) },
    { ...body, tutorId: '*' },
    { ...body, sessionId: ' session-1' },
    { ...body, courseId: 'course-1\n' },
    { ...body, tutorId: 'x'.repeat(101) },
    { ...body, slotId: 'assistant-slot' },
    { ...body, status: 'vacant' },
    { ...body, reason: 'not accepted' },
    { ...body, ownerId: 'another-master' },
    { ...body, pay: 0 },
    { ...body, version: undefined },
  ];
  for (const input of invalid)
    await assert.rejects(f.run(input), (error: unknown) => error instanceof AgentApiError && error.status === 400);
  assert.equal(f.calls.length, 0);
});

test('known RPC conflicts and authorization decisions fail directly without an automatic second call', async () => {
  const expected: Record<string, number> = {
    forbidden: 403,
    missing: 404,
    conflict: 409,
    protected: 409,
    assignment: 409,
    invalid: 422,
    busy: 409,
  };
  for (const [error, status] of Object.entries(expected)) {
    const f = fixture(() => ({ data: { error, privateDetail: 'private SQL' } }));
    await assert.rejects(
      f.run(),
      (failure: unknown) =>
        failure instanceof AgentApiError && failure.status === status && !failure.message.includes('private SQL'),
    );
    assert.deepEqual(
      f.calls.map((call) => call.mode),
      ['apply'],
    );
  }
});

for (const outcome of ['throw', 'error', 'empty', 'malformed', 'wrong-receipt'] as const) {
  test(`${outcome} apply result recovers only through one exact ledger read, with no second apply`, async () => {
    const f = fixture((mode, _args, receipt) => {
      if (mode === 'reconcile') return { data: receipt };
      if (outcome === 'throw') throw Error('private upstream URL/password');
      if (outcome === 'error') return { data: null, error: { message: 'private SQL' } };
      if (outcome === 'empty') return { data: null };
      if (outcome === 'malformed') return { data: [receipt] };
      return { data: { ...receipt, tutorId: 'wrong-person' } };
    });
    const result = await f.run({ ...body, role: 'assistant' });
    assert.equal(result.confirmed, true);
    assert.equal(result.replayed, true);
    assert.deepEqual(
      f.calls.map((call) => call.mode),
      ['apply', 'reconcile'],
    );
    assert.deepEqual(f.calls[0].args, f.calls[1].args);
    assert.equal(f.calls[0].key, f.calls[1].key);
    assert.equal(f.calls[0].owner, f.calls[1].owner);
  });
}

test('reconcile must match every ledger field; matching leave status alone never confirms', async () => {
  for (const patch of [
    { confirmed: false },
    { replayed: false },
    { courseId: 'other' },
    { sessionId: 'other' },
    { version: 'b'.repeat(64) },
    { tutorId: 'other' },
    { role: 'assistant' },
    { hash: 'c'.repeat(64) },
    { status: 'assigned' },
    { decidedAt: 'today' },
    { decidedAt: null },
  ]) {
    const f = fixture((mode, _args, receipt) =>
      mode === 'apply' ? { error: true } : { data: { ...receipt, ...patch } },
    );
    await assert.rejects(f.run(), code('COURSE_LEAVE_UNCONFIRMED'));
    assert.deepEqual(
      f.calls.map((call) => call.mode),
      ['apply', 'reconcile'],
    );
  }
  const onlyStatus = fixture(() => ({ data: { status: 'leave_requested' } }));
  await assert.rejects(onlyStatus.run(), code('COURSE_LEAVE_UNCONFIRMED'));
  assert.equal(onlyStatus.calls.length, 2);
});

test('failed or missing reconciliation stays unknown and never leaks upstream detail', async () => {
  for (const behavior of [
    () => {
      throw Error('private transport');
    },
    () => ({ data: { error: 'missing' } }),
    () => ({ data: { error: 'new-backend-error', details: 'private SQL' } }),
    () => ({ data: null }),
  ]) {
    const f = fixture((mode) => (mode === 'apply' ? { error: true } : behavior()));
    await assert.rejects(
      f.run(),
      (error: unknown) =>
        error instanceof AgentApiError &&
        error.code === 'COURSE_LEAVE_UNCONFIRMED' &&
        !error.message.includes('private'),
    );
    assert.deepEqual(
      f.calls.map((call) => call.mode),
      ['apply', 'reconcile'],
    );
  }
  await assert.rejects(
    requestCourseLeave(
      {
        from() {
          throw Error('Must not read tables');
        },
      },
      principal,
      body,
    ),
    code('COURSE_LEAVE_UNCONFIRMED'),
  );
});

test('same-request replay returned by apply is accepted and each transport call has an eight-second deadline', async () => {
  const timeout = AbortSignal.timeout,
    deadlines: number[] = [];
  AbortSignal.timeout = ((duration: number) => {
    deadlines.push(duration);
    return new AbortController().signal;
  }) as typeof AbortSignal.timeout;
  try {
    const replay = fixture((_mode, _args, receipt) => ({ data: { ...receipt, replayed: true } }));
    assert.equal((await replay.run()).replayed, true);
    const recovery = fixture((mode, _args, receipt) => (mode === 'apply' ? { error: true } : { data: receipt }));
    await recovery.run();
    assert.deepEqual(deadlines, [8000, 8000, 8000]);
  } finally {
    AbortSignal.timeout = timeout;
  }
});

test('OpenAPI operation documents current course version, exact person/slot, Master consent and limited effect', () => {
  assert.equal(leaveOperation['x-required-scope'], 'course-leave:write');
  assert.deepEqual(leaveOperation['x-required-scopes'], ['courses-manage:read', 'course-leave:write']);
  const schema = leaveOperation.requestBody.content['application/json'].schema;
  assert.equal(schema.additionalProperties, false);
  assert.deepEqual(schema.required, ['courseId', 'sessionId', 'version', 'tutorId', 'role', 'confirm']);
  assert.equal(schema.properties.confirm.const, true);
  for (const phrase of [
    'GET /master/courses?courseId',
    'slot',
    'explicit consent',
    'does not approve',
    'identical complete body',
  ])
    assert.ok(leaveOperation.description.includes(phrase));
});
