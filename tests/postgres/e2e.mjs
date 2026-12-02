import { createCourseFixture } from './course-fixture.mjs';
import { strict as assert } from 'node:assert';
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
await f.db.close();
