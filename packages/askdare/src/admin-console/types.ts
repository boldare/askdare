import type { ResolvedTimes } from '../times/options';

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
  /** When the token ends, in Unix seconds: 15 minutes after the server issued it. */
  readonly expiresAt: number;
  /** For a user who may answer live chats (ADR-0055). */
  readonly live?: LiveSession | undefined;
  /** `admin.console.times` (ADR-0058). Without it, no message shows a time. */
  readonly times?: ResolvedTimes | undefined;
}

export interface LiveSession {
  /** The bots in scope that have live chat. */
  readonly bots: readonly string[];
  /** How often the poll runs while a chat is open, in seconds. */
  readonly checkSeconds: number;
  /** When the session ends, in Unix seconds. Absent when it isn't renewed. */
  readonly endsAt?: number | undefined;
  /** The user's name, as colleagues and maybe the visitor see it. Absent with ADMIN_SECRET. */
  readonly name?: string | undefined;
  /** `admin.console.live.settings` is on, so the Live view has Settings (ADR-0057). */
  readonly settings?: true | undefined;
}

/** A live chat setting the console can show (ADR-0057, decision 2). */
export type LiveSettingName =
  'enabled' | 'answerIn' | 'waitMinutes' | 'idleMinutes' | 'names' | 'message';

/** Where a bot's new live chats are answered (ADR-0057, decision 1). */
export type LivePlace = 'both' | 'channel' | 'console';

/** One field of a bot's live chat settings, as the server shows it. */
export interface LiveSettingEntry {
  /** The code's value, `null` when the code sets none. Absent for a function. */
  readonly code?: unknown;
  /** The code sets a function, which is never called. */
  readonly codeFunction?: true | undefined;
  /** The stored value, only while one is stored. */
  readonly value?: unknown;
  /** The stored value no longer passes its check, so the code's applies. */
  readonly ignored?: boolean | undefined;
  /** Who saved the field last. Absent for a sign-in with ADMIN_SECRET. */
  readonly by?: string | undefined;
  /** When the field was last saved, in epoch milliseconds. A reset keeps it. */
  readonly at?: number | undefined;
  /** On `answerIn` only: the places the code set up. */
  readonly allowed?: readonly LivePlace[] | undefined;
}

/** One bot's live chat settings, with the version a save names. */
export interface LiveBotSettings {
  readonly bot: string;
  readonly version: number;
  /** In the order the view shows them. `message` only for a bot with `handoff.unavailable`. */
  readonly fields: Readonly<Partial<Record<LiveSettingName, LiveSettingEntry>>>;
}

/** What `live-settings` answers: every live bot in the session's scope. */
export interface LiveSettingsAnswer {
  /** The fields the console may change. The others are set in code, whatever is stored. */
  readonly fields: readonly LiveSettingName[];
  readonly canEdit: boolean;
  readonly bots: readonly LiveBotSettings[];
}

/** What `live-settings-save` answers. A conflict wrote nothing. */
export interface LiveSettingsSaveAnswer {
  readonly outcome: 'saved' | 'conflict';
  readonly settings: LiveBotSettings;
}

/** A live chat on the poll's list. References are sealed anew on every poll: key by `target`. */
export interface LiveEntry {
  readonly reference: string;
  readonly target: string;
  readonly bot: string;
  readonly state: 'waiting' | 'live' | 'missed';
  /** When the visitor asked, in epoch milliseconds on the server's clock. */
  readonly openedAt: number;
  /** The last activity, in epoch milliseconds on the server's clock. */
  readonly activityAt: number;
  /** The colleague who answers. */
  readonly by?: string | undefined;
}

/** A line in a live chat: its state changed, `at` in epoch milliseconds on the server's clock. */
export interface LiveNotice {
  readonly state: 'waiting' | 'live' | 'ended' | 'missed';
  readonly at: number;
  readonly name?: string | undefined;
}

/** One message of an open live chat's thread. */
export interface LiveMessage {
  readonly id: string;
  readonly role: 'user' | 'assistant';
  readonly text: string;
  /** When the store wrote it, in epoch milliseconds on the server's clock. Absent when unknown. */
  readonly at?: number | undefined;
  /** How many files came with it. */
  readonly attachments: number;
  readonly citations: readonly Citation[];
  /** `visitor` on the visitor's messages to the team, `person` on a colleague's. */
  readonly author?: 'person' | 'visitor' | undefined;
  readonly name?: string | undefined;
  readonly handoff?: string | undefined;
  readonly forms?: readonly { name: string; purpose: string; state: string }[] | undefined;
  readonly notices?: readonly LiveNotice[] | undefined;
  /** Under the answer whose model asked for a person (ADR-0030). `summary` is the model's text. */
  readonly asked?: { readonly reason: string; readonly summary?: string | undefined } | undefined;
}

/** The open chat's state: `ended` is off the list, `deleted` gone from the conversation store. */
export type LiveChatState = LiveEntry['state'] | 'ended' | 'deleted';

/** What the poll answers. */
export interface LivePollAnswer {
  /** Waiting and live chats first, then missed ones. At most 100. */
  readonly chats: readonly LiveEntry[];
  readonly chat?:
    | {
        readonly state: LiveChatState;
        readonly messages: readonly LiveMessage[];
        /** The latest page in place of the thread, with the cursor of the older one. */
        readonly reset?: true | undefined;
        readonly before?: string | undefined;
      }
    | undefined;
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
