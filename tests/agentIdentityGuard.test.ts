import test from 'node:test';
import assert from 'node:assert/strict';
import { assertAgentIdentityProtected, type AgentPrivilegedDatabase } from '../lib/agentIdentityGuard';
import { AgentApiError } from '../lib/agentTypes';

const denied = (expectedCode = 'AGENT_IDENTITY_NOT_READY') => (error: unknown) => {
  assert.ok(error instanceof AgentApiError);
  assert.equal(error.status, 503);
  assert.equal(error.code, expectedCode);
  assert.doesNotMatch(error.message, /private SQL|upstream secret|credential value/);
  return true;
};
function database(response: unknown) {
  const calls: { name: string; signal?: AbortSignal }[] = [];
  const db: AgentPrivilegedDatabase = {
    from() { throw new Error('The identity guard must not read or mutate business tables.'); },
    rpc(name: string) {
      const call: { name: string; signal?: AbortSignal } = { name }; calls.push(call);
      return { async abortSignal(signal: AbortSignal) { call.signal = signal; return response; } };
    },
  };
  return { db, calls };
}

test('missing privileged database disables access without accepting an anonymous fallback', async () => {
  await assert.rejects(assertAgentIdentityProtected(null), denied('AGENT_MANAGEMENT_NOT_CONFIGURED'));
  await assert.rejects(assertAgentIdentityProtected(undefined as any), denied('AGENT_MANAGEMENT_NOT_CONFIGURED'));
});

test('only confirmed boolean true passes through the exact read-only RPC', async () => {
  const f = database({ data: true, error: null });
  assert.equal(await assertAgentIdentityProtected(f.db), undefined);
  assert.equal(f.calls.length, 1);
  assert.equal(f.calls[0].name, 'agent_identity_is_protected');
  assert.ok(f.calls[0].signal instanceof AbortSignal);
  assert.equal(f.calls[0].signal.aborted, false);
});

test('false, null, empty or malformed RPC results never enable personal credentials', async () => {
  for (const response of [
    { data: false, error: null }, { data: null, error: null }, { data: undefined },
    { data: 'true' }, { data: 1 }, { data: [true] }, { data: { protected: true } },
    {}, null, undefined,
  ]) {
    const f = database(response);
    await assert.rejects(assertAgentIdentityProtected(f.db), denied());
    assert.equal(f.calls.length, 1, 'a failed check is never automatically retried');
  }
});

test('upstream RPC errors deny even when a response also contains true', async () => {
  for (const response of [
    { data: true, error: { message: 'private SQL upstream secret', code: '42501' } },
    { data: null, error: { message: 'credential value', code: 'PGRST202' } },
    { data: true, error: true },
  ]) await assert.rejects(assertAgentIdentityProtected(database(response).db), denied());
});

test('synchronous RPC failure and an absent abort-capable builder both fail closed', async () => {
  const missing = { from() { throw new Error('unexpected table call'); } } as unknown as AgentPrivilegedDatabase;
  await assert.rejects(assertAgentIdentityProtected(missing), denied());
  const throwing: AgentPrivilegedDatabase = { ...missing, rpc() { throw new Error('private SQL upstream secret'); } };
  await assert.rejects(assertAgentIdentityProtected(throwing), denied());
  const wrongBuilder: AgentPrivilegedDatabase = { ...missing, rpc() { return {}; } };
  await assert.rejects(assertAgentIdentityProtected(wrongBuilder), denied());
});

test('rejected transport promises are normalized without leaking transport details', async () => {
  let attempts = 0;
  const db: AgentPrivilegedDatabase = {
    from() { throw new Error('unexpected table call'); },
    rpc(name) {
      assert.equal(name, 'agent_identity_is_protected'); attempts++;
      return { async abortSignal(signal: AbortSignal) { assert.ok(signal instanceof AbortSignal); throw new Error('credential value upstream secret'); } };
    },
  };
  await assert.rejects(assertAgentIdentityProtected(db), denied());
  assert.equal(attempts, 1);
});

test('the configured ten-second deadline signal is passed to the RPC and abort rejects access', async t => {
  const controller = new AbortController();
  const durations: number[] = [];
  t.mock.method(AbortSignal, 'timeout', (duration: number) => { durations.push(duration); return controller.signal; });
  let observed: AbortSignal | undefined;
  const db: AgentPrivilegedDatabase = {
    from() { throw new Error('unexpected table call'); },
    rpc(name) {
      assert.equal(name, 'agent_identity_is_protected');
      return { abortSignal(signal: AbortSignal) {
        observed = signal;
        return new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }));
      } };
    },
  };
  const pending = assert.rejects(assertAgentIdentityProtected(db), denied());
  assert.deepEqual(durations, [10_000]);
  assert.equal(observed, controller.signal);
  controller.abort(new DOMException('Timeout', 'TimeoutError'));
  await pending;
});

test('an earlier positive check is not cached after a later permission regression', async () => {
  let protectedNow = true, attempts = 0;
  const db: AgentPrivilegedDatabase = {
    from() { throw new Error('unexpected table call'); },
    rpc() { attempts++; return { async abortSignal() { return { data: protectedNow, error: null }; } }; },
  };
  await assertAgentIdentityProtected(db);
  protectedNow = false;
  await assert.rejects(assertAgentIdentityProtected(db), denied());
  assert.equal(attempts, 2);
});
