/**
 * A visitor's acceptance of the bot's consent text, as the transcript, lead and handoff reports
 * carry it (ADR-0050, decision 5): never a name, an address or content.
 */
export interface ChatConsentRecord {
  /** The text's version: `consent.version`, or the built-in texts' own, which starts with `askdare-`. */
  readonly version: string;
  /** When the visitor agreed, in epoch milliseconds. */
  readonly at: number;
  /** The language of the text they were shown. */
  readonly locale: string;
  /** The first 16 hex digits of a SHA-256 of that text, which tells which text they saw. */
  readonly text: string;
}
