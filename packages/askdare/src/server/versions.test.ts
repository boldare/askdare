/**
 * Prompt versions through the chat routes (ADR-0039, decision 2): a new conversation is assigned
 * a version once, by visitor; it keeps that version, sealed in its grants, across turns, sign-in
 * and a change of the split; every report names it; the client can neither choose nor see it.
 */
import { SignJWT } from 'jose';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { memoryAdminStore } from '../admin/memory';
import { type BotDefinition, createBot } from '../bot/define-bot';
import type { ConversationOwner } from '../conversations/port';
import { fakeConversations } from '../conversations/testing/fake-store';
import type { ModelGateway, TurnRequest } from '../gateway';
import type { ChatHandoffReport } from '../handoff/report';
import { createLimits } from '../limits/limits';
import { memoryStore } from '../limits/store';
import type { ProtocolEvent } from '../protocol/events';
import { decodeEvent, SseParser } from '../protocol/sse';
import { createIdentityVerifier } from '../security/identity';
import { createTokenService, type TokenService } from '../security/tokens';
import { adminWriter } from './admin-records';
import type { EmbedAssets } from './embed-page';
import type { ChatFeedbackReport } from './feedback-report';
import { createRequestHandler, type RequestHandler } from './handler';
import type { ChatTranscriptReport } from './transcript-report';
import type { ChatUsageReport } from './usage-report';

const APP = 'https://app.example.com';
const BASE = `${APP}/api/chat`;
const IDENTITY_SECRET = 'dmVyc2lvbnMtaWRlbnRpdHktc2VjcmV0LTEyMzQ1Njc4OTA';
const identityVerifier = createIdentityVerifier({ secret: IDENTITY_SECRET });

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

const usage = {
  inputTokens: 1,
  cachedInputTokens: 0,
  cacheWriteTokens: 0,
  outputTokens: 1,
  reasoningTokens: 0,
};

/** The bot as one deploy defines it; tests redeploy it with another split or fewer versions. */
const supportBot = (changes: Partial<BotDefinition> = {}) =>
  createBot({
    id: 'support',
    model: 'test-model',
    instructions: 'Own.',
    version: 'v1',
    versions: { shorter: { instructions: 'Shorter.' } },
    experiment: { name: 'shorter-answers', split: { v1: 0, shorter: 100 } },
    handoff: true,
    ...changes,
  });

let tokens: TokenService;
const turns: TurnRequest[] = [];
const usageReports: ChatUsageReport[] = [];
const transcripts: ChatTranscriptReport[] = [];
const feedbacks: ChatFeedbackReport[] = [];
const handoffs: ChatHandoffReport[] = [];
/** One conversation store across deploys, as a database would be. */
const owners = new Map<string, ConversationOwner>();
let conversationCount = 0;
const conversations = fakeConversations({ owners, id: () => `conv_${++conversationCount}` });
let answerCount = 0;
const admin = memoryAdminStore();

const gateway: ModelGateway = {
  deleteFiles: async () => {},
  transcribe: async () => ({ text: '', seconds: 0 }),
  uploadFile: async () => 'file-1',
  diagnose: async () => [],
  runTurn: async (request) => {
    turns.push(request);
    request.emit({ type: 'text.delta', messageId: request.messageId, delta: 'Hi.' });
    return { reason: 'completed', usage, answerItemId: `msg_${++answerCount}` };
  },
};

/** A deploy of the app with this definition of the bot. */
const deploy = (changes: Partial<BotDefinition> = {}): RequestHandler =>
  createRequestHandler({
    openaiFiles: () => gateway,
    bots: [supportBot(changes)],
    basePath: '/api/chat',
    assets,
    gateway: () => gateway,
    conversations,
    tokens: async () => tokens,
    limits: createLimits({ store: memoryStore() }),
    clientIp: () => 'test',
    onError: () => {},
    identity: () => identityVerifier,
    onUsage: (report) => {
      usageReports.push(report);
    },
    onTranscript: (report) => {
      transcripts.push(report);
    },
    onFeedback: (report) => {
      feedbacks.push(report);
    },
    onHandoff: (report) => {
      handoffs.push(report);
    },
    admin: {
      writer: adminWriter(admin, { transcripts: false, retentionDays: 30, onError: () => {} }),
      retentionDays: 30,
    },
    waitUntil: (work) => {
      pending.push(work);
    },
  });

const pending: Promise<unknown>[] = [];
/** Waits for the reports, which arrive after the stream. */
const settle = async (): Promise<void> => {
  while (pending.length > 0) await Promise.all(pending.splice(0));
};

beforeAll(async () => {
  tokens = await createTokenService({ secret: 'dmVyc2lvbnMtdGVzdHMtc2VjcmV0LTEyMzQ1Njc4OTBhYg' });
});

afterEach(() => {
  turns.length = 0;
  usageReports.length = 0;
  transcripts.length = 0;
  feedbacks.length = 0;
  handoffs.length = 0;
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

const signed = (sub: string): Promise<string> =>
  new SignJWT({})
    .setProtectedHeader({ alg: 'HS256' })
    .setSubject(sub)
    .setAudience('support')
    .setIssuedAt()
    .setExpirationTime('10m')
    .sign(new TextEncoder().encode(IDENTITY_SECRET));

async function session(
  handler: RequestHandler,
  body: Record<string, unknown> = {},
): Promise<{ accessToken: string; resumeToken?: string }> {
  const response = await handler(post('/session', { botId: 'support', ...body }));
  expect(response.status).toBe(200);
  return (await response.json()) as { accessToken: string; resumeToken?: string };
}

/** One turn; resolves to its events and raw stream, and the handles it ended with. */
async function turn(
  handler: RequestHandler,
  accessToken: string,
  body: Record<string, unknown> = {},
): Promise<{ events: ProtocolEvent[]; raw: string; resumeToken: string; feedback?: string }> {
  const response = await handler(
    post(
      '/messages',
      { botId: 'support', text: 'Hello', ...body },
      { authorization: `Bearer ${accessToken}` },
    ),
  );
  expect(response.status).toBe(200);
  const raw = await response.text();
  const events: ProtocolEvent[] = [];
  for (const frame of new SseParser().push(raw)) {
    const result = decodeEvent(frame);
    if (result.ok) events.push(result.event);
  }
  await settle();
  const created = events.find((event) => event.type === 'conversation.created');
  const end = events.find((event) => event.type === 'message.end');
  const resumeToken =
    (end?.type === 'message.end' ? end.resumeToken : undefined) ??
    (created?.type === 'conversation.created' ? created.resumeToken : undefined) ??
    (body['resumeToken'] as string | undefined);
  if (!resumeToken) throw new Error('the turn gave no handle');
  const feedback = end?.type === 'message.end' ? end.feedback?.handle : undefined;
  return { events, raw, resumeToken, ...(feedback ? { feedback } : {}) };
}

describe('prompt versions through the chat (ADR-0039)', () => {
  it('assigns a new conversation its version, and keeps it across turns and a split change', async () => {
    const before = deploy();
    const { accessToken } = await session(before);
    const first = await turn(before, accessToken);
    expect(turns.at(-1)?.promptVersion).toBe('shorter');

    // The split moves everyone to v1: the conversation stays on its version, new ones don't.
    const after = deploy({
      experiment: { name: 'shorter-answers', split: { v1: 100, shorter: 0 } },
    });
    const second = await turn(after, accessToken, { resumeToken: first.resumeToken });
    expect(turns.at(-1)?.promptVersion).toBe('shorter');
    expect((await tokens.verifyResume(second.resumeToken, 'support')).version).toBe('shorter');
    await turn(after, accessToken);
    expect(turns.at(-1)?.promptVersion).toBe('v1');

    // The experiment is switched off: the same holds.
    const off = deploy({ experiment: undefined });
    await turn(off, accessToken, { resumeToken: second.resumeToken });
    expect(turns.at(-1)?.promptVersion).toBe('shorter');
    await turn(off, accessToken);
    expect(turns.at(-1)?.promptVersion).toBe('v1');

    expect(usageReports.map((report) => report.version)).toEqual([
      'shorter',
      'shorter',
      'v1',
      'shorter',
      'v1',
    ]);
    expect(transcripts.map((report) => report.version)).toEqual([
      'shorter',
      'shorter',
      'v1',
      'shorter',
      'v1',
    ]);
  });

  it('keeps the version when a visitor signs in and the conversation is adopted', async () => {
    const handler = deploy();
    const anonymous = await session(handler);
    const first = await turn(handler, anonymous.accessToken);
    // Another split by then: a re-bucketed visitor would land on v1.
    const later = deploy({
      experiment: { name: 'shorter-answers', split: { v1: 100, shorter: 0 } },
    });
    const signedIn = await session(later, {
      accessToken: anonymous.accessToken,
      resumeToken: first.resumeToken,
      identityToken: await signed('ada'),
    });
    expect(signedIn.resumeToken).toBeDefined();
    const adopted = await tokens.verifyResume(signedIn.resumeToken ?? '', 'support');
    expect(adopted).toMatchObject({ version: 'shorter', identityKey: expect.any(String) });
    await turn(later, signedIn.accessToken, { resumeToken: signedIn.resumeToken });
    expect(turns.at(-1)?.promptVersion).toBe('shorter');
  });

  it("reads a handle without a version as the bot's own", async () => {
    const handler = deploy();
    const { accessToken } = await session(handler);
    const first = await turn(handler, accessToken);
    const grant = await tokens.verifyResume(first.resumeToken, 'support');
    const { version: _version, ...unversioned } = grant;
    const old = await tokens.issueResume('support', unversioned);
    await turn(handler, accessToken, { resumeToken: old.token });
    expect(turns.at(-1)?.promptVersion).toBe('v1');
    expect(usageReports.at(-1)?.version).toBe('v1');
  });

  it("runs a removed version's conversations on the bot's own instructions, reported by name, warning once", async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const handler = deploy();
    const { accessToken } = await session(handler);
    const first = await turn(handler, accessToken);
    const removed = deploy({ id: 'support', versions: undefined, experiment: undefined });
    const second = await turn(removed, accessToken, { resumeToken: first.resumeToken });
    await turn(removed, accessToken, { resumeToken: second.resumeToken });
    expect(turns.slice(-2).map((request) => request.promptVersion)).toEqual(['shorter', 'shorter']);
    expect(usageReports.slice(-2).map((report) => report.version)).toEqual(['shorter', 'shorter']);
    const warnings = warn.mock.calls.filter(([message]) =>
      /no version "shorter"/.test(String(message)),
    );
    expect(warnings).toHaveLength(1);
  });

  it('lets the client neither choose nor see the version', async () => {
    const handler = deploy({
      experiment: { name: 'shorter-answers', split: { v1: 100, shorter: 0 } },
    });
    const { accessToken } = await session(handler);
    // A version in the request is not the client's to give: it is refused or ignored.
    const response = await handler(
      post(
        '/messages',
        { botId: 'support', text: 'Hello', version: 'shorter' },
        { authorization: `Bearer ${accessToken}` },
      ),
    );
    if (response.status === 200) {
      await response.text();
      await settle();
      expect(turns.at(-1)?.promptVersion).toBe('v1');
    } else {
      expect(response.status).toBe(400);
    }
    const { raw, resumeToken } = await turn(handler, accessToken);
    expect(raw).not.toMatch(/\bv1\b/);
    expect(raw).not.toContain('shorter');
    // An altered handle is refused, not read as another version.
    const parts = resumeToken.split('.');
    const ciphertext = parts[3] ?? '';
    parts[3] = `${ciphertext[0] === 'A' ? 'B' : 'A'}${ciphertext.slice(1)}`;
    const altered = await handler(
      post(
        '/messages',
        { botId: 'support', text: 'Hello', resumeToken: parts.join('.') },
        { authorization: `Bearer ${accessToken}` },
      ),
    );
    expect(altered.status).toBe(404);
  });

  it('names the version in the rating, the handoff and the admin records', async () => {
    const handler = deploy();
    const { accessToken } = await session(handler);
    const first = await turn(handler, accessToken);
    expect(first.feedback).toBeDefined();
    const rated = await handler(
      post(
        '/feedback',
        { botId: 'support', feedback: first.feedback, rating: 'down' },
        { authorization: `Bearer ${accessToken}` },
      ),
    );
    expect(rated.status).toBe(204);
    const handedOff = await handler(
      post(
        '/handoff',
        { botId: 'support', resumeToken: first.resumeToken },
        { authorization: `Bearer ${accessToken}` },
      ),
    );
    expect(handedOff.status).toBe(200);
    await settle();
    expect(feedbacks.at(-1)?.version).toBe('shorter');
    expect(handoffs.at(-1)?.version).toBe('shorter');

    const day = new Date().toISOString().slice(0, 10);
    const { turns: dayTurns, bots } = await admin.days({
      from: day,
      to: day,
      bot: 'support',
      version: 'shorter',
    });
    expect(dayTurns.every((row) => row.version === 'shorter')).toBe(true);
    expect(dayTurns.reduce((sum, row) => sum + row.turns, 0)).toBeGreaterThan(0);
    const shorter = bots.find((row) => row.version === 'shorter');
    expect(shorter?.down).toBeGreaterThan(0);
    expect(shorter?.handoffs.sent).toBeGreaterThan(0);
    const ratings = await admin.ratings({
      from: day,
      to: day,
      bot: 'support',
      version: 'shorter',
      limit: 100,
    });
    expect(ratings.items.length).toBeGreaterThan(0);
  });
});
