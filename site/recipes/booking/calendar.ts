/*
 * A made-up agency's consultation calendar, in memory: the recipe "Booking a consultation"
 * (docs/recipe-booking.md). Consultations happen at three fixed weekly times; the slots tool and
 * the booking form both name them, so the time a visitor picks in the chat is one the form offers.
 * Replace `calendar` with your calendar's API (Google Calendar, Cal.com, your own booking system).
 */

export const WEEKLY_TIMES = [
  { value: 'tue-10', label: 'Tuesday 10:00', weekday: 2, hour: 10 },
  { value: 'wed-14', label: 'Wednesday 14:00', weekday: 3, hour: 14 },
  { value: 'thu-10', label: 'Thursday 10:00', weekday: 4, hour: 10 },
] as const;

export type WeeklyTime = (typeof WEEKLY_TIMES)[number]['value'];

export interface Slot {
  readonly time: WeeklyTime;
  /** The day, `YYYY-MM-DD`. Times are in the agency's time zone. */
  readonly date: string;
  /** "Tuesday 10:00, 9 Dec": the time as the form names it, and the date. */
  readonly label: string;
}

/** Booked slots, by `<time>@<date>`. */
const booked = new Map<string, { name: string; email: string }>();

const DAY = 24 * 60 * 60 * 1000;
const isoDate = (date: Date): string => date.toISOString().slice(0, 10);
const shortDate = (date: Date): string =>
  date.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });

/** The next free occurrence of a weekly time, from tomorrow on, within `weeks` weeks. */
const nextFree = (value: WeeklyTime, from: Date, weeks = 4): Slot | undefined => {
  const time = WEEKLY_TIMES.find((item) => item.value === value);
  if (!time) return undefined;
  for (let offset = 1; offset <= weeks * 7; offset++) {
    const day = new Date(from.getTime() + offset * DAY);
    const date = isoDate(day);
    if (day.getUTCDay() === time.weekday && !booked.has(`${value}@${date}`)) {
      return { time: value, date, label: `${time.label}, ${shortDate(day)}` };
    }
  }
  return undefined;
};

export const calendar = {
  /** The next free slot of each weekly time. */
  freeSlots: async (from = new Date()): Promise<readonly Slot[]> =>
    WEEKLY_TIMES.flatMap(({ value }) => nextFree(value, from) ?? []),
  /** Books the next free occurrence of a weekly time, or returns `undefined` when none is left. */
  book: async (
    value: WeeklyTime,
    who: { name: string; email: string },
    from = new Date(),
  ): Promise<Slot | undefined> => {
    const slot = nextFree(value, from);
    if (slot) booked.set(`${slot.time}@${slot.date}`, who);
    return slot;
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
