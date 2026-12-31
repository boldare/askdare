import { calendarDay, dayBefore } from './calendar-day';
import type { ResolvedTimes } from './options';

type Clock = ResolvedTimes['clock'];

const HOUR_CYCLES = { auto: undefined, '12h': 'h12', '24h': 'h23' } as const;
const formats = new Map<string, Intl.DateTimeFormat>();

function dateFormat(
  locale: string,
  options: Intl.DateTimeFormatOptions,
  clock: Clock,
  timeZone: string | undefined,
): Intl.DateTimeFormat {
  const key = [locale, options.dateStyle, options.timeStyle, clock, timeZone].join('|');
  let format = formats.get(key);
  if (!format) {
    format = new Intl.DateTimeFormat(locale, {
      ...options,
      timeZone,
      hourCycle: HOUR_CYCLES[clock],
    });
    formats.set(key, format);
  }
  return format;
}

/**
 * A day separator's label: "Today" or "Yesterday" in the reader's language, else the date. Days
 * are calendar days in `timeZone`, the reader's by default.
 */
export function dayLabel(at: number, now: number, locale: string, timeZone?: string): string {
  const day = calendarDay(at, timeZone);
  const today = calendarDay(now, timeZone);
  const offset = day === today ? 0 : day === dayBefore(today) ? -1 : undefined;
  if (offset === undefined) {
    return dateFormat(locale, { dateStyle: 'long' }, 'auto', timeZone).format(at);
  }
  const label = new Intl.RelativeTimeFormat(locale, { numeric: 'auto' }).format(offset, 'day');
  return label.charAt(0).toLocaleUpperCase(locale) + label.slice(1);
}

/** The time under a message, such as "2:05 PM" or "14:05". */
export function shortTime(at: number, locale: string, clock: Clock, timeZone?: string): string {
  return dateFormat(locale, { timeStyle: 'short' }, clock, timeZone).format(at);
}

/** The full date and time, for a time's tooltip and screen readers. */
export function fullTime(at: number, locale: string, clock: Clock, timeZone?: string): string {
  return dateFormat(locale, { dateStyle: 'full', timeStyle: 'short' }, clock, timeZone).format(at);
}
