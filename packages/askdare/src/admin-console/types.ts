/** What the console's API answers, as far as the views read it. */
export type Json = Record<string, unknown>;

export interface BotView extends Json {
  readonly id: string;
  readonly model: string;
  readonly instructions: string;
}

/** One of a bot's prompt versions (ADR-0039), as the configuration view lists them. */
export interface VersionView {
  readonly name: string;
  /** Its share of new conversations; `null` when the bot has no experiment. */
  readonly share: number | null;
  readonly instructions: string;
}

/** The configured bots in the user's scope. */
export interface ConfigView {
  readonly bots: readonly BotView[];
}

/** A console user's role (ADR-0034), each including the ones before. */
export type Role = 'viewer' | 'reviewer' | 'developer' | 'owner';
const ROLES: readonly Role[] = ['viewer', 'reviewer', 'developer', 'owner'];
/** Whether `role` includes `least`. The page only hides: the server refuses the rest. */
export const can = (role: Role, least: Role): boolean =>
  ROLES.indexOf(role) >= ROLES.indexOf(least);

/** The sign-in answer: what the page needs to draw itself for the role. */
export interface SessionView {
  readonly role: Role;
  /** The bots in scope, or every configured bot. */
  readonly bots: readonly string[];
  /** Limited to `bots`: lists then name one of them. */
  readonly scoped: boolean;
  readonly store: { readonly name: string; readonly transcripts: boolean } | null;
  readonly retentionDays: number;
  readonly dashboard: boolean;
}

export interface Citation {
  readonly index: number;
  readonly title: string;
  readonly url?: string | undefined;
}

/** Where a handoff or a form happened under an answer. */
export interface Markers {
  readonly handoff?: string | undefined;
  /**
   * In a live chat (ADR-0044): a person from the team wrote it, with `name` when it was kept, or
   * the visitor wrote it to them.
   */
  readonly author?: 'person' | 'visitor' | undefined;
  readonly name?: string | undefined;
  readonly forms?: readonly { name: string; purpose: string; state: string }[] | undefined;
}

/** A form's fields as the configuration view lists them (ADR-0031): no labels, no values. */
export interface FormSpec {
  readonly fields: Readonly<
    Record<string, { readonly type: string; readonly required: boolean; readonly toModel: boolean }>
  >;
}

/** The playground's `console.handoff` frame: what `onHandoff` would have got. */
export interface HandoffPreview {
  readonly trigger: string;
  readonly reason: string;
  readonly available: boolean;
  readonly contact?: readonly string[] | undefined;
  readonly summary?: string | undefined;
  readonly transcript?: number | undefined;
}
