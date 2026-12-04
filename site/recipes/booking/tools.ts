import { defineTool } from '@boldare/askdare';
import { z } from 'zod';
import { calendar } from './calendar';

export const findSlots = defineTool({
  name: 'find_slots',
  description:
    'The next free consultation slots. Use it when the visitor wants a consultation, before you suggest a time.',
  input: z.object({}),
  execute: async () => ({ slots: await calendar.freeSlots() }),
  // The card: slot-card.tsx draws the list.
  ui: ({ slots }) => ({ slots: slots.map(({ time, label }) => ({ time, label })) }),
  // Three times and a way out fit the limit of four. A click sends the label as the visitor's
  // message; the model then shows the booking form.
  replies: ({ slots }) =>
    slots.length > 0 ? [...slots.map((slot) => slot.label), 'None of these work'] : undefined,
});
