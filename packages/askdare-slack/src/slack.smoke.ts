import { createHmac } from 'node:crypto';
import type { ChatHandoffReport, LiveEarlierMessage } from '@boldare/askdare/next';
import { describe, expect, it, vi } from 'vitest';
import { slackAvailability } from './slack-availability';
import { slackLiveChannel } from './slack-live-channel';
import { CONSOLE_LABEL } from './text';

// slackLiveChannel against the maintainer's free Slack workspace, before a release. Runs only when its
// variables are set, in .env.smoke.local (docs/live-testing.md):
//   pnpm smoke packages/askdare-slack
// It checks what the docs leave open, with real Slack answers: that a request's metadata reads
// back through conversations.history with this app's app_id, that the visitor's `<!channel>` stays
// text, that Slack takes a quote of 4,000 characters and one full of mentions' first characters,
// that every post lands in the thread, that a reply from the admin console arrives there quoted
// under its label with no mention read in it, and that a long earlier conversation follows a
// request there, each message once. Slack's own events need a public Request URL,
// which the manual run in docs/live-testing.md covers; here they are signed with the real secret.
const env = process.env;
const token = env['SMOKE_SLACK_TOKEN'];
const signingSecret = env['SMOKE_SLACK_SIGNING_SECRET'];
const channelId = env['SMOKE_SLACK_CHANNEL'];
const appId = env['SMOKE_SLACK_APP_ID'];
const userId = env['SMOKE_SLACK_USER_ID'];
const TIMEOUT_MS = 30_000;

/** Signs an event as Slack would, with the app's real signing secret. */
function signed(secret: string, event: Record<string, unknown>): Request {
  const body = JSON.stringify({
    type: 'event_callback',
    api_app_id: appId,
    team_id: 'T0SMOKE',
    event_id: `Ev${crypto.randomUUID().replace(/-/g, '').slice(0, 20)}`,
    event_time: Math.floor(Date.now() / 1000),
    event,
  });
  const timestamp = String(Math.floor(Date.now() / 1000));
  const signature = `v0=${createHmac('sha256', secret).update(`v0:${timestamp}:${body}`).digest('hex')}`;
  return new Request('https://smoke.example/api/chat/handoff/slack', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-slack-request-timestamp': timestamp,
      'x-slack-signature': signature,
    },
    body,
  });
}

/** The thread's messages, read with conversations.replies for the test only. */
async function thread(
  bot: string,
  channel: string,
  ts: string,
): Promise<{ text: string; blocks?: unknown[] }[]> {
  const response = await fetch('https://slack.com/api/conversations.replies', {
    method: 'POST',
    headers: {
      authorization: `Bearer ${bot}`,
      'content-type': 'application/x-www-form-urlencoded',
    },
    body: new URLSearchParams({ channel, ts }).toString(),
    signal: AbortSignal.timeout(10_000),
  });
  const answer = (await response.json()) as {
    ok: boolean;
    messages?: { text: string; blocks?: unknown[] }[];
  };
  expect(answer.ok).toBe(true);
  return answer.messages ?? [];
}

/** The text of a post's quote, its elements joined; undefined without one. */
function quoteText(blocks: readonly unknown[] = []): string | undefined {
  type Part = { type?: string; text?: string; elements?: readonly Part[] };
  const quote = (blocks as readonly Part[])
    .flatMap((block) => block.elements ?? [])
    .find((part) => part.type === 'rich_text_quote');
  return quote?.elements?.map((part) => part.text ?? '').join('');
}

describe.skipIf(!token || !signingSecret || !channelId || !appId)(
  'slackLiveChannel on Slack',
  () => {
    if (!token || !signingSecret || !channelId || !appId) return;
    const run = crypto.randomUUID().slice(0, 8);
    const channel = slackLiveChannel({ token, signingSecret, channel: channelId, names: true });
    const report: ChatHandoffReport = {
      id: `askdare-smoke-${run}`,
      bot: 'smoke',
      version: 'default',
      locale: 'en',
      createdAt: Date.now(),
      trigger: 'visitor',
      reason: 'visitor_asked',
      visitor: `v_${run}`,
      conversationId: `conv_${run}`,
      available: true,
      contact: { email: `askdare-smoke-${run}@example.com` },
      summary: 'Smoke test <!channel> <@U0000000> & <https://example.com|a link>',
    };
    // Shaped like a sealed reference (a compact JWE); the adapter treats it as opaque.
    const ref = `eyJhbGciOiJkaXIifQ..${run}.c21va2U.dGFn`;
    const signal = (): AbortSignal => AbortSignal.timeout(10_000);

    it(
      'posts a one-way request with no thread',
      async () => {
        const target = await channel.open(report);
        expect(target).toMatch(new RegExp(`^${channelId}:\\d+\\.\\d+$`));
      },
      TIMEOUT_MS,
    );

    it(
      'opens a live chat, reads its reference back, and carries both sides',
      async () => {
        const target = await channel.open(report, { ref, signal: signal() });
        const [, ts = ''] = target.split(':');

        // A person's reply: conversations.history must hand back the metadata and this app's ID.
        const replied = await channel.receive(
          signed(signingSecret, {
            type: 'message',
            channel: channelId,
            user: userId ?? 'U0SMOKE01',
            text: 'Hello from the team &lt;3 <https://example.com|docs>',
            ts: `${Number(ts.split('.')[0]) + 1}.000100`,
            thread_ts: ts,
          }),
        );
        expect(replied.response.status).toBe(200);
        expect(replied.events).toEqual([
          expect.objectContaining({
            kind: 'message',
            ref,
            target,
            // Markdown, so what the person typed is escaped.
            text: 'Hello from the team \\<3 [docs](https://example.com/)',
            ...(userId ? { name: expect.any(String) } : {}),
          }),
        ]);

        await channel.send(
          target,
          { text: 'Hello <!channel> & <@U0000000>\nThe chat has ended.', at: Date.now() },
          signal(),
        );
        // What Slack's docs leave open: the size of a quote (a message at the default
        // `maxInputChars`), and text full of what starts a mention, a channel or a command.
        const long = `${`${run} `.repeat(500).slice(0, 3_996)} end`;
        const marked = `${run} ${'<!channel> <@U0000000> <#C0000000> <!'.repeat(20)}`;
        for (const text of [long, marked]) {
          await channel.send(target, { text, at: Date.now() }, signal());
        }
        const ended = await channel.receive(
          signed(signingSecret, {
            type: 'reaction_added',
            user: userId ?? 'U0SMOKE01',
            reaction: 'white_check_mark',
            item: { type: 'message', channel: channelId, ts },
          }),
        );
        expect(ended.events).toEqual([expect.objectContaining({ kind: 'end', ref, target })]);
        await channel.close(target, 'person', signal());

        // In Slack: the instructions, the visitor's text as typed (no mention), the closing line.
        const messages = await thread(token, channelId, ts);
        const texts = messages.map((message) => message.text);
        expect(texts[0]).not.toContain(`conv_${run}`);
        const line = 'Visitor: Hello &lt;!channel&gt; &amp; &lt;@U0000000&gt; The chat has ended.';
        expect(texts).toContain(line);
        // Slack kept the quote, and read no mention or link in it.
        const quote = JSON.stringify(messages.find((message) => message.text === line)?.blocks);
        expect(quote).toContain('"rich_text_quote"');
        expect(quote).not.toMatch(/"type":"(user|usergroup|channel|broadcast|link)"/);
        // The long and the marked message arrived whole, each in one post and in the quote. A failure
        // here may mean that Slack refused the quote and the labelled line went in its place.
        for (const text of [long, marked]) {
          const posts = messages.filter((message) => quoteText(message.blocks) === text);
          expect(posts).toHaveLength(1);
          expect(posts[0]?.text).toMatch(/^Visitor: /);
          expect(JSON.stringify(posts[0]?.blocks)).not.toMatch(
            /"type":"(user|usergroup|channel|broadcast|link)"/,
          );
        }
        // The instructions, three messages and the closing line under the request: none was split.
        expect(messages).toHaveLength(6);
        expect(texts.at(-1)).toMatch(/^The chat has ended/);
      },
      TIMEOUT_MS,
    );

    it(
      'posts a reply from the admin console in the thread, quoted under its label',
      async () => {
        const target = await channel.open(report, { ref, signal: signal() });
        const [, ts = ''] = target.split(':');
        if (!channel.post) throw new Error('slackLiveChannel has no post()');
        const text = `${run} from the console\n<!channel> <@U0000000> <#C0000000> <!`;
        await channel.post(target, { text, name: 'Anna Kowalska', at: Date.now() }, signal());

        const messages = await thread(token, channelId, ts);
        const posts = messages.filter((message) => quoteText(message.blocks) === text);
        expect(posts).toHaveLength(1);
        expect(posts[0]?.text).toMatch(new RegExp(`^${CONSOLE_LABEL}, by Anna Kowalska: `));
        expect(JSON.stringify(posts[0]?.blocks)).not.toMatch(
          /"type":"(user|usergroup|channel|broadcast|link)"/,
        );
        await channel.close(target, 'person', signal());
      },
      TIMEOUT_MS,
    );

    it('posts a long earlier conversation in the thread, each message once beside the request', async () => {
      // About 30,000 characters: several posts, a second apart.
      const earlier: LiveEarlierMessage[] = Array.from({ length: 40 }, (_, index) => ({
        role: index % 2 === 0 ? 'user' : 'assistant',
        ...(index === 9 ? { author: 'person' as const } : {}),
        text: `${run} message ${index + 1}: <!channel> & <@U0000000>\n${'words '.repeat(120)}`,
      }));
      const withTranscript: ChatHandoffReport = {
        ...report,
        transcript: earlier.slice(-10).map(({ role, text }) => ({ role, text })),
      };
      const target = await channel.open(withTranscript, { ref, signal: signal() });
      const [, ts = ''] = target.split(':');
      if (!channel.earlier) throw new Error('slackLiveChannel has no earlier()');
      let asked = 0;
      await channel.earlier(
        target,
        {
          report: withTranscript,
          messages: earlier,
          omitted: { messages: 3, exact: true },
          active: async () => {
            asked += 1;
            return true;
          },
        },
        AbortSignal.timeout(150_000),
      );

      const messages = await thread(token, channelId, ts);
      const posts = messages.filter((message) =>
        message.text.startsWith('Earlier in this conversation ('),
      );
      expect(posts.length).toBeGreaterThan(1);
      expect(posts).toHaveLength(asked);
      expect(posts[0]?.text).toContain('3 earlier messages were left out.');
      const both = [messages[0]?.text ?? '', ...posts.map((post) => post.text)].join('\n');
      for (let n = 1; n <= earlier.length; n += 1) {
        expect(both.split(`${run} message ${n}:`), `message ${n}`).toHaveLength(2);
      }
      // Slack kept every post within its limit and read no mention in any of them.
      for (const post of posts) {
        expect(post.text.length).toBeLessThanOrEqual(4_000);
        expect(post.text).toContain('&lt;!channel&gt;');
        expect(post.text).not.toMatch(/<!channel>|<@U0000000>/);
      }
    }, 90_000);
  },
);

// slackAvailability with real Slack answers: needs only the token (with users:read, and dnd:read
// for the last case) and your member ID. Whether you count as active depends on you, so it checks
// that an answer comes in time, not which one.
describe.skipIf(!token || !userId)('slackAvailability on Slack', () => {
  if (!token || !userId) return;
  const context = { bot: 'smoke', locale: 'en' };

  /** Runs `work` with console.warn recorded, and how long it took. */
  async function watched<T>(
    work: () => Promise<T>,
  ): Promise<{ value: T; ms: number; warnings: string[] }> {
    const warnings: string[] = [];
    const spy = vi.spyOn(console, 'warn').mockImplementation((...args: unknown[]) => {
      warnings.push(args.map(String).join(' '));
    });
    const started = Date.now();
    try {
      const value = await work();
      return { value, ms: Date.now() - started, warnings };
    } finally {
      spy.mockRestore();
    }
  }

  it(
    'answers for a real person within two seconds, with no warning',
    async () => {
      const check = slackAvailability({ token, people: [userId] });
      const { value, ms, warnings } = await watched(() => check(context));
      expect(typeof value).toBe('boolean');
      expect(ms).toBeLessThan(2000);
      expect(warnings).toEqual([]);
    },
    TIMEOUT_MS,
  );

  it(
    'warns with user_not_found for a made-up ID, and names no ID',
    async () => {
      const madeUp = 'U0NOSUCHPERSON9';
      const check = slackAvailability({ token, people: [madeUp] });
      const { value, warnings } = await watched(() => check(context));
      expect(value).toBe(false);
      expect(warnings).toHaveLength(1);
      expect(warnings[0]).toContain('user_not_found');
      expect(warnings[0]).not.toContain(madeUp);
      expect(warnings[0]).not.toContain(token);
    },
    TIMEOUT_MS,
  );

  it(
    "answers within two seconds with doNotDisturb: 'unavailable'",
    async () => {
      const check = slackAvailability({ token, people: [userId], doNotDisturb: 'unavailable' });
      const { value, ms, warnings } = await watched(() => check(context));
      expect(typeof value).toBe('boolean');
      expect(ms).toBeLessThan(2000);
      // A warning here most likely means the app lacks dnd:read.
      expect(warnings).toEqual([]);
    },
    TIMEOUT_MS,
  );
});
