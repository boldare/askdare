import type {
  ChatHandoffReport,
  LiveChannel,
  LiveEndReason,
  LiveEvent,
} from '@boldare/askdare/next';
import { type CallContext, slackCall } from './api';
import { Bounded } from './bounded';
import { parseCredential, parseToken } from './credential';
import { earlierPosts } from './earlier-posts';
import { USER } from './member-id';
import { INSTRUCTIONS, reportText } from './report-text';
import { verifySlackSignature } from './signature';
import { SlackChannelError } from './slack-error';
import { consoleMessage, fromSlack, visitorMessage } from './text';

export interface SlackLiveChannelOptions {
  /** The app's bot token (`xoxb-…`), from your app's environment. */
  readonly token: string;
  /** The app's signing secret, from your app's environment: it verifies Slack's requests. */
  readonly signingSecret: string;
  /**
   * The channel the requests go to: a channel ID such as `C0123456789` (not its name), or a
   * function of the bot's ID, for a channel per bot. Invite the app to each channel.
   */
  readonly channel: string | ((bot: string) => string);
  /**
   * Read each person's full name (or, without one, their display name) with `users.info`, which
   * needs the `users:read` scope. The chat shows it only for a bot with `handoff.live.names`.
   * Default `false`.
   */
  readonly names?: boolean | undefined;
  /**
   * Show each person's Slack picture in the chat, read with `users.info` (`users:read`) as the
   * names are, for a bot with `handoff.live.names`. The visitor's browser loads it from Slack's
   * servers, which then see the visitor's IP address. Default `false`: initials instead.
   */
  readonly avatars?: boolean | undefined;
}

/** How long the adapter's calls may take. Tests pass smaller values. */
export interface SlackTimings {
  /**
   * `open`, `send`, `post` or `close`, a retry included, within core's ten seconds, and each
   * earlier post.
   */
  readonly budgetMs: number;
  /** One request. */
  readonly timeoutMs: number;
  /** The time a `429`'s retry needs after its wait. */
  readonly minRetryMs: number;
  /** Everything `receive` asks Slack, so it answers within Slack's three seconds. */
  readonly receiveBudgetMs: number;
  /**
   * The least time between the starts of two earlier posts, and before the first: Slack takes
   * about one message a second per channel.
   */
  readonly postIntervalMs: number;
}

const TIMINGS: SlackTimings = {
  budgetMs: 9000,
  timeoutMs: 4000,
  minRetryMs: 500,
  receiveBudgetMs: 2200,
  postIntervalMs: 1000,
};

const PREFIX = '[askdare] slackLiveChannel:';
/** The route segment: `POST <basePath>/handoff/slack`. */
const NAME = 'slack';
/** The metadata's event type, and how a request message is told from other messages. */
const EVENT_TYPE = 'askdare_handoff';
/** The largest request `receive` reads, as core's route caps it. */
const MAX_BODY_BYTES = 64 * 1024;
/** Threads and people an instance remembers. */
const MAX_CACHED = 2000;
/** How long a display name is kept. */
const NAME_TTL_MS = 60 * 60 * 1000;
/** Where Slack serves the pictures people upload: the only pictures the chat may load. */
const AVATAR_ORIGIN = 'https://*.slack-edge.com';
const AVATAR_URL = /^https:\/\/[a-z0-9-]+(\.[a-z0-9-]+)*\.slack-edge\.com\/[\w\-.~/%]*$/;

/** A public or private channel's ID. */
const CHANNEL = /^[CG][A-Z0-9]{6,20}$/;
const TS = /^\d{1,12}\.\d{1,9}$/;
const APP = /^A[A-Z0-9]{2,20}$/;
const EVENT_ID = /^[A-Za-z0-9]{1,128}$/;
const REFERENCE = /^[A-Za-z0-9_.-]{1,4096}$/;
const TARGET = /^([CG][A-Z0-9]{6,20}):(\d{1,12}\.\d{1,9})$/;
const CHALLENGE = /^[\x21-\x7e]{1,512}$/;

/**
 * What the person reads in the thread when the chat ends, by reason. A plain sentence, as the
 * add-on's other sentences are: only words someone typed come as a quote under their label, the
 * visitor's (`visitorMessage`) and the replies written in the admin console (`consoleMessage`).
 */
export const CLOSING: Readonly<Record<LiveEndReason, string>> = {
  person:
    'The chat has ended, and the visitor is back with the bot. Replies here no longer reach them.',
  idle: 'The chat ended because nobody wrote for a while. Replies here no longer reach the visitor.',
  missed:
    'Nobody joined in time, so the visitor was told the team will get back to them if they left a way to reach them. Replies here no longer reach the visitor.',
  gone: 'This chat is over, or the visitor’s conversation was deleted. Replies here no longer reach the visitor.',
};
/** The answer to a file in a live chat's thread. */
export const FILES_NOTICE =
  'Files don’t reach the visitor. Write your answer as text in this thread.';
/** The thread's last word when the earlier messages stop on a failure or the deadline. */
export const EARLIER_MISSING = 'Earlier messages are missing here: the rest couldn’t be posted.';

/** The fields every post sends: plain text, nothing parsed, linked or unfurled. */
const PLAIN = {
  parse: 'none',
  mrkdwn: false,
  unfurl_links: false,
  unfurl_media: false,
} as const;

type Json = Readonly<Record<string, unknown>>;

const isObject = (value: unknown): value is Json => typeof value === 'object' && value !== null;
const text = (value: unknown, pattern: RegExp): string | undefined =>
  typeof value === 'string' && pattern.test(value) ? value : undefined;

/** The first message of a `conversations.history` or `conversations.replies` answer. */
function firstMessage(answer: Json): Json | undefined {
  const messages = answer['messages'];
  return Array.isArray(messages) && isObject(messages[0]) ? messages[0] : undefined;
}

/** The sealed reference of a request message this app posted, or null for any other message. */
function requestRef(message: Json, appId: string): string | null {
  const metadata = isObject(message['metadata']) ? message['metadata'] : undefined;
  const payload = isObject(metadata?.['event_payload']) ? metadata['event_payload'] : undefined;
  const profile = isObject(message['bot_profile']) ? message['bot_profile'] : undefined;
  const poster = text(message['app_id'], APP) ?? text(profile?.['app_id'], APP);
  // Any app in the workspace can post metadata; only this app's requests count.
  if (metadata?.['event_type'] !== EVENT_TYPE || poster !== appId) return null;
  return text(payload?.['ref'], REFERENCE) ?? null;
}

function parseChannel(value: unknown): string | ((bot: string) => string) {
  if (typeof value === 'function') return value as (bot: string) => string;
  if (typeof value === 'string' && CHANNEL.test(value)) return value;
  throw new TypeError(
    `${PREFIX} \`channel\` takes a channel ID such as C0123456789 (not its name), or a function of the bot's ID.`,
  );
}

/** Reads at most `MAX_BODY_BYTES` of the body, as bytes. */
async function rawBody(request: Request): Promise<Uint8Array> {
  const declared = Number(request.headers.get('content-length') ?? '0');
  if (declared > MAX_BODY_BYTES) throw new SlackChannelError('The request is too large.');
  const reader = request.body?.getReader();
  if (!reader) return new Uint8Array();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_BODY_BYTES) {
      await reader.cancel().catch(() => undefined);
      throw new SlackChannelError('The request is too large.');
    }
    chunks.push(value);
  }
  const body = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return body;
}

/** Waits `ms`, or rejects with the signal's reason once it aborts. */
function pause(ms: number, signal: AbortSignal): Promise<void> {
  signal.throwIfAborted();
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(done, ms);
    function done(): void {
      signal.removeEventListener('abort', stop);
      resolve();
    }
    function stop(): void {
      clearTimeout(timer);
      reject(signal.reason);
    }
    signal.addEventListener('abort', stop, { once: true });
  });
}

function parseTarget(target: string): { readonly channel: string; readonly ts: string } {
  const match = TARGET.exec(target);
  if (!match?.[1] || !match[2]) {
    throw new SlackChannelError('The target is not a Slack thread (<channel>:<ts>).');
  }
  return { channel: match[1], ts: match[2] };
}

/** What the parent lookup found: the sealed reference, nothing (not ours), or a failure. */
type Parent = { readonly ref: string } | 'none' | 'failed';
/** The chat a message belongs to: its thread's reference and `ts`, nothing, or a failure. */
type Thread = { readonly ref: string; readonly threadTs: string } | 'none' | 'failed';
/** Slack's codes for a message that is gone: nothing to fix in the setup. */
const GONE: ReadonlySet<string> = new Set(['thread_not_found', 'message_not_found']);
/** Slack's codes for blocks it doesn't take. */
const BLOCKS_REFUSED: ReadonlySet<string> = new Set([
  'invalid_blocks',
  'invalid_blocks_format',
  'msg_blocks_too_long',
]);

/** `slackLiveChannel` with its timings as a parameter, for the tests. */
export function createSlackLiveChannel(
  options: SlackLiveChannelOptions,
  timings: SlackTimings,
): LiveChannel {
  const token = parseToken(PREFIX, options.token);
  const signingSecret = parseCredential(PREFIX, 'signingSecret', options.signingSecret);
  const channelOption = parseChannel(options.channel);
  const names = options.names === true;
  const avatars = options.avatars === true;
  /** `<channel>:<ts>` of a top-level message → its reference, or null when it isn't a request. */
  const parents = new Bounded<string | null>(MAX_CACHED);
  /** `<channel>:<ts>` of a message in a thread this instance posted or saw → the thread's `ts`. */
  const threads = new Bounded<string>(MAX_CACHED);
  const people = new Bounded<{
    readonly name: string | undefined;
    readonly avatar: string | undefined;
    readonly at: number;
  }>(MAX_CACHED);
  /** Events whose files notice this instance posted, so Slack's retries don't post it again. */
  const notified = new Bounded<true>(MAX_CACHED);
  /** Slack's error codes already warned about, once per instance. */
  const warned = new Set<string>();

  /**
   * A refusal for good, such as `missing_scope` or `not_in_channel`, makes replies and ✅ do
   * nothing: say so once per error code. The warning holds the method, Slack's error code and a
   * hint, never a token, a channel, a message's text or a person.
   */
  function warnOnce(error: unknown): void {
    const code = error instanceof SlackChannelError ? (error.code ?? error.message) : 'unknown';
    if (warned.has(code)) return;
    warned.add(code);
    const reason = error instanceof SlackChannelError ? error.message : 'Slack could not be read.';
    const scopes =
      code === 'missing_scope'
        ? ' Reading a request needs channels:history, or groups:history for a private channel.'
        : '';
    console.warn(
      `${PREFIX} replies and ✅ in Slack are ignored until this is fixed: ${reason}${scopes}`,
    );
  }

  const context = (
    signal: AbortSignal | undefined,
    budgetMs: number,
    retry: boolean,
  ): CallContext => ({
    token,
    signal,
    deadline: Date.now() + budgetMs,
    timeoutMs: timings.timeoutMs,
    retry,
    minRetryMs: timings.minRetryMs,
  });

  function channelFor(bot: string): string {
    const channel = typeof channelOption === 'function' ? channelOption(bot) : channelOption;
    if (typeof channel !== 'string' || !CHANNEL.test(channel)) {
      throw new SlackChannelError(
        `\`channel\` gave no channel ID for the bot ${JSON.stringify(bot)}: it takes an ID such as C0123456789.`,
      );
    }
    return channel;
  }

  /** Posts plain text; resolves to the message's channel and `ts`. */
  async function postMessage(
    fields: Json,
    call: CallContext,
  ): Promise<{ readonly channel: string; readonly ts: string }> {
    const answer = await slackCall('chat.postMessage', { ...fields, ...PLAIN }, call);
    const ts = text(answer['ts'], TS);
    const channel = text(answer['channel'], CHANNEL) ?? (fields['channel'] as string);
    if (ts === undefined) {
      throw new SlackChannelError("Slack's answer to chat.postMessage had no message timestamp.");
    }
    return { channel, ts };
  }

  /**
   * The request message at `<channel>:<ts>`, read once with `conversations.history` and kept: its
   * sealed reference when it is a request this app posted, `none` otherwise.
   */
  async function parent(
    channel: string,
    ts: string,
    appId: string,
    call: CallContext,
  ): Promise<Parent> {
    const key = `${channel}:${ts}`;
    if (parents.has(key)) {
      const ref = parents.get(key);
      return typeof ref === 'string' ? { ref } : 'none';
    }
    let answer: Json;
    try {
      answer = await slackCall(
        'conversations.history',
        { channel, latest: ts, inclusive: true, limit: 1, include_all_metadata: true },
        call,
      );
    } catch (error) {
      if (error instanceof SlackChannelError && error.transient) return 'failed';
      warnOnce(error);
      return 'none';
    }
    const message = firstMessage(answer);
    // `latest` with `inclusive` returns the message at `ts`, or an older one when `ts` is a reply
    // or gone: only the message itself counts.
    const ref = message && message['ts'] === ts ? requestRef(message, appId) : null;
    parents.set(key, ref);
    return ref === null ? 'none' : { ref };
  }

  /**
   * The live chat of the message at `<channel>:<ts>`, for a ✅ on it: the request itself, or any
   * message in its thread. The thread is known from this instance's posts and the replies it has
   * seen; otherwise `conversations.replies` (the same `channels:history` scope) reads it once,
   * with the thread's parent first. The parent is then checked as for a reply.
   */
  async function chatOf(
    channel: string,
    ts: string,
    appId: string,
    call: CallContext,
  ): Promise<Thread> {
    const key = `${channel}:${ts}`;
    let threadTs = parents.has(key) ? ts : threads.get(key);
    if (threadTs === undefined) {
      let answer: Json;
      try {
        answer = await slackCall(
          'conversations.replies',
          { channel, ts, limit: 1, include_all_metadata: true },
          call,
        );
      } catch (error) {
        if (error instanceof SlackChannelError && error.transient) return 'failed';
        if (!(error instanceof SlackChannelError && GONE.has(error.code ?? ''))) warnOnce(error);
        return 'none';
      }
      const first = firstMessage(answer);
      const firstTs = text(first?.['ts'], TS);
      // A message with no replies has no `thread_ts`: it is its own thread.
      threadTs = text(first?.['thread_ts'], TS) ?? (firstTs === ts ? ts : undefined);
      if (!first || threadTs === undefined) return 'none';
      threads.set(key, threadTs);
      const threadKey = `${channel}:${threadTs}`;
      if (firstTs === threadTs && !parents.has(threadKey)) {
        parents.set(threadKey, requestRef(first, appId));
      }
    }
    const found = await parent(channel, threadTs, appId, call);
    return typeof found === 'string' ? found : { ref: found.ref, threadTs };
  }

  /** Remembers the thread of a message this instance posted or saw, for a ✅ on it. */
  const remember = (channel: string, ts: string, threadTs: string): void => {
    threads.set(`${channel}:${ts}`, threadTs);
  };

  /** The person's display name and picture, read with `users.info` and kept for an hour. */
  async function personOf(
    user: string,
    call: CallContext,
  ): Promise<{ readonly name?: string; readonly avatar?: string }> {
    const known = people.get(user);
    if (known && Date.now() - known.at < NAME_TTL_MS) return shown(known);
    try {
      const answer = await slackCall('users.info', { user }, call);
      const found = isObject(answer['user']) ? answer['user'] : {};
      const profile = isObject(found['profile']) ? found['profile'] : {};
      // The full name, as most workspaces show it; the display name is often a handle.
      const name = [profile['real_name'], found['real_name'], profile['display_name']]
        .map((value) => (typeof value === 'string' ? value.trim() : ''))
        .find((value) => value !== '');
      // Slack's small size: the chat shows it at about 28 px, sharp on a dense screen.
      const image = profile['image_72'];
      const avatar = typeof image === 'string' && AVATAR_URL.test(image) ? image : undefined;
      const person = { name, avatar, at: Date.now() };
      people.set(user, person);
      return shown(person);
    } catch {
      return {};
    }
  }

  /** What the options let the chat show of a person. */
  function shown(person: {
    readonly name: string | undefined;
    readonly avatar: string | undefined;
  }): { readonly name?: string; readonly avatar?: string } {
    return {
      ...(names && person.name !== undefined ? { name: person.name } : {}),
      ...(avatars && person.avatar !== undefined ? { avatar: person.avatar } : {}),
    };
  }

  /** Posts a labelled quote in the thread, and remembers it for a ✅ on it. */
  async function postQuoted(
    thread: { readonly channel: string; readonly ts: string },
    message: { readonly text: string; readonly blocks: readonly unknown[] },
    signal: AbortSignal,
  ): Promise<void> {
    const call = context(signal, timings.budgetMs, true);
    const fields = { channel: thread.channel, thread_ts: thread.ts, text: message.text };
    const posted = await postMessage({ ...fields, blocks: message.blocks }, call).catch(
      (error: unknown) => {
        // Slack documents no size limit for a quote: one it refuses goes as its labelled line.
        if (error instanceof SlackChannelError && BLOCKS_REFUSED.has(error.code ?? '')) {
          return postMessage(fields, call);
        }
        throw error;
      },
    );
    remember(posted.channel, posted.ts, thread.ts);
  }

  const ack = (): Response => new Response(null, { status: 200 });

  return {
    name: NAME,
    ...(avatars ? { avatarOrigins: [AVATAR_ORIGIN] } : {}),

    async open(report: ChatHandoffReport, live) {
      const call = context(live?.signal, timings.budgetMs, true);
      const channel = channelFor(report.bot);
      const request = await postMessage(
        {
          channel,
          text: reportText(report, live !== undefined),
          ...(live
            ? { metadata: { event_type: EVENT_TYPE, event_payload: { ref: live.ref } } }
            : {}),
        },
        call,
      );
      if (live) {
        // The chat is open even if this fails: the team can still reply in the thread.
        await postMessage(
          { channel: request.channel, thread_ts: request.ts, text: INSTRUCTIONS },
          call,
        )
          .then((posted) => remember(posted.channel, posted.ts, request.ts))
          .catch(() => undefined);
      }
      return `${request.channel}:${request.ts}`;
    },

    async send(target, message, signal) {
      const thread = parseTarget(target);
      await postQuoted(thread, visitorMessage(message.text), signal);
    },

    async post(target, message, signal) {
      const thread = parseTarget(target);
      await postQuoted(thread, consoleMessage(message.text, message.name), signal);
    },

    async close(target, reason, signal) {
      const thread = parseTarget(target);
      await postMessage(
        { channel: thread.channel, thread_ts: thread.ts, text: CLOSING[reason] },
        context(signal, timings.budgetMs, true),
      );
    },

    async earlier(target, conversation, signal) {
      const thread = parseTarget(target);
      const fields = { channel: thread.channel, thread_ts: thread.ts };
      const posts = earlierPosts(conversation.report, conversation.messages, conversation.omitted);
      let last = Date.now();
      try {
        for (const text of posts) {
          signal.throwIfAborted();
          if (!(await conversation.active())) return;
          await pause(last + timings.postIntervalMs - Date.now(), signal);
          last = Date.now();
          const posted = await postMessage(
            { ...fields, text },
            context(signal, timings.budgetMs, true),
          );
          remember(posted.channel, posted.ts, thread.ts);
        }
      } catch (error) {
        // Without the signal, which may have aborted, and without a retry: one try, best effort.
        await postMessage(
          { ...fields, text: EARLIER_MISSING },
          context(undefined, timings.budgetMs, false),
        ).catch(() => undefined);
        throw error;
      }
    },

    async receive(request) {
      const body = await rawBody(request);
      const verified = verifySlackSignature(
        signingSecret,
        request.headers.get('x-slack-request-timestamp'),
        request.headers.get('x-slack-signature'),
        body,
        Date.now(),
      );
      if (!verified)
        throw new SlackChannelError('The request is not signed by Slack, or is too old.');
      let envelope: unknown;
      try {
        envelope = JSON.parse(new TextDecoder().decode(body));
      } catch {
        throw new SlackChannelError('The request is not JSON.');
      }
      if (!isObject(envelope)) throw new SlackChannelError('The request is not an object.');

      if (envelope['type'] === 'url_verification') {
        const challenge = text(envelope['challenge'], CHALLENGE);
        if (challenge === undefined) throw new SlackChannelError('The challenge is not readable.');
        return {
          response: new Response(challenge, {
            status: 200,
            headers: {
              'content-type': 'text/plain; charset=utf-8',
              'x-content-type-options': 'nosniff',
            },
          }),
          events: [],
        };
      }

      const id = text(envelope['event_id'], EVENT_ID);
      const appId = text(envelope['api_app_id'], APP);
      const event = isObject(envelope['event']) ? envelope['event'] : undefined;
      if (envelope['type'] !== 'event_callback' || !id || !appId || !event) {
        return { response: ack(), events: [] };
      }
      const call = context(undefined, timings.receiveBudgetMs, false);
      const failed = { response: new Response(null, { status: 503 }), events: [] };

      if (event['type'] === 'reaction_added') {
        const item = isObject(event['item']) ? event['item'] : {};
        const channel = text(item['channel'], CHANNEL);
        const ts = text(item['ts'], TS);
        if (
          event['reaction'] !== 'white_check_mark' ||
          item['type'] !== 'message' ||
          !text(event['user'], USER) ||
          !channel ||
          !ts
        ) {
          return { response: ack(), events: [] };
        }
        // A ✅ on any message of a live chat's thread ends it, under the same checks as a reply.
        const found = await chatOf(channel, ts, appId, call);
        if (found === 'failed') return failed;
        if (found === 'none') return { response: ack(), events: [] };
        const end: LiveEvent = {
          kind: 'end',
          ref: found.ref,
          id,
          target: `${channel}:${found.threadTs}`,
        };
        return { response: ack(), events: [end] };
      }

      if (event['type'] !== 'message') return { response: ack(), events: [] };
      const channel = text(event['channel'], CHANNEL);
      const ts = text(event['ts'], TS);
      const threadTs = text(event['thread_ts'], TS);
      const user = text(event['user'], USER);
      const subtype = event['subtype'];
      // The adapter's own posts and every other app's carry `bot_id`; a top-level message isn't a
      // reply; hidden ones are Slack's bookkeeping.
      if (
        !channel ||
        !ts ||
        !threadTs ||
        threadTs === ts ||
        !user ||
        event['bot_id'] !== undefined ||
        subtype === 'bot_message' ||
        event['hidden'] === true
      ) {
        return { response: ack(), events: [] };
      }
      const hasFiles =
        subtype === 'file_share' || (Array.isArray(event['files']) && event['files'].length > 0);
      // Edits, deletions and other subtypes don't reach the visitor; a reply also sent to the
      // channel (`thread_broadcast`) is a person's reply like any other.
      if (!hasFiles && subtype !== undefined && subtype !== 'thread_broadcast') {
        return { response: ack(), events: [] };
      }
      const found = await parent(channel, threadTs, appId, call);
      if (found === 'failed') return failed;
      if (found === 'none') return { response: ack(), events: [] };
      remember(channel, ts, threadTs);
      if (hasFiles) {
        // Once per event: Slack's retry of an event this instance answered (its answer was slow)
        // doesn't post it again, and a retry after a `503` (nothing posted yet) does.
        if (!notified.has(id)) {
          notified.set(id, true);
          await postMessage({ channel, thread_ts: threadTs, text: FILES_NOTICE }, call).catch(
            () => undefined,
          );
        }
        return { response: ack(), events: [] };
      }
      const message = fromSlack(event['text']);
      if (message === undefined) return { response: ack(), events: [] };
      // Only for a reply in a live chat: nobody else's profile is read.
      const person = names || avatars ? await personOf(user, call) : {};
      const reply: LiveEvent = {
        kind: 'message',
        ref: found.ref,
        id,
        target: `${channel}:${threadTs}`,
        text: message,
        ...person,
      };
      return { response: ack(), events: [reply] };
    },
  };
}

/**
 * A live channel in Slack (ADR-0044, decision 8): each request for a person is posted to a channel,
 * and with live chat it opens a thread there. The team answers the visitor in the thread and ends
 * the chat with a ✅ reaction on the request or any message in its thread. For a bot with
 * `handoff.live.wholeConversation`, the earlier messages follow in that thread. Replies written in
 * the admin console are posted to the thread. Slack calls `POST <basePath>/handoff/slack`, verified
 * by the app's signing secret. Uses `fetch` and `node:crypto`, with no Slack SDK. It logs only a
 * setup mistake that makes replies do nothing, once per Slack error code, with no token, channel,
 * text or person in it.
 */
export function slackLiveChannel(options: SlackLiveChannelOptions): LiveChannel {
  return createSlackLiveChannel(options, TIMINGS);
}
