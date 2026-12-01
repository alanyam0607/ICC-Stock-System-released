type Timer = ReturnType<typeof setTimeout>;
export interface RequestBatchOptions {
  signal?: AbortSignal;
  concurrency?: number;
  timeoutMs?: number;
  setTimer?: (callback: () => void, milliseconds: number) => Timer;
  clearTimer?: (timer: Timer) => void;
}

/** Complete one snapshot in input order. A failed/aborted batch never returns partial rows. */
export async function runRequestBatch<T>(
  jobs: readonly ((signal: AbortSignal) => Promise<T>)[],
  options: RequestBatchOptions = {},
): Promise<T[]> {
  options.signal?.throwIfAborted();
  if (!jobs.length) return [];
  const controller = new AbortController();
  const concurrency = Number.isFinite(options.concurrency)
    ? Math.max(1, Math.min(3, Math.floor(options.concurrency!))) : 3;
  const timeoutMs = Number.isFinite(options.timeoutMs)
    ? Math.max(1, Math.min(20_000, options.timeoutMs!)) : 20_000;
  const setTimer = options.setTimer ?? ((callback, milliseconds) => setTimeout(callback, milliseconds));
  const clearTimer = options.clearTimer ?? (timer => clearTimeout(timer));
  const results = new Array<T>(jobs.length);
  let next = 0, failed = false;
  let rejectStopped!: (error: unknown) => void;
  const stopped = new Promise<never>((_, reject) => { rejectStopped = reject; });
  const fail = (reason: unknown) => {
    if (failed) return;
    failed = true;
    const error = reason ?? new Error('資料讀取未能完成。');
    controller.abort(error);
    rejectStopped(error);
  };
  const onAbort = () => fail(options.signal?.reason ?? new Error('資料讀取已取消。'));
  options.signal?.addEventListener('abort', onAbort, { once: true });
  const timer = setTimer(() => {
    const error = new Error('資料讀取逾時，請稍後再試。');
    error.name = 'TimeoutError';
    fail(error);
  }, timeoutMs);
  const worker = async () => {
    while (next < jobs.length && !failed) {
      const index = next++;
      try {
        const value = await jobs[index](controller.signal);
        if (failed) return;
        controller.signal.throwIfAborted();
        results[index] = value;
      } catch (error) { fail(error); }
    }
  };
  try {
    // Racing cancellation also handles a client that ignores its abort signal.
    // Workers consume their own rejections and cannot publish a late result.
    await Promise.race([
      Promise.all(Array.from({ length: Math.min(concurrency, jobs.length) }, worker)),
      stopped,
    ]);
    return results;
  } finally {
    clearTimer(timer);
    options.signal?.removeEventListener('abort', onAbort);
  }
}
