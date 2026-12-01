import test from 'node:test';
import assert from 'node:assert/strict';
import { runRequestBatch } from '../lib/requestBatch';

function deferred<T>() {
  let resolve!: (value: T) => void, reject!: (error: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
const turn = () => new Promise<void>(resolve => setImmediate(resolve));

test('11 table jobs use at most 3 requests at once, even if a larger concurrency is requested', async () => {
  const gates = Array.from({ length: 11 }, () => deferred<number>());
  const started: number[] = []; let active = 0, peak = 0;
  const pending = runRequestBatch(gates.map((gate, index) => async signal => {
    assert.equal(signal.aborted, false); started.push(index); peak = Math.max(peak, ++active);
    try { return await gate.promise; } finally { active--; }
  }), { concurrency: 99 });
  assert.deepEqual(started, [0, 1, 2]);
  gates[2].resolve(2); await turn(); assert.deepEqual(started, [0, 1, 2, 3]);
  gates[1].resolve(1); await turn();
  gates[0].resolve(0); await turn();
  for (let index = 3; index < gates.length; index++) { gates[index].resolve(index); await turn(); }
  assert.deepEqual(await pending, Array.from({ length: 11 }, (_, index) => index));
  assert.equal(peak, 3); assert.equal(active, 0);
});

test('first failure stops queued table jobs and aborts active jobs without publishing successful fragments', async () => {
  const gates = Array.from({ length: 6 }, () => deferred<number>());
  const signals: AbortSignal[] = [], started: number[] = [];
  const pending = runRequestBatch(gates.map((gate, index) => async signal => {
    signals.push(signal); started.push(index); return gate.promise;
  }));
  const failure = { code: '57014', message: 'database timeout' };
  const rejected = assert.rejects(pending, error => error === failure);
  gates[1].reject(failure); await rejected;
  assert.deepEqual(started, [0, 1, 2]); assert.ok(signals.every(signal => signal.aborted));
  gates[0].resolve(10); gates[2].resolve(20); await turn();
  assert.deepEqual(started, [0, 1, 2]);
});

test('parent cancellation rejects promptly even if started clients ignore abort, and does not start queued jobs', async () => {
  const parent = new AbortController(); const started: number[] = [], signals: AbortSignal[] = [];
  const pending = runRequestBatch(Array.from({ length: 5 }, (_, index) => async signal => {
    started.push(index); signals.push(signal); return new Promise<never>(() => {});
  }), { signal: parent.signal });
  const reason = new Error('new account scope'); const rejected = assert.rejects(pending, error => error === reason);
  parent.abort(reason); await rejected;
  assert.deepEqual(started, [0, 1, 2]); assert.ok(signals.every(signal => signal.aborted));
});

test('whole-batch timeout is exactly 20 seconds by default and aborts remaining requests', async () => {
  let fire!: () => void, milliseconds = 0, cleared = false; const signals: AbortSignal[] = [];
  const pending = runRequestBatch(Array.from({ length: 4 }, () => async signal => {
    signals.push(signal); return new Promise<never>(() => {});
  }), {
    setTimer: (callback, delay) => { fire = callback; milliseconds = delay; return 1 as any; },
    clearTimer: timer => { assert.equal(timer, 1); cleared = true; },
  });
  assert.equal(milliseconds, 20_000);
  const rejected = assert.rejects(pending, { name: 'TimeoutError' });
  fire(); await rejected; assert.equal(cleared, true);
  assert.equal(signals.length, 3); assert.ok(signals.every(signal => signal.aborted));
});

test('successful batch clears its timer and detaches parent cancellation; already aborted batch starts nothing', async () => {
  let cleared = 0, reads = 0; const parent = new AbortController(); let signal!: AbortSignal;
  const result = await runRequestBatch([async current => { signal = current; return 7; }], {
    signal: parent.signal,
    setTimer: () => 1 as any, clearTimer: () => { cleared++; },
  });
  assert.deepEqual(result, [7]); assert.equal(cleared, 1);
  parent.abort(new Error('later')); assert.equal(signal.aborted, false);
  await assert.rejects(runRequestBatch([async () => { reads++; return 1; }], { signal: parent.signal }), /later/);
  assert.equal(reads, 0); assert.deepEqual(await runRequestBatch([]), []);
});

test('a failure after earlier successes still rejects the entire batch instead of a shortened result', async () => {
  const failure = new Error('last table failed'); const started: number[] = [];
  await assert.rejects(runRequestBatch([0, 1, 2, 3].map(index => async () => {
    started.push(index); if (index === 2) throw failure; return index;
  }), { concurrency: 1 }), error => error === failure);
  assert.deepEqual(started, [0, 1, 2]);
});
