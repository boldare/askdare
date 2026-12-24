/**
 * Spike S6b: askdare's turn through the `openai` SDK against Open Responses endpoints.
 *
 *   pnpm install --ignore-workspace
 *   pnpm probe:openrouter | pnpm probe:helpingio     the runs of task 0.9-x2 (ADR-0042)
 *   pnpm start <endpoint,…|all> [experiment…]        anything else
 *   pnpm start <endpoint,…> --plan                   what would run and what is left; sends nothing
 *
 * Reads keys from .env, never prints them. Results go to results-<provider>.json, redacted streams
 * to fixtures/<provider>/, the spend to spend-<provider>.json (guard.ts stops before the cap).
 * results.json and the files directly in fixtures/ are the November 2026 run and stay as they were.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import OpenAI, { APIError } from 'openai';
import type { ResponseInputItem, ResponseStreamEvent } from 'openai/resources/responses/responses';
import { createGuard, type Guard } from './guard.ts';
import {
  add,
  type BotConfig,
  botTools,
  type Endpoint as TurnEndpoint,
  INSTRUCTIONS,
  LAST_STEP_RULE,
  listUsd,
  mapError,
  type Price,
  type ProtocolEvent,
  responseTools,
  runStep,
  runTurn,
  type StepRecord,
  SUGGEST_REPLIES,
  type TokenUsage,
  ZERO,
} from './turn.ts';

// Model IDs and URLs live in this spike only. Prices per 1M tokens, checked 2026-12-22:
// https://openrouter.ai/api/v1/models, https://helping.io/models, and for the OpenAI baseline
// https://developers.openai.com/api/docs/pricing (2026-11-23, as in S5b).
const HAIKU: Price = {
  input: 0.1,
  cached: 0.01,
  write: 0.125,
  output: 0.5,
  long: { above: 100_000, input: 0.5, cached: 0.05, write: 0.625, output: 2.5 },
};
const SONNET: Price = { input: 2, cached: 0.1, write: 2.5, output: 10 };
const TERRA: Price = {
  input: 1,
  cached: 0.05,
  write: 1.25,
  output: 5,
  long: { above: 272_000, input: 2, cached: 0.1, write: 2.5, output: 7.5 },
};
/** Open-weight models: the price depends on who serves them, so these are upper bounds. */
const GLM: Price = { input: 0.6, cached: 0.6, write: 0.6, output: 4.4 };
const OSS: Price = { input: 0.15, cached: 0.15, write: 0.15, output: 0.6 };
/** Local Ollama. */
const FREE: Price = { input: 0, cached: 0, write: 0, output: 0 };

interface Endpoint extends TurnEndpoint {
  provider: string;
  guard: Guard;
}

function key(name: string): string | undefined {
  const value = process.env[name];
  return value && value.length > 0 ? value : undefined;
}

/** Where results go. The self-test points it at a temporary folder, with its mock's URL. */
const OUT = key('PROBE_OUT_DIR') ?? '.';
const mockUrl = key('PROBE_MOCK_URL');
if (mockUrl && OUT === '.') throw new Error('PROBE_MOCK_URL needs PROBE_OUT_DIR: mock answers are not results.');

interface Provider {
  baseURL?: string;
  /** Undefined: no key is needed. */
  keyName?: string;
  headers?: Record<string, string>;
  minIntervalMs?: number;
  prices: Record<string, Price>;
}
const PROVIDERS: Record<string, Provider> = {
  openrouter: {
    baseURL: 'https://openrouter.ai/api/v1',
    keyName: 'OPENROUTER_API_KEY',
    // Adds `openrouter_metadata` with the provider that served the request.
    headers: { 'X-OpenRouter-Metadata': 'enabled' },
    prices: {
      'anthropic/claude-haiku-5.5': HAIKU,
      'anthropic/claude-sonnet-5.6': SONNET,
      'z-ai/glm-5.3': GLM,
      'openai/gpt-6.1-terra': TERRA,
      'openai/gpt-oss-120b': OSS,
    },
  },
  helpingio: {
    baseURL: 'https://api.helping.io/stateless/v1',
    keyName: 'HELPINGIO_API_KEY',
    // Memory across conversations is on by default there; askdare never wants it.
    headers: { 'helpingio-memory': 'off' },
    // 20 requests a minute per safety_identifier (https://docs.helping.io, rate limits, 2026-12-22).
    minIntervalMs: 3_200,
    prices: { 'anthropic/claude-haiku-5-5': HAIKU, 'openai/gpt-6.1-terra': TERRA },
  },
  huggingface: {
    baseURL: 'https://router.huggingface.co/v1',
    keyName: 'HF_TOKEN',
    prices: { 'openai/gpt-oss-120b': OSS },
  },
  ollama: { baseURL: process.env['OLLAMA_BASE_URL'] ?? 'http://localhost:11434/v1', prices: { [process.env['OLLAMA_MODEL'] ?? 'qwen3:4b']: FREE } },
  openai: { keyName: 'OPENAI_API_KEY', prices: { 'gpt-6.1-terra': TERRA } },
};

const guards = new Map<string, Guard>();
function guardOf(name: string): Guard {
  let guard = guards.get(name);
  if (!guard) {
    const provider = PROVIDERS[name]!;
    guard = createGuard({
      provider: name,
      file: join(OUT, `spend-${name}.json`),
      prices: provider.prices,
      minIntervalMs: mockUrl ? 0 : (provider.minIntervalMs ?? 0),
    });
    guards.set(name, guard);
  }
  return guard;
}

/** What ADR-0042 proposes askdare sends to OpenRouter by default. */
const STRICT_ROUTING = { provider: { zdr: true, data_collection: 'deny' } } as const;
/** Automatic prompt caching for Anthropic models on OpenRouter. */
const CACHE = { cache_control: { type: 'ephemeral' } } as const;

const ENDPOINTS: Record<string, { provider: string; model: string; extra?: Record<string, unknown> }> = {
  'or-haiku': { provider: 'openrouter', model: 'anthropic/claude-haiku-5.5', extra: { ...STRICT_ROUTING, ...CACHE } },
  'or-sonnet': { provider: 'openrouter', model: 'anthropic/claude-sonnet-5.6', extra: { ...STRICT_ROUTING, ...CACHE } },
  'or-glm': { provider: 'openrouter', model: 'z-ai/glm-5.3', extra: { ...STRICT_ROUTING } },
  // Without an effort, GLM can spend the whole output limit on reasoning (FINDINGS.md, second run).
  'or-glm-low': {
    provider: 'openrouter',
    model: 'z-ai/glm-5.3',
    extra: { ...STRICT_ROUTING, reasoning: { effort: 'low' } },
  },
  'or-terra': { provider: 'openrouter', model: 'openai/gpt-6.1-terra', extra: { ...STRICT_ROUTING } },
  'or-oss': { provider: 'openrouter', model: 'openai/gpt-oss-120b', extra: { ...STRICT_ROUTING } },
  // The two entries of issue #323: https://github.com/boldare/askdare/issues/323
  'helpingio-haiku': { provider: 'helpingio', model: 'anthropic/claude-haiku-5-5' },
  'helpingio-terra': { provider: 'helpingio', model: 'openai/gpt-6.1-terra' },
  'hf-oss': { provider: 'huggingface', model: 'openai/gpt-oss-120b' },
  ollama: { provider: 'ollama', model: process.env['OLLAMA_MODEL'] ?? 'qwen3:4b' },
  'openai-terra': { provider: 'openai', model: 'gpt-6.1-terra' },
};

function endpoint(name: string): Endpoint | undefined {
  const entry = ENDPOINTS[name];
  if (!entry) throw new Error(`Unknown endpoint ${name}`);
  const provider = PROVIDERS[entry.provider]!;
  const apiKey = provider.keyName ? key(provider.keyName) : 'none';
  if (!apiKey) return undefined;
  const guard = guardOf(entry.provider);
  return {
    name,
    provider: entry.provider,
    guard,
    client: new OpenAI({
      apiKey,
      baseURL: mockUrl ?? provider.baseURL,
      defaultHeaders: provider.headers,
      maxRetries: 1,
      timeout: 120_000,
      fetch: guard.fetch,
    }),
    model: entry.model,
    price: provider.prices[entry.model]!,
    extra: entry.extra,
    includeReasoning: true,
    pace: guard.pace,
  };
}

// ---------------------------------------------------------------- bookkeeping

/** Reported cost when the endpoint gives one, else list price. */
function usd(u: TokenUsage, p: Price): number {
  return u.reportedCostUsd > 0 ? u.reportedCostUsd : listUsd(u, p);
}
const round = (n: number | undefined): number | undefined => (n === undefined ? undefined : Math.round(n));
const median = (xs: number[]): number => {
  const s = xs.filter(Number.isFinite).sort((a, b) => a - b);
  return s.length % 2 ? s[(s.length - 1) / 2]! : (s[s.length / 2 - 1]! + s[s.length / 2]!) / 2;
};

function collect(): { events: ProtocolEvent[]; emit: (e: ProtocolEvent) => void } {
  const events: ProtocolEvent[] = [];
  return { events, emit: (e) => events.push(e) };
}
function summarize(events: ProtocolEvent[]): unknown[] {
  const out: { type: string; delta?: string }[] = [];
  for (const e of events) {
    const prev = out.at(-1);
    if (e.type === 'text.delta' && prev?.type === 'text.delta') prev.delta += e.delta;
    else out.push({ ...e, messageId: undefined } as unknown as { type: string });
  }
  return out;
}

/** Redacts encrypted reasoning and signatures; ids and our own test text stay. */
function fixture(ep: Endpoint, name: string, value: unknown): void {
  const dir = join(OUT, 'fixtures', ep.provider);
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, `${ep.name}-${name}.json`),
    JSON.stringify(
      value,
      (k, v: unknown) => (['encrypted_content', 'signature'].includes(k) && typeof v === 'string' ? '<redacted>' : v),
      1,
    ),
  );
}
const rawEvents = (steps: StepRecord[]): unknown => steps.map((s) => s.rawEvents);

// ---------------------------------------------------------------- conformance against the spec

/** Streaming events of the Open Responses reference, 2026-04-24. */
const SPEC_EVENTS = new Set([
  'error',
  'response.completed',
  'response.content_part.added',
  'response.content_part.done',
  'response.created',
  'response.failed',
  'response.function_call_arguments.delta',
  'response.function_call_arguments.done',
  'response.incomplete',
  'response.in_progress',
  'response.output_item.added',
  'response.output_item.done',
  'response.output_text.annotation.added',
  'response.output_text.delta',
  'response.output_text.done',
  'response.queued',
  'response.reasoning.delta',
  'response.reasoning.done',
  'response.reasoning_summary_text.delta',
  'response.reasoning_summary_text.done',
  'response.reasoning_summary_part.added',
  'response.reasoning_summary_part.done',
  'response.refusal.delta',
  'response.refusal.done',
]);

/** What in the raw stream differs from what the library's mapper and loop rely on. */
function conformance(steps: StepRecord[]): Record<string, unknown> {
  const outsideSpec = new Set<string>();
  const issues = new Set<string>();
  const phases = new Set<string>();
  const itemTypes = new Set<string>();
  for (const step of steps) {
    const events = step.rawEvents as (ResponseStreamEvent & Record<string, unknown>)[];
    let lastSeq = -1;
    for (const e of events) {
      if (!SPEC_EVENTS.has(e.type)) outsideSpec.add(e.type);
      const seq = e['sequence_number'];
      if (typeof seq !== 'number') issues.add(`no sequence_number on ${e.type}`);
      else if (seq <= lastSeq) issues.add('sequence_number not increasing');
      else lastSeq = seq;
      if (e.type === 'response.output_item.added' || e.type === 'response.output_item.done') {
        const item = e.item as unknown as Record<string, unknown>;
        itemTypes.add(String(item['type']));
        if (item['type'] === 'message') {
          phases.add(item['phase'] === undefined ? '(absent)' : String(item['phase']));
          if (!item['id']) issues.add('message item without id');
        }
        if (item['type'] === 'function_call' && e.type === 'response.output_item.done') {
          if (!item['call_id']) issues.add('function_call without call_id');
          if (!item['id']) issues.add('function_call without id');
        }
      }
      if (e.type === 'response.completed' || e.type === 'response.incomplete') {
        const r = e.response as unknown as Record<string, unknown>;
        const u = r['usage'] as Record<string, unknown> | null | undefined;
        if (!u) issues.add('terminal event without usage');
        else {
          if (!u['input_tokens_details']) issues.add('usage without input_tokens_details (library throws)');
          if (!u['output_tokens_details']) issues.add('usage without output_tokens_details');
          const d = u['input_tokens_details'] as Record<string, unknown> | undefined;
          if (d && d['cache_write_tokens'] === undefined) issues.add('no cache_write_tokens');
        }
        if (!r['model']) issues.add('terminal response without model');
      }
    }
    const last = events.at(-1)?.type;
    if (!['response.completed', 'response.incomplete', 'response.failed'].includes(String(last))) {
      issues.add(`stream ends with ${last}`);
    }
  }
  return {
    eventTypes: steps.map((s) => s.eventTypes),
    outsideSpec: [...outsideSpec],
    issues: [...issues],
    messagePhases: [...phases],
    itemTypes: [...itemTypes],
    models: steps.map((s) => s.outcome.model),
    servedBy: [
      ...new Set(
        steps.map((s) => JSON.stringify(servedBy((s.rawEvents.at(-1) as { response?: unknown } | undefined)?.response ?? {}))),
      ),
    ],
    memoryOrWarnings: steps.flatMap((s) => {
      const r = (s.rawEvents.at(-1) as { response?: Record<string, unknown> } | undefined)?.response;
      return r?.['helpingio:warnings'] ?? r?.['warnings'] ?? [];
    }),
    usage: steps.map((s) => s.outcome.usage),
  };
}

function errorInfo(error: unknown): Record<string, unknown> {
  const mapped = mapError(error);
  if (error instanceof APIError) {
    const body = error.error as Record<string, unknown> | undefined;
    return {
      class: error.constructor.name,
      status: error.status,
      code: error.code,
      type: error.type,
      message: String(error.message).slice(0, 300),
      // What OpenRouter calls canonical, wherever it puts it; `metadata` may name the limit that hit.
      errorType: body?.['error_type'] ?? (body?.['metadata'] as Record<string, unknown> | undefined)?.['error_type'],
      metadata: body?.['metadata'],
      bodyKeys: body ? Object.keys(body) : undefined,
      retryAfter: error.headers?.get('retry-after') ?? undefined,
      mapped,
    };
  }
  const e = error as Error;
  return { class: e?.constructor?.name, message: String(e?.message).slice(0, 300), cause: e?.cause, mapped };
}

const BOT: BotConfig = { suggest: true, maxSteps: 5, maxOutputTokens: 1024 };

// ---------------------------------------------------------------- experiments

type Experiment = (ep: Endpoint) => Promise<unknown>;

const experiments: Record<string, Experiment> = {
  /** Q1: a plain answer, three times: the protocol, the raw events, time to first text. */
  async stream(ep) {
    const runs = [];
    const all: StepRecord[] = [];
    for (let i = 0; i < 3; i += 1) {
      const { events, emit } = collect();
      const turn = await runTurn({
        endpoint: ep,
        bot: BOT,
        history: [],
        text: 'Hi! Who are you, in one sentence?',
        messageId: 'm1',
        emit,
      });
      all.push(...turn.steps);
      if (i === 0) fixture(ep, 'stream', rawEvents(turn.steps));
      runs.push({
        reason: turn.reason,
        steps: turn.steps.length,
        firstTextMs: round(turn.steps[0]?.timing.firstTextMs),
        totalMs: round(turn.steps.reduce((a, s) => a + s.timing.totalMs, 0)),
        replies: turn.replies,
        protocol: i === 0 ? summarize(events) : undefined,
      });
    }
    return { medianFirstTextMs: median(runs.map((r) => r.firstTextMs ?? NaN)), runs, conformance: conformance(all) };
  },

  /** Q2: parallel calls (one failing on purpose), strict arguments, replies, the whole loop. */
  async tools(ep) {
    const { events, emit } = collect();
    const history: ResponseInputItem[] = [];
    const turn = await runTurn({
      endpoint: ep,
      bot: BOT,
      history,
      text: 'What time is it now in Warsaw and in Tokyo, and how much is 100 EUR in PLN?',
      messageId: 'm1',
      emit,
    });
    fixture(ep, 'tools', rawEvents(turn.steps));
    return {
      reason: turn.reason,
      steps: turn.steps.map((s) => ({
        choice: s.choice,
        calls: s.outcome.functionCalls.map((c) => ({
          name: c.name,
          validArgs: validArgs(c.name, c.arguments),
          args: c.arguments,
        })),
        output: s.outcome.output.map((o) => o.type),
        status: s.outcome.status,
        incomplete: s.outcome.incompleteReason,
      })),
      parallelInOneStep: turn.steps.some(
        (s) => s.outcome.functionCalls.filter((c) => c.name !== SUGGEST_REPLIES).length > 1,
      ),
      replies: turn.replies,
      text: turn.text,
      protocol: summarize(events),
      conformance: conformance(turn.steps),
    };
  },

  /** Q2: the forced last step ('none') with and without the library's note, and allowed_tools. */
  async finalStep(ep) {
    const out: Record<string, unknown> = {};
    const asks = {
      time: 'What time is it now in Warsaw?',
      search: 'How much is the Business plan? Look it up.',
    };
    for (const [ask, content] of Object.entries(asks)) {
      for (const note of [true, false]) {
        const label = `none-${ask}-${note ? 'note' : 'bare'}`;
        try {
          const s = await runStep({
            endpoint: ep,
            bot: BOT,
            instructions: note ? `${INSTRUCTIONS}\n\n${LAST_STEP_RULE}` : INSTRUCTIONS,
            input: [{ role: 'user', content }],
            choice: 'none',
            messageId: 'm1',
            emit: () => {},
          });
          const text = textOf(s.outcome.output);
          out[label] = {
            calls: s.outcome.functionCalls.map((c) => c.name),
            output: s.outcome.output.map((o) => o.type),
            empty: text.trim() === '',
            callWrittenAsText: callAsText(text),
            text,
          };
        } catch (error) {
          out[label] = { error: errorInfo(error) };
        }
      }
    }
    // A later step after the model suggested replies: only bot tools allowed, suggest_replies listed.
    for (const attempt of [1, 2]) {
      const { emit } = collect();
      try {
        const s = await runStep({
          endpoint: ep,
          bot: BOT,
          instructions: INSTRUCTIONS,
          input: [{ role: 'user', content: 'Which plans do you have? Then suggest some replies for me to click.' }],
          choice: { type: 'allowed_tools', mode: 'auto', tools: botTools.map((t) => ({ type: 'function', name: t.name })) },
          messageId: 'm1',
          emit,
        });
        out[`allowedTools${attempt}`] = {
          calls: s.outcome.functionCalls.map((c) => c.name),
          suggestRepliesCalledAnyway: s.outcome.functionCalls.some((c) => c.name === SUGGEST_REPLIES),
        };
      } catch (error) {
        out[`allowedTools${attempt}`] = { error: errorInfo(error) };
      }
    }
    return out;
  },

  /** Q2: is strict enforced? A strict tool whose schema is not strict-valid, and a required call. */
  async strict(ep) {
    const out: Record<string, unknown> = {};
    const probe = async (label: string, body: Record<string, unknown>): Promise<void> => {
      try {
        const r = await ep.client.responses.create({
          model: ep.model,
          input: 'What is the weather in Paris? Use the tool.',
          store: false,
          max_output_tokens: 300,
          ...body,
        } as never);
        const response = r as unknown as { output: { type: string; arguments?: string }[] };
        const rr = r as unknown as { status?: string; error?: unknown };
        out[label] = { accepted: true, status: rr.status, error: rr.error, output: response.output.map((o) => (o.type === 'function_call' ? `function_call ${o.arguments}` : o.type)) };
      } catch (error) {
        out[label] = { accepted: false, error: errorInfo(error) };
      }
    };
    // OpenAI refuses strict schemas without additionalProperties:false and with optional fields.
    await probe('looseSchemaStrict', {
      tools: [
        {
          type: 'function',
          name: 'get_weather',
          description: 'Weather for a city.',
          strict: true,
          parameters: { type: 'object', properties: { city: { type: 'string' }, unit: { type: 'string' } }, required: ['city'] },
        },
      ],
    });
    await probe('requiredChoice', {
      tools: responseTools(BOT).slice(0, 1).concat([
        {
          type: 'function',
          name: 'get_weather',
          description: 'Weather for a city.',
          strict: true,
          parameters: { type: 'object', properties: { city: { type: 'string' } }, required: ['city'], additionalProperties: false },
        },
      ]),
      tool_choice: 'required',
    });
    return out;
  },

  /** Q3: errors and what today's mapping makes of them; request fields the spec or provider refuses. */
  async errors(ep) {
    const out: Record<string, unknown> = {};
    const base = { model: ep.model, input: 'Say OK.', max_output_tokens: 50, store: false } as const;
    const tryIt = async (label: string, run: () => Promise<unknown>): Promise<void> => {
      try {
        const r = (await run()) as { output?: { type: string }[] };
        const rr = r as unknown as { status?: string; error?: unknown; model?: string };
        out[label] = { accepted: true, status: rr?.status, error: rr?.error, model: rr?.model, errorType: (r as { error_type?: unknown })?.error_type, output: r?.output?.map((o) => o.type) };
      } catch (error) {
        out[label] = { accepted: false, error: errorInfo(error) };
      }
    };
    await tryIt('unknownModel', () => ep.client.responses.create({ ...base, model: 'askdare-spike/no-such-model' }));
    await tryIt('badKey', () =>
      new OpenAI({ apiKey: 'invalid-key-for-spike', baseURL: ep.client.baseURL, maxRetries: 0, fetch: ep.guard.fetch }).responses.create(base),
    );
    await tryIt('badRequest', () =>
      ep.client.responses.create({ ...base, tool_choice: { type: 'function', name: 'not_defined' } }),
    );
    await tryIt('storeTrue', () => ep.client.responses.create({ ...base, store: true }));
    await tryIt('previousResponseId', () =>
      ep.client.responses.create({ ...base, previous_response_id: 'resp_doesnotexist' }),
    );
    await tryIt('conversation', () => ep.client.responses.create({ ...base, conversation: 'conv_doesnotexist' }));
    await tryIt('streamUnknownModel', async () => {
      const s = await ep.client.responses.create({ ...base, model: 'askdare-spike/no-such-model', stream: true });
      const types: string[] = [];
      let failure: unknown;
      for await (const e of s) {
        types.push(e.type);
        if (e.type === 'response.failed') failure = e.response.error;
        if (e.type === 'error') failure = { code: e.code, message: e.message };
      }
      return { output: types.map((type) => ({ type })), error: failure, status: 'stream' };
    });
    return out;
  },

  /**
   * Q3: context overflow. Only for models with an entry here: the text must pass the context, and a
   * request that is accepted after all is billed in full (about 0.72 USD on Haiku).
   */
  async overflow(ep) {
    // Characters per repeat 56; issue #323 measured 16 tokens per repeat on Haiku.
    const repeats: Record<string, number> = { 'claude-haiku-5': 72_000, 'gpt-oss-120b': 11_000 };
    const count = Object.entries(repeats).find(([part]) => ep.model.includes(part))?.[1];
    if (count === undefined) return { skipped: 'too dear for this model if the request is accepted' };
    const out: Record<string, unknown> = {};
    const big = 'Brightloop board column sprint retro automation report. '.repeat(count);
    for (const truncation of ['disabled', 'auto'] as const) {
      try {
        const r = await ep.client.responses.create({
          model: ep.model,
          input: [{ role: 'user', content: `${big}\nSay OK.` }],
          truncation,
          store: false,
          max_output_tokens: 50,
          ...ep.extra,
        });
        out[truncation] = { accepted: true, status: r.status, error: r.error, inputTokens: r.usage?.input_tokens };
        // The second request would be billed in full as well.
        if (r.status === 'completed') return out;
      } catch (error) {
        out[truncation] = { accepted: false, error: errorInfo(error) };
      }
    }
    return out;
  },

  /** Q4: 20 turns (S6a's script) replayed statelessly: caching, latency, cost. */
  async conversation(ep) {
    const questions = [
      'Hi!',
      'What plans do you have?',
      'How much is the Business plan per month?',
      'And how much is that in PLN?',
      'What time is it in Warsaw right now?',
      'Is support open now?',
      'How can I reach support?',
      'Where is our data stored?',
      'Is Brightloop GDPR compliant?',
      'Do you offer SSO?',
      'Which plan has SSO?',
      'Can I try it for free?',
      'How many users can the Starter plan have?',
      'Do you have an API?',
      'What happens to my data if I cancel?',
      'Do you encrypt data at rest?',
      'Can I pay yearly?',
      'Is there a discount for nonprofits?',
      'Thanks, which plan would you recommend for a team of 12?',
      'Great, bye!',
    ];
    const history: ResponseInputItem[] = [];
    const turns = [];
    let total = ZERO;
    const errors: unknown[] = [];
    for (const [i, text] of questions.entries()) {
      const { emit } = collect();
      try {
        const turn = await runTurn({
          endpoint: ep,
          bot: BOT,
          history,
          text,
          identity: 'Alex',
          messageId: `m${i}`,
          emit,
          });
        total = add(total, turn.usage);
        turns.push({
          turn: i + 1,
          reason: turn.reason,
          steps: turn.steps.length,
          tools: turn.steps.flatMap((s) => s.outcome.functionCalls.map((c) => c.name)),
          firstTextMs: round(turn.steps.find((s) => s.timing.firstTextMs !== undefined)?.timing.firstTextMs),
          usage: turn.usage,
          perStepCached: turn.steps.map((s) => `${s.outcome.usage.cachedInputTokens}/${s.outcome.usage.inputTokens}`),
          cacheHitRatio: Number((turn.usage.cachedInputTokens / Math.max(1, turn.usage.inputTokens)).toFixed(3)),
          replies: turn.replies?.length ?? 0,
          historyItems: history.length,
          usd: Number(usd(turn.usage, ep.price).toFixed(5)),
          listUsd: Number(listUsd(turn.usage, ep.price).toFixed(5)),
          answer: turn.text.slice(0, 160),
        });
      } catch (error) {
        errors.push({ turn: i + 1, error: errorInfo(error) });
      }
    }
    fixture(ep, 'conversation-history', history);
    const ok = turns.length;
    return {
      turnsOk: ok,
      errors,
      turns,
      total,
      usd: Number(usd(total, ep.price).toFixed(4)),
      listUsd: Number(listUsd(total, ep.price).toFixed(4)),
      sameTokensAtTerraPrices: Number(listUsd(total, TERRA).toFixed(4)),
      perTurnUsd: Number((usd(total, ep.price) / Math.max(1, ok)).toFixed(5)),
      cacheHitRatio: Number((total.cachedInputTokens / Math.max(1, total.inputTokens)).toFixed(3)),
      medianFirstTextMs: median(turns.map((t) => t.firstTextMs ?? NaN)),
    };
  },

  /** ADR-0042, question 9: is reasoning encrypted without `include`, and does it replay? */
  async replay(ep) {
    const out: Record<string, unknown> = {};
    for (const include of [false, true]) {
      const history: ResponseInputItem[] = [];
      const run = { ...ep, includeReasoning: include, extra: { ...ep.extra, reasoning: { effort: 'medium' } } };
      try {
        const turns = [];
        for (const [i, text] of ['What time is it in Warsaw, and in Tokyo?', 'How many hours apart are they?'].entries()) {
          const turn = await runTurn({ endpoint: run, bot: BOT, history, text, messageId: `m${i}`, emit: () => {} });
          turns.push({ reason: turn.reason, steps: turn.steps.length, text: turn.text.slice(0, 200) });
        }
        const reasoning = history.filter((i) => 'type' in i && i.type === 'reasoning') as unknown as Record<string, unknown>[];
        out[include ? 'withInclude' : 'withoutInclude'] = {
          turns,
          reasoningItems: reasoning.length,
          encrypted: reasoning.filter((i) => typeof i['encrypted_content'] === 'string').length,
          keys: [...new Set(reasoning.flatMap((i) => Object.keys(i).filter((k) => i[k] != null)))],
        };
      } catch (error) {
        out[include ? 'withInclude' : 'withoutInclude'] = { error: errorInfo(error) };
      }
    }
    return out;
  },

  /** Question 8: the eval grader's request (`src/openai/grader.ts`), three times. */
  async grader(ep) {
    const criteria = ['names_price', 'polite', 'invents_nothing'];
    const verdict = (id: string) => ({
      type: 'object',
      properties: { id: { type: 'string', enum: [id] }, reasoning: { type: 'string' }, pass: { type: 'boolean' } },
      required: ['id', 'reasoning', 'pass'],
      additionalProperties: false,
    });
    // `require_parameters` keeps a provider that would ignore the schema out of the route.
    const extra = ep.provider === 'openrouter' ? { provider: { ...STRICT_ROUTING.provider, require_parameters: true } } : {};
    const runs = [];
    for (let i = 0; i < 3; i += 1) {
      try {
        const r = await ep.client.responses.create({
          model: ep.model,
          instructions:
            'Grade the answer against each criterion. names_price: it states a price. polite: it is polite. invents_nothing: it claims nothing the source lacks.',
          input: 'Source: the Starter plan costs 9 EUR per user. Answer: "Starter is 9 EUR per user, and support is open around the clock."',
          store: false,
          max_output_tokens: 1500,
          text: {
            format: {
              type: 'json_schema',
              name: 'grades',
              strict: true,
              schema: {
                type: 'object',
                properties: Object.fromEntries(criteria.map((id) => [id, verdict(id)])),
                required: criteria,
                additionalProperties: false,
              },
            },
          },
          ...extra,
        });
        const text = textOf(r.output);
        runs.push({ status: r.status, error: r.error, matchesSchema: matchesGrades(text, criteria), servedBy: servedBy(r), text });
      } catch (error) {
        runs.push({ error: errorInfo(error) });
      }
    }
    return { passed: runs.filter((r) => r.matchesSchema === true).length, of: runs.length, runs };
  },

  /** ADR-0036, decision 5: which model settings the endpoint takes, and whether they do anything. */
  async settings(ep) {
    const out: Record<string, unknown> = {};
    const variants: Record<string, Record<string, unknown>> = {
      none: {},
      effortLow: { reasoning: { effort: 'low' } },
      effortHigh: { reasoning: { effort: 'high' } },
      verbosityLow: { text: { verbosity: 'low' } },
      verbosityHigh: { text: { verbosity: 'high' } },
      effortInvalid: { reasoning: { effort: 'no-such-effort' } },
    };
    for (const [label, body] of Object.entries(variants)) {
      try {
        const r = await ep.client.responses.create({
          model: ep.model,
          input: 'Why do teams use kanban boards? Explain to a newcomer.',
          store: false,
          max_output_tokens: 1500,
          ...ep.extra,
          ...body,
        } as OpenAI.Responses.ResponseCreateParamsNonStreaming);
        out[label] = {
          accepted: true,
          status: r.status,
          error: r.error,
          outputTokens: r.usage?.output_tokens,
          reasoningTokens: r.usage?.output_tokens_details?.reasoning_tokens,
          answerChars: textOf(r.output).length,
        };
      } catch (error) {
        out[label] = { accepted: false, error: errorInfo(error) };
      }
    }
    return out;
  },

  /** Question 2: who serves the request under each routing (OpenRouter only). */
  async routing(ep) {
    if (ep.provider !== 'openrouter') return { skipped: 'OpenRouter only' };
    const out: Record<string, unknown> = {};
    const variants: Record<string, Record<string, unknown>> = {
      default: {},
      denyTraining: { data_collection: 'deny' },
      strict: STRICT_ROUTING.provider,
      strictRequireParameters: { ...STRICT_ROUTING.provider, require_parameters: true },
    };
    const { provider: _, ...extra } = ep.extra ?? {};
    for (const [label, provider] of Object.entries(variants)) {
      try {
        const r = await ep.client.responses.create({
          model: ep.model,
          input: 'Say OK.',
          store: false,
          max_output_tokens: 200,
          // The full tool list, as in a turn: `require_parameters` counts every field sent.
          tools: responseTools(BOT),
          parallel_tool_calls: true,
          ...extra,
          provider,
        } as OpenAI.Responses.ResponseCreateParamsNonStreaming);
        out[label] = { accepted: true, status: r.status, error: r.error, servedBy: servedBy(r) };
      } catch (error) {
        out[label] = { accepted: false, error: errorInfo(error) };
      }
    }
    return out;
  },
};

function textOf(output: readonly { type: string }[]): string {
  return (output as OpenAI.Responses.ResponseOutputItem[])
    .flatMap((o) => (o.type === 'message' ? o.content.map((c) => (c.type === 'output_text' ? c.text : '')) : []))
    .join('');
}

/** A tool call the model wrote into its answer, as issue #323 saw: "[Tool call: get_current_time …]". */
function callAsText(text: string): boolean {
  const names = [...botTools.map((t) => t.name), SUGGEST_REPLIES];
  return /\[?\s*(tool|function)[ _]call/i.test(text) || /<\/?(invoke|function_calls|tool_call)/i.test(text) || names.some((n) => text.includes(n));
}

function matchesGrades(text: string, criteria: readonly string[]): boolean {
  try {
    const json = JSON.parse(text) as Record<string, { id?: unknown; reasoning?: unknown; pass?: unknown }>;
    return (
      Object.keys(json).length === criteria.length &&
      criteria.every((id) => json[id]?.id === id && typeof json[id].reasoning === 'string' && typeof json[id].pass === 'boolean')
    );
  } catch {
    return false;
  }
}

/** The upstream provider, from OpenRouter's opt-in metadata. */
function servedBy(response: unknown): unknown {
  const meta = (response as { openrouter_metadata?: { endpoints?: { available?: { provider?: string; selected?: boolean }[] } } })
    .openrouter_metadata;
  return meta?.endpoints?.available?.find((e) => e.selected)?.provider ?? meta ?? '(not reported)';
}

function validArgs(name: string, json: string): boolean {
  try {
    const parsed = JSON.parse(json) as unknown;
    if (name === SUGGEST_REPLIES) return Array.isArray((parsed as { items?: unknown }).items);
    return botTools.find((t) => t.name === name)?.input.safeParse(parsed).success ?? false;
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------- main

const args = process.argv.slice(2);
const plan = args.includes('--plan');
const [target = 'all', ...names] = args.filter((a) => a !== '--plan');
const endpointNames = target === 'all' ? Object.keys(ENDPOINTS) : target.split(',');
const experimentNames = names.length > 0 ? names : Object.keys(experiments).filter((e) => e !== 'overflow').concat('overflow');
for (const name of endpointNames) if (!ENDPOINTS[name]) throw new Error(`Unknown endpoint ${name}`);
for (const name of experimentNames) if (!experiments[name]) throw new Error(`Unknown experiment ${name}`);

let failed = false;
const stopped = new Set<string>();
// Every endpoint runs its cheap experiments before any runs `overflow`, the one that can be dear.
const batches = [experimentNames.filter((e) => e !== 'overflow'), experimentNames.filter((e) => e === 'overflow')];
for (const batch of batches) {
  for (const name of batch.length > 0 ? endpointNames : []) {
    const { provider, model } = ENDPOINTS[name]!;
    if (stopped.has(provider)) continue;
    const ep = endpoint(name);
    if (plan) {
      const guard = guardOf(provider);
      console.log(
        `${name}: ${model}, ${batch.join(' ')}; key ${ep ? 'set' : `missing (${PROVIDERS[provider]!.keyName})`}; spent ${(await guard.spentUsd()).toFixed(4)} of ${guard.capUsd} USD`,
      );
      continue;
    }
    if (!ep) {
      console.log(`skip ${name}: ${PROVIDERS[provider]!.keyName} is not set in .env`);
      stopped.add(provider);
      failed = true;
      continue;
    }
    const file = join(OUT, `results-${provider}.json`);
    for (const exp of batch) {
      const results = existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as Record<string, Record<string, unknown>>) : {};
      const before = await ep.guard.spentUsd();
      process.stdout.write(`${name} ${exp} … `);
      let result: unknown;
      try {
        result = await experiments[exp]!(ep);
      } catch (error) {
        result = { failed: errorInfo(error) };
      }
      const cost = (await ep.guard.spentUsd()) - before;
      const refused = ep.guard.refused();
      (results[name] ??= {})[exp] = {
        date: new Date().toISOString().slice(0, 10),
        model,
        usd: Number(cost.toFixed(5)),
        ...(refused ? { stoppedByBudget: refused.message } : {}),
        result,
      };
      writeFileSync(file, `${JSON.stringify(results, null, 1)}\n`);
      console.log(`${cost.toFixed(4)} USD`);
      if (refused) {
        console.log(refused.message);
        stopped.add(provider);
        failed = true;
        break;
      }
    }
  }
}
if (!plan) {
  for (const [name, guard] of guards) {
    console.log(`${name}: ${(await guard.spentUsd()).toFixed(4)} of ${guard.capUsd} USD spent in all runs`);
  }
}
if (failed) process.exitCode = 1;
