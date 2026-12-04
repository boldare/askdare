import { HOTEL } from './hotel';

/*
 * A made-up hotel restaurant's tables, in memory: the recipe "Travel desk"
 * (docs/recipe-travel-desk.md). Dinner has three seatings a day, bookable for the coming week. The
 * find_table tool and the booking form both name a weekday and a seating, and `nextDate` turns them
 * into the same date, so the day a guest saw in the chat is the day `onLead` books.
 * Replace `restaurant` with your table booking system's API.
 */

export const WEEKDAYS = [
  'monday',
  'tuesday',
  'wednesday',
  'thursday',
  'friday',
  'saturday',
  'sunday',
] as const;
export type Weekday = (typeof WEEKDAYS)[number];

export const SEATINGS = ['18:00', '19:30', '21:00'] as const;
export type Seating = (typeof SEATINGS)[number];

const TABLES_PER_SEATING = 4;
const DAY = 24 * 60 * 60 * 1000;

/** The date and time at the hotel now, as `YYYY-MM-DD` and `HH:MM`. */
const atHotel = (now: Date, timeZone: string): { date: string; time: string } => {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    })
      .formatToParts(now)
      .map((part) => [part.type, part.value]),
  );
  return {
    date: `${parts['year']}-${parts['month']}-${parts['day']}`,
    time: `${parts['hour']}:${parts['minute']}`,
  };
};

const midnight = (date: string): number => Date.parse(`${date}T00:00:00Z`);

/** "Friday 11 Dec". */
export const dayLabel = (date: string): string =>
  new Date(midnight(date)).toLocaleDateString('en-GB', {
    weekday: 'long',
    day: 'numeric',
    month: 'short',
    timeZone: 'UTC',
  });

/**
 * The date a weekday and a seating stand for: the next such weekday at the hotel, today included
 * while that seating is still ahead.
 */
export const nextDate = (
  day: Weekday,
  seating: Seating,
  now = new Date(),
  timeZone: string = HOTEL.timeZone,
): string => {
  const today = atHotel(now, timeZone);
  const todayIndex = (new Date(midnight(today.date)).getUTCDay() + 6) % 7;
  let offset = (WEEKDAYS.indexOf(day) - todayIndex + 7) % 7;
  if (offset === 0 && seating <= today.time) offset = 7;
  return new Date(midnight(today.date) + offset * DAY).toISOString().slice(0, 10);
};

/** Bookings, by `<date> <seating>`. */
const booked = new Map<string, { name: string; email: string; guests: number }[]>();
const freeTables = (date: string, seating: Seating): number =>
  TABLES_PER_SEATING - (booked.get(`${date} ${seating}`)?.length ?? 0);

export const restaurant = {
  /**
   * The free seatings on the next date of a weekday with a seating still ahead, labelled as the
   * guest will see them: "Friday 11 Dec, 19:30".
   */
  freeSeatings: async (day: Weekday, now = new Date()) => {
    // The last seating decides the day: today while it's still ahead, else the next such weekday.
    const date = nextDate(day, '21:00', now);
    return {
      date,
      day: dayLabel(date),
      seatings: SEATINGS.filter(
        (seating) => nextDate(day, seating, now) === date && freeTables(date, seating) > 0,
      ).map((seating) => ({ seating, label: `${dayLabel(date)}, ${seating}` })),
    };
  },
  /** Books a table at the date `nextDate` gives, or returns `undefined` when the seating is full. */
  book: async (
    day: Weekday,
    seating: Seating,
    guest: { name: string; email: string; guests: number },
    now = new Date(),
  ): Promise<{ date: string; label: string } | undefined> => {
    const date = nextDate(day, seating, now);
    if (freeTables(date, seating) <= 0) return undefined;
    booked.set(`${date} ${seating}`, [...(booked.get(`${date} ${seating}`) ?? []), guest]);
    return { date, label: `${dayLabel(date)}, ${seating}` };
  },
};

/** Your mail provider. Here: an outbox in memory, so nothing is sent. */
export const outbox: { to: string; subject: string; text: string }[] = [];
export const sendEmail = async (email: {
  to: string;
  subject: string;
  text: string;
}): Promise<void> => {
  outbox.push(email);
};
