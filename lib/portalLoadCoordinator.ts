export interface PortalLoadRequest { manual?: boolean; followUp?: boolean }
export type PortalLoadTask = (
  current: () => boolean,
  manualRequested: () => boolean,
  signal: AbortSignal,
) => Promise<void>;

/** Per mounted App: share one refresh and bound every entry point, including manual retry. */
export function createPortalLoadCoordinator(options: {
  now?: () => number;
  random?: () => number;
  schedule?: (callback: () => void, delayMs: number) => unknown;
  cancel?: (timer: unknown) => void;
} = {}) {
  const now = options.now ?? Date.now;
  const random = options.random ?? Math.random;
  const schedule = options.schedule ?? ((callback: () => void, delayMs: number) => setTimeout(callback, delayMs));
  const cancel = options.cancel ?? ((timer: unknown) => clearTimeout(timer as ReturnType<typeof setTimeout>));
  let epoch = 0, failures = 0, retryDeadline = 0, lastStartedAt = -Infinity;
  let active: { promise: Promise<boolean>; controller: AbortController; manual: boolean } | null = null;
  let trailing: PortalLoadTask | null = null;
  let trailingTimer: unknown = null;
  let timerVersion = 0;
  const nextAllowedAt = (manual = false) => Math.max(retryDeadline, lastStartedAt + (manual ? 5_000 : 15_000));

  const clearTrailingTimer = () => {
    timerVersion += 1;
    if (trailingTimer !== null) cancel(trailingTimer);
    trailingTimer = null;
  };
  const scheduleTrailing = () => {
    if (!trailing || active || trailingTimer !== null) return;
    const token = epoch;
    const version = ++timerVersion;
    trailingTimer = schedule(() => {
      // A cancelled callback must never clear or consume a new scope's timer.
      if (token !== epoch || version !== timerVersion) return;
      trailingTimer = null;
      if (!trailing || active) return;
      if (now() < nextAllowedAt()) { scheduleTrailing(); return; }
      const task = trailing;
      trailing = null;
      // Consume this request exactly once. A failed catch-up does not create
      // another automatic retry unless a new event asks for a follow-up.
      void run(task);
    }, Math.max(0, nextAllowedAt() - now()));
  };

  const run = (task: PortalLoadTask, request: PortalLoadRequest = {}): Promise<boolean> => {
    // Check this first: every caller shares the same promise, even inside a gate.
    if (active) {
      active.manual ||= !!request.manual;
      if (request.followUp) trailing = task;
      return active.promise;
    }
    if (now() < nextAllowedAt(!!request.manual)) {
      if (request.followUp) { trailing = task; scheduleTrailing(); }
      return Promise.resolve(false);
    }
    // A fresh full read started after the notification satisfies a queued
    // catch-up too (including an eligible manual refresh at five seconds).
    trailing = null;
    clearTrailingTimer();
    lastStartedAt = now();
    const token = epoch;
    const controller = new AbortController();
    const operation = { promise: null as unknown as Promise<boolean>, controller, manual: !!request.manual };
    const current = () => token === epoch && !controller.signal.aborted;
    const work = Promise.resolve().then(async () => {
      if (!current()) return false;
      try {
        // The task must throw on a failed read; no partial snapshot is success.
        await task(current, () => operation.manual, controller.signal);
        if (!current()) return false;
        failures = 0;
        retryDeadline = 0;
        return true;
      } catch {
        if (current()) {
          failures = Math.min(failures + 1, 32);
          const sample = Math.max(0, Math.min(1, random()));
          const base = Math.min(300_000, 30_000 * 2 ** Math.min(failures - 1, 4));
          retryDeadline = now() + Math.min(300_000, Math.round(base * (1 + sample * 0.2)));
        }
        // Existing callers are often fire-and-forget. Failure is reported by the
        // task's UI handler, then represented here without an unhandled rejection.
        return false;
      }
    });
    operation.promise = work;
    active = operation;
    void work.then(() => {
      if (active === operation) { active = null; scheduleTrailing(); }
    });
    return work;
  };

  return {
    run,
    retryAt: () => retryDeadline,
    nextAllowedAt,
    invalidate: ({ preserveCooldown = true, resetSuccessThrottle = false }: { preserveCooldown?: boolean; resetSuccessThrottle?: boolean } = {}) => {
      epoch += 1;
      trailing = null;
      clearTrailingTimer();
      const old = active;
      active = null;
      old?.controller.abort(new Error('資料讀取已失效。'));
      // Only an explicit new-session reset may remove the previous deadline.
      if (!preserveCooldown) { failures = 0; retryDeadline = 0; lastStartedAt = -Infinity; }
      else if (resetSuccessThrottle) lastStartedAt = -Infinity;
    },
  };
}
