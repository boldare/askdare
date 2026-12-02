import { type BotContext, defineBot } from '@boldare/askdare';
import type { AdminPrices } from '@boldare/askdare-admin';
import { contactForm, handoffForm } from '@/forms';
import { currentTime, exchangeRate } from '@/tools';

/*
 * The demo console's bots (0.8-e1): Brightloop again, configured like the home page's, so the
 * console's Bots view has something real to show. They never answer anyone: the demo's route
 * serves only the console (app/api/demo), the handler has no OpenAI key, and a `reviewer` can't
 * run doctor or the playground (ADR-0034).
 */

/** Fixed, so the demo looks the same wherever it runs; nothing ever calls it. */
export const DEMO_MODEL = 'gpt-6.1-terra';

/** What the dashboard counts cost with, per million tokens. Made up, like everything else here. */
export const DEMO_PRICES: AdminPrices = {
  [DEMO_MODEL]: { input: 1.25, cachedInput: 0.125, output: 10 },
};

const DEMO_NOTE = 'Demo · Brightloop is a fictional company';

const instructions = (role: string) => (context: BotContext) =>
  [
    `You are ${role} of Brightloop, a fictional project management app.`,
    'Answer briefly and politely. If you do not know something, say so.',
    'Answer questions about Brightloop only from the documents you can search, and cite them.',
    'When the visitor wants an offer, a demo or a call, show the contact form instead of asking for their details.',
    'When they ask for a person, or you cannot help, hand the conversation off.',
    `Reply in the language of the user's message; default to ${context.locale}.`,
  ].join(' ');

const shared = {
  model: DEMO_MODEL,
  // A made-up store: shown in the Bots view, never searched.
  knowledge: { vectorStoreId: 'vs_brightloop_demo_docs' },
  forms: [contactForm, handoffForm],
  handoff: { form: 'handoff' },
  limits: { dailyTokens: 400_000, dailyTokensPerIp: 40_000 },
} as const;

export const demoBots = [
  defineBot({
    ...shared,
    id: 'support',
    instructions: instructions('the website assistant'),
    tools: [currentTime, exchangeRate],
    widget: {
      locale: 'en',
      title: 'Brightloop assistant',
      subtitle: DEMO_NOTE,
      greeting: 'Ask me about **Brightloop plans**, support or **security**',
      starters: ['What does the Business plan include?', 'Where is our data stored?'],
      replies: 'suggest',
      theme: 'aura',
    },
  }),
  defineBot({
    ...shared,
    id: 'sales',
    instructions: instructions('Ola, the sales assistant'),
    widget: {
      locale: 'en',
      title: 'Ola from Brightloop',
      subtitle: DEMO_NOTE,
      greeting: "I'm here whenever you need me. Let's find the right plan for your team.",
      starters: ['Which plan fits a team of 12?', 'Can I try Brightloop for free?'],
      theme: 'sage',
    },
  }),
  defineBot({
    ...shared,
    id: 'pomoc',
    instructions: instructions('the Polish help assistant'),
    widget: {
      locale: 'pl',
      title: 'Pomoc Brightloop',
      subtitle: 'Demo · Brightloop to fikcyjna firma',
      greeting: 'Dzień dobry! W czym mogę pomóc?',
      starters: ['Jak zaprosić kogoś do zespołu?', 'Gdzie znajdę fakturę?'],
      theme: 'care',
    },
  }),
];
