import {
  type BotDefinition,
  defineBot,
  memoryAdminStore,
  memoryConversations,
} from '@boldare/askdare';
import { type ChatHandlers, createChatHandler } from '@boldare/askdare/next';

// Must be a literal in this file; keep it above the bot's turn timeout.
export const maxDuration = 300;

/**
 * Live chat answered from the admin console (ADR-0055), for the end-to-end tests only
 * (e2e/console-live.spec.ts and the Live view in e2e/visual.spec.ts): its console at
 * /api/e2e-console/admin has `live`, and its chats happen in no channel. With no `onHandoff` and no
 * notice, a person is offered only while someone takes chats in the console (`offer: 'open'`). One
 * bot and one reviewer per Playwright project, so each sees only its own chats and counts. The bots
 * of console-live.spec.ts may also be joined from a review (`handoff.live.join`). Off unless
 * ASKDARE_E2E_CONSOLE is set, which only the Playwright config does: everywhere else this route
 * answers 404.
 */
let handlers: ChatHandlers | undefined;

/** Each project's bot, and the reviewer who answers its chats. */
const DESKS = {
  'console-desktop': 'e2e-desk',
  'console-phone': 'e2e-phone',
  'console-visual': 'e2e-visual',
} as const;

/**
 * With `join`, a colleague may join a conversation from its review (ADR-0055, decision 8). The
 * visual tests' bot never has it, so its pictures stay as they are.
 */
function bot(model: string, id: string, join: boolean): BotDefinition {
  return {
    id,
    model,
    instructions: 'You answer the end-to-end tests.',
    // Only the visitor's button asks for a person, as often as the limits allow: every test asks
    // from one address.
    handoff: {
      model: false,
      live: {
        names: true,
        limits: { perMinute: 60 },
        ...(join ? { join: { checkSeconds: 5 } } : {}),
      },
      limits: { perConversation: 10, perVisitorPerDay: 100, perBotPerDay: 10_000 },
    },
    // The tests chat from one address, faster than the per-address defaults allow.
    limits: {
      sessionsPerIpPerHour: 1000,
      conversationsPerIpPerHour: 1000,
      messagesPerIpPerMinute: 1000,
    },
    widget: { locale: 'en', title: 'Console chat', greeting: 'Ask for a person any time.' },
  };
}

function enabled(): ChatHandlers | undefined {
  const model = process.env.ASKDARE_MODEL;
  if (process.env.ASKDARE_E2E_CONSOLE !== '1' || !model) return undefined;
  handlers ??= createChatHandler({
    basePath: '/api/e2e-console',
    bots: Object.keys(DESKS).map((id) => defineBot(bot(model, id, id !== 'console-visual'))),
    conversations: memoryConversations(),
    admin: {
      store: memoryAdminStore(),
      console: {
        allow: Object.fromEntries(
          Object.entries(DESKS).map(([id, user]) => [
            user,
            { role: 'reviewer' as const, bots: [id] as [string] },
          ]),
        ),
        live: true,
      },
    },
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
