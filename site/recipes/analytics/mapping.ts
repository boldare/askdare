/*
 * Chat events as analytics events: the recipe "Chat events in your analytics"
 * (docs/recipe-analytics.md). Both the script tag and React's `onEvent` give events of this shape:
 * a type, the bot's ID and a few numbers, booleans or short codes. Never any text the visitor or
 * the bot wrote (docs/events.md#what-events-never-contain).
 */

/** An event from `askdare('on', …)` or React's `onEvent` (`ChatEvent` fits it). */
export type ChatEventLike = { readonly type: string; readonly bot: string } & Readonly<
  Record<string, string | number | boolean | null>
>;

const snakeCase = (name: string): string => name.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);

/**
 * GA4: `chat_message_sent` with `chat_bot`, `length`, `source`… Event names allow letters, digits
 * and underscores, at most 40 characters; parameter names at most 40, values at most 100.
 */
export const toGa4 = ({ type, bot, ...fields }: ChatEventLike) => ({
  name: `chat_${type.replaceAll('.', '_')}`,
  params: {
    chat_bot: bot,
    ...Object.fromEntries(Object.entries(fields).map(([key, value]) => [snakeCase(key), value])),
  },
});

/** Plausible counts each event as a goal you create in its dashboard, by this exact name. */
const PLAUSIBLE_GOALS: Record<string, string> = {
  open: 'Chat opened',
  'message.sent': 'Chat message sent',
  'message.received': 'Chat answer',
  feedback: 'Chat answer rated',
  error: 'Chat error',
};

/**
 * Plausible: a few goals with custom properties (strings, numbers or booleans; `null` isn't one).
 * The other events are left out, so the dashboard stays readable. `undefined` means "don't send".
 */
export const toPlausible = ({ type, bot, ...fields }: ChatEventLike) => {
  const name = PLAUSIBLE_GOALS[type];
  if (!name) return undefined;
  const props: Record<string, string | number | boolean> = { bot };
  for (const [key, value] of Object.entries(fields)) {
    props[key] = value ?? 'none';
  }
  // Events the visitor didn't cause (an answer arriving, an error) don't count as interaction.
  return { name, options: { props, interactive: type === 'open' || type === 'message.sent' } };
};
