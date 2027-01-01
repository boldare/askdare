import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { type Bot, createBot } from '../bot/define-bot';
import { newItemId, visitorItem } from '../conversations/items';
import { memoryConversations } from '../conversations/memory';
import type { ConversationStore } from '../conversations/port';
import type { ModelGateway, TurnApprovalAnswer, TurnRequest } from '../gateway';
import { createLimits } from '../limits/limits';
import { memoryStore } from '../limits/store';
import type { ProtocolEvent } from '../protocol/events';
import type { HistoryResponse } from '../protocol/history';
import { historyResponseSchema } from '../protocol/schemas';
import { decodeEvent, SseParser } from '../protocol/sse';
import { createTokenService, type TokenService } from '../security/tokens';
import { defineTool } from '../tools/define-tool';
import { APPROVAL_OUTPUTS } from '../tools/outputs';
import { argumentsHash } from './approvals';
import type { EmbedAssets } from './embed-page';
import { createRequestHandler, type RequestHandler } from './handler';

// Approving a call through the handler (ADR-0038, decision 4): the handle, the stored call it acts
// on, and the history's cards. The gateway is a fake that does what the OpenAI gateway does with
// the turn's hooks; `openai/approval.test.ts` covers the model's side.

const APP = 'https://app.example.com';
const BASE = `${APP}/api/chat`;
const SECRET = 'YXBwcm92YWwtdGVzdHMtc2VjcmV0LTEyMzQ1Njc4OTBhYg';
const ARGS = JSON.stringify({ day: 'Tuesday', email: 'ana@example.com' });

const assets: EmbedAssets = {
  loaderJs: '',
  widgetJs: '',
  widgetCss: '',
  widgetJsFile: 'widget.a.js',
  widgetCssFile: 'widget.b.css',
  fontsCss: '',
  fontsCssFile: 'fonts.c.css',
  fontFiles: {},
  skinCss: '',
  skinCssFile: 'skin.d.css',
};

const bookCall = defineTool({
  name: 'book_call',
  description: 'Books a call.',
  input: z.object({ day: z.string(), email: z.string() }),
  approval: { summary: ({ day, email }) => `Book a call on ${day} for ${email}` },
  execute: () => ({ booked: true }),
});

const usage = {
  inputTokens: 1,
  cachedInputTokens: 0,
  cacheWriteTokens: 0,
  outputTokens: 1,
  reasoningTokens: 0,
};

/** The answers the fake gateway received, with what it was asked to do. */
const answers: TurnApprovalAnswer[] = [];
/** Throws instead of answering, once, when set. */
let failNext: Error | undefined;

const gateway: ModelGateway = {
  deleteFiles: async () => {},
  transcribe: async () => ({ text: '', seconds: 0 }),
  uploadFile: async () => 'file-1',
  diagnose: async () => [],
  runTurn: async (request: TurnRequest) => {
    const store = request.conversations;
    const id = request.conversationId;
    const say = async (text: string): Promise<void> => {
      await store.append(id, [
        { id: newItemId(), type: 'message', role: 'assistant', parts: [{ type: 'text', text }] },
      ]);
      request.emit({ type: 'text.delta', messageId: request.messageId, delta: text });
    };
    if (failNext) {
      const error = failNext;
      failNext = undefined;
      throw error;
    }
    const { approval } = request;
    if (approval) {
      answers.push(approval);
      approval.answering?.();
      await store.append(id, [
        {
          id: newItemId(),
          type: 'call_output',
          callId: approval.callId,
          output: approval.approve ? '{"booked":true}' : APPROVAL_OUTPUTS.declined,
        },
      ]);
      await say(approval.approve ? 'Booked.' : 'All right.');
      return { reason: 'completed', usage };
    }
    await store.append(id, [visitorItem(request)]);
    if (request.text.includes('[book]')) {
      const callId = `call_${newItemId()}`;
      await store.append(id, [
        {
          id: newItemId(),
          type: 'message',
          role: 'assistant',
          parts: [{ type: 'text', text: 'Approve?' }],
        },
        { id: newItemId(), type: 'call', callId, name: 'book_call', arguments: ARGS },
      ]);
      request.emit({ type: 'text.delta', messageId: request.messageId, delta: 'Approve?' });
      const handle = await request.requestApproval?.({
        callId,
        name: 'book_call',
        arguments: ARGS,
      });
      if (handle) {
        request.emit({
          type: 'tool.approval',
          messageId: request.messageId,
          callId,
          name: 'book_call',
          summary: 'Book a call on Tuesday for ana@example.com',
          handle,
        });
      }
      return { reason: 'completed', usage };
    }
    await say('Answer.');
    return { reason: 'completed', usage };
  },
};

let tokens: TokenService;
let conversations: ConversationStore;
let pending: Promise<unknown>[];
let clock: number;

const bot: Bot = createBot({ id: 'support', model: 'm', instructions: 'Help.', tools: [bookCall] });

function makeHandler(): RequestHandler {
  return createRequestHandler({
    openaiFiles: () => gateway,
    bots: [bot],
    basePath: '/api/chat',
    assets,
    gateway: () => gateway,
    conversations,
    tokens: async () => tokens,
    limits: createLimits({ store: memoryStore({ now: () => clock }), now: () => clock }),
    clientIp: () => 'test',
    onError: () => {},
    waitUntil: (work) => pending.push(work),
  });
}

beforeEach(async () => {
  clock = Date.UTC(2026, 10, 30, 12);
  tokens = await createTokenService({ secret: SECRET, now: () => Math.floor(clock / 1000) });
  conversations = memoryConversations();
  pending = [];
  answers.length = 0;
  failNext = undefined;
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});

afterEach(() => vi.restoreAllMocks());

function post(path: string, body: unknown, headers: Record<string, string> = {}): Request {
  return new Request(`${BASE}${path}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      origin: APP,
      host: 'app.example.com',
      ...headers,
    },
    body: JSON.stringify(body),
  });
}

async function streamed(response: Response): Promise<ProtocolEvent[]> {
  const events = new SseParser().push(await response.text()).flatMap((raw) => {
    const result = decodeEvent(raw);
    return result.ok ? [result.event] : [];
  });
  await Promise.all(pending);
  return events;
}

interface Visitor {
  readonly auth: Record<string, string>;
  readonly resumeToken: string;
  readonly handle: string;
  readonly callId: string;
}

async function session(handler: RequestHandler): Promise<Record<string, string>> {
  const body = (await (await handler(post('/session', { botId: 'support' }))).json()) as {
    accessToken: string;
  };
  return { authorization: `Bearer ${body.accessToken}` };
}

/** A visitor whose conversation's last answer asks to approve `book_call`. */
async function asked(handler: RequestHandler, auth?: Record<string, string>): Promise<Visitor> {
  const headers = auth ?? (await session(handler));
  const events = await streamed(
    await handler(post('/messages', { botId: 'support', text: 'Book it [book]' }, headers)),
  );
  const created = events.find((event) => event.type === 'conversation.created');
  const card = events.find((event) => event.type === 'tool.approval');
  if (created?.type !== 'conversation.created' || card?.type !== 'tool.approval') {
    throw new Error(JSON.stringify(events));
  }
  return {
    auth: headers,
    resumeToken: created.resumeToken,
    handle: card.handle,
    callId: card.callId,
  };
}

const answer = (
  handler: RequestHandler,
  visitor: Visitor,
  approval: Record<string, unknown>,
  extra: Record<string, unknown> = {},
) =>
  handler(
    post(
      '/messages',
      { botId: 'support', text: '', resumeToken: visitor.resumeToken, approval, ...extra },
      visitor.auth,
    ),
  );

async function history(handler: RequestHandler, visitor: Visitor): Promise<HistoryResponse> {
  const response = await handler(
    post('/history', { botId: 'support', resumeToken: visitor.resumeToken }, visitor.auth),
  );
  return historyResponseSchema.parse(await response.json());
}

describe('answering a card', () => {
  it('acts on the stored call, whatever else the request says', async () => {
    const handler = makeHandler();
    const visitor = await asked(handler);
    const events = await streamed(
      await answer(handler, visitor, {
        handle: visitor.handle,
        approve: true,
        // Neither the request's arguments nor its call reach the turn.
        arguments: '{"day":"Sunday","email":"eve@example.com"}',
        callId: 'call_other',
      }),
    );
    expect(events.some((event) => event.type === 'error')).toBe(false);
    expect(answers).toEqual([
      expect.objectContaining({
        callId: visitor.callId,
        name: 'book_call',
        arguments: ARGS,
        approve: true,
      }),
    ]);
  });

  it('declines, and the history shows each card’s state', async () => {
    const handler = makeHandler();
    const visitor = await asked(handler);
    const waiting = await history(handler, visitor);
    const card = waiting.messages.at(-1)?.approval;
    expect(card).toMatchObject({
      callId: visitor.callId,
      state: 'pending',
      summary: 'Book a call on Tuesday for ana@example.com',
    });
    // A fresh handle that works like the first.
    expect(card?.handle).toEqual(expect.any(String));
    expect(card?.handle).not.toBe(visitor.handle);
    await streamed(await answer(handler, visitor, { handle: card?.handle, approve: false }));
    expect(answers.map((each) => each.approve)).toEqual([false]);
    const after = await history(handler, visitor);
    expect(after.messages.map((message) => [message.text, message.approval?.state])).toEqual([
      ['Book it [book]', undefined],
      ['Approve?', 'declined'],
      ['All right.', undefined],
    ]);
    expect(after.messages[1]?.approval?.handle).toBeUndefined();
  });

  it('answers a reused handle, or one whose call has an output, with 409', async () => {
    const handler = makeHandler();
    const visitor = await asked(handler);
    await streamed(await answer(handler, visitor, { handle: visitor.handle, approve: true }));
    const again = await answer(handler, visitor, { handle: visitor.handle, approve: false });
    expect(again.status).toBe(409);
    expect(await again.json()).toMatchObject({
      error: { code: 'invalid_input', key: 'error.approvalAnswered' },
    });
    expect(answers).toHaveLength(1);
  });

  it('answers two at once once: the second is refused while the first runs', async () => {
    const handler = makeHandler();
    const visitor = await asked(handler);
    const [first, second] = await Promise.all([
      answer(handler, visitor, { handle: visitor.handle, approve: true }),
      answer(handler, visitor, { handle: visitor.handle, approve: true }),
    ]);
    expect([first.status, second.status].sort()).toEqual([200, 409]);
    await streamed(first.status === 200 ? first : second);
    expect(answers).toHaveLength(1);
  });

  it('refuses a forged, expired, foreign or mismatched handle like a missing one', async () => {
    const handler = makeHandler();
    const visitor = await asked(handler);
    const forged = await answer(handler, visitor, { handle: 'not.a.handle', approve: true });
    expect(forged.status).toBe(404);

    // Another conversation of the same visitor.
    const other = await asked(handler, visitor.auth);
    expect((await answer(handler, visitor, { handle: other.handle, approve: true })).status).toBe(
      404,
    );

    // Another visitor with the first one's handle and conversation.
    const stranger = { ...visitor, auth: await session(handler) };
    expect(
      (await answer(handler, stranger, { handle: visitor.handle, approve: true })).status,
    ).toBe(404);

    // Sealed for other arguments than those stored: never acts on the stored ones.
    const [owner] = await Promise.all([tokens.verifyApproval(visitor.handle, 'support')]);
    const mismatched = await tokens.issueApproval('support', {
      ...owner,
      hash: await argumentsHash('{"day":"Sunday","email":"ana@example.com"}'),
    });
    expect(
      (await answer(handler, visitor, { handle: mismatched.token, approve: true })).status,
    ).toBe(404);

    // Ten minutes later.
    clock += 10 * 60_000 + 1000;
    expect((await answer(handler, visitor, { handle: visitor.handle, approve: true })).status).toBe(
      404,
    );
    expect(answers).toEqual([]);
  });

  it('shows a card expired once its ten minutes passed', async () => {
    const handler = makeHandler();
    const visitor = await asked(handler);
    clock += 9 * 60_000;
    const late = (await history(handler, visitor)).messages.at(-1)?.approval;
    expect(late?.state).toBe('pending');
    // The reissued handle ends with the first one, not ten minutes after the reload.
    clock += 61_000;
    expect((await answer(handler, visitor, { handle: late?.handle, approve: true })).status).toBe(
      404,
    );
    const gone = (await history(handler, visitor)).messages.at(-1)?.approval;
    expect(gone).toMatchObject({ state: 'expired' });
    expect(gone?.handle).toBeUndefined();
  });

  it('goes without text or files, and only in a conversation', async () => {
    const handler = makeHandler();
    const visitor = await asked(handler);
    expect(
      (await answer(handler, visitor, { handle: visitor.handle, approve: true }, { text: 'Yes' }))
        .status,
    ).toBe(400);
    expect(
      (
        await answer(
          handler,
          visitor,
          { handle: visitor.handle, approve: true },
          { attachments: ['h'] },
        )
      ).status,
    ).toBe(400);
    const fresh = await handler(
      post(
        '/messages',
        { botId: 'support', text: '', approval: { handle: visitor.handle, approve: true } },
        visitor.auth,
      ),
    );
    expect(fresh.status).toBe(400);
    expect(answers).toEqual([]);
  });

  it('takes one turn at a time on the conversation, so a message can’t close a running answer', async () => {
    const handler = makeHandler();
    const visitor = await asked(handler);
    let release = (): void => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let start = (): void => {};
    const started = new Promise<void>((resolve) => {
      start = resolve;
    });
    const running = gateway.runTurn;
    gateway.runTurn = async (request) => {
      start();
      await held;
      return running(request);
    };
    try {
      const first = answer(handler, visitor, { handle: visitor.handle, approve: true });
      await started;
      // Read without waiting for the turns' work: the first one is held.
      const response = await handler(
        post(
          '/messages',
          { botId: 'support', text: 'Never mind', resumeToken: visitor.resumeToken },
          visitor.auth,
        ),
      );
      const typed = new SseParser().push(await response.text()).flatMap((raw) => {
        const result = decodeEvent(raw);
        return result.ok ? [result.event] : [];
      });
      expect(typed).toContainEqual(
        expect.objectContaining({ type: 'error', code: 'rate_limited' }),
      );
      release();
      expect((await streamed(await first)).some((event) => event.type === 'error')).toBe(false);
    } finally {
      gateway.runTurn = running;
    }
  });

  it('limits refused answers like history reads, before reading the conversation', async () => {
    const handler = makeHandler();
    const visitor = await asked(handler);
    await streamed(await answer(handler, visitor, { handle: visitor.handle, approve: true }));
    const page = vi.spyOn(conversations, 'page');
    const statuses: number[] = [];
    for (let attempt = 0; attempt < 40; attempt += 1) {
      statuses.push(
        (await answer(handler, visitor, { handle: visitor.handle, approve: true })).status,
      );
    }
    expect(statuses).toContain(429);
    expect(page.mock.calls.length).toBeLessThan(40);
  });

  it('gives the card back when the turn fails before answering it', async () => {
    const handler = makeHandler();
    const visitor = await asked(handler);
    failNext = new Error('upstream down');
    const failed = await streamed(
      await answer(handler, visitor, { handle: visitor.handle, approve: true }),
    );
    expect(failed.some((event) => event.type === 'error')).toBe(true);
    const retried = await streamed(
      await answer(handler, visitor, { handle: visitor.handle, approve: true }),
    );
    expect(retried.some((event) => event.type === 'error')).toBe(false);
    expect(answers).toHaveLength(1);
  });
});
