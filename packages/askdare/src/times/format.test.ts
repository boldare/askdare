import { describe, expect, it } from 'vitest';
import { calendarDay } from './calendar-day';
import { dayLabel, fullTime, shortTime } from './format';

const WARSAW = 'Europe/Warsaw';
const NEW_YORK = 'America/New_York';
const DAY = 86_400_000;

describe('dayLabel', () => {
  it('says today, yesterday or the date by the calendar day of the zone', () => {
    // 03:30 on the 31st in Warsaw, 21:30 on the 30th in New York.
    const late = Date.UTC(2026, 11, 31, 2, 30);
    // 13:00 in Warsaw, 08:00 in New York, both on the 31st.
    const now = Date.UTC(2026, 11, 31, 12);
    expect(dayLabel(late, now, 'en', WARSAW)).toBe('Today');
    expect(dayLabel(late, now, 'en', NEW_YORK)).toBe('Yesterday');
    // 00:30 on the 30th in Warsaw, 18:30 on the 29th in New York.
    const earlier = Date.UTC(2026, 11, 29, 23, 30);
    expect(dayLabel(earlier, now, 'en', WARSAW)).toBe('Yesterday');
    expect(dayLabel(earlier, now, 'en', NEW_YORK)).toBe('December 29, 2026');
  });

  it('finds yesterday across both clock changes', () => {
    // Wall-clock times in Warsaw: summer time starts on 2026-03-29 and ends on 2026-10-25.
    const spring = { at: Date.UTC(2026, 2, 29, 10), now: Date.UTC(2026, 2, 29, 22, 30) };
    const autumn = { at: Date.UTC(2026, 9, 24, 10), now: Date.UTC(2026, 9, 25, 22, 30) };
    for (const { at, now } of [spring, autumn]) {
      expect(dayLabel(at, now, 'en', WARSAW)).toBe('Yesterday');
      // An instant 24 hours back lands on another day.
      expect(calendarDay(now - DAY, WARSAW)).not.toBe(calendarDay(at, WARSAW));
    }
  });

  it('upper-cases the first letter in the reader’s language', () => {
    const now = Date.UTC(2026, 11, 31, 12);
    expect(dayLabel(now, now, 'de', 'UTC')).toBe('Heute');
    expect(dayLabel(now - DAY, now, 'pl', 'UTC')).toBe('Wczoraj');
    expect(dayLabel(now - 3 * DAY, now, 'en', 'UTC')).toBe('December 28, 2026');
  });
});

describe('shortTime', () => {
  const at = Date.UTC(2026, 11, 31, 14, 5);

  it('follows the clock it is given', () => {
    expect(shortTime(at, 'en', '24h', 'UTC')).toBe('14:05');
    expect(shortTime(at, 'en', '12h', 'UTC')).toMatch(/^2:05\sPM$/);
    expect(shortTime(at, 'en-GB', '12h', 'UTC')).toMatch(/^0?2:05\spm$/i);
  });

  it('keeps the language’s own clock with auto', () => {
    expect(shortTime(at, 'en', 'auto', 'UTC')).toMatch(/^2:05\sPM$/);
    expect(shortTime(at, 'en-GB', 'auto', 'UTC')).toBe('14:05');
    expect(shortTime(at, 'en', 'auto', WARSAW)).toMatch(/^3:05\sPM$/);
  });
});

describe('fullTime', () => {
  it('gives the full date with the short time', () => {
    const at = Date.UTC(2026, 11, 31, 14, 5);
    expect(fullTime(at, 'en', 'auto', 'UTC')).toMatch(/^Thursday, December 31, 2026\D+2:05\sPM$/);
    expect(fullTime(at, 'en', '24h', 'UTC')).toMatch(/^Thursday, December 31, 2026\D+14:05$/);
  });
});
