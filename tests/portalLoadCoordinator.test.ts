import test from 'node:test';
import assert from 'node:assert/strict';
import { createPortalLoadCoordinator } from '../lib/portalLoadCoordinator';

function deferred() {
  let resolve!: () => void, reject!: (error: unknown) => void;
  const promise = new Promise<void>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

test('100 mixed refresh callers share exactly one promise and one read; joining manual request is visible', async () => {
  const gate = createPortalLoadCoordinator({ now: () => 0, random: () => 0 });
  const pending = deferred(); let reads = 0, manual = false;
  const task = async (_current: () => boolean, requested: () => boolean) => {
    reads++; await pending.promise; manual = requested();
  };
  const calls = Array.from({ length: 100 }, (_, index) => gate.run(task, { manual: index === 99 }));
  assert.ok(calls.every(call => call === calls[0]));
  await Promise.resolve(); assert.equal(reads, 1);
  pending.resolve(); assert.deepEqual(await Promise.all(calls), Array(100).fill(true));
  assert.equal(manual, true);
});

test('silent calls wait 15 seconds; manual calls wait 5 seconds, and neither queues a hidden refresh', async () => {
  let time = 0, reads = 0;
  const gate = createPortalLoadCoordinator({ now: () => time });
  const task = async () => { reads++; };
  assert.equal(await gate.run(task), true);
  time = 4_999; assert.equal(await gate.run(task, { manual: true }), false);
  time = 5_000; assert.equal(await gate.run(task), false);
  assert.equal(await gate.run(task, { manual: true }), true);
  assert.equal(reads, 2);
  time = 19_999; assert.equal(await gate.run(task), false);
  time = 20_000; assert.equal(await gate.run(task), true);
  assert.equal(reads, 3);
});

test('failed reads back off 30 seconds to 5 minutes and manual/online-style calls cannot bypass it', async () => {
  let time = 0, reads = 0;
  const gate = createPortalLoadCoordinator({ now: () => time, random: () => 0 });
  const task = async () => { reads++; throw new Error('PGRST003'); };
  for (const delay of [30_000, 60_000, 120_000, 240_000, 300_000, 300_000]) {
    assert.equal(await gate.run(task), false);
    assert.equal(gate.retryAt(), time + delay);
    const count = reads;
    time = gate.retryAt() - 1;
    const skipped = await Promise.all(Array.from({ length: 100 }, (_, index) => gate.run(task, { manual: index % 2 === 0 })));
    assert.ok(skipped.every(result => result === false));
    assert.equal(reads, count);
    time++;
  }
});

test('jitter stays within the 5-minute hard cap; successful read resets the failure budget', async () => {
  let time = 0;
  const gate = createPortalLoadCoordinator({ now: () => time, random: () => 1 });
  const fail = async () => { throw new Error('offline'); };
  await gate.run(fail); assert.equal(gate.retryAt(), 36_000);
  for (let attempt = 0; attempt < 5; attempt++) {
    time = gate.retryAt(); await gate.run(fail);
    assert.ok(gate.retryAt() - time >= 30_000);
    assert.ok(gate.retryAt() - time <= 300_000);
  }
  time = gate.retryAt(); assert.equal(await gate.run(async () => {}), true);
  assert.equal(gate.retryAt(), 0);
  time += 15_000; await gate.run(fail); assert.equal(gate.retryAt(), time + 36_000);
});

test('ordinary invalidation preserves failure cooldown; only explicit new-session reset can clear it', async () => {
  let time = 0, reads = 0;
  const gate = createPortalLoadCoordinator({ now: () => time, random: () => 0 });
  await gate.run(async () => { throw new Error('failed'); });
  gate.invalidate(); time = 10_000;
  assert.equal(await gate.run(async () => { reads++; }, { manual: true }), false);
  assert.equal(gate.retryAt(), 30_000); assert.equal(reads, 0);
  gate.invalidate({ preserveCooldown: false });
  assert.equal(await gate.run(async () => { reads++; }), true); assert.equal(reads, 1);
});

test('page navigation resets the success throttle while preserving failure deadlines and retry budget', async () => {
  let time = 0, reads = 0;
  const gate = createPortalLoadCoordinator({ now: () => time, random: () => 0 });
  await gate.run(async () => { reads++; });
  gate.invalidate({ preserveCooldown: true, resetSuccessThrottle: true });
  assert.equal(await gate.run(async () => { reads++; }), true); assert.equal(reads, 2);
  gate.invalidate({ preserveCooldown: true, resetSuccessThrottle: true });
  await gate.run(async () => { throw new Error('PGRST003'); });
  gate.invalidate({ preserveCooldown: true, resetSuccessThrottle: true });
  assert.equal(await gate.run(async () => { reads++; }, { manual: true }), false);
  assert.equal(gate.retryAt(), 30_000); assert.equal(reads, 2);
  time = 30_000; await gate.run(async () => { throw new Error('PGRST003'); });
  assert.equal(gate.retryAt(), 90_000, 'navigation does not reset the exponential failure count');
});

test('invalidation aborts the old request and a late response cannot publish or clear a newer active read', async () => {
  const gate = createPortalLoadCoordinator({ now: () => 0 });
  const old = deferred(), newer = deferred(); let visible = '', oldSignal!: AbortSignal, reads = 0;
  const first = gate.run(async (current, _manual, signal) => {
    oldSignal = signal; await old.promise; if (current()) visible = 'stale';
  });
  await Promise.resolve(); gate.invalidate({ preserveCooldown: false });
  assert.equal(oldSignal.aborted, true);
  const second = gate.run(async current => { reads++; await newer.promise; if (current()) visible = 'fresh'; });
  await Promise.resolve(); old.resolve(); assert.equal(await first, false);
  const joined = gate.run(async () => { throw new Error('must not run'); }, { manual: true });
  assert.equal(joined, second); assert.equal(reads, 1); assert.equal(visible, '');
  newer.resolve(); assert.equal(await second, true); assert.equal(visible, 'fresh');
});

test('a late failed obsolete request cannot add cooldown after a newer successful session', async () => {
  const gate = createPortalLoadCoordinator({ now: () => 0, random: () => 0 });
  const old = deferred();
  const first = gate.run(async () => old.promise);
  await Promise.resolve(); gate.invalidate({ preserveCooldown: false });
  assert.equal(await gate.run(async () => {}), true);
  old.reject(new Error('old transport failed')); assert.equal(await first, false);
  assert.equal(gate.retryAt(), 0);
});

function clock() {
  let time = 0, sequence = 0;
  const timers = new Map<number, { at: number; callback: () => void }>();
  const options = {
    now: () => time, random: () => 0,
    schedule: (callback: () => void, delay: number) => {
      const id = ++sequence; timers.set(id, { at: time + delay, callback }); return id;
    },
    cancel: (id: unknown) => { timers.delete(id as number); },
  };
  return {
    options, timers,
    async advance(to: number) {
      time = to;
      for (let turns = 0; turns < 50; turns++) {
        const due = [...timers.entries()].filter(([, timer]) => timer.at <= time);
        if (!due.length) return;
        for (const [id, timer] of due) { timers.delete(id); timer.callback(); }
        await new Promise<void>(resolve => setImmediate(resolve));
      }
      assert.fail('unexpected automatic retry loop');
    },
  };
}

test('subscription acknowledgement after an initial read queues one catch-up at the silent deadline', async () => {
  const time = clock(), gate = createPortalLoadCoordinator(time.options);
  let reads = 0;
  const task = async () => { reads++; };
  await gate.run(task); await time.advance(4_000);
  const skipped = await Promise.all(Array.from({ length: 100 }, () => gate.run(task, { followUp: true })));
  assert.ok(skipped.every(value => value === false));
  assert.equal(time.timers.size, 1); assert.equal(reads, 1);
  await time.advance(14_999); assert.equal(reads, 1);
  await time.advance(15_000); assert.equal(reads, 2); assert.equal(time.timers.size, 0);
  await time.advance(300_000); assert.equal(reads, 2, 'catch-up is not a polling loop');
});

test('in-flight acknowledgements share the active promise and still request exactly one later snapshot', async () => {
  const time = clock(), gate = createPortalLoadCoordinator(time.options), pending = deferred();
  let reads = 0;
  const task = async () => { reads++; if (reads === 1) await pending.promise; };
  const first = gate.run(task); await Promise.resolve();
  await time.advance(4_000);
  const joins = Array.from({ length: 100 }, () => gate.run(task, { followUp: true }));
  assert.ok(joins.every(value => value === first)); assert.equal(time.timers.size, 0);
  pending.resolve(); assert.equal(await first, true); assert.equal(time.timers.size, 1);
  await time.advance(15_000); assert.equal(reads, 2); assert.equal(time.timers.size, 0);
});

test('a queued catch-up honors failure cooldown and a failed catch-up does not retry itself', async () => {
  const time = clock(), gate = createPortalLoadCoordinator(time.options), pending = deferred();
  let reads = 0;
  const task = async () => { reads++; if (reads === 1) await pending.promise; throw new Error('57014'); };
  const first = gate.run(task); await Promise.resolve();
  assert.equal(gate.run(task, { followUp: true, manual: true }), first);
  pending.resolve(); assert.equal(await first, false);
  assert.equal(gate.retryAt(), 30_000); assert.equal(time.timers.size, 1);
  await time.advance(15_000); assert.equal(reads, 1);
  assert.equal(await gate.run(task, { manual: true }), false);
  await time.advance(30_000); assert.equal(reads, 2); assert.equal(gate.retryAt(), 90_000);
  assert.equal(time.timers.size, 0);
  await time.advance(600_000); assert.equal(reads, 2);
});

test('an eligible manual full read consumes the queued catch-up without an extra read at fifteen seconds', async () => {
  const time = clock(), gate = createPortalLoadCoordinator(time.options);
  let reads = 0; const task = async () => { reads++; };
  await gate.run(task); await time.advance(4_000); await gate.run(task, { followUp: true });
  await time.advance(5_000); assert.equal(await gate.run(task, { manual: true }), true);
  assert.equal(reads, 2); assert.equal(time.timers.size, 0);
  await time.advance(30_000); assert.equal(reads, 2);
  assert.equal(await gate.run(task, { followUp: true }), true);
  assert.equal(reads, 3); assert.equal(time.timers.size, 0, 'a fresh follow-up request does not queue itself');
});

test('invalidation cancels delayed catch-up and ignores even an already queued stale timer callback', async () => {
  const time = clock(), gate = createPortalLoadCoordinator(time.options);
  let oldReads = 0, newReads = 0;
  const oldTask = async () => { oldReads++; };
  await gate.run(oldTask); await gate.run(oldTask, { followUp: true });
  const staleCallback = [...time.timers.values()][0].callback;
  gate.invalidate({ preserveCooldown: false }); assert.equal(time.timers.size, 0);
  const newTask = async () => { newReads++; };
  await gate.run(newTask); await gate.run(newTask, { followUp: true });
  staleCallback(); assert.equal(time.timers.size, 1);
  await time.advance(15_000); assert.equal(oldReads, 1); assert.equal(newReads, 2);
});

test('late completion of an invalidated in-flight read cannot resurrect its pending catch-up', async () => {
  const time = clock(), gate = createPortalLoadCoordinator(time.options), pending = deferred();
  let oldReads = 0;
  const oldTask = async () => { oldReads++; await pending.promise; };
  const old = gate.run(oldTask); await Promise.resolve(); gate.run(oldTask, { followUp: true });
  gate.invalidate({ preserveCooldown: false });
  assert.equal(await gate.run(async () => {}), true);
  pending.resolve(); assert.equal(await old, false); assert.equal(time.timers.size, 0);
  await time.advance(100_000); assert.equal(oldReads, 1);
});
