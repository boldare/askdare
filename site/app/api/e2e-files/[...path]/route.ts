import { defineBot, memoryConversations, memoryFiles } from '@boldare/askdare';
import { type ChatHandlers, createChatHandler } from '@boldare/askdare/next';

// Must be a literal in this file; keep it above the bot's turn timeout.
export const maxDuration = 300;

/**
 * A chat whose attachments live in the app's own file store (ADR-0037), with its conversations in
 * an item store, for the end-to-end tests only (e2e/files.spec.ts): each turn sends the files
 * inline, and nothing goes to OpenAI Files. Off unless ASKDARE_E2E_FILES is set, which only the
 * Playwright config does: everywhere else this route answers 404.
 */
let handlers: ChatHandlers | undefined;

function enabled(): ChatHandlers | undefined {
  const model = process.env.ASKDARE_MODEL;
  if (process.env.ASKDARE_E2E_FILES !== '1' || !model) return undefined;
  handlers ??= createChatHandler({
    basePath: '/api/e2e-files',
    bots: [
      defineBot({
        id: 'files',
        model,
        instructions: 'You answer the end-to-end tests.',
        attachments: { maxPerConversation: 3 },
        // The tests chat from one address, faster than the per-address defaults allow.
        limits: {
          sessionsPerIpPerHour: 1000,
          conversationsPerIpPerHour: 1000,
          messagesPerIpPerMinute: 1000,
          uploadsPerVisitorPerHour: 1000,
        },
        widget: { locale: 'en', title: 'Files chat', greeting: 'Files in your own storage' },
      }),
    ],
    conversations: memoryConversations(),
    files: { store: memoryFiles() },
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
