// A chat route in memory for tests of the store and the React layer: no network, no OpenAI.
import { type TextKey, textsFor } from '../../i18n/texts';
import type { ProtocolEvent } from '../../protocol/events';
import type { HistoryMessage, HistoryResponse } from '../../protocol/history';
import { encodeComment, encodeEvent } from '../../protocol/sse';
import { PRESETS } from '../../theme/presets';
import { ChatClient } from '../chat-client';
import type { ChatConfig } from '../config';
import { translator } from '../reducer';
import { memoryStorage, type SafeStorage } from '../storage';

export interface FakeRequest {
  readonly path: string;
  readonly method: string;
  readonly body: Record<string, unknown>;
  /** The browser finishes it after the page is gone. */
  readonly keepalive?: true;
}

export interface FakeServerOptions {
  /** Events streamed back for each message; by default an echo of the text. */
  readonly answer?: (
    text: string,
    body: Readonly<Record<string, unknown>>,
  ) => readonly ProtocolEvent[] | Response;
  readonly history?: readonly HistoryMessage[];
  /**
   * Answers `/history` by its `before` (undefined: the latest page) and resume token instead of
   * `history`; a `Response` goes back as it is, such as a refused cursor.
   */
  readonly historyPage?: (
    before: string | undefined,
    resumeToken: unknown,
  ) => HistoryResponse | Response | Promise<HistoryResponse | Response>;
  /** Holds every `/history` response until `release()`. */
  readonly holdHistory?: boolean;
  readonly transcript?: string;
  readonly identityKey?: (token: string) => string;
  /** Answers `POST /session` instead of the default, held or refused; undefined: the default. */
  readonly session?: (
    body: Record<string, unknown>,
  ) => Response | undefined | Promise<Response | undefined>;
  /** Refuses every rating, as a rate limit would. */
  readonly refuseFeedback?: boolean;
  /** Decides each rating, in the order they arrive: true accepts it, false refuses it. */
  readonly feedback?: (body: Record<string, unknown>) => Promise<boolean>;
  /**
   * Answers `/resume`: the events after `after`, numbered on from it, or a `Response` as it is.
   * Without it, `/resume` answers 404.
   */
  readonly resume?: (body: Record<string, unknown>) => readonly ProtocolEvent[] | Response;
  /** Streams the answer's events but ends the stream only on `release()`. */
  readonly holdAnswer?: boolean;
  /** Holds `DELETE /conversation` until it resolves. */
  readonly holdDelete?: Promise<void>;
  /** Answers `/messages` with this instead, once it is there. */
  readonly holdMessages?: Promise<Response>;
  /** Answers `GET /config/<bot>` with an error, as an unreachable route would. */
  readonly failConfig?: boolean;
  /** Holds every `/config` response until `release()`. */
  readonly holdConfig?: boolean;
  /** The bot's forms in `GET /config/<bot>`, by language. */
  readonly forms?: (lang: string) => unknown;
  /** Answers `POST /handoff`: a body sent as JSON, or a `Response` as it is. Without it, 404. */
  readonly handoff?: (body: Record<string, unknown>) => unknown;
  /** Answers `POST /forms`: a body sent as JSON, or a `Response` as it is. Without it, 404. */
  readonly submitForm?: (body: Record<string, unknown>) => unknown;
  /**
   * Answers `POST /live` (ADR-0044): a body sent as JSON, or a `Response` as it is. It gets the
   * request's signal too. Without it, 404.
   */
  readonly live?: (body: Record<string, unknown>, signal?: AbortSignal) => unknown;
}

export interface FakeServer {
  readonly fetch: typeof fetch;
  readonly requests: FakeRequest[];
  release(): void;
}

const encoder = new TextEncoder();

export const echo = (text: string): readonly ProtocolEvent[] => [
  { type: 'conversation.created', resumeToken: 'resume-1' },
  { type: 'message.start', messageId: 'msg_1' },
  { type: 'text.delta', messageId: 'msg_1', delta: `You said: ${text}` },
  {
    type: 'message.end',
    messageId: 'msg_1',
    reason: 'completed',
    feedback: { handle: 'handle-1', key: 'a1b2c3d4e5f60718' },
  },
];

export function fakeServer(options: FakeServerOptions = {}): FakeServer {
  const requests: FakeRequest[] = [];
  let release = (): void => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const impl = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const path = String(input).replace('/api/chat', '');
    if (path.startsWith('/config/')) {
      const lang = new URL(path, 'https://app.example').searchParams.get('lang') ?? 'en';
      requests.push({ path, method: 'GET', body: {} });
      if (options.holdConfig) await held;
      if (options.failConfig)
        return Response.json({ error: { code: 'not_found' } }, { status: 404 });
      const { widget } = testConfig();
      const texts = textsFor(lang);
      return Response.json(
        {
          ...testConfig(),
          widget: {
            ...widget,
            locale: lang,
            greeting: `Greeting in ${lang}`,
            placeholder: texts['composer.placeholder'],
            texts,
          },
          ...(options.forms ? { forms: options.forms(lang) } : {}),
        },
        { headers: { 'content-language': lang } },
      );
    }
    const method = init?.method ?? 'GET';
    const text = typeof init?.body === 'string' ? init.body : '{}';
    const body = JSON.parse(text) as Record<string, unknown>;
    requests.push({ path, method, body, ...(init?.keepalive ? { keepalive: true } : {}) });
    switch (path) {
      case '/session': {
        const answered = await options.session?.(body);
        if (answered) return answered;
        const token = typeof body['identityToken'] === 'string' ? body['identityToken'] : undefined;
        return Response.json({
          accessToken: `access-${requests.length}`,
          expiresAt: Date.now() / 1000 + 900,
          resumable: body['resumeToken'] !== undefined,
          ...(token && options.identityKey
            ? { identified: true, identityKey: options.identityKey(token) }
            : {}),
        });
      }
      case '/history':
        if (options.holdHistory) await held;
        if (init?.signal?.aborted) throw new DOMException('Aborted', 'AbortError');
        if (options.historyPage) {
          const before = typeof body['before'] === 'string' ? body['before'] : undefined;
          const page = await options.historyPage(before, body['resumeToken']);
          return page instanceof Response ? page : Response.json(page);
        }
        return Response.json({ messages: options.history ?? [] });
      case '/messages':
      case '/resume': {
        const resumed = path === '/resume';
        if (!resumed && options.holdMessages) return options.holdMessages;
        const events = resumed
          ? (options.resume?.(body) ??
            Response.json({ error: { code: 'not_found', message: 'Not found.' } }, { status: 404 }))
          : (options.answer ?? echo)(String(body['text']), body);
        if (events instanceof Response) return events;
        // Numbered as in the turn: a resume goes on after the last event the client had.
        const first = resumed ? Number(body['after']) + 1 : 1;
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(encoder.encode(encodeComment('ok')));
            events.forEach((event, index) => {
              controller.enqueue(encoder.encode(encodeEvent(event, first + index)));
            });
            if (options.holdAnswer && !resumed) void held.then(() => controller.close());
            else controller.close();
          },
        });
        return new Response(stream, {
          headers: { 'content-type': 'text/event-stream', 'x-askdare-protocol': '1' },
        });
      }
      case '/feedback':
        return (options.feedback ? !(await options.feedback(body)) : options.refuseFeedback)
          ? Response.json(
              {
                error: {
                  code: 'rate_limited',
                  message: 'Too many messages. Please wait a moment.',
                },
              },
              { status: 429 },
            )
          : new Response(null, { status: 204 });
      case '/handoff':
      case '/forms': {
        const answer: unknown = await (path === '/handoff'
          ? options.handoff
          : options.submitForm)?.(body);
        if (answer === undefined)
          return Response.json({ error: { code: 'not_found' } }, { status: 404 });
        return answer instanceof Response ? answer : Response.json(answer);
      }
      case '/live': {
        const answer: unknown = await options.live?.(body, init?.signal ?? undefined);
        if (init?.signal?.aborted) throw new DOMException('Aborted', 'AbortError');
        if (answer === undefined)
          return Response.json({ error: { code: 'not_found' } }, { status: 404 });
        return answer instanceof Response ? answer : Response.json(answer);
      }
      case '/conversation':
        await options.holdDelete;
        return new Response(null, { status: 204 });
      case '/transcriptions':
        return Response.json({ text: options.transcript ?? 'Dictated text' });
      case '/attachments':
        return Response.json({ attachment: { id: 'file-handle', kind: 'pdf', name: 'doc.pdf' } });
      default:
        return Response.json({ error: { code: 'not_found' } }, { status: 404 });
    }
  };
  return { fetch: impl as typeof fetch, requests, release: () => release() };
}

export function testConfig(change: Partial<ChatConfig> = {}): ChatConfig {
  const texts = textsFor('en', {});
  return {
    protocolVersion: 1,
    basePath: '/api/chat',
    botId: 'support',
    pageContext: false,
    feedback: false,
    widget: {
      title: 'Brightloop assistant',
      subtitle: '',
      greeting: 'Hi! How can I help?',
      placeholder: 'Ask anything',
      locale: 'en',
      starters: ['What does the Business plan include?'],
      avatar: undefined,
      launcherLabel: 'Ask',
      disclosure: { privacyUrl: undefined },
      preset: 'aura',
      variants: PRESETS.aura.variants,
      colorScheme: 'auto',
      texts,
    },
    ...change,
  };
}

export function testClient(server: FakeServer, storage: SafeStorage = memoryStorage()): ChatClient {
  // As the store's own client: the bot's dictionary, with every key.
  const texts = textsFor('en');
  const t = translator(texts);
  return new ChatClient({
    basePath: '/api/chat',
    botId: 'support',
    locale: 'en',
    storage,
    fetch: server.fetch,
    translate: (key, params) =>
      texts[key as TextKey] === undefined ? undefined : t(key as TextKey, params),
  });
}
