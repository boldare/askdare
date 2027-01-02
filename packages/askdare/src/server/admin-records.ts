/**
 * Core's writes to the admin store (ADR-0032, decision 3): the turn, rating and transcript records
 * and the handoff and lead counts, from the same values the hooks get, after the response, and the
 * list of live chats (ADR-0055). A write never delays or fails a turn. A failure goes to `onError`
 * by its error's class name, never its message, which could quote what was written.
 */
import type {
  AdminCountEvent,
  AdminLiveChat,
  AdminRatingRecord,
  AdminSource,
  AdminStore,
} from '../admin/port';
import type { Bot } from '../bot/define-bot';
import { AskdareError } from '../errors';
import type { TokenUsage } from '../gateway';
import { addUsage } from '../usage';
import { hookError, type TurnRecordInput } from './stream-turn';
import type { ChatUsageReport } from './usage-report';

/** How long one write to the list of live chats may take. */
const LIVE_CHAT_WRITE_MS = 10_000;

export interface AdminWriter {
  readonly store: AdminStore;
  /** Whether transcripts are written too (`admin.transcripts`). */
  readonly transcripts: boolean;
  /** Writes one turn, and its transcript with `transcripts`. */
  turn(bot: Bot, source: AdminSource, turn: TurnRecordInput): Promise<void>;
  rating(record: AdminRatingRecord): Promise<void>;
  /** A handoff once its outcome is final, or a lead handed to `onLead` (ADR-0032, decision 6). */
  count(event: AdminCountEvent): Promise<void>;
  /**
   * Writes an entry of the list of live chats (ADR-0055, decision 2), within 10 seconds. Nothing
   * without a store that has the list.
   */
  putLiveChat(chat: AdminLiveChat): Promise<void>;
  /** Removes the entry of a chat that ended, within 10 seconds. */
  removeLiveChat(conversationId: string, target: string): Promise<void>;
}

/**
 * ADR-0032, decision 5's heuristic: a completed answer with no sources from a bot with knowledge,
 * or a withheld or failed one.
 */
export function unanswered(
  bot: Bot,
  turn: Pick<TurnRecordInput, 'citations' | 'check'> & {
    readonly outcome: TurnRecordInput['usage']['outcome'];
  },
): boolean {
  if (turn.outcome === 'failed' || turn.check === 'withheld') return true;
  return turn.outcome === 'completed' && turn.citations === 0 && bot.knowledge !== undefined;
}

type UsageSplit = NonNullable<ChatUsageReport['usageByModel']>;

/** The most parts a store takes in a split (`AdminTurnRecord.usageByModel`). */
const MAX_PARTS = 8;

/** The checks that report usage, which the record adds to the turn's. */
const checkUsages = (report: ChatUsageReport): { model: string; usage: TokenUsage }[] =>
  (report.checks ?? []).flatMap((check) =>
    check.usage ? [{ model: check.model ?? report.model, usage: check.usage }] : [],
  );

/**
 * The record's usage per model, so the parts still sum to the record's `usage`: the report's
 * split, with a compaction's usage in `model`'s part and each check's in its own model's part. A
 * check on another model than `model` makes a split of a report without one. A check that would
 * make a ninth part goes in `model`'s. Undefined when all of the usage is `model`'s.
 */
function recordSplit(report: ChatUsageReport): UsageSplit | undefined {
  const { compaction, model, usageByModel } = report;
  const parts = new Map<string, TokenUsage>();
  const add = (name: string, usage: TokenUsage): void => {
    const into = parts.has(name) || parts.size < MAX_PARTS ? name : model;
    const known = parts.get(into);
    parts.set(into, known ? addUsage(known, usage) : usage);
  };
  for (const part of usageByModel ?? [{ model, usage: report.usage }]) add(part.model, part.usage);
  if (compaction) add(model, compaction.usage);
  for (const check of checkUsages(report)) add(check.model, check.usage);
  if (!usageByModel && parts.size < 2) return undefined;
  return Array.from(parts, ([name, usage]) => ({ model: name, usage }));
}

/** The provider's charge as the record keeps it, when it keeps one. */
function recordCharge(turn: TurnRecordInput, checked: boolean): TurnRecordInput['charged'] {
  // Not with a compaction, whose usage is in the record but whose charge is not.
  if (turn.usage.compaction || !turn.charged) return undefined;
  // A check's charge isn't in it either, so the turn may have cost more.
  return checked ? { ...turn.charged, costPartial: true } : turn.charged;
}

export function adminWriter(
  store: AdminStore,
  options: {
    readonly transcripts: boolean;
    /** `admin.retentionDays`, passed with every record (`AdminWriteOptions`). */
    readonly retentionDays: number;
    readonly onError: (error: AskdareError) => void;
  },
): AdminWriter {
  const write = { retentionDays: options.retentionDays };
  const guarded = async (what: string, write: () => Promise<void>): Promise<void> => {
    try {
      await write();
    } catch (error) {
      options.onError(
        new AskdareError('internal_error', {
          message: `The admin store "${store.name}" could not write a ${what}: ${hookError(error)}.`,
        }),
      );
    }
  };
  /** A write to the list, given up after its deadline even when the store ignores the signal. */
  const listWrite = (work: (signal: AbortSignal) => Promise<void>): Promise<void> =>
    guarded('live chat', async () => {
      const signal = AbortSignal.timeout(LIVE_CHAT_WRITE_MS);
      const late = new Promise<never>((_, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      });
      late.catch(() => undefined);
      await Promise.race([work(signal), late]);
    });

  return {
    store,
    transcripts: options.transcripts,

    async turn(bot, source, turn) {
      const { conversationId } = turn;
      // A turn that failed before its conversation existed has nothing to key a record by.
      if (conversationId === undefined) return;
      const report = turn.usage;
      const checks = checkUsages(report);
      const split = recordSplit(report);
      const key = {
        bot: bot.id,
        conversationId,
        visitor: report.visitor,
        at: report.startedAt,
        source,
      };
      const writes = [
        guarded('turn', () =>
          store.recordTurn(
            {
              ...key,
              version: report.version,
              model: report.model,
              durationMs: report.durationMs,
              outcome: report.outcome,
              ...(report.finishReason ? { finishReason: report.finishReason } : {}),
              ...(report.errorCode ? { errorCode: report.errorCode } : {}),
              usage: [
                ...(report.compaction ? [report.compaction.usage] : []),
                ...checks.map((check) => check.usage),
              ].reduce(addUsage, report.usage),
              ...(split ? { usageByModel: split } : {}),
              ...(report.webSearchCalls ? { webSearchCalls: report.webSearchCalls } : {}),
              ...(report.fallbackFrom ? { fallback: true } : {}),
              ...recordCharge(turn, checks.length > 0),
              steps: report.steps,
              tools: report.tools.map(({ name, outcome }) => ({ name, outcome })),
              citations: turn.citations,
              ...(turn.check ? { check: turn.check } : {}),
              newConversation: turn.newConversation,
              unanswered: unanswered(bot, { ...turn, outcome: report.outcome }),
            },
            write,
          ),
        ),
      ];
      const text = turn.transcript;
      if (options.transcripts && text) {
        writes.push(
          guarded('transcript', () =>
            store.recordTranscript(
              {
                ...key,
                version: text.version,
                ...(text.itemId ? { itemId: text.itemId } : {}),
                input: text.input,
                attachments: text.attachments,
                answer: text.answer,
                citations: text.citations,
                ...(text.check ? { check: text.check } : {}),
                reason: text.reason,
              },
              write,
            ),
          ),
        );
      }
      await Promise.all(writes);
    },

    rating: (record) => guarded('rating', () => store.recordRating(record, write)),

    count: (event) => guarded(event.kind, () => store.count(event)),

    putLiveChat: (chat) =>
      listWrite(async (signal) => {
        await store.liveChats?.put(chat, { ...write, signal });
      }),

    removeLiveChat: (conversationId, target) =>
      listWrite(async (signal) => {
        await store.liveChats?.remove(conversationId, target, signal);
      }),
  };
}
