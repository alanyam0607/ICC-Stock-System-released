import test from 'node:test';
import assert from 'node:assert/strict';
import { createAgentCourseManagement } from '../lib/agentCourseManagement';
import { agentDiscovery } from '../lib/agentOpenApi';
import { deriveAgentUserPolicy } from '../lib/agentUserAccess';
import { AgentApiError, type AgentPrincipal } from '../lib/agentTypes';

const owner = { id: 'owner', role: 'master', branchId: 'hq', fullName: 'Owner', username: 'owner' } as const;
const branch = { id: 'hq', type: 'main', name: '總校' } as const;
const master: AgentPrincipal = {
  id: 'key',
  ownerId: owner.id,
  ownerRole: 'master',
  ...deriveAgentUserPolicy(owner, branch),
};
const change = {
  action: 'create',
  course: { title: 'School', startTime: '14:00', endTime: '15:30', baseDuration: 1.5 },
  schedule: { recurrence: 'single', date: '2026-12-17' },
};
const secret = Buffer.alloc(32, 4).toString('base64url');
const key = 'create_course_12345678';
const now = () => Date.parse('2026-12-02T10:00:00Z');
const code = (expected: string) => (e: unknown) => e instanceof AgentApiError && e.code === expected;
function fixture(principal = master) {
  const calls: any[] = [];
  let saved: any;
  const state = { loseResponse: false, conflict: false, unconfirmed: false };
  const api = createAgentCourseManagement(
    {
      from() {
        throw Error('No table access');
      },
      rpc(name, input: any) {
        const { p_mode: mode, p_args: args } = input;
        assert.equal(name, 'agent_master_courses');
        assert.equal(input.p_key, principal.id);
        calls.push({ mode, args });
        return {
          async abortSignal() {
            switch (mode) {
              case 'staff':
                return {
                  data: {
                    rows: [{ id: 'teacher', password: 'private-value', teaching_rate: 200 }],
                    asOf: 'today',
                  },
                };
              case 'get':
                return {
                  data: saved
                    ? { course: saved.course, sessions: saved.sessions, version: '1'.repeat(64), asOf: 'today' }
                    : { error: 'missing' },
                };
              case 'validate':
                return { data: { valid: true } };
              case 'apply':
                if (state.conflict) return { data: { error: 'overlap' } };
                if (state.unconfirmed) return { data: null, error: true };
                saved = args;
                if (state.loseResponse) throw Error('HTTP timeout');
                break;
              case 'reconcile':
                if (!saved || args.hash !== saved.hash || args.version !== saved.version)
                  return { data: { error: 'conflict' } };
                break;
              default:
                throw Error('Unexpected RPC mode');
            }
            return {
              data: {
                confirmed: true,
                replayed: mode === 'reconcile',
                courseId: saved.courseId,
                version: saved.version,
                action: saved.action,
                decidedAt: '2026-12-02T10:00:00Z',
              },
            };
          },
        };
      },
    },
    principal,
    secret,
    now,
  );
  return { api, calls, state };
}
async function preview(f: ReturnType<typeof fixture>) {
  const p = await f.api.plan({ change }, key);
  assert.equal(p.preview, true);
  assert.equal(p.sessions.length, 1);
  return { courseId: p.courseId, version: p.version, planHash: p.planHash, change, confirm: true };
}

test('only explicitly granted personal Masters can plan, and staff lookup omits unrelated user data', async () => {
  for (const role of ['admin', 'tutor', 'trainee'] as const) {
    assert.equal(deriveAgentUserPolicy({ ...owner, role }, branch).scopes.includes('courses-manage:read'), false);
    const spoof = { ...master, ownerRole: role };
    assert.ok(!agentDiscovery(spoof).operations.some((op) => op.path.startsWith('/master/courses')));
    const f = fixture(spoof);
    await assert.rejects(f.api.courses({}), code('MASTER_REQUIRED'));
    assert.equal(f.calls.length, 0);
  }
  const f = fixture({ ...master, scopes: ['courses-manage:read'] });
  assert.deepEqual((await f.api.staff({ search: 'teacher' })).data, [{ id: 'teacher' }]);
  await assert.rejects(preview(f), code('INSUFFICIENT_SCOPE'));
});

test('signed preview binds course, changes and key and requires explicit confirmation', async () => {
  const f = fixture();
  const body = await preview(f);
  assert.deepEqual(await preview(f), body);
  await assert.rejects(f.api.apply({ ...body, confirm: false }), code('COURSE_CONFIRMATION_REQUIRED'));
  await assert.rejects(
    f.api.apply({ ...body, change: { ...change, course: { ...change.course, title: 'other' } } }),
    code('COURSE_CHANGED'),
  );
  await assert.rejects(fixture({ ...master, id: 'another' }).api.apply(body), code('COURSE_CHANGED'));
  assert.ok(!f.calls.some((call) => call.mode === 'apply'));
  f.state.conflict = true;
  await assert.rejects(f.api.apply(body), code('SCHEDULE_OVERLAP'));
});

test('lost replies reconcile only a matching receipt; altered replay and unconfirmed writes fail', async () => {
  const f = fixture();
  const body = await preview(f);
  f.state.loseResponse = true;
  assert.equal((await f.api.apply(body)).replayed, true);
  assert.equal((await f.api.apply(body)).replayed, true);
  assert.equal(f.calls.filter((call) => call.mode === 'apply').length, 1);
  await assert.rejects(f.api.apply({ ...body, change: { ...change, other: true } }), code('COURSE_CHANGED'));
  const g = fixture();
  g.state.unconfirmed = true;
  await assert.rejects(g.api.apply(body), code('COURSE_UNCONFIRMED'));
});
