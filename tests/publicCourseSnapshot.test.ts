import test from 'node:test';
import assert from 'node:assert/strict';
import { readPublicCourseSnapshot } from '../lib/publicCourseSnapshot';
const snapshot = { course: { id: 'c1', course_name: 'Fixture' }, sessions: [], users: [], progressVisible: true };
const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });

test('public page reads one same-origin privacy endpoint and confirmed empty never revives cached sessions', async () => {
  let calls = 0;
  const result = await readPublicCourseSnapshot('c1', undefined, async (url, init) => {
    calls++;
    assert.equal(url, '/api/portal/v1/public-course?courseId=c1');
    assert.equal(init?.credentials, 'same-origin');
    assert.equal(init?.cache, 'no-store');
    assert.equal(init?.redirect, 'error');
    return json(snapshot);
  });
  assert.deepEqual(result, snapshot);
  assert.equal(calls, 1);
});

test('missing public course stays missing while failures and malformed/cross-course results reject without fallback', async () => {
  assert.equal((await readPublicCourseSnapshot('c1', undefined, async () => json({}, 404))).course, null);
  for (const response of [
    () => json({}, 503),
    () => json({ ...snapshot, course: { id: 'other' } }),
    () => json({ ...snapshot, sessions: [{ id: 's', course_id: 'other' }] }),
    () => json({ ...snapshot, progressVisible: false }),
  ]) {
    let calls = 0;
    await assert.rejects(
      readPublicCourseSnapshot('c1', undefined, async () => {
        calls++;
        return response();
      }),
    );
    assert.equal(calls, 1);
  }
});

test('public course ignores a late response after cancellation', async () => {
  const controller = new AbortController();
  await assert.rejects(
    readPublicCourseSnapshot('c1', controller.signal, async () => {
      controller.abort();
      return json(snapshot);
    }),
    { name: 'AbortError' },
  );
});
