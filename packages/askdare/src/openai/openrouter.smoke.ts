/**
 * Live check of the OpenRouter profile (ADR-0042). Never part of `pnpm test`, and skipped without a
 * key. It needs no OpenAI key:
 *
 *   OPENROUTER_API_KEY=… pnpm smoke openrouter
 *
 * `SMOKE_OPENROUTER_MODEL` picks another model; `SMOKE_OPENROUTER_REPLIES=before` or `off` its mode
 * for `suggest_replies`, `SMOKE_OPENROUTER_CACHE=0` leaves out `cache_control`,
 * `SMOKE_OPENROUTER_EFFORT=low` sets the reasoning effort, and `SMOKE_OPENROUTER_FILES=0` skips the
 * image and the PDF, for a model that takes text only. A run makes about
 * 10 short calls. Estimated from list prices, not measured: under 0.01 USD on Claude Haiku 5.5, 0.03
 * to 0.10 USD on Claude Sonnet 5.6. It prints what OpenRouter says it charged, never the key or the
 * answers.
 *
 * With `SMOKE_RECORD=1` the streams of the first turn with tools are written, redacted, to
 * `testing/fixtures/openrouter-live-<n>.sse`, which openrouter.recorded.test.ts then replays in CI.
 */
import { rm, writeFile } from 'node:fs/promises';
import { afterAll, describe, expect, it } from 'vitest';
import type { BotDefinition } from '../bot/define-bot';
import type { ReasoningEffort } from '../bot/model-settings';
import { memoryConversations } from '../conversations/memory';
import { AskdareError } from '../errors';
import { putAttachment, turnFiles } from '../files/attachments';
import { memoryFiles } from '../files/memory';
import type { ModelGateway, StepRecord, TurnRequest, TurnResult } from '../gateway';
import type { ProtocolEvent } from '../protocol/events';
import { explain } from '../server/explain';
import { createProfileGateway } from './profiles/gateway';
import { resolveProvider } from './profiles/model-provider';
import {
  OPENROUTER_CAPABILITIES,
  type OpenRouterModel,
  openRouterWith,
} from './profiles/open-router';
import { solidPng, textPdf } from './testing/files';
import {
  liveFixture,
  liveFixtures,
  OPENROUTER_QUESTION,
  openRouterBot,
  redactStream,
} from './testing/openrouter';

const apiKey = process.env['OPENROUTER_API_KEY'];
const model = process.env['SMOKE_OPENROUTER_MODEL'] || 'anthropic/claude-haiku-5.5';
const replies = (process.env['SMOKE_OPENROUTER_REPLIES'] || 'after') as NonNullable<
  OpenRouterModel['replies']
>;
const promptCache = process.env['SMOKE_OPENROUTER_CACHE'] !== '0';
const effort = process.env['SMOKE_OPENROUTER_EFFORT'] as ReasoningEffort | undefined;
const readsFiles = process.env['SMOKE_OPENROUTER_FILES'] !== '0';
const record = process.env['SMOKE_RECORD'] === '1';

/** Everything the run was charged, in US dollars. */
let spent = 0;
const streams: Promise<string>[] = [];

/** `capabilities` for a probe of what the profile doesn't claim yet; the shipped ones otherwise. */
function gatewayWith(key: string, capabilities = OPENROUTER_CAPABILITIES): ModelGateway {
  const { profile } = resolveProvider(
    openRouterWith(capabilities, {
      models: { [model]: { replies, promptCache, structuredOutputs: true } },
    }),
  );
  return createProfileGateway({
    profile,
    apiKey: key,
    fetch: async (input, init) => {
      const response = await fetch(input, init);
      if (response.headers.get('content-type')?.includes('text/event-stream')) {
        // The turn's own copy may fail; the recording then just isn't written.
        streams.push(
          response
            .clone()
            .text()
            .catch(() => ''),
        );
      }
      return response;
    },
  });
}

// The SDK refuses an empty key, also when the tests are skipped.
const gateway = gatewayWith(apiKey || 'unset');
const conversations = memoryConversations();
const conversation = (): Promise<string> =>
  conversations.create({ botId: 'smoke-openrouter', owner: 'visitor:smoke' });

interface Turn {
  readonly result: TurnResult;
  readonly answer: string;
  readonly steps: readonly StepRecord[];
  readonly tools: readonly string[];
}

async function turn(
  conversationId: string,
  text: string,
  definition: Partial<BotDefinition> = {},
  using: ModelGateway = gateway,
  id: string = model,
  request: Partial<TurnRequest> = {},
): Promise<Turn> {
  const events: ProtocolEvent[] = [];
  const steps: StepRecord[] = [];
  const tools: string[] = [];
  const result = await using.runTurn({
    bot: openRouterBot(id, {
      ...(effort ? { model: { id, reasoning: { effort } } } : {}),
      ...definition,
    }),
    conversationId,
    conversations,
    text,
    context: { locale: 'en' },
    safetyIdentifier: 'f'.repeat(64),
    visitorId: `v_${'ab'.repeat(16)}`,
    messageId: 'msg_smoke',
    signal: AbortSignal.timeout(120_000),
    emit: (event) => events.push(event),
    onStep: (step) => {
      steps.push(step);
      spent += step.costUsd ?? 0;
    },
    onToolCall: (call) => tools.push(call.name),
    ...request,
  });
  const answer = events
    .flatMap((event) => (event.type === 'text.delta' ? [event.delta] : []))
    .join('');
  return { result, answer, steps, tools };
}

async function failure(run: Promise<unknown>): Promise<AskdareError> {
  const error = await run.then(
    () => undefined,
    (reason: unknown) => reason,
  );
  if (!(error instanceof AskdareError)) throw new Error('Expected the call to fail.');
  return error;
}

describe.skipIf(!apiKey)(`OpenRouter (live, ${model})`, () => {
  afterAll(() => {
    console.info(`OpenRouter charged ${spent.toFixed(5)} USD for this run (${model}).`);
  });

  // First: every conversation of more than one message needs it, and S6b didn't cover it. It sent
  // OpenRouter's own items back, while askdare sends them as it stored them (ADR-0042).
  it('takes the second message of a plain conversation', async () => {
    const conversationId = await conversation();
    const first = await turn(conversationId, 'My name is Ada. Greet me by name, without tools.');
    expect(first.result.reason).toBe('completed');
    const second = await turn(conversationId, 'What is my name? One word, without tools.');
    expect(second.result.reason).toBe('completed');
    expect(second.answer).toMatch(/Ada/);
  }, 120_000);

  it('calls both tools, answers, suggests replies, and takes it all back on the next turn', async () => {
    const conversationId = await conversation();
    // The recording holds this turn only.
    streams.length = 0;
    const first = await turn(conversationId, OPENROUTER_QUESTION);
    const recorded = await Promise.all(streams);

    expect(first.result.reason).toBe('completed');
    expect(first.tools).toEqual(expect.arrayContaining(['get_current_time', 'get_exchange_rate']));
    expect(first.answer).toMatch(/4[.,]25/);
    expect(first.answer).not.toMatch(/【|untrusted_tool_result|suggest_replies/);
    if (replies !== 'off') expect(first.result.replies?.length).toBeGreaterThan(1);
    for (const step of first.steps) {
      expect(step.costUsd).toBeGreaterThan(0);
      expect(step.usage.inputTokens).toBeGreaterThan(0);
    }
    // Told, not asserted: a model may call one tool per step and still be right.
    console.info(`Steps of the first turn: ${first.steps.length} (2 with parallel calls).`);

    if (record) {
      for (const [index] of liveFixtures().entries()) await rm(liveFixture(index + 1));
      for (const [index, stream] of recorded.entries()) {
        await writeFile(liveFixture(index + 1), redactStream(stream));
      }
    }

    // The conversation's calls, outputs and reasoning go back as input.
    const second = await turn(conversationId, 'And how many PLN for 10 EUR? Answer from before.');
    expect(second.result.reason).toBe('completed');
    expect(second.answer).toMatch(/42[.,]5/);
  }, 240_000);

  it('answers in text on a last step that may call nothing', async () => {
    const { result, answer, steps, tools } = await turn(await conversation(), OPENROUTER_QUESTION, {
      limits: { maxOutputTokens: 1_000, maxSteps: 1 },
    });
    expect(steps).toHaveLength(1);
    expect(tools).toEqual([]);
    expect(result.reason).toBe('completed');
    expect(answer.length).toBeGreaterThan(0);
    // A call written as text (issue #323).
    expect(answer).not.toMatch(/get_current_time|get_exchange_rate|"timeZone"|<function/);
  }, 120_000);

  // OPENROUTER_CAPABILITIES.inlineFiles stays false while a listed model fails this (GLM 5.3).
  it.skipIf(!readsFiles)(
    'reads an image and a PDF sent inline',
    async () => {
      const files = memoryFiles();
      const reader = gatewayWith(apiKey ?? '', { ...OPENROUTER_CAPABILITIES, inlineFiles: true });
      const definition = {
        attachments: {},
        tools: [],
        widget: {},
      } satisfies Partial<BotDefinition>;
      const put = (bytes: Uint8Array, mime: 'image/png' | 'application/pdf', name: string) =>
        putAttachment(files, { bytes, mime, name }, AbortSignal.timeout(10_000));
      const image = await put(solidPng(64, [220, 20, 20]), 'image/png', 'a.png');
      const pdf = await put(textPdf('The secret word is HERON.'), 'application/pdf', 'b.pdf');
      const { answer } = await turn(
        await conversation(),
        'Name the color of the image, and the secret word in the PDF.',
        definition,
        reader,
        model,
        {
          files: turnFiles(files, openRouterBot(model, definition)),
          attachments: [
            { fileId: image, kind: 'image', location: 'file-store' },
            { fileId: pdf, kind: 'pdf', location: 'file-store' },
          ],
        },
      );
      expect(answer).toMatch(/red/i);
      expect(answer).toMatch(/heron/i);
    },
    120_000,
  );

  it('grades with a strict schema', async () => {
    const graded = await gateway.grade?.({
      model,
      modelSettings: {},
      instructions: 'Grade the answer. "correct": the answer says that 2 + 2 is 4.',
      input: '{"finalAnswer":"2 + 2 = 4"}',
      criteria: ['correct'],
      maxOutputTokens: 1_000,
      safetyIdentifier: 'f'.repeat(64),
      signal: AbortSignal.timeout(120_000),
    });
    spent += graded?.costUsd ?? 0;
    expect(graded?.outcome).toBe('graded');
    expect(graded?.verdicts).toEqual([expect.objectContaining({ id: 'correct', pass: true })]);
  }, 120_000);

  // Neither request reaches a model, so both are free.
  it('tells an unknown model and a bad key apart', async () => {
    const unknown = await failure(
      turn(await conversation(), 'Hi', {}, gateway, 'askdare/no-such-model'),
    );
    expect(unknown.code).toBe('bot_unavailable');
    expect(explain(unknown)).toContain("doesn't have the bot's model");

    const rejected = await failure(
      turn(await conversation(), 'Hi', {}, gatewayWith('sk-or-v1-invalid')),
    );
    expect(rejected.code).toBe('bot_unavailable');
    expect(explain(rejected)).toContain('OPENROUTER_API_KEY');
  }, 60_000);

  it('passes the doctor, under the default routing', async () => {
    const checks = await gateway.diagnose({ model } as Parameters<ModelGateway['diagnose']>[0]);
    // A key without a credit limit is a warning, and should get one.
    expect(checks.filter((check) => check.status === 'fail')).toEqual([]);
    expect(checks.at(-1)?.title).toContain('can create responses');
  }, 60_000);
});
