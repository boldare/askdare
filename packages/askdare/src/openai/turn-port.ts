import type OpenAI from 'openai';
import type { ResponseInputItem, ResponseOutputItem } from 'openai/resources/responses/responses';
import { conversationGone } from '../conversations/owner';
import type {
  CompactionModel,
  ConversationContext,
  StoredCitation,
  StoredItem,
} from '../conversations/port';
import { AskdareError } from '../errors';
import type { TurnRequest } from '../gateway';
import { needsApproval } from '../tools/define-tool';
import { configuredBot } from '../tools/load';
import { APPROVAL_OUTPUTS } from '../tools/outputs';
import type { CitationRegistry } from '../turn/citation-registry';
import type {
  PortCall,
  PortRecord,
  PortRecovery,
  PortStep,
  RepliesMode,
  TurnPort,
} from '../turn/port';
import { missingFiles, replayedFileIds } from './attachments';
import { fromOpenAIError, isTemporary, missingFileError } from './errors';
import { encodeFiles, type InlineFiles, toResponseInput } from './items';
import { modelSettingsParams, serviceTierParams } from './model-settings';
import { watchAttempts } from './profiles/client';
import type { ProviderProfile } from './profiles/profile';
import { compactionModel, fromResponseOutput, promptCacheKey, replayInput } from './replay';
import { ResponseStreamMapper, type StepOutcome } from './stream-mapper';
import { danglingCallId, maxToolCalls, responseTools, toolChoice } from './tools';

/** Calls left without output by an earlier, aborted turn that one turn will repair. */
const MAX_REPAIRS = 3;

/** Whether the provider refused the content of a model call, not the setup (ADR-0042). */
function isBlocked(error: unknown, profile: ProviderProfile | undefined): boolean {
  if (!profile) return false;
  const failure = fromOpenAIError(error, false, undefined, profile);
  return failure instanceof AskdareError && failure.code === 'content_blocked';
}

function endReason(outcome: StepOutcome): PortStep['reason'] {
  if (outcome.status === 'completed') return 'completed';
  if (outcome.incompleteReason === 'max_output_tokens') return 'max_output_tokens';
  if (outcome.incompleteReason === 'content_filter') return 'content_filter';
  return 'completed';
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

/** The turn's `serviceTier`, honoured only on the eval path: a visitor's turn never sends one. */
export function evalServiceTier(request: {
  readonly source?: TurnRequest['source'];
  readonly serviceTier?: TurnRequest['serviceTier'];
}): 'flex' | undefined {
  return request.source === 'eval' ? request.serviceTier : undefined;
}

/** A step's outcome, and whether an attempt before it got no answer (`watchAttempts`). */
type StreamedStep = StepOutcome & { readonly lostAttempt: boolean };

async function runStep(
  client: OpenAI,
  request: TurnRequest,
  call: PortCall,
  input: ResponseInputItem[],
  choice: ReturnType<typeof toolChoice>,
  profile: ProviderProfile | undefined,
): Promise<StreamedStep> {
  const { bot } = request;
  const { context, instructions, rule } = call;
  const tools = responseTools(bot, profile?.model(bot.model).replies);
  const maxCalls = maxToolCalls(bot, call.webSearches);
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
    call.citations,
    request.signal,
    call.webSearch,
    profile,
  );
  // One event at a time: a cited passage may be looked up before the text after it goes out.
  for await (const event of stream) await mapper.handle(event);
  // The SDK ends iteration quietly when the signal aborts, so check it explicitly.
  if (request.signal.aborted) throw request.signal.reason;
  return { ...mapper.outcome(), lostAttempt: attempts?.lost() ?? false };
}

/** A step of the Responses API, with what `stored` turns into items. */
export interface ResponsesStep extends PortStep {
  /** Every output item of the step, in order, as a stateless turn stores them. */
  readonly output: readonly ResponseOutputItem[];
  /** The turn's citations, for the stored text's sources and passages. */
  readonly citations: CitationRegistry;
}

/** The Responses API behind the turn loop, for one turn. */
class ResponsesPort implements TurnPort<ResponsesStep> {
  readonly model: CompactionModel;
  readonly replies: RepliesMode;
  readonly inlineFiles: boolean;
  readonly #client: OpenAI;
  readonly #request: TurnRequest;
  readonly #profile: ProviderProfile | undefined;
  /** Whether an item store keeps the conversation, as `accept` saw it. */
  #replayed = false;
  #repairs = 0;
  // An item store retries a request once without the files OpenAI no longer has.
  #forgotFiles = false;
  /**
   * Files OpenAI no longer has, sent as a placeholder for the rest of the turn. Nothing is
   * rewritten in the store (ADR-0024, decision 3): a later turn finds them again.
   */
  readonly #missing = new Set<string>();
  /** Files the visitor attached in this turn: just checked, so one missing is not an expiry. */
  #attached: ReadonlySet<string> = new Set();
  /** The file store's files the window sends, encoded once per turn (ADR-0037). */
  #inline: InlineFiles | undefined;
  /** What the last call to an item store sent. */
  #sent: readonly StoredItem[] = [];

  constructor(client: OpenAI, request: TurnRequest, profile: ProviderProfile | undefined) {
    this.#client = client;
    this.#request = request;
    this.#profile = profile;
    this.model = compactionModel(request.bot.model, profile);
    this.replies = profile?.model(request.bot.model).replies ?? 'after';
    this.inlineFiles = profile?.capabilities.inlineFiles !== false;
  }

  accept(context: ConversationContext): void {
    const profile = this.#profile;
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
    this.#replayed = context.kind === 'items';
  }

  async step(call: PortCall): Promise<ResponsesStep> {
    const { bot } = this.#request;
    const outcome = await runStep(
      this.#client,
      this.#request,
      call,
      this.#input(call),
      toolChoice(bot, call.last, call.offer, this.replies),
      this.#profile,
    );
    return {
      reason: endReason(outcome),
      model: outcome.model,
      usage: outcome.usage,
      usageKnown: outcome.usageKnown,
      costUsd: outcome.costUsd,
      lostAttempt: outcome.lostAttempt,
      webSearchCalls: outcome.webSearchCalls,
      functionCalls: outcome.functionCalls,
      answerItemId: outcome.answerItemId,
      textItemId: outcome.textItemId,
      searchedFiles: outcome.searchedFiles,
      citedFiles: outcome.citedFiles,
      output: outcome.output,
      citations: call.citations,
    };
  }

  stored(
    step: ResponsesStep,
    consulted: ReadonlyMap<string, readonly StoredCitation[]> | undefined,
  ): PortRecord {
    const ids = new Map<string, string>();
    const items: StoredItem[] = [];
    const context = {
      sources: step.citations.sources,
      passages: step.citations.passages,
      consulted,
    };
    for (const output of step.output) {
      const item = fromResponseOutput(output, this.model, context);
      if (!item) continue;
      items.push(item);
      if ('id' in output && typeof output.id === 'string') ids.set(output.id, item.id);
    }
    return { items, ids };
  }

  async recover(error: unknown): Promise<PortRecovery | undefined> {
    const request = this.#request;
    if (this.#replayed) {
      if (this.#forgotFiles) return undefined;
      // A replayed attachment expired at OpenAI (30 days) while the conversation lives on.
      const missing = await missingFiles(this.#client, error, this.#fileIds(), request.signal);
      if (missing.length === 0) return undefined;
      this.#forgotFiles = true;
      this.#forget(missing);
      console.warn(
        `[askdare] ${missing.length} attachment(s) of this conversation expired at OpenAI; the model gets a placeholder instead, on each turn of it.`,
      );
      return { outputs: [] };
    }
    throwIfFilesGone(request, error);
    // An item store never holds a call without its output, so only OpenAI's can dangle.
    const callId = danglingCallId(error);
    if (!callId || this.#repairs >= MAX_REPAIRS) return undefined;
    // A previous turn was cut off after the model called a tool: answer that call first.
    this.#repairs += 1;
    return { outputs: [{ callId, output: await danglingOutput(request, callId) }] };
  }

  blocked(error: unknown): boolean {
    return isBlocked(error, this.#profile);
  }

  temporary(error: unknown): boolean {
    return isTemporary(error, this.#profile);
  }

  failure(error: unknown, deadline: boolean): Error {
    return fromOpenAIError(error, deadline, evalServiceTier(this.#request), this.#profile);
  }

  /**
   * A call's items as Responses input. With an item store, the whole conversation so far. With a
   * provider store, only what is new since the last request.
   */
  #input(call: PortCall): ResponseInputItem[] {
    if (call.context.kind === 'provider') {
      return call.items.flatMap((item) => toResponseInput(item) ?? []);
    }
    this.#sent = call.items;
    this.#attached = new Set(replayedFileIds(call.opening));
    // Any other provider gets a placeholder for a file kept at OpenAI (ADR-0042).
    if (this.#profile) this.#forget(replayedFileIds(call.items));
    this.#inline ??= encodeFiles(call.files);
    return replayInput(call.items, this.model, this.#missing, this.#inline);
  }

  /** The earlier turns' OpenAI files that the input still sends, which may have expired. */
  #fileIds(): string[] {
    return replayedFileIds(this.#sent).filter(
      (id) => !this.#missing.has(id) && !this.#attached.has(id),
    );
  }

  /** Sends these files as a placeholder from now on. */
  #forget(fileIds: readonly string[]): void {
    for (const id of fileIds) this.#missing.add(id);
  }
}

/**
 * The turn loop's port to the Responses API (ADR-0047, decision 1), for one turn: inside an
 * OpenAI conversation by default, and with an item store statelessly from the stored items.
 */
export function openaiTurnPort(
  client: OpenAI,
  request: TurnRequest,
  /** The provider behind `client`; OpenAI when undefined (ADR-0042). */
  profile?: ProviderProfile,
): TurnPort<ResponsesStep> {
  return new ResponsesPort(client, request, profile);
}
