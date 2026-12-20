import type { HistoryApproval } from './approval';
import type { FeedbackHandle } from './events';
import type { HistoryForm } from './forms';
import type { HandoffState } from './handoff';
import type { ToolUi } from './tool-ui';

/** One message of a stored conversation, as returned by `POST /history`. */
export interface HistoryMessage {
  readonly id: string;
  readonly role: 'user' | 'assistant';
  readonly text: string;
  readonly citations: readonly HistoryCitation[];
  /** Images or files sent with the message. Their content is not shown again (ADR-0003). */
  readonly attachments: number;
  /** On answers, when visitors may rate this bot's answers. */
  readonly feedback?: FeedbackHandle | undefined;
  /** On the latest answer only: the options it offered, as in the `replies` event (ADR-0015). */
  readonly replies?: readonly string[] | undefined;
  /** On answers: the payloads their turn's tools defined, as in the `tool.ui` events (ADR-0017). */
  readonly ui?: readonly ToolUi[] | undefined;
  /**
   * On answers: the state of a handoff recorded after this answer (ADR-0030); for the visitor's
   * button, on the latest answer at that time.
   */
  readonly handoff?: { readonly state: HandoffState } | undefined;
  /** On answers: the forms shown under it, in order (ADR-0031). */
  readonly forms?: readonly HistoryForm[] | undefined;
  /**
   * On answers: the tool call this answer asked the visitor to approve (ADR-0038), rebuilt from the
   * stored call, with a fresh handle while it is `pending`.
   */
  readonly approval?: HistoryApproval | undefined;
  /**
   * `person` on a message a person from the team wrote in a live chat (ADR-0044), which is an
   * `assistant` message with no feedback, citations, options, cards or forms. Absent on the bot's
   * answers and on the visitor's messages.
   */
  readonly author?: 'person' | undefined;
  /**
   * The person's display name, with `author: 'person'`, when the bot shows names
   * (`handoff.live.names`): plain text, 1 to 64 characters.
   */
  readonly name?: string | undefined;
}

export interface HistoryCitation {
  readonly index: number;
  readonly title: string;
  readonly url?: string | undefined;
}

/** The longest `before` cursor, in the response and in the request. */
export const HISTORY_CURSOR_MAX = 4096;

/**
 * One page of whole turns (ADR-0024, decision 7): the latest without `before` in the request,
 * then each older one in turn.
 */
export interface HistoryResponse {
  /** Oldest first. A turn (a visitor message and the answers to it) is never split across pages. */
  readonly messages: readonly HistoryMessage[];
  /**
   * Send as `before` to read the next older page. Opaque, and valid only for this conversation.
   * Absent on the oldest page.
   */
  readonly before?: string | undefined;
}
