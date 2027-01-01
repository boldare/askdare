import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { memoryAdminStore } from '../admin/memory';
import type { AdminCountEvent, AdminStore } from '../admin/port';
import { type Bot, type BotDefinition, createBot } from '../bot/define-bot';
import { personItems, storedLiveNote, visitorItems } from '../conversations/handoff-notes';
import { newItemId, visitorItem } from '../conversations/items';
import { memoryConversations } from '../conversations/memory';
import {
  type ConversationStore,
  type StoredItem,
  VersionConflictError,
} from '../conversations/port';
import { AskdareError } from '../errors';
import type { ModelGateway, TurnRequest } from '../gateway';
import type { LiveChannel } from '../handoff/live';
import type { HandoffTransport } from '../handoff/report';
import { createLimits, type Limits } from '../limits/limits';
import { memoryStore, type RateLimitStore } from '../limits/store';
import type { DoctorCheck, DoctorReport } from '../protocol/doctor';
import type { ProtocolEvent } from '../protocol/events';
import { decodeEvent, SseParser } from '../protocol/sse';
import { createTokenService, type TokenService } from '../security/tokens';
import { memoryLiveChannel } from '../testing/memory-live-channel';
import { adminWriter } from './admin-records';
import {
  type ChatHandlerAdminConsoleLiveOptions,
  liveConsole,
  livePlaces,
  resolveConsoleLive,
} from './console-live';
import type { EmbedAssets } from './embed-page';
import { createRequestHandler, type RequestHandler } from './handler';
import { createLiveChats, type LiveChats } from './live';
import { codeLiveSettings, type EffectiveLiveSettings } from './live-settings';

// Joining a conversation nobody asked about from the admin console (ADR-0055, decision 8): the
// server's `join`, the route's refusals at startup, `doctor`, and the store read `POST /live`
// saves. The console's side is another instance's `LiveChats` over the same stores.

const APP = 'https://app.example.com';
const BASE = `${APP}/api/chat`;
/** Values that must never reach a log line or an error report. */
const JOIN_TEXT = 'join-private-words-17';
const COLLEAGUE = 'Tomasz Nowakowski';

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

const gateway: ModelGateway = {
  deleteFiles: async () => {},
  transcribe: async () => ({ text: '', seconds: 0 }),
  uploadFile: async () => 'file-1',
  diagnose: async () => [],
  runTurn: async (request) => {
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

let clock: number;
let tokens: TokenService;
let conversations: ConversationStore;
let store: AdminStore;
let limitsStore: RateLimitStore;
let errors: string[];
let logged: string[];
let pending: Promise<unknown>[];
let counted: AdminCountEvent[];
/** How far the console's retries moved its clock past the test's. */
let drift: number;
let addresses = 0;
let joins = 0;

beforeEach(async () => {
  clock = Date.UTC(2026, 11, 31, 10);
  vi.spyOn(Date, 'now').mockImplementation(() => clock);
  tokens = await createTokenService({ secret: 'bGl2ZS1qb2luLXRlc3RzLXNlY3JldC0xMjM0NTY3ODkw' });
  conversations = memoryConversations();
  const base = memoryAdminStore();
  counted = [];
  store = {
    ...base,
    count: async (event, signal) => {
      counted.push(event);
      await base.count(event, signal);
    },
  };
  limitsStore = memoryStore();
  errors = [];
  logged = [];
  pending = [];
  drift = 0;
  script = async () => {};
  for (const method of ['error', 'warn', 'log', 'info'] as const) {
    vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
      logged.push(args.map(String).join(' '));
    });
  }
});

afterEach(() => {
  vi.restoreAllMocks();
});

const onError = (error: { code: string; message: string }): void => {
  errors.push(`${error.code}: ${error.message}`);
};

const define = (live: Record<string, unknown> = {}, definition: Partial<BotDefinition> = {}): Bot =>
  createBot({
    id: 'support',
    model: 'test-model',
    instructions: 'Help.',
    handoff: { live: { join: true, ...live } },
    ...definition,
  });

interface Setup {
  readonly live?: ChatHandlerAdminConsoleLiveOptions | undefined;
  readonly onHandoff?: HandoffTransport | undefined;
  readonly conversations?: ConversationStore | undefined;
  readonly limits?: Limits | undefined;
  /** A live channel beside the console. */
  readonly liveChannel?: LiveChannel | undefined;
}

const writer = () => adminWriter(store, { transcripts: false, retentionDays: 30, onError });

const optionsOf = (setup: Setup) => {
  const options = resolveConsoleLive(setup.live ?? { offer: 'always' }, {
    onHandoff: setup.onHandoff,
    liveChannel: setup.liveChannel !== undefined,
  });
  if (!options) throw new Error('no console');
  return options;
};

function makeHandler(bots: readonly Bot[], setup: Setup = {}): RequestHandler {
  return createRequestHandler({
    openaiFiles: () => gateway,
    bots,
    basePath: '/api/chat',
    assets,
    gateway: () => gateway,
    conversations: setup.conversations ?? conversations,
    tokens: async () => tokens,
    limits: setup.limits ?? createLimits({ store: limitsStore }),
    clientIp: (request) => request.headers.get('x-test-ip') ?? 'test',
    onError,
    onHandoff: setup.onHandoff,
    liveChannel: setup.liveChannel,
    consoleLive: optionsOf(setup),
    waitUntil: (work) => pending.push(work),
    admin: { retentionDays: 30, writer: writer() },
  });
}

/** The console's side: another instance's live chats over the same stores. */
function consoleSide(
  bots: readonly Bot[],
  setup: Setup & { readonly settings?: ((bot: Bot) => EffectiveLiveSettings) | undefined } = {},
): LiveChats {
  const chats = store.liveChats;
  if (!chats) throw new Error('no list');
  const settings = setup.settings ?? codeLiveSettings;
  return createLiveChats({
    console: liveConsole(optionsOf(setup), writer(), chats, onError),
    place: livePlaces({ liveChannel: false, consoleLive: true }, (bot) => settings(bot).answerIn),
    settings,
    conversations: setup.conversations ?? conversations,
    limits: setup.limits ?? createLimits({ store: limitsStore }),
    tokens: async () => tokens,
    bots: new Map(bots.map((bot) => [bot.id, bot])),
    onError,
    waitUntil: (work) => pending.push(work),
    // Each wait moves the clock, so retries reach their deadline at once.
    now: () => clock + drift,
    sleep: async (ms) => {
      drift += ms;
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
    body: JSON.stringify(body),
  });
}

async function streamed(response: Response): Promise<ProtocolEvent[]> {
  return new SseParser().push(await response.text()).flatMap((raw) => {
    const result = decodeEvent(raw);
    return result.ok ? [result.event] : [];
  });
}

async function settled(): Promise<void> {
  while (pending.length > 0) await Promise.allSettled(pending.splice(0));
}

interface Visitor {
  readonly auth: Record<string, string>;
  readonly resumeToken: string;
  readonly conversationId: string;
}

async function converse(handler: RequestHandler): Promise<Visitor> {
  addresses += 1;
  const ip = { 'x-test-ip': `203.0.113.${addresses % 250}` };
  const session = (await (await handler(post('/session', { botId: 'support' }, ip))).json()) as {
    accessToken: string;
  };
  const auth = { authorization: `Bearer ${session.accessToken}`, ...ip };
  const events = await streamed(
    await handler(post('/messages', { botId: 'support', text: 'Hi' }, auth)),
  );
  const created = events.find((event) => event.type === 'conversation.created');
  if (created?.type !== 'conversation.created') throw new Error(JSON.stringify(events));
  await settled();
  const grant = await tokens.verifyResume(created.resumeToken, 'support');
  return { auth, resumeToken: created.resumeToken, conversationId: grant.conversationId };
}

async function message(handler: RequestHandler, visitor: Visitor, text: string) {
  const response = await handler(
    post('/messages', { botId: 'support', text, resumeToken: visitor.resumeToken }, visitor.auth),
  );
  return { status: response.status, events: await streamed(response) };
}

async function press(handler: RequestHandler, visitor: Visitor): Promise<string> {
  const response = await handler(
    post('/handoff', { botId: 'support', resumeToken: visitor.resumeToken }, visitor.auth),
  );
  const body = (await response.json()) as { state: string };
  await settled();
  return body.state;
}

/** The live notes in order: state changes and who wrote. */
async function notes(conversationId: string): Promise<string[]> {
  const { items } = await conversations.page(conversationId, { limit: 1_000 });
  return items.flatMap((item) => {
    const note = storedLiveNote(item);
    if (!note) return [];
    return [note.kind === 'state' ? note.state : note.kind];
  });
}

const itemsOf = async (conversationId: string): Promise<readonly StoredItem[]> =>
  (await conversations.page(conversationId, { limit: 1_000 })).items;

/** The newest state note's target. */
async function targetOf(conversationId: string): Promise<string> {
  for (const item of (await itemsOf(conversationId)).toReversed()) {
    const note = storedLiveNote(item);
    if (note?.kind === 'state') return note.target ?? '';
  }
  return '';
}

/** A first message with a fresh ID, as the console's page makes one. */
const joinOf = (extra: Partial<Parameters<LiveChats['join']>[2]> = {}) => {
  joins += 1;
  return {
    id: `join_${String(joins).padStart(12, '0')}`,
    text: JOIN_TEXT,
    name: COLLEAGUE,
    subject: 'tom',
    ...extra,
  };
};

const errorCode = async (work: Promise<unknown>): Promise<string | undefined> => {
  try {
    await work;
    return undefined;
  } catch (error) {
    return error instanceof AskdareError ? error.code : String(error);
  }
};

/** Neither a log line nor an error report holds the text, the name or the conversation. */
const leaksNothing = (conversationId: string): void => {
  for (const line of [...logged, ...errors]) {
    expect(line).not.toContain(JOIN_TEXT);
    expect(line).not.toContain(COLLEAGUE);
    expect(line).not.toContain(conversationId);
  }
};

describe('the route at startup', () => {
  const base = {
    openaiFiles: () => gateway,
    basePath: '/api/chat',
    assets,
    gateway: () => gateway,
    tokens: async () => tokens,
    clientIp: () => 'test',
    waitUntil: (work: Promise<unknown>) => pending.push(work),
  };

  it('refuses join without admin.console.live, naming both options', () => {
    const load = () =>
      createRequestHandler({
        ...base,
        bots: [define()],
        conversations,
        limits: createLimits({ store: limitsStore }),
        liveChannel: memoryLiveChannel(),
      });
    expect(load).toThrow(TypeError);
    expect(load).toThrow(/Bot "support".*handoff\.live\.join.*admin\.console\.live/);
  });

  it("refuses join with the code's answerIn 'channel', naming both options", () => {
    const load = () =>
      createRequestHandler({
        ...base,
        bots: [define({ answerIn: 'channel' })],
        conversations,
        limits: createLimits({ store: limitsStore }),
        liveChannel: memoryLiveChannel(),
        consoleLive: optionsOf({}),
        admin: { retentionDays: 30, writer: writer() },
      });
    expect(load).toThrow(TypeError);
    expect(load).toThrow(
      /Bot "support".*handoff\.live\.join.*handoff\.live\.answerIn is 'channel'/,
    );
  });

  it("loads with 'both' and 'console', and without join as before", () => {
    for (const answerIn of ['both', 'console', undefined]) {
      expect(() => makeHandler([define({ answerIn })]), String(answerIn)).not.toThrow();
    }
    expect(() =>
      createRequestHandler({
        ...base,
        bots: [define({ join: undefined })],
        conversations,
        limits: createLimits({ store: limitsStore }),
        liveChannel: memoryLiveChannel(),
      }),
    ).not.toThrow();
  });
});

describe('joining while the bot answers (ADR-0054, decision 4)', () => {
  it('answers busy and stores nothing, then stores once with the same ID after the answer', async () => {
    const bot = define();
    const handler = makeHandler([bot]);
    const visitor = await converse(handler);
    const side = consoleSide([bot]);
    let release = (): void => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let started = (): void => {};
    const turning = new Promise<void>((resolve) => {
      started = resolve;
    });
    script = async () => {
      started();
      await gate;
    };
    const answering = message(handler, visitor, 'Second question');
    await turning;
    const before = await itemsOf(visitor.conversationId);
    const first = joinOf();
    expect(await side.join(bot, visitor.conversationId, first)).toEqual({ kind: 'busy' });
    expect(await side.join(bot, visitor.conversationId, first)).toEqual({ kind: 'busy' });
    expect(await itemsOf(visitor.conversationId)).toEqual(before);
    expect(await notes(visitor.conversationId)).toEqual([]);

    release();
    const turn = await answering;
    await settled();
    script = async () => {};
    // The answer is whole: no error, and stored right after the visitor's message.
    expect(turn.status).toBe(200);
    expect(turn.events.some((event) => event.type === 'error')).toBe(false);
    const stored = await side.join(bot, visitor.conversationId, first);
    expect(stored).toEqual({
      kind: 'stored',
      chat: { target: expect.stringMatching(/^console:[0-9a-f]{32}$/), at: clock },
    });
    await settled();
    const items = await itemsOf(visitor.conversationId);
    const second = items.findIndex(
      (item) =>
        item.type === 'message' &&
        item.role === 'user' &&
        item.parts.some((part) => part.type === 'text' && part.text === 'Second question'),
    );
    expect(items.slice(second + 1).map((item) => storedLiveNote(item)?.kind ?? item.type)).toEqual([
      'message',
      'state',
      'person',
      'message',
    ]);
    expect(await notes(visitor.conversationId)).toEqual(['live', 'person']);
    // Once: the same ID again stores nothing more.
    expect(await side.join(bot, visitor.conversationId, first)).toEqual({ kind: 'stored' });
    expect(await itemsOf(visitor.conversationId)).toHaveLength(items.length);
    // The bot is silent from here on: the visitor's message goes to the person.
    const after = await handler(
      post(
        '/messages',
        { botId: 'support', text: 'Hello?', resumeToken: visitor.resumeToken },
        visitor.auth,
      ),
    );
    expect(after.status).toBe(409);
    expect(((await after.json()) as { error: { code: string } }).error.code).toBe('live_chat');
    leaksNothing(visitor.conversationId);
  });
});

describe('join', () => {
  it('answers open and writes nothing for a chat that waits, goes on or is out of reach', async () => {
    const bot = define();
    const handler = makeHandler([bot]);
    const side = consoleSide([bot]);
    const waiting = await converse(handler);
    expect(await press(handler, waiting)).toBe('waiting');
    const before = await itemsOf(waiting.conversationId);
    expect(await side.join(bot, waiting.conversationId, joinOf())).toEqual({ kind: 'open' });
    expect(await itemsOf(waiting.conversationId)).toEqual(before);

    const live = await converse(handler);
    await press(handler, live);
    const target = await targetOf(live.conversationId);
    expect(
      await side.reply(bot, live.conversationId, { ...joinOf(), target, text: 'First reply.' }),
    ).toBe('stored');
    const goingOn = await itemsOf(live.conversationId);
    expect(await side.join(bot, live.conversationId, joinOf())).toEqual({ kind: 'open' });
    expect(await itemsOf(live.conversationId)).toEqual(goingOn);

    const far = await converse(handler);
    await press(handler, far);
    const filler: StoredItem[] = [];
    for (let index = 0; index < 300; index += 1) {
      filler.push(...personItems(`Old ${index}`, clock), ...visitorItems(`Mine ${index}`, clock));
    }
    for (let index = 0; index < filler.length; index += 200) {
      await conversations.append(far.conversationId, filler.slice(index, index + 200));
    }
    const reach = await itemsOf(far.conversationId);
    expect(await side.join(bot, far.conversationId, joinOf())).toEqual({ kind: 'open' });
    expect(await itemsOf(far.conversationId)).toHaveLength(reach.length);
    leaksNothing(far.conversationId);
  });

  it("answers deleted for a conversation the store doesn't have, or another bot's", async () => {
    const bot = define();
    const sales = createBot({
      id: 'sales',
      model: 'test-model',
      instructions: 'Sell.',
      handoff: { live: { join: true } },
    });
    makeHandler([bot, sales]);
    const side = consoleSide([bot, sales]);
    expect(await side.join(bot, 'conv_gone', joinOf())).toEqual({ kind: 'deleted' });
    const theirs = await conversations.create({ botId: 'sales', owner: 'visitor:v1' });
    expect(await side.join(bot, theirs, joinOf())).toEqual({ kind: 'deleted' });
    expect(await notes(theirs)).toEqual([]);
  });

  it('counts the text toward the conversation’s next turn', async () => {
    const bot = define();
    const visitor = await converse(makeHandler([bot]));
    const counted = async () =>
      (await limitsStore.hit(`ask:ci:${visitor.conversationId}`, 60_000, 0)).count;
    const before = await counted();
    expect((await consoleSide([bot]).join(bot, visitor.conversationId, joinOf())).kind).toBe(
      'stored',
    );
    expect(await counted()).toBeGreaterThan(before);
  });

  it('frees the ID of a message it didn’t store, so the same one can be sent again', async () => {
    const bot = define();
    const handler = makeHandler([bot]);
    const side = consoleSide([bot]);
    const visitor = await converse(handler);
    await press(handler, visitor);
    const message = joinOf();
    expect(await side.join(bot, visitor.conversationId, message)).toEqual({ kind: 'open' });
    const target = await targetOf(visitor.conversationId);
    await side.reply(bot, visitor.conversationId, { ...joinOf(), target, text: 'Hi.' });
    expect(await side.endChat(bot, visitor.conversationId, { target })).toBe('ended');
    expect((await side.join(bot, visitor.conversationId, message)).kind).toBe('stored');
    expect((await notes(visitor.conversationId)).slice(-2)).toEqual(['live', 'person']);
  });

  it('stores after an ended chat and after a missed one', async () => {
    const bot = define();
    const handler = makeHandler([bot]);
    const side = consoleSide([bot]);
    const ended = await converse(handler);
    await press(handler, ended);
    const target = await targetOf(ended.conversationId);
    await side.reply(bot, ended.conversationId, { ...joinOf(), target, text: 'Hi.' });
    expect(await side.endChat(bot, ended.conversationId, { target })).toBe('ended');
    const again = await side.join(bot, ended.conversationId, joinOf());
    expect(again.kind).toBe('stored');
    expect(await notes(ended.conversationId)).toEqual([
      'waiting',
      'live',
      'person',
      'ended',
      'live',
      'person',
    ]);
    expect(await targetOf(ended.conversationId)).not.toBe(target);

    const missed = await converse(handler);
    await press(handler, missed);
    clock += 11 * 60_000;
    // The `missed` note changed the version read, so the join reads again and stores after it.
    const joined = await side.join(bot, missed.conversationId, joinOf());
    expect(joined).toEqual({
      kind: 'stored',
      chat: { target: expect.any(String), at: expect.any(Number) },
    });
    expect(await notes(missed.conversationId)).toEqual(['waiting', 'missed', 'live', 'person']);
    await settled();
    // The list holds the new chat, live, in place of the missed one.
    const entries = (await store.liveChats?.list({ limit: 100 })) ?? [];
    const entry = entries.find((each) => each.conversationId === missed.conversationId);
    expect(entry).toMatchObject({ state: 'live', target: await targetOf(missed.conversationId) });
  });

  it('refuses a malformed ID, an empty text and one over 4,000 characters, and the kill switch', async () => {
    const bot = define();
    const handler = makeHandler([bot]);
    const visitor = await converse(handler);
    const side = consoleSide([bot]);
    for (const extra of [
      { id: 'short' },
      { id: 'has spaces in it 1234' },
      { text: '' },
      { text: '  \n ' },
      { text: 'x'.repeat(4_001) },
    ]) {
      expect(
        await errorCode(side.join(bot, visitor.conversationId, joinOf(extra))),
        JSON.stringify(extra).slice(0, 40),
      ).toBe('invalid_input');
    }
    expect(
      (await side.join(bot, visitor.conversationId, joinOf({ text: 'x'.repeat(4_000) }))).kind,
    ).toBe('stored');
    const off = consoleSide([bot], {
      limits: createLimits({ store: limitsStore, disabled: () => true }),
    });
    expect(await errorCode(off.join(bot, visitor.conversationId, joinOf()))).toBe(
      'bot_unavailable',
    );
    expect(await errorCode(off.join(bot, visitor.conversationId, joinOf({ id: 'short' })))).toBe(
      'bot_unavailable',
    );
  });

  it("refuses with not_found a bot without join, a place without the console, live chat that is off, and the playground's and eval's conversations", async () => {
    const bot = define();
    const handler = makeHandler([bot]);
    const visitor = await converse(handler);
    const without = define({ join: undefined });
    expect(consoleSide([without]).canJoin(without)).toBe(false);
    expect(
      await errorCode(consoleSide([without]).join(without, visitor.conversationId, joinOf())),
    ).toBe('not_found');
    const stored = (change: Partial<EffectiveLiveSettings>) =>
      consoleSide([bot], { settings: (each) => ({ ...codeLiveSettings(each), ...change }) });
    for (const change of [{ answerIn: 'channel' as const }, { enabled: false }]) {
      expect(stored(change).canJoin(bot), JSON.stringify(change)).toBe(false);
      expect(await errorCode(stored(change).join(bot, visitor.conversationId, joinOf()))).toBe(
        'not_found',
      );
    }
    expect(stored({ answerIn: 'console' }).canJoin(bot)).toBe(true);
    const side = consoleSide([bot]);
    for (const owner of ['admin:playground', 'eval:run']) {
      const id = await conversations.create({ botId: 'support', owner });
      expect(await errorCode(side.join(bot, id, joinOf())), owner).toBe('not_found');
      expect(await notes(id)).toEqual([]);
    }
    expect(await notes(visitor.conversationId)).toEqual([]);
    // A refusal frees the ID: the same message stores once the conversation can be joined.
    const message = joinOf();
    expect(
      await errorCode(stored({ enabled: false }).join(bot, visitor.conversationId, message)),
    ).toBe('not_found');
    expect((await side.join(bot, visitor.conversationId, message)).kind).toBe('stored');
  });

  it('keeps the name in the note only with names, and always on the list', async () => {
    for (const names of [true, false]) {
      store = memoryAdminStore();
      const bot = define({ names });
      const handler = makeHandler([bot]);
      const visitor = await converse(handler);
      expect((await consoleSide([bot]).join(bot, visitor.conversationId, joinOf())).kind).toBe(
        'stored',
      );
      await settled();
      const person = (await itemsOf(visitor.conversationId))
        .map((item) => storedLiveNote(item))
        .find((note) => note?.kind === 'person');
      expect(person?.kind === 'person' ? person.name : undefined, String(names)).toBe(
        names ? COLLEAGUE : undefined,
      );
      const entries = (await store.liveChats?.list({ limit: 100 })) ?? [];
      expect(entries).toEqual([
        expect.objectContaining({
          state: 'live',
          by: COLLEAGUE,
          openedAt: clock,
          activityAt: clock,
        }),
      ]);
    }
  });

  it('counts no handoff and tells neither onHandoff nor the notice', async () => {
    const onHandoff = vi.fn<HandoffTransport>(async () => {});
    const notify = vi.fn<HandoffTransport>(async () => {});
    const bot = define();
    const setup = { onHandoff, live: { offer: 'always' as const, notify } };
    const handler = makeHandler([bot], setup);
    const visitor = await converse(handler);
    const side = consoleSide([bot], setup);
    expect((await side.join(bot, visitor.conversationId, joinOf())).kind).toBe('stored');
    await settled();
    expect(onHandoff).not.toHaveBeenCalled();
    expect(notify).not.toHaveBeenCalled();
    expect(counted.filter((event) => event.kind === 'handoff')).toEqual([]);
    // The visitor's one handoff of the conversation is still there once the chat ends.
    const target = await targetOf(visitor.conversationId);
    expect(await side.endChat(bot, visitor.conversationId, { target })).toBe('ended');
    expect(await press(handler, visitor)).toBe('waiting');
    expect(counted.filter((event) => event.kind === 'handoff')).toHaveLength(1);
  });

  it('counts joins with replies: the 61st of one subject in a minute is rate_limited', async () => {
    const bot = define();
    const handler = makeHandler([bot]);
    const visitor = await converse(handler);
    const side = consoleSide([bot]);
    expect((await side.join(bot, visitor.conversationId, joinOf())).kind).toBe('stored');
    const target = await targetOf(visitor.conversationId);
    for (let index = 1; index < 59; index += 1) {
      expect(await side.reply(bot, visitor.conversationId, { ...joinOf(), target })).toBe('stored');
    }
    // A join that finds the chat going on counts too.
    expect(await side.join(bot, visitor.conversationId, joinOf())).toEqual({ kind: 'open' });
    expect(await errorCode(side.join(bot, visitor.conversationId, joinOf()))).toBe('rate_limited');
    expect(await errorCode(side.reply(bot, visitor.conversationId, { ...joinOf(), target }))).toBe(
      'rate_limited',
    );
    // Another subject has its own 60.
    expect(
      await side.reply(bot, visitor.conversationId, { ...joinOf({ subject: 'eva' }), target }),
    ).toBe('stored');
  });

  it('stores once on a store without versions, and throws nothing', async () => {
    const bot = define();
    const handler = makeHandler([bot]);
    const unversioned: ConversationStore = {
      ...conversations,
      info: async (id, signal) => {
        const info = await conversations.info(id, signal);
        return info && { ...info, version: 0 };
      },
      append: (id, items, options) =>
        conversations.append(id, items, options?.signal ? { signal: options.signal } : {}),
    };
    const side = consoleSide([bot], { conversations: unversioned });
    const fresh = await converse(handler);
    const message = joinOf();
    expect((await side.join(bot, fresh.conversationId, message)).kind).toBe('stored');
    expect(await side.join(bot, fresh.conversationId, message)).toEqual({ kind: 'stored' });
    expect(await notes(fresh.conversationId)).toEqual(['live', 'person']);
    const missed = await converse(handler);
    await press(handler, missed);
    clock += 11 * 60_000;
    expect((await side.join(bot, missed.conversationId, joinOf())).kind).toBe('stored');
    expect(await notes(missed.conversationId)).toEqual(['waiting', 'missed', 'live', 'person']);
    expect(errors).toEqual([]);
  });

  it('keeps the text, the name and the conversation out of every log and report of a failure', async () => {
    const bot = define();
    const handler = makeHandler([bot]);
    const visitor = await converse(handler);
    const { conversationId } = visitor;
    const marked = `${JOIN_TEXT} ${COLLEAGUE} ${conversationId}`;
    // The store refuses the append, saying what it got.
    const failing: ConversationStore = {
      ...conversations,
      append: async () => {
        throw new Error(marked);
      },
    };
    expect(
      await errorCode(
        consoleSide([bot], { conversations: failing }).join(bot, conversationId, joinOf()),
      ),
    ).toBe('internal_error');
    // The count, the mark and the list fail after the append, and the message is stored anyway.
    const limits = createLimits({ store: limitsStore });
    const broken: Limits = {
      ...limits,
      countLiveText: async () => {
        throw new Error(marked);
      },
      markConsoleReply: async () => {
        throw new Error(marked);
      },
    };
    const chats = store.liveChats;
    if (!chats) throw new Error('no list');
    store = {
      ...store,
      liveChats: {
        ...chats,
        put: async () => {
          throw new Error(marked);
        },
      },
    };
    expect(
      (await consoleSide([bot], { limits: broken }).join(bot, conversationId, joinOf())).kind,
    ).toBe('stored');
    await settled();
    // A store that takes too long, and a version conflict that never ends.
    const conflicted: ConversationStore = {
      ...conversations,
      append: async () => {
        throw new VersionConflictError(1, 2);
      },
    };
    const other = await converse(handler);
    expect(
      await consoleSide([bot], { conversations: conflicted }).join(
        bot,
        other.conversationId,
        joinOf(),
      ),
    ).toEqual({
      kind: 'busy',
    });
    expect(errors.length).toBeGreaterThan(0);
    for (const line of errors) expect(line).toMatch(/: Error\.$|could not/);
    leaksNothing(conversationId);
    leaksNothing(other.conversationId);
  });
});

describe('POST /live reads the conversation once (ADR-0054, decision 5)', () => {
  it('reuses the read for a first attempt, and reads again after a conflict', async () => {
    const bot = define();
    let infos = 0;
    let conflict = false;
    const counting: ConversationStore = {
      ...conversations,
      info: async (id, signal) => {
        infos += 1;
        return conversations.info(id, signal);
      },
      append: async (id, items, options) => {
        const missed = items.some((item) => {
          const note = storedLiveNote(item);
          return note?.kind === 'state' && note.state === 'missed';
        });
        if (conflict && missed) {
          conflict = false;
          throw new VersionConflictError(0, 1);
        }
        return conversations.append(id, items, options);
      },
    };
    const handler = makeHandler([bot], { conversations: counting });
    const visitor = await converse(handler);
    const read = async () => {
      infos = 0;
      const response = await handler(
        post('/live', { botId: 'support', resumeToken: visitor.resumeToken }, visitor.auth),
      );
      expect(response.status).toBe(200);
      return (await response.json()) as { state: string };
    };
    expect((await read()).state).toBe('ended');
    expect(infos).toBe(1);
    await press(handler, visitor);
    expect((await read()).state).toBe('waiting');
    expect(infos).toBe(1);
    // The wait ran out: the `missed` note meets a write and the read goes again.
    clock += 11 * 60_000;
    conflict = true;
    expect((await read()).state).toBe('missed');
    expect(infos).toBe(2);
  });
});

describe('doctor', () => {
  async function doctor(handler: RequestHandler): Promise<readonly DoctorCheck[]> {
    const response = await handler(
      new Request(`${BASE}/doctor`, {
        method: 'POST',
        headers: { authorization: `Bearer ${(await tokens.issueDoctor()).token}` },
      }),
    );
    expect(response.status).toBe(200);
    const report = (await response.json()) as DoctorReport;
    return report.bots.find((each) => each.id === 'support')?.checks ?? [];
  }
  const titled = (checks: readonly DoctorCheck[], text: string) =>
    checks.filter((check) => check.title.includes(text));

  it('says that colleagues can join, and how often the chat looks', async () => {
    const checks = await doctor(makeHandler([define()]));
    const ok = titled(checks, 'handoff.live.join');
    expect(ok).toEqual([
      {
        status: 'ok',
        title: expect.stringMatching(/can join its conversations.*every 15 seconds/),
      },
    ]);
    const never = titled(
      await doctor(makeHandler([define({ join: { checkSeconds: false } })])),
      'handoff.live.join',
    );
    expect(never).toEqual([
      { status: 'ok', title: expect.stringMatching(/never looks.*checkSeconds: false/) },
    ]);
    expect(titled(await doctor(makeHandler([define({ join: undefined })])), 'join')).toEqual([]);
  });

  it('warns while the console’s settings turn live chat off, or leave the console out', async () => {
    const at = clock;
    for (const [version, fields] of [
      { enabled: { value: false, at } },
      { answerIn: { value: 'channel', at } },
    ].entries()) {
      await store.liveSettings?.put('support', fields, version);
      const handler = makeHandler([define()], {
        live: { offer: 'always', settings: true },
        liveChannel: memoryLiveChannel(),
      });
      expect(titled(await doctor(handler), 'handoff.live.join')).toEqual([
        {
          status: 'warn',
          title: expect.stringContaining('its review offers no Join chat'),
          fix: expect.stringContaining("console's live chat settings"),
        },
      ]);
    }
  });

  it('warns about notice: false, and about a notice with no place to show', async () => {
    const quiet = titled(
      await doctor(makeHandler([define({ join: { notice: false } })])),
      'handoff.live.join.notice',
    );
    expect(quiet).toEqual([
      expect.objectContaining({
        status: 'warn',
        title: expect.stringContaining('handoff.live.join.notice is false'),
        fix: expect.stringContaining('in your own words'),
      }),
    ]);
    const hidden = titled(
      await doctor(makeHandler([define({}, { widget: { disclosure: false } })])),
      'handoff.live.join.notice',
    );
    expect(hidden).toEqual([
      expect.objectContaining({
        status: 'warn',
        title: expect.stringContaining('widget.disclosure is false'),
      }),
    ]);
    expect(
      titled(
        await doctor(
          makeHandler([define({ join: { notice: false } }, { widget: { disclosure: false } })]),
        ),
        'widget.disclosure',
      ),
    ).toEqual([]);
  });
});
