import { describe, expect, it, vi } from 'vitest';
import type { Launch } from './apis';
import { addToWatchlist, watchlist } from './tools';

const launch = (name: string, net: string): Launch => ({
  name,
  provider: 'SpaceX',
  providerAbbrev: 'SpX',
  pad: 'Space Launch Complex 40',
  location: 'Cape Canaveral SFS, FL, USA',
  countryCode: 'USA',
  padLatitude: null,
  padLongitude: null,
  net,
  netPrecision: 'Minute',
  status: 'Go for Launch',
  statusAbbrev: 'Go',
  mission: null,
  orbit: null,
});

const LAUNCHES = [
  launch('Falcon 9 Block 5 | Starlink Group 12-4', '2026-12-21T04:00:00.000Z'),
  launch('Falcon 9 Block 5 | NROL-132', '2026-12-22T10:00:00.000Z'),
  launch('Falcon 9 Block 5 | NROL-53', '2026-12-23T10:00:00.000Z'),
];

// The launch list from the cache, without Upstash: the watchlist stays in this test's memory.
vi.mock('./cache', () => ({
  siteRedis: () => undefined,
  spaceCache: () => ({
    get: async () => ({ value: LAUNCHES, fetchedAt: 0, stale: false }),
  }),
}));

const context = (visitorId: string) => ({
  botId: 'space',
  visitorId,
  locale: 'en',
  source: 'chat' as const,
  signal: new AbortController().signal,
});

describe('the watchlist tools', () => {
  it('ask the visitor to approve the launch the model picked', () => {
    expect(
      addToWatchlist.approval?.summary({ launch: 'Falcon 9 Block 5 | Starlink Group 12-4' }),
    ).toBe('Add Falcon 9 Block 5 | Starlink Group 12-4 to your watchlist?');
  });

  it('take whose list it is from the context only', () => {
    expect(Object.keys(addToWatchlist.input.shape)).toEqual(['launch']);
    expect(Object.keys(watchlist.input.shape)).toEqual([]);
  });

  it('add a launch of the schedule to the visitor’s own list, by its unique name', async () => {
    const added = await addToWatchlist.execute({ launch: 'Starlink Group 12-4' }, context('ana'));
    expect(added).toMatchObject({
      status: 'added',
      launch: { name: 'Falcon 9 Block 5 | Starlink Group 12-4' },
      watchlist: [
        {
          name: 'Falcon 9 Block 5 | Starlink Group 12-4',
          provider: 'SpaceX',
          net: '2026-12-21T04:00:00.000Z',
          netPrecision: 'Minute',
        },
      ],
    });
    expect(await watchlist.execute({}, context('ana'))).toMatchObject({
      watchlist: [{ name: 'Falcon 9 Block 5 | Starlink Group 12-4' }],
      note: expect.stringContaining('no reminder is ever sent'),
    });
    expect(await watchlist.execute({}, context('ben'))).toMatchObject({ watchlist: [] });
  });

  it('add nothing for a launch that isn’t on the schedule or isn’t one', async () => {
    for (const name of ['Starship | Flight 99', 'NROL']) {
      expect(await addToWatchlist.execute({ launch: name }, context('cleo'))).toMatchObject({
        error: expect.stringContaining('get_next_launches'),
      });
    }
    expect(await watchlist.execute({}, context('cleo'))).toMatchObject({ watchlist: [] });
  });

  it('show the list on a card, in the visitor’s language', async () => {
    const result = await watchlist.execute({}, { ...context('dora'), locale: 'pl-PL' });
    expect(watchlist.ui?.(JSON.parse(JSON.stringify(result)))).toEqual({
      launches: [],
      lang: 'pl',
    });
  });
});
