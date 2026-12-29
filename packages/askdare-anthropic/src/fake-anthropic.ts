/*
 * Test code only, never exported: a fake of Anthropic's Messages API on msw, built from spike
 * S15's recorded streams (`fixtures/`) and its local stand-in (spikes/s15-claude-native/fake.ts).
 * It answers `POST /v1/messages` with SSE, `POST /v1/messages/count_tokens` and
 * `GET /v1/models/{id}`, enforces where Claude takes a `role: 'system'` message, an image or a PDF,
 * which sources and types those take, and the shape of a JSON schema output format, and checks each
 * thinking block's prefix with its own hash, written apart from the adapter's so that one can
 * disprove the other. For the retry after a refusal, it refuses `fallbacks` and `fallback` blocks
 * without the beta header and `fallbacks` in a token count, as Anthropic's docs say, and with the
 * beta its models endpoint names a fallback model. None of that was recorded. It says whether the
 * adapter works, never how Claude behaves.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { type HttpHandler, HttpResponse, http } from 'msw';

export const FAKE_BASE_URL = 'https://api.anthropic.test';
export const FAKE_MODEL = 'claude-sonnet-5-6';

/** The recorded streams the tests play, one of each shape (S15). */
export type FixtureName =
  | 'sonnet-end_turn-thinking+text'
  | 'haiku-end_turn-text+thinking'
  | 'opus-end_turn-text'
  | 'haiku-max_tokens-thinking+text'
  | 'haiku-tool_use-thinking+text+tool_use'
  | 'sonnet-tool_use-thinking+tool_use'
  | 'opus-end_turn-empty'
  | 'sonnet-end_turn-thinking';

type Json = Record<string, unknown>;

/** One event of a stream, recorded or built from the SDK's types. */
export type StreamEvent = Readonly<Json> & { readonly type: string };

/** An error in Anthropic's shape. */
export interface FakeError {
  readonly type: string;
  readonly message: string;
  readonly details?: Readonly<Json>;
}

/** What one request gets. */
export type Answer =
  /** A stream, cut off with a broken connection after `cutAfter` events when set. */
  | {
      readonly fixture: FixtureName;
      readonly cutAfter?: number;
      /** An `error` event in its place after this many events. */
      readonly errorAfter?: number;
      /** The error that event holds. Default: overloaded. */
      readonly streamError?: FakeError;
    }
  | {
      readonly events: readonly StreamEvent[];
      readonly cutAfter?: number;
      /**
       * Keeps the model `message_start` names, as after a refusal before any output, instead of
       * the request's.
       */
      readonly keepModel?: boolean;
    }
  | {
      readonly status: number;
      readonly error: FakeError;
      readonly headers?: Readonly<Record<string, string>>;
    }
  | { readonly redirect: string }
  /** The connection fails. */
  | { readonly network: true }
  /** A JSON body with status 200: a model or a token count, `afterMs` late when set. */
  | { readonly json: Readonly<Json>; readonly afterMs?: number };

export type Endpoint = 'messages' | 'count_tokens' | 'models';

export interface RecordedRequest {
  readonly endpoint: Endpoint;
  readonly method: string;
  readonly url: string;
  readonly headers: Readonly<Record<string, string>>;
  /** The JSON body of a POST. */
  readonly body: Json | undefined;
}

export interface FakeAnthropic {
  readonly handlers: readonly HttpHandler[];
  /** Every request to the fake, in order. */
  readonly requests: RecordedRequest[];
  /** The bodies sent to `POST /v1/messages`, in order. */
  readonly messages: () => Json[];
  /** Requests to any other origin: none ever reach it. */
  readonly stray: string[];
  /** The 400s the fake's own checks answered, with their message. */
  readonly refusals: string[];
  /** What the next requests to an endpoint answer, in order. Then the default. */
  readonly script: (endpoint: Endpoint, ...answers: Answer[]) => void;
  /** What `/v1/messages` answers from now on when nothing is scripted. */
  readonly answerWith: (answer: Answer) => void;
}

export interface FakeOptions {
  readonly baseURL?: string;
  /** What `/v1/messages` answers when nothing is scripted. Default: a text answer with thinking. */
  readonly fallback?: Answer;
  /** Quotes the request's `authorization` header in every error, as some upstreams do. */
  readonly quoteKey?: boolean;
}

/** Which models' thinking a model reads, besides its own (the Opus and Sonnet 5.6 guide, S15). */
const READS: Readonly<Record<string, readonly string[]>> = {
  'claude-opus-5-6': ['claude-sonnet-5-6', 'claude-haiku-5-5'],
  'claude-sonnet-5-6': ['claude-haiku-5-5'],
  'claude-haiku-5-5': [],
};

/** The beta of the retry after a refusal, which `fallbacks` and `fallback` blocks need. */
const FALLBACK_BETA = 'server-side-fallback-2026-07-01';

/** The fallback model the models endpoint names, with the beta. */
export const FAKE_FALLBACK_MODEL = 'claude-fable-5-2';

const PREFIX_MESSAGE =
  'Invalid `signature` in `thinking` block. The block is bound to a different conversation. Remove the block, or set `thinking.block_binding.prefix_mismatch_behavior` to "drop_block".';

const fixtures = new Map<FixtureName, readonly StreamEvent[]>();

/** A recorded stream, as S15 kept it: IDs and signatures redacted. */
export function fixture(name: FixtureName): readonly StreamEvent[] {
  let events = fixtures.get(name);
  if (events === undefined) {
    events = JSON.parse(
      readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8'),
    ) as StreamEvent[];
    fixtures.set(name, events);
  }
  return structuredClone(events);
}

const sha = (value: unknown): string =>
  createHash('sha256').update(JSON.stringify(value)).digest('hex');
const isThinking = (block: Json): boolean =>
  block['type'] === 'thinking' || block['type'] === 'redacted_thinking';
const sealOf = (block: Json): string =>
  String(block['type'] === 'redacted_thinking' ? block['data'] : block['signature']);

function blocks(message: Json | undefined): Json[] {
  const content = message?.['content'];
  if (typeof content === 'string') return [{ type: 'text', text: content }];
  return Array.isArray(content) ? (content as Json[]) : [];
}

/** Keys sorted and `cache_control` left out, at every depth. */
function sorted(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sorted);
  if (typeof value !== 'object' || value === null) return value;
  return Object.fromEntries(
    Object.keys(value)
      .filter((key) => key !== 'cache_control')
      .sort()
      .map((key) => [key, sorted((value as Json)[key])]),
  );
}

class Refused extends Error {}

const refuse = (message: string): never => {
  throw new Refused(message);
};

/** The media types of a base64 source, by block type (`Base64ImageSource`, `Base64PDFSource`). */
const MEDIA_TYPES: Readonly<Record<string, readonly string[]>> = {
  image: ['image/jpeg', 'image/png', 'image/gif', 'image/webp'],
  document: ['application/pdf'],
};

/** An image or document block: only in a user message, with a base64 source of a known type. */
function validateFile(block: Json, role: unknown, where: string): void {
  const type = String(block['type']);
  const types = MEDIA_TYPES[type];
  if (types === undefined) return;
  if (role !== 'user') refuse(`${where}: ${type} blocks are only allowed in user messages`);
  const source = block['source'] as Json | undefined;
  if (source?.['type'] !== 'base64' || typeof source['data'] !== 'string') {
    refuse(`${where}.source: Input should be a valid base64 source`);
  }
  if (!types.includes(String(source?.['media_type']))) {
    refuse(
      `${where}.source.media_type: Input should be ${types.map((each) => `'${each}'`).join(', ')}`,
    );
  }
}

/** `output_config.format`, when sent, is a JSON schema output format. */
function validateFormat(body: Json): void {
  const config = body['output_config'] as Json | undefined;
  if (config?.['format'] === undefined) return;
  const format = config['format'] as Json | null;
  const schema = format?.['schema'];
  const keys = format === null || typeof format !== 'object' ? [] : Object.keys(format).sort();
  if (
    format?.['type'] !== 'json_schema' ||
    typeof schema !== 'object' ||
    schema === null ||
    Array.isArray(schema) ||
    keys.join(',') !== 'schema,type'
  ) {
    refuse('output_config.format: Input should be a valid json_schema output format');
  }
}

/** The rules a request must meet before any model reads it. */
function validate(body: Json): void {
  const choice = body['tool_choice'] as Json | undefined;
  if (choice && !['auto', 'none'].includes(String(choice['type']))) {
    refuse('tool_choice: type "tool" and "any" are not supported for this model.');
  }
  validateFormat(body);
  const messages = (body['messages'] ?? []) as Json[];
  if (messages[0]?.['role'] !== 'user')
    refuse('messages.0: the first message must be a user message');
  messages.forEach((message, i) => {
    const content = blocks(message);
    if (content.length === 0) refuse(`messages.${i}: content must not be empty`);
    const role = message['role'];
    content.forEach((block, j) => {
      if (block['type'] === 'text' && String(block['text']).trim() === '') {
        refuse(`messages.${i}: text content blocks must contain non-whitespace text`);
      }
      validateFile(block, role, `messages.${i}.content.${j}`);
    });
    if (role === 'system') {
      let before = i - 1;
      while (messages[before]?.['role'] === 'system') before -= 1;
      let after = i + 1;
      while (messages[after]?.['role'] === 'system') after += 1;
      if (messages[before]?.['role'] !== 'user') {
        refuse(`messages.${i}: role 'system' must follow a 'user' message`);
      }
      const next = messages[after];
      if (next && next['role'] !== 'assistant') {
        refuse(`messages.${i}: role 'system' must precede an 'assistant' message or end the array`);
      }
    }
    if (role === 'assistant') {
      const calls = content
        .filter((block) => block['type'] === 'tool_use')
        .map((block) => block['id']);
      const next = messages[i + 1];
      const answered = next?.['role'] === 'user' ? blocks(next) : [];
      if (calls.some((id) => !answered.some((block) => block['tool_use_id'] === id))) {
        refuse(
          `messages.${i}: tool_use ids were found without tool_result blocks immediately after`,
        );
      }
    }
    if (role === 'user') {
      const previous = messages[i - 1];
      const calls =
        previous?.['role'] === 'assistant'
          ? blocks(previous)
              .filter((block) => block['type'] === 'tool_use')
              .map((block) => block['id'])
          : [];
      for (const block of content) {
        if (block['type'] === 'tool_result' && !calls.includes(block['tool_use_id'])) {
          refuse(`messages.${i}: unexpected tool_use_id found in tool_result blocks`);
        }
      }
    }
  });
}

/**
 * The retry after a refusal. From the docs: `fallbacks` and a `fallback` block in a message each
 * need the beta header as its only value. The fake's own, since the docs only say to drop them: no
 * block but text and `fallback` blocks before an assistant message's last `fallback` block.
 */
function validateFallback(body: Json, beta: string | null): void {
  const exact = beta === FALLBACK_BETA;
  if (body['fallbacks'] !== undefined && !exact) {
    refuse(`fallbacks: requires the anthropic-beta header "${FALLBACK_BETA}"`);
  }
  ((body['messages'] ?? []) as Json[]).forEach((message, i) => {
    const content = blocks(message);
    const last = content.findLastIndex((block) => block['type'] === 'fallback');
    if (last >= 0 && !exact) {
      refuse(`messages.${i}.content.${last}: fallback blocks require the anthropic-beta header`);
    }
    const kept = content
      .slice(0, Math.max(last, 0))
      .findIndex((block) => block['type'] !== 'text' && block['type'] !== 'fallback');
    if (message['role'] === 'assistant' && kept >= 0) {
      refuse(
        `messages.${i}.content.${kept}: only text and fallback blocks may precede the last fallback block`,
      );
    }
  });
}

/** What the check compares: everything before a message, without thinking, as merged turns. */
function prefixOf(body: Json, upTo: number): string {
  const turns: { role: unknown; content: Json[] }[] = [];
  for (const message of ((body['messages'] ?? []) as Json[]).slice(0, upTo)) {
    const content = blocks(message).filter((block) => !isThinking(block));
    const last = turns.at(-1);
    if (last && last.role === message['role']) last.content.push(...content);
    else turns.push({ role: message['role'], content: [...content] });
  }
  const tools = [...((body['tools'] ?? []) as Json[])].sort((a, b) =>
    String(a['name']) < String(b['name']) ? -1 : 1,
  );
  return sha(sorted([body['system'], tools, turns]));
}

interface Written {
  readonly model: string;
  readonly prefix: string;
  readonly previous: string | null;
}

/**
 * The prefix check, with its chain from one thinking block to the next. A block the model can't
 * read is dropped without an error, but still counts in the chain: S15 saw a switch to another
 * model and back pass live, which a chain of blocks as read would refuse.
 */
function check(body: Json): string | null {
  let previous: string | null = null;
  const model = String(body['model']);
  for (const [i, message] of ((body['messages'] ?? []) as Json[]).entries()) {
    const group = blocks(message).filter(isThinking);
    const first = group[0];
    const last = group.at(-1);
    if (first === undefined || last === undefined) continue;
    let written: Written;
    try {
      written = JSON.parse(Buffer.from(sealOf(first), 'base64url').toString()) as Written;
    } catch {
      return refuse(`messages.${i}.content.0: Invalid \`signature\` in \`thinking\` block.`);
    }
    if (written.model === model || READS[model]?.includes(written.model)) {
      const valid =
        written.prefix === prefixOf(body, i) &&
        (previous === null || written.previous === previous);
      if (!valid) refuse(`messages.${i}.content.0: ${PREFIX_MESSAGE}`);
    }
    previous = sha(sealOf(last));
  }
  return previous;
}

/** Resolves after `ms`, or as soon as the request is aborted. */
const waited = (signal: AbortSignal, ms: number): Promise<void> =>
  new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener(
      'abort',
      () => {
        clearTimeout(timer);
        resolve();
      },
      { once: true },
    );
  });

const encoder = new TextEncoder();
const frame = (event: Json): Uint8Array =>
  encoder.encode(`event: ${String(event['type'])}\ndata: ${JSON.stringify(event)}\n\n`);

/** A fake of the Messages API. Pass its handlers to an msw server. */
export function fakeAnthropic(options: FakeOptions = {}): FakeAnthropic {
  const base = options.baseURL ?? FAKE_BASE_URL;
  const requests: RecordedRequest[] = [];
  const stray: string[] = [];
  const refusals: string[] = [];
  const scripts: Record<Endpoint, Answer[]> = { messages: [], count_tokens: [], models: [] };
  let fallback: Answer = options.fallback ?? { fixture: 'sonnet-end_turn-thinking+text' };
  let n = 0;

  const quoted = (request: Request, text: string): string =>
    options.quoteKey
      ? `${text} (sent with ${request.headers.get('authorization') ?? 'no key'})`
      : text;

  const errorResponse = (request: Request, status: number, error: FakeError, headers = {}) => {
    n += 1;
    return HttpResponse.json(
      {
        type: 'error',
        error: { ...error, message: quoted(request, error.message) },
        request_id: `req_fake_${n}`,
      },
      { status, headers: { 'request-id': `req_fake_${n}`, ...headers } },
    );
  };

  /** The stream of one answer, with IDs and signatures that are new for each response. */
  function stream(request: Request, body: Json, answer: Answer, previous: string | null): Response {
    n += 1;
    const id = n;
    const events =
      'fixture' in answer ? fixture(answer.fixture) : 'events' in answer ? answer.events : [];
    const model = String(body['model']);
    const seal = (index: number): string =>
      Buffer.from(
        JSON.stringify({
          model,
          prefix: prefixOf(body, ((body['messages'] ?? []) as Json[]).length),
          previous,
          n: id,
          index,
        }),
      ).toString('base64url');
    const keepModel = 'keepModel' in answer && answer.keepModel === true;
    const rewritten = events.map((event): Json => {
      const copy = structuredClone(event) as Json;
      if (copy['type'] === 'message_start') {
        const message = copy['message'] as Json;
        copy['message'] = {
          ...message,
          id: `msg_fake_${id}`,
          model: keepModel ? message['model'] : model,
        };
      }
      if (copy['type'] === 'content_block_start') {
        const index = Number(copy['index']);
        const block = { ...(copy['content_block'] as Json) };
        if (block['type'] === 'tool_use' && block['id'] === 'toolu_redacted') {
          block['id'] = `toolu_fake_${id}_${index}`;
        }
        if (block['type'] === 'thinking' && block['signature']) block['signature'] = seal(index);
        if (block['type'] === 'redacted_thinking') block['data'] = seal(index);
        copy['content_block'] = block;
      }
      if (copy['type'] === 'content_block_delta') {
        const delta = { ...(copy['delta'] as Json) };
        if (delta['type'] === 'signature_delta') delta['signature'] = seal(Number(copy['index']));
        copy['delta'] = delta;
      }
      return copy;
    });
    const cutAfter = 'cutAfter' in answer ? answer.cutAfter : undefined;
    const errorAfter = 'errorAfter' in answer ? answer.errorAfter : undefined;
    const streamError =
      ('streamError' in answer ? answer.streamError : undefined) ??
      ({ type: 'overloaded_error', message: 'Overloaded' } as const);
    const sent = rewritten.slice(0, cutAfter ?? errorAfter ?? rewritten.length);
    const readable = new ReadableStream<Uint8Array>({
      async start(controller) {
        for (const event of sent) controller.enqueue(frame(event));
        if (errorAfter !== undefined) {
          controller.enqueue(
            frame({
              type: 'error',
              error: { ...streamError, message: quoted(request, streamError.message) },
            }),
          );
        }
        if (cutAfter === undefined) {
          controller.close();
          return;
        }
        // After the events reach the client, as a connection that breaks mid-answer.
        await new Promise((resolve) => setTimeout(resolve, 20));
        controller.error(new TypeError('terminated'));
      },
    });
    return new HttpResponse(readable, {
      headers: { 'content-type': 'text/event-stream', 'request-id': `req_fake_${id}` },
    });
  }

  async function answered(request: Request, answer: Answer, body: Json, previous: string | null) {
    if ('network' in answer) return HttpResponse.error();
    if ('redirect' in answer) {
      const location = options.quoteKey
        ? `${answer.redirect}?key=${encodeURIComponent(request.headers.get('authorization') ?? '')}`
        : answer.redirect;
      return new HttpResponse(null, { status: 307, headers: { location } });
    }
    if ('error' in answer)
      return errorResponse(request, answer.status, answer.error, answer.headers);
    if ('json' in answer) {
      if (answer.afterMs !== undefined) await waited(request.signal, answer.afterMs);
      return HttpResponse.json(answer.json);
    }
    return stream(request, body, answer, previous);
  }

  async function record(endpoint: Endpoint, request: Request): Promise<Json | undefined> {
    const body = request.method === 'POST' ? ((await request.clone().json()) as Json) : undefined;
    requests.push({
      endpoint,
      method: request.method,
      url: request.url,
      headers: Object.fromEntries(request.headers),
      body,
    });
    return body;
  }

  /** The fake's own checks: a 400 in Anthropic's words, or the chain's last thinking block. */
  function checked(request: Request, body: Json): Response | { readonly previous: string | null } {
    try {
      validate(body);
      validateFallback(body, request.headers.get('anthropic-beta'));
      return { previous: check(body) };
    } catch (error) {
      if (!(error instanceof Refused)) throw error;
      refusals.push(error.message);
      return errorResponse(request, 400, { type: 'invalid_request_error', message: error.message });
    }
  }

  const handlers: HttpHandler[] = [
    http.post(`${base}/v1/messages/count_tokens`, async ({ request }) => {
      const body = (await record('count_tokens', request)) ?? {};
      // Token counting doesn't take `fallbacks`, say the docs.
      if (body['fallbacks'] !== undefined) {
        const message = 'fallbacks: Extra inputs are not permitted';
        refusals.push(message);
        return errorResponse(request, 400, { type: 'invalid_request_error', message });
      }
      const scripted = scripts.count_tokens.shift();
      if (scripted) return answered(request, scripted, body, null);
      const result = checked(request, body);
      if (result instanceof Response) return result;
      return HttpResponse.json({ input_tokens: Math.ceil(JSON.stringify(body).length / 4) });
    }),
    http.post(`${base}/v1/messages`, async ({ request }) => {
      const body = (await record('messages', request)) ?? {};
      const result = checked(request, body);
      if (result instanceof Response) return result;
      return answered(request, scripts.messages.shift() ?? fallback, body, result.previous);
    }),
    http.get(`${base}/v1/models/:id`, async ({ request, params }) => {
      await record('models', request);
      const scripted = scripts.models.shift();
      if (scripted) return answered(request, scripted, {}, null);
      const id = String(params['id']);
      return HttpResponse.json({
        type: 'model',
        id,
        display_name: id,
        created_at: '2026-11-01T00:00:00Z',
        max_input_tokens: 1_000_000,
        max_tokens: 128_000,
        // A field of the beta's answer only.
        ...(request.headers.get('anthropic-beta') === FALLBACK_BETA
          ? { allowed_fallback_models: [FAKE_FALLBACK_MODEL] }
          : {}),
      });
    }),
    // Anything else: recorded, and never answered as an API would.
    http.all('*', ({ request }) => {
      stray.push(request.url);
      return HttpResponse.error();
    }),
  ];

  return {
    handlers,
    requests,
    messages: () =>
      requests.flatMap((each) => (each.endpoint === 'messages' && each.body ? [each.body] : [])),
    stray,
    refusals,
    script: (endpoint, ...answers) => {
      scripts[endpoint].push(...answers);
    },
    answerWith: (answer) => {
      fallback = answer;
    },
  };
}

/** What a prefix check's 400 holds, as Claude words it. */
export const PREFIX_ERROR: FakeError = {
  type: 'invalid_request_error',
  message: `messages.1.content.0: ${PREFIX_MESSAGE}`,
};

/** A prefix check's 400. */
export const PREFIX_REFUSAL: Answer = { status: 400, error: PREFIX_ERROR };
