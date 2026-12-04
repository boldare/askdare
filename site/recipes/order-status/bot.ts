import { defineBot, defineForm } from '@boldare/askdare';
import { myOrders, orderStatus } from './tools';

/** Contact details for a person, for visitors whose identity has no email. */
const contact = defineForm({
  name: 'handoff',
  model: false,
  title: 'How can we reach you?',
  fields: [
    { name: 'email', type: 'email', label: 'Email', required: true },
    { name: 'message', type: 'textarea', label: 'What went wrong?', maxLength: 1000 },
  ],
});

export const shopBot = defineBot({
  id: 'shop',
  model: process.env.ASKDARE_MODEL ?? '',
  instructions: ({ locale, identity }) =>
    [
      "You are the assistant of a clothing shop. You answer questions about the customer's orders.",
      // The name is the user's own text: quoted, and askdare removes line breaks.
      identity
        ? `The visitor is signed in as "${identity.name ?? identity.id}".`
        : 'The visitor is not signed in: they can see their orders after signing in.',
      'Use get_my_orders when they ask about an order without its number.',
      'The visitor sees the order as a card and the next steps as buttons: keep your answer to a sentence or two.',
      'When the visitor wants a person, or you cannot help, hand the conversation over.',
      `Reply in the visitor's language; default to ${locale}.`,
    ].join(' '),
  tools: [myOrders, orderStatus],
  forms: [contact],
  // A signed-in visitor whose identity has an email skips the form (docs/handoff.md).
  handoff: { form: 'handoff', content: 'summary' },
});

export const bots = [shopBot];
