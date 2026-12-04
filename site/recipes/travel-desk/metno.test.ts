import { afterEach, describe, expect, it, vi } from 'vitest';
import { type CompactForecast, dailySummaries, metnoForecast, round4, skyInWords } from './metno';

// A few steps of the compact format: hourly on 5 December, then every 6 hours. Warsaw is UTC+1.
const FORECAST: CompactForecast = {
  properties: {
    meta: { updated_at: '2026-12-05T09:16:27Z' },
    timeseries: [
      {
        time: '2026-12-05T10:00:00Z',
        data: {
          instant: { details: { air_temperature: 1, wind_speed: 3 } },
          next_1_hours: {
            summary: { symbol_code: 'cloudy' },
            details: { precipitation_amount: 0.2 },
          },
          next_6_hours: {
            summary: { symbol_code: 'lightsnow' },
            details: { precipitation_amount: 1 },
          },
        },
      },
      {
        time: '2026-12-05T11:00:00Z',
        data: {
          instant: { details: { air_temperature: 2, wind_speed: 5 } },
          next_1_hours: {
            summary: { symbol_code: 'cloudy' },
            details: { precipitation_amount: 0.3 },
          },
          next_6_hours: {
            summary: { symbol_code: 'cloudy' },
            details: { precipitation_amount: 0.5 },
          },
        },
      },
      {
        time: '2026-12-05T22:00:00Z',
        data: {
          instant: { details: { air_temperature: -1 } },
          next_1_hours: {
            summary: { symbol_code: 'clearsky_night' },
            details: { precipitation_amount: 0 },
          },
        },
      },
      {
        time: '2026-12-06T06:00:00Z',
        data: {
          instant: { details: { air_temperature: 0 } },
          next_6_hours: { summary: { symbol_code: 'rain' }, details: { precipitation_amount: 2 } },
        },
      },
      {
        time: '2026-12-06T12:00:00Z',
        data: {
          instant: { details: { air_temperature: 4, wind_speed: 8 } },
          next_6_hours: {
            summary: { symbol_code: 'heavyrainshowersandthunder_day' },
            details: { precipitation_amount: 3.5 },
          },
        },
      },
      {
        time: '2026-12-06T18:00:00Z',
        data: {
          instant: { details: { air_temperature: 2 } },
          next_6_hours: {
            summary: { symbol_code: 'cloudy' },
            details: { precipitation_amount: 0.4 },
          },
        },
      },
      { time: '2026-12-07T00:00:00Z', data: { instant: { details: { air_temperature: 1 } } } },
    ],
  },
};

const HOTEL = { lat: 50.061697, lon: 19.937116, timeZone: 'Europe/Warsaw' };
const AGENT = 'linden-desk/1.0 ops@linden-house.example';
const T0 = Date.parse('2026-12-05T10:05:00Z');
const MINUTE = 60 * 1000;

const answer = (status: number, headers: Record<string, string> = {}): Response =>
  new Response(status === 200 ? JSON.stringify(FORECAST) : null, { status, headers });

afterEach(() => {
  vi.restoreAllMocks();
});

describe('dailySummaries', () => {
  it('summarizes each local day with daytime data, without counting an hour twice', () => {
    expect(dailySummaries(FORECAST, 'Europe/Warsaw')).toEqual([
      { date: '2026-12-05', sky: 'Cloudy', lowC: -1, highC: 2, precipitationMm: 0.5, windMs: 5 },
      {
        date: '2026-12-06',
        sky: 'Heavy rain showers and thunder',
        lowC: 0,
        highC: 4,
        precipitationMm: 5.9,
        windMs: 8,
      },
    ]);
  });

  it("puts MET Norway's symbol codes in words", () => {
    expect(skyInWords('clearsky_polartwilight')).toBe('Clear sky');
    expect(skyInWords('lightsleetshowers_night')).toBe('Light sleet showers');
    expect(skyInWords('snowandthunder')).toBe('Snow and thunder');
  });
});

describe('metnoForecast', () => {
  it('names the app and rounds the coordinates to 4 decimals', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(async () => answer(200));
    const forecast = metnoForecast({ userAgent: AGENT, fetch, now: () => T0 });
    const result = await forecast(HOTEL);
    expect(result.ok && result.days).toHaveLength(2);
    const [url, init] = fetch.mock.calls[0] ?? [];
    expect(url).toBe(
      'https://api.met.no/weatherapi/locationforecast/2.0/compact?lat=50.0617&lon=19.9371',
    );
    expect(new Headers(init?.headers).get('User-Agent')).toBe(AGENT);
    expect(round4(-0.123456)).toBe(-0.1235);
  });

  it('keeps the forecast until Expires, then asks with If-Modified-Since and keeps it on a 304', async () => {
    let now = T0;
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(
        answer(200, {
          Expires: new Date(T0 + 10 * MINUTE).toUTCString(),
          'Last-Modified': 'Sat, 05 Dec 2026 09:16:27 GMT',
        }),
      )
      .mockResolvedValueOnce(answer(304, { Expires: new Date(T0 + 40 * MINUTE).toUTCString() }));
    const forecast = metnoForecast({ userAgent: AGENT, fetch, now: () => now });

    await forecast(HOTEL);
    now = T0 + 9 * MINUTE;
    await forecast(HOTEL);
    expect(fetch).toHaveBeenCalledTimes(1);

    now = T0 + 11 * MINUTE;
    const result = await forecast(HOTEL);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(new Headers(fetch.mock.calls[1]?.[1]?.headers).get('If-Modified-Since')).toBe(
      'Sat, 05 Dec 2026 09:16:27 GMT',
    );
    expect(result.ok && result.days[0]?.sky).toBe('Cloudy');

    now = T0 + 39 * MINUTE;
    await forecast(HOTEL);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('refuses to call without a contact in the User-Agent', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const fetch = vi.fn<typeof globalThis.fetch>();
    const forecast = metnoForecast({ userAgent: 'node', fetch });
    expect(await forecast(HOTEL)).toEqual({ ok: false, reason: 'setup' });
    expect(fetch).not.toHaveBeenCalled();
    expect(error).toHaveBeenCalledOnce();
  });

  it('reports a 403 as a setup error, and anything else as unavailable', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const refused = metnoForecast({ userAgent: AGENT, fetch: async () => answer(403) });
    expect(await refused(HOTEL)).toEqual({ ok: false, reason: 'setup' });
    const down = metnoForecast({ userAgent: AGENT, fetch: async () => answer(503) });
    expect(await down(HOTEL)).toEqual({ ok: false, reason: 'unavailable' });
    const offline = metnoForecast({
      userAgent: AGENT,
      fetch: async () => {
        throw new TypeError('fetch failed');
      },
    });
    expect(await offline(HOTEL)).toEqual({ ok: false, reason: 'unavailable' });
  });
});
