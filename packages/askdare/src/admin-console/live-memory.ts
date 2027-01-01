/**
 * What the Live view keeps while the page is open, by chat. Only in memory, never in the browser's
 * storage or a cookie, so a reload or a sign-out forgets it.
 */

export interface Draft {
  readonly text: string;
  /** The reply's ID, kept while its text is the one it was sent with, so a resend stores it once. */
  readonly id?: string | undefined;
  readonly sent?: string | undefined;
}

/** Each chat's reply field, by target. */
export const drafts: Map<string, Draft> = new Map();
/** Chats this page stored a reply in, or chose to join: no more confirmation, by target. */
export const joined: Set<string> = new Set();
/** Chats taken off the list here, by target and opening time, as a target may open again. */
export const dropped: Set<string> = new Set();
/** What the Live view says once it shows next, such as that a message from a review was sent. */
export const next: { said?: string | undefined } = {};

export const dropKey = (chat: { readonly target: string; readonly openedAt: number }): string =>
  `${chat.openedAt} ${chat.target}`;

export function forgetAll(): void {
  drafts.clear();
  joined.clear();
  dropped.clear();
  next.said = undefined;
}
