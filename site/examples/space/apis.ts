import askdare from '@boldare/askdare/package.json';

/*
 * Mission Control's three APIs, as site/README.md ("Third-party APIs of the examples") describes
 * them: what to ask, with which headers, and the few fields the tools keep. Only the server calls
 * them, through the cache (cache.ts). The base URLs come from the environment so that the e2e tests
 * answer from recorded JSON (e2e/servers/space-apis.mjs); they default to the real APIs.
 */

/** Every request says who is asking, as MET Norway requires and The Space Devs ask. */
export const USER_AGENT = `askdare-site/${askdare.version} (+https://github.com/boldare/askdare)`;

/** The biggest answer read: Launch Library 2's 20 launches are about 200 KB, the feed 400 KB. */
const MAX_BYTES = 2_000_000;

export function apiBases() {
  const env = process.env;
  return {
    wheretheiss: env['SPACE_WHERETHEISS_URL'] || 'https://api.wheretheiss.at',
    // The Space Devs' development copy has stale data and no limit: for `next dev` only.
    launchLibrary:
      env['SPACE_LAUNCH_LIBRARY_URL'] ||
      (env['NODE_ENV'] === 'development'
        ? 'https://lldev.thespacedevs.com'
        : 'https://ll.thespacedevs.com'),
    apod: env['SPACE_APOD_URL'] || 'https://science.nasa.gov',
  };
}

/** A failed request, named by its status only: nothing of the answer reaches the log. */
export class ApiError extends Error {
  override readonly name = 'ApiError';
}

async function fetchText(
  url: string,
  { timeoutMs, headers = {} }: { readonly timeoutMs: number; readonly headers?: HeadersInit },
): Promise<string> {
  const response = await fetch(url, {
    headers: { 'user-agent': USER_AGENT, ...headers },
    redirect: 'error',
    signal: AbortSignal.timeout(timeoutMs),
    cache: 'no-store',
  });
  if (!response.ok) throw new ApiError(`HTTP ${response.status}`);
  const text = await response.text();
  if (text.length > MAX_BYTES) throw new ApiError('Too large');
  return text;
}

const fetchJson = async (url: string, options: Parameters<typeof fetchText>[1]) =>
  JSON.parse(await fetchText(url, options)) as unknown;

const record = (value: unknown): Record<string, unknown> =>
  typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};

function number(value: unknown, what: string): number {
  const parsed = typeof value === 'string' ? Number(value) : value;
  if (typeof parsed !== 'number' || !Number.isFinite(parsed)) {
    throw new ApiError(`No ${what}`);
  }
  return parsed;
}

function text(value: unknown, what: string): string {
  if (typeof value !== 'string' || value.trim() === '') throw new ApiError(`No ${what}`);
  return value.trim();
}

const optionalText = (value: unknown): string | null =>
  typeof value === 'string' && value.trim() !== '' ? value.trim() : null;

// --- wheretheiss.at ----------------------------------------------------------------------------

export interface IssPosition {
  readonly latitude: number;
  readonly longitude: number;
  readonly altitudeKm: number;
  readonly speedKmh: number;
  /** `daylight` or `eclipsed` (in Earth's shadow). */
  readonly visibility: string;
  /** ISO 3166 alpha-2 of the country below, or null over the sea or when the lookup failed. */
  readonly countryCode: string | null;
  readonly overSea: boolean;
  readonly observedAt: string;
}

/** The ISS's position (NORAD 25544), then the country below it. */
export async function loadIssPosition(): Promise<IssPosition> {
  const base = apiBases().wheretheiss;
  const body = record(await fetchJson(`${base}/v1/satellites/25544`, { timeoutMs: 4_000 }));
  const latitude = number(body['latitude'], 'latitude');
  const longitude = number(body['longitude'], 'longitude');
  const position = {
    latitude,
    longitude,
    altitudeKm: number(body['altitude'], 'altitude'),
    speedKmh: number(body['velocity'], 'velocity'),
    visibility: optionalText(body['visibility']) ?? 'unknown',
    observedAt: new Date(number(body['timestamp'], 'timestamp') * 1000).toISOString(),
  };
  // The country is a nicety: without it the position still answers.
  try {
    const where = record(
      await fetchJson(`${base}/v1/coordinates/${latitude.toFixed(2)},${longitude.toFixed(2)}`, {
        timeoutMs: 3_000,
      }),
    );
    const code = optionalText(where['country_code']);
    const known = code !== null && /^[A-Z]{2}$/.test(code);
    return { ...position, countryCode: known ? code : null, overSea: code === '??' };
  } catch {
    return { ...position, countryCode: null, overSea: false };
  }
}

// --- Launch Library 2 ----------------------------------------------------------------------------

export interface Launch {
  readonly name: string;
  readonly provider: string;
  readonly providerAbbrev: string | null;
  readonly pad: string;
  readonly location: string;
  readonly countryCode: string | null;
  readonly padLatitude: number | null;
  readonly padLongitude: number | null;
  /** "No earlier than": the planned time, as precise as `netPrecision` says. */
  readonly net: string;
  /** `Second`, `Minute`, `Hour`, `Day`, `Month`, `Quarter 4`…, or null when not given. */
  readonly netPrecision: string | null;
  readonly status: string;
  /** `Go`, `TBC`, `TBD`, `Hold`, `In Flight`, `Success`, `Failure`… */
  readonly statusAbbrev: string;
  readonly mission: string | null;
  readonly orbit: string | null;
}

const optionalNumber = (value: unknown): number | null => {
  const parsed = typeof value === 'string' ? Number(value) : value;
  return typeof parsed === 'number' && Number.isFinite(parsed) ? parsed : null;
};

function toLaunch(value: unknown): Launch {
  const launch = record(value);
  const provider = record(launch['launch_service_provider']);
  const pad = record(launch['pad']);
  const status = record(launch['status']);
  const mission = record(launch['mission']);
  const net = text(launch['net'], 'net');
  if (Number.isNaN(Date.parse(net))) throw new ApiError('Bad net');
  return {
    name: text(launch['name'], 'name'),
    provider: optionalText(provider['name']) ?? 'Unknown',
    providerAbbrev: optionalText(provider['abbrev']),
    pad: optionalText(pad['name']) ?? 'Unknown pad',
    location: optionalText(record(pad['location'])['name']) ?? 'Unknown',
    countryCode: optionalText(record(pad['country'])['alpha_2_code']),
    padLatitude: optionalNumber(pad['latitude']),
    padLongitude: optionalNumber(pad['longitude']),
    net: new Date(net).toISOString(),
    netPrecision: optionalText(record(launch['net_precision'])['name']),
    status: optionalText(status['name']) ?? 'Unknown',
    statusAbbrev: optionalText(status['abbrev']) ?? 'TBD',
    mission: optionalText(mission['name']),
    orbit: optionalText(record(mission['orbit'])['name']),
  };
}

/**
 * The next 20 launches in one request: filters run on this list, never as requests of their own,
 * so the site stays at one call per refresh. A key, if set, lifts the 15 calls an hour per IP.
 */
export async function loadUpcomingLaunches(): Promise<readonly Launch[]> {
  const key = process.env['SPACEDEVS_API_KEY'];
  const body = record(
    await fetchJson(
      `${apiBases().launchLibrary}/2.3.0/launches/upcoming/?limit=20&mode=normal&hide_recent_previous=true`,
      { timeoutMs: 10_000, headers: key ? { authorization: `Token ${key}` } : {} },
    ),
  );
  const results = body['results'];
  if (!Array.isArray(results)) throw new ApiError('No results');
  return results.map(toLaunch);
}

/** Lowercase, without accents, for matching what the visitor typed against the list. */
const fold = (value: string): string =>
  value.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().trim();

/** The launches that match a provider and a pad or place, soonest first. */
export function pickLaunches(
  launches: readonly Launch[],
  { provider, pad }: { readonly provider: string | null; readonly pad: string | null },
): readonly Launch[] {
  const wanted = (field: string | null) =>
    field === null || fold(field) === '' ? null : fold(field);
  const byProvider = wanted(provider);
  const byPad = wanted(pad);
  return launches
    .filter(
      (launch) =>
        (byProvider === null ||
          [launch.provider, launch.providerAbbrev ?? ''].some((name) =>
            fold(name).includes(byProvider),
          )) &&
        (byPad === null ||
          [launch.pad, launch.location].some((name) => fold(name).includes(byPad))),
    )
    .toSorted((a, b) => Date.parse(a.net) - Date.parse(b.net));
}

// --- NASA's Astronomy Picture of the Day ----------------------------------------------------------

/**
 * A piece of APOD's credit line: text, and a link when the line links it. Parts are trimmed: a
 * space goes between two of them unless the second starts with punctuation.
 */
export interface CreditPart {
  readonly text: string;
  readonly href?: string;
}

export interface SpacePicture {
  /** `YYYY-MM-DD`. */
  readonly date: string;
  readonly title: string;
  /** `image`, `video` or `iframe`; the feed doesn't say, so null from it. */
  readonly mediaType: string | null;
  /** Plain text, shortened, for the model. */
  readonly explanation: string;
  readonly credit: readonly CreditPart[];
  /** The picture's page on NASA's site. */
  readonly permalink: string;
}

const ENTITIES: Readonly<Record<string, string>> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
};

export const decodeEntities = (value: string): string =>
  value.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, name: string) => {
    if (name.startsWith('#x') || name.startsWith('#X')) {
      return String.fromCodePoint(Number.parseInt(name.slice(2), 16));
    }
    if (name.startsWith('#')) return String.fromCodePoint(Number(name.slice(1)));
    return ENTITIES[name.toLowerCase()] ?? whole;
  });

const unwrapCdata = (value: string): string =>
  value.replace(/^\s*<!\[CDATA\[([\s\S]*?)\]\]>\s*$/, '$1');

/** HTML as plain text: tags dropped, entities decoded, white space collapsed. */
/**
 * Drops every tag, again until none is left (`<scr<script>ipt>` leaves nothing), then any `<` or
 * `>` still standing, so no markup survives; entities are decoded only after that, into text.
 */
export function stripTags(html: string): string {
  let text = html;
  let previous: string;
  do {
    previous = text;
    text = text.replace(/<[^<>]*>/g, '');
  } while (text !== previous);
  return text.replace(/[<>]/g, '');
}

const plain = (html: string): string =>
  decodeEntities(stripTags(html.replace(/<br\s*\/?>/gi, ' ')))
    .replace(/\s+/g, ' ')
    .trim();

/**
 * APOD's credit line (HTML with links) as text and links, never as HTML: `<br>` becomes "; ",
 * other tags go, and only absolute http(s) links stay links.
 */
export function creditParts(html: string): readonly CreditPart[] {
  const parts: CreditPart[] = [];
  const source = unwrapCdata(html).replace(/<br\s*\/?>/gi, '; ');
  const link = /<a\s[^>]*?href\s*=\s*(["'])(.*?)\1[^>]*>([\s\S]*?)<\/a>/gi;
  let at = 0;
  const addText = (chunk: string) => {
    const value = plain(chunk);
    if (value) parts.push({ text: value });
  };
  for (const match of source.matchAll(link)) {
    addText(source.slice(at, match.index));
    const label = plain(match[3] ?? '');
    const href = decodeEntities(match[2] ?? '');
    if (label) parts.push(/^https?:\/\//i.test(href) ? { text: label, href } : { text: label });
    at = match.index + match[0].length;
  }
  addText(source.slice(at));
  return parts;
}

/** The explanation without its "Explanation:" label and the tease of tomorrow's picture. */
export function explanationText(html: string): string {
  const value = plain(unwrapCdata(html))
    .replace(/^Explanation:\s*/i, '')
    .replace(/\s*Tomorrow's picture:.*$/i, '');
  return value.length > 1000 ? `${value.slice(0, 1000).replace(/\s+\S*$/, '')}…` : value;
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/** `2026-12-04` as APOD's `261204`. */
export const apodDay = (date: string): string => date.slice(2).replaceAll('-', '');

/** One `<item>` of the feed: its first `<tag>`, which an item's HTML body never precedes. */
const field = (item: string, tag: string): string | null => {
  const match = new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`).exec(item);
  return match ? unwrapCdata(match[1] ?? '') : null;
};

export function parseApodFeed(xml: string): readonly SpacePicture[] {
  const pictures: SpacePicture[] = [];
  for (const [, item = ''] of xml.matchAll(/<item>([\s\S]*?)<\/item>/g)) {
    // The date is only in the discussion link (`?date=261204`) and the page's address.
    const day = /date=(\d{2})(\d{2})(\d{2})/.exec(field(item, 'apod:discussion') ?? '');
    const title = field(item, 'title');
    const link = field(item, 'link');
    if (!day || !title || !link) continue;
    const year = Number(day[1]) >= 95 ? `19${day[1]}` : `20${day[1]}`;
    pictures.push({
      date: `${year}-${day[2]}-${day[3]}`,
      title: plain(title),
      mediaType: null,
      explanation: explanationText(field(item, 'apod:explanation') ?? ''),
      credit: creditParts(field(item, 'apod:credit') ?? ''),
      permalink: decodeEntities(link.trim()),
    });
  }
  if (pictures.length === 0) throw new ApiError('Empty feed');
  return pictures.toSorted((a, b) => b.date.localeCompare(a.date));
}

/** The last 30 days in one fast request. */
export async function loadApodFeed(): Promise<readonly SpacePicture[]> {
  return parseApodFeed(
    await fetchText(`${apiBases().apod}/feed/apod-basic/`, { timeoutMs: 8_000 }),
  );
}

export function parseApodDay(value: unknown): SpacePicture {
  const body = record(value);
  const date = text(body['date'], 'date');
  if (!ISO_DATE.test(date)) throw new ApiError('Bad date');
  return {
    date,
    title: plain(text(body['title'], 'title')),
    mediaType: optionalText(body['media_type']),
    explanation: explanationText(optionalText(body['explanation']) ?? ''),
    credit: creditParts(optionalText(body['credit']) ?? ''),
    permalink: text(body['permalink'], 'permalink'),
  };
}

/** An older day, from the JSON route: slow for a day NASA hasn't cached. */
export async function loadApodDay(date: string): Promise<SpacePicture> {
  return parseApodDay(
    await fetchJson(`${apiBases().apod}/wp-json/wp/v2/apod-basic/${apodDay(date)}`, {
      timeoutMs: 10_000,
    }),
  );
}
