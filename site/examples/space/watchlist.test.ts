import type { Redis } from '@upstash/redis';
import { describe, expect, it, vi } from 'vitest';
import {
  createWatchlist,
  memoryBackend,
  upstashBackend,
  WATCHLIST_MS,
  WATCHLIST_SIZE,
  type WatchedLaunch,
} from './watchlist';

const HOUR = 60 * 60 * 1000;

function clock(start = 1_000_000) {
  let now = start;
  return { now: () => now, advance: (ms: number) => (now += ms) };
}

const launch = (name: string): WatchedLaunch => ({
  name,
  provider: 'SpaceX',
  net: '2026-12-21T04:00:00.000Z',
  netPrecision: 'Minute',
});

function watchlist() {
  const time = clock();
  return { time, list: createWatchlist({ backend: memoryBackend(time.now), now: time.now }) };
}

describe('the launch watchlist', () => {
  it('keeps each visitor’s launches apart', async () => {
    const { list } = watchlist();
    expect(await list.add('visitor-a', launch('Falcon 9 | Starlink 12-4'))).toMatchObject({
      status: 'added',
      launches: [launch('Falcon 9 | Starlink 12-4')],
    });
    expect(await list.list('visitor-a')).toEqual([launch('Falcon 9 | Starlink 12-4')]);
    expect(await list.list('visitor-b')).toEqual([]);
  });

  it('adds a launch once', async () => {
    const { list } = watchlist();
    await list.add('visitor', launch('Ariane 62 | Metop-SG B1'));
    expect(await list.add('visitor', launch('Ariane 62 | Metop-SG B1'))).toMatchObject({
      status: 'already_on_list',
      launches: [launch('Ariane 62 | Metop-SG B1')],
    });
  });

  it(`holds ${WATCHLIST_SIZE} launches at most`, async () => {
    const { list } = watchlist();
    for (let index = 0; index < WATCHLIST_SIZE; index += 1) {
      expect(await list.add('visitor', launch(`Launch ${index}`))).toMatchObject({
        status: 'added',
      });
    }
    const full = await list.add('visitor', launch('One too many'));
    expect(full.status).toBe('full');
    expect(full.launches).toHaveLength(WATCHLIST_SIZE);
    expect(await list.list('visitor')).toHaveLength(WATCHLIST_SIZE);
  });

  it('forgets a list a day after its first launch, whatever was added since', async () => {
    const { list, time } = watchlist();
    await list.add('visitor', launch('First'));
    time.advance(23 * HOUR);
    await list.add('visitor', launch('Second'));
    expect(await list.list('visitor')).toHaveLength(2);
    time.advance(HOUR);
    expect(await list.list('visitor')).toEqual([]);
    // A new list starts its own day.
    await list.add('visitor', launch('Third'));
    time.advance(WATCHLIST_MS - 1);
    expect(await list.list('visitor')).toEqual([launch('Third')]);
  });

  it('drops lists past their day from memory, not only from answers', async () => {
    const time = clock();
    const backend = memoryBackend(time.now);
    const list = createWatchlist({ backend, now: time.now });
    await list.add('gone', launch('First'));
    time.advance(WATCHLIST_MS);
    await list.add('other', launch('Second'));
    // The backend itself no longer holds it.
    expect(await backend.get('gone')).toBeNull();
  });

  it('keeps Upstash keys under its prefix, expiring when the list does', async () => {
    const set = vi.fn().mockResolvedValue('OK');
    const get = vi.fn().mockResolvedValue(null);
    const time = clock();
    const list = createWatchlist({
      backend: upstashBackend({ get, set } as unknown as Redis),
      now: time.now,
    });
    await list.add('visitor', launch('First'));
    expect(get).toHaveBeenCalledWith('askdare-watchlist:visitor');
    expect(set).toHaveBeenCalledWith(
      'askdare-watchlist:visitor',
      { launches: [launch('First')], expiresAt: time.now() + WATCHLIST_MS },
      { pxat: time.now() + WATCHLIST_MS },
    );
  });
});
