import { afterEach, beforeEach, describe, expect, it, type MockInstance, vi } from 'vitest';
import { memoryAdminStore } from '../admin/memory';
import { defineBot } from '../bot/define-bot';
import { memoryConversations } from '../conversations/memory';
import { withHistory } from '../conversations/provider-history';
import { fakeConversations } from '../conversations/testing/fake-store';
import { AskdareError } from '../errors';
import { memoryFiles } from '../files/memory';
import type { ModelGateway, TurnRequest } from '../gateway';
import { memoryStore } from '../limits/store';
import { openRouter } from '../openai/profiles/open-router';
import type { ProtocolEvent } from '../protocol/events';
import { decodeEvent, SseParser } from '../protocol/sse';
import { memoryTurnLog } from '../resume/memory-turn-log';
import { TROUBLESHOOTING } from '../server/explain';
import { resolveTimes } from '../times/options';
import type { ChatErrorReport, ChatHandlerAdminConsoleOptions } from './create-chat-handler';
import { createChatHandler } from './create-chat-handler';

const mocks = vi.hoisted(() => ({
  /** Work handed to Next's `after()`, so a test can wait for the hooks to finish. */
  pending: [] as Promise<unknown>[],
  createOpenAIGateway: vi.fn(),
  openaiConversations: vi.fn(),
}));

vi.mock('next/server.js', () => ({
  after: (work: Promise<unknown>) => {
    mocks.pending.push(work);
  },
}));

// The narrowest seam: the factory builds the gateway from the API key; the rest is real.
vi.mock('../openai/gateway', () => ({ createOpenAIGateway: mocks.createOpenAIGateway }));
vi.mock('../openai/conversations', () => ({ openaiConversations: mocks.openaiConversations }));

const APP = 'https://app.example.com';
const BASE = `${APP}/api/chat`;
const SECRET = 'Y3JlYXRlLWNoYXQtaGFuZGxlci1zZWNyZXQtMTIzNDU2';
const OTHER_SECRET = 'b3RoZXItY2hhdC1oYW5kbGVyLXNlY3JldC05ODc2NTQz';
/** What a visitor typed, which a 400 from OpenAI can quote back. */
const VISITOR_TEXT = 'my private question about my medical history';

const bot = defineBot({ id: 'support', model: 'test-model', instructions: 'Be brief.' });

const turns: TurnRequest[] = [];
let runTurn: ModelGateway['runTurn'];

const gateway: ModelGateway = {
  deleteFiles: async () => {},
  transcribe: async () => ({ text: '', seconds: 0 }),
  uploadFile: async () => 'file-1',
  diagnose: async () => [],
  runTurn: (request) => runTurn(request),
};

const completed: ModelGateway['runTurn'] = async (request) => {
  turns.push(request);
  request.emit({ type: 'text.delta', messageId: request.messageId, delta: 'Hello!' });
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
};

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

async function events(response: Response): Promise<ProtocolEvent[]> {
  return new SseParser().push(await response.text()).flatMap((raw) => {
    const result = decodeEvent(raw);
    return result.ok ? [result.event] : [];
  });
}

async function accessToken(handle: (request: Request) => Promise<Response>): Promise<string> {
  const response = await handle(post('/session', { botId: 'support' }));
  expect(response.status).toBe(200);
  return ((await response.json()) as { accessToken: string }).accessToken;
}

async function chat(
  handle: (request: Request) => Promise<Response>,
  token: string,
): Promise<ProtocolEvent[]> {
  const response = await handle(
    post('/messages', { botId: 'support', text: 'Hi' }, { authorization: `Bearer ${token}` }),
  );
  return events(response);
}

/** Waits for everything handed to `after()`, including work queued while waiting. */
async function settle(): Promise<void> {
  while (mocks.pending.length > 0) {
    await Promise.allSettled(mocks.pending.splice(0));
  }
}

let errorLog: MockInstance<typeof console.error>;
let warnLog: MockInstance<typeof console.warn>;

beforeEach(() => {
  turns.length = 0;
  mocks.pending.length = 0;
  runTurn = completed;
  mocks.createOpenAIGateway.mockReset();
  mocks.createOpenAIGateway.mockReturnValue(gateway);
  mocks.openaiConversations.mockReset();
  mocks.openaiConversations.mockImplementation(() => fakeConversations({ id: 'conv_1' }));
  vi.stubEnv('NODE_ENV', 'test');
  vi.stubEnv('CHAT_SECRET', SECRET);
  vi.stubEnv('CHAT_SECRET_PREVIOUS', '');
  vi.stubEnv('OPENAI_API_KEY', 'sk-test-env-key');
  vi.stubEnv('IDENTITY_SECRET', '');
  vi.stubEnv('ASKDARE_DISABLED', '');
  errorLog = vi.spyOn(console, 'error').mockImplementation(() => {});
  warnLog = vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('createChatHandler setup', () => {
  it('needs no secrets until the first request, so importing the route never fails', () => {
    vi.stubEnv('CHAT_SECRET', '');
    vi.stubEnv('OPENAI_API_KEY', '');
    expect(() => createChatHandler({ bots: [bot] })).not.toThrow();
    expect(mocks.createOpenAIGateway).not.toHaveBeenCalled();
  });

  it('serves every method from one handler', () => {
    const handlers = createChatHandler({ bots: [bot] });
    expect(handlers.GET).toBe(handlers.POST);
    expect(handlers.DELETE).toBe(handlers.POST);
  });

  it('rejects a duplicate bot id', () => {
    expect(() =>
      createChatHandler({
        bots: [bot, defineBot({ id: 'other', model: 'test-model', instructions: 'Hi.' }), bot],
      }),
    ).toThrow('[askdare] Duplicate bot id "support".');
  });

  it('rejects an empty bot list', () => {
    expect(() => createChatHandler({ bots: [] })).toThrow('[askdare] Define at least one bot.');
  });

  it('rejects a basePath that is not a route path', () => {
    expect(() => createChatHandler({ bots: [bot], basePath: 'api/chat' })).toThrow(TypeError);
    expect(() => createChatHandler({ bots: [bot], basePath: '/api/chat/' })).toThrow(TypeError);
  });

  it('serves a custom basePath', async () => {
    const { GET } = createChatHandler({ bots: [bot], basePath: '/support/chat' });
    const response = await GET(new Request(`${APP}/support/chat/widget.js`));
    expect(response.status).toBe(200);
  });
});

describe('in-memory store warning', () => {
  it('warns in production that the default store is per instance', () => {
    vi.stubEnv('NODE_ENV', 'production');
    createChatHandler({ bots: [bot] });
    expect(warnLog).toHaveBeenCalledOnce();
    expect(String(warnLog.mock.calls[0]?.[0])).toContain('shared store');
  });

  it('stays quiet in production with a shared store', () => {
    vi.stubEnv('NODE_ENV', 'production');
    createChatHandler({ bots: [bot], limits: { store: { ...memoryStore(), shared: true } } });
    expect(warnLog).not.toHaveBeenCalled();
  });

  it('stays quiet outside production', () => {
    vi.stubEnv('NODE_ENV', 'development');
    createChatHandler({ bots: [bot] });
    expect(warnLog).not.toHaveBeenCalled();
  });
});

describe('limits.compactAt', () => {
  const compacting = defineBot({
    id: 'support',
    model: 'test-model',
    instructions: 'Be brief.',
    limits: { compactAt: 40_000 },
  });

  it('warns at startup that conversations kept at OpenAI never compact', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    createChatHandler({ bots: [compacting] });
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('sets limits.compactAt'));
    warn.mockRestore();
  });

  it('stays quiet with a store that keeps the items', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    createChatHandler({ bots: [compacting], conversations: memoryConversations() });
    expect(warn).not.toHaveBeenCalledWith(expect.stringContaining('compactAt'));
    warn.mockRestore();
  });
});

describe('limits.requireSharedStore', () => {
  it('refuses to start with the in-memory store, or another store that is not shared', () => {
    expect(() => createChatHandler({ bots: [bot], limits: { requireSharedStore: true } })).toThrow(
      /requireSharedStore.*not shared/,
    );
    expect(() =>
      createChatHandler({
        bots: [bot],
        limits: { requireSharedStore: true, store: memoryStore() },
      }),
    ).toThrow(TypeError);
  });

  it('starts with a shared store, without the warning', () => {
    vi.stubEnv('NODE_ENV', 'production');
    const handlers = createChatHandler({
      bots: [bot],
      limits: { requireSharedStore: true, store: { ...memoryStore(), shared: true } },
    });
    expect(handlers.POST).toBeTypeOf('function');
    expect(warnLog).not.toHaveBeenCalled();
  });

  it('is off by default and when false: the in-memory store still runs, with the warning', () => {
    vi.stubEnv('NODE_ENV', 'production');
    expect(() => createChatHandler({ bots: [bot] })).not.toThrow();
    expect(() =>
      createChatHandler({ bots: [bot], limits: { requireSharedStore: false } }),
    ).not.toThrow();
    expect(warnLog).toHaveBeenCalledTimes(2);
  });
});

describe('resume', () => {
  const resume = async (
    handle: (request: Request) => Promise<Response>,
    token: string,
    seen: readonly ProtocolEvent[],
  ): Promise<Response> => {
    const created = seen.find((event) => event.type === 'conversation.created');
    const started = seen.find((event) => event.type === 'message.start');
    return handle(
      post(
        '/resume',
        {
          botId: 'support',
          resumeToken: created?.type === 'conversation.created' ? created.resumeToken : '',
          messageId: started?.type === 'message.start' ? started.messageId : '',
          after: 0,
        },
        { authorization: `Bearer ${token}` },
      ),
    );
  };

  it('keeps turns in memory by default, so an answer can be resumed', async () => {
    const { POST } = createChatHandler({ bots: [bot] });
    const token = await accessToken(POST);
    const seen = await chat(POST, token);
    await settle();
    const response = await resume(POST, token, seen);
    expect(response.status).toBe(200);
    // The same events, with a handle issued for the resuming session in place of the logged one.
    const withoutHandle = (list: readonly ProtocolEvent[]) =>
      list.map((event) =>
        event.type === 'conversation.created' ? { ...event, resumeToken: '' } : event,
      );
    expect(withoutHandle(await events(response))).toEqual(withoutHandle(seen));
  });

  it('writes turns to the log it is given', async () => {
    const log = memoryTurnLog();
    const { POST } = createChatHandler({ bots: [bot], resume: { log } });
    const seen = await chat(POST, await accessToken(POST));
    await settle();
    expect(log.turns).toBe(1);
    expect(log.events).toBe(seen.length);
  });
});

describe('secret resolution', () => {
  it('reads CHAT_SECRET from the environment', async () => {
    const { POST } = createChatHandler({ bots: [bot] });
    expect(await accessToken(POST)).toEqual(expect.any(String));
  });

  it('prefers the secret option over the environment', async () => {
    vi.stubEnv('CHAT_SECRET', '');
    const { POST } = createChatHandler({ bots: [bot], secret: SECRET });
    expect(await accessToken(POST)).toEqual(expect.any(String));
  });

  it('reports a missing CHAT_SECRET as bot_unavailable with a fix', async () => {
    vi.stubEnv('CHAT_SECRET', '');
    const reports: ChatErrorReport[] = [];
    const { POST } = createChatHandler({
      bots: [bot],
      onError: (report) => void reports.push(report),
    });
    const response = await POST(post('/session', { botId: 'support' }));
    await settle();
    expect(response.status).toBe(503);
    expect(reports).toEqual([
      expect.objectContaining({
        code: 'bot_unavailable',
        message: expect.stringContaining('CHAT_SECRET is not set'),
      }),
    ]);
  });

  it('reports a weak CHAT_SECRET as a setup error and retries on the next request', async () => {
    vi.stubEnv('CHAT_SECRET', 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa');
    const reports: ChatErrorReport[] = [];
    const { POST } = createChatHandler({
      bots: [bot],
      onError: (report) => void reports.push(report),
    });
    const response = await POST(post('/session', { botId: 'support' }));
    await settle();
    expect(response.status).toBe(503);
    expect(reports).toHaveLength(1);
    expect(reports[0]?.code).toBe('bot_unavailable');
    expect(reports[0]?.message).toContain('CHAT_SECRET must be at least');
    expect(reports[0]?.cause).toBeInstanceOf(TypeError);

    // The failed token service is not cached: fixing the env takes effect without a restart.
    vi.stubEnv('CHAT_SECRET', SECRET);
    expect(await accessToken(POST)).toEqual(expect.any(String));
  });

  it('accepts tokens signed with a secret listed in CHAT_SECRET_PREVIOUS', async () => {
    const before = createChatHandler({ bots: [bot], secret: OTHER_SECRET });
    const token = await accessToken(before.POST);

    const rotated = createChatHandler({ bots: [bot], previousSecrets: [OTHER_SECRET] });
    const accepted = await chat(rotated.POST, token);
    expect(accepted.at(-1)).toMatchObject({ type: 'message.end' });

    const withoutPrevious = createChatHandler({ bots: [bot] });
    const rejected = await withoutPrevious.POST(
      post('/messages', { botId: 'support', text: 'Hi' }, { authorization: `Bearer ${token}` }),
    );
    expect(rejected.status).toBe(401);
  });

  it('reads previous secrets from a comma-separated CHAT_SECRET_PREVIOUS', async () => {
    const before = createChatHandler({ bots: [bot], secret: OTHER_SECRET });
    const token = await accessToken(before.POST);

    vi.stubEnv('CHAT_SECRET_PREVIOUS', ` , ${OTHER_SECRET} ,`);
    const rotated = createChatHandler({ bots: [bot] });
    const accepted = await chat(rotated.POST, token);
    expect(accepted.at(-1)).toMatchObject({ type: 'message.end' });
  });

  it('keeps conversations at OpenAI by default, with the same key', async () => {
    createChatHandler({ bots: [bot] });
    expect(mocks.openaiConversations).toHaveBeenLastCalledWith({});
    createChatHandler({ bots: [bot], openaiApiKey: 'sk-test-option-key' });
    expect(mocks.openaiConversations).toHaveBeenLastCalledWith({ apiKey: 'sk-test-option-key' });
  });

  it('stores conversations in the given store', async () => {
    const conversations = fakeConversations({ id: 'conv_own' });
    const { POST } = createChatHandler({ bots: [bot], conversations });
    await chat(POST, await accessToken(POST));
    expect(conversations.created).toEqual([
      { botId: 'support', owner: expect.stringMatching(/^visitor:v_/) },
    ]);
    expect(turns.at(-1)?.conversationId).toBe('conv_own');
    expect(mocks.openaiConversations).not.toHaveBeenCalled();
  });

  it('accepts an item store, whose turns run statelessly', async () => {
    const conversations = memoryConversations();
    const { POST } = createChatHandler({ bots: [bot], conversations });
    await chat(POST, await accessToken(POST));
    expect(turns.at(-1)?.conversations).toBe(conversations);
    expect(mocks.openaiConversations).not.toHaveBeenCalled();
  });

  it('builds the gateway once, from OPENAI_API_KEY', async () => {
    const { POST } = createChatHandler({ bots: [bot] });
    const token = await accessToken(POST);
    await chat(POST, token);
    await chat(POST, token);
    expect(mocks.createOpenAIGateway).toHaveBeenCalledOnce();
    expect(mocks.createOpenAIGateway).toHaveBeenCalledWith({ apiKey: 'sk-test-env-key' });
    expect(turns).toHaveLength(2);
  });

  it('prefers the openaiApiKey option over the environment', async () => {
    const { POST } = createChatHandler({ bots: [bot], openaiApiKey: 'sk-test-option-key' });
    await chat(POST, await accessToken(POST));
    expect(mocks.createOpenAIGateway).toHaveBeenCalledWith({ apiKey: 'sk-test-option-key' });
  });

  it('reports a missing OPENAI_API_KEY as bot_unavailable', async () => {
    vi.stubEnv('OPENAI_API_KEY', '');
    const reports: ChatErrorReport[] = [];
    const { POST } = createChatHandler({
      bots: [bot],
      onError: (report) => void reports.push(report),
    });
    const token = await accessToken(POST);
    const response = await POST(
      post('/messages', { botId: 'support', text: 'Hi' }, { authorization: `Bearer ${token}` }),
    );
    await settle();
    expect(mocks.createOpenAIGateway).not.toHaveBeenCalled();
    expect(response.status).toBe(503);
    expect(reports).toContainEqual(
      expect.objectContaining({
        code: 'bot_unavailable',
        message: expect.stringContaining('OPENAI_API_KEY is not set'),
      }),
    );
  });

  it('reports a weak IDENTITY_SECRET as a setup error when a visitor identifies', async () => {
    vi.stubEnv('IDENTITY_SECRET', 'too-short');
    const reports: ChatErrorReport[] = [];
    const { POST } = createChatHandler({
      bots: [bot],
      onError: (report) => void reports.push(report),
    });
    const response = await POST(post('/session', { botId: 'support', identityToken: 'x.y.z' }));
    await settle();
    expect(response.status).toBe(503);
    expect(reports[0]).toMatchObject({ code: 'bot_unavailable' });
    expect(reports[0]?.cause).toBeInstanceOf(TypeError);
  });
});

describe('hook isolation', () => {
  it('finishes the turn when onUsage throws, and logs only the error name', async () => {
    const onUsage = vi.fn(() => {
      throw new Error(`leaked ${VISITOR_TEXT}`);
    });
    const { POST } = createChatHandler({ bots: [bot], onUsage });
    const stream = await chat(POST, await accessToken(POST));
    await settle();
    expect(stream.at(-1)).toMatchObject({ type: 'message.end', reason: 'completed' });
    expect(onUsage).toHaveBeenCalledOnce();
    const lines = errorLog.mock.calls.map((call) => call.join(' '));
    expect(lines).toContain('[askdare] the onUsage hook failed: Error');
    expect(lines.join('\n')).not.toContain(VISITOR_TEXT);
  });

  it('finishes the turn when an async onUsage rejects', async () => {
    const onUsage = vi.fn(async () => {
      throw new RangeError('nope');
    });
    const { POST } = createChatHandler({ bots: [bot], onUsage });
    const stream = await chat(POST, await accessToken(POST));
    await settle();
    expect(stream.at(-1)).toMatchObject({ type: 'message.end' });
    expect(errorLog).toHaveBeenCalledWith('[askdare] the onUsage hook failed: RangeError');
  });

  it('hands each finished turn to onTranscript, with the same visitor as onUsage', async () => {
    const onUsage = vi.fn();
    const onTranscript = vi.fn();
    const { POST } = createChatHandler({ bots: [bot], onUsage, onTranscript });
    const stream = await chat(POST, await accessToken(POST));
    await settle();
    expect(stream.at(-1)).toMatchObject({ type: 'message.end' });
    expect(onTranscript).toHaveBeenCalledExactlyOnceWith({
      bot: 'support',
      version: 'default',
      visitor: onUsage.mock.calls[0]?.[0].visitor,
      conversationId: 'conv_1',
      startedAt: onUsage.mock.calls[0]?.[0].startedAt,
      model: onUsage.mock.calls[0]?.[0].model,
      input: 'Hi',
      attachments: 0,
      answer: 'Hello!',
      ai: true,
      citations: [],
      reason: 'completed',
    });
  });

  it('reports a throwing onTranscript to onError by its name only', async () => {
    const reports: ChatErrorReport[] = [];
    const onTranscript = vi.fn(async () => {
      throw new Error(`could not store ${VISITOR_TEXT}`);
    });
    const { POST } = createChatHandler({
      bots: [bot],
      onTranscript,
      onError: (report) => void reports.push(report),
    });
    const stream = await chat(POST, await accessToken(POST));
    await settle();
    expect(stream.at(-1)).toMatchObject({ type: 'message.end', reason: 'completed' });
    expect(reports).toEqual([
      { code: 'internal_error', message: 'The onTranscript hook failed: Error.', cause: undefined },
    ]);
  });

  it('logs a throwing onTranscript without onError by its name only', async () => {
    const { POST } = createChatHandler({
      bots: [bot],
      onTranscript: () => {
        throw new Error(`could not store ${VISITOR_TEXT}`);
      },
    });
    const stream = await chat(POST, await accessToken(POST));
    await settle();
    expect(stream.at(-1)).toMatchObject({ type: 'message.end' });
    const lines = errorLog.mock.calls.map((call) => call.join(' '));
    expect(lines).toContain(
      `[askdare] internal_error: The onTranscript hook failed: Error. (see ${TROUBLESHOOTING})`,
    );
    expect(lines.join('\n')).not.toContain(VISITOR_TEXT);
  });

  it('answers the request when onError throws', async () => {
    vi.stubEnv('CHAT_SECRET', '');
    const onError = vi.fn(() => {
      throw new Error('monitoring is down');
    });
    const { POST } = createChatHandler({ bots: [bot], onError });
    const response = await POST(post('/session', { botId: 'support' }));
    await settle();
    expect(response.status).toBe(503);
    expect(onError).toHaveBeenCalledOnce();
    expect(errorLog).toHaveBeenCalledWith('[askdare] the onError hook failed: Error');
  });

  it('ends a failed turn with an error event when onError rejects', async () => {
    runTurn = async () => {
      throw new AskdareError('upstream_error');
    };
    const onError = vi.fn(async () => {
      throw new Error('monitoring is down');
    });
    const { POST } = createChatHandler({ bots: [bot], onError });
    const stream = await chat(POST, await accessToken(POST));
    await settle();
    expect(stream).toContainEqual(
      expect.objectContaining({ type: 'error', code: 'upstream_error' }),
    );
    expect(onError).toHaveBeenCalledWith(expect.objectContaining({ code: 'upstream_error' }));
    expect(errorLog).toHaveBeenCalledWith('[askdare] the onError hook failed: Error');
  });
});

describe('default error log', () => {
  it('logs the cleaned cause, not the raw one, when there is no onError', async () => {
    const cause = Object.assign(
      new Error(`400 Invalid value for 'input': "${VISITOR_TEXT}". Key sk-proj-abcdefghijkl`),
      { status: 400, requestId: 'req_123', body: { input: VISITOR_TEXT } },
    );
    runTurn = async () => {
      throw new AskdareError('upstream_error', { cause });
    };
    const { POST } = createChatHandler({ bots: [bot] });
    await chat(POST, await accessToken(POST));
    await settle();

    const call = errorLog.mock.calls.find((args) => String(args[0]).includes('upstream_error'));
    expect(call).toBeDefined();
    const [line, logged] = call ?? [];
    expect(String(line)).toMatch(/^\[askdare\] upstream_error: /);
    expect(String(line)).toContain(`(see ${TROUBLESHOOTING})`);
    expect(logged).not.toBe(cause);
    expect(logged).toBeInstanceOf(Error);
    const error = logged as Error & Record<string, unknown>;
    expect(error.message).not.toContain(VISITOR_TEXT);
    expect(error.message).not.toContain('abcdefghijkl');
    expect(error.message).toContain("'input'");
    expect(error['status']).toBe(400);
    expect(error['requestId']).toBe('req_123');
    expect(error['body']).toBeUndefined();
    expect(JSON.stringify(errorLog.mock.calls)).not.toContain(VISITOR_TEXT);
  });

  it('logs a setup problem with its explanation and the cleaned string cause', async () => {
    vi.stubEnv('CHAT_SECRET', '');
    const { POST } = createChatHandler({ bots: [bot] });
    await POST(post('/session', { botId: 'support' }));
    expect(errorLog).toHaveBeenCalledWith(
      expect.stringMatching(/^\[askdare\] bot_unavailable: CHAT_SECRET is not set\..*\(see /),
      'CHAT_SECRET is not configured.',
    );
  });

  it('logs one line when the error has no cause', async () => {
    runTurn = async () => {
      throw new AskdareError('upstream_error');
    };
    const { POST } = createChatHandler({ bots: [bot] });
    await chat(POST, await accessToken(POST));
    await settle();
    const call = errorLog.mock.calls.find((args) => String(args[0]).includes('upstream_error'));
    expect(call).toHaveLength(1);
  });
});

describe('the admin option', () => {
  const ADMIN = 'YWRtaW4tc2VjcmV0LWZvci1jcmVhdGUtY2hhdC1oYW5kbGVy';
  const signIn = (handlers: { POST: (request: Request) => Promise<Response> }, secret = ADMIN) =>
    handlers.POST(
      new Request(`${BASE}/admin/api/session`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: APP, host: 'app.example.com' },
        body: JSON.stringify({ secret }),
      }),
    );

  it('checks the console setup on first use, so a build without its secrets passes', async () => {
    vi.stubEnv('ADMIN_SECRET', '');
    const reports: ChatErrorReport[] = [];
    const handlers = createChatHandler({
      bots: [bot],
      conversations: memoryConversations(),
      admin: { console: {} },
      onError: (report) => {
        reports.push(report);
      },
    });
    const page = await handlers.GET(new Request(`${BASE}/admin`));
    expect(page.status).toBe(503);
    await Promise.all(mocks.pending);
    expect(reports[0]?.message).toContain('ADMIN_SECRET');
  });

  describe('files (ADR-0037)', () => {
    it('refuses a file store with OpenAI conversations, saying why', () => {
      mocks.openaiConversations.mockImplementation(() =>
        withHistory(fakeConversations({ id: 'conv_1' }), async () => ({ messages: [] })),
      );
      expect(() => createChatHandler({ bots: [bot], files: { store: memoryFiles() } })).toThrow(
        /keeps items[\s\S]*not eligible for Zero Data Retention/,
      );
    });

    it('takes a file store with a store that keeps items', () => {
      expect(() =>
        createChatHandler({
          bots: [bot],
          conversations: memoryConversations(),
          files: { store: memoryFiles(), retentionDays: 7 },
        }),
      ).not.toThrow();
    });

    it("refuses a retention or a cap that OpenAI's 50 MB per request can't hold", () => {
      const conversations = memoryConversations();
      const store = memoryFiles();
      expect(() =>
        createChatHandler({ bots: [bot], conversations, files: { store, retentionDays: 0 } }),
      ).toThrow(/retentionDays/);
      const big = defineBot({
        id: 'big',
        model: 'test-model',
        instructions: 'x',
        attachments: { maxBytes: 8_000_000, maxPerConversation: 8 },
      });
      expect(() => createChatHandler({ bots: [big], conversations, files: { store } })).toThrow(
        /50 MB/,
      );
      const small = defineBot({
        id: 'small',
        model: 'test-model',
        instructions: 'x',
        attachments: { maxPerConversation: 2 },
      });
      expect(() => createChatHandler({ bots: [small], conversations, files: { store } })).toThrow(
        /at least maxPerMessage/,
      );
      // Without a file store, the cap doesn't apply.
      expect(() => createChatHandler({ bots: [big], conversations })).not.toThrow();
    });
  });

  it('refuses options that need a store', () => {
    expect(() => createChatHandler({ bots: [bot], admin: { transcripts: true } })).toThrow(
      /needs admin.store/,
    );
    expect(() =>
      createChatHandler({
        bots: [bot],
        admin: { console: { allow: ['u'], dashboard: { script: '', style: '', handlers: {} } } },
      }),
    ).toThrow(/needs admin.store/);
    expect(() => createChatHandler({ bots: [bot], admin: { retentionDays: 0 } })).toThrow(
      /retentionDays/,
    );
  });

  it('checks ADMIN_SECRET at sign-in: long enough and different from the other secrets', async () => {
    const conversations = memoryConversations();
    for (const weak of ['too-short', SECRET]) {
      vi.stubEnv('ADMIN_SECRET', weak);
      const handlers = createChatHandler({ bots: [bot], conversations, admin: { console: {} } });
      const response = await signIn(handlers, weak);
      expect(response.status).toBe(503);
    }
    vi.stubEnv('ADMIN_SECRET', ADMIN);
    const handlers = createChatHandler({ bots: [bot], conversations, admin: { console: {} } });
    expect((await signIn(handlers)).status).toBe(200);
  });

  it('serves the built console only when it is on', async () => {
    vi.stubEnv('ADMIN_SECRET', ADMIN);
    const off = createChatHandler({ bots: [bot], conversations: memoryConversations() });
    expect((await off.GET(new Request(`${BASE}/admin`))).status).toBe(404);
    const on = createChatHandler({
      bots: [bot],
      conversations: memoryConversations(),
      admin: { console: {} },
    });
    const page = await on.GET(new Request(`${BASE}/admin`));
    const script = /src="(\/api\/chat\/admin\/console\.[0-9a-f]+\.js)"/.exec(
      await page.text(),
    )?.[1];
    expect(script).toBeDefined();
    const js = await on.GET(new Request(`${APP}${script}`));
    expect(js.status).toBe(200);
    expect((await js.text()).length).toBeGreaterThan(1000);
  });

  it('returns sweep() with the handlers', async () => {
    const handlers = createChatHandler({ bots: [bot], conversations: memoryConversations() });
    expect(await handlers.sweep()).toEqual({ conversations: 0, files: 0, records: 0, more: false });
  });
});

describe('the provider option (ADR-0042)', () => {
  const model = { 'vendor/model': {} };
  const orBot = defineBot({ id: 'support', model: 'vendor/model', instructions: 'Be brief.' });
  const conversations = memoryConversations();

  it('runs the bots on the provider, with its own key', async () => {
    const fetched = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async () =>
        Response.json({ error: { code: 401, message: 'User not found.' } }, { status: 401 }),
      );
    vi.stubEnv('OPENROUTER_API_KEY', 'sk-or-test');
    const reports: ChatErrorReport[] = [];
    const { POST } = createChatHandler({
      bots: [orBot],
      conversations,
      provider: openRouter({ models: model }),
      onError: (report) => void reports.push(report),
    });
    await chat(POST, await accessToken(POST));
    await settle();

    expect(mocks.createOpenAIGateway).not.toHaveBeenCalled();
    const [url, init] = fetched.mock.calls[0] ?? [];
    expect(String(url)).toBe('https://openrouter.ai/api/v1/responses');
    expect(new Headers(init?.headers).get('authorization')).toBe('Bearer sk-or-test');
    expect(reports).toContainEqual(
      expect.objectContaining({
        code: 'bot_unavailable',
        message: expect.stringContaining('OpenRouter rejected the API key'),
      }),
    );
    expect(warnLog).not.toHaveBeenCalled();
    fetched.mockRestore();
  });

  it('names OPENROUTER_API_KEY when it is missing', async () => {
    vi.stubEnv('OPENROUTER_API_KEY', '');
    const reports: ChatErrorReport[] = [];
    const { POST } = createChatHandler({
      bots: [orBot],
      conversations,
      provider: openRouter({ models: model }),
      onError: (report) => void reports.push(report),
    });
    await chat(POST, await accessToken(POST));
    await settle();
    expect(reports[0]?.message).toContain('OPENROUTER_API_KEY is not set');
  });

  it('warns once about a model without an entry', () => {
    createChatHandler({ bots: [orBot], conversations, provider: openRouter() });
    expect(warnLog).toHaveBeenCalledOnce();
    expect(String(warnLog.mock.calls[0])).toContain('"vendor/model" isn\'t in');
  });

  it('refuses at startup what the provider cannot run', () => {
    const provider = openRouter({ models: model });
    expect(() => createChatHandler({ bots: [orBot], provider })).toThrow(/conversation store/);
    expect(() =>
      createChatHandler({ bots: [orBot], conversations, provider, openaiApiKey: 'sk-test' }),
    ).toThrow(/openaiApiKey and provider/);
    expect(() =>
      createChatHandler({
        bots: [orBot],
        conversations,
        provider,
        eval: { grader: { model: 'vendor/model' } },
      }),
    ).toThrow(/structuredOutputs/);
    expect(() =>
      createChatHandler({ bots: [orBot], conversations, provider: 'openrouter' as never }),
    ).toThrow(/openRouter\(\)/);
  });
});

describe('admin.console.live (ADR-0055)', () => {
  const liveBot = defineBot({
    id: 'support',
    model: 'test-model',
    instructions: 'Be brief.',
    handoff: { live: true },
  });

  it('is checked when the route loads, naming the option', () => {
    const conversations = memoryConversations();
    const load = (live: unknown) => () =>
      createChatHandler({
        bots: [liveBot],
        conversations,
        admin: { store: memoryAdminStore(), console: { live: live as boolean } },
      });
    const refused: [unknown, string][] = [
      [{ role: 'viewer' }, 'admin.console.live.role'],
      [{ notify: 'email' }, 'admin.console.live.notify'],
      [{ url: 'http://console.example.com/admin' }, 'admin.console.live.url'],
      [{ offer: 'sometimes' }, 'admin.console.live.offer'],
      [{ checkSeconds: 2 }, 'admin.console.live.checkSeconds'],
      [{ sessionHours: 25 }, 'admin.console.live.sessionHours'],
      [{ onAction: 1 }, 'admin.console.live.onAction'],
      [{ checkSecond: 5 }, 'admin.console.live.checkSecond'],
    ];
    for (const [value, option] of refused) {
      expect(load(value), option).toThrow(TypeError);
      expect(load(value), option).toThrow(option);
    }
    expect(load(true)).not.toThrow();
    expect(
      load({ url: 'https://console.example.com/admin', checkSeconds: 3, sessionHours: false }),
    ).not.toThrow();
  });

  it('needs admin.store, with the list of live chats', () => {
    const conversations = memoryConversations();
    expect(() =>
      createChatHandler({ bots: [liveBot], conversations, admin: { console: { live: true } } }),
    ).toThrow(/admin\.console\.live needs admin\.store/);
    expect(() =>
      createChatHandler({
        bots: [liveBot],
        conversations,
        admin: {
          store: { ...memoryAdminStore(), liveChats: undefined },
          console: { live: true },
        },
      }),
    ).toThrow(/liveChats/);
  });

  it('starts a live bot without a liveChannel only with the option', () => {
    const conversations = memoryConversations();
    expect(() => createChatHandler({ bots: [liveBot], conversations })).toThrow(
      /liveChannel[\s\S]*admin\.console\.live/,
    );
    expect(() =>
      createChatHandler({
        bots: [liveBot],
        conversations,
        admin: { store: memoryAdminStore(), console: { live: true } },
      }),
    ).not.toThrow();
    expect(warnLog).not.toHaveBeenCalled();
  });
});

describe('admin.console.times (ADR-0058)', () => {
  const timesBot = defineBot({ id: 'support', model: 'test-model', instructions: 'Be brief.' });

  it('is checked when the route loads, naming the option and the key', () => {
    const conversations = memoryConversations();
    const load = (times: unknown) => () =>
      createChatHandler({
        bots: [timesBot],
        conversations,
        admin: { console: { times: times as boolean } },
      });
    const refused: [unknown, string][] = [
      [{ format: 'short' }, 'admin.console.times.format is not an option'],
      [null, 'admin.console.times must be'],
      [{ groupMinutes: 0 }, 'admin.console.times.groupMinutes'],
      [{ groupMinutes: 61 }, 'admin.console.times.groupMinutes'],
      [{ groupMinutes: 2.5 }, 'admin.console.times.groupMinutes'],
      [{ show: 'some' }, 'admin.console.times.show'],
      [{ messages: 'every' }, 'admin.console.times.messages'],
      [{ clock: '36h' }, 'admin.console.times.clock'],
      [{ days: 'yes' }, 'admin.console.times.days'],
      [{ days: null }, 'admin.console.times.days'],
    ];
    for (const [value, message] of refused) {
      expect(load(value), message).toThrow(TypeError);
      expect(load(value), message).toThrow(message);
    }
    for (const value of [
      undefined,
      true,
      false,
      'live',
      'all',
      { groupMinutes: 1 },
      { groupMinutes: 60 },
      { show: true, messages: 'hover', days: false, clock: '24h' },
    ]) {
      expect(load(value), JSON.stringify(value)).not.toThrow();
    }
  });

  it('reaches the page with the sign-in answer, every key resolved', async () => {
    const secret = 'YWRtaW4tc2VjcmV0LWZvci1jcmVhdGUtY2hhdC1oYW5kbGVy';
    vi.stubEnv('ADMIN_SECRET', secret);
    const answered = async (console: ChatHandlerAdminConsoleOptions): Promise<unknown> => {
      const handlers = createChatHandler({
        bots: [timesBot],
        conversations: memoryConversations(),
        admin: { console },
      });
      const headers = { 'content-type': 'application/json', origin: APP, host: 'app.example.com' };
      const response = await handlers.POST(
        new Request(`${BASE}/admin/api/session`, {
          method: 'POST',
          headers,
          body: JSON.stringify({ secret }),
        }),
      );
      return ((await response.json()) as { times?: unknown }).times;
    };
    expect(await answered({})).toEqual(resolveTimes(undefined, 'admin.console.times', 'all'));
    for (const times of [
      false,
      { show: 'live', messages: 'hover', days: false, clock: '24h', groupMinutes: 9 },
    ] as const) {
      expect(await answered({ times })).toEqual(resolveTimes(times, 'admin.console.times', 'all'));
    }
  });
});
