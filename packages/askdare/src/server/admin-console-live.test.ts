import { SignJWT } from 'jose';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AdminRole } from '../admin/dashboard';
import { memoryAdminStore } from '../admin/memory';
import type { AdminLiveChat, AdminStore } from '../admin/port';
import { createBot } from '../bot/define-bot';
import { storedLiveNote } from '../conversations/handoff-notes';
import { newItemId, visitorItem } from '../conversations/items';
import { memoryConversations } from '../conversations/memory';
import {
  type ConversationStore,
  type StoredItem,
  VersionConflictError,
} from '../conversations/port';
import type { ModelGateway, TurnRequest } from '../gateway';
import { personName } from '../handoff/live';
import { createLimits } from '../limits/limits';
import { memoryStore, type RateLimitStore } from '../limits/store';
import type { ProtocolEvent } from '../protocol/events';
import { decodeEvent, SseParser } from '../protocol/sse';
import { createIdentityVerifier } from '../security/identity';
import { createTokenService, type TokenService } from '../security/tokens';
import { memoryLiveChannel } from '../testing/memory-live-channel';
import { HANDOFF, handoffOutput } from '../tools/handoff';
import type { ConsoleAssets } from './admin-console';
import { adminWriter } from './admin-records';
import { type AdminAllow, hasRole } from './admin-roles';
import {
  type ChatConsoleAction,
  type ChatHandlerAdminConsoleLiveOptions,
  resolveConsoleLive,
} from './console-live';
import type { EmbedAssets } from './embed-page';
import { createRequestHandler, type RequestHandler } from './handler';

// The console's API for live chats (ADR-0055, decisions 3, 4 and 7): the handler with the memory
// stores and the admin console. A deploy is a second handler over the same stores and secrets,
// since each handler reads `allow` once.

const APP = 'https://app.example.com';
const BASE = `${APP}/api/chat`;
const CHAT_SECRET = 'bGl2ZS1jb25zb2xlLWFwaS10ZXN0cy1zZWNyZXQtMTIzNDU2';
const IDENTITY_SECRET = 'aWRlbnRpdHktbGl2ZS1jb25zb2xlLXRlc3RzLTk4NzY1NDMy';
const ADMIN_SECRET = 'YWRtaW4tc2VjcmV0LWxpdmUtY29uc29sZS10ZXN0cy0xMjM0';
/** Values that must never reach a log line, an error report or `onAction`. */
const REPLY_TEXT = 'reply-private-words-42';
const RAW_NAME = 'Anna <b>Kowalska</b>\nPM';
const PRIVATE_NAME = 'Kowalska';
/** `RAW_NAME` once the identity token is read and `personName` has cleaned it. */
const NAME = 'Anna b Kowalska b PM';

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
const consoleAssets: ConsoleAssets = {
  ADMIN_JS: '',
  ADMIN_CSS: '',
  ADMIN_JS_FILE: 'console.0123456789ab.js',
  ADMIN_CSS_FILE: 'console.ba9876543210.css',
  ADMIN_CHUNKS: {},
  ADMIN_PRELOAD_FILES: [],
};

const support = createBot({
  id: 'support',
  model: 'test-model',
  instructions: 'Help.',
  handoff: { live: { names: true } },
});
const sales = createBot({
  id: 'sales',
  model: 'test-model',
  instructions: 'Sell.',
  handoff: { live: true },
});
const docs = createBot({ id: 'docs', model: 'test-model', instructions: 'Read.' });
/** The bots with live chat, in the order of the configuration. */
const LIVE_BOTS = ['support', 'sales'];

const ALLOW = {
  viewer: 'viewer',
  reviewer: 'reviewer',
  developer: 'developer',
  owner: 'owner',
  'support-reviewer': { role: 'reviewer', bots: ['support'] },
  'support-reviewer-2': { role: 'reviewer', bots: ['support'] },
  'support-developer': { role: 'developer', bots: ['support'] },
  'docs-reviewer': { role: 'reviewer', bots: ['docs'] },
  'docs-developer': { role: 'developer', bots: ['docs'] },
} as const satisfies AdminAllow;
const ROLES: readonly AdminRole[] = ['viewer', 'reviewer', 'developer', 'owner'];

const usage = {
  inputTokens: 1,
  cachedInputTokens: 0,
  cacheWriteTokens: 0,
  outputTokens: 1,
  reasoningTokens: 0,
};

let script: (request: TurnRequest) => Promise<void>;

const gateway: ModelGateway = {
  deleteFiles: async () => {},
  transcribe: async () => ({ text: '', seconds: 0 }),
  uploadFile: async () => 'file-1',
  diagnose: async () => [],
  runTurn: async (request) => {
    const base = request.conversations;
    await base.append(request.conversationId, [visitorItem(request)]);
    await script(request);
    await base.append(request.conversationId, [
      {
        id: newItemId(),
        type: 'message',
        role: 'assistant',
        phase: 'final_answer',
        parts: [{ type: 'text', text: 'Answer.' }],
      },
    ]);
    request.emit({ type: 'text.delta', messageId: request.messageId, delta: 'Answer.' });
    return { reason: 'completed', usage };
  },
};

let clock: number;
let tokens: TokenService;
let conversations: ConversationStore;
let store: AdminStore;
let limitsStore: RateLimitStore;
let errors: string[];
let logged: string[];
let pending: Promise<unknown>[];
let heard: ChatConsoleAction[];
/** Every answer of the console's API, as text. */
let answers: string[];
let addresses = 0;
let replies = 0;

beforeEach(async () => {
  clock = Date.UTC(2026, 11, 28, 10);
  vi.spyOn(Date, 'now').mockImplementation(() => clock);
  tokens = await createTokenService({ secret: CHAT_SECRET });
  conversations = memoryConversations();
  store = memoryAdminStore();
  limitsStore = memoryStore();
  errors = [];
  logged = [];
  pending = [];
  heard = [];
  answers = [];
  script = async () => {};
  for (const method of ['error', 'warn', 'log', 'info'] as const) {
    vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
      logged.push(args.map(String).join(' '));
    });
  }
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

interface Options {
  /** `false`: no `admin.console.live`, and a live channel for the bots with live chat. */
  readonly live?: ChatHandlerAdminConsoleLiveOptions | false;
  readonly allow?: AdminAllow;
  readonly secret?: () => string | undefined;
  readonly conversations?: ConversationStore;
}

function makeHandler(options: Options = {}): RequestHandler {
  const onError = (error: { code: string; message: string }): void => {
    errors.push(`${error.code}: ${error.message}`);
  };
  const writer = adminWriter(store, { transcripts: false, retentionDays: 30, onError });
  const consoleLive =
    options.live === false
      ? undefined
      : resolveConsoleLive(
          {
            offer: 'always',
            onAction: (action: ChatConsoleAction) => {
              heard.push(action);
            },
            ...options.live,
          },
          { liveChannel: false },
        );
  return createRequestHandler({
    openaiFiles: () => gateway,
    bots: [support, sales, docs],
    basePath: '/api/chat',
    assets,
    gateway: () => gateway,
    conversations: options.conversations ?? conversations,
    tokens: async () => tokens,
    limits: createLimits({ store: limitsStore }),
    clientIp: (request) => request.headers.get('x-test-ip') ?? 'test',
    onError,
    identity: () => createIdentityVerifier({ secret: IDENTITY_SECRET, chatSecret: CHAT_SECRET }),
    waitUntil: (work) => pending.push(work),
    ...(consoleLive ? { consoleLive } : { liveChannel: memoryLiveChannel() }),
    admin: {
      retentionDays: 30,
      writer,
      console: {
        allow: options.allow ?? ALLOW,
        secret: options.secret ?? (() => ADMIN_SECRET),
        assets: async () => consoleAssets,
      },
    },
  });
}

function post(path: string, body: unknown, headers: Record<string, string> = {}): Request {
  return new Request(`${BASE}${path}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      origin: APP,
      host: 'app.example.com',
      ...headers,
    },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
}

/** An address of its own: sign-ins are limited per address. */
const nextIp = (): Record<string, string> => {
  addresses += 1;
  return { 'x-test-ip': `10.9.${Math.floor(addresses / 250)}.${addresses % 250}` };
};

async function settled(): Promise<void> {
  while (pending.length > 0) await Promise.allSettled(pending.splice(0));
}

interface Visitor {
  readonly botId: string;
  readonly auth: Record<string, string>;
  readonly resumeToken: string;
  readonly conversationId: string;
}

async function converse(handler: RequestHandler, botId = 'support'): Promise<Visitor> {
  const ip = nextIp();
  const session = (await (await handler(post('/session', { botId }, ip))).json()) as {
    accessToken: string;
  };
  const auth = { authorization: `Bearer ${session.accessToken}`, ...ip };
  const text = await (await handler(post('/messages', { botId, text: 'Hi' }, auth))).text();
  const events = new SseParser().push(text).flatMap((raw): ProtocolEvent[] => {
    const result = decodeEvent(raw);
    return result.ok ? [result.event] : [];
  });
  const created = events.find((event) => event.type === 'conversation.created');
  if (created?.type !== 'conversation.created') throw new Error(text);
  await settled();
  const grant = await tokens.verifyResume(created.resumeToken, botId);
  return { botId, auth, resumeToken: created.resumeToken, conversationId: grant.conversationId };
}

/** The target of the conversation's newest state note. */
async function targetOf(conversationId: string): Promise<string> {
  const { items } = await conversations.page(conversationId, { limit: 500 });
  for (const item of items.toReversed()) {
    const note = storedLiveNote(item);
    if (note?.kind === 'state') return note.target ?? '';
  }
  return '';
}

/** A visitor whose chat waits for a person, opened with the button. */
async function waiting(handler: RequestHandler, botId = 'support') {
  const visitor = await converse(handler, botId);
  const response = await handler(
    post('/handoff', { botId, resumeToken: visitor.resumeToken }, visitor.auth),
  );
  expect(await response.json()).toEqual({ state: 'waiting' });
  await settled();
  return { ...visitor, target: await targetOf(visitor.conversationId) };
}

const entries = async (): Promise<readonly AdminLiveChat[]> =>
  (await store.liveChats?.list({ limit: 100 })) ?? [];

const identityToken = (sub: string, name?: string): Promise<string> => {
  const now = Math.floor(Date.now() / 1000);
  return new SignJWT(name === undefined ? {} : { name })
    .setProtectedHeader({ alg: 'HS256' })
    .setSubject(sub)
    .setAudience('askdare:admin')
    .setIssuedAt(now)
    .setExpirationTime(now + 300)
    .sign(new TextEncoder().encode(IDENTITY_SECRET));
};

interface SignedIn {
  readonly token: string;
  readonly answer: Record<string, unknown>;
}

async function signInWith(handler: RequestHandler, body: unknown): Promise<SignedIn> {
  const response = await handler(post('/admin/api/session', body, nextIp()));
  const answer = (await response.json()) as Record<string, unknown>;
  expect(response.status, JSON.stringify(answer)).toBe(200);
  return { token: String(answer['token']), answer };
}

const signInAs = async (handler: RequestHandler, sub: string, name?: string) =>
  signInWith(handler, { identity: await identityToken(sub, name) });
const signInSecret = (handler: RequestHandler) => signInWith(handler, { secret: ADMIN_SECRET });

// biome-ignore lint/suspicious/noExplicitAny: the answers' shapes are what these tests check
type Json = any;

async function ask(
  handler: RequestHandler,
  token: string,
  action: string,
  body: unknown,
): Promise<{ readonly status: number; readonly body: Json }> {
  const response = await handler(
    post(`/admin/api/${action}`, body, { authorization: `Bearer ${token}` }),
  );
  const text = await response.text();
  answers.push(text);
  return { status: response.status, body: text === '' ? undefined : JSON.parse(text) };
}

/** A reference to the conversation, sealed for the token's session as a list would seal it. */
async function referenceOf(token: string, conversationId: string): Promise<string> {
  const session = await tokens.verifyAdmin(token);
  return tokens.sealAdminReference(conversationId, session.session, session.expiresAt);
}

/** A reply with a fresh ID, as the page makes one. */
/** `setTimeout` and `AbortSignal.timeout` on the test's clock. */
function fakeTimeouts(): void {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => {
    const controller = new AbortController();
    setTimeout(
      () => controller.abort(new DOMException('The operation timed out.', 'TimeoutError')),
      ms,
    );
    return controller.signal;
  });
}

/** Never settles before `signal` aborts, as a store that hangs. */
const hangs = (signal: AbortSignal | undefined): Promise<never> =>
  new Promise((_, reject) => {
    signal?.addEventListener('abort', () => reject(signal.reason), { once: true });
  });

const replyBody = (reference: string, target: string, text = REPLY_TEXT) => {
  replies += 1;
  return { reference, target, id: `reply_${String(replies).padStart(12, '0')}`, text };
};

/** Each live action with a body it accepts. */
const validBodies = (
  reference: string,
  target: string,
): readonly (readonly [string, Record<string, unknown>])[] => [
  ['live', { chat: { reference, target } }],
  ['live-page', { reference, cursor: 'c'.repeat(40) }],
  ['live-reply', replyBody(reference, target)],
  ['live-end', { reference, target }],
  ['live-done', { reference, target }],
  ['live-attend', { taking: true }],
  ['renew', {}],
];

/**
 * Each live action with a body it refuses, each past one bound. The reference `r` opens nothing,
 * so a bound that went missing would answer `404` instead of `400`.
 */
const INVALID_BODIES: readonly (readonly [string, unknown])[] = [
  ['live', { chat: { reference: '', target: 't' } }],
  ['live', { chat: { reference: 'r'.repeat(4_097), target: 't' } }],
  ['live', { chat: { reference: 'r', target: '' } }],
  ['live', { chat: { reference: 'r', target: 't', after: '' } }],
  ['live', { chat: { reference: 'r', target: 't', after: 'a'.repeat(257) } }],
  ['live-page', { reference: 'r' }],
  ['live-page', { reference: 'r', cursor: '' }],
  ['live-page', { reference: 'r', cursor: 'c'.repeat(4_097) }],
  ['live-page', { reference: 'r'.repeat(4_097), cursor: 'c' }],
  ['live-reply', { reference: 'r', target: 't', id: 'short', text: 'Hi' }],
  ['live-reply', { reference: 'r', target: 't', id: 'i'.repeat(65), text: 'Hi' }],
  ['live-reply', { reference: 'r', target: '', id: 'i'.repeat(16), text: 'Hi' }],
  ['live-reply', { reference: 'r', target: 't', id: 'i'.repeat(16), text: 'x'.repeat(16_001) }],
  ['live-end', { reference: 'r', target: 't'.repeat(129) }],
  ['live-end', { reference: 'r'.repeat(4_097), target: 't' }],
  ['live-done', { target: 't' }],
  ['live-done', { reference: '', target: 't' }],
  ['live-attend', { taking: 'yes' }],
  ['renew', 'not json'],
];

describe('without admin.console.live', () => {
  it('answers 404 to every live action for every role, and signs in as in 0.9', async () => {
    const handler = makeHandler({ live: false });
    const id = await conversations.create({ botId: 'support', owner: 'visitor:v1' });
    const sessions = [
      ...(await Promise.all(ROLES.map((role) => signInAs(handler, role, RAW_NAME)))),
      await signInSecret(handler),
    ];
    for (const { token, answer } of sessions) {
      expect(Object.keys(answer)).toEqual([
        'token',
        'expiresAt',
        'role',
        'bots',
        'scoped',
        'store',
        'retentionDays',
        'dashboard',
        'times',
      ]);
      expect(await tokens.verifyAdmin(token)).not.toHaveProperty('name');
      const reference = await referenceOf(token, id);
      for (const [action, body] of validBodies(reference, 'console:abc')) {
        expect((await ask(handler, token, action, body)).status, action).toBe(404);
      }
    }
  });
});

describe.each(['reviewer', 'developer'] as const)('live actions with role %s', (liveRole) => {
  it('answer 404 exactly below the role, before reading the body', async () => {
    const handler = makeHandler({ live: { role: liveRole } });
    const chat = await waiting(handler);
    for (const role of ROLES) {
      const { token } = await signInAs(handler, role);
      const allowed = hasRole(role, liveRole);
      const reference = await referenceOf(token, chat.conversationId);
      for (const [action, body] of validBodies(reference, chat.target)) {
        const { status } = await ask(handler, token, action, body);
        if (allowed) expect(status, `${role} ${action}`).not.toBe(404);
        else expect(status, `${role} ${action}`).toBe(404);
      }
      for (const [action, body] of INVALID_BODIES) {
        const { status } = await ask(handler, token, action, body);
        expect(status, `${role} ${action}`).toBe(allowed ? 400 : 404);
      }
    }
  });

  it('answer 404 without a live bot in scope, and for a conversation of a bot outside it', async () => {
    const handler = makeHandler({ live: { role: liveRole } });
    const chat = await waiting(handler);
    const outside = await waiting(handler, 'sales');
    const docsOnly = await signInAs(handler, `docs-${liveRole}`);
    const reference = await referenceOf(docsOnly.token, chat.conversationId);
    for (const [action, body] of validBodies(reference, chat.target)) {
      expect((await ask(handler, docsOnly.token, action, body)).status, action).toBe(404);
    }
    const scoped = await signInAs(handler, `support-${liveRole}`);
    const foreign = await referenceOf(scoped.token, outside.conversationId);
    for (const [action, body] of validBodies(foreign, outside.target)) {
      if (action === 'live-attend' || action === 'renew') continue;
      expect((await ask(handler, scoped.token, action, body)).status, action).toBe(404);
    }
  });

  it("check the conversation's own bot, never a list entry's", async () => {
    const handler = makeHandler({ live: { role: liveRole } });
    const outside = await converse(handler, 'sales');
    const target = `console:${'f'.repeat(32)}`;
    // An entry that names a bot in scope, for another bot's conversation.
    await store.liveChats?.put({
      bot: 'support',
      conversationId: outside.conversationId,
      target,
      state: 'missed',
      openedAt: clock,
      activityAt: clock,
    });
    const { token } = await signInAs(handler, `support-${liveRole}`);
    const listed = (await ask(handler, token, 'live', {})).body.chats as { reference: string }[];
    expect(listed).toHaveLength(1);
    const reference = listed[0]?.reference ?? '';
    for (const [action, body] of [
      ['live', { chat: { reference, target } }],
      ['live-reply', replyBody(reference, target)],
      ['live-end', { reference, target }],
      ['live-done', { reference, target }],
    ] as const) {
      expect((await ask(handler, token, action, body)).status, action).toBe(404);
    }
    expect(await entries()).toHaveLength(1);
    expect(heard).toEqual([]);
  });
});

describe('the sign-in answer', () => {
  it("gives a user who may answer their live bots, the poll's pace, the session's end and the name", async () => {
    const handler = makeHandler();
    const startedAt = Math.floor(clock / 1000);
    const end = startedAt + 8 * 3600;
    expect((await signInAs(handler, 'reviewer', RAW_NAME)).answer['live']).toEqual({
      bots: LIVE_BOTS,
      checkSeconds: 5,
      endsAt: end,
      name: NAME,
    });
    expect((await signInAs(handler, 'support-reviewer')).answer['live']).toEqual({
      bots: ['support'],
      checkSeconds: 5,
      endsAt: end,
    });
    expect((await signInSecret(handler)).answer['live']).toEqual({
      bots: LIVE_BOTS,
      checkSeconds: 5,
      endsAt: end,
    });
    expect((await signInAs(handler, 'viewer', RAW_NAME)).answer).not.toHaveProperty('live');
    expect((await signInAs(handler, 'docs-reviewer')).answer).not.toHaveProperty('live');
    const strict = makeHandler({ live: { role: 'developer' } });
    expect((await signInAs(strict, 'reviewer')).answer).not.toHaveProperty('live');
  });

  it('has no end with sessionHours: false', async () => {
    const handler = makeHandler({ live: { sessionHours: false, checkSeconds: 10 } });
    expect((await signInAs(handler, 'reviewer')).answer['live']).toEqual({
      bots: LIVE_BOTS,
      checkSeconds: 10,
    });
  });
});

describe('the poll', () => {
  it("lists the scope's live chats by sealed reference, and no conversation ID", async () => {
    const handler = makeHandler();
    const chat = await waiting(handler);
    const outside = await waiting(handler, 'sales');
    const scoped = await signInAs(handler, 'support-reviewer');
    const listed = (await ask(handler, scoped.token, 'live', {})).body;
    expect(listed).toEqual({
      chats: [
        {
          reference: expect.any(String),
          target: chat.target,
          bot: 'support',
          state: 'waiting',
          openedAt: clock,
          activityAt: clock,
        },
      ],
    });
    const everyone = await signInAs(handler, 'reviewer');
    const all = (await ask(handler, everyone.token, 'live', {})).body.chats as { bot: string }[];
    expect(all.map((entry) => entry.bot).sort()).toEqual(['sales', 'support']);
    const opened = await ask(handler, scoped.token, 'live', {
      chat: { reference: listed.chats[0].reference, target: chat.target },
    });
    expect(opened.body.chat).toMatchObject({ state: 'waiting', reset: true });
    for (const text of answers) {
      expect(text).not.toContain(chat.conversationId);
      expect(text).not.toContain(outside.conversationId);
    }
  });

  it('answers within 10 seconds when the conversation store hangs, with the entry as it was', async () => {
    let hang = false;
    let started: () => void = () => {};
    const reading = new Promise<void>((resolve) => {
      started = resolve;
    });
    const hanging: ConversationStore = {
      ...conversations,
      info: (id, signal) => {
        if (!hang) return conversations.info(id, signal);
        started();
        return hangs(signal);
      },
    };
    const handler = makeHandler({ conversations: hanging });
    const chat = await waiting(handler);
    // Past the wait: the poll reads the chat again.
    clock += 30 * 60_000;
    const { token } = await signInAs(handler, 'reviewer');
    hang = true;
    fakeTimeouts();
    const poll = ask(handler, token, 'live', {});
    await reading;
    await vi.advanceTimersByTimeAsync(10_000);
    const { status, body } = await poll;
    expect(status).toBe(200);
    expect(body.chats).toEqual([
      expect.objectContaining({ target: chat.target, state: 'waiting' }),
    ]);
    expect(errors).toContain(
      "internal_error: A live chat on the console's list could not be read: TimeoutError.",
    );
  });

  it('gives up on an open chat that can’t be read after 10 seconds', async () => {
    let hang = false;
    const handler = makeHandler({
      conversations: {
        ...conversations,
        info: (id, signal) => (hang ? hangs(signal) : conversations.info(id, signal)),
      },
    });
    const chat = await waiting(handler);
    const { token } = await signInAs(handler, 'reviewer');
    const reference = await referenceOf(token, chat.conversationId);
    hang = true;
    fakeTimeouts();
    let status = 0;
    const poll = ask(handler, token, 'live', { chat: { reference, target: chat.target } }).then(
      (answer) => {
        status = answer.status;
      },
    );
    await vi.waitFor(() => expect(vi.getTimerCount()).toBeGreaterThan(0));
    await vi.advanceTimersByTimeAsync(9_000);
    expect(status).toBe(0);
    await vi.advanceTimersByTimeAsync(1_000);
    await poll;
    expect(status).toBeGreaterThanOrEqual(500);
  });

  it("answers the open chat's latest page, then what is new from the last message on", async () => {
    const handler = makeHandler();
    const visitor = await converse(handler);
    // More than a page of history before the chat.
    const older: StoredItem[] = [];
    for (let turn = 0; turn < 60; turn += 1) {
      older.push(
        {
          id: newItemId(),
          type: 'message',
          role: 'user',
          parts: [{ type: 'text', text: `Q${turn}` }],
        },
        {
          id: newItemId(),
          type: 'message',
          role: 'assistant',
          parts: [{ type: 'text', text: `A${turn}` }],
        },
      );
    }
    await conversations.append(visitor.conversationId, older);
    await handler(
      post('/handoff', { botId: 'support', resumeToken: visitor.resumeToken }, visitor.auth),
    );
    await settled();
    const target = await targetOf(visitor.conversationId);
    const { token } = await signInAs(handler, 'reviewer');
    const [entry] = (await ask(handler, token, 'live', {})).body.chats as { reference: string }[];
    const reference = entry?.reference ?? '';
    const open = async (after?: string) =>
      (
        await ask(handler, token, 'live', {
          chat: { reference, target, ...(after === undefined ? {} : { after }) },
        })
      ).body.chat;

    const first = await open();
    expect(first).toMatchObject({ state: 'waiting', reset: true, before: expect.any(String) });
    const last = first.messages.at(-1);
    expect(last).toMatchObject({ role: 'assistant', text: 'A59', notices: [{ state: 'waiting' }] });
    expect(await open(last.id)).toEqual({ state: 'waiting', messages: [last] });
    // Each message has the time the store wrote it (ADR-0058).
    const stored = clock;
    expect(first.messages.map((message: { at?: number }) => message.at)).toEqual(
      first.messages.map(() => stored),
    );

    // A person joins: the notice goes on the message before, which comes again with the reply.
    clock += 60_000;
    expect((await ask(handler, token, 'live-reply', replyBody(reference, target))).body).toEqual({
      outcome: 'stored',
    });
    const joined = await open(last.id);
    expect(joined.state).toBe('live');
    expect(joined).not.toHaveProperty('reset');
    expect(joined.messages.map((message: { id: string }) => message.id)).toEqual([
      last.id,
      expect.any(String),
    ]);
    expect(joined.messages[0].notices.map((notice: { state: string }) => notice.state)).toEqual([
      'waiting',
      'live',
    ]);
    expect(joined.messages[1]).toMatchObject({ role: 'assistant', author: 'person' });
    expect(joined.messages.map((message: { at?: number }) => message.at)).toEqual([stored, clock]);
    expect(await open('itm_unknown')).toMatchObject({
      state: 'live',
      reset: true,
      before: expect.any(String),
    });

    // The older page, from the cursor.
    const page = await ask(handler, token, 'live-page', { reference, cursor: first.before });
    expect(page.status).toBe(200);
    const shown = new Set(first.messages.map((message: { id: string }) => message.id));
    expect(page.body.messages.length).toBeGreaterThan(0);
    expect(page.body.messages.some((message: { id: string }) => shown.has(message.id))).toBe(false);
    expect(page.body.messages[0].text).toBe('Hi');
    expect(page.body.messages.map((message: { at?: number }) => message.at)).toEqual(
      page.body.messages.map(() => stored),
    );

    // Another conversation's cursor names a place in that one only.
    const foreign = await tokens.issueHistoryCursor('support', {
      conversationId: (await converse(handler)).conversationId,
      before: 'x',
      skip: 0,
    });
    expect(
      (await ask(handler, token, 'live-page', { reference, cursor: foreign.token })).status,
    ).toBe(400);

    await store.liveChats?.remove(visitor.conversationId, target);
    expect((await open(last.id)).state).toBe('ended');
    await conversations.delete(visitor.conversationId);
    expect(await open(last.id)).toEqual({ state: 'deleted', messages: [] });
    expect(
      (await ask(handler, token, 'live-page', { reference, cursor: first.before })).status,
    ).toBe(404);
  });

  it("marks the visitor's messages to the team, and the model's reason under its answer", async () => {
    script = async (request) => {
      const callId = 'call_live';
      const args = JSON.stringify({ reason: 'complaint', summary: 'Wants a refund.' });
      const result = await request.handoff?.run({ callId, arguments: args });
      await request.conversations.append(request.conversationId, [
        { id: newItemId(), type: 'call', callId, name: HANDOFF, arguments: args },
        {
          id: newItemId(),
          type: 'call_output',
          callId,
          output: handoffOutput(result?.state ?? 'failed'),
        },
      ]);
    };
    const handler = makeHandler();
    const visitor = await converse(handler);
    script = async () => {};
    const target = await targetOf(visitor.conversationId);
    const written = await handler(
      post(
        '/live',
        { botId: 'support', resumeToken: visitor.resumeToken, text: 'Are you there?' },
        visitor.auth,
      ),
    );
    expect(written.status).toBe(200);
    await settled();
    const { token } = await signInAs(handler, 'reviewer');
    const reference = await referenceOf(token, visitor.conversationId);
    const { chat } = (await ask(handler, token, 'live', { chat: { reference, target } })).body;
    expect(
      chat.messages.map(({ role, text, author, asked }: Record<string, unknown>) => ({
        role,
        text,
        author,
        asked,
      })),
    ).toEqual([
      { role: 'user', text: 'Hi', author: undefined, asked: undefined },
      {
        role: 'assistant',
        text: 'Answer.',
        author: undefined,
        asked: { reason: 'complaint', summary: 'Wants a refund.' },
      },
      { role: 'user', text: 'Are you there?', author: 'visitor', asked: undefined },
    ]);
    expect(chat.messages[1]).toMatchObject({ handoff: 'waiting' });

    // The visitor's own history carries neither.
    const history = await handler(
      post('/history', { botId: 'support', resumeToken: visitor.resumeToken }, visitor.auth),
    );
    expect(history.status).toBe(200);
    const text = await history.text();
    expect(text).toContain('Are you there?');
    for (const hidden of ['asked', 'toPerson', 'Wants a refund', '"author":"visitor"']) {
      expect(text).not.toContain(hidden);
    }
  });
});

describe('replies, ends and done', () => {
  /** The memory store, with an `info` that can lose the conversation and an append that conflicts. */
  function flaky() {
    const state = { vanish: false, reads: 0, conflict: false, infos: 0 };
    const store: ConversationStore = {
      ...conversations,
      info: async (id, signal) => {
        state.infos += 1;
        const info = await conversations.info(id, signal);
        if (!state.vanish) return info;
        state.reads += 1;
        // The console reads it, then the conversation goes before j2 reads it.
        return state.reads > 1 ? undefined : info;
      },
      append: async (id, items, options) => {
        if (state.conflict) {
          // Another writer, until the 10 seconds have passed.
          clock += 11_000;
          throw new VersionConflictError(0, 1);
        }
        return conversations.append(id, items, options);
      },
    };
    return { state, store };
  }

  it('answers each outcome of a reply and of an end', async () => {
    const { state, store: flakyStore } = flaky();
    const handler = makeHandler({ conversations: flakyStore });
    const chat = await waiting(handler);
    const { token } = await signInAs(handler, 'reviewer');
    const reference = await referenceOf(token, chat.conversationId);
    const reply = async () =>
      (await ask(handler, token, 'live-reply', replyBody(reference, chat.target))).body;
    const end = async (target = chat.target) =>
      (await ask(handler, token, 'live-end', { reference, target })).body;

    expect(await reply()).toEqual({ outcome: 'stored' });
    state.conflict = true;
    expect(await reply()).toEqual({ outcome: 'busy' });
    expect(await end()).toEqual({ outcome: 'busy' });
    state.conflict = false;
    state.vanish = true;
    expect(await reply()).toEqual({ outcome: 'deleted' });
    state.reads = 0;
    expect(await end()).toEqual({ outcome: 'deleted' });
    state.vanish = false;
    expect(await end()).toEqual({ outcome: 'ended' });
    expect(await reply()).toEqual({ outcome: 'ended' });
  });

  it('refuses a text over 16,000 characters before j2, and over 4,000 in j2', async () => {
    const { state, store: flakyStore } = flaky();
    const handler = makeHandler({ conversations: flakyStore });
    const chat = await waiting(handler);
    const { token } = await signInAs(handler, 'reviewer');
    const reference = await referenceOf(token, chat.conversationId);
    const reads = state.infos;
    const huge = await ask(handler, token, 'live-reply', {
      ...replyBody(reference, chat.target),
      text: 'x'.repeat(16_001),
    });
    expect(huge.status).toBe(400);
    expect(state.infos).toBe(reads);
    const long = await ask(handler, token, 'live-reply', {
      ...replyBody(reference, chat.target),
      text: 'x'.repeat(4_001),
    });
    expect(long.status).toBe(400);
    expect(long.body.error.message).toBe('A reply must be between 1 and 4000 characters.');
    expect(state.infos).toBe(reads + 1);
  });

  it('allows 60 replies a minute to one user, apart from another user', async () => {
    const handler = makeHandler();
    const chat = await waiting(handler);
    const first = await signInAs(handler, 'support-reviewer');
    const second = await signInAs(handler, 'support-reviewer-2');
    const reply = async (token: string) =>
      ask(
        handler,
        token,
        'live-reply',
        replyBody(await referenceOf(token, chat.conversationId), chat.target),
      );
    for (let count = 0; count < 60; count += 1) {
      expect((await reply(first.token)).body).toEqual({ outcome: 'stored' });
    }
    const refused = await reply(first.token);
    expect(refused.status).toBe(429);
    expect(refused.body.error.code).toBe('rate_limited');
    expect((await reply(second.token)).body).toEqual({ outcome: 'stored' });
  });

  it('stores a reply when the list can’t be read before it, and only skips join', async () => {
    const handler = makeHandler();
    const chat = await waiting(handler);
    const { token } = await signInAs(handler, 'reviewer');
    const reference = await referenceOf(token, chat.conversationId);
    if (!store.liveChats) throw new Error('no list');
    vi.spyOn(store.liveChats, 'list').mockRejectedValueOnce(new RangeError(REPLY_TEXT));
    const body = replyBody(reference, chat.target);
    expect((await ask(handler, token, 'live-reply', body)).body).toEqual({ outcome: 'stored' });
    await settled();
    expect(heard.map(({ action }) => action)).toEqual(['reply']);
    expect(errors).toContain(
      'internal_error: The list of live chats could not be read before a reply: RangeError.',
    );
    // The same reply sent again, after an answer that got lost, is heard again.
    expect((await ask(handler, token, 'live-reply', body)).body).toEqual({ outcome: 'stored' });
    await settled();
    expect(heard.map(({ action }) => action)).toEqual(['reply', 'reply']);
  });

  it.each([
    ['live-done', 'remove'],
    ['live-attend', 'attend'],
  ] as const)('gives up on a write of %s that hangs after 10 seconds', async (action, method) => {
    const handler = makeHandler();
    const chat = await waiting(handler);
    const { token } = await signInAs(handler, 'reviewer');
    const reference = await referenceOf(token, chat.conversationId);
    const [entry] = await entries();
    if (!entry || !store.liveChats) throw new Error('no entry');
    await store.liveChats.put({ ...entry, state: 'missed' });
    const write = vi
      .spyOn(store.liveChats, method)
      .mockImplementation((...args: unknown[]) => hangs(args.at(-1) as AbortSignal | undefined));
    fakeTimeouts();
    const answer = ask(
      handler,
      token,
      action,
      action === 'live-done' ? { reference, target: chat.target } : { taking: true },
    );
    await vi.waitFor(() => expect(write).toHaveBeenCalled());
    await vi.advanceTimersByTimeAsync(10_000);
    expect((await answer).status).toBeGreaterThanOrEqual(500);
  });

  it('takes a missed chat off the list, leaves an open one, and knows none', async () => {
    const handler = makeHandler();
    const open = await waiting(handler);
    const missed = await waiting(handler);
    const { token } = await signInAs(handler, 'reviewer');
    const done = async (chat: { conversationId: string; target: string }) =>
      (
        await ask(handler, token, 'live-done', {
          reference: await referenceOf(token, chat.conversationId),
          target: chat.target,
        })
      ).body;
    const listed = async () => (await entries()).map((entry) => entry.conversationId).sort();

    expect(await done(open)).toEqual({ outcome: 'open' });
    await ask(
      handler,
      token,
      'live-reply',
      replyBody(await referenceOf(token, open.conversationId), open.target),
    );
    expect(await done(open)).toEqual({ outcome: 'open' });
    const entry = (await entries()).find((each) => each.conversationId === missed.conversationId);
    if (!entry) throw new Error('no entry');
    await store.liveChats?.put({ ...entry, state: 'missed' });
    expect(await listed()).toEqual([open.conversationId, missed.conversationId].sort());
    expect(await done(missed)).toEqual({ outcome: 'done' });
    expect(await listed()).toEqual([open.conversationId]);
    expect(await done(missed)).toEqual({ outcome: 'gone' });
  });

  it('takes the entry of a conversation the store no longer has off the list, without j2', async () => {
    const handler = makeHandler();
    const replied = await waiting(handler);
    const ended = await waiting(handler);
    const marked = await waiting(handler);
    const { token } = await signInAs(handler, 'reviewer');
    const references = await Promise.all(
      [replied, ended, marked].map((chat) => referenceOf(token, chat.conversationId)),
    );
    for (const chat of [replied, ended, marked]) {
      await conversations.delete(chat.conversationId);
    }
    const before = errors.length;
    expect(
      (await ask(handler, token, 'live-reply', replyBody(references[0] ?? '', replied.target)))
        .body,
    ).toEqual({ outcome: 'deleted' });
    expect(
      (
        await ask(handler, token, 'live-end', {
          reference: references[1],
          target: ended.target,
        })
      ).body,
    ).toEqual({ outcome: 'deleted' });
    expect(
      (
        await ask(handler, token, 'live-done', {
          reference: references[2],
          target: marked.target,
        })
      ).body,
    ).toEqual({ outcome: 'gone' });
    expect(await entries()).toEqual([]);
    expect(errors.slice(before)).toEqual([]);
    expect(heard).toEqual([]);
  });
});

describe('taking chats', () => {
  const attended = async (bot: string) => (await store.liveChats?.desk(bot))?.attended;

  it("marks the session's live bots for three minutes, until it says it stops", async () => {
    const handler = makeHandler();
    const { token } = await signInAs(handler, 'support-reviewer');
    expect(await attended('support')).toBe(false);
    expect((await ask(handler, token, 'live-attend', { taking: true })).body).toEqual({
      taking: true,
      until: clock + 180_000,
    });
    expect(await attended('support')).toBe(true);
    expect(await attended('sales')).toBe(false);
    expect((await ask(handler, token, 'live-attend', { taking: false })).body).toEqual({
      taking: false,
    });
    expect(await attended('support')).toBe(false);
    await ask(handler, token, 'live-attend', { taking: true });
    clock += 179_000;
    expect(await attended('support')).toBe(true);
    clock += 1_000;
    expect(await attended('support')).toBe(false);
  });

  it('counts two ADMIN_SECRET sessions apart', async () => {
    const handler = makeHandler();
    const first = await signInSecret(handler);
    const second = await signInSecret(handler);
    await ask(handler, first.token, 'live-attend', { taking: true });
    await ask(handler, second.token, 'live-attend', { taking: true });
    await ask(handler, first.token, 'live-attend', { taking: false });
    expect(await attended('support')).toBe(true);
    expect(await attended('sales')).toBe(true);
    await ask(handler, second.token, 'live-attend', { taking: false });
    expect(await attended('support')).toBe(false);
  });
});

describe('renewal', () => {
  const MINUTE = 60_000;
  const seconds = () => Math.floor(clock / 1000);

  it('keeps the session: a reference sealed before opens after it, past the first 15 minutes', async () => {
    const handler = makeHandler();
    const chat = await waiting(handler);
    const first = await signInAs(handler, 'reviewer', RAW_NAME);
    const [entry] = (await ask(handler, first.token, 'live', {})).body.chats as {
      reference: string;
    }[];
    clock += 10 * MINUTE;
    const renewed = await ask(handler, first.token, 'renew', {});
    expect(renewed.body).toEqual({ token: expect.any(String), expiresAt: seconds() + 900 });
    const before = await tokens.verifyAdmin(first.token);
    expect(await tokens.verifyAdmin(renewed.body.token)).toEqual({
      ...before,
      expiresAt: seconds() + 900,
    });
    clock += 6 * MINUTE;
    expect((await ask(handler, first.token, 'live', {})).status).toBe(401);
    const opened = await ask(handler, renewed.body.token, 'live', {
      chat: { reference: entry?.reference, target: chat.target },
    });
    expect(opened.status).toBe(200);
    expect(opened.body.chat.messages.length).toBeGreaterThan(0);
  });

  it('seals the references of a session that may not answer to its token', async () => {
    const handler = makeHandler();
    const docsChat = await converse(handler, 'docs');
    const chat = await waiting(handler);
    const docsOnly = await signInAs(handler, 'docs-reviewer');
    const answering = await signInAs(handler, 'support-reviewer');
    const listed = (await ask(handler, docsOnly.token, 'conversations', {})).body.items as {
      reference: string;
    }[];
    expect(listed).toHaveLength(1);
    const [polled] = (await ask(handler, answering.token, 'live', {})).body.chats as {
      reference: string;
    }[];
    const docsSession = await tokens.verifyAdmin(docsOnly.token);
    const liveSession = await tokens.verifyAdmin(answering.token);
    clock += 16 * MINUTE;
    expect(
      await tokens.openAdminReference(listed[0]?.reference ?? '', docsSession.session),
    ).toBeUndefined();
    expect(await tokens.openAdminReference(polled?.reference ?? '', liveSession.session)).toEqual({
      conversationId: chat.conversationId,
    });
    expect(docsChat.conversationId).not.toBe(chat.conversationId);
  });

  it('never outlives sessionHours, and ends the session there', async () => {
    const handler = makeHandler({ live: { sessionHours: 1 } });
    let { token } = await signInAs(handler, 'reviewer');
    const end = seconds() + 3600;
    for (let step = 0; step < 5; step += 1) {
      clock += 10 * MINUTE;
      const renewed = await ask(handler, token, 'renew', {});
      expect(renewed.status).toBe(200);
      expect(renewed.body.expiresAt).toBe(Math.min(seconds() + 900, end));
      token = renewed.body.token;
    }
    clock = end * 1000;
    const late = await ask(handler, token, 'renew', {});
    expect(late.status).toBe(401);
    expect(late.body.error.code).toBe('session_expired');
  });

  it('caps the next renewal at a lower sessionHours deployed since', async () => {
    const before = makeHandler({ live: { sessionHours: 8 } });
    let { token } = await signInAs(before, 'reviewer');
    const end = seconds() + 3600;
    for (let step = 0; step < 5; step += 1) {
      clock += 10 * MINUTE;
      const renewed = await ask(before, token, 'renew', {});
      expect(renewed.body.expiresAt).toBe(seconds() + 900);
      token = renewed.body.token;
    }
    const after = makeHandler({ live: { sessionHours: 1 } });
    expect((await ask(after, token, 'renew', {})).body.expiresAt).toBe(end);
    clock = end * 1000;
    const late = await ask(after, token, 'live', {});
    expect(late.status).toBe(401);
    expect(late.body.error.code).toBe('session_expired');
  });

  it('ends for a removed user, a changed role and a rotated ADMIN_SECRET', async () => {
    let secret = ADMIN_SECRET;
    const handler = makeHandler({ secret: () => secret });
    const user = await signInAs(handler, 'reviewer');
    const owner = await signInSecret(handler);
    const { reviewer: _removed, ...rest } = ALLOW;
    expect((await ask(makeHandler({ allow: rest }), user.token, 'renew', {})).status).toBe(401);
    const promoted = makeHandler({ allow: { ...ALLOW, reviewer: 'developer' } });
    expect((await ask(promoted, user.token, 'renew', {})).status).toBe(401);
    expect((await ask(handler, user.token, 'renew', {})).status).toBe(200);
    secret = 'cm90YXRlZC1hZG1pbi1zZWNyZXQtZm9yLXRoZS1saXZlLWNvbnNvbGU';
    expect((await ask(handler, owner.token, 'renew', {})).status).toBe(401);
  });

  it("refuses another session's reference", async () => {
    const handler = makeHandler();
    const chat = await waiting(handler);
    const first = await signInAs(handler, 'reviewer');
    const second = await signInAs(handler, 'reviewer');
    const [entry] = (await ask(handler, first.token, 'live', {})).body.chats as {
      reference: string;
    }[];
    const reply = replyBody(entry?.reference ?? '', chat.target);
    expect((await ask(handler, second.token, 'live-reply', reply)).status).toBe(404);
    expect((await ask(handler, first.token, 'live-reply', reply)).body).toEqual({
      outcome: 'stored',
    });
  });

  it('answers 404 below the role, without a live bot, and with sessionHours: false', async () => {
    const handler = makeHandler();
    expect(
      (await ask(handler, (await signInAs(handler, 'viewer')).token, 'renew', {})).status,
    ).toBe(404);
    expect(
      (await ask(handler, (await signInAs(handler, 'docs-reviewer')).token, 'renew', {})).status,
    ).toBe(404);
    const fixed = makeHandler({ live: { sessionHours: false } });
    const { token } = await signInAs(fixed, 'reviewer');
    expect((await ask(fixed, token, 'renew', {})).status).toBe(404);
    expect((await ask(fixed, token, 'live', {})).status).toBe(200);
  });

  it('renews 25 times in a row, past the 20 sign-ins an hour', async () => {
    const handler = makeHandler();
    let { token } = await signInAs(handler, 'reviewer');
    for (let count = 0; count < 25; count += 1) {
      const renewed = await ask(handler, token, 'renew', {});
      expect(renewed.status, String(count)).toBe(200);
      token = renewed.body.token;
    }
  });
});

describe("a colleague's name", () => {
  it("goes with their replies and the list's entry, cleaned, and never from ADMIN_SECRET", async () => {
    expect(personName('Anna <b>Kowalska</b> PM')).toBe(NAME);
    const handler = makeHandler();
    const named = await waiting(handler);
    const nameless = await waiting(handler);
    const user = await signInAs(handler, 'reviewer', RAW_NAME);
    expect((await tokens.verifyAdmin(user.token)).name).toBe(NAME);
    const secret = await signInSecret(handler);
    expect(await tokens.verifyAdmin(secret.token)).not.toHaveProperty('name');
    for (const [chat, token] of [
      [named, user.token],
      [nameless, secret.token],
    ] as const) {
      const reply = replyBody(await referenceOf(token, chat.conversationId), chat.target);
      expect((await ask(handler, token, 'live-reply', reply)).body).toEqual({ outcome: 'stored' });
    }
    const people = async (conversationId: string) =>
      (await conversations.page(conversationId, { limit: 500 })).items.flatMap((item) => {
        const note = storedLiveNote(item);
        return note?.kind === 'person' ? [note.name] : [];
      });
    expect(await people(named.conversationId)).toEqual([NAME]);
    expect(await people(nameless.conversationId)).toEqual([undefined]);
    const by = new Map((await entries()).map((entry) => [entry.conversationId, entry.by]));
    expect(by.get(named.conversationId)).toBe(NAME);
    expect(by.get(nameless.conversationId)).toBeUndefined();
  });
});

describe('onAction', () => {
  it('hears join, reply, end and done, with metadata only', async () => {
    const handler = makeHandler();
    const chat = await waiting(handler);
    const missed = await waiting(handler);
    const other = await waiting(handler);
    const user = await signInAs(handler, 'reviewer', RAW_NAME);
    const reference = await referenceOf(user.token, chat.conversationId);
    const event = (action: string, conversationId: string, subject?: string) => ({
      action,
      ...(subject === undefined ? {} : { subject }),
      bot: 'support',
      conversationId,
      at: clock,
    });

    await ask(handler, user.token, 'live-reply', replyBody(reference, chat.target));
    await settled();
    expect(heard).toEqual([
      event('join', chat.conversationId, 'reviewer'),
      event('reply', chat.conversationId, 'reviewer'),
    ]);
    await ask(handler, user.token, 'live-reply', replyBody(reference, chat.target));
    await ask(handler, user.token, 'live-end', { reference, target: chat.target });
    const entry = (await entries()).find((each) => each.conversationId === missed.conversationId);
    if (!entry) throw new Error('no entry');
    await store.liveChats?.put({ ...entry, state: 'missed' });
    await ask(handler, user.token, 'live-done', {
      reference: await referenceOf(user.token, missed.conversationId),
      target: missed.target,
    });
    const secret = await signInSecret(handler);
    await ask(
      handler,
      secret.token,
      'live-reply',
      replyBody(await referenceOf(secret.token, other.conversationId), other.target),
    );
    await settled();
    expect(heard.slice(2)).toEqual([
      event('reply', chat.conversationId, 'reviewer'),
      event('end', chat.conversationId, 'reviewer'),
      event('done', missed.conversationId, 'reviewer'),
      event('join', other.conversationId),
      event('reply', other.conversationId),
    ]);

    const seen = [...logged, ...errors, JSON.stringify(heard)].join('\n');
    for (const value of [REPLY_TEXT, PRIVATE_NAME, chat.target, missed.target, other.target]) {
      expect(seen).not.toContain(value);
    }
  });

  it('leaves the answer alone when it throws or rejects', async () => {
    const failing = [
      () => {
        throw new TypeError(`no ${REPLY_TEXT}`);
      },
      async () => {
        throw new RangeError(`no ${PRIVATE_NAME}`);
      },
    ];
    for (const onAction of failing) {
      const handler = makeHandler({ live: { onAction } });
      const chat = await waiting(handler);
      const { token } = await signInAs(handler, 'reviewer', RAW_NAME);
      const reply = replyBody(await referenceOf(token, chat.conversationId), chat.target);
      const answer = await ask(handler, token, 'live-reply', reply);
      expect(answer).toEqual({ status: 200, body: { outcome: 'stored' } });
      await settled();
    }
    expect(errors.filter((error) => error.includes('onAction'))).toEqual([
      'internal_error: admin.console.live.onAction failed: TypeError.',
      'internal_error: admin.console.live.onAction failed: TypeError.',
      'internal_error: admin.console.live.onAction failed: RangeError.',
      'internal_error: admin.console.live.onAction failed: RangeError.',
    ]);
    const seen = [...logged, ...errors].join('\n');
    expect(seen).not.toContain(REPLY_TEXT);
    expect(seen).not.toContain(PRIVATE_NAME);
  });
});
