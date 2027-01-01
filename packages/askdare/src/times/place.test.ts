import { describe, expect, it } from 'vitest';
import { type ResolvedTimes, resolveTimes } from './options';
import { placeTimes, type TimedMessage } from './place';

const MINUTE = 60_000;
const NOW = Date.UTC(2026, 11, 31, 18);
const T = Date.UTC(2026, 11, 31, 14);
const YESTERDAY = Date.UTC(2026, 11, 30, 23, 58);
const ALL: ResolvedTimes = resolveTimes(undefined, 'times', 'all');
const clock = { now: NOW, timeZone: 'UTC' };

const visitor = (at?: number, extra: Partial<TimedMessage> = {}): TimedMessage => ({
  author: 'visitor',
  ...(at === undefined ? {} : { at }),
  ...extra,
});
const bot = (at?: number, extra: Partial<TimedMessage> = {}): TimedMessage => ({
  ...visitor(at, extra),
  author: 'bot',
});
const times = (messages: readonly TimedMessage[], options: ResolvedTimes = ALL): boolean[] =>
  placeTimes(messages, options, clock).map((place) => place.time);
const days = (
  messages: readonly TimedMessage[],
  options: ResolvedTimes = ALL,
  at: { readonly now: number; readonly timeZone?: string } = clock,
): (number | undefined)[] => placeTimes(messages, options, at).map((place) => place.day);

describe('placeTimes: groups', () => {
  it('puts one time under the last message of each author’s group', () => {
    expect(
      times([visitor(T), visitor(T + MINUTE), bot(T + 2 * MINUTE), bot(T + 3 * MINUTE)]),
    ).toEqual([false, true, false, true]);
  });

  it('splits by person, since each name is an author', () => {
    const anna = { author: 'person:Anna', at: T };
    const tom = { author: 'person:Tom', at: T + MINUTE };
    expect(times([anna, tom, { ...anna, at: T + 2 * MINUTE }])).toEqual([true, true, true]);
  });

  it('joins a message exactly groupMinutes after the first, and splits one a millisecond later', () => {
    const window = 5 * MINUTE;
    expect(times([visitor(T), visitor(T + 3 * MINUTE), visitor(T + window)])).toEqual([
      false,
      false,
      true,
    ]);
    expect(times([visitor(T), visitor(T + 3 * MINUTE), visitor(T + window + 1)])).toEqual([
      false,
      true,
      true,
    ]);
    const wide = resolveTimes({ groupMinutes: 10 }, 'times', 'all');
    expect(times([visitor(T), visitor(T + window + 1)], wide)).toEqual([false, true]);
  });

  it('splits at midnight', () => {
    expect(times([visitor(YESTERDAY), visitor(YESTERDAY + 3 * MINUTE)])).toEqual([true, true]);
  });

  it('ends a group at a message with notices, and at one without a time', () => {
    expect(times([visitor(T, { notices: [{ state: 'waiting' }] }), visitor(T + MINUTE)])).toEqual([
      true,
      true,
    ]);
    expect(times([visitor(T), visitor(), visitor(T + MINUTE)])).toEqual([true, false, true]);
  });
});

describe('placeTimes: messages', () => {
  const thread = [visitor(T), visitor(T + MINUTE), bot(), bot(T + 2 * MINUTE)];
  it.each([
    ['group', [false, true, false, true]],
    ['each', [true, true, false, true]],
    ['hover', [true, true, false, true]],
    [false, [false, false, false, false]],
  ] as const)('with %j', (messages, expected) => {
    expect(times(thread, resolveTimes({ messages }, 'times', 'all'))).toEqual(expected);
  });
});

describe('placeTimes: show', () => {
  // The visitor asks for a person, the bot answers while they wait, Anna joins and ends the chat.
  const thread: TimedMessage[] = [
    bot(T),
    visitor(T + MINUTE, { notices: [{ state: 'waiting' }] }),
    bot(T + 2 * MINUTE),
    { author: 'person:Anna', at: T + 3 * MINUTE, live: true },
    visitor(T + 4 * MINUTE, { live: true, notices: [{ state: 'ended' }] }),
    bot(T + 5 * MINUTE),
  ];

  it('gives every message with a time a place with all', () => {
    expect(times(thread)).toEqual([true, true, true, true, true, true]);
  });

  it('gives only a live chat’s messages a place with live', () => {
    const live = resolveTimes('live', 'times', 'all');
    expect(times(thread, live)).toEqual([false, false, true, true, true, false]);
    // A message the page knows is in a live chat, with no notice before it.
    expect(times([visitor(T, { live: true }), bot(T + MINUTE)], live)).toEqual([true, false]);
    // After `live`, the chat goes on until `ended` or `missed`.
    expect(
      times(
        [bot(T, { notices: [{ state: 'waiting' }, { state: 'live' }] }), bot(T + MINUTE)],
        live,
      ),
    ).toEqual([false, true]);
  });

  it('gives no message a place with false', () => {
    const off = resolveTimes(false, 'times', 'all');
    expect(times(thread, off)).toEqual([false, false, false, false, false, false]);
    expect(days([visitor(YESTERDAY), visitor(T)], off)).toEqual([undefined, undefined]);
  });

  it('puts day separators only above messages that take part', () => {
    const live = resolveTimes('live', 'times', 'all');
    const late = YESTERDAY + MINUTE;
    expect(
      days([bot(YESTERDAY), visitor(late, { live: true }), visitor(T, { live: true })], live),
    ).toEqual([undefined, late, T]);
    // Only the messages that take part decide whether all are from today.
    expect(days([bot(YESTERDAY), visitor(T, { live: true })], live)).toEqual([
      undefined,
      undefined,
    ]);
  });

  it('puts the separator above the message whose lines open a live chat, which gets no time', () => {
    const live = resolveTimes('live', 'times', 'all');
    const opening = bot(YESTERDAY, { notices: [{ state: 'waiting' }, { state: 'live' }] });
    const anna = { author: 'person:Anna', live: true };
    const chat = [visitor(YESTERDAY), opening, { ...anna, at: YESTERDAY + MINUTE }];
    expect(days(chat, live)).toEqual([undefined, YESTERDAY, undefined]);
    expect(times(chat, live)).toEqual([false, false, true]);
    // A chat that goes on past midnight still names its next day.
    expect(days([opening, { ...anna, at: T }], live)).toEqual([YESTERDAY, T]);
    expect(days(chat, resolveTimes(false, 'times', 'all'))).toEqual(chat.map(() => undefined));
  });
});

describe('placeTimes: days', () => {
  it('puts none when every message is from today', () => {
    expect(days([visitor(T), bot(T + MINUTE), visitor(NOW)])).toEqual([
      undefined,
      undefined,
      undefined,
    ]);
  });

  it('puts one above the first message of each day, today included', () => {
    const older = Date.UTC(2026, 11, 20, 9);
    expect(
      days([
        visitor(older),
        bot(older + MINUTE),
        visitor(YESTERDAY),
        visitor(),
        bot(T),
        bot(T + 1),
      ]),
    ).toEqual([older, undefined, YESTERDAY, undefined, T, undefined]);
  });

  it('puts none with days: false', () => {
    const off = resolveTimes({ days: false }, 'times', 'all');
    expect(days([visitor(YESTERDAY), visitor(T)], off)).toEqual([undefined, undefined]);
  });

  it('counts days in the reader’s time zone', () => {
    // 02:30 UTC on the 31st: the 31st in Warsaw, the 30th in New York. Seen at 18:00 UTC.
    const late = Date.UTC(2026, 11, 31, 2, 30);
    const thread = [visitor(late), bot(T)];
    expect(days(thread, ALL, { now: NOW, timeZone: 'Europe/Warsaw' })).toEqual([
      undefined,
      undefined,
    ]);
    expect(days(thread, ALL, { now: NOW, timeZone: 'America/New_York' })).toEqual([late, T]);
  });
});
