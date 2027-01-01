import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { memoryAdminStore } from '../admin/memory';
import type { AdminCountEvent } from '../admin/port';
import {
  type Bot,
  type BotDefinition,
  createBot,
  type HandoffConfig,
  type HandoffUnavailable,
} from '../bot/define-bot';
import { newItemId, visitorItem } from '../conversations/items';
import { memoryConversations } from '../conversations/memory';
import type { ConversationStore } from '../conversations/port';
import { defineForm } from '../forms/define-form';
import type { ChatLeadReport } from '../forms/lead-report';
import type { ModelGateway, TurnRequest } from '../gateway';
import type { ChatHandoffReport } from '../handoff/report';
import { createLimits } from '../limits/limits';
import { memoryStore } from '../limits/store';
import { createOpenAIGateway } from '../openai/gateway';
import {
  type FixtureEvent,
  OPENAI_TEST_BASE_URL,
  responseObject,
  sseStream,
  textTurnEvents,
} from '../openai/testing/msw';
import type { ProtocolEvent } from '../protocol/events';
import type { HistoryResponse } from '../protocol/history';
import { chatFormsSchema, historyResponseSchema } from '../protocol/schemas';
import { decodeEvent, SseParser } from '../protocol/sse';
import { createIdentityVerifier } from '../security/identity';
import { createTokenService, type TokenService } from '../security/tokens';
import { defineTool } from '../tools/define-tool';
import { handoffOutput } from '../tools/handoff';
import { showFormOutput } from '../tools/show-form';
import { HIDDEN_HANDOFF_RULE, NOT_OFFERED } from '../turn/step-offer';
import { adminWriter } from './admin-records';
import type { EmbedAssets } from './embed-page';
import { createRequestHandler, type HandlerConfig, type RequestHandler } from './handler';
import { createHandoffs } from './handoff';

// Handoff (ADR-0030) and forms with leads (ADR-0031) through the handler. The gateway is a fake
// that does what the model would: it calls the turn's handoff and form hooks and stores the calls
// as the OpenAI gateway does; `openai/handoff-forms.test.ts` covers the model's side.

const APP = 'https://app.example.com';
const BASE = `${APP}/api/chat`;
const IDENTITY_SECRET = 'aGFuZG9mZi10ZXN0cy1pZGVudGl0eS1zZWNyZXQtMTIzNA';
/** A value that must never reach a log or an error. */
const SECRET_EMAIL = 'anna.secret@example.com';
const SECRET_TEXT = 'my-private-message-text';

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

const contact = defineForm({
  name: 'contact',
  model: false,
  title: { en: 'Contact', pl: 'Kontakt' },
  fields: [
    { name: 'email', type: 'email', label: 'Email', required: true },
    { name: 'message', type: 'textarea', label: 'Message' },
  ],
});

const offer = defineForm({
  name: 'offer',
  description: 'Contact details for a sales offer.',
  title: 'Get an offer',
  fields: [
    { name: 'email', type: 'email', label: 'Email', required: true },
    {
      name: 'topic',
      type: 'select',
      label: { en: 'Topic', de: 'Thema' },
      toModel: true,
      options: [
        { value: 'pricing', label: 'Pricing' },
        { value: 'demo', label: 'A demo' },
      ],
    },
    { name: 'consent', type: 'consent', label: 'You may contact me.', required: true },
  ],
  submit: 'Send',
});

const usage = {
  inputTokens: 1,
  cachedInputTokens: 0,
  cacheWriteTokens: 0,
  outputTokens: 1,
  reasoningTokens: 0,
};

/** What the fake model does in a turn, after the visitor's message is stored. */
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

/** The calls a model handoff stores: the call and its fixed output. */
async function modelHandoff(request: TurnRequest, args: Record<string, unknown>) {
  const callId = `call_${turns.length}`;
  const json = JSON.stringify(args);
  const result = await request.handoff?.run({ callId, arguments: json });
  if (!result) throw new Error('no handoff in this turn');
  await request.conversations.append(request.conversationId, [
    { id: newItemId(), type: 'call', callId, name: 'handoff', arguments: json },
    {
      id: newItemId(),
      type: 'call_output',
      callId,
      output: handoffOutput(result.state, result.form),
    },
  ]);
  return result;
}

let tokens: TokenService;
let conversations: ConversationStore;
let handoffs: ChatHandoffReport[];
let leads: ChatLeadReport[];
let counts: AdminCountEvent[];
let errors: string[];
let pending: Promise<unknown>[];
let onHandoff: (report: ChatHandoffReport) => void | Promise<void>;
let onLead: (report: ChatLeadReport) => void | Promise<void>;
let logged: string[];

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
    identity: () => createIdentityVerifier({ secret: IDENTITY_SECRET }),
    onHandoff: (report) => onHandoff(report),
    onLead: (report) => onLead(report),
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

const define = (definition: Partial<BotDefinition>): Bot =>
  createBot({ id: 'support', model: 'test-model', instructions: 'Help.', ...definition });

beforeEach(async () => {
  tokens = await createTokenService({ secret: 'aGFuZG9mZi10ZXN0cy1zZWNyZXQtMTIzNDU2Nzg5MGFi' });
  conversations = memoryConversations();
  handoffs = [];
  leads = [];
  counts = [];
  errors = [];
  pending = [];
  turns.length = 0;
  script = async () => {};
  onHandoff = (report) => {
    handoffs.push(report);
  };
  onLead = (report) => {
    leads.push(report);
  };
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
  const parser = new SseParser();
  return parser.push(await response.text()).flatMap((raw) => {
    const result = decodeEvent(raw);
    return result.ok ? [result.event] : [];
  });
}

interface Visitor {
  readonly auth: Record<string, string>;
  resumeToken: string;
}

/** A visitor with a conversation of one turn. */
async function converse(
  handler: RequestHandler,
  options: { readonly ip?: string; readonly identityToken?: string; readonly locale?: string } = {},
): Promise<Visitor & { events: ProtocolEvent[] }> {
  const headers = options.ip ? { 'x-test-ip': options.ip } : {};
  const session = (await (
    await handler(
      post(
        '/session',
        {
          botId: 'support',
          ...(options.identityToken ? { identityToken: options.identityToken } : {}),
        },
        headers,
      ),
    )
  ).json()) as { accessToken: string };
  const auth = { authorization: `Bearer ${session.accessToken}`, ...headers };
  const events = await streamed(
    await handler(
      post(
        '/messages',
        { botId: 'support', text: 'Hi', ...(options.locale ? { locale: options.locale } : {}) },
        auth,
      ),
    ),
  );
  const created = events.find((event) => event.type === 'conversation.created');
  if (created?.type !== 'conversation.created') throw new Error(JSON.stringify(events));
  await Promise.all(pending);
  return { auth, resumeToken: created.resumeToken, events };
}

async function again(handler: RequestHandler, visitor: Visitor): Promise<ProtocolEvent[]> {
  const events = await streamed(
    await handler(
      post(
        '/messages',
        { botId: 'support', text: 'More', resumeToken: visitor.resumeToken },
        visitor.auth,
      ),
    ),
  );
  await Promise.all(pending);
  return events;
}

const askForPerson = (handler: RequestHandler, visitor: Visitor) =>
  handler(post('/handoff', { botId: 'support', resumeToken: visitor.resumeToken }, visitor.auth));

const submit = (handler: RequestHandler, visitor: Visitor, form: string, values: unknown) =>
  handler(
    post(
      '/forms',
      { botId: 'support', resumeToken: visitor.resumeToken, form, values },
      visitor.auth,
    ),
  );

async function history(handler: RequestHandler, visitor: Visitor): Promise<HistoryResponse> {
  const response = await handler(
    post('/history', { botId: 'support', resumeToken: visitor.resumeToken }, visitor.auth),
  );
  expect(response.status).toBe(200);
  return historyResponseSchema.parse(await response.json()) as HistoryResponse;
}

/** Nothing the visitor typed reached a log line or an error report. */
function expectNoValues(...values: string[]): void {
  for (const value of values) {
    for (const line of [...logged, ...errors]) expect(line).not.toContain(value);
  }
}

/**
 * Runs the fake timers one by one until `done`, with a real turn of the event loop between them:
 * signing a handle is real work, and on a slow machine it must not use up the fake time.
 */
async function runTimersUntil(done: () => boolean): Promise<void> {
  while (!done()) {
    if (vi.getTimerCount() > 0) await vi.advanceTimersToNextTimerAsync();
    await new Promise((resolve) => setImmediate(resolve));
  }
}

describe('defineBot and the handler', () => {
  it('reserves the tool names and checks the handoff form', () => {
    expect(() => define({ handoff: { form: 'missing' }, forms: [contact] })).toThrow(
      /handoff\.form must name a form in forms/,
    );
    expect(() => define({ handoff: { model: false, button: false } })).toThrow(/model or button/);
    expect(() => define({ forms: [contact, contact] })).toThrow(/unique names/);
    expect(() => define({ forms: [{ ...contact }] as never })).toThrow(/defineForm/);
    const bot = define({ handoff: true });
    expect(bot.handoff).toMatchObject({
      model: true,
      button: true,
      content: 'none',
      limits: { perConversation: 1, perVisitorPerDay: 3, perBotPerDay: 100 },
    });
    expect(define({}).handoff).toBeUndefined();
  });

  it('refuses to start without someone to receive handoffs and leads', () => {
    expect(() => makeHandler([define({ handoff: true })], { onHandoff: undefined })).toThrow(
      /no onHandoff/,
    );
    expect(() => makeHandler([define({ forms: [offer] })], { onLead: undefined })).toThrow(
      /no onLead/,
    );
    // A form kept for the handoff needs no onLead.
    expect(() =>
      makeHandler([define({ handoff: { form: 'contact' }, forms: [contact] })], {
        onLead: undefined,
      }),
    ).not.toThrow();
  });

  it('describes the forms in the public configuration, never what is for the model', async () => {
    const handler = makeHandler([define({ forms: [offer, contact], widget: { locale: 'auto' } })]);
    const response = await handler(new Request(`${BASE}/config/support?lang=pl`));
    const body = (await response.json()) as { forms: unknown };
    expect(chatFormsSchema.safeParse(body.forms).success).toBe(true);
    expect(body.forms).toEqual([
      expect.objectContaining({ name: 'offer', title: 'Get an offer', submit: 'Send' }),
      expect.objectContaining({ name: 'contact', title: 'Kontakt' }),
    ]);
    const text = JSON.stringify(body);
    expect(text).not.toContain('sales offer');
    expect(text).not.toContain('toModel');
    expect(text).not.toContain('"model"');
  });
});

describe('a handoff the model asks for', () => {
  it('delivers it to onHandoff, records the state and offers no second one', async () => {
    const handler = makeHandler([define({ handoff: { content: 'summary' } })]);
    const states: string[] = [];
    script = async (request) => {
      expect(request.handoff?.offered).toBe(true);
      states.push(
        (await modelHandoff(request, { reason: 'complaint', summary: ' Wants a refund. ' })).state,
      );
    };
    const visitor = await converse(handler);
    expect(states).toEqual(['sent']);
    expect(handoffs).toEqual([
      expect.objectContaining({
        bot: 'support',
        trigger: 'model',
        reason: 'complaint',
        summary: 'Wants a refund.',
        available: true,
        id: expect.stringMatching(/^ho_[0-9a-f]{32}$/),
        conversationId: expect.any(String),
        visitor: expect.stringMatching(/^[0-9a-f]{64}$/),
      }),
    ]);
    expect(handoffs[0]).not.toHaveProperty('contact');
    expect(counts).toEqual([
      expect.objectContaining({ kind: 'handoff', state: 'sent', source: 'chat' }),
    ]);

    script = async (request) => {
      expect(request.handoff?.offered).toBe(false);
    };
    await again(handler, visitor);
    const page = await history(handler, visitor);
    expect(page.messages[1]).toMatchObject({ role: 'assistant', handoff: { state: 'sent' } });
    expect(page.messages[3]?.handoff).toBeUndefined();
  });

  it('leaves the summary out unless the bot allows content, and fails without a throw reaching the turn', async () => {
    onHandoff = () => {
      throw new Error(`receiver said ${SECRET_TEXT}`);
    };
    const handler = makeHandler([define({ handoff: true })]);
    let result: unknown;
    script = async (request) => {
      result = await modelHandoff(request, { reason: 'sales', summary: SECRET_TEXT });
    };
    const visitor = await converse(handler);
    expect(result).toEqual({ state: 'failed' });
    expect(errors).toEqual(['internal_error: The onHandoff hook failed: Error.']);
    expectNoValues(SECRET_TEXT);
    expect(counts).toEqual([expect.objectContaining({ state: 'failed' })]);
    expect((await history(handler, visitor)).messages[1]?.handoff).toEqual({ state: 'failed' });
  });

  it('counts a delivery that runs past its deadline as failed', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const reported: string[] = [];
      let called!: () => void;
      const delivering = new Promise<void>((resolve) => {
        called = resolve;
      });
      const handoffs = createHandoffs({
        limits: createLimits({ store: memoryStore() }),
        conversations,
        onHandoff: () => {
          called();
          return new Promise(() => {});
        },
        onError: (error) => reported.push(error.message),
        checkInput: async (_bot, _visitor, text) => text,
        transcript: async () => ({ messages: [] }),
      });
      const bot = define({ handoff: true });
      const visitor = {
        visitorId: `v_${'a'.repeat(32)}`,
        key: undefined,
        identity: undefined,
        locale: 'en',
        clientIp: 'x',
        version: 'default',
      };
      const turn = await handoffs.forTurn(tokens, bot, visitor, 'conv_deadline');
      const result = turn?.run({ callId: 'call_x', arguments: '{"reason":"cannot_help"}' });
      await delivering;
      await vi.advanceTimersByTimeAsync(9_999);
      expect(reported).toEqual([]);
      await vi.advanceTimersByTimeAsync(2);
      await expect(result).resolves.toEqual({ state: 'failed' });
      expect(reported).toEqual(['The onHandoff hook failed: HandoffTimeoutError.']);
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps the state of the handoff that ran when the model called it twice in one turn', async () => {
    const handler = makeHandler([define({ handoff: true })]);
    script = async (request) => {
      await modelHandoff(request, { reason: 'sales' });
      // The turn loop answers a second call in the same turn without running it.
      await request.conversations.append(request.conversationId, [
        {
          id: newItemId(),
          type: 'call',
          callId: 'call_again',
          name: 'handoff',
          arguments: '{"reason":"sales"}',
        },
        {
          id: newItemId(),
          type: 'call_output',
          callId: 'call_again',
          output: handoffOutput('limited'),
        },
      ]);
    };
    const visitor = await converse(handler);
    expect((await history(handler, visitor)).messages[1]?.handoff).toEqual({ state: 'sent' });
  });

  it('asks for contact details first, then hands the form values over', async () => {
    const handler = makeHandler([define({ handoff: { form: 'contact' }, forms: [contact] })]);
    let form: { name: string; handle: string; purpose: string } | undefined;
    script = async (request) => {
      const result = await modelHandoff(request, { reason: 'cannot_help' });
      expect(result.state).toBe('requested');
      form = result.form;
    };
    const visitor = await converse(handler);
    expect(form).toMatchObject({ name: 'contact', purpose: 'handoff' });
    expect(handoffs).toEqual([]);
    expect(counts).toEqual([]);
    const open = await history(handler, visitor);
    expect(open.messages[1]).toMatchObject({
      handoff: { state: 'requested' },
      forms: [{ name: 'contact', purpose: 'handoff', state: 'open', handle: expect.any(String) }],
    });

    const response = await submit(handler, visitor, form?.handle ?? '', {
      email: ` ${SECRET_EMAIL.toUpperCase().replace('EXAMPLE.COM', 'Example.COM')}`.replace(
        'ANNA.SECRET',
        'anna.secret',
      ),
      message: SECRET_TEXT,
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ state: 'sent', handoff: 'sent' });
    expect(handoffs).toEqual([
      expect.objectContaining({
        trigger: 'model',
        reason: 'cannot_help',
        contact: { email: SECRET_EMAIL, message: SECRET_TEXT },
      }),
    ]);
    expect(counts).toEqual([expect.objectContaining({ kind: 'handoff', state: 'sent' })]);
    const sent = await history(handler, visitor);
    expect(sent.messages[1]).toMatchObject({
      handoff: { state: 'sent' },
      forms: [{ name: 'contact', state: 'sent' }],
    });
    expect(sent.messages[1]?.forms?.[0]?.handle).toBeUndefined();
    // The same form, sent again: already sent.
    const twice = await submit(handler, visitor, form?.handle ?? '', { email: SECRET_EMAIL });
    expect(twice.status).toBe(409);
    expect(await twice.json()).toMatchObject({ error: { key: 'error.form.sent' } });
    expectNoValues(SECRET_EMAIL, SECRET_TEXT);
  });

  it('skips the form for a signed-in visitor with an email', async () => {
    const handler = makeHandler([define({ handoff: { form: 'contact' }, forms: [contact] })]);
    const identityToken = await identity({ sub: 'u1', email: 'user@example.com' });
    let state: string | undefined;
    script = async (request) => {
      state = (await modelHandoff(request, { reason: 'visitor_asked' })).state;
    };
    await converse(handler, { identityToken });
    expect(state).toBe('sent');
    expect(handoffs[0]).toMatchObject({
      contact: { email: 'user@example.com' },
      identity: { id: 'u1' },
    });
  });
});

async function identity(claims: Record<string, unknown>): Promise<string> {
  const { SignJWT } = await import('jose');
  return new SignJWT(claims)
    .setProtectedHeader({ alg: 'HS256' })
    .setAudience('support')
    .setIssuedAt()
    .setExpirationTime('10m')
    .sign(new TextEncoder().encode(IDENTITY_SECRET));
}

describe('POST /handoff', () => {
  it('answers 404 for a bot without the button', async () => {
    const handler = makeHandler([define({ handoff: { button: false } })]);
    const visitor = await converse(handler);
    expect((await askForPerson(handler, visitor)).status).toBe(404);
    const none = makeHandler([define({})]);
    const other = await converse(none);
    expect((await askForPerson(none, other)).status).toBe(404);
  });

  it('runs the steps without a model call and notes the state for the history', async () => {
    const handler = makeHandler([define({ handoff: true })]);
    const visitor = await converse(handler);
    const response = await askForPerson(handler, visitor);
    expect(await response.json()).toEqual({ state: 'sent' });
    expect(handoffs).toEqual([
      expect.objectContaining({ trigger: 'visitor', reason: 'visitor_asked' }),
    ]);
    expect(turns).toHaveLength(1);
    // A limit is a state the chat shows, not a 429.
    const second = await askForPerson(handler, visitor);
    expect(second.status).toBe(200);
    expect(await second.json()).toEqual({ state: 'limited' });
    expect(handoffs).toHaveLength(1);
    const page = await history(handler, visitor);
    expect(page.messages.at(-1)).toMatchObject({
      role: 'assistant',
      handoff: { state: 'limited' },
    });
    expect(counts.map((count) => count.kind === 'handoff' && count.state)).toEqual([
      'sent',
      'limited',
    ]);
    // The next turn's model reads the notes and isn't offered the tool any more.
    script = async (request) => {
      expect(request.handoff?.offered).toBe(false);
    };
    await again(handler, visitor);
  });

  it('limits handoffs per visitor a day across conversations, and per IP', async () => {
    const handler = makeHandler([
      define({ handoff: { limits: { perConversation: 5, perVisitorPerDay: 2 } } }),
    ]);
    const visitor = await converse(handler, { ip: '1.1.1.1' });
    const states: unknown[] = [];
    for (let index = 0; index < 3; index += 1) {
      states.push(await (await askForPerson(handler, visitor)).json());
    }
    expect(states).toEqual([{ state: 'sent' }, { state: 'sent' }, { state: 'limited' }]);
    // Another visitor behind the same IP.
    const neighbour = await converse(handler, { ip: '1.1.1.1' });
    expect(await (await askForPerson(handler, neighbour)).json()).toEqual({ state: 'limited' });
    const elsewhere = await converse(handler, { ip: '2.2.2.2' });
    expect(await (await askForPerson(handler, elsewhere)).json()).toEqual({ state: 'sent' });
  });

  it('tells the operator once when the bot runs out for the day', async () => {
    const exhausted: string[] = [];
    const handler = makeHandler([define({ handoff: { limits: { perBotPerDay: 1 } } })], {
      limits: createLimits({
        store: memoryStore(),
        onExhausted: (message) => exhausted.push(message),
      }),
    });
    const first = await converse(handler, { ip: '1.1.1.1' });
    const second = await converse(handler, { ip: '2.2.2.2' });
    const third = await converse(handler, { ip: '3.3.3.3' });
    expect(await (await askForPerson(handler, first)).json()).toEqual({ state: 'sent' });
    expect(await (await askForPerson(handler, second)).json()).toEqual({ state: 'limited' });
    expect(await (await askForPerson(handler, third)).json()).toEqual({ state: 'limited' });
    expect(exhausted).toEqual([expect.stringContaining('handoff.limits.perBotPerDay')]);
  });

  it('takes a message while nobody is available, and saves it through onLead', async () => {
    const handler = makeHandler([
      define({ handoff: { form: 'contact', available: () => false }, forms: [contact] }),
    ]);
    const visitor = await converse(handler);
    const asked = (await (await askForPerson(handler, visitor)).json()) as {
      state: string;
      form: { name: string; handle: string; purpose: string };
    };
    expect(asked).toMatchObject({
      state: 'requested',
      form: { name: 'contact', purpose: 'message' },
    });
    const response = await submit(handler, visitor, asked.form.handle, {
      email: SECRET_EMAIL,
      message: SECRET_TEXT,
    });
    expect(await response.json()).toEqual({ state: 'sent', handoff: 'saved' });
    expect(handoffs).toEqual([]);
    expect(leads).toEqual([
      expect.objectContaining({
        form: 'contact',
        values: { email: SECRET_EMAIL, message: SECRET_TEXT },
        source: {
          kind: 'handoff',
          reason: 'visitor_asked',
          trigger: 'visitor',
          delivered: false,
          why: 'unavailable',
        },
      }),
    ]);
    // Counted as a handoff saved, not as a lead (ADR-0032, decision 6).
    expect(counts).toEqual([expect.objectContaining({ kind: 'handoff', state: 'saved' })]);
    const page = await history(handler, visitor);
    expect(page.messages.at(-1)).toMatchObject({
      handoff: { state: 'saved' },
      forms: [{ name: 'contact', purpose: 'message', state: 'sent' }],
    });
  });

  it('says unavailable without a form, and treats a throwing availability check as unavailable', async () => {
    const handler = makeHandler([
      define({
        handoff: {
          available: () => {
            throw new Error(SECRET_TEXT);
          },
        },
      }),
    ]);
    const visitor = await converse(handler);
    expect(await (await askForPerson(handler, visitor)).json()).toEqual({ state: 'unavailable' });
    expect(handoffs).toEqual([]);
    expectNoValues(SECRET_TEXT);
  });

  it('lets a visitor ask again once someone is available', async () => {
    let open = false;
    const handler = makeHandler([
      define({
        handoff: { available: () => open, limits: { perVisitorPerDay: 1, perBotPerDay: 1 } },
      }),
    ]);
    const visitor = await converse(handler);
    const ask = async () => (await askForPerson(handler, visitor)).json();
    expect(await ask()).toEqual({ state: 'unavailable' });
    expect(await ask()).toEqual({ state: 'unavailable' });
    open = true;
    expect(await ask()).toEqual({ state: 'sent' });
    expect(handoffs).toHaveLength(1);
    // The one that reached a person counts, whether someone is available or not.
    expect(await ask()).toEqual({ state: 'limited' });
    open = false;
    expect(await ask()).toEqual({ state: 'limited' });
  });

  it('offers the model the tool again after nobody was available', async () => {
    let open = false;
    const handler = makeHandler([define({ handoff: { available: () => open } })]);
    const states: unknown[] = [];
    script = async (request) => {
      expect(request.handoff?.offered).toBe(true);
      states.push((await modelHandoff(request, { reason: 'cannot_help' })).state);
    };
    const visitor = await converse(handler);
    open = true;
    await again(handler, visitor);
    expect(states).toEqual(['unavailable', 'sent']);
  });

  it('still says unavailable when the store cannot take the count back', async () => {
    const store = memoryStore();
    const handler = makeHandler([define({ handoff: { available: () => false } })], {
      limits: createLimits({
        store: {
          shared: false,
          hit: (key, windowMs, amount) =>
            key.startsWith('ask:h') && amount < 0
              ? Promise.reject(new TypeError(SECRET_TEXT))
              : store.hit(key, windowMs, amount),
        },
      }),
    });
    const visitor = await converse(handler);
    const response = await askForPerson(handler, visitor);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ state: 'unavailable' });
  });

  it('counts a form shown as a message to leave, sent or not', async () => {
    const handler = makeHandler([
      define({ handoff: { form: 'contact', available: () => false }, forms: [contact] }),
    ]);
    const visitor = await converse(handler);
    const first = (await (await askForPerson(handler, visitor)).json()) as {
      state: string;
      form: { handle: string };
    };
    expect(first).toMatchObject({ state: 'requested', form: { purpose: 'message' } });
    // While it is open and unsent, a press answers with the same form, counted once.
    const again = (await (await askForPerson(handler, visitor)).json()) as {
      state: string;
      form: { name: string; handle: string; purpose: string };
    };
    expect(again).toEqual({
      state: 'requested',
      form: { name: 'contact', handle: expect.any(String), purpose: 'message' },
    });
    const response = await submit(handler, visitor, again.form.handle, { email: SECRET_EMAIL });
    expect(await response.json()).toEqual({ state: 'sent', handoff: 'saved' });
    // Once it was sent, a press is limited, whatever the form's copies say.
    expect(await (await askForPerson(handler, visitor)).json()).toEqual({ state: 'limited' });
    const copy = await submit(handler, visitor, first.form.handle, { email: SECRET_EMAIL });
    expect(copy.status).toBe(409);
  });

  it('saves the message through onLead when the delivery fails after the form', async () => {
    onHandoff = () => Promise.reject(new TypeError(SECRET_EMAIL));
    const handler = makeHandler([define({ handoff: { form: 'contact' }, forms: [contact] })]);
    const visitor = await converse(handler);
    const asked = (await (await askForPerson(handler, visitor)).json()) as {
      form: { handle: string };
    };
    const response = await submit(handler, visitor, asked.form.handle, { email: SECRET_EMAIL });
    expect(await response.json()).toEqual({ state: 'sent', handoff: 'saved' });
    expect(leads[0]?.source).toMatchObject({ kind: 'handoff', why: 'failed' });
    expect(errors).toEqual(['internal_error: The onHandoff hook failed: TypeError.']);
    expectNoValues(SECRET_EMAIL);
  });

  it("keeps a handoff form's toModel values out of the visible messages after a reload", async () => {
    const withTopic = defineForm({
      name: 'contact',
      model: false,
      title: 'Contact',
      fields: [
        { name: 'email', type: 'email', label: 'Email', required: true },
        { name: 'topic', type: 'text', label: 'Topic', toModel: true },
      ],
    });
    const handler = makeHandler([define({ handoff: { form: 'contact' }, forms: [withTopic] })]);
    const visitor = await converse(handler);
    const asked = (await (await askForPerson(handler, visitor)).json()) as {
      form: { handle: string };
    };
    const response = await submit(handler, visitor, asked.form.handle, {
      email: SECRET_EMAIL,
      topic: 'Billing',
    });
    expect(await response.json()).toEqual({ state: 'sent', handoff: 'sent' });
    const page = await history(handler, visitor);
    expect(page.messages.map((message) => message.role)).toEqual(['user', 'assistant']);
    expect(page.messages[1]).toMatchObject({
      handoff: { state: 'sent' },
      forms: [{ name: 'contact', state: 'sent' }],
    });
    expect(JSON.stringify(page)).not.toContain('Billing');
  });
});

describe('POST /forms', () => {
  async function shownForm(handler: RequestHandler, locale?: string) {
    let handle: string | undefined;
    script = async (request) => {
      const shown = await request.showForm?.('offer', 'call_form');
      handle = shown?.handle;
      await request.conversations.append(request.conversationId, [
        {
          id: newItemId(),
          type: 'call',
          callId: 'call_form',
          name: 'show_form',
          arguments: '{"form":"offer"}',
        },
        {
          id: newItemId(),
          type: 'call_output',
          callId: 'call_form',
          output: showFormOutput(request.context.locale),
        },
      ]);
    };
    const visitor = await converse(handler, locale ? { locale } : {});
    if (!handle) throw new Error('no form was shown');
    return { visitor, handle };
  }

  it('refuses invalid values by field, never echoing them', async () => {
    const handler = makeHandler([define({ forms: [offer] })]);
    const { visitor, handle } = await shownForm(handler);
    const response = await submit(handler, visitor, handle, {
      email: `not-an-email ${SECRET_TEXT}`,
      topic: 'free',
      consent: false,
    });
    expect(response.status).toBe(400);
    const text = await response.text();
    expect(JSON.parse(text)).toEqual({
      error: {
        code: 'invalid_input',
        message: expect.any(String),
        fields: {
          email: 'error.form.email',
          topic: 'error.form.option',
          consent: 'error.form.required',
        },
      },
    });
    expect(text).not.toContain(SECRET_TEXT);
    expect(leads).toEqual([]);
    // An unknown key is refused as a whole.
    const unknown = await submit(handler, visitor, handle, {
      email: SECRET_EMAIL,
      consent: true,
      extra: 'x',
    });
    expect(unknown.status).toBe(400);
    expect(await unknown.json()).toMatchObject({ error: { fields: {} } });
    // A refused submission can be sent again.
    const fixed = await submit(handler, visitor, handle, {
      email: SECRET_EMAIL,
      topic: 'demo',
      consent: true,
    });
    expect(fixed.status).toBe(200);
  });

  it('hands a valid one to onLead after the response, and tells the model only what was marked', async () => {
    const handler = makeHandler([define({ forms: [offer] })]);
    const { visitor, handle } = await shownForm(handler);
    expect((await history(handler, visitor)).messages[1]).toMatchObject({
      forms: [
        {
          callId: 'call_form',
          name: 'offer',
          purpose: 'lead',
          state: 'open',
          handle: expect.any(String),
        },
      ],
    });
    const response = await submit(handler, visitor, handle, {
      email: SECRET_EMAIL,
      topic: 'pricing',
      consent: true,
    });
    expect(await response.json()).toEqual({ state: 'sent' });
    await Promise.all(pending);
    expect(leads).toEqual([
      expect.objectContaining({
        id: expect.stringMatching(/^ld_/),
        bot: 'support',
        form: 'offer',
        locale: 'en',
        values: { email: SECRET_EMAIL, topic: 'pricing', consent: true },
        source: { kind: 'model' },
      }),
    ]);
    expect(counts).toEqual([expect.objectContaining({ kind: 'lead', source: 'chat' })]);
    // The conversation has the note and the toModel field, never the email.
    script = async (request) => {
      const context = await request.conversations.context(request.conversationId);
      const text = JSON.stringify(context);
      expect(text).toContain('[askdare:form] offer sent call_form');
      expect(text).toContain('[askdare:form-values]\\nTopic: pricing');
      expect(text).not.toContain(SECRET_EMAIL);
    };
    await again(handler, visitor);
    const page = await history(handler, visitor);
    // The values message is part of the form, not a visitor message.
    expect(page.messages.map((message) => message.role)).toEqual([
      'user',
      'assistant',
      'user',
      'assistant',
    ]);
    expect(page.messages[1]?.forms).toEqual([
      { callId: 'call_form', name: 'offer', purpose: 'lead', state: 'sent' },
    ]);
    expectNoValues(SECRET_EMAIL);
  });

  describe("the bot's input checks on toModel values (ADR-0022, amended)", () => {
    const wishes = defineForm({
      name: 'offer',
      description: 'The visitor wants a sales offer.',
      title: 'Get an offer',
      fields: [
        { name: 'email', type: 'email', label: 'Email', required: true },
        { name: 'wish', type: 'textarea', label: 'Wish', toModel: true },
        { name: 'other', type: 'text', label: 'Other', toModel: true },
        {
          name: 'topic',
          type: 'select',
          label: 'Topic',
          toModel: true,
          options: [
            { value: 'pricing', label: 'Pricing' },
            { value: 'demo', label: 'A demo' },
          ],
        },
      ],
    });
    /** What the next turn's model reads of the conversation. */
    async function contextAfter(handler: RequestHandler, visitor: Visitor): Promise<string> {
      let text = '';
      script = async (request) => {
        text = JSON.stringify(await request.conversations.context(request.conversationId));
      };
      await again(handler, visitor);
      return text;
    }

    it('redacts and blocks what the model reads, and still delivers the whole form', async () => {
      const seen: string[] = [];
      const bot = define({
        forms: [wishes],
        onInput: (text) => {
          seen.push(text);
          if (text.includes('4111')) return { action: 'redact', text: 'Card [removed]' };
          if (text.includes('forbidden')) return { action: 'block' };
          return { action: 'allow' };
        },
      });
      const handler = makeHandler([bot]);
      const { visitor, handle } = await shownForm(handler);
      seen.length = 0;
      const values = {
        email: SECRET_EMAIL,
        wish: 'Card 4111 1111',
        other: 'a forbidden thing',
        topic: 'pricing',
      };
      expect((await submit(handler, visitor, handle, values)).status).toBe(200);
      await Promise.all(pending);
      expect(leads).toEqual([expect.objectContaining({ values })]);
      // Neither the email, which the model never gets, nor the choice, which the author wrote.
      expect(seen.toSorted()).toEqual(['Card 4111 1111', 'a forbidden thing']);
      expect(errors).toEqual(['content_blocked: This message cannot be processed.']);
      const context = await contextAfter(handler, visitor);
      expect(context).toContain('Wish: Card [removed]\\nTopic: pricing');
      expect(context).not.toContain('4111 1111');
      expect(context).not.toContain('forbidden');
      expectNoValues(SECRET_EMAIL, '4111 1111', 'forbidden');
    });

    it('moderates them as it does a message', async () => {
      const moderated: (readonly string[])[] = [];
      const handler = makeHandler([define({ forms: [wishes], moderation: { model: 'mod' } })], {
        gateway: () => ({
          ...gateway,
          moderate: async ({ input }) => {
            moderated.push(input);
            return { flagged: input.includes('bad words'), categories: ['harassment'] };
          },
        }),
      });
      const { visitor, handle } = await shownForm(handler);
      moderated.length = 0;
      await submit(handler, visitor, handle, { email: SECRET_EMAIL, wish: 'bad words' });
      expect(moderated).toEqual([['bad words']]);
      expect(await contextAfter(handler, visitor)).not.toContain('bad words');
    });

    it('delivers the form at once while a check hangs, and leaves the value out', async () => {
      const bot = define({
        forms: [wishes],
        limits: { turnTimeoutMs: 1_000 },
        onInput: (text) => (text === 'slow' ? new Promise<never>(() => {}) : undefined),
      });
      const handler = makeHandler([bot]);
      const { visitor, handle } = await shownForm(handler);
      const values = { email: SECRET_EMAIL, wish: 'slow', other: 'quick' };
      const sending = submit(handler, visitor, handle, values);
      await vi.waitFor(() => expect(leads).toHaveLength(1), { timeout: 500 });
      expect(errors).toEqual([]);
      expect((await sending).status).toBe(200);
      expect(errors).toEqual([expect.stringMatching(/^timeout/)]);
      const context = await contextAfter(handler, visitor);
      expect(context).toContain('Other: quick');
      expect(context).not.toContain('slow');
    });
  });

  it('reports a failing onLead by name only', async () => {
    onLead = () => {
      throw new Error(`CRM refused ${SECRET_EMAIL}`);
    };
    const handler = makeHandler([define({ forms: [offer] })]);
    const { visitor, handle } = await shownForm(handler);
    const response = await submit(handler, visitor, handle, { email: SECRET_EMAIL, consent: true });
    expect(response.status).toBe(200);
    await Promise.all(pending);
    expect(errors).toEqual(['internal_error: The onLead hook failed: Error.']);
    expect(counts).toEqual([]);
    expectNoValues(SECRET_EMAIL);
  });

  it("answers 404 for another visitor's handle, another conversation's, and a forged one", async () => {
    const handler = makeHandler([define({ forms: [offer] })]);
    const { visitor, handle } = await shownForm(handler);
    const other = await converse(handler);
    const values = { email: SECRET_EMAIL, consent: true };
    // Someone else's session with the owner's resume token and handle.
    expect((await submit(handler, { ...visitor, auth: other.auth }, handle, values)).status).toBe(
      404,
    );
    // The owner's handle with another conversation.
    expect(
      (await submit(handler, { ...visitor, resumeToken: other.resumeToken }, handle, values))
        .status,
    ).toBe(404);
    expect((await submit(handler, visitor, 'forged', values)).status).toBe(404);
    expect(leads).toEqual([]);
  });

  it('limits submissions per visitor', async () => {
    const handler = makeHandler([define({ forms: [offer] })]);
    const { visitor, handle } = await shownForm(handler);
    const statuses: number[] = [];
    for (let index = 0; index < 6; index += 1) {
      statuses.push((await submit(handler, visitor, handle, { email: 'bad' })).status);
    }
    expect(statuses).toEqual([400, 400, 400, 400, 400, 429]);
  });

  it("keeps the visitor's language for a handle issued again after a reload", async () => {
    const handler = makeHandler([define({ forms: [offer], widget: { locale: 'auto' } })]);
    const { visitor } = await shownForm(handler, 'de');
    const reissued = (await history(handler, visitor)).messages[1]?.forms?.[0]?.handle;
    const response = await submit(handler, visitor, reissued ?? '', {
      email: SECRET_EMAIL,
      topic: 'demo',
      consent: true,
    });
    expect(response.status).toBe(200);
    await Promise.all(pending);
    expect(leads[0]?.locale).toBe('de');
    script = async (request) => {
      const text = JSON.stringify(await request.conversations.context(request.conversationId));
      expect(text).toContain('[askdare:form-values]\\nThema: demo');
    };
    await again(handler, visitor);
  });
});

describe('while nobody is available (ADR-0056)', () => {
  const note = defineForm({
    name: 'note',
    model: false,
    title: 'Leave us a message',
    fields: [
      { name: 'email', type: 'email', label: 'Email', required: true },
      { name: 'message', type: 'textarea', label: 'Message' },
    ],
  });
  const WORDS = {
    message: 'We answer on weekdays from 9:00.',
    link: { url: 'https://example.com/book', label: 'Book a call' },
  };
  type Answer = {
    state: string;
    form?: { name: string; handle: string; purpose: string };
    message?: string;
    link?: { url: string; label: string };
  };
  const ask = async (handler: RequestHandler, visitor: Visitor, locale?: string) =>
    (await (
      await handler(
        post(
          '/handoff',
          { botId: 'support', resumeToken: visitor.resumeToken, ...(locale ? { locale } : {}) },
          visitor.auth,
        ),
      )
    ).json()) as Answer;
  const unavailableBot = (unavailable: HandoffUnavailable, handoff: HandoffConfig = {}) =>
    define({
      handoff: { form: 'contact', available: () => false, unavailable, ...handoff },
      forms: [contact, note],
    });
  const conversationOf = async (visitor: Visitor): Promise<string> =>
    (await tokens.verifyResume(visitor.resumeToken, 'support')).conversationId;
  /** The model's call, stored with its output as the turn stores it. */
  async function modelCall(request: TurnRequest) {
    const callId = `call_${turns.length}`;
    const json = '{"reason":"visitor_asked"}';
    const result = await request.handoff?.run({ callId, arguments: json });
    if (!result) throw new Error('no handoff in this turn');
    const { state, form, ...words } = result;
    await request.conversations.append(request.conversationId, [
      { id: newItemId(), type: 'call', callId, name: 'handoff', arguments: json },
      {
        id: newItemId(),
        type: 'call_output',
        callId,
        output: handoffOutput(state, form, request.context.locale, words),
      },
    ]);
    return result;
  }
  const offers = (events: readonly ProtocolEvent[]) =>
    events.flatMap((event) => (event.type === 'handoff.offer' ? [event.offered] : []));

  describe('the outcome of a press and of a call', () => {
    it("shows the bot's handoff form for a message by default, with the words", async () => {
      const handler = makeHandler([unavailableBot({ message: WORDS.message, link: WORDS.link })]);
      const visitor = await converse(handler);
      const answer = await ask(handler, visitor);
      expect(answer).toEqual({
        state: 'requested',
        form: { name: 'contact', handle: expect.any(String), purpose: 'message' },
        ...WORDS,
      });
      expect((await history(handler, visitor)).messages[1]).toMatchObject({
        handoff: { state: 'requested', ...WORDS },
        forms: [{ name: 'contact', purpose: 'message', state: 'open' }],
      });
    });

    it('shows another form for a message, whose values reach onLead, and keeps the words after it', async () => {
      const handler = makeHandler([unavailableBot({ form: 'note', message: WORDS.message })]);
      const visitor = await converse(handler);
      const answer = await ask(handler, visitor);
      expect(answer).toMatchObject({
        form: { name: 'note', purpose: 'message' },
        message: WORDS.message,
      });
      const response = await submit(handler, visitor, answer.form?.handle ?? '', {
        email: SECRET_EMAIL,
        message: SECRET_TEXT,
      });
      expect(await response.json()).toEqual({ state: 'sent', handoff: 'saved' });
      expect(leads).toEqual([
        expect.objectContaining({
          form: 'note',
          source: expect.objectContaining({ why: 'unavailable' }),
        }),
      ]);
      expect((await history(handler, visitor)).messages[1]).toMatchObject({
        handoff: { state: 'saved', message: WORDS.message },
        forms: [{ name: 'note', state: 'sent' }],
      });
    });

    it('ends unavailable with form: false, gives the count back and notes the words', async () => {
      const handler = makeHandler([unavailableBot({ form: false, ...WORDS })]);
      const visitor = await converse(handler);
      expect(await ask(handler, visitor)).toEqual({ state: 'unavailable', ...WORDS });
      // Not limited: the first one's count was given back.
      expect(await ask(handler, visitor)).toEqual({ state: 'unavailable', ...WORDS });
      expect(counts).toEqual([
        expect.objectContaining({ kind: 'handoff', state: 'unavailable' }),
        expect.objectContaining({ kind: 'handoff', state: 'unavailable' }),
      ]);
      expect((await history(handler, visitor)).messages[1]?.handoff).toEqual({
        state: 'unavailable',
        ...WORDS,
      });
    });

    it('counts the noted words toward the conversation’s size, and a press without words doesn’t', async () => {
      const sizes: number[] = [];
      const limits = createLimits({ store: memoryStore() });
      const counting = {
        ...limits,
        countLiveText: async (id: string, chars: number) => {
          sizes.push(chars);
          await limits.countLiveText(id, chars);
        },
      };
      const handler = makeHandler([unavailableBot({ form: false, ...WORDS })], {
        limits: counting,
      });
      const visitor = await converse(handler);
      await ask(handler, visitor);
      await ask(handler, visitor);
      const size = WORDS.message.length + JSON.stringify(WORDS.link).length;
      expect(sizes).toEqual([size, size]);
      const plain = makeHandler([define({ handoff: { available: () => false } })], {
        limits: counting,
      });
      await ask(plain, await converse(plain));
      expect(sizes).toHaveLength(2);
    });

    it('resolves a message per language with the locale of POST /handoff, and keeps it after a switch', async () => {
      const handler = makeHandler([
        unavailableBot({
          form: false,
          message: { en: 'Back at 9.', pl: 'Wracamy o 9.' },
          link: { url: WORDS.link.url, label: { en: 'Book', pl: 'Umów' } },
        }),
      ]);
      const visitor = await converse(handler);
      expect(await ask(handler, visitor, 'pl-PL')).toEqual({
        state: 'unavailable',
        message: 'Wracamy o 9.',
        link: { url: WORDS.link.url, label: 'Umów' },
      });
      // The page reloads in English: the words stay as they were read.
      expect((await history(handler, visitor)).messages[1]?.handoff).toEqual({
        state: 'unavailable',
        message: 'Wracamy o 9.',
        link: { url: WORDS.link.url, label: 'Umów' },
      });
      expect(await ask(handler, visitor)).toMatchObject({ message: 'Back at 9.' });
    });

    it('calls the functions with what available gets, and takes undefined as no link', async () => {
      const contexts: unknown[] = [];
      const handler = makeHandler([
        unavailableBot({
          form: false,
          message: (context) => {
            contexts.push(context);
            return `Back at 9, ${context.locale}.`;
          },
          link: () => undefined,
        }),
      ]);
      const visitor = await converse(handler);
      expect(await ask(handler, visitor, 'de')).toEqual({
        state: 'unavailable',
        message: 'Back at 9, de.',
      });
      expect(contexts).toEqual([{ bot: 'support', locale: 'de' }]);
      expect(errors).toEqual([]);
    });

    it('gives a link function’s result alone, and the default text', async () => {
      const handler = makeHandler([unavailableBot({ form: false, link: async () => WORDS.link })]);
      const visitor = await converse(handler);
      expect(await ask(handler, visitor)).toEqual({ state: 'unavailable', link: WORDS.link });
    });

    it("gives the model's call the same form, words and link", async () => {
      const handler = makeHandler([unavailableBot({ form: 'note', ...WORDS })]);
      let result: unknown;
      script = async (request) => {
        result = await modelCall(request);
      };
      const visitor = await converse(handler);
      expect(result).toEqual({
        state: 'requested',
        form: { name: 'note', handle: expect.any(String), purpose: 'message' },
        ...WORDS,
      });
      expect((await history(handler, visitor)).messages[1]).toMatchObject({
        handoff: { state: 'requested', ...WORDS },
        forms: [{ name: 'note', purpose: 'message', state: 'open' }],
      });
    });

    it("ends the model's call unavailable with form: false, and gives its count back", async () => {
      const handler = makeHandler([unavailableBot({ form: false, message: WORDS.message })]);
      const states: unknown[] = [];
      script = async (request) => {
        expect(request.handoff?.offered).toBe(true);
        states.push(await modelCall(request));
      };
      const visitor = await converse(handler);
      await again(handler, visitor);
      expect(states).toEqual([
        { state: 'unavailable', message: WORDS.message },
        { state: 'unavailable', message: WORDS.message },
      ]);
    });

    it('shows the form for a message to a signed-in visitor with an email', async () => {
      const handler = makeHandler([unavailableBot({ form: 'note' })]);
      const identityToken = await identity({ sub: 'u1', email: 'user@example.com' });
      const visitor = await converse(handler, { identityToken });
      expect(await ask(handler, visitor)).toMatchObject({
        state: 'requested',
        form: { name: 'note', purpose: 'message' },
      });
    });

    it('changes nothing while someone is available', async () => {
      const handler = makeHandler([
        unavailableBot({ form: 'note', ...WORDS }, { available: () => true }),
      ]);
      const visitor = await converse(handler);
      expect(await ask(handler, visitor)).toEqual({
        state: 'requested',
        form: { name: 'contact', handle: expect.any(String), purpose: 'handoff' },
      });
    });
  });

  describe('a second press on an open, unsent form (decision 2)', () => {
    it('answers with that form, a fresh handle and its words: no hook, no count, no note', async () => {
      const available = vi.fn(() => false);
      const handler = makeHandler([
        define({
          handoff: { form: 'contact', available, unavailable: { form: 'note', ...WORDS } },
          forms: [contact, note],
        }),
      ]);
      const visitor = await converse(handler);
      const first = await ask(handler, visitor);
      const stored = (await conversations.page(await conversationOf(visitor))).items.length;
      const before = { available: available.mock.calls.length, counts: counts.length };
      const second = await ask(handler, visitor);
      expect(second).toEqual({
        state: 'requested',
        form: { name: 'note', handle: expect.any(String), purpose: 'message' },
        ...WORDS,
      });
      expect(second.form?.handle).not.toBe(first.form?.handle);
      expect(available.mock.calls.length).toBe(before.available);
      expect(counts.length).toBe(before.counts);
      expect((await conversations.page(await conversationOf(visitor))).items).toHaveLength(stored);
      expect(handoffs).toEqual([]);
      const response = await submit(handler, visitor, second.form?.handle ?? '', {
        email: SECRET_EMAIL,
      });
      expect(await response.json()).toEqual({ state: 'sent', handoff: 'saved' });
      expect(await ask(handler, visitor)).toEqual({ state: 'limited' });
    });

    it('answers with an open contact form too, for a bot without the option', async () => {
      const handler = makeHandler([define({ handoff: { form: 'contact' }, forms: [contact] })]);
      const visitor = await converse(handler);
      await ask(handler, visitor);
      expect(await ask(handler, visitor)).toEqual({
        state: 'requested',
        form: { name: 'contact', handle: expect.any(String), purpose: 'handoff' },
      });
      expect(handoffs).toEqual([]);
    });

    it("answers with the model's open form", async () => {
      const handler = makeHandler([unavailableBot({ form: 'note', message: WORDS.message })]);
      script = async (request) => {
        await modelCall(request);
      };
      const visitor = await converse(handler);
      expect(await ask(handler, visitor)).toEqual({
        state: 'requested',
        form: { name: 'note', handle: expect.any(String), purpose: 'message' },
        message: WORDS.message,
      });
    });

    it('takes the steps as before when the history read fails, and reports it by class name', async () => {
      let failing = false;
      const page = conversations.page.bind(conversations);
      conversations.page = async (...args) => {
        if (failing) throw new TypeError(SECRET_TEXT);
        return page(...args);
      };
      const handler = makeHandler([
        define({ handoff: { form: 'contact', available: () => false }, forms: [contact] }),
      ]);
      const visitor = await converse(handler);
      await ask(handler, visitor);
      failing = true;
      expect(await ask(handler, visitor)).toEqual({ state: 'limited' });
      expect(errors).toEqual([
        'internal_error: The history could not be read for a request for a person: TypeError.',
      ]);
      expectNoValues(SECRET_TEXT);
    });
  });

  describe('hide, and the check beside the turn', () => {
    it('sends no event and asks nobody during a turn or a history read without hide', async () => {
      const available = vi.fn(() => false);
      const bots = [
        define({ handoff: { available } }),
        define({ handoff: { available, unavailable: {} } }),
        define({ handoff: { available, unavailable: { hide: false } } }),
      ];
      for (const bot of bots) {
        const handler = makeHandler([bot]);
        const visitor = await converse(handler);
        expect(offers(visitor.events)).toEqual([]);
        expect(await history(handler, visitor)).not.toHaveProperty('handoff');
        expect(JSON.stringify(visitor.events)).not.toContain('"link"');
      }
      expect(available).not.toHaveBeenCalled();
    });

    it('with true, hides the tool once the check says nobody, asks once, and says so in the event', async () => {
      const available = vi.fn(() => false);
      const handler = makeHandler([
        define({ handoff: { available, unavailable: { hide: true } } }),
      ]);
      let hidden: boolean | undefined;
      script = async (request) => {
        hidden = request.handoff?.hidden?.();
      };
      const visitor = await converse(handler);
      expect(hidden).toBe(true);
      expect(available).toHaveBeenCalledTimes(1);
      expect(available).toHaveBeenCalledWith({ bot: 'support', locale: 'en' });
      expect(offers(visitor.events)).toEqual([false]);
      expect(visitor.events.map((event) => event.type).slice(-2)).toEqual([
        'handoff.offer',
        'message.end',
      ]);
    });

    it("with 'button', keeps the tool and says no person is offered", async () => {
      const handler = makeHandler([
        define({ handoff: { available: () => false, unavailable: { hide: 'button' } } }),
      ]);
      let hidden: boolean | undefined = true;
      script = async (request) => {
        hidden = request.handoff?.hidden?.();
      };
      const visitor = await converse(handler);
      expect(hidden).toBeUndefined();
      expect(offers(visitor.events)).toEqual([false]);
    });

    it('says a person is offered while someone is available, and keeps the tool', async () => {
      const handler = makeHandler([
        define({ handoff: { available: () => true, unavailable: { hide: true } } }),
      ]);
      let hidden: boolean | undefined;
      script = async (request) => {
        hidden = request.handoff?.hidden?.();
      };
      const visitor = await converse(handler);
      expect(hidden).toBe(false);
      expect(offers(visitor.events)).toEqual([true]);
    });

    it('counts a check that throws as nobody, reported by class name', async () => {
      const handler = makeHandler([
        define({
          handoff: {
            available: () => {
              throw new RangeError(SECRET_TEXT);
            },
            unavailable: { hide: true },
          },
        }),
      ]);
      const visitor = await converse(handler);
      expect(offers(visitor.events)).toEqual([false]);
      expect(errors).toEqual(['internal_error: The handoff.available hook failed: RangeError.']);
      expectNoValues(SECRET_TEXT);
    });

    it('sends the event to a bot whose model may not hand off', async () => {
      const handler = makeHandler([
        define({ handoff: { model: false, available: () => false, unavailable: { hide: true } } }),
      ]);
      expect(offers((await converse(handler)).events)).toEqual([false]);
    });

    it('lets the press decide when someone came or left after the answer', async () => {
      let open = false;
      const handler = makeHandler([
        define({
          handoff: { available: () => open, unavailable: { hide: true, form: false, ...WORDS } },
        }),
      ]);
      const visitor = await converse(handler);
      expect(offers(visitor.events)).toEqual([false]);
      open = true;
      expect(await ask(handler, visitor)).toEqual({ state: 'sent' });
      const other = await converse(handler);
      expect(offers(other.events)).toEqual([true]);
      open = false;
      // Sent though the last event said a person is offered, or not: the steps run again.
      expect(await ask(handler, other)).toEqual({ state: 'unavailable', ...WORDS });
    });

    it('answers the latest history page with a fresh check, and no older page', async () => {
      let open = false;
      const handler = makeHandler([
        define({ handoff: { available: () => open, unavailable: { hide: true } } }),
      ]);
      const visitor = await converse(handler);
      expect((await history(handler, visitor)).handoff).toEqual({ offered: false });
      open = true;
      expect((await history(handler, visitor)).handoff).toEqual({ offered: true });
      const id = await conversationOf(visitor);
      for (let index = 0; index < 60; index += 1) {
        await conversations.append(id, [
          visitorItem({ text: `Question ${index}` }),
          {
            id: newItemId(),
            type: 'message',
            role: 'assistant',
            parts: [{ type: 'text', text: `Answer ${index}` }],
          },
        ]);
      }
      const latest = await history(handler, visitor);
      expect(latest.before).toEqual(expect.any(String));
      const older = await handler(
        post(
          '/history',
          { botId: 'support', resumeToken: visitor.resumeToken, before: latest.before },
          visitor.auth,
        ),
      );
      expect(await older.json()).not.toHaveProperty('handoff');
    });
  });

  it('refuses an invalid locale in POST /handoff, as POST /live does', async () => {
    const handler = makeHandler([unavailableBot({ form: false })]);
    const visitor = await converse(handler);
    const response = await handler(
      post(
        '/handoff',
        { botId: 'support', resumeToken: visitor.resumeToken, locale: 'not a tag!' },
        visitor.auth,
      ),
    );
    expect(response.status).toBe(400);
  });

  it('uses the locale of POST /handoff for the report and the form', async () => {
    const handler = makeHandler([
      define({ handoff: { form: 'contact', available: () => true }, forms: [contact] }),
    ]);
    const visitor = await converse(handler);
    const answer = await ask(handler, visitor, 'pl');
    await submit(handler, visitor, answer.form?.handle ?? '', { email: SECRET_EMAIL });
    expect(handoffs[0]?.locale).toBe('pl');
  });

  it('never lets marked words, URLs, labels, errors or values reach a log, onError or a report', async () => {
    const MARK = 'MARKED';
    const usage: unknown[] = [];
    const failing = (option: string) => () => {
      throw new TypeError(`${MARK} ${option} failed`);
    };
    const bots = [
      unavailableBot({
        form: 'note',
        message: `${MARK} message`,
        link: { url: `https://example.com/${MARK}`, label: `${MARK} label` },
        hide: true,
      }),
    ];
    const onUsage = (report: unknown): void => {
      usage.push(report);
    };
    const handler = makeHandler(bots, { onUsage });
    const visitor = await converse(handler);
    const answer = await ask(handler, visitor);
    expect(answer.message).toContain(MARK);
    await submit(handler, visitor, answer.form?.handle ?? '', {
      email: SECRET_EMAIL,
      message: `${MARK} value`,
    });
    for (const unavailable of [
      { form: false as const, message: failing('message'), link: failing('link') },
      {
        form: false as const,
        message: () => `${MARK}\u0000`,
        link: () => ({ url: `javascript:${MARK}`, label: MARK }),
      },
      {
        form: false as const,
        message: () => new Promise<string>(() => {}),
        link: () => new Promise<undefined>(() => {}),
      },
    ]) {
      const other = makeHandler([unavailableBot(unavailable)], { onUsage });
      const asker = await converse(other);
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
      try {
        let answered = false;
        const asked = ask(other, asker).finally(() => {
          answered = true;
        });
        await runTimersUntil(() => answered);
        expect(await asked).toEqual({ state: 'unavailable' });
      } finally {
        vi.useRealTimers();
      }
    }
    await Promise.all(pending);
    expect(errors.length).toBeGreaterThan(0);
    for (const line of [...logged, ...errors]) expect(line).not.toContain(MARK);
    expect(JSON.stringify(usage)).not.toContain(MARK);
    expect(JSON.stringify(handoffs)).not.toContain(MARK);
    // The form's values reach onLead, the field meant to carry them, and nothing else.
    expect(JSON.stringify(leads)).toContain(`${MARK} value`);
    expect(JSON.stringify(leads).replace(`${MARK} value`, '')).not.toContain(MARK);
  });
});

describe("the model's call while nobody is available (ADR-0056)", () => {
  it("shows the bot's handoff form for a message, with words from functions in the turn's language", async () => {
    const handler = makeHandler([
      define({
        handoff: {
          form: 'contact',
          available: () => false,
          unavailable: {
            message: ({ locale }) => (locale === 'pl' ? 'Wracamy o 9.' : 'Back at 9.'),
            link: async () => ({ url: 'https://example.com/book', label: { pl: 'Umów' } }),
          },
        },
        forms: [contact],
        widget: { locale: 'auto' },
      }),
    ]);
    let result: unknown;
    script = async (request) => {
      result = await request.handoff?.run({
        callId: 'call_m',
        arguments: '{"reason":"visitor_asked"}',
      });
    };
    await converse(handler, { locale: 'pl' });
    expect(result).toEqual({
      state: 'requested',
      form: { name: 'contact', handle: expect.any(String), purpose: 'message' },
      message: 'Wracamy o 9.',
      link: { url: 'https://example.com/book', label: 'Umów' },
    });
    expect(errors).toEqual([]);
  });
});

describe("the words share available's two seconds (ADR-0056)", () => {
  it('gives the functions only what is left once available answered', async () => {
    const later = <T>(ms: number, value: T) =>
      new Promise<T>((resolve) => setTimeout(() => resolve(value), ms));
    const link = { url: 'https://example.com/book', label: 'Book a call' };
    const handler = makeHandler([
      define({
        handoff: {
          // 1.5 s of the two seconds go to the check, so 0.5 s are left for the words.
          available: () => later(1_500, false),
          unavailable: {
            form: false,
            message: () => later(800, 'Back at 9.'),
            link: () => later(300, link),
          },
        },
      }),
    ]);
    const visitor = await converse(handler);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    try {
      let answered = false;
      const asked = askForPerson(handler, visitor)
        .then((response) => response.json())
        .finally(() => {
          answered = true;
        });
      await runTimersUntil(() => answered);
      expect(await asked).toEqual({ state: 'unavailable', link });
    } finally {
      vi.useRealTimers();
    }
    expect(errors).toEqual([
      'internal_error: The handoff.unavailable.message function failed: HandoffTimeoutError.',
    ]);
  });
});

describe('a press on an open form, and the checks beside a turn and a read (ADR-0056)', () => {
  const press = async (handler: RequestHandler, visitor: Visitor, locale?: string) =>
    (await (
      await handler(
        post(
          '/handoff',
          { botId: 'support', resumeToken: visitor.resumeToken, ...(locale ? { locale } : {}) },
          visitor.auth,
        ),
      )
    ).json()) as { state: string; form?: { handle: string } };
  const conversationOf = async (visitor: Visitor): Promise<string> =>
    (await tokens.verifyResume(visitor.resumeToken, 'support')).conversationId;
  /** Counts the store's page reads, and ends the request's signal on the next one when asked. */
  const probe = (controller?: AbortController) => {
    const counted = { pages: 0, abortNext: false };
    const page = conversations.page.bind(conversations);
    conversations.page = async (id, options) => {
      counted.pages += 1;
      if (counted.abortNext) controller?.abort();
      if (options?.signal?.aborted) throw new DOMException('The request ended.', 'AbortError');
      return page(id, options);
    };
    return counted;
  };

  it('issues the handle in the language the form was shown in, not the press’s', async () => {
    const handler = makeHandler([
      define({ handoff: { form: 'contact', available: () => true }, forms: [contact] }),
    ]);
    const visitor = await converse(handler);
    await press(handler, visitor, 'pl');
    const again = await press(handler, visitor, 'de');
    await submit(handler, visitor, again.form?.handle ?? '', { email: SECRET_EMAIL });
    expect(handoffs).toEqual([expect.objectContaining({ locale: 'pl' })]);
  });

  it('stops the read when the request ends, and asks nobody', async () => {
    const handler = makeHandler([
      define({ handoff: { form: 'contact', available: () => true }, forms: [contact] }),
    ]);
    const visitor = await converse(handler);
    const shown = await press(handler, visitor);
    await submit(handler, visitor, shown.form?.handle ?? '', { email: SECRET_EMAIL });
    const id = await conversationOf(visitor);
    const stored = (await conversations.page(id)).items.length;
    const controller = new AbortController();
    const counted = probe(controller);
    counted.abortNext = true;
    await handler(
      new Request(`${BASE}/handoff`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: APP,
          host: 'app.example.com',
          ...visitor.auth,
        },
        body: JSON.stringify({ botId: 'support', resumeToken: visitor.resumeToken }),
        signal: controller.signal,
      }),
    );
    counted.abortNext = false;
    // Neither a `limited` note nor a report that the read failed: the steps never ran.
    expect((await conversations.page(id)).items).toHaveLength(stored);
    expect(errors.join('\n')).not.toContain('could not be read');
  });

  it("doesn't read the history for a bot without any form", async () => {
    const handler = makeHandler([define({ handoff: { available: () => true } })]);
    const visitor = await converse(handler);
    expect(await press(handler, visitor)).toEqual({ state: 'sent' });
    const counted = probe();
    expect(await press(handler, visitor)).toEqual({ state: 'limited' });
    expect(counted.pages).toBe(0);
  });

  it("gives available the verified identity: the visitor's language beside a turn, the bot's beside a read", async () => {
    const available = vi.fn(() => false);
    const handler = makeHandler([
      define({ handoff: { available, unavailable: { hide: true } }, widget: { locale: 'auto' } }),
    ]);
    const identityToken = await identity({ sub: 'u1', email: 'user@example.com' });
    const visitor = await converse(handler, { identityToken, locale: 'pl' });
    const user = expect.objectContaining({ id: 'u1', email: 'user@example.com' });
    expect(available).toHaveBeenCalledTimes(1);
    expect(available).toHaveBeenLastCalledWith({ bot: 'support', locale: 'pl', identity: user });
    await history(handler, visitor);
    expect(available).toHaveBeenCalledTimes(2);
    expect(available).toHaveBeenLastCalledWith({ bot: 'support', locale: 'en', identity: user });
  });
});

describe('a turn whose check is still running at its first model call (ADR-0056)', () => {
  it('offers the tool and runs a call all turn, without the sentence, though the check then finds nobody', async () => {
    let answer!: (open: boolean) => void;
    const check = new Promise<boolean>((resolve) => {
      answer = resolve;
    });
    const available = vi.fn(() => check);
    const weather = defineTool({
      name: 'get_weather',
      description: 'Current weather for a city.',
      input: z.object({ city: z.string() }),
      execute: () => ({ tempC: 12 }),
    });
    const calling = (id: string, name: string, args: string): FixtureEvent[] => [
      { type: 'response.created', response: { id: `resp_${id}`, status: 'in_progress' } },
      {
        type: 'response.output_item.done',
        output_index: 0,
        item: {
          type: 'function_call',
          id: `fc_${id}`,
          call_id: id,
          name,
          arguments: args,
          status: 'completed',
        },
      },
      {
        type: 'response.completed',
        response: responseObject('completed', { input: 50, cached: 0, output: 10 }),
      },
    ];
    const steps = [
      calling('call_w', 'get_weather', '{"city":"Oslo"}'),
      calling('call_h', 'handoff', '{"reason":"visitor_asked"}'),
      textTurnEvents(['Nobody is around right now.']),
    ];
    const bodies: Record<string, unknown>[] = [];
    const openai = createOpenAIGateway({
      apiKey: 'sk-test',
      baseURL: OPENAI_TEST_BASE_URL,
      maxRetries: 0,
      fetch: async (_input, init) => {
        bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
        // The check answers "nobody" only once the first model call has gone out.
        if (bodies.length === 1) answer(false);
        return new Response(sseStream(steps[bodies.length - 1] ?? []), {
          headers: { 'content-type': 'text/event-stream' },
        });
      },
    });
    const handler = makeHandler(
      [
        define({
          tools: [weather],
          limits: { maxSteps: 5 },
          handoff: { available, unavailable: { hide: true } },
        }),
      ],
      { gateway: () => openai },
    );
    const { events } = await converse(handler);
    expect(bodies).toHaveLength(3);
    // Every function, `handoff` included, up to the call. The third comes after the turn handed off.
    expect(bodies.slice(0, 2).map((body) => body['tool_choice'])).toEqual(['auto', 'auto']);
    for (const body of bodies) {
      expect(String(body['instructions'])).not.toContain(HIDDEN_HANDOFF_RULE);
    }
    // The call ran the steps of a handoff, which asked `available` again.
    expect(available).toHaveBeenCalledTimes(2);
    const outputs = ((bodies[2]?.['input'] ?? []) as Record<string, unknown>[]).filter(
      (item) => item['type'] === 'function_call_output' && item['call_id'] === 'call_h',
    );
    expect(outputs.map((item) => item['output'])).not.toContain(NOT_OFFERED);
    expect(outputs.map((item) => JSON.parse(String(item['output'])))).toEqual([
      expect.objectContaining({ state: 'unavailable' }),
    ]);
    expect(events.filter((event) => event.type === 'handoff')).toEqual([
      { type: 'handoff', messageId: expect.any(String), state: 'requested' },
      { type: 'handoff', messageId: expect.any(String), state: 'unavailable' },
    ]);
    expect(events.filter((event) => event.type === 'handoff.offer')).toEqual([
      { type: 'handoff.offer', messageId: expect.any(String), offered: false },
    ]);
  });
});

describe("the words' share of the two seconds, to the millisecond (ADR-0056)", () => {
  const later = <T>(ms: number, value: T) =>
    new Promise<T>((resolve) => setTimeout(() => resolve(value), ms));
  /** A press while `available` takes 1.5 s to say nobody, with words that take `ms` more. */
  const pressWith = async (ms: number) => {
    const handler = makeHandler([
      define({
        handoff: {
          available: () => later(1_500, false),
          unavailable: { form: false, message: () => later(ms, 'Back at 9.') },
        },
      }),
    ]);
    const visitor = await converse(handler);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    try {
      let answered = false;
      const asked = askForPerson(handler, visitor)
        .then((response) => response.json())
        .finally(() => {
          answered = true;
        });
      await runTimersUntil(() => answered);
      return await asked;
    } finally {
      vi.useRealTimers();
    }
  };

  it('takes words that come 1 ms before the two seconds end, and not those that come at their end', async () => {
    expect(await pressWith(499)).toEqual({ state: 'unavailable', message: 'Back at 9.' });
    expect(errors).toEqual([]);
    expect(await pressWith(500)).toEqual({ state: 'unavailable' });
    expect(errors).toEqual([
      'internal_error: The handoff.unavailable.message function failed: HandoffTimeoutError.',
    ]);
  });
});

describe('a press when the handoff count or the history is out of reach (ADR-0056)', () => {
  it("still looks for the open form when the conversation's handoff count can't be read", async () => {
    const store = memoryStore();
    let failing = false;
    const handler = makeHandler(
      [
        define({
          handoff: { model: false, form: 'contact', available: () => false },
          forms: [contact],
        }),
      ],
      {
        limits: createLimits({
          store: {
            shared: false,
            hit: (key, windowMs, amount) =>
              failing && key.startsWith('ask:hc:') && amount === 0
                ? Promise.reject(new TypeError('The store is down.'))
                : store.hit(key, windowMs, amount),
          },
        }),
      },
    );
    const visitor = await converse(handler);
    expect(await (await askForPerson(handler, visitor)).json()).toMatchObject({
      state: 'requested',
    });
    failing = true;
    expect(await (await askForPerson(handler, visitor)).json()).toEqual({
      state: 'requested',
      form: { name: 'contact', handle: expect.any(String), purpose: 'message' },
    });
  });

  it('asks the bot’s available by default, and takes the steps without a history reader', async () => {
    const reported: string[] = [];
    const handoffs = createHandoffs({
      limits: createLimits({ store: memoryStore() }),
      conversations,
      onHandoff: () => {},
      onError: (error) => reported.push(error.message),
      checkInput: async (_bot, _visitor, text) => text,
      transcript: async () => ({ messages: [] }),
    });
    const visitor = {
      visitorId: `v_${'b'.repeat(32)}`,
      key: undefined,
      identity: undefined,
      locale: 'en',
      clientIp: 'x',
      version: 'default',
    };
    const owner = { botId: 'support', owner: `visitor:${visitor.visitorId}` };
    const plain = await conversations.create(owner);
    const shown = await conversations.create(owner);
    const nobody = define({ handoff: { available: () => false } });
    expect(await handoffs.fromVisitor(tokens, nobody, visitor, plain)).toEqual({
      state: 'unavailable',
    });
    const throwing = define({
      handoff: {
        available: () => {
          throw new RangeError(SECRET_TEXT);
        },
      },
    });
    expect(await handoffs.fromVisitor(tokens, throwing, visitor, plain)).toEqual({
      state: 'unavailable',
    });
    expect(reported).toEqual(['The handoff.available hook failed: RangeError.']);
    const withForm = define({
      handoff: { form: 'contact', available: () => false },
      forms: [contact],
    });
    expect(await handoffs.fromVisitor(tokens, withForm, visitor, shown)).toMatchObject({
      state: 'requested',
      form: { name: 'contact', purpose: 'message' },
    });
    // Without a history reader, a press while that form is open takes the steps, as in 0.9.
    expect(await handoffs.fromVisitor(tokens, withForm, visitor, shown)).toEqual({
      state: 'limited',
    });
    expect(reported).toEqual(['The handoff.available hook failed: RangeError.']);
  });
});
