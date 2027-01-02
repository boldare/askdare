import { afterEach, describe, expect, it, vi } from 'vitest';
import { createBot } from '../bot/define-bot';
import { CHECK_DEADLINE_MS } from '../checks/bounds';
import { runCheck } from '../checks/run-check';
import {
  CHECK_SCHEMA,
  checkRequest,
  MARKER,
  runRequest,
  VERDICT,
} from '../checks/testing/check-kit';
import { memoryConversations } from '../conversations/memory';
import { AskdareError, TurnAbortedError } from '../errors';
import type { CheckRequest } from '../gateway';
import { ZERO_USAGE } from '../usage';
import { checkBotOnAdapter } from './adapter-checks';
import { adapterGateway } from './adapter-gateway';
import {
  FAKE_USAGE,
  type FakeAdapterOptions,
  type FakeEvent,
  type FakeStep,
  type ScriptedAdapter,
  scriptedAdapter,
} from './fake-adapter';
import { adapterOf, type CheckedAdapter, modelProvider } from './model-provider';
import type { ModelAdapter } from './port';

/*
 * A check call on an adapter (ADR-0052, decision 4): one call with `outputSchema` through the
 * adapter's gateway, and what askdare makes of its `done`.
 */

afterEach(() => {
  vi.useRealTimers();
});

const checkedOf = (adapter: ModelAdapter): CheckedAdapter => {
  const checked = adapterOf(modelProvider(adapter));
  if (!checked) throw new Error('modelProvider() refused the adapter.');
  return checked;
};

/** An adapter that marks every model `structuredOutputs: true`, unless `options` say otherwise. */
const checker = (script: readonly FakeStep[], options: FakeAdapterOptions = {}): ScriptedAdapter =>
  scriptedAdapter(script, {
    label: 'Acme',
    model: () => ({ replies: 'after', structuredOutputs: true }),
    ...options,
  });

const gatewayOf = (adapter: ModelAdapter) => adapterGateway(checkedOf(adapter));

const check = (adapter: ModelAdapter, overrides?: Partial<CheckRequest>) => {
  const gateway = gatewayOf(adapter);
  if (!gateway.check) throw new Error('The adapter gateway checks.');
  return gateway.check(checkRequest(overrides));
};

const done = (fields: Record<string, unknown> = {}): FakeEvent =>
  ({
    type: 'done',
    stop: 'end',
    items: [],
    usage: FAKE_USAGE,
    model: 'acme-strict-2026',
    ...fields,
  }) as FakeEvent;

/** An answer streamed in two pieces, with the message `done` returns for it. */
const answered = (text: string, fields: Record<string, unknown> = {}): FakeEvent[] => [
  { type: 'text', delta: text.slice(0, 5) },
  { type: 'text', delta: text.slice(5) },
  done({
    items: [{ id: 'm_1', type: 'message', role: 'assistant', parts: [{ type: 'text', text }] }],
    ...fields,
  }),
];

async function failure(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error('The check call did not fail.');
}

describe('the call an adapter gets', () => {
  it('has the check’s model, core’s prompt, one user message with the input, and no tools', async () => {
    const adapter = checker([answered(JSON.stringify(VERDICT))], {
      modelSettings: ['model.reasoning.effort'],
    });
    await check(adapter);
    expect(adapter.calls).toHaveLength(1);
    const [call] = adapter.calls;
    expect(call).toMatchObject({
      model: 'vendor/strict',
      settings: { reasoningEffort: 'low' },
      instructions: 'Check the answer.',
      note: undefined,
      tools: [],
      toolChoice: 'none',
      outputSchema: { name: 'commitments', schema: CHECK_SCHEMA },
      maxOutputTokens: 1_000,
      endUser: 'pseudonym',
    });
    expect(call?.settings).not.toHaveProperty('verbosity');
    expect(call?.items).toEqual([
      {
        id: expect.any(String),
        type: 'message',
        role: 'user',
        parts: [{ type: 'text', text: checkRequest().input }],
      },
    ]);
    expect(call?.files.size).toBe(0);
  });

  it('gives a call the adapter cannot change, and leaves the caller’s schema as it was', async () => {
    const schema = structuredClone(CHECK_SCHEMA);
    let changed = false;
    const adapter = checker([
      (call) => {
        try {
          Object.assign(call.outputSchema?.schema ?? {}, { required: [] });
          changed = true;
        } catch {
          changed = false;
        }
        return answered(JSON.stringify(VERDICT));
      },
    ]);
    expect((await check(adapter, { schema })).outcome).toBe('ok');
    expect(changed).toBe(false);
    expect(Object.isFrozen(schema)).toBe(false);
  });
});

describe('what askdare makes of the done', () => {
  it('reads the output as JSON, with the usage, model and charge', async () => {
    const result = await check(checker([answered(JSON.stringify(VERDICT), { costUsd: 0.001 })]));
    expect(result).toEqual({
      outcome: 'ok',
      output: VERDICT,
      model: 'acme-strict-2026',
      usage: FAKE_USAGE,
      costUsd: 0.001,
    });
  });

  it.each([
    ['refusal', 'refused'],
    ['max_output_tokens', 'incomplete'],
    ['tool_calls', 'malformed'],
  ])('reports a stop with %s as %s, without output', async (stop, outcome) => {
    const result = await check(checker([answered(JSON.stringify(VERDICT), { stop })]));
    expect(result).toEqual({
      outcome,
      model: 'acme-strict-2026',
      usage: FAKE_USAGE,
    });
  });

  it.each<[string, FakeEvent[]]>([
    ['text that is no JSON', answered('It is fine.')],
    ['an end without a message', [done()]],
    [
      'an end with empty text',
      [done({ items: [{ id: 'm', type: 'message', role: 'assistant', parts: [] }] })],
    ],
  ])('reports %s as malformed', async (_, events) => {
    expect(await check(checker([events]))).toMatchObject({ outcome: 'malformed' });
  });

  it('reports usage it can’t count as usageMissing', async () => {
    const result = await check(checker([answered(JSON.stringify(VERDICT), { usage: undefined })]));
    expect(result).toMatchObject({ outcome: 'ok', usage: ZERO_USAGE, usageMissing: true });
  });

  it('throws TurnAbortedError when the signal aborts, even for an adapter that ignores it', async () => {
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 20);
    const error = await failure(
      check(checker([[{ type: 'text', delta: '{' }, { type: 'hang' }]], { ignoresAbort: true }), {
        signal: controller.signal,
      }),
    );
    expect(error).toBeInstanceOf(TurnAbortedError);
  });
});

describe('a model the adapter does not mark', () => {
  it('is bot_unavailable at call time, with no call and no model ID in the cause', async () => {
    const adapter = checker([answered(JSON.stringify(VERDICT))], {
      model: () => ({ replies: 'after' }),
    });
    const error = await failure(check(adapter, { model: `acme-${MARKER}` }));
    expect(error).toBeInstanceOf(AskdareError);
    expect((error as AskdareError).code).toBe('bot_unavailable');
    expect(String((error as AskdareError).cause)).toContain(
      "Acme doesn't mark the check's model structuredOutputs: true.",
    );
    expect(String((error as AskdareError).cause)).not.toContain(MARKER);
    expect(adapter.calls).toHaveLength(0);
  });
});

describe('through runCheck', () => {
  it('ends ok and settles the usage', async () => {
    const request = runRequest(gatewayOf(checker([answered(JSON.stringify(VERDICT))])));
    const run = await runCheck(request);
    expect(run).toMatchObject({ outcome: 'ok', verdict: VERDICT, model: 'acme-strict-2026' });
    expect(request.settled).toEqual([FAKE_USAGE]);
  });

  it('keeps the estimate when the usage is missing', async () => {
    const adapter = checker([answered(JSON.stringify(VERDICT), { usage: undefined })]);
    const request = runRequest(gatewayOf(adapter));
    expect(await runCheck(request)).toMatchObject({ outcome: 'ok', usage: undefined });
    expect(request.settled).toEqual([]);
  });

  it.each([
    ['an adapter that stops at the signal', {}],
    ['an adapter that ignores the signal', { ignoresAbort: true }],
  ])('ends failed (timeout) at the deadline, for %s', async (_, options) => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const adapter = checker([[{ type: 'text', delta: '{' }, { type: 'hang' }]], options);
    const request = runRequest(gatewayOf(adapter));
    const pending = runCheck(request);
    await vi.advanceTimersByTimeAsync(CHECK_DEADLINE_MS - 1);
    expect(adapter.calls[0]?.signal.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(await pending).toMatchObject({ outcome: 'failed', reason: 'timeout', called: true });
    expect(adapter.calls[0]?.signal.aborted).toBe(true);
    expect(request.settled).toEqual([]);
    expect(request.errors.map(({ code, message }) => [code, message])).toEqual([
      ['timeout', 'The commitments check failed (TimeoutError).'],
    ]);
  });

  it('ends failed (error) for a model without the flag', async () => {
    const adapter = checker([], { model: () => ({ replies: 'after' }) });
    const request = runRequest(gatewayOf(adapter));
    expect(await runCheck(request)).toMatchObject({ outcome: 'failed', reason: 'error' });
    expect(request.errors.map(({ code }) => code)).toEqual(['bot_unavailable']);
  });
});

describe('at startup (checkBotOnAdapter)', () => {
  const bot = createBot({ id: 'support', model: 'acme-chat', instructions: 'Be brief.' });
  const setup = { conversations: memoryConversations(), files: false, eval: undefined };
  const SETTING = 'guardrails.commitments.model';
  const marked = (id: string) => ({
    replies: 'after' as const,
    structuredOutputs: id === 'acme-strict',
  });

  it('refuses a check model the adapter doesn’t mark structuredOutputs: true, naming the setting', () => {
    const checked = checkedOf(checker([], { model: marked }));
    const refused = () =>
      checkBotOnAdapter(bot, checked, setup, [
        { setting: SETTING, model: 'acme-chat', settings: {} },
      ]);
    expect(refused).toThrow(TypeError);
    expect(refused).toThrow(
      `[askdare] Bot "support" runs on Acme, but ${SETTING}'s model "acme-chat" isn't marked structuredOutputs: true in the provider's models. Pick a model with structured outputs, copy its entry from the docs, or remove ${SETTING}.`,
    );
  });

  it('accepts a check model the adapter marks', () => {
    const checked = checkedOf(checker([], { model: marked }));
    expect(() =>
      checkBotOnAdapter(bot, checked, setup, [
        { setting: SETTING, model: 'acme-strict', settings: {} },
      ]),
    ).not.toThrow();
  });
});
