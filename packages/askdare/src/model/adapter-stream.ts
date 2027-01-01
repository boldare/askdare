/*
 * The guards on reading an adapter's stream, shared by a turn's steps and the eval grader's call.
 */

/** How many events of an adapter's are read before askdare lets timers run. */
export const EVENTS_PER_PAUSE = 256;
/** The most text of one model call, far over any model's output: a stream without an end stops. */
export const MAX_ANSWER_CHARS = 2_000_000;

/**
 * Waits for the promise, or rejects as soon as the signal aborts: an adapter that ignores the
 * signal can't hold a call past its deadline or after the caller left.
 */
export function raced<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  // A late rejection, once nobody waits for it, must not go unhandled.
  promise.catch(() => undefined);
  if (signal.aborted) return Promise.reject(signal.reason);
  return new Promise<T>((resolve, reject) => {
    const abort = (): void => reject(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
    promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
  });
}

/** Lets the adapter clean up, without waiting for it. */
export function release(iterator: AsyncIterator<unknown>): void {
  try {
    const returned = iterator.return?.();
    if (returned) Promise.resolve(returned).catch(() => undefined);
  } catch {
    // Its own cleanup failed: nothing askdare reads depends on it.
  }
}
