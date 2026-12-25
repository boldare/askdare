import type OpenAI from 'openai';
import type { ResponseInputItem } from 'openai/resources/responses/responses';
import { instructionsFor } from '../bot/versions';
import {
  compactionStopNote,
  compactionStopped,
  firstAfterCompaction,
  floorTooHigh,
} from '../conversations/compaction';
import { blockedNote, withoutBlocked } from '../conversations/guard-notes';
import { isFormValues, storedHandoffNote } from '../conversations/handoff-notes';
import { contextWindow, newItemId, visitorItem } from '../conversations/items';
import { conversationBusy, conversationGone, storeFailure } from '../conversations/owner';
import {
  type CompactionModel,
  type ConversationContext,
  type PositionedItem,
  type StoredCitation,
  type StoredItem,
  VersionConflictError,
} from '../conversations/port';
import { AskdareError } from '../errors';
import type { TokenUsage, TurnRequest, TurnResult } from '../gateway';
import type { Passage } from '../knowledge/port';
import type { MessageEndReason, ProtocolEvent } from '../protocol/events';
import type { ToolUi } from '../protocol/tool-ui';
import { needsApproval } from '../tools/define-tool';
import { HANDOFF, handoffOutput } from '../tools/handoff';
import { configuredBot } from '../tools/load';
import { APPROVAL_OUTPUTS } from '../tools/outputs';
import {
  modelForms,
  SHOW_FORM,
  SHOW_FORM_REFUSED,
  showFormName,
  showFormOutput,
} from '../tools/show-form';
import { SUGGEST_REPLIES, suggestedReplies } from '../tools/suggest-replies';
import { addUsage, ZERO_USAGE } from '../usage';
import { missingFiles, readInlineFiles, replayedFileIds, storedFileIds } from './attachments';
import { storedCitation } from './citations';
import { fromOpenAIError, missingFileError } from './errors';
import { guardedInstructions } from './guardrails';
import { type InlineFiles, toResponseInput } from './items';
import { modelSettingsParams, serviceTierParams } from './model-settings';
import { watchAttempts } from './profiles/client';
import type { ProviderProfile } from './profiles/profile';
import { compactionModel, fromResponseOutput, promptCacheKey, replayInput } from './replay';
import {
  CitationRegistry,
  type FunctionCall,
  ResponseStreamMapper,
  type StepOutcome,
} from './stream-mapper';
import {
  answerSuggestions,
  callsFunctions,
  danglingCallId,
  executeCalls,
  LAST_STEP_REFUSED,
  lastStepRule,
  maxToolCalls,
  responseTools,
  type StepOffer,
  toolChoice,
  triageApprovals,
} from './tools';

/** Calls left without output by an earlier, aborted turn that one turn will repair. */
const MAX_REPAIRS = 3;

function isDeadline(signal: AbortSignal): boolean {
  return (
    signal.aborted && signal.reason instanceof DOMException && signal.reason.name === 'TimeoutError'
  );
}

/** Whether the provider refused the content of a model call, not the setup (ADR-0042). */
function isBlocked(error: unknown, profile: ProviderProfile | undefined): boolean {
  if (!profile) return false;
  const failure = fromOpenAIError(error, false, undefined, profile);
  return failure instanceof AskdareError && failure.code === 'content_blocked';
}

function endReason(outcome: StepOutcome): MessageEndReason {
  if (outcome.status === 'completed') return 'completed';
  if (outcome.incompleteReason === 'max_output_tokens') return 'max_output_tokens';
  if (outcome.incompleteReason === 'content_filter') return 'content_filter';
  return 'completed';
}

/** Function call outputs as stored items. */
function storedOutputs(items: readonly ResponseInputItem[]): StoredItem[] {
  return items.flatMap((item): StoredItem[] =>
    item.type === 'function_call_output' &&
    typeof item.output === 'string' &&
    typeof item.call_id === 'string'
      ? [{ id: newItemId(), type: 'call_output', callId: item.call_id, output: item.output }]
      : [],
  );
}

/**
 * The outputs for the calls of tools that need approval still waiting in an item store's window
 * when the visitor writes instead of answering the card: `not_approved` (ADR-0038, decision 4).
 * Only such calls can wait there: every other call is stored with its output.
 */
function unapproved(request: TurnRequest, items: readonly StoredItem[]): StoredItem[] {
  const answered = new Set(
    items.flatMap((item) => (item.type === 'call_output' ? [item.callId] : [])),
  );
  return items.flatMap((item): StoredItem[] =>
    item.type === 'call' &&
    !answered.has(item.callId) &&
    // The configured tools: one that couldn't be loaded for this turn still waited for approval.
    needsApproval(configuredBot(request.bot).tools.find((tool) => tool.name === item.name))
      ? [
          {
            id: newItemId(),
            type: 'call_output',
            callId: item.callId,
            output: APPROVAL_OUTPUTS.notApproved,
          },
        ]
      : [],
  );
}

/**
 * A turn in an OpenAI conversation that failed because files are gone at OpenAI. The conversation
 * keeps its items there, so askdare can't put a placeholder in an expired file's place, as it does
 * for its own stores (0.8-h1): OpenAI answers 404 on every later turn (verified live on
 * 2026-12-01). One of this turn's own files: the visitor attaches it again. An earlier file: the
 * conversation can't go on, so it answers as a gone one and the chat starts a new conversation.
 */
function throwIfFilesGone(request: TurnRequest, error: unknown): void {
  const named = missingFileError(error);
  if (named === undefined) return;
  const attached = new Set((request.attachments ?? []).map((attachment) => attachment.fileId));
  if (named.length === 0 ? attached.size > 0 : named.some((id) => attached.has(id))) {
    throw new AskdareError('invalid_input', {
      message: 'An attachment expired or is invalid. Please attach it again.',
      key: 'error.attachmentExpired',
    });
  }
  console.warn(
    '[askdare] An attachment of this OpenAI conversation expired at OpenAI (30 days), so the conversation can no longer continue; the visitor starts a new one.',
  );
  throw conversationGone(fromOpenAIError(error, false));
}

/**
 * What a call left without output in an OpenAI conversation gets before the turn goes on: a call
 * that waited for the visitor's approval was not approved (ADR-0038); any other one was cut off
 * with an earlier turn. The call's name is read back from the conversation's latest items.
 */
async function danglingOutput(request: TurnRequest, callId: string): Promise<string> {
  const interrupted = JSON.stringify({ error: 'The previous request was interrupted.' });
  const tools = configuredBot(request.bot).tools;
  if (!tools.some((tool) => tool.approval)) return interrupted;
  try {
    const { items } = await request.conversations.page(request.conversationId, {
      limit: 50,
      signal: request.signal,
    });
    const call = items.find((item) => item.type === 'call' && item.callId === callId);
    return call?.type === 'call' && needsApproval(tools.find((tool) => tool.name === call.name))
      ? APPROVAL_OUTPUTS.notApproved
      : interrupted;
  } catch {
    // Not approved either way: the tool never ran.
    return interrupted;
  }
}

/**
 * Stores the answer to a `suggest_replies` call that came after the answer, without another model
 * call (ADR-0015). Best effort: if it fails, the next turn answers the call before it starts.
 * Provider stores only; an item store writes them with the step.
 */
async function storeOutputs(request: TurnRequest, items: ResponseInputItem[]): Promise<void> {
  try {
    await request.conversations.append(request.conversationId, storedOutputs(items), {
      signal: request.signal,
    });
  } catch (error) {
    // The answer is complete: only a visitor who left ends the turn here, not the deadline.
    if (request.signal.aborted && !isDeadline(request.signal)) throw error;
    console.error("[askdare] could not store the outputs of the step's calls; the next turn will.");
  }
}

/**
 * A conversation an item store keeps (ADR-0024, decision 3): every request replays the whole
 * history with `store: false`, so nothing of it stays at OpenAI, and the turn appends what it
 * produces in an order that never stores a call without its output.
 */
class Replay {
  readonly #request: TurnRequest;
  readonly #model: CompactionModel;
  /** The replayed window: the stored items from the latest compaction on, and the turn's own. */
  #items: StoredItem[];
  /**
   * Files OpenAI no longer has, sent as a placeholder for the rest of the turn. Nothing is
   * rewritten in the store (ADR-0024, decision 3): a later turn finds them again.
   */
  readonly #missing = new Set<string>();
  /** Files the visitor attached in this turn: just checked, so one missing is not an expiry. */
  #attached: ReadonlySet<string> = new Set();
  /** The file store's files the window sends, read and encoded once per turn (ADR-0037). */
  #inline: InlineFiles = new Map();
  #version: number;
  /**
   * Set while the first step after a compaction is still to be stored, when the bot compacts: its
   * input is the conversation's new floor (ADR-0029, decision 7).
   */
  #floorAt: number | undefined;
  /** Whether the conversation stopped compacting (ADR-0029, decision 7). */
  #stopped = false;

  private constructor(request: TurnRequest, version: number, model: CompactionModel) {
    this.#request = request;
    this.#model = model;
    this.#items = [];
    this.#version = version;
  }

  /**
   * Appends the visitor's message before the first model call, at the version the context was
   * read at: of two turns started on the same version, exactly one gets this far.
   */
  static async start(
    request: TurnRequest,
    context: Extract<ConversationContext, { kind: 'items' }>,
    answer: () => Promise<readonly ResponseInputItem[]>,
    profile: ProviderProfile | undefined,
  ): Promise<Replay> {
    const model = compactionModel(request.bot.model, profile);
    const replay = new Replay(request, context.version, model);
    // The store starts at the latest compaction item; this cut is for one that ignores `model`.
    // Without what a provider's guardrail blocked, so neither its text nor its files are sent again.
    const items = withoutBlocked(contextWindow(context.items, { model }));
    const { compactAt } = request.bot.limits;
    if (compactAt !== undefined && firstAfterCompaction(items, model)) replay.#floorAt = compactAt;
    replay.#stopped = compactionStopped(items);
    const visitor = request.approval ? undefined : visitorItem(request);
    const sent = visitor ? [...items, visitor] : items;
    // Before anything runs or is stored: the cap on the conversation's files, and the files
    // themselves, so a store that fails neither leaves a message behind nor runs an approved tool
    // whose output it then couldn't store (ADR-0037).
    request.files?.admit(sent, request.attachments?.length ?? 0);
    // A provider that reads no files gets a placeholder for those an earlier turn attached, and so
    // does any other provider for a file kept at OpenAI (ADR-0042).
    const files = profile?.capabilities.inlineFiles === false ? undefined : request.files;
    const inline = await readInlineFiles(files, sent, request.signal);
    if (profile) replay.forget(replayedFileIds(sent));
    if (visitor && storedFileIds([visitor]).some((id) => inline.get(id) === undefined)) {
      // Just attached and already gone: the visitor attaches it again, as with an expired handle.
      throw new AskdareError('invalid_input', {
        message: 'An attachment expired or is invalid. Please attach it again.',
        key: 'error.attachmentExpired',
      });
    }
    replay.#inline = inline;
    // A visitor's answer to a card opens the turn with the call's output; a message, with the
    // outputs of calls still waiting for approval, which it leaves unapproved (ADR-0038).
    const opening = visitor
      ? [...unapproved(request, items), visitor]
      : storedOutputs(await answer());
    replay.#items.push(...items);
    await replay.#append(opening);
    replay.#items.push(...opening);
    replay.#attached = new Set(replayedFileIds(opening));
    return replay;
  }

  /** What the turn's result says about the store: its version, and whether it stopped compacting. */
  get state(): Pick<TurnResult, 'version' | 'compactionStopped'> {
    return { version: this.#version, ...(this.#stopped ? { compactionStopped: true } : {}) };
  }

  /** The input of the next model call: the whole conversation so far. */
  get input(): ResponseInputItem[] {
    return replayInput(this.#items, this.#model, this.#missing, this.#inline);
  }

  /**
   * Notes that the provider blocked the visitor's message, so later turns leave it out: it checks
   * the whole conversation again with each one. Best effort: the turn has failed anyway.
   */
  async block(): Promise<void> {
    try {
      await this.#append([blockedNote()]);
    } catch (error) {
      console.error(
        `[askdare] could not note a blocked message, so it stays in the conversation: ${error instanceof AskdareError ? error.code : 'internal_error'}`,
      );
    }
  }

  /** The earlier turns' OpenAI files that the input still sends, which may have expired. */
  get fileIds(): string[] {
    return replayedFileIds(this.#items).filter(
      (id) => !this.#missing.has(id) && !this.#attached.has(id),
    );
  }

  /** Sends these files as a placeholder from now on. */
  forget(fileIds: readonly string[]): void {
    for (const id of fileIds) this.#missing.add(id);
  }

  /**
   * Stores one step: its output items together with the outputs of its calls, in one append, so
   * a crash loses at most the step in flight. Resolves to a lookup of each output item's stored ID.
   */
  async record(
    outcome: StepOutcome,
    outputs: readonly ResponseInputItem[],
    citations: CitationRegistry,
    /** The answer's consulted sources, by its provider ID (task 0.8.x-p5). */
    consulted?: ReadonlyMap<string, readonly StoredCitation[]>,
  ): Promise<(providerId: string) => string | undefined> {
    const ids = new Map<string, string>();
    const items: StoredItem[] = [];
    let lastMessage: string | undefined;
    const context = { sources: citations.sources, passages: citations.passages, consulted };
    for (const output of outcome.output) {
      const item = fromResponseOutput(output, this.#model, context);
      if (!item) continue;
      items.push(item);
      if (item.type === 'message') lastMessage = item.id;
      if ('id' in output && typeof output.id === 'string') ids.set(output.id, item.id);
    }
    items.push(...storedOutputs(outputs));
    const compactAt = this.#floorAt;
    this.#floorAt = undefined;
    if (compactAt !== undefined && floorTooHigh(outcome.usage.inputTokens, compactAt)) {
      // Compacting again would soon run every turn; this conversation replays in full from here.
      items.push(compactionStopNote(outcome.usage.inputTokens, compactAt));
      this.#stopped = true;
    }
    await this.#append(items);
    this.#items.push(...items);
    // A server whose streamed IDs differ from its final ones: the answer is the last message.
    return (providerId) => ids.get(providerId) ?? lastMessage;
  }

  /** Cuts the window at a compaction that landed after the context was read. */
  #rewindow(): void {
    this.#items = [...contextWindow(this.#items, { model: this.#model })];
    const { compactAt } = this.#request.bot.limits;
    if (compactAt !== undefined && firstAfterCompaction(this.#items, this.#model)) {
      this.#floorAt = compactAt;
    }
  }

  /**
   * Appends at the version the turn last wrote. A handoff or form note the server appended
   * meanwhile (ADR-0030, ADR-0031) is not another turn: the turn reads it into its window, so the
   * rest of the turn and every later one replay the same order, and appends once more after it.
   * Nor is a compaction that landed right before the turn's first append (ADR-0029, decision 4):
   * the window starts at it, as it will in every later turn.
   */
  async #append(items: readonly StoredItem[]): Promise<void> {
    const { conversations, conversationId, signal } = this.#request;
    for (let retried = false; ; retried = true) {
      try {
        this.#version = await conversations.append(conversationId, items, {
          expect: this.#version,
          signal,
        });
        return;
      } catch (error) {
        if (!(error instanceof VersionConflictError)) {
          throw await storeFailure(conversations, conversationId, error, signal);
        }
        // A note between a call and its output would be an invalid sequence for the model.
        const notes =
          retried || answersEarlierCall(items) ? undefined : await notesSince(this.#request, error);
        // Another turn wrote first: this one stores nothing more (ADR-0024, decision 3).
        if (!notes) throw conversationBusy(error);
        this.#items.push(...notes.items);
        this.#version = notes.version;
        if (notes.items.some(isCompactionItem)) this.#rewindow();
      }
    }
  }
}

const isCompactionItem = (item: StoredItem): boolean =>
  item.type === 'native' && item.kind === 'compaction';

/** Whether these items answer a call stored before them, as an approval's opening does. */
function answersEarlierCall(items: readonly StoredItem[]): boolean {
  const calls = new Set(items.flatMap((item) => (item.type === 'call' ? [item.callId] : [])));
  return items.some((item) => item.type === 'call_output' && !calls.has(item.callId));
}

/** The most items `notesSince` reads: a button's two notes and a form's three, with room. */
const MAX_NOTES = 8;

/**
 * The items appended since the turn's last write, when every one is a handoff or form note
 * (ADR-0030, ADR-0031), the form values that follow one, or a compaction, and the version they
 * leave. Undefined
 * when anything else landed: a visitor's message, another turn's step, or more than `MAX_NOTES`.
 * Notes are only ever appended whole and on their own, so they never split a call from its output,
 * and a compaction only when nothing was written since the turn it follows.
 */
async function notesSince(
  request: TurnRequest,
  conflict: VersionConflictError,
): Promise<{ readonly items: readonly StoredItem[]; readonly version: number } | undefined> {
  const gap = conflict.actual - conflict.expected;
  if (gap < 1 || gap > MAX_NOTES) return undefined;
  let items: readonly PositionedItem[];
  try {
    ({ items } = await request.conversations.page(request.conversationId, {
      limit: gap,
      signal: request.signal,
    }));
  } catch {
    // The store can't say what landed: the conflict stands.
    return undefined;
  }
  // Exactly the items after the turn's last write: one more since the conflict, and it's busy.
  if (items.some((item, index) => item.seq !== conflict.expected + 1 + index)) return undefined;
  if (items.length !== gap) return undefined;
  let afterSent = false;
  for (const item of items) {
    const followsSent = afterSent;
    const note = storedHandoffNote(item);
    afterSent = note?.kind === 'form' && note.state === 'sent';
    if (!note && !(followsSent && isFormValues(item)) && !isCompactionItem(item)) return undefined;
  }
  return { items, version: conflict.actual };
}

/** The turn's `serviceTier`, honoured only on the eval path: a visitor's turn never sends one. */
export function evalServiceTier(request: {
  readonly source?: TurnRequest['source'];
  readonly serviceTier?: TurnRequest['serviceTier'];
}): 'flex' | undefined {
  return request.source === 'eval' ? request.serviceTier : undefined;
}

/** A step's outcome, and whether an attempt before it got no answer (`watchAttempts`). */
type ModelCall = StepOutcome & { readonly lostAttempt: boolean };

async function runStep(
  client: OpenAI,
  request: TurnRequest,
  context: ConversationContext,
  input: ResponseInputItem[],
  citations: CitationRegistry,
  choice: ReturnType<typeof toolChoice>,
  rule: string | undefined,
  web: WebSearchSteps,
  profile: ProviderProfile | undefined,
): Promise<ModelCall> {
  const { bot } = request;
  const tools = responseTools(bot, profile?.model(bot.model).replies);
  const maxCalls = maxToolCalls(bot, web.allowed);
  const instructions = guardedInstructions(
    bot,
    instructionsFor(bot, request.promptVersion)(request.context),
  );
  const attempts = profile ? watchAttempts() : undefined;
  const called = () => {
    if (attempts?.mayBeBilled() !== false) request.onModelCall?.();
  };
  const creating = client.responses.create(
    {
      model: bot.model,
      // A last step that takes functions away says so at the very end, after everything the
      // other steps share (`lastStepRule`).
      instructions: rule === undefined ? instructions : `${instructions}\n\n${rule}`,
      input,
      ...(context.kind === 'provider'
        ? {
            conversation: context.ref,
            // store:false would silently drop the turn from the conversation (spike S1, E10).
            store: true,
            // Deprecated in favour of server-side compaction (`context_management`), which spikes
            // S5 and S5b kept out for now: below ~100k tokens it never shrinks the input
            // (ADR-0003). Kept while OpenAI announces no shutdown date: without it a long
            // conversation fails with 400 instead of dropping its oldest items. If it ever fails,
            // `fromOpenAIError` maps the overflow to `error.conversationTooLong`.
            truncation: 'auto' as const,
          }
        : {
            // Replayed from an item store: nothing of the conversation stays at OpenAI, and the
            // whole history goes in, which `limits.maxTurns` bounds (ADR-0024, decision 3).
            // Encrypted reasoning comes back by default (reasoning guide, "Preserve reasoning
            // without stored responses").
            store: false,
          }),
      stream: true,
      max_output_tokens: bot.limits.maxOutputTokens,
      // The same on every step, the forced last one included, so the cache holds (ADR-0036).
      ...modelSettingsParams(bot.modelSettings),
      safety_identifier: request.safetyIdentifier,
      prompt_cache_key: promptCacheKey(bot),
      // Flex only for an eval turn that opted in, never for a visitor's (ADR-0036 as built).
      ...serviceTierParams(evalServiceTier(request)),
      ...(tools.length > 0 ? { tools, tool_choice: choice, parallel_tool_calls: true } : {}),
      // Bounds the step's web searches, which `allowed_tools` can't count (ADR-0038).
      ...(maxCalls === undefined ? {} : { max_tool_calls: maxCalls }),
      // Search results carry the titles and URLs that file citations link to.
      ...(bot.knowledge?.vectorStoreId ? { include: ['file_search_call.results' as const] } : {}),
      // What only this provider takes, such as OpenRouter's routing (ADR-0042).
      ...profile?.turnFields(bot.model),
    },
    { signal: request.signal, ...attempts?.options },
  );
  // Either way: a call that was lost may have been billed, one answered with an error isn't.
  const stream = await creating.finally(called);
  const mapper = new ResponseStreamMapper(
    request.messageId,
    request.emit,
    citations,
    request.signal,
    {
      started: () => web.started(),
      ended: (call) => request.onToolCall?.(call),
    },
    profile,
  );
  // One event at a time: a cited passage may be looked up before the text after it goes out.
  for await (const event of stream) await mapper.handle(event);
  // The SDK ends iteration quietly when the signal aborts, so check it explicitly.
  if (request.signal.aborted) throw request.signal.reason;
  return { ...mapper.outcome(), lostAttempt: attempts?.lost() ?? false };
}

/**
 * Shows the files the turn's earlier steps found under an answer whose own step searched nothing
 * and cites no file: OpenAI annotates only an answer written in the response that ran the search,
 * so an answer after another tool's step comes without annotations (task 0.8.x-p5). Returns them
 * as stored with the answer; undefined when there are none.
 */
function consultedCitations(
  outcome: StepOutcome,
  citations: CitationRegistry,
  request: TurnRequest,
): StoredCitation[] | undefined {
  if (outcome.searchedFiles || outcome.citedFiles) return undefined;
  const consulted = citations.consulted();
  for (const source of consulted) {
    const { index, isNew } = citations.register(source.key);
    if (isNew) {
      request.emit({
        type: 'citation',
        messageId: request.messageId,
        index,
        title: source.title,
        url: source.url,
      });
    }
  }
  return consulted.length > 0 ? consulted.map(storedCitation) : undefined;
}

/** Counts a failure of the counters by its kind only: a store error may quote its key. */
function counterFailed(error: unknown): void {
  const kind = error instanceof Error ? error.name : typeof error;
  console.error(`[askdare] could not count a web search: ${kind}.`);
}

/**
 * A turn's web searches (ADR-0038, decision 3): whether a step may search, and how often. `perTurn`
 * and the day's counters bound them; with `when: 'fallback'` and the bot's own index, a step may
 * search only once a `search_knowledge` call of this turn returned no passages.
 */
class WebSearchSteps {
  readonly #request: TurnRequest;
  /** Searches started in this turn. */
  #started = 0;
  /** Whether a `search_knowledge` call of this turn found nothing. */
  #knowledgeEmpty = false;
  /** Searches the next step may run; set by `prepare`. */
  allowed = 0;
  readonly #counting: Promise<void>[] = [];

  constructor(request: TurnRequest) {
    this.#request = request;
  }

  /** Remembers what a `search_knowledge` call returned. */
  searchedKnowledge(passages: number): void {
    if (passages === 0) this.#knowledgeEmpty = true;
  }

  /** Decides how many searches the next step may run; 0 takes the tool out of `allowed_tools`. */
  async prepare(): Promise<number> {
    const { bot, webSearch } = this.#request;
    const config = bot.webSearch;
    this.allowed = 0;
    if (!config) return 0;
    // Enforced only with the bot's own index; with a vector store the instructions ask for it.
    if (config.when === 'fallback' && bot.knowledge?.index && !this.#knowledgeEmpty) return 0;
    const left = config.limits.perTurn - this.#started;
    if (left <= 0) return 0;
    // An exhausted counter takes the tool out until the next day. A store that fails is the
    // same as one that is exhausted: searches cost money, so this fails closed.
    const today = webSearch ? await webSearch.left().catch(() => 0) : left;
    this.allowed = Math.max(0, Math.min(left, today));
    return this.allowed;
  }

  /** Counts a search as it starts: it stays counted whatever it returns. */
  started(): void {
    this.#started += 1;
    const counting = this.#request.webSearch?.count(1).catch(counterFailed);
    if (counting) this.#counting.push(counting);
  }

  /** Waits for the counters of the searches started so far. */
  async settled(): Promise<void> {
    await Promise.all(this.#counting.splice(0));
  }
}

/**
 * Runs one chat turn against the Responses API: the model may call the bot's tools for up to
 * `maxSteps - 1` rounds, and the last step must answer in text. Inside an OpenAI conversation by
 * default; with an item store, statelessly from the stored items. All request parameters are
 * server-controlled.
 */
export async function runTurn(
  client: OpenAI,
  request: TurnRequest,
  /** The provider behind `client`; OpenAI when undefined (ADR-0042). */
  profile?: ProviderProfile,
): Promise<TurnResult> {
  const { bot } = request;
  const citations = new CitationRegistry(bot.knowledge?.index, request.observe);
  try {
    return await turn(client, request, citations, profile);
  } finally {
    const unknown = citations.passages?.unknown ?? 0;
    if (unknown > 0) request.observe?.dropped(unknown);
    // Counted, never logged with the text around them (ADR-0025, decision 5).
    if (unknown > 0) {
      console.warn(`[askdare] dropped ${unknown} citation(s) of passages the index doesn't have.`);
    }
  }
}

async function turn(
  client: OpenAI,
  request: TurnRequest,
  citations: CitationRegistry,
  profile: ProviderProfile | undefined,
): Promise<TurnResult> {
  const { bot } = request;
  const mode = profile?.model(bot.model).replies;
  let usage: TokenUsage = ZERO_USAGE;
  let repairs = 0;
  // An item store retries a request once without the files OpenAI no longer has.
  let forgotFiles = false;
  // Options the bot's tools defined in this turn; a later call's replace an earlier one's.
  let toolReplies: readonly string[] | undefined;
  // Options the model suggested in this turn; it may do so once (ADR-0015).
  let replies: readonly string[] | undefined;
  // A turn hands off once, and only while the conversation has handoffs left (ADR-0030).
  let handedOff = request.handoff?.offered !== true;
  // A turn shows one form at most (ADR-0031).
  let formShown = request.showForm === undefined;
  const web = new WebSearchSteps(request);
  // The server keeps at most four per answer (server/stream-turn.ts).
  const onUi = (ui: ToolUi): void =>
    request.emit({ type: 'tool.ui', messageId: request.messageId, ...ui });
  // A turn shows one approval card at most (ADR-0038, decision 4).
  let carded = false;
  const callHandlers = {
    onReplies: (items: readonly string[]) => {
      toolReplies = items;
    },
    onUi,
    onPassages: (passages: readonly Passage[]) => {
      citations.addPassages(passages);
      web.searchedKnowledge(passages.length);
    },
  };
  /**
   * The output of the call the visitor answered (ADR-0038): the tool's, run with the stored
   * arguments, when they approved; askdare's `declined` otherwise.
   */
  const answer = async (): Promise<ResponseInputItem[]> => {
    const { approval } = request;
    if (!approval) return [];
    approval.answering?.();
    if (!approval.approve) {
      return [
        {
          type: 'function_call_output',
          call_id: approval.callId,
          output: APPROVAL_OUTPUTS.declined,
        },
      ];
    }
    const { callId, name, arguments: args } = approval;
    return executeCalls([{ callId, name, arguments: args }], request, callHandlers);
  };
  // Model calls the budget holds. A step may call tools only when the call after it is held too.
  let covered = 1;
  const covers = async (call: number): Promise<boolean> => {
    if (covered >= call) return true;
    if (request.reserveCall && !(await request.reserveCall())) return false;
    covered = call;
    return true;
  };
  try {
    const context = await request.conversations
      .context(request.conversationId, {
        model: compactionModel(bot.model, profile),
        signal: request.signal,
      })
      .catch(async (error: unknown) => {
        throw await storeFailure(
          request.conversations,
          request.conversationId,
          error,
          request.signal,
        );
      });
    if (
      context.kind === 'provider' &&
      request.attachments?.some((file) => file.location === 'file-store')
    ) {
      // createChatHandler refuses a file store with a provider store (ADR-0037, decision 3).
      throw new AskdareError('bot_unavailable', {
        cause: "A file store's attachments need a conversation store that keeps items.",
      });
    }
    if (profile && context.kind === 'provider') {
      // createChatHandler refuses the stores it knows; this is one of the app's own.
      throw new AskdareError('bot_unavailable', {
        cause: `${profile.label} needs a conversation store that keeps items: it stores no conversations.`,
      });
    }
    if (context.kind === 'provider' && context.provider !== 'openai') {
      // Another provider's conversation can't continue in an OpenAI response.
      throw new AskdareError('bot_unavailable', {
        cause: `The conversation store keeps its conversations at "${context.provider}", which the OpenAI gateway can't continue.`,
      });
    }
    const replay =
      context.kind === 'items' ? await Replay.start(request, context, answer, profile) : undefined;
    // With a provider store, each request sends only what is new since the last one.
    let input: ResponseInputItem[] = replay
      ? replay.input
      : request.approval
        ? await answer()
        : [toResponseInput(visitorItem(request)) as ResponseInputItem];
    for (let step = 1; step <= bot.limits.maxSteps; step += 1) {
      // The model suggests once, and not after a tool defined options, which win anyway.
      const offer: StepOffer = {
        suggest: replies === undefined && toolReplies === undefined,
        handoff: !handedOff,
        form: !formShown,
        webSearch: (await web.prepare()) > 0,
      };
      const last =
        step === bot.limits.maxSteps ||
        (callsFunctions(bot, offer, mode) && !(await covers(step + 1)));
      let outcome: ModelCall;
      try {
        outcome = await runStep(
          client,
          request,
          context,
          input,
          citations,
          toolChoice(bot, last, offer, mode),
          lastStepRule(bot, last, offer, mode),
          web,
          profile,
        );
      } catch (error) {
        // Only the visitor's own message: after a tool call, the block can be about its result, and
        // the tool may have acted.
        if (replay && step === 1 && !request.approval && isBlocked(error, profile))
          await replay.block();
        if (replay && !forgotFiles) {
          // A replayed attachment expired at OpenAI (30 days) while the conversation lives on.
          const missing = await missingFiles(client, error, replay.fileIds, request.signal);
          if (missing.length > 0) {
            forgotFiles = true;
            replay.forget(missing);
            console.warn(
              `[askdare] ${missing.length} attachment(s) of this conversation expired at OpenAI; the model gets a placeholder instead, on each turn of it.`,
            );
            input = replay.input;
            step -= 1;
            continue;
          }
        }
        if (!replay) throwIfFilesGone(request, error);
        // An item store never holds a call without its output, so only OpenAI's can dangle.
        const callId = replay ? undefined : danglingCallId(error);
        if (!callId || repairs >= MAX_REPAIRS) throw error;
        // A previous turn was cut off after the model called a tool: answer that call first.
        repairs += 1;
        input = [
          {
            type: 'function_call_output',
            call_id: callId,
            output: await danglingOutput(request, callId),
          },
          ...input,
        ];
        step -= 1;
        continue;
      }
      usage = addUsage(usage, outcome.usage);
      request.onStep?.({
        model: outcome.model,
        usage: outcome.usage,
        ...(outcome.webSearchCalls > 0 ? { webSearchCalls: outcome.webSearchCalls } : {}),
        ...(outcome.costUsd === undefined ? {} : { costUsd: outcome.costUsd }),
        ...(outcome.lostAttempt ? { costPartial: true } : {}),
        ...(outcome.usageKnown ? {} : { usageMissing: true }),
      });
      // The last step allows no function, which OpenAI enforces. A provider's upstream may ignore it:
      // such a call never runs, and no step follows, so the turn stays within its limits and budget.
      if (
        profile &&
        last &&
        outcome.functionCalls.some((call) => call.name !== SUGGEST_REPLIES || !outcome.textItemId)
      ) {
        const refused = outcome.functionCalls.map(
          (call): ResponseInputItem => ({
            type: 'function_call_output',
            call_id: call.callId,
            output: LAST_STEP_REFUSED,
          }),
        );
        await replay?.record(outcome, refused, citations);
        return { reason: 'max_steps', usage, ...replay?.state };
      }
      const suggestions: FunctionCall[] = [];
      const shows: FunctionCall[] = [];
      const handoffs: FunctionCall[] = [];
      const approvals: FunctionCall[] = [];
      const calls: FunctionCall[] = [];
      for (const call of outcome.functionCalls) {
        if (call.name === SUGGEST_REPLIES) suggestions.push(call);
        else if (call.name === SHOW_FORM && request.showForm) shows.push(call);
        else if (call.name === HANDOFF && request.handoff) handoffs.push(call);
        else if (needsApproval(bot.tools.find((tool) => tool.name === call.name))) {
          approvals.push(call);
        } else calls.push(call);
      }
      const latest = suggestions.at(-1);
      if (latest) replies = suggestedReplies(latest.arguments) ?? [];
      // Forms go out once the step's calls are done, in call order, like cards (ADR-0031).
      const forms: Extract<ProtocolEvent, { type: 'form' }>[] = [];
      const answered = [...answerSuggestions(suggestions)];
      // The model hears how a handoff went, and answers around it: one more step. Handoffs go
      // first: a handoff that asks for its contact form is the answer's one form, so a `show_form`
      // in the same answer is refused instead of drawing a second form under it.
      const handedBack: ResponseInputItem[] = [];
      for (const call of handoffs) {
        let output: string;
        if (handedOff || !request.handoff) {
          output = handoffOutput('limited');
        } else {
          handedOff = true;
          const { messageId } = request;
          request.emit({ type: 'handoff', messageId, state: 'requested' });
          const result = await request.handoff.run({
            callId: call.callId,
            arguments: call.arguments,
          });
          if (result.state !== 'requested') {
            request.emit({ type: 'handoff', messageId, state: result.state });
          }
          if (result.form) {
            formShown = true;
            forms.push({ type: 'form', messageId, callId: call.callId, ...result.form });
          }
          output = handoffOutput(result.state, result.form, request.context.locale);
        }
        handedBack.push({ type: 'function_call_output', call_id: call.callId, output });
      }
      for (const call of shows) {
        const name = showFormName(call.arguments);
        const offered = modelForms(bot.forms).some((form) => form.name === name);
        const shown =
          !formShown && name !== undefined && offered
            ? await request.showForm?.(name, call.callId)
            : undefined;
        if (shown && name !== undefined) {
          formShown = true;
          forms.push({
            type: 'form',
            messageId: request.messageId,
            callId: call.callId,
            name,
            handle: shown.handle,
            purpose: 'lead',
          });
        }
        answered.push({
          type: 'function_call_output',
          call_id: call.callId,
          output: shown ? showFormOutput(request.context.locale) : SHOW_FORM_REFUSED,
        });
      }
      // Calls that wait for the visitor's approval don't run (ADR-0038, decision 4). A card ends the
      // turn once the step's other calls are done and stored; its call stays open until the
      // visitor answers it.
      const triaged =
        approvals.length > 0 ? await triageApprovals(approvals, request, carded) : undefined;
      if (triaged?.card) {
        carded = true;
        const outputs = [
          ...answered,
          ...handedBack,
          ...triaged.outputs,
          ...(calls.length > 0 ? await executeCalls(calls, request, callHandlers) : []),
        ];
        for (const form of forms) request.emit(form);
        if (replay) await replay.record(outcome, outputs, citations);
        else if (outputs.length > 0) await storeOutputs(request, outputs);
        // Once the conversation holds the call, so the visitor can't answer it before.
        request.emit({ type: 'tool.approval', messageId: request.messageId, ...triaged.card });
        // No options and no rating: the card is what the visitor answers.
        return { reason: endReason(outcome), usage, ...replay?.state };
      }
      if (triaged) answered.push(...triaged.outputs);
      // Options after the answer end the turn: their call is answered without the model. Models
      // mark text written before any call as commentary, options included, so text followed only
      // by options is the answer; taking another step made the model write it a second time.
      // A call before any text takes one more step.
      const answerItemId =
        outcome.answerItemId ??
        (calls.length === 0 &&
        handoffs.length === 0 &&
        approvals.length === 0 &&
        answered.length > 0
          ? outcome.textItemId
          : undefined);
      if (
        calls.length === 0 &&
        handoffs.length === 0 &&
        approvals.length === 0 &&
        (answered.length === 0 || answerItemId)
      ) {
        for (const form of forms) request.emit(form);
        const consulted = answerItemId
          ? consultedCitations(outcome, citations, request)
          : undefined;
        // The last step's items go in with the answers to its `suggest_replies` calls.
        const storedId = replay
          ? await replay.record(
              outcome,
              answered,
              citations,
              answerItemId && consulted ? new Map([[answerItemId, consulted]]) : undefined,
            )
          : undefined;
        if (!replay && answered.length > 0) await storeOutputs(request, answered);
        // Visitors rate the answer by its stored ID in an item store (ADR-0024).
        const rated = answerItemId && storedId ? storedId(answerItemId) : answerItemId;
        const offered = toolReplies ?? replies;
        return {
          reason: endReason(outcome),
          usage,
          ...(rated ? { answerItemId: rated } : {}),
          // A tool's own options win over the model's suggestion (ADR-0015).
          ...(offered ? { replies: offered } : {}),
          ...replay?.state,
        };
      }
      const outputs = [
        ...answered,
        ...handedBack,
        ...(calls.length > 0 ? await executeCalls(calls, request, callHandlers) : []),
      ];
      for (const form of forms) request.emit(form);
      if (replay) {
        // The step's calls are stored only with their outputs, after every call has one.
        await replay.record(outcome, outputs, citations);
        input = replay.input;
      } else {
        input = outputs;
      }
    }
    return { reason: 'max_steps', usage, ...replay?.state };
  } catch (error) {
    throw fromOpenAIError(error, isDeadline(request.signal), evalServiceTier(request), profile);
  } finally {
    await web.settled();
  }
}
