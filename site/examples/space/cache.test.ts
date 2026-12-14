import { describe, expect, it, vi } from 'vitest';
import { type CacheEntry, createCache, type SharedStore } from './cache';

const MINUTE = 60_000;

function clock(start = 1_000_000) {
  let now = start;
  return { now: () => now, advance: (ms: number) => (now += ms) };
}

/** A shared store in memory, like Upstash with every instance pointed at it. */
function memoryStore(): SharedStore & { claims: string[] } {
  const entries = new Map<string, CacheEntry<unknown>>();
  const claimed = new Set<string>();
  const claims: string[] = [];
  return {
    claims,
    get: async (key) => entries.get(key) ?? null,
    set: async (key, entry) => {
      entries.set(key, entry);
    },
    claim: async (key) => {
      claims.push(key);
      if (claimed.has(key)) return false;
      claimed.add(key);
      return true;
    },
  };
}

const policy = (load: () => Promise<unknown>) => ({
  freshMs: 10 * MINUTE,
  staleMs: 60 * MINUTE,
  load,
});
const silent = () => undefined;

describe('the space cache', () => {
  it('asks the API once while the copy is fresh, then again', async () => {
    const time = clock();
    const cache = createCache({ now: time.now, log: silent });
    const load = vi.fn().mockResolvedValueOnce('first').mockResolvedValueOnce('second');
    expect(await cache.get('launches', policy(load))).toEqual({
      value: 'first',
      fetchedAt: time.now(),
      stale: false,
    });
    time.advance(9 * MINUTE);
    expect(await cache.get('launches', policy(load))).toMatchObject({ value: 'first' });
    expect(load).toHaveBeenCalledTimes(1);
    time.advance(2 * MINUTE);
    expect(await cache.get('launches', policy(load))).toMatchObject({ value: 'second' });
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('shares one request among calls that arrive together', async () => {
    const cache = createCache({ log: silent });
    let resolve: (value: string) => void = () => undefined;
    const load = vi.fn(() => new Promise<string>((done) => (resolve = done)));
    const both = Promise.all([cache.get('iss', policy(load)), cache.get('iss', policy(load))]);
    await vi.waitFor(() => expect(load).toHaveBeenCalled());
    resolve('here');
    expect((await both).map((answer) => ('value' in answer ? answer.value : answer))).toEqual([
      'here',
      'here',
    ]);
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('answers with an older copy and its time when the API fails, while it may', async () => {
    const time = clock();
    const log = vi.fn();
    const cache = createCache({ now: time.now, log });
    await cache.get(
      'launches',
      policy(async () => 'list'),
    );
    const fetchedAt = time.now();
    time.advance(30 * MINUTE);
    const failing = policy(async () => {
      throw new TypeError('fetch failed');
    });
    expect(await cache.get('launches', failing)).toEqual({ value: 'list', fetchedAt, stale: true });
    // Only the API's name and the error's class reach the log.
    expect(log).toHaveBeenCalledWith('[space] launches failed (TypeError)');
    time.advance(31 * MINUTE);
    expect(await cache.get('launches', failing)).toEqual({ error: 'unavailable' });
  });

  it('says unavailable when the API fails and nothing was cached', async () => {
    const cache = createCache({ log: silent });
    const answer = await cache.get(
      'apod:2000-01-01',
      policy(async () => {
        throw new Error('HTTP 500');
      }),
    );
    expect(answer).toEqual({ error: 'unavailable' });
  });

  it('shares copies between instances through the shared store', async () => {
    const time = clock();
    const shared = memoryStore();
    const one = createCache({ shared, now: time.now, log: silent });
    const two = createCache({ shared, now: time.now, log: silent });
    const load = vi.fn().mockResolvedValue('list');
    await one.get('launches', policy(load));
    expect(await two.get('launches', policy(load))).toMatchObject({ value: 'list', stale: false });
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('lets one instance refresh a stale copy while the others answer with it', async () => {
    const time = clock();
    const shared = memoryStore();
    const one = createCache({ shared, now: time.now, log: silent });
    const two = createCache({ shared, now: time.now, log: silent });
    await one.get(
      'launches',
      policy(async () => 'old'),
    );
    time.advance(11 * MINUTE);
    let resolve: (value: string) => void = () => undefined;
    const slow = policy(() => new Promise<string>((done) => (resolve = done)));
    const refreshing = one.get('launches', slow);
    await vi.waitFor(() => expect(shared.claims).toHaveLength(1));
    const other = vi.fn().mockResolvedValue('never');
    expect(await two.get('launches', policy(other))).toMatchObject({ value: 'old', stale: false });
    expect(other).not.toHaveBeenCalled();
    resolve('new');
    expect(await refreshing).toMatchObject({ value: 'new' });
  });

  it('carries on without the shared store when it fails', async () => {
    const log = vi.fn();
    const broken: SharedStore = {
      get: async () => {
        throw new Error('down');
      },
      set: async () => {
        throw new Error('down');
      },
      claim: async () => {
        throw new Error('down');
      },
    };
    const cache = createCache({ shared: broken, log });
    expect(
      await cache.get(
        'iss',
        policy(async () => 'here'),
      ),
    ).toMatchObject({ value: 'here' });
    expect(log).toHaveBeenCalledWith('[space] the shared cache failed to read (Error)');
  });
});
