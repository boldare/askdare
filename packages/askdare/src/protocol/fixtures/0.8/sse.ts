// Frozen copy of protocol/sse.ts as released in @boldare/askdare 0.8.1, for protocol-0.9.test.ts. Never edit.
import type { ProtocolEvent } from './events';
import { isEventType, parseEvent } from './validate';

/** One event as framed on the wire, before protocol validation. */
export interface RawSseEvent {
  readonly event: string;
  readonly data: string;
  /**
   * The stream's last event ID when this event was dispatched (WHATWG `lastEventId`): on askdare's
   * streams, the event's sequence number in its turn, for `POST /resume`. Absent until the stream
   * sends an `id:` field.
   */
  readonly id?: string;
}

export type DecodeResult =
  | { readonly ok: true; readonly event: ProtocolEvent }
  | {
      readonly ok: false;
      readonly reason: 'unknown_type' | 'invalid_json' | 'invalid_payload';
      readonly type: string;
    };

/**
 * Frames a protocol event for the wire. JSON never contains raw newlines, so one data line
 * suffices. `id` is the event's sequence number in its turn (ADR-0027), sent as the SSE `id:`.
 */
export function encodeEvent(event: ProtocolEvent, id?: number): string {
  const field = id === undefined ? '' : `id: ${id}\n`;
  return `${field}event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`;
}

/** Frames an SSE comment, used for the first byte and heartbeats. Clients ignore it. */
export function encodeComment(text: string): string {
  return `: ${text.replaceAll(/[\r\n]/g, ' ')}\n\n`;
}

/**
 * Validates a framed event against the protocol. Unknown event types are reported, not thrown,
 * so older clients keep working when newer servers add events.
 */
export function decodeEvent(raw: RawSseEvent): DecodeResult {
  if (!isEventType(raw.event)) {
    return { ok: false, reason: 'unknown_type', type: raw.event };
  }
  let json: unknown;
  try {
    json = JSON.parse(raw.data);
  } catch {
    return { ok: false, reason: 'invalid_json', type: raw.event };
  }
  const event = parseEvent(json);
  if (!event || event.type !== raw.event) {
    return { ok: false, reason: 'invalid_payload', type: raw.event };
  }
  return { ok: true, event };
}

/**
 * Incremental parser for `text/event-stream`, following the WHATWG framing rules: any line ending
 * (CRLF, LF, CR), comments, multi-line `data`, `id` (kept across events, and ignored when it
 * contains NULL), and dispatch on a blank line. Other fields are ignored. An unterminated event at
 * end of stream is discarded.
 */
export class SseParser {
  #buffer = '';
  /** The last chunk ended in CR: a LF that starts the next one ends the same line. */
  #pendingCr = false;
  #started = false;
  #eventType = '';
  #dataLines: string[] = [];
  #lastEventId = '';

  /** Feeds a decoded text chunk and returns the events completed by it. */
  push(chunk: string): RawSseEvent[] {
    let text = chunk;
    if (!this.#started && text.length > 0) {
      this.#started = true;
      if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
    }
    if (this.#pendingCr && text.startsWith('\n')) text = text.slice(1);
    this.#pendingCr = text.endsWith('\r');
    const lines = (this.#buffer + text).split(/\r\n|\r|\n/);
    // The last piece has no line ending yet.
    this.#buffer = lines.pop() ?? '';
    const events: RawSseEvent[] = [];
    for (const line of lines) {
      if (line === '') {
        if (this.#dataLines.length > 0) {
          events.push({
            event: this.#eventType || 'message',
            data: this.#dataLines.join('\n'),
            ...(this.#lastEventId === '' ? {} : { id: this.#lastEventId }),
          });
        }
        this.#eventType = '';
        this.#dataLines = [];
      } else if (!line.startsWith(':')) {
        // The field up to the first colon, the value after it without one leading space. The
        // pattern matches any line, with both groups.
        const [, field, value] = /^([^:]*):? ?(.*)$/s.exec(line) as unknown as [
          string,
          string,
          string,
        ];
        if (field === 'event') this.#eventType = value;
        else if (field === 'data') this.#dataLines.push(value);
        else if (field === 'id' && !value.includes('\0')) this.#lastEventId = value;
      }
    }
    return events;
  }
}
