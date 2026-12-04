import test from 'node:test';
import assert from 'node:assert/strict';
import { createMasterReview } from '../lib/agentMasterReview';
import { agentDiscovery } from '../lib/agentOpenApi';
import { deriveAgentUserPolicy } from '../lib/agentUserAccess';
import { AgentApiError, type AgentPrincipal } from '../lib/agentTypes';

const branch = { id: 'hq', name: 'HQ', type: 'main' } as const;
const user = { id: 'owner', branchId: 'hq', fullName: 'Master', username: 'fixture', role: 'master' } as const;
const master: AgentPrincipal = {
  ...deriveAgentUserPolicy(user, branch),
  ownerRole: user.role,
  ownerId: user.id,
  id: 'key',
};
const version = '1'.repeat(64);
const row = {
  id: 'a',
  fromBranchId: 'b',
  type: 'Account',
  status: 'Pending',
  items: [{ itemId: 'course', requestedQty: 1, confirmedQty: 0, studentName: 'Student', accountPass: 'hidden' }],
};
const decision = {
  recordId: 'a',
  branchId: 'b',
  version,
  confirm: true,
  decision: { action: 'approve', referenceId: 'INV-001' },
};
const code = (expected: string) => (e: unknown) => e instanceof AgentApiError && e.code === expected;
function fixture(owner = master) {
  const calls: any[] = [];
  const state = { version, loseReply: false, deny: false, committed: false };
  const api = createMasterReview(
    {
      from() {
        throw Error('No direct table writes');
      },
      rpc(name, args: any) {
        assert.equal(name, args.p_version ? 'agent_master_review' : 'agent_master_application_action');
        assert.equal(args.p_owner, user.id);
        assert.equal(args.p_key, master.id);
        calls.push(args);
        return {
          async abortSignal() {
            if (state.deny) return { data: { error: 'forbidden' } };
            if (!args.p_version)
              return {
                data: {
                  asOf: '2026-12-02T12:00:00Z',
                  reviewer: 'Master',
                  rows: [{ version: state.version, branchName: 'School B', record: row }],
                },
              };
            if (args.p_patch) {
              state.committed = true;
              if (state.loseReply) throw Error('Timeout');
            }
            if (!state.committed) return { data: { error: 'conflict' } };
            return {
              data: {
                confirmed: true,
                replayed: !args.p_patch,
                action: 'approve',
                recordId: 'a',
                branchId: 'b',
                version,
                status: 'Pending Payment',
                decidedAt: '2026-12-02T12:00:00Z',
              },
            };
          },
        };
      },
    },
    owner,
    'applications',
  );
  return { api, calls, state };
}

test('Master review requires separate personal grants and a current Master role', async () => {
  for (const role of ['admin', 'tutor', 'trainee'] as const) {
    const policy = deriveAgentUserPolicy({ ...user, role }, branch);
    assert.ok(!policy.scopes.some((scope) => scope.includes('-review:')));
    const spoofed = { ...master, ownerRole: role };
    assert.ok(!agentDiscovery(spoofed).operations.some((op) => op.path.startsWith('/master/')));
    const f = fixture(spoofed);
    await assert.rejects(f.api.list({}), code('MASTER_REQUIRED'));
    assert.equal(f.calls.length, 0);
  }
  const f = fixture({ ...master, scopes: ['applications-review:read'] });
  assert.deepEqual((await f.api.list({})).data[0].allowedActions, []);
  await assert.rejects(f.api.decide(decision), code('INSUFFICIENT_SCOPE'));
  assert.equal(f.calls.length, 1);
});

test('Master queue redacts credentials and decisions bind branch, version, confirmation and exact inputs', async () => {
  const f = fixture();
  const result = await f.api.list({ branchId: 'b' });
  assert.ok(!JSON.stringify(result).includes('hidden'));
  assert.deepEqual(result.data[0].allowedActions, ['approve']);
  await assert.rejects(f.api.decide({ ...decision, confirm: false }), code('REVIEW_CONFIRMATION_REQUIRED'));
  await assert.rejects(f.api.decide({ ...decision, branchId: 'other' }), code('REVIEW_UNCONFIRMED'));
  f.state.version = '2'.repeat(64);
  await assert.rejects(f.api.decide(decision), code('REVIEW_CONFLICT'));
  assert.ok(!f.calls.some((call) => call.p_patch));
});

test('lost decision response is reconciled using a receipt-only query without a second write', async () => {
  const f = fixture();
  f.state.loseReply = true;
  assert.equal((await f.api.decide(decision)).replayed, true);
  assert.equal(f.calls.filter((call) => call.p_patch).length, 1);
  assert.equal(f.calls[1].p_hash, f.calls[2].p_hash);
  assert.ok(!JSON.stringify(f.calls).includes('hidden'));
  f.state.deny = true;
  await assert.rejects(f.api.list({}), code('MASTER_REQUIRED'));
});
