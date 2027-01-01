/** Where and how message times show (ADR-0058). */
export interface MessageTimes {
  /**
   * Which messages get times and day separators: `'live'` for those of a live chat from the request
   * on, `'all'` or `true` for every message, `false` for none. A live chat's own lines keep theirs.
   */
  readonly show?: boolean | 'live' | 'all';
  /**
   * `'group'` for one time under the last message of a group, `'each'` for one under every message,
   * `'hover'` for every message's time shown only when it is pointed at, focused or tapped, `false`
   * for none. Default `'group'`.
   */
  readonly messages?: 'group' | 'each' | 'hover' | false;
  /** A separator above each day's first message, unless every message is from today. Default `true`. */
  readonly days?: boolean;
  /** How long after its first message a group's messages may come, in minutes, 1 to 60. Default 5. */
  readonly groupMinutes?: number;
  /** `'auto'` for the reader's language's clock, or `'12h'` or `'24h'`. Default `'auto'`. */
  readonly clock?: 'auto' | '12h' | '24h';
}

/**
 * `MessageTimes`, checked and with every field set. The chat gets it in its public configuration
 * (`ChatWidget.times`), and the console with its sign-in.
 */
export interface ResolvedTimes {
  readonly show: 'live' | 'all' | false;
  readonly messages: 'group' | 'each' | 'hover' | false;
  readonly days: boolean;
  readonly groupMinutes: number;
  readonly clock: 'auto' | '12h' | '24h';
}

/**
 * The chat's times when a bot sets none: on a live chat's messages, one per group of five minutes,
 * with day separators and the reader's clock. Browser code reads this, never `resolveTimes`, so the
 * checks stay out of the chat's bundles.
 */
export const CHAT_TIMES: ResolvedTimes = {
  show: 'live',
  messages: 'group',
  days: true,
  groupMinutes: 5,
  clock: 'auto',
};

/** What is wrong with a times option. */
export interface TimesProblem {
  /** The key, or `''` for the value as a whole. */
  readonly key: string;
  /** The rule the value breaks, without a final period. */
  readonly rule: string;
}

const OPTIONS: readonly string[] = ['show', 'messages', 'days', 'groupMinutes', 'clock'];
const SHOW: readonly unknown[] = [true, false, 'live', 'all'];
const MESSAGES: readonly unknown[] = ['group', 'each', 'hover', false];
const CLOCKS: readonly unknown[] = ['auto', '12h', '24h'];

/**
 * Checks a times option and gives it its defaults: `show` as given, one time per group of five
 * minutes, day separators and the reader's clock. A value of the wrong type, out of range, or an
 * unknown key gives its first problem instead.
 */
export function checkTimes(value: unknown, show: 'live' | 'all'): ResolvedTimes | TimesProblem {
  const given: Readonly<Record<string, unknown>> | undefined =
    value === undefined
      ? {}
      : typeof value === 'object' && value !== null && !Array.isArray(value)
        ? (value as Readonly<Record<string, unknown>>)
        : SHOW.includes(value)
          ? { show: value }
          : undefined;
  if (!given) {
    return { key: '', rule: "must be true, false, 'live', 'all' or an object of options" };
  }
  for (const key of Object.keys(given)) {
    if (!OPTIONS.includes(key)) {
      return { key, rule: `is not an option. The options are ${OPTIONS.join(', ')}` };
    }
  }
  // Only `undefined` means unset: `null` is a value of the wrong type.
  const pick = (key: string, unset: unknown): unknown => {
    const picked = Object.hasOwn(given, key) ? given[key] : undefined;
    return picked === undefined ? unset : picked;
  };
  const where = pick('show', show);
  if (!SHOW.includes(where)) return { key: 'show', rule: "must be true, false, 'live' or 'all'" };
  const messages = pick('messages', 'group');
  if (!MESSAGES.includes(messages)) {
    return { key: 'messages', rule: "must be 'group', 'each', 'hover' or false" };
  }
  const days = pick('days', true);
  if (typeof days !== 'boolean') return { key: 'days', rule: 'must be true or false' };
  const groupMinutes = pick('groupMinutes', 5);
  if (
    typeof groupMinutes !== 'number' ||
    !Number.isInteger(groupMinutes) ||
    groupMinutes < 1 ||
    groupMinutes > 60
  ) {
    return { key: 'groupMinutes', rule: 'must be a whole number from 1 to 60' };
  }
  const clock = pick('clock', 'auto');
  if (!CLOCKS.includes(clock)) return { key: 'clock', rule: "must be 'auto', '12h' or '24h'" };
  return {
    show: where === true ? 'all' : (where as ResolvedTimes['show']),
    messages: messages as ResolvedTimes['messages'],
    days: days as boolean,
    groupMinutes: groupMinutes as number,
    clock: clock as ResolvedTimes['clock'],
  };
}

/**
 * `checkTimes`, throwing a `TypeError` that names `option` and the key for a problem, such as
 * `[askdare] admin.console.times.days must be true or false.`
 */
export function resolveTimes(value: unknown, option: string, show: 'live' | 'all'): ResolvedTimes {
  const checked = checkTimes(value, show);
  if ('rule' in checked) {
    throw new TypeError(
      `[askdare] ${option}${checked.key === '' ? '' : `.${checked.key}`} ${checked.rule}.`,
    );
  }
  return checked;
}
