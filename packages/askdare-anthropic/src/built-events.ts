/*
 * Test code only, never exported: streams S15 never recorded, built from the SDK's event types
 * (`RawMessageStreamEvent` in @anthropic-ai/sdk 1.25.0). IDs and signatures are left redacted, as
 * in the recorded ones, for the fake to fill in.
 */
import type { StreamEvent } from './fake-anthropic';

export function messageStart(
  usage: Readonly<Record<string, unknown>> = {
    input_tokens: 40,
    cache_creation_input_tokens: 0,
    cache_read_input_tokens: 0,
    output_tokens: 1,
  },
): StreamEvent {
  return {
    type: 'message_start',
    message: {
      id: 'msg_redacted',
      type: 'message',
      role: 'assistant',
      model: 'claude-sonnet-5-6',
      content: [],
      stop_reason: null,
      stop_sequence: null,
      usage,
    },
  };
}

export function messageEnd(
  stop: string,
  usage: Readonly<Record<string, unknown>> = {
    output_tokens: 42,
    output_tokens_details: { thinking_tokens: 12 },
  },
): StreamEvent[] {
  return [
    {
      type: 'message_delta',
      delta: {
        stop_reason: stop,
        stop_sequence: null,
        stop_details:
          stop === 'refusal' ? { type: 'refusal', category: null, explanation: null } : null,
      },
      usage,
    },
    { type: 'message_stop' },
  ];
}

export function thinkingBlock(index: number): StreamEvent[] {
  return [
    {
      type: 'content_block_start',
      index,
      content_block: { type: 'thinking', thinking: '', signature: '' },
    },
    { type: 'content_block_delta', index, delta: { type: 'thinking_delta', thinking: 'Hmm.' } },
    {
      type: 'content_block_delta',
      index,
      delta: { type: 'signature_delta', signature: '<redacted>' },
    },
    { type: 'content_block_stop', index },
  ];
}

export function textBlock(index: number, ...pieces: string[]): StreamEvent[] {
  return [
    { type: 'content_block_start', index, content_block: { type: 'text', text: '' } },
    ...pieces.map(
      (text): StreamEvent => ({
        type: 'content_block_delta',
        index,
        delta: { type: 'text_delta', text },
      }),
    ),
    { type: 'content_block_stop', index },
  ];
}

/** A `tool_use` block, its input streamed as JSON in two pieces, or `json` as it streamed. */
export function toolUse(
  index: number,
  name: string,
  input: Readonly<Record<string, unknown>>,
  json: string = JSON.stringify(input),
): StreamEvent[] {
  const half = Math.ceil(json.length / 2);
  return [
    {
      type: 'content_block_start',
      index,
      content_block: {
        type: 'tool_use',
        id: 'toolu_redacted',
        name,
        input: {},
        caller: { type: 'direct' },
      },
    },
    ...[json.slice(0, half), json.slice(half)].map(
      (partial_json): StreamEvent => ({
        type: 'content_block_delta',
        index,
        delta: { type: 'input_json_delta', partial_json },
      }),
    ),
    { type: 'content_block_stop', index },
  ];
}

/** Two calls in one response, as Claude makes parallel calls. */
export function parallelCalls(first: string, second: string): StreamEvent[] {
  return [
    messageStart(),
    ...thinkingBlock(0),
    ...toolUse(1, first, { city: 'Oslo' }),
    ...toolUse(2, second, { city: 'Oslo' }),
    ...messageEnd('tool_use'),
  ];
}

/** A text answer in two pieces, with thinking before it. */
export function answered(...pieces: string[]): StreamEvent[] {
  return [
    messageStart(),
    ...thinkingBlock(0),
    ...textBlock(1, ...pieces),
    ...messageEnd('end_turn'),
  ];
}

/** A refusal after some text, and a call Claude had begun. */
export function refusedAfterText(call = 'get_weather'): StreamEvent[] {
  return [
    messageStart(),
    ...textBlock(0, 'I can look that ', 'up for you.'),
    ...toolUse(1, call, { city: 'Oslo' }),
    ...messageEnd('refusal'),
  ];
}

/** An answer cut off at the output limit inside a call. */
export function cutInCall(): StreamEvent[] {
  return [
    messageStart(),
    ...thinkingBlock(0),
    ...textBlock(1, 'Let me check ', 'the weather.'),
    ...toolUse(2, 'get_weather', {}, '{"city": "Os'),
    ...messageEnd('max_tokens', {
      output_tokens: 1024,
      output_tokens_details: { thinking_tokens: 900 },
    }),
  ];
}

/** A text answer that stops for `stop`. */
export function stoppedWith(stop: string): StreamEvent[] {
  return [messageStart(), ...textBlock(0, 'Part of ', 'an answer.'), ...messageEnd(stop)];
}

/** A text answer with `ping`, an event type the SDK doesn't know, and a redacted thinking block. */
export function withPingAndUnknown(): StreamEvent[] {
  return [
    messageStart(),
    { type: 'ping' },
    {
      type: 'content_block_start',
      index: 0,
      content_block: { type: 'redacted_thinking', data: '<redacted>' },
    },
    { type: 'content_block_stop', index: 0 },
    { type: 'future_event', detail: 'Nothing the adapter knows.' },
    ...textBlock(1, 'It is ', 'sunny.'),
    { type: 'ping' },
    ...messageEnd('end_turn'),
  ];
}
