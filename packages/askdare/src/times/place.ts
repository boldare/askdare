import { calendarDay } from './calendar-day';
import type { ResolvedTimes } from './options';

/** A message as the placement of times reads it. */
export interface TimedMessage {
  /** When it was written, in epoch milliseconds. Without it, the message gets no time. */
  readonly at?: number | undefined;
  /** Who wrote it, as a key: messages of one key group together, such as `person:Anna`. */
  readonly author: string;
  /** True when the message is certainly in a live chat. */
  readonly live?: boolean | undefined;
  /** What happened in a live chat right after it, as `HistoryMessage.notices`. */
  readonly notices?:
    | readonly { readonly state: 'waiting' | 'live' | 'ended' | 'missed' }[]
    | undefined;
}

/** Where times go around one message. */
export interface TimePlace {
  /** With a day separator above the message: the instant whose day it names. */
  readonly day?: number | undefined;
  /** Whether a time goes under the message. */
  readonly time: boolean;
}

const MINUTE = 60_000;

/**
 * Where times and day separators go (ADR-0058, decision 2): one place per message, in order. A
 * group is the messages of one author on one day, each at most `groupMinutes` after its first.
 * A message without a time, one that `show` leaves out, or one with notices ends the group.
 * With `show: 'live'`, a message with notices still gets its day's separator, so the times of its
 * lines stand under their day.
 */
export function placeTimes(
  messages: readonly TimedMessage[],
  times: ResolvedTimes,
  clock: { readonly now: number; readonly timeZone?: string | undefined },
): TimePlace[] {
  const { timeZone } = clock;
  const days: (number | undefined)[] = [];
  /** Each message's day for the separators. */
  const dated: (number | undefined)[] = [];
  let chat = false;
  for (const message of messages) {
    const inChat = message.live === true || chat;
    const latest = message.notices?.at(-1)?.state;
    if (latest !== undefined) chat = latest === 'waiting' || latest === 'live';
    const day =
      message.at !== undefined && times.show !== false
        ? calendarDay(message.at, timeZone)
        : undefined;
    const shown = times.show === 'all' || inChat;
    days.push(shown ? day : undefined);
    dated.push(shown || latest !== undefined ? day : undefined);
  }
  const today = calendarDay(clock.now, timeZone);
  const separate = times.days && dated.some((day) => day !== undefined && day !== today);
  const last = new Set<number>();
  let group: { author: string; day: number; start: number } | undefined;
  let previousDay: number | undefined;
  const places = messages.map((message, index): TimePlace => {
    const day = days[index];
    const { at } = message;
    const separator = separate && dated[index] !== undefined && dated[index] !== previousDay;
    previousDay = dated[index] ?? previousDay;
    if (day === undefined || at === undefined) {
      if (index > 0) last.add(index - 1);
      group = undefined;
      return { time: false, ...(separator ? { day: at } : {}) };
    }
    if (
      !group ||
      group.author !== message.author ||
      group.day !== day ||
      at - group.start > times.groupMinutes * MINUTE
    ) {
      if (index > 0) last.add(index - 1);
      group = { author: message.author, day, start: at };
    }
    if (message.notices?.length) {
      last.add(index);
      group = undefined;
    }
    return {
      time: times.messages === 'each' || times.messages === 'hover',
      ...(separator ? { day: at } : {}),
    };
  });
  if (times.messages !== 'group') return places;
  last.add(messages.length - 1);
  return places.map((place, index) =>
    days[index] !== undefined && last.has(index) ? { ...place, time: true } : place,
  );
}
