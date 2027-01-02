import type { AttachmentKind } from './attachments/files';
import type { Bot, BotContext } from './bot/define-bot';
import type { ModelSettings } from './bot/model-settings';
import type { ConversationStore, StoredItem } from './conversations/port';
import type { KnowledgeIndex } from './knowledge/port';
import type { DoctorCheck } from './protocol/doctor';
import type { MessageEndReason, ProtocolEvent } from './protocol/events';
import type { HandoffForm, HandoffState, HandoffWords } from './protocol/handoff';
import type { ToolUi } from './protocol/tool-ui';
import type { TurnFallback, TurnPort } from './turn/port';

export interface TokenUsage {
  readonly inputTokens: number;
  /** Input tokens read from the prompt cache; part of `inputTokens`. */
  readonly cachedInputTokens: number;
  /** Input tokens written to the prompt cache; part of `inputTokens`. */
  readonly cacheWriteTokens: number;
  readonly outputTokens: number;
  /** Output tokens spent on reasoning; part of `outputTokens`. */
  readonly reasoningTokens: number;
}

/** One model call of a turn, reported as it ends. */
export interface StepRecord {
  /** The model that answered, as the provider reports it. */
  readonly model: string | undefined;
  readonly usage: TokenUsage;
  /** Web searches the call ran, as OpenAI bills them (ADR-0038, decision 3). */
  readonly webSearchCalls?: number | undefined;
  /** What the provider says it charged for the call, in US dollars; absent on OpenAI (ADR-0042). */
  readonly costUsd?: number | undefined;
  /** An earlier attempt of the call got no answer and may have been billed too: `costUsd` is a part. */
  readonly costPartial?: true | undefined;
  /** Another provider reported no usage that can be true: `usage` is zero, not what was used. */
  readonly usageMissing?: true | undefined;
  /**
   * `usage` per model, for a call the provider ran on more than one model: `model` answered, and
   * the parts sum to `usage`. Absent for a call on one model.
   */
  readonly byModel?: readonly { readonly model: string; readonly usage: TokenUsage }[] | undefined;
}

/**
 * The daily web search counters of one turn (ADR-0038, decision 3): checked before the search is
 * offered, and counted as each search starts.
 */
export interface TurnWebSearch {
  /** Searches the day's counters still allow, read without counting. */
  left(): Promise<number>;
  /** Counts searches that started; they stay counted whatever they return. */
  count(searches: number): Promise<void>;
}

/** One function call of a turn, reported as it ends. */
export interface ToolCallRecord {
  readonly name: string;
  /** Epoch milliseconds. */
  readonly startedAt: number;
  readonly durationMs: number;
  readonly outcome: 'ok' | 'error' | 'timeout';
  /** What the call reached: a function, an `httpTool`'s endpoint, an MCP server or a web search. */
  readonly kind: 'function' | 'http' | 'mcp' | 'web_search';
  /** For an `httpTool`: the remote server's status code, when it answered. */
  readonly status?: number | undefined;
}

/** A file from a verified attachment handle, never an ID taken from the client. */
export interface TurnAttachment {
  readonly fileId: string;
  readonly kind: AttachmentKind;
  /** Absent for an OpenAI file; `file-store` for one in the app's `FileStore` (ADR-0037). */
  readonly location?: 'file-store' | undefined;
}

/** A file read back from the app's file store for a model request, its type checked again. */
export interface InlineFile {
  readonly bytes: Uint8Array;
  readonly mime: string;
  /** A safe file name with the type's extension, sent with a PDF. */
  readonly filename: string;
}

/**
 * The app's file store as a turn sees it (ADR-0037): core reads the files, the gateway sends their
 * bytes inline. Only for conversations in an item store.
 */
export interface TurnFiles {
  /**
   * The files, by ID: `undefined` for one the store no longer has, which the model gets as a
   * placeholder. Rejects when the store fails.
   */
  read(
    ids: readonly string[],
    signal: AbortSignal,
  ): Promise<ReadonlyMap<string, InlineFile | undefined>>;
  /**
   * Refuses the turn's new files when the replay window (the stored items after the latest
   * compaction, and the turn's opening message) would hold more than the bot's
   * `attachments.maxPerConversation`. Called before the opening message is stored.
   */
  admit(window: readonly StoredItem[], attached: number): void;
}

export interface UploadRequest {
  readonly bytes: Uint8Array;
  /** Sanitized name whose extension matches the detected type. */
  readonly filename: string;
  readonly mime: string;
  readonly signal?: AbortSignal;
}

export interface TranscriptionRequest {
  readonly bytes: Uint8Array;
  /** Name whose extension matches the detected container. */
  readonly filename: string;
  readonly mime: string;
  readonly model: string;
  /** ISO 639-1 codes the speech is likely in; dropped when the model refuses them. */
  readonly languages: readonly string[];
  readonly signal?: AbortSignal;
}

export interface TranscriptionResult {
  readonly text: string;
  /** Billed duration, when the model reports one. */
  readonly seconds: number | undefined;
}

export interface TurnRequest {
  readonly bot: Bot;
  readonly conversationId: string;
  /**
   * Where the conversation lives. A provider store records the model's items itself, and the turn
   * appends only what the server writes; an item store gets every item and is replayed statelessly
   * (ADR-0024).
   */
  readonly conversations: ConversationStore;
  /** May be empty when the message only carries attachments. */
  readonly text: string;
  readonly attachments?: readonly TurnAttachment[];
  /**
   * The app's file store, when `createChatHandler` has one (ADR-0037). Absent: a file part kept
   * there goes to the model as a placeholder.
   */
  readonly files?: TurnFiles | undefined;
  readonly context: BotContext;
  /**
   * The conversation's prompt version (ADR-0039), whose instructions the turn sends; the bot's own
   * when absent or no longer defined.
   */
  readonly promptVersion?: string | undefined;
  /** What the host page says about itself (askdare('configure')); untrusted. */
  readonly pageContext?: string | undefined;
  /** Server-generated visitor ID, handed to tools as verified context. */
  readonly visitorId: string;
  /** Stable end-user pseudonym for abuse attribution: an HMAC of the visitor's or user's ID. */
  readonly safetyIdentifier: string;
  /** ID of the assistant message that protocol events refer to. */
  readonly messageId: string;
  readonly signal: AbortSignal;
  readonly emit: (event: ProtocolEvent) => void;
  /**
   * Holds the budget for one more model call before a round of tool calls. `maxOutputTokens` is
   * what that call can write. At a move to a fallback model, it also includes what the fallback
   * may write beyond the calls already held. False when it can't: the step then answers without
   * tools. Absent means every call is covered.
   */
  readonly reserveCall?: ((maxOutputTokens: number) => Promise<boolean>) | undefined;
  /** Called as each model call starts: one without its `onStep` may have been billed all the same. */
  readonly onModelCall?: (() => void) | undefined;
  /** Called after each model call, so a turn that fails later still reports what it spent. */
  readonly onStep?: ((step: StepRecord) => void) | undefined;
  /** Called after each function call. */
  readonly onToolCall?: ((call: ToolCallRecord) => void) | undefined;
  /**
   * Counts one remote call (an `http` or `mcp` tool) as it starts, against the turn's and the
   * day's limits (ADR-0038, decision 5). False when one is used up: the call then fails without
   * running. Absent means no limit.
   */
  readonly remoteCall?: (() => Promise<boolean>) | undefined;
  /**
   * The daily web search counters, for a bot with `webSearch`. Absent: only the bot's `perTurn`
   * bounds its searches.
   */
  readonly webSearch?: TurnWebSearch | undefined;
  /**
   * Runs a `handoff` call (ADR-0030); absent when the bot's model can't hand off. `offered` is
   * false once the conversation used its handoffs: the tool is then not allowed on any step.
   */
  readonly handoff?: TurnHandoff | undefined;
  /** Shows a form the model picked (ADR-0031); absent when the bot offers none to the model. */
  readonly showForm?:
    | ((name: string, callId: string) => Promise<{ readonly handle: string } | undefined>)
    | undefined;
  /**
   * Issues the handle of a call that waits for the visitor's approval (ADR-0038, decision 4).
   * Undefined when it can't: the call then fails without running. Absent: the turn fails such calls.
   */
  readonly requestApproval?: ((call: ApprovalCall) => Promise<string | undefined>) | undefined;
  /**
   * The visitor's answer to a card, in place of a message: the turn answers the call first (runs
   * the tool when approved, `{"status":"declined"}` otherwise), then the model goes on. The call's
   * arguments are those the server read from the stored conversation and checked against the
   * handle, never the request's. `text` is empty then.
   */
  readonly approval?: TurnApprovalAnswer | undefined;
  /** Who runs the turn, for the tools' `ToolContext.source`. Default `chat`. */
  readonly source?: TurnSource | undefined;
  /**
   * The eval path only (`createChatHandler({ eval: { serviceTier } })`, ADR-0036 as built): sent
   * as `service_tier`. Never set for the chat or the console's playground.
   */
  readonly serviceTier?: 'flex' | undefined;
  /**
   * What the turn's searches returned and what the answer cited, with knowledge paths and passage
   * text, which the protocol never carries. Set on the eval path (ADR-0035), and for a chat turn
   * whose check reads the sources (ADR-0052, decision 4). Absent otherwise, so a bot without
   * checks keeps no passage text.
   */
  readonly observe?: TurnObserver | undefined;
  /**
   * The model the turn moves to when its first call fails for a while (ADR-0047, decision 10).
   * Absent: the turn ends with that failure. Never set for eval.
   */
  readonly fallback?: TurnFallback | undefined;
}

/** A bot's fallback model as the handler resolved it (ADR-0047, decision 10). */
export interface FallbackTarget {
  readonly gateway: ModelGateway;
  readonly model: string;
  /** The fallback's own settings: the bot's never carry over. */
  readonly modelSettings: ModelSettings;
}

/** A stored call of a tool that needs approval. */
export interface ApprovalCall {
  readonly callId: string;
  readonly name: string;
  /** JSON, as the model wrote it and the conversation stored it. */
  readonly arguments: string;
}

/** The visitor's answer to a card, as the turn gets it (ADR-0038, decision 4). */
export interface TurnApprovalAnswer extends ApprovalCall {
  readonly approve: boolean;
  /** Called once, as the turn answers the call: before the tool runs, or with the decline. */
  readonly answering?: (() => void) | undefined;
}

/** Who runs a turn: a visitor's chat, the console's playground, or `askdare eval`. */
export type TurnSource = 'chat' | 'console' | 'eval';

/** A source a search of the turn returned, as the eval path or a check sees it. */
export interface SearchedSource {
  /** `file:<id>` for a vector store's file, `passage:<id>` for an own index's passage. */
  readonly key: string;
  /** The knowledge path `askdare kb sync` stored; undefined for a file without one. */
  readonly path: string | undefined;
  /** The text the model read of it. */
  readonly text: string;
}

/** A source the answer cites, as the eval path or a check sees it: once per file or passage. */
export interface CitedSource {
  /** The `[n]` the visitor sees; several files or passages of one page share it. */
  readonly index: number;
  /** As in {@link SearchedSource}; `web` for a link the provider's web search cited. */
  readonly key: string;
  readonly kind: 'file' | 'passage' | 'web';
  readonly path: string | undefined;
  /** What the model read of it, when this turn knows. */
  readonly text: string | undefined;
}

/**
 * Receives what eval (ADR-0035, decision 1) or a check (ADR-0052, decision 4) needs to know about
 * a turn's knowledge. Only those turns have one.
 */
export interface TurnObserver {
  searched(source: SearchedSource): void;
  cited(citation: CitedSource): void;
  /** Citation markers dropped because they named passages the index doesn't have. */
  dropped(count: number): void;
}

/** What a turn needs to run the model's handoff: the server decides everything else. */
export interface TurnHandoff {
  readonly offered: boolean;
  /**
   * True when the check beside the turn has answered that nobody is available, for a bot with
   * `handoff.unavailable.hide: true` (ADR-0056). Read once, before the turn's first model call:
   * then no step offers the tool, and the instructions say why. Not read when `offered` is false:
   * a conversation without handoffs left gets no sentence, and a call hears `limited`.
   */
  readonly hidden?: (() => boolean) | undefined;
  /**
   * Takes the call's raw arguments; never throws: a failure is a state. While nobody is available,
   * the result may carry the site's `message` and `link` (ADR-0056).
   */
  run(call: { readonly callId: string; readonly arguments: string }): Promise<
    {
      readonly state: HandoffState;
      readonly form?: HandoffForm | undefined;
    } & HandoffWords
  >;
}

export interface TurnResult {
  readonly reason: MessageEndReason;
  readonly usage: TokenUsage;
  /**
   * The ID of the answer visitors see, for rating it: the stored item's in an item store, the
   * provider's otherwise. Absent if there was none.
   */
  readonly answerItemId?: string | undefined;
  /**
   * Options proposed for the visitor's next message (ADR-0015), as the source gave them; the
   * server cleans them up before sending.
   */
  readonly replies?: readonly string[] | undefined;
  /**
   * The conversation's version after the turn's last append, in an item store; absent when the
   * provider keeps the conversation. A compaction after the turn expects it (ADR-0029).
   */
  readonly version?: number | undefined;
  /**
   * True when the conversation stopped compacting, because the floor a compaction left was too
   * high (ADR-0029, decision 7): no compaction is reserved or attempted after the turn.
   */
  readonly compactionStopped?: boolean | undefined;
}

/** Compacts a conversation in an item store after a turn (ADR-0029). */
export interface CompactionRequest {
  readonly bot: Bot;
  readonly conversationId: string;
  readonly conversations: ConversationStore;
  /** The turn's file store, which the replayed window's files are read from (ADR-0037). */
  readonly files?: TurnFiles | undefined;
  /** The turn's context, for the bot's instructions: the same prompt prefix, so the cache holds. */
  readonly context: BotContext;
  /** The turn's prompt version, for the same instructions. */
  readonly promptVersion?: string | undefined;
  /** The turn's `safety_identifier`. */
  readonly safetyIdentifier: string;
  /** The turn's `serviceTier`, so the cache holds (`service_tier_changed`). */
  readonly serviceTier?: 'flex' | undefined;
  /**
   * The conversation's version after the turn. When anything was written since, nothing is
   * compacted, and the compaction item is appended only at this version.
   */
  readonly version: number;
  readonly signal: AbortSignal;
}

export interface CompactionResult {
  /**
   * - `compacted`: the compaction item was stored, and the next turn replays from it;
   * - `conflict`: the conversation changed first, so nothing was stored; the next turn may try again;
   * - `skipped`: no request was made: the store keeps no items, or the conversation stopped
   *   compacting (ADR-0029, decision 7);
   * - `failed`: the model returned no compaction item.
   */
  readonly outcome: 'compacted' | 'conflict' | 'skipped' | 'failed';
  /** What the compaction request used; zero when none was made. */
  readonly usage: TokenUsage;
}

/**
 * A function call of a stored turn, with its output when it was answered and didn't fail while
 * running.
 */
export interface StoredCall {
  /** Opaque; tells a turn's payloads apart. */
  readonly callId?: string | undefined;
  readonly name: string;
  /** JSON, as the model wrote it. */
  readonly arguments: string;
  readonly output: string | undefined;
}

/**
 * Finds the options the latest answer offered among its turn's calls, oldest first, so they come
 * back after a reload (ADR-0015). The server cleans them up as it does for a live turn.
 */
export type RepliesReader = (calls: readonly StoredCall[]) => readonly string[] | undefined;

/**
 * Finds the UI payloads among one turn's calls, oldest first, so an answer's cards come back after
 * a reload (ADR-0017). Read for every answer in the history, not only the latest.
 */
export type UiReader = (calls: readonly StoredCall[]) => readonly ToolUi[];

/** Texts to classify with the provider's moderation model (ADR-0019). */
export interface ModerationRequest {
  readonly model: string;
  readonly input: readonly string[];
  readonly signal?: AbortSignal;
}

export interface ModerationResult {
  /** Whether the model flagged any of the texts in any category. */
  readonly flagged: boolean;
  /** The categories flagged for any of the texts. */
  readonly categories: readonly string[];
}

/** What output checks decided about an answer, as stored in its conversation. */
export type AnswerVerdict =
  | { readonly action: 'allowed' }
  | { readonly action: 'withheld' }
  | { readonly action: 'replaced'; readonly text: string };

/**
 * One grader call of an eval run (ADR-0035, decision 3): every graded criterion of a case at
 * once. The prompt is core's (`src/eval/grader.ts`); a gateway only sends it and reads the
 * verdicts back.
 */
export interface GradeRequest {
  /** The app's grader model (`eval.grader`), never the bot's. */
  readonly model: string;
  readonly modelSettings: ModelSettings;
  /** The grader prompt with the case's own text: the team's, so trusted. */
  readonly instructions: string;
  /** The answer and the passages it cited, JSON-encoded inside ADR-0019's wrapper: untrusted. */
  readonly input: string;
  /** The criteria's IDs: the output has exactly one verdict for each. */
  readonly criteria: readonly string[];
  readonly maxOutputTokens: number;
  /** The run's pseudonymous visitor, as its turns sent it. */
  readonly safetyIdentifier: string;
  /** `eval.serviceTier`, as the run's turns send it. */
  readonly serviceTier?: 'flex' | undefined;
  readonly signal: AbortSignal;
}

/** One criterion's verdict, with the grader's reasoning, written before the verdict. */
export interface GradeVerdict {
  readonly id: string;
  readonly reasoning: string;
  readonly pass: boolean;
}

export interface GradeResult {
  /**
   * - `graded`: one verdict per criterion;
   * - `refused`: the model refused to grade;
   * - `incomplete`: the output was cut off (`maxOutputTokens`, or the provider stopped it);
   * - `malformed`: the output didn't match the schema.
   */
  readonly outcome: 'graded' | 'refused' | 'incomplete' | 'malformed';
  /** In the request's order of criteria; empty unless `graded`. */
  readonly verdicts: readonly GradeVerdict[];
  /** The model that graded, as the provider reports it. */
  readonly model: string | undefined;
  readonly usage: TokenUsage;
  /** What the provider says it charged, in US dollars; absent on OpenAI (ADR-0042). */
  readonly costUsd?: number | undefined;
  /** As in {@link StepRecord}. */
  readonly usageMissing?: true | undefined;
}

/** One check call (ADR-0052, decision 4): a structured verdict about a turn that already ran. */
export interface CheckRequest {
  /** The check's name, such as `commitments`: the schema's name and the cache key's suffix. */
  readonly name: string;
  /** The model the app named for the check. Never the client's choice. */
  readonly model: string;
  readonly modelSettings: ModelSettings;
  /** Core's prompt: trusted. */
  readonly instructions: string;
  /** The turn's text, JSON-encoded inside ADR-0019's wrapper: untrusted. */
  readonly input: string;
  /** A strict JSON Schema for the output. */
  readonly schema: Readonly<Record<string, unknown>>;
  readonly maxOutputTokens: number;
  readonly safetyIdentifier: string;
  /** Aborts at the caller's abort and at the check's deadline. */
  readonly signal: AbortSignal;
}

export interface CheckResult {
  /**
   * - `ok`: the output parsed as JSON.
   * - `refused`: the model refused.
   * - `incomplete`: the output was cut off (`maxOutputTokens`, or the provider stopped it).
   * - `malformed`: no text, text that isn't JSON, or an answer the provider says broke the schema.
   */
  readonly outcome: 'ok' | 'refused' | 'incomplete' | 'malformed';
  /** The output parsed as JSON. Only with `ok`. */
  readonly output?: unknown;
  /** The model that checked, as the provider reports it. */
  readonly model: string | undefined;
  readonly usage: TokenUsage;
  /** What the provider says it charged, in US dollars. Absent on OpenAI (ADR-0042). */
  readonly costUsd?: number | undefined;
  /** As in {@link StepRecord}. */
  readonly usageMissing?: true | undefined;
}

/** What `askdare doctor` checks for one bot: the features it uses, with the server's key. */
export interface DiagnoseRequest {
  readonly model: string;
  /** Sent with the dry request, so a value the model rejects fails here (ADR-0036). */
  readonly modelSettings?: ModelSettings | undefined;
  /** The bot's `limits.maxOutputTokens`, for the warning about a high effort. */
  readonly maxOutputTokens?: number | undefined;
  readonly vectorStoreId?: string | undefined;
  /** The bot's own index (ADR-0025): its `diagnose()` checks join the report. */
  readonly knowledgeIndex?: KnowledgeIndex | undefined;
  readonly transcriptionModel?: string | undefined;
  /** Whether the bot takes attachments that go to OpenAI Files: false with a file store. */
  readonly attachments: boolean;
  /** Whether the bot turns `webSearch` on, for the regional endpoints without it. */
  readonly webSearch?: boolean | undefined;
}

/** What `askdare doctor` checks of a service that `services` names (ADR-0047, decision 6). */
export interface ServiceDiagnoseRequest {
  readonly transcriptionModel?: string | undefined;
  readonly moderationModel?: string | undefined;
}

/** What an eval fingerprint hashes of one prompt version in one language (ADR-0035, as built in 0.9-e1). */
export interface EvalInputsRequest {
  /** The bot as a turn sees it: tools with `load` already loaded. */
  readonly bot: Bot;
  readonly version: string;
  readonly context: BotContext;
}

/** One file of a vector store, with the attributes `askdare kb sync` writes. */
export interface VectorStoreFile {
  readonly fileId: string;
  /** Only `completed` copies are searchable. `kb sync` replaces any other. */
  readonly status: string;
  readonly path: string | undefined;
  readonly sha256: string | undefined;
  readonly title: string | undefined;
  readonly url: string | undefined;
}

/**
 * Everything the server needs from the model provider. The OpenAI implementation lives in
 * `src/openai/`. Nothing else may depend on the `openai` package (ADR-0002). Conversations live
 * in a `ConversationStore` (ADR-0024). The turn loop lives in `src/turn/`, and the OpenAI
 * implementation runs it through an internal port (ADR-0047, decision 1).
 */
export interface ModelGateway {
  /**
   * The ID of a provider profile, such as `openrouter`, or of an adapter, for reports (ADR-0042,
   * ADR-0047). Absent on OpenAI.
   */
  readonly provider?: string | undefined;
  /**
   * What a call writes at most when the bot sets no limit and the call isn't the turn's last. Absent
   * on OpenAI and OpenRouter, which send `limits.maxOutputTokens` on every call.
   */
  readonly defaultMaxOutputTokens?: number | undefined;
  /** Stores a visitor's file as model input and returns its ID. Files expire after 30 days. */
  uploadFile(upload: UploadRequest): Promise<string>;
  /** Deletes visitors' files, such as those of a deleted conversation. Best effort. */
  deleteFiles(fileIds: readonly string[]): Promise<void>;
  /** Turns recorded speech into text. Nothing is stored. */
  transcribe(request: TranscriptionRequest): Promise<TranscriptionResult>;
  runTurn(request: TurnRequest): Promise<TurnResult>;
  /**
   * The port `runTurn` runs a turn through, so another turn's loop can move to this gateway's model
   * (ADR-0047, decision 10). Absent: no turn moves here.
   */
  turnPort?(request: TurnRequest): TurnPort;
  /**
   * Summarises a conversation in an item store into one compaction item, after a turn and off the
   * visitor's path (ADR-0029). Absent: conversations are never compacted.
   */
  compact?(request: CompactionRequest): Promise<CompactionResult>;
  /** Classifies texts for `moderation` (ADR-0019). Absent: moderation is unavailable and skipped. */
  moderate?(request: ModerationRequest): Promise<ModerationResult>;
  /**
   * Grades an eval run's last answer (ADR-0035, decision 3). Absent: cases with graded checks are
   * refused on this provider path.
   */
  grade?(request: GradeRequest): Promise<GradeResult>;
  /**
   * Checks a turn's answer with one structured output on the bot's own provider (ADR-0052,
   * decision 4). It has no deadline of its own: `request.signal` carries the caller's. An abort
   * throws as the caller's abort does. Absent: this provider path can't check.
   */
  check?(request: CheckRequest): Promise<CheckResult>;
  /**
   * What every step of an eval turn sends besides the conversation, as JSON data, for the eval
   * fingerprint. Throws when the instructions throw. Absent: the fingerprint is unknown and every
   * case runs.
   */
  evalInputs?(request: EvalInputsRequest): Readonly<Record<string, unknown>>;
  /**
   * A vector store's files with their attributes, for the eval fingerprint. Absent: the
   * fingerprint of a bot on a vector store is unknown.
   */
  vectorStoreFiles?(request: {
    readonly vectorStoreId: string;
    readonly signal: AbortSignal;
  }): Promise<readonly VectorStoreFile[]>;
  /** Small live requests that show whether the key, model and stores work (`askdare doctor`). */
  diagnose(request: DiagnoseRequest): Promise<readonly DoctorCheck[]>;
  /**
   * The same for a gateway that serves `services`: the models it transcribes or moderates with.
   * Absent: the provider serves neither.
   */
  diagnoseService?(request: ServiceDiagnoseRequest): Promise<readonly DoctorCheck[]>;
}
