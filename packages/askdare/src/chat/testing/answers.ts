// Answers for fakeServer's `answer` option in tests of a handoff while nobody is available.
import type { ProtocolEvent } from '../../protocol/events';
import { encodeComment, encodeEvent } from '../../protocol/sse';

/**
 * Answers `msg_1`, `msg_2`… in turn, each an echo of the text. The nth one ends with
 * `handoff.offer` saying `offers[n - 1]`, or none when that is undefined, and carries the nth of
 * `extras`, such as a `handoff` event, before it.
 */
export function offeringAnswers(
  offers: readonly (boolean | undefined)[],
  extras: readonly ((messageId: string) => readonly ProtocolEvent[])[] = [],
): (text: string) => readonly ProtocolEvent[] {
  let count = 0;
  return (text) => {
    count += 1;
    const messageId = `msg_${count}`;
    const offered = offers[count - 1];
    return [
      { type: 'conversation.created', resumeToken: 'resume-1' },
      { type: 'message.start', messageId },
      { type: 'text.delta', messageId, delta: `You said: ${text}` },
      ...(extras[count - 1]?.(messageId) ?? []),
      ...(offered === undefined
        ? []
        : [{ type: 'handoff.offer', messageId, offered } satisfies ProtocolEvent]),
      { type: 'message.end', messageId, reason: 'completed' },
    ];
  };
}

/** An answer's stream that the test feeds one event at a time, then ends. */
export function heldStream(): {
  readonly response: Response;
  push(...events: readonly ProtocolEvent[]): void;
  end(): void;
} {
  const encoder = new TextEncoder();
  let feed: ReadableStreamDefaultController<Uint8Array> | undefined;
  let id = 0;
  const response = new Response(
    new ReadableStream<Uint8Array>({
      start(controller) {
        feed = controller;
        controller.enqueue(encoder.encode(encodeComment('ok')));
      },
    }),
    { headers: { 'content-type': 'text/event-stream', 'x-askdare-protocol': '1' } },
  );
  return {
    response,
    push(...events) {
      for (const event of events) {
        id += 1;
        feed?.enqueue(encoder.encode(encodeEvent(event, id)));
      }
    },
    end() {
      feed?.close();
    },
  };
}
