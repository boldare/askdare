import { z } from 'zod';
import { isEmbedPath } from '../base-path';
import { type Form, MAX_BOT_FORMS } from '../forms/define-form';
import { type FormText, formTextProblem, normalizeFormText } from '../forms/form-text';
import { canonicalLocale, TEXT_KEYS, type TextKey, textLocale, textsFor } from '../i18n/texts';
import type { KnowledgeIndex } from '../knowledge/port';
import { SEARCH_KNOWLEDGE } from '../knowledge/tool';
import {
  isHandoffLinkLabel,
  isHandoffLinkUrl,
  isHandoffMessage,
  MAX_HANDOFF_LINK_LABEL,
  MAX_HANDOFF_LINK_URL,
  MAX_HANDOFF_MESSAGE,
} from '../protocol/handoff';
import type { HumanVerifier } from '../security/human-verifier';
import type { VisitorIdentity } from '../security/identity';
import { PRESET_NAMES, type PresetName } from '../theme/presets';
import {
  type ColorScheme,
  type ResolvedTheme,
  resolveTheme,
  type ThemeDefinition,
  themeDefinitionSchema,
  themeWarnings,
} from '../theme/theme';
import { checkTimes, type MessageTimes, type ResolvedTimes, resolveTimes } from '../times/options';
import type { Tool } from '../tools/define-tool';
import { HANDOFF } from '../tools/handoff';
import { modelForms, SHOW_FORM } from '../tools/show-form';
import { SUGGEST_REPLIES } from '../tools/suggest-replies';
import {
  type BotConsent,
  consentIssues,
  type ResolvedConsent,
  replacedConsentText,
  resolveConsent,
} from './consent';
import {
  type GuardrailOptions,
  type Guardrails,
  guardrailShape,
  resolveGuardrails,
} from './guardrails';
import {
  type BotModel,
  botModelSchema,
  type ModelSettings,
  modelId,
  modelSettings,
} from './model-settings';
import { DEFAULT_VERSION, MAX_VERSIONS, VERSION_NAME } from './versions';
import {
  FALLBACK_WITHOUT_KNOWLEDGE,
  type ResolvedWebSearch,
  resolveWebSearch,
  WEB_SEARCH,
  type WebSearchConfig,
  webSearchSchema,
} from './web-search';

/** Per-request context available when building instructions. */
export interface BotContext {
  /** Validated BCP 47 tag chosen by the widget. */
  readonly locale: string;
  /** The signed-in user, verified with IDENTITY_SECRET (ADR-0009); undefined when anonymous. */
  readonly identity?: VisitorIdentity | undefined;
}

export interface BotLimits {
  /**
   * Upper bound for each model response. Default 1024, or the default of the bot's model adapter,
   * such as 4096 on `@boldare/askdare-anthropic`, except on a turn's last step.
   */
  readonly maxOutputTokens?: number;
  /** Longest accepted user message, in characters. Default 4000. */
  readonly maxInputChars?: number;
  /** Model calls per turn, including tool round trips. Default 5. */
  readonly maxSteps?: number;
  /** Server-side deadline for a whole turn. Keep it below your route's `maxDuration`. Default 120 s. */
  readonly turnTimeoutMs?: number;
  /**
   * Input plus output tokens per UTC day across all visitors; then `budget_exceeded`. Input read
   * from the prompt cache counts as a tenth of a token. Default 2 000 000.
   */
  readonly dailyTokens?: number;
  /**
   * Input plus output tokens per client IP per UTC day, with input read from the prompt cache
   * counted as a tenth of a token. Default 200 000.
   */
  readonly dailyTokensPerIp?: number;
  /** New sessions per client IP per hour (renewals by returning visitors count separately). Default 30. */
  readonly sessionsPerIpPerHour?: number;
  /** New conversations per client IP per hour. Default 20. */
  readonly conversationsPerIpPerHour?: number;
  /** Messages per visitor per minute. Default 10. */
  readonly messagesPerVisitorPerMinute?: number;
  /** Messages per client IP per minute, across visitors. Default 30. */
  readonly messagesPerIpPerMinute?: number;
  /** Turns per conversation before the visitor must start a new one. Default 50. */
  readonly maxTurns?: number;
  /** File uploads per visitor per hour, when attachments are on. Default 20. */
  readonly uploadsPerVisitorPerHour?: number;
  /** File uploads per client IP per hour, across visitors. Default 60. */
  readonly uploadsPerIpPerHour?: number;
  /** File uploads per UTC day across all visitors; bounds storage, since unsent files cost no tokens. Default 500. */
  readonly uploadsPerDay?: number;
  /** Form submissions per visitor per minute, when the bot has forms. Default 5. */
  readonly formsPerVisitorPerMinute?: number;
  /** Form submissions per client IP per minute, across visitors. Default 5. */
  readonly formsPerIpPerMinute?: number;
  /** Form submissions per visitor per UTC day. Default 20. */
  readonly formsPerVisitorPerDay?: number;
  /** Form submissions per client IP per UTC day, across visitors. Default 20. */
  readonly formsPerIpPerDay?: number;
  /** Dictations per visitor per hour, when voice input is on. Default 30. */
  readonly transcriptionsPerVisitorPerHour?: number;
  /** Seconds of speech transcribed per UTC day across all visitors (billed by duration). Default 3600. */
  readonly voiceSecondsPerDay?: number;
  /** Seconds of speech transcribed per client IP per UTC day. Default 600. */
  readonly voiceSecondsPerIpPerDay?: number;
  /**
   * Compacts a conversation once a model call of a turn reads this many input tokens: after the
   * turn, in the background, OpenAI summarises it into one opaque item, and the next turns replay
   * from there (ADR-0029). Between 20 000 and 272 000. Off by default.
   *
   * Only with a conversation store that keeps the items, such as `@boldare/askdare-postgres`;
   * `openaiConversations()` never compacts.
   */
  readonly compactAt?: number;
  /**
   * Remote calls (`httpTool`, MCP) per turn and per UTC day. A call counts as it starts, failed
   * or not; past a limit, it fails and the model is told to answer without it.
   */
  readonly remoteCalls?: RemoteCallLimits;
}

/** Limits on a bot's remote calls (ADR-0038, decision 5), named as `webSearch.limits` are. */
export interface RemoteCallLimits {
  /** In one turn. Default 5. */
  readonly perTurn?: number;
  /** Across all visitors; then `onError` hears it once a day. Default 1 000. */
  readonly perBotPerDay?: number;
  /** Per visitor or signed-in user, and per client IP. Default 100. */
  readonly perVisitorPerDay?: number;
}

/** The bot's limits with their defaults; `compactAt` stays unset unless the bot sets it. */
export type ResolvedLimits = Required<Omit<BotLimits, 'compactAt' | 'remoteCalls'>> & {
  readonly compactAt: number | undefined;
  readonly remoteCalls: Required<RemoteCallLimits>;
};

export interface BotSecurity {
  /**
   * Origins allowed to embed the widget, e.g. `https://www.example.com`. The app's own origin is
   * always allowed. Enforced by the browser through `frame-ancestors` (ADR-0004, ADR-0005).
   */
  readonly allowedOrigins?: readonly string[];
  /**
   * Asks for a human check before a new session starts, such as `turnstile({ siteKey })`
   * (ADR-0019). The chat shows the challenge, and the iframe's CSP allows its provider. Renewals
   * of a live session aren't checked again. Off when absent.
   */
  readonly humanVerifier?: HumanVerifier | undefined;
}

/**
 * Where the bot's documents are searched (ADR-0025): an OpenAI vector store with hosted file
 * search, or the bot's own index through the `search_knowledge` tool. One or the other.
 */
export type KnowledgeConfig =
  | {
      /** Vector store filled by `askdare kb sync`, usually `process.env.KB_VECTOR_STORE_ID`. */
      readonly vectorStoreId: string;
      readonly index?: never;
      /** Chunks the model reads per search: more grounds answers better but costs input tokens. Default 5. */
      readonly maxResults?: number;
    }
  | {
      /**
       * The bot's own index, such as `pgvectorIndex({ embedder, indexId })` from
       * `@boldare/askdare-postgres`, filled by `askdare kb sync --index`. The model searches it with
       * the `search_knowledge` tool and cites passages as it does with a vector store.
       */
      readonly index: KnowledgeIndex;
      readonly vectorStoreId?: never;
      /** Passages the model reads per search: more grounds answers better but costs input tokens. Default 5. */
      readonly maxResults?: number;
    };

/** The bot's knowledge with its defaults: exactly one of a vector store and an index. */
export type ResolvedKnowledge =
  | {
      readonly vectorStoreId: string;
      readonly index: undefined;
      readonly maxResults: number;
    }
  | {
      readonly vectorStoreId: undefined;
      readonly index: KnowledgeIndex;
      readonly maxResults: number;
    };

export interface AttachmentConfig {
  /** PNG, JPEG, WebP and GIF. The widget downsizes photos and strips their metadata. Default true. */
  readonly images?: boolean;
  /** PDF documents; the model reads their text and page images. Default true. */
  readonly pdf?: boolean;
  /** Largest file in bytes. Default 4 MB, which fits Vercel's 4.5 MB request body limit. */
  readonly maxBytes?: number;
  /** Files per message. Default 3. */
  readonly maxPerMessage?: number;
  /**
   * Longest PDF accepted. Each page costs up to about 4,000 input tokens, reserved before the turn;
   * a PDF whose pages can't be counted is charged as if it had this many. Default 40.
   */
  readonly maxPdfPages?: number;
  /**
   * Files per conversation, with a file store (`createChatHandler({ files })`): every turn sends
   * each file again, and OpenAI takes at most 50 MB of files per request. Files before a compaction
   * aren't sent and don't count. Without a file store, it doesn't apply. Default 8 (ADR-0037).
   */
  readonly maxPerConversation?: number;
}

/** What `handoff.available` gets: the bot and the visitor it is asked for. */
export interface HandoffAvailabilityContext {
  readonly bot: string;
  readonly locale: string;
  /**
   * The signed-in user, verified (ADR-0009). Undefined when anonymous, and always after a missed
   * chat (`handoff.unavailable.afterMissed`).
   */
  readonly identity?: VisitorIdentity | undefined;
}

/** How many handoffs are accepted (ADR-0030, decision 7). */
export interface HandoffLimits {
  /** Per conversation; a second request ends as `limited`. Default 1. */
  readonly perConversation?: number;
  /** Per visitor or signed-in user per UTC day, and the same per IP. Default 3. */
  readonly perVisitorPerDay?: number;
  /** For the whole bot per UTC day; `onError` hears once when it runs out. Default 100. */
  readonly perBotPerDay?: number;
}

/** The visitor's live messages (ADR-0044, decision 2): each costs a person's attention. */
export interface LiveChatLimits {
  /** Per visitor or signed-in user a minute, and the same per IP. Default 10. */
  readonly perMinute?: number;
  /** For the whole live chat of one conversation. Default 200. */
  readonly perConversation?: number;
}

/**
 * Live chat after a handoff (ADR-0044): the request opens a chat in `createChatHandler`'s
 * `liveChannel`, one the admin console answers with `admin.console.live` (ADR-0055), or both, as
 * `answerIn` says. The bot is silent while a person is asked or writing.
 */
export interface LiveChatConfig {
  /** Minutes a request waits for a person, 1 to 120; then it is `missed`. Default 10. */
  readonly waitMinutes?: number;
  /** Minutes without a message from either side, 1 to 240; then it is `ended`. Default 30. */
  readonly idleMinutes?: number;
  /** Show the person's display name instead of the label `handoff.person`. Default `false`. */
  readonly names?: boolean;
  readonly limits?: LiveChatLimits;
  /**
   * The whole conversation for the person who joins: the request keeps the newest messages, and
   * the earlier ones follow in its thread, oldest first. Needs `handoff.content: 'transcript'` and
   * a live channel with `earlier()`. `true` is `{ maxMessages: 200, maxCharacters: 100_000 }`.
   * Default `false`.
   */
  readonly wholeConversation?: boolean | LiveWholeConversation;
  /**
   * Where a new chat opens (ADR-0057). `'both'`, the default, changes nothing: wherever
   * `createChatHandler` has set something up. `'channel'` opens it in the `liveChannel` only, and
   * `'console'` in the admin console only (`admin.console.live`). A place the handler hasn't set
   * up stops the route from loading. A chat keeps the place it opened in.
   */
  readonly answerIn?: 'both' | 'channel' | 'console';
  /**
   * A colleague who may answer the bot's live chats can join a conversation from its review in the
   * admin console, though the visitor never asked for a person (ADR-0055, decision 8). Needs
   * `admin.console.live`, and the route refuses to load with `answerIn: 'channel'`. `true` is
   * `{ checkSeconds: 15, notice: true }`. Default `false`.
   */
  readonly join?: boolean | LiveJoin;
}

/** A person from the team may join a conversation nobody asked for (ADR-0055, decision 8). */
export interface LiveJoin {
  /** How often an open chat looks for a person who joined, in seconds: 5 to 60, or `false` for never. Default 15. */
  readonly checkSeconds?: number | false;
  /** Adds a sentence to the AI notice saying that the team can read the chat and join it. Default `true`. */
  readonly notice?: boolean;
}

/**
 * How much of the conversation the person gets with `handoff.live.wholeConversation`. Both limits
 * count back from the newest message the request carries, the request's own included, and leave
 * the oldest messages out.
 */
export interface LiveWholeConversation {
  /** Messages at most, 1 to 1,000. Default 200. */
  readonly maxMessages?: number;
  /** Characters at most over the messages' text, in UTF-16 code units, 4,000 to 400,000. Default 100,000. */
  readonly maxCharacters?: number;
}

/** A bot's live chat settings, resolved. Internal. */
export interface ResolvedLiveChat {
  readonly waitMinutes: number;
  readonly idleMinutes: number;
  readonly names: boolean;
  readonly limits: Required<LiveChatLimits>;
  /** Off when undefined. */
  readonly wholeConversation:
    | { readonly maxMessages: number; readonly maxCharacters: number }
    | undefined;
  /** Absent for `'both'`. */
  readonly answerIn?: 'channel' | 'console' | undefined;
  /** Off when undefined. */
  readonly join: { readonly checkSeconds: number | false; readonly notice: boolean } | undefined;
}

/**
 * Handoff to a person (ADR-0030): the model may call the `handoff` tool and the chat shows a "Talk
 * to a person" control. Requests go to `createChatHandler`'s `onHandoff`, or its `liveChannel`,
 * and one of them is then required. A bot with `live` can have `admin.console.live` instead, and
 * `live.answerIn` picks between them.
 */
export interface HandoffConfig {
  /** The model may call the reserved `handoff` tool. Default `true`. */
  readonly model?: boolean;
  /** The chat shows "Talk to a person". Default `true`. */
  readonly button?: boolean;
  /**
   * The name of a form in `forms` that collects contact details before the request goes out,
   * and takes a message while nobody is available. Skipped for a signed-in visitor with an email.
   */
  readonly form?: string;
  /**
   * Whether someone can take a request now: office hours, holidays, on-call. May be async; it
   * has two seconds, and a throw or a timeout counts as unavailable. Default: always available.
   */
  readonly available?: (context: HandoffAvailabilityContext) => boolean | Promise<boolean>;
  /**
   * What of the conversation the request carries: `none` (the default), `summary` (a short note
   * the model writes) or `transcript` (the summary and the visible messages of the latest history
   * page). Contact details from the form are always included.
   */
  readonly content?: 'none' | 'summary' | 'transcript';
  readonly limits?: HandoffLimits;
  /**
   * Live chat after the handoff (ADR-0044). `true` takes the defaults. Needs `liveChannel` or
   * `admin.console.live` in `createChatHandler`, as `answerIn` names. Off when absent: the request
   * goes one way, as in ADR-0030.
   */
  readonly live?: boolean | LiveChatConfig;
  /**
   * What happens while `available` says nobody is there (ADR-0056): whether a person is still
   * offered, which form takes a message, and the site's own words and link. Needs `available`.
   * Without it, nothing changes.
   */
  readonly unavailable?: HandoffUnavailable;
}

/** A link the visitor can follow while nobody is available (ADR-0056). */
export interface HandoffLink {
  /**
   * An `https:`, `mailto:` or `tel:` URL of at most 2,048 characters, with no user name or
   * password. An `https:` URL has a host.
   */
  readonly url: string;
  /** Plain text on one line, up to 120 characters: one string, or one per language. */
  readonly label: FormText;
}

/**
 * The choices for a time when nobody is available (ADR-0056). Words and links come from your
 * code, never from the model. A function gets what `available` gets and shares its two seconds,
 * except after a missed chat (see `afterMissed`): then it gets no identity and has two seconds of
 * its own. When it returns nothing, the visitor gets the default text or no link. When it throws,
 * runs out of time or returns something invalid, `onError` hears its name only, with the same
 * result.
 */
export interface HandoffUnavailable {
  /**
   * Whether a person is still offered while nobody is available. `false` (the default) changes
   * nothing. With `true` or `'button'`, each answer tells the chat whether a person is offered,
   * for its button. `true` also takes the model's tool away for an answer whose check found
   * nobody before its first model call, and tells the model why. `true` loses the messages of
   * visitors who would have written, so prefer a form.
   */
  readonly hide?: boolean | 'button';
  /**
   * The name of a form in `forms` that takes a message while nobody is available, or `false` for
   * none: the request then ends `unavailable`. Default: `form`.
   */
  readonly form?: string | false;
  /**
   * Your words in place of the default text (the `handoff.unavailable` text, or the form's title):
   * plain text up to 500 characters, with line feeds but no other control character. One string,
   * one per language, or a function. Default: the texts.
   */
  readonly message?:
    | FormText
    | ((
        context: HandoffAvailabilityContext,
      ) => FormText | undefined | Promise<FormText | undefined>);
  /** Where else the visitor can go, such as a booking page, or a function that returns it. */
  readonly link?:
    | HandoffLink
    | ((
        context: HandoffAvailabilityContext,
      ) => HandoffLink | undefined | Promise<HandoffLink | undefined>);
  /**
   * Whether the same form, message and link are offered once a live chat request has waited
   * `handoff.live.waitMinutes` with nobody joining. Default `false`. Needs `handoff.live` and
   * something to offer. A visitor whose request carried an email gets no form. The functions get
   * the request's language and no identity.
   */
  readonly afterMissed?: boolean;
}

/** A bot's handoff settings, resolved. Internal. */
export interface ResolvedHandoff {
  readonly model: boolean;
  readonly button: boolean;
  readonly form: Form | undefined;
  readonly available: HandoffConfig['available'];
  readonly content: 'none' | 'summary' | 'transcript';
  readonly limits: Required<HandoffLimits>;
  /** Off when undefined. */
  readonly live: ResolvedLiveChat | undefined;
  /** Undefined without the option: the steps of 0.9 while nobody is available. */
  readonly unavailable: ResolvedUnavailable | undefined;
}

/** `handoff.unavailable`, resolved. Internal. */
export interface ResolvedUnavailable {
  readonly hide: boolean | 'button';
  /** The form that takes a message, `false` for none. */
  readonly form: Form | false;
  /** Static words are checked, trimmed and have canonical tags. */
  readonly message: HandoffUnavailable['message'];
  readonly link: HandoffUnavailable['link'];
  readonly afterMissed: boolean;
}

export interface VoiceConfig {
  /** OpenAI transcription model, for example `gpt-transcribe`. Required: the library never assumes a model. */
  readonly model: string;
  /** Longest dictation; recording stops by itself at this point. Default 60 seconds. */
  readonly maxSeconds?: number;
}

/** Overrides for the texts the chat shows, by key (see the dictionary in the docs). */
export type WidgetTexts = Readonly<Partial<Record<TextKey, string>>>;

/** Public widget settings. Everything here is sent to browsers, so never put secrets in it. */
export interface WidgetConfig {
  /** Shortcut for `texts['header.title']`. */
  readonly title?: string;
  /** Under the title, for example "Usually replies in a minute". */
  readonly subtitle?: string;
  /** Shortcut for `texts['welcome.greeting']`. */
  readonly greeting?: string;
  /** Shortcut for `texts['composer.placeholder']`. */
  readonly placeholder?: string;
  /**
   * BCP 47 tag for the widget's texts and the default answer language, or `auto`: the language
   * of the page embedding the widget, else the visitor's browser. Texts ship in English and
   * Polish; other languages show English unless you set `texts`. Default `en`.
   */
  readonly locale?: string;
  /**
   * Overrides for any text the widget shows, by key (see the dictionary in the docs). Either one
   * set for every language (`{ 'launcher.label': 'Questions?' }`), or one set per language
   * (`{ en: {...}, pl: {...} }`): a visitor gets the set for their language tag, else one for
   * the same language, and a language without a built-in dictionary gets the `en` set.
   */
  readonly texts?: WidgetTexts | Readonly<Record<string, WidgetTexts>>;
  /**
   * The note that visitors are talking to an AI (EU AI Act, art. 50), shown under the message
   * field, with an optional link to your privacy policy (an https URL or a path on your app).
   * `false` hides it; only do that when your page already says so. Default: shown, no link.
   */
  readonly disclosure?: false | { readonly privacyUrl?: string };
  /**
   * Your own CSS for the chat, loaded after the theme. It is not in the library's layer, so it
   * wins without !important. Target `[data-ask-part]` parts and the `--ask-*` tokens.
   */
  readonly css?: string;
  /** Suggested questions on the welcome screen; a click sends one. Up to 4. */
  readonly starters?: readonly string[];
  /**
   * 👍/👎 under each answer, with an optional comment after 👎. They show only when
   * `createChatHandler` has `onFeedback`; `false` hides them for this bot. Default `true`.
   */
  readonly feedback?: boolean;
  /**
   * `suggest`: the model may offer 2–4 replies under an answer, which visitors click instead of
   * typing. It adds a built-in tool, `suggest_replies`, so every model call costs a little more
   * input, and a turn sometimes takes one more call (docs/costs.md). Default `off`.
   */
  readonly replies?: 'suggest' | 'off';
  /** The assistant's picture: a path on your app such as `/avatar.png`, or a small data: image. */
  readonly avatar?: string;
  /** Text on the pill launcher; shortcut for `texts['launcher.label']`. */
  readonly launcherLabel?: string;
  /**
   * A short greeting next to the closed launcher, shown once the visitor has been on the page for
   * `delaySeconds` (default 5), until they dismiss it or open the chat in this browser session.
   * Its text is `texts['launcher.greeting']`; the default says it is an AI assistant, and your own
   * should too. A page turns it off with `data-greeting="off"` on the script tag. Default off.
   */
  readonly launcherGreeting?: boolean | { readonly delaySeconds?: number };
  /** Built-in look (`halo`, `aura`, `sage`, `care`) or a theme from `defineTheme`. Default `aura`. */
  readonly theme?: PresetName | ThemeDefinition;
  /** Default `auto`: follows the visitor's system setting. */
  readonly colorScheme?: ColorScheme;
  /**
   * Up to 8 more looks besides the default one (`theme` with `css`), which a page switches to at
   * runtime by name, keeping the conversation (ADR-0041). A look is visual only: the texts, the
   * avatar and the default color scheme stay the bot's. Names are 1 to 32 characters of `a-z`,
   * `0-9` and `-`; `default` is the bot's own look. An entry is a preset, a theme from
   * `defineTheme`, or `{ theme, css }`, whose `css` replaces `widget.css` for that look.
   */
  readonly themes?: Readonly<
    Record<
      string,
      | PresetName
      | ThemeDefinition
      | { readonly theme: PresetName | ThemeDefinition; readonly css?: string }
    >
  >;
  /**
   * When messages were written, in the visitor's chat (ADR-0058). By default only the messages of a
   * live chat show times (`show: 'live'`), one under each group one author wrote within 5 minutes
   * (`messages: 'group'`, `groupMinutes: 5`), with a separator per day (`days: true`) and the
   * visitor's language's clock (`clock: 'auto'`). `true` is `'all'`, and `false` shows only a live
   * chat's lines with their times.
   */
  readonly times?: boolean | 'live' | 'all' | MessageTimes;
}

/** One of a bot's looks, resolved: its theme and the CSS that goes with it. */
export interface BotLook {
  readonly theme: ResolvedTheme;
  readonly css: string;
}

/** Widget settings with defaults applied and the theme resolved. */
export interface BotWidget {
  /** In the configured locale (English for `auto`); the visitor may see another language. */
  readonly title: string;
  readonly subtitle: string;
  readonly greeting: string;
  readonly placeholder: string;
  /** The configured BCP 47 tag, or `auto`. */
  readonly locale: string;
  readonly starters: readonly string[];
  /** Whether this bot lets visitors rate answers, when the handler has `onFeedback`. */
  readonly feedback: boolean;
  /** Whether the model suggests reply options. Only the server reads it. */
  readonly replies: 'suggest' | 'off';
  readonly avatar: string | undefined;
  readonly launcherLabel: string;
  /** The greeting next to the launcher, or undefined when it is off. */
  readonly launcherGreeting: { readonly delaySeconds: number } | undefined;
  /**
   * Text overrides for every language, including the title, greeting, placeholder and launcher
   * label shortcuts.
   */
  readonly texts: WidgetTexts;
  /** Text overrides per language, by canonical BCP 47 tag; they win over `texts`. */
  readonly textsByLocale: Readonly<Record<string, WidgetTexts>>;
  readonly disclosure: false | { readonly privacyUrl: string | undefined };
  readonly css: string;
  readonly theme: ResolvedTheme;
  /** The looks besides the default one, by name (ADR-0041); empty for a bot with one look. */
  readonly looks: Readonly<Record<string, BotLook>>;
  /** Where and how the chat shows message times, with every option set (ADR-0058). */
  readonly times: ResolvedTimes;
}

/** Another version of a bot's instructions (ADR-0039). Everything else is the bot's. */
export interface BotVersion {
  /** As the bot's `instructions`: a string, or a function of the request's context. */
  readonly instructions: string | ((context: BotContext) => string);
}

/**
 * Splits new conversations between a bot's versions by visitor (ADR-0039). A conversation keeps the
 * version it got; changing the split or the name affects new conversations only.
 */
export interface BotExperiment {
  /**
   * Names the experiment, as a version is named: 1-32 lowercase letters, digits or dashes,
   * starting with a letter. Another name re-buckets every visitor.
   */
  readonly name: string;
  /**
   * Each version's share of new conversations: integers from 0 to 100 that add up to 100, keyed by
   * the bot's `version` and the names in `versions`. The shares become ranges in this order.
   */
  readonly split: Readonly<Record<string, number>>;
}

/** What a bot tells visitors and software about being an AI (EU AI Act, art. 50; ADR-0045). */
export interface BotTransparency {
  /**
   * Marks each answer the model wrote as generated by AI, for software to read: `ai: true` in the
   * protocol and `ai-disclosure="ai-autonomous"` on the answer's element. Visitors see no change.
   * Default `true`.
   */
  readonly marking?: boolean | undefined;
  /**
   * Adds a rule to the instructions: asked whether they talk to a person, or when a visitor seems to
   * think so, the bot says plainly that it is an AI. Default `true`.
   */
  readonly selfDisclosure?: boolean | undefined;
}

/** A bot's settings; the guardrail options (`moderation`, `onInput`, …) are in `GuardrailOptions`. */
export interface BotDefinition extends GuardrailOptions {
  /** URL-safe identifier used in the script tag (`widget.js?bot=<id>`) and routes. */
  readonly id: string;
  /**
   * OpenAI model ID, or the ID with its reasoning effort and verbosity (ADR-0036). Required on
   * purpose: the library never assumes a model (ADR-0002).
   */
  readonly model: string | BotModel;
  readonly instructions: string | ((context: BotContext) => string);
  /**
   * Names `instructions`, for the reports and the admin store (ADR-0039): 1-32 lowercase letters,
   * digits or dashes, starting with a letter. Default `default`. Change the text, change the name.
   */
  readonly version?: string | undefined;
  /**
   * Other versions of the instructions by name, at most 9. A version answers new conversations
   * only through `experiment`; without a share it is still there for the console's playground.
   */
  readonly versions?: Readonly<Record<string, BotVersion>> | undefined;
  /** Splits new conversations between the versions. Off when absent: the bot's own answers. */
  readonly experiment?: BotExperiment | undefined;
  readonly limits?: BotLimits;
  /** Server-side functions the model may call; see `defineTool`. Keep it under about 20. */
  readonly tools?: readonly Tool[];
  /**
   * Accept a description of the page from `askdare('configure', { context })` and pass it to the
   * model with the visitor's message. Any script on the page, or the visitor, can set it, so it
   * gets no more trust than what visitors type. Off by default.
   */
  readonly pageContext?: boolean;
  /**
   * Documents the model searches and cites in its answers: an OpenAI vector store (file search) or
   * the bot's own index (the `search_knowledge` tool).
   */
  readonly knowledge?: KnowledgeConfig | undefined;
  /**
   * Web search with OpenAI's hosted tool (ADR-0038): by default only after `knowledge` found
   * nothing. Off when absent, so the bot never searches the web.
   */
  readonly webSearch?: WebSearchConfig | undefined;
  /**
   * Lets visitors attach images and PDFs. Off when absent. Files go to OpenAI (purpose
   * `user_data`) and expire after 30 days, or when the visitor deletes the conversation.
   */
  readonly attachments?: AttachmentConfig | undefined;
  /**
   * Lets visitors dictate messages: speech is transcribed by OpenAI into the message field, where
   * they can check it before sending. Off when absent.
   */
  readonly voice?: VoiceConfig | undefined;
  readonly security?: BotSecurity;
  readonly widget?: WidgetConfig;
  /**
   * Marks answers as generated by AI and has the bot say it is an AI when asked (ADR-0045). Both
   * are on by default. The visible notice is `widget.disclosure`.
   */
  readonly transparency?: BotTransparency | undefined;
  /**
   * A page of this app to show in the widget's iframe instead of askdare's own, such as
   * `/askdare/support` (ADR-0018): the chat route redirects the iframe there. Render it with
   * `EmbedRoot` from `@boldare/askdare/embed` and `getEmbedConfig`, and send `embedPageHeaders`
   * with it. Off when absent: askdare's page, which needs nothing from you.
   */
  readonly embedPath?: string | undefined;
  /**
   * Handoff to a person (ADR-0030); `true` for the defaults. Off when absent: no tool, no
   * button. Needs `onHandoff` in `createChatHandler`.
   */
  readonly handoff?: boolean | HandoffConfig | undefined;
  /**
   * Forms the chat can show (ADR-0031), made with `defineForm`: at most 10, with distinct names.
   * Forms the model may show add the reserved `show_form` tool and need `onLead` in
   * `createChatHandler`.
   */
  readonly forms?: readonly Form[] | undefined;
  /**
   * Asks for the visitor's consent before the chat (ADR-0050); `true` for the defaults. Until they
   * agree, the server refuses every message, file, dictation, form, handoff and rating. Off when
   * absent or `false`: use it only when your site's basis for the chat is consent.
   */
  readonly consent?: boolean | BotConsent | undefined;
}

/** Marks a resolved bot; `Symbol.for`, so a second copy of this module recognises it too. */
const BOT: unique symbol = Symbol.for('askdare.bot');

/**
 * What `defineBot` returns. Pass it to `createChatHandler`, `getChatConfig` and `getEmbedConfig`;
 * the settings it resolved are internal (ADR-0020).
 */
export interface BotHandle {
  /** The bot's `id` from its definition. */
  readonly id: string;
  /** The bot's `embedPath` from its definition, for matching its page in `proxy.ts` (ADR-0018). */
  readonly embedPath: string | undefined;
}

/** A bot with its definition validated and its defaults filled in. Internal. */
export interface Bot extends BotHandle {
  readonly [BOT]: true;
  readonly model: string;
  /** Sent with every model call of the bot; unset ones are not sent (ADR-0036). */
  readonly modelSettings: ModelSettings;
  /** The bot's own version's instructions. A conversation's are `instructionsFor(bot, version)`. */
  readonly instructions: (context: BotContext) => string;
  /** The name of the bot's own instructions (ADR-0039). */
  readonly version: string;
  /** The other versions' instructions, in their definition's order. */
  readonly versions: ReadonlyMap<string, (context: BotContext) => string>;
  /** Off when undefined. The split's entries keep its order; every share is above 0. */
  readonly experiment:
    | {
        readonly name: string;
        readonly split: readonly (readonly [version: string, share: number])[];
      }
    | undefined;
  readonly limits: ResolvedLimits;
  /** Whether the definition sets `limits.maxOutputTokens`, so a model adapter sends no default of its own. */
  readonly ownOutputLimit: boolean;
  readonly tools: readonly Tool[];
  readonly pageContext: boolean;
  readonly knowledge: ResolvedKnowledge | undefined;
  /** Off when undefined. */
  readonly webSearch: ResolvedWebSearch | undefined;
  readonly attachments: Required<AttachmentConfig> | undefined;
  readonly voice: Required<VoiceConfig> | undefined;
  readonly security: {
    readonly allowedOrigins: readonly string[];
    readonly humanVerifier: HumanVerifier | undefined;
  };
  readonly widget: BotWidget;
  readonly transparency: { readonly marking: boolean; readonly selfDisclosure: boolean };
  readonly guardrails: Guardrails;
  /** Off when undefined. */
  readonly handoff: ResolvedHandoff | undefined;
  readonly forms: readonly Form[];
  /** Off when undefined (ADR-0050). */
  readonly consent: ResolvedConsent | undefined;
}

const DEFAULT_LIVE_LIMITS: Required<LiveChatLimits> = { perMinute: 10, perConversation: 200 };

const DEFAULT_HANDOFF_LIMITS: Required<HandoffLimits> = {
  perConversation: 1,
  perVisitorPerDay: 3,
  perBotPerDay: 100,
};

const DEFAULT_LIMITS: ResolvedLimits = {
  maxOutputTokens: 1024,
  maxInputChars: 4000,
  maxSteps: 5,
  turnTimeoutMs: 120_000,
  dailyTokens: 2_000_000,
  dailyTokensPerIp: 200_000,
  sessionsPerIpPerHour: 30,
  conversationsPerIpPerHour: 20,
  messagesPerVisitorPerMinute: 10,
  messagesPerIpPerMinute: 30,
  maxTurns: 50,
  uploadsPerVisitorPerHour: 20,
  uploadsPerIpPerHour: 60,
  uploadsPerDay: 500,
  formsPerVisitorPerMinute: 5,
  formsPerIpPerMinute: 5,
  formsPerVisitorPerDay: 20,
  formsPerIpPerDay: 20,
  transcriptionsPerVisitorPerHour: 30,
  voiceSecondsPerDay: 3_600,
  voiceSecondsPerIpPerDay: 600,
  compactAt: undefined,
  remoteCalls: { perTurn: 5, perBotPerDay: 1_000, perVisitorPerDay: 100 },
};

/**
 * The bounds of `limits.compactAt`. Below the lower one, the floor a compaction leaves soon reaches
 * it again; the upper one is where OpenAI's long-context price starts (ADR-0029).
 */
const COMPACT_AT = { min: 20_000, max: 272_000 } as const;

/** An https URL or a path on your app (no protocol-relative URLs). */
const LINK = /^(https:\/\/[^\s"'<>\\]{1,500}|\/(?![/\\])[^\s"'<>\\]{0,500})$/;

/** A same-origin path (served by your app, allowed by the iframe CSP) or a small raster data URL. */
const AVATAR =
  /^(\/(?!\/)[\w\-./%]{1,200}|data:image\/(png|jpeg|webp|gif);base64,[A-Za-z0-9+/=]{1,90000})$/;

const origin = z.string().refine((value) => {
  try {
    const url = new URL(value);
    return (
      (url.protocol === 'https:' ||
        (url.protocol === 'http:' &&
          /^(localhost|127\.0\.0\.1|\[::1\]|.+\.localhost)$/.test(url.hostname))) &&
      url.origin === value &&
      /^[a-z0-9.-]+$|^\[[0-9a-f:]+\]$/i.test(url.hostname)
    );
  } catch {
    return false;
  }
}, 'must be an https origin like https://www.example.com (no path or wildcard; http only for localhost)');

const flatTexts = z.partialRecord(
  z.enum(TEXT_KEYS as [TextKey, ...TextKey[]]),
  z.string().trim().min(1).max(300),
);
const textsPerLanguage = z
  .record(z.string(), flatTexts)
  .refine(
    (sets) => Object.keys(sets).every((tag) => canonicalLocale(tag) !== undefined),
    'must use BCP 47 tags like en or pl-PL as languages',
  )
  .refine((sets) => Object.keys(sets).length <= 20, 'has more than 20 languages')
  .refine((sets) => {
    const tags = Object.keys(sets).map((tag) => canonicalLocale(tag));
    return new Set(tags).size === tags.length;
  }, 'has the same language twice');
/** Per-language when any value is a set of texts; a flat set has only strings. */
const isPerLanguage = (value: unknown): boolean =>
  typeof value === 'object' &&
  value !== null &&
  Object.values(value).some((entry) => typeof entry === 'object' && entry !== null);
const textsSchema = z.unknown().superRefine((value, context) => {
  const result = (isPerLanguage(value) ? textsPerLanguage : flatTexts).safeParse(value);
  for (const issue of result.error?.issues ?? []) {
    context.addIssue({ code: 'custom', message: issue.message, path: issue.path });
  }
});

/**
 * The overrides a visitor in `locale` gets: the set for every language, then the per-language set
 * for the tag, else its primary subtag, else the `en` set when the language has no built-in
 * dictionary (so its texts are English anyway).
 */
export function widgetTexts(
  widget: Pick<BotWidget, 'texts' | 'textsByLocale'>,
  locale: string,
): WidgetTexts {
  const own =
    languageTexts(widget, locale) ??
    (textLocale(locale) === 'en' ? widget.textsByLocale['en'] : undefined);
  return own ? { ...widget.texts, ...own } : widget.texts;
}

/**
 * The per-language set written for this language, if any: the one for its tag, else for its
 * primary subtag, else the first one for another tag of the same language (`pl-PL` for `pl`).
 */
export function languageTexts(
  widget: Pick<BotWidget, 'textsByLocale'>,
  locale: string,
): WidgetTexts | undefined {
  const tag = canonicalLocale(locale) ?? locale;
  const sets = widget.textsByLocale;
  const language = primarySubtag(tag);
  return (
    sets[tag] ??
    sets[language] ??
    Object.entries(sets).find(([other]) => primarySubtag(other) === language)?.[1]
  );
}

/** The language part of a BCP 47 tag, lowercase: `pl` for `pl-PL`. */
export const primarySubtag = (tag: string): string => (tag.split('-')[0] ?? tag).toLowerCase();

const instructionsSchema = z.union([z.string().trim().min(1, 'must not be empty'), z.function()]);
const versionName = z
  .string()
  .regex(VERSION_NAME, 'use 1-32 lowercase letters, digits or dashes, starting with a letter');

const themeSchema = z.union([z.enum(PRESET_NAMES), themeDefinitionSchema]);

/** A look's name (ADR-0041): only names from code reach a URL, an attribute or a selector. */
export const LOOK_NAME: RegExp = /^[a-z0-9-]{1,32}$/;
/** The name of a bot's own look, `widget.theme` with `widget.css` (ADR-0041). */
export const DEFAULT_LOOK_NAME = 'default';
/** Each look adds about 66 bytes to every page that loads the bot's launcher. */
const MAX_LOOKS = 8;

const definitionShape = z.object({
  id: z.string().regex(/^[a-z0-9][a-z0-9-]{0,47}$/, 'use 1-48 lowercase letters, digits or dashes'),
  model: botModelSchema,
  instructions: instructionsSchema,
  version: versionName.optional(),
  versions: z
    .record(versionName, z.object({ instructions: instructionsSchema }).strict())
    .optional(),
  experiment: z
    .object({
      name: versionName,
      split: z.record(versionName, z.number().int('must be a whole number').min(0).max(100)),
    })
    .strict()
    .optional(),
  limits: z
    .object({
      maxOutputTokens: z.number().int().min(16).max(128_000).optional(),
      maxInputChars: z.number().int().min(1).max(100_000).optional(),
      maxSteps: z.number().int().min(1).max(20).optional(),
      turnTimeoutMs: z.number().int().min(1_000).max(900_000).optional(),
      dailyTokens: z.number().int().min(1_000).optional(),
      dailyTokensPerIp: z.number().int().min(100).optional(),
      sessionsPerIpPerHour: z.number().int().min(1).max(10_000).optional(),
      conversationsPerIpPerHour: z.number().int().min(1).max(10_000).optional(),
      messagesPerVisitorPerMinute: z.number().int().min(1).max(1_000).optional(),
      messagesPerIpPerMinute: z.number().int().min(1).max(10_000).optional(),
      maxTurns: z.number().int().min(1).max(1_000).optional(),
      uploadsPerVisitorPerHour: z.number().int().min(1).max(1_000).optional(),
      uploadsPerIpPerHour: z.number().int().min(1).max(10_000).optional(),
      uploadsPerDay: z.number().int().min(1).max(1_000_000).optional(),
      formsPerVisitorPerMinute: z.number().int().min(1).max(1_000).optional(),
      formsPerIpPerMinute: z.number().int().min(1).max(10_000).optional(),
      formsPerVisitorPerDay: z.number().int().min(1).max(10_000).optional(),
      formsPerIpPerDay: z.number().int().min(1).max(100_000).optional(),
      transcriptionsPerVisitorPerHour: z.number().int().min(1).max(1_000).optional(),
      voiceSecondsPerDay: z.number().int().min(60).optional(),
      voiceSecondsPerIpPerDay: z.number().int().min(60).optional(),
      compactAt: z.number().int().min(COMPACT_AT.min).max(COMPACT_AT.max).optional(),
      remoteCalls: z
        .object({
          perTurn: z.number().int().min(0).max(50).optional(),
          perBotPerDay: z.number().int().min(0).max(1_000_000).optional(),
          perVisitorPerDay: z.number().int().min(0).max(100_000).optional(),
        })
        .strict()
        .optional(),
    })
    .optional(),
  tools: z
    .array(
      z.custom<Tool>(
        (value) => typeof value === 'object' && value !== null && 'execute' in value,
        'must be created with defineTool()',
      ),
    )
    .max(64)
    .refine(
      (tools) => new Set(tools.map((tool) => tool.name)).size === tools.length,
      'must have unique names',
    )
    .refine(
      (tools) => tools.every((tool) => tool.name !== 'file_search'),
      'must not use the reserved name file_search',
    )
    .refine(
      (tools) => tools.every((tool) => tool.name !== SUGGEST_REPLIES),
      `must not use the reserved name ${SUGGEST_REPLIES}`,
    )
    .refine(
      (tools) => tools.every((tool) => tool.name !== SEARCH_KNOWLEDGE),
      `must not use the reserved name ${SEARCH_KNOWLEDGE}`,
    )
    .refine(
      (tools) => tools.every((tool) => tool.name !== HANDOFF && tool.name !== SHOW_FORM),
      `must not use the reserved names ${HANDOFF} and ${SHOW_FORM}`,
    )
    .refine(
      (tools) => tools.every((tool) => tool.name !== WEB_SEARCH),
      `must not use the reserved name ${WEB_SEARCH}`,
    )
    .optional(),
  handoff: z
    .union([
      z.boolean(),
      z
        .object({
          model: z.boolean().optional(),
          button: z.boolean().optional(),
          form: z.string().optional(),
          available: z.function().optional(),
          content: z.enum(['none', 'summary', 'transcript']).optional(),
          limits: z
            .object({
              perConversation: z.number().int().min(1).max(10).optional(),
              perVisitorPerDay: z.number().int().min(1).max(100).optional(),
              perBotPerDay: z.number().int().min(1).max(1_000_000).optional(),
            })
            .strict()
            .optional(),
          live: z
            .union([
              z.boolean(),
              z
                .object({
                  waitMinutes: z.number().int().min(1).max(120).optional(),
                  idleMinutes: z.number().int().min(1).max(240).optional(),
                  names: z.boolean().optional(),
                  limits: z
                    .object({
                      perMinute: z.number().int().min(1).max(60).optional(),
                      perConversation: z.number().int().min(1).max(10_000).optional(),
                    })
                    .strict()
                    .optional(),
                  wholeConversation: z
                    .union([
                      z.boolean(),
                      z
                        .object({
                          // Not `.int()`: inside these unions its error loses the option's name.
                          maxMessages: z
                            .number()
                            .min(1)
                            .max(1_000)
                            .refine(Number.isInteger, 'must be an integer')
                            .optional(),
                          maxCharacters: z
                            .number()
                            .min(4_000)
                            .max(400_000)
                            .refine(Number.isInteger, 'must be an integer')
                            .optional(),
                        })
                        .strict(),
                    ])
                    .optional(),
                  // Checked in `definitionSchema`: a failed enum inside these unions loses its path.
                  answerIn: z.unknown().optional(),
                  join: z
                    .union([
                      z.boolean(),
                      z
                        .object({
                          // Checked in `definitionSchema`, so a failure keeps the option's path.
                          checkSeconds: z.unknown().optional(),
                          notice: z.unknown().optional(),
                        })
                        .strict(),
                    ])
                    .optional(),
                })
                .strict(),
            ])
            .optional(),
          // Checked in `definitionSchema`: a failed type inside this union would lose its path.
          unavailable: z
            .object({
              hide: z.unknown().optional(),
              form: z.unknown().optional(),
              message: z.unknown().optional(),
              link: z.unknown().optional(),
              afterMissed: z.unknown().optional(),
            })
            .strict()
            .optional(),
        })
        .strict()
        .refine(
          (value) => value.model !== false || value.button !== false,
          'must let the model or the visitor ask for a person (model or button)',
        ),
    ])
    .optional(),
  forms: z
    .array(
      z.custom<Form>(
        (value) =>
          typeof value === 'object' &&
          value !== null &&
          Object.isFrozen(value) &&
          Array.isArray((value as Form).fields) &&
          typeof (value as Form).model === 'boolean',
        'must be created with defineForm()',
      ),
    )
    .max(MAX_BOT_FORMS)
    .refine(
      (forms) => new Set(forms.map((form) => form.name)).size === forms.length,
      'must have unique names',
    )
    .optional(),
  pageContext: z.boolean().optional(),
  knowledge: z
    .object({
      vectorStoreId: z
        .string()
        .regex(/^vs_[A-Za-z0-9_-]+$/, 'must be a vector store ID like vs_…')
        .optional(),
      index: z
        .custom<KnowledgeIndex>(
          isKnowledgeIndex,
          'must be a KnowledgeIndex, such as pgvectorIndex() from @boldare/askdare-postgres',
        )
        .optional(),
      maxResults: z.number().int().min(1).max(50).optional(),
    })
    .refine(
      (value) => (value.vectorStoreId === undefined) !== (value.index === undefined),
      'must have either vectorStoreId or index, not both',
    )
    .optional(),
  webSearch: webSearchSchema.optional(),
  attachments: z
    .object({
      images: z.boolean().optional(),
      pdf: z.boolean().optional(),
      maxBytes: z.number().int().min(1_000).max(20_000_000).optional(),
      maxPerMessage: z.number().int().min(1).max(10).optional(),
      maxPdfPages: z.number().int().min(1).max(500).optional(),
      maxPerConversation: z.number().int().min(1).max(50).optional(),
    })
    .refine((value) => value.images !== false || value.pdf !== false, 'must allow images or pdf')
    .optional(),
  voice: z
    .object({
      model: z.string().trim().min(1, 'is required'),
      maxSeconds: z.number().int().min(5).max(300).optional(),
    })
    .optional(),
  security: z
    .object({
      allowedOrigins: z.array(origin).max(50).optional(),
      humanVerifier: z
        .custom<HumanVerifier>(
          (value) =>
            typeof value === 'object' &&
            value !== null &&
            typeof (value as HumanVerifier).verify === 'function' &&
            (value as HumanVerifier).challenge?.provider === 'turnstile' &&
            /^[A-Za-z0-9_-]{1,100}$/.test(String((value as HumanVerifier).challenge?.siteKey)),
          'must be created with turnstile() or implement HumanVerifier',
        )
        .optional(),
    })
    .optional(),
  embedPath: z
    .string()
    .refine(isEmbedPath, 'must be a path of this app like /askdare/support')
    .optional(),
  widget: z
    .object({
      title: z.string().trim().min(1).max(80).optional(),
      greeting: z.string().trim().min(1).max(500).optional(),
      placeholder: z.string().trim().min(1).max(120).optional(),
      locale: z
        .string()
        .refine(
          (value) => value === 'auto' || canonicalLocale(value) !== undefined,
          'must be auto or a BCP 47 tag like en or pl-PL',
        )
        .optional(),
      texts: textsSchema.optional(),
      disclosure: z
        .union([
          z.literal(false),
          z
            .object({
              privacyUrl: z
                .string()
                .regex(LINK, 'must be an https URL or a path like /privacy')
                .optional(),
            })
            .strict(),
        ])
        .optional(),
      css: z.string().max(50_000).optional(),
      subtitle: z.string().trim().min(1).max(120).optional(),
      starters: z.array(z.string().trim().min(1).max(80)).max(4).optional(),
      feedback: z.boolean().optional(),
      replies: z.enum(['suggest', 'off']).optional(),
      avatar: z
        .string()
        .regex(AVATAR, 'must be a path like /avatar.png or a PNG, JPEG, WebP or GIF data URL')
        .optional(),
      launcherLabel: z.string().trim().min(1).max(40).optional(),
      launcherGreeting: z
        .union([
          z.boolean(),
          z.object({ delaySeconds: z.number().min(0).max(600).optional() }).strict(),
        ])
        .optional(),
      theme: themeSchema.optional(),
      colorScheme: z.enum(['auto', 'light', 'dark']).optional(),
      themes: z
        .record(
          z.string(),
          z.union([
            themeSchema,
            z.object({ theme: themeSchema, css: z.string().max(50_000).optional() }).strict(),
          ]),
        )
        .superRefine((looks, context) => {
          const names = Object.keys(looks);
          if (names.length > MAX_LOOKS) {
            context.addIssue({ code: 'custom', message: `must list at most ${MAX_LOOKS} looks` });
          }
          for (const name of names) {
            const message =
              name === DEFAULT_LOOK_NAME
                ? "default is the bot's own look (widget.theme with widget.css)"
                : LOOK_NAME.test(name)
                  ? undefined
                  : 'must be a name of 1 to 32 characters of a-z, 0-9 and -';
            if (message) context.addIssue({ code: 'custom', path: [name], message });
          }
        })
        .optional(),
      // The console's rules (`admin.console.times`), reported as the schema's own issues.
      times: z
        .unknown()
        .superRefine((value, context) => {
          const checked = checkTimes(value, 'live');
          if ('rule' in checked) {
            const path = checked.key === '' ? [] : [checked.key];
            context.addIssue({ code: 'custom', path, message: checked.rule });
          }
        })
        .optional(),
    })
    .optional(),
  transparency: z
    .object({ marking: z.boolean().optional(), selfDisclosure: z.boolean().optional() })
    .strict()
    .optional(),
  // Checked here rather than as a union, whose failures would lose the option's path.
  consent: z
    .unknown()
    .superRefine((value, context) => {
      for (const issue of consentIssues(value, LINK)) {
        context.addIssue({ code: 'custom', path: [...issue.path], message: issue.message });
      }
    })
    .optional(),
  ...guardrailShape,
});

/** ADR-0039, decision 1: unique names, at most 10 versions, a split of them that adds up to 100. */
function checkVersions(
  definition: Pick<z.infer<typeof definitionShape>, 'version' | 'versions' | 'experiment'>,
  context: z.RefinementCtx,
): void {
  const own = definition.version ?? DEFAULT_VERSION;
  const others = Object.keys(definition.versions ?? {});
  if (others.includes(own)) {
    context.addIssue({
      code: 'custom',
      path: ['versions', own],
      message: `must not repeat the bot's own version "${own}"`,
    });
  }
  if (others.length + 1 > MAX_VERSIONS) {
    context.addIssue({
      code: 'custom',
      path: ['versions'],
      message: `has more than ${MAX_VERSIONS - 1}: a bot has at most ${MAX_VERSIONS} versions, its own included`,
    });
  }
  const split = definition.experiment?.split;
  if (!split) return;
  for (const name of Object.keys(split)) {
    if (name !== own && !others.includes(name)) {
      context.addIssue({
        code: 'custom',
        path: ['experiment', 'split', name],
        message: `must name the bot's version or one in versions, got "${name}"`,
      });
    }
  }
  const total = Object.values(split).reduce((sum, share) => sum + share, 0);
  if (total !== 100) {
    context.addIssue({
      code: 'custom',
      path: ['experiment', 'split'],
      message: `must add up to 100, got ${total}`,
    });
  }
}

const ANSWER_IN: readonly NonNullable<LiveChatConfig['answerIn']>[] = [
  'both',
  'channel',
  'console',
];

const wholeFrom = (value: unknown, min: number, max: number): boolean =>
  typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max;

const definitionSchema = definitionShape.superRefine((definition, context) => {
  checkVersions(definition, context);
  const { handoff } = definition;
  const name = typeof handoff === 'object' ? handoff.form : undefined;
  if (name !== undefined && !(definition.forms ?? []).some((form) => form.name === name)) {
    context.addIssue({
      code: 'custom',
      path: ['handoff', 'form'],
      message: `must name a form in forms, got "${name}"`,
    });
  }
  // The earlier messages go to the live channel, so the bot's content level must allow them all.
  const live = typeof handoff === 'object' ? handoff.live : undefined;
  const content = typeof handoff === 'object' ? (handoff.content ?? 'none') : 'none';
  if (typeof live === 'object' && live.wholeConversation && content !== 'transcript') {
    context.addIssue({
      code: 'custom',
      path: ['handoff', 'live', 'wholeConversation'],
      message: `needs handoff.content 'transcript', got '${content}'`,
    });
  }
  const answerIn = typeof live === 'object' ? live.answerIn : undefined;
  if (answerIn !== undefined && !ANSWER_IN.some((place) => place === answerIn)) {
    context.addIssue({
      code: 'custom',
      path: ['handoff', 'live', 'answerIn'],
      message: "must be 'both', 'channel' or 'console'",
    });
  }
  const join = typeof live === 'object' ? live.join : undefined;
  if (typeof join === 'object') {
    const { checkSeconds, notice } = join;
    if (checkSeconds !== undefined && checkSeconds !== false && !wholeFrom(checkSeconds, 5, 60)) {
      context.addIssue({
        code: 'custom',
        path: ['handoff', 'live', 'join', 'checkSeconds'],
        message: 'must be a whole number from 5 to 60, or false',
      });
    }
    if (notice !== undefined && typeof notice !== 'boolean') {
      context.addIssue({
        code: 'custom',
        path: ['handoff', 'live', 'join', 'notice'],
        message: 'must be true or false',
      });
    }
  }
  if (typeof handoff === 'object' && handoff.unavailable) {
    for (const issue of unavailableIssues(handoff, definition.forms ?? [])) {
      context.addIssue({ code: 'custom', ...issue });
    }
  }
  if (definition.webSearch && definition.webSearch.when !== 'always' && !definition.knowledge) {
    context.addIssue({
      code: 'custom',
      path: ['webSearch', 'when'],
      message: FALLBACK_WITHOUT_KNOWLEDGE,
    });
  }
  // A version derived from the text would ask everyone again after a typo is fixed (ADR-0050).
  const { consent } = definition;
  const version =
    typeof consent === 'object' && consent !== null
      ? (consent as { readonly version?: unknown }).version
      : undefined;
  const replaced =
    consent !== undefined && consent !== false && version === undefined
      ? replacedConsentText(definition.widget?.texts)
      : undefined;
  if (replaced !== undefined) {
    context.addIssue({
      code: 'custom',
      path: ['consent', 'version'],
      message: `must be set, since widget.texts replaces ${replaced}: a new version is how visitors who agreed to the old text are asked again`,
    });
  }
});

/**
 * What is wrong with a `handoff.unavailable.message` (ADR-0056), or undefined: as a form's text,
 * up to 500 characters, and plain text with no control character but a line feed.
 */
export function handoffMessageProblem(text: unknown): string | undefined {
  const problem = formTextProblem(text, MAX_HANDOFF_MESSAGE);
  if (problem !== undefined) return problem;
  const values = typeof text === 'string' ? [text] : Object.values(text as Record<string, string>);
  return values.every((value) => isHandoffMessage(value.trim()))
    ? undefined
    : 'must be plain text with no control character but a line feed';
}

/**
 * What is wrong with a `handoff.unavailable.link` (ADR-0056), or undefined: the field at fault, if
 * any, and why.
 */
export function handoffLinkProblem(
  link: unknown,
): { readonly field?: 'url' | 'label'; readonly message: string } | undefined {
  if (typeof link !== 'object' || link === null || Array.isArray(link)) {
    return { message: 'must be { url, label } or a function' };
  }
  const extra = Object.keys(link).find((key) => key !== 'url' && key !== 'label');
  if (extra !== undefined) return { message: `has an unknown key "${extra}"` };
  const { url, label } = link as Record<string, unknown>;
  if (!isHandoffLinkUrl(url)) {
    return {
      field: 'url',
      message: `must be an https:, mailto: or tel: URL of at most ${MAX_HANDOFF_LINK_URL} characters, with no whitespace and no user name or password, and an https: URL needs a host`,
    };
  }
  const problem = formTextProblem(label, MAX_HANDOFF_LINK_LABEL);
  if (problem !== undefined) return { field: 'label', message: problem };
  const values =
    typeof label === 'string' ? [label] : Object.values(label as Record<string, string>);
  return values.every((value) => isHandoffLinkLabel(value.trim()))
    ? undefined
    : { field: 'label', message: 'must be plain text on one line' };
}

/** What `defineBot` refuses in `handoff.unavailable`, each with the option's path. */
function unavailableIssues(
  handoff: {
    readonly available?: unknown;
    readonly form?: unknown;
    readonly live?: unknown;
    readonly unavailable?: Readonly<Record<string, unknown>> | undefined;
  },
  forms: readonly Form[],
): { path: (string | number)[]; message: string }[] {
  const options = handoff.unavailable ?? {};
  const path = ['handoff', 'unavailable'];
  const issues: { path: (string | number)[]; message: string }[] = [];
  if (handoff.available === undefined) {
    issues.push({ path, message: 'needs handoff.available, which says whether anyone is there' });
  }
  const { hide, form, message, link, afterMissed } = options;
  if (hide !== undefined && typeof hide !== 'boolean' && hide !== 'button') {
    issues.push({ path: [...path, 'hide'], message: "must be true, false or 'button'" });
  }
  if (
    form !== undefined &&
    form !== false &&
    (typeof form !== 'string' || !forms.some((each) => each.name === form))
  ) {
    issues.push({
      path: [...path, 'form'],
      message: `must name a form in forms, or be false, got ${JSON.stringify(form)}`,
    });
  }
  const messageProblem =
    message === undefined || typeof message === 'function'
      ? undefined
      : handoffMessageProblem(message);
  if (messageProblem !== undefined) {
    issues.push({ path: [...path, 'message'], message: messageProblem });
  }
  const linkProblem =
    link === undefined || typeof link === 'function' ? undefined : handoffLinkProblem(link);
  if (linkProblem !== undefined) {
    issues.push({
      path: [...path, 'link', ...(linkProblem.field ? [linkProblem.field] : [])],
      message: linkProblem.message,
    });
  }
  const missedPath = [...path, 'afterMissed'];
  if (afterMissed !== undefined && typeof afterMissed !== 'boolean') {
    issues.push({ path: missedPath, message: 'must be true or false' });
  } else if (afterMissed === true) {
    if (handoff.live === undefined || handoff.live === false) {
      issues.push({
        path: missedPath,
        message: 'needs handoff.live: only a live chat can be missed',
      });
    }
    const messageForm = form === undefined ? handoff.form !== undefined : form !== false;
    if (!messageForm && message === undefined && link === undefined) {
      issues.push({
        path: missedPath,
        message: 'has nothing to offer: set unavailable.form, message or link',
      });
    }
  }
  return issues;
}

function resolveHandoff(definition: BotDefinition): ResolvedHandoff | undefined {
  const { handoff } = definition;
  if (handoff === undefined || handoff === false) return undefined;
  const options: HandoffConfig = handoff === true ? {} : handoff;
  const forms = definition.forms ?? [];
  const form = forms.find((each) => each.name === options.form);
  return Object.freeze({
    model: options.model ?? true,
    button: options.button ?? true,
    form,
    available: options.available,
    content: options.content ?? 'none',
    limits: Object.freeze({ ...DEFAULT_HANDOFF_LIMITS, ...options.limits }),
    live: resolveLive(options.live),
    unavailable: resolveUnavailable(options.unavailable, forms, form),
  });
}

function resolveUnavailable(
  unavailable: HandoffUnavailable | undefined,
  forms: readonly Form[],
  handoffForm: Form | undefined,
): ResolvedUnavailable | undefined {
  if (!unavailable) return undefined;
  const { message, link } = unavailable;
  const form =
    unavailable.form === undefined
      ? (handoffForm ?? false)
      : unavailable.form === false
        ? false
        : (forms.find((each) => each.name === unavailable.form) ?? false);
  return Object.freeze({
    hide: unavailable.hide ?? false,
    form,
    message:
      message === undefined || typeof message === 'function' ? message : normalizeFormText(message),
    link:
      link === undefined || typeof link === 'function'
        ? link
        : Object.freeze({ url: link.url, label: normalizeFormText(link.label) }),
    afterMissed: unavailable.afterMissed ?? false,
  });
}

function resolveLive(live: HandoffConfig['live']): ResolvedLiveChat | undefined {
  if (live === undefined || live === false) return undefined;
  const options: LiveChatConfig = live === true ? {} : live;
  return Object.freeze({
    waitMinutes: options.waitMinutes ?? 10,
    idleMinutes: options.idleMinutes ?? 30,
    names: options.names ?? false,
    limits: Object.freeze({ ...DEFAULT_LIVE_LIMITS, ...options.limits }),
    wholeConversation: resolveWholeConversation(options.wholeConversation),
    ...(options.answerIn === 'channel' || options.answerIn === 'console'
      ? { answerIn: options.answerIn }
      : {}),
    join: resolveJoin(options.join),
  });
}

function resolveJoin(join: LiveChatConfig['join']): ResolvedLiveChat['join'] {
  if (join === undefined || join === false) return undefined;
  const options: LiveJoin = join === true ? {} : join;
  return Object.freeze({
    checkSeconds: options.checkSeconds ?? 15,
    notice: options.notice ?? true,
  });
}

function resolveWholeConversation(
  whole: LiveChatConfig['wholeConversation'],
): ResolvedLiveChat['wholeConversation'] {
  if (whole === undefined || whole === false) return undefined;
  const options: LiveWholeConversation = whole === true ? {} : whole;
  return Object.freeze({
    maxMessages: options.maxMessages ?? 200,
    maxCharacters: options.maxCharacters ?? 100_000,
  });
}

/** Whether the model may show any of the bot's forms, which needs `onLead`. */
export const offersForms = (bot: Pick<Bot, 'forms'>): boolean => modelForms(bot.forms).length > 0;

/** What `search_knowledge` and `askdare doctor` call; checked at startup, not on a visitor's turn. */
function isKnowledgeIndex(value: unknown): value is KnowledgeIndex {
  if (typeof value !== 'object' || value === null) return false;
  const index = value as Record<string, unknown>;
  return ['search', 'passage', 'diagnose'].every((method) => typeof index[method] === 'function');
}

function resolveKnowledge(knowledge: KnowledgeConfig | undefined): ResolvedKnowledge | undefined {
  if (!knowledge) return undefined;
  const maxResults = knowledge.maxResults ?? 5;
  return knowledge.index
    ? Object.freeze({ vectorStoreId: undefined, index: knowledge.index, maxResults })
    : Object.freeze({ vectorStoreId: knowledge.vectorStoreId, index: undefined, maxResults });
}

/**
 * What to tell the operator at startup about compaction: `limits.compactAt` does nothing when the
 * provider keeps the conversations (`openaiConversations()`), which never compact (ADR-0029).
 */
export function compactionWarnings(bots: readonly Bot[], providerStore: boolean): string[] {
  if (!providerStore) return [];
  return bots
    .filter((bot) => bot.limits.compactAt !== undefined)
    .map(
      (bot) =>
        `Bot "${bot.id}" sets limits.compactAt, but its conversations are kept at OpenAI, which askdare never compacts. Use a store that keeps the items, such as @boldare/askdare-postgres, or remove the option.`,
    );
}

/** Whether `model` names a model, as a string or as `id`; without one, the hint names ASKDARE_MODEL. */
function hasModelId(model: unknown): boolean {
  const id = typeof model === 'object' && model !== null ? (model as { id?: unknown }).id : model;
  return typeof id === 'string' && id.trim() !== '';
}

/**
 * Declares a chatbot. Validates eagerly so misconfiguration fails at startup, not on the first
 * visitor's message.
 */
export function defineBot(definition: BotDefinition): BotHandle {
  return createBot(definition);
}

/** The resolved bot behind a handle, or a TypeError when it didn't come from `defineBot`. */
export function botOf(handle: BotHandle): Bot {
  if (!isBot(handle)) {
    throw new TypeError(`[askdare] Bot "${handle.id}" was not made by defineBot().`);
  }
  return handle;
}

function isBot(handle: BotHandle): handle is Bot {
  return BOT in handle;
}

/** `defineBot` for code inside the library, typed with the resolved settings. */
export function createBot(definition: BotDefinition): Bot {
  const parsed = definitionSchema.safeParse(definition);
  if (!parsed.success) {
    const issues = parsed.error.issues
      .map((issue) => `${issue.path.join('.') || '(root)'} ${issue.message}`)
      .join('; ');
    // The most common first-run failure: the model comes from an environment variable that isn't set.
    const hint = !hasModelId(definition.model)
      ? ' Set the model in the bot definition, usually as model: process.env.ASKDARE_MODEL with ASKDARE_MODEL in .env.local and in every environment that builds or runs the app (on Vercel: Production and Preview).'
      : '';
    throw new TypeError(`[askdare] Invalid bot "${String(definition.id)}": ${issues}.${hint}`);
  }
  const { instructions } = definition;
  const asFunction = (value: string | ((context: BotContext) => string)) =>
    typeof value === 'string' ? () => value : value;
  const widget = definition.widget ?? {};
  const locale = widget.locale ?? 'en';
  const perLanguage = isPerLanguage(widget.texts);
  const textsByLocale: Readonly<Record<string, WidgetTexts>> = Object.freeze(
    perLanguage
      ? Object.fromEntries(
          Object.entries(widget.texts as Readonly<Record<string, WidgetTexts>>).map(
            ([tag, set]) => [canonicalLocale(tag) ?? tag, Object.freeze({ ...set })],
          ),
        )
      : {},
  );
  // The old shortcuts are text overrides, so a configured greeting wins in every language,
  // unless a per-language set gives that key for the visitor's language.
  const overrides: WidgetTexts = Object.freeze({
    ...(perLanguage ? {} : (widget.texts as WidgetTexts | undefined)),
    ...(widget.title ? { 'header.title': widget.title } : {}),
    ...(widget.greeting ? { 'welcome.greeting': widget.greeting } : {}),
    ...(widget.placeholder ? { 'composer.placeholder': widget.placeholder } : {}),
    ...(widget.launcherLabel ? { 'launcher.label': widget.launcherLabel } : {}),
  });
  const ownLocale = locale === 'auto' ? 'en' : locale;
  const texts = textsFor(ownLocale, widgetTexts({ texts: overrides, textsByLocale }, ownLocale));
  const colorScheme = widget.colorScheme ?? 'auto';
  const development =
    (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.[
      'NODE_ENV'
    ] !== 'production';
  // Built-in presets are checked in CI; a customized theme is checked here, in development.
  const resolve = (entry: PresetName | ThemeDefinition | undefined, label: string) => {
    const resolved = resolveTheme(entry, colorScheme);
    if (typeof entry === 'object' && development) {
      for (const warning of themeWarnings(resolved)) {
        console.warn(`[askdare] Bot "${definition.id}" ${label}: ${warning}.`);
      }
    }
    return resolved;
  };
  const theme = resolve(widget.theme, 'theme');
  const disclosure: BotWidget['disclosure'] =
    widget.disclosure === false
      ? false
      : Object.freeze({ privacyUrl: widget.disclosure?.privacyUrl });
  const looks = Object.fromEntries(
    Object.entries(widget.themes ?? {}).map(([name, entry]) => {
      const look = typeof entry === 'object' && 'theme' in entry ? entry : { theme: entry };
      return [
        name,
        Object.freeze({
          theme: resolve(look.theme, `look "${name}"`),
          css: look.css ?? widget.css ?? '',
        }),
      ];
    }),
  );
  return Object.freeze({
    [BOT]: true as const,
    id: definition.id,
    model: modelId(definition.model),
    modelSettings: modelSettings(definition.model),
    instructions: asFunction(instructions),
    version: definition.version ?? DEFAULT_VERSION,
    versions: new Map(
      Object.entries(definition.versions ?? {}).map(([name, version]) => [
        name,
        asFunction(version.instructions),
      ]),
    ),
    experiment: definition.experiment
      ? Object.freeze({
          name: definition.experiment.name,
          split: Object.freeze(
            Object.entries(definition.experiment.split)
              .filter(([, share]) => share > 0)
              .map(([name, share]) => Object.freeze([name, share] as const)),
          ),
        })
      : undefined,
    limits: Object.freeze({
      ...DEFAULT_LIMITS,
      ...definition.limits,
      remoteCalls: Object.freeze({
        ...DEFAULT_LIMITS.remoteCalls,
        ...definition.limits?.remoteCalls,
      }),
    }),
    ownOutputLimit: definition.limits?.maxOutputTokens !== undefined,
    tools: Object.freeze([...(definition.tools ?? [])]),
    pageContext: definition.pageContext ?? false,
    knowledge: resolveKnowledge(definition.knowledge),
    webSearch: resolveWebSearch(definition.webSearch),
    attachments: definition.attachments
      ? Object.freeze({
          images: definition.attachments.images ?? true,
          pdf: definition.attachments.pdf ?? true,
          maxBytes: definition.attachments.maxBytes ?? 4_000_000,
          maxPerMessage: definition.attachments.maxPerMessage ?? 3,
          maxPdfPages: definition.attachments.maxPdfPages ?? 40,
          maxPerConversation: definition.attachments.maxPerConversation ?? 8,
        })
      : undefined,
    voice: definition.voice
      ? Object.freeze({
          model: definition.voice.model.trim(),
          maxSeconds: definition.voice.maxSeconds ?? 60,
        })
      : undefined,
    security: Object.freeze({
      allowedOrigins: Object.freeze([...new Set(definition.security?.allowedOrigins ?? [])]),
      humanVerifier: definition.security?.humanVerifier,
    }),
    embedPath: definition.embedPath,
    widget: Object.freeze({
      title: texts['header.title'] ?? '',
      subtitle: widget.subtitle ?? '',
      greeting: texts['welcome.greeting'] ?? '',
      placeholder: texts['composer.placeholder'] ?? '',
      locale,
      starters: Object.freeze([...(widget.starters ?? [])]),
      feedback: widget.feedback ?? true,
      replies: widget.replies ?? 'off',
      avatar: widget.avatar,
      launcherLabel: texts['launcher.label'] ?? '',
      launcherGreeting:
        widget.launcherGreeting === undefined || widget.launcherGreeting === false
          ? undefined
          : Object.freeze({
              delaySeconds:
                widget.launcherGreeting === true ? 5 : (widget.launcherGreeting.delaySeconds ?? 5),
            }),
      texts: overrides,
      textsByLocale,
      disclosure,
      css: widget.css ?? '',
      theme,
      looks: Object.freeze(looks),
      times: Object.freeze(resolveTimes(widget.times, 'widget.times', 'live')),
    }),
    transparency: Object.freeze({
      marking: definition.transparency?.marking ?? true,
      selfDisclosure: definition.transparency?.selfDisclosure ?? true,
    }),
    guardrails: resolveGuardrails(definition),
    handoff: resolveHandoff(definition),
    forms: Object.freeze([...(definition.forms ?? [])]),
    consent: resolveConsent(definition.consent, disclosure),
  });
}
