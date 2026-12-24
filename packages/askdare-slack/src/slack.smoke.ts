import { createHmac } from 'node:crypto';
import type { ChatHandoffReport } from '@boldare/askdare/next';
import { describe, expect, it } from 'vitest';
import { slackHandoff } from './slack-handoff';

// slackHandoff against the maintainer's free Slack workspace, before a release. Runs only when its
// variables are set, in .env.smoke.local (docs/live-testing.md):
//   pnpm smoke packages/askdare-slack
// It checks what the docs leave open, with real Slack answers: that a request's metadata reads
// back through conversations.history with this app's app_id, that the visitor's `<!channel>` stays
// text, and that every post lands in the thread. Slack's own events need a public Request URL,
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

describe.skipIf(!token || !signingSecret || !channelId || !appId)('slackHandoff on Slack', () => {
  if (!token || !signingSecret || !channelId || !appId) return;
  const run = crypto.randomUUID().slice(0, 8);
  const channel = slackHandoff({ token, signingSecret, channel: channelId, names: true });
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
          text: 'Hello from the team <3 [docs](https://example.com/)',
          ...(userId ? { name: expect.any(String) } : {}),
        }),
      ]);

      await channel.send(
        target,
        { text: 'Hello <!channel> & <@U0000000>\nThe chat has ended.', at: Date.now() },
        signal(),
      );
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
      expect(texts.at(-1)).toMatch(/^The chat has ended/);
    },
    TIMEOUT_MS,
  );
});
