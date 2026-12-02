import { defineBot } from '@boldare/askdare';
import { handoffForm, leadForm } from './forms';

/** Monday to Friday, 9:00 to 17:00 in Warsaw: when someone reads the Slack channel. */
const officeHours = (): boolean => {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Europe/Warsaw',
    weekday: 'short',
    hour: 'numeric',
    hourCycle: 'h23',
  }).formatToParts(new Date());
  const weekday = parts.find((part) => part.type === 'weekday')?.value ?? '';
  const hour = Number(parts.find((part) => part.type === 'hour')?.value);
  return !['Sat', 'Sun'].includes(weekday) && hour >= 9 && hour < 17;
};

export const supportBot = defineBot({
  id: 'support',
  model: process.env.ASKDARE_MODEL ?? '',
  instructions: ({ locale }) =>
    [
      'You are the assistant on our website. Answer briefly.',
      'When the visitor wants a quote, a demo or a call, show the lead form instead of asking for their details in the chat.',
      'When the visitor wants a person, or you cannot help, hand the conversation over, with a one-sentence summary for the team.',
      'After a handoff, say that a person will reply by email, and keep helping if you can.',
      `Reply in the visitor's language; default to ${locale}.`,
    ].join(' '),
  forms: [leadForm, handoffForm],
  // Outside office hours the same form takes a message, which goes to onLead (docs/handoff.md).
  handoff: { form: 'handoff', available: officeHours, content: 'summary' },
});

export const bots = [supportBot];
