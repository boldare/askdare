import { describe, expect, it } from 'vitest';
import { calendar } from './calendar';

// Monday 30 November 2026.
const MONDAY = new Date('2026-11-30T08:00:00Z');

describe('calendar', () => {
  it('offers the next free occurrence of each weekly time', async () => {
    expect(await calendar.freeSlots(MONDAY)).toEqual([
      { time: 'tue-10', date: '2026-12-01', label: 'Tuesday 10:00, 1 Dec' },
      { time: 'wed-14', date: '2026-12-02', label: 'Wednesday 14:00, 2 Dec' },
      { time: 'thu-10', date: '2026-12-03', label: 'Thursday 10:00, 3 Dec' },
    ]);
  });

  it('books the slot it offered, then offers the next week', async () => {
    const who = { name: 'Ana', email: 'ana@example.com' };
    expect((await calendar.book('tue-10', who, MONDAY))?.date).toBe('2026-12-01');
    const [tuesday] = await calendar.freeSlots(MONDAY);
    expect(tuesday?.date).toBe('2026-12-08');
  });
});
