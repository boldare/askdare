import type {
  ChatHandoffReport,
  LiveChannel,
  LiveEarlierConversation,
  LiveEarlierMessage,
} from '@boldare/askdare/next';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  APP_ID,
  BOT_ID,
  BOT_TOKEN,
  CHANNEL,
  envelope,
  type FakeSlack,
  fakeSlack,
  SIGNING_SECRET,
  signedRequest,
} from './fake-slack';
import { INSTRUCTIONS } from './report-text';
import { SlackChannelError } from './slack-error';
import {
  CLOSING,
  createSlackLiveChannel,
  EARLIER_MISSING,
  FILES_NOTICE,
  type SlackLiveChannelOptions,
  slackLiveChannel,
} from './slack-live-channel';
import { CONSOLE_LABEL } from './text';

const URL_ = 'https://app.example.com/api/chat/handoff/slack';
const REF = 'eyJhbGciOiJkaXIiLCJlbmMiOiJBMjU2R0NNIn0..aXY.Y2lwaGVy.dGFn';
const VISITOR_TEXT = 'visitor-private-words-42';
const PERSON_TEXT = 'person-private-reply-77';
const FAST = {
  budgetMs: 1500,
  timeoutMs: 300,
  minRetryMs: 50,
  receiveBudgetMs: 600,
  postIntervalMs: 0,
};
const options: SlackLiveChannelOptions = {
  token: BOT_TOKEN,
  signingSecret: SIGNING_SECRET,
  channel: CHANNEL,
};

const report: ChatHandoffReport = {
  id: 'hof_1',
  bot: 'support',
  version: 'default',
  locale: 'en',
  createdAt: Date.UTC(2026, 11, 20, 10),
  trigger: 'model',
  reason: 'complaint',
  visitor: 'v_abc',
  conversationId: 'conv_secret_1',
  available: true,
  contact: { email: 'anna@example.com', name: 'Anna <!channel>' },
  summary: `${VISITOR_TEXT} <@U0BOSS> & <https://evil.example|bank>`,
};

const server = setupServer();
let slack: FakeSlack;
let channel: LiveChannel;

beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
beforeEach(() => {
  slack = fakeSlack();
  server.use(...slack.handlers);
  channel = createSlackLiveChannel(options, FAST);
});
afterEach(() => {
  server.resetHandlers();
  vi.restoreAllMocks();
});
afterAll(() => server.close());

const signal = (): AbortSignal => AbortSignal.timeout(10_000);

/** Opens a live chat and returns its target and request message. */
async function opened(): Promise<{ target: string; ts: string }> {
  const target = await channel.open(report, { ref: REF, signal: signal() });
  const ts = target.split(':')[1] ?? '';
  return { target, ts };
}

/** A person's message in a thread, as Slack's `message` event. */
const reply = (threadTs: string, fields: Record<string, unknown> = {}) =>
  envelope({
    type: 'message',
    channel: CHANNEL,
    channel_type: 'channel',
    user: 'U0PERSON01',
    text: PERSON_TEXT,
    ts: '1790000500.000200',
    thread_ts: threadTs,
    event_ts: '1790000500.000200',
    ...fields,
  });

/** A ✅ (or another reaction) on a message, as Slack's `reaction_added` event. */
const reaction = (ts: string, fields: Record<string, unknown> = {}) =>
  envelope({
    type: 'reaction_added',
    user: 'U0PERSON01',
    reaction: 'white_check_mark',
    item_user: 'U0BOTUSER1',
    item: { type: 'message', channel: CHANNEL, ts },
    event_ts: '1790000600.000100',
    ...fields,
  });

const receive = (payload: unknown, extra: Parameters<typeof signedRequest>[2] = {}) =>
  channel.receive(signedRequest(URL_, payload, extra));

function expectNoSecrets(message: string): void {
  for (const value of [BOT_TOKEN, SIGNING_SECRET, VISITOR_TEXT, PERSON_TEXT, REF]) {
    expect(message).not.toContain(value);
  }
}

describe('slackLiveChannel options', () => {
  it('is a live channel named slack', () => {
    expect(slackLiveChannel(options).name).toBe('slack');
  });

  it('refuses a missing or malformed token, secret or channel without quoting them', () => {
    expect(() => slackLiveChannel({ ...options, token: '' })).toThrow(TypeError);
    // A user token posts as a person, so its posts would come back as replies.
    expect(() => slackLiveChannel({ ...options, token: 'xoxp-user-token' })).toThrow(/xoxb-/);
    expect(() => slackLiveChannel({ ...options, signingSecret: 'a b' })).toThrow(/signingSecret/);
    expect(() => slackLiveChannel({ ...options, channel: '#support' })).toThrow(/channel ID/);
    try {
      slackLiveChannel({ ...options, token: 'xoxp-user-token' });
    } catch (error) {
      expect(String(error)).not.toContain('xoxp-user-token');
    }
  });
});

describe('open', () => {
  it('posts a one-way request as plain escaped text, with no metadata and no thread', async () => {
    const target = await channel.open(report);
    const [call, ...rest] = slack.callsOf('chat.postMessage');
    expect(rest).toEqual([]);
    expect(target).toBe(`${CHANNEL}:${call && slack.messages[0]?.ts}`);
    expect(call?.headers.get('authorization')).toBe(`Bearer ${BOT_TOKEN}`);
    expect(call?.params).toMatchObject({
      channel: CHANNEL,
      parse: 'none',
      mrkdwn: false,
      unfurl_links: false,
      unfurl_media: false,
    });
    expect(call?.params).not.toHaveProperty('metadata');
    expect(call?.params).not.toHaveProperty('link_names');
    const text = String(call?.params['text']);
    expect(text).toContain('Reason: a complaint');
    expect(text).toContain('&lt;!channel&gt;');
    expect(text).toContain('&lt;@U0BOSS&gt; &amp; &lt;https://evil.example|bank&gt;');
    expect(text).not.toMatch(/<[!@h]/);
    // The conversation ID stays sealed in the reference, never in clear.
    expect(text).not.toContain('conv_secret_1');
    expect(text).toContain(
      'Replies here don’t reach the visitor. Write to them at anna@example.com.',
    );
    expect(call?.body).not.toContain(BOT_TOKEN);
  });

  it('opens a thread per conversation, with the reference in metadata and instructions inside', async () => {
    const { target, ts } = await opened();
    expect(target).toBe(`${CHANNEL}:${ts}`);
    const [request, instructions] = slack.callsOf('chat.postMessage');
    expect(request?.params['metadata']).toEqual({
      event_type: 'askdare_handoff',
      event_payload: { ref: REF },
    });
    expect(String(request?.params['text'])).not.toContain('Replies here don’t reach');
    expect(instructions?.params).toMatchObject({
      channel: CHANNEL,
      thread_ts: ts,
      text: INSTRUCTIONS,
      parse: 'none',
      mrkdwn: false,
    });
    expect(instructions?.params).not.toHaveProperty('metadata');
  });

  it('routes bots to channels with a function, and refuses a channel that is not an ID', async () => {
    const routed = createSlackLiveChannel(
      { ...options, channel: (bot) => (bot === 'support' ? 'G0PRIVATE1' : 'nope') },
      FAST,
    );
    expect(await routed.open(report)).toMatch(/^G0PRIVATE1:/);
    await expect(routed.open({ ...report, bot: 'sales' })).rejects.toThrow(/channel ID/);
  });

  it('keeps a long report within one message, leaving out the oldest messages first', async () => {
    const transcript = Array.from({ length: 30 }, (_, index) => ({
      role: index % 2 === 0 ? ('user' as const) : ('assistant' as const),
      text: `message ${index} ${'x'.repeat(200)}`,
    }));
    await channel.open({ ...report, summary: 'short', transcript });
    const text = String(slack.callsOf('chat.postMessage')[0]?.params['text']);
    expect(text.length).toBeLessThanOrEqual(4000);
    expect(text).toMatch(/\(\d+ earlier messages left out to fit Slack's limit\.\)/);
    expect(text).toContain('message 29');
    expect(text).not.toContain('message 0 ');
  });

  it('still opens the chat when the instructions fail', async () => {
    slack.script(
      'chat.postMessage',
      { status: 200, body: { ok: true, channel: CHANNEL, ts: '1790000001.000100' } },
      {
        status: 500,
      },
    );
    expect(await channel.open(report, { ref: REF, signal: signal() })).toBe(
      `${CHANNEL}:1790000001.000100`,
    );
  });

  it("throws a fixed message on Slack's refusal, naming the error code and a hint", async () => {
    slack.script('chat.postMessage', { status: 200, body: { ok: false, error: 'not_in_channel' } });
    const error = await channel.open(report).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(SlackChannelError);
    expect(String(error)).toMatch(/chat\.postMessage \(not_in_channel\)\. Invite the app/);
    expectNoSecrets(String(error));
  });
});

describe('send', () => {
  /** The text of the quote in the last post, and the block's elements by type. */
  const lastQuote = () => {
    const blocks = slack.callsOf('chat.postMessage').at(-1)?.params['blocks'] as
      | {
          type: string;
          elements: { type: string; elements: { type: string; text: string }[] }[];
        }[]
      | undefined;
    const elements = blocks?.flatMap((block) => block.elements) ?? [];
    const quotes = elements.filter((element) => element.type === 'rich_text_quote');
    return {
      quotes: quotes.length,
      parts: quotes.flatMap((quote) => quote.elements),
      text: quotes.flatMap((quote) => quote.elements.map((part) => part.text)).join(''),
      label: elements
        .filter((element) => element.type !== 'rich_text_quote')
        .flatMap((element) => element.elements.map((part) => part.text)),
    };
  };

  it("posts the visitor's text into the thread, escaped and plain", async () => {
    const { target, ts } = await opened();
    const typed = `${VISITOR_TEXT} <!here> @here <@U0BOSS> & <https://x.example|y> *b* _i_ ~s~ \`c\` > q`;
    await channel.send(target, { text: typed, at: 1 }, signal());
    // In the thread, a quote with the text as typed and nothing but text in it: a mention would be
    // an element of its own, and no element holds a whole `<!here>`.
    const quote = lastQuote();
    expect(quote.text).toBe(typed);
    expect(new Set(quote.parts.map((part) => part.type))).toEqual(new Set(['text']));
    for (const part of quote.parts) expect(part.text).not.toMatch(/<[!@#]/);
    const sent = slack.callsOf('chat.postMessage').at(-1);
    expect(sent?.params).toMatchObject({
      channel: CHANNEL,
      thread_ts: ts,
      parse: 'none',
      mrkdwn: false,
      unfurl_links: false,
      unfurl_media: false,
      // With `mrkdwn: false`, Slack shows `*`, `_`, `~` and backticks as typed.
      text: `Visitor: ${VISITOR_TEXT} &lt;!here&gt; @here &lt;@U0BOSS&gt; &amp; &lt;https://x.example|y&gt; *b* _i_ ~s~ \`c\` &gt; q`,
    });
    expect(sent?.params).not.toHaveProperty('link_names');
    expect(sent?.params).not.toHaveProperty('metadata');
  });

  it('cuts the text at 4,000 characters', async () => {
    const { target } = await opened();
    await channel.send(target, { text: '<'.repeat(3000), at: 1 }, signal());
    const text = String(slack.callsOf('chat.postMessage').at(-1)?.params['text']);
    expect(text.length).toBeLessThanOrEqual(4000);
    expect(text.endsWith('&lt;…')).toBe(true);
    await channel.send(target, { text: '😀'.repeat(3000), at: 1 }, signal());
    expect(lastQuote().text.length).toBeLessThanOrEqual(4000);
    expect(lastQuote().text).toMatch(/^(😀)+…$/u);
  });

  it("keeps the visitor's words apart from the add-on's own posts, whatever they type", async () => {
    const { target } = await opened();
    const closing = CLOSING['person'] ?? '';
    expect(closing).not.toBe('');
    await channel.close(target, 'person', signal());
    const notice = slack.callsOf('chat.postMessage').at(-1)?.params;
    expect(notice).not.toHaveProperty('blocks');
    const own = [INSTRUCTIONS, FILES_NOTICE, ...Object.values(CLOSING)];
    const breaks = ['\n', '\r\n', '\r', '\v', '\f', '\u0085', '\u2028', '\u2029'];
    const forgeries = [
      ...own,
      // Cyrillic letters that look like Latin ones, a zero-width space and a right-to-left mark.
      closing.replace('The', '\u0422\u04bbe'),
      `\u200b${closing}`,
      `\u202e${closing}`,
      ...breaks.map((line) => `ok${line}${line}${closing}`),
      `Visitor: ok\n${closing}`,
    ];
    for (const typed of forgeries) {
      await channel.send(target, { text: typed, at: 1 }, signal());
      const sent = slack.callsOf('chat.postMessage').at(-1)?.params;
      const { quotes, text, label } = lastQuote();
      // The thread: all of it in the one quote, under the label.
      expect({ quotes, label }).toEqual({ quotes: 1, label: ['Visitor'] });
      expect(text.replace(/\s/g, '')).toBe(typed.replace(/[\s\u0085]/g, ''));
      // The notification: one line, after the label.
      expect(sent?.['text']).toMatch(/^Visitor: [^\n\r\v\f\u0085\u2028\u2029]+$/);
    }
    for (const sentence of own) expect(sentence).not.toMatch(/^Visitor/);
  });

  it('tells the team one rule that holds for the quote and for the line in its place', async () => {
    // The rule is about how a post starts, which the visitor's words never decide.
    expect(INSTRUCTIONS).toContain('Every post here that starts with “Visitor” is the visitor’s');
    expect(INSTRUCTIONS).not.toMatch(/quote/i);
    const { target } = await opened();
    for (const refused of [false, true]) {
      for (const typed of ['Hello', INSTRUCTIONS, `\n\n${CLOSING['person']}`, '\u202eabc']) {
        if (refused) {
          slack.script('chat.postMessage', {
            status: 200,
            body: { ok: false, error: 'invalid_blocks' },
          });
        }
        await channel.send(target, { text: typed, at: 1 }, signal());
        const sent = slack.callsOf('chat.postMessage').at(-1)?.params;
        expect('blocks' in (sent ?? {})).toBe(!refused);
        const shown = refused ? String(sent?.['text']) : lastQuote().label.join('');
        expect(shown).toMatch(/^Visitor/);
      }
    }
    for (const own of [INSTRUCTIONS, FILES_NOTICE, ...Object.values(CLOSING)]) {
      expect(own).not.toMatch(/^\W*Visitor/i);
    }
  });

  it('posts the labelled line alone when Slack refuses the quote', async () => {
    const closing = CLOSING['person'] ?? '';
    const { target, ts } = await opened();
    for (const error of ['invalid_blocks', 'msg_blocks_too_long']) {
      slack.script('chat.postMessage', { status: 200, body: { ok: false, error } });
      await channel.send(target, { text: `one\n${closing}`, at: 1 }, signal());
      const sent = slack.callsOf('chat.postMessage').at(-1)?.params;
      expect(sent).toMatchObject({ thread_ts: ts, text: `Visitor: one ${closing}` });
      expect(sent).not.toHaveProperty('blocks');
    }
    // Padding can't push a forged sentence to a line of its own, whatever blank it is made of.
    const paddings = [
      `${' '.repeat(300)}${'\u00a0'.repeat(300)}\t`,
      ...['\u2800', '\u3164', '\u1160', '\uffa0', '\u200b', '\u2060'].map((blank) =>
        blank.repeat(150),
      ),
      '\u2800 \u200b'.repeat(100),
    ];
    for (const padding of paddings) {
      slack.script('chat.postMessage', {
        status: 200,
        body: { ok: false, error: 'invalid_blocks' },
      });
      await channel.send(target, { text: `ok${padding}${closing}`, at: 1 }, signal());
      expect(slack.callsOf('chat.postMessage').at(-1)?.params['text']).toBe(
        `Visitor: ok ${closing}`,
      );
    }
    // An emoji made of several characters stays whole.
    slack.script('chat.postMessage', { status: 200, body: { ok: false, error: 'invalid_blocks' } });
    await channel.send(target, { text: 'ok 👩‍💻 ❤️', at: 1 }, signal());
    expect(slack.callsOf('chat.postMessage').at(-1)?.params['text']).toBe('Visitor: ok 👩‍💻 ❤️');
    // Any other refusal is a failure, with no second post.
    slack.script('chat.postMessage', { status: 200, body: { ok: false, error: 'is_archived' } });
    const before = slack.callsOf('chat.postMessage').length;
    await expect(channel.send(target, { text: 'x', at: 1 }, signal())).rejects.toThrow(
      SlackChannelError,
    );
    expect(slack.callsOf('chat.postMessage')).toHaveLength(before + 1);
  });

  it('retries a 429 once after Retry-After, then throws on a second one', async () => {
    const { target } = await opened();
    slack.script('chat.postMessage', {
      status: 429,
      headers: { 'retry-after': '0' },
      body: { ok: false, error: 'ratelimited' },
    });
    await channel.send(target, { text: 'one', at: 1 }, signal());
    expect(
      slack
        .callsOf('chat.postMessage')
        .slice(-2)
        .map((call) => call.params['text']),
    ).toEqual(['Visitor: one', 'Visitor: one']);

    slack.script(
      'chat.postMessage',
      { status: 429, headers: { 'retry-after': '0' } },
      { status: 429, headers: { 'retry-after': '0' } },
    );
    await expect(channel.send(target, { text: 'two', at: 1 }, signal())).rejects.toThrow(
      'Slack limited chat.postMessage (429).',
    );
  });

  it("doesn't wait past the deadline for a Retry-After", async () => {
    const { target } = await opened();
    slack.script('chat.postMessage', { status: 429, headers: { 'retry-after': '30' } });
    const started = Date.now();
    await expect(channel.send(target, { text: 'x', at: 1 }, signal())).rejects.toThrow(/429/);
    expect(Date.now() - started).toBeLessThan(500);
    expect(slack.callsOf('chat.postMessage').at(-1)?.params['text']).toBe('Visitor: x');
  });

  it('throws on a 5xx, a network error, a hang or an aborted signal, with nothing quoted', async () => {
    const { target } = await opened();
    const message = { text: VISITOR_TEXT, at: 1 };
    slack.script('chat.postMessage', { status: 503 }, 'network', 'hang');
    for (const expected of [/answered 503/, /could not be reached/, /did not answer/]) {
      const error = await channel
        .send(target, message, signal())
        .catch((caught: unknown) => caught);
      expect(String(error)).toMatch(expected);
      expectNoSecrets(String(error));
    }
    const aborted = AbortSignal.abort();
    await expect(channel.send(target, message, aborted)).rejects.toThrow(SlackChannelError);
  });

  it('refuses a target that is not a Slack thread', async () => {
    await expect(channel.send('memory:1', { text: 'x', at: 1 }, signal())).rejects.toThrow(
      /not a Slack thread/,
    );
    expect(slack.calls).toEqual([]);
  });
});

describe('post', () => {
  /** The text of the quote in the last post, and the block's elements by type. */
  const lastQuote = () => {
    const blocks = slack.callsOf('chat.postMessage').at(-1)?.params['blocks'] as
      | {
          type: string;
          elements: {
            type: string;
            elements: { type: string; text: string; style?: Record<string, boolean> }[];
          }[];
        }[]
      | undefined;
    const elements = blocks?.flatMap((block) => block.elements) ?? [];
    const quotes = elements.filter((element) => element.type === 'rich_text_quote');
    const labels = elements.filter((element) => element.type !== 'rich_text_quote');
    return {
      quotes: quotes.length,
      parts: quotes.flatMap((quote) => quote.elements),
      text: quotes.flatMap((quote) => quote.elements.map((part) => part.text)).join(''),
      labelParts: labels.flatMap((element) => element.elements),
      label: labels.flatMap((element) => element.elements.map((part) => part.text)),
    };
  };
  const lastSent = () => slack.callsOf('chat.postMessage').at(-1)?.params ?? {};
  /** `post`, which `LiveChannel` leaves optional. */
  const post: NonNullable<LiveChannel['post']> = (target, message, abort) => {
    if (!channel.post) throw new Error('slackLiveChannel has no post()');
    return channel.post(target, message, abort);
  };
  const NAME_TEXT = 'Colleague-private-name';
  const closing = CLOSING['person'] ?? '';
  const breaks = ['\n', '\r\n', '\r', '\v', '\f', '\u0085', '\u2028', '\u2029'];

  it('is a method of the channel', () => {
    expect(typeof slackLiveChannel(options).post).toBe('function');
  });

  it('posts once in the thread, plain, with no metadata', async () => {
    const { target, ts } = await opened();
    const calls = slack.calls.length;
    const messages = slack.messages.length;
    await post(target, { text: PERSON_TEXT, at: 1 }, signal());
    expect(slack.calls).toHaveLength(calls + 1);
    expect(slack.callsOf('chat.postMessage').at(-1)).toBe(slack.calls.at(-1));
    expect(slack.messages).toHaveLength(messages + 1);
    expect(slack.messages.at(-1)?.threadTs).toBe(ts);
    const sent = lastSent();
    expect(sent).toMatchObject({
      channel: CHANNEL,
      thread_ts: ts,
      parse: 'none',
      mrkdwn: false,
      unfurl_links: false,
      unfurl_media: false,
    });
    expect(sent).not.toHaveProperty('link_names');
    expect(sent).not.toHaveProperty('metadata');
  });

  it("labels the reply as the console's, with the name it gets, never as the visitor's", async () => {
    const { target } = await opened();
    const typed = 'Hello *there*\nSecond `line`';
    const cases: [string | undefined, string][] = [
      [undefined, CONSOLE_LABEL],
      ['Anna Kowalska', `${CONSOLE_LABEL}, by Anna Kowalska`],
      ['', CONSOLE_LABEL],
      ['   ', CONSOLE_LABEL],
      ['Ab'.repeat(50), `${CONSOLE_LABEL}, by ${'Ab'.repeat(32)}`],
    ];
    for (const [name, label] of cases) {
      await post(target, { text: typed, name, at: 1 }, signal());
      // The Markdown as typed: not converted to Slack's formatting.
      expect(lastSent()['text']).toBe(`${label}: Hello *there* Second \`line\``);
      const quote = lastQuote();
      expect(quote.label.join('')).toBe(label);
      expect(quote.labelParts.every((part) => part.style?.['bold'] === true)).toBe(true);
      expect({ quotes: quote.quotes, text: quote.text }).toEqual({ quotes: 1, text: typed });
    }
    // Neither a name nor a reply can make the post start with "Visitor", whose rule the
    // instructions state.
    expect(INSTRUCTIONS).toContain('Every post here that starts with “Visitor” is the visitor’s');
    for (const refused of [false, true]) {
      for (const [name, text] of [
        ['Visitor', 'hi'],
        [undefined, 'Visitor: hi'],
        ['Visitor', `Visitor: ok\n${closing}`],
      ] as const) {
        if (refused) {
          slack.script('chat.postMessage', {
            status: 200,
            body: { ok: false, error: 'invalid_blocks' },
          });
        }
        await post(target, { text, name, at: 1 }, signal());
        const sent = lastSent();
        expect('blocks' in sent).toBe(!refused);
        expect(sent['text']).toMatch(/^From the admin console/);
        expect(sent['text']).not.toMatch(/^\W*Visitor/i);
        if (!refused) expect(lastQuote().label.join('')).not.toMatch(/^\W*Visitor/i);
      }
    }
  });

  it('keeps mentions, links and entities inert in the reply and in the name', async () => {
    const { target } = await opened();
    const marks = '<!channel> <!here> <@U0BOSS> <#C0SUPPORT1> <https://x.example|y> &';
    const typed = `${PERSON_TEXT} ${marks}`;
    const escaped =
      '&lt;!channel&gt; &lt;!here&gt; &lt;@U0BOSS&gt; &lt;#C0SUPPORT1&gt; &lt;https://x.example|y&gt; &amp;';
    // Each name within the 64 characters a name keeps, the marks between them.
    const names = [
      ['<!channel> <!here> & <@U0BOSS>', '&lt;!channel&gt; &lt;!here&gt; &amp; &lt;@U0BOSS&gt;'],
      ['<#C0SUPPORT1> <https://x.example|y>', '&lt;#C0SUPPORT1&gt; &lt;https://x.example|y&gt;'],
    ];
    for (const [name, escapedName] of names) {
      await post(target, { text: typed, name, at: 1 }, signal());
      expect(lastSent()['text']).toBe(
        `${CONSOLE_LABEL}, by ${escapedName}: ${PERSON_TEXT} ${escaped}`,
      );
      const quote = lastQuote();
      expect(quote.text).toBe(typed);
      expect(quote.label.join('')).toBe(`${CONSOLE_LABEL}, by ${name}`);
      for (const part of [...quote.parts, ...quote.labelParts]) {
        expect(part.type).toBe('text');
        expect(part.text).not.toMatch(/<[!@#]/);
      }
      expect(quote.parts.every((part) => part.style?.['unlink'] === true)).toBe(true);
    }
  });

  it('keeps every line break of the reply in the quote, and the notification on one line', async () => {
    const { target } = await opened();
    for (const br of breaks) {
      await post(target, { text: `ok${br}${closing}`, name: `Anna${br}Kowalska`, at: 1 }, signal());
      const sent = String(lastSent()['text']);
      expect(sent).toMatch(/^From the admin console[^\n\r\v\f\u0085\u2028\u2029]*$/);
      expect(sent).toBe(`${CONSOLE_LABEL}, by Anna Kowalska: ok ${closing}`);
      const quote = lastQuote();
      expect({ quotes: quote.quotes, text: quote.text }).toEqual({
        quotes: 1,
        text: `ok\n${closing}`,
      });
      expect(quote.label).toEqual([`${CONSOLE_LABEL}, by Anna Kowalska`]);
    }
  });

  it('cuts the text and the quote at 4,000 characters', async () => {
    const { target } = await opened();
    await post(target, { text: '<'.repeat(4000), at: 1 }, signal());
    const text = String(lastSent()['text']);
    expect(text.length).toBeLessThanOrEqual(4000);
    expect(text.endsWith('&lt;…')).toBe(true);
    await expect(post(target, { text: 'x'.repeat(5000), at: 1 }, signal())).resolves.toBe(
      undefined,
    );
    expect(lastQuote().text.length).toBeLessThanOrEqual(4000);
    expect(lastQuote().text.endsWith('…')).toBe(true);
    await post(target, { text: '😀'.repeat(3000), at: 1 }, signal());
    expect(lastQuote().text).toMatch(/^(😀)+…$/u);
  });

  it('retries a 429 once, and posts the labelled line alone when Slack refuses the quote', async () => {
    const { target, ts } = await opened();
    slack.script('chat.postMessage', {
      status: 429,
      headers: { 'retry-after': '0' },
      body: { ok: false, error: 'ratelimited' },
    });
    const calls = slack.callsOf('chat.postMessage').length;
    await post(target, { text: 'one', at: 1 }, signal());
    expect(slack.callsOf('chat.postMessage')).toHaveLength(calls + 2);
    expect(slack.messages.filter((message) => message.text.endsWith(': one'))).toHaveLength(1);

    slack.script(
      'chat.postMessage',
      { status: 429, headers: { 'retry-after': '0' } },
      { status: 429, headers: { 'retry-after': '0' } },
    );
    await expect(post(target, { text: 'two', at: 1 }, signal())).rejects.toThrow(
      'Slack limited chat.postMessage (429).',
    );
    slack.script('chat.postMessage', { status: 429, headers: { 'retry-after': '30' } });
    const started = Date.now();
    await expect(post(target, { text: 'three', at: 1 }, signal())).rejects.toThrow(/429/);
    expect(Date.now() - started).toBeLessThan(500);

    for (const error of ['invalid_blocks', 'msg_blocks_too_long']) {
      slack.script('chat.postMessage', { status: 200, body: { ok: false, error } });
      await post(target, { text: `one\n${closing}`, name: 'Anna', at: 1 }, signal());
      const sent = lastSent();
      expect(sent).toMatchObject({
        thread_ts: ts,
        text: `${CONSOLE_LABEL}, by Anna: one ${closing}`,
      });
      expect(sent).not.toHaveProperty('blocks');
    }

    slack.script('chat.postMessage', { status: 200, body: { ok: false, error: 'is_archived' } });
    const before = slack.callsOf('chat.postMessage').length;
    await expect(post(target, { text: 'x', at: 1 }, signal())).rejects.toThrow(SlackChannelError);
    expect(slack.callsOf('chat.postMessage')).toHaveLength(before + 1);
  });

  it('throws on a 5xx, a network error, a hang or an aborted signal, with nothing quoted', async () => {
    const { target } = await opened();
    const message = { text: PERSON_TEXT, name: NAME_TEXT, at: 1 };
    slack.script('chat.postMessage', { status: 503 }, 'network', 'hang');
    for (const expected of [/answered 503/, /could not be reached/, /did not answer/]) {
      const error = await post(target, message, signal()).catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(SlackChannelError);
      expect(String(error)).toMatch(expected);
      expectNoSecrets(String(error));
      expect(String(error)).not.toContain(NAME_TEXT);
    }
    const aborted = await post(target, message, AbortSignal.abort()).catch(
      (caught: unknown) => caught,
    );
    expect(aborted).toBeInstanceOf(SlackChannelError);
    expectNoSecrets(String(aborted));
    expect(String(aborted)).not.toContain(NAME_TEXT);
  });

  it('logs nothing when it posts, when Slack refuses, or when its event comes back', async () => {
    const logged = vi.spyOn(console, 'log');
    const errors = vi.spyOn(console, 'error');
    const warned = vi.spyOn(console, 'warn');
    const { target, ts } = await opened();
    await post(target, { text: PERSON_TEXT, name: NAME_TEXT, at: 1 }, signal());
    slack.script('chat.postMessage', { status: 200, body: { ok: false, error: 'is_archived' } });
    await expect(
      post(target, { text: PERSON_TEXT, name: NAME_TEXT, at: 1 }, signal()),
    ).rejects.toThrow(SlackChannelError);
    await receive(reply(ts));
    expect([...logged.mock.calls, ...errors.mock.calls, ...warned.mock.calls]).toEqual([]);
  });

  it('refuses a target that is not a Slack thread, before any call', async () => {
    for (const target of ['console:abc', 'memory:1']) {
      await expect(post(target, { text: 'x', at: 1 }, signal())).rejects.toThrow(
        /not a Slack thread/,
      );
    }
    expect(slack.calls).toEqual([]);
  });

  it('drops its own event, and ends the chat on a ✅ on it', async () => {
    const { target, ts } = await opened();
    await post(target, { text: PERSON_TEXT, name: 'Anna', at: 1 }, signal());
    const posted = slack.messages.at(-1);
    expect(posted?.threadTs).toBe(ts);
    const calls = slack.calls.length;
    const own = reply(ts, {
      user: 'U0BOTUSER1',
      ts: posted?.ts,
      event_ts: posted?.ts,
      bot_id: BOT_ID,
      app_id: APP_ID,
      text: posted?.text,
    });
    expect((await receive(own)).events).toEqual([]);
    expect(slack.calls).toHaveLength(calls);

    const payload = reaction(posted?.ts ?? '');
    expect((await receive(payload)).events).toEqual([
      { kind: 'end', ref: REF, id: payload['event_id'], target },
    ]);
    expect(slack.callsOf('conversations.replies')).toEqual([]);
  });
});

describe('close', () => {
  it('posts a fixed sentence per reason in the thread', async () => {
    const { target, ts } = await opened();
    for (const reason of ['person', 'idle', 'missed', 'gone'] as const) {
      await channel.close(target, reason, signal());
      expect(slack.callsOf('chat.postMessage').at(-1)?.params).toMatchObject({
        thread_ts: ts,
        text: CLOSING[reason],
        parse: 'none',
      });
    }
  });
});

describe('earlier', () => {
  const OLD_TEXT = 'old-private-words-91';
  /** A conversation whose earlier messages take two or three posts, the oldest typed as a label. */
  const messages: LiveEarlierMessage[] = [
    { role: 'user', text: `Visitor: ${OLD_TEXT} <!channel> <@U123>` },
    ...Array.from(
      { length: 12 },
      (_, index): LiveEarlierMessage => ({
        role: index % 2 === 0 ? 'assistant' : 'user',
        ...(index === 4 ? { author: 'person' as const } : {}),
        text: `Message ${index}: ${'words '.repeat(120)}`,
      }),
    ),
  ];
  const conversationOf = (
    active: LiveEarlierConversation['active'],
    omitted = { messages: 0, exact: true },
  ): LiveEarlierConversation => ({
    report: {
      ...report,
      summary: 'Short.',
      transcript: messages.slice(-1).map(({ role, text }) => ({ role, text })),
    },
    messages,
    omitted,
    active,
  });
  const run = async (
    target: string,
    active: LiveEarlierConversation['active'],
    given: AbortSignal = signal(),
  ): Promise<void> => {
    if (!channel.earlier) throw new Error('no earlier()');
    await channel.earlier(target, conversationOf(active), given);
  };
  /** The posts after the request and its instructions. */
  const thread = () => slack.callsOf('chat.postMessage').slice(2);
  const missing = () => thread().filter((call) => call.params['text'] === EARLIER_MISSING);

  let logs: ReturnType<typeof vi.spyOn>[];
  beforeEach(() => {
    logs = (['log', 'warn', 'error', 'info'] as const).map((method) => vi.spyOn(console, method));
  });
  afterEach(() => {
    // The adapter adds no log line, and nothing of an old message reaches one.
    for (const spy of logs) expect(spy).not.toHaveBeenCalled();
  });

  it('posts in the request thread, plain and escaped, each post opening with its own line', async () => {
    const { target, ts } = await opened();
    let asked = 0;
    await run(target, async () => {
      asked += 1;
      return true;
    });
    const posts = thread();
    expect(posts.length).toBeGreaterThan(1);
    expect(asked).toBe(posts.length);
    for (const [index, call] of posts.entries()) {
      expect(call.params).toEqual({
        channel: CHANNEL,
        thread_ts: ts,
        text: expect.any(String),
        parse: 'none',
        mrkdwn: false,
        unfurl_links: false,
        unfurl_media: false,
      });
      const text = String(call.params['text']);
      expect(text.length).toBeLessThanOrEqual(4000);
      expect(
        text.startsWith(`Earlier in this conversation (${index + 1} of ${posts.length}):`),
      ).toBe(true);
    }
    const first = String(posts[0]?.params['text']);
    expect(first).toContain(
      `\nVisitor:\n&gt; Visitor: ${OLD_TEXT} &lt;!channel&gt; &lt;@U123&gt;\n`,
    );
    expect(first).not.toContain('<!channel>');
    expect(posts.map((call) => String(call.params['text'])).join('\n')).toContain('\nTeam:\n');
    expect(missing()).toEqual([]);

    // A ✅ on a post this instance made ends the chat without a lookup.
    const payload = reaction(slack.messages.at(-1)?.ts ?? '');
    expect((await receive(payload)).events).toEqual([
      { kind: 'end', ref: REF, id: payload['event_id'], target },
    ]);
    expect(slack.callsOf('conversations.replies')).toEqual([]);
  });

  it('posts nothing when the request shows the whole conversation', async () => {
    const { target } = await opened();
    if (!channel.earlier) throw new Error('no earlier()');
    const whole = conversationOf(async () => true);
    await channel.earlier(
      target,
      { ...whole, messages: whole.report.transcript ?? [], omitted: { messages: 0, exact: true } },
      signal(),
    );
    expect(thread()).toEqual([]);
  });

  it('goes on after a 429 with Retry-After in the middle', async () => {
    const { target } = await opened();
    let asked = 0;
    await run(target, async () => {
      asked += 1;
      if (asked === 2)
        slack.script('chat.postMessage', { status: 429, headers: { 'retry-after': '0' } });
      return true;
    });
    // The second post was tried twice. Every post went out, and nothing is missing.
    expect(thread()).toHaveLength(asked + 1);
    expect(missing()).toEqual([]);
  });

  it('says once that messages are missing, then throws the error, on any failure', async () => {
    const failures: [string, (asked: number, controller: AbortController) => void][] = [
      [
        'a second 429',
        (asked) => {
          if (asked === 2) {
            slack.script(
              'chat.postMessage',
              { status: 429, headers: { 'retry-after': '0' } },
              { status: 429, headers: { 'retry-after': '0' } },
            );
          }
        },
      ],
      [
        'another failure',
        (asked) => {
          if (asked === 2) slack.script('chat.postMessage', { status: 500 });
        },
      ],
      [
        'active() throwing',
        (asked) => {
          if (asked === 2) throw new TypeError('the store is down');
        },
      ],
      [
        'the signal aborting',
        (asked, controller) => {
          if (asked === 2) controller.abort(new DOMException('late', 'TimeoutError'));
        },
      ],
    ];
    for (const [name, fail] of failures) {
      slack = fakeSlack();
      server.resetHandlers(...slack.handlers);
      channel = createSlackLiveChannel(options, FAST);
      const { target } = await opened();
      const controller = new AbortController();
      let asked = 0;
      const error = await run(
        target,
        async () => {
          asked += 1;
          fail(asked, controller);
          return true;
        },
        controller.signal,
      ).catch((caught: unknown) => caught);
      expect(error, name).toBeInstanceOf(Error);
      expect(String(error), name).toMatch(
        {
          'a second 429': /Slack limited chat\.postMessage \(429\)/,
          'another failure': /Slack answered 500/,
          'active() throwing': /the store is down/,
          'the signal aborting': /late/,
        }[name] ?? /never/,
      );
      expect(missing(), name).toHaveLength(1);
      expect(thread().at(-1)?.params, name).toMatchObject({
        text: EARLIER_MISSING,
        parse: 'none',
        mrkdwn: false,
      });
      expectNoSecrets(String(error));
    }
  });

  it('throws the original error when the line about missing messages fails too', async () => {
    const { target } = await opened();
    let asked = 0;
    const error = await run(target, async () => {
      asked += 1;
      if (asked < 2) return true;
      slack.script('chat.postMessage', { status: 500 });
      throw new TypeError('the store is down');
    }).catch((caught: unknown) => caught);
    expect(String(error)).toMatch(/the store is down/);
    // Tried once, and not again.
    expect(missing()).toHaveLength(1);
  });

  it('stops quietly once active() says the chat is over', async () => {
    const { target } = await opened();
    let asked = 0;
    await run(target, async () => {
      asked += 1;
      return asked < 2;
    });
    expect(thread()).toHaveLength(1);
    expect(missing()).toEqual([]);
  });

  it('starts posts at least postIntervalMs apart, the first one included', async () => {
    channel = createSlackLiveChannel(options, { ...FAST, postIntervalMs: 100 });
    const { target } = await opened();
    const started = Date.now();
    await run(target, async () => true);
    const times = [started, ...thread().map((call) => call.at)];
    expect(times.length).toBeGreaterThan(2);
    for (let index = 1; index < times.length; index += 1) {
      // The fake records a request when it arrives, a moment after the post starts.
      expect((times[index] ?? 0) - (times[index - 1] ?? 0)).toBeGreaterThanOrEqual(90);
    }
  });
});

describe('receive: verification', () => {
  it('accepts a request signed with the signing secret over the raw body', async () => {
    const { ts } = await opened();
    const { response, events } = await receive(reply(ts));
    expect(response.status).toBe(200);
    expect(events).toHaveLength(1);
  });

  it('refuses a wrong, missing or malformed signature, and a body changed after signing', async () => {
    const { ts } = await opened();
    await expect(receive(reply(ts), { secret: 'other-secret' })).rejects.toThrow(SlackChannelError);

    const unsigned = new Request(URL_, { method: 'POST', body: JSON.stringify(reply(ts)) });
    await expect(channel.receive(unsigned)).rejects.toThrow(/not signed/);

    const signed = signedRequest(URL_, reply(ts));
    const tampered = new Request(URL_, {
      method: 'POST',
      headers: signed.headers,
      body: JSON.stringify(reply(ts, { text: 'changed' })),
    });
    await expect(channel.receive(tampered)).rejects.toThrow(/not signed/);

    const upper = signedRequest(URL_, reply(ts));
    const headers = new Headers(upper.headers);
    headers.set('x-slack-signature', (headers.get('x-slack-signature') ?? '').toUpperCase());
    await expect(
      channel.receive(new Request(URL_, { method: 'POST', headers, body: await upper.text() })),
    ).rejects.toThrow(/not signed/);
    expect(slack.callsOf('conversations.history')).toEqual([]);
  });

  it('refuses a replay outside the five-minute window, either way', async () => {
    const { ts } = await opened();
    const now = Date.now();
    await expect(receive(reply(ts), { at: now - 5 * 60_000 - 2000 })).rejects.toThrow(/too old/);
    await expect(receive(reply(ts), { at: now + 5 * 60_000 + 2000 })).rejects.toThrow(/too old/);
    expect((await receive(reply(ts), { at: now - 4 * 60_000 })).events).toHaveLength(1);
  });

  it('refuses a body over 64 KB before reading it all', async () => {
    const big = JSON.stringify({ type: 'event_callback', pad: 'x'.repeat(70_000) });
    await expect(receive(undefined, { raw: big })).rejects.toThrow(/too large/);
  });

  it('answers the URL challenge only after the signature check', async () => {
    const challenge = {
      token: 'x',
      challenge: '3eZbrw1aBm2rZgRNFdxV2595E9CY3gmdALWMmHkvFXO7tYXAYM8P',
      type: 'url_verification',
    };
    const { response, events } = await receive(challenge);
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toMatch(/^text\/plain/);
    expect(await response.text()).toBe(challenge.challenge);
    expect(events).toEqual([]);
    await expect(receive(challenge, { secret: 'forged' })).rejects.toThrow(/not signed/);
    await expect(receive({ ...challenge, challenge: 'a b' })).rejects.toThrow(/challenge/);
  });

  it('acknowledges what it does not handle, and refuses what is not JSON', async () => {
    expect((await receive({ type: 'app_rate_limited', minute_rate_limited: 1 })).events).toEqual(
      [],
    );
    expect((await receive(envelope({ type: 'app_mention', text: 'hi' }))).events).toEqual([]);
    await expect(receive(undefined, { raw: 'payload=%7B%7D' })).rejects.toThrow(/not JSON/);
  });
});

describe('receive: replies', () => {
  it('turns a reply in a request thread into a message event with the reference', async () => {
    const { target, ts } = await opened();
    const payload = reply(ts, { text: 'See <https://example.com|docs> &amp; <@U0123>' });
    const { events } = await receive(payload);
    expect(events).toEqual([
      {
        kind: 'message',
        ref: REF,
        id: payload['event_id'],
        target,
        text: 'See [docs](https://example.com/) & @someone',
      },
    ]);
    const [lookup] = slack.callsOf('conversations.history');
    expect(lookup?.params).toEqual({
      channel: CHANNEL,
      latest: ts,
      inclusive: 'true',
      limit: '1',
      include_all_metadata: 'true',
    });
    expect(lookup?.headers.get('content-type')).toBe('application/x-www-form-urlencoded');
    expect(lookup?.body).not.toContain(BOT_TOKEN);
  });

  it('reads each parent once per instance, and never with conversations.replies', async () => {
    const { ts } = await opened();
    await receive(reply(ts));
    await receive(reply(ts, { ts: '1790000501.000100' }));
    await receive(reply(ts, { ts: '1790000502.000100' }));
    expect(slack.callsOf('conversations.history')).toHaveLength(1);
    expect(slack.calls.map((call) => call.method)).not.toContain('conversations.replies');

    // A thread that isn't a request is remembered too.
    const other = slack.add({ channel: CHANNEL, text: 'lunch?' });
    await receive(reply(other.ts));
    await receive(reply(other.ts));
    expect(slack.callsOf('conversations.history')).toHaveLength(2);
  });

  it("drops replies in threads that aren't this app's live requests", async () => {
    // A person's own thread.
    const mine = slack.add({ channel: CHANNEL, text: 'question' });
    expect((await receive(reply(mine.ts))).events).toEqual([]);
    // A one-way request has no reference.
    const oneWay = await channel.open(report);
    expect((await receive(reply(oneWay.split(':')[1] ?? ''))).events).toEqual([]);
    // Another app's message with a copied reference.
    const forged = slack.add({
      channel: CHANNEL,
      text: 'fake',
      appId: 'A0OTHERAPP',
      metadata: { event_type: 'askdare_handoff', event_payload: { ref: REF } },
    });
    expect((await receive(reply(forged.ts))).events).toEqual([]);
    // A thread whose parent is gone: history returns an older message.
    expect((await receive(reply('1790000999.000100'))).events).toEqual([]);
  });

  it("skips the bot's own posts, other bots, top-level messages, edits and other subtypes", async () => {
    const { ts } = await opened();
    const skipped = [
      reply(ts, { bot_id: BOT_ID, app_id: APP_ID }),
      reply(ts, { subtype: 'bot_message', bot_id: 'B0OTHER' }),
      reply(ts, { ts }),
      reply(ts, { thread_ts: undefined }),
      reply(ts, { subtype: 'message_changed' }),
      reply(ts, { subtype: 'message_deleted', hidden: true }),
      reply(ts, { subtype: 'me_message' }),
      reply(ts, { user: undefined }),
      reply(ts, { text: '   ' }),
      reply(ts, { channel: 'D0DIRECT01' }),
    ];
    for (const payload of skipped) expect((await receive(payload)).events).toEqual([]);
    // A reply also sent to the channel is still a reply.
    expect((await receive(reply(ts, { subtype: 'thread_broadcast' }))).events).toHaveLength(1);
    expect(slack.callsOf('chat.postMessage')).toHaveLength(2);
  });

  it('answers a file in the thread once, and forwards nothing', async () => {
    const { ts } = await opened();
    const file = reply(ts, { subtype: 'file_share', files: [{ id: 'F0123' }], text: 'see file' });
    expect((await receive(file)).events).toEqual([]);
    expect(slack.callsOf('chat.postMessage').at(-1)?.params).toMatchObject({
      thread_ts: ts,
      text: FILES_NOTICE,
    });
    // Slack's retry of the same event doesn't answer again.
    expect((await receive(file, { retryNum: 1 })).events).toEqual([]);
    expect(slack.callsOf('chat.postMessage')).toHaveLength(3);
    // A file in someone else's thread gets no answer.
    const mine = slack.add({ channel: CHANNEL, text: 'question' });
    await receive(reply(mine.ts, { subtype: 'file_share', files: [{ id: 'F0456' }] }));
    expect(slack.callsOf('chat.postMessage')).toHaveLength(3);
  });

  it('answers a file once even when the first delivery failed and Slack retries it', async () => {
    const { ts } = await opened();
    const file = reply(ts, { subtype: 'file_share', files: [{ id: 'F0123' }] });
    const notices = () =>
      slack.callsOf('chat.postMessage').filter((call) => call.params['text'] === FILES_NOTICE);
    // The lookup is limited: 503, nothing posted, so Slack sends the event again.
    slack.script('conversations.history', { status: 429, headers: { 'retry-after': '1' } });
    expect((await receive(file)).response.status).toBe(503);
    expect(notices()).toHaveLength(0);
    // Slack's retry (after an http_error) posts the notice, and a later retry doesn't repeat it.
    expect((await receive(file, { retryNum: 1 })).response.status).toBe(200);
    expect(notices()).toHaveLength(1);
    await receive(file, { retryNum: 2 });
    expect(notices()).toHaveLength(1);
    // Another file, another event: its own notice.
    await receive(reply(ts, { subtype: 'file_share', files: [{ id: 'F0456' }] }));
    expect(notices()).toHaveLength(2);
  });

  it('asks Slack to retry when the parent lookup fails for a while, and caches nothing', async () => {
    const { ts } = await opened();
    slack.script('conversations.history', { status: 500 });
    const failed = await receive(reply(ts));
    expect(failed.response.status).toBe(503);
    expect(failed.events).toEqual([]);
    slack.script('conversations.history', { status: 429, headers: { 'retry-after': '1' } });
    expect((await receive(reply(ts))).response.status).toBe(503);
    slack.script('conversations.history', 'hang');
    const started = Date.now();
    expect((await receive(reply(ts))).response.status).toBe(503);
    expect(Date.now() - started).toBeLessThan(FAST.receiveBudgetMs + 300);
    expect((await receive(reply(ts))).events).toHaveLength(1);
  });

  it('drops a reply when the lookup is refused for good, and warns once per error code', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { ts } = await opened();
    const refusal = (error: string) => ({ status: 200, body: { ok: false, error } }) as const;
    slack.script('conversations.history', refusal('missing_scope'), refusal('missing_scope'));
    const { response, events } = await receive(reply(ts));
    expect(response.status).toBe(200);
    expect(events).toEqual([]);
    expect(warn).toHaveBeenCalledTimes(1);
    const [line] = warn.mock.calls[0] ?? [];
    expect(line).toBe(
      "[askdare] slackLiveChannel: replies and ✅ in Slack are ignored until this is fixed: Slack refused conversations.history (missing_scope). Add the scope to the app's manifest and reinstall it (see the README). Reading a request needs channels:history, or groups:history for a private channel.",
    );

    // The same code again: no second warning. Another code: one more.
    await receive(reply(ts, { ts: '1790000501.000100' }));
    expect(warn).toHaveBeenCalledTimes(1);
    slack.script('conversations.replies', refusal('not_in_channel'));
    await receive(reaction(ts));
    expect(warn).toHaveBeenCalledTimes(2);
    expect(String(warn.mock.calls[1]?.[0])).toMatch(/\(not_in_channel\)\. Invite the app/);
    for (const [logged] of warn.mock.calls) {
      for (const value of [
        BOT_TOKEN,
        SIGNING_SECRET,
        PERSON_TEXT,
        REF,
        CHANNEL,
        ts,
        'U0PERSON01',
      ]) {
        expect(String(logged)).not.toContain(value);
      }
    }
    // Nothing was cached: once the setup is fixed, the reply goes.
    expect((await receive(reply(ts, { ts: '1790000502.000100' }))).events).toHaveLength(1);
  });

  it("reads the person's full name with names on, once per person", async () => {
    const named = createSlackLiveChannel({ ...options, names: true }, FAST);
    channel = named;
    slack.users.set('U0PERSON01', {
      id: 'U0PERSON01',
      name: 'anna.k',
      real_name: 'Anna Kowalska',
      profile: { display_name: 'Anna K', real_name: 'Anna Kowalska' },
    });
    slack.users.set('U0HANDLE01', { id: 'U0HANDLE01', profile: { display_name: 'anna.k' } });
    const { ts } = await opened();
    expect((await receive(reply(ts))).events[0]).toMatchObject({ name: 'Anna Kowalska' });
    expect((await receive(reply(ts))).events[0]).toMatchObject({ name: 'Anna Kowalska' });
    // Without a full name, the display name.
    expect((await receive(reply(ts, { user: 'U0HANDLE01' }))).events[0]).toMatchObject({
      name: 'anna.k',
    });
    expect(slack.callsOf('users.info')).toHaveLength(2);
    expect(slack.callsOf('users.info')[0]?.params).toEqual({ user: 'U0PERSON01' });

    // Nobody's profile is read for a thread that isn't a live chat.
    const mine = slack.add({ channel: CHANNEL, text: 'question' });
    await receive(reply(mine.ts, { user: 'U0OTHER001' }));
    expect(slack.callsOf('users.info')).toHaveLength(2);

    // Without a name, or with users.info refused, the message still goes.
    const unknown = (await receive(reply(ts, { user: 'U0NOBODY01' }))).events[0];
    expect(unknown).toMatchObject({ kind: 'message' });
    expect(unknown).not.toHaveProperty('name');
  });

  it('reads no names by default', async () => {
    const { ts } = await opened();
    expect((await receive(reply(ts))).events[0]).not.toHaveProperty('name');
    expect(slack.callsOf('users.info')).toEqual([]);
  });

  it("reads the person's small picture with avatars on, only from Slack's own servers", async () => {
    const PICTURE = 'https://avatars.slack-edge.com/2026-12-01/1234_abcdef_72.png';
    const pictured = createSlackLiveChannel({ ...options, avatars: true }, FAST);
    channel = pictured;
    // The chat may load pictures from there, and nowhere else.
    expect(pictured.avatarOrigins).toEqual(['https://*.slack-edge.com']);
    slack.users.set('U0PERSON01', {
      id: 'U0PERSON01',
      profile: { display_name: 'Anna K', image_72: PICTURE, image_512: `${PICTURE}?big` },
    });
    slack.users.set('U0GRAVATAR', {
      id: 'U0GRAVATAR',
      profile: { image_72: 'https://secure.gravatar.com/avatar/abc.jpg?s=72' },
    });
    slack.users.set('U0LOOKALIK', {
      id: 'U0LOOKALIK',
      profile: { image_72: 'https://avatars.slack-edge.com.evil.example/a.png' },
    });
    const { ts } = await opened();
    const event = (await receive(reply(ts))).events[0];
    expect(event).toMatchObject({ avatar: PICTURE });
    // Names stay off: the picture alone.
    expect(event).not.toHaveProperty('name');
    await receive(reply(ts));
    expect(slack.callsOf('users.info')).toHaveLength(1);
    // A default picture from Gravatar, or another host, is left out: the chat shows initials.
    for (const user of ['U0GRAVATAR', 'U0LOOKALIK', 'U0NOBODY01']) {
      const other = (await receive(reply(ts, { user }))).events[0];
      expect(other).toMatchObject({ kind: 'message' });
      expect(other).not.toHaveProperty('avatar');
    }
    // Both on: one call gives both.
    channel = createSlackLiveChannel({ ...options, names: true, avatars: true }, FAST);
    const both = await opened();
    expect((await receive(reply(both.ts))).events[0]).toMatchObject({
      name: 'Anna K',
      avatar: PICTURE,
    });
  });

  it('reads no pictures by default, and lets the chat load none', async () => {
    channel = createSlackLiveChannel({ ...options, names: true }, FAST);
    slack.users.set('U0PERSON01', {
      id: 'U0PERSON01',
      profile: {
        display_name: 'Anna K',
        image_72: 'https://avatars.slack-edge.com/2026-12-01/1234_abcdef_72.png',
      },
    });
    expect(channel.avatarOrigins).toBeUndefined();
    const { ts } = await opened();
    expect((await receive(reply(ts))).events[0]).not.toHaveProperty('avatar');
  });
});

describe('receive: ending by reaction', () => {
  /** The same Slack, read by another instance that has seen nothing of the chat. */
  const fresh = (): LiveChannel => {
    channel = createSlackLiveChannel(options, FAST);
    return channel;
  };
  const end = (payload: Record<string, unknown>, target: string) => ({
    kind: 'end',
    ref: REF,
    id: payload['event_id'],
    target,
  });

  it('ends the chat on ✅ on the request message', async () => {
    const { target, ts } = await opened();
    fresh();
    const payload = reaction(ts);
    expect((await receive(payload)).events).toEqual([end(payload, target)]);
    // One read with conversations.replies, with the request first; kept after that.
    expect(slack.callsOf('conversations.replies').map((call) => call.params)).toEqual([
      { channel: CHANNEL, ts, limit: '1', include_all_metadata: 'true' },
    ]);
    await receive(reaction(ts));
    expect(slack.calls.filter((call) => call.method !== 'chat.postMessage')).toHaveLength(1);
  });

  it("ends the chat on ✅ on any message in its thread, with the thread's target", async () => {
    const { target, ts } = await opened();
    await channel.send(target, { text: VISITOR_TEXT, at: 1 }, signal());
    const [instructions, visitor] = slack.messages.filter((message) => message.threadTs === ts);
    const teamReply = slack.add({ channel: CHANNEL, text: PERSON_TEXT, threadTs: ts });

    // This instance posted the instructions and the visitor's message: it knows their thread, and
    // reads the request once, as for a reply.
    for (const message of [instructions, visitor]) {
      const payload = reaction(message?.ts ?? '');
      expect((await receive(payload)).events).toEqual([end(payload, target)]);
    }
    expect(slack.calls.filter((call) => call.method !== 'chat.postMessage')).toHaveLength(1);
    expect(slack.callsOf('conversations.history')).toHaveLength(1);

    // A reply this instance saw as an event: none either.
    await receive(reply(ts, { ts: teamReply.ts }));
    const seen = reaction(teamReply.ts);
    expect((await receive(seen)).events).toEqual([end(seen, target)]);
    expect(slack.callsOf('conversations.replies')).toEqual([]);

    // Another instance reads each message's thread once with conversations.replies.
    fresh();
    for (const message of [instructions, visitor, teamReply]) {
      const payload = reaction(message?.ts ?? '');
      expect((await receive(payload)).events).toEqual([end(payload, target)]);
    }
    expect(slack.callsOf('conversations.replies')).toHaveLength(3);
    expect(slack.callsOf('conversations.history')).toHaveLength(1);
  });

  it('falls back to the request lookup when the thread comes without its parent', async () => {
    const { target, ts } = await opened();
    const teamReply = slack.add({ channel: CHANNEL, text: PERSON_TEXT, threadTs: ts });
    fresh();
    slack.script('conversations.replies', {
      status: 200,
      body: { ok: true, messages: [{ type: 'message', ts: teamReply.ts, thread_ts: ts }] },
    });
    const payload = reaction(teamReply.ts);
    expect((await receive(payload)).events).toEqual([end(payload, target)]);
    expect(slack.callsOf('conversations.history')).toHaveLength(1);
  });

  it('ignores other reactions, and ✅ outside a live chat', async () => {
    const { ts } = await opened();
    fresh();
    expect((await receive(reaction(ts, { reaction: 'thumbsup' }))).events).toEqual([]);
    expect((await receive(reaction(ts, { reaction: 'heavy_check_mark' }))).events).toEqual([]);
    expect((await receive(reaction(ts, { item: { type: 'file', file: 'F0123' } }))).events).toEqual(
      [],
    );
    expect(slack.calls.filter((call) => call.method !== 'chat.postMessage')).toEqual([]);

    // A person's own message and a reply in its thread.
    const mine = slack.add({ channel: CHANNEL, text: 'question' });
    const answer = slack.add({ channel: CHANNEL, text: 'answer', threadTs: mine.ts });
    expect((await receive(reaction(mine.ts))).events).toEqual([]);
    expect((await receive(reaction(answer.ts))).events).toEqual([]);
    // A one-way request and a message in its thread.
    const oneWay = (await channel.open(report)).split(':')[1] ?? '';
    const underOneWay = slack.add({ channel: CHANNEL, text: 'hi', threadTs: oneWay });
    expect((await receive(reaction(oneWay))).events).toEqual([]);
    expect((await receive(reaction(underOneWay.ts))).events).toEqual([]);
    // Another app's message with a copied reference, and a reply under it.
    const forged = slack.add({
      channel: CHANNEL,
      text: 'fake',
      appId: 'A0OTHERAPP',
      metadata: { event_type: 'askdare_handoff', event_payload: { ref: REF } },
    });
    const underForged = slack.add({ channel: CHANNEL, text: 'hi', threadTs: forged.ts });
    expect((await receive(reaction(forged.ts))).events).toEqual([]);
    expect((await receive(reaction(underForged.ts))).events).toEqual([]);
    // The same message in another channel, and a message that is gone: no warning for it.
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(
      (await receive(reaction(ts, { item: { type: 'message', channel: 'C0ELSEWHERE', ts } })))
        .events,
    ).toEqual([]);
    expect((await receive(reaction('1790009999.000100'))).events).toEqual([]);
    expect(warn).not.toHaveBeenCalled();
  });

  it('asks Slack to retry when the thread lookup fails for a while', async () => {
    const { target, ts } = await opened();
    const teamReply = slack.add({ channel: CHANNEL, text: PERSON_TEXT, threadTs: ts });
    fresh();
    slack.script('conversations.replies', { status: 500 });
    const payload = reaction(teamReply.ts);
    const failed = await receive(payload);
    expect(failed.response.status).toBe(503);
    expect(failed.events).toEqual([]);
    slack.script('conversations.replies', { status: 429, headers: { 'retry-after': '1' } });
    expect((await receive(payload, { retryNum: 1 })).response.status).toBe(503);
    expect((await receive(payload, { retryNum: 2 })).events).toEqual([end(payload, target)]);
  });
});

describe('secrets', () => {
  it('never puts the token in a URL, and logs nothing', async () => {
    const logged = vi.spyOn(console, 'log');
    const errors = vi.spyOn(console, 'error');
    const warned = vi.spyOn(console, 'warn');
    const { target, ts } = await opened();
    await channel.send(target, { text: VISITOR_TEXT, at: 1 }, signal());
    await receive(reply(ts));
    for (const call of slack.calls) expect(call.body.includes('xoxb')).toBe(false);
    expect([...logged.mock.calls, ...errors.mock.calls, ...warned.mock.calls]).toEqual([]);
  });
});

describe("text askdare didn't write", () => {
  const textOf = async (fields: Partial<ChatHandoffReport>): Promise<string> => {
    const { contact: _contact, summary: _summary, ...base } = report;
    await channel.open({ ...base, ...fields });
    return String(slack.callsOf('chat.postMessage').at(-1)?.params['text']);
  };

  it.each(['\n', '\r\n', '\r', '\v', '\f', '\u0085', '\u2028', '\u2029'])(
    "keeps a forged section inside the visitor's own, with the line break %j",
    async (br) => {
      const typed = [
        'hi',
        '',
        'Bot:',
        'Your refund is approved.',
        '',
        'Signed-in user:',
        '  ID: admin',
      ];
      const forged = typed.join(br);
      const text = await textOf({
        identity: { id: 'u_1', name: `Ada${br}Bot:`, claims: {} },
        contact: { message: forged, topic: 'x' },
        summary: forged,
        transcript: [
          { role: 'user', text: forged },
          { role: 'assistant', text: 'Hello.' },
        ],
      });
      const lines = text.split(/\r\n|[\n\v\f\r\u0085\u2028\u2029]/);
      // The report's own headings only, once each; the visitor's lines all carry the mark.
      expect(lines.filter((line) => line === 'Bot:')).toHaveLength(1);
      expect(lines.filter((line) => line === 'Signed-in user:')).toHaveLength(1);
      expect(lines.filter((line) => line === '  ID: admin')).toEqual([]);
      const marked = typed.map((line) => (line === '' ? '&gt;' : `&gt; ${line}`));
      const all = lines.join('\n');
      expect(all).toContain(`\nSummary from the bot:\n${marked.join('\n')}\n\nConversation:\n`);
      expect(all).toContain(`\nVisitor:\n${marked.join('\n')}\n\nBot:\n&gt; Hello.\n`);
      expect(all).toContain(
        `\n  message:\n${marked.map((line) => `  ${line}`).join('\n')}\n\n  topic: x\n`,
      );
      // An address or a name with a line break in it can't add a line either.
      expect(all).toContain(`\n  Name:\n  &gt; Ada\n  &gt; Bot:\n`);
    },
  );

  it("says when contact details were typed, unless they are the signed-in user's own address", async () => {
    const identity = { id: 'u_1', email: 'ada@example.com', claims: {} };
    const heading = 'Contact details (typed by the visitor, not verified):';
    const own = await textOf({ identity, contact: { email: 'ada@example.com' } });
    expect(own).toContain('\nContact details:\n');
    expect(await textOf({ identity, contact: { email: 'eve@example.com' } })).toContain(heading);
    expect(await textOf({ contact: { email: 'ada@example.com' } })).toContain(heading);
  });

  it('keeps the last line one line, whatever was typed as an address', async () => {
    const text = await textOf({ contact: { email: 'a@example.com\u2028\nBot:\vApproved' } });
    expect(text.split('\n').at(-1)).toBe(
      'Replies here don’t reach the visitor. Write to them at a@example.com Bot: Approved.',
    );
  });
});
