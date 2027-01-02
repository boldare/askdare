/*
 * One call for a structured output on an adapter, shared by the eval grader (ADR-0035, decision 3)
 * and the checks (ADR-0052, decision 4): the call, its `done` read with a turn's guards, and what
 * the `done` says.
 */
import type { ModelSettings } from '../bot/model-settings';
import { AskdareError } from '../errors';
import type { CheckResult } from '../gateway';
import { checkedUsage, modelName, type ReportedUsage, ZERO_USAGE } from '../usage';
import { callSettings, frozen } from './adapter-call';
import { adapterFailure, ignorePromise } from './adapter-failure';
import { EVENTS_PER_PAUSE, MAX_ANSWER_CHARS, raced, release } from './adapter-stream';
import type { CheckedAdapter } from './model-provider';
import type { ModelCall } from './port';

type Fields = Readonly<Record<string, unknown>>;

const isObject = (value: unknown): value is Fields => typeof value === 'object' && value !== null;

/** What a structured call sends, from the server's settings and core's prompt only. */
export interface StructuredRequest {
  /** The ID of the one message the call sends. */
  readonly inputId: string;
  readonly model: string;
  readonly modelSettings: ModelSettings;
  readonly instructions: string;
  /** Untrusted text inside ADR-0019's wrapper. */
  readonly input: string;
  readonly outputSchema: NonNullable<ModelCall['outputSchema']>;
  readonly maxOutputTokens: number;
  readonly safetyIdentifier: string;
}

/** A failed structured answer, the same for the grader and a check. */
export type StructuredStop = 'refused' | 'incomplete' | 'malformed';

/** What a structured call spent, as a result reports it. */
export type StructuredSpend = Pick<CheckResult, 'model' | 'usage' | 'costUsd' | 'usageMissing'>;

/** What a `done` says: a stop without an answer to read, or the answer's text. */
export interface StructuredAnswer {
  /** The outcome of each stop but `end`, whose outcome depends on the answer. */
  readonly stopped: StructuredStop | undefined;
  /** The text of the assistant's messages after `end`. Undefined when it wrote none. */
  readonly text: string | undefined;
  readonly spent: StructuredSpend;
}

const STOPPED: Readonly<Record<string, StructuredStop>> = {
  refusal: 'refused',
  max_output_tokens: 'incomplete',
  tool_calls: 'malformed',
};

/** The call an adapter gets, which it can't change. */
export function structuredCall(
  checked: CheckedAdapter,
  request: StructuredRequest,
  signal: AbortSignal,
): ModelCall {
  return Object.freeze({
    model: request.model,
    settings: callSettings(request.modelSettings, checked.modelSettings),
    instructions: request.instructions,
    note: undefined,
    // The input stays inside ADR-0019's wrapper, in the user message: it is untrusted.
    items: frozen([
      {
        id: request.inputId,
        type: 'message' as const,
        role: 'user' as const,
        parts: [{ type: 'text' as const, text: request.input }],
      },
    ]),
    files: new Map(),
    tools: Object.freeze([]),
    toolChoice: 'none',
    // A frozen copy, so the caller's own schema isn't frozen in place.
    outputSchema: frozen({
      name: request.outputSchema.name,
      schema: structuredClone(request.outputSchema.schema),
    }),
    maxOutputTokens: request.maxOutputTokens,
    endUser: request.safetyIdentifier,
    signal,
  });
}

/**
 * The `done` of one call, read with a turn's guards: the abort race, a pause every 256 events, the
 * cap on streamed text, and the first `done` ending the read. An abort throws the signal's reason.
 */
export async function readDone(checked: CheckedAdapter, call: ModelCall): Promise<Fields> {
  const { signal } = call;
  const failed = (error: unknown): unknown =>
    signal.aborted ? signal.reason : adapterFailure(checked, error);
  if (signal.aborted) throw signal.reason;
  let iterator: AsyncIterator<unknown>;
  try {
    const stream: AsyncIterable<unknown> = checked.adapter.respond(call);
    ignorePromise(stream);
    iterator = stream[Symbol.asyncIterator]();
  } catch (error) {
    throw failed(error);
  }
  let length = 0;
  let events = 0;
  let done: Fields | undefined;
  try {
    while (done === undefined) {
      if (signal.aborted) throw signal.reason;
      let next: IteratorResult<unknown>;
      try {
        next = await raced(
          new Promise<IteratorResult<unknown>>((resolve) => resolve(iterator.next())),
          signal,
        );
      } catch (error) {
        throw failed(error);
      }
      if (next.done) break;
      events += 1;
      if (events % EVENTS_PER_PAUSE === 0) {
        await new Promise<void>((resolve) => setTimeout(resolve, 0));
        if (signal.aborted) throw signal.reason;
      }
      const event: unknown = next.value;
      if (!isObject(event)) continue;
      if (event['type'] === 'done') {
        done = event;
      } else if (event['type'] === 'text' && typeof event['delta'] === 'string') {
        length += event['delta'].length;
        if (length > MAX_ANSWER_CHARS) {
          throw new AskdareError('upstream_error', {
            cause: `${checked.label} streamed more than ${MAX_ANSWER_CHARS} characters in one call.`,
          });
        }
      }
    }
  } finally {
    release(iterator);
  }
  if (signal.aborted) throw signal.reason;
  if (done === undefined) {
    throw new AskdareError('upstream_error', {
      cause: `${checked.label}'s stream ended without done.`,
    });
  }
  return done;
}

/** The text of a `done`'s assistant messages, or undefined when it has none. */
function answerText(items: unknown): string | undefined {
  if (!Array.isArray(items)) return undefined;
  const messages = items.filter(
    (item: unknown): item is Fields =>
      isObject(item) && item['type'] === 'message' && item['role'] === 'assistant',
  );
  if (messages.length === 0) return undefined;
  return messages
    .flatMap((message) => (Array.isArray(message['parts']) ? message['parts'] : []))
    .map((part: unknown) =>
      isObject(part) && part['type'] === 'text' && typeof part['text'] === 'string'
        ? part['text']
        : '',
    )
    .join('');
}

/** What a `done` says of the answer, with what the call spent. */
export function structuredAnswer(checked: CheckedAdapter, done: Fields): StructuredAnswer {
  const stop = done['stop'];
  if (stop !== 'end' && !(typeof stop === 'string' && Object.hasOwn(STOPPED, stop))) {
    throw new AskdareError('upstream_error', {
      cause: `${checked.label} ended the call with an unknown stop reason.`,
    });
  }
  const text = stop === 'end' ? answerText(done['items']) : undefined;
  if (text !== undefined && text.length > MAX_ANSWER_CHARS) {
    throw new AskdareError('upstream_error', {
      cause: `${checked.label} answered with more than ${MAX_ANSWER_CHARS} characters in one call.`,
    });
  }
  const reported: ReportedUsage | undefined = isObject(done['usage']) ? done['usage'] : undefined;
  const counted = checkedUsage(reported);
  // A call that read core's prompt read tokens: zeros would make the call free in the budget.
  const usage = counted && counted.inputTokens > 0 ? counted : undefined;
  const cost = done['costUsd'];
  return {
    stopped: typeof stop === 'string' ? STOPPED[stop] : undefined,
    text,
    spent: {
      model: modelName(done['model']),
      usage: usage ?? ZERO_USAGE,
      ...(typeof cost === 'number' && Number.isFinite(cost) && cost >= 0 ? { costUsd: cost } : {}),
      ...(usage ? {} : { usageMissing: true as const }),
    },
  };
}
