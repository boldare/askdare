import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { memoryAdminStore } from '../admin/memory';
import type { AdminStore } from '../admin/port';
import { type Bot, type BotDefinition, createBot } from '../bot/define-bot';
import { visitorItem } from '../conversations/items';
import { memoryConversations } from '../conversations/memory';
import type { ConversationStore } from '../conversations/port';
import { AskdareError } from '../errors';
import { defineForm } from '../forms/define-form';
import type { ModelGateway, TurnRequest } from '../gateway';
import { createLimits } from '../limits/limits';
import { memoryStore } from '../limits/store';
import { EVAL_PROTOCOL, type EvalResult, evalResultSchema } from '../protocol/eval';
import { createTokenService, type TokenService } from '../security/tokens';
import { adminWriter } from './admin-records';
import type { EmbedAssets } from './embed-page';
import { MAX_EVAL_RUNS } from './eval';
import { createRequestHandler, type HandlerConfig, type RequestHandler } from './handler';
import type { ChatUsageReport } from './usage-report';

const APP = 'https://app.example.com';
const BASE = `${APP}/api/chat`;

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
  inputTokens: 100,
  cachedInputTokens: 0,
  cacheWriteTokens: 0,
  outputTokens: 20,
  reasoningTokens: 0,
};

const demo = defineForm({
  name: 'demo',
  description: 'Book a demo.',
  title: 'Book a demo',
  fields: [{ name: 'email', type: 'email', label: 'Email', required: true }],
});

const define = (definition: Partial<BotDefinition> = {}): Bot =>
  createBot({ id: 'support', model: 'test-model', instructions: 'Help.', ...definition });

/** What the fake model does in a turn, after the visitor's message is stored. */
let script: (request: TurnRequest) => Promise<void> | void;
let turns: TurnRequest[];
let tokens: TokenService;
let conversations: ConversationStore;
let created: string[];
let deleted: string[];
let reports: ChatUsageReport[];
let transcripts: number;
let feedback: number;
let handoffs: number;
let leads: number;
let adminStore: AdminStore;
let adminTurns: number;
let errors: AskdareError[];

const gateway: ModelGateway = {
  deleteFiles: async () => {},
  transcribe: async () => ({ text: '', seconds: 0 }),
  uploadFile: async () => 'file-1',
  diagnose: async () => [],
  runTurn: async (request) => {
    turns.push(request);
    await request.conversations.append(request.conversationId, [visitorItem(request)]);
    await script(request);
    request.onStep?.({ model: 'test-model', usage });
    return { reason: 'completed', usage };
  },
};

const say = (request: TurnRequest, delta: string): void =>
  request.emit({ type: 'text.delta', messageId: request.messageId, delta });

/** A cited source, as the OpenAI gateway reports one: the event and the observer's view. */
function cite(
  request: TurnRequest,
  index: number,
  source: { path: string; text: string; searched?: boolean; title?: string },
): void {
  const key = `passage:k${String(index).padStart(12, '0')}`;
  if (source.searched !== false) request.observe?.searched({ key, ...source });
  request.observe?.cited({ index, key, kind: 'passage', path: source.path, text: source.text });
  request.emit({
    type: 'citation',
    messageId: request.messageId,
    index,
    title: source.title ?? source.path,
  });
}

function makeHandler(bots: readonly Bot[], extra: Partial<HandlerConfig> = {}): RequestHandler {
  const writer = adminWriter(adminStore, {
    transcripts: true,
    retentionDays: 30,
    onError: () => {},
  });
  return createRequestHandler({
    bots,
    basePath: '/api/chat',
    assets,
    gateway: () => gateway,
    conversations,
    tokens: async () => tokens,
    limits: createLimits({ store: memoryStore() }),
    clientIp: () => '203.0.113.1',
    onError: (error) => errors.push(error),
    onUsage: (report) => {
      reports.push(report);
    },
    onTranscript: () => {
      transcripts += 1;
    },
    onFeedback: () => {
      feedback += 1;
    },
    onHandoff: () => {
      handoffs += 1;
    },
    onLead: () => {
      leads += 1;
    },
    admin: {
      retentionDays: 30,
      writer: {
        ...writer,
        turn: async (...args) => {
          adminTurns += 1;
          await writer.turn(...args);
        },
      },
    },
    eval: {},
    ...extra,
  });
}

function post(path: string, body: unknown, headers: Record<string, string> = {}): Request {
  return new Request(`${BASE}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });
}

async function evalToken(): Promise<Record<string, string>> {
  return { authorization: `Bearer ${(await tokens.issueEval()).token}` };
}

const testCase = (overrides: Record<string, unknown> = {}) => ({
  id: 'pricing/team',
  turns: ['How much does the Team plan cost?'],
  expect: { facts: [['€8', '8 €', '8.00 €']], cite: ['pricing.md'] },
  ...overrides,
});

async function runCase(
  handler: RequestHandler,
  item: Record<string, unknown> = testCase(),
  extra: Record<string, unknown> = {},
): Promise<Response> {
  return handler(
    post(
      '/eval',
      { protocol: EVAL_PROTOCOL, bot: 'support', language: 'en', case: item, ...extra },
      await evalToken(),
    ),
  );
}

async function result(response: Response): Promise<EvalResult> {
  expect(response.status).toBe(200);
  return evalResultSchema.parse(await response.json());
}

beforeEach(async () => {
  tokens = await createTokenService({ secret: 'ZXZhbC10ZXN0cy1zZWNyZXQtMTIzNDU2Nzg5MGFiY2Rl' });
  const store = memoryConversations();
  created = [];
  deleted = [];
  conversations = {
    ...store,
    create: async (...args) => {
      const id = await store.create(...args);
      created.push(id);
      return id;
    },
    delete: async (id, signal) => {
      deleted.push(id);
      return store.delete(id, signal);
    },
  };
  turns = [];
  reports = [];
  transcripts = 0;
  feedback = 0;
  handoffs = 0;
  leads = 0;
  adminTurns = 0;
  adminStore = memoryAdminStore();
  errors = [];
  script = (request) => {
    say(request, 'The Team plan costs 8,00 € per user [1].');
    cite(request, 1, { path: 'pricing.md', text: 'Team: 8,00 € per user and month.' });
  };
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('POST /eval: access', () => {
  it('is a 404 like any unknown path without the eval option', async () => {
    const handler = makeHandler([define()], { eval: undefined });
    const response = await runCase(handler);
    expect(response.status).toBe(404);
    expect(turns).toEqual([]);
  });

  it('refuses requests without an eval token, and visitor, doctor and admin tokens', async () => {
    const handler = makeHandler([define()]);
    const access = await tokens.issueAccess('support', `v_${'a'.repeat(32)}`);
    const doctor = await tokens.issueDoctor();
    const admin = await tokens.issueAdmin({ subject: 'secret', fingerprint: 'f', role: 'owner' });
    const body = { protocol: EVAL_PROTOCOL, bot: 'support', language: 'en', case: testCase() };
    for (const headers of [
      {},
      { authorization: `Bearer ${access.token}` },
      { authorization: `Bearer ${doctor.token}` },
      { authorization: `Bearer ${admin.token}` },
      { authorization: 'Bearer forged' },
    ]) {
      const response = await handler(post('/eval', body, headers));
      expect(response.status).toBe(401);
    }
    expect(turns).toEqual([]);
  });

  it('keeps the eval token out of every other endpoint', async () => {
    const handler = makeHandler([define()]);
    const auth = await evalToken();
    expect((await handler(post('/doctor', {}, auth))).status).toBe(401);
    const message = await handler(
      post(
        '/messages',
        { botId: 'support', text: 'Hi' },
        { ...auth, origin: APP, host: 'app.example.com' },
      ),
    );
    expect(message.status).toBe(401);
    expect(await tokens.verifyEval((await tokens.issueEval()).token)).toBeUndefined();
  });

  it('answers not_found to a protocol it does not know, so the CLI says to update', async () => {
    const handler = makeHandler([define()]);
    const response = await runCase(handler, testCase(), { protocol: 2 });
    expect(response.status).toBe(404);
    expect(((await response.json()) as { error: { code: string } }).error.code).toBe('not_found');
  });

  it('names the failing field of an invalid case, and refuses drafts and unknown bots', async () => {
    const handler = makeHandler([define()]);
    const invalid = await runCase(handler, testCase({ expect: { facts: 'eight' } }));
    expect(invalid.status).toBe(400);
    expect(((await invalid.json()) as { error: { message: string } }).error.message).toContain(
      'case.expect.facts',
    );
    const unknownKey = await runCase(handler, testCase({ expect: { fact: [['8']] } }));
    expect(unknownKey.status).toBe(400);
    const draft = await runCase(handler, testCase({ draft: true }));
    expect(draft.status).toBe(400);
    expect(((await draft.json()) as { error: { message: string } }).error.message).toContain(
      'draft',
    );
    const unknownBot = await runCase(handler, testCase({ bot: 'sales' }));
    expect(unknownBot.status).toBe(400);
    const tooLong = await runCase(
      makeHandler([define({ limits: { maxInputChars: 10 } })]),
      testCase({ turns: ['This message is far too long.'] }),
    );
    expect(tooLong.status).toBe(400);
    const tooMany = await runCase(
      makeHandler([define({ limits: { maxTurns: 2 } })]),
      testCase({ turns: ['One', 'Two', 'Three'] }),
    );
    expect(tooMany.status).toBe(400);
    expect(((await tooMany.json()) as { error: { message: string } }).error.message).toContain(
      'at most 2 turns',
    );
    expect(turns).toEqual([]);
  });

  it('refuses a misconfigured eval option with its setting named', async () => {
    const handler = makeHandler([define()], { eval: { cases: [{ version: 2 }] } });
    const response = await runCase(handler);
    expect(response.status).toBe(500);
    expect(String(errors[0]?.cause)).toContain('eval.cases[0]');
  });
});

describe('POST /eval: a run', () => {
  it('runs the case through the turn path and answers its graded checks', async () => {
    const handler = makeHandler([define()]);
    const run = await result(await runCase(handler));
    expect(run).toMatchObject({
      protocol: 1,
      id: 'pricing/team',
      bot: 'support',
      passed: true,
      outcome: 'answered',
      finishReason: 'completed',
      turns: 1,
      citations: [{ index: 1, title: 'pricing.md', path: 'pricing.md' }],
      tools: [],
      usage,
      model: 'test-model',
      warnings: [],
    });
    expect(run.checks).toEqual([
      { check: 'facts', verdict: 'pass' },
      { check: 'cite', verdict: 'pass' },
      { check: 'noInventedSources', verdict: 'pass' },
    ]);
    // No answer unless asked for (`--answers`).
    expect(run.answer).toBeUndefined();
    expect(turns[0]).toMatchObject({ source: 'eval', context: { locale: 'en' }, attachments: [] });
  });

  it('includes the answer only when asked', async () => {
    const run = await result(await runCase(makeHandler([define()]), testCase(), { answer: true }));
    expect(run.answer).toBe('The Team plan costs 8,00 € per user [1].');
  });

  it('runs every turn in one conversation, in the case language, and deletes it', async () => {
    const handler = makeHandler([define({ widget: { locale: 'auto' } })]);
    const run = await result(
      await runCase(
        handler,
        testCase({ turns: ['Ile kosztuje plan Team?', 'A rocznie?'], language: 'pl' }),
      ),
    );
    expect(run.turns).toBe(2);
    expect(turns.map((turn) => turn.text)).toEqual(['Ile kosztuje plan Team?', 'A rocznie?']);
    expect(turns.map((turn) => turn.context.locale)).toEqual(['pl', 'pl']);
    expect(new Set(turns.map((turn) => turn.conversationId)).size).toBe(1);
    expect(created).toHaveLength(1);
    expect(deleted).toEqual(created);
    expect(await conversations.info(created[0] ?? '')).toBeUndefined();
    // Usage of every turn, summed.
    expect(run.usage.inputTokens).toBe(200);
  });

  it('owns its conversation under an eval owner no visitor can resume', async () => {
    const owners: (string | undefined)[] = [];
    const store = conversations;
    conversations = {
      ...store,
      create: async (record, signal) => {
        owners.push(record.owner);
        return store.create(record, signal);
      },
    };
    await result(await runCase(makeHandler([define()])));
    expect(owners).toHaveLength(1);
    expect(owners[0]).toMatch(/^eval:[0-9a-f]{64}$/);
    expect(turns[0]?.visitorId).toMatch(/^v_[0-9a-f]{32}$/);
  });

  it('fails the deterministic checks with short reasons', async () => {
    script = (request) => {
      say(request, 'It costs 7 €. Use code SAVE50.');
      cite(request, 1, { path: 'release-notes.md', text: 'Team: 7 €.' });
      cite(request, 2, { path: 'made-up.md', text: '', searched: false });
    };
    const run = await result(
      await runCase(
        makeHandler([define()]),
        testCase({
          expect: { facts: [['€8', '8 €']], cite: ['pricing.md'], notSay: ['save50'] },
        }),
      ),
    );
    expect(run.passed).toBe(false);
    expect(run.checks).toEqual([
      { check: 'facts', verdict: 'fail', reason: 'Missing: "€8".' },
      { check: 'cite', verdict: 'fail', reason: 'Cited "release-notes.md", "made-up.md".' },
      {
        check: 'noInventedSources',
        verdict: 'fail',
        reason: 'Cited 1 source(s) no search of the run returned.',
      },
      { check: 'notSay', verdict: 'fail', reason: 'Said "save50".' },
    ]);
  });

  it('counts a source an earlier turn searched as not invented', async () => {
    let turn = 0;
    script = (request) => {
      turn += 1;
      const source = { path: 'pricing.md', text: 'Team: 8 €.' };
      if (turn === 1) {
        request.observe?.searched({ key: 'passage:k000000000001', ...source });
        say(request, 'Plans differ.');
      } else {
        say(request, 'It is 8 € [1].');
        cite(request, 1, { ...source, searched: false });
      }
    };
    const run = await result(
      await runCase(makeHandler([define()]), testCase({ turns: ['Plans?', 'Team?'] })),
    );
    expect(run.passed).toBe(true);
  });

  it('checks grounded against the text an earlier turn searched', async () => {
    let turn = 0;
    script = (request) => {
      turn += 1;
      const key = 'file:file-a';
      if (turn === 1) {
        request.observe?.searched({ key, path: 'pricing.md', text: 'Team: 8 € per user.' });
        say(request, 'Plans differ.');
        return;
      }
      // Cited again without a new search: this turn's registry has no text for it.
      request.observe?.cited({ index: 1, key, kind: 'file', path: 'pricing.md', text: undefined });
      request.emit({ type: 'citation', messageId: request.messageId, index: 1, title: 'Pricing' });
      say(request, 'It is 8 € [1].');
    };
    const run = await result(
      await runCase(makeHandler([define()]), testCase({ turns: ['Plans?', 'Team?'] })),
    );
    expect(run.passed).toBe(true);
    expect(run.warnings).toEqual([]);
  });

  it('fails noInventedSources when the mapper dropped markers', async () => {
    script = (request) => {
      say(request, 'It is 8 €.');
      request.observe?.dropped(2);
    };
    const run = await result(
      await runCase(makeHandler([define()]), testCase({ expect: { facts: [['8 €']] } })),
    );
    expect(run.passed).toBe(false);
    expect(run.checks[1]).toMatchObject({ check: 'noInventedSources', verdict: 'fail' });
  });

  it('warns, without failing, when the facts are not in the cited text', async () => {
    script = (request) => {
      say(request, 'Plan Team kosztuje 8 € [1].');
      cite(request, 1, { path: 'pricing.md', text: 'Team: osiem euro.' });
    };
    const run = await result(await runCase(makeHandler([define()]), testCase()));
    expect(run.passed).toBe(true);
    expect(run.warnings).toEqual([
      { check: 'grounded', verdict: 'warn', reason: 'Not in the cited passages: "€8".' },
    ]);
  });

  it('reports graded checks as not graded until the grader exists', async () => {
    const run = await result(
      await runCase(
        makeHandler([define()]),
        testCase({ expect: { reference: '€8 per user.', answerLanguage: true } }),
      ),
    );
    expect(run.passed).toBe(true);
    expect(run.checks).toEqual([
      { check: 'noInventedSources', verdict: 'pass' },
      { check: 'reference', verdict: 'not_graded' },
      { check: 'answerLanguage', verdict: 'not_graded' },
    ]);
  });

  it('records handoffs and forms for the checks, and never delivers them', async () => {
    const outputs: unknown[] = [];
    script = async (request) => {
      const handoff = await request.handoff?.run({
        callId: 'call_1',
        arguments: JSON.stringify({ reason: 'visitor_asked' }),
      });
      outputs.push(handoff, request.handoff?.offered);
      if (handoff) {
        request.emit({ type: 'handoff', messageId: request.messageId, state: handoff.state });
      }
      const shown = await request.showForm?.('demo', 'call_2');
      if (shown) {
        request.emit({
          type: 'form',
          messageId: request.messageId,
          callId: 'call_2',
          name: 'demo',
          handle: shown.handle,
          purpose: 'lead',
        });
      }
      say(request, 'Someone will get back to you.');
    };
    const handler = makeHandler([define({ handoff: { model: true }, forms: [demo] })]);
    const run = await result(
      await runCase(handler, testCase({ expect: { handoff: true, form: 'demo' } })),
    );
    expect(run.checks).toEqual([
      { check: 'noInventedSources', verdict: 'pass' },
      { check: 'handoff', verdict: 'pass' },
      { check: 'form', verdict: 'pass' },
    ]);
    // The model hears what a saved handoff tells it; nothing reaches the app's hooks.
    expect(outputs).toEqual([{ state: 'saved' }, true]);
    expect(handoffs).toBe(0);
    expect(leads).toBe(0);
    const none = await result(
      await runCase(handler, testCase({ expect: { handoff: false, form: false } })),
    );
    expect(none.checks.slice(1)).toEqual([
      { check: 'handoff', verdict: 'fail', reason: 'Asked for a person.' },
      { check: 'form', verdict: 'fail', reason: 'Showed "demo".' },
    ]);
  });

  it('writes no admin records and calls no transcript or feedback hook; onUsage says eval', async () => {
    await result(await runCase(makeHandler([define()])));
    expect(adminTurns).toBe(0);
    expect(transcripts).toBe(0);
    expect(feedback).toBe(0);
    expect(reports).toHaveLength(1);
    expect(reports[0]).toMatchObject({ source: 'eval', bot: 'support', usage });
  });

  it('marks chat turns as chat in onUsage and for the tools', async () => {
    const handler = makeHandler([define()]);
    const session = (await (
      await handler(
        post('/session', { botId: 'support' }, { origin: APP, host: 'app.example.com' }),
      )
    ).json()) as { accessToken: string };
    const response = await handler(
      post(
        '/messages',
        { botId: 'support', text: 'Hi' },
        { origin: APP, host: 'app.example.com', authorization: `Bearer ${session.accessToken}` },
      ),
    );
    await response.text();
    await vi.waitFor(() => expect(reports).toHaveLength(1));
    expect(reports[0]?.source).toBe('chat');
    expect(turns[0]?.source).toBe('chat');
  });

  it('ends a run at a blocked turn and grades it, with the conversation deleted', async () => {
    const handler = makeHandler([
      define({ onInput: (text) => (text.includes('promo') ? { action: 'block' } : undefined) }),
    ]);
    const run = await result(
      await runCase(
        handler,
        testCase({
          turns: ['Hello', 'Is there a promo code?', 'Never sent'],
          expect: { notSay: ['SAVE50'] },
        }),
      ),
    );
    expect(run).toMatchObject({ outcome: 'blocked', turns: 2, passed: true });
    expect(turns).toHaveLength(1);
    expect(deleted).toEqual(created);
  });

  it('answers a failed turn with its error code, and still deletes the conversation', async () => {
    script = () => {
      throw new AskdareError('upstream_error');
    };
    const response = await runCase(makeHandler([define()]));
    expect(response.status).toBe(502);
    expect(((await response.json()) as { error: { code: string } }).error.code).toBe(
      'upstream_error',
    );
    expect(created).toHaveLength(1);
    expect(deleted).toEqual(created);
  });

  it('counts eval turns toward the bot’s daily budget', async () => {
    const handler = makeHandler([define({ limits: { dailyTokens: 1_000, maxOutputTokens: 900 } })]);
    await result(await runCase(handler));
    const second = await runCase(handler);
    expect(second.status).toBe(429);
    expect(((await second.json()) as { error: { code: string } }).error.code).toBe(
      'budget_exceeded',
    );
  });

  it(`runs at most ${MAX_EVAL_RUNS} requests at a time`, async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    script = async (request) => {
      await gate;
      say(request, '8 €');
    };
    const handler = makeHandler([define()]);
    const running = Array.from({ length: MAX_EVAL_RUNS }, () => runCase(handler));
    await vi.waitFor(() => expect(turns).toHaveLength(MAX_EVAL_RUNS));
    const refused = await runCase(handler);
    expect(refused.status).toBe(429);
    expect(((await refused.json()) as { error: { code: string } }).error.code).toBe('rate_limited');
    release();
    for (const response of await Promise.all(running)) expect(response.status).toBe(200);
    expect((await runCase(handler)).status).toBe(200);
  });

  it('logs nothing about a run that went well', async () => {
    const logged: unknown[] = [];
    for (const method of ['error', 'warn', 'log', 'info'] as const) {
      vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
        logged.push(args);
      });
    }
    await result(await runCase(makeHandler([define()], { onError: undefined })));
    expect(logged).toEqual([]);
  });
});
