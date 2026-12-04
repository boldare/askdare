import { defineBot } from '@boldare/askdare';
import { bookingForm } from './forms';
import { findSlots } from './tools';

export const bookingBot = defineBot({
  id: 'consult',
  model: process.env.ASKDARE_MODEL ?? '',
  instructions: ({ locale }) =>
    [
      'You are the assistant of a design agency. You answer questions about its services and book free 30-minute consultations.',
      'When the visitor wants a consultation, call find_slots: they see the free times as buttons, so do not list them again.',
      'Once they pick a time, show the booking form. Never ask for their name or email in the chat.',
      'After the form is sent, confirm the time it names and say the invitation comes by email.',
      'If none of the times work, say that the team can suggest another time by email, and show the booking form.',
      `Reply in the visitor's language; default to ${locale}.`,
    ].join(' '),
  tools: [findSlots],
  forms: [bookingForm],
});

export const bots = [bookingBot];
