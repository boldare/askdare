import type { StoredItem } from '@boldare/askdare';
import { describe, expect, it } from 'vitest';
import {
  answered,
  cutInCall,
  messageEnd,
  messageStart,
  refusedAfterText,
  stoppedWith,
  textBlock,
  toolUse,
  withPingAndUnknown,
} from './built-events';
import { sha256 } from './canonical-json';
import { classifyAnthropic } from './classify';
import { UnexpectedStopError } from './errors';
import { type Answer, FAKE_MODEL, fixture, type StreamEvent } from './fake-anthropic';
import { useHostileEnvironment } from './hostile-environment';
import { nativeData } from './native-data';
import { buildRequest } from './request';
import { INSTRUCTIONS, modelCall, played, testAdapter, useFakeAnthropic } from './test-kit';

/* ADR-0047, decisions 4 and 8: what a streamed answer yields and what of it is stored. */

useHostileEnvironment();
const fake = useFakeAnthropic();

const play = async (answer: Answer) => {
  fake().answerWith(answer);
  return played(testAdapter(), modelCall());
};

const ofType = <T extends StoredItem['type']>(items: readonly StoredItem[] | undefined, type: T) =>
  (items ?? []).filter((item): item is Extract<StoredItem, { type: T }> => item.type === type);

const nativeOf = (items: readonly StoredItem[] | undefined) => {
  const [native] = ofType(items, 'native');
  return native === undefined ? undefined : nativeData(native.data);
};

const recordedText = (name: Parameters<typeof fixture>[0]): string =>
  fixture(name)
    .flatMap((event) => {
      const delta = event['delta'] as { type?: string; text?: string } | undefined;
      return event.type === 'content_block_delta' && delta?.type === 'text_delta'
        ? [delta.text ?? '']
        : [];
    })
    .join('');

describe('the events of a stream', () => {
  it('yields each text delta and each piece of thinking, then one done, from a recorded answer', async () => {
    const { events, done, text } = await play({ fixture: 'sonnet-end_turn-thinking+text' });
    const types = events.map((event) => event.type);
    expect(types.at(-1)).toBe('done');
    expect(types.filter((type) => type === 'done')).toHaveLength(1);
    expect(types.indexOf('reasoning')).toBeLessThan(types.indexOf('text'));
    expect(types.filter((type) => type === 'text')).toHaveLength(24);
    expect(text).toBe(recordedText('sonnet-end_turn-thinking+text'));
    expect(done?.model).toBe(FAKE_MODEL);
    expect(done).not.toHaveProperty('costUsd');
  });

  it('stores exactly the text it streamed, over several text blocks', async () => {
    const { done, text } = await play({ fixture: 'haiku-end_turn-text+thinking' });
    expect(text).toBe(recordedText('haiku-end_turn-text+thinking'));
    const [message] = ofType(done?.items, 'message');
    expect(message?.parts).toEqual([{ type: 'text', text }]);
    expect(nativeOf(done?.items)?.content.map((block) => block.type)).toEqual([
      'text',
      'thinking',
      'text',
    ]);
  });

  it('announces each call as it starts, with the ID its done gives it', async () => {
    const { events, done } = await play({ fixture: 'haiku-tool_use-thinking+text+tool_use' });
    const announced = events.flatMap((event) => (event.type === 'call' ? [event] : []));
    const calls = ofType(done?.items, 'call');
    expect(announced.map(({ callId, name }) => ({ callId, name }))).toEqual(
      calls.map(({ callId, name }) => ({ callId, name })),
    );
    expect(announced.map((event) => event.name)).toEqual(['suggest_replies']);
  });

  it('gives each call of a conversation an ID of its own', async () => {
    const first = await play({ fixture: 'haiku-tool_use-thinking+text+tool_use' });
    const second = await play({ fixture: 'haiku-tool_use-thinking+text+tool_use' });
    const ids = [...ofType(first.done?.items, 'call'), ...ofType(second.done?.items, 'call')].map(
      (call) => call.callId,
    );
    expect(ids).toHaveLength(2);
    expect(new Set(ids).size).toBe(2);
    expect(ids.every((id) => id.length <= 128)).toBe(true);
  });

  it('yields and stores text that comes with the start of its block', async () => {
    const { events, done } = await play({
      events: [
        messageStart(),
        { type: 'content_block_start', index: 0, content_block: { type: 'text', text: 'It is ' } },
        { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'sunny.' } },
        { type: 'content_block_stop', index: 0 },
        ...messageEnd('end_turn'),
      ],
    });
    expect(events.slice(0, -1)).toEqual([
      { type: 'text', delta: 'It is ' },
      { type: 'text', delta: 'sunny.' },
    ]);
    expect(ofType(done?.items, 'message')[0]?.parts).toEqual([
      { type: 'text', text: 'It is sunny.' },
    ]);
    expect(nativeOf(done?.items)?.content).toEqual([{ type: 'text', text: 'It is sunny.' }]);
  });

  it.each([
    ['too high', 1_000],
    ['negative', -1],
    ['not whole', 0.5],
  ])('ignores a block whose index is %s', async (_, index) => {
    const events: StreamEvent[] = [
      messageStart(),
      ...textBlock(0, 'It is ', 'sunny.'),
      ...textBlock(index, 'Never shown.'),
      ...messageEnd('end_turn'),
    ];
    const { events: yielded, done, error } = await play({ events });
    expect(error).toBeUndefined();
    expect(yielded.slice(0, -1)).toEqual([
      { type: 'text', delta: 'It is ' },
      { type: 'text', delta: 'sunny.' },
    ]);
    expect(nativeOf(done?.items)?.content).toEqual([{ type: 'text', text: 'It is sunny.' }]);
  });

  it('ignores ping and event types it doesn’t know, and yields reasoning for redacted thinking', async () => {
    const { events, text, error } = await play({ events: withPingAndUnknown() });
    expect(error).toBeUndefined();
    expect(events.map((event) => event.type)).toEqual(['reasoning', 'text', 'text', 'done']);
    expect(text).toBe('It is sunny.');
  });

  it('throws when the stream breaks after the stop reason, before the message ends', async () => {
    const events = [messageStart(), ...textBlock(0, 'It is ', 'sunny.'), ...messageEnd('end_turn')];
    const { done, error, text } = await play({ events, cutAfter: events.length - 1 });
    expect(text).toBe('It is sunny.');
    expect(done).toBeUndefined();
    expect(classifyAnthropic(error).kind).toBe('temporary');
  });

  it.each([
    ['an error event', { fixture: 'sonnet-end_turn-thinking+text', errorAfter: 8 } as Answer],
    ['a broken stream', { fixture: 'sonnet-end_turn-thinking+text', cutAfter: 8 } as Answer],
  ])('throws on %s in the middle of an answer, as temporary', async (_, answer) => {
    const { events, done, error } = await play(answer);
    expect(events.some((event) => event.type === 'text')).toBe(true);
    expect(done).toBeUndefined();
    expect(error).toBeDefined();
    expect(classifyAnthropic(error).kind).toBe('temporary');
  });
});

describe('the usage of a call (ADR-0047, decision 8)', () => {
  it('counts every input token, cached and written ones included, from the final usage', async () => {
    const { done } = await play({ fixture: 'haiku-tool_use-thinking+text+tool_use' });
    // input 2, cache creation 521, cache read 3,194, output 239, thinking 30.
    expect(done?.usage).toEqual({
      inputTokens: 3_717,
      cachedInputTokens: 3_194,
      cacheWriteTokens: 521,
      outputTokens: 239,
      reasoningTokens: 30,
    });
  });

  it('counts a missing count as 0', async () => {
    const { done } = await play({
      events: [
        messageStart({ input_tokens: 15, output_tokens: 1 }),
        ...textBlock(0, 'Hi ', 'there.'),
        ...messageEnd('end_turn', { output_tokens: 6 }),
      ],
    });
    expect(done?.usage).toEqual({
      inputTokens: 15,
      cachedInputTokens: 0,
      cacheWriteTokens: 0,
      outputTokens: 6,
      reasoningTokens: 0,
    });
  });
});

describe('each stop reason (ADR-0047, decision 4)', () => {
  it('ends an answer with end, its final answer and the native item that covers it', async () => {
    const { done, text } = await play({ fixture: 'sonnet-end_turn-thinking+text' });
    expect(done?.stop).toBe('end');
    const [message, native, ...rest] = done?.items ?? [];
    expect(rest).toEqual([]);
    expect(text.length).toBeGreaterThan(0);
    expect(message).toEqual({
      id: expect.stringMatching(/^itm_\w+_message$/),
      type: 'message',
      role: 'assistant',
      phase: 'final_answer',
      parts: [{ type: 'text', text }],
    });
    expect(native).toEqual({
      id: expect.stringMatching(/^itm_\w+_native$/),
      type: 'native',
      provider: 'anthropic',
      family: FAKE_MODEL,
      covers: [message?.id],
      data: expect.anything(),
    });
    const data = nativeOf(done?.items);
    expect(data?.content.map((block) => block.type)).toEqual(['thinking', 'text']);
    expect({ ...data, content: undefined }).toEqual({
      v: 1,
      prefix: buildRequest(modelCall()).prefix,
      previous: null,
      system: sha256(INSTRUCTIONS),
    });
  });

  it('stops for tool calls with the text as commentary, each call, and a native item for all', async () => {
    const { done } = await play({ fixture: 'haiku-tool_use-thinking+text+tool_use' });
    expect(done?.stop).toBe('tool_calls');
    const [message] = ofType(done?.items, 'message');
    const calls = ofType(done?.items, 'call');
    expect(message?.phase).toBe('commentary');
    expect(calls.map((call) => [call.name, JSON.parse(call.arguments)])).toEqual([
      [
        'suggest_replies',
        {
          items: [
            'How do I contact support in the app?',
            'Do non-profits get a discount?',
            'What is included in the Business plan?',
          ],
        },
      ],
    ]);
    const [native] = ofType(done?.items, 'native');
    expect(native?.covers).toEqual([message?.id, ...calls.map((call) => call.id)]);
  });

  it('stops at the output limit with what it wrote, and no call', async () => {
    const { done, text } = await play({ fixture: 'haiku-max_tokens-thinking+text' });
    expect(done?.stop).toBe('max_output_tokens');
    expect(ofType(done?.items, 'message')[0]?.parts).toEqual([{ type: 'text', text }]);
    expect(ofType(done?.items, 'call')).toEqual([]);
  });

  it('keeps a call cut off at the output limit out of the items and the native data', async () => {
    const { events, done } = await play({ events: cutInCall() });
    expect(events.some((event) => event.type === 'call')).toBe(true);
    expect(done?.stop).toBe('max_output_tokens');
    expect(ofType(done?.items, 'call')).toEqual([]);
    expect(nativeOf(done?.items)?.content.map((block) => block.type)).toEqual(['thinking', 'text']);
  });

  it.each([
    ['a list', '["Oslo"]'],
    ['a string', '"Oslo"'],
    ['null', 'null'],
  ])(
    'stores the arguments of a call whose input is %s as streamed, and its input as exactly {}',
    async (_, json) => {
      const { done } = await play({
        events: [messageStart(), ...toolUse(0, 'get_weather', {}, json), ...messageEnd('tool_use')],
      });
      const [call] = ofType(done?.items, 'call');
      expect(call?.arguments).toBe(json);
      expect(nativeOf(done?.items)?.content).toEqual([
        {
          type: 'tool_use',
          id: call?.callId,
          name: 'get_weather',
          input: {},
          caller: { type: 'direct' },
        },
      ]);
    },
  );

  it('declines with only the text it streamed: no call and no native item', async () => {
    const { done, text } = await play({ events: refusedAfterText() });
    expect(done?.stop).toBe('refusal');
    expect(done?.items).toEqual([
      {
        id: expect.any(String),
        type: 'message',
        role: 'assistant',
        parts: [{ type: 'text', text }],
      },
    ]);
  });

  it('returns nothing for an empty answer, which core turns into upstream_error', async () => {
    const { done } = await play({ fixture: 'opus-end_turn-empty' });
    expect(done?.stop).toBe('end');
    expect(done?.items).toEqual([]);
  });

  it('keeps no native item when it has no message or call to cover', async () => {
    const { done } = await play({
      events: [
        messageStart(),
        {
          type: 'content_block_start',
          index: 0,
          content_block: { type: 'container_upload', file_id: 'file_1' },
        },
        { type: 'content_block_stop', index: 0 },
        ...messageEnd('end_turn'),
      ],
    });
    expect(done?.stop).toBe('end');
    expect(done?.items).toEqual([]);
  });

  it('keeps no native item for an answer of nothing but thinking', async () => {
    const { events, done } = await play({ fixture: 'sonnet-end_turn-thinking' });
    expect(events.some((event) => event.type === 'reasoning')).toBe(true);
    expect(done?.items).toEqual([]);
  });

  it('never stores a thinking block without its signature', async () => {
    const { done } = await play({
      events: [
        messageStart(),
        {
          type: 'content_block_start',
          index: 0,
          content_block: { type: 'thinking', thinking: '', signature: '' },
        },
        {
          type: 'content_block_delta',
          index: 0,
          delta: { type: 'thinking_delta', thinking: 'Hmm' },
        },
        { type: 'content_block_stop', index: 0 },
        ...textBlock(1, 'Cut ', 'here'),
        ...messageEnd('max_tokens'),
      ],
    });
    expect(nativeOf(done?.items)?.content.map((block) => block.type)).toEqual(['text']);
  });

  it('throws for a context window that ran out, as too_long', async () => {
    const { done, error } = await play({ events: stoppedWith('model_context_window_exceeded') });
    expect(done).toBeUndefined();
    expect(classifyAnthropic(error)).toEqual({
      kind: 'too_long',
      code: 'model_context_window_exceeded',
    });
  });

  it.each(['stop_sequence', 'pause_turn', 'schema_enforcement_failed', 'a_reason_from_2027'])(
    'throws for %s, as temporary',
    async (stop) => {
      const { done, error } = await play({ events: stoppedWith(stop) });
      expect(done).toBeUndefined();
      expect(classifyAnthropic(error).kind).toBe('temporary');
      expect(error).toBeInstanceOf(UnexpectedStopError);
    },
  );
});

describe('a call with an output schema (the eval grader)', () => {
  const graded = (answer: Answer) => {
    fake().answerWith(answer);
    return played(
      testAdapter(),
      modelCall({
        outputSchema: { name: 'grades', schema: { type: 'object' } },
        tools: [],
        toolChoice: 'none',
      }),
    );
  };

  it('ends an answer that broke the schema with a done that holds no item', async () => {
    const { done, error } = await graded({ events: stoppedWith('schema_enforcement_failed') });
    expect(error).toBeUndefined();
    expect(done).toEqual({
      type: 'done',
      stop: 'end',
      items: [],
      usage: {
        inputTokens: 40,
        cachedInputTokens: 0,
        cacheWriteTokens: 0,
        outputTokens: 42,
        reasoningTokens: 12,
      },
      model: FAKE_MODEL,
    });
  });

  it('ends an answer with its JSON text as the final answer', async () => {
    const { done, text } = await graded({ events: answered('{"correct":', '{"pass":true}}') });
    expect(text).toBe('{"correct":{"pass":true}}');
    expect(done?.stop).toBe('end');
    expect(ofType(done?.items, 'message')[0]?.parts).toEqual([
      { type: 'text', text: '{"correct":{"pass":true}}' },
    ]);
  });

  it('still throws for the other stops that end with an error', async () => {
    const { error } = await graded({ events: stoppedWith('pause_turn') });
    expect(error).toBeInstanceOf(UnexpectedStopError);
  });
});
