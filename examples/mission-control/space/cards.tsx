'use client';

import * as Chat from '@boldare/askdare/react';
import { type ReactElement, type ReactNode, useEffect, useState } from 'react';
// Types only: the tools run on the server and never reach this bundle.
import type { issPosition, nextLaunches, spacePicture } from './tools';
import { LAND_PATH, MAP_VIEW_BOX, mapPoint } from './world-map';

/*
 * Mission Control's cards, drawn from what each tool's `ui` picked. No third-party image
 * or script: the map is inline SVG, launch images aren't shown (their licences vary), and APOD's
 * picture is a link to NASA's page, since the feed can't say which pictures are free to show.
 */

/** The cards' texts, in one place: translate them here. */
const TEXTS = {
  iss: 'International Space Station',
  over: (place: string) => `over ${place}`,
  overSea: 'over the sea',
  latitude: 'Latitude',
  longitude: 'Longitude',
  altitude: 'Altitude',
  speed: 'Speed',
  position: 'Position',
  mapLabel: (where: string) => `World map with the ISS ${where}`,
  nextLaunch: 'Next launch',
  nextLaunches: 'Next launches',
  launchData: 'Launch data',
  passed: 'Lift-off time passed',
  notBefore: (when: string) => `Not before ${when}`,
  picture: 'Astronomy Picture of the Day',
  video: 'Video',
  credit: 'Credit',
  apod: 'Astronomy Picture of the Day, NASA',
  stale: (time: string) => `Data from ${time}: the source isn’t answering.`,
} as const;

/** Launch statuses by Launch Library 2's abbreviation; others show the API's own name. */
const STATUS: Readonly<Record<string, string>> = {
  Go: 'Go',
  TBC: 'To be confirmed',
  TBD: 'To be determined',
  Hold: 'On hold',
  'In Flight': 'In flight',
  Success: 'Success',
  Failure: 'Failure',
};

/** How dates and numbers are written; times are in the visitor's own time zone. */
const LOCALE = 'en-GB';

const timeOf = (iso: string): string =>
  new Intl.DateTimeFormat(LOCALE, { timeStyle: 'short' }).format(new Date(iso));

const dateTimeOf = (iso: string): string =>
  new Intl.DateTimeFormat(LOCALE, {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    timeZoneName: 'short',
  }).format(new Date(iso));

/** The time now, once a second while `active`. */
function useNow(active: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [active]);
  return now;
}

/** When a card's data came from the cache because its API didn't answer. */
function StaleNote({ cachedAt }: { readonly cachedAt: string | null }) {
  if (cachedAt === null) return null;
  return (
    <p className="space-stale" data-space-stale="">
      {TEXTS.stale(timeOf(cachedAt))}
    </p>
  );
}

function Source({ label, children }: { readonly label: string; readonly children: ReactNode }) {
  return (
    <p className="space-source">
      {label}: {children}
    </p>
  );
}

/** The ISS as a dot on a world map, with its numbers. */
function IssCard({ data }: Chat.ToolRendererProps<typeof issPosition>): ReactElement {
  const country = data.countryCode
    ? new Intl.DisplayNames([LOCALE], { type: 'region' }).of(data.countryCode)
    : undefined;
  const where = country ? TEXTS.over(country) : data.overSea ? TEXTS.overSea : '';
  const [x, y] = mapPoint(data.longitude, data.latitude);
  const degrees = (value: number, positive: string, negative: string) =>
    `${Math.abs(value).toFixed(2)}° ${value >= 0 ? positive : negative}`;
  const number = new Intl.NumberFormat(LOCALE);
  return (
    <figure className="tool-card space-card" data-space-card="iss">
      <figcaption>
        {TEXTS.iss}
        {where && ` · ${where}`}
      </figcaption>
      <svg
        className="space-map"
        viewBox={MAP_VIEW_BOX}
        role="img"
        aria-label={TEXTS.mapLabel(where)}
      >
        <path className="space-map-land" d={LAND_PATH} />
        <line className="space-map-equator" x1="0" y1="90" x2="360" y2="90" />
        <circle className="space-map-halo" cx={x} cy={y} r="9" />
        <circle className="space-map-dot" cx={x} cy={y} r="3.5" />
      </svg>
      <dl className="space-facts">
        <div>
          <dt>{TEXTS.latitude}</dt>
          <dd>{degrees(data.latitude, 'N', 'S')}</dd>
        </div>
        <div>
          <dt>{TEXTS.longitude}</dt>
          <dd>{degrees(data.longitude, 'E', 'W')}</dd>
        </div>
        <div>
          <dt>{TEXTS.altitude}</dt>
          <dd>{number.format(data.altitudeKm)} km</dd>
        </div>
        <div>
          <dt>{TEXTS.speed}</dt>
          <dd>{number.format(data.speedKmh)} km/h</dd>
        </div>
      </dl>
      <Source label={TEXTS.position}>
        <Chat.Link href="https://wheretheiss.at/">wheretheiss.at</Chat.Link> ·{' '}
        <time dateTime={data.observedAt} data-space-time="">
          {timeOf(data.observedAt)}
        </time>
      </Source>
      <StaleNote cachedAt={data.cachedAt} />
    </figure>
  );
}

/** "T− 1 d 02:03:04" to `net`, ticking. */
function Countdown({ net }: { readonly net: string }): ReactElement {
  const now = useNow(true);
  const left = Math.floor((Date.parse(net) - now) / 1000);
  if (left <= 0) return <span className="space-countdown">{TEXTS.passed}</span>;
  const days = Math.floor(left / 86_400);
  const clock = [Math.floor(left / 3600) % 24, Math.floor(left / 60) % 60, left % 60]
    .map((part) => String(part).padStart(2, '0'))
    .join(':');
  return (
    <span className="space-countdown" data-space-countdown="" role="timer" aria-live="off">
      T− {days > 0 && `${days} d `}
      {clock}
    </span>
  );
}

/** When a launch is planned, as precisely as Launch Library 2 knows it. */
function LaunchTime({
  net,
  precision,
}: {
  readonly net: string;
  readonly precision: string | null;
}): ReactElement {
  if (precision === 'Second' || precision === 'Minute' || precision === 'Hour') {
    return (
      <>
        <Countdown net={net} />
        <time dateTime={net} data-space-time="">
          {dateTimeOf(net)}
        </time>
      </>
    );
  }
  const format: Intl.DateTimeFormatOptions =
    precision === 'Day'
      ? { dateStyle: 'medium', timeZone: 'UTC' }
      : { month: 'long', year: 'numeric', timeZone: 'UTC' };
  return (
    <time dateTime={net}>
      {TEXTS.notBefore(new Intl.DateTimeFormat(LOCALE, format).format(new Date(net)))}
    </time>
  );
}

/** The next launch with a live countdown, and the ones after it. No images: licences vary. */
function LaunchCard({ data }: Chat.ToolRendererProps<typeof nextLaunches>): ReactElement | null {
  const [first, ...rest] = data.launches;
  if (!first) return null;
  const status = STATUS[first.statusAbbrev] ?? first.status;
  return (
    <figure className="tool-card space-card" data-space-card="launches">
      <figcaption>{rest.length > 0 ? TEXTS.nextLaunches : TEXTS.nextLaunch}</figcaption>
      <p className="tool-card-value">{first.name}</p>
      <p className="space-launch-where">
        {first.provider} · {first.pad}, {first.location}
      </p>
      <p className="space-launch-when">
        <span className="space-status" data-status={first.statusAbbrev}>
          {status}
        </span>
        <LaunchTime net={first.net} precision={first.netPrecision} />
      </p>
      {rest.length > 0 && (
        <ol className="space-more">
          {rest.map((launch) => (
            <li key={`${launch.name}-${launch.net}`}>
              <span>{launch.name}</span>
              <time dateTime={launch.net}>
                {new Intl.DateTimeFormat(LOCALE, {
                  day: 'numeric',
                  month: 'short',
                  timeZone: 'UTC',
                }).format(new Date(launch.net))}
              </time>
            </li>
          ))}
        </ol>
      )}
      <Source label={TEXTS.launchData}>
        <Chat.Link href="https://thespacedevs.com/llapi">The Space Devs</Chat.Link>
      </Source>
      <StaleNote cachedAt={data.cachedAt} />
    </figure>
  );
}

/** NASA's picture of the day as its title, credit line and a link: never the image itself. */
function PictureCard({ data }: Chat.ToolRendererProps<typeof spacePicture>): ReactElement {
  const day = new Intl.DateTimeFormat(LOCALE, {
    dateStyle: 'long',
    timeZone: 'UTC',
  }).format(new Date(`${data.date}T12:00:00Z`));
  return (
    <figure className="tool-card space-card" data-space-card="picture">
      <figcaption>
        {data.mediaType === 'video' ? TEXTS.video : TEXTS.picture} · {day}
      </figcaption>
      <p className="tool-card-value">{data.title}</p>
      {data.credit.length > 0 && (
        <p className="space-credit">
          {TEXTS.credit}:{' '}
          {data.credit.map((part, index) => (
            // Parts are trimmed: a space goes before each one but punctuation.
            // biome-ignore lint/suspicious/noArrayIndexKey: the line never reorders
            <span key={index}>
              {index > 0 && !/^[;,.:)]/.test(part.text) && ' '}
              {part.href ? <Chat.Link href={part.href}>{part.text}</Chat.Link> : part.text}
            </span>
          ))}
        </p>
      )}
      <p className="tool-card-actions">
        <Chat.Link href={data.permalink}>{TEXTS.apod}</Chat.Link>
      </p>
      <StaleNote cachedAt={data.cachedAt} />
    </figure>
  );
}

/**
 * The card for each tool, by its name. `satisfies` checks each card's `data` against what that
 * tool's `ui` returns: change a tool's `ui` and TypeScript points at the card to change.
 */
export const spaceCards = {
  get_iss_position: IssCard,
  get_next_launches: LaunchCard,
  get_space_picture: PictureCard,
} satisfies Chat.ToolRenderers<[typeof issPosition, typeof nextLaunches, typeof spacePicture]>;
