/*
 * The weather from MET Norway's Locationforecast 2.0, summarized per day: the recipe "Travel desk"
 * (docs/recipe-travel-desk.md). Read the terms before you use it, and have someone in authority
 * accept them: https://api.met.no/doc/TermsOfService. What this file does because of them:
 *
 * - Every request names your app and a contact in `User-Agent`. It's a required setting with no
 *   default, so a copy of this recipe sends its own contact, never someone else's.
 * - Coordinates are rounded to 4 decimals: MET Norway answers 5 or more with a 403.
 * - A forecast is cached until its `Expires` header, then asked for again with `If-Modified-Since`;
 *   a 304 keeps the cached copy. That keeps the app far below the 20 requests a second allowed.
 * - A 403 is a setup error (the `User-Agent` or the coordinates), not an outage.
 * - The summaries are derived data, and the credit says so (CC BY 4.0): METNO_CREDIT.
 */

const ENDPOINT = 'https://api.met.no/weatherapi/locationforecast/2.0/compact';

export const METNO_CREDIT = 'Daily summaries based on data from MET Norway';

/** At most 4 decimals, about 11 metres: MET Norway answers 5 or more with a 403. */
export const round4 = (value: number): number => Math.round(value * 10_000) / 10_000;

/** MET Norway blocks generic agents: the value must name a contact, an email or a URL. */
export const hasContact = (userAgent: string): boolean => /@|https?:\/\//.test(userAgent);

/** The parts of the compact format the summaries read. */
interface Period {
  readonly summary?: { readonly symbol_code?: string };
  readonly details?: { readonly precipitation_amount?: number };
}
export interface CompactForecast {
  readonly properties: {
    readonly meta: { readonly updated_at: string };
    readonly timeseries: readonly {
      readonly time: string;
      readonly data: {
        readonly instant: {
          readonly details: { readonly air_temperature?: number; readonly wind_speed?: number };
        };
        readonly next_1_hours?: Period;
        readonly next_6_hours?: Period;
      };
    }[];
  };
}

export interface DaySummary {
  /** The day at the place, `YYYY-MM-DD`. */
  readonly date: string;
  /** In words, from the period that starts closest to noon: "Light rain". */
  readonly sky: string;
  readonly lowC: number;
  readonly highC: number;
  readonly precipitationMm: number;
  readonly windMs: number;
}

const SKY = new Map([
  ['clearsky', 'Clear sky'],
  ['fair', 'Fair'],
  ['partlycloudy', 'Partly cloudy'],
  ['cloudy', 'Cloudy'],
  ['fog', 'Fog'],
]);
for (const kind of ['rain', 'sleet', 'snow']) {
  for (const strength of ['light', '', 'heavy']) {
    for (const showers of ['', 'showers']) {
      const words = [strength, kind, showers].filter(Boolean).join(' ');
      SKY.set(`${strength}${kind}${showers}`, words[0]?.toUpperCase() + words.slice(1));
    }
  }
}

/** MET Norway's symbol code in words: `lightrainshowersandthunder_day` → "Light rain showers and thunder". */
export const skyInWords = (symbol: string): string => {
  const base = symbol.replace(/_(day|night|polartwilight)$/, '');
  const thunder = base.endsWith('andthunder');
  const sky = thunder ? base.slice(0, -'andthunder'.length) : base;
  const words = SKY.get(sky) ?? sky;
  return thunder ? `${words} and thunder` : words;
};

const HOUR = 60 * 60 * 1000;

/**
 * One summary per day at the place: the lowest and highest temperature, the precipitation, the
 * strongest wind and the sky around noon. The forecast is hourly for about two days, then in steps
 * of 6 hours, so later days are rougher. A day without daytime data (the rest of today in the
 * evening, the forecast's last hours) is left out.
 */
export const dailySummaries = (
  forecast: CompactForecast,
  timeZone: string,
): readonly DaySummary[] => {
  const format = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    hourCycle: 'h23',
  });
  const days = new Map<
    string,
    { low: number; high: number; mm: number; wind: number; sky?: string; fromNoon: number }
  >();
  let counted = 0;
  for (const { time, data } of forecast.properties.timeseries) {
    const at = Date.parse(time);
    const parts = Object.fromEntries(format.formatToParts(at).map((p) => [p.type, p.value]));
    const date = `${parts['year']}-${parts['month']}-${parts['day']}`;
    const hour = Number(parts['hour']);
    const day = days.get(date) ?? { low: Infinity, high: -Infinity, mm: 0, wind: 0, fromNoon: 99 };
    days.set(date, day);

    const { air_temperature: temperature, wind_speed: wind } = data.instant.details;
    if (temperature !== undefined) {
      day.low = Math.min(day.low, temperature);
      day.high = Math.max(day.high, temperature);
    }
    if (wind !== undefined) day.wind = Math.max(day.wind, wind);

    // Hourly periods while there are any, then 6-hour ones: never count an hour twice.
    const hours = data.next_1_hours ? 1 : 6;
    const mm = (data.next_1_hours ?? data.next_6_hours)?.details?.precipitation_amount;
    if (at >= counted && mm !== undefined) {
      day.mm += mm;
      counted = at + hours * HOUR;
    }

    const symbol = (data.next_6_hours ?? data.next_1_hours)?.summary?.symbol_code;
    if (symbol && hour >= 6 && hour <= 18 && Math.abs(hour - 12) < day.fromNoon) {
      day.sky = skyInWords(symbol);
      day.fromNoon = Math.abs(hour - 12);
    }
  }
  return [...days].flatMap(([date, day]) =>
    day.sky === undefined || day.low === Infinity
      ? []
      : [
          {
            date,
            sky: day.sky,
            lowC: Math.round(day.low),
            highC: Math.round(day.high),
            precipitationMm: Math.round(day.mm * 10) / 10,
            windMs: Math.round(day.wind),
          },
        ],
  );
};

export type Forecast =
  | { readonly ok: true; readonly days: readonly DaySummary[]; readonly updatedAt: string }
  /** `setup`: the `User-Agent` or the coordinates are wrong. `unavailable`: try again later. */
  | { readonly ok: false; readonly reason: 'setup' | 'unavailable' };

export interface ForecastOptions {
  /**
   * Required: your app and a contact, for example
   * `linden-house.example/1.0 (+https://linden-house.example/contact)` or `linden-desk/1.0 ops@linden-house.example`.
   */
  readonly userAgent: string;
  /** For tests. */
  readonly fetch?: typeof fetch;
  readonly now?: () => number;
}

/** When `Expires` is missing or already past: half of the hourly update in the Nordic area. */
const FALLBACK_TTL = 30 * 60 * 1000;

const expiresAt = (response: Response, now: number): number => {
  const expires = Date.parse(response.headers.get('Expires') ?? '');
  return Number.isFinite(expires) && expires > now ? expires : now + FALLBACK_TTL;
};

/** A forecast client with its own cache, one per app: create it once, at module level. */
export const metnoForecast = ({
  userAgent,
  fetch: get = fetch,
  now = Date.now,
}: ForecastOptions) => {
  const cache = new Map<
    string,
    { forecast: CompactForecast; lastModified: string | null; expires: number }
  >();
  const logged = new Set<string>();
  const once = (message: string): void => {
    if (logged.has(message)) return;
    logged.add(message);
    console.error(`[travel-desk] MET Norway: ${message}`);
  };

  return async (
    place: { readonly lat: number; readonly lon: number; readonly timeZone: string },
    signal?: AbortSignal,
  ): Promise<Forecast> => {
    if (!hasContact(userAgent)) {
      once('set API_USER_AGENT to your app and a contact (an email or a URL).');
      return { ok: false, reason: 'setup' };
    }
    const lat = round4(place.lat);
    const lon = round4(place.lon);
    const key = `${lat},${lon}`;
    let cached = cache.get(key);

    // Never ask again before `Expires`.
    if (!cached || now() >= cached.expires) {
      const headers: Record<string, string> = {
        'User-Agent': userAgent,
        Accept: 'application/json',
      };
      if (cached?.lastModified) headers['If-Modified-Since'] = cached.lastModified;
      const response = await get(`${ENDPOINT}?lat=${lat}&lon=${lon}`, {
        headers,
        signal: signal ?? null,
      }).catch(() => undefined);

      if (response?.status === 304 && cached) {
        cached.expires = expiresAt(response, now());
      } else if (response?.status === 403) {
        once('403 Forbidden: check API_USER_AGENT, and that coordinates have at most 4 decimals.');
        return { ok: false, reason: 'setup' };
      } else if (response?.ok) {
        if (response.status === 203) once('203: this version of Locationforecast is deprecated.');
        const forecast = (await response.json().catch(() => undefined)) as
          | CompactForecast
          | undefined;
        if (!forecast?.properties?.timeseries) return { ok: false, reason: 'unavailable' };
        cached = {
          forecast,
          lastModified: response.headers.get('Last-Modified'),
          expires: expiresAt(response, now()),
        };
        cache.set(key, cached);
      } else {
        // A 429, a 5xx or no answer. An expired forecast isn't served.
        return { ok: false, reason: 'unavailable' };
      }
    }

    return {
      ok: true,
      days: dailySummaries(cached.forecast, place.timeZone).slice(0, 7),
      updatedAt: cached.forecast.properties.meta.updated_at,
    };
  };
};
