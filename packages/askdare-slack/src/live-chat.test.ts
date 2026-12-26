import { defineBot, defineForm, memoryConversations } from '@boldare/askdare';
import { createChatHandler } from '@boldare/askdare/next';
import { HttpResponse, http } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  BOT_TOKEN,
  CHANNEL,
  envelope,
  type FakeSlack,
  fakeSlack,
  SIGNING_SECRET,
  signedRequest,
} from './fake-slack';
import { INSTRUCTIONS } from './report-text';
import { slackAvailability } from './slack-availability';
import { CLOSING, slackLiveChannel } from './slack-live-channel';

// The adapter on h1's live chat path, through `createChatHandler` and nothing private: the button
// opens a thread in a fake Slack, the visitor writes through `POST /live`, a person's signed
// replies come in at `POST /api/chat/handoff/slack`, and a ✅ ends the chat. The model is a fake
// Responses API stream; nothing reaches the network.

const APP = 'https://app.example.com';
const BASE = `${APP}/api/chat`;
const INBOUND = `${BASE}/handoff/slack`;
const OPENAI = 'https://api.openai.test/v1';
const VISITOR_TEXT = 'visitor-private-words-42';
const PERSON_TEXT = 'person-private-reply-77';

const encoder = new TextEncoder();

/** A text-only Responses API stream, as the gateway reads it. */
function answer(text: string): ReadableStream<Uint8Array> {
  const usage = {
    input_tokens: 10,
    input_tokens_details: { cached_tokens: 0 },
    output_tokens: 2,
    output_tokens_details: { reasoning_tokens: 0 },
    total_tokens: 12,
  };
  const item = { id: 'msg_out', type: 'message', role: 'assistant' };
  const events = [
    { type: 'response.created', response: { id: 'resp_1', status: 'in_progress' } },
    {
      type: 'response.output_item.added',
      output_index: 0,
      item: { ...item, status: 'in_progress', content: [] },
    },
    {
      type: 'response.output_text.delta',
      item_id: 'msg_out',
      output_index: 0,
      content_index: 0,
      delta: text,
      logprobs: [],
    },
    {
      type: 'response.output_item.done',
      output_index: 0,
      item: {
        ...item,
        status: 'completed',
        content: [{ type: 'output_text', text, annotations: [], logprobs: [] }],
      },
    },
    {
      type: 'response.completed',
      response: { id: 'resp_1', object: 'response', status: 'completed', output: [], usage },
    },
  ];
  return new ReadableStream({
    start(controller) {
      for (const [index, event] of events.entries()) {
        const data = JSON.stringify({ ...event, sequence_number: index });
        controller.enqueue(encoder.encode(`event: ${event.type}\ndata: ${data}\n\n`));
      }
      controller.close();
    },
  });
}

const server = setupServer();
let slack: FakeSlack;
let logged: string[];

beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
beforeEach(() => {
  vi.stubEnv('NODE_ENV', 'test');
  vi.stubEnv('CHAT_SECRET', 'c2xhY2stbGl2ZS1jaGF0LXRlc3Qtc2VjcmV0LTEyMzQ1');
  vi.stubEnv('CHAT_SECRET_PREVIOUS', '');
  vi.stubEnv('OPENAI_API_KEY', 'sk-test-not-a-key');
  vi.stubEnv('OPENAI_BASE_URL', OPENAI);
  vi.stubEnv('IDENTITY_SECRET', '');
  slack = fakeSlack();
  server.use(
    ...slack.handlers,
    http.post(
      `${OPENAI}/responses`,
      () =>
        new HttpResponse(answer('Hello from the bot.'), {
          headers: { 'content-type': 'text/event-stream' },
        }),
    ),
  );
  logged = [];
  for (const method of ['error', 'warn', 'log', 'info'] as const) {
    vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
      logged.push(args.map(String).join(' '));
    });
  }
});
afterEach(() => {
  server.resetHandlers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});
afterAll(() => server.close());

function post(path: string, body: unknown, headers: Record<string, string> = {}): Request {
  return new Request(`${BASE}${path}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      origin: APP,
      host: 'app.example.com',
      ...headers,
    },
    body: JSON.stringify(body),
  });
}

interface LiveAnswer {
  readonly state: string;
  readonly messages: readonly { readonly text: string; readonly author?: string }[];
}

function setup(names = false, avatars = false, whole?: boolean) {
  const errors: string[] = [];
  const { POST } = createChatHandler({
    bots: [
      defineBot({
        id: 'support',
        model: 'test-model',
        instructions: 'Help.',
        handoff:
          whole === undefined
            ? { live: { names } }
            : { content: 'transcript', live: { names, wholeConversation: whole } },
      }),
    ],
    conversations: memoryConversations(),
    liveChannel: slackLiveChannel({
      token: BOT_TOKEN,
      signingSecret: SIGNING_SECRET,
      channel: CHANNEL,
      names,
      avatars,
    }),
    onError: (error) => {
      errors.push(`${error.code} ${error.message}`);
    },
  });
  const handle = (request: Request): Promise<Response> => POST(request);

  async function visitor() {
    const session = (await (await handle(post('/session', { botId: 'support' }))).json()) as {
      accessToken: string;
    };
    const auth = { authorization: `Bearer ${session.accessToken}` };
    const stream = await (
      await handle(post('/messages', { botId: 'support', text: 'Hi' }, auth))
    ).text();
    const resumeToken = /"resumeToken":"([^"]+)"/.exec(stream)?.[1];
    if (!resumeToken) throw new Error('no conversation');
    const live = async (fields: Record<string, unknown> = {}): Promise<Response> =>
      handle(post('/live', { botId: 'support', resumeToken, ...fields }, auth));
    const read = async (): Promise<LiveAnswer> => (await (await live()).json()) as LiveAnswer;
    const askForPerson = async (): Promise<unknown> =>
      (await handle(post('/handoff', { botId: 'support', resumeToken }, auth))).json();
    const say = async (text: string): Promise<string> =>
      (await handle(post('/messages', { botId: 'support', text, resumeToken }, auth))).text();
    return { live, read, askForPerson, say };
  }

  return { handle, visitor, errors };
}

const reply = (threadTs: string, fields: Record<string, unknown> = {}) =>
  envelope({
    type: 'message',
    channel: CHANNEL,
    user: 'U0PERSON01',
    text: PERSON_TEXT,
    ts: `${Number(threadTs.split('.')[0]) + 50}.000200`,
    thread_ts: threadTs,
    ...fields,
  });

const reaction = (ts: string) =>
  envelope({
    type: 'reaction_added',
    user: 'U0PERSON01',
    reaction: 'white_check_mark',
    item: { type: 'message', channel: CHANNEL, ts },
  });

describe('slackLiveChannel on the live chat path', () => {
  it('opens a thread, carries both sides, and ends on ✅', async () => {
    const { handle, visitor, errors } = setup();
    const chat = await visitor();
    expect(await chat.askForPerson()).toEqual({ state: 'waiting' });

    // The request, with the sealed reference in its metadata, and the instructions in its thread.
    const [request, instructions] = slack.callsOf('chat.postMessage');
    const metadata = request?.params['metadata'] as { event_payload: { ref: string } };
    expect(metadata.event_payload.ref).toMatch(/^[\w-]+\.[\w-]*\.[\w-]+\.[\w-]+\.[\w-]+$/);
    const ts = slack.messages[0]?.ts ?? '';
    expect(instructions?.params).toMatchObject({ thread_ts: ts, text: INSTRUCTIONS });

    // The visitor writes; Slack gets it escaped, in the thread.
    const sent = await chat.live({ text: `${VISITOR_TEXT} <!channel>` });
    expect(sent.status).toBe(200);
    expect(slack.callsOf('chat.postMessage').at(-1)?.params).toMatchObject({
      thread_ts: ts,
      text: `Visitor: ${VISITOR_TEXT} &lt;!channel&gt;`,
      parse: 'none',
      mrkdwn: false,
    });

    // A person replies in the thread: verified, acknowledged, applied after the response.
    const first = reply(ts, { text: `${PERSON_TEXT} *see* <https://example.com|docs>` });
    const acked = await handle(signedRequest(INBOUND, first));
    expect(acked.status).toBe(200);
    await vi.waitFor(async () => {
      const read = await chat.read();
      expect(read.state).toBe('live');
      expect(read.messages).toEqual([
        expect.objectContaining({
          author: 'person',
          text: `${PERSON_TEXT} **see** [docs](https://example.com/)`,
        }),
      ]);
    });

    // Slack's retry of the same event, and a forged one, change nothing.
    expect((await handle(signedRequest(INBOUND, first, { retryNum: 1 }))).status).toBe(200);
    const forged = reply(ts, { text: 'forged' });
    expect(
      (await handle(signedRequest(INBOUND, forged, { secret: 'not-the-secret' }))).status,
    ).toBe(401);
    // The bot's own posts come back with bot_id and are skipped.
    await handle(signedRequest(INBOUND, reply(ts, { bot_id: 'B0BOT00001', text: 'echo' })));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect((await chat.read()).messages).toHaveLength(1);

    // ✅ on any message of the thread, here the visitor's, ends it, and the thread is told.
    const visitorMessage = slack.messages.find((message) => message.text.includes(VISITOR_TEXT));
    expect(visitorMessage?.threadTs).toBe(ts);
    const done = await handle(signedRequest(INBOUND, reaction(visitorMessage?.ts ?? '')));
    expect(done.status).toBe(200);
    await vi.waitFor(async () => {
      expect((await chat.read()).state).toBe('ended');
    });
    await vi.waitFor(() => {
      expect(slack.callsOf('chat.postMessage').at(-1)?.params).toMatchObject({
        thread_ts: ts,
        text: CLOSING.person,
      });
    });

    // A reply after the end: the person learns the visitor is gone.
    await handle(
      signedRequest(INBOUND, reply(ts, { ts: `${Number(ts.split('.')[0]) + 90}.000100` })),
    );
    await vi.waitFor(() => {
      expect(slack.callsOf('chat.postMessage').at(-1)?.params).toMatchObject({
        thread_ts: ts,
        text: CLOSING.gone,
      });
    });
    // The visitor can't write into an ended chat.
    expect((await chat.live({ text: 'still there?' })).status).toBe(409);

    // One parent lookup for the whole chat, and no message text, token or secret in any log.
    expect(slack.callsOf('conversations.history')).toHaveLength(1);
    for (const line of [...logged, ...errors]) {
      for (const value of [VISITOR_TEXT, PERSON_TEXT, BOT_TOKEN, SIGNING_SECRET]) {
        expect(line).not.toContain(value);
      }
    }
  });

  it("shows the person's display name for a bot with names on", async () => {
    slack.users.set('U0PERSON01', { id: 'U0PERSON01', profile: { display_name: 'Anna K' } });
    const { handle, visitor } = setup(true);
    const chat = await visitor();
    await chat.askForPerson();
    const ts = slack.messages[0]?.ts ?? '';
    await handle(signedRequest(INBOUND, reply(ts)));
    await vi.waitFor(async () => {
      expect((await chat.read()).messages).toEqual([
        expect.objectContaining({ name: 'Anna K', text: PERSON_TEXT }),
      ]);
    });
  });

  it("shows the person's Slack picture with avatars on, and lets the embed page load it", async () => {
    const PICTURE = 'https://avatars.slack-edge.com/2026-12-01/1234_abcdef_72.png';
    slack.users.set('U0PERSON01', {
      id: 'U0PERSON01',
      profile: { display_name: 'Anna K', image_72: PICTURE },
    });
    const { handle, visitor } = setup(true, true);
    const chat = await visitor();
    await chat.askForPerson();
    const ts = slack.messages[0]?.ts ?? '';
    await handle(signedRequest(INBOUND, reply(ts)));
    await vi.waitFor(async () => {
      expect((await chat.read()).messages).toEqual([
        expect.objectContaining({ name: 'Anna K', avatar: PICTURE }),
      ]);
    });
  });

  describe('with handoff.live.wholeConversation', () => {
    const OLD_TEXT = 'old-private-words-91';
    /** Four long messages: the request keeps the newest, and the rest takes one earlier post. */
    async function longChat(whole: boolean) {
      const { visitor, errors } = setup(false, false, whole);
      const chat = await visitor();
      for (const n of [1, 2, 3, 4]) {
        const words = 'words '.repeat(230);
        await chat.say(`${n === 1 ? `${OLD_TEXT} <!channel> ` : ''}Long message ${n}: ${words}`);
      }
      expect(await chat.askForPerson()).toEqual({ state: 'waiting' });
      return { chat, errors };
    }

    it('posts the earlier messages in the request thread after the instructions', async () => {
      const { errors } = await longChat(true);
      const ts = slack.messages[0]?.ts ?? '';
      await vi.waitFor(() => expect(slack.callsOf('chat.postMessage')).toHaveLength(3), {
        timeout: 5_000,
      });
      const [request, instructions, earlier] = slack.callsOf('chat.postMessage');
      expect(String(request?.params['text'])).toContain('Long message 4');
      expect(String(request?.params['text'])).not.toContain(OLD_TEXT);
      expect(instructions?.params).toMatchObject({ thread_ts: ts, text: INSTRUCTIONS });
      expect(earlier?.params).toMatchObject({ thread_ts: ts, parse: 'none', mrkdwn: false });
      const text = String(earlier?.params['text']);
      expect(text.startsWith('Earlier in this conversation (1 of 1):\n\nVisitor:\n&gt; Hi\n')).toBe(
        true,
      );
      expect(text).toContain(`&gt; ${OLD_TEXT} &lt;!channel&gt; Long message 1`);
      // Nothing posted twice: the thread stops where the request starts.
      const requestText = String(request?.params['text']);
      for (const n of [1, 2, 3, 4]) {
        const where = [text, requestText].filter((each) => each.includes(`Long message ${n}:`));
        expect(where, `message ${n}`).toHaveLength(1);
      }
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(slack.callsOf('chat.postMessage')).toHaveLength(3);
      for (const line of [...logged, ...errors]) expect(line).not.toContain(OLD_TEXT);
      expect(errors).toEqual([]);
    });

    it('posts exactly the request and the instructions without it, as before', async () => {
      await longChat(false);
      await new Promise((resolve) => setTimeout(resolve, 1_200));
      expect(slack.callsOf('chat.postMessage').map((call) => call.params['thread_ts'])).toEqual([
        undefined,
        slack.messages[0]?.ts,
      ]);
      expect(slack.callsOf('chat.postMessage')[1]?.params['text']).toBe(INSTRUCTIONS);
    });
  });

  it("refuses an inbound request that isn't Slack's with a bare 401", async () => {
    const { handle } = setup();
    const unsigned = new Request(INBOUND, { method: 'POST', body: '{}' });
    const refused = await handle(unsigned);
    expect(refused.status).toBe(401);
    expect(await refused.text()).not.toMatch(/signed|Slack/);
    const challenge = { type: 'url_verification', challenge: 'abc123', token: 'x' };
    const verified = await handle(signedRequest(INBOUND, challenge));
    expect(await verified.text()).toBe('abc123');
  });
});

describe('slackAvailability as handoff.available', () => {
  const PERSON = 'U0PERSON01';
  const contact = defineForm({
    name: 'contact',
    model: false,
    title: { en: 'Contact', pl: 'Kontakt' },
    fields: [
      { name: 'email', type: 'email', label: 'Email', required: true },
      { name: 'message', type: 'textarea', label: 'Message' },
    ],
  });

  /** A handler for one bot, whose availability is asked of the fake Slack. */
  function availabilitySetup(kind: 'live' | 'form' | 'one-way') {
    const sent: unknown[] = [];
    const available = slackAvailability({ token: BOT_TOKEN, people: [PERSON] });
    const { POST } = createChatHandler({
      bots: [
        defineBot({
          id: 'support',
          model: 'test-model',
          instructions: 'Help.',
          ...(kind === 'form' ? { forms: [contact] } : {}),
          handoff: {
            available,
            ...(kind === 'one-way' ? {} : { live: true }),
            ...(kind === 'form' ? { form: 'contact' } : {}),
          },
        }),
      ],
      conversations: memoryConversations(),
      ...(kind === 'one-way'
        ? {
            onHandoff: (report: unknown) => {
              sent.push(report);
            },
          }
        : {
            liveChannel: slackLiveChannel({
              token: BOT_TOKEN,
              signingSecret: SIGNING_SECRET,
              channel: CHANNEL,
            }),
          }),
      onLead: () => undefined,
      onError: () => undefined,
    });
    const handle = (request: Request): Promise<Response> => POST(request);

    async function askForPerson(): Promise<unknown> {
      const session = (await (await handle(post('/session', { botId: 'support' }))).json()) as {
        accessToken: string;
      };
      const auth = { authorization: `Bearer ${session.accessToken}` };
      const stream = await (
        await handle(post('/messages', { botId: 'support', text: 'Hi' }, auth))
      ).text();
      const resumeToken = /"resumeToken":"([^"]+)"/.exec(stream)?.[1];
      if (!resumeToken) throw new Error('no conversation');
      return (await handle(post('/handoff', { botId: 'support', resumeToken }, auth))).json();
    }

    return { askForPerson, sent };
  }

  it('says unavailable to a live bot while the person is away, and posts nothing', async () => {
    slack.presence.set(PERSON, 'away');
    const { askForPerson } = availabilitySetup('live');
    expect(await askForPerson()).toEqual({ state: 'unavailable' });
    expect(slack.callsOf('users.getPresence')).toHaveLength(1);
    expect(slack.callsOf('chat.postMessage')).toEqual([]);
  });

  it('opens the live chat while the person is active', async () => {
    slack.presence.set(PERSON, 'active');
    const { askForPerson } = availabilitySetup('live');
    expect(await askForPerson()).toEqual({ state: 'waiting' });
    expect(slack.callsOf('chat.postMessage').length).toBeGreaterThan(0);
  });

  it('offers the form as a message to leave while the person is away', async () => {
    slack.presence.set(PERSON, 'away');
    const { askForPerson } = availabilitySetup('form');
    expect(await askForPerson()).toMatchObject({
      state: 'requested',
      form: { name: 'contact', purpose: 'message' },
    });
    expect(slack.callsOf('chat.postMessage')).toEqual([]);
  });

  it('says unavailable to a one-way bot while the person is away, and sends while active', async () => {
    slack.presence.set(PERSON, 'away');
    const away = availabilitySetup('one-way');
    expect(await away.askForPerson()).toEqual({ state: 'unavailable' });
    expect(away.sent).toEqual([]);

    slack.presence.set(PERSON, 'active');
    const active = availabilitySetup('one-way');
    expect(await active.askForPerson()).toEqual({ state: 'sent' });
    expect(active.sent).toHaveLength(1);
  });
});
