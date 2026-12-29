import type { StoredItem } from '@boldare/askdare';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ANSWERED_USAGE,
  ANSWERING_MODEL,
  answered,
  DECLINED_USAGE,
  DECLINING_MODEL,
  fallbackBlock,
  handoverAfterText,
  handoverBeforeOutput,
  handoverPartway,
  messageEnd,
  messageEndWithAttempts,
  messageStart,
  textBlock,
  thinkingBlock,
  toolUse,
} from './built-events';
import { classifyAnthropic } from './classify';
import {
  type Answer,
  FAKE_MODEL,
  PREFIX_REFUSAL,
  type RecordedRequest,
  type StreamEvent,
} from './fake-anthropic';
import { SERVER_SIDE_FALLBACK_BETA } from './fallback';
import { useHostileEnvironment } from './hostile-environment';
import { nativeData } from './native-data';
import { buildRequest } from './request';
import {
  answeredItems,
  type Done,
  modelCall,
  played,
  testAdapter,
  useFakeAnthropic,
  visitor,
} from './test-kit';

/*
 * ADR-0047, decision 4, the row "Retry after a refusal": with `refusalFallback`, Anthropic may hand
 * a declined answer to another model. The streams are built from its docs and the SDK's types,
 * never recorded.
 */

useHostileEnvironment();
const fake = useFakeAnthropic();

afterEach(() => {
  vi.restoreAllMocks();
});

const withFallback = () => testAdapter({ models: { [FAKE_MODEL]: { refusalFallback: true } } });

const play = async (answer: Answer, adapter = withFallback()) => {
  fake().answerWith(answer);
  return played(adapter, modelCall());
};

const ofType = <T extends StoredItem['type']>(items: readonly StoredItem[] | undefined, type: T) =>
  (items ?? []).filter((item): item is Extract<StoredItem, { type: T }> => item.type === type);

const contentOf = (done: Done | undefined) => {
  const [native] = ofType(done?.items, 'native');
  return native === undefined ? undefined : nativeData(native.data)?.content;
};
const typesOf = (done: Done | undefined) => contentOf(done)?.map((block) => block.type);
const messageText = (done: Done | undefined) =>
  ofType(done?.items, 'message').flatMap((item) =>
    item.parts.map((part) => ('text' in part ? part.text : '')),
  );
const callNames = (done: Done | undefined) => ofType(done?.items, 'call').map((item) => item.name);

const beta = (request: RecordedRequest | undefined) => request?.headers['anthropic-beta'];
const messagesRequests = () => fake().requests.filter((each) => each.endpoint === 'messages');

/** The port's usage of each attempt in the built streams. */
const DECLINED = {
  inputTokens: 40,
  cachedInputTokens: 0,
  cacheWriteTokens: 0,
  outputTokens: 8,
  reasoningTokens: 0,
};
const ANSWERED = {
  inputTokens: 67,
  cachedInputTokens: 10,
  cacheWriteTokens: 5,
  outputTokens: 30,
  reasoningTokens: 12,
};
const SUM = {
  inputTokens: 107,
  cachedInputTokens: 10,
  cacheWriteTokens: 5,
  outputTokens: 38,
  reasoningTokens: 12,
};

describe('a request with refusalFallback (ADR-0047, decision 4)', () => {
  it('sends fallbacks: "default" and exactly the beta, and neither without the option', async () => {
    await play({ events: answered('Hello.') });
    await play({ events: answered('Hello.') }, testAdapter());
    const [on, off] = messagesRequests();
    expect(on?.body?.['fallbacks']).toBe('default');
    expect(beta(on)).toBe(SERVER_SIDE_FALLBACK_BETA);
    expect(off?.body).not.toHaveProperty('fallbacks');
    expect(beta(off)).toBeUndefined();
    expect({ ...off?.body, fallbacks: 'default' }).toEqual(on?.body);
  });

  it('builds the same body without the option, and adds only fallbacks with it', () => {
    const call = modelCall();
    const plain = buildRequest(call);
    const fallback = buildRequest(call, { refusalFallback: true });
    expect(plain.fallback).toBe(false);
    expect(plain.body).not.toHaveProperty('fallbacks');
    expect(fallback.fallback).toBe(true);
    expect(fallback.body).toEqual({ ...plain.body, fallbacks: 'default' });
    expect(fallback.prefix).toBe(plain.prefix);
  });

  it('sends both again on the retry after the prefix check refused a call', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    fake().script('messages', PREFIX_REFUSAL, { events: answered('Hello.') });
    const { done } = await played(withFallback(), modelCall());
    expect(done?.stop).toBe('end');
    const requests = messagesRequests();
    expect(requests).toHaveLength(2);
    for (const request of requests) {
      expect(request.body?.['fallbacks']).toBe('default');
      expect(beta(request)).toBe(SERVER_SIDE_FALLBACK_BETA);
    }
  });
});

describe('a handover partway (ADR-0047, decision 4)', () => {
  it('is one answer when the text it cut off stops incomplete, as the SDK says', async () => {
    const { done, text, events } = await play({
      events: [...handoverPartway(), ...messageEndWithAttempts('end_turn')],
    });
    expect(text).toBe('I can look thatHere is the answer.');
    expect(events.filter((event) => event.type === 'done')).toHaveLength(1);
    expect(messageText(done)).toEqual([text]);
    expect(done?.model).toBe(ANSWERING_MODEL);
    // The cut-off text is in the message, which the visitor saw, but not in what goes back.
    expect(typesOf(done)).toEqual(['fallback', 'text']);
    expect(contentOf(done)?.[0]).toEqual({
      type: 'fallback',
      from: { model: DECLINING_MODEL },
      to: { model: ANSWERING_MODEL },
      trigger: { type: 'refusal', category: 'cyber' },
    });
    expect(ofType(done?.items, 'native')[0]?.family).toBe(FAKE_MODEL);
  });

  it('keeps the earlier text and the fallback block in place after a complete text block', async () => {
    const { done, text } = await play({
      events: [...handoverAfterText(), ...messageEndWithAttempts('end_turn')],
    });
    expect(text).toBe('Let me check.Here is the answer.');
    expect(messageText(done)).toEqual([text]);
    expect(done?.model).toBe(ANSWERING_MODEL);
    // No thinking before the fallback block: the declining model's goes.
    expect(typesOf(done)).toEqual(['text', 'fallback', 'text']);
    expect(contentOf(done)?.map((block) => block['text'])).toEqual([
      'Let me check.',
      undefined,
      'Here is the answer.',
    ]);
  });

  it('names the model of message_start after a handover before any output', async () => {
    const { done, text } = await play({
      events: [...handoverBeforeOutput(), ...messageEndWithAttempts('end_turn')],
      keepModel: true,
    });
    expect(text).toBe('Here is the answer.');
    expect(done?.model).toBe(ANSWERING_MODEL);
    expect(typesOf(done)).toEqual(['fallback', 'text']);
  });

  it('keeps the thinking and the calls of the model that answered', async () => {
    const { done } = await play({
      events: [
        ...handoverPartway(
          (index) => [...thinkingBlock(index), ...toolUse(index + 1, 'get_time', { city: 'Oslo' })],
          (index) => thinkingBlock(index),
        ),
        ...messageEndWithAttempts('tool_use'),
      ],
    });
    expect(done?.stop).toBe('tool_calls');
    expect(typesOf(done)).toEqual(['fallback', 'thinking', 'tool_use']);
    expect(callNames(done)).toEqual(['get_time']);
  });

  it('keeps only the cut-off text when the model that answered wrote nothing but thinking', async () => {
    const { done, text } = await play({
      events: [
        ...handoverPartway((index) => thinkingBlock(index)),
        ...messageEndWithAttempts('end_turn'),
      ],
    });
    expect(text).toBe('I can look that');
    expect(done?.items.map((item) => item.type)).toEqual(['message']);
    expect(messageText(done)).toEqual([text]);
  });

  it('changes nothing for an answer without a fallback block', async () => {
    const { done } = await play({ events: answered('Hello.') });
    expect(typesOf(done)).toEqual(['thinking', 'text']);
    expect(done?.model).toBe(FAKE_MODEL);
    expect(done).not.toHaveProperty('attempts');
  });
});

describe('a call the declining model began (ADR-0047, decision 4)', () => {
  it('never runs when it was complete', async () => {
    const { done } = await play({
      events: [
        ...handoverPartway(
          (index) => toolUse(index, 'get_time', { city: 'Oslo' }),
          (index) => toolUse(index, 'get_weather', { city: 'Oslo' }),
        ),
        ...messageEndWithAttempts('tool_use'),
      ],
    });
    expect(callNames(done)).toEqual(['get_time']);
    expect(typesOf(done)).toEqual(['fallback', 'tool_use']);
    expect(contentOf(done)?.[1]?.['name']).toBe('get_time');
  });

  it('never runs when it stopped incomplete', async () => {
    // Anthropic says a refusal inside a call isn't retried: this covers a stream that does anyway.
    const { done } = await play({
      events: [
        messageStart(),
        {
          type: 'content_block_start',
          index: 0,
          content_block: { type: 'tool_use', id: 'toolu_redacted', name: 'get_weather', input: {} },
        },
        {
          type: 'content_block_delta',
          index: 0,
          delta: { type: 'input_json_delta', partial_json: '{"city": "Os' },
        },
        { type: 'content_block_stop', index: 0, incomplete: true },
        ...fallbackBlock(0),
        ...toolUse(1, 'get_time', { city: 'Oslo' }),
        ...messageEndWithAttempts('tool_use'),
      ],
    });
    expect(callNames(done)).toEqual(['get_time']);
    expect(typesOf(done)).toEqual(['fallback', 'tool_use']);
  });
});

describe('a block the beta API marks incomplete (ADR-0047, decision 4)', () => {
  /** A call whose input was cut off, and whose stop says so. No block takes its index after it. */
  const cutCall = (index: number, name: string): StreamEvent[] => [
    {
      type: 'content_block_start',
      index,
      content_block: { type: 'tool_use', id: 'toolu_redacted', name, input: {} },
    },
    {
      type: 'content_block_delta',
      index,
      delta: { type: 'input_json_delta', partial_json: '{"city": "Os' },
    },
    { type: 'content_block_stop', index, incomplete: true },
  ];

  it('never makes a call of an incomplete tool_use, even when the stop asks for calls', async () => {
    const { done } = await play({
      events: [
        messageStart(),
        ...textBlock(0, 'Let me check.'),
        ...cutCall(1, 'get_weather'),
        ...messageEnd('tool_use'),
      ],
    });
    expect(done?.stop).toBe('tool_calls');
    expect(callNames(done)).toEqual([]);
    expect(typesOf(done)).toEqual(['text']);
    expect(JSON.stringify(done?.items)).not.toContain('"city": "Os');
  });

  it("never makes a call of the answering model's incomplete tool_use after a handover", async () => {
    const { done } = await play({
      events: [
        ...handoverPartway((index) => [
          ...textBlock(index, 'Let me check.'),
          ...cutCall(index + 1, 'get_time'),
        ]),
        ...messageEndWithAttempts('tool_use'),
      ],
    });
    expect(callNames(done)).toEqual([]);
    expect(typesOf(done)).toEqual(['fallback', 'text']);
  });

  it('keeps the text of an incomplete text block in the message, and out of what goes back', async () => {
    const { done, text } = await play({
      events: [
        messageStart(),
        ...thinkingBlock(0),
        ...textBlock(1, 'It is sunny. '),
        ...textBlock(2, 'And tomor').slice(0, -1),
        { type: 'content_block_stop', index: 2, incomplete: true },
        ...messageEnd('max_tokens'),
      ],
    });
    expect(text).toBe('It is sunny. And tomor');
    expect(messageText(done)).toEqual([text]);
    expect(contentOf(done)?.map((block) => block['text'] ?? block.type)).toEqual([
      'thinking',
      'It is sunny. ',
    ]);
  });
});

describe('a handover that ends badly (ADR-0047, decision 4)', () => {
  it('ends as a refusal when the model that took over declines too', async () => {
    const { done, text } = await play({
      events: [
        ...handoverPartway((index) => toolUse(index, 'get_time', { city: 'Oslo' })),
        ...messageEndWithAttempts('refusal', [
          DECLINED_USAGE,
          { ...DECLINED_USAGE, model: ANSWERING_MODEL },
        ]),
      ],
    });
    expect(done?.stop).toBe('refusal');
    expect(done?.items).toEqual([expect.objectContaining({ type: 'message' })]);
    expect(messageText(done)).toEqual([text]);
    expect(done?.attempts?.map((attempt) => attempt.model)).toEqual([
      DECLINING_MODEL,
      ANSWERING_MODEL,
    ]);
  });

  it.each<[string, Answer]>([
    ['a broken connection', { events: handoverPartway(), cutAfter: handoverPartway().length }],
    [
      'an error event',
      {
        events: [
          ...handoverPartway(),
          { type: 'error', error: { type: 'overloaded_error', message: 'Overloaded' } },
        ],
      },
    ],
  ])('throws after a handover for %s, with no done, as temporary', async (_, answer) => {
    const { done, error, text } = await play(answer);
    expect(text).toBe('I can look thatHere is the answer.');
    expect(done).toBeUndefined();
    expect(error).toBeDefined();
    expect(classifyAnthropic(error).kind).toBe('temporary');
    expect(messagesRequests()).toHaveLength(1);
  });
});

describe('the usage of a handover (ADR-0047, decisions 4 and 8)', () => {
  /** The top-level usage of the last `message_delta`: the attempt that answered. */
  const TOP_LEVEL_USAGE = {
    input_tokens: 52,
    output_tokens: 30,
    cache_read_input_tokens: 10,
    cache_creation_input_tokens: 5,
    output_tokens_details: { thinking_tokens: 12 },
  };
  const usageOf = async (iterations: readonly unknown[] | undefined, events?: StreamEvent[]) => {
    const end =
      iterations === undefined
        ? messageEnd('end_turn', TOP_LEVEL_USAGE)
        : messageEndWithAttempts('end_turn', iterations, TOP_LEVEL_USAGE);
    const { done } = await play({ events: [...(events ?? handoverPartway()), ...end] });
    return done;
  };

  it('sums every attempt, and lists each in order', async () => {
    const done = await usageOf([DECLINED_USAGE, ANSWERED_USAGE]);
    expect(done?.usage).toEqual(SUM);
    expect(done?.attempts).toEqual([
      { model: DECLINING_MODEL, usage: DECLINED },
      { model: ANSWERING_MODEL, usage: ANSWERED },
    ]);
  });

  it("counts a declined attempt with no model under the call's model", async () => {
    // An assumption from the SDK's types, where only a declined attempt's model may be null.
    const done = await usageOf([{ ...DECLINED_USAGE, model: null }, ANSWERED_USAGE]);
    expect(done?.attempts?.map((attempt) => attempt.model)).toEqual([FAKE_MODEL, ANSWERING_MODEL]);
    expect(done?.usage).toEqual(SUM);
  });

  it("reads each attempt's own reasoning when it has one, and leaves out other entries", async () => {
    const done = await usageOf([
      { ...DECLINED_USAGE, output_tokens_details: { thinking_tokens: 3 } },
      { type: 'compaction', input_tokens: 900, output_tokens: 90 },
      { ...ANSWERED_USAGE, output_tokens_details: { thinking_tokens: 7 } },
    ]);
    expect(done?.attempts).toEqual([
      { model: DECLINING_MODEL, usage: { ...DECLINED, reasoningTokens: 3 } },
      { model: ANSWERING_MODEL, usage: { ...ANSWERED, reasoningTokens: 7 } },
    ]);
  });

  /** The top-level usage of the built streams, as for an answer of one model. */
  const TOP_LEVEL = ANSWERED;

  it.each<[string, readonly unknown[] | undefined]>([
    ['no iterations', undefined],
    ['one attempt', [ANSWERED_USAGE]],
    ['a count that is not whole', [{ ...DECLINED_USAGE, input_tokens: 40.5 }, ANSWERED_USAGE]],
    ['a negative count', [{ ...DECLINED_USAGE, output_tokens: -1 }, ANSWERED_USAGE]],
    [
      'a missing count',
      [{ ...DECLINED_USAGE, cache_read_input_tokens: undefined }, ANSWERED_USAGE],
    ],
    ['an answering attempt with no model', [DECLINED_USAGE, { ...ANSWERED_USAGE, model: null }]],
    ['an empty model', [{ ...DECLINED_USAGE, model: '' }, ANSWERED_USAGE]],
  ])('keeps the top-level usage, with no attempts, for %s', async (_, iterations) => {
    const done = await usageOf(iterations);
    expect(done?.usage).toEqual(TOP_LEVEL);
    expect(done).not.toHaveProperty('attempts');
  });

  it('reads a response with only an answering attempt and no fallback block as one model', async () => {
    // For about an hour, Anthropic sends a conversation's requests to the model that answered.
    const done = await usageOf(
      [ANSWERED_USAGE],
      [messageStart(), ...textBlock(0, 'Here is ', 'the answer.')],
    );
    expect(done?.model).toBe(FAKE_MODEL);
    expect(done?.usage).toEqual(TOP_LEVEL);
    expect(done).not.toHaveProperty('attempts');
  });
});

describe('the next turn after a handover (ADR-0047, decisions 2 and 4)', () => {
  /** A conversation whose first answer was handed over, and the visitor's next message. */
  async function history(): Promise<StoredItem[]> {
    const first = visitor('Can you look that up?');
    fake().answerWith({ events: [...handoverAfterText(), ...messageEndWithAttempts('end_turn')] });
    const { done } = await played(withFallback(), modelCall({ items: [first] }));
    expect(typesOf(done)).toEqual(['text', 'fallback', 'text']);
    return [first, ...answeredItems(done), visitor('And tomorrow?')];
  }

  it('sends what the answer said, with no fallback block, fallbacks or beta, without the option', async () => {
    const items = await history();
    fake().answerWith({ events: answered('Sunny.') });
    const next = await played(testAdapter(), modelCall({ items }));
    // The fake refuses a fallback block without the beta: an answer means none was sent.
    expect(next.error).toBeUndefined();
    expect(next.done?.stop).toBe('end');
    const request = messagesRequests().at(-1);
    expect(beta(request)).toBeUndefined();
    expect(request?.body).not.toHaveProperty('fallbacks');
    const sent = JSON.stringify(request?.body?.['messages']);
    expect(sent).not.toContain('"fallback"');
    expect(sent).toContain('Let me check.Here is the answer.');
  });

  it('sends the native content with its fallback block while the option is on', async () => {
    const items = await history();
    fake().answerWith({ events: answered('Sunny.') });
    const next = await played(withFallback(), modelCall({ items }));
    expect(next.error).toBeUndefined();
    const request = messagesRequests().at(-1);
    expect(beta(request)).toBe(SERVER_SIDE_FALLBACK_BETA);
    const messages = request?.body?.['messages'] as { role: string; content: { type: string }[] }[];
    expect(messages.map((message) => message.role)).toEqual(['user', 'assistant', 'user']);
    expect(messages[1]?.content.map((block) => block.type)).toEqual(['text', 'fallback', 'text']);
  });
});

describe('what a handover logs (ADR-0004)', () => {
  it("prints neither the refusal's category nor its explanation", async () => {
    const written = (['log', 'info', 'warn', 'error', 'debug'] as const).map((level) =>
      vi.spyOn(console, level).mockImplementation(() => {}),
    );
    const refused: StreamEvent = {
      type: 'message_delta',
      delta: {
        stop_reason: 'refusal',
        stop_sequence: null,
        stop_details: {
          type: 'refusal',
          category: 'bio',
          explanation: 'A secret explanation of the refusal.',
        },
      },
      usage: { output_tokens: 8, iterations: [DECLINED_USAGE, DECLINED_USAGE] },
    };
    await play({ events: [...handoverPartway(), refused, { type: 'message_stop' }] });
    await play({ events: [...handoverAfterText(), ...messageEndWithAttempts('end_turn')] });
    const printed = JSON.stringify(written.flatMap((spy) => spy.mock.calls));
    expect(printed).not.toMatch(/cyber|bio|secret explanation/i);
  });
});
