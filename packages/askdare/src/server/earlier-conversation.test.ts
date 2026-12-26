import { describe, expect, it } from 'vitest';
import { createBot } from '../bot/define-bot';
import type { LiveEarlierMessage } from '../handoff/live';
import {
  type EarlierLimits,
  earlierConversation,
  MAX_EARLIER_PAGES,
  type OpenRead,
  type TranscriptPage,
  type TranscriptReader,
} from './earlier-conversation';
import { capTranscript } from './handoff';

// The reader and the limits of the whole conversation (ADR-0044, as built in 0.10-l2), over a fake
// history reader. Through the handler and the stores: live-whole-conversation.test.ts and
// openai/earlier-conversation.test.ts.

/** Message `n` of a conversation: the visitor's on odd numbers, the bot's on even ones. */
const numbered = (n: number, text = `m${n}`): LiveEarlierMessage => ({
  role: n % 2 === 1 ? 'user' : 'assistant',
  text,
});

/**
 * A conversation of `messages` in history pages of `size`, newest page first, with the open's read
 * of the latest page as `handoffReport` keeps it, and a reader that counts its reads.
 */
function conversation(messages: readonly LiveEarlierMessage[], size: number) {
  const pages: TranscriptPage[] = [];
  for (let end = messages.length, index = 0; end > 0; end -= size, index += 1) {
    const older = end - size > 0;
    pages.push({
      messages: messages.slice(Math.max(0, end - size), end),
      ...(older ? { next: { before: `page-${index + 1}`, skip: 0 } } : {}),
    });
  }
  const [latest] = pages;
  if (!latest) throw new Error('empty conversation');
  const reported = capTranscript(latest.messages);
  const opened: OpenRead = {
    reported,
    older: latest.messages.slice(0, latest.messages.length - reported.length),
    ...(latest.next ? { next: latest.next } : {}),
  };
  const reads: string[] = [];
  const read: TranscriptReader = async ({ before }) => {
    if (!before) throw new Error('the latest page is read once, by the open');
    reads.push(before.before);
    const page = pages[Number(before.before.slice(5))];
    if (!page) throw new Error(`no ${before.before}`);
    return page;
  };
  return { opened, read, reads, reported };
}

const many = (count: number, text?: (n: number) => string): LiveEarlierMessage[] =>
  Array.from({ length: count }, (_, index) => numbered(index + 1, text?.(index + 1)));

const signal = (): AbortSignal => new AbortController().signal;
const DEFAULTS: EarlierLimits = { maxMessages: 200, maxCharacters: 100_000 };

describe('earlierConversation', () => {
  it('collects every message back to the first, oldest first, ending with the report', async () => {
    const messages = many(130);
    const { opened, read, reads, reported } = conversation(messages, 40);
    const found = await earlierConversation(read, opened, DEFAULTS, signal());
    expect(found).toEqual({ messages, omitted: { messages: 0, exact: true } });
    expect(found.messages.slice(-reported.length)).toEqual(reported);
    // The open read the latest page. The three older ones are read once each.
    expect(reads).toEqual(['page-1', 'page-2', 'page-3']);
  });

  it('defaults to 200 messages and 100,000 characters, leaving the oldest out', async () => {
    const bot = createBot({
      id: 'a',
      model: 'm',
      instructions: 'x',
      handoff: { content: 'transcript', live: { wholeConversation: true } },
    });
    const limits = bot.handoff?.live?.wholeConversation;
    if (!limits) throw new Error('not on');
    expect(limits).toEqual(DEFAULTS);

    const messages = many(260);
    const byCount = conversation(messages, 100);
    expect(await earlierConversation(byCount.read, byCount.opened, limits, signal())).toEqual({
      messages: messages.slice(-200),
      omitted: { messages: 60, exact: true },
    });

    // 1,000 characters each: 100 fit exactly, and the 101st would pass the limit.
    const long = many(150, (n) => `${String(n).padStart(4, '0')}${'x'.repeat(996)}`);
    const byLength = conversation(long, 30);
    const found = await earlierConversation(byLength.read, byLength.opened, limits, signal());
    expect(found.messages).toEqual(long.slice(-100));
    expect(found.messages.reduce((sum, message) => sum + message.text.length, 0)).toBe(100_000);
    expect(found.omitted).toEqual({ messages: 50, exact: true });
  });

  it('counts characters as UTF-16 code units', async () => {
    // Each emoji is two code units: 2,000 of them make 4,000.
    const messages = [numbered(1, 'old'), numbered(2, '😀'.repeat(2_000))];
    const { opened, read } = conversation(messages, 10);
    const found = await earlierConversation(
      read,
      opened,
      { maxMessages: 10, maxCharacters: 4_000 },
      signal(),
    );
    expect(found.messages).toEqual([messages[1]]);
    expect(found.omitted).toEqual({ messages: 1, exact: true });
  });

  it('stops at the first message past a limit, even when older ones would fit', async () => {
    const messages = [
      ...many(4, () => 'short'),
      numbered(5, 'y'.repeat(4_000)),
      ...many(3, () => 'short'),
    ];
    const { opened, read } = conversation(messages, 3);
    const found = await earlierConversation(
      read,
      opened,
      { maxMessages: 100, maxCharacters: 4_010 },
      signal(),
    );
    expect(found.messages).toEqual(messages.slice(-3));
    expect(found.omitted).toEqual({ messages: 5, exact: true });
  });

  it('cuts inside the report with small limits, keeping its newest messages', async () => {
    const messages = many(30);
    const { opened, read, reported } = conversation(messages, 100);
    expect(reported).toHaveLength(30);
    const found = await earlierConversation(
      read,
      opened,
      { maxMessages: 4, maxCharacters: 4_000 },
      signal(),
    );
    expect(found.messages).toEqual(reported.slice(-4));
    expect(found.omitted).toEqual({ messages: 26, exact: true });
  });

  it('keeps reading only to count, for 50 pages at most, then says the count is not exact', async () => {
    const messages = many(240);
    const { opened, read, reads } = conversation(messages, 4);
    const found = await earlierConversation(
      read,
      opened,
      { maxMessages: 6, maxCharacters: 4_000 },
      signal(),
    );
    expect(found.messages).toEqual(messages.slice(-6));
    // The open's read and 49 more: 50 pages of 4 messages, of which 6 were kept.
    expect(reads).toHaveLength(MAX_EARLIER_PAGES - 1);
    expect(found.omitted).toEqual({ messages: MAX_EARLIER_PAGES * 4 - 6, exact: false });
    expect(found).not.toHaveProperty('failure');
  });

  it('returns what it collected when an older page fails, with the error for the caller', async () => {
    const messages = many(40);
    const { opened, read } = conversation(messages, 10);
    const failure = new TypeError('the store is down');
    let calls = 0;
    const failing: TranscriptReader = async (options) => {
      calls += 1;
      if (calls === 2) throw failure;
      return read(options);
    };
    const found = await earlierConversation(failing, opened, DEFAULTS, signal());
    expect(found.messages).toEqual(messages.slice(-20));
    expect(found.omitted).toEqual({ messages: 0, exact: false });
    expect(found.failure).toBe(failure);
  });

  it('stops reading once the signal aborts, and reads nothing when it already has', async () => {
    const messages = many(40);
    const { opened, read, reads } = conversation(messages, 10);
    const controller = new AbortController();
    const stopping: TranscriptReader = async (options) => {
      const page = await read(options);
      controller.abort(new DOMException('late', 'TimeoutError'));
      return page;
    };
    const found = await earlierConversation(stopping, opened, DEFAULTS, controller.signal);
    expect(found.messages).toEqual(messages.slice(-20));
    expect(found.omitted.exact).toBe(false);
    expect(found.failure).toBeInstanceOf(DOMException);
    expect(reads).toEqual(['page-1']);

    const before = reads.length;
    const none = await earlierConversation(read, opened, DEFAULTS, controller.signal);
    expect(none.messages).toEqual(messages.slice(-10));
    expect(none.omitted.exact).toBe(false);
    expect(reads).toHaveLength(before);
  });

  it("keeps a person's messages marked, and nothing else", async () => {
    const messages: LiveEarlierMessage[] = [
      { role: 'user', text: 'Hi' },
      { role: 'assistant', author: 'person', text: 'Anna here.' },
      { role: 'assistant', author: undefined, text: 'Back to the bot.' },
    ];
    const { opened, read } = conversation(messages, 2);
    const found = await earlierConversation(read, opened, DEFAULTS, signal());
    expect(found.messages).toEqual([
      { role: 'user', text: 'Hi' },
      { role: 'assistant', author: 'person', text: 'Anna here.' },
      { role: 'assistant', text: 'Back to the bot.' },
    ]);
    expect(Object.keys(found.messages[2] ?? {})).toEqual(['role', 'text']);
  });
});
