// In your app: app/api/chat/[...path]/route.ts
import type { ChatLeadReport } from '@boldare/askdare/next';
import { createChatHandler } from '@boldare/askdare/next';
import { bots } from './bot';
import { calendar, sendEmail, WEEKLY_TIMES, type WeeklyTime } from './calendar';

const isWeeklyTime = (value: unknown): value is WeeklyTime =>
  WEEKLY_TIMES.some((time) => time.value === value);

/**
 * Books the slot once the visitor sends the form. It runs after the response, so the visitor has
 * already seen "Thanks"; when the slot is gone by then, the email says so. Never log `values`.
 */
const onLead = async ({ form, values }: ChatLeadReport): Promise<void> => {
  if (form !== 'booking') return;
  const { name, email, time } = values;
  // askdare validated the values against the form: these checks only narrow the types.
  if (typeof name !== 'string' || typeof email !== 'string' || !isWeeklyTime(time)) return;
  const slot = await calendar.book(time, { name, email });
  await sendEmail(
    slot
      ? {
          to: email,
          subject: `Your consultation on ${slot.label}`,
          text: `Hello ${name},\n\nsee you on ${slot.label}. The video link is in the invitation.`,
        }
      : {
          to: email,
          subject: 'Your consultation',
          text: `Hello ${name},\n\nthat time was just taken. Reply with a few times that suit you.`,
        },
  );
};

export const maxDuration = 300;

export const { GET, POST, DELETE } = createChatHandler({ bots, onLead });
