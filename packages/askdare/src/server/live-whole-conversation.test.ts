import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type Bot, type BotDefinition, createBot } from '../bot/define-bot';
import {
  formSentNote,
  formValuesItem,
  liveStateNote,
  personItems,
  storedLiveNote,
  visitorItems,
} from '../conversations/handoff-notes';
import { newItemId, visitorItem } from '../conversations/items';
import { memoryConversations } from '../conversations/memory';
import type { ConversationStore, StoredItem } from '../conversations/port';
import { defineForm } from '../forms/define-form';
import type { ModelGateway, TurnRequest } from '../gateway';
import type { LiveChannel, LiveEarlierConversation, LiveEarlierMessage } from '../handoff/live';
import type { ChatHandoffReport } from '../handoff/report';
import { createLimits } from '../limits/limits';
import { memoryStore } from '../limits/store';
import type { ProtocolEvent } from '../protocol/events';
import { decodeEvent, SseParser } from '../protocol/sse';
import { createTokenService, type TokenService } from '../security/tokens';
import { type MemoryLiveChannel, memoryLiveChannel } from '../testing/memory-live-channel';
import { handoffOutput } from '../tools/handoff';
import type { EarlierMessages, TranscriptPage } from './earlier-conversation';
import type { EmbedAssets } from './embed-page';
import { createRequestHandler, type HandlerConfig, type RequestHandler } from './handler';
import { createHandoffs, type HandoffVisitor } from './handoff';
import { createLiveChats, type LiveChats } from './live';

// The whole conversation when a live chat starts (ADR-0044, as built in 0.10-l2), through the
// handler with the in-memory live channel and store. The gateway is a fake, as in live.test.ts.

const APP = 'https://app.example.com';
const BASE = `${APP}/api/chat`;
const INBOUND = `${BASE}/handoff/memory`;
/** Texts of old messages that must never reach a log line or an error report. */
const OLD_TEXT = 'old-private-words-91';
const TEAM_TEXT = 'team-private-reply-63';
const LATE_TEXT = 'late-private-words-28';
const FAILURE_TEXT = 'store-failure-details-55';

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
    await store.append(request.conversationId, [answer('Answer.')]);
    request.emit({ type: 'text.delta', messageId: request.messageId, delta: 'Answer.' });
    return { reason: 'completed', usage };
  },
};

const answer = (text: string): StoredItem => ({
  id: newItemId(),
  type: 'message',
  role: 'assistant',
  phase: 'final_answer',
  parts: [{ type: 'text', text }],
});
const question = (text: string): StoredItem => ({
  id: newItemId(),
  type: 'message',
  role: 'user',
  parts: [{ type: 'text', text }],
});

/** What the tests see of the store: page reads, a gate and failures for older pages. */
interface Probe {
  pages: number;
  /** Older pages wait for it while set. */
  gate: Promise<void> | undefined;
  /** The signals older pages got while the gate was set. */
  gated: (AbortSignal | undefined)[];
  /** Older pages fail with it while set. */
  failOlder: Error | undefined;
  /** `info()` fails with it while set. */
  failInfo: Error | undefined;
  /** Every append that holds a `waiting` note fails while set. */
  failWaiting: boolean;
}

let tokens: TokenService;
let store: ConversationStore;
let probe: Probe;
let channel: MemoryLiveChannel;
/** Runs inside the channel's `open()`: after the report's read, before the chat is noted. */
let onOpen: (() => void) | undefined;
let errors: string[];
let pending: Promise<unknown>[];
let logged: string[];
let clock: number;

function probed(inner: ConversationStore): ConversationStore {
  return {
    ...inner,
    info: async (id, signal) => {
      if (probe.failInfo) throw probe.failInfo;
      return inner.info(id, signal);
    },
    page: async (id, options) => {
      probe.pages += 1;
      if (options?.before !== undefined) {
        if (probe.gate) {
          probe.gated.push(options.signal);
          await probe.gate;
        }
        if (probe.failOlder) throw probe.failOlder;
      }
      return inner.page(id, options);
    },
    append: async (id, items, options) => {
      const waiting = items.some((item) => {
        const note = storedLiveNote(item);
        return note?.kind === 'state' && note.state === 'waiting';
      });
      if (probe.failWaiting && waiting) throw new TypeError('the store is busy');
      return inner.append(id, items, options);
    },
  };
}

/** The memory channel, with `onOpen` and, when given, another `earlier()`. */
function liveChannel(earlier?: LiveChannel['earlier']): MemoryLiveChannel {
  const inner = memoryLiveChannel({ secret: 'memory-signing-secret' });
  return {
    ...inner,
    open: async (report, live) => {
      onOpen?.();
      return inner.open(report, live);
    },
    ...(earlier ? { earlier } : {}),
  };
}

function makeHandler(bots: readonly Bot[], extra: Partial<HandlerConfig> = {}): RequestHandler {
  return createRequestHandler({
    openaiFiles: () => gateway,
    bots,
    basePath: '/api/chat',
    assets,
    gateway: () => gateway,
    conversations: store,
    tokens: async () => tokens,
    limits: createLimits({ store: memoryStore() }),
    clientIp: (request) => request.headers.get('x-test-ip') ?? 'test',
    onError: (error) => errors.push(`${error.code}: ${error.message}`),
    liveChannel: channel,
    waitUntil: (work) => pending.push(work),
    ...extra,
  });
}

const contact = defineForm({
  name: 'contact',
  model: false,
  title: 'Contact',
  fields: [{ name: 'email', type: 'email', label: 'Email', required: true }],
});

/** A bot with the setting on, by default. */
const define = (definition: Partial<BotDefinition> = {}): Bot =>
  createBot({
    id: 'support',
    model: 'test-model',
    instructions: 'Help.',
    handoff: { content: 'transcript', live: { wholeConversation: true } },
    forms: [contact],
    ...definition,
  });
const withoutSetting = (handoff: Partial<NonNullable<BotDefinition['handoff']>> = {}): Bot =>
  define({ handoff: { content: 'transcript', live: true, ...(handoff as object) } });

beforeEach(async () => {
  clock = Date.UTC(2026, 11, 26, 10);
  vi.spyOn(Date, 'now').mockImplementation(() => clock);
  tokens = await createTokenService({ secret: 'd2hvbGUtY29udmVyc2F0aW9uLXRlc3RzLTEyMzQ1Njc4' });
  probe = {
    pages: 0,
    gate: undefined,
    gated: [],
    failOlder: undefined,
    failInfo: undefined,
    failWaiting: false,
  };
  store = probed(memoryConversations());
  channel = liveChannel();
  onOpen = undefined;
  errors = [];
  pending = [];
  script = async () => {};
  logged = [];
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

/** Lets the work after a response finish. */
async function settled(): Promise<void> {
  while (pending.length > 0) await Promise.all(pending.splice(0));
}

async function converse(handler: RequestHandler): Promise<Visitor> {
  const session = (await (await handler(post('/session', { botId: 'support' }))).json()) as {
    accessToken: string;
  };
  const auth = { authorization: `Bearer ${session.accessToken}` };
  const events = await streamed(
    await handler(post('/messages', { botId: 'support', text: 'Hi' }, auth)),
  );
  const created = events.find((event) => event.type === 'conversation.created');
  if (created?.type !== 'conversation.created') throw new Error(JSON.stringify(events));
  await settled();
  const grant = await tokens.verifyResume(created.resumeToken, 'support');
  return { auth, resumeToken: created.resumeToken, conversationId: grant.conversationId };
}

const askForPerson = (handler: RequestHandler, visitor: Visitor) =>
  handler(post('/handoff', { botId: 'support', resumeToken: visitor.resumeToken }, visitor.auth));

const message = (handler: RequestHandler, visitor: Visitor, text: string) =>
  handler(
    post('/messages', { botId: 'support', text, resumeToken: visitor.resumeToken }, visitor.auth),
  );

const live = (handler: RequestHandler, visitor: Visitor, fields: Record<string, unknown> = {}) =>
  handler(
    post('/live', { botId: 'support', resumeToken: visitor.resumeToken, ...fields }, visitor.auth),
  );

/** The handoff form, from the button to its submission. */
async function submitForm(handler: RequestHandler, visitor: Visitor): Promise<Response> {
  const asked = (await (await askForPerson(handler, visitor)).json()) as {
    state: string;
    form?: { handle: string };
  };
  if (asked.state !== 'requested' || !asked.form) throw new Error(JSON.stringify(asked));
  return handler(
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
}

/** A model turn whose script calls the `handoff` tool, as the model would. */
function modelHandoff(): void {
  script = async (request) => {
    const callId = 'call_live';
    const result = await request.handoff?.run({
      callId,
      arguments: JSON.stringify({ reason: 'visitor_asked', summary: 'Wants a person.' }),
    });
    if (!result) throw new Error('no handoff');
    await request.conversations.append(request.conversationId, [
      { id: newItemId(), type: 'call', callId, name: 'handoff', arguments: '{}' },
      { id: newItemId(), type: 'call_output', callId, output: handoffOutput(result.state) },
    ]);
  };
}

/**
 * Appends a conversation of more than one history page after `converse`'s first turn: 60 turns,
 * some with tool calls or a form's values, and an earlier live chat with the visitor's and a
 * person's messages. Returns every visible message, oldest first, as history shows them.
 */
async function longConversation(conversationId: string): Promise<LiveEarlierMessage[]> {
  const visible: LiveEarlierMessage[] = [
    { role: 'user', text: 'Hi' },
    { role: 'assistant', text: 'Answer.' },
  ];
  const items: StoredItem[] = [];
  const at = clock - 3_600_000;
  for (let turn = 1; turn <= 60; turn += 1) {
    const asked = turn === 1 ? `Question 1 ${OLD_TEXT} <!channel> <@U123>` : `Question ${turn}`;
    items.push(question(asked));
    visible.push({ role: 'user', text: asked });
    if (turn % 5 === 0) {
      const callId = `call_${turn}`;
      items.push(
        { id: newItemId(), type: 'call', callId, name: 'find_slots', arguments: '{}' },
        { id: newItemId(), type: 'call_output', callId, output: '{"slot":"tool-output-text"}' },
      );
    }
    items.push(answer(`Answer ${turn}`));
    visible.push({ role: 'assistant', text: `Answer ${turn}` });
    if (turn % 7 === 0) {
      items.push(
        formSentNote('contact', `call_form_${turn}`),
        formValuesItem([['Email', 'form-value@example.com']]),
      );
    }
    if (turn === 30) {
      items.push(
        liveStateNote('waiting', at, 'memory:old'),
        ...visitorItems('Is anyone there?', at + 1),
        liveStateNote('live', at + 2, 'memory:old'),
        ...personItems(TEAM_TEXT, at + 2, 'Anna'),
        liveStateNote('ended', at + 3, 'memory:old'),
      );
      visible.push(
        { role: 'user', text: 'Is anyone there?' },
        { role: 'assistant', author: 'person', text: TEAM_TEXT },
      );
    }
  }
  await store.append(conversationId, items);
  return visible;
}

const earlierCalls = () => channel.calls.flatMap((call) => (call.kind === 'earlier' ? [call] : []));
const openedReport = (): ChatHandoffReport => {
  const open = channel.calls.find((call) => call.kind === 'open');
  if (open?.kind !== 'open') throw new Error('nothing opened');
  return open.report;
};

/** The newest live state note: its state and target. */
async function latestState(conversationId: string) {
  const { items } = await store.page(conversationId, { limit: 20 });
  for (const item of items.toReversed()) {
    const note = storedLiveNote(item);
    if (note?.kind === 'state') return { state: note.state, target: note.target };
  }
  return undefined;
}

function expectNoValues(...values: string[]): void {
  for (const value of values) {
    for (const line of [...logged, ...errors]) expect(line).not.toContain(value);
  }
}

/** The report's transcript holds `role` and `text` and nothing else. */
function expectPlainTranscript(report: ChatHandoffReport): void {
  expect(report.transcript?.length).toBeGreaterThan(0);
  for (const each of report.transcript ?? [])
    expect(Object.keys(each).sort()).toEqual(['role', 'text']);
}

describe('the report', () => {
  it("carries a person's earlier message as role and text only, with the setting on and off", async () => {
    for (const bot of [define(), withoutSetting()]) {
      const on = bot.handoff?.live?.wholeConversation !== undefined;
      store = probed(memoryConversations());
      channel = liveChannel();
      const handler = makeHandler([bot]);
      const visitor = await converse(handler);
      const at = clock - 60_000;
      await store.append(visitor.conversationId, [
        liveStateNote('waiting', at, 'memory:old'),
        liveStateNote('live', at + 1, 'memory:old'),
        ...personItems(TEAM_TEXT, at + 1, 'Anna'),
        liveStateNote('ended', at + 2, 'memory:old'),
      ]);
      expect(await (await askForPerson(handler, visitor)).json()).toEqual({ state: 'waiting' });
      await settled();
      const report = openedReport();
      expect(report.transcript, String(on)).toEqual([
        { role: 'user', text: 'Hi' },
        { role: 'assistant', text: 'Answer.' },
        { role: 'assistant', text: TEAM_TEXT },
      ]);
      expectPlainTranscript(report);
      // The author stays inside askdare, for the earlier messages only.
      expect(
        earlierCalls().map((call) => call.messages.at(-1)),
        String(on),
      ).toEqual(on ? [{ role: 'assistant', author: 'person', text: TEAM_TEXT }] : []);
    }
  });
});

describe('the setting at startup', () => {
  it('refuses a live channel without earlier() for a bot with the setting', () => {
    const inner = memoryLiveChannel({ name: 'helpdesk' });
    const { earlier: _, ...without } = inner;
    expect(() => makeHandler([define()], { liveChannel: without })).toThrow(TypeError);
    expect(() => makeHandler([define()], { liveChannel: without })).toThrow(
      '[askdare] Bot "support" turns handoff.live.wholeConversation on, but the live channel "helpdesk" has no earlier() method.',
    );
    expect(() => makeHandler([withoutSetting()], { liveChannel: without })).not.toThrow();
  });
});

describe('with the setting off', () => {
  // The numbers are the base branch's (release/0.10 before l2), measured on this conversation.
  it('opens as before: no earlier(), no work after the response, the same reads', async () => {
    const counts: Record<string, { pages: number; work: number }> = {};
    const flows: [string, (handler: RequestHandler, visitor: Visitor) => Promise<unknown>][] = [
      ['button', askForPerson],
      ['form', submitForm],
      [
        'model',
        async (handler, visitor) => {
          modelHandoff();
          return streamed(await message(handler, visitor, 'A person, please.'));
        },
      ],
    ];
    for (const [flow, run] of flows) {
      store = probed(memoryConversations());
      channel = liveChannel();
      const bot = withoutSetting(flow === 'form' ? { form: 'contact' } : {});
      const handler = makeHandler([bot]);
      const visitor = await converse(handler);
      await longConversation(visitor.conversationId);
      script = async () => {};
      probe.pages = 0;
      const work = pending.length;
      await run(handler, visitor);
      counts[flow] = { pages: probe.pages, work: pending.length - work };
      await settled();
      expect(earlierCalls(), flow).toEqual([]);
      expectPlainTranscript(openedReport());
      expect(await latestState(visitor.conversationId), flow).toMatchObject({ state: 'waiting' });
    }
    expect(counts).toEqual({
      button: { pages: 3, work: 0 },
      form: { pages: 4, work: 0 },
      // The turn's own work after its response, as before.
      model: { pages: 3, work: 1 },
    });
  });
});

describe('the whole conversation', () => {
  it('posts every earlier message once, oldest first, ending with the request', async () => {
    const handler = makeHandler([define()]);
    const visitor = await converse(handler);
    const visible = await longConversation(visitor.conversationId);
    // Older pages wait until the visitor has written after the open.
    let release!: () => void;
    onOpen = () => {
      probe.gate = new Promise((resolve) => {
        release = resolve;
      });
    };
    expect(await (await askForPerson(handler, visitor)).json()).toEqual({ state: 'waiting' });
    expect((await live(handler, visitor, { text: LATE_TEXT })).status).toBe(200);
    release();
    await settled();

    const report = openedReport();
    expectPlainTranscript(report);
    const transcript = report.transcript ?? [];
    expect(transcript.length).toBeLessThan(visible.length);
    const [earlier, ...more] = earlierCalls();
    expect(more).toEqual([]);
    expect(earlier).toEqual({
      kind: 'earlier',
      target: 'memory:1',
      messages: visible,
      omitted: { messages: 0, exact: true },
    });
    // The join: the messages end with exactly what the request carries.
    expect(
      earlier?.messages.slice(-transcript.length).map(({ role, text }) => ({ role, text })),
    ).toEqual(transcript);
    const texts = (earlier?.messages ?? []).map(({ text }) => text).join('\n');
    for (const hidden of [LATE_TEXT, '[askdare', 'tool-output-text', 'form-value@example.com']) {
      expect(texts).not.toContain(hidden);
    }
    expect(earlier?.messages.filter((each) => each.author === 'person')).toEqual([
      { role: 'assistant', author: 'person', text: TEAM_TEXT },
    ]);
    // It only read: the chat waits as it did, with nothing appended after the visitor's message.
    expect(await latestState(visitor.conversationId)).toEqual({
      state: 'waiting',
      target: 'memory:1',
    });
    const { items } = await store.page(visitor.conversationId, { limit: 1 });
    expect(items[0]?.type === 'message' && items[0].parts).toEqual([
      { type: 'text', text: LATE_TEXT },
    ]);
    expectNoValues(OLD_TEXT, TEAM_TEXT, LATE_TEXT);
    expect(errors).toEqual([]);
  });

  it('leaves the oldest out under smaller limits, and counts them', async () => {
    const handler = makeHandler([
      define({
        handoff: {
          content: 'transcript',
          live: { wholeConversation: { maxMessages: 70, maxCharacters: 4_000 } },
        },
      }),
    ]);
    const visitor = await converse(handler);
    const visible = await longConversation(visitor.conversationId);
    await askForPerson(handler, visitor);
    await settled();
    expect(earlierCalls()).toEqual([
      {
        kind: 'earlier',
        target: 'memory:1',
        messages: visible.slice(-70),
        omitted: { messages: visible.length - 70, exact: true },
      },
    ]);
  });

  it('posts what it read when an older page fails, and reports only the error’s name', async () => {
    const handler = makeHandler([define()]);
    const visitor = await converse(handler);
    const visible = await longConversation(visitor.conversationId);
    onOpen = () => {
      probe.failOlder = new TypeError(FAILURE_TEXT);
    };
    await askForPerson(handler, visitor);
    await settled();
    const [earlier] = earlierCalls();
    expect(earlier?.omitted.exact).toBe(false);
    expect(earlier?.messages.length).toBeGreaterThan(0);
    expect(earlier?.messages.length).toBeLessThan(visible.length);
    expect(earlier?.messages).toEqual(visible.slice(-(earlier?.messages.length ?? 0)));
    expect(errors).toEqual([
      'internal_error: The live channel "memory" failed to post the earlier conversation: TypeError.',
    ]);
    expectNoValues(FAILURE_TEXT, OLD_TEXT, TEAM_TEXT);
    expect(await latestState(visitor.conversationId)).toMatchObject({ state: 'waiting' });
  });

  it('hands a short conversation over too: the channel decides what to post', async () => {
    const handler = makeHandler([define()]);
    const visitor = await converse(handler);
    await askForPerson(handler, visitor);
    await settled();
    expect(earlierCalls()).toEqual([
      {
        kind: 'earlier',
        target: 'memory:1',
        messages: [
          { role: 'user', text: 'Hi' },
          { role: 'assistant', text: 'Answer.' },
        ],
        omitted: { messages: 0, exact: true },
      },
    ]);
  });
});

describe('the posting in the background', () => {
  /** A channel whose `earlier()` waits for `release`, recording when it settled. */
  function holdingChannel() {
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const state = { started: false, settled: false };
    channel = liveChannel(async () => {
      state.started = true;
      await held;
      state.settled = true;
    });
    return { release, state };
  }

  it('answers the button, the form and the model, and notes the chat, before earlier() settles', async () => {
    const flows: [string, (handler: RequestHandler, visitor: Visitor) => Promise<void>][] = [
      [
        'button',
        async (handler, visitor) => {
          expect(await (await askForPerson(handler, visitor)).json()).toEqual({ state: 'waiting' });
        },
      ],
      [
        'form',
        async (handler, visitor) => {
          expect(await (await submitForm(handler, visitor)).json()).toEqual({
            state: 'sent',
            handoff: 'waiting',
          });
        },
      ],
      [
        'model',
        async (handler, visitor) => {
          modelHandoff();
          const events = await streamed(await message(handler, visitor, 'A person, please.'));
          expect(events.at(-1)?.type).toBe('message.end');
        },
      ],
    ];
    for (const [flow, run] of flows) {
      store = probed(memoryConversations());
      const { release, state } = holdingChannel();
      const handler = makeHandler([
        define({
          handoff: {
            content: 'transcript',
            live: { wholeConversation: true },
            ...(flow === 'form' ? { form: 'contact' } : {}),
          },
        }),
      ]);
      const visitor = await converse(handler);
      script = async () => {};
      await run(handler, visitor);
      expect(await latestState(visitor.conversationId), flow).toEqual({
        state: 'waiting',
        target: 'memory:1',
      });
      expect(state.settled, flow).toBe(false);
      release();
      await settled();
      expect(state, flow).toEqual({ started: true, settled: true });
    }
  });

  it('leaves the chat waiting when earlier() throws, and reports only internal_error', async () => {
    const handler = makeHandler([define()]);
    const visitor = await converse(handler);
    await longConversation(visitor.conversationId);
    channel.failNext('earlier');
    await askForPerson(handler, visitor);
    await settled();
    expect(errors).toEqual([
      'internal_error: The live channel "memory" failed to post the earlier conversation: Error.',
    ]);
    expect(await latestState(visitor.conversationId)).toMatchObject({ state: 'waiting' });
    const read = (await (await live(handler, visitor)).json()) as { state: string };
    expect(read.state).toBe('waiting');
    expect(channel.calls.filter((call) => call.kind === 'close')).toEqual([]);
    expectNoValues(OLD_TEXT, TEAM_TEXT);
  });

  it('posts nothing for a chat whose waiting note could not be stored', async () => {
    const flows: [string, (handler: RequestHandler, visitor: Visitor) => Promise<unknown>][] = [
      ['button', askForPerson],
      ['form', submitForm],
      [
        'model',
        async (handler, visitor) => {
          modelHandoff();
          return streamed(await message(handler, visitor, 'A person, please.'));
        },
      ],
    ];
    for (const [flow, run] of flows) {
      store = probed(memoryConversations());
      channel = liveChannel();
      const handler = makeHandler([
        define({
          handoff: {
            content: 'transcript',
            live: { wholeConversation: true },
            ...(flow === 'form' ? { form: 'contact' } : {}),
          },
        }),
      ]);
      const visitor = await converse(handler);
      script = async () => {};
      probe.failWaiting = true;
      // The note is retried for about two seconds before the open gives up on it.
      await run(handler, visitor);
      probe.failWaiting = false;
      await settled();
      expect(
        channel.calls.filter((call) => call.kind === 'open'),
        flow,
      ).toHaveLength(1);
      expect(earlierCalls(), flow).toEqual([]);
    }
  }, 20_000);

  it('posts nothing when the report carries no transcript', async () => {
    const conversations = memoryConversations();
    const earlier = vi.fn(async () => {});
    const live = {
      status: async () => ({ record: undefined, expired: false, unknown: false, depth: 0 }),
      open: async () => ({ target: 'memory:1', at: clock }),
      earlier,
    } as unknown as LiveChats;
    const visitor: HandoffVisitor = {
      visitorId: `v_${'a'.repeat(32)}`,
      key: undefined,
      identity: undefined,
      locale: 'en',
      clientIp: 'x',
      version: 'default',
    };
    const work: Promise<unknown>[] = [];
    const transcripts: TranscriptPage[] = [
      { messages: [] },
      { messages: [{ role: 'user', text: 'Hi' }] },
    ];
    for (const page of transcripts) {
      const handoffs = createHandoffs({
        limits: createLimits({ store: memoryStore() }),
        conversations,
        onError: (error) => errors.push(`${error.code}: ${error.message}`),
        checkInput: async (_bot, _visitor, text) => text,
        transcript: async () => page,
        live,
        waitUntil: (each) => work.push(each),
      });
      const id = await conversations.create({ botId: 'support', owner: 'visitor:v_1' });
      expect(await handoffs.fromVisitor(tokens, define(), visitor, id)).toEqual({
        state: 'waiting',
      });
    }
    await Promise.all(work);
    // Only the conversation with a transcript gets its earlier messages.
    expect(earlier).toHaveBeenCalledTimes(1);
    expect(errors).toEqual([]);
  });

  it("passes its deadline's signal to the store's reads", async () => {
    const handler = makeHandler([define()]);
    const visitor = await converse(handler);
    await longConversation(visitor.conversationId);
    let release!: () => void;
    onOpen = () => {
      probe.gate = new Promise((resolve) => {
        release = resolve;
      });
    };
    // Only the timers the deadline uses: the store's own timeout keeps running in real time.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    expect(await (await askForPerson(handler, visitor)).json()).toEqual({ state: 'waiting' });
    for (let turn = 0; turn < 50 && probe.gated.length === 0; turn += 1) {
      await new Promise((resolve) => setImmediate(resolve));
    }
    const [signal] = probe.gated;
    expect(signal?.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(150_000);
    expect(signal?.aborted).toBe(true);
    release();
    await settled();
    expect(earlierCalls()).toEqual([]);
    expect(errors).toEqual([
      'internal_error: The live channel "memory" failed to post the earlier conversation: TimeoutError.',
    ]);
  });
});

describe('active()', () => {
  /** A channel that keeps what `earlier()` got, to ask `active()` later. */
  function capturing() {
    const got: { conversation?: LiveEarlierConversation } = {};
    channel = liveChannel(async (_target, conversation) => {
      got.conversation = conversation;
    });
    return got;
  }

  async function opened(handler: RequestHandler) {
    const visitor = await converse(handler);
    await askForPerson(handler, visitor);
    await settled();
    return visitor;
  }

  it('is true while the chat waits or is live, and false once a person ends it', async () => {
    const got = capturing();
    const handler = makeHandler([
      define({
        handoff: {
          content: 'transcript',
          limits: { perConversation: 2 },
          live: { wholeConversation: true },
        },
      }),
    ]);
    const visitor = await opened(handler);
    const first = got.conversation;
    if (!first) throw new Error('no earlier() call');
    expect(await first.active()).toBe(true);
    const ref = channel.refOf('memory:1') ?? '';
    await handler(
      await channel.inbound(INBOUND, [{ kind: 'message', ref, id: 'Ev1', text: 'Hi!' }]),
    );
    await settled();
    expect(await first.active()).toBe(true);
    await handler(await channel.inbound(INBOUND, [{ kind: 'end', ref, id: 'Ev2' }]));
    await settled();
    expect(await first.active()).toBe(false);

    // A second chat in the same conversation is going on, but under another target.
    expect(await (await askForPerson(handler, visitor)).json()).toEqual({ state: 'waiting' });
    await settled();
    expect(got.conversation).not.toBe(first);
    expect(await got.conversation?.active()).toBe(true);
    expect(await first.active()).toBe(false);
  });

  it("is false for a chat whose state is out of a scan's reach", async () => {
    const got = capturing();
    const handler = makeHandler([define()]);
    const visitor = await opened(handler);
    expect(await got.conversation?.active()).toBe(true);
    // 1,200 live items with no state note among them: more than a scan reads (1,000).
    const items = Array.from({ length: 600 }, (_, n) => visitorItems(`m${n}`, clock + n)).flat();
    await store.append(visitor.conversationId, items);
    expect(await got.conversation?.active()).toBe(false);
  });

  it("is false for another bot's conversation", async () => {
    const conversations = memoryConversations();
    const bot = define();
    let active: LiveEarlierConversation['active'] | undefined;
    const live = createLiveChats({
      channel: {
        ...memoryLiveChannel(),
        earlier: async (_target, conversation) => {
          active = conversation.active;
        },
      },
      conversations,
      limits: createLimits({ store: memoryStore() }),
      tokens: async () => tokens,
      bots: new Map([[bot.id, bot]]),
      onError: (error) => errors.push(`${error.code}: ${error.message}`),
    });
    const collect = async (): Promise<EarlierMessages> => ({
      messages: [{ role: 'user', text: 'Hi' }],
      omitted: { messages: 0, exact: true },
    });
    for (const [owner, expected] of [
      ['other', false],
      ['support', true],
    ] as const) {
      const id = await conversations.create({ botId: owner, owner: 'visitor:v_1' });
      await conversations.append(id, [liveStateNote('waiting', clock, 'memory:1')]);
      await live.earlier(bot, id, 'memory:1', { conversationId: id } as ChatHandoffReport, collect);
      expect(await active?.(), owner).toBe(expected);
    }
    expect(errors).toEqual([]);
  });

  it('is false once the visitor deletes the conversation', async () => {
    const got = capturing();
    const handler = makeHandler([define()]);
    const visitor = await opened(handler);
    expect(await got.conversation?.active()).toBe(true);
    const deleted = await handler(
      new Request(`${BASE}/conversation`, {
        method: 'DELETE',
        headers: {
          ...visitor.auth,
          'content-type': 'application/json',
          origin: APP,
          host: 'app.example.com',
        },
        body: JSON.stringify({ botId: 'support', resumeToken: visitor.resumeToken }),
      }),
    );
    expect(deleted.status).toBe(204);
    expect(await got.conversation?.active()).toBe(false);
  });

  it('throws when the store cannot be read', async () => {
    const got = capturing();
    const handler = makeHandler([define()]);
    await opened(handler);
    probe.failInfo = new TypeError(FAILURE_TEXT);
    await expect(got.conversation?.active()).rejects.toThrow(TypeError);
  });

  it('never appends: a chat past waitMinutes gets no missed note from it', async () => {
    const got = capturing();
    const handler = makeHandler([define()]);
    const visitor = await opened(handler);
    const before = (await store.page(visitor.conversationId, { limit: 100 })).items.length;
    clock += 11 * 60_000;
    expect(await got.conversation?.active()).toBe(true);
    expect((await store.page(visitor.conversationId, { limit: 100 })).items).toHaveLength(before);
    expect(await latestState(visitor.conversationId)).toMatchObject({ state: 'waiting' });
    expect(channel.calls.filter((call) => call.kind === 'close')).toEqual([]);
  });
});

describe('the deadline', () => {
  /** `createLiveChats` alone, with a channel whose `earlier()` the test writes. */
  async function chats(earlier: NonNullable<LiveChannel['earlier']>) {
    const bot = define();
    const reported: string[] = [];
    const live = createLiveChats({
      channel: { ...memoryLiveChannel(), earlier },
      conversations: memoryConversations(),
      limits: createLimits({ store: memoryStore() }),
      tokens: async () => tokens,
      bots: new Map([[bot.id, bot]]),
      onError: (error) => reported.push(`${error.code}: ${error.message}`),
    });
    return { live, bot, reported };
  }
  const found: EarlierMessages = {
    messages: [{ role: 'user', text: OLD_TEXT }],
    omitted: { messages: 0, exact: true },
  };
  const report = { conversationId: 'conv_1' } as ChatHandoffReport;

  it('aborts the signal after 150 seconds, and gives up 10 seconds later', async () => {
    vi.useFakeTimers();
    let signal: AbortSignal | undefined;
    // An adapter that ignores its signal.
    const { live, bot, reported } = await chats(async (_target, _conversation, given) => {
      signal = given;
      await new Promise(() => {});
    });
    let done = false;
    const work = live
      .earlier(bot, 'conv_1', 'memory:1', report, async () => found)
      .then(() => {
        done = true;
      });
    await vi.advanceTimersByTimeAsync(149_999);
    expect(signal?.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(signal?.aborted).toBe(true);
    await vi.advanceTimersByTimeAsync(9_999);
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await work;
    expect(reported).toEqual([
      'internal_error: The live channel "memory" failed to post the earlier conversation: TimeoutError.',
    ]);
  });

  it('counts the reading in, and calls no channel when the deadline passes during it', async () => {
    vi.useFakeTimers();
    const earlier = vi.fn(async () => {});
    const { live, bot, reported } = await chats(earlier);
    const work = live.earlier(bot, 'conv_1', 'memory:1', report, async (signal) => {
      await new Promise((resolve) => setTimeout(resolve, 150_000));
      expect(signal.aborted).toBe(true);
      return found;
    });
    await vi.advanceTimersByTimeAsync(150_000);
    await work;
    expect(earlier).not.toHaveBeenCalled();
    expect(reported).toEqual([
      'internal_error: The live channel "memory" failed to post the earlier conversation: TimeoutError.',
    ]);
    expectNoValues(OLD_TEXT);
  });
});
