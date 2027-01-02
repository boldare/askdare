import type { FormPurpose } from './forms';
import type { HandoffState } from './handoff';

/**
 * Stable error codes sent to clients. The accompanying message never contains internals.
 * `live_chat` (409): the live chat's state doesn't allow the request (ADR-0044). On
 * `POST /messages`, a person is asked or writing, so the bot doesn't answer and the message goes
 * through `POST /live`; on `POST /live` with `text`, the live chat has ended.
 * `consent_required` (403): the bot asks for consent before the chat, and the session carries no
 * acceptance the server takes (ADR-0050). The visitor agrees through `POST /session` first.
 */
export const ERROR_CODES = [
  'invalid_input',
  'unauthorized',
  'session_expired',
  'not_found',
  'rate_limited',
  'budget_exceeded',
  'bot_unavailable',
  'content_blocked',
  'timeout',
  'upstream_error',
  'internal_error',
  'live_chat',
  'consent_required',
] as const;

export type ErrorCode = (typeof ERROR_CODES)[number];

export const MESSAGE_END_REASONS = [
  'completed',
  'max_steps',
  'max_output_tokens',
  'timeout',
  'content_filter',
  'aborted',
] as const;

export type MessageEndReason = (typeof MESSAGE_END_REASONS)[number];

export const PROTOCOL_EVENT_TYPES = [
  'conversation.created',
  'user.ack',
  'message.start',
  'reasoning',
  'text.delta',
  'citation',
  'tool.status',
  'tool.ui',
  'replies',
  'handoff',
  'handoff.offer',
  'form',
  'tool.approval',
  'message.end',
  'error',
] as const;

export type ProtocolEventType = (typeof PROTOCOL_EVENT_TYPES)[number];

export interface ConversationCreatedEvent {
  readonly type: 'conversation.created';
  /** Signed handle that lets this visitor resume the conversation. Never a raw OpenAI ID. */
  readonly resumeToken: string;
}

export interface UserAckEvent {
  readonly type: 'user.ack';
  readonly messageId: string;
}

export interface MessageStartEvent {
  readonly type: 'message.start';
  readonly messageId: string;
}

export interface ReasoningEvent {
  readonly type: 'reasoning';
  readonly messageId: string;
  readonly state: 'started' | 'done';
}

export interface TextDeltaEvent {
  readonly type: 'text.delta';
  readonly messageId: string;
  readonly delta: string;
}

export interface CitationEvent {
  readonly type: 'citation';
  readonly messageId: string;
  /** 1-based marker shown in the text as [n]. */
  readonly index: number;
  readonly title: string;
  readonly url?: string | undefined;
}

export interface ToolStatusEvent {
  readonly type: 'tool.status';
  readonly messageId: string;
  readonly callId: string;
  readonly name: string;
  readonly state: 'running' | 'done' | 'error';
}

/**
 * A tool's result as the visitor may see it, for a component the site registered (ADR-0017). Sent
 * right after the call's `tool.status` `done`, never for a failed call, at most four per answer.
 * `data` is plain JSON of at most 8 KB, as the tool's `ui` function returned it.
 */
export interface ToolUiEvent {
  readonly type: 'tool.ui';
  readonly messageId: string;
  readonly callId: string;
  readonly name: string;
  readonly data: unknown;
}

/**
 * Options the visitor can click under this answer instead of typing (ADR-0015). Sent at most
 * once, before `message.end`: one to four distinct, trimmed, one-line texts of up to 80
 * characters, without links. A client shows them as plain text, never as Markdown.
 */
export interface RepliesEvent {
  readonly type: 'replies';
  readonly messageId: string;
  readonly items: readonly string[];
}

/**
 * A handoff to a person the model asked for in this answer (ADR-0030): `requested` as soon as the
 * call is seen, then the final state once the step's calls are done, before the model writes on.
 * When a form is needed, a `form` event follows `requested`, and the final state comes from the
 * form's submission (`POST /forms`) instead. Shown as plain text, never as Markdown.
 *
 * While nobody is available (ADR-0056), the final state, or a second `requested` before the
 * `form` event, may carry the site's `message` and `link`, by the rules of `POST /handoff`'s
 * answer.
 */
export interface HandoffEvent {
  readonly type: 'handoff';
  readonly messageId: string;
  readonly state: HandoffState;
  /** The site's own words, in place of the default text or the form's title (ADR-0056). */
  readonly message?: string | undefined;
  /** Where else the visitor can go (ADR-0056). */
  readonly link?: { readonly url: string; readonly label: string } | undefined;
}

/**
 * Whether a person is offered under this answer (ADR-0056), for a bot that hides the offer while
 * nobody is available (`handoff.unavailable.hide`). Sent once, right before `message.end`, from a
 * check that ran beside the answer. It holds until the next answer or a reload. The server decides
 * a press sent meanwhile again, whatever this event said. While the handoff's form is still open
 * and unsent, the press answers with that form and takes no steps.
 */
export interface HandoffOfferEvent {
  readonly type: 'handoff.offer';
  readonly messageId: string;
  readonly offered: boolean;
}

/**
 * A form to show under this answer (ADR-0031). Sent once the step's calls are done, in call order,
 * like `tool.ui`. The fields come from the bot's public configuration, by `name`.
 */
export interface FormEvent {
  readonly type: 'form';
  readonly messageId: string;
  /** The call that showed the form. Opaque. */
  readonly callId: string;
  readonly name: string;
  /** Opaque; sent back to `POST /forms` as `form`. Valid for 24 hours. */
  readonly handle: string;
  /** Picks the texts around the form: a lead, a handoff's contact details, or a message left. */
  readonly purpose: FormPurpose;
}

/**
 * A tool call that waits for the visitor's approval (ADR-0038, decision 4): show `summary` under
 * this answer with Approve and Decline. Sent at most once per answer, once the step's other calls
 * are done; the answer ends after it. The visitor answers with `POST /messages` and
 * `approval: { handle, approve }` in place of `text`, which starts the next answer. Shown as plain
 * text, never as Markdown.
 */
export interface ToolApprovalEvent {
  readonly type: 'tool.approval';
  readonly messageId: string;
  /** The call that waits. Opaque. */
  readonly callId: string;
  /** The tool's name. */
  readonly name: string;
  /** What the visitor approves: plain text, one line, at most 200 characters. */
  readonly summary: string;
  /** Opaque; sent back as `approval.handle`. Valid for 10 minutes. */
  readonly handle: string;
}

/** What the client needs to rate one answer (ADR-0012). */
export interface FeedbackHandle {
  /** Opaque; sent back to `POST /feedback`. */
  readonly handle: string;
  /** Stable for the answer across reloads, so the client can remember its rating. Hex. */
  readonly key: string;
}

export interface MessageEndEvent {
  readonly type: 'message.end';
  readonly messageId: string;
  readonly reason: MessageEndReason;
  /**
   * A fresh handle for a resumed conversation, so an active conversation stays reachable for 30
   * days after its last message rather than its first.
   */
  readonly resumeToken?: string | undefined;
  /** Present when visitors may rate this bot's answers. */
  readonly feedback?: FeedbackHandle | undefined;
  /**
   * The answer's text was generated by AI (ADR-0045). Absent when the bot turns marking off
   * (`transparency.marking`) and when output checks blocked the answer; a redacted one keeps it.
   * `true` is the only value.
   */
  readonly ai?: true | undefined;
}

export interface ErrorEvent {
  readonly type: 'error';
  readonly code: ErrorCode;
  /** English fallback. */
  readonly message: string;
  readonly retryAfterMs?: number | undefined;
  /** Dictionary key for the visitor's language, with its placeholders. */
  readonly key?: string | undefined;
  readonly params?: Readonly<Record<string, string | number>> | undefined;
}

export type ProtocolEvent =
  | ConversationCreatedEvent
  | UserAckEvent
  | MessageStartEvent
  | ReasoningEvent
  | TextDeltaEvent
  | CitationEvent
  | ToolStatusEvent
  | ToolUiEvent
  | RepliesEvent
  | HandoffEvent
  | HandoffOfferEvent
  | FormEvent
  | ToolApprovalEvent
  | MessageEndEvent
  | ErrorEvent;
