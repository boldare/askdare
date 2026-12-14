// In your app: app/api/chat/[...path]/route.ts
import type { ChatLeadReport } from '@boldare/askdare/next';
import { createChatHandler } from '@boldare/askdare/next';
import { bots } from './bot';
import {
  restaurant,
  SEATINGS,
  type Seating,
  sendEmail,
  WEEKDAYS,
  type Weekday,
} from './restaurant';

const isWeekday = (value: unknown): value is Weekday => WEEKDAYS.some((day) => day === value);
const isSeating = (value: unknown): value is Seating => SEATINGS.some((time) => time === value);

/**
 * Books the table once the guest sends the form. It runs after the response, so the guest has
 * already seen "Thanks"; when the seating filled up in the meantime, the email says so.
 * Never log `values`.
 */
const onLead = async ({ form, values }: ChatLeadReport): Promise<void> => {
  if (form !== 'table') return;
  const { name, email, day, seating, guests } = values;
  // askdare validated the values against the form: these checks only narrow the types.
  if (typeof name !== 'string' || typeof email !== 'string') return;
  if (!isWeekday(day) || !isSeating(seating) || typeof guests !== 'string') return;
  const table = await restaurant.book(day, seating, { name, email, guests: Number(guests) });
  await sendEmail(
    table
      ? {
          to: email,
          subject: `Your table on ${table.label}`,
          text: `Hello ${name},\n\nyour table for ${guests} is booked for ${table.label}. See you at dinner.`,
        }
      : {
          to: email,
          subject: 'Your table',
          text: `Hello ${name},\n\nthat seating has just filled up. Reply with another time and we'll find you a table.`,
        },
  );
};

export const maxDuration = 300;

export const { GET, POST, DELETE } = createChatHandler({ bots, onLead });
