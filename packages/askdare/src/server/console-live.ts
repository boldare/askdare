/**
 * Live chat answered from the admin console (ADR-0055): the option `admin.console.live`, checked
 * and resolved once when the route loads, the targets of the chats only the console answers, and
 * what the console's API gets. Nothing here logs a message's text, a name, a target or a
 * conversation ID: failures are reported by their error's class name only.
 */
import type { AdminLiveChat, AdminLiveChats } from '../admin/port';
import type { Bot } from '../bot/define-bot';
import type { ConversationStore } from '../conversations/port';
import { AskdareError } from '../errors';
import type { HandoffTransport } from '../handoff/report';
import type { DoctorCheck } from '../protocol/doctor';
import { isHandoffLinkUrl } from '../protocol/handoff';
import type { AdminWriter } from './admin-records';
import { type AdminAccess, type AdminAllow, hasRole, readAllow } from './admin-roles';
import { AVAILABILITY_TIMEOUT_MS, settleWithin } from './availability';
import type { LiveChats } from './live';
import { hookError } from './stream-turn';

/** A live chat setting the console can change (ADR-0057). */
export type ChatConsoleLiveSetting =
  'enabled' | 'answerIn' | 'waitMinutes' | 'idleMinutes' | 'names' | 'message';

/**
 * What `onAction` hears of an action in the console's Live view: metadata, never content. A live
 * chat's action names its conversation, a change of settings the fields' names, never their values.
 */
export type ChatConsoleAction =
  | {
      /**
       * `join` (someone joined a chat), `reply`, `end` (a chat ended from the console) or `done`
       * (a missed chat was taken off the list).
       */
      readonly action: 'join' | 'reply' | 'end' | 'done';
      /** The `sub` of the user's identity token. Absent for a sign-in with `ADMIN_SECRET`. */
      readonly subject?: string | undefined;
      readonly bot: string;
      /** The conversation in your conversation store, as `onFeedback` gets it. */
      readonly conversationId: string;
      /** When it happened, in epoch milliseconds. */
      readonly at: number;
    }
  | {
      /** Someone saved the bot's live chat settings (`admin.console.live.settings`). */
      readonly action: 'settings';
      /** The `sub` of the user's identity token. Absent for a sign-in with `ADMIN_SECRET`. */
      readonly subject?: string | undefined;
      readonly bot: string;
      /** The fields changed or reset to the code's value: their names only. */
      readonly fields: readonly ChatConsoleLiveSetting[];
      /** When it happened, in epoch milliseconds. */
      readonly at: number;
    };

/** `admin.console.live.settings` as an object (ADR-0057). Each option has a default. */
export interface ChatHandlerAdminConsoleLiveSettingsOptions {
  /** The least role that may change them. Default 'owner'. Others who may answer read them. */
  readonly role?: 'reviewer' | 'developer' | 'owner';
  /** Which fields can be changed. Default: all six. The rest follow the code. */
  readonly fields?: readonly ChatConsoleLiveSetting[];
}

/** `admin.console.live` as an object (ADR-0055). Each option has a default. */
export interface ChatHandlerAdminConsoleLiveOptions {
  /** The least role that may answer: `'reviewer'` (the default), `'developer'` or `'owner'`. */
  readonly role?: 'reviewer' | 'developer' | 'owner';
  /**
   * Who hears that a visitor waits in a new live chat, with its report, which carries contact
   * details: a function such as `emailHandoff()`, or `false` for nobody. Default: `onHandoff` for a
   * bot whose live chats the `liveChannel` doesn't answer: without one, or with
   * `handoff.live.answerIn: 'console'`. For the other bots nothing more, since the channel's thread
   * tells the team already. Where the channel answers too, it runs beside the channel's `open()`,
   * so it also hears of a chat that the channel then fails to open. It also gets a message left
   * while nobody is available, when nothing else takes it: no `onLead`, no `onHandoff`, and no
   * `liveChannel` that answers the bot.
   */
  readonly notify?: HandoffTransport | false;
  /**
   * The page where the team opens the console, for the link in the notice: an `https:` URL with a
   * host, at most 2,048 characters, with no user name or password. Never built from a request.
   */
  readonly url?: string;
  /**
   * `'open'` offers a person only while someone who may answer has the console open and takes
   * chats. `'always'` offers one whenever `handoff.available` does, as long as the admin store
   * answers within two seconds and the bot has fewer than 200 open chats, which `'open'` needs
   * too. Default `'always'`, except for a bot whose live chats the `liveChannel` doesn't answer
   * (without one, or with `handoff.live.answerIn: 'console'`) and that has no notice: `'open'`.
   */
  readonly offer?: 'always' | 'open';
  /** How often an open console looks for chats and messages, in seconds, 3 to 15. Default 5. */
  readonly checkSeconds?: number;
  /**
   * How long a user who may answer stays signed in while the console is open, in hours, 1 to 24,
   * or `false` for the usual 15 minutes. Default 8.
   */
  readonly sessionHours?: number | false;
  /**
   * Hears who joined, replied, ended or took a chat off the list, never what was written, and who
   * saved which live chat settings of a bot, never their values.
   */
  readonly onAction?: (action: ChatConsoleAction) => void | Promise<void>;
  /**
   * Each bot's live chat settings in the console, kept by the admin store (ADR-0057): `true`, or
   * `{ role, fields }`. The code gives each value, and a saved one replaces it on every instance
   * within 30 seconds. Off by default, and then the store is never read for them.
   */
  readonly settings?: boolean | ChatHandlerAdminConsoleLiveSettingsOptions;
}

/** `admin.console.live.settings`, checked and with its defaults. Internal. */
export interface ResolvedConsoleLiveSettings {
  readonly role: 'reviewer' | 'developer' | 'owner';
  readonly fields: readonly ChatConsoleLiveSetting[];
}

/** `admin.console.live`, checked and with its defaults. Internal. */
export interface ResolvedConsoleLive {
  readonly role: 'reviewer' | 'developer' | 'owner';
  /**
   * Who hears of a new live chat: `notify`, else `onHandoff` without a live channel. For the
   * app's setup: `consoleLiveFor` gives a bot's own.
   */
  readonly notice: HandoffTransport | undefined;
  readonly url: string | undefined;
  /** For the app's setup: `consoleLiveFor` gives a bot's own. */
  readonly offer: 'always' | 'open';
  readonly checkSeconds: number;
  readonly sessionHours: number | false;
  readonly onAction: ((action: ChatConsoleAction) => void | Promise<void>) | undefined;
  /** `notify` as given. Undefined when unset. */
  readonly notifyOption?: HandoffTransport | false | undefined;
  /** `offer` as given. Undefined when unset. */
  readonly offerOption?: 'always' | 'open' | undefined;
  /** Undefined while the console doesn't keep live chat settings. */
  readonly settings?: ResolvedConsoleLiveSettings | undefined;
}

/** Where a bot's new live chats open (ADR-0057, decision 1). Internal. */
export interface LivePlace {
  /** A thread in the `liveChannel`. */
  readonly channel: boolean;
  /** A chat in the admin console, on its list. */
  readonly console: boolean;
  /**
   * The value it follows: the console's stored value where it applies (ADR-0057, decision 2),
   * else `handoff.live.answerIn`, `'both'` when unset.
   */
  readonly answerIn: 'both' | 'channel' | 'console';
}

/** Where a bot's new live chats open. Undefined for a bot without `handoff.live`. Internal. */
export type LivePlaces = (bot: Bot) => LivePlace | undefined;

/**
 * The one rule for where a bot's new live chats open (ADR-0057, decision 1). `'both'` opens them
 * wherever the app has set something up. The handler's startup checks make sure that the place
 * of `'channel'` or `'console'` exists, and `placeProblem` that the console's stored value names
 * one too. `answerIn` gives a bot's effective value: the code's without it.
 */
export function livePlaces(
  app: { readonly liveChannel: boolean; readonly consoleLive: boolean },
  answerIn?: (bot: Bot) => LivePlace['answerIn'],
): LivePlaces {
  const both: LivePlace = Object.freeze({
    channel: app.liveChannel,
    console: app.consoleLive,
    answerIn: 'both',
  });
  const inChannel: LivePlace = Object.freeze({
    channel: true,
    console: false,
    answerIn: 'channel',
  });
  const inConsole: LivePlace = Object.freeze({
    channel: false,
    console: true,
    answerIn: 'console',
  });
  return (bot) => {
    const live = bot.handoff?.live;
    if (!live) return undefined;
    const value = answerIn ? answerIn(bot) : live.answerIn;
    return value === 'channel' ? inChannel : value === 'console' ? inConsole : both;
  };
}

/** What `placeProblem` needs of the app's setup. Internal. */
export interface PlaceSetup {
  readonly liveChannel: boolean;
  readonly consoleLive: ResolvedConsoleLive | undefined;
  readonly onHandoff: HandoffTransport | undefined;
  readonly onLead: boolean;
}

/**
 * Why a bot's live chats can't open in `answerIn` (ADR-0057), as the message of the route's
 * startup refusal, or undefined. For a bot with `handoff.live`: the startup checks run it on the
 * code's value, and the console's settings on a stored one. The checks run in this order:
 * `'channel'` without a `liveChannel`, `'console'` without `admin.console.live`, then, where only
 * the console answers, `wholeConversation`, a handoff form without a notice, and a form for a
 * message with nothing to receive it.
 */
export function placeProblem(
  bot: Bot,
  answerIn: LivePlace['answerIn'],
  app: PlaceSetup,
): string | undefined {
  const liveChat = bot.handoff?.live;
  if (answerIn === 'channel' && !app.liveChannel) {
    return `[askdare] Bot "${bot.id}" sets handoff.live.answerIn to 'channel', but createChatHandler has no liveChannel. Pass a liveChannel, such as slackLiveChannel(), or set handoff.live.answerIn to 'console' or 'both'.`;
  }
  const consoleLive = app.consoleLive;
  if (answerIn === 'console' && !consoleLive) {
    return `[askdare] Bot "${bot.id}" sets handoff.live.answerIn to 'console', but admin.console.live is off. Set admin.console.live, or set handoff.live.answerIn to 'channel' or 'both'.`;
  }
  const placed = livePlaces(
    { liveChannel: app.liveChannel, consoleLive: consoleLive !== undefined },
    () => answerIn,
  )(bot);
  if (!liveChat || !placed || !consoleLive || placed.channel) return undefined;
  // Only the console answers: ADR-0055, decision 9, and ADR-0057 for `answerIn: 'console'`.
  if (liveChat.wholeConversation) {
    return app.liveChannel
      ? `[askdare] Bot "${bot.id}" turns handoff.live.wholeConversation on, which needs the liveChannel, but handoff.live.answerIn is 'console'. The admin console reads the whole conversation itself.`
      : `[askdare] Bot "${bot.id}" turns handoff.live.wholeConversation on, which needs a liveChannel. The admin console reads the whole conversation itself.`;
  }
  const { notice } = consoleLiveFor(consoleLive, placed, app.onHandoff);
  // With a channel in the app, answering there too is another way out.
  const orBoth = app.liveChannel ? " Or set handoff.live.answerIn to 'both'." : '';
  // The console can't show contact details: askdare stores no form values (ADR-0031).
  if (bot.handoff?.form && !notice) {
    return `[askdare] Bot "${bot.id}" asks for contact details in a handoff form, but only the admin console answers its live chats, and nothing would receive them. Pass onHandoff, such as emailHandoff(), and leave admin.console.live.notify unset, or set admin.console.live.notify to a function.${orBoth}`;
  }
  const message = bot.handoff?.unavailable?.form;
  if (message && !app.onLead && !app.onHandoff && !notice) {
    return `[askdare] Bot "${bot.id}" takes a message in the form "${message.name}" while nobody is available, but nothing would receive it. Pass onLead or onHandoff, or set admin.console.live.notify.${orBoth}`;
  }
  return undefined;
}

/** The notice and `offer` of `admin.console.live` for one bot. Internal. */
export interface ConsoleLiveForBot {
  readonly notice: HandoffTransport | undefined;
  readonly offer: 'always' | 'open';
}

/**
 * The notice and `offer` for a bot answered in `place` (ADR-0057). Where the channel answers, no
 * notice unless `notify` is a function, and `'always'`, since its thread tells the team. Where it
 * doesn't, the defaults of an app without a channel: `notify`, else `onHandoff`, and `'always'`
 * with a notice, else `'open'`. An explicit `notify` or `offer` applies to every bot.
 */
export function consoleLiveFor(
  options: ResolvedConsoleLive,
  place: LivePlace,
  onHandoff: HandoffTransport | undefined,
): ConsoleLiveForBot {
  const notify = options.notifyOption;
  const notice = notify === false ? undefined : (notify ?? (place.channel ? undefined : onHandoff));
  return { notice, offer: options.offerOption ?? (place.channel || notice ? 'always' : 'open') };
}

const OPTIONS: readonly string[] = [
  'role',
  'notify',
  'url',
  'offer',
  'checkSeconds',
  'sessionHours',
  'onAction',
  'settings',
];
const ROLES: readonly ResolvedConsoleLive['role'][] = ['reviewer', 'developer', 'owner'];
/** Every live chat setting the console can change, in the order the console shows them. */
export const LIVE_SETTINGS: readonly ChatConsoleLiveSetting[] = [
  'enabled',
  'answerIn',
  'waitMinutes',
  'idleMinutes',
  'names',
  'message',
];
const SETTINGS_OPTIONS: readonly string[] = ['role', 'fields'];

/** Checks `admin.console.live.settings` and gives it its defaults. */
function resolveSettings(
  value: unknown,
  fail: (option: string, rule: string) => never,
): ResolvedConsoleLiveSettings | undefined {
  if (value === undefined || value === false) return undefined;
  if (value !== true && (typeof value !== 'object' || value === null || Array.isArray(value))) {
    fail('settings', 'must be true, false or an object of options.');
  }
  const given = (value === true ? {} : value) as Readonly<Record<string, unknown>>;
  for (const key of Object.keys(given)) {
    if (!SETTINGS_OPTIONS.includes(key)) {
      fail(`settings.${key}`, `is not an option. The options are ${SETTINGS_OPTIONS.join(', ')}.`);
    }
  }
  // Only `undefined` means unset, as for the options above.
  const role = given['role'] === undefined ? 'owner' : given['role'];
  if (!ROLES.includes(role as ResolvedConsoleLiveSettings['role'])) {
    fail('settings.role', "must be 'reviewer', 'developer' or 'owner'.");
  }
  const fields = given['fields'] === undefined ? LIVE_SETTINGS : given['fields'];
  if (
    !Array.isArray(fields) ||
    fields.length === 0 ||
    fields.some((field) => !LIVE_SETTINGS.includes(field)) ||
    new Set(fields).size !== fields.length
  ) {
    fail(
      'settings.fields',
      `must be a non-empty list of ${LIVE_SETTINGS.join(', ')}, each at most once.`,
    );
  }
  return {
    role: role as ResolvedConsoleLiveSettings['role'],
    fields: Object.freeze([...(fields as ChatConsoleLiveSetting[])]),
  };
}
const MINUTE = 60_000;
/** Entries one call of `overdue` reads again at most. */
const MAX_OVERDUE = 5;
/** The order an entry's state moves in, and never back. */
const STATES: readonly AdminLiveChat['state'][] = ['waiting', 'live', 'missed'];

const wholeIn = (value: unknown, min: number, max: number): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max;

/**
 * Checks `admin.console.live` and gives it its defaults, when the route loads. `true` takes every
 * default, and `false` or nothing turns it off. A value out of range or of the wrong type, and an
 * unknown key, throw a `TypeError` that names the option.
 */
export function resolveConsoleLive(
  value: unknown,
  app: { readonly onHandoff?: HandoffTransport | undefined; readonly liveChannel: boolean },
): ResolvedConsoleLive | undefined {
  if (value === undefined || value === false) return undefined;
  const fail = (option: string, rule: string): never => {
    throw new TypeError(`[askdare] admin.console.live${option === '' ? '' : `.${option}`} ${rule}`);
  };
  if (value !== true && (typeof value !== 'object' || value === null || Array.isArray(value))) {
    fail('', 'must be true, false or an object of options.');
  }
  const given = (value === true ? {} : value) as Readonly<Record<string, unknown>>;
  for (const key of Object.keys(given)) {
    if (!OPTIONS.includes(key)) {
      fail(key, `is not an option. The options are ${OPTIONS.join(', ')}.`);
    }
  }
  // Only `undefined` means unset: `null` is a value of the wrong type.
  const pick = (key: string, unset?: unknown): unknown => {
    const option = Object.hasOwn(given, key) ? given[key] : undefined;
    return option === undefined ? unset : option;
  };
  const role = pick('role', 'reviewer');
  if (!ROLES.includes(role as ResolvedConsoleLive['role'])) {
    fail('role', "must be 'reviewer', 'developer' or 'owner'.");
  }
  const notify = pick('notify');
  if (notify !== undefined && notify !== false && typeof notify !== 'function') {
    fail('notify', 'must be a function, such as emailHandoff(), or false.');
  }
  const url = pick('url');
  if (url !== undefined && !isConsoleUrl(url)) {
    fail(
      'url',
      'must be an https: URL with a host, at most 2,048 characters, with no whitespace and no user name or password.',
    );
  }
  const offer = pick('offer');
  if (offer !== undefined && offer !== 'always' && offer !== 'open') {
    fail('offer', "must be 'always' or 'open'.");
  }
  const checkSeconds = pick('checkSeconds', 5);
  if (!wholeIn(checkSeconds, 3, 15)) fail('checkSeconds', 'must be a whole number from 3 to 15.');
  const sessionHours = pick('sessionHours', 8);
  if (sessionHours !== false && !wholeIn(sessionHours, 1, 24)) {
    fail('sessionHours', 'must be a whole number from 1 to 24, or false.');
  }
  const onAction = pick('onAction');
  if (onAction !== undefined && typeof onAction !== 'function') {
    fail('onAction', 'must be a function.');
  }
  const settings = resolveSettings(pick('settings'), fail);
  const notice =
    notify === false
      ? undefined
      : notify === undefined
        ? app.liveChannel
          ? undefined
          : app.onHandoff
        : (notify as HandoffTransport);
  return {
    role: role as ResolvedConsoleLive['role'],
    notice,
    url: url as string | undefined,
    // Without a channel and a notice, only an open console hears of a chat.
    offer:
      (offer as ResolvedConsoleLive['offer'] | undefined) ??
      (app.liveChannel || notice ? 'always' : 'open'),
    checkSeconds: checkSeconds as number,
    sessionHours: sessionHours as number | false,
    onAction: onAction as ResolvedConsoleLive['onAction'],
    notifyOption: notify as ResolvedConsoleLive['notifyOption'],
    offerOption: offer as ResolvedConsoleLive['offerOption'],
    settings,
  };
}

/** `url`: an `https:` link as a handoff link must be, which a mail client can show as it is. */
function isConsoleUrl(value: unknown): value is string {
  return isHandoffLinkUrl(value) && new URL(value).protocol === 'https:';
}

/** Starts the target of every chat only the admin console answers. */
export const CONSOLE_TARGET_PREFIX = 'console:';

/** A new chat's target for the admin console: `console:` and 32 random lowercase hex characters. */
export function consoleTarget(): string {
  return `${CONSOLE_TARGET_PREFIX}${crypto.randomUUID().replaceAll('-', '')}`;
}

/** What live chats and handoffs need of `admin.console.live`. Internal. */
export interface LiveConsole {
  readonly options: ResolvedConsoleLive;
  /** The list's writes, through the admin writer: guarded, bounded and never thrown. */
  readonly list: Pick<AdminWriter, 'putLiveChat' | 'removeLiveChat'>;
  /**
   * Whether someone takes chats for the bot now, within two seconds. False when the store can't
   * say, which `onError` hears.
   */
  readonly attended: (bot: Bot) => Promise<boolean>;
}

export function liveConsole(
  options: ResolvedConsoleLive,
  writer: AdminWriter,
  chats: AdminLiveChats,
  onError: (error: AskdareError) => void,
): LiveConsole {
  return {
    options,
    list: writer,
    attended: async (bot) => {
      const controller = new AbortController();
      const answer = await settleWithin(AVAILABILITY_TIMEOUT_MS, () =>
        chats.desk(bot.id, controller.signal),
      );
      controller.abort();
      if (answer.ok) return answer.value.attended === true;
      onError(
        new AskdareError('internal_error', {
          message: `The admin store could not say who takes live chats: ${hookError(answer.error)}.`,
        }),
      );
      return false;
    },
  };
}

/** What the admin console's API gets with `admin.console.live` (ADR-0055). Internal. */
export interface ConsoleLive {
  readonly options: ResolvedConsoleLive;
  readonly chats: AdminLiveChats;
  /**
   * The IDs of the bots with `handoff.live`. The chats of a bot with `answerIn: 'channel'` stay off
   * the list, and `reply` and `end` refuse them (ADR-0057).
   */
  readonly bots: readonly string[];
  readonly reply: LiveChats['reply'];
  readonly end: LiveChats['endChat'];
  /** A conversation nobody asked about, joined from its review (ADR-0055, decision 8). */
  readonly join: LiveChats['join'];
  readonly canJoin: LiveChats['canJoin'];
  /** The live state of a conversation, timeouts applied, for the review's Join chat. */
  readonly status: LiveChats['status'];
  /**
   * Reads again at most five of `entries` that are past their timeout, which notes it and tells
   * the channel once, and corrects them in the list: removed when the chat ended, was deleted or
   * is another chat, `missed` when it was missed. Resolves to `entries` with the corrections.
   * Only `signal` bounds the reads, so it needs a deadline.
   */
  overdue(
    entries: readonly AdminLiveChat[],
    signal: AbortSignal,
  ): Promise<readonly AdminLiveChat[]>;
}

/** `ConsoleLive.overdue`, for j3's poll of the list. */
export function overdueChats(dependencies: {
  readonly live: Pick<LiveChats, 'read'>;
  readonly conversations: Pick<ConversationStore, 'info'>;
  readonly bots: ReadonlyMap<string, Bot>;
  readonly list: LiveConsole['list'];
  readonly onError: (error: AskdareError) => void;
  /** A bot's effective timeouts (ADR-0057), read on every call. Default: the code's. */
  readonly timeouts?:
    | ((bot: Bot) => { readonly waitMinutes: number; readonly idleMinutes: number })
    | undefined;
  /** Clock in ms, for tests. */
  readonly now?: (() => number) | undefined;
}): ConsoleLive['overdue'] {
  const { live, conversations, bots, list } = dependencies;
  const now = dependencies.now ?? Date.now;
  const timeoutsOf = (bot: Bot) =>
    dependencies.timeouts && bot.handoff?.live ? dependencies.timeouts(bot) : bot.handoff?.live;

  /** The entry as the conversation's notes have it now. Undefined once it is off the list. */
  const correct = async (
    bot: Bot,
    entry: AdminLiveChat,
    signal: AbortSignal,
  ): Promise<AdminLiveChat | undefined> => {
    const { conversationId, target } = entry;
    const info = await conversations.info(conversationId, signal);
    if (!info || info.botId !== bot.id) {
      await list.removeLiveChat(conversationId, target);
      return undefined;
    }
    // `status`'s read, with the activity it found.
    const { found, status } = await live.read(bot, conversationId, { messages: false, signal });
    // Out of reach, a chat may be going on: the entry stays as it is.
    if (status.unknown) return entry;
    const { record } = status;
    if (!record || record.target !== target || record.state === 'ended') {
      await list.removeLiveChat(conversationId, target);
      return undefined;
    }
    const state =
      STATES.indexOf(record.state) > STATES.indexOf(entry.state) ? record.state : entry.state;
    const next: AdminLiveChat = {
      ...entry,
      state: state as AdminLiveChat['state'],
      activityAt: Math.max(entry.activityAt, found.activity),
    };
    await list.putLiveChat(next);
    return next;
  };

  return async (entries, signal) => {
    const time = now();
    const due = entries
      .filter((entry) => {
        const bot = bots.get(entry.bot);
        const settings = bot && timeoutsOf(bot);
        if (!settings) return false;
        if (entry.state === 'waiting') {
          return time - entry.openedAt >= settings.waitMinutes * MINUTE;
        }
        return entry.state === 'live' && time - entry.activityAt >= settings.idleMinutes * MINUTE;
      })
      .slice(0, MAX_OVERDUE);
    const corrected = new Map<AdminLiveChat, AdminLiveChat | undefined>();
    await Promise.all(
      due.map(async (entry) => {
        const bot = bots.get(entry.bot);
        if (!bot) return;
        try {
          corrected.set(entry, await correct(bot, entry, signal));
        } catch (error) {
          dependencies.onError(
            new AskdareError('internal_error', {
              message: `A live chat on the console's list could not be read: ${hookError(error)}.`,
            }),
          );
        }
      }),
    );
    return entries.flatMap((entry) => {
      if (!corrected.has(entry)) return [entry];
      const next = corrected.get(entry);
      return next ? [next] : [];
    });
  };
}

/**
 * The warnings of `admin.console.live` (ADR-0055), for the log at startup and `askdare doctor`: no
 * bot whose live chats the console answers, or an `allow` with nobody who may answer one. Without
 * `allow`, `ADMIN_SECRET` signs in as an owner, who may. A malformed `allow` stays the console's
 * error on its first request.
 */
export function consoleLiveWarnings(
  bots: readonly Bot[],
  allow: AdminAllow | undefined,
  role: ResolvedConsoleLive['role'],
  places: LivePlaces,
): DoctorCheck[] {
  if (!bots.some((bot) => bot.handoff?.live)) {
    return [
      {
        status: 'warn',
        title:
          'admin.console.live is on, but no bot has handoff.live, so the console has no chat to answer.',
        fix: 'Set handoff.live on the bots whose visitors may talk to your team, or leave admin.console.live out.',
      },
    ];
  }
  const live = bots.filter((bot) => places(bot)?.console).map((bot) => bot.id);
  if (live.length === 0) {
    return [
      {
        status: 'warn',
        title:
          "admin.console.live is on, but every bot with handoff.live sets handoff.live.answerIn to 'channel', so the console has no chat to answer.",
        fix: "Set handoff.live.answerIn to 'both' or 'console' on the bots whose chats the console should answer, or leave admin.console.live out.",
      },
    ];
  }
  if (allow === undefined) return [];
  let users: ReadonlyMap<string, AdminAccess>;
  try {
    users = readAllow(
      allow,
      bots.map((bot) => bot.id),
    ).users;
  } catch {
    return [];
  }
  const answers = [...users.values()].some(
    (access) =>
      hasRole(access.role, role) &&
      (access.bots === undefined || access.bots.some((bot) => live.includes(bot))),
  );
  if (answers) return [];
  return [
    {
      status: 'warn',
      title: `admin.console.live is on, but no user in admin.console.allow has the role of admin.console.live.role ("${role}") or a higher one on a bot whose live chats the console answers.`,
      fix: 'Give someone that role on such a bot in admin.console.allow, or lower admin.console.live.role.',
    },
  ];
}
