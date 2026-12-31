import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { memoryAdminStore } from '../admin/memory';
import type { AdminLiveChats, AdminStore } from '../admin/port';
import {
  type Bot,
  type BotDefinition,
  createBot,
  type HandoffConfig,
  type LiveChatConfig,
} from '../bot/define-bot';
import { personItems, storedLiveNote, visitorItems } from '../conversations/handoff-notes';
import { newItemId, visitorItem } from '../conversations/items';
import { memoryConversations } from '../conversations/memory';
import type { ConversationStore, StoredItem } from '../conversations/port';
import { defineForm } from '../forms/define-form';
import type { ModelGateway, TurnRequest } from '../gateway';
import type { ChatHandoffReport, HandoffTransport } from '../handoff/report';
import { createLimits } from '../limits/limits';
import { memoryStore, type RateLimitStore } from '../limits/store';
import type { ProtocolEvent } from '../protocol/events';
import type { LiveResponse } from '../protocol/live';
import { liveResponseSchema } from '../protocol/schemas';
import { decodeEvent, SseParser } from '../protocol/sse';
import { createTokenService, type TokenService } from '../security/tokens';
import { type MemoryLiveChannel, memoryLiveChannel } from '../testing/memory-live-channel';
import { handoffOutput } from '../tools/handoff';
import { adminWriter } from './admin-records';
import {
  type ChatConsoleAction,
  type ChatHandlerAdminConsoleLiveOptions,
  resolveConsoleLive,
} from './console-live';
import type { EmbedAssets } from './embed-page';
import { createRequestHandler, type RequestHandler } from './handler';

// Where a bot's live chats are answered, `handoff.live.answerIn` (ADR-0057, decision 1), through
// the handler with the memory stores, the memory live channel and the admin console's API. A
// deploy that changes the value is a second handler over the same stores.

const APP = 'https://app.example.com';
const BASE = `${APP}/api/chat`;
const INBOUND = `${BASE}/handoff/memory`;
const SIGNING = 'memory-signing-secret';
const ADMIN_SECRET = 'YW5zd2VyLWluLWFkbWluLXNlY3JldC0xMjM0NTY3ODkw';
const CONSOLE_TARGET = /^console:[0-9a-f]{32}$/;
/** Values that must never reach a log line or an error report. */
const VISITOR_TEXT = 'visitor-private-words-17';
const REPLY_TEXT = 'reply-private-words-42';
const PERSON_TEXT = 'person-private-words-23';
const COLLEAGUE = 'Tom Nowak';
const EMAIL = 'visitor@example.com';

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
let addresses = 0;
let replies = 0;

beforeEach(async () => {
  clock = Date.UTC(2026, 11, 30, 10);
  vi.spyOn(Date, 'now').mockImplementation(() => clock);
  tokens = await createTokenService({ secret: 'YW5zd2VyLWluLXRlc3RzLXNlY3JldC0xMjM0NTY3ODk' });
  conversations = memoryConversations();
  store = memoryAdminStore();
  limitsStore = memoryStore();
  errors = [];
  logged = [];
  pending = [];
  heard = [];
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

type Place = 'both' | 'channel' | 'console';

interface Setup {
  readonly channel?: MemoryLiveChannel | undefined;
  /** `admin.console.live`. `false` turns it off. Default: on, with every default. */
  readonly live?: false | ChatHandlerAdminConsoleLiveOptions;
  readonly onHandoff?: HandoffTransport | undefined;
  readonly store?: AdminStore | undefined;
}

function makeHandler(bots: readonly Bot[], setup: Setup = {}): RequestHandler {
  const onError = (error: { code: string; message: string }): void => {
    errors.push(`${error.code}: ${error.message}`);
  };
  const consoleLive =
    setup.live === false
      ? undefined
      : resolveConsoleLive(
          { onAction: (action: ChatConsoleAction) => void heard.push(action), ...setup.live },
          { onHandoff: setup.onHandoff, liveChannel: setup.channel !== undefined },
        );
  return createRequestHandler({
    openaiFiles: () => gateway,
    bots,
    basePath: '/api/chat',
    assets,
    gateway: () => gateway,
    conversations,
    tokens: async () => tokens,
    limits: createLimits({ store: limitsStore }),
    clientIp: (request) => request.headers.get('x-test-ip') ?? 'test',
    onError,
    liveChannel: setup.channel,
    onHandoff: setup.onHandoff,
    consoleLive,
    waitUntil: (work) => pending.push(work),
    admin: {
      retentionDays: 30,
      writer: adminWriter(setup.store ?? store, {
        transcripts: false,
        retentionDays: 30,
        onError,
      }),
      console: {
        secret: () => ADMIN_SECRET,
        assets: async () => {
          throw new Error('The console page is not served in these tests.');
        },
      },
    },
  });
}

const define = (
  answerIn: Place | undefined,
  options: {
    readonly id?: string;
    readonly live?: Omit<LiveChatConfig, 'answerIn'>;
    readonly handoff?: Omit<HandoffConfig, 'live'>;
    readonly forms?: BotDefinition['forms'];
  } = {},
): Bot =>
  createBot({
    id: options.id ?? 'support',
    model: 'test-model',
    instructions: 'Help.',
    handoff: { ...options.handoff, live: { ...options.live, ...(answerIn ? { answerIn } : {}) } },
    ...(options.forms ? { forms: options.forms } : {}),
  });

const contact = defineForm({
  name: 'contact',
  model: false,
  title: 'Contact',
  fields: [{ name: 'email', type: 'email', label: 'Email', required: true }],
});
const note = defineForm({
  name: 'note',
  model: false,
  title: 'Leave a message',
  fields: [
    { name: 'email', type: 'email', label: 'Email', required: true },
    { name: 'text', type: 'textarea', label: 'Message', required: true },
  ],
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

/** Lets the work after a response finish. */
async function settled(): Promise<void> {
  while (pending.length > 0) await Promise.allSettled(pending.splice(0));
}

interface Visitor {
  readonly botId: string;
  readonly auth: Record<string, string>;
  readonly resumeToken: string;
  readonly conversationId: string;
}

const nextIp = (): Record<string, string> => {
  addresses += 1;
  return { 'x-test-ip': `192.0.2.${addresses % 250}` };
};

async function converse(handler: RequestHandler, botId = 'support'): Promise<Visitor> {
  const ip = nextIp();
  const session = (await (await handler(post('/session', { botId }, ip))).json()) as {
    accessToken: string;
  };
  const auth = { authorization: `Bearer ${session.accessToken}`, ...ip };
  const events = await streamed(await handler(post('/messages', { botId, text: 'Hi' }, auth)));
  const created = events.find((event) => event.type === 'conversation.created');
  if (created?.type !== 'conversation.created') throw new Error(JSON.stringify(events));
  await settled();
  const grant = await tokens.verifyResume(created.resumeToken, botId);
  return { botId, auth, resumeToken: created.resumeToken, conversationId: grant.conversationId };
}

async function askForPerson(handler: RequestHandler, visitor: Visitor) {
  const response = await handler(
    post('/handoff', { botId: visitor.botId, resumeToken: visitor.resumeToken }, visitor.auth),
  );
  const body = (await response.json()) as {
    state: string;
    form?: { handle: string; purpose: string };
  };
  await settled();
  return body;
}

async function submit(
  handler: RequestHandler,
  visitor: Visitor,
  handle: string,
  values: Record<string, unknown>,
) {
  const response = await handler(
    post(
      '/forms',
      { botId: visitor.botId, resumeToken: visitor.resumeToken, form: handle, values },
      visitor.auth,
    ),
  );
  const body = (await response.json()) as { state: string; handoff?: string };
  await settled();
  return body;
}

/** `POST /live`, with the visitor's message when `text` is given. */
async function live(
  handler: RequestHandler,
  visitor: Visitor,
  text?: string,
): Promise<LiveResponse> {
  const response = await handler(
    post(
      '/live',
      { botId: visitor.botId, resumeToken: visitor.resumeToken, ...(text ? { text } : {}) },
      visitor.auth,
    ),
  );
  expect(response.status).toBe(200);
  const body = liveResponseSchema.parse(await response.json()) as LiveResponse;
  await settled();
  return body;
}

async function deleteConversation(handler: RequestHandler, visitor: Visitor): Promise<number> {
  const response = await handler(
    new Request(`${BASE}/conversation`, {
      method: 'DELETE',
      headers: {
        'content-type': 'application/json',
        origin: APP,
        host: 'app.example.com',
        ...visitor.auth,
      },
      body: JSON.stringify({ botId: visitor.botId, resumeToken: visitor.resumeToken }),
    }),
  );
  await settled();
  return response.status;
}

/** A person's message, or their end, in the channel's thread at `target`. */
async function fromChannel(
  handler: RequestHandler,
  channel: MemoryLiveChannel,
  target: string,
  event: 'message' | 'end' = 'message',
): Promise<void> {
  const ref = channel.refOf(target) ?? '';
  replies += 1;
  const id = `Ev-${replies}`;
  const response = await handler(
    await channel.inbound(INBOUND, [
      event === 'message'
        ? { kind: 'message', ref, id, text: PERSON_TEXT, name: COLLEAGUE }
        : { kind: 'end', ref, id },
    ]),
  );
  expect(response.status).toBe(200);
  await settled();
}

const everything = async (conversationId: string): Promise<readonly StoredItem[]> =>
  (await conversations.page(conversationId, { limit: 5_000 })).items;

/** Every state note of the conversation, oldest first. */
async function stateNotes(conversationId: string) {
  return (await everything(conversationId)).flatMap((item) => {
    const each = storedLiveNote(item);
    return each?.kind === 'state' ? [each] : [];
  });
}

/** The newest state note. */
const newest = async (conversationId: string) => (await stateNotes(conversationId)).at(-1);

const entries = async () => (await store.liveChats?.list({ limit: 100 })) ?? [];

/** Someone with the console open takes chats for three minutes. */
const attend = async (until = clock + 180_000) => {
  await store.liveChats?.attend('p_colleague', undefined, until);
};

/** An admin store whose list is replaced in part. */
function withList(base: AdminStore, list: Partial<AdminLiveChats>): AdminStore {
  const chats = base.liveChats;
  if (!chats) throw new Error('no list');
  return { ...base, liveChats: { ...chats, ...list } };
}

/** The model asks for a person in the turn. */
function modelAsks(states: string[]): void {
  script = async (request) => {
    const callId = 'call_live';
    const result = await request.handoff?.run({
      callId,
      arguments: JSON.stringify({ reason: 'visitor_asked', summary: 'Wants a person.' }),
    });
    states.push(result?.state ?? 'none');
    await request.conversations.append(request.conversationId, [
      { id: newItemId(), type: 'call', callId, name: 'handoff', arguments: '{}' },
      {
        id: newItemId(),
        type: 'call_output',
        callId,
        output: handoffOutput(result?.state ?? 'failed'),
      },
    ]);
  };
}

async function signIn(handler: RequestHandler): Promise<string> {
  const response = await handler(post('/admin/api/session', { secret: ADMIN_SECRET }, nextIp()));
  const answer = (await response.json()) as { token?: string };
  expect(response.status, JSON.stringify(answer)).toBe(200);
  return String(answer.token);
}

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
  await settled();
  return { status: response.status, body: text === '' ? undefined : JSON.parse(text) };
}

/** A reference to the conversation, sealed for the token's session as a list would seal it. */
async function referenceOf(token: string, conversationId: string): Promise<string> {
  const session = await tokens.verifyAdmin(token);
  return tokens.sealAdminReference(conversationId, session.session, session.expiresAt);
}

const replyBody = (reference: string, target: string) => {
  replies += 1;
  return {
    reference,
    target,
    id: `reply_${String(replies).padStart(12, '0')}`,
    text: REPLY_TEXT,
  };
};

/** Pushes the chat's state note further back than a scan reads. */
async function outOfReach(conversationId: string): Promise<void> {
  const at = Date.now();
  const filler: StoredItem[] = [];
  for (let index = 0; index < 300; index += 1) {
    filler.push(...personItems(`Old ${index}`, at), ...visitorItems(`Mine ${index}`, at));
  }
  for (let index = 0; index < filler.length; index += 200) {
    await conversations.append(conversationId, filler.slice(index, index + 200));
  }
}

/** Puts the chat's state note past the depth where a write copies it forward. */
async function deep(conversationId: string): Promise<void> {
  await conversations.append(
    conversationId,
    Array.from(
      { length: 210 },
      (_, index): StoredItem => ({
        id: newItemId(),
        type: 'message',
        role: 'developer',
        parts: [{ type: 'text', text: `Filler ${index}` }],
      }),
    ),
  );
}

const opens = (channel: MemoryLiveChannel) =>
  channel.calls.flatMap((call) => (call.kind === 'open' && call.ref ? [call] : []));

function expectNoValues(...values: string[]): void {
  for (const value of values) {
    for (const line of [...logged, ...errors]) expect(line).not.toContain(value);
  }
}

describe('the places a handler has set up (ADR-0057, decision 1)', () => {
  it('refuses a value that names a place the handler lacks, naming the bot, the option and the missing one', () => {
    const channel = memoryLiveChannel();
    expect(() => makeHandler([define('channel')])).toThrow(TypeError);
    expect(() => makeHandler([define('channel')])).toThrow(
      `Bot "support" sets handoff.live.answerIn to 'channel', but createChatHandler has no liveChannel.`,
    );
    expect(() => makeHandler([define('channel')], { live: false })).toThrow(/no liveChannel/);
    expect(() => makeHandler([define('console')], { channel, live: false })).toThrow(TypeError);
    expect(() => makeHandler([define('console')], { channel, live: false })).toThrow(
      `Bot "support" sets handoff.live.answerIn to 'console', but admin.console.live is off.`,
    );
    expect(() => makeHandler([define('channel')], { channel })).not.toThrow();
    expect(() => makeHandler([define('console')], { channel })).not.toThrow();
  });

  it("refuses a 'console' bot with wholeConversation, also with a channel", () => {
    const whole = define('console', {
      live: { wholeConversation: true },
      handoff: { content: 'transcript' },
    });
    for (const channel of [memoryLiveChannel(), undefined]) {
      expect(() => makeHandler([whole], { channel })).toThrow(TypeError);
      expect(() => makeHandler([whole], { channel })).toThrow(
        `Bot "support" turns handoff.live.wholeConversation on`,
      );
    }
    expect(() => makeHandler([whole], { channel: memoryLiveChannel() })).toThrow(
      "handoff.live.answerIn is 'console'",
    );
  });

  it("refuses a 'console' bot's handoff form with no notice, also with a channel", () => {
    const channel = memoryLiveChannel();
    const formal = define('console', { handoff: { form: 'contact' }, forms: [contact] });
    expect(() => makeHandler([formal], { channel })).toThrow(TypeError);
    expect(() => makeHandler([formal], { channel })).toThrow(
      'Bot "support" asks for contact details in a handoff form, but only the admin console answers its live chats',
    );
    // Only an app with a channel has the other way out.
    const way = "Or set handoff.live.answerIn to 'both'.";
    expect(() => makeHandler([formal], { channel })).toThrow(way);
    expect(() => makeHandler([formal])).not.toThrow(way);
    expect(() => makeHandler([formal], { channel, onHandoff: async () => {} })).not.toThrow();
    // A bot both places answer keeps the channel's defaults: its thread tells the team.
    expect(() =>
      makeHandler([define('both', { handoff: { form: 'contact' }, forms: [contact] })], {
        channel,
      }),
    ).not.toThrow();
  });

  it("refuses a 'console' bot's message form with nothing to receive it, also with a channel", () => {
    const channel = memoryLiveChannel();
    const leaver = define('console', {
      handoff: { available: () => false, unavailable: { form: 'note' } },
      forms: [note],
    });
    expect(() => makeHandler([leaver], { channel })).toThrow(TypeError);
    expect(() => makeHandler([leaver], { channel })).toThrow(
      'Bot "support" takes a message in the form "note" while nobody is available, but nothing would receive it.',
    );
    expect(() =>
      makeHandler([leaver], { channel, live: { notify: async () => {} } }),
    ).not.toThrow();
  });

  it('opens each chat where its value says, with its list entry and report.live only in the console', async () => {
    const setups = {
      channel: { channel: true, console: false },
      console: { channel: false, console: true },
      both: { channel: true, console: true },
    } as const;
    for (const [setupName, setup] of Object.entries(setups)) {
      for (const place of ['both', 'channel', 'console'] as const) {
        const label = `${place} with ${setupName}`;
        const channel = setup.channel ? memoryLiveChannel() : undefined;
        const reports: ChatHandoffReport[] = [];
        const build = () =>
          makeHandler([define(place)], {
            channel,
            live: setup.console ? {} : false,
            onHandoff: async (report) => {
              reports.push(report);
            },
          });
        const refused =
          (place === 'channel' && !setup.channel) || (place === 'console' && !setup.console);
        if (refused) {
          expect(build, label).toThrow(TypeError);
          continue;
        }
        store = memoryAdminStore();
        const handler = build();
        const visitor = await converse(handler);
        expect(await askForPerson(handler, visitor), label).toEqual({ state: 'waiting' });
        const target = (await newest(visitor.conversationId))?.target ?? '';
        const inConsole = place === 'console' || (place === 'both' && !setup.channel);
        const inChannel = place === 'channel' || (place === 'both' && setup.channel);
        expect(CONSOLE_TARGET.test(target), label).toBe(inConsole && !inChannel);
        expect(channel ? opens(channel).length : 0, label).toBe(inChannel ? 1 : 0);
        expect(
          (await entries()).map((entry) => entry.target),
          label,
        ).toEqual(setup.console && place !== 'channel' ? [target] : []);
        // What the team got: the channel's request, and the notice where only the console answers.
        const got = [...(channel ? opens(channel).map((call) => call.report) : []), ...reports];
        expect(got.length, label).toBeGreaterThan(0);
        for (const report of got) {
          if (setup.console && place !== 'channel') {
            expect(report, label).toHaveProperty('live');
          } else {
            expect(report, label).not.toHaveProperty('live');
          }
        }
      }
    }
  });
});

describe("a 'console' bot in an app with a channel (ADR-0057, decision 1)", () => {
  it('sends nothing to the channel, whatever happens to its chats', async () => {
    const channel = memoryLiveChannel({ secret: SIGNING });
    let open = true;
    const notified: ChatHandoffReport[] = [];
    const notify: HandoffTransport = async (report) => {
      notified.push(report);
    };
    const settings = { waitMinutes: 3, idleMinutes: 5 };
    const plain = define('console', { live: settings });
    const formal = define('console', {
      id: 'formal',
      live: settings,
      handoff: { form: 'contact', available: () => open, unavailable: { form: 'note' } },
      forms: [contact, note],
    });
    const handler = makeHandler([plain, formal], { channel, live: { notify } });

    // The button.
    const pressed = await converse(handler);
    expect(await askForPerson(handler, pressed)).toEqual({ state: 'waiting' });
    // The model's call.
    const states: string[] = [];
    modelAsks(states);
    const asked = await converse(handler);
    script = async () => {};
    expect(states).toEqual(['waiting']);
    // A handoff form.
    const filled = await converse(handler, 'formal');
    const shown = await askForPerson(handler, filled);
    expect(shown.form?.purpose).toBe('handoff');
    expect(await submit(handler, filled, shown.form?.handle ?? '', { email: EMAIL })).toEqual({
      state: 'sent',
      handoff: 'waiting',
    });
    // A message form while nobody is available: the notice takes it, never the one-way post.
    open = false;
    const leaver = await converse(handler, 'formal');
    const message = await askForPerson(handler, leaver);
    expect(message.form?.purpose).toBe('message');
    expect(
      await submit(handler, leaver, message.form?.handle ?? '', { email: EMAIL, text: 'Call me' }),
    ).toEqual({ state: 'sent', handoff: 'saved' });
    open = true;
    for (const visitor of [pressed, asked, filled]) {
      expect((await newest(visitor.conversationId))?.target).toMatch(CONSOLE_TARGET);
    }
    // The visitor's messages.
    expect((await live(handler, pressed, VISITOR_TEXT)).state).toBe('waiting');
    // A reply and an end from the console.
    const token = await signIn(handler);
    const pressedTarget = (await newest(pressed.conversationId))?.target ?? '';
    const reference = await referenceOf(token, pressed.conversationId);
    expect(await ask(handler, token, 'live-reply', replyBody(reference, pressedTarget))).toEqual({
      status: 200,
      body: { outcome: 'stored' },
    });
    const askedTarget = (await newest(asked.conversationId))?.target ?? '';
    expect(
      await ask(handler, token, 'live-end', {
        reference: await referenceOf(token, asked.conversationId),
        target: askedTarget,
      }),
    ).toEqual({ status: 200, body: { outcome: 'ended' } });
    // A missed timeout, then an idle one.
    clock += 3 * 60_000;
    expect((await live(handler, filled)).state).toBe('missed');
    clock += 2 * 60_000;
    expect((await live(handler, pressed)).state).toBe('ended');
    // The conversation deleted.
    expect(await deleteConversation(handler, asked)).toBe(204);

    expect(channel.calls).toEqual([]);
    expect(notified.map((report) => report.available)).toEqual([true, true, true, false]);
  });

  it('tells the team through onHandoff by default, and offers a person as an app without a channel does', async () => {
    const channel = memoryLiveChannel();
    const told: string[] = [];
    const onHandoff: HandoffTransport = async (report) => {
      told.push(`onHandoff ${report.bot}`);
    };
    const notify: HandoffTransport = async (report) => {
      told.push(`notify ${report.bot}`);
    };
    const bots = [define('console'), define('both', { id: 'sales' })];

    // `onHandoff` by default, with `offer: 'always'`: nobody needs the console open.
    let handler = makeHandler(bots, { channel, onHandoff });
    expect(await askForPerson(handler, await converse(handler))).toEqual({ state: 'waiting' });
    // A bot both places answer keeps the channel's defaults: no notice beside its thread.
    expect(await askForPerson(handler, await converse(handler, 'sales'))).toEqual({
      state: 'waiting',
    });
    expect(told).toEqual(['onHandoff support']);
    expect(opens(channel).map((call) => call.report.bot)).toEqual(['sales']);

    // `notify: false` silences it, and `offer` is then `'open'`.
    told.length = 0;
    handler = makeHandler(bots, { channel, onHandoff, live: { notify: false } });
    expect(await askForPerson(handler, await converse(handler))).toEqual({
      state: 'unavailable',
    });
    await attend();
    expect(await askForPerson(handler, await converse(handler))).toEqual({ state: 'waiting' });
    expect(told).toEqual([]);

    // An explicit `notify` replaces it, and an explicit `offer` wins.
    await attend(clock - 1);
    handler = makeHandler(bots, { channel, onHandoff, live: { notify, offer: 'open' } });
    expect(await askForPerson(handler, await converse(handler))).toEqual({
      state: 'unavailable',
    });
    handler = makeHandler(bots, { channel, onHandoff, live: { notify } });
    expect(await askForPerson(handler, await converse(handler))).toEqual({ state: 'waiting' });
    handler = makeHandler(bots, { channel, live: { notify: false, offer: 'always' } });
    expect(await askForPerson(handler, await converse(handler))).toEqual({ state: 'waiting' });
    expect(told).toEqual(['notify support']);
  });

  it('fails a request whose notice throws while nobody takes chats, and opens it while someone does', async () => {
    const channel = memoryLiveChannel();
    const onHandoff: HandoffTransport = async () => {
      throw new Error(`Could not mail ${EMAIL}`);
    };
    const handler = makeHandler([define('console')], { channel, onHandoff });
    const alone = await converse(handler);
    expect(await askForPerson(handler, alone)).toEqual({ state: 'failed' });
    expect(await newest(alone.conversationId)).toBeUndefined();
    expect(errors).toEqual(['internal_error: The onHandoff hook failed: Error.']);
    await attend();
    const seen = await converse(handler);
    expect(await askForPerson(handler, seen)).toEqual({ state: 'waiting' });
    expect((await newest(seen.conversationId))?.target).toMatch(CONSOLE_TARGET);
    expect(channel.calls).toEqual([]);
    expectNoValues(EMAIL, alone.conversationId, seen.conversationId);
  });
});

describe("a 'channel' bot in an app with the console (ADR-0057, decision 1)", () => {
  it('opens a thread and keeps the chat off the list, with no notice, no report.live and no desk', async () => {
    const channel = memoryLiveChannel({ secret: SIGNING });
    const notify = vi.fn(async () => {});
    const failing = withList(store, {
      desk: async () => {
        throw new Error('The admin store is down.');
      },
    });
    const bot = define('channel', { live: { waitMinutes: 3 } });
    const handler = makeHandler([bot], { channel, live: { notify }, store: failing });
    const visitor = await converse(handler);
    expect(await askForPerson(handler, visitor)).toEqual({ state: 'waiting' });
    const target = channel.latestTarget() ?? '';
    expect(target).not.toMatch(CONSOLE_TARGET);
    expect(await newest(visitor.conversationId)).toMatchObject({
      state: 'waiting',
      target,
      channelOnly: true,
    });
    expect(opens(channel)).toHaveLength(1);
    expect(opens(channel)[0]?.report).not.toHaveProperty('live');
    // The repair on `POST /live`, a visitor's message, and a person's message from the channel.
    expect((await live(handler, visitor)).state).toBe('waiting');
    expect((await live(handler, visitor, VISITOR_TEXT)).state).toBe('waiting');
    await fromChannel(handler, channel, target);
    expect((await live(handler, visitor)).state).toBe('live');
    // A missed timeout.
    const missed = await converse(handler);
    expect(await askForPerson(handler, missed)).toEqual({ state: 'waiting' });
    clock += 3 * 60_000;
    expect((await live(handler, missed)).state).toBe('missed');
    expect(await entries()).toEqual([]);
    expect(notify).not.toHaveBeenCalled();
    expect(errors).toEqual([]);
  });

  it('keeps a chat that a handoff form opens in the channel, and asks for nobody in the console', async () => {
    const channel = memoryLiveChannel({ secret: SIGNING });
    const available = vi.fn(async () => true);
    const bot = define('channel', { handoff: { form: 'contact', available }, forms: [contact] });
    const handler = makeHandler([bot], { channel });
    const visitor = await converse(handler);
    const shown = await askForPerson(handler, visitor);
    const asked = available.mock.calls.length;
    expect(await submit(handler, visitor, shown.form?.handle ?? '', { email: EMAIL })).toEqual({
      state: 'sent',
      handoff: 'waiting',
    });
    expect(available).toHaveBeenCalledTimes(asked);
    expect(opens(channel)).toHaveLength(1);
    expect(await newest(visitor.conversationId)).toMatchObject({
      state: 'waiting',
      channelOnly: true,
    });
    expect((await live(handler, visitor)).state).toBe('waiting');
    expect(await entries()).toEqual([]);
    expect(errors).toEqual([]);
  });

  it('answers 404 to a reply and an end from the console, with nothing stored, posted or reported', async () => {
    const channel = memoryLiveChannel({ secret: SIGNING });
    const handler = makeHandler([define('channel')], { channel });
    const visitor = await converse(handler);
    expect(await askForPerson(handler, visitor)).toEqual({ state: 'waiting' });
    const target = channel.latestTarget() ?? '';
    const token = await signIn(handler);
    const reference = await referenceOf(token, visitor.conversationId);
    const before = await everything(visitor.conversationId);
    const calls = channel.calls.length;
    for (const state of ['waiting', 'live'] as const) {
      const body = replyBody(reference, target);
      expect((await ask(handler, token, 'live-reply', body)).status).toBe(404);
      // Sent again, it isn't taken for one on its way or stored.
      expect((await ask(handler, token, 'live-reply', body)).status).toBe(404);
      expect((await ask(handler, token, 'live-end', { reference, target })).status).toBe(404);
      // A made-up console target is refused alike, so no end that never happened is reported.
      const forged = `console:${'0'.repeat(32)}`;
      expect((await ask(handler, token, 'live-reply', replyBody(reference, forged))).status).toBe(
        404,
      );
      expect((await ask(handler, token, 'live-end', { reference, target: forged })).status).toBe(
        404,
      );
      expect(await ask(handler, token, 'live-done', { reference, target })).toEqual({
        status: 200,
        body: { outcome: 'gone' },
      });
      if (state === 'waiting') {
        expect(await everything(visitor.conversationId)).toEqual(before);
        expect(channel.calls).toHaveLength(calls);
        await fromChannel(handler, channel, target);
      }
    }
    expect(await newest(visitor.conversationId)).toMatchObject({ state: 'live', target });
    expect(channel.calls.filter((call) => call.kind === 'post' || call.kind === 'close')).toEqual(
      [],
    );
    // The poll still reads it, as the Conversations review does, and with no entry it is over.
    const polled = await ask(handler, token, 'live', { chat: { reference, target } });
    expect(polled.status).toBe(200);
    expect(polled.body.chats).toEqual([]);
    expect(polled.body.chat.state).toBe('ended');
    expect(polled.body.chat.messages.length).toBeGreaterThan(0);
    expect(await entries()).toEqual([]);
    expect(heard).toEqual([]);
    expect(errors).toEqual([]);
  });

  it('keeps the place line on every state note of its chat', async () => {
    const channel = memoryLiveChannel({ secret: SIGNING });
    const bot = define('channel', { live: { waitMinutes: 3 } });
    const handler = makeHandler([bot], { channel });
    // The first person's `live` note, the copies a long chat writes forward, and the end.
    const talking = await converse(handler);
    expect(await askForPerson(handler, talking)).toEqual({ state: 'waiting' });
    const target = channel.latestTarget() ?? '';
    await fromChannel(handler, channel, target);
    await deep(talking.conversationId);
    expect((await live(handler, talking, VISITOR_TEXT)).state).toBe('live');
    await deep(talking.conversationId);
    await fromChannel(handler, channel, target);
    await fromChannel(handler, channel, target, 'end');
    const states = await stateNotes(talking.conversationId);
    expect(states.map((each) => each.state)).toEqual(['waiting', 'live', 'live', 'live', 'ended']);
    expect(states.every((each) => each.channelOnly === true)).toBe(true);
    // `missed`.
    const missed = await converse(handler);
    expect(await askForPerson(handler, missed)).toEqual({ state: 'waiting' });
    clock += 3 * 60_000;
    expect((await live(handler, missed)).state).toBe('missed');
    expect(await stateNotes(missed.conversationId)).toEqual([
      expect.objectContaining({ state: 'waiting', channelOnly: true }),
      expect.objectContaining({ state: 'missed', channelOnly: true }),
    ]);
  });

  it('refuses a reply and an end to a chat out of reach, and notes a person in it with the place line', async () => {
    const channel = memoryLiveChannel({ secret: SIGNING });
    const bot = define('channel');
    const handler = makeHandler([bot], { channel });
    const visitor = await converse(handler);
    expect(await askForPerson(handler, visitor)).toEqual({ state: 'waiting' });
    const target = channel.latestTarget() ?? '';
    await outOfReach(visitor.conversationId);
    // A cold instance reads no state.
    const cold = makeHandler([bot], { channel });
    const token = await signIn(cold);
    const reference = await referenceOf(token, visitor.conversationId);
    const before = await everything(visitor.conversationId);
    expect((await ask(cold, token, 'live-reply', replyBody(reference, target))).status).toBe(404);
    expect((await ask(cold, token, 'live-end', { reference, target })).status).toBe(404);
    // A made-up console target opens no way around it.
    const forged = `console:${'0'.repeat(32)}`;
    expect((await ask(cold, token, 'live-reply', replyBody(reference, forged))).status).toBe(404);
    expect((await ask(cold, token, 'live-end', { reference, target: forged })).status).toBe(404);
    expect(await everything(visitor.conversationId)).toEqual(before);
    expect(await entries()).toEqual([]);
    await fromChannel(cold, channel, target);
    expect(await newest(visitor.conversationId)).toMatchObject({
      state: 'live',
      target,
      channelOnly: true,
    });
    expect(await entries()).toEqual([]);
    expect(errors).toEqual([]);
  });
});

describe("a 'both' bot's notes (ADR-0057, decision 1)", () => {
  it('carry no place line, with a channel only and with both', async () => {
    for (const options of [false, {}] as const) {
      const channel = memoryLiveChannel({ secret: SIGNING });
      const handler = makeHandler([define('both', { live: { waitMinutes: 3 } })], {
        channel,
        live: options,
      });
      const talking = await converse(handler);
      expect(await askForPerson(handler, talking)).toEqual({ state: 'waiting' });
      const target = channel.latestTarget() ?? '';
      await fromChannel(handler, channel, target);
      await fromChannel(handler, channel, target, 'end');
      const missed = await converse(handler);
      expect(await askForPerson(handler, missed)).toEqual({ state: 'waiting' });
      clock += 3 * 60_000;
      expect((await live(handler, missed)).state).toBe('missed');
      const notes = [
        ...(await stateNotes(talking.conversationId)),
        ...(await stateNotes(missed.conversationId)),
      ];
      expect(notes.map((each) => each.state)).toEqual([
        'waiting',
        'live',
        'ended',
        'waiting',
        'missed',
      ]);
      for (const each of notes) expect(each).not.toHaveProperty('channelOnly');
      for (const item of [
        ...(await everything(talking.conversationId)),
        ...(await everything(missed.conversationId)),
      ]) {
        const text = item.type === 'message' ? JSON.stringify(item.parts) : '';
        expect(text).not.toContain('[askdare:live-place]');
      }
    }
  });
});

describe('a chat keeps the place it opened in (ADR-0057, decision 1)', () => {
  it("keeps a 'console' chat in the console under 'channel'", async () => {
    const channel = memoryLiveChannel({ secret: SIGNING });
    const before = makeHandler([define('console')], { channel, onHandoff: async () => {} });
    const visitor = await converse(before);
    expect(await askForPerson(before, visitor)).toEqual({ state: 'waiting' });
    const target = (await newest(visitor.conversationId))?.target ?? '';
    expect(target).toMatch(CONSOLE_TARGET);
    const after = makeHandler([define('channel')], { channel });
    expect((await live(after, visitor, VISITOR_TEXT)).state).toBe('waiting');
    const token = await signIn(after);
    const reference = await referenceOf(token, visitor.conversationId);
    expect(await ask(after, token, 'live-reply', replyBody(reference, target))).toEqual({
      status: 200,
      body: { outcome: 'stored' },
    });
    expect((await live(after, visitor)).state).toBe('live');
    expect(await entries()).toEqual([expect.objectContaining({ target, state: 'live' })]);
    expect(await ask(after, token, 'live-end', { reference, target })).toEqual({
      status: 200,
      body: { outcome: 'ended' },
    });
    // The visitor talks to the bot again: the chat is over, not out of reach, and the page says so.
    const { botId, resumeToken, auth } = visitor;
    const again = post('/messages', { botId, resumeToken, text: 'Hi again' }, auth);
    expect((await streamed(await after(again))).at(-1)?.type).not.toBe('error');
    await settled();
    for (const [action, body] of [
      ['live-reply', replyBody(reference, target)],
      ['live-end', { reference, target }],
    ] as const) {
      expect(await ask(after, token, action, body)).toEqual({
        status: 200,
        body: { outcome: 'ended' },
      });
    }
    expect(channel.calls).toEqual([]);
  });

  it("keeps a 'channel' chat off the list and refused under 'both'", async () => {
    const channel = memoryLiveChannel({ secret: SIGNING });
    const before = makeHandler([define('channel')], { channel });
    const visitor = await converse(before);
    expect(await askForPerson(before, visitor)).toEqual({ state: 'waiting' });
    const target = channel.latestTarget() ?? '';
    const after = makeHandler([define('both')], { channel });
    expect((await live(after, visitor)).state).toBe('waiting');
    expect((await live(after, visitor, VISITOR_TEXT)).state).toBe('waiting');
    await fromChannel(after, channel, target);
    expect(await entries()).toEqual([]);
    const token = await signIn(after);
    const reference = await referenceOf(token, visitor.conversationId);
    expect((await ask(after, token, 'live-reply', replyBody(reference, target))).status).toBe(404);
    expect((await ask(after, token, 'live-end', { reference, target })).status).toBe(404);
    expect(await newest(visitor.conversationId)).toMatchObject({
      state: 'live',
      channelOnly: true,
    });
  });

  it("keeps a 'both' chat answerable from both under 'channel', and posts the console's reply", async () => {
    const channel = memoryLiveChannel({ secret: SIGNING });
    const before = makeHandler([define('both')], { channel });
    const visitor = await converse(before);
    expect(await askForPerson(before, visitor)).toEqual({ state: 'waiting' });
    const target = channel.latestTarget() ?? '';
    expect(await entries()).toEqual([expect.objectContaining({ target, state: 'waiting' })]);
    const after = makeHandler([define('channel')], { channel });
    const token = await signIn(after);
    const reference = await referenceOf(token, visitor.conversationId);
    expect(await ask(after, token, 'live-reply', replyBody(reference, target))).toEqual({
      status: 200,
      body: { outcome: 'stored' },
    });
    expect(channel.calls.filter((call) => call.kind === 'post')).toEqual([
      expect.objectContaining({ target, text: REPLY_TEXT }),
    ]);
    await fromChannel(after, channel, target);
    expect(await entries()).toEqual([expect.objectContaining({ target, state: 'live' })]);
    expect(await newest(visitor.conversationId)).not.toHaveProperty('channelOnly');
  });
});

describe('what answerIn reports (ADR-0057, decision 1)', () => {
  it('names bots and options only, never a text, a name, a target or a conversation ID', async () => {
    const channel = memoryLiveChannel({ secret: SIGNING });
    // A warning at startup: every bot with live chat is the channel's.
    const handler = makeHandler([define('channel')], {
      channel,
      onHandoff: async () => {
        throw new Error(`Could not mail ${EMAIL}`);
      },
    });
    const visitor = await converse(handler);
    expect(await askForPerson(handler, visitor)).toEqual({ state: 'waiting' });
    const target = channel.latestTarget() ?? '';
    await fromChannel(handler, channel, target);
    expect((await live(handler, visitor, VISITOR_TEXT)).state).toBe('live');
    const token = await signIn(handler);
    const reference = await referenceOf(token, visitor.conversationId);
    expect((await ask(handler, token, 'live-reply', replyBody(reference, target))).status).toBe(
      404,
    );
    // A channel that fails to open the chat.
    channel.failNext('open');
    const failed = await converse(handler);
    expect(await askForPerson(handler, failed)).toEqual({ state: 'failed' });
    expect(logged.some((line) => line.includes("handoff.live.answerIn to 'channel'"))).toBe(true);
    expect(errors).toEqual([
      'internal_error: The live channel "memory" failed to open a live chat: Error.',
    ]);
    expectNoValues(
      VISITOR_TEXT,
      REPLY_TEXT,
      PERSON_TEXT,
      COLLEAGUE,
      EMAIL,
      target,
      visitor.conversationId,
      failed.conversationId,
    );
  });
});
