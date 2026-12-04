import { defineForm } from '@boldare/askdare';
import { SEATINGS, WEEKDAYS } from './restaurant';

/*
 * The model can't fill in a form (docs/forms.md), so the guest picks the day and the seating again,
 * from the same weekdays and seatings find_table offered. `onLead` books it (route.ts).
 */
export const tableForm = defineForm({
  name: 'table',
  description:
    'Books a dinner table at the hotel restaurant. Show it once the guest has picked a time from find_table, or asks to book.',
  title: 'Book a table',
  fields: [
    { name: 'name', type: 'text', label: 'Name', required: true },
    { name: 'email', type: 'email', label: 'Email', required: true },
    {
      name: 'day',
      type: 'select',
      label: 'Day',
      options: WEEKDAYS.map((day) => ({ value: day, label: day[0]?.toUpperCase() + day.slice(1) })),
      required: true,
      // The bot sees the day, the time and the party, so it can confirm them. Never the contact.
      toModel: true,
    },
    {
      name: 'seating',
      type: 'select',
      label: 'Time',
      options: SEATINGS.map((seating) => ({ value: seating, label: seating })),
      required: true,
      toModel: true,
    },
    {
      name: 'guests',
      type: 'select',
      label: 'Guests',
      options: ['1', '2', '3', '4', '5', '6'].map((n) => ({ value: n, label: n })),
      required: true,
      toModel: true,
    },
    {
      name: 'consent',
      type: 'consent',
      label: 'You may email me about this booking.',
      required: true,
    },
  ],
  submit: 'Book',
  done: 'Thanks! The confirmation is on its way to your inbox.',
});
