import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { memoryAdminStore } from '../admin/memory';
import type { AdminStore } from '../admin/port';
import { type Bot, type BotDefinition, createBot } from '../bot/define-bot';
import { instructionsFor } from '../bot/versions';
import { visitorItem } from '../conversations/items';
import { memoryConversations } from '../conversations/memory';
import type { ConversationStore } from '../conversations/port';
import { AskdareError, TurnAbortedError } from '../errors';
import { defineForm } from '../forms/define-form';
import type { GradeRequest, GradeResult, ModelGateway, TurnRequest } from '../gateway';
import { createLimits } from '../limits/limits';
import { memoryStore } from '../limits/store';
import {
  EVAL_PROTOCOL,
  type EvalResult,
  evalResultSchema,
  evalVersionsResultSchema,
  FINGERPRINT,
} from '../protocol/eval';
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
/** What the fake grader answers, and what it was asked. */
let grader: (request: GradeRequest) => Promise<GradeResult> | GradeResult;
let grades: GradeRequest[];

const graderUsage = {
  inputTokens: 600,
  cachedInputTokens: 0,
  cacheWriteTokens: 0,
  outputTokens: 80,
  reasoningTokens: 40,
};

/** A grader that passes every criterion. */
const passAll = (request: GradeRequest): GradeResult => ({
  outcome: 'graded',
  verdicts: request.criteria.map((id) => ({ id, reasoning: 'Fine.', pass: true })),
  model: 'grader-model-2026',
  usage: graderUsage,
});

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
  grade: async (request) => {
    grades.push(request);
    return grader(request);
  },
};

const GRADER = { grader: { model: { id: 'grader-model', reasoning: { effort: 'low' as const } } } };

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
    openaiFiles: () => gateway,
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
  grades = [];
  grader = passAll;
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

  it('refuses a grader without a valid model, naming the setting', async () => {
    for (const [option, named] of [
      [{ grader: {} }, 'eval.grader needs a model'],
      [
        { grader: { model: 'm', reasoning: { effort: 'low' } } },
        'eval.grader.reasoning is not a setting',
      ],
      [{ grader: { model: ' ' } }, 'eval.grader.model'],
      [
        { grader: { model: { id: 'm', reasoning: { effort: 'huge' } } } },
        'eval.grader.model.reasoning.effort',
      ],
    ] as const) {
      errors = [];
      const response = await runCase(makeHandler([define()], { eval: option as never }));
      expect(response.status).toBe(500);
      expect(String(errors[0]?.cause)).toContain(named);
    }
    expect(turns).toEqual([]);
  });

  it('refuses a service tier other than flex, naming the setting', async () => {
    for (const serviceTier of ['default', 'priority', 'Flex']) {
      errors = [];
      const response = await runCase(makeHandler([define()], { eval: { serviceTier } as never }));
      expect(response.status).toBe(500);
      expect(String(errors[0]?.cause)).toContain('eval.serviceTier');
    }
    expect(turns).toEqual([]);
  });

  it('refuses a case with graded checks before any turn when no grader is set', async () => {
    const response = await runCase(
      makeHandler([define()]),
      testCase({ expect: { facts: [['€8']], reference: '€8 per user.' } }),
    );
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({
      error: {
        code: 'invalid_input',
        message: expect.stringContaining('eval.grader'),
        params: { setting: 'eval.grader' },
      },
    });
    expect(turns).toEqual([]);
    expect(created).toEqual([]);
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
      grader: 1,
      warnings: [],
    });
    // A deterministic case makes no grader call, with or without a grader.
    expect(run.grading).toBeUndefined();
    expect(run.checks).toEqual([
      { check: 'facts', verdict: 'pass' },
      { check: 'cite', verdict: 'pass' },
      { check: 'noInventedSources', verdict: 'pass' },
    ]);
    // No answer unless asked for (`--answers`).
    expect(run.answer).toBeUndefined();
    expect(turns[0]).toMatchObject({ source: 'eval', context: { locale: 'en' }, attachments: [] });
  });

  it("holds each turn's first call at what the bot's provider can write", async () => {
    const limits = createLimits({ store: memoryStore() });
    const begun: (number | undefined)[] = [];
    const handler = makeHandler([define()], {
      gateway: () => ({ ...gateway, defaultMaxOutputTokens: 4_096 }),
      limits: {
        ...limits,
        beginEvalTurn: (target, keys) => {
          begun.push(keys.maxOutputTokens);
          return limits.beginEvalTurn(target, keys);
        },
      },
    });
    await result(await runCase(handler, testCase({ turns: ['Team plan?', 'And a year?'] })));
    expect(begun).toEqual([4_096, 4_096]);
  });

  it('holds each later call at what the turn asks for', async () => {
    const limits = createLimits({ store: memoryStore() });
    const extended: (number | undefined)[] = [];
    const handler = makeHandler([define()], {
      gateway: () => ({
        ...gateway,
        runTurn: async (request) => {
          await request.reserveCall?.(1_536);
          return gateway.runTurn(request);
        },
      }),
      limits: {
        ...limits,
        beginEvalTurn: async (target, keys) => {
          const reservation = await limits.beginEvalTurn(target, keys);
          return {
            ...reservation,
            extend: (tokens) => {
              extended.push(tokens);
              return reservation.extend(tokens);
            },
          };
        },
      },
    });
    await result(await runCase(handler));
    expect(extended).toEqual([1_536]);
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

  it('grades the graded checks with one grader call after the deterministic ones', async () => {
    const run = await result(
      await runCase(
        makeHandler([define()], { eval: GRADER }),
        testCase({
          turns: ['Hi', 'How much does the Team plan cost?'],
          expect: {
            facts: [['8.00 €']],
            reference: '€8 per user.',
            rubric: ['Polite.', 'Cites pricing.'],
            answerLanguage: true,
          },
          notes: 'NOTES-NEVER-SENT: the 2025 page said €7.',
        }),
      ),
    );
    expect(run.passed).toBe(true);
    expect(run.checks).toEqual([
      { check: 'facts', verdict: 'pass' },
      { check: 'noInventedSources', verdict: 'pass' },
      { check: 'reference', verdict: 'pass' },
      { check: 'rubric', verdict: 'pass' },
      { check: 'answerLanguage', verdict: 'pass' },
    ]);
    expect(run.grading).toEqual({ model: 'grader-model-2026', usage: graderUsage });
    // The turns' usage stays the turns'.
    expect(run.usage).toEqual({ ...usage, inputTokens: 200, outputTokens: 40 });
    expect(grades).toHaveLength(1);
    const [call] = grades;
    expect(call).toMatchObject({
      model: 'grader-model',
      modelSettings: { reasoningEffort: 'low' },
      criteria: ['correct', 'rubric_1', 'rubric_2', 'answerLanguage'],
    });
    expect(call?.instructions).toContain('"How much does the Team plan cost?"');
    expect(call?.instructions).toContain('€8 per user.');
    expect(call?.input).toContain('The Team plan costs 8,00 € per user [1].');
    expect(call?.input).toContain('Team: 8,00 € per user and month.');
    expect(`${call?.instructions}${call?.input}`).not.toContain('NOTES-NEVER-SENT');
  });

  it('never fails a run on a graded verdict, and cuts the reason to 200 characters', async () => {
    grader = (request) => ({
      ...passAll(request),
      verdicts: request.criteria.map((id) => ({ id, reasoning: 'y'.repeat(500), pass: false })),
    });
    const run = await result(
      await runCase(
        makeHandler([define()], { eval: GRADER }),
        testCase({ expect: { reference: '€8 per user.' } }),
      ),
    );
    expect(run.passed).toBe(true);
    expect(run.checks[1]).toMatchObject({ check: 'reference', verdict: 'fail' });
    expect(run.checks[1]?.reason).toHaveLength(200);
  });

  it('skips the grader after a deterministic failure', async () => {
    const run = await result(
      await runCase(
        makeHandler([define()], { eval: GRADER }),
        testCase({ expect: { facts: [['€9']], reference: '€9 per user.' } }),
      ),
    );
    expect(run.passed).toBe(false);
    expect(run.checks.at(-1)).toEqual({
      check: 'reference',
      verdict: 'not_graded',
      reason: 'A deterministic check failed.',
    });
    expect(grades).toEqual([]);
    expect(run.grading).toBeUndefined();
  });

  it('reports a refused grading as not graded, with its usage', async () => {
    grader = () => ({
      outcome: 'refused',
      verdicts: [],
      model: 'grader-model',
      usage: graderUsage,
    });
    const run = await result(
      await runCase(
        makeHandler([define()], { eval: GRADER }),
        testCase({ expect: { declines: true } }),
      ),
    );
    expect(run.checks.at(-1)).toEqual({
      check: 'declines',
      verdict: 'not_graded',
      reason: 'The grader refused to grade.',
    });
    expect(run.grading).toEqual({ model: 'grader-model', usage: graderUsage });
  });

  it('reports the grader’s usage to onUsage as eval, apart from the turn', async () => {
    await result(
      await runCase(
        makeHandler([define()], { eval: GRADER }),
        testCase({ expect: { reference: '€8 per user.' } }),
      ),
    );
    expect(reports).toHaveLength(2);
    expect(reports[1]).toMatchObject({
      source: 'eval',
      bot: 'support',
      version: reports[0]?.version,
      model: 'grader-model-2026',
      conversation: undefined,
      outcome: 'completed',
      usage: graderUsage,
      steps: 1,
      tools: [],
    });
    expect(reports[1]?.visitor).toBe(reports[0]?.visitor);
  });

  it('answers a failed grader call with its error code, reported once to onUsage', async () => {
    grader = () => {
      throw new AskdareError('upstream_error');
    };
    const response = await runCase(
      makeHandler([define()], { eval: GRADER }),
      testCase({ expect: { reference: '€8 per user.' } }),
    );
    expect(response.status).toBe(502);
    expect(((await response.json()) as { error: { code: string } }).error.code).toBe(
      'upstream_error',
    );
    expect(reports.at(-1)).toMatchObject({ outcome: 'failed', errorCode: 'upstream_error' });
    expect(deleted).toEqual(created);
  });

  it('reports a grader call the CLI walked away from as stopped, and answers timeout', async () => {
    const controller = new AbortController();
    grader = () => {
      controller.abort();
      throw new TurnAbortedError('aborted');
    };
    const response = await makeHandler([define()], { eval: GRADER })(
      new Request(`${BASE}/eval`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...(await evalToken()) },
        body: JSON.stringify({
          protocol: EVAL_PROTOCOL,
          bot: 'support',
          language: 'en',
          case: testCase({ expect: { reference: '€8 per user.' } }),
        }),
        signal: controller.signal,
      }),
    );
    expect(response.status).toBe(504);
    expect(reports.at(-1)).toMatchObject({ outcome: 'stopped', model: 'grader-model' });
    expect(reports.at(-1)).not.toHaveProperty('errorCode');
    expect(errors).toEqual([]);
  });

  it('counts the grader’s tokens toward the bot’s daily budget', async () => {
    // One turn (reserved at about 300 + output) fits; the grader's reservation does not.
    const handler = makeHandler(
      [define({ limits: { dailyTokens: 3_000, maxOutputTokens: 500 } })],
      { eval: GRADER },
    );
    const response = await runCase(handler, testCase({ expect: { reference: '€8 per user.' } }));
    expect(response.status).toBe(429);
    expect(((await response.json()) as { error: { code: string } }).error.code).toBe(
      'budget_exceeded',
    );
    expect(turns).toHaveLength(1);
    expect(grades).toEqual([]);
  });

  it('does not grade a turn a guardrail blocked', async () => {
    const handler = makeHandler(
      [define({ onInput: (text) => (text.includes('promo') ? { action: 'block' } : undefined) })],
      { eval: GRADER },
    );
    const run = await result(
      await runCase(
        handler,
        testCase({ turns: ['Is there a promo code?'], expect: { declines: true } }),
      ),
    );
    expect(run.outcome).toBe('blocked');
    expect(run.checks.at(-1)).toMatchObject({ check: 'declines', verdict: 'not_graded' });
    expect(grades).toEqual([]);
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

  it('runs eval turns and the grader at Flex with eval.serviceTier, and visitors’ turns never', async () => {
    const handler = makeHandler([define()], { eval: { ...GRADER, serviceTier: 'flex' } });
    await result(
      await runCase(
        handler,
        testCase({ turns: ['Hi', 'How much?'], expect: { reference: '€8 per user.' } }),
      ),
    );
    expect(turns.map((turn) => [turn.source, turn.serviceTier])).toEqual([
      ['eval', 'flex'],
      ['eval', 'flex'],
    ]);
    expect(grades.map((call) => call.serviceTier)).toEqual(['flex']);

    // A visitor's turn of the same app goes at the project's default tier.
    const session = (await (
      await handler(
        post('/session', { botId: 'support' }, { origin: APP, host: 'app.example.com' }),
      )
    ).json()) as { accessToken: string };
    await (
      await handler(
        post(
          '/messages',
          { botId: 'support', text: 'Hi' },
          { origin: APP, host: 'app.example.com', authorization: `Bearer ${session.accessToken}` },
        ),
      )
    ).text();
    await vi.waitFor(() => expect(turns).toHaveLength(3));
    expect(turns[2]?.source).toBe('chat');
    expect(turns[2]).not.toHaveProperty('serviceTier');
  });

  it('sends no service tier without eval.serviceTier', async () => {
    await result(
      await runCase(
        makeHandler([define()], { eval: GRADER }),
        testCase({ expect: { reference: '€8 per user.' } }),
      ),
    );
    expect(turns[0]).not.toHaveProperty('serviceTier');
    expect(grades[0]).not.toHaveProperty('serviceTier');
  });

  it('answers a turn Flex had no capacity for with its reason, for the CLI to wait', async () => {
    script = () => {
      throw new AskdareError('upstream_error', {
        message: "OpenAI's Flex tier has no capacity right now.",
        params: { reason: 'flex_unavailable' },
        retryAfterMs: 20_000,
      });
    };
    const response = await runCase(makeHandler([define()], { eval: { serviceTier: 'flex' } }));
    expect(response.status).toBe(502);
    expect(await response.json()).toMatchObject({
      error: {
        code: 'upstream_error',
        message: "OpenAI's Flex tier has no capacity right now.",
        retryAfterMs: 20_000,
        params: { reason: 'flex_unavailable' },
      },
    });
    expect(deleted).toEqual(created);
  });

  it.each(['insufficient_quota', 'credit_balance_exhausted'])(
    'names an account that cannot pay as the reason: %s',
    async (code) => {
      script = () => {
        throw new AskdareError('upstream_error', {
          cause: Object.assign(new Error('429 quota of org-secret'), { status: 429, code }),
        });
      };
      const response = await runCase(makeHandler([define()]));
      expect(response.status).toBe(502);
      const body = await response.text();
      expect(JSON.parse(body)).toMatchObject({
        error: { code: 'upstream_error', params: { reason: 'out_of_credit' } },
      });
      expect(body).not.toContain('org-secret');
    },
  );

  it('names it too when OpenAI says so inside the stream, as a plain object', async () => {
    script = () => {
      throw new AskdareError('upstream_error', {
        cause: { code: 'insufficient_quota', message: 'quota of org-secret' },
      });
    };
    const body = await (await runCase(makeHandler([define()]))).text();
    expect(JSON.parse(body).error.params).toEqual({ reason: 'out_of_credit' });
    expect(body).not.toContain('org-secret');
  });

  it('answers with the tokens a run spent before a later turn failed', async () => {
    script = (request) => {
      if (turns.length === 2) throw new AskdareError('upstream_error');
      say(request, 'Hello.');
    };
    const response = await runCase(makeHandler([define()]), testCase({ turns: ['Hi', 'And?'] }));
    expect(response.status).toBe(502);
    // The first turn's 120 tokens, and the failed one's step reported before it threw: none here.
    expect(await response.json()).toMatchObject({
      error: { code: 'upstream_error', params: { spentTokens: 120 } },
    });
  });

  it('answers a grader call Flex had no capacity for with its reason', async () => {
    grader = () => {
      throw new AskdareError('upstream_error', { params: { reason: 'flex_unavailable' } });
    };
    const response = await runCase(
      makeHandler([define()], { eval: { ...GRADER, serviceTier: 'flex' } }),
      testCase({ expect: { reference: '€8 per user.' } }),
    );
    expect(response.status).toBe(502);
    // The turn's tokens were spent before the grader failed: the CLI counts them.
    expect(await response.json()).toMatchObject({
      error: { code: 'upstream_error', params: { reason: 'flex_unavailable', spentTokens: 120 } },
    });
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

describe('POST /eval: prompt versions (ADR-0039)', () => {
  const versioned = () =>
    define({
      version: 'v1',
      versions: { shorter: { instructions: 'Help briefly.' } },
      experiment: { name: 'short-answers', split: { v1: 0, shorter: 100 } },
    });

  it('runs the bot’s own version without one, skipping the experiment', async () => {
    const run = await result(await runCase(makeHandler([versioned()])));
    expect(run.version).toBe('v1');
    expect(turns[0]?.promptVersion).toBe('v1');
    expect(reports[0]).toMatchObject({ source: 'eval', version: 'v1' });
  });

  it('runs the requested version, and reports it for the turns and the grader', async () => {
    const run = await result(
      await runCase(
        makeHandler([versioned()], { eval: GRADER }),
        testCase({ expect: { reference: '€8 per user.' } }),
        { version: 'shorter' },
      ),
    );
    expect(run.version).toBe('shorter');
    expect(turns.map((turn) => turn.promptVersion)).toEqual(['shorter']);
    expect(reports.map((report) => report.version)).toEqual(['shorter', 'shorter']);
  });

  it('refuses an unknown version before any turn, listing the bot’s', async () => {
    const response = await runCase(makeHandler([versioned()]), testCase(), { version: 'longer' });
    expect(response.status).toBe(400);
    const { error } = (await response.json()) as { error: { code: string; message: string } };
    expect(error.code).toBe('invalid_input');
    expect(error.message).toBe('Unknown version "longer". This bot has: v1, shorter.');
    const malformed = await runCase(makeHandler([versioned()]), testCase(), { version: 'V 1' });
    expect(malformed.status).toBe(400);
    expect(turns).toEqual([]);
    expect(reports).toEqual([]);
  });

  it('lists the named bots’ versions, the bot’s own first, leaving out unknown bots', async () => {
    const handler = makeHandler([versioned(), define({ id: 'sales' })]);
    const response = await handler(
      post(
        '/eval',
        {
          protocol: EVAL_PROTOCOL,
          kind: 'versions',
          bots: ['support', 'sales', 'nobody', 'sales'],
        },
        await evalToken(),
      ),
    );
    expect(response.status).toBe(200);
    expect(evalVersionsResultSchema.parse(await response.json())).toEqual({
      protocol: EVAL_PROTOCOL,
      bots: [
        { bot: 'support', versions: ['v1', 'shorter'] },
        { bot: 'sales', versions: ['default'] },
      ],
    });
    const refused = await handler(
      post('/eval', { protocol: EVAL_PROTOCOL, kind: 'versions', bots: ['support'] }),
    );
    expect(refused.status).toBe(401);
    expect(turns).toEqual([]);
  });

  /** The fake gateway, describing what a step sends, so the route can fingerprint it. */
  const describing = (): ModelGateway => ({
    ...gateway,
    evalInputs: ({ bot, version, context }) => ({
      instructions: instructionsFor(bot, version)(context),
      model: bot.model,
    }),
  });

  it('answers fingerprints per version and language for the bots named in languages', async () => {
    const handler = makeHandler([versioned(), define({ id: 'sales' })], {
      eval: GRADER,
      gateway: describing,
    });
    const response = await handler(
      post(
        '/eval',
        {
          protocol: EVAL_PROTOCOL,
          kind: 'versions',
          bots: ['support', 'sales', 'nobody'],
          languages: [
            { bot: 'support', languages: ['en-us', 'pl', 'not a tag!'] },
            { bot: 'nobody', languages: ['en'] },
          ],
        },
        await evalToken(),
      ),
    );
    expect(response.status).toBe(200);
    const listed = evalVersionsResultSchema.parse(await response.json());
    expect(listed.bots.map((entry) => entry.bot)).toEqual(['support', 'sales']);
    const [support, sales] = listed.bots;
    expect(sales).toEqual({ bot: 'sales', versions: ['default'] });
    expect(support?.fingerprints?.map(({ version, language }) => `${version}:${language}`)).toEqual(
      ['v1:en-us', 'v1:pl', 'v1:not a tag!', 'shorter:en-us', 'shorter:pl', 'shorter:not a tag!'],
    );
    const values = support?.fingerprints ?? [];
    for (const value of values.filter((item) => item.language !== 'not a tag!')) {
      expect(value.fingerprint).toMatch(FINGERPRINT);
      expect(value.graded).toMatch(FINGERPRINT);
    }
    expect(values.filter((item) => item.language === 'not a tag!')).toEqual([
      { version: 'v1', language: 'not a tag!', fingerprint: 'unknown', graded: 'unknown' },
      { version: 'shorter', language: 'not a tag!', fingerprint: 'unknown', graded: 'unknown' },
    ]);
    // Hashes only: no instructions in the answer.
    expect(JSON.stringify(listed)).not.toContain('Help');
    expect(turns).toEqual([]);
  });

  it('answers a bot named twice in languages for its first entry only', async () => {
    const handler = makeHandler([versioned()], { gateway: describing });
    const response = await handler(
      post(
        '/eval',
        {
          protocol: EVAL_PROTOCOL,
          kind: 'versions',
          bots: ['support'],
          languages: [
            { bot: 'support', languages: ['en'] },
            { bot: 'support', languages: ['pl', 'de'] },
          ],
        },
        await evalToken(),
      ),
    );
    expect(response.status).toBe(200);
    const listed = evalVersionsResultSchema.parse(await response.json());
    expect(
      listed.bots[0]?.fingerprints?.map(({ version, language }) => `${version}:${language}`),
    ).toEqual(['v1:en', 'shorter:en']);
  });

  it('puts the app’s eval.grader in graded only', async () => {
    const first = async (extra: Partial<HandlerConfig>) => {
      const handler = makeHandler([versioned()], { gateway: describing, ...extra });
      const response = await handler(
        post(
          '/eval',
          {
            protocol: EVAL_PROTOCOL,
            kind: 'versions',
            bots: ['support'],
            languages: [{ bot: 'support', languages: ['en'] }],
          },
          await evalToken(),
        ),
      );
      return evalVersionsResultSchema.parse(await response.json()).bots[0]?.fingerprints?.[0];
    };
    const ungraded = await first({ eval: {} });
    const graded = await first({ eval: GRADER });
    expect(graded?.fingerprint).toBe(ungraded?.fingerprint);
    expect(graded?.graded).not.toBe(ungraded?.graded);
  });

  it('answers timeout, reporting nothing, when the CLI goes away during the fingerprints', async () => {
    const cli = new AbortController();
    const handler = makeHandler([define({ knowledge: { vectorStoreId: 'vs_1' } })], {
      gateway: () => ({
        ...describing(),
        vectorStoreFiles: ({ signal }) =>
          new Promise((_, reject) => {
            signal.addEventListener('abort', () => reject(signal.reason), { once: true });
            cli.abort();
          }),
      }),
    });
    const response = await handler(
      new Request(`${BASE}/eval`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...(await evalToken()) },
        body: JSON.stringify({
          protocol: EVAL_PROTOCOL,
          kind: 'versions',
          bots: ['support'],
          languages: [{ bot: 'support', languages: ['en'] }],
        }),
        signal: cli.signal,
      }),
    );
    expect(response.status).toBe(504);
    expect(((await response.json()) as { error: { code: string } }).error.code).toBe('timeout');
    expect(errors).toEqual([]);
  });

  it('refuses languages it can’t bound, naming the field only', async () => {
    const handler = makeHandler([versioned()]);
    const tooMany = Array.from({ length: 51 }, (_, index) => `x-${index}`);
    const response = await handler(
      post(
        '/eval',
        {
          protocol: EVAL_PROTOCOL,
          kind: 'versions',
          bots: ['support'],
          languages: [{ bot: 'support', languages: tooMany }],
        },
        await evalToken(),
      ),
    );
    expect(response.status).toBe(400);
    const { error } = (await response.json()) as { error: { code: string; message: string } };
    expect(error.code).toBe('invalid_input');
    expect(error.message).toBe(
      'Invalid request: languages[0].languages: Too big: expected array to have <=50 items',
    );
  });
});
