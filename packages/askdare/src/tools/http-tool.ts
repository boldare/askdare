import { z } from 'zod';
import {
  defineTool,
  type Jsonified,
  type Tool,
  type ToolApproval,
  type ToolContext,
} from './define-tool';

/*
 * `httpTool` (ADR-0038, decision 2): one endpoint of the app's own API as a tool. The URL is a
 * template fixed at definition; the model only fills placeholders with typed values, each encoded
 * as one path segment's content, so it can't move the request to another host, port or path
 * prefix (THREAT_MODEL.md T40). The call is a plain `fetch` on the server: no redirects, headers
 * from the server only, a JSON body read up to a byte cap.
 */

/** The methods `httpTool` sends. Any but `GET` changes something, so it needs approval. */
export type HttpToolMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

/** A query parameter's value; `null` and `undefined` leave the parameter out. */
export type HttpToolQueryValue = string | number | boolean | null | undefined;

export interface HttpToolDefinition<
  Input extends z.ZodObject,
  Body = unknown,
  Output = Body,
  Ui = never,
  Name extends string = string,
> {
  /** Name the model calls, 1–64 letters, digits, `_` or `-`. */
  readonly name: Name;
  /** Tells the model when and how to use the tool. */
  readonly description: string;
  /**
   * Arguments schema, as for `defineTool`. Every field of the URL is a top-level string, number,
   * boolean, enum or literal field here, required and not nullable.
   */
  readonly input: Input;
  /**
   * The endpoint, as an absolute `https:` URL (`http://localhost`, `127.0.0.1` or `[::1]` outside
   * production) with `{field}` placeholders in its path, such as
   * `https://shop.example.com/api/orders/{orderId}`. Scheme, host, port and the path before the
   * first placeholder are fixed. Each value is encoded with `encodeURIComponent`, so it stays in
   * its place; an empty value, `.`, `..`, or one with `/`, `\` or `%` fails the call. No query or
   * fragment: use `query`.
   */
  readonly url: string;
  /** Default `GET`. Any other method needs `approval`: a summary to approve, or `false`. */
  readonly method?: HttpToolMethod;
  /** Query parameters, set through `URLSearchParams`. */
  readonly query?: (
    input: z.infer<Input>,
    context: ToolContext,
  ) =>
    | Readonly<Record<string, HttpToolQueryValue>>
    | PromiseLike<Readonly<Record<string, HttpToolQueryValue>>>;
  /**
   * Headers for the request, such as the app's API key or a token for the signed-in visitor
   * (`context.identity`). Never filled from the model's arguments; nothing of the visitor's own
   * request is forwarded. Never logged.
   */
  readonly headers?: (
    context: ToolContext,
  ) => Readonly<Record<string, string>> | PromiseLike<Readonly<Record<string, string>>>;
  /** The JSON body, for methods other than `GET`; none when absent or `undefined`. May be async. */
  readonly body?: (input: z.infer<Input>, context: ToolContext) => unknown;
  /**
   * The visitor approves each call in the chat before it runs (ADR-0038, decision 4), as for
   * `defineTool`. Methods other than `GET` act on something, so such a tool needs either a
   * `summary` for the visitor to approve, or `approval: false` to run without one, and is refused
   * at startup with neither. A `GET` may ask for approval too.
   */
  readonly approval?: ToolApproval<z.infer<Input>> | false;
  /**
   * Shapes the parsed JSON body into what the model sees, so it gets only the fields it needs.
   * Without it, the whole body goes on. The body is the remote server's data, unchecked: type it
   * as you expect it, and check what matters. A `204 No Content` or `205 Reset Content` gives
   * `null`. May be async.
   */
  readonly response?: (
    body: Body,
    meta: { readonly status: number },
  ) => Output | PromiseLike<Output>;
  /** The most of the response body read, in bytes; a longer body fails the call. Default 64 KB, at most 1 MB. */
  readonly maxResponseBytes?: number;
  /** Default 10 s, at most 120 s: the request, reading the body and `response` together. */
  readonly timeoutMs?: number;
  /** Options under the answer, from a successful result, as for `defineTool`. */
  readonly replies?: (output: Jsonified<Output>) => readonly string[] | undefined;
  /** What the visitor may see of a successful result, as for `defineTool`. */
  readonly ui?: (output: Jsonified<Output>) => Ui | null | undefined;
}

const DEFAULT_MAX_RESPONSE_BYTES = 64 * 1024;
const MAX_RESPONSE_BYTES = 1024 * 1024;
const METHODS: ReadonlySet<string> = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']);
const PLACEHOLDER = /\{([A-Za-z_][A-Za-z0-9_]*)\}/g;
const LOOPBACK: ReadonlySet<string> = new Set(['localhost', '127.0.0.1', '[::1]']);
/** `application/json`, `application/problem+json` and the like. */
const JSON_TYPE = /^application\/(?:[\w.+-]+\+)?json\s*(?:;|$)/i;

/** How a call ended, as askdare reports it. `status` is the remote server's, when it answered. */
export type HttpCallResult =
  | { readonly kind: 'ok'; readonly output: unknown; readonly status: number }
  | { readonly kind: 'http_error'; readonly status: number }
  | { readonly kind: 'too_large'; readonly status: number }
  | { readonly kind: 'bad_value' }
  /** `response` threw after the server answered; the runner logs the error's class. */
  | { readonly kind: 'failed'; readonly status: number; readonly error: unknown };

/** The call with its outcome, for askdare's tool runner: the status goes to the usage report. */
export const HTTP_CALL: unique symbol = Symbol('askdare.httpCall');

/**
 * What a call is sent to, for the eval fingerprint (ADR-0035, as built in 0.9-e1). Headers, query,
 * body and response are functions, so they stay out.
 */
export const HTTP_TEMPLATE: unique symbol = Symbol('askdare.httpTemplate');

/** A tool `httpTool` built, with the call its runner uses. */
export interface HttpTool extends Tool {
  readonly [HTTP_CALL]: (input: unknown, context: ToolContext) => Promise<HttpCallResult>;
  readonly [HTTP_TEMPLATE]: {
    readonly url: string;
    readonly method: string;
    readonly maxResponseBytes: number;
  };
}

/** Whether a tool was built by `httpTool`. */
export function isHttpTool(tool: Tool): tool is HttpTool {
  return typeof (tool as Partial<HttpTool>)[HTTP_CALL] === 'function';
}

/**
 * A call that didn't succeed, as `execute` reports it to code that calls it directly. askdare's
 * runner reads the outcome instead. The message names the outcome and status only.
 */
export class HttpToolError extends Error {
  readonly status: number | undefined;
  constructor(result: Exclude<HttpCallResult, { kind: 'ok' | 'failed' }>) {
    const status = 'status' in result ? result.status : undefined;
    super(status === undefined ? result.kind : `${result.kind} (${status})`);
    this.name = 'HttpToolError';
    this.status = status;
  }
}

/** The template, parsed once: what can't change, and the placeholders in order. */
interface Template {
  readonly origin: string;
  /** The path as written, with its placeholders. */
  readonly path: string;
  /** The path before the first placeholder. */
  readonly prefix: string;
  readonly fields: readonly string[];
}

function isProduction(): boolean {
  return (
    (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.[
      'NODE_ENV'
    ] === 'production'
  );
}

/** The schema a placeholder may name: one value with a plain text form. */
function isScalar(schema: unknown): boolean {
  if (
    schema instanceof z.ZodString ||
    schema instanceof z.ZodNumber ||
    schema instanceof z.ZodBoolean ||
    schema instanceof z.ZodEnum
  ) {
    return true;
  }
  if (schema instanceof z.ZodLiteral) {
    return [...schema.values].every((value) =>
      ['string', 'number', 'boolean'].includes(typeof value),
    );
  }
  return false;
}

/** Parses the template, or says what is wrong with it. */
function parseTemplate(url: unknown, input: z.ZodObject): Template | string {
  if (typeof url !== 'string') return 'url must be a string';
  if (/[\s\\?#]/.test(url)) {
    return 'url must have no whitespace, backslash, query or fragment (use query for parameters)';
  }
  const authority = /^(https?):\/\/([^/{}@]+)(\/.*)?$/i.exec(url);
  if (!authority) {
    return 'url must be absolute, with a fixed host and no credentials, and placeholders only in the path, after a "/"';
  }
  const path = authority[3] ?? '/';
  // Brackets left over once placeholders are taken out are typos, such as `{order-id}`.
  if (/[{}]/.test(path.replace(PLACEHOLDER, ''))) {
    return 'url placeholders must look like {field}, with letters, digits and "_"';
  }
  let parsed: URL;
  try {
    parsed = new URL(`${authority[1]}://${authority[2]}/`);
  } catch {
    return 'url must be a valid absolute URL';
  }
  if (parsed.username !== '' || parsed.password !== '') return 'url must not hold credentials';
  if (parsed.protocol === 'http:') {
    if (!LOOPBACK.has(parsed.hostname)) {
      return 'url must use https: (http: only for localhost)';
    }
    if (isProduction()) return 'url must use https: in production';
  } else if (parsed.protocol !== 'https:') {
    return 'url must use https:';
  }
  // The path as written must be what a URL keeps, so a filled one can be compared exactly.
  const sample = path.replace(PLACEHOLDER, 'x');
  if (sample.includes('//') || new URL(`${parsed.origin}${sample}`).pathname !== sample) {
    return 'url path must be written as a URL keeps it: no empty, "." or ".." segments and no characters that need encoding';
  }
  const fields = [...path.matchAll(PLACEHOLDER)].map((match) => match[1] as string);
  const shape = input.shape as Record<string, unknown>;
  const problems = [...new Set(fields)].flatMap((field) => {
    if (!Object.hasOwn(shape, field)) return [`url placeholder {${field}} is not a field of input`];
    if (!isScalar(shape[field])) {
      return [
        `url placeholder {${field}} must be a required string, number, boolean, enum or literal field`,
      ];
    }
    return [];
  });
  if (problems.length > 0) return problems.join('; ');
  const first = path.indexOf('{');
  return {
    origin: parsed.origin,
    path,
    prefix: first === -1 ? path : path.slice(0, first),
    fields,
  };
}

/**
 * The template with the call's values, or undefined when a value can't be used. The result is
 * checked again: same origin, same prefix, and a path the URL parser didn't change.
 */
function fill(template: Template, values: Record<string, unknown>): URL | undefined {
  let unusable = false;
  const path = template.path.replace(PLACEHOLDER, (_, field: string) => {
    const value = values[field];
    const text =
      typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean'
        ? String(value)
        : '';
    // Encoded, a `/`, `\` or `%` stays in the segment for askdare, but a server or proxy that
    // decodes the path before routing it would read more segments, or `..`, into it.
    if (text === '' || text === '.' || text === '..' || /[/\\%]/.test(text)) unusable = true;
    try {
      return encodeURIComponent(text);
    } catch {
      // A lone surrogate has no UTF-8 form.
      unusable = true;
      return '';
    }
  });
  if (unusable) return undefined;
  const url = new URL(`${template.origin}${path}`);
  const kept =
    url.origin === template.origin &&
    url.pathname === path &&
    url.pathname.startsWith(template.prefix) &&
    url.username === '' &&
    url.password === '';
  return kept ? url : undefined;
}

/** Reads at most `limit` bytes of the body; undefined when it is longer. */
async function readCapped(response: Response, limit: number): Promise<Uint8Array | undefined> {
  const declared = Number(response.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > limit) {
    await response.body?.cancel().catch(() => undefined);
    return undefined;
  }
  if (!response.body) return new Uint8Array();
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > limit) {
      await reader.cancel().catch(() => undefined);
      return undefined;
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

/**
 * Calls one endpoint of the app's own API as a tool (ADR-0038, decision 2): a fixed URL template
 * whose placeholders the model fills with validated values, so it can't send the request anywhere
 * else.
 *
 * ```ts
 * const orderStatus = httpTool({
 *   name: 'order_status',
 *   description: 'Looks up the status of one of the signed-in customer’s orders.',
 *   input: z.object({ orderId: z.string().regex(/^[A-Z0-9]{8}$/) }),
 *   url: 'https://shop.example.com/api/orders/{orderId}',
 *   headers: (context) => ({ authorization: `Bearer ${process.env.SHOP_API_TOKEN}` }),
 *   response: (body: { status: string }) => ({ status: body.status }),
 * });
 * ```
 *
 * Only a `2xx` answer with a JSON body counts. Anything else fails the call, and the model sees
 * `{ "error": "http_error", "status": 404 }`, never the body. Redirects aren't followed. Each call
 * counts against `limits.remoteCalls`.
 */
export function httpTool<
  Input extends z.ZodObject,
  Body = unknown,
  Output = Body,
  Ui = never,
  const Name extends string = string,
>(definition: HttpToolDefinition<Input, Body, Output, Ui, Name>): Tool<Name, Ui> {
  const problems: string[] = [];
  const template =
    definition.input instanceof z.ZodObject
      ? parseTemplate(definition.url, definition.input)
      : 'input must be a z.object schema';
  if (typeof template === 'string') problems.push(template);
  const method = definition.method ?? 'GET';
  if (!METHODS.has(method)) problems.push('method must be GET, POST, PUT, PATCH or DELETE');
  if (method !== 'GET' && definition.approval === undefined) {
    problems.push(
      `${method} changes something, so it needs the visitor's approval: write approval: { summary: (input) => '…' }, or approval: false to run it without`,
    );
  }
  if (method === 'GET' && definition.body !== undefined) problems.push('a GET has no body');
  for (const key of ['query', 'headers', 'body', 'response'] as const) {
    if (definition[key] !== undefined && typeof definition[key] !== 'function') {
      problems.push(`${key} must be a function`);
    }
  }
  const maxBytes = definition.maxResponseBytes ?? DEFAULT_MAX_RESPONSE_BYTES;
  if (!Number.isInteger(maxBytes) || maxBytes < 1 || maxBytes > MAX_RESPONSE_BYTES) {
    problems.push(`maxResponseBytes must be an integer between 1 and ${MAX_RESPONSE_BYTES}`);
  }
  if (problems.length > 0 || typeof template === 'string') {
    throw new TypeError(
      `[askdare] Invalid httpTool "${String(definition.name)}": ${problems.join('; ')}`,
    );
  }

  const call = async (input: unknown, context: ToolContext): Promise<HttpCallResult> => {
    const values = input as z.infer<Input>;
    const url = fill(template, values as Record<string, unknown>);
    if (!url) return { kind: 'bad_value' };
    for (const [key, value] of Object.entries((await definition.query?.(values, context)) ?? {})) {
      if (value !== null && value !== undefined) url.searchParams.append(key, String(value));
    }
    // Only what the server's code sets: nothing of the visitor's request is forwarded.
    const headers = new Headers(await definition.headers?.(context));
    if (!headers.has('accept')) headers.set('accept', 'application/json');
    const payload: unknown = await definition.body?.(values, context);
    if (payload !== undefined && !headers.has('content-type')) {
      headers.set('content-type', 'application/json');
    }
    // Never cached (a framework's fetch cache could serve one visitor's answer to another), and
    // a redirect is an answer, not a new request.
    const init: RequestInit & { readonly cache: 'no-store' } = {
      method,
      headers,
      ...(payload === undefined ? {} : { body: JSON.stringify(payload) }),
      redirect: 'manual',
      cache: 'no-store',
      signal: context.signal,
    };
    const response = await fetch(url, init);
    const { status } = response;
    const discard = (): Promise<void> =>
      response.body ? response.body.cancel().catch(() => undefined) : Promise.resolve();
    if (status < 200 || status > 299) {
      await discard();
      return { kind: 'http_error', status };
    }
    let body: unknown = null;
    // 204 and 205 have no body by definition.
    if (status !== 204 && status !== 205) {
      if (!JSON_TYPE.test(response.headers.get('content-type') ?? '')) {
        await discard();
        return { kind: 'http_error', status };
      }
      const bytes = await readCapped(response, maxBytes);
      if (!bytes) return { kind: 'too_large', status };
      try {
        body = JSON.parse(new TextDecoder().decode(bytes));
      } catch {
        return { kind: 'http_error', status };
      }
    }
    if (!definition.response) return { kind: 'ok', output: body, status };
    try {
      return { kind: 'ok', output: await definition.response(body as Body, { status }), status };
    } catch (error) {
      return { kind: 'failed', status, error };
    }
  };

  const tool = defineTool({
    name: definition.name,
    description: definition.description,
    input: definition.input,
    kind: 'http',
    // defineTool checks its shape.
    ...(definition.approval === undefined ? {} : { approval: definition.approval }),
    ...(definition.timeoutMs === undefined ? {} : { timeoutMs: definition.timeoutMs }),
    ...(definition.replies ? { replies: definition.replies } : {}),
    ...(definition.ui ? { ui: definition.ui } : {}),
    execute: async (input, context) => {
      const result = await call(input, context);
      if (result.kind === 'failed') throw result.error;
      if (result.kind !== 'ok') throw new HttpToolError(result);
      return result.output as Output;
    },
  });
  return Object.freeze({
    ...tool,
    [HTTP_CALL]: call,
    [HTTP_TEMPLATE]: Object.freeze({ url: definition.url, method, maxResponseBytes: maxBytes }),
  });
}
