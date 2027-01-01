// Frozen copy of protocol/handoff.ts as released in @boldare/askdare 0.9.1, for protocol-0.10.test.ts. Never edit.
import type { FormPurpose } from './forms';

/*
 * Handoff to a human (ADR-0030) on the wire: the states the chat shows, and `POST /handoff`.
 */

/**
 * Where a handoff stands. `requested` while it runs or while its form waits; the next six are
 * final: `sent` (delivered), `saved` (the form's values went to `onLead` instead), `unavailable`
 * (nobody was available and there was no form), `failed` (the delivery failed and nothing saved
 * it) and `limited` (a handoff limit refused it).
 *
 * A live chat (ADR-0044) goes on from `requested`: `waiting` (the request reached the live channel
 * and nobody has joined yet), `live` (a person has written), then `ended` (the person ended it, or
 * nobody wrote for a while) or `missed` (nobody joined in time). The bot is silent from `waiting`
 * until `ended` or `missed`.
 */
export const HANDOFF_STATES = [
  'requested',
  'sent',
  'saved',
  'unavailable',
  'failed',
  'limited',
  'waiting',
  'live',
  'ended',
  'missed',
] as const;

export type HandoffState = (typeof HANDOFF_STATES)[number];

/** A live chat's state (ADR-0044). */
export type LiveHandoffState = 'waiting' | 'live' | 'ended' | 'missed';

/** Whether a state is a live chat's (ADR-0044): the last four of `HANDOFF_STATES`. */
export function isLiveHandoff(state: HandoffState): state is LiveHandoffState {
  return HANDOFF_STATES.indexOf(state) > 5;
}

/** The body of `POST /handoff`: the visitor's button. Nothing in it chooses what happens. */
export interface HandoffRequest {
  readonly botId: string;
  readonly resumeToken: string;
}

/** A form the visitor fills in before the handoff goes on (ADR-0031). */
export interface HandoffForm {
  /** Picks the form's description from the bot's public configuration. */
  readonly name: string;
  /** Opaque; sent back to `POST /forms` as `form`. */
  readonly handle: string;
  /** `handoff` for contact details, `message` for a message left while nobody is available. */
  readonly purpose: Extract<FormPurpose, 'handoff' | 'message'>;
}

/** The answer of `POST /handoff`. */
export interface HandoffResponse {
  /** The final state, or `requested` with `form` when the visitor has to fill one in first. */
  readonly state: HandoffState;
  /** Only with `requested`. */
  readonly form?: HandoffForm | undefined;
}
