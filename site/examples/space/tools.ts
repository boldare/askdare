import { defineTool } from '@boldare/askdare';
import { z } from 'zod';
import {
  type IssPosition,
  type Launch,
  loadApodDay,
  loadApodFeed,
  loadIssPosition,
  loadUpcomingLaunches,
  pickLaunches,
  type SpacePicture,
} from './apis';
import { type Cached, spaceCache } from './cache';
import { spaceWatchlist, WATCHLIST_SIZE, type WatchedLaunch } from './watchlist';

/*
 * Mission Control's tools (0.9-d2): live data from wheretheiss.at, The Space Devs' Launch Library 2
 * and NASA's Astronomy Picture of the Day, each through the shared cache with the times of
 * site/README.md. Each tool's `ui` picks what its card shows (components/space-cards.tsx) and its
 * `replies` the options under the answer, in the visitor's language: `lang` in the result.
 */

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** English unless the chat speaks Polish: the cards and options have both. */
type Lang = 'en' | 'pl';
const langOf = (locale: string): Lang => (locale.toLowerCase().startsWith('pl') ? 'pl' : 'en');

/** What the model reads when an API failed and nothing usable was cached. */
const unavailable = (what: string) => ({
  error: `${what} is unavailable right now. Tell the visitor and don't guess it.`,
});

/** When the answer came from the cache because the API failed: the copy's time, else null. */
const cachedAt = (answer: Exclude<Cached<unknown>, { error: string }>): string | null =>
  answer.stale ? new Date(answer.fetchedAt).toISOString() : null;

const regionNames = new Intl.DisplayNames(['en'], { type: 'region' });
const countryName = (code: string | null): string | null => {
  if (code === null) return null;
  try {
    return regionNames.of(code) ?? null;
  } catch {
    return null;
  }
};

/*
 * Not an `httpTool`: that sends its one request on every call, while this answers from the shared
 * cache, falls back to an older copy and asks a second endpoint for the country (docs/tools.md,
 * "Before and after").
 */
export const issPosition = defineTool({
  name: 'get_iss_position',
  description:
    'Where the International Space Station is right now: latitude, longitude, altitude, speed and the country below it, from wheretheiss.at.',
  input: z.object({}),
  kind: 'http',
  timeoutMs: 8_000,
  execute: async (_input, { locale }) => {
    // 10 seconds is about 80 km of orbit, under a pixel of the card's map.
    const answer = await spaceCache().get<IssPosition>('iss', {
      freshMs: 10_000,
      staleMs: 10 * MINUTE,
      load: loadIssPosition,
    });
    if ('error' in answer) return unavailable('The ISS position');
    const { value } = answer;
    return {
      source: 'wheretheiss.at',
      latitude: Math.round(value.latitude * 100) / 100,
      longitude: Math.round(value.longitude * 100) / 100,
      altitudeKm: Math.round(value.altitudeKm),
      speedKmh: Math.round(value.speedKmh),
      visibility: value.visibility,
      countryCode: value.countryCode,
      country: countryName(value.countryCode),
      overSea: value.overSea,
      observedAt: value.observedAt,
      cachedAt: cachedAt(answer),
      lang: langOf(locale),
    };
  },
  ui: (result) =>
    'latitude' in result
      ? {
          latitude: result.latitude,
          longitude: result.longitude,
          altitudeKm: result.altitudeKm,
          speedKmh: result.speedKmh,
          countryCode: result.countryCode,
          overSea: result.overSea,
          observedAt: result.observedAt,
          cachedAt: result.cachedAt,
          lang: result.lang,
        }
      : undefined,
  replies: (result) =>
    'latitude' in result
      ? result.lang === 'pl'
        ? ['Gdzie jest teraz?', 'Kiedy najbliższy start?']
        : ['Where is it now?', 'When is the next launch?']
      : undefined,
});

/** The launch list, shared by the launch tools: one request every 10 minutes at most. */
const upcomingLaunches = () =>
  spaceCache().get<readonly Launch[]>('launches', {
    freshMs: 10 * MINUTE,
    staleMs: 7 * DAY,
    load: loadUpcomingLaunches,
  });

/** What the model and the card get of a launch. */
const launchFields = (launch: Launch) => ({
  name: launch.name,
  provider: launch.provider,
  pad: launch.pad,
  location: launch.location,
  countryCode: launch.countryCode,
  net: launch.net,
  netPrecision: launch.netPrecision,
  status: launch.status,
  statusAbbrev: launch.statusAbbrev,
});

export const nextLaunches = defineTool({
  name: 'get_next_launches',
  description:
    'The next orbital rocket launches worldwide, soonest first, from Launch Library 2 by The Space Devs: name, provider, pad, the planned time (NET, "no earlier than", in UTC, as precise as netPrecision says) and status. Optionally only one provider or one pad or launch site.',
  input: z.object({
    provider: z
      .string()
      .max(80)
      .nullable()
      .describe('Launch provider, for example SpaceX, Rocket Lab or Arianespace; null for any'),
    pad: z
      .string()
      .max(80)
      .nullable()
      .describe(
        'Pad or launch site, for example Kennedy, Vandenberg, Starbase or Kourou; null for any',
      ),
    count: z.number().int().min(1).max(5).nullable().describe('How many launches; null for 3'),
  }),
  kind: 'http',
  timeoutMs: 12_000,
  execute: async ({ provider, pad, count }, { locale }) => {
    // One request every 10 minutes at most (15 calls an hour per IP without a key); filters run
    // on the cached list. A stale list answers however old, with its time.
    const answer = await upcomingLaunches();
    if ('error' in answer) return unavailable('The launch schedule');
    const matching = pickLaunches(answer.value, { provider, pad });
    return {
      source: 'Launch Library 2 by The Space Devs',
      launches: matching.slice(0, count ?? 3).map(launchFields),
      matching: matching.length,
      // Only the next 20 launches are known: a filter may miss later ones.
      searched: answer.value.length,
      cachedAt: cachedAt(answer),
      lang: langOf(locale),
    };
  },
  ui: (result) =>
    'launches' in result && result.launches.length > 0
      ? { launches: result.launches.slice(0, 3), cachedAt: result.cachedAt, lang: result.lang }
      : undefined,
  replies: (result) => {
    if (!('launches' in result) || result.launches.length === 0) return undefined;
    const more = result.matching > result.launches.length;
    return result.lang === 'pl'
      ? [
          ...(more ? ['Pokaż kolejny'] : []),
          'Gdzie jest ta wyrzutnia?',
          'Powiadamiaj mnie o startach',
        ]
      : [...(more ? ['Show the next one'] : []), 'Where is that pad?', 'Alert me about launches'];
  },
});

/** What the visitor's watchlist card shows. */
const watchlistUi = (launches: readonly WatchedLaunch[], lang: Lang) => ({ launches, lang });

/** Said with every watchlist result, so the model never promises a reminder. */
const WATCHLIST_NOTE =
  'This is a demo: the watchlist lasts a day from its first launch and no reminder is ever sent.';

/** One launch of the cached list by its name: exact first, else the only one containing it. */
function findLaunch(launches: readonly Launch[], name: string): Launch | undefined {
  const fold = (value: string) => value.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();
  const wanted = fold(name);
  const exact = launches.find((launch) => fold(launch.name) === wanted);
  if (exact) return exact;
  const partial = launches.filter((launch) => fold(launch.name).includes(wanted));
  return partial.length === 1 ? partial[0] : undefined;
}

/*
 * A tool that writes (0.9-d7): the visitor approves each call in the chat before it runs
 * (ADR-0038). The list is the visitor's by the context's pseudonymous `visitorId`, never by
 * anything in the arguments, and it is fictional: no reminder, email or notification.
 */
export const addToWatchlist = defineTool({
  name: 'add_to_watchlist',
  description: `Adds an upcoming launch to the visitor's watchlist when they ask to be reminded of it or to keep track of it. Pass the launch's name as get_next_launches gave it. The list holds ${WATCHLIST_SIZE} launches for a day; it is a demo, so nothing is ever sent to the visitor.`,
  input: z.object({
    launch: z
      .string()
      .min(3)
      .max(120)
      .describe('The launch\'s name, for example "Falcon 9 Block 5 | Starlink Group 12-4"'),
  }),
  // Finding the launch may refresh the cached list from Launch Library 2.
  kind: 'http',
  timeoutMs: 12_000,
  // What the visitor approves: the launch the model picked, in a sentence of the site's own.
  approval: { summary: ({ launch }) => `Add ${launch} to your watchlist?` },
  execute: async ({ launch }, { visitorId, locale }) => {
    const answer = await upcomingLaunches();
    if ('error' in answer) return unavailable('The launch schedule');
    const found = findLaunch(answer.value, launch);
    if (!found) {
      return {
        error: `No single upcoming launch is called "${launch}". Call get_next_launches and pass one launch's name.`,
      };
    }
    const result = await spaceWatchlist().add(visitorId, {
      name: found.name,
      provider: found.provider,
      net: found.net,
      netPrecision: found.netPrecision,
    });
    return {
      status: result.status,
      launch: launchFields(found),
      watchlist: result.launches,
      ...(result.status === 'full'
        ? { full: `The watchlist holds ${WATCHLIST_SIZE} launches; nothing was added.` }
        : {}),
      note: WATCHLIST_NOTE,
      lang: langOf(locale),
    };
  },
  ui: (result) => ('watchlist' in result ? watchlistUi(result.watchlist, result.lang) : undefined),
});

export const watchlist = defineTool({
  name: 'get_watchlist',
  description:
    "The launches on the visitor's watchlist, with the times Launch Library 2 gave when each was added. Call get_next_launches for the current times.",
  input: z.object({}),
  execute: async (_input, { visitorId, locale }) => ({
    watchlist: await spaceWatchlist().list(visitorId),
    note: WATCHLIST_NOTE,
    lang: langOf(locale),
  }),
  ui: (result) => watchlistUi(result.watchlist, result.lang),
});

/** The first picture, 16 June 1995. */
const FIRST_DAY = '1995-06-16';

const today = (): string => new Date().toISOString().slice(0, 10);
const dayBefore = (date: string): string =>
  new Date(Date.parse(`${date}T12:00:00Z`) - DAY).toISOString().slice(0, 10);

/** Today's picture may still be replaced; an older one never changes. */
const pictureFreshMs = (date: string): number => (date >= dayBefore(today()) ? HOUR : DAY);

async function findPicture(
  date: string | null,
): Promise<Exclude<Cached<SpacePicture>, { error: string }> | undefined> {
  // The feed (30 days, fast) answers today's and recent pictures; older days come one by one.
  const feed = await spaceCache().get<readonly SpacePicture[]>('apod:feed', {
    freshMs: HOUR,
    staleMs: 30 * DAY,
    load: loadApodFeed,
  });
  if (!('error' in feed)) {
    const picture = date === null ? feed.value[0] : feed.value.find((item) => item.date === date);
    if (picture) return { ...feed, value: picture };
  }
  if (date === null) return undefined;
  const day = await spaceCache().get<SpacePicture>(`apod:${date}`, {
    freshMs: pictureFreshMs(date),
    staleMs: 30 * DAY,
    load: () => loadApodDay(date),
  });
  return 'error' in day ? undefined : day;
}

export const spacePicture = defineTool({
  name: 'get_space_picture',
  description:
    "NASA's Astronomy Picture of the Day (APOD) for a date: title, credit, a short explanation and its page on NASA's site. The visitor sees a card with the title, credit and a link; describe the picture from the explanation.",
  input: z.object({
    date: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/)
      .nullable()
      .describe(`The day as YYYY-MM-DD, from ${FIRST_DAY} to today; null for the latest picture`),
  }),
  kind: 'http',
  // The feed, then for an older day NASA's JSON route, which is slow when NASA hasn't cached it.
  timeoutMs: 20_000,
  execute: async ({ date }, { locale }) => {
    if (date !== null && (date < FIRST_DAY || date > today() || Number.isNaN(Date.parse(date)))) {
      return { error: `There is a picture for every day from ${FIRST_DAY} to today only.` };
    }
    const answer = await findPicture(date);
    if (!answer) return unavailable("NASA's Astronomy Picture of the Day");
    const { value } = answer;
    return {
      source: "NASA's Astronomy Picture of the Day",
      date: value.date,
      title: value.title,
      mediaType: value.mediaType,
      explanation: value.explanation,
      credit: value.credit,
      permalink: value.permalink,
      cachedAt: cachedAt(answer),
      lang: langOf(locale),
    };
  },
  // No image: APOD can't tell which pictures are free to show, so the card links to NASA's page.
  ui: (result) =>
    'permalink' in result
      ? {
          date: result.date,
          title: result.title,
          mediaType: result.mediaType,
          credit: result.credit,
          permalink: result.permalink,
          cachedAt: result.cachedAt,
          lang: result.lang,
        }
      : undefined,
  replies: (result) => {
    if (!('permalink' in result)) return undefined;
    const pl = result.lang === 'pl';
    // The day before this picture's, named: "yesterday" would be wrong for an older one.
    const day = new Intl.DateTimeFormat(pl ? 'pl' : 'en-GB', {
      dateStyle: 'long',
      timeZone: 'UTC',
    }).format(new Date(`${dayBefore(result.date)}T12:00:00Z`));
    const earlier =
      result.date <= FIRST_DAY ? [] : [pl ? `Zdjęcie z ${day}` : `The picture of ${day}`];
    return [...earlier, pl ? 'Co widać na tym zdjęciu?' : 'What am I looking at?'];
  },
});

export const spaceTools = [issPosition, nextLaunches, spacePicture, addToWatchlist, watchlist];
