import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { memoryAdminStore } from '../admin/memory';
import type { AdminCountEvent } from '../admin/port';
import { type Bot, type BotDefinition, createBot } from '../bot/define-bot';
import {
  liveStateNote,
  personItems,
  storedLiveNote,
  visitorItems,
} from '../conversations/handoff-notes';
import { newItemId, visitorItem } from '../conversations/items';
import { memoryConversations } from '../conversations/memory';
import {
  type ConversationStore,
  type StoredItem,
  VersionConflictError,
} from '../conversations/port';
import { AskdareError } from '../errors';
import { defineForm } from '../forms/define-form';
import type { ModelGateway, TurnRequest } from '../gateway';
import { checkedLiveEvent, liveText, personName } from '../handoff/live';
import type { ChatHandoffReport } from '../handoff/report';
import { createLimits, type Limits } from '../limits/limits';
import { memoryStore } from '../limits/store';
import type { ProtocolEvent } from '../protocol/events';
import type { HistoryResponse } from '../protocol/history';
import type { LiveResponse } from '../protocol/live';
import { historyResponseSchema, liveResponseSchema } from '../protocol/schemas';
import { decodeEvent, SseParser } from '../protocol/sse';
import { createTokenService, type TokenService } from '../security/tokens';
import { type MemoryLiveChannel, memoryLiveChannel } from '../testing/memory-live-channel';
import { handoffOutput } from '../tools/handoff';
import { adminWriter } from './admin-records';
import type { EmbedAssets } from './embed-page';
import { createRequestHandler, type HandlerConfig, type RequestHandler } from './handler';

// Live chat on the server (ADR-0044) through the handler, with the in-memory live channel. The
// gateway is a fake that does what the model would, as in handoff.test.ts.

const APP = 'https://app.example.com';
const BASE = `${APP}/api/chat`;
const INBOUND = `${BASE}/handoff/memory`;
/** Values that must never reach a log line or an error report. */
const VISITOR_TEXT = 'visitor-private-words-42';
const PERSON_TEXT = 'person-private-reply-77';
const PERSON_NAME = 'Anna Kowalska';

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

const usage = {
  inputTokens: 1,
  cachedInputTokens: 0,
  cacheWriteTokens: 0,
  outputTokens: 1,
  reasoningTokens: 0,
};

let script: (request: TurnRequest) => Promise<void>;
const turns: TurnRequest[] = [];

const gateway: ModelGateway = {
  deleteFiles: async () => {},
  transcribe: async () => ({ text: '', seconds: 0 }),
  uploadFile: async () => 'file-1',
  diagnose: async () => [],
  runTurn: async (request) => {
    turns.push(request);
    const store = request.conversations;
    await store.append(request.conversationId, [visitorItem(request)]);
    await script(request);
    await store.append(request.conversationId, [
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

let tokens: TokenService;
let conversations: ConversationStore;
let channel: MemoryLiveChannel;
let handoffs: ChatHandoffReport[];
let counts: AdminCountEvent[];
let errors: string[];
let pending: Promise<unknown>[];
let logged: string[];
let clock: number;

function makeHandler(bots: readonly Bot[], extra: Partial<HandlerConfig> = {}): RequestHandler {
  const writer = adminWriter(memoryAdminStore(), {
    transcripts: false,
    retentionDays: 30,
    onError: () => {},
  });
  return createRequestHandler({
    openaiFiles: () => gateway,
    bots,
    basePath: '/api/chat',
    assets,
    gateway: () => gateway,
    conversations,
    tokens: async () => tokens,
    limits: createLimits({ store: memoryStore() }),
    clientIp: (request) => request.headers.get('x-test-ip') ?? 'test',
    onError: (error) => errors.push(`${error.code}: ${error.message}`),
    liveChannel: channel,
    waitUntil: (work) => pending.push(work),
    admin: {
      retentionDays: 30,
      writer: {
        ...writer,
        count: async (event) => {
          counts.push(event);
        },
      },
    },
    ...extra,
  });
}

const define = (definition: Partial<BotDefinition> = {}): Bot =>
  createBot({
    id: 'support',
    model: 'test-model',
    instructions: 'Help.',
    handoff: { live: true },
    ...definition,
  });

beforeEach(async () => {
  clock = Date.UTC(2026, 11, 19, 10);
  vi.spyOn(Date, 'now').mockImplementation(() => clock);
  tokens = await createTokenService({ secret: 'bGl2ZS10ZXN0cy1zZWNyZXQtMTIzNDU2Nzg5MGFiY2Rl' });
  conversations = memoryConversations();
  channel = memoryLiveChannel({ secret: 'memory-signing-secret' });
  handoffs = [];
  counts = [];
  errors = [];
  pending = [];
  turns.length = 0;
  script = async () => {};
  logged = [];
  for (const method of ['error', 'warn', 'log', 'info'] as const) {
    vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
      logged.push(args.map(String).join(' '));
    });
  }
});

afterEach(() => {
  vi.restoreAllMocks();
});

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
  return new SseParser().push(await response.text()).flatMap((raw) => {
    const result = decodeEvent(raw);
    return result.ok ? [result.event] : [];
  });
}

interface Visitor {
  readonly auth: Record<string, string>;
  readonly resumeToken: string;
  readonly conversationId: string;
}

/** Lets the work after a response (the inbound events) finish. */
async function settled(): Promise<void> {
  while (pending.length > 0) await Promise.all(pending.splice(0));
}

async function converse(handler: RequestHandler, ip?: string): Promise<Visitor> {
  const headers = ip ? { 'x-test-ip': ip } : {};
  const session = (await (
    await handler(post('/session', { botId: 'support' }, headers))
  ).json()) as {
    accessToken: string;
  };
  const auth = { authorization: `Bearer ${session.accessToken}`, ...headers };
  const events = await streamed(
    await handler(post('/messages', { botId: 'support', text: 'Hi' }, auth)),
  );
  const created = events.find((event) => event.type === 'conversation.created');
  if (created?.type !== 'conversation.created') throw new Error(JSON.stringify(events));
  await settled();
  const grant = await tokens.verifyResume(created.resumeToken, 'support');
  return { auth, resumeToken: created.resumeToken, conversationId: grant.conversationId };
}

const message = (handler: RequestHandler, visitor: Visitor, text = 'More') =>
  handler(
    post('/messages', { botId: 'support', text, resumeToken: visitor.resumeToken }, visitor.auth),
  );

const askForPerson = (handler: RequestHandler, visitor: Visitor) =>
  handler(post('/handoff', { botId: 'support', resumeToken: visitor.resumeToken }, visitor.auth));

async function live(
  handler: RequestHandler,
  visitor: Visitor,
  fields: { readonly after?: string; readonly text?: string } = {},
): Promise<Response> {
  return handler(
    post('/live', { botId: 'support', resumeToken: visitor.resumeToken, ...fields }, visitor.auth),
  );
}

async function read(
  handler: RequestHandler,
  visitor: Visitor,
  fields: { readonly after?: string } = {},
): Promise<LiveResponse> {
  const response = await live(handler, visitor, fields);
  expect(response.status).toBe(200);
  return liveResponseSchema.parse(await response.json()) as LiveResponse;
}

async function history(
  handler: RequestHandler,
  visitor: Visitor,
  before?: string,
): Promise<HistoryResponse> {
  const response = await handler(
    post(
      '/history',
      { botId: 'support', resumeToken: visitor.resumeToken, ...(before ? { before } : {}) },
      visitor.auth,
    ),
  );
  expect(response.status).toBe(200);
  return historyResponseSchema.parse(await response.json()) as HistoryResponse;
}

/** Sends inbound events as the vendor would, and lets them apply. */
async function inbound(
  handler: RequestHandler,
  events: Parameters<MemoryLiveChannel['inbound']>[1],
  signing?: Parameters<MemoryLiveChannel['inbound']>[2],
): Promise<Response> {
  const response = await handler(await channel.inbound(INBOUND, events, signing));
  await settled();
  return response;
}

/** A visitor whose conversation waits for a person, through the "Talk to a person" button. */
async function waiting(
  handler: RequestHandler,
): Promise<Visitor & { ref: string; target: string }> {
  const visitor = await converse(handler);
  const response = await askForPerson(handler, visitor);
  expect(await response.json()).toEqual({ state: 'waiting' });
  const target = channel.latestTarget();
  const ref = target && channel.refOf(target);
  if (!target || !ref) throw new Error('no live chat opened');
  return { ...visitor, ref, target };
}

const closes = () => channel.calls.filter((call) => call.kind === 'close');

function expectNoValues(...values: string[]): void {
  for (const value of values) {
    for (const line of [...logged, ...errors]) expect(line).not.toContain(value);
  }
}

describe('handoff.live in defineBot and the handler', () => {
  it('resolves its defaults and validates its ranges at startup', () => {
    expect(define().handoff?.live).toEqual({
      waitMinutes: 10,
      idleMinutes: 30,
      names: false,
      limits: { perMinute: 10, perConversation: 200 },
    });
    expect(
      define({
        handoff: { live: { waitMinutes: 120, idleMinutes: 240, limits: { perConversation: 2 } } },
      }).handoff?.live,
    ).toMatchObject({ waitMinutes: 120, idleMinutes: 240, limits: { perMinute: 10 } });
    expect(define({ handoff: { live: false } }).handoff?.live).toBeUndefined();
    expect(() => define({ handoff: { live: { waitMinutes: 0 } } })).toThrow();
    expect(() => define({ handoff: { live: { waitMinutes: 121 } } })).toThrow();
    expect(() => define({ handoff: { live: { idleMinutes: 241 } } })).toThrow();
    expect(() => define({ handoff: { live: { extra: 1 } as never } })).toThrow();
  });

  it('refuses to start a live bot without a live channel, or a channel with a bad name', () => {
    expect(() => makeHandler([define()], { liveChannel: undefined })).toThrow(/liveChannel/);
    expect(() =>
      makeHandler([define()], { liveChannel: memoryLiveChannel({ name: 'Bad/Name' }) }),
    ).toThrow(/\[a-z0-9-\]\{1,32\}/);
    // A one-way bot needs onHandoff or the channel; the channel alone covers it.
    expect(() => makeHandler([define({ handoff: true })])).not.toThrow();
    expect(() => makeHandler([define({ handoff: true })], { liveChannel: undefined })).toThrow(
      /onHandoff/,
    );
  });

  it("allows the channel's pictures in the iframe only for a bot that shows names", async () => {
    const pictures = memoryLiveChannel({
      avatarOrigins: ['https://*.slack-edge.com', 'https://pics.example.com'],
    });
    const imgSrc = async (bot: Bot): Promise<string | undefined> => {
      const handler = makeHandler([bot], { liveChannel: pictures });
      const response = await handler(new Request(`${BASE}/embed/support`));
      return (response.headers.get('content-security-policy') ?? '')
        .split('; ')
        .find((directive) => directive.startsWith('img-src'));
    };
    expect(await imgSrc(define({ handoff: { live: { names: true } } }))).toBe(
      "img-src 'self' data: blob: https://*.slack-edge.com https://pics.example.com",
    );
    expect(await imgSrc(define())).toBe("img-src 'self' data: blob:");
    expect(await imgSrc(define({ handoff: true }))).toBe("img-src 'self' data: blob:");
    for (const origin of [
      'http://pics.example.com',
      'https://pics.example.com/',
      'https://*',
      'https://Pics.example.com',
      'https://pics.example.com; script-src *',
      "'unsafe-inline'",
    ]) {
      expect(
        () =>
          makeHandler([define()], { liveChannel: memoryLiveChannel({ avatarOrigins: [origin] }) }),
        origin,
      ).toThrow(/avatarOrigins/);
    }
  });

  it("posts a one-way bot's request through the channel when there is no onHandoff", async () => {
    const handler = makeHandler([define({ handoff: true })]);
    const visitor = await converse(handler);
    expect(await (await askForPerson(handler, visitor)).json()).toEqual({ state: 'sent' });
    expect(channel.calls).toEqual([expect.objectContaining({ kind: 'open', target: 'memory:1' })]);
    expect(channel.calls[0]).not.toHaveProperty('ref');
    // No live chat: the bot answers, and POST /live is not there for it.
    expect((await message(handler, visitor)).status).toBe(200);
    expect((await live(handler, visitor)).status).toBe(404);
  });

  it('prefers onHandoff for a bot without live chat', async () => {
    const handler = makeHandler([define({ handoff: true })], {
      onHandoff: (report) => {
        handoffs.push(report);
      },
    });
    const visitor = await converse(handler);
    expect(await (await askForPerson(handler, visitor)).json()).toEqual({ state: 'sent' });
    expect(handoffs).toHaveLength(1);
    expect(channel.calls).toEqual([]);
  });
});

/**
 * The stores the live state machine runs on: memory always, and Postgres with
 * ASKDARE_POSTGRES_TEST_URL set, from the add-on's source (test-only: the core never imports it).
 */
type StoreSetup = {
  readonly store: () => ConversationStore;
  readonly done: () => Promise<void>;
};
const STORES: [string, () => Promise<StoreSetup>][] = [
  ['memory', async () => ({ store: memoryConversations, done: async () => {} })],
];
if (process.env['ASKDARE_POSTGRES_TEST_URL']) {
  STORES.push([
    'postgres',
    async () => {
      const source = (path: string): string =>
        fileURLToPath(new URL(`../../../askdare-postgres/src/${path}`, import.meta.url));
      const [database, schemaParts, store] = await Promise.all([
        import(/* @vite-ignore */ source('testing/database.ts')),
        import(/* @vite-ignore */ source('schema/migrate.ts')),
        import(/* @vite-ignore */ source('conversations/store.ts')),
      ]);
      const schema = await database.createTestSchema();
      await schemaParts.migrate({ pool: schema.pool });
      return {
        store: () => store.postgresConversations({ pool: schema.pool }) as ConversationStore,
        done: () => schema.drop(),
      };
    },
  ]);
}

/** Runs a describe's tests on each store of `STORES`. */
function onEachStore(title: string, tests: (store: string) => void): void {
  describe.each(STORES)(`${title} (%s)`, (name, setup) => {
    let stores: StoreSetup | undefined;
    beforeAll(async () => {
      stores = await setup();
    }, 30_000);
    afterAll(async () => {
      await stores?.done();
    });
    beforeEach(() => {
      if (stores) conversations = stores.store();
    });
    tests(name);
  });
}

onEachStore('a live chat', () => {
  it('opens on the button with a sealed reference, and keeps the bot silent while waiting', async () => {
    const handler = makeHandler([define()]);
    const visitor = await waiting(handler);
    const [open] = channel.calls;
    expect(open).toMatchObject({ kind: 'open', target: 'memory:1' });
    // The reference is opaque: the conversation ID never reaches the channel in clear.
    expect(visitor.ref).not.toContain(visitor.conversationId);
    expect(open?.kind === 'open' && open.report.conversationId).toBe(visitor.conversationId);
    // Counted once, as delivered.
    expect(counts.filter((count) => count.kind === 'handoff')).toEqual([
      expect.objectContaining({ state: 'sent' }),
    ]);

    const before = turns.length;
    const refused = await message(handler, visitor, VISITOR_TEXT);
    expect(refused.status).toBe(409);
    expect(await refused.json()).toMatchObject({ error: { code: 'live_chat' } });
    expect(turns.length).toBe(before);

    // The button asks nobody else while the chat waits.
    expect(await (await askForPerson(handler, visitor)).json()).toEqual({ state: 'waiting' });
    expect(channel.calls.filter((call) => call.kind === 'open')).toHaveLength(1);

    const state = await read(handler, visitor);
    expect(state.state).toBe('waiting');
    expect(state.messages).toEqual([]);
    expect(state.after).toBeTypeOf('string');
    expect((await history(handler, visitor)).messages.at(-1)?.handoff).toEqual({
      state: 'waiting',
    });
  });

  it("sends the visitor's messages to the person and stores them, with no turn", async () => {
    const handler = makeHandler([define()]);
    const visitor = await waiting(handler);
    const before = turns.length;
    const response = await live(handler, visitor, { text: `  ${VISITOR_TEXT}  ` });
    expect(response.status).toBe(200);
    expect(channel.calls.at(-1)).toEqual({
      kind: 'send',
      target: visitor.target,
      text: VISITOR_TEXT,
      at: clock,
    });
    expect(turns.length).toBe(before);
    const { messages } = await history(handler, visitor);
    expect(messages.at(-1)).toMatchObject({ role: 'user', text: VISITOR_TEXT });
    expect(messages.at(-1)).not.toHaveProperty('author');
    expectNoValues(VISITOR_TEXT);
  });

  it("shows a person's messages after the cursor, and moves waiting to live", async () => {
    const handler = makeHandler([define()]);
    const visitor = await waiting(handler);
    const first = await read(handler, visitor);
    const response = await inbound(handler, [
      { kind: 'message', ref: visitor.ref, id: 'Ev1', text: PERSON_TEXT, name: PERSON_NAME },
    ]);
    expect(response.status).toBe(200);
    const next = await read(handler, visitor, { after: first.after ?? '' });
    expect(next.state).toBe('live');
    // Names are off by default: the label shows instead.
    expect(next.messages).toEqual([
      {
        id: expect.any(String),
        role: 'assistant',
        text: PERSON_TEXT,
        citations: [],
        attachments: 0,
        author: 'person',
        at: expect.any(Number),
      },
    ]);
    // The same time as in the history (ADR-0058), from the store's own clock.
    const stored = (await history(handler, visitor)).messages.find(
      (message) => message.id === next.messages[0]?.id,
    );
    expect(stored?.at).toBeGreaterThan(0);
    expect(stored?.at).toBe(next.messages[0]?.at);
    // Nothing new after its own cursor.
    expect((await read(handler, visitor, { after: next.after ?? '' })).messages).toEqual([]);
    // Without a cursor: the messages of the current chat.
    expect((await read(handler, visitor)).messages).toHaveLength(1);
    expectNoValues(PERSON_TEXT, PERSON_NAME);
  });

  it.each([
    ["has none, as OpenAI's", 0],
    ['is not a whole number', 1.5],
    ['is later than a Date holds', 8.64e15 + 1],
  ])("gives a person's message no time when the store's %s", async (_, at) => {
    const memory = conversations;
    conversations = {
      ...memory,
      page: async (id, options) => {
        const page = await memory.page(id, options);
        return { ...page, items: page.items.map((item) => ({ ...item, at })) };
      },
    };
    const handler = makeHandler([define()]);
    const visitor = await waiting(handler);
    const first = await read(handler, visitor);
    await inbound(handler, [
      { kind: 'message', ref: visitor.ref, id: 'Ev1', text: PERSON_TEXT, name: PERSON_NAME },
    ]);
    const next = await read(handler, visitor, { after: first.after ?? '' });
    expect(next.messages).toHaveLength(1);
    expect(next.messages[0]).not.toHaveProperty('at');
    expect((await history(handler, visitor)).messages.some((message) => 'at' in message)).toBe(
      false,
    );
  });

  it("shows the person's name only with names on, cleaned to plain text", async () => {
    const handler = makeHandler([define({ handoff: { live: { names: true } } })]);
    const visitor = await waiting(handler);
    await inbound(handler, [
      { kind: 'message', ref: visitor.ref, id: 'Ev1', text: 'Hi', name: 'Anna <b>K</b>\n' },
    ]);
    const { messages } = await read(handler, visitor);
    expect(messages[0]?.name).toBe('Anna b K b');
    expect((await history(handler, visitor)).messages.at(-1)).toMatchObject({
      author: 'person',
      name: 'Anna b K b',
    });
  });

  it("keeps the person's picture only from the channel's origins, with names on, out of logs", async () => {
    channel = memoryLiveChannel({
      secret: 'memory-signing-secret',
      avatarOrigins: ['https://*.slack-edge.com', 'https://pics.example.com'],
    });
    const PICTURE = 'https://avatars.slack-edge.com/2026-12-01/123_abc_72.png';
    const handler = makeHandler([define({ handoff: { live: { names: true } } })]);
    const visitor = await waiting(handler);
    await inbound(handler, [
      { kind: 'message', ref: visitor.ref, id: 'Ev1', text: 'One', name: 'Anna', avatar: PICTURE },
      // Another host, plain http, and a lookalike domain are dropped; the message stays.
      {
        kind: 'message',
        ref: visitor.ref,
        id: 'Ev2',
        text: 'Two',
        name: 'Anna',
        avatar: 'https://evil.example.com/a.png',
      },
      {
        kind: 'message',
        ref: visitor.ref,
        id: 'Ev3',
        text: 'Three',
        avatar: 'http://pics.example.com/a.png',
      },
      {
        kind: 'message',
        ref: visitor.ref,
        id: 'Ev4',
        text: 'Four',
        avatar: 'https://notslack-edge.com/a.png',
      },
      {
        kind: 'message',
        ref: visitor.ref,
        id: 'Ev5',
        text: 'Five',
        avatar: 'https://pics.example.com/b c.png',
      },
      {
        kind: 'message',
        ref: visitor.ref,
        id: 'Ev6',
        text: 'Six',
        avatar: 'https://pics.example.com/f.png',
      },
    ]);
    const pictures = (messages: readonly { readonly avatar?: string | undefined }[]) =>
      messages.map((item) => item.avatar);
    const expected = [
      PICTURE,
      undefined,
      undefined,
      undefined,
      undefined,
      'https://pics.example.com/f.png',
    ];
    expect(pictures((await read(handler, visitor)).messages)).toEqual(expected);
    // After a reload too, from the person's note.
    expect(pictures((await history(handler, visitor)).messages.slice(2))).toEqual(expected);
    expectNoValues(PICTURE, 'Anna');
    // Without names, nobody's picture is kept.
    const plain = makeHandler([define()]);
    const other = await waiting(plain);
    await inbound(plain, [
      { kind: 'message', ref: other.ref, id: 'Ev7', text: 'Hi', name: 'Anna', avatar: PICTURE },
    ]);
    expect((await read(plain, other)).messages[0]).not.toHaveProperty('avatar');
    expect((await history(plain, other)).messages.at(-1)).not.toHaveProperty('avatar');
  });

  it('puts each change of the chat after the message it followed, the same after a reload', async () => {
    const handler = makeHandler([define({ handoff: { live: { names: true } } })]);
    const visitor = await waiting(handler);
    const asked = clock;
    clock += 1000;
    await live(handler, visitor, { text: 'Anyone?' });
    clock += 1000;
    const joined = clock;
    await inbound(handler, [
      { kind: 'message', ref: visitor.ref, id: 'Ev1', text: 'Hello, Anna here.', name: 'Anna' },
    ]);
    clock += 1000;
    await live(handler, visitor, { text: 'Thanks' });
    clock += 1000;
    await inbound(handler, [
      { kind: 'message', ref: visitor.ref, id: 'Ev2', text: 'Bye', name: 'Ola' },
    ]);
    clock += 1000;
    const ended = clock;
    await inbound(handler, [{ kind: 'end', ref: visitor.ref, id: 'Ev3' }]);
    expect((await message(handler, visitor, 'Back to the bot')).status).toBe(200);
    await settled();
    const timeline = (messages: HistoryResponse['messages']) =>
      messages.map(({ text, notices }) => [text, notices ?? []]);
    const expected = [
      ['Hi', []],
      ['Answer.', [{ state: 'waiting', at: asked }]],
      ['Anyone?', [{ state: 'live', at: joined, name: 'Anna' }]],
      ['Hello, Anna here.', []],
      ['Thanks', []],
      ['Bye', [{ state: 'ended', at: ended, name: 'Ola' }]],
      ['Back to the bot', []],
      ['Answer.', []],
    ];
    expect(timeline((await history(handler, visitor)).messages)).toEqual(expected);
    // Another instance reads the same lines from the store: no more, in the same places.
    expect(
      timeline(
        (await history(makeHandler([define({ handoff: { live: { names: true } } })]), visitor))
          .messages,
      ),
    ).toEqual(expected);
    // Names off: the same lines, without names.
    const unnamed = (await history(makeHandler([define()]), visitor)).messages;
    expect(unnamed.flatMap(({ notices }) => notices ?? []).some((item) => 'name' in item)).toBe(
      false,
    );
  });

  it('shows no line for the state note a long chat copies forward', async () => {
    const handler = makeHandler([define()]);
    const visitor = await waiting(handler);
    await inbound(handler, [{ kind: 'message', ref: visitor.ref, id: 'Ev1', text: 'Hello' }]);
    const before = (await history(handler, visitor)).messages;
    const record = before.flatMap(({ notices }) => notices ?? []);
    expect(record.map(({ state }) => state)).toEqual(['waiting', 'live']);
    const live_ = record[1];
    if (!live_) throw new Error('no live line');
    // As `write` and `apply` do past 200 items: the same note again, with a message.
    clock += 60_000;
    await conversations.append(visitor.conversationId, [
      liveStateNote('live', live_.at, visitor.target),
      ...visitorItems('Still here', clock),
    ]);
    clock += 1000;
    await conversations.append(visitor.conversationId, [
      liveStateNote('live', live_.at, visitor.target),
      ...personItems('Me too', clock),
    ]);
    const after = (await history(handler, visitor)).messages;
    expect(after.flatMap(({ notices }) => notices ?? [])).toEqual(record);
    expect(after.map(({ text }) => text).slice(-2)).toEqual(['Still here', 'Me too']);
  });

  it('rebuilds the state and the messages from the store after a reload', async () => {
    const handler = makeHandler([define()]);
    const visitor = await waiting(handler);
    await live(handler, visitor, { text: 'Is anyone there?' });
    await inbound(handler, [{ kind: 'message', ref: visitor.ref, id: 'Ev1', text: 'Yes, hello.' }]);
    await live(handler, visitor, { text: 'Great.' });
    // A new handler reads the same store, as another instance would.
    const other = makeHandler([define()]);
    const { messages } = await history(other, visitor);
    expect(messages.map(({ role, text, author }) => ({ role, text, author }))).toEqual([
      { role: 'user', text: 'Hi', author: undefined },
      { role: 'assistant', text: 'Answer.', author: undefined },
      { role: 'user', text: 'Is anyone there?', author: undefined },
      { role: 'assistant', text: 'Yes, hello.', author: 'person' },
      { role: 'user', text: 'Great.', author: undefined },
    ]);
    expect(messages[1]?.handoff).toEqual({ state: 'live' });
    // Only what the model wrote is marked (ADR-0045).
    expect(messages[1]?.ai).toBe(true);
    expect(messages[3]).not.toHaveProperty('ai');
    // A person's message is not rated and offers nothing.
    expect(messages[3]).not.toHaveProperty('feedback');
    expect(messages[3]).not.toHaveProperty('replies');
    expect((await read(other, visitor)).state).toBe('live');
  });

  it('ends when the person ends it, and the bot answers again', async () => {
    const handler = makeHandler([define()]);
    const visitor = await waiting(handler);
    await inbound(handler, [{ kind: 'message', ref: visitor.ref, id: 'Ev1', text: 'Hello' }]);
    await inbound(handler, [{ kind: 'end', ref: visitor.ref, id: 'Ev2' }]);
    expect(closes()).toEqual([{ kind: 'close', target: visitor.target, reason: 'person' }]);
    expect((await read(handler, visitor)).state).toBe('ended');
    const refused = await live(handler, visitor, { text: 'Still there?' });
    expect(refused.status).toBe(409);
    expect(await refused.json()).toMatchObject({ error: { code: 'live_chat' } });
    expect((await message(handler, visitor)).status).toBe(200);
    expect((await history(handler, visitor)).messages[1]?.handoff).toEqual({ state: 'ended' });
    // A person writing into an ended chat learns it, once.
    await inbound(handler, [{ kind: 'message', ref: visitor.ref, id: 'Ev3', text: 'Late' }]);
    await inbound(handler, [{ kind: 'message', ref: visitor.ref, id: 'Ev4', text: 'Later' }]);
    expect(closes().filter((call) => call.reason === 'gone')).toHaveLength(1);
  });

  it('is missed when nobody joins within waitMinutes, told to the channel once', async () => {
    const handler = makeHandler([define({ handoff: { live: { waitMinutes: 2 } } })]);
    const visitor = await waiting(handler);
    clock += 60_000;
    expect((await read(handler, visitor)).state).toBe('waiting');
    clock += 60_000;
    // Readers at once: one note, one close.
    const [a, b, c] = await Promise.all([
      read(handler, visitor),
      read(handler, visitor),
      history(handler, visitor),
    ]);
    expect([a.state, b.state]).toEqual(['missed', 'missed']);
    expect(c.messages.at(-1)?.handoff).toEqual({ state: 'missed' });
    expect(closes()).toEqual([{ kind: 'close', target: visitor.target, reason: 'missed' }]);
    const items = await conversations.page(visitor.conversationId, {});
    expect(
      items.items.filter((item) => storedLiveNote(item)?.kind === 'state').map(storedLiveNote),
    ).toEqual([
      expect.objectContaining({ state: 'waiting' }),
      expect.objectContaining({ state: 'missed' }),
    ]);
    expect((await message(handler, visitor)).status).toBe(200);
  });

  it('ends after idleMinutes without a message from either side', async () => {
    const handler = makeHandler([define({ handoff: { live: { idleMinutes: 3 } } })]);
    const visitor = await waiting(handler);
    await inbound(handler, [{ kind: 'message', ref: visitor.ref, id: 'Ev1', text: 'Hello' }]);
    clock += 2 * 60_000;
    // The visitor's message keeps it going.
    await live(handler, visitor, { text: 'Thinking…' });
    clock += 2 * 60_000;
    expect((await read(handler, visitor)).state).toBe('live');
    clock += 60_000;
    // The timeout is found on POST /messages too, which then runs a turn.
    expect((await message(handler, visitor)).status).toBe(200);
    expect(closes()).toEqual([{ kind: 'close', target: visitor.target, reason: 'idle' }]);
    expect((await read(handler, visitor)).state).toBe('ended');
  });

  it('applies a timeout found by an inbound event before the event', async () => {
    const handler = makeHandler([define({ handoff: { live: { waitMinutes: 1 } } })]);
    const visitor = await waiting(handler);
    clock += 2 * 60_000;
    await inbound(handler, [{ kind: 'message', ref: visitor.ref, id: 'Ev1', text: 'Too late' }]);
    // The person hears it was missed, once, and their late message isn't shown.
    expect(closes()).toEqual([{ kind: 'close', target: visitor.target, reason: 'missed' }]);
    expect((await read(handler, visitor)).messages).toEqual([]);
  });

  it('opens through the handoff form, and through the model', async () => {
    const contact = defineForm({
      name: 'contact',
      model: false,
      title: 'Contact',
      fields: [{ name: 'email', type: 'email', label: 'Email', required: true }],
    });
    const handler = makeHandler([
      define({ handoff: { live: true, form: 'contact' }, forms: [contact] }),
    ]);
    const visitor = await converse(handler);
    const asked = (await (await askForPerson(handler, visitor)).json()) as {
      state: string;
      form: { handle: string };
    };
    expect(asked.state).toBe('requested');
    const sent = await handler(
      post(
        '/forms',
        {
          botId: 'support',
          resumeToken: visitor.resumeToken,
          form: asked.form.handle,
          values: { email: 'a@example.com' },
        },
        visitor.auth,
      ),
    );
    expect(await sent.json()).toEqual({ state: 'sent', handoff: 'waiting' });
    expect((await read(handler, visitor)).state).toBe('waiting');

    // The model's call: `waiting` in its output, noted once the turn's items are stored.
    const modelBot = makeHandler([define()]);
    script = async (request) => {
      const callId = 'call_live';
      const result = await request.handoff?.run({
        callId,
        arguments: JSON.stringify({ reason: 'visitor_asked', summary: 'Wants a person.' }),
      });
      if (!result) throw new Error('no handoff');
      expect(result.state).toBe('waiting');
      await request.conversations.append(request.conversationId, [
        { id: newItemId(), type: 'call', callId, name: 'handoff', arguments: '{}' },
        { id: newItemId(), type: 'call_output', callId, output: handoffOutput(result.state) },
      ]);
    };
    const asking = await converse(modelBot);
    expect((await read(modelBot, asking)).state).toBe('waiting');
    expect((await history(modelBot, asking)).messages.at(-1)?.handoff).toEqual({
      state: 'waiting',
    });
    expect((await message(modelBot, asking)).status).toBe(409);
  });

  it("applies a person's reply that arrives before the model's turn noted the chat", async () => {
    const handler = makeHandler([define()]);
    let early: Promise<Response> | undefined;
    script = async (request) => {
      const callId = 'call_fast';
      const result = await request.handoff?.run({
        callId,
        arguments: JSON.stringify({ reason: 'visitor_asked' }),
      });
      await request.conversations.append(request.conversationId, [
        { id: newItemId(), type: 'call', callId, name: 'handoff', arguments: '{}' },
        {
          id: newItemId(),
          type: 'call_output',
          callId,
          output: handoffOutput(result?.state ?? 'failed'),
        },
      ]);
      const target = channel.latestTarget() ?? '';
      // The person replies while the turn still writes its answer.
      early = channel
        .inbound(INBOUND, [
          { kind: 'message', ref: channel.refOf(target) ?? '', id: 'Ev1', text: 'Fast' },
        ])
        .then((each) => handler(each));
      expect((await early).status).toBe(200);
    };
    const visitor = await converse(handler);
    await early;
    await settled();
    const state = await read(handler, visitor);
    expect(state.state).toBe('live');
    expect(state.messages.map((each) => each.text)).toEqual(['Fast']);
    expect(closes()).toEqual([]);
  });

  it('applies an early reply when the turn notes the chat between its two reads', async () => {
    const store = conversations;
    let noted = (): void => {};
    const note = new Promise<void>((resolve) => {
      noted = resolve;
    });
    let armed = false;
    conversations = {
      ...store,
      append: async (id, items, options) => {
        const result = await store.append(id, items, options);
        if (items.some((item) => storedLiveNote(item)?.kind === 'state')) noted();
        return result;
      },
      // The reply's first read, from before the turn noted the chat, comes back after it did.
      page: async (...args) => {
        const page = await store.page(...args);
        if (armed) {
          armed = false;
          await note;
        }
        return page;
      },
    };
    const handler = makeHandler([define()]);
    script = async (request) => {
      const callId = 'call_between';
      const result = await request.handoff?.run({
        callId,
        arguments: JSON.stringify({ reason: 'visitor_asked' }),
      });
      await request.conversations.append(request.conversationId, [
        { id: newItemId(), type: 'call', callId, name: 'handoff', arguments: '{}' },
        {
          id: newItemId(),
          type: 'call_output',
          callId,
          output: handoffOutput(result?.state ?? 'failed'),
        },
      ]);
      armed = true;
      const target = channel.latestTarget() ?? '';
      const inbound = await channel.inbound(INBOUND, [
        { kind: 'message', ref: channel.refOf(target) ?? '', id: 'Ev1', text: 'Fast' },
      ]);
      expect((await handler(inbound)).status).toBe(200);
      await vi.waitFor(() => expect(armed).toBe(false));
    };
    const visitor = await converse(handler);
    const state = await read(handler, visitor);
    expect(state.state).toBe('live');
    expect(state.messages.map((each) => each.text)).toEqual(['Fast']);
    expect(closes()).toEqual([]);
  });

  it('fails like a one-way handoff when the channel cannot open it', async () => {
    const handler = makeHandler([define()]);
    const visitor = await converse(handler);
    channel.failNext('open');
    expect(await (await askForPerson(handler, visitor)).json()).toEqual({ state: 'failed' });
    expect(errors.some((error) => error.includes('Error'))).toBe(true);
    expect((await read(handler, visitor)).state).toBe('ended');
    expect((await message(handler, visitor)).status).toBe(200);
  });

  it("answers 502 when the visitor's message can't reach the channel, and stores nothing", async () => {
    const handler = makeHandler([define()]);
    const visitor = await waiting(handler);
    channel.failNext('send');
    const response = await live(handler, visitor, { text: VISITOR_TEXT });
    expect(response.status).toBe(502);
    const { messages } = await history(handler, visitor);
    expect(messages.some((each) => each.text === VISITOR_TEXT)).toBe(false);
    expectNoValues(VISITOR_TEXT);
  });
});

/** A gate a fake model's turn waits at, opened by the test. */
function gate(): { readonly wait: Promise<void>; readonly open: () => void } {
  let open = () => {};
  const wait = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { wait, open };
}

const realSleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Wraps the store so that `before` runs once, right before the first append `when` matches. */
function interjecting(
  store: ConversationStore,
  when: (items: readonly StoredItem[]) => boolean,
  before: () => Promise<void>,
): ConversationStore {
  let pending: (() => Promise<void>) | undefined = before;
  return {
    ...store,
    append: async (id, items, options) => {
      const hook = pending;
      if (hook && when(items)) {
        pending = undefined;
        await hook();
      }
      return store.append(id, items, options);
    },
  };
}

/** Every item of a conversation, oldest first. */
async function everything(conversationId: string): Promise<StoredItem[]> {
  const items: StoredItem[] = [];
  let before: string | undefined;
  for (;;) {
    const page = await conversations.page(conversationId, { before, limit: 100 });
    items.unshift(...page.items);
    if (page.before === undefined || page.items.length === 0) return items;
    before = page.before;
  }
}

const states = (items: readonly StoredItem[]) =>
  items.flatMap((item) => {
    const note = storedLiveNote(item);
    return note?.kind === 'state' ? [note.state] : [];
  });

/** `count` messages of a person, sent as the vendor would, 20 a request. */
async function personWrites(
  handler: RequestHandler,
  ref: string,
  count: number,
  prefix: string,
): Promise<void> {
  for (let sent = 0; sent < count; sent += 20) {
    const events = Array.from({ length: Math.min(20, count - sent) }, (_, index) => ({
      kind: 'message' as const,
      ref,
      id: `${prefix}-${sent + index}`,
      text: `Reply ${sent + index}`,
    }));
    expect((await inbound(handler, events)).status).toBe(200);
  }
}

onEachStore('a live chat beside turns and timeouts', () => {
  it("doesn't open on the button or the form while a turn runs, so a chat is never lost", async () => {
    const contact = defineForm({
      name: 'contact',
      model: false,
      title: 'Contact',
      fields: [{ name: 'email', type: 'email', label: 'Email', required: true }],
    });
    const handler = makeHandler([define()]);
    const visitor = await converse(handler);
    const running = gate();
    const started = gate();
    script = async () => {
      started.open();
      await running.wait;
    };
    const turn = message(handler, visitor).then((response) => response.text());
    await started.wait;
    // The button while the turn runs: refused, nothing opened, nothing noted.
    const pressed = await askForPerson(handler, visitor);
    expect(pressed.status).toBe(429);
    expect(await pressed.json()).toMatchObject({ error: { code: 'rate_limited' } });
    expect(channel.calls).toEqual([]);
    running.open();
    await turn;
    await settled();
    script = async () => {};
    // Once the turn is over, it opens, and the chat holds: the bot is silent, /live waits.
    expect(await (await askForPerson(handler, visitor)).json()).toEqual({ state: 'waiting' });
    expect((await read(handler, visitor)).state).toBe('waiting');
    expect((await message(handler, visitor)).status).toBe(409);

    // The handoff form: the same, while a turn runs.
    const formBot = makeHandler([
      define({ handoff: { live: true, form: 'contact' }, forms: [contact] }),
    ]);
    const other = await converse(formBot);
    const asked = (await (await askForPerson(formBot, other)).json()) as {
      form: { handle: string };
    };
    const busy = gate();
    const inTurn = gate();
    script = async () => {
      inTurn.open();
      await busy.wait;
    };
    const turning = message(formBot, other).then((response) => response.text());
    await inTurn.wait;
    const submit = () =>
      formBot(
        post(
          '/forms',
          {
            botId: 'support',
            resumeToken: other.resumeToken,
            form: asked.form.handle,
            values: { email: 'a@example.com' },
          },
          other.auth,
        ),
      );
    expect((await submit()).status).toBe(429);
    expect(channel.calls.filter((call) => call.kind === 'open')).toHaveLength(1);
    busy.open();
    await turning;
    await settled();
    script = async () => {};
    // The refused submission left the form open: sent again, it opens the chat.
    expect(await (await submit()).json()).toEqual({ state: 'sent', handoff: 'waiting' });
    expect((await read(formBot, other)).state).toBe('waiting');
  });

  it('checks the state again once a turn holds the conversation, and answers live_chat in the stream', async () => {
    const limits = createLimits({ store: memoryStore() });
    let opened = false;
    let visitor: Visitor | undefined;
    // Another instance opens a chat between the check before the stream and the turn's hold.
    const racing: Limits = {
      ...limits,
      lockConversation: async (bot, conversationId) => {
        if (visitor && !opened) {
          opened = true;
          await conversations.append(conversationId, [
            liveStateNote('waiting', Date.now(), 'memory:9'),
          ]);
        }
        return limits.lockConversation(bot, conversationId);
      },
    };
    const handler = makeHandler([define()], { limits: racing });
    visitor = await converse(handler);
    const before = turns.length;
    const raw = await (await message(handler, visitor, VISITOR_TEXT)).text();
    // As askdare-client's recorded stream has it, for the adapters' tests.
    expect(raw).toBe(
      readFileSync(
        new URL('../../../askdare-client/streams/error-live-chat.sse', import.meta.url),
        'utf8',
      ),
    );
    expect(
      new SseParser().push(raw).flatMap((each) => {
        const result = decodeEvent(each);
        return result.ok ? [result.event] : [];
      }),
    ).toEqual([{ type: 'error', code: 'live_chat', message: expect.any(String) }]);
    expect(turns.length).toBe(before);
    expect((await read(handler, visitor)).state).toBe('waiting');
    // The hold was released: the button answers at once, with the chat that waits.
    expect(await (await askForPerson(handler, visitor)).json()).toEqual({ state: 'waiting' });
  });

  it("waits for the model's turn to note its chat, however long the turn takes", async () => {
    const handler = makeHandler([define()]);
    script = async (request) => {
      const callId = 'call_slow';
      const result = await request.handoff?.run({
        callId,
        arguments: JSON.stringify({ reason: 'visitor_asked' }),
      });
      await request.conversations.append(request.conversationId, [
        { id: newItemId(), type: 'call', callId, name: 'handoff', arguments: '{}' },
        {
          id: newItemId(),
          type: 'call_output',
          callId,
          output: handoffOutput(result?.state ?? 'failed'),
        },
      ]);
      const target = channel.latestTarget() ?? '';
      const early = await handler(
        await channel.inbound(INBOUND, [
          { kind: 'message', ref: channel.refOf(target) ?? '', id: 'Ev1', text: 'Early' },
        ]),
      );
      expect(early.status).toBe(200);
      // The turn runs on for longer than an inbound event used to wait (20 seconds).
      await realSleep(50);
      clock += 45_000;
      await realSleep(900);
    };
    const visitor = await converse(handler);
    await settled();
    const state = await read(handler, visitor);
    expect(state.state).toBe('live');
    expect(state.messages.map((each) => each.text)).toEqual(['Early']);
    expect(closes()).toEqual([]);
  }, 20_000);

  it("doesn't end a chat a person joined after the timeout's read", async () => {
    const handler = makeHandler([define({ handoff: { live: { waitMinutes: 2 } } })]);
    const visitor = await waiting(handler);
    clock += 3 * 60_000;
    const base = conversations;
    // The person's first message lands between the read and the `missed` note.
    conversations = interjecting(
      base,
      (items) => states(items).includes('missed'),
      async () => {
        await base.append(visitor.conversationId, [
          liveStateNote('live', Date.now(), visitor.target),
          ...personItems('Just joined', Date.now()),
        ]);
      },
    );
    const other = makeHandler([define({ handoff: { live: { waitMinutes: 2 } } })]);
    const state = await read(other, visitor);
    expect(state.state).toBe('live');
    expect(state.messages.map((each) => each.text)).toEqual(['Just joined']);
    expect(closes()).toEqual([]);
    expect(states(await everything(visitor.conversationId))).toEqual(['waiting', 'live']);
  });

  it('shows a chat on an older history page as ended once the bot answers again', async () => {
    const handler = makeHandler([define()]);
    const visitor = await waiting(handler);
    await inbound(handler, [{ kind: 'message', ref: visitor.ref, id: 'Ev1', text: 'Hello' }]);
    await live(handler, visitor, { text: 'Thanks' });
    // Enough of the person's messages to push the chat's start to an older page.
    await personWrites(handler, visitor.ref, 60, 'Page');
    await inbound(handler, [{ kind: 'end', ref: visitor.ref, id: 'Ev-end' }]);
    expect((await message(handler, visitor)).status).toBe(200);
    const latest = await history(handler, visitor);
    expect(latest.before).toBeTypeOf('string');
    const older = await history(handler, visitor, latest.before);
    expect(older.messages[0]?.text).toBe('Hi');
    expect(older.messages[1]?.handoff).toEqual({ state: 'ended' });
    expect(
      [...latest.messages, ...older.messages].filter(
        (each) => each.handoff?.state === 'live' || each.handoff?.state === 'waiting',
      ),
    ).toEqual([]);
  });
});

onEachStore('a long live chat', (store) => {
  it('keeps its state within reach on a cold instance, however many messages it has', async () => {
    const handler = makeHandler([define()]);
    const visitor = await waiting(handler);
    // 600 of the person's messages: 1,200 items, past what one scan reads.
    await personWrites(handler, visitor.ref, 600, 'Long');
    await live(handler, visitor, { text: 'Still here.' });
    const items = await everything(visitor.conversationId);
    // The state note came forward as the chat grew.
    expect(states(items).filter((state) => state === 'live').length).toBeGreaterThan(2);
    // Another instance, with nothing remembered, reads it as going on.
    const cold = makeHandler([define()]);
    expect((await read(cold, visitor)).state).toBe('live');
    expect((await message(cold, visitor)).status).toBe(409);
    await inbound(cold, [{ kind: 'message', ref: visitor.ref, id: 'Ev-last', text: 'Last' }]);
    expect(closes()).toEqual([]);
  }, 60_000);

  it('stays over when it ends while the channel takes a message', async () => {
    const endings = {
      person: async (handler: RequestHandler, ref: string, id: string) => {
        await inbound(handler, [{ kind: 'end', ref, id }]);
      },
      quiet: async (handler: RequestHandler, _ref: string, _id: string, visitor: Visitor) => {
        clock += 6 * 60_000;
        expect((await read(handler, visitor)).state).toBe('ended');
      },
    };
    for (const [name, end] of Object.entries(endings)) {
      const bot = define({ handoff: { live: { idleMinutes: 5 } } });
      const handler = makeHandler([bot]);
      const visitor = await waiting(handler);
      // 200 items since the state note: the visitor's next message brings it forward.
      await personWrites(handler, visitor.ref, 100, `Long-${name}`);
      const before = states(await everything(visitor.conversationId)).length;
      const send = channel.send.bind(channel);
      const spy = vi.spyOn(channel, 'send').mockImplementationOnce(async (...args) => {
        await send(...args);
        // `inbound` waits for the work kept alive, which holds this very message by now.
        pending.length = 0;
        await end(handler, visitor.ref, `Ev-end-${name}`, visitor);
      });
      // The team has it, so it is stored, though the chat is over.
      expect((await live(handler, visitor, { text: 'One more thing' })).status).toBe(200);
      spy.mockRestore();
      const after = states(await everything(visitor.conversationId));
      expect(after.slice(before)).toEqual(['ended']);
      for (const reader of [handler, makeHandler([bot])]) {
        expect((await read(reader, visitor)).state).toBe('ended');
      }
      expect((await live(handler, visitor, { text: 'Again' })).status).toBe(409);
    }
  }, 60_000);

  it('brings its state note forward with the visitor’s messages too', async () => {
    const handler = makeHandler([define()]);
    const visitor = await waiting(handler);
    await personWrites(handler, visitor.ref, 100, 'Long');
    const before = states(await everything(visitor.conversationId)).length;
    expect((await live(handler, visitor, { text: 'Still here' })).status).toBe(200);
    const items = await everything(visitor.conversationId);
    expect(states(items).slice(before)).toEqual(['live']);
    expect((await read(makeHandler([define()]), visitor)).state).toBe('live');
  }, 60_000);

  it('reads a bounded number of items for a cursor it does not know', async () => {
    const handler = makeHandler([define()]);
    const visitor = await waiting(handler);
    await personWrites(handler, visitor.ref, 600, 'Long');
    let items = 0;
    const base = conversations;
    conversations = {
      ...base,
      page: async (id, options) => {
        const page = await base.page(id, options);
        items += page.items.length;
        return page;
      },
    };
    // On an instance that remembers the chat, and on a cold one.
    for (const reader of [makeHandler([define()]), makeHandler([define()])]) {
      for (const after of ['item_unknown', 'x'.repeat(256)]) {
        items = 0;
        const answer = await read(reader, visitor, { after });
        expect(answer.state).toBe('live');
        // The newest messages, and a cursor to go on from.
        expect(answer.messages.at(-1)?.text).toBe('Reply 599');
        // The state note, 250 items past it and the rest of a page, not the 1,000 a scan may read.
        expect(items).toBeLessThanOrEqual(600);
        items = 0;
        const next = await read(reader, visitor, { after: answer.after ?? '' });
        expect(next.messages).toEqual([]);
        expect(items).toBeLessThanOrEqual(50);
      }
    }
  }, 60_000);

  it('still finds every message after a cursor that newer state notes follow', async () => {
    const handler = makeHandler([define()]);
    const visitor = await waiting(handler);
    await personWrites(handler, visitor.ref, 95, 'Long');
    const { after } = await read(handler, visitor);
    // The state note comes forward among these, and the person ends the chat after the last one.
    await personWrites(handler, visitor.ref, 40, 'Hidden');
    expect(
      states(await everything(visitor.conversationId)).filter((s) => s === 'live'),
    ).toHaveLength(2);
    await inbound(handler, [{ kind: 'end', ref: visitor.ref, id: 'Ev-end' }]);
    for (const reader of [handler, makeHandler([define()])]) {
      const back = await read(reader, visitor, { after: after ?? '' });
      expect(back.state).toBe('ended');
      expect(back.messages.map((message) => message.text)).toEqual(
        Array.from({ length: 40 }, (_, index) => `Reply ${index}`),
      );
    }
  }, 60_000);

  it('brings a hidden tab every reply it missed, in order and once, whatever came after', async () => {
    // What another tab, the person or time did after the last reply the hidden tab missed.
    const afterwards = {
      nothing: async () => {},
      ended: async ({ handler, visitor, id }: Hidden) => {
        await inbound(handler, [{ kind: 'end', ref: visitor.ref, id: `${id}-end` }]);
      },
      'gone quiet': async ({ handler, visitor }: Hidden) => {
        clock += 6 * 60_000;
        await read(handler, visitor);
      },
      'ended, then the bot answered': async (hidden: Hidden) => {
        await afterwards.ended(hidden);
        await streamed(await message(hidden.handler, hidden.visitor));
      },
      'ended, then a second chat': async (hidden: Hidden) => {
        await afterwards.ended(hidden);
        await askForPerson(hidden.handler, hidden.visitor);
        await replies(hidden, 3, channel.refOf(channel.latestTarget() ?? ''));
      },
      'ended, the bot answered, then a second chat': async (hidden: Hidden) => {
        await afterwards['ended, then the bot answered'](hidden);
        await askForPerson(hidden.handler, hidden.visitor);
        await replies(hidden, 3, channel.refOf(channel.latestTarget() ?? ''));
      },
    };
    interface Hidden {
      readonly handler: RequestHandler;
      readonly visitor: Awaited<ReturnType<typeof waiting>>;
      readonly id: string;
      readonly texts: string[];
    }
    const replies = async (hidden: Hidden, count: number, ref = hidden.visitor.ref) => {
      for (let sent = 0; sent < count; sent += 20) {
        const events = Array.from({ length: Math.min(20, count - sent) }, () => {
          const text = `${hidden.id}-${hidden.texts.length}`;
          hidden.texts.push(text);
          return { kind: 'message' as const, ref, id: text, text };
        });
        await inbound(hidden.handler, events);
      }
    };
    const wrong: string[] = [];
    let run = 0;
    // Around the pages of 50 and 100 items and the state note's copy every 200; a reply is 2 items.
    // All of them in memory. A database pages the same way, slower: there, the edges of each.
    const [seens, unreads] =
      store === 'memory'
        ? [
            [0, 1, 24, 25, 49, 60, 74, 75, 98, 99, 100, 101, 125],
            [1, 24, 25, 26, 50, 74, 75, 97],
          ]
        : [
            [0, 25, 99, 100],
            [1, 25, 50, 97],
          ];
    for (const seen of seens) {
      for (const unread of unreads) {
        for (const [name, then] of Object.entries(afterwards)) {
          run += 1;
          const bot = define({
            handoff: { live: { idleMinutes: 5 }, limits: { perConversation: 5 } },
          });
          const handler = makeHandler([bot]);
          const visitor = await waiting(handler);
          const hidden: Hidden = { handler, visitor, id: `r${run}`, texts: [] };
          await replies(hidden, seen);
          const { after } = await read(handler, visitor);
          await replies(hidden, unread);
          await then(hidden);
          const expected = hidden.texts.slice(seen);
          for (const reader of [handler, makeHandler([bot])]) {
            const back = await read(reader, visitor, { after: after ?? '' });
            const got = back.messages.map((each) => each.text);
            if (got.join() !== expected.join()) {
              wrong.push(
                `${seen} read, ${unread} unread, ${name}: ${got.length} of ${expected.length}`,
              );
            }
            // The cursor moved past them: nothing comes twice.
            const next = await read(reader, visitor, { after: back.after ?? '' });
            if (next.messages.length > 0) wrong.push(`${seen}, ${unread}, ${name}: again`);
          }
        }
      }
    }
    expect(run).toBe(seens.length * unreads.length * 6);
    expect(wrong).toEqual([]);
  }, 120_000);

  it('fails closed when its state is out of reach, until the person writes or it goes quiet', async () => {
    const handler = makeHandler([define({ handoff: { live: { idleMinutes: 5 } } })]);
    const visitor = await waiting(handler);
    // A chat whose state note is further back than a scan reads, as a store might hold one
    // written before the note came forward.
    const at = Date.now();
    const filler: StoredItem[] = [];
    for (let index = 0; index < 300; index += 1) {
      filler.push(...personItems(`Old ${index}`, at), ...visitorItems(`Mine ${index}`, at));
    }
    for (let index = 0; index < filler.length; index += 200) {
      await conversations.append(visitor.conversationId, filler.slice(index, index + 200));
    }
    const cold = () => makeHandler([define({ handoff: { live: { idleMinutes: 5 } } })]);
    // The bot stays silent, the button opens nothing, and /live says a chat goes on.
    expect((await message(cold(), visitor)).status).toBe(409);
    expect(await (await askForPerson(cold(), visitor)).json()).toEqual({ state: 'live' });
    expect(channel.calls.filter((call) => call.kind === 'open')).toHaveLength(1);
    expect((await read(cold(), visitor)).state).toBe('live');
    // Without the target, the visitor's message can't be sent: they may try again.
    expect((await live(cold(), visitor, { text: 'Hello?' })).status).toBe(502);
    // The person's message notes the chat again, with its target.
    await inbound(cold(), [{ kind: 'message', ref: visitor.ref, id: 'Ev-back', text: 'Back' }]);
    const back = await read(cold(), visitor);
    expect(back.state).toBe('live');
    expect(back.messages.map((each) => each.text)).toEqual(['Back']);
    expect((await live(cold(), visitor, { text: 'Hello!' })).status).toBe(200);
    expect(channel.calls.at(-1)).toMatchObject({ kind: 'send', target: visitor.target });
  }, 60_000);

  it('ends a chat out of reach once it goes quiet for idleMinutes', async () => {
    const handler = makeHandler([define({ handoff: { live: { idleMinutes: 5 } } })]);
    const visitor = await waiting(handler);
    const at = Date.now();
    const filler: StoredItem[] = [];
    for (let index = 0; index < 600; index += 1) filler.push(...personItems(`Old ${index}`, at));
    for (let index = 0; index < filler.length; index += 200) {
      await conversations.append(visitor.conversationId, filler.slice(index, index + 200));
    }
    const cold = () => makeHandler([define({ handoff: { live: { idleMinutes: 5 } } })]);
    expect((await message(cold(), visitor)).status).toBe(409);
    clock += 5 * 60_000;
    expect((await read(cold(), visitor)).state).toBe('ended');
    expect((await message(cold(), visitor)).status).toBe(200);
  }, 60_000);
});

describe('POST /live', () => {
  it('answers 404 for a bot without live chat, and needs the conversation of the token', async () => {
    const plain = makeHandler([define({ handoff: true })]);
    const visitor = await converse(plain);
    expect((await live(plain, visitor)).status).toBe(404);

    const handler = makeHandler([define()]);
    const someone = await converse(handler);
    const other = await converse(handler);
    // Another visitor's resume token: refused, as on every endpoint.
    const stolen = await handler(
      post('/live', { botId: 'support', resumeToken: someone.resumeToken }, other.auth),
    );
    expect(stolen.status).toBe(404);
    // Same-origin, as on every endpoint.
    const foreign = await handler(
      post(
        '/live',
        { botId: 'support', resumeToken: someone.resumeToken },
        { ...someone.auth, origin: 'https://evil.example' },
      ),
    );
    expect(foreign.status).toBe(401);
  });

  it('answers ended with no messages for a conversation without a live chat', async () => {
    const handler = makeHandler([define()]);
    const visitor = await converse(handler);
    const state = await read(handler, visitor);
    expect(state).toMatchObject({ state: 'ended', messages: [] });
    const refused = await live(handler, visitor, { text: 'Hello?' });
    expect(refused.status).toBe(409);
    expect(channel.calls.filter((call) => call.kind === 'send')).toEqual([]);
  });

  it("limits the visitor's messages per minute, per IP and per conversation", async () => {
    const handler = makeHandler([
      define({ handoff: { live: { limits: { perMinute: 2, perConversation: 3 } } } }),
    ]);
    const visitor = await waiting(handler);
    expect((await live(handler, visitor, { text: 'one' })).status).toBe(200);
    expect((await live(handler, visitor, { text: 'two' })).status).toBe(200);
    expect((await live(handler, visitor, { text: 'three' })).status).toBe(429);
    clock += 61_000;
    expect((await live(handler, visitor, { text: 'three' })).status).toBe(200);
    clock += 61_000;
    // The conversation's own limit, whatever the minute.
    expect((await live(handler, visitor, { text: 'four' })).status).toBe(429);
    expect(channel.calls.filter((call) => call.kind === 'send')).toHaveLength(3);
  });

  it("limits a visitor's messages by IP across visitors", async () => {
    const handler = makeHandler([define({ handoff: { live: { limits: { perMinute: 1 } } } })]);
    const first = await waiting(handler);
    const second = await waiting(handler);
    expect((await live(handler, first, { text: 'one' })).status).toBe(200);
    // Same IP (`test`), another visitor and conversation.
    expect((await live(handler, second, { text: 'two' })).status).toBe(429);
  });

  it("checks the message's length against maxInputChars", async () => {
    const handler = makeHandler([define({ limits: { maxInputChars: 10 } })]);
    const visitor = await waiting(handler);
    const long = await live(handler, visitor, { text: 'x'.repeat(11) });
    expect(long.status).toBe(400);
    expect(await long.json()).toMatchObject({ error: { key: 'error.messageLength' } });
    expect((await live(handler, visitor, { text: '   ' })).status).toBe(400);
  });

  it('has a burst limit on reads', async () => {
    const handler = makeHandler([define()]);
    const visitor = await waiting(handler);
    let status = 200;
    for (let index = 0; index < 70 && status === 200; index += 1) {
      status = (await live(handler, visitor)).status;
    }
    expect(status).toBe(429);
  });

  it('limits reads by IP across visitors, at 30 open chats that all read every 3 seconds', async () => {
    const handler = makeHandler([define({ limits: { sessionsPerIpPerHour: 1_000 } })]);
    const visitors: Visitor[] = [];
    // Their own addresses, so only the reads below count for the shared one.
    for (let index = 0; index < 31; index += 1) {
      visitors.push(await converse(handler, `198.51.100.${index}`));
    }
    const poll = async (visitor: Visitor, ip = '203.0.113.7') =>
      (
        await handler(
          post(
            '/live',
            { botId: 'support', resumeToken: visitor.resumeToken },
            { ...visitor.auth, 'x-test-ip': ip },
          ),
        )
      ).status;
    for (const visitor of visitors.slice(0, 30)) {
      for (let index = 0; index < 20; index += 1) expect(await poll(visitor)).toBe(200);
    }
    const [last] = visitors.slice(-1);
    if (!last) throw new Error('no visitor');
    expect(await poll(last)).toBe(429);
    // Another address reads on, and a minute later this one does too.
    expect(await poll(last, '203.0.113.8')).toBe(200);
    clock += 61_000;
    expect(await poll(last)).toBe(200);
  });
});

describe('the token reservation after a live chat', () => {
  it("counts the visitor's and the person's messages, once each, and never fails on it", async () => {
    const store = memoryStore();
    let broken = false;
    const handler = makeHandler([define()], {
      limits: createLimits({
        store: {
          shared: true,
          hit: async (key, windowMs, amount) => {
            if (broken && key.startsWith('ask:ci:')) throw new Error(`down ${VISITOR_TEXT}`);
            return store.hit(key, windowMs, amount);
          },
        },
      }),
    });
    const visitor = await waiting(handler);
    const size = async () => (await store.hit(`ask:ci:${visitor.conversationId}`, 60_000, 0)).count;
    const before = await size();
    expect((await live(handler, visitor, { text: 'v'.repeat(2_000) })).status).toBe(200);
    const visitors = (await size()) - before;
    // The text at the estimate's 2 characters a token, and its short note.
    expect(visitors).toBeGreaterThanOrEqual(1_000);
    expect(visitors).toBeLessThan(1_200);
    const event = {
      kind: 'message' as const,
      ref: visitor.ref,
      id: 'Ev-long',
      text: 'p'.repeat(3_000),
    };
    await inbound(handler, [event]);
    const persons = (await size()) - before - visitors;
    expect(persons).toBeGreaterThanOrEqual(1_500);
    expect(persons).toBeLessThan(1_800);
    // The vendor's retry, a read, and a message that wasn't stored add nothing.
    const total = await size();
    await inbound(handler, [event]);
    await read(handler, visitor);
    channel.failNext('send');
    expect((await live(handler, visitor, { text: 'x'.repeat(2_000) })).status).toBe(502);
    expect(await size()).toBe(total);

    // A counter that fails doesn't fail the message, which would make the sender send it twice.
    errors.length = 0;
    broken = true;
    expect((await live(handler, visitor, { text: VISITOR_TEXT })).status).toBe(200);
    await inbound(handler, [{ ...event, id: 'Ev-again', text: 'Once' }]);
    broken = false;
    expect(errors).toHaveLength(2);
    expectNoValues(VISITOR_TEXT);
    const items = JSON.stringify(await everything(visitor.conversationId));
    expect(items.split('Once')).toHaveLength(2);
    // The bot's next turn reserves it, and settles it to what the model really read.
    await inbound(handler, [{ kind: 'end', ref: visitor.ref, id: 'Ev-end' }]);
    await streamed(await message(handler, visitor));
    await settled();
    expect(await size()).toBe(before);
  });

  it('counts the message that notes a chat out of reach again', async () => {
    const store = memoryStore();
    const handler = makeHandler([define()], { limits: createLimits({ store }) });
    const visitor = await waiting(handler);
    const filler: StoredItem[] = [];
    for (let index = 0; index < 600; index += 1) filler.push(...personItems('Old', Date.now()));
    for (let index = 0; index < filler.length; index += 200) {
      await conversations.append(visitor.conversationId, filler.slice(index, index + 200));
    }
    const cold = makeHandler([define()], { limits: createLimits({ store }) });
    const size = async () => (await store.hit(`ask:ci:${visitor.conversationId}`, 60_000, 0)).count;
    const before = await size();
    await inbound(cold, [
      { kind: 'message', ref: visitor.ref, id: 'Ev-back', text: 'b'.repeat(2_000) },
    ]);
    expect((await size()) - before).toBeGreaterThanOrEqual(1_000);
  }, 60_000);
});

describe("the bot's input checks on the visitor's live messages", () => {
  const sent = () => channel.calls.flatMap((call) => (call.kind === 'send' ? [call.text] : []));
  /** What the conversation keeps, without the items' random IDs, which can hold any digits. */
  const stored = async (visitor: Visitor): Promise<string> =>
    JSON.stringify((await everything(visitor.conversationId)).map(({ id: _id, ...item }) => item));
  /** The fake gateway with moderation, which flags what `flag` matches. */
  const moderated = (flag: RegExp, seen: string[][] = []) => ({
    gateway: (): ModelGateway => ({
      ...gateway,
      moderate: async ({ input }) => {
        seen.push([...input]);
        const flagged = input.some((text) => flag.test(text));
        return { flagged, categories: flagged ? ['harassment'] : [] };
      },
    }),
  });

  it('neither sends nor stores a blocked message, and explains it as /messages does', async () => {
    const onInput = vi.fn((text: string) =>
      text.includes(VISITOR_TEXT)
        ? ({ action: 'block', message: 'No card numbers, please.' } as const)
        : undefined,
    );
    const handler = makeHandler([define({ onInput })]);
    const visitor = await waiting(handler);
    onInput.mockClear();
    const response = await live(handler, visitor, { text: VISITOR_TEXT });
    expect(response.status).toBe(422);
    const { error } = (await response.json()) as { error: { code: string; message: string } };
    expect(error).toMatchObject({ code: 'content_blocked', message: 'No card numbers, please.' });
    expect(onInput).toHaveBeenCalledTimes(1);
    expect(sent()).toEqual([]);
    expect(await stored(visitor)).not.toContain(VISITOR_TEXT);
    // Reported as a blocked turn is, by what blocked it and never by its content.
    expect(errors).toEqual(['content_blocked: No card numbers, please.']);
    expectNoValues(VISITOR_TEXT);
    // The chat goes on: another message reaches the person.
    expect((await live(handler, visitor, { text: 'Fine now' })).status).toBe(200);
    expect(sent()).toEqual(['Fine now']);
    // The same explanation as a turn's.
    await inbound(handler, [{ kind: 'end', ref: visitor.ref, id: 'Ev-end' }]);
    const turn = await streamed(await message(handler, visitor, VISITOR_TEXT));
    expect(turn.at(-1)).toMatchObject({ type: 'error', ...error });
  });

  it('sends and stores the redacted text only', async () => {
    const onInput = (text: string) => ({
      action: 'redact' as const,
      text: text.replace(VISITOR_TEXT, '[removed]'),
    });
    const handler = makeHandler([define({ onInput })]);
    const visitor = await waiting(handler);
    expect((await live(handler, visitor, { text: `My card: ${VISITOR_TEXT}` })).status).toBe(200);
    expect(sent()).toEqual(['My card: [removed]']);
    expect(await stored(visitor)).toContain('My card: [removed]');
    expect(await stored(visitor)).not.toContain(VISITOR_TEXT);
  });

  it('moderates what onInput left, in that order, with the localized text by default', async () => {
    const seen: string[][] = [];
    const handler = makeHandler(
      [
        define({
          onInput: (text) => ({ action: 'redact', text: text.replace('secret', 'gone') }),
          moderation: { model: 'moderation-model' },
        }),
      ],
      moderated(/awful/, seen),
    );
    const visitor = await waiting(handler);
    seen.length = 0;
    const refused = await live(handler, visitor, { text: 'secret awful' });
    expect(refused.status).toBe(422);
    expect(await refused.json()).toMatchObject({ error: { key: 'error.content_blocked' } });
    expect(seen).toEqual([['gone awful']]);
    expect(sent()).toEqual([]);
  });

  it("gives the hook the visitor's language, as a turn does", async () => {
    const locales: string[] = [];
    const handler = makeHandler([
      define({
        onInput: (_, { locale }) => {
          locales.push(locale);
          return undefined;
        },
      }),
    ]);
    const visitor = await waiting(handler);
    locales.length = 0;
    const say = (fields: Record<string, unknown>) =>
      handler(
        post(
          '/live',
          { botId: 'support', resumeToken: visitor.resumeToken, text: 'Hej', ...fields },
          visitor.auth,
        ),
      );
    expect((await say({ locale: 'pl' })).status).toBe(200);
    // A client that sends none, such as one from before the field.
    expect((await say({})).status).toBe(200);
    expect(locales).toEqual(['pl', 'en']);
    expect((await say({ locale: 'not a tag' })).status).toBe(400);
  });

  it('lets the message through when a check fails, and times out with the turn deadline', async () => {
    const failing = makeHandler(
      [
        define({
          onInput: () => {
            throw new RangeError(VISITOR_TEXT);
          },
          moderation: { model: 'moderation-model' },
        }),
      ],
      {
        gateway: () => ({
          ...gateway,
          moderate: async () => {
            throw new AskdareError('upstream_error');
          },
        }),
      },
    );
    const visitor = await waiting(failing);
    expect((await live(failing, visitor, { text: 'Hello' })).status).toBe(200);
    expect(sent()).toEqual(['Hello']);
    expectNoValues(VISITOR_TEXT);

    let hang = false;
    const slow = makeHandler([
      define({
        limits: { turnTimeoutMs: 1_000 },
        onInput: () => (hang ? new Promise(() => {}) : undefined),
      }),
    ]);
    const other = await waiting(slow);
    hang = true;
    const late = await live(slow, other, { text: 'Hello again' });
    expect(late.status).toBe(504);
    expect(await late.json()).toMatchObject({ error: { code: 'timeout' } });
    expect(sent()).toEqual(['Hello']);
  });

  it('checks a message once, only when it may go, and not again when the store is busy', async () => {
    const onInput = vi.fn(() => undefined);
    const bot = define({ onInput, handoff: { live: { limits: { perMinute: 1 } } } });
    const base = conversations;
    let conflicts = 0;
    conversations = {
      ...base,
      append: async (id, items, options) => {
        if (JSON.stringify(items).includes('Once') && conflicts < 2) {
          conflicts += 1;
          throw new VersionConflictError(1, 2);
        }
        return base.append(id, items, options);
      },
    };
    const handler = makeHandler([bot]);
    const visitor = await waiting(handler);
    onInput.mockClear();
    // Refused by its length: no check.
    expect((await live(handler, visitor, { text: 'x'.repeat(4_001) })).status).toBe(400);
    expect(onInput).not.toHaveBeenCalled();
    expect((await live(handler, visitor, { text: 'Once' })).status).toBe(200);
    expect(conflicts).toBe(2);
    expect(onInput).toHaveBeenCalledTimes(1);
    // Over the limit, or in a chat that is over: no check either.
    expect((await live(handler, visitor, { text: 'Twice' })).status).toBe(429);
    clock += 61_000;
    await inbound(handler, [{ kind: 'end', ref: visitor.ref, id: 'Ev-end' }]);
    expect((await live(handler, visitor, { text: 'Late' })).status).toBe(409);
    // Reads run none.
    await read(handler, visitor);
    expect(onInput).toHaveBeenCalledTimes(1);
    expect(sent()).toEqual(['Once']);
  });

  it("doesn't send a message whose chat ended during the check", async () => {
    let during: (() => Promise<void>) | undefined;
    const handler = makeHandler([
      define({
        onInput: async () => {
          await during?.();
          return undefined;
        },
      }),
    ]);
    const visitor = await waiting(handler);
    during = async () => {
      during = undefined;
      // `inbound` waits for the work kept alive, which holds this very message by now.
      pending.length = 0;
      await inbound(handler, [{ kind: 'end', ref: visitor.ref, id: 'Ev-end' }]);
    };
    const response = await live(handler, visitor, { text: 'Too late' });
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ error: { code: 'live_chat' } });
    expect(sent()).toEqual([]);
    expect(await stored(visitor)).not.toContain('Too late');
  });

  it.each(['before the check', 'during the check', 'while it is sent'] as const)(
    'delivers a message whose visitor left the page %s, once, and keeps the work alive',
    async (moment) => {
      const controller = new AbortController();
      const leave = (now: typeof moment): void => {
        if (now === moment) controller.abort();
      };
      const visitor = await waiting(makeHandler([define()]));
      // A store that gives up with the request, as one over HTTP does.
      const base = conversations;
      conversations = {
        ...base,
        info: async (id, signal) => {
          leave('before the check');
          signal?.throwIfAborted();
          return base.info(id, signal);
        },
        page: async (id, options) => {
          options?.signal?.throwIfAborted();
          return base.page(id, options);
        },
      };
      const send = channel.send.bind(channel);
      vi.spyOn(channel, 'send').mockImplementation(async (...args) => {
        leave('while it is sent');
        await send(...args);
      });
      errors.length = 0;
      pending.length = 0;
      const request = post(
        '/live',
        { botId: 'support', resumeToken: visitor.resumeToken, text: 'My card is 4111' },
        visitor.auth,
      );
      const handler = makeHandler([
        define({
          onInput: async (text) => {
            leave('during the check');
            return { action: 'redact', text: text.replace('4111', '[card]') };
          },
        }),
      ]);
      await handler(new Request(request, { signal: controller.signal })).catch(() => undefined);
      expect(controller.signal.aborted).toBe(true);
      // A serverless host may stop a function whose client is gone, unless it is told to wait.
      expect(pending.length).toBeGreaterThan(0);
      await settled();
      expect(sent()).toEqual(['My card is [card]']);
      expect(await stored(visitor)).toContain('My card is [card]');
      // With its words: the digits alone can turn up in an ID or a time.
      expect(await stored(visitor)).not.toContain('card is 4111');
      expect(errors).toEqual([]);
      expect((await read(makeHandler([define()]), visitor)).state).toBe('waiting');
    },
  );

  it('costs a bot without input checks no call, not even with output checks', async () => {
    const calls: string[] = [];
    const handler = makeHandler([define({ onOutput: () => undefined })], {
      gateway: () => {
        calls.push('gateway');
        return gateway;
      },
    });
    const visitor = await waiting(handler);
    calls.length = 0;
    const pages = vi.spyOn(conversations, 'page');
    expect((await live(handler, visitor, { text: 'Hello' })).status).toBe(200);
    expect(calls).toEqual([]);
    // One read for the state and one for the answer, as before.
    expect(pages).toHaveBeenCalledTimes(2);
  });
});

describe('the inbound route', () => {
  it('needs no origin or access token, only the channel signature', async () => {
    const handler = makeHandler([define()]);
    const visitor = await waiting(handler);
    const request = await channel.inbound(INBOUND, [
      { kind: 'message', ref: visitor.ref, id: 'Ev1', text: 'Hello' },
    ]);
    expect(request.headers.get('origin')).toBeNull();
    expect((await handler(request)).status).toBe(200);
    await settled();
    expect((await read(handler, visitor)).state).toBe('live');
  });

  it('refuses a forged signature and applies nothing', async () => {
    const handler = makeHandler([define()]);
    const visitor = await waiting(handler);
    const response = await inbound(
      handler,
      [{ kind: 'message', ref: visitor.ref, id: 'Ev1', text: 'Forged' }],
      { secret: 'not-the-secret' },
    );
    expect(response.status).toBe(401);
    const body = (await response.json()) as { error: { message: string } };
    expect(body.error.message).not.toMatch(/signature/i);
    expect((await read(handler, visitor)).state).toBe('waiting');
  });

  it('refuses a request outside the timestamp window, a replay of an old one', async () => {
    const handler = makeHandler([define()]);
    const visitor = await waiting(handler);
    const response = await inbound(
      handler,
      [{ kind: 'message', ref: visitor.ref, id: 'Ev1', text: 'Old' }],
      { at: clock - 6 * 60_000 },
    );
    expect(response.status).toBe(401);
    expect((await read(handler, visitor)).messages).toEqual([]);
  });

  it('applies an event ID once, across requests and handlers', async () => {
    const limitsStore = memoryStore();
    const handler = makeHandler([define()], {
      limits: createLimits({ store: limitsStore }),
    });
    const other = makeHandler([define()], { limits: createLimits({ store: limitsStore }) });
    const visitor = await waiting(handler);
    const event = { kind: 'message' as const, ref: visitor.ref, id: 'Ev1', text: 'Once' };
    await inbound(handler, [event]);
    await inbound(other, [event]);
    await inbound(handler, [event, event]);
    expect((await read(handler, visitor)).messages).toHaveLength(1);
  });

  it('closes a chat whose reference does not open, once', async () => {
    const handler = makeHandler([define()]);
    await waiting(handler);
    const forged = 'eyJhbGciOiJkaXIiLCJlbmMiOiJBMjU2R0NNIn0..AAAA.BBBB.CCCC';
    await inbound(handler, [
      { kind: 'message', ref: forged, id: 'Ev1', target: 'C1:111.222', text: 'Hi' },
    ]);
    await inbound(handler, [
      { kind: 'message', ref: forged, id: 'Ev2', target: 'C1:111.222', text: 'Hi' },
    ]);
    expect(closes()).toEqual([{ kind: 'close', target: 'C1:111.222', reason: 'gone' }]);
  });

  it("refuses a reference sealed for another bot or another bot's handler", async () => {
    const handler = makeHandler([define()]);
    const visitor = await waiting(handler);
    // A reference for a bot this handler doesn't have.
    const foreign = await tokens.sealLiveReference({
      botId: 'sales',
      conversationId: visitor.conversationId,
      handoffId: 'ho_1',
    });
    await inbound(handler, [
      { kind: 'message', ref: foreign, id: 'Ev1', target: visitor.target, text: 'Hijack' },
    ]);
    expect((await read(handler, visitor)).messages).toEqual([]);
    // Another token type sealed with the same secret is no reference either.
    const resume = visitor.resumeToken;
    await inbound(handler, [
      { kind: 'message', ref: resume, id: 'Ev2', target: visitor.target, text: 'Hijack' },
    ]);
    expect((await read(handler, visitor)).messages).toEqual([]);
  });

  it("applies an event only to its own chat's target", async () => {
    const handler = makeHandler([define()]);
    const visitor = await waiting(handler);
    await inbound(handler, [
      { kind: 'message', ref: visitor.ref, id: 'Ev1', target: 'other:thread', text: 'Wrong' },
    ]);
    expect((await read(handler, visitor)).messages).toEqual([]);
    expect(closes()).toEqual([{ kind: 'close', target: 'other:thread', reason: 'gone' }]);
  });

  it('closes the chat of a deleted conversation as gone', async () => {
    const handler = makeHandler([define()]);
    const visitor = await waiting(handler);
    await conversations.delete(visitor.conversationId);
    await inbound(handler, [{ kind: 'message', ref: visitor.ref, id: 'Ev1', text: 'Hello?' }]);
    expect(closes()).toEqual([{ kind: 'close', target: visitor.target, reason: 'gone' }]);
  });

  it('caps the body at 64 KB and limits requests per IP', async () => {
    const handler = makeHandler([define()]);
    const big = new Request(INBOUND, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: 'x'.repeat(64 * 1024 + 1),
    });
    expect((await handler(big)).status).toBe(400);
    let status = 401;
    for (let index = 0; index < 601 && status === 401; index += 1) {
      status = (
        await handler(
          new Request(INBOUND, {
            method: 'POST',
            headers: { 'x-test-ip': '203.0.113.9' },
            body: '{}',
          }),
        )
      ).status;
    }
    expect(status).toBe(429);
  });

  it('refuses events with 503 while the kill switch is on, and applies the retry after it', async () => {
    let disabled = false;
    const handler = makeHandler([define()], {
      limits: createLimits({ store: memoryStore(), disabled: () => disabled }),
    });
    const visitor = await waiting(handler);
    const event = {
      kind: 'message' as const,
      ref: visitor.ref,
      id: 'Ev-off',
      text: 'While off',
    };
    disabled = true;
    const received = vi.spyOn(channel, 'receive');
    const refused = await inbound(handler, [event]);
    // 503, not 2xx: the vendor sends the event again. Not 4xx: the request itself was fine.
    expect(refused.status).toBe(503);
    expect(await refused.json()).toMatchObject({ error: { code: 'bot_unavailable' } });
    expect(received).not.toHaveBeenCalled();
    expect(JSON.stringify(await everything(visitor.conversationId))).not.toContain('While off');
    expect(closes()).toEqual([]);
    // Switched back on within the vendor's retries, nothing is lost.
    disabled = false;
    expect((await inbound(handler, [event])).status).toBe(200);
    const back = await read(handler, visitor);
    expect(back.state).toBe('live');
    expect(back.messages.map((message) => message.text)).toEqual(['While off']);
  });

  it('answers 404 at another name, and without a channel', async () => {
    const handler = makeHandler([define()]);
    const response = await handler(
      await memoryLiveChannel({ name: 'other' }).inbound(`${BASE}/handoff/other`, []),
    );
    expect(response.status).toBe(404);
    const none = makeHandler([define({ handoff: true })], {
      liveChannel: undefined,
      onHandoff: () => {},
    });
    expect((await none(await channel.inbound(INBOUND, []))).status).toBe(404);
  });

  it('retries the append while the conversation is busy, then applies it', async () => {
    let refusals = 2;
    const busy: ConversationStore = {
      ...conversations,
      append: async (id, items, options) => {
        if (items.some((item) => item.type === 'message' && item.role === 'assistant')) {
          if (refusals === 2) {
            refusals -= 1;
            // OpenAI refuses an append while a response holds the conversation (a 400).
            throw new AskdareError('upstream_error');
          }
          if (refusals === 1) {
            refusals -= 1;
            throw new VersionConflictError(0, 1);
          }
        }
        return conversations.append(id, items, options);
      },
    };
    vi.mocked(Date.now).mockRestore();
    const handler = makeHandler([define()], { conversations: busy });
    const visitor = await waiting(handler);
    await inbound(handler, [{ kind: 'message', ref: visitor.ref, id: 'Ev1', text: 'Retried' }]);
    expect(refusals).toBe(0);
    expect((await read(handler, visitor)).messages.map((each) => each.text)).toEqual(['Retried']);
  });
});

describe('the port helpers', () => {
  it("cut a person's text where the protocol counts, never inside a character", () => {
    const text = `${'a'.repeat(3000)}${'😀'.repeat(600)}`;
    const cut = liveText(text) ?? '';
    expect(cut.length).toBeLessThanOrEqual(4000);
    expect(cut.length).toBeGreaterThanOrEqual(3999);
    expect(cut.endsWith('😀')).toBe(true);
    // No lone surrogate: the cut kept whole characters.
    expect(cut).toBe(`${'a'.repeat(3000)}${'😀'.repeat(500)}`);
    const message = {
      id: 'msg_1',
      role: 'assistant',
      text: cut,
      citations: [],
      attachments: 0,
      author: 'person',
    };
    expect(liveResponseSchema.safeParse({ state: 'live', messages: [message] }).success).toBe(true);
  });

  it('keep names plain and drop events that break the shape', () => {
    expect(personName('  Anna‮ Kowalska ')).toBe('Anna Kowalska');
    expect(personName('x'.repeat(100))).toHaveLength(64);
    expect(personName('<>')).toBeUndefined();
    expect(checkedLiveEvent({ kind: 'message', ref: 'a.b', id: 'e', target: 't', text: '' })).toBe(
      undefined,
    );
    expect(
      checkedLiveEvent({ kind: 'message', ref: 'a.b', id: 'e', target: 'bad target', text: 'x' }),
    ).toBeUndefined();
    expect(checkedLiveEvent({ kind: 'nope', ref: 'a', id: 'e', target: 't' })).toBeUndefined();
    expect(
      checkedLiveEvent({ kind: 'message', ref: 'a', id: 'e', target: 't', text: 'y'.repeat(5000) }),
    ).toMatchObject({ text: 'y'.repeat(4000) });
  });
});
