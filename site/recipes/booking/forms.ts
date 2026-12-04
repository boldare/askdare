import { defineForm } from '@boldare/askdare';
import { WEEKLY_TIMES } from './calendar';

/*
 * The model can't fill in a form (docs/forms.md), so the visitor picks the time again in the form,
 * from the same weekly times the slots tool offered. `onLead` books it (route.ts).
 */
export const bookingForm = defineForm({
  name: 'booking',
  description:
    'Books a consultation. Show it once the visitor has picked a time from find_slots, or asks to book.',
  title: 'Book a consultation',
  fields: [
    { name: 'name', type: 'text', label: 'Name', required: true },
    { name: 'email', type: 'email', label: 'Email', required: true },
    {
      name: 'time',
      type: 'select',
      label: 'Time',
      options: WEEKLY_TIMES.map(({ value, label }) => ({ value, label })),
      required: true,
      // The bot sees the time, so it can say which slot was booked. Never the contact details.
      toModel: true,
    },
    {
      name: 'topic',
      type: 'textarea',
      label: 'What would you like to talk about?',
      maxLength: 1000,
    },
    {
      name: 'consent',
      type: 'consent',
      label: 'You may email me about this consultation.',
      required: true,
    },
  ],
  submit: 'Book',
  done: 'Thanks! The invitation is on its way to your inbox.',
});
