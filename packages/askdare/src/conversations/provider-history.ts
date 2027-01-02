import type { RepliesReader, UiReader } from '../gateway';
import type { KnowledgeIndex } from '../knowledge/port';
import type { HistoryMessage } from '../protocol/history';
import type { HandoffArguments } from '../tools/handoff';
import type { LiveState } from './handoff-notes';
import type { FormOrigin } from './history';
import type { ConversationStore } from './port';

/**
 * Where an older history page ends: the store's own cursor, and how many of the newest items before
 * it the newer page already showed. A turn rarely starts on a store page's edge, so a page of
 * whole turns ends inside the store page it started its oldest turn in (ADR-0024, decision 7).
 */
export interface HistoryPosition {
  /** The cursor the store returned, as `ConversationPage.before`. Opaque. */
  readonly before: string;
  /** The newest items before `before` that were already shown. */
  readonly skip: number;
}

/** One page of history: whole turns, oldest first, and where the next older page ends. */
export interface HistoryPage {
  readonly messages: readonly HistoryMessage[];
  /**
   * The IDs of the answers the visitor may rate: those they saw as final, as the stream rates them
   * (ADR-0022). Absent: none.
   */
  readonly rated?: readonly string[] | undefined;
  /**
   * The IDs of the answers whose text the model wrote (ADR-0045), redacted ones included: not a
   * person's messages. Absent: none.
   */
  readonly generated?: readonly string[] | undefined;
  /** Absent on the oldest page. */
  readonly next?: HistoryPosition | undefined;
  /** The handoff each handoff form on the page continues, by the form's call ID (ADR-0030). */
  readonly origins?: ReadonlyMap<string, FormOrigin> | undefined;
  /**
   * The stored arguments of each card still waiting for the visitor's approval, by its call ID
   * (ADR-0038), for the hash its fresh handle is bound to. Never sent to the client.
   */
  readonly waiting?: ReadonlyMap<string, string> | undefined;
  /**
   * The model's reason and summary, by the answer whose turn handed off. The console shows them.
   * They never reach the visitor or an answer of `POST /history`.
   */
  readonly asked?: ReadonlyMap<string, HandoffArguments> | undefined;
  /**
   * The IDs of the visitor's messages to a person in a live chat, for the console only. Complete
   * when the request asks for it with `toPerson`.
   */
  readonly toPerson?: ReadonlySet<string> | undefined;
}

/**
 * The summary a visitor approves for a stored call, when the call is of a tool that needs approval
 * and its arguments fit (ADR-0038); undefined for any other call.
 */
export type ApprovalReader = (call: {
  readonly name: string;
  readonly arguments: string;
}) => string | undefined;

export interface HistoryRequest {
  readonly signal?: AbortSignal | undefined;
  /** The page older than this position; the latest page when absent. */
  readonly before?: HistoryPosition | undefined;
  readonly replies?: RepliesReader | undefined;
  readonly ui?: UiReader | undefined;
  /** For bots with output checks: show only answers a note settled (ADR-0022). */
  readonly checked?: boolean | undefined;
  /**
   * The bot's own index (ADR-0025): its answers' `[id]` markers become `[n]`, from the citations
   * stored with the text, or through `passage()` where the provider stored none.
   */
  readonly knowledge?: KnowledgeIndex | undefined;
  /** Rebuilds each answer's approval card from its stored call (ADR-0038). */
  readonly approval?: ApprovalReader | undefined;
  /** A person's display name goes with their messages (`handoff.live.names`, ADR-0044). */
  readonly names?: boolean | undefined;
  /**
   * The conversation's live state as the server read it (ADR-0044): a live chat whose notes are
   * on a newer page than its request shows it, rather than the state its own page knows.
   */
  readonly live?: LiveState | undefined;
  /**
   * The page's `toPerson` is complete: its first message has the note before it on the page too.
   * May take one more read of the store, so only the console asks for it.
   */
  readonly toPerson?: boolean | undefined;
  /**
   * The bot asks for consent (ADR-0050): a consent note right before a turn's first message stays
   * on that turn's page, so no page starts between the two. May take one more read of the store.
   */
  readonly consentNotes?: boolean | undefined;
}

/** Reads one page of a conversation's visible messages, oldest first. */
export type HistoryReader = (
  conversationId: string,
  request: HistoryRequest,
) => Promise<HistoryPage>;

const readers = new WeakMap<ConversationStore, HistoryReader>();

/**
 * Marks a provider store and gives it its provider's history reader (OpenAI Conversations reads
 * citations from search results the provider stored). Internal: not part of the public port.
 */
export function withHistory<Store extends ConversationStore>(
  store: Store,
  reader: HistoryReader,
): Store {
  readers.set(store, reader);
  return store;
}

/** The history reader of a provider store; undefined for item stores. */
export function historyReader(store: ConversationStore): HistoryReader | undefined {
  return readers.get(store);
}
