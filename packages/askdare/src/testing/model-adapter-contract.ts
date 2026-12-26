import type { StoredItem } from '../conversations/port';
import { modelProvider } from '../model/model-provider';
import type { ModelAdapter, ModelCall, ModelEvent, ModelFailure } from '../model/port';
import type { ContractRunner } from './runner';

/**
 * What the adapter's upstream plays in a test of `modelAdapterContract`:
 * - `text`: an answer in at least two text events.
 * - `parallel_calls`: both of the call's tools called in one response.
 * - `replay`: an answer in text, to the `parallel_calls` answer sent back with an output for each
 *   call.
 * - `max_output_tokens`: an answer cut off at the output limit.
 * - `refusal`: the model declines.
 * - `broken_stream`: the connection breaks after some text.
 *
 * @experimental A minor release may change it until 1.0.
 */
export type ModelAdapterScenario =
  'text' | 'parallel_calls' | 'replay' | 'max_output_tokens' | 'refusal' | 'broken_stream';

/** @experimental A minor release may change it until 1.0. */
export interface ModelAdapterContractOptions extends ContractRunner {
  /** The model ID every call sends: askdare names no model. */
  readonly model: string;
  /**
   * How long an aborted call may take to end, in milliseconds. Each test may take twice as long.
   * Default 5,000.
   */
  readonly timeoutMs?: number | undefined;
}

type Done = Extract<ModelEvent, { readonly type: 'done' }>;
type Fields = Readonly<Record<string, unknown>>;

/** What one call yielded, and what it threw. */
interface Run {
  readonly events: readonly Fields[];
  readonly threw: boolean;
  readonly error: unknown;
  /** The iteration was still running at the deadline. */
  readonly late: boolean;
}

const KINDS: readonly ModelFailure['kind'][] = [
  'configuration',
  'too_long',
  'blocked',
  'temporary',
];
const MAX_TOKENS = 2_500_000;

const TOOLS: ModelCall['tools'] = ['get_weather', 'get_time'].map((name) => ({
  name,
  description:
    name === 'get_weather' ? 'The current weather in a city.' : 'The local time in a city.',
  parameters: {
    type: 'object',
    properties: { city: { type: 'string', description: 'The city, in English.' } },
    required: ['city'],
    additionalProperties: false,
  },
}));

const QUESTION: StoredItem = {
  id: 'itm_contract_question',
  type: 'message',
  role: 'user',
  parts: [
    {
      type: 'text',
      text: 'What are the weather and the local time in Oslo? Use both tools at once.',
    },
  ],
};

/** Freezes plain objects and arrays, but not the signal or the map. */
function deepFrozen<T>(value: T): T {
  if (typeof value !== 'object' || value === null || Object.isFrozen(value)) return value;
  const prototype: unknown = Object.getPrototypeOf(value);
  if (!Array.isArray(value) && prototype !== Object.prototype && prototype !== null) return value;
  for (const each of Object.values(value)) deepFrozen(each);
  return Object.freeze(value);
}

const isObject = (value: unknown): value is Fields => typeof value === 'object' && value !== null;
const typeOf = (event: Fields): unknown => event['type'];
const doneOf = (run: Run): Done | undefined =>
  run.events.find((event) => typeOf(event) === 'done') as Done | undefined;
const streamedText = (run: Run): string =>
  run.events
    .filter((event) => typeOf(event) === 'text')
    .map((event) => String(event['delta']))
    .join('');
const storedText = (items: readonly StoredItem[]): string =>
  items
    .flatMap((item) =>
      item.type === 'message' ? item.parts.map((part) => ('text' in part ? part.text : '')) : [],
    )
    .join('');
const callsOf = (done: Done | undefined): Extract<StoredItem, { readonly type: 'call' }>[] =>
  (done?.items ?? []).flatMap((item) => (item.type === 'call' ? [item] : []));

const parses = (text: string): boolean => {
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
};

const isJsonObject = (text: string): boolean => {
  try {
    const value: unknown = JSON.parse(text);
    return isObject(value) && !Array.isArray(value);
  } catch {
    return false;
  }
};

/** Whether a value has a JSON form, which is what a store keeps of a native item's `data`. */
const isJson = (value: unknown): boolean => {
  try {
    return typeof (JSON.stringify(value) as string | undefined) === 'string';
  } catch {
    return false;
  }
};

/** The longest call ID the chat's protocol carries. */
const MAX_CALL_ID = 128;

/** What is wrong with the items of a `done`: empty when nothing is. */
function itemProblems(items: unknown, provider: string): string[] {
  if (!Array.isArray(items)) return ['items is not a list'];
  const problems: string[] = [];
  const ids = new Map<string, number>();
  for (const item of items as unknown[]) {
    const id = isObject(item) ? item['id'] : undefined;
    if (typeof id === 'string' && id !== '') ids.set(id, (ids.get(id) ?? 0) + 1);
  }
  const neutral = new Set(
    (items as unknown[]).flatMap((item) =>
      isObject(item) && item['type'] !== 'native' && typeof item['id'] === 'string'
        ? [item['id']]
        : [],
    ),
  );
  (items as unknown[]).forEach((item, index) => {
    const at = `items[${index}]`;
    if (!isObject(item)) {
      problems.push(`${at} is not an object`);
      return;
    }
    const id = item['id'];
    if (typeof id !== 'string' || id === '') problems.push(`${at} has no ID`);
    else if (ids.get(id) !== 1) problems.push(`${at} shares its ID with another item`);
    switch (item['type']) {
      case 'message': {
        const parts = item['parts'];
        if (item['role'] !== 'assistant') problems.push(`${at} is not an assistant message`);
        if (
          !Array.isArray(parts) ||
          !parts.every(
            (part: unknown) =>
              isObject(part) &&
              (part['type'] === 'text' || part['type'] === 'refusal') &&
              typeof part['text'] === 'string',
          )
        ) {
          problems.push(`${at} has parts other than text and refusal`);
        }
        break;
      }
      case 'call':
        if (
          typeof item['callId'] !== 'string' ||
          item['callId'] === '' ||
          typeof item['name'] !== 'string' ||
          item['name'] === '' ||
          typeof item['arguments'] !== 'string'
        ) {
          problems.push(`${at} is a call without a callId, name or arguments`);
        } else if (item['callId'].length > MAX_CALL_ID) {
          problems.push(`${at} has a callId over ${MAX_CALL_ID} characters`);
        }
        break;
      case 'native': {
        if (item['provider'] !== provider) problems.push(`${at} is another provider's native item`);
        if (item['kind'] !== undefined) problems.push(`${at} is a native item with a kind`);
        if (!isJson(item['data'])) problems.push(`${at} has data that is not a JSON value`);
        const covers = item['covers'];
        if (
          covers !== undefined &&
          !(
            Array.isArray(covers) &&
            covers.every((covered: unknown) => typeof covered === 'string' && neutral.has(covered))
          )
        ) {
          problems.push(`${at} covers items outside its done`);
        }
        break;
      }
      default:
        problems.push(`${at} is neither an assistant message, a call nor a native item`);
    }
  });
  return problems;
}

/** What is wrong with a `done`'s usage: empty when nothing is. */
function usageProblems(usage: unknown): string[] {
  if (!isObject(usage)) return ['usage is missing'];
  const count = (name: string): number | undefined => {
    const value = usage[name];
    return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= MAX_TOKENS
      ? value
      : undefined;
  };
  const names = [
    'inputTokens',
    'cachedInputTokens',
    'cacheWriteTokens',
    'outputTokens',
    'reasoningTokens',
  ];
  const problems = names.flatMap((name) =>
    count(name) === undefined ? [`usage.${name} is not a whole number from 0 to 2,500,000`] : [],
  );
  const part = (name: string, whole: string): void => {
    if ((count(name) ?? 0) > (count(whole) ?? 0)) problems.push(`usage.${name} exceeds ${whole}`);
  };
  if (count('inputTokens') === 0) problems.push('usage.inputTokens is 0 for a call that happened');
  if (count('outputTokens') === 0) problems.push('usage.outputTokens is 0 for an answer');
  part('cachedInputTokens', 'inputTokens');
  part('cacheWriteTokens', 'inputTokens');
  part('reasoningTokens', 'outputTokens');
  return problems;
}

/**
 * The behaviour every `ModelAdapter` must have (ADR-0047, decision 1). Run it from your adapter's
 * tests, with your runner's `describe`, `it` and `expect`, and a fake of your provider's API that
 * plays the scenario `create` gets:
 *
 * ```ts
 * import { modelAdapterContract } from '@boldare/askdare/testing';
 * import { describe, expect, it } from 'vitest';
 *
 * modelAdapterContract('my adapter', (scenario) => myAdapter({ fetch: fakeApi(scenario) }), {
 *   describe,
 *   it,
 *   expect,
 *   model: 'my-model',
 * });
 * ```
 *
 * Every call has a visitor's question, two tools with JSON Schemas and `toolChoice: 'auto'`. Its
 * plain objects and arrays are frozen, so an adapter that changes its input fails. One test sends
 * no `maxOutputTokens`, as askdare does for a bot without a limit of its own.
 *
 * @experimental A minor release may change it until 1.0.
 */
export function modelAdapterContract(
  name: string,
  create: (scenario: ModelAdapterScenario) => ModelAdapter | Promise<ModelAdapter>,
  options: ModelAdapterContractOptions,
): void {
  const { describe, it, expect, model } = options;
  const timeoutMs = options.timeoutMs ?? 5_000;
  const test = (title: string, body: () => Promise<void>): void => it(title, body, timeoutMs * 2);

  /** `limit` is an object, so that an undefined `maxOutputTokens` stays undefined. */
  const call = (
    signal: AbortSignal,
    items: readonly StoredItem[] = [QUESTION],
    limit: { readonly maxOutputTokens: number | undefined } = { maxOutputTokens: 1_024 },
  ): ModelCall =>
    deepFrozen({
      model,
      settings: {},
      instructions: 'You answer questions about cities. Be brief.',
      note: undefined,
      items: structuredClone(items),
      files: new Map(),
      tools: structuredClone(TOOLS),
      toolChoice: 'auto' as const,
      maxOutputTokens: limit.maxOutputTokens,
      endUser: 'f3a1c09b'.repeat(8),
      signal,
    });

  /**
   * Every event of one call, until it ends or throws, or until `timeoutMs` passes. `started` runs
   * after the first event.
   */
  const play = async (
    adapter: ModelAdapter,
    request: ModelCall,
    started?: () => void,
  ): Promise<Run> => {
    const events: Fields[] = [];
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<'late'>((done) => {
      timer = setTimeout(() => done('late'), timeoutMs);
    });
    let iterator: AsyncIterator<ModelEvent> | undefined;
    const iterate = async (): Promise<Omit<Run, 'late'>> => {
      try {
        iterator = adapter.respond(request)[Symbol.asyncIterator]();
        for (;;) {
          const next = await iterator.next();
          if (next.done) return { events, threw: false, error: undefined };
          events.push(isObject(next.value) ? next.value : { type: undefined });
          if (events.length === 1) started?.();
        }
      } catch (error) {
        return { events, threw: true, error };
      }
    };
    try {
      const result = await Promise.race([iterate(), late]);
      if (result === 'late') {
        iterator?.return?.()?.catch(() => undefined);
        return { events, threw: false, error: undefined, late: true };
      }
      return { ...result, late: false };
    } finally {
      clearTimeout(timer);
    }
  };

  const playScenario = async (scenario: ModelAdapterScenario): Promise<Run> =>
    play(
      await create(scenario),
      call(new AbortController().signal, [QUESTION], {
        maxOutputTokens: scenario === 'max_output_tokens' ? 16 : 1_024,
      }),
    );

  const finished = (run: Run): Done => {
    expect({ threw: run.threw, late: run.late }).toEqual({ threw: false, late: false });
    const done = doneOf(run);
    expect(done === undefined).toBe(false);
    return done as Done;
  };

  describe(`${name} (ModelAdapter contract)`, () => {
    test('modelProvider() accepts the adapter', async () => {
      const adapter = await create('text');
      expect(typeof modelProvider(adapter)).toBe('object');
    });

    test('text: yields text events, then exactly one done with stop end and nothing after it', async () => {
      const run = await playScenario('text');
      finished(run);
      const types = run.events.map(typeOf);
      expect(types.filter((type) => type === 'done')).toHaveLength(1);
      expect(types.at(-1)).toBe('done');
      expect(types.slice(0, -1).every((type) => type === 'text' || type === 'reasoning')).toBe(
        true,
      );
      expect(types.filter((type) => type === 'text').length).toBeGreaterThan(1);
      expect(doneOf(run)?.stop).toBe('end');
    });

    test('text: stores exactly the text it streamed', async () => {
      const run = await playScenario('text');
      const done = finished(run);
      expect(streamedText(run).length).toBeGreaterThan(0);
      expect(storedText(done.items)).toBe(streamedText(run));
    });

    test('text: returns only valid items', async () => {
      const adapter = await create('text');
      const done = finished(await play(adapter, call(new AbortController().signal)));
      expect(itemProblems(done.items, adapter.id)).toEqual([]);
    });

    test('text: reports valid usage', async () => {
      const done = finished(await playScenario('text'));
      expect(usageProblems(done.usage)).toEqual([]);
    });

    test('text: reports a valid model and cost, when it reports them', async () => {
      const done = finished(await playScenario('text'));
      const { model: answered, costUsd } = done;
      expect(
        answered === undefined ||
          (typeof answered === 'string' && answered.length > 0 && answered.length <= 200),
      ).toBe(true);
      expect(
        costUsd === undefined ||
          (typeof costUsd === 'number' && Number.isFinite(costUsd) && costUsd >= 0),
      ).toBe(true);
    });

    test('text: answers with its own output limit when maxOutputTokens is undefined', async () => {
      const run = await play(
        await create('text'),
        call(new AbortController().signal, [QUESTION], { maxOutputTokens: undefined }),
      );
      const done = finished(run);
      expect(run.events.filter((event) => typeOf(event) === 'done')).toHaveLength(1);
      expect(done.stop).toBe('end');
      expect(streamedText(run).length).toBeGreaterThan(0);
      expect(storedText(done.items)).toBe(streamedText(run));
    });

    test('parallel calls: stop with tool_calls, with at least two calls of different IDs', async () => {
      const done = finished(await playScenario('parallel_calls'));
      expect(done.stop).toBe('tool_calls');
      const calls = callsOf(done);
      expect(calls.length).toBeGreaterThan(1);
      expect(new Set(calls.map((each) => each.callId)).size).toBe(calls.length);
    });

    test('parallel calls: returns only valid items', async () => {
      const adapter = await create('parallel_calls');
      const done = finished(await play(adapter, call(new AbortController().signal)));
      expect(itemProblems(done.items, adapter.id)).toEqual([]);
    });

    test("parallel calls: name the call's tools, with arguments that are JSON objects", async () => {
      const done = finished(await playScenario('parallel_calls'));
      const names = new Set(TOOLS.map((tool) => tool.name));
      const calls = callsOf(done);
      expect(calls.length).toBeGreaterThan(0);
      expect(calls.filter((each) => !names.has(each.name)).map((each) => each.name)).toEqual([]);
      expect(
        calls.filter((each) => !isJsonObject(each.arguments)).map((each) => each.name),
      ).toEqual([]);
    });

    test('parallel calls: announce only calls of their done', async () => {
      const run = await playScenario('parallel_calls');
      const done = finished(run);
      const ids = new Set(callsOf(done).map((each) => each.callId));
      const announced = run.events
        .filter((event) => typeOf(event) === 'call')
        .map((event) => event['callId']);
      expect(announced.filter((callId) => !ids.has(callId as string))).toEqual([]);
    });

    test('replay: answers the calls and their outputs in text', async () => {
      const adapter = await create('parallel_calls');
      const first = finished(await play(adapter, call(new AbortController().signal)));
      const outputs = callsOf(first).map(
        (each, index): StoredItem => ({
          id: `itm_contract_output_${index}`,
          type: 'call_output',
          callId: each.callId,
          output:
            each.name === 'get_weather'
              ? '{"city":"Oslo","tempC":12,"sky":"cloudy"}'
              : '{"city":"Oslo","time":"14:05"}',
        }),
      );
      const replay = await create('replay');
      const run = await play(
        replay,
        call(new AbortController().signal, [QUESTION, ...first.items, ...outputs]),
      );
      const done = finished(run);
      expect(done.stop).toBe('end');
      expect(streamedText(run).length).toBeGreaterThan(0);
    });

    for (const stop of ['max_output_tokens', 'refusal'] as const) {
      test(`${stop}: stops with ${stop}, and every call it returns has arguments that parse`, async () => {
        const done = finished(await playScenario(stop));
        expect(done.stop).toBe(stop);
        expect(callsOf(done).filter((each) => !parses(each.arguments))).toEqual([]);
      });
    }

    test('broken stream: throws without done, and classifies the error as temporary', async () => {
      const adapter = await create('broken_stream');
      const run = await play(adapter, call(new AbortController().signal));
      expect({ threw: run.threw, late: run.late, done: doneOf(run) !== undefined }).toEqual({
        threw: true,
        late: false,
        done: false,
      });
      expect(adapter.classify(run.error).kind).toBe('temporary');
    });

    test('abort: throws in time without done when the signal is already aborted', async () => {
      const controller = new AbortController();
      controller.abort();
      const run = await play(await create('text'), call(controller.signal));
      expect({ threw: run.threw, late: run.late, done: doneOf(run) !== undefined }).toEqual({
        threw: true,
        late: false,
        done: false,
      });
    });

    test('abort: throws in time without done when the signal aborts after the first event', async () => {
      const controller = new AbortController();
      const run = await play(await create('text'), call(controller.signal), () =>
        controller.abort(),
      );
      expect({ threw: run.threw, late: run.late, done: doneOf(run) !== undefined }).toEqual({
        threw: true,
        late: false,
        done: false,
      });
    });

    test('classify: returns one of the four kinds for anything, without throwing', async () => {
      const adapter = await create('text');
      for (const error of [undefined, new Error('Something failed.'), 'a string']) {
        let kind: unknown;
        try {
          kind = adapter.classify(error).kind;
        } catch {
          kind = 'it threw';
        }
        expect(KINDS.includes(kind as ModelFailure['kind'])).toBe(true);
      }
    });
  });
}
