// For the adapters' tests only: never imported by an adapter's runtime code.
import { readFileSync } from 'node:fs';
import {
  type FakeServer,
  type FakeServerOptions,
  fakeServer,
} from '../../askdare/src/chat/testing/fake-server';
import {
  ERROR_CODES,
  MESSAGE_END_REASONS,
  type ProtocolEvent,
} from '../../askdare/src/protocol/events';
import { decodeEvent, SseParser } from '../../askdare/src/protocol/sse';

export {
  echo,
  type FakeRequest,
  type FakeServer,
  type FakeServerOptions,
  fakeServer,
  testConfig,
} from '../../askdare/src/chat/testing/fake-server';

const dashed = (name: string): string => name.replaceAll('_', '-');

/** Every stream in streams/: one per feature (ADR-0043, decision 7). */
export const RECORDED_STREAMS: readonly string[] = [
  'text',
  'reasoning',
  'citations',
  'tool-card',
  'tool-status',
  'tool-error',
  'replies',
  'handoff',
  'form',
  'approval',
  'approval-approved',
  'approval-declined',
  ...MESSAGE_END_REASONS.map((reason) => `end-${dashed(reason)}`),
  ...ERROR_CODES.map((code) => `error-${dashed(code)}`),
];

/** The stream that ends with this `message.end` reason. */
export const endStream = (reason: string): string => `end-${dashed(reason)}`;

/** The stream that fails with this error code. */
export const errorStream = (code: string): string => `error-${dashed(code)}`;

/** A stream's raw SSE body, as the server sent it. */
export function recordedStream(name: string): string {
  return readFileSync(new URL(`../streams/${name}.sse`, import.meta.url), 'utf8');
}

/** One event of a stream with its SSE `id`, or why it didn't decode. */
export type RecordedFrame =
  | { readonly id: string | undefined; readonly event: ProtocolEvent }
  | { readonly id: string | undefined; readonly dropped: string };

/** A stream's frames, read as `ChatClient` reads them. */
export function recordedFrames(name: string): readonly RecordedFrame[] {
  return new SseParser().push(recordedStream(name)).map((raw) => {
    const result = decodeEvent(raw);
    return result.ok
      ? { id: raw.id, event: result.event }
      : { id: raw.id, dropped: `${result.type}: ${result.reason}` };
  });
}

/** A stream's events, decoded with `SseParser` and `decodeEvent`. Throws on one that doesn't decode. */
export function recordedEvents(name: string): readonly ProtocolEvent[] {
  return recordedFrames(name).map((frame) => {
    if ('dropped' in frame) throw new Error(`${name}.sse: ${frame.dropped}`);
    return frame.event;
  });
}

/** A stream's raw body cut after its first `count` events, as a dropped connection leaves it. */
export function cutStream(name: string, count: number): string {
  const blocks = recordedStream(name).split('\n\n');
  const kept: string[] = [];
  let events = 0;
  for (const block of blocks) {
    if (block.startsWith('id:') && ++events > count) break;
    kept.push(block);
  }
  return `${kept.join('\n\n')}\n\n`;
}

/** A body as `POST /messages` answers it. */
export function streamResponse(body: string): Response {
  return new Response(body, {
    headers: { 'content-type': 'text/event-stream', 'x-askdare-protocol': '1' },
  });
}

/**
 * The fake chat route of core's tests, answering each `POST /messages` with the next recorded stream
 * (the last one again once they run out), or with what `answer` picks from the request's body.
 * A recorded body always ends: to hold an answer open, give `fakeServer` the stream's events with
 * `holdAnswer`.
 */
export function recordedServer(
  streams: string | readonly string[] | ((body: Readonly<Record<string, unknown>>) => string),
  options: Omit<FakeServerOptions, 'answer' | 'holdAnswer'> = {},
): FakeServer {
  const queue = typeof streams === 'string' ? [streams] : streams;
  let next = 0;
  return fakeServer({
    ...options,
    answer: (_text, body) => {
      if (typeof queue === 'function') return streamResponse(recordedStream(queue(body)));
      const name = queue[Math.min(next++, queue.length - 1)] ?? 'text';
      return streamResponse(recordedStream(name));
    },
  });
}
