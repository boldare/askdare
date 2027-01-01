/**
 * Each bot's live chat settings as they apply now (ADR-0057, decisions 2 and 3): the code's values,
 * with the console's stored ones laid over them where they pass the same checks. Every reader asks
 * `of`, which answers from the last read. Nothing here logs a value: a failure names the bot and the
 * field, or the error's class name.
 */
import type { AdminLiveSettings, AdminLiveSettingsRecord } from '../admin/port';
import { type Bot, type HandoffUnavailable, handoffMessageProblem } from '../bot/define-bot';
import { AskdareError } from '../errors';
import { type FormText, normalizeFormText } from '../forms/form-text';
import { AVAILABILITY_TIMEOUT_MS, settleWithin } from './availability';
import {
  type ChatConsoleLiveSetting,
  LIVE_SETTINGS,
  type LivePlace,
  type PlaceSetup,
  placeProblem,
  type ResolvedConsoleLiveSettings,
} from './console-live';
import { hookError } from './stream-turn';

/** How often an instance reads the settings at most, as ADR-0040's list of bots. */
export const LIVE_SETTINGS_FRESH_MS = 30_000;
/** Bots one `AdminLiveSettings.get` may ask for. */
const CHUNK = 100;

/**
 * The stored records of `bots`, any number of them, in calls of at most 100 bots, since a store
 * refuses more. Internal.
 */
export async function readLiveSettings(
  store: AdminLiveSettings,
  bots: readonly string[],
  signal: AbortSignal,
): Promise<readonly AdminLiveSettingsRecord[]> {
  const chunks: string[][] = [];
  for (let start = 0; start < bots.length; start += CHUNK) {
    chunks.push(bots.slice(start, start + CHUNK));
  }
  return (await Promise.all(chunks.map((chunk) => store.get(chunk, signal)))).flat();
}

/** A bot's live chat settings as they apply now. Internal. */
export interface EffectiveLiveSettings {
  /** False while the console has paused the bot's live chat. */
  readonly enabled: boolean;
  readonly answerIn: LivePlace['answerIn'];
  readonly waitMinutes: number;
  readonly idleMinutes: number;
  readonly names: boolean;
  /** `handoff.unavailable.message`, or the console's words. Undefined without either. */
  readonly message: HandoffUnavailable['message'] | undefined;
}

/** What `createLiveSettings` gives every reader. Internal. */
export interface LiveSettings {
  /** The bot's settings from the last read: the code's before one, and without `settings`. */
  of(bot: Bot): EffectiveLiveSettings;
  /**
   * Reads the store when no read has run yet or the last one started 30 seconds ago or more.
   * Callers at the same time share one read. Waits at most two seconds and never rejects.
   */
  refresh(): Promise<void>;
  /** Puts a record this instance just saved into its values, with no read. */
  apply(record: AdminLiveSettingsRecord): void;
}

/** What the console's API gets with `admin.console.live.settings` (ADR-0057). Internal. */
export interface ConsoleLiveSettings {
  readonly options: ResolvedConsoleLiveSettings;
  readonly store: AdminLiveSettings;
  readonly setup: PlaceSetup;
  /** Puts a record the console just saved into this instance's values. */
  readonly apply: (record: AdminLiveSettingsRecord) => void;
}

/** The code's values for a bot. Internal. */
export function codeLiveSettings(bot: Bot): EffectiveLiveSettings {
  const live = bot.handoff?.live;
  return {
    enabled: true,
    answerIn: live?.answerIn ?? 'both',
    waitMinutes: live?.waitMinutes ?? 0,
    idleMinutes: live?.idleMinutes ?? 0,
    names: live?.names === true,
    message: bot.handoff?.unavailable?.message,
  };
}

const ANSWER_IN: readonly LivePlace['answerIn'][] = ['both', 'channel', 'console'];

/** The places the code sets up for a bot (ADR-0057): those `placeProblem` finds nothing wrong with. */
export function allowedPlaces(bot: Bot, setup: PlaceSetup): readonly LivePlace['answerIn'][] {
  return ANSWER_IN.filter((place) => placeProblem(bot, place, setup) === undefined);
}

const wholeIn = (value: unknown, min: number, max: number): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max;

/**
 * Why `value` can't be the bot's `field`, as a rule that never quotes the value, or undefined. The
 * checks of the code's options: `waitMinutes` 1 to 120, `idleMinutes` 1 to 240, `answerIn` a place
 * the code sets up, and `message` a `handoff.unavailable.message` of a bot that sets
 * `handoff.unavailable`.
 */
export function liveSettingProblem(
  bot: Bot,
  field: ChatConsoleLiveSetting,
  value: unknown,
  setup: PlaceSetup,
): string | undefined {
  switch (field) {
    case 'enabled':
    case 'names':
      return typeof value === 'boolean' ? undefined : 'must be true or false';
    case 'waitMinutes':
      return wholeIn(value, 1, 120) ? undefined : 'must be a whole number from 1 to 120';
    case 'idleMinutes':
      return wholeIn(value, 1, 240) ? undefined : 'must be a whole number from 1 to 240';
    case 'answerIn': {
      const allowed = allowedPlaces(bot, setup);
      return allowed.some((place) => place === value)
        ? undefined
        : `must be one of the places the code sets up: ${allowed.join(', ')}`;
    }
    case 'message':
      if (!bot.handoff?.unavailable) return 'needs handoff.unavailable on the bot';
      return handoffMessageProblem(value);
  }
}

/** A stored value of a field that passed its check, in the form the code's option takes. */
function stored(field: ChatConsoleLiveSetting, value: unknown): unknown {
  return field === 'message' ? normalizeFormText(value as FormText) : value;
}

/**
 * The bot's settings with a record laid over the code's (ADR-0057). A field counts only when it
 * is in `fields`, has a value, and the value passes its check. `invalid` hears each known field in
 * `fields` whose value fails. Unknown fields, written by a newer version, are left out silently.
 */
export function overlayLiveSettings(
  bot: Bot,
  record: AdminLiveSettingsRecord | undefined,
  fields: readonly ChatConsoleLiveSetting[],
  setup: PlaceSetup,
  invalid?: (field: ChatConsoleLiveSetting) => void,
): EffectiveLiveSettings {
  const code = codeLiveSettings(bot);
  if (!record || !bot.handoff?.live) return code;
  const effective: Record<string, unknown> = { ...code };
  for (const field of fields) {
    const entry = Object.hasOwn(record.fields, field) ? record.fields[field] : undefined;
    if (!entry || !Object.hasOwn(entry, 'value')) continue;
    if (liveSettingProblem(bot, field, entry.value, setup) === undefined) {
      effective[field] = stored(field, entry.value);
    } else {
      invalid?.(field);
    }
  }
  return effective as unknown as EffectiveLiveSettings;
}

/**
 * The effective live chat settings of every bot. Without `options` or a store, `of` gives the
 * code's values and the store is never read.
 */
export function createLiveSettings(config: {
  readonly bots: readonly Bot[];
  readonly store: AdminLiveSettings | undefined;
  readonly options: ResolvedConsoleLiveSettings | undefined;
  readonly setup: PlaceSetup;
  readonly onError: (error: AskdareError) => void;
  /** Clock in ms, for tests. */
  readonly now?: (() => number) | undefined;
}): LiveSettings {
  const { store, options, setup, onError } = config;
  const now = config.now ?? (() => Date.now());
  const fields = options?.fields ?? LIVE_SETTINGS;
  const bots = config.bots.filter((bot) => bot.handoff?.live);
  const byId = new Map(bots.map((bot) => [bot.id, bot]));
  const records = new Map<string, AdminLiveSettingsRecord>();
  const effective = new Map<string, EffectiveLiveSettings>();
  let startedAt: number | undefined;
  let running: Promise<void> | undefined;

  /** Lays a record over the bot's code values. Records only move forward, by version. */
  const take = (record: AdminLiveSettingsRecord): void => {
    const bot = byId.get(record.bot);
    if (!bot) return;
    const known = records.get(record.bot);
    if (known && known.version > record.version) return;
    records.set(record.bot, record);
    effective.set(
      bot.id,
      overlayLiveSettings(bot, record, fields, setup, (field) => {
        onError(
          new AskdareError('internal_error', {
            message: `The live chat setting "${field}" of bot "${bot.id}" that the admin console saved no longer passes its check, so the code's value applies.`,
          }),
        );
      }),
    );
  };

  const read = async (live: AdminLiveSettings): Promise<void> => {
    const controller = new AbortController();
    const ids = bots.map((bot) => bot.id);
    const answer = await settleWithin(AVAILABILITY_TIMEOUT_MS, () =>
      readLiveSettings(live, ids, controller.signal),
    );
    controller.abort();
    const failed = (error: unknown): void => {
      onError(
        new AskdareError('internal_error', {
          message: `The admin store could not read the live chat settings: ${hookError(error)}.`,
        }),
      );
    };
    if (!answer.ok) {
      failed(answer.error);
      return;
    }
    // A record a store mangled is skipped: the others still apply.
    for (const record of answer.value) {
      try {
        take(record);
      } catch (error) {
        failed(error);
      }
    }
  };

  return {
    of: (bot) => effective.get(bot.id) ?? codeLiveSettings(bot),

    refresh() {
      if (!options || !store || bots.length === 0) return Promise.resolve();
      if (running) return running;
      const time = now();
      if (startedAt !== undefined && time - startedAt < LIVE_SETTINGS_FRESH_MS) {
        return Promise.resolve();
      }
      // A failed read counts too, so a store that is down is asked twice a minute at most.
      startedAt = time;
      running = read(store).finally(() => {
        running = undefined;
      });
      return running;
    },

    apply(record) {
      if (options && store) take(record);
    },
  };
}
