import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { type Bot, type BotDefinition, createBot } from '../bot/define-bot';
import { AskdareError } from '../errors';
import type { ModelGateway, VectorStoreFile } from '../gateway';
import { knowledgeDocument } from '../knowledge/document';
import { fakeEmbedder } from '../knowledge/fake-embedder';
import { memoryKnowledgeIndex } from '../knowledge/memory-index';
import type { KnowledgeIndex } from '../knowledge/port';
import { adapterGateway } from '../model/adapter-gateway';
import { scriptedAdapter } from '../model/fake-adapter';
import { adapterOf, modelProvider } from '../model/model-provider';
import { evalInputs } from '../openai/eval-inputs';
import { type EvalFingerprint, FINGERPRINT } from '../protocol/eval';
import { defineTool, type LoadedTool, type Tool } from '../tools/define-tool';
import { httpTool } from '../tools/http-tool';
import type { ResolvedEvalOptions } from './eval';
import { evalFingerprints, KNOWLEDGE_TIMEOUT_MS } from './eval-fingerprint';

// Mutable, so a test can move core's version or the grader prompt's and see what changes.
const moved = vi.hoisted(() => ({ askdare: '0.9.0', grader: 1 }));
vi.mock('../package-version', () => ({
  get PACKAGE_VERSION() {
    return moved.askdare;
  },
}));
vi.mock('../protocol/eval', async (original) => ({
  ...(await original<typeof import('../protocol/eval')>()),
  get EVAL_GRADER_VERSION() {
    return moved.grader;
  },
}));

const BASE: BotDefinition = {
  id: 'support',
  model: 'test-model',
  instructions: ({ locale }) => (locale === 'pl' ? 'Pomagaj krótko.' : 'Help briefly.'),
};

const GRADER: ResolvedEvalOptions['grader'] = {
  model: 'grader-model',
  settings: { reasoningEffort: 'low' },
};

const lookup = (
  description = 'Looks up an order.',
  input: z.ZodObject = z.object({ orderId: z.string() }),
): Tool => defineTool({ name: 'order_status', description, input, execute: async () => 'shipped' });

const loaded = (parameters: Record<string, unknown>): LoadedTool => ({
  description: 'Finds a contact.',
  parameters: { type: 'object', ...parameters },
  strict: false,
  input: z.looseObject({}),
});

const remote = (load: Tool['load']): Tool =>
  defineTool({
    name: 'crm__find',
    description: 'Placeholder.',
    input: z.looseObject({}),
    execute: () => 'ok',
    kind: 'mcp',
    load,
  });

const file = (path: string, sha256: string, extra: Partial<VectorStoreFile> = {}) => ({
  fileId: `file-${path}`,
  status: 'completed',
  path,
  sha256,
  title: path,
  url: undefined,
  ...extra,
});

let storeFiles: VectorStoreFile[];
let listed: string[];
let errors: string[];

function gateway(overrides: Partial<ModelGateway> = {}): ModelGateway {
  return {
    deleteFiles: async () => {},
    transcribe: async () => ({ text: '', seconds: 0 }),
    uploadFile: async () => 'file-1',
    diagnose: async () => [],
    runTurn: async () => {
      throw new Error('No turn runs for a fingerprint.');
    },
    evalInputs,
    vectorStoreFiles: async ({ vectorStoreId }) => {
      listed.push(vectorStoreId);
      return storeFiles;
    },
    ...overrides,
  };
}

interface Options {
  readonly languages?: readonly string[];
  readonly gateway?: ModelGateway;
  readonly grader?: ResolvedEvalOptions['grader'];
}

async function fingerprintsOf(bot: Bot, options: Options = {}): Promise<EvalFingerprint[]> {
  const all = await evalFingerprints({
    bots: [{ bot, languages: options.languages ?? ['en'], gateway: options.gateway ?? gateway() }],
    grader: 'grader' in options ? options.grader : GRADER,
    signal: new AbortController().signal,
    report: () => {},
  });
  return [...(all.get(bot.id) ?? [])];
}

/** The `fingerprint` of the bot's own version in English. */
async function fingerprint(definition: Partial<BotDefinition> = {}): Promise<string | undefined> {
  return (await fingerprintsOf(createBot({ ...BASE, ...definition })))[0]?.fingerprint;
}

const sha256 = (text: string): string => createHash('sha256').update(text).digest('hex');

const doc = (path: string, text: string, title = path) =>
  knowledgeDocument({ path, sha256: sha256(`${title}\n${text}`), title, url: undefined, text });

beforeEach(() => {
  storeFiles = [file('pricing.md', 'a'.repeat(64)), file('support.md', 'b'.repeat(64))];
  listed = [];
  errors = [];
  vi.spyOn(console, 'error').mockImplementation((line: unknown) => {
    errors.push(String(line));
  });
});

afterEach(() => {
  moved.askdare = '0.9.0';
  moved.grader = 1;
  vi.restoreAllMocks();
});

describe('evalFingerprints', () => {
  it('answers the same values twice, one per version and language, the language as sent', async () => {
    const definition: BotDefinition = {
      ...BASE,
      version: 'v1',
      versions: { shorter: { instructions: 'Be very brief.' } },
    };
    const first = await fingerprintsOf(createBot(definition), { languages: ['en-us', 'pl'] });
    const second = await fingerprintsOf(createBot(definition), { languages: ['en-us', 'pl'] });
    expect(second).toEqual(first);
    expect(first.map(({ version, language }) => `${version}:${language}`)).toEqual([
      'v1:en-us',
      'v1:pl',
      'shorter:en-us',
      'shorter:pl',
    ]);
    for (const value of first) {
      expect(value.fingerprint).toMatch(FINGERPRINT);
      expect(value.graded).toMatch(FINGERPRINT);
      expect(value.graded).not.toBe(value.fingerprint);
    }
  });

  it('changes with the instructions for one language only', async () => {
    const before = await fingerprintsOf(createBot(BASE), { languages: ['en', 'pl'] });
    const after = await fingerprintsOf(
      createBot({
        ...BASE,
        instructions: ({ locale }) => (locale === 'pl' ? 'Pomagaj zwięźle.' : 'Help briefly.'),
      }),
      { languages: ['en', 'pl'] },
    );
    expect(after[0]?.fingerprint).toBe(before[0]?.fingerprint);
    expect(after[1]?.fingerprint).not.toBe(before[1]?.fingerprint);
  });

  it('changes with the version', async () => {
    const values = await fingerprintsOf(
      createBot({ ...BASE, versions: { shorter: { instructions: 'Be very brief.' } } }),
    );
    expect(values).toHaveLength(2);
    expect(values[0]?.fingerprint).not.toBe(values[1]?.fingerprint);
  });

  it("changes with a model adapter's ID and version (ADR-0047, decision 1)", async () => {
    const onAdapter = async (id: string, version: string): Promise<string | undefined> => {
      const checked = adapterOf(modelProvider(scriptedAdapter([], { id, version })));
      if (!checked) throw new Error('modelProvider() refused the adapter.');
      const { evalInputs: inputs } = adapterGateway(checked);
      if (!inputs) throw new Error('The adapter gateway has no evalInputs.');
      const values = await fingerprintsOf(createBot(BASE), {
        gateway: gateway({ evalInputs: inputs }),
      });
      return values[0]?.fingerprint;
    };
    const first = await onAdapter('acme', '1.0.0');
    expect(first).toBeDefined();
    expect(await onAdapter('acme', '1.0.0')).toBe(first);
    expect(await onAdapter('acme', '1.1.0')).not.toBe(first);
    expect(await onAdapter('other', '1.0.0')).not.toBe(first);
    expect(await fingerprint()).not.toBe(first);
  });

  it('changes with the model, a model setting and the limits', async () => {
    const base = await fingerprint();
    const changes = [
      await fingerprint({ model: 'other-model' }),
      await fingerprint({ model: { id: 'test-model', reasoning: { effort: 'low' } } }),
      await fingerprint({ model: { id: 'test-model', reasoning: { effort: 'high' } } }),
      await fingerprint({ limits: { maxSteps: 3 } }),
      await fingerprint({ limits: { maxOutputTokens: 512 } }),
      await fingerprint({ limits: { remoteCalls: { perTurn: 1 } } }),
    ];
    expect(new Set([base, ...changes]).size).toBe(changes.length + 1);
  });

  it('changes with a tool’s description or schema, and with a loaded tool’s schema', async () => {
    const base = await fingerprint({ tools: [lookup()] });
    expect(await fingerprint({ tools: [lookup()] })).toBe(base);
    expect(await fingerprint({ tools: [lookup('Finds an order.')] })).not.toBe(base);
    expect(
      await fingerprint({ tools: [lookup(undefined, z.object({ orderId: z.number() }))] }),
    ).not.toBe(base);

    const q = { properties: { q: { type: 'string' } } };
    const listedTool = await fingerprint({ tools: [remote(async () => loaded(q))] });
    expect(await fingerprint({ tools: [remote(async () => loaded(q))] })).toBe(listedTool);
    const other = { properties: { q: { type: 'string' }, limit: { type: 'integer' } } };
    expect(await fingerprint({ tools: [remote(async () => loaded(other))] })).not.toBe(listedTool);
  });

  it('changes with an httpTool’s URL', async () => {
    const tool = (url: string) =>
      httpTool({
        name: 'order_status',
        description: 'Looks up an order.',
        input: z.object({ orderId: z.string() }),
        url,
      });
    const base = await fingerprint({ tools: [tool('https://shop.example.com/orders/{orderId}')] });
    expect(await fingerprint({ tools: [tool('https://shop.example.com/orders/{orderId}')] })).toBe(
      base,
    );
    expect(
      await fingerprint({ tools: [tool('https://shop.example.com/v2/orders/{orderId}')] }),
    ).not.toBe(base);
  });

  it('changes with moderation', async () => {
    const base = await fingerprint();
    const moderated = await fingerprint({ moderation: { model: 'omni-moderation-latest' } });
    expect(moderated).not.toBe(base);
    expect(
      await fingerprint({ moderation: { model: 'omni-moderation-latest', check: 'both' } }),
    ).not.toBe(moderated);
  });

  it('changes with core’s version', async () => {
    const base = await fingerprint();
    moved.askdare = '0.9.1';
    expect(await fingerprint()).not.toBe(base);
  });

  it('changes with a vector store file’s hash or title, and leaves the store’s ID out', async () => {
    const knowledge = { vectorStoreId: 'vs_production' };
    const base = await fingerprint({ knowledge });
    expect(await fingerprint({ knowledge: { vectorStoreId: 'vs_ci' } })).toBe(base);
    storeFiles = [file('pricing.md', 'c'.repeat(64)), file('support.md', 'b'.repeat(64))];
    const rehashed = await fingerprint({ knowledge });
    expect(rehashed).not.toBe(base);
    storeFiles = [
      file('pricing.md', 'c'.repeat(64), { title: 'Prices' }),
      file('support.md', 'b'.repeat(64)),
    ];
    expect(await fingerprint({ knowledge })).not.toBe(rehashed);
  });

  it('lists a vector store once for the bots on it', async () => {
    const support = createBot({ ...BASE, knowledge: { vectorStoreId: 'vs_1' } });
    const sales = createBot({ ...BASE, id: 'sales', knowledge: { vectorStoreId: 'vs_1' } });
    const shared = gateway();
    const all = await evalFingerprints({
      bots: [
        { bot: support, languages: ['en'], gateway: shared },
        { bot: sales, languages: ['en'], gateway: shared },
      ],
      grader: GRADER,
      signal: new AbortController().signal,
      report: () => {},
    });
    expect(listed).toEqual(['vs_1']);
    expect(all.get('sales')).toEqual(all.get('support'));
  });

  it('changes with the index’s revision', async () => {
    const index = memoryKnowledgeIndex({ embedder: fakeEmbedder() });
    await index.sync([doc('pricing.md', 'The Team plan costs 12 euros.')]);
    const base = await fingerprint({ knowledge: { index } });
    expect(base).toMatch(FINGERPRINT);
    expect(await fingerprint({ knowledge: { index } })).toBe(base);
    await index.sync([doc('pricing.md', 'The Team plan costs 14 euros.')]);
    expect(await fingerprint({ knowledge: { index } })).not.toBe(base);
  });

  it('puts the grader in graded only', async () => {
    const bot = createBot(BASE);
    const [base] = await fingerprintsOf(bot);
    const graders: ResolvedEvalOptions['grader'][] = [
      { model: 'other-grader', settings: { reasoningEffort: 'low' } },
      { model: 'grader-model', settings: { reasoningEffort: 'high' } },
      undefined,
    ];
    const graded = new Set([base?.graded]);
    for (const grader of graders) {
      const [value] = await fingerprintsOf(bot, { grader });
      expect(value?.fingerprint).toBe(base?.fingerprint);
      graded.add(value?.graded);
    }
    moved.grader = 2;
    const [newPrompt] = await fingerprintsOf(bot);
    expect(newPrompt?.fingerprint).toBe(base?.fingerprint);
    graded.add(newPrompt?.graded);
    expect(graded.size).toBe(graders.length + 2);
  });

  it('changes with maxResults, web search and its limits, and toolResults', async () => {
    const index = memoryKnowledgeIndex({ embedder: fakeEmbedder() });
    await index.sync([doc('pricing.md', 'The Team plan costs 12 euros.')]);
    const pairs: [Partial<BotDefinition>, Partial<BotDefinition>][] = [
      [
        { knowledge: { vectorStoreId: 'vs_1' } },
        { knowledge: { vectorStoreId: 'vs_1', maxResults: 8 } },
      ],
      [{ knowledge: { index } }, { knowledge: { index, maxResults: 8 } }],
      [{}, { webSearch: { when: 'always' } }],
      [
        { webSearch: { when: 'always' } },
        { webSearch: { when: 'always', limits: { perBotPerDay: 10 } } },
      ],
      // Without tools, the rule for tool results isn't in the instructions.
      [{}, { toolResults: 'untrusted' }],
    ];
    for (const [before, after] of pairs) {
      expect(await fingerprint(after)).not.toBe(await fingerprint(before));
    }
  });

  it('reads a store’s files in any order, with their status and the files kb sync didn’t write', async () => {
    const knowledge = { vectorStoreId: 'vs_1' };
    const base = await fingerprint({ knowledge });
    storeFiles = [...storeFiles].reverse();
    expect(await fingerprint({ knowledge })).toBe(base);
    storeFiles = [
      file('pricing.md', 'a'.repeat(64), { status: 'in_progress' }),
      file('support.md', 'b'.repeat(64)),
    ];
    const pending = await fingerprint({ knowledge });
    expect(pending).not.toBe(base);
    const upload = {
      fileId: 'file-upload',
      status: 'completed',
      path: undefined,
      sha256: undefined,
      title: undefined,
      url: undefined,
    };
    storeFiles = [...storeFiles, upload];
    const unmanaged = await fingerprint({ knowledge });
    expect(unmanaged).not.toBe(pending);
    storeFiles = [...storeFiles.slice(0, 2), { ...upload, status: 'failed' }];
    expect(await fingerprint({ knowledge })).not.toBe(unmanaged);
  });

  it('hashes the instructions for the canonical locale, as a run sends them', async () => {
    const bot = createBot({ ...BASE, instructions: ({ locale }) => `Answer in ${locale}.` });
    const [lower, canonical] = await fingerprintsOf(bot, { languages: ['en-us', 'en-US'] });
    expect(lower?.language).toBe('en-us');
    expect(lower?.fingerprint).toBe(canonical?.fingerprint);
  });

  it('answers each language once, however often it was asked', async () => {
    const values = await fingerprintsOf(createBot(BASE), { languages: ['en', 'pl', 'en'] });
    expect(values.map(({ version, language }) => `${version}:${language}`)).toEqual([
      'default:en',
      'default:pl',
    ]);
  });

  it('passes a tool’s own load report on, as a turn does', async () => {
    const reports: AskdareError[] = [];
    const reporting = remote(async ({ report }) => {
      report(new Error(`The server lists a tool askdare can't use. ${'x'.repeat(400)}`));
      return loaded({ properties: { q: { type: 'string' } } });
    });
    const all = await evalFingerprints({
      bots: [
        { bot: createBot({ ...BASE, tools: [reporting] }), languages: ['en'], gateway: gateway() },
      ],
      grader: GRADER,
      signal: new AbortController().signal,
      report: (error) => reports.push(error),
    });
    expect(all.get('support')?.[0]?.fingerprint).toMatch(FINGERPRINT);
    expect(reports.map((error) => [error.code, error.message.length])).toEqual([
      ['internal_error', 300],
    ]);
    expect(reports[0]?.message).toMatch(/^The server lists a tool askdare can't use\. x+$/);
  });

  it('stops, logging nothing, when the CLI goes away during a knowledge listing', async () => {
    const cli = new AbortController();
    const leaving = gateway({
      vectorStoreFiles: ({ signal }) =>
        new Promise((_, reject) => {
          signal.addEventListener('abort', () => reject(signal.reason), { once: true });
          cli.abort();
        }),
    });
    const bot = createBot({ ...BASE, knowledge: { vectorStoreId: 'vs_1' } });
    await expect(
      evalFingerprints({
        bots: [{ bot, languages: ['en'], gateway: leaving }],
        grader: GRADER,
        signal: cli.signal,
        report: () => {},
      }),
    ).rejects.toThrow();
    // Nobody reads the answer: a listing cut short isn't a failure worth a log line.
    expect(errors).toEqual([]);
  });
});

describe('evalFingerprints, unknown', () => {
  const unknown = (values: readonly EvalFingerprint[]) =>
    values.map(
      (value) => `${value.version}:${value.language}:${value.fingerprint}:${value.graded}`,
    );

  it('without evalInputs on the gateway', async () => {
    const { evalInputs: _, ...without } = gateway();
    expect(unknown(await fingerprintsOf(createBot(BASE), { gateway: without }))).toEqual([
      'default:en:unknown:unknown',
    ]);
  });

  it('for a language whose instructions throw, or that is not a BCP 47 tag', async () => {
    const bot = createBot({
      ...BASE,
      instructions: ({ locale }) => {
        if (locale === 'de') throw new TypeError('No German texts.');
        return 'Help.';
      },
    });
    const values = await fingerprintsOf(bot, { languages: ['en', 'de', 'not a tag!'] });
    expect(values[0]?.fingerprint).toMatch(FINGERPRINT);
    expect(unknown(values.slice(1))).toEqual([
      'default:de:unknown:unknown',
      'default:not a tag!:unknown:unknown',
    ]);
    expect(errors).toEqual([
      '[askdare] eval fingerprint of bot "support": the instructions of version "default" threw for language "de" (TypeError). Its cases will run.',
    ]);
  });

  it('for every value of a bot whose loaded tool sat out', async () => {
    const bot = createBot({
      ...BASE,
      versions: { shorter: { instructions: 'Be very brief.' } },
      tools: [lookup(), remote(async () => undefined)],
    });
    expect(unknown(await fingerprintsOf(bot))).toEqual([
      'default:en:unknown:unknown',
      'shorter:en:unknown:unknown',
    ]);
    const failing = createBot({
      ...BASE,
      tools: [
        remote(async () => {
          throw new Error('The MCP server is down.');
        }),
      ],
    });
    expect(unknown(await fingerprintsOf(failing))).toEqual(['default:en:unknown:unknown']);
  });

  /** What a failure logs: the bot and the error's class, once per bot. */
  const line = (what: string): string =>
    `[askdare] eval fingerprint of bot "support": ${what}. Its cases will run.`;
  const timedOut = (): AbortSignal =>
    AbortSignal.abort(new DOMException('The operation timed out.', 'TimeoutError'));

  it('when the vector store can’t be listed: no listing, a failure or a timeout', async () => {
    const bot = createBot({
      ...BASE,
      versions: { shorter: { instructions: 'Be very brief.' } },
      knowledge: { vectorStoreId: 'vs_1' },
    });
    const languages = ['en', 'pl'];
    const none = ['default:en', 'default:pl', 'shorter:en', 'shorter:pl'].map(
      (key) => `${key}:unknown:unknown`,
    );
    const { vectorStoreFiles: _, ...without } = gateway();
    expect(unknown(await fingerprintsOf(bot, { gateway: without, languages }))).toEqual(none);

    const connection = Object.assign(new Error('connect ECONNREFUSED https://internal.example'), {
      name: 'APIConnectionError',
    });
    // The OpenAI SDK's errors are all named Error: the code says more.
    const generic = new Error('502 Bad gateway at https://internal.example');
    const failures = [
      gateway({
        vectorStoreFiles: async () => {
          throw new AskdareError('upstream_error', { cause: connection });
        },
      }),
      gateway({
        vectorStoreFiles: async () => {
          throw new AskdareError('upstream_error', { cause: generic });
        },
      }),
      gateway({ vectorStoreFiles: () => Promise.reject('down') }),
    ];
    for (const failing of failures) {
      expect(unknown(await fingerprintsOf(bot, { gateway: failing, languages }))).toEqual(none);
    }

    const timeout = vi.spyOn(AbortSignal, 'timeout').mockImplementation(timedOut);
    const slow = gateway({ vectorStoreFiles: () => new Promise(() => {}) });
    expect(unknown(await fingerprintsOf(bot, { gateway: slow, languages }))).toEqual(none);
    expect(timeout).toHaveBeenCalledWith(KNOWLEDGE_TIMEOUT_MS);
    expect(KNOWLEDGE_TIMEOUT_MS).toBe(30_000);

    expect(errors).toEqual([
      line('this provider path can’t list its vector store'),
      line('the knowledge listing failed (APIConnectionError)'),
      line('the knowledge listing failed (upstream_error)'),
      line('the knowledge listing failed (string)'),
      line('the knowledge listing failed (TimeoutError)'),
    ]);
  });

  it('when the index has no revision, answers none, fails or times out', async () => {
    const synced = memoryKnowledgeIndex({ embedder: fakeEmbedder() });
    await synced.sync([doc('pricing.md', 'The Team plan costs 12 euros.')]);
    const { revision: _, ...withoutRevision } = synced;
    const indexes: KnowledgeIndex[] = [
      withoutRevision,
      memoryKnowledgeIndex({ embedder: fakeEmbedder() }),
      {
        ...synced,
        revision: async () => {
          throw new Error('The database is down.');
        },
      },
    ];
    for (const index of indexes) {
      const bot = createBot({ ...BASE, knowledge: { index } });
      expect(unknown(await fingerprintsOf(bot))).toEqual(['default:en:unknown:unknown']);
    }

    const timeout = vi.spyOn(AbortSignal, 'timeout').mockImplementation(timedOut);
    const hanging = { ...synced, revision: () => new Promise<string>(() => {}) };
    const bot = createBot({ ...BASE, knowledge: { index: hanging } });
    expect(unknown(await fingerprintsOf(bot))).toEqual(['default:en:unknown:unknown']);
    expect(timeout).toHaveBeenCalledWith(KNOWLEDGE_TIMEOUT_MS);

    expect(errors).toEqual([
      line('its knowledge index has no revision()'),
      line('its knowledge index has no revision yet'),
      line('the knowledge revision failed (Error)'),
      line('the knowledge revision failed (TimeoutError)'),
    ]);
  });
});
