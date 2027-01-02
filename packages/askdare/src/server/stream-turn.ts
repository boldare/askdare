import type { AdminTurnRecord } from '../admin/port';
import type { Bot, BotContext } from '../bot/define-bot';
import { checksInput, checksOutput } from '../bot/guardrails';
import { consentNote } from '../conversations/consent-notes';
import { settledAnswerItems } from '../conversations/guard-notes';
import { conversationGone } from '../conversations/owner';
import type { ConversationInfo, ConversationStore } from '../conversations/port';
import { AskdareError, forLog, TurnAbortedError, toAskdareError } from '../errors';
import type {
  CompactionResult,
  FallbackTarget,
  ModelGateway,
  TokenUsage,
  ToolCallRecord,
  TurnApprovalAnswer,
  TurnAttachment,
  TurnFiles,
  TurnObserver,
  TurnRequest,
  TurnSource,
  TurnWebSearch,
} from '../gateway';
import type { SettledUsage } from '../limits/limits';
import type {
  ErrorCode,
  FeedbackHandle,
  MessageEndReason,
  ProtocolEvent,
} from '../protocol/events';
import { normalizeReplies } from '../protocol/replies';
import { encodeComment, encodeEvent } from '../protocol/sse';
import { MAX_TOOL_UI } from '../protocol/tool-ui';
import { PROTOCOL_HEADER, PROTOCOL_VERSION } from '../protocol/version';
import { turnKey, turnLogTtl } from '../resume/turn-key';
import type { TurnEventLog } from '../resume/turn-log';
import { type TurnLogWriter, turnLogWriter } from '../resume/turn-log-writer';
import type { ConsentGrant } from '../security/tokens';
import { loadTurnTools } from '../tools/load';
import type { TurnFallback } from '../turn/port';
import { addUsage, ZERO_USAGE } from '../usage';
import { consentRecord } from './consent';
import { GatewayUnavailableError } from './gateway-unavailable';
import { blockedError, type GuardOptions, guardInput, guardOutput } from './guardrails';
import type { ChatTranscriptCitation, ChatTranscriptReport } from './transcript-report';
import { type ChatCompactionReport, type ChatUsageReport, providerField } from './usage-report';

/** The most models a turn's usage is split by: a store ignores a longer split. */
const MAX_USAGE_MODELS = 8;

export interface StreamTurnOptions {
  readonly gateway: ModelGateway;
  /** Where the conversation lives (ADR-0024). */
  readonly conversations: ConversationStore;
  /** Who a new conversation belongs to: `visitor:<id>` or `user:<key>` (ADR-0009). */
  readonly owner: string;
  /**
   * Whether a resumed conversation belongs to this bot and session, from what the store says
   * about it. A conversation that doesn't, or no longer exists, ends the turn with `not_found`.
   */
  readonly owns?: ((info: ConversationInfo | undefined) => boolean) | undefined;
  readonly bot: Bot;
  /** Who runs the turn, for `ChatUsageReport.source` and `ToolContext.source`. Default `chat`. */
  readonly source?: TurnSource | undefined;
  /**
   * `eval.serviceTier`, for the eval path's turns and their compaction (ADR-0036 as built). Ignored
   * unless `source` is `eval`: a visitor's turn never runs at Flex.
   */
  readonly serviceTier?: 'flex' | undefined;
  /**
   * The eval path only (ADR-0035): receives every protocol event the turn sends, after output
   * checks, as the visitor would have seen them.
   */
  readonly onEvent?: ((event: ProtocolEvent) => void) | undefined;
  /** The eval path only: what the turn's searches returned and its answer cited. */
  readonly observe?: TurnObserver | undefined;
  /** Already validated user message; empty when only files are sent, or with `approval`. */
  readonly text: string;
  /**
   * The visitor's answer to a card, in place of a message (ADR-0038): the call as the server read
   * it from the stored conversation and checked against the handle.
   */
  readonly approval?: Omit<TurnApprovalAnswer, 'answering'> | undefined;
  /**
   * Gives the answer's one-time claim back when the turn fails before it answered the call, so
   * the visitor can answer the card again.
   */
  readonly releaseApproval?: (() => Promise<void>) | undefined;
  /** Files from verified attachment handles. */
  readonly attachments?: readonly TurnAttachment[];
  /** The app's file store, which replayed files are read from (ADR-0037). */
  readonly files?: TurnFiles | undefined;
  /** What the host page says about itself; untrusted. */
  readonly pageContext?: string | undefined;
  readonly context: BotContext;
  /**
   * The conversation's prompt version (ADR-0039): the one sealed in its grant, or for a new
   * conversation the one it was assigned. Its instructions answer, and every report names it.
   */
  readonly version: string;
  readonly visitorId: string;
  /** Conversation to continue; a new one is created when absent. */
  readonly conversationId?: string | undefined;
  /** Aborted when the visitor disconnects. Ends the stream, not a model call already under way. */
  readonly signal: AbortSignal;
  /** Keeps the turn alive after the response ends (serverless platforms), e.g. Next.js `after`. */
  readonly waitUntil?: ((work: Promise<unknown>) => void) | undefined;
  /** Turns the visitor's or user's ID into OpenAI's `safety_identifier` (an HMAC). */
  readonly pseudonym: (value: string) => Promise<string>;
  /**
   * Issues the client-side handle for a new conversation, and a fresh one after each turn. With
   * `consent`, `noted` says whether the acceptance's note is stored in the conversation.
   */
  readonly issueResumeToken: (conversationId: string, noted?: boolean) => Promise<string>;
  /**
   * The turn's acceptance and whether its note is stored, for a bot with `consent`; only
   * `POST /messages` sets it (ADR-0050, decisions 4 and 8). The turn stores the note with its
   * opening when the bot records and it isn't noted, never with an approval. `message.end` then
   * brings a resume token after every turn, a conversation's first included.
   */
  readonly consent?:
    | { readonly grant: ConsentGrant | undefined; readonly noted: boolean }
    | undefined;
  /**
   * Settles the budget after a completed turn, with real usage, its conversation and the input of
   * its last model call (the history the next turn replays). `partial` when a call's usage is
   * missing.
   */
  readonly settle?:
    | ((usage: SettledUsage, conversationId: string, historyTokens: number) => void)
    | undefined;
  /**
   * Receives the turn's report once the stream has ended, for the `onUsage` hook. Awaited inside
   * the turn's `waitUntil` work; whatever it throws is caught.
   */
  readonly report?: ((report: ChatUsageReport) => void | Promise<void>) | undefined;
  /**
   * Receives the turn's transcript once the stream has ended, for the `onTranscript` hook: the
   * visitor's text after `onInput` and the answer they saw after output checks. Called once for
   * each turn whose answer finished, withheld ones included; never for a turn that failed or
   * stopped before that. Awaited inside the turn's `waitUntil` work; whatever it throws goes to
   * `onError` by its error's name only, since it may hold content.
   */
  readonly transcript?: ((report: ChatTranscriptReport) => void | Promise<void>) | undefined;
  /**
   * Receives what the admin store keeps of the turn (ADR-0032), after `report` and `transcript`
   * were handed over: the same values, plus the conversation's own ID. Never throws.
   */
  readonly record?: ((turn: TurnRecordInput) => Promise<void>) | undefined;
  /** Whether `record` gets the transcript too (`admin.transcripts`). */
  readonly recordText?: boolean | undefined;
  /** Issues the rating handle of the answer; absent when the bot's answers can't be rated. */
  readonly issueFeedback?:
    | ((conversationId: string, itemId: string) => Promise<FeedbackHandle>)
    | undefined;
  /**
   * Takes the conversation for this turn, so no second turn runs on it at once; resolves to the
   * release, called once the turn has ended. Throws `rate_limited` when another turn holds it.
   * Set for bots with output checks, whose history depends on each turn's note (ADR-0022).
   */
  readonly lockConversation?:
    | ((conversationId: string) => Promise<() => Promise<void>>)
    | undefined;
  /**
   * The handoff and form actions of the turn (ADR-0030, ADR-0031), once its conversation is
   * known. Absent for a bot with neither.
   */
  readonly actions?:
    | ((conversationId: string) => Promise<
        Pick<TurnRequest, 'handoff' | 'showForm' | 'requestApproval'> & {
          /**
           * Runs once the turn has ended, however it ended, after the conversation was released:
           * a live chat's `waiting` note (ADR-0044). Whatever it throws is reported by name.
           */
          readonly afterTurn?: (() => Promise<void>) | undefined;
        }
      >)
    | undefined;
  /**
   * Whether a person is offered, for a bot with `handoff.unavailable.hide` (ADR-0056): the answer
   * of the check that started with the turn, sent as `handoff.offer` right before `message.end`.
   * It resolves within two seconds and never rejects. Absent for other bots and turns.
   */
  readonly offered?: Promise<boolean> | undefined;
  /**
   * The console's playground only (ADR-0032, "As built"): called once with a writer for frames
   * outside the protocol, which only the console reads, such as what a handoff would have sent.
   * They are neither numbered nor logged for a resume. Never set for the chat.
   */
  readonly consoleFrames?:
    | ((write: (frame: { readonly type: `console.${string}` }) => void) => void)
    | undefined;
  /** Holds the budget for one more model call before a tool round; see `TurnRequest`. */
  readonly reserveCall?: ((maxOutputTokens: number) => Promise<boolean>) | undefined;
  /**
   * The bot's fallback model (ADR-0047, decision 10), resolved only when the turn's first call
   * failed for a while and nothing reached the visitor yet. Rejects with the reason it can't be
   * had. The chat and the playground set it, and eval never does.
   */
  readonly fallback?: (() => Promise<FallbackTarget | undefined>) | undefined;
  /** The daily web search counters, for a bot with `webSearch`; see `TurnRequest`. */
  readonly webSearch?: TurnWebSearch | undefined;
  /**
   * Takes one remote call from the day's limits (`limits.remoteCalls.perBotPerDay` and
   * `perVisitorPerDay`); false when one is used up. The turn's own limit,
   * `limits.remoteCalls.perTurn`, is counted here first. Absent: only the turn's limit applies.
   */
  readonly takeRemoteCall?: (() => Promise<boolean>) | undefined;
  /**
   * Holds the budget for a compaction after the turn, which rereads `inputTokens`; resolves to its
   * settlement, or undefined when a budget can't cover it. Absent means it is covered.
   */
  readonly reserveCompaction?:
    | ((inputTokens: number) => Promise<{ settle(usage: TokenUsage): Promise<void> } | undefined>)
    | undefined;
  /**
   * Where the turn's events go, numbered, so a visitor whose connection dropped can resume the
   * answer with `POST /resume` (ADR-0027). Logged once the conversation is known, under
   * `turnKey()`; without a log, frames still carry their sequence numbers.
   */
  readonly resume?: TurnEventLog | undefined;
  /** Server-side reporting hook. Receives client-safe errors with internals in `cause`. */
  readonly onError?: ((error: AskdareError) => void) | undefined;
  /** Development only: a setup error's description, shown in the chat instead of the generic one. */
  readonly explain?: ((error: AskdareError) => string | undefined) | undefined;
  readonly heartbeatIntervalMs?: number | undefined;
  readonly generateId?: (() => string) | undefined;
}

/** One turn, as the admin store's writer receives it (ADR-0032, decision 3). */
export interface TurnRecordInput {
  readonly usage: ChatUsageReport;
  /**
   * What a provider that reports its charges took for the turn, as far as it is known: unlike
   * `usage.costUsd`, also of a turn that broke off. Undefined on OpenAI.
   */
  readonly charged?: Pick<AdminTurnRecord, 'costUsd' | 'costPartial'> | undefined;
  /** The conversation store's ID; undefined when the turn failed before creating one. */
  readonly conversationId: string | undefined;
  /** The turn created the conversation. */
  readonly newConversation: boolean;
  /** Sources shown with the answer. */
  readonly citations: number;
  readonly check: ChatTranscriptReport['check'];
  /** With `recordText`, for a turn whose answer finished. */
  readonly transcript: ChatTranscriptReport | undefined;
}

export const STREAM_HEADERS: Readonly<Record<string, string>> = {
  'Content-Type': 'text/event-stream; charset=utf-8',
  'Cache-Control': 'no-cache, no-transform',
  'X-Accel-Buffering': 'no',
  [PROTOCOL_HEADER]: String(PROTOCOL_VERSION),
};

const encoder = new TextEncoder();

function defaultId(): string {
  return `msg_${crypto.randomUUID().replaceAll('-', '')}`;
}

function logError(error: AskdareError): void {
  console.error(`[askdare] turn failed: ${error.code}`, forLog(error.cause));
}

/**
 * How long a compaction after a turn may take in all: the store reads and writes, and the request,
 * which the gateway bounds at a minute.
 */
const COMPACTION_DEADLINE_MS = 90_000;

/** Events that carry the answer's content, held back while output checks run (docs/guardrails.md). */
const HELD: ReadonlySet<ProtocolEvent['type']> = new Set([
  'text.delta',
  'citation',
  'tool.ui',
  // A card shows only under an answer the checks passed as it was (ADR-0038).
  'tool.approval',
]);

/** What a failing hook is logged as: its error's name, never its message, which may hold data. */
export function hookError(error: unknown): string {
  return error instanceof Error ? error.name : typeof error;
}

/**
 * Streams one chat turn as protocol v1 SSE. Sends a comment before any upstream call (Heroku's
 * 30 s first-byte rule), heartbeats on an independent timer (55 s idle rule), and enforces the
 * bot's turn deadline.
 *
 * A visitor who disconnects stops the stream, not the model: once the model call has started, it
 * runs to completion, so the turn is charged its real usage (an aborted response is gone, usage
 * included) and the answer is waiting in the conversation when they return.
 *
 * With output checks on (`onOutput`, or moderation of output), the answer's text, citations and
 * cards are held back until the turn is complete and checked; progress (reasoning, tool status)
 * still streams. A blocked answer never reaches the client (ADR-0019).
 */
export function streamTurn(options: StreamTurnOptions): ReadableStream<Uint8Array> {
  const { bot, gateway, conversations } = options;
  // Flex only on the eval path (ADR-0036 as built): a visitor's or the playground's turn never.
  const serviceTier = options.source === 'eval' ? options.serviceTier : undefined;
  const generateId = options.generateId ?? defaultId;
  const reportError = options.onError ?? logError;
  let closed = false;
  let heartbeat: ReturnType<typeof setInterval> | undefined;

  return new ReadableStream<Uint8Array>({
    start(controller) {
      const write = (chunk: string): void => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(chunk));
        } catch {
          closed = true;
        }
      };
      options.consoleFrames?.((frame) =>
        write(`event: ${frame.type}\ndata: ${JSON.stringify(frame)}\n\n`),
      );
      // Every event is numbered, for the frame's `id:`, and logged once the turn's key is known,
      // also after the visitor left: a resumed stream continues from the log (ADR-0027).
      let seq = 0;
      let logged: TurnLogWriter | undefined;
      const unlogged: ProtocolEvent[] = [];
      const record = (event: ProtocolEvent): number => {
        seq += 1;
        if (logged) logged.write(event);
        else if (options.resume) unlogged.push(event);
        return seq;
      };
      // What the visitor saw of the answer, for the transcript; kept only when there is a hook.
      const keepText = options.transcript !== undefined || options.recordText === true;
      const shown: string[] = [];
      const citations: ChatTranscriptCitation[] = [];
      let wrote = false;
      const emit = (event: ProtocolEvent): void => {
        if (event.type === 'text.delta' && event.delta !== '') wrote = true;
        if (keepText || options.record) {
          if (event.type === 'text.delta') shown.push(event.delta);
          else if (event.type === 'citation') {
            const { index, title, url } = event;
            citations.push({ index, title, ...(url === undefined ? {} : { url }) });
          }
        }
        options.onEvent?.(event);
        write(encodeEvent(event, record(event)));
      };
      const holding = checksOutput(bot.guardrails);
      const held: ProtocolEvent[] = [];
      // At most four UI payloads per answer, each call once, whatever the gateway sends (ADR-0017).
      const cards = new Set<string>();
      const dropped = new Set<string>();
      // Whether the turn sent the visitor anything, held back or not: then it never moves to a
      // fallback model (ADR-0047, decision 10).
      let emitted = false;
      const emitTurn = (event: ProtocolEvent): void => {
        emitted = true;
        if (event.type === 'tool.ui') {
          if (cards.has(event.callId)) return;
          if (cards.size >= MAX_TOOL_UI) {
            if (!dropped.has(event.name)) {
              dropped.add(event.name);
              console.error(
                `[askdare] ui of tool "${event.name}" was dropped: an answer shows at most 4.`,
              );
            }
            return;
          }
          cards.add(event.callId);
        }
        if (holding && HELD.has(event.type)) held.push(event);
        else emit(event);
      };
      const finish = (): void => {
        endedAt ??= Date.now();
        clearInterval(heartbeat);
        if (closed) return;
        closed = true;
        controller.close();
      };

      write(encodeComment('ok'));
      heartbeat = setInterval(
        () => write(encodeComment('ping')),
        options.heartbeatIntervalMs ?? 15_000,
      );
      const deadline = AbortSignal.timeout(bot.limits.turnTimeoutMs);
      const visitorLeft = (): boolean => options.signal.aborted;
      // The signed-in user when there is one, so abuse is traced to a person across devices.
      const subject = options.context.identity
        ? `user:${options.context.identity.id}`
        : options.visitorId;

      // What the turn did, for its report.
      const startedAt = Date.now();
      // When the stream closed: the report's duration leaves out the compaction after it.
      let endedAt: number | undefined;
      let conversationId = options.conversationId;
      let ran = false;
      let steps = 0;
      let model: string | undefined;
      let usage = ZERO_USAGE;
      /** `usage` per model, and whether a call ran on more than one (`StepRecord.byModel`). */
      const byModel = new Map<string, TokenUsage>();
      let split = false;
      let webSearchCalls = 0;
      /** What the model calls so far cost, as far as they said so (ADR-0042). */
      let costUsd: number | undefined;
      /** Whether every ended call said so in full, and the calls started, ended or not. */
      let costWhole = true;
      let calls = 0;
      let lastInput: number | undefined;
      let usageMissing = false;
      const tools: ToolCallRecord[] = [];
      let finishReason: MessageEndReason | undefined;
      let outcome: ChatUsageReport['outcome'] = 'completed';
      let errorCode: ErrorCode | undefined;
      let release: (() => Promise<void>) | undefined;
      /** What the turn's actions note once it has ended (ADR-0044). */
      let afterTurn: (() => Promise<void>) | undefined;
      const runAfterTurn = async (): Promise<void> => {
        const once = afterTurn;
        afterTurn = undefined;
        await once?.().catch((error: unknown) => {
          console.error(`[askdare] could not note the live chat: ${hookError(error)}`);
        });
      };
      // Whether the turn answered the card's call, after which its claim stays taken.
      let answeredCall = false;
      // What the visitor sent, after `onInput`, and what the checks did with the answer.
      let input = '';
      let verdict: ChatTranscriptReport['check'];
      let answerItemId: string | undefined;
      // A compaction after the turn (ADR-0029): due once the turn's last model call read
      // `compactAt` tokens, at the conversation's version after everything the turn wrote.
      let safetyIdentifier: string | undefined;
      let version: number | undefined;
      let compactionDue = false;
      let compaction: ChatCompactionReport | undefined;
      // The gateway whose model answers: the bot's, or its fallback's once the turn moved.
      let answering: ModelGateway = gateway;
      let fallbackFrom: ChatUsageReport['fallbackFrom'];

      /**
       * Starts logging the turn's events under the answer's key, with those sent so far. Appends
       * get a signal of their own: the turn's deadline would refuse the `timeout` error that ends
       * a turn that ran out of time.
       */
      const startLog = async (id: string, messageId: string): Promise<void> => {
        const log = options.resume;
        if (!log) return;
        const ttlMs = turnLogTtl(bot.limits.turnTimeoutMs);
        const key = await turnKey(options.pseudonym, bot.id, id, messageId);
        logged = turnLogWriter(log, key, {
          ttlMs,
          signal: AbortSignal.timeout(ttlMs),
          onError: (error) => {
            // The name only: the error may quote what was being written, which is answer text.
            const message = `The turn log failed, so this answer can't be resumed: ${hookError(error)}.`;
            if (options.onError) options.onError(new AskdareError('internal_error', { message }));
            else console.error(`[askdare] ${message}`);
          },
        });
        for (const event of unlogged) logged.write(event);
        unlogged.length = 0;
      };

      // The bot as the turn sees it, with the tools it loaded (ADR-0038, decision 1).
      let turnBot: Bot = bot;
      // A tool's own report: its message names no URL, header or remote text (`ToolLoadContext`).
      const reportTool = (error: Error): void => {
        const message = error.message.slice(0, 300);
        if (options.onError) options.onError(new AskdareError('internal_error', { message }));
        else console.error(`[askdare] ${message}`);
      };

      // Remote calls of this turn (ADR-0038, decision 5): counted as each starts, before the day's.
      let remoteCalls = 0;
      const remoteCall = async (): Promise<boolean> => {
        remoteCalls += 1;
        if (remoteCalls > bot.limits.remoteCalls.perTurn) return false;
        return options.takeRemoteCall ? options.takeRemoteCall() : true;
      };

      const guard: GuardOptions = {
        bot,
        gateway,
        context: options.context,
        signal: deadline,
      };

      /** A fallback that can't be had, in askdare's words: never what the app's function threw. */
      const reportFallback = (error: unknown): void => {
        reportError(
          error instanceof GatewayUnavailableError
            ? error
            : new AskdareError('internal_error', {
                message: `The fallback model could not be had: ${hookError(error)}.`,
              }),
        );
      };

      /**
       * The bot's fallback model for this turn (ADR-0047, decision 10): a port made from the turn's
       * request with the fallback's model and its own settings, and what the reports say once the
       * turn moved.
       */
      const turnFallback = (
        request: TurnRequest,
        resolve: () => Promise<FallbackTarget | undefined>,
      ): TurnFallback => {
        let target: FallbackTarget | undefined;
        return {
          async port() {
            if (emitted) return undefined;
            try {
              target = await resolve();
            } catch (error) {
              reportFallback(error);
              return undefined;
            }
            if (!target) return undefined;
            const moving = {
              ...request.bot,
              model: target.model,
              modelSettings: target.modelSettings,
            };
            try {
              return target.gateway.turnPort?.({ ...request, bot: moving });
            } catch (error) {
              reportFallback(error);
              return undefined;
            }
          },
          moved(failure) {
            // onError still hears of the bot's own failure.
            reportError(failure);
            fallbackFrom = { model: bot.model, provider: gateway.provider ?? 'openai' };
            model = target?.model ?? model;
            answering = target?.gateway ?? answering;
            // The bot's call failed without a charge, and may have been billed all the same.
            costWhole = false;
          },
          refused() {
            reportError(
              new AskdareError('bot_unavailable', {
                cause: `[askdare] The fallback model of bot "${bot.id}" can't continue this conversation.`,
              }),
            );
          },
        };
      };

      const run = async (): Promise<void> => {
        // Nothing has been spent upstream yet.
        if (visitorLeft()) return;
        // Both up front: the answer's ID names the turn in the log from its first event on.
        const ackId = generateId();
        const messageId = generateId();
        if (conversationId !== undefined && options.owns) {
          const info = await conversations.info(conversationId, deadline);
          if (!options.owns(info)) throw conversationGone();
        }
        if (conversationId !== undefined) await startLog(conversationId, messageId);
        if (conversationId !== undefined && options.lockConversation) {
          release = await options.lockConversation(conversationId);
        }
        // Before a conversation exists: a blocked first message leaves nothing behind.
        // An answer to a card has no text of the visitor's to check.
        const text =
          checksInput(bot.guardrails) && !options.approval
            ? await guardInput(options.text, options.pageContext, guard)
            : options.text;
        input = text;
        if (visitorLeft()) return;
        const accepted = options.consent;
        const note =
          accepted?.grant && !accepted.noted && bot.consent?.record && !options.approval
            ? consentNote(accepted.grant)
            : undefined;
        if (conversationId === undefined) {
          conversationId = await conversations.create(
            { botId: bot.id, owner: options.owner },
            deadline,
          );
          // Before its handle leaves the server, so no other turn can reach it first.
          if (options.lockConversation) release = await options.lockConversation(conversationId);
          // Not noted yet: the first request to the model can still fail.
          const resumeToken = await options.issueResumeToken(
            conversationId,
            accepted ? false : undefined,
          );
          await startLog(conversationId, messageId);
          if (visitorLeft()) {
            // They never received its handle, so nobody could reach or delete it later.
            await conversations.delete(conversationId);
            return;
          }
          emit({ type: 'conversation.created', resumeToken });
        }
        if (visitorLeft()) return;
        emit({ type: 'user.ack', messageId: ackId });
        emit({ type: 'message.start', messageId });
        // From here the client can resume, so the turn is in the log at once, not 100 ms later.
        void logged?.flush();
        safetyIdentifier = await options.pseudonym(subject);
        const { afterTurn: after, ...actions } = (await options.actions?.(conversationId)) ?? {};
        afterTurn = after;
        // Tools read at runtime (an MCP server's) for this turn; one that can't be read sits out.
        turnBot = await loadTurnTools(bot, { signal: deadline, report: reportTool });
        ran = true;
        const turnRequest: TurnRequest = {
          ...actions,
          bot: turnBot,
          conversationId,
          conversations,
          text,
          attachments: options.attachments ?? [],
          ...(options.files ? { files: options.files } : {}),
          pageContext: options.pageContext,
          ...(note ? { consentNote: note } : {}),
          context: options.context,
          promptVersion: options.version,
          visitorId: options.visitorId,
          safetyIdentifier,
          messageId,
          signal: deadline,
          emit: emitTurn,
          source: options.source ?? 'chat',
          ...(serviceTier ? { serviceTier } : {}),
          ...(options.approval
            ? {
                approval: {
                  ...options.approval,
                  answering: () => {
                    answeredCall = true;
                  },
                },
              }
            : {}),
          ...(options.observe ? { observe: options.observe } : {}),
          reserveCall: options.reserveCall,
          remoteCall,
          ...(options.webSearch ? { webSearch: options.webSearch } : {}),
          onModelCall: () => {
            calls += 1;
          },
          onStep: (step) => {
            steps += 1;
            model = step.model ?? model;
            usage = addUsage(usage, step.usage);
            if (step.byModel) split = true;
            for (const part of step.byModel ?? [
              { model: step.model ?? bot.model, usage: step.usage },
            ]) {
              byModel.set(part.model, addUsage(byModel.get(part.model) ?? ZERO_USAGE, part.usage));
            }
            if (step.usageMissing) usageMissing = true;
            webSearchCalls += step.webSearchCalls ?? 0;
            if (step.costUsd !== undefined) costUsd = (costUsd ?? 0) + step.costUsd;
            if (step.costUsd === undefined || step.costPartial) costWhole = false;
            lastInput = step.usage.inputTokens;
          },
          onToolCall: (call) => tools.push(call),
        };
        const result = await gateway.runTurn(
          options.fallback
            ? { ...turnRequest, fallback: turnFallback(turnRequest, options.fallback) }
            : turnRequest,
        );
        finishReason = result.reason;
        answerItemId = result.answerItemId;
        version = result.version;
        options.settle?.(
          usageMissing ? { ...result.usage, partial: true } : result.usage,
          conversationId,
          lastInput ?? result.usage.inputTokens,
        );
        const proposed = result.replies && normalizeReplies(result.replies);
        const released = holding ? await releaseAnswer(conversationId, proposed ?? []) : 'allowed';
        // Only an item store reports a version, so only its conversations compact. Not after a
        // move: the compaction would go to the bot's own model, which just failed.
        const { compactAt } = bot.limits;
        compactionDue =
          fallbackFrom === undefined &&
          compactAt !== undefined &&
          version !== undefined &&
          result.compactionStopped !== true &&
          lastInput !== undefined &&
          lastInput >= compactAt;
        const replies = released === 'allowed' ? proposed : undefined;
        // The live chat's note, once the turn's items are stored and before the client hears the
        // turn ended, so its first read of POST /live finds the chat (ADR-0044).
        await runAfterTurn();
        // A resumed conversation gets a fresh handle: its 30 days count from the last message.
        // Best effort: the old handle stays valid until it expires. With an acceptance, after a
        // first turn too, since its opening, the note with it, is stored once a model call answered.
        const resumeToken =
          options.conversationId || accepted
            ? await options
                .issueResumeToken(
                  conversationId,
                  accepted ? accepted.noted || note !== undefined : undefined,
                )
                .catch(() => undefined)
            : undefined;
        // Best effort too: an answer without a handle just can't be rated.
        const feedback =
          result.answerItemId && options.issueFeedback && released === 'allowed'
            ? await options
                .issueFeedback(conversationId, result.answerItemId)
                .catch(() => undefined)
            : undefined;
        if (replies) emit({ type: 'replies', messageId, items: replies });
        // Waited for only here, once the answer is complete: never before a text delta.
        if (options.offered) {
          emit({ type: 'handoff.offer', messageId, offered: await options.offered });
        }
        emit({
          type: 'message.end',
          messageId,
          reason: result.reason,
          ...(resumeToken ? { resumeToken } : {}),
          ...(feedback ? { feedback } : {}),
          ...(bot.transparency.marking && wrote ? { ai: true } : {}),
        });
      };

      /**
       * Checks the held answer, notes the verdict in the conversation and sends what passed: the
       * answer as it was, or the replacement alone (no cards, and the caller drops the options:
       * they came with the answer the checks rejected). A blocked answer throws. History shows an
       * answer only once its note is stored (ADR-0022), so a failed note hides it on reload.
       */
      const releaseAnswer = async (
        id: string,
        replies: readonly string[],
      ): Promise<'allowed' | 'replaced'> => {
        const answer = held.flatMap((event) => (event.type === 'text.delta' ? [event.delta] : []));
        const outcome = await guardOutput(answer.join(''), replies, guard);
        verdict =
          outcome.action === 'allow'
            ? 'allowed'
            : outcome.action === 'redact'
              ? 'replaced'
              : 'withheld';
        const noted = conversations
          .append(
            id,
            settledAnswerItems(
              outcome.action === 'allow'
                ? { action: 'allowed' }
                : outcome.action === 'redact'
                  ? { action: 'replaced', text: outcome.text }
                  : { action: 'withheld' },
            ),
            { signal: deadline },
          )
          .then(
            (next) => {
              // The note is part of the turn: a compaction comes after it.
              if (version !== undefined) version = next;
            },
            (error: unknown) => {
              version = undefined;
              console.error(
                `[askdare] could not note the checked answer in the conversation, so a reload hides it: ${hookError(error)}`,
              );
            },
          );
        if (outcome.action === 'block') {
          await noted;
          throw blockedError(outcome, 'output');
        }
        let replaced = false;
        for (const event of held) {
          if (outcome.action !== 'redact') emit(event);
          else if (event.type === 'citation') emit(event);
          else if (event.type === 'text.delta' && !replaced) {
            emit({ ...event, delta: outcome.text });
            replaced = true;
          }
        }
        held.length = 0;
        await noted;
        return outcome.action === 'redact' ? 'replaced' : 'allowed';
      };

      /**
       * Compacts the conversation when the turn made it due (ADR-0029): after the stream closed and
       * the conversation's lock was released, so neither the visitor nor their next turn waits for
       * it. Its budget is held first and settled with what it used; a failure is reported, and the
       * next turn that reaches `compactAt` tries again.
       */
      const compact = async (): Promise<void> => {
        const id = conversationId;
        const at = version;
        if (
          !compactionDue ||
          !gateway.compact ||
          id === undefined ||
          at === undefined ||
          safetyIdentifier === undefined
        ) {
          return;
        }
        const started = Date.now();
        let result: CompactionResult | undefined;
        try {
          const held = options.reserveCompaction
            ? await options.reserveCompaction(lastInput ?? 0)
            : undefined;
          if (options.reserveCompaction && !held) {
            result = { outcome: 'skipped', usage: ZERO_USAGE };
            return;
          }
          result = await gateway.compact({
            // The turn's tools, so the compaction's prompt starts as the turn's did.
            bot: turnBot,
            conversationId: id,
            conversations,
            ...(options.files ? { files: options.files } : {}),
            context: options.context,
            promptVersion: options.version,
            safetyIdentifier,
            ...(serviceTier ? { serviceTier } : {}),
            version: at,
            signal: AbortSignal.timeout(COMPACTION_DEADLINE_MS),
          });
          await held?.settle(result.usage).catch((error: unknown) => {
            console.error(
              `[askdare] could not settle the compaction's budget: ${hookError(error)}`,
            );
          });
        } catch (error) {
          reportError(
            new AskdareError('internal_error', {
              message: 'The conversation could not be compacted; a later turn tries again.',
              // The gateway's own error keeps what the provider said, redacted, as its cause.
              cause: error instanceof AskdareError ? (error.cause ?? error) : error,
            }),
          );
        } finally {
          compaction = {
            outcome: result?.outcome ?? 'failed',
            usage: result?.usage ?? ZERO_USAGE,
            durationMs: Date.now() - started,
          };
        }
      };

      /** The turn's usage report, as `onUsage` gets it; undefined for a turn that never ran. */
      let usageReport: ChatUsageReport | undefined;
      /** Hands the report to the hook once the stream is closed, so it never delays the answer. */
      const sendReport = async (): Promise<void> => {
        if ((!options.report && !options.record) || (!ran && errorCode === undefined)) return;
        usageReport = {
          bot: bot.id,
          version: options.version,
          source: options.source ?? 'chat',
          model: model ?? bot.model,
          conversation: conversationId
            ? await options.pseudonym(`conversation:${conversationId}`)
            : undefined,
          visitor: await options.pseudonym(subject),
          startedAt,
          durationMs: (endedAt ?? Date.now()) - startedAt,
          outcome,
          ...(finishReason ? { finishReason } : {}),
          ...(errorCode ? { errorCode } : {}),
          usage,
          // Only after a call ran on more than one model, so every other turn reports as before.
          ...(split && byModel.size >= 2 && byModel.size <= MAX_USAGE_MODELS
            ? {
                usageByModel: [...byModel].map(([name, part]) => ({ model: name, usage: part })),
              }
            : {}),
          steps,
          tools,
          webSearchCalls,
          // Never a partial sum: a turn that broke off may have been billed for a call that never
          // reported (ADR-0042, decision 6).
          ...(costUsd !== undefined && costWhole && finishReason !== undefined ? { costUsd } : {}),
          ...providerField(answering),
          ...(fallbackFrom ? { fallbackFrom } : {}),
          ...(compaction ? { compaction } : {}),
        };
        if (!options.report) return;
        try {
          await options.report(usageReport);
        } catch (error) {
          console.error(`[askdare] the onUsage hook failed: ${hookError(error)}`);
        }
      };

      /** What output checks decided, for a turn whose answer finished (ADR-0022). */
      const checked = (): ChatTranscriptReport['check'] =>
        holding && finishReason !== undefined ? (verdict ?? 'withheld') : undefined;

      /** The turn's transcript; undefined unless its answer finished. */
      let transcriptReport: ChatTranscriptReport | undefined;
      /**
       * Hands the transcript to the hook once the stream is closed, for a turn whose answer
       * finished. An answer the checks never released counts as withheld: the visitor didn't see
       * it, and history hides it (ADR-0022).
       */
      const sendTranscript = async (): Promise<void> => {
        if (!keepText || finishReason === undefined || conversationId === undefined) {
          return;
        }
        const check = checked();
        const withheld = check === 'withheld';
        const consent = consentRecord(bot, options.consent?.grant);
        transcriptReport = {
          bot: bot.id,
          version: options.version,
          visitor: await options.pseudonym(subject),
          ...(options.context.identity ? { identity: options.context.identity } : {}),
          conversationId,
          // Only an answer shown as it was keeps its ID, like the rating handle.
          ...(answerItemId && (check === undefined || check === 'allowed')
            ? { itemId: answerItemId }
            : {}),
          startedAt,
          model: model ?? bot.model,
          input,
          attachments: options.attachments?.length ?? 0,
          answer: withheld ? undefined : shown.join(''),
          ai: wrote && !withheld,
          citations: withheld ? [] : citations,
          ...(check ? { check } : {}),
          reason: finishReason,
          ...(consent ? { consent } : {}),
        };
        if (!options.transcript) return;
        try {
          await options.transcript(transcriptReport);
        } catch (error) {
          // The name only: a hook that stores transcripts may fail with their content in its message.
          const message = `The onTranscript hook failed: ${hookError(error)}.`;
          if (options.onError) options.onError(new AskdareError('internal_error', { message }));
          else console.error(`[askdare] ${message}`);
        }
      };

      /**
       * The known part of the turn's charge, and whether it may be only a part: a call that broke
       * off may have been billed without saying so.
       */
      const charged = (): NonNullable<TurnRecordInput['charged']> => ({
        ...(costUsd === undefined ? {} : { costUsd }),
        ...(calls > steps || (costUsd !== undefined && !costWhole) ? { costPartial: true } : {}),
      });

      /** Hands the turn to the admin store's writer, once the hooks have theirs (ADR-0032). */
      const sendRecord = async (): Promise<void> => {
        if (!options.record || !usageReport) return;
        const check = checked();
        try {
          await options.record({
            usage: usageReport,
            ...(answering.provider ? { charged: charged() } : {}),
            conversationId,
            newConversation: options.conversationId === undefined && conversationId !== undefined,
            citations: check === 'withheld' ? 0 : citations.length,
            check,
            transcript: options.recordText ? transcriptReport : undefined,
          });
        } catch (error) {
          console.error(`[askdare] the admin record failed: ${hookError(error)}`);
        }
      };

      const work = run()
        .catch((error: unknown) => {
          if (error instanceof TurnAbortedError) {
            outcome = 'stopped';
            return;
          }
          const failure = deadline.aborted
            ? new AskdareError('timeout', { cause: error })
            : toAskdareError(error);
          outcome = 'failed';
          errorCode = failure.code;
          reportError(failure);
          const explanation = options.explain?.(failure);
          emit({
            type: 'error',
            code: failure.code,
            message: explanation ?? failure.message,
            retryAfterMs: failure.retryAfterMs,
            key: explanation ? undefined : failure.key,
            params: failure.params,
          });
        })
        .finally(finish)
        .then(async () => {
          await Promise.all([
            // The rest of the turn's events, for a visitor who resumes; never rejects.
            logged?.flush(),
            release?.().catch((error: unknown) => {
              console.error(`[askdare] could not release the conversation: ${hookError(error)}`);
            }),
            // A turn that ended before it answered the card leaves the card to answer again.
            options.approval && !answeredCall
              ? options.releaseApproval?.().catch((error: unknown) => {
                  console.error(`[askdare] could not release an approval: ${hookError(error)}`);
                })
              : undefined,
          ]);
          // After the release: the turn's items are stored, and OpenAI holds the conversation no more.
          // Again when the turn failed before it: a chat the channel opened is noted all the same.
          await runAfterTurn();
        })
        // The usage report waits for the compaction, which it reports; the transcript doesn't.
        .then(() => Promise.all([compact().then(sendReport), sendTranscript()]))
        .then(sendRecord);
      try {
        options.waitUntil?.(work);
      } catch {
        // The turn still runs; only its lifetime after the response isn't extended.
      }
    },
    cancel() {
      closed = true;
      clearInterval(heartbeat);
    },
  });
}
