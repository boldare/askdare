/*
 * Adapters for askdare's own tests, never exported: one that plays a script of events per call,
 * and one that plays each scenario of the contract suite, with options to break each rule.
 */
import type { ReasoningEffort } from '../bot/model-settings';
import type { ModelAdapterScenario } from '../testing/model-adapter-contract';
import type { RepliesMode } from '../turn/port';
import type { ModelSettingName } from './model-provider';
import type { ModelAdapter, ModelCall, ModelEvent, ModelFailure } from './port';

type Done = Extract<ModelEvent, { readonly type: 'done' }>;

/** An event a script plays: one of the port's, or a way to fail. */
export type FakeEvent =
  | ModelEvent
  /** Throws this error, as a connection that breaks. */
  | { readonly type: 'throw'; readonly error: unknown }
  /** Waits forever, whatever the signal says. */
  | { readonly type: 'hang' }
  /** Yields an event of a type the port doesn't have. */
  | { readonly type: 'unknown' };

/** One call's events, or a function of the call that gives them. */
export type FakeStep =
  | readonly FakeEvent[]
  | ((call: ModelCall) => readonly FakeEvent[] | Promise<readonly FakeEvent[]>);

export interface FakeAdapterOptions {
  readonly id?: string;
  readonly version?: string;
  readonly label?: string;
  readonly appendOnly?: boolean;
  readonly inlineFiles?: boolean;
  readonly modelSettings?: readonly ModelSettingName[];
  readonly reasoningEfforts?: readonly ReasoningEffort[];
  /** 1,024 by default, as much as a bot's `limits.maxOutputTokens`, so reservations stay the same. */
  readonly defaultMaxOutputTokens?: number;
  readonly replies?: RepliesMode;
  readonly model?: ModelAdapter['capabilities']['model'];
  /** Plays every event even after the signal aborted. */
  readonly ignoresAbort?: boolean;
  /** Throws this before `respond` returns. */
  readonly throws?: unknown;
  readonly classify?: (error: unknown) => ModelFailure;
  readonly diagnose?: ModelAdapter['diagnose'];
}

/** A fake adapter, with every call it got. */
export interface ScriptedAdapter extends ModelAdapter {
  readonly calls: ModelCall[];
}

/** The error a broken stream throws. */
export class BrokenStreamError extends Error {
  override readonly name: 'BrokenStreamError' = 'BrokenStreamError';
}

export const FAKE_USAGE: NonNullable<Done['usage']> = {
  inputTokens: 120,
  cachedInputTokens: 20,
  cacheWriteTokens: 0,
  outputTokens: 30,
  reasoningTokens: 10,
};

const forever = (): Promise<never> => new Promise<never>(() => undefined);

/** An adapter that answers each call with the next step of `script`, the last one again after it. */
export function scriptedAdapter(
  script: readonly FakeStep[],
  options: FakeAdapterOptions = {},
): ScriptedAdapter {
  const calls: ModelCall[] = [];
  return {
    id: options.id ?? 'fake',
    version: options.version ?? '1.0.0',
    label: options.label ?? 'Fake',
    calls,
    capabilities: {
      appendOnly: options.appendOnly ?? false,
      inlineFiles: options.inlineFiles ?? true,
      modelSettings: options.modelSettings ?? ['model.reasoning.effort', 'model.verbosity'],
      ...(options.reasoningEfforts ? { reasoningEfforts: options.reasoningEfforts } : {}),
      defaultMaxOutputTokens: options.defaultMaxOutputTokens ?? 1_024,
      model: options.model ?? (() => ({ replies: options.replies ?? 'after' })),
    },
    respond(call) {
      if (options.throws !== undefined) throw options.throws;
      calls.push(call);
      const step = script[calls.length - 1] ?? script.at(-1) ?? [];
      return (async function* () {
        const events = typeof step === 'function' ? await step(call) : step;
        for (const event of events) {
          if (!options.ignoresAbort && call.signal.aborted) throw call.signal.reason;
          if (event.type === 'throw') throw event.error;
          if (event.type === 'hang') await forever();
          yield event as ModelEvent;
          // A real stream takes time between events.
          await new Promise((resolve) => setTimeout(resolve, 0));
        }
      })();
    },
    classify:
      options.classify ??
      ((error) =>
        error instanceof Error && error.name === 'FakeConfigurationError'
          ? { kind: 'configuration', advice: 'Check the fake key.' }
          : { kind: 'temporary' }),
    diagnose:
      options.diagnose ?? (async () => [{ status: 'ok', title: 'The fake provider answers.' }]),
  };
}

/** The rules a fake can break, each caught by one test of the contract suite. */
export type BrokenRule =
  | 'stored-text'
  | 'second-done'
  | 'event-after-done'
  | 'no-done'
  | 'foreign-native'
  | 'covers-outside'
  | 'data-not-json'
  | 'long-call-id'
  | 'zero-usage'
  | 'ignores-abort'
  | 'broken-as-configuration'
  | 'needs-output-limit'
  | 'cut-without-limit'
  | 'silent-without-limit';

const done = (
  fields: Omit<Done, 'type' | 'usage' | 'model'> & Pick<Partial<Done>, 'usage'>,
  call: ModelCall,
): Done => ({
  type: 'done',
  usage: FAKE_USAGE,
  model: `${call.model}-2026`,
  ...fields,
});

/** The events of one scenario, as a provider that keeps every rule plays it, unless one breaks. */
function scenarioEvents(
  scenario: ModelAdapterScenario,
  call: ModelCall,
  id: string,
  breaks: BrokenRule | undefined,
): FakeEvent[] {
  switch (scenario) {
    case 'text': {
      const unlimited = call.maxOutputTokens === undefined;
      if (breaks === 'needs-output-limit' && unlimited) {
        return [{ type: 'throw', error: new TypeError('max_tokens must be a number.') }];
      }
      if (breaks === 'silent-without-limit' && unlimited) {
        return [done({ stop: 'end', items: [] }, call)];
      }
      const stored = breaks === 'stored-text' ? 'Hello there! Visit example.com.' : 'Hello there!';
      const end = done(
        {
          stop: breaks === 'cut-without-limit' && unlimited ? 'max_output_tokens' : 'end',
          ...(breaks === 'zero-usage'
            ? { usage: { ...FAKE_USAGE, inputTokens: 0, cachedInputTokens: 0 } }
            : {}),
          items: [
            {
              id: 'msg_1',
              type: 'message',
              role: 'assistant',
              parts: [{ type: 'text', text: stored }],
            },
            {
              id: 'nat_1',
              type: 'native',
              provider: breaks === 'foreign-native' ? 'openai' : id,
              family: call.model,
              covers: [breaks === 'covers-outside' ? 'msg_elsewhere' : 'msg_1'],
              data:
                breaks === 'data-not-json'
                  ? { tokens: 1n }
                  : { content: [{ type: 'text', text: stored }] },
            },
          ],
        },
        call,
      );
      const events: FakeEvent[] = [
        { type: 'reasoning', delta: 'The visitor greets me.' },
        { type: 'text', delta: 'Hello' },
        { type: 'text', delta: ' there!' },
      ];
      if (breaks === 'no-done') return events;
      if (breaks === 'second-done') return [...events, end, end];
      if (breaks === 'event-after-done') return [...events, end, { type: 'text', delta: ' Bye.' }];
      return [...events, end];
    }
    case 'parallel_calls': {
      const [first, second] = call.tools;
      const calls = [first, second].flatMap((tool, index) =>
        tool
          ? [
              {
                id: `itm_call_${index + 1}`,
                type: 'call' as const,
                callId: `call_${index + 1}${breaks === 'long-call-id' ? 'x'.repeat(128) : ''}`,
                name: tool.name,
                arguments: '{"city":"Oslo"}',
              },
            ]
          : [],
      );
      return [
        ...calls.map((each): FakeEvent => ({ type: 'call', callId: each.callId, name: each.name })),
        done(
          {
            stop: 'tool_calls',
            items: [
              ...calls,
              {
                id: 'nat_calls',
                type: 'native',
                provider: id,
                family: call.model,
                covers: calls.map((each) => each.id),
                data: { calls: calls.map((each) => each.callId) },
              },
            ],
          },
          call,
        ),
      ];
    }
    case 'replay': {
      const answered = call.items.filter((item) => item.type === 'call_output').length;
      const text = answered > 1 ? 'It is 12 °C and cloudy in Oslo, ' : 'I could not look it up, ';
      return [
        { type: 'text', delta: text },
        { type: 'text', delta: 'at 14:05.' },
        done(
          {
            stop: 'end',
            items: [
              {
                id: 'msg_replay',
                type: 'message',
                role: 'assistant',
                parts: [{ type: 'text', text: `${text}at 14:05.` }],
              },
            ],
          },
          call,
        ),
      ];
    }
    case 'max_output_tokens':
      return [
        { type: 'text', delta: 'It is' },
        done(
          {
            stop: 'max_output_tokens',
            items: [
              {
                id: 'msg_cut',
                type: 'message',
                role: 'assistant',
                parts: [{ type: 'text', text: 'It is' }],
              },
            ],
          },
          call,
        ),
      ];
    case 'refusal':
      return [
        { type: 'text', delta: "I can't help with that." },
        done(
          {
            stop: 'refusal',
            items: [
              {
                id: 'msg_refused',
                type: 'message',
                role: 'assistant',
                parts: [{ type: 'refusal', text: "I can't help with that." }],
              },
            ],
          },
          call,
        ),
      ];
    case 'broken_stream':
      return [
        { type: 'text', delta: 'Hel' },
        { type: 'throw', error: new BrokenStreamError('The connection broke.') },
      ];
  }
}

/** A fake adapter that plays one scenario of the contract suite on every call. */
export function fakeAdapter(
  scenario: ModelAdapterScenario,
  options: FakeAdapterOptions & { readonly breaks?: BrokenRule | undefined } = {},
): ScriptedAdapter {
  const { breaks, ...rest } = options;
  const id = rest.id ?? 'fake';
  return scriptedAdapter([(call) => scenarioEvents(scenario, call, id, breaks)], {
    ...rest,
    ...(breaks === 'ignores-abort' ? { ignoresAbort: true } : {}),
    ...(breaks === 'broken-as-configuration'
      ? { classify: () => ({ kind: 'configuration', advice: 'Check the fake key.' }) }
      : {}),
  });
}
