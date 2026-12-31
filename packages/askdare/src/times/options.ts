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

/** `MessageTimes`, checked and with every field set. Internal. */
export interface ResolvedTimes {
  readonly show: 'live' | 'all' | false;
  readonly messages: 'group' | 'each' | 'hover' | false;
  readonly days: boolean;
  readonly groupMinutes: number;
  readonly clock: 'auto' | '12h' | '24h';
}

const OPTIONS: readonly string[] = ['show', 'messages', 'days', 'groupMinutes', 'clock'];
const SHOW: readonly unknown[] = [true, false, 'live', 'all'];
const MESSAGES: readonly unknown[] = ['group', 'each', 'hover', false];
const CLOCKS: readonly unknown[] = ['auto', '12h', '24h'];

/**
 * Checks a times option and gives it its defaults: `show` as given, one time per group of five
 * minutes, day separators and the reader's clock. A value of the wrong type, out of range, or an
 * unknown key throws a `TypeError` that names `option`.
 */
export function resolveTimes(value: unknown, option: string, show: 'live' | 'all'): ResolvedTimes {
  const fail = (key: string, rule: string): never => {
    throw new TypeError(`[askdare] ${option}${key === '' ? '' : `.${key}`} ${rule}`);
  };
  const given: Readonly<Record<string, unknown>> =
    value === undefined
      ? {}
      : typeof value === 'object' && value !== null && !Array.isArray(value)
        ? (value as Readonly<Record<string, unknown>>)
        : SHOW.includes(value)
          ? { show: value }
          : fail('', "must be true, false, 'live', 'all' or an object of options.");
  for (const key of Object.keys(given)) {
    if (!OPTIONS.includes(key)) {
      fail(key, `is not an option. The options are ${OPTIONS.join(', ')}.`);
    }
  }
  // Only `undefined` means unset: `null` is a value of the wrong type.
  const pick = (key: string, unset: unknown): unknown => {
    const picked = Object.hasOwn(given, key) ? given[key] : undefined;
    return picked === undefined ? unset : picked;
  };
  const where = pick('show', show);
  if (!SHOW.includes(where)) fail('show', "must be true, false, 'live' or 'all'.");
  const messages = pick('messages', 'group');
  if (!MESSAGES.includes(messages)) fail('messages', "must be 'group', 'each', 'hover' or false.");
  const days = pick('days', true);
  if (typeof days !== 'boolean') fail('days', 'must be true or false.');
  const groupMinutes = pick('groupMinutes', 5);
  if (
    typeof groupMinutes !== 'number' ||
    !Number.isInteger(groupMinutes) ||
    groupMinutes < 1 ||
    groupMinutes > 60
  ) {
    fail('groupMinutes', 'must be a whole number from 1 to 60.');
  }
  const clock = pick('clock', 'auto');
  if (!CLOCKS.includes(clock)) fail('clock', "must be 'auto', '12h' or '24h'.");
  return {
    show: where === true ? 'all' : (where as ResolvedTimes['show']),
    messages: messages as ResolvedTimes['messages'],
    days: days as boolean,
    groupMinutes: groupMinutes as number,
    clock: clock as ResolvedTimes['clock'],
  };
}
