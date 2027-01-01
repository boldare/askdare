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
  model = 'claude-sonnet-5-6',
): StreamEvent {
  return {
    type: 'message_start',
    message: {
      id: 'msg_redacted',
      type: 'message',
      role: 'assistant',
      model,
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

/*
 * The retry after a refusal (`refusalFallback`), from Anthropic's docs on server-side fallback and
 * the SDK's beta types (`BetaFallbackBlock`, `BetaRawContentBlockStopEvent.incomplete`,
 * `BetaIterationsUsage`), never from a recorded stream. The shape of the last `message_delta`, with
 * `usage.iterations` in it, is a guess: the docs only say to read the usage there.
 */

/** The model the requests name, which declines in these streams. */
export const DECLINING_MODEL = 'claude-sonnet-5-6';
/** The model that takes over. */
export const ANSWERING_MODEL = 'claude-sonnet-5';

/** A `fallback` block: a start and a stop, with no deltas. */
export function fallbackBlock(
  index: number,
  from: string = DECLINING_MODEL,
  to: string = ANSWERING_MODEL,
  category: string | null = 'cyber',
): StreamEvent[] {
  return [
    {
      type: 'content_block_start',
      index,
      content_block: {
        type: 'fallback',
        from: { model: from },
        to: { model: to },
        trigger: { type: 'refusal', category },
      },
    },
    { type: 'content_block_stop', index },
  ];
}

/** Text cut off by a handover: no stop of its own, but one with `incomplete: true`. */
function cutText(index: number, ...pieces: string[]): StreamEvent[] {
  return [
    ...textBlock(index, ...pieces).slice(0, -1),
    { type: 'content_block_stop', index, incomplete: true },
  ];
}

/** One entry of `usage.iterations`, as the SDK's types give it. */
type Iteration = Readonly<Record<string, string | number | null>>;

/** The usage of each attempt, the declined one first: the one that answered is the top-level. */
export const DECLINED_USAGE: Iteration = {
  type: 'message',
  model: DECLINING_MODEL,
  input_tokens: 40,
  output_tokens: 8,
  cache_read_input_tokens: 0,
  cache_creation_input_tokens: 0,
};
export const ANSWERED_USAGE: Iteration = {
  type: 'fallback_message',
  model: ANSWERING_MODEL,
  input_tokens: 52,
  output_tokens: 30,
  cache_read_input_tokens: 10,
  cache_creation_input_tokens: 5,
};

/** The last `message_delta`, its usage with `iterations`, then `message_stop`. A guess. */
export function messageEndWithAttempts(
  stop: string,
  iterations: readonly unknown[] = [DECLINED_USAGE, ANSWERED_USAGE],
  usage: Readonly<Record<string, unknown>> = {
    input_tokens: 52,
    output_tokens: 30,
    cache_read_input_tokens: 10,
    cache_creation_input_tokens: 5,
    output_tokens_details: { thinking_tokens: 12 },
  },
): StreamEvent[] {
  return messageEnd(stop, { ...usage, iterations });
}

/**
 * A refusal partway, in the SDK's shape: the declining model's text block stops with
 * `incomplete: true`, the `fallback` block takes its index, and the other model's content follows.
 * `before` is what the declining model began after that text, such as thinking or a call.
 */
export function handoverPartway(
  after: (index: number) => StreamEvent[] = (index) => textBlock(index, 'Here is ', 'the answer.'),
  before: (index: number) => StreamEvent[] = () => [],
): StreamEvent[] {
  const begun = before(0);
  const at = begun.length > 0 ? 1 : 0;
  return [
    messageStart(),
    ...begun,
    ...cutText(at, 'I can ', 'look that'),
    ...fallbackBlock(at),
    ...after(at + 1),
  ];
}

/** A refusal after a complete text block: the `fallback` block takes the next index. */
export function handoverAfterText(
  after: (index: number) => StreamEvent[] = (index) => textBlock(index, 'Here is ', 'the answer.'),
): StreamEvent[] {
  return [
    messageStart(),
    ...thinkingBlock(0),
    ...textBlock(1, 'Let me check.'),
    ...fallbackBlock(2),
    ...after(3),
  ];
}

/** A refusal before any output: `message_start` already names the model that answers. */
export function handoverBeforeOutput(): StreamEvent[] {
  return [
    messageStart(undefined, ANSWERING_MODEL),
    ...fallbackBlock(0),
    ...textBlock(1, 'Here is ', 'the answer.'),
  ];
}
