// In English, as the rest of the dashboard and the console, whatever the browser's language: a
// Polish browser would otherwise show decimal commas next to English labels. Times stay in the
// reader's own time zone.
const LOCALE = 'en';
const integer = new Intl.NumberFormat(LOCALE, { maximumFractionDigits: 0 });
const money = new Intl.NumberFormat(LOCALE, { minimumFractionDigits: 2, maximumFractionDigits: 4 });
const percent = new Intl.NumberFormat(LOCALE, { style: 'percent', maximumFractionDigits: 0 });
const share = new Intl.NumberFormat(LOCALE, { style: 'percent', maximumFractionDigits: 1 });
const decimal = new Intl.NumberFormat(LOCALE, { maximumFractionDigits: 1 });
const time = new Intl.DateTimeFormat(LOCALE, { dateStyle: 'medium', timeStyle: 'short' });

export const formatInteger = (value: number): string => integer.format(value);
/** A cost in the app's own currency, which the dashboard doesn't know: a number, no symbol. */
export const formatCost = (value: number | null, atLeast = false): string =>
  value === null ? 'no price' : `${atLeast ? 'at least ' : ''}${money.format(value)}`;
export const formatRate = (value: number | null): string =>
  value === null ? '–' : percent.format(value);
/** A rate of the Versions table, to a tenth of a point: differences there are often small. */
export const formatShare = (value: number | null): string =>
  value === null ? '–' : share.format(value);
export const formatDecimal = (value: number | null): string =>
  value === null ? '–' : decimal.format(value);
export const formatTime = (at: number): string => time.format(at);

const DAY_MS = 86_400_000;
export const dayOf = (at: number): string => new Date(at).toISOString().slice(0, 10);

/** The last `count` UTC days up to today, both ends included. */
export function lastDays(count: number, now = Date.now()): { from: string; to: string } {
  return { from: dayOf(now - (count - 1) * DAY_MS), to: dayOf(now) };
}

/** Every day from `from` to `to`. */
export function daysBetween(from: string, to: string): string[] {
  const days: string[] = [];
  const end = Date.parse(`${to}T00:00:00Z`);
  for (let at = Date.parse(`${from}T00:00:00Z`); at <= end; at += DAY_MS) days.push(dayOf(at));
  return days;
}
