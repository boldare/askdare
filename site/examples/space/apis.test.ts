import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  creditParts,
  explanationText,
  loadIssPosition,
  loadUpcomingLaunches,
  parseApodDay,
  parseApodFeed,
  pickLaunches,
  stripTags,
  USER_AGENT,
} from './apis';

// The responses e2e/servers/space-apis.mjs answers with, recorded from the real APIs.
const fixture = (name: string) =>
  readFileSync(new URL(`../../../e2e/fixtures/space/${name}`, import.meta.url), 'utf8');

const fetchMock = vi.fn<typeof fetch>();

beforeEach(() => {
  vi.stubGlobal('fetch', fetchMock);
  vi.stubEnv('SPACE_WHERETHEISS_URL', 'https://iss.test');
  vi.stubEnv('SPACE_LAUNCH_LIBRARY_URL', 'https://ll.test');
  vi.stubEnv('SPACEDEVS_API_KEY', '');
});

afterEach(() => {
  fetchMock.mockReset();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

const answer = (body: string, status = 200) => new Response(body, { status });
const sentHeaders = (call: number) =>
  new Headers((fetchMock.mock.calls[call]?.[1] as RequestInit | undefined)?.headers);

describe('wheretheiss.at', () => {
  it('reads the position and the country below, saying who asks', async () => {
    fetchMock
      .mockResolvedValueOnce(answer(fixture('wheretheiss-satellite.json')))
      .mockResolvedValueOnce(answer(fixture('wheretheiss-coordinates.json')));
    expect(await loadIssPosition()).toMatchObject({
      latitude: 50.06,
      longitude: 19.94,
      countryCode: 'PL',
      overSea: false,
      visibility: 'daylight',
    });
    expect(String(fetchMock.mock.calls[0]?.[0])).toBe('https://iss.test/v1/satellites/25544');
    expect(String(fetchMock.mock.calls[1]?.[0])).toBe(
      'https://iss.test/v1/coordinates/50.06,19.94',
    );
    expect(sentHeaders(0).get('user-agent')).toBe(USER_AGENT);
    expect(USER_AGENT).toMatch(
      /^askdare-site\/\d+\.\d+\.\d+ \(\+https:\/\/github\.com\/boldare\/askdare\)$/,
    );
  });

  it('says "over the sea" for `??`, and nothing when the lookup fails', async () => {
    fetchMock
      .mockResolvedValueOnce(answer(fixture('wheretheiss-satellite.json')))
      .mockResolvedValueOnce(answer('{"country_code":"??"}'));
    expect(await loadIssPosition()).toMatchObject({ countryCode: null, overSea: true });
    fetchMock
      .mockResolvedValueOnce(answer(fixture('wheretheiss-satellite.json')))
      .mockResolvedValueOnce(answer('', 503));
    expect(await loadIssPosition()).toMatchObject({ countryCode: null, overSea: false });
  });

  it('fails on an error status, with the status only', async () => {
    fetchMock.mockResolvedValueOnce(answer('<html>busy</html>', 503));
    await expect(loadIssPosition()).rejects.toThrow('HTTP 503');
  });
});

describe('Launch Library 2', () => {
  it('asks for the next 20 once, with the key only when one is set', async () => {
    fetchMock.mockResolvedValueOnce(answer(fixture('launch-library-upcoming.json')));
    const launches = await loadUpcomingLaunches();
    expect(String(fetchMock.mock.calls[0]?.[0])).toBe(
      'https://ll.test/2.3.0/launches/upcoming/?limit=20&mode=normal&hide_recent_previous=true',
    );
    expect(sentHeaders(0).has('authorization')).toBe(false);
    expect(launches[0]).toEqual({
      name: 'Falcon 9 Block 5 | NROL-132',
      provider: 'SpaceX',
      providerAbbrev: 'SpX',
      pad: 'Space Launch Complex 4E',
      location: 'Vandenberg SFB, CA, USA',
      countryCode: 'US',
      padLatitude: 34.632,
      padLongitude: -120.611,
      net: '2026-12-05T19:48:00.000Z',
      netPrecision: 'Minute',
      status: 'Go for Launch',
      statusAbbrev: 'Go',
      mission: 'NROL-132',
      orbit: 'Low Earth Orbit',
    });

    vi.stubEnv('SPACEDEVS_API_KEY', 'key-123');
    fetchMock.mockResolvedValueOnce(answer(fixture('launch-library-upcoming.json')));
    await loadUpcomingLaunches();
    expect(sentHeaders(1).get('authorization')).toBe('Token key-123');
  });

  it('filters the cached list by provider and by pad or place, ignoring case and accents', async () => {
    fetchMock.mockResolvedValueOnce(answer(fixture('launch-library-upcoming.json')));
    const launches = await loadUpcomingLaunches();
    const names = (list: readonly { name: string }[]) => list.map((launch) => launch.name);
    expect(
      pickLaunches(launches, { provider: 'spacex', pad: null }).every(
        (l) => l.provider === 'SpaceX',
      ),
    ).toBe(true);
    expect(names(pickLaunches(launches, { provider: null, pad: 'jiuquán' }))).toEqual([
      'Long March 4B | Unknown Payload',
    ]);
    expect(pickLaunches(launches, { provider: 'Rocket Lab', pad: 'Kourou' })).toEqual([]);
    expect(pickLaunches(launches, { provider: ' ', pad: null })).toHaveLength(launches.length);
  });
});

describe('APOD', () => {
  it('reads the feed: newest first, the date from the discussion link, the credit as parts', () => {
    const pictures = parseApodFeed(fixture('apod-feed.xml'));
    expect(pictures.map((picture) => picture.date)).toEqual([
      '2026-12-04',
      '2026-12-03',
      '2026-12-02',
    ]);
    expect(pictures[0]).toMatchObject({
      title: 'Northern Mercury from BepiColombo',
      mediaType: null,
      permalink:
        'https://science.nasa.gov/image-article/apod-2026-december-4-northern-mercury-from-bepicolombo/',
      credit: [
        {
          text: 'ESA/BepiColombo/MTM',
          href: 'https://www.esa.int/missions/about-us/directorates/science/bepicolombo',
        },
        { text: '; License:' },
        { text: 'CC BY-SA 3.0 IGO', href: 'https://creativecommons.org/licenses/by-sa/3.0/igo/' },
      ],
    });
    expect(pictures[1]?.title).toBe('The Dragon’s Egg'.replace('’', "'"));
    expect(pictures[0]?.explanation).toMatch(/^Mercury's shadowy north polar region/);
  });

  it('reads one day from the JSON route', () => {
    expect(parseApodDay(JSON.parse(fixture('apod-261201.json')))).toMatchObject({
      date: '2026-12-01',
      title: 'Asteroids Didymos and Dimorphos After Impact',
      mediaType: 'image',
      credit: [
        { text: 'ESA', href: 'https://esa.int/' },
        { text: ',' },
        { text: 'Hera mission', href: 'https://www.heramission.space/' },
      ],
    });
  });

  it('keeps credit as text: no markup, and no link that isn’t http(s)', () => {
    expect(
      creditParts('Image: <b>Ana</b> &amp; <a href="javascript:alert(1)">Bo</a><br><i>Cy</i>'),
    ).toEqual([{ text: 'Image: Ana &' }, { text: 'Bo' }, { text: '; Cy' }]);
  });

  it('leaves no markup, even from tags hidden inside tags or left open', () => {
    expect(stripTags('<scr<script>ipt>alert(1)</scr</script>ipt>')).toBe('alert(1)');
    expect(stripTags('<<b>img src=x onerror=alert(1)>')).toBe('');
    expect(stripTags('a <script b')).toBe('a script b');
    // Entities are decoded after the tags are gone: what they spell stays text, never a tag.
    expect(creditParts('&lt;script&gt;alert(1)&lt;/script&gt;')).toEqual([
      { text: '<script>alert(1)</script>' },
    ]);
    expect(explanationText('<scr<script>ipt>x</script> A comet.')).toBe('x A comet.');
  });

  it('drops the explanation’s label and tomorrow’s tease, and shortens it', () => {
    expect(
      explanationText(
        "<strong>Explanation:</strong> A <a href='x'>comet</a>.<br><br><strong>Tomorrow's picture: </strong>a bell",
      ),
    ).toBe('A comet.');
    expect(explanationText(`<p>${'word '.repeat(400)}</p>`).length).toBeLessThanOrEqual(1001);
  });
});
