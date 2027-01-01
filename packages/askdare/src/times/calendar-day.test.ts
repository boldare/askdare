import { describe, expect, it } from 'vitest';
import { calendarDay, dayBefore } from './calendar-day';

describe('calendarDay', () => {
  it('counts the day in the given time zone', () => {
    // 03:30 in Warsaw is still the evening before in New York.
    const at = Date.UTC(2026, 11, 31, 2, 30);
    expect(calendarDay(at, 'Europe/Warsaw')).toBe(20261231);
    expect(calendarDay(at, 'America/New_York')).toBe(20261230);
    expect(calendarDay(at, 'UTC')).toBe(20261231);
  });
});

describe('dayBefore', () => {
  it('goes back one calendar day across months, years and leap days', () => {
    expect(dayBefore(20261231)).toBe(20261230);
    expect(dayBefore(20260301)).toBe(20260228);
    expect(dayBefore(20240301)).toBe(20240229);
    expect(dayBefore(20270101)).toBe(20261231);
  });
});
