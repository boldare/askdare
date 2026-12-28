import { AskdareError, TurnAbortedError } from '../errors';
import { GRADER_DEADLINE_MS, graderSchema, readVerdicts } from '../eval/grader-output';
import type { GradeRequest, GradeResult } from '../gateway';
import { checkedUsage, modelName, type ReportedUsage, ZERO_USAGE } from '../usage';
import { callSettings, frozen, modelStructuredOutputs } from './adapter-call';
import { adapterFailure, ignorePromise } from './adapter-failure';
import { EVENTS_PER_PAUSE, MAX_ANSWER_CHARS, raced, release } from './adapter-stream';
import type { CheckedAdapter } from './model-provider';
import type { ModelCall } from './port';

type Fields = Readonly<Record<string, unknown>>;

const isObject = (value: unknown): value is Fields => typeof value === 'object' && value !== null;

/** The ID of the one message a grader call sends. */
const GRADER_INPUT_ID = 'itm_grader_input';

/** The outcome of each stop but `end`, whose outcome depends on the answer. */
const STOPPED: Readonly<Record<string, GradeResult['outcome']>> = {
  refusal: 'refused',
  max_output_tokens: 'incomplete',
  tool_calls: 'malformed',
};

/** The grader's call, built from the server's settings and core's prompt only. */
function graderCall(
  checked: CheckedAdapter,
  request: GradeRequest,
  signal: AbortSignal,
): ModelCall {
  return Object.freeze({
    model: request.model,
    settings: callSettings(request.modelSettings, checked.modelSettings),
    instructions: request.instructions,
    note: undefined,
    // The answer stays inside ADR-0019's wrapper, in the user message: it is untrusted.
    items: frozen([
      {
        id: GRADER_INPUT_ID,
        type: 'message' as const,
        role: 'user' as const,
        parts: [{ type: 'text' as const, text: request.input }],
      },
    ]),
    files: new Map(),
    tools: Object.freeze([]),
    toolChoice: 'none',
    outputSchema: frozen({ name: 'grades', schema: graderSchema(request.criteria) }),
    maxOutputTokens: request.maxOutputTokens,
    endUser: request.safetyIdentifier,
    signal,
  });
}

/**
 * The `done` of one call, read with a turn's guards: the abort race, a pause every 256 events, the
 * cap on streamed text, and the first `done` ending the read.
 */
async function readDone(checked: CheckedAdapter, call: ModelCall): Promise<Fields> {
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

/** What a `done` says of the grades, with what the call spent. */
function gradeOf(checked: CheckedAdapter, done: Fields, criteria: readonly string[]): GradeResult {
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
  // A call that read the grader's prompt read tokens: zeros would make grading free in the budget.
  const usage = counted && counted.inputTokens > 0 ? counted : undefined;
  const cost = done['costUsd'];
  const spent = {
    model: modelName(done['model']),
    usage: usage ?? ZERO_USAGE,
    ...(typeof cost === 'number' && Number.isFinite(cost) && cost >= 0 ? { costUsd: cost } : {}),
    ...(usage ? {} : { usageMissing: true as const }),
  };
  const stopped = typeof stop === 'string' ? STOPPED[stop] : undefined;
  if (stopped !== undefined) return { outcome: stopped, verdicts: [], ...spent };
  const verdicts = text ? readVerdicts(text, criteria) : undefined;
  return verdicts
    ? { outcome: 'graded', verdicts, ...spent }
    : { outcome: 'malformed', verdicts: [], ...spent };
}

/**
 * One eval grader call on an adapter (ADR-0035, decision 3, and ADR-0042, decision 8): core's
 * prompt, the grader's model and settings, no tools, and `outputSchema`. Only for a model the
 * adapter marks `structuredOutputs: true`, so no schema goes to a model that would ignore it.
 * Refusals, cut-off output and answers that miss the schema are outcomes the checks report as not
 * graded. Errors are what the adapter's `classify` makes of them, as in a turn.
 */
export async function adapterGrade(
  checked: CheckedAdapter,
  request: GradeRequest,
): Promise<GradeResult> {
  if (!modelStructuredOutputs(checked, request.model)) {
    throw new AskdareError('bot_unavailable', {
      cause: `${checked.label} doesn't mark the grader's model structuredOutputs: true.`,
    });
  }
  const deadline = new AbortController();
  const timer = setTimeout(
    () => deadline.abort(new DOMException('The grader took too long.', 'TimeoutError')),
    GRADER_DEADLINE_MS,
  );
  const signal = AbortSignal.any([request.signal, deadline.signal]);
  try {
    return gradeOf(
      checked,
      await readDone(checked, graderCall(checked, request, signal)),
      request.criteria,
    );
  } catch (error) {
    // The caller's own abort isn't an error. The deadline is a timeout.
    if (request.signal.aborted) {
      throw new TurnAbortedError('The grader call was aborted by the caller.', { cause: error });
    }
    if (deadline.signal.aborted) throw new AskdareError('timeout', { cause: error });
    throw error;
  } finally {
    clearTimeout(timer);
  }
}
