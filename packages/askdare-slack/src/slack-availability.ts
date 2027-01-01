import type { HandoffAvailabilityContext } from '@boldare/askdare';
import { type CallContext, slackCall } from './api';
import { Bounded } from './bounded';
import { parseToken } from './credential';
import { USER } from './member-id';
import { SlackChannelError } from './slack-error';

export interface SlackAvailabilityOptions {
  /** The app's bot token (`xoxb-…`), from your app's environment. `slackLiveChannel`'s works. */
  readonly token: string;
  /**
   * The people who answer chats: 1 to 20 Slack member IDs such as `U0123ABCD`, or a function of
   * the bot's ID that returns them. The bot counts as available while one of them is active.
   */
  readonly people: readonly string[] | ((bot: string) => readonly string[]);
  /**
   * `'unavailable'` doesn't count a person inside their notification schedule, read with
   * `dnd.info` (the `dnd:read` scope). Default `'ignore'`.
   */
  readonly doNotDisturb?: 'ignore' | 'unavailable' | undefined;
  /**
   * The answer when nobody is known to be active and Slack failed or was too slow. Default
   * `'unavailable'`.
   */
  readonly whenUnknown?: 'unavailable' | 'available' | undefined;
  /** How long each person's answer is kept, 10 to 600 seconds. Default 60. */
  readonly cacheSeconds?: number | undefined;
}

/** How long a check may take. Tests pass a smaller value. */
export interface SlackAvailabilityTimings {
  /** One check, all its calls included, within core's two seconds. */
  readonly budgetMs: number;
}

type Method = 'users.getPresence' | 'dnd.info';
type Presence = 'active' | 'away';
/** A person's notification schedule, in Unix seconds. */
interface Dnd {
  readonly enabled: boolean;
  readonly start: number;
  readonly end: number;
  readonly snoozeEnd: number | undefined;
}
type Answer = Presence | Dnd;
/** A missing answer is `null`, a failed call `undefined`, and a Do Not Disturb left unasked `false`. */
type Known<T> = T | null | undefined;
type Verdict = 'counts' | 'not' | 'unknown';

const TIMINGS: SlackAvailabilityTimings = { budgetMs: 1500 };
const PREFIX = '[askdare] slackAvailability:';
const MAX_PEOPLE = 20;
/** Answers an instance keeps, by method and person. */
const MAX_CACHED = 1000;
const SCOPES: Readonly<Record<Method, string>> = {
  'users.getPresence': 'users:read',
  'dnd.info': 'dnd:read',
};

type Json = Readonly<Record<string, unknown>>;

const finite = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value);
const isPresence = (value: Answer | null | undefined): value is Presence =>
  typeof value === 'string';
const isDnd = (value: Answer | null | undefined): value is Dnd =>
  typeof value === 'object' && value !== null;

function parsePresence(answer: Json): Presence | undefined {
  const presence = answer['presence'];
  return presence === 'active' || presence === 'away' ? presence : undefined;
}

function parseDnd(answer: Json): Dnd | undefined {
  const enabled = answer['dnd_enabled'];
  if (typeof enabled !== 'boolean') return undefined;
  const start = answer['next_dnd_start_ts'];
  const end = answer['next_dnd_end_ts'];
  if (enabled && !(finite(start) && finite(end))) return undefined;
  // Slack sends `snooze_*` only for the token's own user: a guard, not something to rely on.
  const snoozeEnd = answer['snooze_endtime'];
  return {
    enabled,
    start: finite(start) ? start : 0,
    end: finite(end) ? end : 0,
    snoozeEnd: answer['snooze_enabled'] === true && finite(snoozeEnd) ? snoozeEnd : undefined,
  };
}

/**
 * Inside the schedule at `nowMs`. Slack doesn't document which form an ongoing window takes: a
 * start in the past, or the next end before the next start. Both count.
 */
function inDnd(dnd: Dnd, nowMs: number): boolean {
  const now = nowMs / 1000;
  if (dnd.snoozeEnd !== undefined && now < dnd.snoozeEnd) return true;
  return dnd.enabled && now < dnd.end && (dnd.start <= now || dnd.end < dnd.start);
}

/** What the answers so far say of one person, or undefined while one that matters is missing. */
function verdictOf(
  presence: Known<Presence>,
  dnd: Known<Dnd> | false,
  nowMs: number,
): Verdict | undefined {
  if (presence === 'away' || (dnd && inDnd(dnd, nowMs))) return 'not';
  if (presence === null || dnd === null) return undefined;
  if (presence === undefined || dnd === undefined) return 'unknown';
  return 'counts';
}

function parsePeople(value: unknown, returned: boolean): readonly string[] {
  if (!Array.isArray(value) || value.length < 1 || value.length > MAX_PEOPLE) {
    throw new TypeError(
      returned
        ? `${PREFIX} \`people\` returned no list of 1 to ${MAX_PEOPLE} Slack member IDs for the bot.`
        : `${PREFIX} \`people\` takes 1 to ${MAX_PEOPLE} Slack member IDs such as U0123ABCD, or a function of the bot's ID that returns them.`,
    );
  }
  for (const [index, entry] of value.entries()) {
    if (typeof entry !== 'string' || !USER.test(entry)) {
      throw new TypeError(
        `${PREFIX} \`people[${index}]\`${returned ? ', as returned for the bot,' : ''} is not a Slack member ID such as U0123ABCD.`,
      );
    }
  }
  return [...new Set<string>(value)];
}

function parseChoice<T extends string>(name: string, value: unknown, choices: readonly [T, T]): T {
  if (value === undefined) return choices[0];
  const found = choices.find((choice) => choice === value);
  if (found !== undefined) return found;
  throw new TypeError(`${PREFIX} \`${name}\` takes '${choices[0]}' or '${choices[1]}'.`);
}

function parseCacheSeconds(value: unknown): number {
  if (value === undefined) return 60;
  if (typeof value === 'number' && Number.isInteger(value) && value >= 10 && value <= 600) {
    return value;
  }
  throw new TypeError(`${PREFIX} \`cacheSeconds\` takes a whole number from 10 to 600.`);
}

/** `slackAvailability` with its timings as a parameter, for the tests. */
export function createSlackAvailability(
  options: SlackAvailabilityOptions,
  timings: SlackAvailabilityTimings,
): (context: HandoffAvailabilityContext) => Promise<boolean> {
  const token = parseToken(PREFIX, options.token);
  const peopleOption: unknown = options.people;
  const listed = typeof peopleOption === 'function' ? undefined : parsePeople(peopleOption, false);
  const doNotDisturb = parseChoice('doNotDisturb', options.doNotDisturb, ['ignore', 'unavailable']);
  const whenUnknown = parseChoice('whenUnknown', options.whenUnknown, ['unavailable', 'available']);
  const cacheMs = parseCacheSeconds(options.cacheSeconds) * 1000;
  const askDnd = doNotDisturb === 'unavailable';
  const fallback = whenUnknown === 'available';

  const cache = new Bounded<{ readonly at: number; readonly value: Answer }>(MAX_CACHED);
  /** Calls in flight, so checks at the same time share them. */
  const running = new Map<string, Promise<Answer | undefined>>();
  /** Slack's error codes already warned about, once per instance. */
  const warned = new Set<string>();

  /**
   * A refusal for good, such as `missing_scope`, makes every check answer by `whenUnknown`: say so
   * once per error code. The warning holds the method, Slack's error code and a hint, never the
   * token, a person or a bot.
   */
  function warnOnce(method: Method, error: SlackChannelError): void {
    const key = error.code ?? error.message;
    if (warned.has(key)) return;
    warned.add(key);
    let hint = '';
    if (error.code === 'missing_scope') {
      hint = askDnd
        ? ' users.getPresence needs the users:read scope, and dnd.info needs dnd:read.'
        : ` ${method} needs the ${SCOPES[method]} scope.`;
    } else if (error.code === 'user_not_found') {
      hint = ' Check the member IDs in `people`.';
    }
    console.warn(
      `${PREFIX} Slack's answers count as unknown until this is fixed, and whenUnknown decides when nobody is active: ${error.message}${hint}`,
    );
  }

  function cached(method: Method, user: string, nowMs: number): Answer | null {
    const entry = cache.get(`${method} ${user}`);
    return entry && nowMs - entry.at < cacheMs ? entry.value : null;
  }

  /** One call, or the one already in flight. Never rejects: a failure is `undefined`. */
  function ask(method: Method, user: string, call: CallContext): Promise<Answer | undefined> {
    const key = `${method} ${user}`;
    const shared = running.get(key);
    if (shared) return shared;
    const pending = slackCall(method, { user }, call)
      .then(
        (answer) => {
          const value = method === 'users.getPresence' ? parsePresence(answer) : parseDnd(answer);
          if (value !== undefined) cache.set(key, { at: Date.now(), value });
          return value;
        },
        (error: unknown) => {
          if (error instanceof SlackChannelError && !error.transient) warnOnce(method, error);
          return undefined;
        },
      )
      .finally(() => running.delete(key));
    running.set(key, pending);
    return pending;
  }

  const cachedPresence = (user: string, nowMs: number): Known<Presence> => {
    const value = cached('users.getPresence', user, nowMs);
    return isPresence(value) ? value : null;
  };
  const cachedDnd = (user: string, nowMs: number): Known<Dnd> | false => {
    if (!askDnd) return false;
    const value = cached('dnd.info', user, nowMs);
    return isDnd(value) ? value : null;
  };

  /** One person's verdict, from the cache and the calls still needed. */
  function person(user: string, nowMs: number, call: CallContext): Promise<Verdict> {
    let presence = cachedPresence(user, nowMs);
    let dnd = cachedDnd(user, nowMs);
    return new Promise((resolve) => {
      const settle = (): void => {
        const verdict = verdictOf(presence, dnd, nowMs);
        if (verdict !== undefined) resolve(verdict);
      };
      if (presence === null) {
        void ask('users.getPresence', user, call).then((value) => {
          presence = isPresence(value) ? value : undefined;
          settle();
        });
      }
      if (dnd === null) {
        void ask('dnd.info', user, call).then((value) => {
          dnd = isDnd(value) ? value : undefined;
          settle();
        });
      }
    });
  }

  return async ({ bot }) => {
    const people =
      listed ?? parsePeople((peopleOption as (bot: string) => readonly string[])(bot), true);
    const start = Date.now();
    const asked: string[] = [];
    for (const user of people) {
      const verdict = verdictOf(cachedPresence(user, start), cachedDnd(user, start), start);
      if (verdict === 'counts') return true;
      if (verdict === undefined) asked.push(user);
    }
    if (asked.length === 0) return false;

    const call: CallContext = {
      token,
      signal: undefined,
      deadline: start + timings.budgetMs,
      timeoutMs: timings.budgetMs,
      retry: false,
      minRetryMs: 0,
    };
    return new Promise<boolean>((resolve) => {
      let left = asked.length;
      let unknown = false;
      let done = false;
      const timer = setTimeout(() => finish(fallback), start + timings.budgetMs - Date.now());
      function finish(answer: boolean): void {
        if (done) return;
        done = true;
        clearTimeout(timer);
        resolve(answer);
      }
      for (const user of asked) {
        void person(user, start, call).then((verdict) => {
          if (verdict === 'counts') return finish(true);
          if (verdict === 'unknown') unknown = true;
          left -= 1;
          if (left === 0) finish(unknown ? fallback : false);
        });
      }
    });
  };
}

/**
 * Live chat only while people you choose are active in Slack, for a bot's `handoff.available`.
 * It asks Slack's `users.getPresence` for each person (the `users:read` scope) and answers within
 * 1.5 seconds. It logs only a setup mistake, once per Slack error code, with no token or ID.
 */
export function slackAvailability(
  options: SlackAvailabilityOptions,
): (context: HandoffAvailabilityContext) => Promise<boolean> {
  return createSlackAvailability(options, TIMINGS);
}
