import { describe, expect, it } from 'vitest';
import { nextDate, restaurant } from './restaurant';

// Friday 11 December 2026, 18:00 in Kraków (UTC+1).
const FRIDAY_SIX_PM = new Date('2026-12-11T17:00:00Z');

describe('nextDate', () => {
  it('counts today while the seating is still ahead at the hotel', () => {
    expect(nextDate('friday', '19:30', FRIDAY_SIX_PM)).toBe('2026-12-11');
    expect(nextDate('friday', '18:00', FRIDAY_SIX_PM)).toBe('2026-12-18');
    expect(nextDate('saturday', '18:00', FRIDAY_SIX_PM)).toBe('2026-12-12');
    expect(nextDate('thursday', '21:00', FRIDAY_SIX_PM)).toBe('2026-12-17');
  });

  it("uses the hotel's date, not UTC's", () => {
    // 23:30 UTC on Friday is already Saturday in Kraków.
    expect(nextDate('saturday', '18:00', new Date('2026-12-11T23:30:00Z'))).toBe('2026-12-12');
  });
});

describe('restaurant', () => {
  it('offers the seatings still ahead today', async () => {
    expect(await restaurant.freeSeatings('friday', FRIDAY_SIX_PM)).toEqual({
      date: '2026-12-11',
      day: 'Friday 11 Dec',
      seatings: [
        { seating: '19:30', label: 'Friday 11 Dec, 19:30' },
        { seating: '21:00', label: 'Friday 11 Dec, 21:00' },
      ],
    });
  });

  it('books the date it offered, and stops offering a full seating', async () => {
    const guest = { name: 'Ana', email: 'ana@example.com', guests: 2 };
    for (let table = 0; table < 4; table++) {
      expect(await restaurant.book('saturday', '21:00', guest, FRIDAY_SIX_PM)).toEqual({
        date: '2026-12-12',
        label: 'Saturday 12 Dec, 21:00',
      });
    }
    expect(await restaurant.book('saturday', '21:00', guest, FRIDAY_SIX_PM)).toBeUndefined();
    const { seatings } = await restaurant.freeSeatings('saturday', FRIDAY_SIX_PM);
    expect(seatings.map((free) => free.seating)).toEqual(['18:00', '19:30']);
  });
});
