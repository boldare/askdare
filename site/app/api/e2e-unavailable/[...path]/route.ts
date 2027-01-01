import {
  type BotDefinition,
  defineBot,
  defineForm,
  type HandoffUnavailable,
  memoryConversations,
} from '@boldare/askdare';
import { type ChatHandlers, createChatHandler } from '@boldare/askdare/next';

// Must be a literal in this file; keep it above the bot's turn timeout.
export const maxDuration = 300;

/**
 * Bots for a time when nobody is available (ADR-0056), one per case, for the end-to-end tests only
 * (e2e/nobody-available.spec.ts): the site's message, a link, a form for a message, and a bot that
 * hides its button. Their `available` always says no, and `onHandoff` hears nothing then. Off
 * unless ASKDARE_E2E_UNAVAILABLE is set, which only the Playwright config does: everywhere else
 * this route answers 404.
 */
let handlers: ChatHandlers | undefined;

/** The words of this route's bots, as e2e/nobody-available.spec.ts expects them. */
const AWAY_MESSAGE = 'We are away until Monday at 9:00.';
const AWAY_LINK = { url: 'https://example.com/book', label: 'Book a call' };

function bot(
  model: string,
  id: string,
  unavailable: HandoffUnavailable,
  extra: Partial<BotDefinition> = {},
): BotDefinition {
  return {
    id,
    model,
    instructions: 'You answer the end-to-end tests.',
    handoff: {
      available: () => false,
      unavailable,
      // Every test asks from one address, as often as it needs.
      limits: { perConversation: 10, perVisitorPerDay: 100, perBotPerDay: 10_000 },
    },
    // The tests chat from one address, faster than the per-address defaults allow.
    limits: {
      sessionsPerIpPerHour: 1000,
      conversationsPerIpPerHour: 1000,
      messagesPerIpPerMinute: 1000,
    },
    widget: { locale: 'en', title: 'Away chat', greeting: 'Nobody is in right now.' },
    ...extra,
  };
}

function enabled(): ChatHandlers | undefined {
  const model = process.env.ASKDARE_MODEL;
  if (process.env.ASKDARE_E2E_UNAVAILABLE !== '1' || !model) return undefined;
  handlers ??= createChatHandler({
    basePath: '/api/e2e-unavailable',
    bots: [
      defineBot(bot(model, 'message', { message: AWAY_MESSAGE })),
      defineBot(bot(model, 'message-link', { message: AWAY_MESSAGE, link: AWAY_LINK })),
      defineBot(
        bot(
          model,
          'message-form',
          { form: 'leave_message', message: AWAY_MESSAGE },
          {
            forms: [
              defineForm({
                name: 'leave_message',
                model: false,
                title: 'Leave a message',
                fields: [{ name: 'email', type: 'email', label: 'Email', required: true }],
              }),
            ],
          },
        ),
      ),
      defineBot(bot(model, 'link', { link: AWAY_LINK })),
      defineBot(
        bot(model, 'hide-button', { hide: 'button', message: AWAY_MESSAGE, link: AWAY_LINK }),
      ),
    ],
    conversations: memoryConversations(),
    onHandoff: async () => {},
  });
  return handlers;
}

const notFound = (): Response => new Response(null, { status: 404 });

export const GET = (request: Request): Promise<Response> | Response =>
  enabled()?.GET(request) ?? notFound();
export const POST = (request: Request): Promise<Response> | Response =>
  enabled()?.POST(request) ?? notFound();
export const DELETE = (request: Request): Promise<Response> | Response =>
  enabled()?.DELETE(request) ?? notFound();
