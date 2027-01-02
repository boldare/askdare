import { SignJWT } from 'jose';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { type Bot, type BotDefinition, createBot } from '../bot/define-bot';
import { isConsentNote, storedConsentNote } from '../conversations/consent-notes';
import { liveStateNote } from '../conversations/handoff-notes';
import { newItemId, visitorItem } from '../conversations/items';
import { memoryConversations } from '../conversations/memory';
import { ownerOf } from '../conversations/owner';
import type { ConversationStore, StoredItem } from '../conversations/port';
import { fakeConversations } from '../conversations/testing/fake-store';
import { AskdareError } from '../errors';
import { defineForm } from '../forms/define-form';
import type { ChatLeadReport } from '../forms/lead-report';
import type { ModelGateway, TurnRequest } from '../gateway';
import type { ChatHandoffReport } from '../handoff/report';
import { createLimits, type Limits } from '../limits/limits';
import { memoryStore } from '../limits/store';
import { doctorReportSchema } from '../protocol/doctor';
import type { ProtocolEvent } from '../protocol/events';
import { decodeEvent, SseParser } from '../protocol/sse';
import { memoryTurnLog } from '../resume/memory-turn-log';
import { createIdentityVerifier } from '../security/identity';
import { type AccessConsent, createTokenService, type TokenService } from '../security/tokens';
import { memoryLiveChannel } from '../testing/memory-live-channel';
import { defineTool } from '../tools/define-tool';
import type { FunctionCall, PortCall, PortStep, TurnPort } from '../turn/port';
import { runTurn } from '../turn/run-turn';
import { consentTextHash, consentVersion } from './consent-text';
import type { EmbedAssets } from './embed-page';
import { createRequestHandler, type HandlerConfig, type RequestHandler } from './handler';
import { streamTurn } from './stream-turn';
import type { ChatTranscriptReport } from './transcript-report';

/*
 * Consent before the chat on the server (ADR-0050, decisions 1 to 8): the refusal and where it
 * comes, the session that seals the acceptance, the note and its flag, forms and handoffs, and the
 * reports. The model is a provider written here, run through the real turn loop.
 */

const APP = 'https://app.example.com';
const BASE = `${APP}/api/chat`;
const SECRET = 'Y29uc2VudC10ZXN0cy1zZWNyZXQtMTIzNDU2Nzg5MGFiY2Q';
const IDENTITY_SECRET = 'Y29uc2VudC1pZGVudGl0eS1zZWNyZXQtMTIzNDU2Nzg5MA';
const identityVerifier = createIdentityVerifier({ secret: IDENTITY_SECRET });
const T0 = 1_798_110_000;
const USAGE = {
  inputTokens: 1,
  cachedInputTokens: 0,
  cacheWriteTokens: 0,
  outputTokens: 1,
  reasoningTokens: 0,
};
const assets: EmbedAssets = {
  loaderJs: '',
  widgetJs: '',
  widgetCss: '',
  widgetJsFile: 'widget.js',
  widgetCssFile: 'widget.css',
  fontsCss: '',
  fontsCssFile: 'fonts.css',
  fontFiles: {},
  skinCss: '',
  skinCssFile: 'skin.css',
};

const lead = defineForm({
  name: 'lead',
  description: 'Contact details for an offer.',
  title: 'Get an offer',
  fields: [{ name: 'email', type: 'email', label: 'Email', required: true }],
});
const book = defineTool({
  name: 'book',
  description: 'Books a call.',
  input: z.object({}),
  approval: { summary: () => 'Book a call' },
  execute: () => ({ booked: true }),
});
const DEFINITION: BotDefinition = {
  id: 'support',
  model: 'test-model',
  instructions: 'Help.',
  consent: { controller: 'Acme Ltd.' },
  attachments: {},
  voice: { model: 'gpt-transcribe' },
  handoff: true,
  forms: [lead],
  tools: [book],
};

type Step = PortStep & { readonly text?: string | undefined };
const STEP = {
  reason: 'completed',
  model: 'fake-model',
  usage: USAGE,
  usageKnown: true,
  costUsd: undefined,
  lostAttempt: false,
  webSearchCalls: 0,
  searchedFiles: false,
  citedFiles: false,
} as const;
const answer = (text: string): Step => ({
  ...STEP,
  text,
  functionCalls: [],
  answerItemId: 'msg_fake',
  textItemId: 'msg_fake',
});
const calling = (...calls: FunctionCall[]): Step => ({
  ...STEP,
  text: undefined,
  functionCalls: calls,
  answerItemId: undefined,
  textItemId: undefined,
});

interface World {
  readonly bot: Bot;
  readonly handler: RequestHandler;
  readonly gateway: ModelGateway;
  readonly tokens: TokenService;
  readonly store: ConversationStore;
  readonly limits: Limits;
  /** The limits, store and gateway calls the handler made, by name. */
  readonly log: string[];
  /** Every model call, with what it was sent. */
  readonly calls: PortCall[];
  readonly transcripts: ChatTranscriptReport[];
  readonly leads: ChatLeadReport[];
  readonly handoffs: ChatHandoffReport[];
  /** Work handed to `waitUntil`, such as the hooks. */
  readonly pending: Promise<unknown>[];
  /** Model calls that fail before the next one answers. */
  failing: number;
  /** The next model calls that call `book` instead of answering. */
  booking: number;
  /** The next model calls that ask for a person instead of answering. */
  handingOff: number;
  /** Runs in `onLead` and `onHandoff`, before they record the report. */
  onHook: () => Promise<void>;
}

async function setup(
  definition: Partial<BotDefinition> = {},
  options: {
    readonly store?: ConversationStore;
    readonly tokens?: TokenService;
    readonly config?: Partial<HandlerConfig>;
  } = {},
): Promise<World> {
  const bot = createBot({ ...DEFINITION, ...definition });
  const log: string[] = [];
  const spied = <T extends object>(target: T, name: string): T =>
    new Proxy(target, {
      get(object, key) {
        const value: unknown = Reflect.get(object, key);
        if (typeof value !== 'function') return value;
        return (...args: unknown[]) => {
          log.push(`${name}.${String(key)}`);
          return (value as (...values: unknown[]) => unknown).apply(object, args);
        };
      },
    });
  const store = options.store ?? memoryConversations();
  const limits = createLimits({ store: memoryStore() });
  const world: World = {
    bot,
    handler: async () => new Response(),
    gateway: { deleteFiles: async () => {} } as unknown as ModelGateway,
    tokens: options.tokens ?? (await createTokenService({ secret: SECRET })),
    store,
    limits,
    log,
    calls: [],
    transcripts: [],
    leads: [],
    handoffs: [],
    pending: [],
    failing: 0,
    booking: 0,
    handingOff: 0,
    onHook: async () => {},
  };
  const port = (request: TurnRequest): TurnPort<Step> => ({
    model: { provider: 'fake', family: 'fake-model' },
    replies: 'after',
    inlineFiles: true,
    accept: () => {},
    async step(call) {
      world.calls.push(call);
      if (world.failing > 0) {
        world.failing -= 1;
        throw new Error('The provider failed.');
      }
      if (world.handingOff > 0) {
        world.handingOff -= 1;
        return calling({ callId: 'call_person', name: 'handoff', arguments: '{}' });
      }
      if (world.booking > 0) {
        world.booking -= 1;
        return calling({ callId: `call_${world.calls.length}`, name: 'book', arguments: '{}' });
      }
      request.emit({ type: 'text.delta', messageId: request.messageId, delta: 'Hello!' });
      return answer('Hello!');
    },
    stored(step) {
      const ids = new Map<string, string>();
      const items: StoredItem[] = step.functionCalls.map((call) => ({
        id: newItemId(),
        type: 'call',
        callId: call.callId,
        name: call.name,
        arguments: call.arguments,
      }));
      if (step.text !== undefined) {
        const id = newItemId();
        items.push({
          id,
          type: 'message',
          role: 'assistant',
          parts: [{ type: 'text', text: step.text }],
        });
        if (step.answerItemId) ids.set(step.answerItemId, id);
      }
      return { items, ids };
    },
    recover: async () => undefined,
    blocked: () => false,
    failure: (error) =>
      error instanceof AskdareError ? error : new AskdareError('upstream_error', { cause: error }),
  });
  const gateway: ModelGateway = {
    deleteFiles: async () => {},
    uploadFile: async () => 'file-abc123',
    transcribe: async () => ({ text: 'Hello', seconds: 1 }),
    diagnose: async () => [],
    runTurn: (request) => runTurn(port(request), request),
  };
  const handler = createRequestHandler({
    bots: [bot],
    basePath: '/api/chat',
    assets,
    gateway: () => {
      log.push('gateway');
      return spied(gateway, 'gateway');
    },
    openaiFiles: () => gateway,
    conversations: spied(store, 'store'),
    tokens: async () => world.tokens,
    limits: spied(limits, 'limits'),
    clientIp: () => 'test',
    onError: () => {},
    identity: () => identityVerifier,
    onFeedback: () => {},
    onLead: async (report) => {
      await world.onHook();
      world.leads.push(report);
    },
    onHandoff: async (report) => {
      await world.onHook();
      world.handoffs.push(report);
    },
    onTranscript: (report) => {
      world.transcripts.push(report);
    },
    resume: memoryTurnLog(),
    waitUntil: (work) => {
      world.pending.push(work);
    },
    ...options.config,
  });
  return Object.assign(world, { handler, gateway });
}

function post(path: string, body: unknown, accessToken?: string): Request {
  return new Request(`${BASE}${path}`, {
    method: path === '/conversation' ? 'DELETE' : 'POST',
    headers: {
      'content-type': 'application/json',
      origin: APP,
      host: 'app.example.com',
      ...(accessToken ? { authorization: `Bearer ${accessToken}` } : {}),
    },
    body: JSON.stringify(body),
  });
}

function upload(path: '/attachments' | '/transcriptions', accessToken: string): Request {
  const bytes =
    path === '/attachments'
      ? new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0])
      : new TextEncoder().encode('RIFF\u0000\u0000\u0000\u0000WAVEfmt ');
  return new Request(`${BASE}${path}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/octet-stream',
      origin: APP,
      host: 'app.example.com',
      authorization: `Bearer ${accessToken}`,
      'x-askdare-bot': 'support',
      'x-askdare-filename': 'photo.png',
    },
    body: bytes,
  });
}

async function readEvents(response: Response): Promise<ProtocolEvent[]> {
  const parser = new SseParser();
  return parser.push(await response.text()).flatMap((raw) => {
    const result = decodeEvent(raw);
    return result.ok ? [result.event] : [];
  });
}

interface SessionAnswer {
  readonly accessToken: string;
  readonly resumable: boolean;
  readonly resumeToken?: string;
  readonly identityKey?: string;
  readonly consent?: { readonly state: 'given' | 'needed'; readonly text: string };
}

async function session(world: World, body: Record<string, unknown> = {}): Promise<SessionAnswer> {
  const response = await world.handler(post('/session', { botId: 'support', ...body }));
  expect(response.status).toBe(200);
  return (await response.json()) as SessionAnswer;
}

/** A session that agreed to the text the server asked about. */
async function agreed(world: World, body: Record<string, unknown> = {}): Promise<SessionAnswer> {
  const first = await session(world, body);
  return session(world, {
    ...body,
    accessToken: first.accessToken,
    consent: { text: first.consent?.text },
  });
}

async function message(
  world: World,
  accessToken: string,
  resumeToken?: string,
  extra: Record<string, unknown> = {},
): Promise<ProtocolEvent[]> {
  const response = await world.handler(
    post('/messages', { botId: 'support', text: 'Hello', resumeToken, ...extra }, accessToken),
  );
  const events = response.ok ? await readEvents(response) : [];
  await Promise.all(world.pending);
  return events;
}

const tokenOf = (
  events: readonly ProtocolEvent[],
  type: 'conversation.created' | 'message.end',
) => {
  const event = events.find((each) => each.type === type);
  return event && 'resumeToken' in event ? event.resumeToken : undefined;
};

/** A stored item as `note` for a consent note, a message's role, or its type. */
const shape = (item: StoredItem): string =>
  isConsentNote(item) ? 'note' : item.type === 'message' ? item.role : item.type;

const resumeConsent = async (world: World, token: string | undefined) =>
  token === undefined ? undefined : (await world.tokens.verifyResume(token, 'support')).consent;

const accessConsent = async (world: World, token: string) =>
  (await world.tokens.verifyAccess(token, 'support')).consent;

async function notesIn(world: World, resumeToken: string): Promise<StoredItem[]> {
  const { conversationId } = await world.tokens.verifyResume(resumeToken, 'support');
  return (await world.store.page(conversationId)).items.filter(isConsentNote);
}

/** A conversation started before the bot asked for consent, and its resume token. */
async function olderConversation(world: World, accessToken: string): Promise<string> {
  const { visitorId } = await world.tokens.verifyAccess(accessToken, 'support');
  const conversationId = await world.store.create({
    botId: 'support',
    owner: ownerOf(visitorId, undefined),
  });
  await world.store.append(conversationId, [
    visitorItem({ text: 'Hi' }),
    { id: newItemId(), type: 'message', role: 'assistant', parts: [{ type: 'text', text: 'Hi!' }] },
  ]);
  return (await world.tokens.issueResume('support', { visitorId, conversationId })).token;
}

const identityToken = (sub: string, expiresIn = '10m') =>
  new SignJWT({})
    .setProtectedHeader({ alg: 'HS256' })
    .setSubject(sub)
    .setAudience('support')
    .setIssuedAt()
    .setExpirationTime(expiresIn)
    .sign(new TextEncoder().encode(IDENTITY_SECRET));

const ROUTES = [
  '/messages',
  '/attachments',
  '/transcriptions',
  '/forms',
  '/handoff',
  '/feedback',
] as const;

/** A request to each route that takes something new, with handles minted for the session. */
async function requests(
  world: World,
  accessToken: string,
): Promise<Record<(typeof ROUTES)[number], Request>> {
  const resumeToken = await olderConversation(world, accessToken);
  const { visitorId, conversationId } = await world.tokens.verifyResume(resumeToken, 'support');
  const form = await world.tokens.issueForm('support', {
    visitorId,
    conversationId,
    callId: 'call_form',
    form: 'lead',
    purpose: 'lead',
    locale: 'en',
  });
  const feedback = await world.tokens.issueFeedback('support', {
    visitorId,
    conversationId,
    itemId: 'itm_answer1',
  });
  return {
    '/messages': post('/messages', { botId: 'support', text: 'Hello', resumeToken }, accessToken),
    '/attachments': upload('/attachments', accessToken),
    '/transcriptions': upload('/transcriptions', accessToken),
    '/forms': post(
      '/forms',
      { botId: 'support', resumeToken, form: form.token, values: { email: 'ana@example.com' } },
      accessToken,
    ),
    '/handoff': post('/handoff', { botId: 'support', resumeToken }, accessToken),
    '/feedback': post(
      '/feedback',
      { botId: 'support', feedback: feedback.token, rating: 'up' },
      accessToken,
    ),
  };
}

/** The acceptance the bot takes now, minted for tests of its checks. */
const current = (bot: Bot, change: Partial<AccessConsent> = {}): AccessConsent => ({
  version: consentVersion(bot),
  at: Math.floor(Date.now() / 1000),
  locale: 'en',
  text: consentTextHash(bot, 'en'),
  ...change,
});

afterEach(() => {
  vi.useRealTimers();
});

describe('the refusal (ADR-0050, decision 2)', () => {
  it('answers 403 consent_required on every route that takes something new, before any limit, store read or provider call', async () => {
    const world = await setup();
    const { accessToken, consent } = await session(world);
    expect(consent?.state).toBe('needed');
    const built = await requests(world, accessToken);
    world.log.length = 0;
    for (const route of ROUTES) {
      const response = await world.handler(built[route]);
      expect(response.status, route).toBe(403);
      expect(await response.json(), route).toMatchObject({
        error: { code: 'consent_required', key: 'error.consent_required' },
      });
    }
    expect(world.log).toEqual([]);
  });

  it('refuses an acceptance bound to another identity key, and one of an older version while askAgain is on', async () => {
    const world = await setup();
    const { accessToken } = await session(world);
    const { visitorId } = await world.tokens.verifyAccess(accessToken, 'support');
    for (const consent of [
      current(world.bot, { identityKey: 'someone-else' }),
      current(world.bot, { version: '2025-01' }),
    ]) {
      const other = await world.tokens.issueAccess(
        'support',
        visitorId,
        undefined,
        undefined,
        consent,
      );
      const built = await requests(world, other.token);
      world.log.length = 0;
      for (const route of ROUTES) {
        expect((await world.handler(built[route])).status, route).toBe(403);
      }
      expect(world.log).toEqual([]);
    }
  });

  it('takes an older version with askAgain: false', async () => {
    const world = await setup({ consent: { controller: 'Acme Ltd.', askAgain: false } });
    const { accessToken } = await session(world);
    const { visitorId } = await world.tokens.verifyAccess(accessToken, 'support');
    const older = await world.tokens.issueAccess(
      'support',
      visitorId,
      undefined,
      undefined,
      current(world.bot, { version: '2025-01' }),
    );
    const events = await message(world, older.token);
    expect(events.some((event) => event.type === 'message.end')).toBe(true);
  });

  it('answers live_chat first while a person is asked, and never refuses /live', async () => {
    const world = await setup(
      { handoff: { live: true } },
      { config: { liveChannel: memoryLiveChannel() } },
    );
    const { accessToken } = await session(world);
    const resumeToken = await olderConversation(world, accessToken);
    const { conversationId } = await world.tokens.verifyResume(resumeToken, 'support');
    await world.store.append(conversationId, [liveStateNote('waiting', Date.now(), 'memory:9')]);
    const refused = await world.handler(
      post('/messages', { botId: 'support', text: 'Hello', resumeToken }, accessToken),
    );
    expect(refused.status).toBe(409);
    expect(await refused.json()).toMatchObject({ error: { code: 'live_chat' } });
    const live = await world.handler(post('/live', { botId: 'support', resumeToken }, accessToken));
    expect(live.status).toBe(200);
    expect(await live.json()).toMatchObject({ state: 'waiting' });
  });

  it('lets every route through with a valid acceptance', async () => {
    const world = await setup();
    const { accessToken } = await agreed(world);
    const built = await requests(world, accessToken);
    const statuses: Record<string, number> = {};
    for (const route of ROUTES) {
      const response = await world.handler(built[route]);
      statuses[route] = response.status;
      await response.text();
    }
    expect(statuses).toEqual({
      '/messages': 200,
      '/attachments': 200,
      '/transcriptions': 200,
      '/forms': 200,
      '/handoff': 200,
      '/feedback': 204,
    });
  });

  it('never refuses the session, the history, a resumed answer, the deletion or an answer to a card', async () => {
    const world = await setup();
    const given = await agreed(world);
    world.booking = 1;
    const asked = await message(world, given.accessToken);
    const card = asked.find((event) => event.type === 'tool.approval');
    if (card?.type !== 'tool.approval') throw new Error('no card');
    // Withdrawn: the new tokens carry no acceptance.
    const withdrawn = await session(world, {
      accessToken: given.accessToken,
      resumeToken: tokenOf(asked, 'message.end'),
      consent: null,
    });
    const { accessToken, resumeToken } = withdrawn;
    const history = await world.handler(
      post('/history', { botId: 'support', resumeToken }, accessToken),
    );
    expect(history.status).toBe(200);
    const resumed = await world.handler(
      post(
        '/resume',
        { botId: 'support', resumeToken, messageId: 'msg_unknown', after: 0 },
        accessToken,
      ),
    );
    expect(resumed.status).toBe(404);
    const approved = await message(world, accessToken, resumeToken, {
      text: '',
      approval: { handle: card.handle, approve: true },
    });
    expect(approved.some((event) => event.type === 'error')).toBe(false);
    expect(approved.some((event) => event.type === 'message.end')).toBe(true);
    const deleted = await world.handler(
      post('/conversation', { botId: 'support', resumeToken }, accessToken),
    );
    expect(deleted.status).toBe(204);
  });

  it('changes nothing for a bot without the setting', async () => {
    const world = await setup({ consent: undefined });
    const answer = await session(world, { locale: 'pl', consent: { text: 'anything' } });
    expect(Object.keys(answer).sort()).toEqual([
      'accessToken',
      'expiresAt',
      'identified',
      'resumable',
    ]);
    expect(await accessConsent(world, answer.accessToken)).toBeUndefined();
    const built = await requests(world, answer.accessToken);
    for (const route of ROUTES) {
      expect((await world.handler(built[route])).status, route).not.toBe(403);
    }
    const events = await message(world, answer.accessToken);
    // No handle after a first turn, as before.
    expect(tokenOf(events, 'message.end')).toBeUndefined();
    expect(await resumeConsent(world, tokenOf(events, 'conversation.created'))).toBeUndefined();
  });
});

describe('the session (ADR-0050, decisions 3 and 7)', () => {
  it('gives an acceptance for the current hash only, and answers with the hash in the session’s language', async () => {
    const world = await setup({ widget: { locale: 'auto' } });
    const first = await session(world);
    expect(first.consent).toEqual({ state: 'needed', text: consentTextHash(world.bot, 'en') });
    const wrong = await session(world, {
      accessToken: first.accessToken,
      consent: { text: '0000000000000000' },
    });
    expect(wrong.consent).toEqual({ state: 'needed', text: first.consent?.text });
    expect(await accessConsent(world, wrong.accessToken)).toBeUndefined();
    const polish = await session(world, { accessToken: first.accessToken, locale: 'pl' });
    expect(polish.consent).toEqual({ state: 'needed', text: consentTextHash(world.bot, 'pl') });
    const given = await session(world, {
      accessToken: first.accessToken,
      locale: 'pl',
      consent: { text: polish.consent?.text },
    });
    expect(given.consent).toEqual({ state: 'given', text: polish.consent?.text });
    expect(await accessConsent(world, given.accessToken)).toEqual({
      version: consentVersion(world.bot),
      at: expect.any(Number),
      locale: 'pl',
      text: consentTextHash(world.bot, 'pl'),
    });
  });

  it('carries the acceptance in a renewal for 3,600 seconds after it, without a conversation', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(T0 * 1000);
    const world = await setup();
    const given = await agreed(world);
    vi.setSystemTime((T0 + 3_600) * 1000);
    expect((await session(world, { accessToken: given.accessToken })).consent?.state).toBe('given');
    vi.setSystemTime((T0 + 3_601) * 1000);
    expect((await session(world, { accessToken: given.accessToken })).consent?.state).toBe(
      'needed',
    );
  });

  it('takes it over from the resume token after an hour, and the later of the two wins', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(T0 * 1000);
    const world = await setup();
    const given = await agreed(world);
    const events = await message(world, given.accessToken);
    const resumeToken = tokenOf(events, 'message.end');
    vi.setSystemTime((T0 + 7_200) * 1000);
    const back = await session(world, { resumeToken });
    expect(back.consent?.state).toBe('given');
    expect((await accessConsent(world, back.accessToken))?.at).toBe(T0);

    const { visitorId } = await world.tokens.verifyAccess(back.accessToken, 'support');
    // A renewal carries one given in the last hour only.
    const earlier = current(world.bot, { at: T0 });
    const later = current(world.bot, { at: T0 + 7_000 });
    const renewed = await world.tokens.issueAccess(
      'support',
      visitorId,
      undefined,
      undefined,
      later,
    );
    const resumed = await world.tokens.issueResume('support', {
      visitorId,
      conversationId: 'conv_later',
      consent: { ...earlier, noted: true },
    });
    const both = await session(world, {
      resumeToken: resumed.token,
      accessToken: renewed.token,
    });
    expect((await accessConsent(world, both.accessToken))?.at).toBe(T0 + 7_000);
    const flipped = await world.tokens.issueResume('support', {
      visitorId,
      conversationId: 'conv_later',
      consent: { ...later, at: T0 + 7_100, noted: true },
    });
    const other = await session(world, { resumeToken: flipped.token, accessToken: renewed.token });
    expect((await accessConsent(world, other.accessToken))?.at).toBe(T0 + 7_100);
  });

  it('binds it at sign-in, and drops it at sign-out, for another user and with an expired identity', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(T0 * 1000);
    const world = await setup();
    const anonymous = await agreed(world);
    const signedIn = await session(world, {
      accessToken: anonymous.accessToken,
      identityToken: await identityToken('ana'),
    });
    expect(signedIn.consent?.state).toBe('given');
    expect((await accessConsent(world, signedIn.accessToken))?.identityKey).toBe(
      signedIn.identityKey,
    );
    const out = await session(world, { accessToken: signedIn.accessToken, identityToken: null });
    expect(out.consent?.state).toBe('needed');
    const bob = await session(world, {
      accessToken: signedIn.accessToken,
      identityToken: await identityToken('bob'),
    });
    expect(bob.consent?.state).toBe('needed');

    const ana = await agreed(world, { identityToken: await identityToken('ana', '2m') });
    expect(ana.consent?.state).toBe('given');
    vi.setSystemTime((T0 + 180) * 1000);
    const expired = await session(world, { accessToken: ana.accessToken });
    expect(expired.consent?.state).toBe('needed');
  });

  it('adopts a conversation at sign-in with the acceptance and its flag', async () => {
    const world = await setup();
    const given = await agreed(world);
    const events = await message(world, given.accessToken);
    const resumeToken = tokenOf(events, 'message.end');
    const adopted = await session(world, {
      accessToken: given.accessToken,
      resumeToken,
      identityToken: await identityToken('ana'),
    });
    const grant = await world.tokens.verifyResume(adopted.resumeToken ?? '', 'support');
    expect(grant.identityKey).toBe(adopted.identityKey);
    expect(grant.consent).toMatchObject({ noted: true });
    // Withdrawing while signing in issues that one handle, without the acceptance.
    const both = await session(world, {
      accessToken: given.accessToken,
      resumeToken,
      identityToken: await identityToken('ana'),
      consent: null,
    });
    const bound = await world.tokens.verifyResume(both.resumeToken ?? '', 'support');
    expect(bound.identityKey).toBe(both.identityKey);
    expect(bound.consent).toBeUndefined();
  });

  it('withdraws with consent: null, from both tokens', async () => {
    const world = await setup();
    const given = await agreed(world);
    const events = await message(world, given.accessToken);
    const withdrawn = await session(world, {
      accessToken: given.accessToken,
      resumeToken: tokenOf(events, 'message.end'),
      consent: null,
    });
    expect(withdrawn.consent?.state).toBe('needed');
    expect(await accessConsent(world, withdrawn.accessToken)).toBeUndefined();
    const refused = await world.handler(
      post(
        '/messages',
        { botId: 'support', text: 'Hello', resumeToken: withdrawn.resumeToken },
        withdrawn.accessToken,
      ),
    );
    expect(refused.status).toBe(403);
    expect(await resumeConsent(world, withdrawn.resumeToken)).toBeUndefined();
    const back = await session(world, { resumeToken: withdrawn.resumeToken });
    expect(back.consent?.state).toBe('needed');
  });

  it('asks again for a new version with askAgain, not without it, and for a new controller', async () => {
    const tokens = await createTokenService({ secret: SECRET });
    const first = await setup({ consent: { version: 'v1' } }, { tokens });
    const given = await agreed(first);
    const cases: [BotDefinition['consent'], 'given' | 'needed'][] = [
      [{ version: 'v1' }, 'given'],
      [{ version: 'v2' }, 'needed'],
      [{ version: 'v2', askAgain: false }, 'given'],
    ];
    for (const [consent, state] of cases) {
      const next = await setup({ consent }, { tokens });
      expect((await session(next, { accessToken: given.accessToken })).consent?.state).toBe(state);
    }
    const acme = await setup({ consent: { controller: 'Acme Ltd.' } }, { tokens });
    const agreedToAcme = await agreed(acme);
    const renamed = await setup({ consent: { controller: 'Acme Group' } }, { tokens });
    expect((await session(renamed, { accessToken: agreedToAcme.accessToken })).consent?.state).toBe(
      'needed',
    );
  });
});

describe('the note and its flag (ADR-0050, decisions 4 and 8)', () => {
  it('keeps the note with its turn in POST /history, so "load earlier" never answers an empty page', async () => {
    const world = await setup();
    const given = await agreed(world);
    const first = await message(world, given.accessToken);
    const resumeToken = tokenOf(first, 'message.end') ?? '';
    const { conversationId } = await world.tokens.verifyResume(resumeToken, 'support');
    // 49 more turns stored directly, past the chat's limit of 10 messages a minute: 101 items, so
    // the newest page of 100 starts at the first message, right after the note.
    for (let turn = 1; turn < 50; turn += 1) {
      await world.store.append(conversationId, [
        visitorItem({ text: `Question ${turn}` }),
        {
          id: newItemId(),
          type: 'message',
          role: 'assistant',
          parts: [{ type: 'text', text: `Answer ${turn}` }],
        },
      ]);
    }
    const stored = (await world.store.page(conversationId, { limit: 200 })).items;
    expect(stored).toHaveLength(101);
    expect(stored.map(shape).slice(0, 2)).toEqual(['note', 'user']);

    const response = await world.handler(
      post('/history', { botId: 'support', resumeToken }, given.accessToken),
    );
    expect(response.status).toBe(200);
    const page = (await response.json()) as {
      messages: { role: string; text: string }[];
      before?: string;
    };
    expect(page.messages).toHaveLength(100);
    expect(page.messages[0]).toMatchObject({ role: 'user', text: 'Hello' });
    expect(page.messages.at(-1)).toMatchObject({ role: 'assistant', text: 'Answer 49' });
    // The note came with its turn, so no older page is left that would show nothing.
    expect(page.before).toBeUndefined();
  });

  it('stores one note per acceptance and conversation, right before the message', async () => {
    const world = await setup();
    const given = await agreed(world);
    const first = await message(world, given.accessToken);
    // Not noted yet: the first request can still fail.
    expect(await resumeConsent(world, tokenOf(first, 'conversation.created'))).toMatchObject({
      noted: false,
    });
    const end = tokenOf(first, 'message.end') ?? '';
    expect(await resumeConsent(world, end)).toMatchObject({ noted: true });
    const { conversationId } = await world.tokens.verifyResume(end, 'support');
    const items = (await world.store.page(conversationId)).items;
    expect(items.map(shape)).toEqual(['note', 'user', 'assistant']);
    const [note] = items;
    expect(note && storedConsentNote(note)).toEqual(await accessConsent(world, given.accessToken));
    const second = await message(world, given.accessToken, end);
    expect(await notesIn(world, tokenOf(second, 'message.end') ?? '')).toHaveLength(1);
  });

  it('stores none with record: false, and none for a first message blocked by input checks', async () => {
    const quiet = await setup({ consent: { record: false } });
    const given = await agreed(quiet);
    const events = await message(quiet, given.accessToken);
    expect(await notesIn(quiet, tokenOf(events, 'message.end') ?? '')).toEqual([]);
    expect(quiet.transcripts[0]).not.toHaveProperty('consent');

    const strict = await setup({ onInput: () => ({ action: 'block' }) });
    const accepted = await agreed(strict);
    const blocked = await message(strict, accepted.accessToken);
    expect(blocked.find((event) => event.type === 'error')).toMatchObject({
      code: 'content_blocked',
    });
    expect(tokenOf(blocked, 'conversation.created')).toBeUndefined();
    expect(strict.calls).toEqual([]);
  });

  it('writes the note in the first request again after one that failed, with a provider store', async () => {
    const world = await setup({}, { store: fakeConversations({ id: 'conv_p' }) });
    const given = await agreed(world);
    world.failing = 1;
    const failed = await message(world, given.accessToken);
    expect(failed.find((event) => event.type === 'error')).toMatchObject({
      code: 'upstream_error',
    });
    const created = tokenOf(failed, 'conversation.created');
    expect(await resumeConsent(world, created)).toMatchObject({ noted: false });
    const retry = await message(world, given.accessToken, created);
    const sent = world.calls.at(-1)?.items ?? [];
    expect(sent.map(shape)).toEqual(['note', 'user']);
    expect(await resumeConsent(world, tokenOf(retry, 'message.end'))).toMatchObject({
      noted: true,
    });
    const next = await message(world, given.accessToken, tokenOf(retry, 'message.end'));
    expect(world.calls.at(-1)?.items.some(isConsentNote)).toBe(false);
    expect(next.some((event) => event.type === 'message.end')).toBe(true);
  });

  it('writes none for an answer to a card after a new acceptance, keeps its flag, and the next message writes it', async () => {
    const world = await setup();
    const given = await agreed(world);
    world.booking = 1;
    const asked = await message(world, given.accessToken);
    const card = asked.find((event) => event.type === 'tool.approval');
    if (card?.type !== 'tool.approval') throw new Error('no card');
    const resumeToken = tokenOf(asked, 'message.end') ?? '';
    expect(await notesIn(world, resumeToken)).toHaveLength(1);
    const first = await accessConsent(world, given.accessToken);
    const { visitorId } = await world.tokens.verifyAccess(given.accessToken, 'support');
    const newer = { ...current(world.bot), at: (first?.at ?? T0) + 30 };
    const again = await world.tokens.issueAccess('support', visitorId, undefined, undefined, newer);
    const approved = await message(world, again.token, resumeToken, {
      text: '',
      approval: { handle: card.handle, approve: true },
    });
    const afterCard = tokenOf(approved, 'message.end') ?? '';
    expect(await notesIn(world, afterCard)).toHaveLength(1);
    expect(await resumeConsent(world, afterCard)).toEqual({ ...newer, noted: false });
    const next = await message(world, again.token, afterCard);
    const notes = await notesIn(world, tokenOf(next, 'message.end') ?? '');
    expect(notes.map((note) => storedConsentNote(note)?.at)).toEqual([first?.at, newer.at]);
    expect(await resumeConsent(world, tokenOf(next, 'message.end'))).toMatchObject({ noted: true });
  });

  it("keeps the grant's flag when an answer is resumed", async () => {
    const world = await setup();
    const given = await agreed(world);
    const events = await message(world, given.accessToken);
    const start = events.find((event) => event.type === 'message.start');
    if (start?.type !== 'message.start') throw new Error('no start');
    for (const [token, noted] of [
      [tokenOf(events, 'conversation.created'), false],
      [tokenOf(events, 'message.end'), true],
    ] as const) {
      const response = await world.handler(
        post(
          '/resume',
          { botId: 'support', resumeToken: token, messageId: start.messageId, after: 0 },
          given.accessToken,
        ),
      );
      expect(response.status).toBe(200);
      const resumed = await readEvents(response);
      expect(await resumeConsent(world, tokenOf(resumed, 'message.end'))).toMatchObject({ noted });
    }
  });

  it('holds the conversation in every turn, so a second one while it runs is refused', async () => {
    const world = await setup();
    const given = await agreed(world);
    const events = await message(world, given.accessToken);
    const resumeToken = tokenOf(events, 'message.end') ?? '';
    const { conversationId } = await world.tokens.verifyResume(resumeToken, 'support');
    const release = await world.limits.lockConversation(world.bot, conversationId);
    const refused = await message(world, given.accessToken, resumeToken);
    expect(refused.find((event) => event.type === 'error')).toMatchObject({ code: 'rate_limited' });
    await release();
  });

  it('asks nothing and writes no note for turns that come without the option, as the playground and eval', async () => {
    const world = await setup();
    const owner = ownerOf(`v_${'c3'.repeat(16)}`, undefined);
    const stream = streamTurn({
      gateway: world.gateway,
      conversations: world.store,
      owner,
      bot: world.bot,
      source: 'console',
      text: 'Hello',
      context: { locale: 'en' },
      version: 'default',
      visitorId: `v_${'c3'.repeat(16)}`,
      signal: new AbortController().signal,
      pseudonym: async (value) => value,
      issueResumeToken: async (id) => `resume-${id}`,
    });
    const events = await readEvents(new Response(stream));
    const created = tokenOf(events, 'conversation.created') ?? '';
    expect(tokenOf(events, 'message.end')).toBeUndefined();
    const items = (await world.store.page(created.replace('resume-', ''))).items;
    expect(items.some(isConsentNote)).toBe(false);
  });
});

describe('forms and handoffs (ADR-0050, decisions 4 and 10)', () => {
  /** A session that agreed, on a conversation older than the setting, and a lead form's handle. */
  async function olderWithForm(world: World) {
    const first = await session(world);
    const resumeToken = await olderConversation(world, first.accessToken);
    const given = await session(world, {
      accessToken: first.accessToken,
      resumeToken,
      consent: { text: first.consent?.text },
    });
    const grant = await world.tokens.verifyResume(resumeToken, 'support');
    const form = await world.tokens.issueForm('support', {
      visitorId: grant.visitorId,
      conversationId: grant.conversationId,
      callId: 'call_lead',
      form: 'lead',
      purpose: 'lead',
      locale: 'en',
    });
    const send = (values: Record<string, string> = { email: 'ana@example.com' }) =>
      world.handler(
        post(
          '/forms',
          { botId: 'support', resumeToken, form: form.token, values },
          given.accessToken,
        ),
      );
    return { given, resumeToken, grant, send };
  }

  it('stores the note before onLead in a conversation older than the setting, and answers with a noted token', async () => {
    const world = await setup();
    const { given, grant, send, resumeToken } = await olderWithForm(world);
    let seen: readonly StoredItem[] = [];
    world.onHook = async () => {
      seen = (await world.store.page(grant.conversationId)).items;
    };
    const response = await send();
    expect(response.status).toBe(200);
    const body = (await response.json()) as { state: string; resumeToken?: string };
    expect(body.state).toBe('sent');
    const fresh = await world.tokens.verifyResume(body.resumeToken ?? '', 'support');
    expect(fresh).toEqual({
      ...grant,
      consent: { ...(await accessConsent(world, given.accessToken)), noted: true },
    });
    await Promise.all(world.pending);
    expect(seen.filter(isConsentNote)).toHaveLength(1);
    expect(world.leads[0]?.consent).toEqual({
      ...(await accessConsent(world, given.accessToken)),
      at: ((await accessConsent(world, given.accessToken))?.at ?? 0) * 1000,
    });
    expect(await notesIn(world, resumeToken)).toHaveLength(1);
  });

  it('writes nothing for a refused or repeated form, and no note for one already noted', async () => {
    const world = await setup();
    const { send, resumeToken } = await olderWithForm(world);
    const invalid = await send({ email: 'not an email' });
    expect(invalid.status).toBe(400);
    expect(await notesIn(world, resumeToken)).toEqual([]);
    expect((await send()).status).toBe(200);
    const repeated = await send();
    expect(repeated.status).toBe(409);
    expect(await notesIn(world, resumeToken)).toHaveLength(1);

    const noted = await setup();
    const given = await agreed(noted);
    const events = await message(noted, given.accessToken);
    const endToken = tokenOf(events, 'message.end') ?? '';
    const grant = await noted.tokens.verifyResume(endToken, 'support');
    const form = await noted.tokens.issueForm('support', {
      visitorId: grant.visitorId,
      conversationId: grant.conversationId,
      callId: 'call_lead',
      form: 'lead',
      purpose: 'lead',
      locale: 'en',
    });
    const response = await noted.handler(
      post(
        '/forms',
        { botId: 'support', resumeToken: endToken, form: form.token, values: { email: 'a@b.co' } },
        given.accessToken,
      ),
    );
    expect(await response.json()).toEqual({ state: 'sent' });
    expect(await notesIn(noted, endToken)).toHaveLength(1);
  });

  it('answers upstream_error when the note fails 4 times, and gives the form back', async () => {
    const world = await setup();
    const { send, resumeToken } = await olderWithForm(world);
    const append = world.store.append.bind(world.store);
    let attempts = 0;
    vi.spyOn(world.store, 'append').mockImplementation(async (id, items, options) => {
      if (items.some(isConsentNote)) {
        attempts += 1;
        throw new Error('The store is down.');
      }
      return append(id, items, options);
    });
    const failed = await send();
    expect(failed.status).toBe(502);
    expect(await failed.json()).toMatchObject({ error: { code: 'upstream_error' } });
    expect(attempts).toBe(4);
    await Promise.all(world.pending);
    expect(world.leads).toEqual([]);
    vi.mocked(world.store.append).mockRestore();
    expect((await send()).status).toBe(200);
    expect(await notesIn(world, resumeToken)).toHaveLength(1);
  });

  it('answers rate_limited while a turn holds the conversation, and gives the form back', async () => {
    const world = await setup();
    const { send, grant } = await olderWithForm(world);
    const release = await world.limits.lockConversation(world.bot, grant.conversationId);
    const held = await send();
    expect(held.status).toBe(429);
    expect(await held.json()).toMatchObject({ error: { code: 'rate_limited' } });
    await release();
    expect((await send()).status).toBe(200);
    await Promise.all(world.pending);
    expect(world.leads).toHaveLength(1);
  });

  it('stores the note before onHandoff on the visitor’s button, and the report carries it', async () => {
    const world = await setup();
    const first = await session(world);
    const resumeToken = await olderConversation(world, first.accessToken);
    const given = await session(world, {
      accessToken: first.accessToken,
      resumeToken,
      consent: { text: first.consent?.text },
    });
    const { conversationId } = await world.tokens.verifyResume(resumeToken, 'support');
    let seen: readonly StoredItem[] = [];
    world.onHook = async () => {
      seen = (await world.store.page(conversationId)).items;
    };
    const response = await world.handler(
      post('/handoff', { botId: 'support', resumeToken }, given.accessToken),
    );
    const body = (await response.json()) as { state: string; resumeToken?: string };
    expect(body.state).toBe('sent');
    expect(await resumeConsent(world, body.resumeToken)).toMatchObject({ noted: true });
    expect(seen.filter(isConsentNote)).toHaveLength(1);
    const accepted = await accessConsent(world, given.accessToken);
    expect(world.handoffs[0]?.consent).toEqual({ ...accepted, at: (accepted?.at ?? 0) * 1000 });
  });

  it('writes no note for a rating', async () => {
    const world = await setup();
    const first = await session(world);
    const resumeToken = await olderConversation(world, first.accessToken);
    const given = await session(world, {
      accessToken: first.accessToken,
      resumeToken,
      consent: { text: first.consent?.text },
    });
    const { visitorId, conversationId } = await world.tokens.verifyResume(resumeToken, 'support');
    const feedback = await world.tokens.issueFeedback('support', {
      visitorId,
      conversationId,
      itemId: 'itm_answer1',
    });
    const rated = await world.handler(
      post(
        '/feedback',
        { botId: 'support', feedback: feedback.token, rating: 'up' },
        given.accessToken,
      ),
    );
    expect(rated.status).toBe(204);
    expect(await notesIn(world, resumeToken)).toEqual([]);
  });
});

describe('the reports (ADR-0050, decision 5)', () => {
  it('carry the acceptance with at in milliseconds, with record only', async () => {
    const world = await setup();
    const given = await agreed(world);
    await message(world, given.accessToken);
    const accepted = await accessConsent(world, given.accessToken);
    expect(world.transcripts[0]?.consent).toEqual({
      version: accepted?.version,
      at: (accepted?.at ?? 0) * 1000,
      locale: 'en',
      text: accepted?.text,
    });
    // The model's request for a person carries the turn's.
    world.handingOff = 1;
    await message(world, given.accessToken);
    expect(world.handoffs[0]?.trigger).toBe('model');
    expect(world.handoffs[0]?.consent).toEqual(world.transcripts[0]?.consent);

    for (const definition of [{ consent: { record: false } }, { consent: undefined }]) {
      const other = await setup(definition);
      const session_ = definition.consent ? await agreed(other) : await session(other);
      await message(other, session_.accessToken);
      expect(other.transcripts[0]).toBeDefined();
      expect(other.transcripts[0]).not.toHaveProperty('consent');
      const first = await session(other);
      const resumeToken = await olderConversation(other, first.accessToken);
      const renewed = await session(other, {
        accessToken: first.accessToken,
        resumeToken,
        ...(first.consent ? { consent: { text: first.consent.text } } : {}),
      });
      await other.handler(post('/handoff', { botId: 'support', resumeToken }, renewed.accessToken));
      expect(other.handoffs[0]).toBeDefined();
      expect(other.handoffs[0]).not.toHaveProperty('consent');
      const { visitorId, conversationId } = await other.tokens.verifyResume(resumeToken, 'support');
      const form = await other.tokens.issueForm('support', {
        visitorId,
        conversationId,
        callId: 'call_lead',
        form: 'lead',
        purpose: 'lead',
        locale: 'en',
      });
      const sent = await other.handler(
        post(
          '/forms',
          { botId: 'support', resumeToken, form: form.token, values: { email: 'a@b.co' } },
          renewed.accessToken,
        ),
      );
      expect(sent.status).toBe(200);
      await Promise.all(other.pending);
      expect(other.leads[0]).toBeDefined();
      expect(other.leads[0]).not.toHaveProperty('consent');
    }
  });
});

describe('askdare doctor (ADR-0050, decision 1)', () => {
  /** The bot's entry, with only the consent checks among its checks. */
  async function report(world: World) {
    const { token } = await world.tokens.issueDoctor();
    const response = await world.handler(post('/doctor', {}, token));
    const bot = doctorReportSchema.parse(await response.json()).bots[0];
    return bot && { ...bot, checks: bot.checks.filter((check) => check.title.includes('consent')) };
  }

  it('warns about a built-in text without a controller and about no privacy link, and reports the record', async () => {
    const bare = await report(await setup({ consent: true }));
    expect(
      bare?.checks.filter((check) => check.status === 'warn').map((check) => check.title),
    ).toEqual([
      'The consent question names no controller: its text says "The operator of this website", which identifies nobody.',
      'The consent question links no privacy policy.',
    ]);
    expect(bare?.consentRecord).toBe(true);
    const complete = await report(
      await setup({ consent: { controller: 'Acme Ltd.', privacyUrl: '/privacy', record: false } }),
    );
    expect(complete?.checks.some((check) => check.status === 'warn')).toBe(false);
    expect(complete?.consentRecord).toBe(false);
    const own = await report(
      await setup({
        consent: { version: 'v1' },
        widget: {
          locale: 'pl',
          texts: { pl: { 'consent.text': 'Nasz tekst.' } },
          disclosure: { privacyUrl: '/p' },
        },
      }),
    );
    expect(own?.checks.some((check) => check.status === 'warn')).toBe(false);
    expect((await report(await setup({ consent: undefined })))?.consentRecord).toBeUndefined();
  });
});
