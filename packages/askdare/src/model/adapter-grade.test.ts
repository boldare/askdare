import { afterEach, describe, expect, it, vi } from 'vitest';
import { AskdareError, TurnAbortedError } from '../errors';
import { GRADER_DEADLINE_MS, graderSchema } from '../eval/grader-output';
import type { GradeRequest } from '../gateway';
import { ZERO_USAGE } from '../usage';
import { adapterGrade } from './adapter-grade';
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
 * The eval grader on an adapter (ADR-0035, decision 3, ADR-0042, decision 8): one call with
 * `outputSchema`, and what askdare makes of its `done`.
 */

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const MARKER = 'Gq8Rt2Zx5Wm';
const CRITERIA = ['correct', 'answerLanguage'];

const checkedOf = (adapter: ModelAdapter): CheckedAdapter => {
  const checked = adapterOf(modelProvider(adapter));
  if (!checked) throw new Error('modelProvider() refused the adapter.');
  return checked;
};

/** An adapter that marks every model `structuredOutputs: true`, unless `options` say otherwise. */
const grader = (script: readonly FakeStep[], options: FakeAdapterOptions = {}): ScriptedAdapter =>
  scriptedAdapter(script, {
    label: 'Acme',
    model: () => ({ replies: 'after', structuredOutputs: true }),
    ...options,
  });

const request = (overrides: Partial<GradeRequest> = {}): GradeRequest => ({
  model: 'acme-grader',
  modelSettings: { reasoningEffort: 'low', verbosity: 'low' },
  instructions: 'Grade the answer.',
  input: '{"untrusted_tool_result":{"finalAnswer":"8 €"}}',
  criteria: CRITERIA,
  maxOutputTokens: 4_000,
  safetyIdentifier: 'pseudonym',
  signal: new AbortController().signal,
  ...overrides,
});

const VERDICTS = {
  correct: { id: 'correct', reasoning: 'Matches the reference.', pass: true },
  answerLanguage: { id: 'answerLanguage', reasoning: 'It is in Polish.', pass: false },
};

const done = (fields: Record<string, unknown> = {}): FakeEvent =>
  ({
    type: 'done',
    stop: 'end',
    items: [],
    usage: FAKE_USAGE,
    model: 'acme-grader-2026',
    ...fields,
  }) as FakeEvent;

/** An answer streamed in two pieces, with the message `done` returns for it. */
const answered = (text: string, fields: Record<string, unknown> = {}): FakeEvent[] => [
  { type: 'text', delta: text.slice(0, 5) },
  { type: 'text', delta: text.slice(5) },
  done({
    items: [
      { id: 'm_1', type: 'message', role: 'assistant', parts: [{ type: 'text', text }] },
      { id: 'n_1', type: 'native', provider: 'fake', covers: ['m_1'], data: { said: text } },
    ],
    ...fields,
  }),
];

const grade = (adapter: ModelAdapter, overrides?: Partial<GradeRequest>) =>
  adapterGrade(checkedOf(adapter), request(overrides));

async function failure(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error('The grader call did not fail.');
}

describe('the call an adapter gets', () => {
  it("has the grader's model, its prompt, one user message with the input, and no tools", async () => {
    const adapter = grader([answered(JSON.stringify(VERDICTS))], {
      modelSettings: ['model.reasoning.effort'],
    });
    await grade(adapter);
    const [call] = adapter.calls;
    expect(adapter.calls).toHaveLength(1);
    expect(call).toMatchObject({
      model: 'acme-grader',
      settings: { reasoningEffort: 'low' },
      instructions: 'Grade the answer.',
      note: undefined,
      tools: [],
      toolChoice: 'none',
      outputSchema: { name: 'grades', schema: graderSchema(CRITERIA) },
      maxOutputTokens: 4_000,
      endUser: 'pseudonym',
    });
    expect(call?.settings).not.toHaveProperty('verbosity');
    expect(call?.items).toEqual([
      {
        id: expect.any(String),
        type: 'message',
        role: 'user',
        parts: [{ type: 'text', text: request().input }],
      },
    ]);
    expect(call?.files.size).toBe(0);
    expect(call?.signal).toBeInstanceOf(AbortSignal);
  });

  it('gives a call the adapter cannot change', async () => {
    const changes: boolean[] = [];
    const attempt = (change: () => void): void => {
      try {
        change();
        changes.push(true);
      } catch {
        changes.push(false);
      }
    };
    const adapter = grader([
      (call) => {
        attempt(() => Object.assign(call, { model: 'other' }));
        attempt(() => Object.assign(call.outputSchema?.schema ?? {}, { required: [] }));
        attempt(() => Object.assign(call.items[0] ?? {}, { role: 'developer' }));
        attempt(() => (call.tools as unknown[]).push({ name: 'run' }));
        return answered(JSON.stringify(VERDICTS));
      },
    ]);
    expect((await grade(adapter)).outcome).toBe('graded');
    expect(changes).toEqual([false, false, false, false]);
  });

  it('gives the same call for the same request', async () => {
    const adapter = grader([answered(JSON.stringify(VERDICTS))]);
    await grade(adapter);
    await grade(adapter);
    const [first, second] = adapter.calls.map(({ signal: _, ...call }) => call);
    expect(second).toEqual(first);
  });
});

describe('what askdare makes of the done', () => {
  it('reads the verdicts in the order of the criteria, with the usage and model', async () => {
    const result = await grade(
      grader([
        answered(
          JSON.stringify({ answerLanguage: VERDICTS.answerLanguage, correct: VERDICTS.correct }),
        ),
      ]),
    );
    expect(result).toEqual({
      outcome: 'graded',
      verdicts: [VERDICTS.correct, VERDICTS.answerLanguage],
      model: 'acme-grader-2026',
      usage: FAKE_USAGE,
    });
  });

  it('reads the text of every assistant message of the done, and nothing else', async () => {
    const text = JSON.stringify(VERDICTS);
    const result = await grade(
      grader([
        [
          { type: 'text', delta: text },
          done({
            items: [
              { id: 'u', type: 'message', role: 'user', parts: [{ type: 'text', text: '{' }] },
              {
                id: 'm_1',
                type: 'message',
                role: 'assistant',
                parts: [{ type: 'text', text: text.slice(0, 20) }],
              },
              {
                id: 'm_2',
                type: 'message',
                role: 'assistant',
                parts: [
                  { type: 'text', text: text.slice(20) },
                  { type: 'file', fileId: 'f', kind: 'pdf' },
                ],
              },
            ],
          }),
        ],
      ]),
    );
    expect(result.outcome).toBe('graded');
  });

  it.each([
    ['refusal', 'refused'],
    ['max_output_tokens', 'incomplete'],
    ['tool_calls', 'malformed'],
  ])('reports a stop with %s as %s, without verdicts', async (stop, outcome) => {
    const result = await grade(grader([answered(JSON.stringify(VERDICTS), { stop })]));
    expect(result).toMatchObject({ outcome, verdicts: [], usage: FAKE_USAGE });
  });

  it.each<[string, FakeEvent[]]>([
    ['text that is no JSON', answered('Both pass.')],
    ['JSON that is no object', answered('[1, 2]')],
    ['a missing criterion', answered(JSON.stringify({ correct: VERDICTS.correct }))],
    [
      'a verdict without its pass',
      answered(JSON.stringify({ ...VERDICTS, correct: { id: 'correct', reasoning: 'Yes.' } })),
    ],
    [
      'a verdict under another ID',
      answered(JSON.stringify({ ...VERDICTS, correct: { ...VERDICTS.correct, id: 'other' } })),
    ],
    ['no message', [done()]],
    ['empty text', [done({ items: [{ id: 'm', type: 'message', role: 'assistant', parts: [] }] })]],
    ['items that are no list', [done({ items: 'nothing' })]],
  ])('reports %s as malformed', async (_, events) => {
    const result = await grade(grader([events]));
    expect(result).toMatchObject({ outcome: 'malformed', verdicts: [], usage: FAKE_USAGE });
  });

  it.each([
    ['no usage', { usage: undefined }],
    ['usage that cannot be true', { usage: { ...FAKE_USAGE, inputTokens: -1 } }],
    ['zero input tokens', { usage: { ...FAKE_USAGE, inputTokens: 0, cachedInputTokens: 0 } }],
  ])('reports usageMissing and zero usage for %s', async (_, fields) => {
    const result = await grade(grader([answered(JSON.stringify(VERDICTS), fields)]));
    expect(result).toMatchObject({ outcome: 'graded', usage: ZERO_USAGE, usageMissing: true });
  });

  it('keeps a cost of 0 and up, and drops a negative one, one that is not finite, and a long model name', async () => {
    const graded = (fields: Record<string, unknown>) =>
      grade(grader([answered(JSON.stringify(VERDICTS), fields)]));
    expect(await graded({ costUsd: 0.0012 })).toMatchObject({ costUsd: 0.0012 });
    expect(await graded({ costUsd: 0 })).toMatchObject({ costUsd: 0 });
    for (const costUsd of [-0.01, Number.NaN, Number.POSITIVE_INFINITY, '0.01']) {
      expect(await graded({ costUsd })).not.toHaveProperty('costUsd');
    }
    expect((await graded({ model: 'm'.repeat(201) })).model).toBeUndefined();
  });
});

describe('a model the adapter does not mark', () => {
  it.each<[string, NonNullable<FakeAdapterOptions['model']>]>([
    ['without structuredOutputs', () => ({ replies: 'after' })],
    ['with structuredOutputs false', () => ({ replies: 'after', structuredOutputs: false })],
    [
      'with a structuredOutputs that is no boolean',
      () => ({ replies: 'after', structuredOutputs: 'yes' }) as never,
    ],
    [
      'whose capabilities.model() throws',
      () => {
        throw new Error(`No such model ${MARKER}.`);
      },
    ],
    [
      'whose capabilities.model() returns a promise',
      (async () => ({ replies: 'after', structuredOutputs: true })) as never,
    ],
  ])('is bot_unavailable %s, with no call', async (_, model) => {
    const adapter = grader([answered(JSON.stringify(VERDICTS))], { model });
    const error = await failure(grade(adapter));
    expect(error).toBeInstanceOf(AskdareError);
    expect((error as AskdareError).code).toBe('bot_unavailable');
    expect(String((error as AskdareError).cause)).not.toContain(MARKER);
    expect(adapter.calls).toHaveLength(0);
  });

  it('leaves no unhandled rejection when capabilities.model() returns a promise that rejects', async () => {
    const unhandled: unknown[] = [];
    const listen = (reason: unknown) => void unhandled.push(reason);
    process.on('unhandledRejection', listen);
    try {
      const model = (async () => {
        throw new Error(`No such model ${MARKER}.`);
      }) as never;
      const error = await failure(grade(grader([], { model })));
      expect((error as AskdareError).code).toBe('bot_unavailable');
      // Node reports an unhandled rejection after the microtasks, before the next timer.
      await new Promise((done) => setTimeout(done, 5));
    } finally {
      process.off('unhandledRejection', listen);
    }
    expect(unhandled).toEqual([]);
  });

  it('is asked about the grader model, not another', async () => {
    const model = vi.fn((id: string) => ({
      replies: 'after' as const,
      structuredOutputs: id === 'acme-grader',
    }));
    const adapter = grader([answered(JSON.stringify(VERDICTS))], { model });
    expect((await grade(adapter)).outcome).toBe('graded');
    expect(model).toHaveBeenLastCalledWith('acme-grader');
    const error = await failure(grade(adapter, { model: 'acme-other' }));
    expect((error as AskdareError).code).toBe('bot_unavailable');
  });
});

describe('a grader call that fails', () => {
  it('maps a configuration failure to bot_unavailable, and logs only what classify says', async () => {
    const broken = Object.assign(new Error(`The key ${MARKER} is wrong.`), {
      name: 'FakeConfigurationError',
    });
    const error = await failure(grade(grader([[{ type: 'throw', error: broken }]])));
    expect(error).toBeInstanceOf(AskdareError);
    expect((error as AskdareError).code).toBe('bot_unavailable');
    expect(String((error as AskdareError).cause)).toContain('Acme failed the request.');
    expect(JSON.stringify(error)).not.toContain(MARKER);
    expect(String((error as AskdareError).cause)).not.toContain(MARKER);
  });

  it('classifies an error that respond throws before it returns', async () => {
    const error = await failure(grade(grader([], { throws: new Error(`Broke ${MARKER}.`) })));
    expect((error as AskdareError).code).toBe('upstream_error');
    expect(String((error as AskdareError).cause)).not.toContain(MARKER);
  });

  it.each<[string, FakeEvent[], RegExp]>([
    [
      'an unknown stop',
      answered(JSON.stringify(VERDICTS), { stop: 'paused' }),
      /unknown stop reason/,
    ],
    [
      'a stream without done',
      [{ type: 'text', delta: JSON.stringify(VERDICTS) }],
      /ended without done/,
    ],
    [
      // The done that follows holds valid grades, so only the cap can end this call.
      'streamed text over the cap',
      [
        { type: 'text', delta: 'x'.repeat(1_000_001) },
        { type: 'text', delta: 'x'.repeat(1_000_000) },
        ...answered(JSON.stringify(VERDICTS)).slice(-1),
      ],
      /streamed more than 2000000 characters/,
    ],
    [
      'answer text over the cap',
      [
        done({
          items: [
            {
              id: 'm',
              type: 'message',
              role: 'assistant',
              parts: [{ type: 'text', text: 'x'.repeat(2_000_001) }],
            },
          ],
        }),
      ],
      /answered with more than 2000000 characters/,
    ],
  ])('ends with upstream_error for %s', async (_, events, cause) => {
    const error = await failure(grade(grader([events])));
    expect(error).toBeInstanceOf(AskdareError);
    expect((error as AskdareError).code).toBe('upstream_error');
    expect(String((error as AskdareError).cause)).toMatch(cause);
  });

  it('grades streamed text up to the cap', async () => {
    const result = await grade(
      grader([
        [
          { type: 'text', delta: 'x'.repeat(2_000_000) },
          ...answered(JSON.stringify(VERDICTS)).slice(-1),
        ],
      ]),
    );
    expect(result.outcome).toBe('graded');
  });

  it('reads no event after the first done', async () => {
    const result = await grade(
      grader([[...answered(JSON.stringify(VERDICTS)), done({ stop: 'refusal' })]]),
    );
    expect(result.outcome).toBe('graded');
  });

  it('ends with TurnAbortedError when the caller aborts, even when the adapter ignores the signal', async () => {
    const controller = new AbortController();
    setTimeout(() => controller.abort(new DOMException('The CLI left.', 'AbortError')), 20);
    const started = Date.now();
    const error = await failure(
      grade(grader([[{ type: 'text', delta: '{' }, { type: 'hang' }]], { ignoresAbort: true }), {
        signal: controller.signal,
      }),
    );
    expect(error).toBeInstanceOf(TurnAbortedError);
    expect(Date.now() - started).toBeLessThan(2_000);
  });

  it.each([
    ['an adapter that stops at the signal', {}],
    ['an adapter that ignores the signal', { ignoresAbort: true }],
  ])('ends with timeout at the deadline, for %s', async (_, options) => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const adapter = grader([[{ type: 'text', delta: '{' }, { type: 'hang' }]], options);
    const settled = failure(grade(adapter));
    await vi.advanceTimersByTimeAsync(GRADER_DEADLINE_MS - 1);
    expect(adapter.calls[0]?.signal.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    const error = await settled;
    expect(error).toBeInstanceOf(AskdareError);
    expect((error as AskdareError).code).toBe('timeout');
    expect(adapter.calls[0]?.signal.aborted).toBe(true);
  });

  it('lets timers run while an adapter yields events that are always ready', async () => {
    const adapter: ModelAdapter = {
      ...grader([]),
      respond: () =>
        (async function* () {
          for (let index = 0; index < 1_000; index += 1) yield { type: 'reasoning', delta: '.' };
          yield* answered(JSON.stringify(VERDICTS));
        })() as AsyncIterable<never>,
    };
    const timer = vi.fn();
    setTimeout(timer, 0);
    expect((await grade(adapter)).outcome).toBe('graded');
    expect(timer).toHaveBeenCalled();
  });
});
