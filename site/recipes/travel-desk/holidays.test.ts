import { describe, expect, it, vi } from 'vitest';
import { openHolidays } from './holidays';

// The shape OpenHolidays answers with, trimmed to what the tool reads.
const holiday = (date: string, name: string, regions?: string[]) => ({
  startDate: date,
  endDate: date,
  name: [{ language: 'EN', text: name }],
  nationwide: !regions,
  ...(regions ? { subdivisions: regions.map((code) => ({ code })) } : {}),
});

const YEARS: Record<string, unknown[]> = {
  '2026': [
    holiday('2026-11-11', 'Independence Day'),
    holiday('2026-12-24', 'Christmas Eve'),
    holiday('2026-12-25', 'Christmas Day'),
    holiday('2026-12-26', 'Second Day of Christmas', ['PL-XX']),
  ],
  '2027': [holiday('2027-01-01', "New Year's Day")],
};

const AGENT = 'linden-desk/1.0 ops@linden-house.example';
const DAY = 24 * 60 * 60 * 1000;

const fakeApi = () =>
  vi.fn<typeof globalThis.fetch>(async (input) => {
    const year = new URL(String(input)).searchParams.get('validFrom')?.slice(0, 4) ?? '';
    return Response.json(YEARS[year] ?? []);
  });

describe('openHolidays', () => {
  it('asks for the whole year in English and returns the holidays in the range', async () => {
    const fetch = fakeApi();
    const holidays = openHolidays({ userAgent: AGENT, fetch });
    expect(await holidays('PL', '2026-12-20', '2026-12-31')).toEqual([
      { date: '2026-12-24', endDate: '2026-12-24', name: 'Christmas Eve', nationwide: true },
      { date: '2026-12-25', endDate: '2026-12-25', name: 'Christmas Day', nationwide: true },
      {
        date: '2026-12-26',
        endDate: '2026-12-26',
        name: 'Second Day of Christmas',
        nationwide: false,
        regions: ['PL-XX'],
      },
    ]);
    const [url, init] = fetch.mock.calls[0] ?? [];
    expect(String(url)).toBe(
      'https://openholidaysapi.org/PublicHolidays?countryIsoCode=PL&validFrom=2026-01-01&validTo=2026-12-31&languageIsoCode=EN',
    );
    expect(new Headers(init?.headers).get('User-Agent')).toBe(AGENT);
  });

  it('keeps a year for 24 hours, and asks for each year a range touches', async () => {
    let now = Date.parse('2026-12-04T12:00:00Z');
    const fetch = fakeApi();
    const holidays = openHolidays({ userAgent: AGENT, fetch, now: () => now });
    await holidays('PL', '2026-12-01', '2026-12-31');
    now += DAY - 1;
    const turn = await holidays('PL', '2026-12-28', '2027-01-03');
    expect(turn?.map((h) => h.name)).toEqual(["New Year's Day"]);
    expect(fetch).toHaveBeenCalledTimes(2);
    now += 1;
    await holidays('PL', '2026-12-01', '2026-12-31');
    expect(fetch).toHaveBeenCalledTimes(3);
  });

  it('returns undefined when the API is down', async () => {
    const holidays = openHolidays({
      userAgent: AGENT,
      fetch: async () => new Response(null, { status: 502 }),
    });
    expect(await holidays('PL', '2026-12-01', '2026-12-31')).toBeUndefined();
  });
});
