import { randomUUID } from 'node:crypto';
import { memoryConversations } from '@boldare/askdare';
import { type ChatHandlers, createChatHandler } from '@boldare/askdare/next';
import { type MemoryLiveChannel, memoryLiveChannel } from '@boldare/askdare/testing';
import { E2E_LIVE_BASE_PATH, e2eLiveBot, e2eLiveEnabled } from '@/e2e-live';

// Must be a literal in this file; keep it above the bot's turn timeout.
export const maxDuration = 300;

/**
 * The chat of the live chat bot (site/e2e-live.ts), for the end-to-end tests only. Its live chats
 * happen in a memory channel, and `POST /api/e2e-live/person` writes to one as the person would
 * in the vendor's tool. Off unless ASKDARE_E2E_LIVE is set: everywhere else this route answers 404.
 */
let chat: { readonly handlers: ChatHandlers; readonly channel: MemoryLiveChannel } | undefined;

function enabled(): typeof chat {
  if (!e2eLiveEnabled()) return undefined;
  if (!chat) {
    // People's pictures come from a host the tests answer for in the browser (page.route).
    const channel = memoryLiveChannel({ avatarOrigins: ['https://avatars.e2e.test'] });
    const handlers = createChatHandler({
      basePath: E2E_LIVE_BASE_PATH,
      bots: [e2eLiveBot],
      conversations: memoryConversations(),
      liveChannel: channel,
      // Ratings are on in this route, and the bot turns them off (e2e/feedback.spec.ts).
      onFeedback: () => {},
    });
    chat = { handlers, channel };
  }
  return chat;
}

interface PersonRequest {
  /** The visitor's message to the person, to find their live chat by: tests run in parallel. */
  readonly to?: unknown;
  /** What the person writes; without it, the person ends the chat. */
  readonly text?: unknown;
  readonly name?: unknown;
  readonly avatar?: unknown;
}

/** The person writes in the live chat where the visitor sent `to`, or ends it. */
async function person(request: Request, live: NonNullable<typeof chat>): Promise<Response> {
  const body = (await request.json().catch(() => ({}))) as PersonRequest;
  const target = live.channel.calls.findLast(
    (call) => call.kind === 'send' && call.text === body.to,
  )?.target;
  const ref = target && live.channel.refOf(target);
  if (!target || !ref) return Response.json({ error: 'no such live chat' }, { status: 404 });
  const id = randomUUID();
  const event =
    typeof body.text === 'string'
      ? {
          kind: 'message' as const,
          ref,
          id,
          target,
          text: body.text,
          ...(typeof body.name === 'string' ? { name: body.name } : {}),
          ...(typeof body.avatar === 'string' ? { avatar: body.avatar } : {}),
        }
      : { kind: 'end' as const, ref, id, target };
  const inbound = await live.channel.inbound(
    new URL(`${E2E_LIVE_BASE_PATH}/handoff/${live.channel.name}`, request.url).href,
    [event],
  );
  const answer = await live.handlers.POST(inbound);
  return Response.json({ ok: answer.ok }, { status: answer.ok ? 200 : 502 });
}

const notFound = (): Response => new Response(null, { status: 404 });

export const GET = (request: Request): Promise<Response> | Response =>
  enabled()?.handlers.GET(request) ?? notFound();
export const POST = (request: Request): Promise<Response> | Response => {
  const live = enabled();
  if (!live) return notFound();
  if (new URL(request.url).pathname === `${E2E_LIVE_BASE_PATH}/person`) {
    return person(request, live);
  }
  return live.handlers.POST(request);
};
export const DELETE = (request: Request): Promise<Response> | Response =>
  enabled()?.handlers.DELETE(request) ?? notFound();
