/*
 * The cache in front of Mission Control's APIs, in this server's memory. Every call goes through
 * it: a fresh copy answers without a request; a stale one answers only when the API fails, with
 * its time; with neither, the tool returns `{ error }`. Enough for one machine. With several
 * instances (serverless, more than one container), each keeps its own copies and asks the APIs on
 * its own: see "Deploy" in the README for a shared store.
 */

/** A copy of an API's answer and when it was fetched (milliseconds since the epoch). */
interface CacheEntry<T> {
  readonly value: T;
  readonly fetchedAt: number;
}

export interface CachePolicy<T> {
  /** How long a copy answers without asking the API. */
  readonly freshMs: number;
  /** How long a copy may still answer when the API fails. */
  readonly staleMs: number;
  /** Asks the API. A rejection is a failure; never pass the visitor's request to it. */
  readonly load: () => Promise<T>;
}

/** An answer, `stale` when the API failed and an older copy answered instead. */
export type Cached<T> =
  | { readonly value: T; readonly fetchedAt: number; readonly stale: boolean }
  | { readonly error: 'unavailable' };

/** Copies kept at most: enough for the 30 days of pictures and a few more, never a memory issue. */
const MAX_ENTRIES = 200;

const memory = new Map<string, CacheEntry<unknown>>();
const loading = new Map<string, Promise<Cached<unknown>>>();

function remember(key: string, entry: CacheEntry<unknown>): void {
  memory.delete(key);
  memory.set(key, entry);
  if (memory.size > MAX_ENTRIES) {
    const oldest = memory.keys().next().value;
    if (oldest !== undefined) memory.delete(oldest);
  }
}

async function refresh<T>(key: string, policy: CachePolicy<T>): Promise<Cached<T>> {
  const known = memory.get(key);
  try {
    const entry = { value: await policy.load(), fetchedAt: Date.now() };
    remember(key, entry);
    return { ...entry, stale: false };
  } catch (error) {
    // The error's name only: nothing of the answer or the visitor's request reaches the log.
    console.warn(`[space] ${key.split(':')[0]} failed (${(error as Error).name})`);
    if (known && Date.now() - known.fetchedAt <= policy.staleMs) {
      return { value: known.value as T, fetchedAt: known.fetchedAt, stale: true };
    }
    return { error: 'unavailable' };
  }
}

/** The copy under `key` while it is fresh, else a new one from `policy.load`. */
export function cached<T>(key: string, policy: CachePolicy<T>): Promise<Cached<T>> {
  const mine = memory.get(key);
  if (mine && Date.now() - mine.fetchedAt < policy.freshMs) {
    return Promise.resolve({ value: mine.value as T, fetchedAt: mine.fetchedAt, stale: false });
  }
  // Calls that arrive together share one request.
  const pending = loading.get(key);
  if (pending) return pending as Promise<Cached<T>>;
  const next = refresh(key, policy).finally(() => loading.delete(key));
  loading.set(key, next);
  return next;
}
