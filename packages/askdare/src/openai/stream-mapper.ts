import type {
  ResponseFileSearchToolCall,
  ResponseFunctionWebSearch,
  ResponseOutputItem,
  ResponseStreamEvent,
  ResponseUsage,
} from 'openai/resources/responses/responses';
import { WEB_SEARCH } from '../bot/web-search';
import { MarkerMerger } from '../citation-markers';
import { AskdareError } from '../errors';
import type { TokenUsage, ToolCallRecord, TurnObserver } from '../gateway';
import { MarkerRewriter } from '../knowledge/markers';
import { citationKey, PassageLookup, passageCitation } from '../knowledge/passages';
import type { KnowledgeIndex, Passage } from '../knowledge/port';
import type { ProtocolEvent } from '../protocol/events';
import { ZERO_USAGE } from '../usage';
import {
  addSources,
  type CitationSource,
  citationSource,
  citesFiles,
  consultedSources,
  type KnowledgeSources,
} from './citations';
import { fromFailure, streamFailure } from './errors';
import { MarkerStripper, stripMarkers } from './profiles/markers';
import type { ProviderProfile } from './profiles/profile';

export interface FunctionCall {
  readonly callId: string;
  readonly name: string;
  readonly arguments: string;
}

export interface StepOutcome {
  readonly status: 'completed' | 'incomplete';
  readonly incompleteReason: string | undefined;
  /** The model that answered, as the response reports it. */
  readonly model: string | undefined;
  /** The provider's ID of the step's last visible answer message, the one visitors rate. */
  readonly answerItemId: string | undefined;
  /** The provider's ID of the step's last message of any phase, commentary included. */
  readonly textItemId: string | undefined;
  readonly usage: TokenUsage;
  /**
   * False when another provider reported no usage, or one that can't be true: `usage` is then zero,
   * and the turn keeps its reservation. Always true on OpenAI.
   */
  readonly usageKnown: boolean;
  /** What the provider says it charged, in US dollars; undefined when it doesn't (ADR-0042). */
  readonly costUsd: number | undefined;
  readonly functionCalls: readonly FunctionCall[];
  /**
   * Web searches of the step as OpenAI bills them: the response's `tool_usage`, else its `search`
   * actions, never pages opened.
   */
  readonly webSearchCalls: number;
  /** Every output item of the step, in order, as a stateless turn stores them. */
  readonly output: readonly ResponseOutputItem[];
  /** Whether the step ran a `file_search`. */
  readonly searchedFiles: boolean;
  /** Whether the step's text cites a file through an annotation. */
  readonly citedFiles: boolean;
}

/** Assigns stable [n] markers to sources across all steps of one turn. */
export class CitationRegistry {
  readonly #indices = new Map<string, number>();
  /** Files returned by this turn's searches, so citations can link to their pages. */
  readonly sources: KnowledgeSources = new Map();
  /** Passages of the bot's own index this turn can cite; undefined without one. */
  readonly passages: PassageLookup | undefined;
  /** The eval path's observer (ADR-0035); undefined for the chat. */
  readonly #observe: TurnObserver | undefined;
  /** For the observer: each searched file's knowledge path and the text the model read. */
  readonly #files = new Map<string, { readonly path: string | undefined; readonly text: string }>();
  /** Files and passages already reported as cited. */
  readonly #cited = new Set<string>();

  constructor(index?: KnowledgeIndex, observe?: TurnObserver) {
    this.passages = index ? new PassageLookup(index) : undefined;
    this.#observe = observe;
  }

  /** Remembers how to cite each file a search returned, and tells the observer. */
  addFileSearch(call: ResponseFileSearchToolCall): void {
    addSources(call, this.sources);
    const observe = this.#observe;
    if (!observe) return;
    for (const result of call.results ?? []) {
      if (!result.file_id) continue;
      const attribute = result.attributes?.['path'];
      const path = typeof attribute === 'string' && attribute !== '' ? attribute : undefined;
      const text = result.text ?? '';
      const known = this.#files.get(result.file_id);
      this.#files.set(result.file_id, { path, text: known ? `${known.text}\n${text}` : text });
      observe.searched({ key: `file:${result.file_id}`, path, text });
    }
  }

  /** Remembers the passages a `search_knowledge` call returned, and tells the observer. */
  addPassages(passages: readonly Passage[]): void {
    this.passages?.add(passages);
    for (const passage of passages) {
      this.#observe?.searched({
        key: `passage:${passage.sourceId}`,
        path: passage.path,
        text: passage.text,
      });
    }
  }

  /** Tells the observer what a text annotation cites, once per file or link. */
  citedAnnotation(index: number, annotation: unknown): void {
    const observe = this.#observe;
    if (!observe || typeof annotation !== 'object' || annotation === null) return;
    if ('file_id' in annotation && typeof annotation.file_id === 'string') {
      const key = `file:${annotation.file_id}`;
      if (this.#cited.has(key)) return;
      this.#cited.add(key);
      const file = this.#files.get(annotation.file_id);
      observe.cited({ index, key, kind: 'file', path: file?.path, text: file?.text });
    } else if ('url' in annotation && typeof annotation.url === 'string') {
      const key = `url:${annotation.url}`;
      if (this.#cited.has(key)) return;
      this.#cited.add(key);
      observe.cited({ index, key, kind: 'web', path: undefined, text: undefined });
    }
  }

  /** Tells the observer about a cited passage of the bot's own index, once per passage. */
  citedPassage(index: number, passage: Passage): void {
    const key = `passage:${passage.sourceId}`;
    if (!this.#observe || this.#cited.has(key)) return;
    this.#cited.add(key);
    this.#observe.cited({ index, key, kind: 'passage', path: passage.path, text: passage.text });
  }

  /**
   * The files this turn's searches returned, for an answer without file annotations
   * (`consultedSources`). Never reported to the observer as cited.
   */
  consulted(): CitationSource[] {
    return consultedSources(this.sources.keys(), this.sources);
  }

  /** Returns the marker for a source and whether it is new. */
  register(key: string): { readonly index: number; readonly isNew: boolean } {
    const existing = this.#indices.get(key);
    if (existing !== undefined) return { index: existing, isNew: false };
    const index = this.#indices.size + 1;
    this.#indices.set(key, index);
    return { index, isNew: true };
  }

  /** Whether `[index]` is the marker of a source registered in this turn. */
  has(index: number): boolean {
    return Number.isInteger(index) && index >= 1 && index <= this.#indices.size;
  }
}

/** A position the server gave, or anything else it counts. */
const isIndex = (value: unknown): value is number =>
  Number.isSafeInteger(value) && Number(value) >= 0;

/**
 * More than any one model call can use: the largest context windows hold about 2 million tokens. A
 * higher count is a broken answer, and settling it would use up the day's budgets.
 */
const MAX_CALL_TOKENS = 2_500_000;

/** A token count a budget can add up: anything else would break the day's counter. */
const isCount = (value: unknown): value is number => isIndex(value) && value <= MAX_CALL_TOKENS;

/**
 * A response's usage as askdare counts it; undefined when it reports none, or no counts that can be
 * true. The details are optional: servers other than OpenAI may leave them out (spike S6b), and one
 * larger than the whole reads as zero.
 */
export function tokenUsage(usage: ResponseUsage | null | undefined): TokenUsage | undefined {
  const { input_tokens: inputTokens, output_tokens: outputTokens } = usage ?? {};
  if (!isCount(inputTokens) || !isCount(outputTokens)) return undefined;
  const part = (value: unknown, whole: number): number =>
    isCount(value) && value <= whole ? value : 0;
  return {
    inputTokens,
    cachedInputTokens: part(usage?.input_tokens_details?.cached_tokens, inputTokens),
    cacheWriteTokens: part(usage?.input_tokens_details?.cache_write_tokens, inputTokens),
    outputTokens,
    reasoningTokens: part(usage?.output_tokens_details?.reasoning_tokens, outputTokens),
  };
}

/** What the turn hears of a step's web searches (ADR-0038). */
export interface WebSearchHooks {
  /** A search started, so the daily counters count it then. */
  started(): void;
  /** A search ended, for the usage report's `tools`. */
  ended(call: ToolCallRecord): void;
}

/** Output items without the markers {@link MarkerStripper} took out of the streamed text. */
function withoutMarkers(output: readonly ResponseOutputItem[]): ResponseOutputItem[] {
  return output.map((item) =>
    item.type === 'message'
      ? {
          ...item,
          content: item.content.map((part) =>
            part.type === 'output_text' ? { ...part, text: stripMarkers(part.text) } : part,
          ),
        }
      : item,
  );
}

/**
 * The output with only text that was streamed: the visitor saw that, and the bot's output check
 * read that. When a provider's finished messages say anything else, one message with the streamed
 * text takes their place, so the rest never gets into the conversation (T51).
 */
function asStreamed(
  output: readonly ResponseOutputItem[],
  streamed: readonly string[],
): readonly ResponseOutputItem[] {
  const seen = new Set(streamed).add('');
  const honest = output.every(
    (item) =>
      item.type !== 'message' ||
      item.content.every((part) => seen.has(part.type === 'refusal' ? part.refusal : part.text)),
  );
  if (honest) return output;
  const text = streamed.join('');
  const last = output.findLast((item) => item.type === 'message');
  return output.flatMap((item): ResponseOutputItem[] => {
    if (item.type !== 'message') return [item];
    if (item !== last || text === '') return [];
    return [{ ...item, content: [{ type: 'output_text', text, annotations: [] }] }];
  });
}

/** The longest model name taken from a provider: it goes into reports and admin records. */
const MAX_MODEL_NAME = 200;
const modelName = (value: unknown): string | undefined =>
  typeof value === 'string' && value !== '' && value.length <= MAX_MODEL_NAME ? value : undefined;

/** The billable searches a response reports; undefined from a server that leaves them out. */
function billedSearches(response: { readonly tool_usage?: unknown }): number | undefined {
  const usage = response.tool_usage as { web_search?: { num_requests?: unknown } } | undefined;
  const count = usage?.web_search?.num_requests;
  return typeof count === 'number' && Number.isInteger(count) && count >= 0 ? count : undefined;
}

/**
 * Translates one Responses API stream into protocol events. Only text, refusals, citations and
 * reasoning *status* reach the client; tool arguments, reasoning content and everything else stay
 * on the server. Unknown event types are ignored because the SDK adds them in minor releases.
 */
export class ResponseStreamMapper {
  readonly #messageId: string;
  readonly #emit: (event: ProtocolEvent) => void;
  readonly #citations: CitationRegistry;
  readonly #functionCalls: FunctionCall[] = [];
  /**
   * Finished output items by position, for servers whose terminal event leaves them out. A map: the
   * position is the server's word, and a list would grow to it.
   */
  readonly #done = new Map<number, ResponseOutputItem>();
  readonly #markers: MarkerMerger;
  /** Rewrites `[id]` markers of the bot's own index into `[n]`; undefined without one. */
  readonly #rewriter: MarkerRewriter | undefined;
  readonly #profile: ProviderProfile | undefined;
  /** Takes 【…】 markers out of the text; only on a provider profile. */
  readonly #stripper: MarkerStripper | undefined;
  /** The part of a message the stripper is in: the next one is a text of its own. */
  #strippedPart: string | undefined;
  /** The text streamed for each part, without markers; only on a provider profile. */
  readonly #streamed = new Map<string, string>();
  readonly #signal: AbortSignal | undefined;
  readonly #webSearch: WebSearchHooks | undefined;
  /** When each web search of the step started, by item ID, for its report. */
  readonly #searchStarts = new Map<string, number>();
  #webSearchCalls = 0;
  #searchedFiles = false;
  #citedFiles = false;
  #answerItemId: string | undefined;
  #textItemId: string | undefined;
  #outcome: StepOutcome | undefined;

  constructor(
    messageId: string,
    emit: (event: ProtocolEvent) => void,
    citations: CitationRegistry,
    signal?: AbortSignal,
    /** Told as each web search starts and ends (ADR-0038). */
    webSearch?: WebSearchHooks,
    /** The provider that answers; OpenAI when undefined (ADR-0042). */
    profile?: ProviderProfile,
  ) {
    this.#messageId = messageId;
    this.#emit = emit;
    this.#citations = citations;
    this.#signal = signal;
    this.#webSearch = webSearch;
    this.#profile = profile;
    this.#stripper = profile ? new MarkerStripper() : undefined;
    this.#markers = new MarkerMerger((index) => citations.has(index));
    const passages = citations.passages;
    this.#rewriter = passages
      ? new MarkerRewriter((ids) => this.#resolvePassages(passages, ids))
      : undefined;
  }

  /**
   * Handles one event. Returns a promise while a cited passage is looked up in the bot's index:
   * await it before the next event, so text stays in order.
   */
  handle(event: ResponseStreamEvent): void | Promise<void> {
    switch (event.type) {
      case 'response.output_text.delta':
      case 'response.refusal.delta':
        return this.#rewrite(this.#strip(event));
      case 'response.output_text.annotation.added':
        this.#handleAnnotation(event.annotation);
        return;
      case 'response.file_search_call.in_progress':
      case 'response.file_search_call.completed':
        this.#emit({
          type: 'tool.status',
          messageId: this.#messageId,
          callId: event.item_id.slice(0, 128),
          name: 'file_search',
          state: event.type === 'response.file_search_call.completed' ? 'done' : 'running',
        });
        return;
      case 'response.output_item.added':
        if (event.item.type === 'reasoning') {
          this.#emit({ type: 'reasoning', messageId: this.#messageId, state: 'started' });
        } else if (event.item.type === 'message') {
          this.#textItemId = event.item.id;
          if (event.item.phase !== 'commentary') this.#answerItemId = event.item.id;
        } else if (event.item.type === 'web_search_call') {
          if (typeof event.item.id === 'string') this.#searchStarts.set(event.item.id, Date.now());
          this.#webSearch?.started();
          this.#webSearchStatus(event.item, 'running');
        }
        return;
      case 'response.output_item.done':
        // By position; after the last one from a server that leaves the position out.
        this.#done.set(
          isIndex(event.output_index) ? event.output_index : Math.max(-1, ...this.#done.keys()) + 1,
          event.item,
        );
        if (event.item.type === 'reasoning') {
          this.#emit({ type: 'reasoning', messageId: this.#messageId, state: 'done' });
        } else if (event.item.type === 'file_search_call') {
          this.#searchedFiles = true;
          this.#citations.addFileSearch(event.item);
        } else if (event.item.type === 'web_search_call') {
          // OpenAI bills searches; an `open_page` or `find_in_page` of a reasoning model is free.
          if (
            event.item.action?.type !== 'open_page' &&
            event.item.action?.type !== 'find_in_page'
          ) {
            this.#webSearchCalls += 1;
          }
          const failed = event.item.status === 'failed';
          this.#webSearchStatus(event.item, failed ? 'error' : 'done');
          const startedAt = this.#searchStarts.get(event.item.id) ?? Date.now();
          // The report's name and outcome only: never the query or the pages.
          this.#webSearch?.ended({
            name: WEB_SEARCH,
            startedAt,
            durationMs: Date.now() - startedAt,
            outcome: failed ? 'error' : 'ok',
            kind: 'web_search',
          });
        } else if (event.item.type === 'function_call') {
          this.#functionCalls.push({
            callId: event.item.call_id,
            name: event.item.name,
            arguments: event.item.arguments,
          });
        }
        return;
      case 'response.completed':
      case 'response.incomplete': {
        const held = this.#rewrite(this.#flushStripper());
        const rewriter = this.#rewriter;
        if (rewriter) {
          const terminal = event;
          return Promise.resolve(held)
            .then(() => rewriter.flush())
            .then((text) => {
              this.#pushText(text);
              this.#finish(terminal);
            });
        }
        this.#finish(event);
        return;
      }
      case 'response.failed':
        if (this.#profile) throw fromFailure(this.#profile, streamFailure(event.response));
        throw new AskdareError('upstream_error', { cause: event.response.error });
      case 'error':
        if (this.#profile) throw fromFailure(this.#profile, streamFailure({ error: event }));
        throw new AskdareError('upstream_error', {
          cause: { code: event.code, message: event.message },
        });
      default:
        return;
    }
  }

  /** The delta without a provider's markers. Each part is read from its start, as it is stored. */
  #strip(event: {
    readonly item_id: string;
    readonly content_index: number;
    readonly delta: string;
  }): string {
    if (!this.#stripper) return event.delta;
    const part = `${event.item_id}:${event.content_index}`;
    const held = part === this.#strippedPart ? '' : this.#flushStripper();
    this.#strippedPart = part;
    const text = this.#stripper.push(event.delta);
    this.#keepStreamed(text);
    return held + text;
  }

  /** What the stripper still held of its part. */
  #flushStripper(): string {
    const text = this.#stripper?.flush() ?? '';
    this.#keepStreamed(text);
    return text;
  }

  #keepStreamed(text: string): void {
    const part = this.#strippedPart;
    if (part !== undefined) this.#streamed.set(part, (this.#streamed.get(part) ?? '') + text);
  }

  /** Rewritten markers are registered before the merger sees them, so their repeats merge. */
  #rewrite(delta: string): void | Promise<void> {
    if (this.#rewriter) {
      return this.#rewriter.push(delta).then((text) => this.#pushText(text));
    }
    this.#pushText(delta);
  }

  #finish(
    event: Extract<ResponseStreamEvent, { type: 'response.completed' | 'response.incomplete' }>,
  ): void {
    this.#emitText(this.#markers.flush());
    const usage = tokenUsage(event.response.usage);
    const items =
      event.response.output?.length > 0
        ? event.response.output
        : [...this.#done].sort(([a], [b]) => a - b).map(([, item]) => item);
    const output = this.#profile
      ? asStreamed(withoutMarkers(items), [...this.#streamed.values()])
      : items;
    this.#outcome = {
      status: event.type === 'response.completed' ? 'completed' : 'incomplete',
      incompleteReason: event.response.incomplete_details?.reason,
      model: this.#profile ? modelName(event.response.model) : event.response.model || undefined,
      answerItemId: this.#answerItemId,
      textItemId: this.#textItemId,
      usage: usage ?? ZERO_USAGE,
      usageKnown: usage !== undefined || this.#profile === undefined,
      costUsd: this.#profile?.costUsd(event.response.usage),
      functionCalls: this.#functionCalls,
      // No bot on a profile can search the web, whatever its answer says.
      webSearchCalls: this.#profile ? 0 : (billedSearches(event.response) ?? this.#webSearchCalls),
      output,
      searchedFiles: this.#searchedFiles || output.some((item) => item.type === 'file_search_call'),
      // From the items too: a server may send the annotations only with the finished message.
      citedFiles:
        this.#citedFiles ||
        output.some(
          (item) =>
            item.type === 'message' &&
            item.content.some(
              (part) => part.type === 'output_text' && citesFiles(part.annotations),
            ),
        ),
    };
  }

  /** Result of the step. Throws when the stream ended without a terminal event. */
  outcome(): StepOutcome {
    if (!this.#outcome) {
      throw new AskdareError('upstream_error', {
        cause: 'Stream ended without a terminal event.',
      });
    }
    return this.#outcome;
  }

  /** A search's progress, by its item ID: the queries and pages stay on the server (ADR-0038). */
  #webSearchStatus(item: ResponseFunctionWebSearch, state: 'running' | 'done' | 'error'): void {
    if (typeof item.id !== 'string' || item.id === '') return;
    this.#emit({
      type: 'tool.status',
      messageId: this.#messageId,
      callId: item.id.slice(0, 128),
      name: WEB_SEARCH,
      state,
    });
  }

  #pushText(text: string): void {
    this.#emitText(this.#markers.push(text));
  }

  /**
   * Looks up the cited IDs (this turn's results first, the index after) and returns each one's
   * `[n]`, announcing a source the first time it is cited. Unknown IDs are dropped and counted.
   */
  async #resolvePassages(
    passages: PassageLookup,
    ids: readonly string[],
  ): Promise<(id: string) => number | undefined> {
    await passages.resolve(ids, this.#signal);
    return (id) => {
      const passage = passages.get(id);
      if (!passage) {
        passages.unknown += 1;
        return undefined;
      }
      const citation = passageCitation(passage);
      const { index, isNew } = this.#citations.register(citationKey(citation));
      this.#citations.citedPassage(index, passage);
      if (isNew) {
        this.#emit({
          type: 'citation',
          messageId: this.#messageId,
          index,
          title: citation.title,
          url: citation.url,
        });
      }
      return index;
    };
  }

  #emitText(delta: string): void {
    if (delta !== '') this.#emit({ type: 'text.delta', messageId: this.#messageId, delta });
  }

  #handleAnnotation(annotation: unknown): void {
    if (citesFiles([annotation])) this.#citedFiles = true;
    const source = citationSource(annotation, this.#citations.sources);
    if (!source) return;
    const { index, isNew } = this.#citations.register(source.key);
    this.#citations.citedAnnotation(index, annotation);
    if (isNew) {
      this.#emit({
        type: 'citation',
        messageId: this.#messageId,
        index,
        title: source.title,
        url: source.url,
      });
    }
  }
}
