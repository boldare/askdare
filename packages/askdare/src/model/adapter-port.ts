import { newItemId } from '../conversations/items';
import type {
  CompactionModel,
  ConversationContext,
  StoredItem,
  StoredPart,
} from '../conversations/port';
import { AskdareError, TurnAbortedError } from '../errors';
import type { TurnRequest } from '../gateway';
import type { CitationRegistry } from '../turn/citation-registry';
import type { PortCall, PortRecord, PortStep, RepliesMode, TurnPort } from '../turn/port';
import { TextPipeline } from '../turn/text-pipeline';
import { callFiles, callItems, callSettings, modelReplies } from './adapter-call';
import { keptDone } from './adapter-done';
import { adapterFailure, ignorePromise } from './adapter-failure';
import { adapterTools } from './adapter-tools';
import type { CheckedAdapter } from './model-provider';
import type { ModelCall } from './port';

/** A step of an adapter, with the items `stored` turns into stored ones. */
export interface AdapterStep extends PortStep {
  /** The kept items, each with an ID unique within the step. */
  readonly items: readonly StoredItem[];
  /** The turn's citations, for the stored text's passages. */
  readonly citations: CitationRegistry;
}

type Fields = Readonly<Record<string, unknown>>;

/** How many events of an adapter's are read before the turn lets timers run. */
const EVENTS_PER_PAUSE = 256;
/** The most text of one model call, far over any model's output: a stream without an end stops. */
const MAX_ANSWER_CHARS = 2_000_000;

/**
 * Waits for the promise, or rejects as soon as the signal aborts: an adapter that ignores the
 * signal can't hold the turn past its deadline or after the visitor left.
 */
function raced<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  // A late rejection, once nobody waits for it, must not go unhandled.
  promise.catch(() => undefined);
  if (signal.aborted) return Promise.reject(signal.reason);
  return new Promise<T>((resolve, reject) => {
    const abort = (): void => reject(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
    promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
  });
}

/** Lets the adapter clean up, without waiting for it. */
function release(iterator: AsyncIterator<unknown>): void {
  try {
    const returned = iterator.return?.();
    if (returned) Promise.resolve(returned).catch(() => undefined);
  } catch {
    // Its own cleanup failed: nothing of the turn depends on it.
  }
}

const isAbort = (error: unknown): boolean =>
  error instanceof Error && (error.name === 'AbortError' || error.name === 'TimeoutError');

/** An adapter behind the turn loop, for one turn (ADR-0047, decision 1). */
class AdapterPort implements TurnPort<AdapterStep> {
  readonly model: CompactionModel;
  readonly replies: RepliesMode;
  readonly inlineFiles: boolean;
  readonly appendOnly: boolean;
  readonly sendsEveryTool = true;
  readonly #checked: CheckedAdapter;
  readonly #request: TurnRequest;

  constructor(checked: CheckedAdapter, request: TurnRequest) {
    const { bot } = request;
    const replies = modelReplies(checked, bot.model);
    if (replies === undefined) {
      throw new AskdareError('bot_unavailable', {
        cause: `${checked.label} describes no valid replies for the bot's model.`,
      });
    }
    this.#checked = checked;
    this.#request = request;
    this.model = { provider: checked.id, family: bot.model };
    this.replies = replies;
    this.inlineFiles = checked.inlineFiles;
    this.appendOnly = checked.appendOnly;
  }

  accept(context: ConversationContext): void {
    if (context.kind === 'provider') {
      // createChatHandler refuses the stores it knows. This is one of the app's own.
      throw new AskdareError('bot_unavailable', {
        cause: `${this.#checked.label} needs a conversation store that keeps items.`,
      });
    }
  }

  async step(call: PortCall): Promise<AdapterStep> {
    const checked = this.#checked;
    const request = this.#request;
    const { signal } = request;
    const text = new TextPipeline(request.messageId, request.emit, call.citations, signal);
    const streamed: string[] = [];
    let length = 0;
    let events = 0;
    let reasoning = false;
    let done: Fields | undefined;
    const failed = (error: unknown): unknown => {
      if (signal.aborted) return signal.reason;
      return adapterFailure(checked, error);
    };
    const modelCall = this.#call(call);
    request.onModelCall?.();
    let iterator: AsyncIterator<unknown>;
    try {
      const stream: AsyncIterable<unknown> = checked.adapter.respond(modelCall);
      ignorePromise(stream);
      iterator = stream[Symbol.asyncIterator]();
    } catch (error) {
      throw failed(error);
    }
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
        // Events that are always ready would keep timers, the deadline's too, from ever running.
        events += 1;
        if (events % EVENTS_PER_PAUSE === 0) {
          await new Promise<void>((resolve) => setTimeout(resolve, 0));
          if (signal.aborted) throw signal.reason;
        }
        const event = next.value as Fields | undefined;
        const type = typeof event === 'object' && event !== null ? event['type'] : undefined;
        if (type !== 'text' && type !== 'reasoning' && type !== 'call' && type !== 'done') continue;
        if (reasoning && type !== 'reasoning') {
          reasoning = false;
          request.emit({ type: 'reasoning', messageId: request.messageId, state: 'done' });
        }
        if (type === 'text') {
          const delta = event?.['delta'];
          if (typeof delta !== 'string') continue;
          length += delta.length;
          if (length > MAX_ANSWER_CHARS) {
            throw new AskdareError('upstream_error', {
              cause: `${checked.label} streamed more than ${MAX_ANSWER_CHARS} characters in one call.`,
            });
          }
          streamed.push(delta);
          await text.push(delta);
        } else if (type === 'reasoning' && !reasoning) {
          // Only that the model thinks reaches the visitor, never what it thinks.
          reasoning = true;
          request.emit({ type: 'reasoning', messageId: request.messageId, state: 'started' });
        } else if (type === 'done') {
          done = event;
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
    await text.flush();
    const kept = keptDone(checked, done, streamed.join(''), call.items);
    return {
      reason: kept.reason,
      model: kept.model,
      usage: kept.usage,
      usageKnown: kept.usageKnown,
      costUsd: kept.costUsd,
      lostAttempt: false,
      webSearchCalls: 0,
      functionCalls: kept.functionCalls,
      answerItemId: kept.answerItemId,
      textItemId: kept.textItemId,
      searchedFiles: false,
      citedFiles: false,
      items: kept.items,
      citations: call.citations,
    };
  }

  /** Never with consulted sources: only OpenAI's own file search has them (task 0.8.x-p5). */
  stored(step: AdapterStep): PortRecord {
    const ids = new Map<string, string>();
    for (const item of step.items) ids.set(item.id, newItemId());
    const passages = step.citations.passages;
    const items = step.items.map((item): StoredItem => {
      const id = ids.get(item.id) ?? newItemId();
      if (item.type === 'native') {
        return {
          ...item,
          id,
          ...(item.covers
            ? { covers: item.covers.map((covered) => ids.get(covered) ?? covered) }
            : {}),
        };
      }
      if (item.type !== 'message') return { ...item, id };
      // The markers stay in the text, and the passages they cite go with it (ADR-0024, decision 8).
      const parts = item.parts.map((part): StoredPart => {
        if (part.type !== 'text') return part;
        const citations = passages?.citationsOf(part.text) ?? [];
        return citations.length > 0
          ? { type: 'text', text: part.text, citations }
          : { type: 'text', text: part.text };
      });
      return { ...item, id, parts };
    });
    return { items, ids };
  }

  async recover(): Promise<undefined> {
    return undefined;
  }

  blocked(error: unknown): boolean {
    return error instanceof AskdareError && error.code === 'content_blocked';
  }

  failure(error: unknown, deadline: boolean): Error {
    if (error instanceof AskdareError || error instanceof TurnAbortedError) return error;
    if (isAbort(error) || this.#request.signal.aborted) {
      return deadline
        ? new AskdareError('timeout', { cause: error })
        : new TurnAbortedError('Turn aborted by the caller.', { cause: error });
    }
    return new AskdareError('internal_error', { cause: error });
  }

  /** One `ModelCall`, built from the server's settings only. */
  #call(call: PortCall): ModelCall {
    const checked = this.#checked;
    const { bot, safetyIdentifier, signal } = this.#request;
    return Object.freeze({
      model: bot.model,
      settings: callSettings(bot.modelSettings, checked.modelSettings),
      instructions: call.instructions,
      note: call.rule,
      items: callItems(call.items, checked.id, call.files),
      files: callFiles(call.files),
      tools: adapterTools(bot, this.replies),
      toolChoice: call.last ? 'none' : 'auto',
      maxOutputTokens: bot.ownOutputLimit || call.last ? bot.limits.maxOutputTokens : undefined,
      endUser: safetyIdentifier,
      signal,
    });
  }
}

/** The turn loop's port to an adapter, for one turn (ADR-0047, decision 1). */
export function adapterTurnPort(
  checked: CheckedAdapter,
  request: TurnRequest,
): TurnPort<AdapterStep> {
  return new AdapterPort(checked, request);
}
