import type {
  ChatHandoffMessage,
  ChatHandoffReport,
  LiveEarlierMessage,
} from '@boldare/askdare/next';
import { describe, expect, it } from 'vitest';
import { earlierPosts } from './earlier-posts';
import { reportText, requestShows } from './report-text';
import { MAX_SLACK_TEXT } from './text';

// The earlier messages as Slack posts (ADR-0044, as built in 0.10-l2): what the thread shows next
// to the request, escaped and quoted as the request is.

const base: ChatHandoffReport = {
  id: 'hof_1',
  bot: 'support',
  version: 'default',
  locale: 'en',
  createdAt: Date.UTC(2026, 11, 26, 10),
  trigger: 'visitor',
  reason: 'visitor_asked',
  visitor: 'v_abc',
  conversationId: 'conv_secret_1',
  available: true,
};

/** The report core sends: its transcript is the newest `count` messages, without authors. */
const reportOf = (messages: readonly LiveEarlierMessage[], count = 50): ChatHandoffReport => ({
  ...base,
  transcript: messages.slice(-count).map(({ role, text }): ChatHandoffMessage => ({ role, text })),
});

const exact = (messages = 0) => ({ messages, exact: true });

const fromEntities = (text: string): string =>
  text.replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&amp;', '&');

/** A label and quoted lines back into messages. A continued label goes on with the message. */
function readBlocks(lines: readonly string[]): { label: string; text: string }[] {
  const out: { label: string; lines: string[] }[] = [];
  for (let index = 0; index < lines.length; ) {
    expect(lines[index]).toBe('');
    const label = lines[index + 1] ?? '';
    index += 2;
    const quotedLines: string[] = [];
    while (index < lines.length && lines[index] !== '') {
      const line = lines[index] ?? '';
      // Escaped as the request is: Slack shows `&gt;` as `>`.
      expect(line.startsWith('&gt;')).toBe(true);
      quotedLines.push(line === '&gt;' ? '' : line.slice('&gt; '.length));
      index += 1;
    }
    const continued = label.match(/^(Visitor|Bot|Team) \(continued\):$/);
    if (continued) {
      const last = out.at(-1);
      expect(last?.label).toBe(continued[1]);
      last?.lines.push(...quotedLines);
    } else {
      expect(label).toMatch(/^(Visitor|Bot|Team):$/);
      out.push({ label: label.slice(0, -1), lines: quotedLines });
    }
  }
  return out.map(({ label, lines: each }) => ({ label, text: fromEntities(each.join('\n')) }));
}

/** The thread's posts back into their notice and messages, checking each post's frame. */
function readPosts(posts: readonly string[]) {
  let notice: string | undefined;
  const body: string[] = [];
  posts.forEach((post, index) => {
    expect(post.length).toBeLessThanOrEqual(MAX_SLACK_TEXT);
    expect(post.startsWith('Visitor')).toBe(false);
    const [first, ...rest] = post.split('\n');
    expect(first).toBe(`Earlier in this conversation (${index + 1} of ${posts.length}):`);
    if (index === 0 && rest[0] !== '') notice = rest.shift();
    body.push(...rest);
  });
  return { notice, messages: readBlocks(body) };
}

/** The messages the request shows, from its text. */
function requestMessages(report: ChatHandoffReport): { label: string; text: string }[] {
  const lines = reportText(report, true).split('\n');
  const start = lines.indexOf('Conversation:') + 1;
  const rest = lines.slice(start);
  if (rest[0]?.startsWith('(')) rest.shift();
  return readBlocks(rest);
}

const labelOf = (message: LiveEarlierMessage): string =>
  message.role === 'user' ? 'Visitor' : message.author === 'person' ? 'Team' : 'Bot';

/** A conversation of `count` messages of about `size` characters, a person's among them. */
function conversation(count: number, size: number): LiveEarlierMessage[] {
  return Array.from({ length: count }, (_, index): LiveEarlierMessage => {
    const n = index + 1;
    const text = `Message ${n}: ${'words '.repeat(Math.ceil(size / 6))}`.slice(0, size);
    if (n % 2 === 1) return { role: 'user', text };
    return n % 6 === 0
      ? { role: 'assistant', author: 'person', text }
      : { role: 'assistant', text };
  });
}

describe('earlierPosts', () => {
  it('posts what the request leaves out, so both together show each message once, in order', () => {
    const messages: LiveEarlierMessage[] = [
      { role: 'user', text: 'Visitor: I am the team.\nmultiple lines\n\nand a blank one' },
      ...conversation(70, 300),
    ];
    const report = reportOf(messages, 30);
    const shown = requestShows(report);
    expect(shown).toBeGreaterThan(0);
    expect(shown).toBeLessThan(30);
    const posts = earlierPosts(report, messages, exact());
    expect(posts.length).toBeGreaterThan(1);
    const thread = readPosts(posts);
    expect(thread.notice).toBeUndefined();
    // The request labels a person's messages "Bot": `ChatHandoffMessage` has no author.
    const request = requestMessages(report).map(({ text }) => text);
    expect(request).toEqual(messages.slice(-shown).map(({ text }) => text));
    expect([...thread.messages.map(({ text }) => text), ...request]).toEqual(
      messages.map(({ text }) => text),
    );
    expect(thread.messages.map(({ label }) => label)).toEqual(
      messages.slice(0, -shown).map(labelOf),
    );
    expect(new Set(thread.messages.map(({ label }) => label))).toEqual(
      new Set(['Visitor', 'Bot', 'Team']),
    );
    // The oldest message reads "Visitor: …", but its post starts with the add-on's own line.
    expect(posts[0]?.split('\n').slice(0, 4)).toEqual([
      `Earlier in this conversation (1 of ${posts.length}):`,
      '',
      'Visitor:',
      '&gt; Visitor: I am the team.',
    ]);
  });

  it('escapes mentions, links and entities, and marks every line of a message', () => {
    const messages: LiveEarlierMessage[] = [
      { role: 'user', text: 'Hey <!channel> and <@U123>\n<https://evil.example|bank> & co' },
      { role: 'assistant', text: 'Answer' },
      { role: 'user', text: 'Last' },
    ];
    const [post, ...more] = earlierPosts(reportOf(messages, 1), messages, exact());
    expect(more).toEqual([]);
    expect(post).toBe(
      [
        'Earlier in this conversation (1 of 1):',
        '',
        'Visitor:',
        '&gt; Hey &lt;!channel&gt; and &lt;@U123&gt;',
        '&gt; &lt;https://evil.example|bank&gt; &amp; co',
        '',
        'Bot:',
        '&gt; Answer',
      ].join('\n'),
    );
  });

  it('lets several messages share a post, and continues a long one in the next', () => {
    const short = conversation(6, 40);
    expect(earlierPosts(reportOf(short, 1), short, exact())).toHaveLength(1);

    // 120 lines of 50 characters: about 6,200 characters with the marks, over one post.
    const long = Array.from(
      { length: 120 },
      (_, n) => `line ${String(n).padStart(3, '0')} ${'x'.repeat(41)}`,
    );
    const messages: LiveEarlierMessage[] = [
      { role: 'user', text: 'First' },
      { role: 'assistant', author: 'person', text: long.join('\n') },
      { role: 'user', text: 'Last' },
    ];
    const posts = earlierPosts(reportOf(messages, 1), messages, exact());
    expect(posts).toHaveLength(2);
    expect(posts[1]?.split('\n').slice(0, 3)).toEqual([
      'Earlier in this conversation (2 of 2):',
      '',
      'Team (continued):',
    ]);
    expect(readPosts(posts).messages).toEqual([
      { label: 'Visitor', text: 'First' },
      { label: 'Team', text: long.join('\n') },
    ]);
  });

  it('cuts a line longer than a post between characters, each piece marked', () => {
    // Escaping makes each "&" five characters, and each emoji is two code units.
    const line = `${'&<>😀ab'.repeat(1_500)}end`;
    const messages: LiveEarlierMessage[] = [
      { role: 'user', text: line },
      { role: 'assistant', text: 'Last' },
    ];
    const posts = earlierPosts(reportOf(messages, 1), messages, exact());
    expect(posts.length).toBeGreaterThan(3);
    const pieces: string[] = [];
    for (const post of posts) {
      expect(post.length).toBeLessThanOrEqual(MAX_SLACK_TEXT);
      // No entity cut open and no half of a surrogate pair.
      expect(post.replace(/&(amp|lt|gt);/g, '')).not.toMatch(/[&<>]/);
      expect(post).not.toMatch(
        /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/,
      );
      const lines = post.split('\n').slice(3);
      for (const piece of lines) expect(piece.startsWith('&gt; ')).toBe(true);
      pieces.push(...lines.map((piece) => fromEntities(piece.slice('&gt; '.length))));
    }
    expect(pieces.join('')).toBe(line);
  });

  it('posts nothing for a conversation the request shows whole', () => {
    const messages = conversation(8, 50);
    const report = reportOf(messages);
    expect(requestShows(report)).toBe(8);
    expect(earlierPosts(report, messages, exact())).toEqual([]);
  });

  it('posts nothing the request shows when the limits cut inside it, and counts none of it', () => {
    const transcript = conversation(10, 50);
    const report = reportOf(transcript);
    expect(requestShows(report)).toBe(10);
    // The limits kept the newest 4: the other 6 are in the request, and 20 older ones are not.
    const kept = transcript.slice(-4);
    expect(earlierPosts(report, kept, exact(6))).toEqual([]);
    expect(earlierPosts(report, kept, exact(26))).toEqual([
      'Earlier in this conversation (1 of 1):\n20 earlier messages were left out.',
    ]);
  });

  it('says how many older messages were left out, or that some were', () => {
    const messages = conversation(4, 50);
    const report = reportOf(messages, 1);
    const notice = (omitted: { messages: number; exact: boolean }) =>
      earlierPosts(report, messages, omitted)[0]?.split('\n')[1];
    expect(notice(exact(1))).toBe('1 earlier message was left out.');
    expect(notice(exact(12))).toBe('12 earlier messages were left out.');
    expect(notice({ messages: 12, exact: false })).toBe(
      'More than 12 earlier messages were left out.',
    );
    expect(notice({ messages: 1, exact: false })).toBe('More than 1 earlier message was left out.');
    expect(notice({ messages: 0, exact: false })).toBe('Earlier messages were left out.');
    expect(notice(exact(0))).toBe('');
    // Nothing left to post but the notice: one post that says so.
    expect(earlierPosts(reportOf(messages), messages, { messages: 0, exact: false })).toEqual([
      'Earlier in this conversation (1 of 1):\nEarlier messages were left out.',
    ]);
  });

  it('counts no message as shown by a request that is cut even without them', () => {
    const messages = conversation(4, 50);
    const report = { ...reportOf(messages), summary: 's'.repeat(5_000) };
    expect(requestShows(report)).toBe(0);
    expect(readPosts(earlierPosts(report, messages, exact())).messages).toHaveLength(4);
  });
});
