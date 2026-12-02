import { createCourseFixture } from './course-fixture.mjs';
import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
const { createAgentCourseManagement } = await import('../../lib/agentCourseManagement.ts');
const f = await createCourseFixture();
const api = createAgentCourseManagement(
  {
    rpc(name, { p_mode, p_args }) {
      return {
        async abortSignal() {
          try {
            return { data: await f.call(p_mode, p_args) };
          } catch (e) {
            console.error(e.message);
            throw e;
          }
        },
      };
    },
  },
  { id: f.key, ownerId: f.owner, ownerRole: 'master', scopes: f.scopes, ...f.grants },
  Buffer.alloc(32, 3).toString('base64url'),
);
const assignment = (tutorId, rate) => ({ tutorId, pay: { rate } });
let change = {
  action: 'create',
  course: {
    title: '學校',
    startTime: '13:00',
    endTime: '15:00',
    baseDuration: 2,
    assignments: { main: assignment('tutor', 200), assistants: [assignment('assistant', 120)] },
  },
  schedule: { recurrence: 'specific_dates', dates: ['2099-01-01', '2099-01-03'] },
};
async function apply(change, courseId) {
  const plan = await api.plan({ change, ...(courseId && { courseId }) }, 'example_1234567890');
  const body = { change, courseId: plan.courseId, version: plan.version, planHash: plan.planHash, confirm: true };
  assert.equal((await api.apply(body)).replayed, false);
  assert.equal((await api.apply(body)).replayed, true);
  return api.courses({ courseId: body.courseId });
}
assert.ok((await api.staff({})).data.some((x) => x.id === 'tutor'));
const res = await apply(change);
const id = res.course.courseId;
assert.equal(res.sessions.length, 2);
assert.equal((await api.courses({ search: '學校' })).data.length, 1);
const sessionId = res.sessions[0].sessionId;
const second = await apply(
  {
    action: 'edit',
    course: { title: '新名' },
    addDates: ['2099-02-01'],
    sessions: {
      ids: [sessionId],
      patch: { assignments: { main: assignment('assistant', 150), assistants: [assignment('tutor', 80)] } },
    },
  },
  id,
);
assert.equal(second.sessions.length, 3);
assert.deepEqual(
  second.sessions.find((s) => s.sessionId === res.sessions[1].sessionId),
  res.sessions[1],
);
const edited = second.sessions.find((s) => s.sessionId === sessionId);
assert.equal(edited.assignments.main.pay.rate, 150);
assert.equal(edited.assignments.assistants[0].tutorId, 'tutor');
assert.equal(second.sessions.find((s) => s.date === '2099-02-01').title, '新名');
console.log('Course API + PostgreSQL integration passed');

// Upgrade the same fixture and opt this key into leave, without granting course edits.
const { requestCourseLeave } = await import('../../lib/agentCourseLeave.ts');
await f.db.exec('RESET ROLE');
await f.db.exec(readFileSync('docs/database/master-agent-course-leave.sql', 'utf8'));
await f.db.exec('SET ROLE service_role');
const scopes = ['courses-manage:read', 'course-leave:write'];
const grants = {
  ...f.grants,
  scopeGrants: Object.fromEntries(scopes.map((scope) => [scope, { branchIds: ['*'], userIds: ['*'] }])),
};
await f.db.query('UPDATE public.agent_access_keys SET scopes=$1, grant_snapshot=$2 WHERE id=$3', [
  scopes,
  JSON.stringify(grants),
  f.key,
]);
const principal = { id: f.key, ownerId: f.owner, ownerRole: 'master', scopes, ...grants };
const leaveDb = {
  rpc(name, { p_key, p_owner, p_mode, p_args }) {
    assert.equal(name, 'agent_master_course_leave');
    return {
      async abortSignal() {
        const result = await f.db.query('SELECT public.agent_master_course_leave($1,$2,$3,$4) as receipt', [
          p_key,
          p_owner,
          p_mode,
          JSON.stringify(p_args),
        ]);
        // Simulate the response being lost AFTER PostgreSQL commits.
        if (p_mode === 'apply' && result.rows[0].receipt.confirmed) throw Error('Lost response');
        return { data: result.rows[0].receipt };
      },
    };
  },
};
const body = {
  courseId: id,
  sessionId,
  version: second.version,
  role: 'assistant',
  tutorId: 'tutor',
  confirm: true,
};
const receipt = await requestCourseLeave(leaveDb, principal, body);
assert.equal(receipt.confirmed, true);
assert.equal(receipt.replayed, true);
assert.equal(receipt.status, 'leave_requested');
const latest = await api.courses({ courseId: id });
const expected = structuredClone(second.sessions);
expected.find((s) => s.sessionId === sessionId).assignments.assistants[0].status = 'leave_requested';
assert.deepEqual(latest.sessions, expected);
assert.deepEqual(latest.course, second.course);
assert.notEqual(latest.version, second.version);
console.log('Course leave API + PostgreSQL integration passed');
await f.db.exec('RESET ROLE');
const keys = async () => (await f.db.query('SELECT * FROM public.agent_access_keys ORDER BY id')).rows;
const before = await keys();
await f.db.exec(readFileSync('docs/database/agent-stock-ledger.sql', 'utf8'));
assert.deepEqual(await keys(), before);
await f.db.exec('SET ROLE service_role');
const { AGENT_SCOPES } = await import('../../lib/agentTypes.ts');
const setScopes = (list) => f.db.query('UPDATE public.agent_access_keys SET scopes=$1 WHERE id=$2', [list,f.key]);
// This fixture ends at v1.6. The v1.7 migration and its full allowlist are exercised separately.
await setScopes(AGENT_SCOPES.filter(s => !['stock-restock:write','stock-adjust:write'].includes(s)));
await setScopes(['stock-ledger:read']);
await assert.rejects(setScopes(['stock-ledger:write']), /agent_access_keys_scopes_check/);
console.log('Stock ledger opt-in migration passed');
await f.db.close();
