import { AskdareError } from '../errors';
import type { AdminLiveChat, AdminRange, AdminSource } from './port';

/** The longest range a query may cover, in days (ADR-0032). */
export const MAX_RANGE_DAYS = 400;
/** The most items a page may hold. */
export const MAX_PAGE = 100;

const DAY_MS = 86_400_000;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

const invalid = (message: string): AskdareError => new AskdareError('invalid_input', { message });

/** The UTC day of an epoch-milliseconds time, as `YYYY-MM-DD`. */
export const dayOf = (at: number): string => new Date(at).toISOString().slice(0, 10);

/** Epoch milliseconds of a `YYYY-MM-DD` day's start, or throws for a malformed or unreal day. */
export function parseDay(day: string): number {
  const at = DAY.test(day) ? Date.parse(`${day}T00:00:00Z`) : Number.NaN;
  if (Number.isNaN(at) || dayOf(at) !== day) throw invalid('A day must be YYYY-MM-DD.');
  return at;
}

/** A record's or row's prompt version: one written before 0.8 has none and reads as `default`. */
export const versionOf = (value: { readonly version?: string | undefined }): string =>
  value.version ?? 'default';

/**
 * Checks a range and returns its bounds, plus tests for the source and the prompt version it asks
 * for. A version filter needs a bot, since names are per bot (ADR-0039).
 */
export function checkRange(range: AdminRange): {
  readonly from: string;
  readonly to: string;
  readonly source: (source: AdminSource) => boolean;
  readonly version: (value: { readonly version?: string | undefined }) => boolean;
} {
  const days = (parseDay(range.to) - parseDay(range.from)) / DAY_MS + 1;
  if (days < 1) throw invalid('A range must end on or after its start.');
  if (days > MAX_RANGE_DAYS) throw invalid(`A range covers at most ${MAX_RANGE_DAYS} days.`);
  if (range.version !== undefined && range.bot === undefined) {
    throw invalid('A version filter needs a bot.');
  }
  const wanted = range.source ?? 'chat';
  return {
    from: range.from,
    to: range.to,
    source: (source) => wanted === 'all' || source === wanted,
    version: (value) => range.version === undefined || versionOf(value) === range.version,
  };
}

/** Checks a page limit. */
export function checkLimit(limit: number): number {
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_PAGE) {
    throw invalid(`A limit must be 1 to ${MAX_PAGE}.`);
  }
  return limit;
}

const LIVE_STATES: ReadonlySet<string> = new Set(['waiting', 'live', 'missed']);
const isTime = (value: number): boolean => Number.isSafeInteger(value) && value >= 0;
const isFilled = (value: string): boolean => typeof value === 'string' && value !== '';

/** Checks a live chat before it is written (ADR-0055). */
export function checkLiveChat(chat: AdminLiveChat): void {
  if (!LIVE_STATES.has(chat.state)) {
    throw invalid('A live chat state must be waiting, live or missed.');
  }
  if (!isTime(chat.openedAt) || !isTime(chat.activityAt)) {
    throw invalid('A live chat time must be whole epoch milliseconds.');
  }
  if (!isFilled(chat.bot) || !isFilled(chat.conversationId) || !isFilled(chat.target)) {
    throw invalid('A live chat needs a bot, a conversation ID and a target.');
  }
}

const isPlain = (value: unknown): value is Readonly<Record<string, unknown>> => {
  if (typeof value !== 'object' || value === null) return false;
  const proto: unknown = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
};

/** The most bots one read of live chat settings may ask for. */
export const MAX_SETTINGS_BOTS = 100;

/** Checks a read of live chat settings (ADR-0057). */
export function checkLiveSettingsBots(bots: readonly string[]): void {
  if (!Array.isArray(bots) || bots.length > MAX_SETTINGS_BOTS) {
    throw invalid(`A read of live chat settings asks for at most ${MAX_SETTINGS_BOTS} bots.`);
  }
}

/** Checks a write of live chat settings before anything is written (ADR-0057). */
export function checkLiveSettingsPut(bot: string, value: unknown, expectedVersion: number): void {
  if (!isFilled(bot)) throw invalid('Live chat settings need a bot.');
  if (!Number.isSafeInteger(expectedVersion) || expectedVersion < 0) {
    throw invalid('An expected version must be a whole number from 0.');
  }
  if (!isPlain(value)) throw invalid('Live chat settings must be an object of fields.');
  for (const entry of Object.values(value)) {
    const at = isPlain(entry) ? entry['at'] : undefined;
    if (typeof at !== 'number' || !isTime(at)) {
      throw invalid('Each live chat setting needs a time in whole epoch milliseconds.');
    }
  }
}

/** Checks the end of an attend. */
export function checkUntil(until: number): number {
  if (!Number.isFinite(until)) throw invalid('An attend must end at a finite time.');
  return until;
}
