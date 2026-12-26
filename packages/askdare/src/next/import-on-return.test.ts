import { HttpResponse, http } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { defineBot } from '../bot/define-bot';
import { importOnReturn } from '../conversations/import-on-return';
import { memoryConversations } from '../conversations/memory';
import type { ConversationContext, ConversationStore } from '../conversations/port';
import type { ModelGateway } from '../gateway';
import { openaiConversations } from '../openai/conversations';
import { OPENAI_TEST_BASE_URL } from '../openai/testing/msw';
import type { ChatFeedbackReport } from '../server/feedback-report';
import { events, pending, post, SECRET, settle, tokens } from './chat-test-kit';
import { createChatHandler } from './create-chat-handler';

vi.mock('next/server.js', () => ({
  after: (work: Promise<unknown>) => {
    pending.push(work);
  },
}));

// The model is the only part replaced: OpenAI's Conversations API is served by MSW below.
const mocks = vi.hoisted(() => ({ createOpenAIGateway: vi.fn() }));
vi.mock('../openai/gateway', () => ({ createOpenAIGateway: mocks.createOpenAIGateway }));

const VISITOR = `v_${'a1'.repeat(16)}`;
const OTHER_VISITOR = `v_${'b2'.repeat(16)}`;
const SECRET_TEXT = 'my order number is 4711';

const bot = defineBot({ id: 'support', model: 'test-model', instructions: 'Be brief.' });

const server = setupServer();
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

/** Every request the handler sent to OpenAI's Conversations API, as `METHOD path`. */
let calls: string[];
let contexts: ConversationContext[];
let feedback: ChatFeedbackReport[];

const gateway: ModelGateway = {
  deleteFiles: async () => {},
  transcribe: async () => ({ text: '', seconds: 0 }),
  uploadFile: async () => 'file-1',
  diagnose: async () => [],
  runTurn: async (request) => {
    // An item turn starts by reading what it replays.
    contexts.push(await request.conversations.context(request.conversationId));
    request.emit({ type: 'text.delta', messageId: request.messageId, delta: 'Welcome back.' });
    return {
      reason: 'completed',
      usage: {
        inputTokens: 1,
        cachedInputTokens: 0,
        cacheWriteTokens: 0,
        outputTokens: 1,
        reasoningTokens: 0,
      },
    };
  },
};

/**
 * `conv_old` at OpenAI, made before the move by `VISITOR`, until it is deleted there. With
 * `holdFirstList`, the first listing of its items answers once that settles, with the items as
 * they were when it was asked.
 */
function serveOld(options: { readonly holdFirstList?: Promise<void> } = {}): void {
  let deleted = false;
  let lists = 0;
  const missing = () =>
    HttpResponse.json(
      {
        error: {
          message: "Conversation with id 'conv_old' not found.",
          type: 'invalid_request_error',
        },
      },
      { status: 404 },
    );
  server.use(
    http.all(`${OPENAI_TEST_BASE_URL}/conversations/*`, ({ request }) => {
      calls.push(`${request.method} ${new URL(request.url).pathname}`);
      return undefined;
    }),
    http.get(`${OPENAI_TEST_BASE_URL}/conversations/conv_old`, () =>
      deleted
        ? missing()
        : HttpResponse.json({
            id: 'conv_old',
            object: 'conversation',
            created_at: 1_765_000_000,
            metadata: { askdare_bot: 'support', askdare_owner: `visitor:${VISITOR}` },
          }),
    ),
    http.get(`${OPENAI_TEST_BASE_URL}/conversations/conv_old/items`, async () => {
      lists += 1;
      const held = lists === 1 ? options.holdFirstList : undefined;
      const response = deleted
        ? missing()
        : HttpResponse.json({
            object: 'list',
            data: [
              {
                id: 'msg_answer',
                type: 'message',
                role: 'assistant',
                status: 'completed',
                content: [
                  {
                    type: 'output_text',
                    text: 'It shipped on Monday.',
                    annotations: [],
                    logprobs: [],
                  },
                ],
              },
              {
                id: 'msg_question',
                type: 'message',
                role: 'user',
                status: 'completed',
                content: [{ type: 'input_text', text: SECRET_TEXT }],
              },
            ],
            first_id: 'msg_answer',
            last_id: 'msg_question',
            has_more: false,
          });
      await held;
      return response;
    }),
    http.delete(`${OPENAI_TEST_BASE_URL}/conversations/conv_old`, () => {
      deleted = true;
      return HttpResponse.json({ id: 'conv_old', object: 'conversation.deleted', deleted: true });
    }),
  );
}

let to: ConversationStore;
let handlers: ReturnType<typeof createChatHandler>;

beforeEach(() => {
  calls = [];
  contexts = [];
  feedback = [];
  pending.length = 0;
  mocks.createOpenAIGateway.mockReset();
  mocks.createOpenAIGateway.mockReturnValue(gateway);
  vi.stubEnv('NODE_ENV', 'test');
  vi.stubEnv('CHAT_SECRET', SECRET);
  vi.stubEnv('CHAT_SECRET_PREVIOUS', '');
  vi.stubEnv('IDENTITY_SECRET', '');
  vi.stubEnv('ASKDARE_DISABLED', '');
  vi.stubEnv('OPENAI_API_KEY', 'sk-test-env-key');
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  to = memoryConversations();
  handlers = createChatHandler({
    bots: [bot],
    conversations: importOnReturn({
      from: openaiConversations({ apiKey: 'sk-test', baseURL: OPENAI_TEST_BASE_URL }),
      to,
    }),
    onFeedback: (report) => {
      feedback.push(report);
    },
  });
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

/** The headers and body of a request with handles issued before the move. */
async function handles(visitorId: string, conversationId = 'conv_old') {
  const service = await tokens();
  return {
    authorization: `Bearer ${(await service.issueAccess('support', visitorId)).token}`,
    resumeToken: (await service.issueResume('support', { visitorId, conversationId })).token,
    feedback: (
      await service.issueFeedback('support', { visitorId, conversationId, itemId: 'msg_answer' })
    ).token,
  };
}

async function history(visitorId: string, conversationId = 'conv_old'): Promise<Response> {
  const { authorization, resumeToken } = await handles(visitorId, conversationId);
  return handlers.POST(post('/history', { botId: 'support', resumeToken }, { authorization }));
}

const errorCode = async (response: Response): Promise<string> =>
  ((await response.json()) as { error: { code: string } }).error.code;

describe('a conversation moved from OpenAI on return (ADR-0051)', () => {
  it('keeps the handles issued before the move, and reads OpenAI only until the copy exists', async () => {
    serveOld();
    const first = await history(VISITOR);
    expect(first.status).toBe(200);
    expect(JSON.stringify(await first.json())).toContain('It shipped on Monday.');
    expect(await to.info('conv_old')).toMatchObject({
      id: 'conv_old',
      botId: 'support',
      owner: `visitor:${VISITOR}`,
      version: 2,
    });
    expect(calls.length).toBeGreaterThan(0);

    calls = [];
    const again = await history(VISITOR);
    expect(again.status).toBe(200);
    expect(JSON.stringify(await again.json())).toContain(SECRET_TEXT);

    const { authorization, resumeToken, feedback: rating } = await handles(VISITOR);
    const turn = await handlers.POST(
      post('/messages', { botId: 'support', text: 'Back again', resumeToken }, { authorization }),
    );
    expect((await events(turn)).some((event) => event.type === 'text.delta')).toBe(true);
    expect(contexts).toEqual([
      expect.objectContaining({
        kind: 'items',
        version: 2,
        items: [
          expect.objectContaining({ id: 'msg_question', seq: 1, at: 0 }),
          expect.objectContaining({ id: 'msg_answer', seq: 2, at: 0 }),
        ],
      }),
    ]);

    const rated = await handlers.POST(
      post('/feedback', { botId: 'support', feedback: rating, rating: 'up' }, { authorization }),
    );
    expect(rated.status).toBe(204);
    await settle();
    expect(feedback).toEqual([
      expect.objectContaining({ conversationId: 'conv_old', itemId: 'msg_answer', rating: 'up' }),
    ]);
    expect(calls).toEqual([]);
  });

  it("refuses another visitor's handle as not found, before the move and after it", async () => {
    serveOld();
    const before = await history(OTHER_VISITOR);
    expect(before.status).toBe(404);
    expect(await errorCode(before)).toBe('not_found');
    expect((await history(VISITOR)).status).toBe(200);
    const after = await history(OTHER_VISITOR);
    expect(after.status).toBe(404);
    expect(await errorCode(after)).toBe('not_found');
  });

  it('deletes the conversation at both places, so an old handle never brings it back', async () => {
    serveOld();
    expect((await history(VISITOR)).status).toBe(200);
    const { authorization, resumeToken } = await handles(VISITOR);
    const deleted = await handlers.DELETE(
      post('/conversation', { botId: 'support', resumeToken }, { authorization }, 'DELETE'),
    );
    expect(deleted.status).toBe(204);
    expect(calls).toContain('DELETE /v1/conversations/conv_old');
    expect(await to.info('conv_old')).toBeUndefined();

    const later = await history(VISITOR);
    expect(later.status).toBe(404);
    expect(await errorCode(later)).toBe('not_found');
    expect(await to.info('conv_old')).toBeUndefined();
  });

  it('deletes the copy when the visitor deletes the conversation during its first history load', async () => {
    let release: () => void = () => {};
    serveOld({
      holdFirstList: new Promise<void>((resolve) => {
        release = resolve;
      }),
    });
    const loading = history(VISITOR);
    await vi.waitFor(() => expect(calls).toContain('GET /v1/conversations/conv_old/items'));
    // "Start a new conversation" before the history arrived: there is no copy to delete yet.
    const { authorization, resumeToken } = await handles(VISITOR);
    const deleted = await handlers.DELETE(
      post('/conversation', { botId: 'support', resumeToken }, { authorization }, 'DELETE'),
    );
    expect(deleted.status).toBe(204);
    expect(await to.info('conv_old')).toBeUndefined();

    release();
    const loaded = await loading;
    expect(loaded.status).toBe(404);
    expect(await errorCode(loaded)).toBe('not_found');
    expect(await to.info('conv_old')).toBeUndefined();
  });

  it('answers an outage at OpenAI with upstream_error, never an empty conversation', async () => {
    server.use(
      http.all(`${OPENAI_TEST_BASE_URL}/conversations/*`, () =>
        HttpResponse.json(
          { error: { message: 'The server had an error.', type: 'server_error' } },
          { status: 500, headers: { 'retry-after-ms': '0' } },
        ),
      ),
    );
    const response = await history(VISITOR, 'conv_down');
    expect(response.status).toBe(502);
    expect(await errorCode(response)).toBe('upstream_error');
    expect(await to.info('conv_down')).toBeUndefined();
  });
});
