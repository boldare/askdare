import { Redis } from '@upstash/redis';

/*
 * The cache in front of Mission Control's APIs (site/README.md, "Third-party APIs of the examples").
 * Every call goes through it: a fresh copy answers without a request; a stale one answers only when
 * the API fails, with its time; with neither, the tool returns `{ error }`. The Space Devs count 15
 * calls an hour per IP, and Vercel's instances share their outgoing IPs, so the copies live in the
 * site's Upstash database when one is connected, shared by every instance, and in each instance's
 * memory in front of it. Without Upstash, each instance keeps its own.
 */

/** A copy of an API's answer and when it was fetched (milliseconds since the epoch). */
export interface CacheEntry<T> {
  readonly value: T;
  readonly fetchedAt: number;
}

/** Where copies are shared between instances. */
export interface SharedStore {
  get(key: string): Promise<CacheEntry<unknown> | null>;
  /** Keeps the copy for `seconds`, the longest a stale copy may still answer. */
  set(key: string, entry: CacheEntry<unknown>, seconds: number): Promise<void>;
  /** True for the one caller that may refresh `key` in the next `seconds`. */
  claim(key: string, seconds: number): Promise<boolean>;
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

export interface Cache {
  get<T>(key: string, policy: CachePolicy<T>): Promise<Cached<T>>;
}

/** Copies in one instance's memory: enough for a burst, small enough to never matter. */
const MEMORY_ENTRIES = 200;
/** How long one instance may take to refresh a key before another may try. */
const CLAIM_SECONDS = 20;

export function createCache({
  shared,
  now = Date.now,
  log = (message: string) => console.warn(message),
}: {
  readonly shared?: SharedStore | undefined;
  readonly now?: () => number;
  readonly log?: (message: string) => void;
} = {}): Cache {
  const memory = new Map<string, CacheEntry<unknown>>();
  const loading = new Map<string, Promise<Cached<unknown>>>();

  const remember = (key: string, entry: CacheEntry<unknown>): void => {
    memory.delete(key);
    memory.set(key, entry);
    if (memory.size > MEMORY_ENTRIES) {
      const oldest = memory.keys().next().value;
      if (oldest !== undefined) memory.delete(oldest);
    }
  };

  /** The shared store is a help, never a failure: if it is down, the API answers. */
  async function fromShared<R>(
    what: string,
    task: (store: SharedStore) => Promise<R>,
    fallback: R,
  ) {
    if (!shared) return fallback;
    try {
      return await task(shared);
    } catch (error) {
      log(`[space] the shared cache failed to ${what} (${(error as Error).name})`);
      return fallback;
    }
  }

  async function refresh<T>(key: string, policy: CachePolicy<T>): Promise<Cached<T>> {
    const known = (await fromShared('read', (store) => store.get(key), null)) ?? memory.get(key);
    const fresh = (entry: CacheEntry<unknown> | null | undefined) =>
      entry !== null && entry !== undefined && now() - entry.fetchedAt < policy.freshMs;
    if (known && fresh(known)) {
      remember(key, known);
      return { value: known.value as T, fetchedAt: known.fetchedAt, stale: false };
    }
    // Another instance is asking the API right now: its copy is about to replace this one.
    if (known && !(await fromShared('claim', (store) => store.claim(key, CLAIM_SECONDS), true))) {
      return { value: known.value as T, fetchedAt: known.fetchedAt, stale: false };
    }
    try {
      const entry = { value: await policy.load(), fetchedAt: now() };
      remember(key, entry);
      await fromShared(
        'write',
        (store) => store.set(key, entry, Math.ceil(policy.staleMs / 1000)),
        undefined,
      );
      return { ...entry, stale: false };
    } catch (error) {
      log(`[space] ${key.split(':')[0]} failed (${(error as Error).name})`);
      if (known && now() - known.fetchedAt <= policy.staleMs) {
        return { value: known.value as T, fetchedAt: known.fetchedAt, stale: true };
      }
      return { error: 'unavailable' };
    }
  }

  return {
    async get<T>(key: string, policy: CachePolicy<T>): Promise<Cached<T>> {
      const mine = memory.get(key);
      if (mine && now() - mine.fetchedAt < policy.freshMs) {
        return { value: mine.value as T, fetchedAt: mine.fetchedAt, stale: false };
      }
      // Calls of one instance that arrive together share one request.
      const pending = loading.get(key);
      if (pending) return pending as Promise<Cached<T>>;
      const next = refresh(key, policy).finally(() => loading.delete(key));
      loading.set(key, next);
      return next;
    },
  };
}

/** The site's Upstash database, under keys of its own, as the chat route finds it (chat.ts). */
export function upstashSharedStore(redis: Redis): SharedStore {
  const prefix = 'askdare-space:';
  return {
    get: (key) => redis.get<CacheEntry<unknown>>(prefix + key),
    set: async (key, entry, seconds) => {
      await redis.set(prefix + key, entry, { ex: seconds });
    },
    claim: async (key, seconds) =>
      (await redis.set(`${prefix}${key}:refresh`, 1, { nx: true, ex: seconds })) === 'OK',
  };
}

/** The site's Upstash database when one is connected, as the chat route finds it. */
export function siteRedis(): Redis | undefined {
  const url = process.env['UPSTASH_REDIS_REST_URL'] || process.env['KV_REST_API_URL'];
  const token = process.env['UPSTASH_REDIS_REST_TOKEN'] || process.env['KV_REST_API_TOKEN'];
  return url && token ? new Redis({ url, token }) : undefined;
}

function sharedFromEnv(): SharedStore | undefined {
  const redis = siteRedis();
  return redis ? upstashSharedStore(redis) : undefined;
}

let site: Cache | undefined;

/** The cache every Mission Control tool uses, created on first use. */
export function spaceCache(): Cache {
  site ??= createCache({ shared: sharedFromEnv() });
  return site;
}
