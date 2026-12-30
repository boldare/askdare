/**
 * The server's times on the page's clock, which may differ from the server's. At sign-in the
 * server's time was `expiresAt` less 15 minutes, since a new token lasts that long (ADR-0032,
 * decision 8).
 */
const TOKEN_SECONDS = 900;
const MINUTE = 60_000;

/** How far the page's clock is ahead of the server's, in milliseconds. */
export const clockOffset = (expiresAt: number, startedAt: number): number =>
  startedAt - (expiresAt - TOKEN_SECONDS) * 1000;

/** How long ago a server time in epoch milliseconds was, on the page's clock. Never below 0. */
export const since = (at: number, offset: number, now: number = Date.now()): number =>
  Math.max(0, now - (at + offset));

/** Whole minutes as words: "4 min", "2 h 5 min". */
export function formatMinutes(ms: number): string {
  const minutes = Math.floor(ms / MINUTE);
  const hours = Math.floor(minutes / 60);
  return hours > 0 ? `${hours} h ${minutes % 60} min` : `${minutes} min`;
}

// In English, as the rest of the console, in the browser's time zone.
const TIME = new Intl.DateTimeFormat('en', { timeStyle: 'short' });

export const formatTime = (at: number): string => TIME.format(at);
