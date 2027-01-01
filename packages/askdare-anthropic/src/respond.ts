import type Anthropic from '@anthropic-ai/sdk';
import { APIError } from '@anthropic-ai/sdk';
import type { ModelCall, ModelEvent } from '@boldare/askdare';
import { AnswerReader } from './answer-reader';
import { SERVER_SIDE_FALLBACK_BETA } from './fallback';
import { type BuiltRequest, buildRequest } from './request';

/** The body of a beta stream, which the SDK doesn't export by name. */
type BetaStreamParams = Parameters<Anthropic['beta']['messages']['stream']>[0];

/** How the adapter calls one model. */
export interface RespondOptions {
  /** The model has `refusalFallback`. */
  readonly refusalFallback?: boolean;
}

/** What the 400 of Claude's prefix check says (S15, `results.json`). */
const PREFIX_REFUSAL = /bound to a different conversation/i;

/** Whether Claude's prefix check refused a thinking block of the request. */
export function isPrefixRefusal(error: unknown): boolean {
  return (
    error instanceof APIError && error.status === 400 && PREFIX_REFUSAL.test(error.apiMessage ?? '')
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
  // The SDK sends `betas` as the request's only `anthropic-beta` header.
  const stream: AsyncIterable<unknown> = request.fallback
    ? client.beta.messages.stream(
        {
          ...(request.body as unknown as BetaStreamParams),
          betas: [SERVER_SIDE_FALLBACK_BETA],
        },
        { signal: call.signal },
      )
    : client.messages.stream(request.body, { signal: call.signal });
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
 * keeps that thinking out of later calls. Never a second time, and never after an event, also when
 * Anthropic had handed the answer to another model.
 */
export async function* respond(
  client: Anthropic,
  call: ModelCall,
  options: RespondOptions = {},
): AsyncGenerator<ModelEvent> {
  const refusalFallback = options.refusalFallback === true;
  let received = false;
  try {
    yield* answer(client, buildRequest(call, { refusalFallback }), call, false, () => {
      received = true;
    });
  } catch (error) {
    // Both checks stay: this SDK raises a 400 only before the first event, but once an event went
    // out, the visitor may have seen part of this answer, and a second call would repeat it.
    if (received || call.signal.aborted || !isPrefixRefusal(error)) throw error;
    console.warn(
      "[askdare] Anthropic refused Claude's reasoning from earlier turns of a conversation (HTTP 400). askdare sent the call again without that reasoning.",
    );
    yield* answer(
      client,
      buildRequest(call, { stripEarlierTurns: true, refusalFallback }),
      call,
      true,
      () => {},
    );
  }
}
