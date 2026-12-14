/*
 * Public holidays from the OpenHolidays API: the recipe "Travel desk" (docs/recipe-travel-desk.md).
 * Free, commercial use allowed, no key: https://www.openholidaysapi.org/en/faq/. The data is under
 * the ODbL, which asks for the credit in HOLIDAYS_CREDIT. A year's holidays don't change, so each
 * country's year is fetched once and kept for 24 hours.
 */

const ENDPOINT = 'https://openholidaysapi.org/PublicHolidays';

export const HOLIDAYS_CREDIT = 'Holiday data: OpenHolidays API, ODbL';

export interface Holiday {
  /** The first day, `YYYY-MM-DD`. */
  readonly date: string;
  /** The last day: the same as `date` for a one-day holiday. */
  readonly endDate: string;
  readonly name: string;
  /** `false` for a regional holiday: `regions` names where it applies (ISO 3166-2). */
  readonly nationwide: boolean;
  readonly regions?: readonly string[];
}

/** The fields of OpenHolidays' answer the tool reads. */
interface OpenHoliday {
  readonly startDate: string;
  readonly endDate: string;
  readonly name: readonly { readonly language: string; readonly text: string }[];
  readonly nationwide: boolean;
  readonly subdivisions?: readonly { readonly code: string }[];
}

const DAY = 24 * 60 * 60 * 1000;

export interface HolidaysOptions {
  /** Your app and a contact, as for MET Norway. */
  readonly userAgent: string;
  /** For tests. */
  readonly fetch?: typeof fetch;
  readonly now?: () => number;
}

/** A holidays client with its own cache, one per app: create it once, at module level. */
export const openHolidays = ({
  userAgent,
  fetch: get = fetch,
  now = Date.now,
}: HolidaysOptions) => {
  const cache = new Map<string, { holidays: readonly Holiday[]; until: number }>();

  const year = async (
    country: string,
    year: number,
    signal?: AbortSignal,
  ): Promise<readonly Holiday[] | undefined> => {
    const key = `${country}:${year}`;
    const cached = cache.get(key);
    if (cached && now() < cached.until) return cached.holidays;

    const url = new URL(ENDPOINT);
    url.searchParams.set('countryIsoCode', country);
    url.searchParams.set('validFrom', `${year}-01-01`);
    url.searchParams.set('validTo', `${year}-12-31`);
    url.searchParams.set('languageIsoCode', 'EN');
    const response = await get(url, {
      headers: { 'User-Agent': userAgent, Accept: 'application/json' },
      signal: signal ?? null,
    }).catch(() => undefined);
    if (!response?.ok) return undefined;
    const list = (await response.json().catch(() => undefined)) as OpenHoliday[] | undefined;
    if (!Array.isArray(list)) return undefined;

    const holidays = list.map(
      (holiday): Holiday => ({
        date: holiday.startDate,
        endDate: holiday.endDate,
        name:
          holiday.name.find((name) => name.language === 'EN')?.text ??
          holiday.name[0]?.text ??
          'Public holiday',
        nationwide: holiday.nationwide,
        ...(holiday.nationwide
          ? {}
          : { regions: (holiday.subdivisions ?? []).map((region) => region.code) }),
      }),
    );
    cache.set(key, { holidays, until: now() + DAY });
    return holidays;
  };

  /** The holidays that touch `from`…`to` (inclusive), or `undefined` when the API is down. */
  return async (
    country: string,
    from: string,
    to: string,
    signal?: AbortSignal,
  ): Promise<readonly Holiday[] | undefined> => {
    const years: number[] = [];
    for (let y = Number(from.slice(0, 4)); y <= Number(to.slice(0, 4)); y++) years.push(y);
    const lists = await Promise.all(years.map((y) => year(country, y, signal)));
    if (lists.some((list) => list === undefined)) return undefined;
    return lists.flatMap((list) => list ?? []).filter((h) => h.endDate >= from && h.date <= to);
  };
};
