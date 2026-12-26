import type Anthropic from '@anthropic-ai/sdk';
import { APIError } from '@anthropic-ai/sdk';
import type { ModelCall, ModelEvent } from '@boldare/askdare';
import { AnswerReader } from './answer-reader';
import { type BuiltRequest, buildRequest } from './request';

/** What the 400 of Claude's prefix check says (S15, `results.json`). */
const PREFIX_REFUSAL = /bound to a different conversation/i;

/** Whether Claude's prefix check refused a thinking block of the request. */
export function isPrefixRefusal(error: unknown): boolean {
  return (
    error instanceof APIError &&
    error.status === 400 &&
    PREFIX_REFUSAL.test((error.apiMessage ?? '').slice(0, 2_000))
  );
}

/** One request and its answer. `received` runs for every event of the stream. */
async function* answer(
  client: Anthropic,
  request: BuiltRequest,
  call: ModelCall,
  strip: boolean,
  received: () => void,
): AsyncGenerator<ModelEvent> {
  const reader = new AnswerReader();
  const stream = client.messages.stream(request.body, { signal: call.signal });
  for await (const event of stream) {
    received();
    // The SDK may end an aborted stream without an error.
    if (call.signal.aborted) break;
    for (const each of reader.read(event)) yield each;
  }
  if (call.signal.aborted) throw call.signal.reason;
  yield reader.done(call, request, strip);
}

/**
 * One model call (ADR-0047, decision 3, rule 6). When Claude's prefix check refuses it before any
 * event, it goes once more without the thinking of earlier turns, and its answer's native item
 * keeps that thinking out of later calls. Never a second time, and never after an event.
 */
export async function* respond(client: Anthropic, call: ModelCall): AsyncGenerator<ModelEvent> {
  let received = false;
  try {
    yield* answer(client, buildRequest(call), call, false, () => {
      received = true;
    });
  } catch (error) {
    // Both checks stay: this SDK raises a 400 only before the first event, but once an event went
    // out, the visitor may have seen part of this answer, and a second call would repeat it.
    if (received || call.signal.aborted || !isPrefixRefusal(error)) throw error;
    console.warn(
      "[askdare] Anthropic refused Claude's reasoning from earlier turns of a conversation (HTTP 400). askdare sent the call again without that reasoning.",
    );
    yield* answer(client, buildRequest(call, { stripEarlierTurns: true }), call, true, () => {});
  }
}
