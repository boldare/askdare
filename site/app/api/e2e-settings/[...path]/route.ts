import {
  type BotDefinition,
  defineBot,
  memoryAdminStore,
  memoryConversations,
} from '@boldare/askdare';
import { type ChatHandlers, createChatHandler } from '@boldare/askdare/next';

// Must be a literal in this file. Keep it above the bot's turn timeout.
export const maxDuration = 300;

/**
 * Live chat settings in the admin console (ADR-0057), for the end-to-end tests only
 * (e2e/console-settings.spec.ts and the settings in e2e/visual.spec.ts): its console at
 * /api/e2e-settings/admin has `live: { settings: true }`, and its chats happen in no channel. A
 * route of its own, apart from site/app/api/e2e-console: its own limit of 5 sign-ins a minute, its
 * own bots for the settings the tests save, and the Live view's pictures stay as they are. One bot
 * per Playwright project, with two owners on the desktop's for a conflict and a reviewer on the
 * phone's for the read-only view. Off unless ASKDARE_E2E_CONSOLE is set, which only the Playwright
 * config does: everywhere else this route answers 404.
 */
let handlers: ChatHandlers | undefined;

/** Each project's bot. */
const BOTS = ['settings-desktop', 'settings-phone', 'settings-visual'] as const;

/** Who signs in, with the role and the one bot in scope. */
const USERS = {
  'e2e-settings-a': ['owner', 'settings-desktop'],
  'e2e-settings-b': ['owner', 'settings-desktop'],
  'e2e-settings-phone': ['owner', 'settings-phone'],
  'e2e-settings-reader': ['reviewer', 'settings-phone'],
  'e2e-settings-visual': ['owner', 'settings-visual'],
} as const;

function bot(model: string, id: string): BotDefinition {
  return {
    id,
    model,
    instructions: 'You answer the end-to-end tests.',
    // Only the visitor's button asks for a person, as often as the limits allow: every test asks
    // from one address. Somebody is always available, unless the console turns live chat off.
    handoff: {
      model: false,
      live: { names: true, limits: { perMinute: 60 } },
      available: () => true,
      unavailable: { message: 'We answer on weekdays from 9:00.' },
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
    basePath: '/api/e2e-settings',
    bots: BOTS.map((id) => defineBot(bot(model, id))),
    conversations: memoryConversations(),
    admin: {
      store: memoryAdminStore(),
      console: {
        allow: Object.fromEntries(
          Object.entries(USERS).map(([user, [role, id]]) => [
            user,
            { role, bots: [id] as [string] },
          ]),
        ),
        live: { settings: true },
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
