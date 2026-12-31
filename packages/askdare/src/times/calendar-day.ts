const formats = new Map<string, Intl.DateTimeFormat>();

/**
 * The calendar day of an instant in a time zone (the reader's by default), as `yyyymmdd`, so days
 * compare as numbers.
 */
export function calendarDay(at: number, timeZone?: string): number {
  const key = timeZone ?? '';
  let format = formats.get(key);
  if (!format) {
    format = new Intl.DateTimeFormat('en-US', {
      timeZone,
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
    });
    formats.set(key, format);
  }
  let day = 0;
  for (const part of format.formatToParts(at)) {
    if (part.type === 'year') day += Number(part.value) * 10_000;
    else if (part.type === 'month') day += Number(part.value) * 100;
    else if (part.type === 'day') day += Number(part.value);
  }
  return day;
}

/**
 * The calendar day before one, from its year, month and day. Never an instant less 24 hours,
 * which is the wrong day around a clock change.
 */
export function dayBefore(day: number): number {
  const date = new Date(
    Date.UTC(Math.floor(day / 10_000), (Math.floor(day / 100) % 100) - 1, (day % 100) - 1),
  );
  return date.getUTCFullYear() * 10_000 + (date.getUTCMonth() + 1) * 100 + date.getUTCDate();
}
