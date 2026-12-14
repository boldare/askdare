import {
  defineTool,
  type LoadedTool,
  type Tool,
  type ToolApproval,
  type ToolCheck,
  type ToolContext,
  type ToolLoadContext,
  type VisitorIdentity,
} from '@boldare/askdare';
import { z } from 'zod';
import { checkHeaders, withConnection } from './connection';
import {
  type FixedArgumentRefusal,
  type FixedArguments,
  fixSchema,
  isJsonValue,
  parseFixedArguments,
} from './fixed-arguments';
import {
  type ArgumentCheck,
  argumentChecker,
  canonical,
  FINGERPRINT,
  fingerprint,
  isPlainObject,
  isStrictCompatible,
  MAX_DESCRIPTION_CHARS,
} from './schema';

/** How long a listing (connect, initialize and `tools/list`) may take. */
export const LIST_TIMEOUT_MS: number = 5_000;
/** How long a listing is reused by every turn of the instance. */
export const LIST_CACHE_MS: number = 10 * 60_000;
/** After a failed listing, turns go without the server's tools this long before it is tried again. */
export const LIST_RETRY_MS: number = 30_000;

/** What `headers` gets: for a listing, shared by every visitor, or for one visitor's call. */
export type McpHeadersContext =
  | {
      /** `tools/list`, for every visitor and bot of the instance: there is no visitor. */
      readonly operation: 'list';
    }
  | {
      readonly operation: 'call';
      /** The MCP tool's name, as the server lists it. */
      readonly tool: string;
      readonly botId: string;
      /** Server-generated, pseudonymous visitor ID. */
      readonly visitorId: string;
      readonly locale: string;
      /** The signed-in user, verified by askdare (ADR-0009); undefined for anonymous visitors. */
      readonly identity?: VisitorIdentity | undefined;
      readonly source?: 'chat' | 'console' | 'eval' | undefined;
    };

/** What `headers` and a fixed argument's function get for a call. */
type McpCallContext = Extract<McpHeadersContext, { operation: 'call' }>;

/** A JSON value: a string, a finite number, a boolean, `null`, or arrays and plain objects of those. */
type McpArgumentValue =
  | string
  | number
  | boolean
  | null
  | readonly McpArgumentValue[]
  | { readonly [key: string]: McpArgumentValue };

/**
 * What a tool's approval gets: the model's arguments as the model's schema validated them,
 * without the fixed ones.
 */
type McpApproval = ToolApproval<Readonly<Record<string, unknown>>>;

/** One allowed tool, with its fingerprint and approval. */
export interface McpAllowedTool {
  /** The tool's name as the server lists it: letters, digits, `_` and `-`. */
  readonly name: string;
  /**
   * The fingerprint `askdare doctor` prints for the tool's definition. When the server's
   * definition no longer matches, the tool is left out of every turn until you check the change
   * and pin the new one.
   */
  readonly fingerprint?: string | undefined;
  /**
   * `{ summary }` (core's `ToolApproval`): the visitor approves every call first, with the one
   * sentence `summary` writes from the validated arguments, such as
   * `Create a ticket "Printer broken" for ana@example.com`. `false`: calls run without approval,
   * whatever the server says. Absent: tools the server marks `readOnlyHint: true` run without
   * approval, and any other is left out (a tool that may write needs a summary).
   */
  readonly approval?: ToolApproval<Readonly<Record<string, unknown>>> | false | undefined;
  /**
   * Values for top-level arguments from your code, never from the model, such as
   * `{ repoName: 'acme/docs' }`. They leave the schema the model gets. A function runs on every
   * call with what `headers` gets, for a value per visitor such as a tenant from `identity`.
   */
  readonly arguments?:
    | Readonly<
        Record<
          string,
          | McpArgumentValue
          | ((context: McpCallContext) => McpArgumentValue | PromiseLike<McpArgumentValue>)
        >
      >
    | undefined;
}

export interface McpToolsOptions {
  /** A label for the server, `[a-z0-9_-]`, at most 32: tools are named `<server>__<tool>`. */
  readonly server: string;
  /**
   * The server's Streamable HTTP endpoint, an `https:` URL (`http:` for `localhost`, `127.0.0.1`
   * and `[::1]` outside production). Fixed here: nothing in a turn can change it.
   */
  readonly url: string;
  /**
   * Headers for the server, such as its token, from the server's code: never from the model or
   * the visitor's request. Never logged and never sent to OpenAI or the browser.
   */
  readonly headers?:
    | ((
        context: McpHeadersContext,
      ) => Readonly<Record<string, string>> | PromiseLike<Readonly<Record<string, string>>>)
    | undefined;
  /** The tools the bot may use; any other tool of the server doesn't exist for it. */
  readonly allow: readonly (string | McpAllowedTool)[];
  /** How long a call may take: default 10 s, at most 30 s. */
  readonly timeoutMs?: number | undefined;
}

/** The tool answered `isError`: the model sees askdare's failure text, not the server's. */
export class McpToolError extends Error {
  constructor() {
    super('the MCP tool returned an error');
    this.name = 'McpToolError';
  }
}

/** The tool isn't available now: the server can't be listed, or refused it. */
export class McpToolUnavailableError extends Error {
  constructor() {
    super('the MCP tool is not available');
    this.name = 'McpToolUnavailableError';
  }
}

/**
 * A fixed argument's function returned something other than JSON, or the merged arguments don't
 * fit the tool's schema. Nothing was sent.
 */
class McpFixedArgumentsError extends Error {
  constructor() {
    super('the fixed arguments of the MCP tool do not fit its schema');
    this.name = 'McpFixedArgumentsError';
  }
}

/** A listing took longer than `LIST_TIMEOUT_MS`. */
class McpListingTimeoutError extends Error {
  constructor() {
    super('the MCP server was not listed in time');
    this.name = 'McpListingTimeoutError';
  }
}

const SERVER = /^[a-z0-9_-]{1,32}$/;
const MCP_NAME = /^[A-Za-z0-9_-]{1,64}$/;
const LOOPBACK: ReadonlySet<string> = new Set(['localhost', '127.0.0.1', '[::1]']);

function isProduction(): boolean {
  return (
    (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.[
      'NODE_ENV'
    ] === 'production'
  );
}

/** An error's class only: an MCP error may quote the URL, the headers or the server's text. */
function errorName(error: unknown): string {
  return error instanceof Error ? error.name : typeof error;
}

interface Entry {
  readonly name: string;
  readonly fingerprint?: string | undefined;
  readonly approval?: McpApproval | false | undefined;
  readonly arguments?: FixedArguments | undefined;
}

/** An allowed tool as the latest listing has it. */
interface Listed {
  readonly fingerprint: string;
  /** Usable this turn; absent when refused. */
  readonly loaded?: LoadedTool | undefined;
  /** Checks the model's arguments. */
  readonly check?: ((args: unknown) => ArgumentCheck) | undefined;
  /** Checks the model's arguments merged with the fixed ones, against the full schema. */
  readonly checkMerged?: ((args: unknown) => ArgumentCheck) | undefined;
  /** Why it is left out. */
  readonly refused?: string | undefined;
  /** The pinned fingerprint differs. */
  readonly changed?: boolean | undefined;
  /** Its fixed arguments don't fit its schema. */
  readonly unfixable?: FixedArgumentRefusal | undefined;
}

type Listing =
  | {
      readonly ok: true;
      readonly at: number;
      readonly tools: ReadonlyMap<string, Listed>;
      /** How many tools the server listed in all. */
      readonly count: number;
    }
  | { readonly ok: false; readonly at: number; readonly error: string };

function parseUrl(url: unknown): URL | string {
  if (typeof url !== 'string') return 'url must be a string';
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return 'url must be an absolute URL';
  }
  if (parsed.username !== '' || parsed.password !== '') return 'url must not hold credentials';
  if (parsed.hash !== '') return 'url must have no fragment';
  if (parsed.protocol === 'http:') {
    if (!LOOPBACK.has(parsed.hostname)) return 'url must use https: (http: only for localhost)';
    if (isProduction()) return 'url must use https: in production';
  } else if (parsed.protocol !== 'https:') {
    return 'url must use https:';
  }
  return parsed;
}

function parseEntry(entry: unknown, problems: string[]): Entry | undefined {
  const value = typeof entry === 'string' ? { name: entry } : entry;
  if (!isPlainObject(value) || typeof value['name'] !== 'string') {
    problems.push(
      'each allow entry must be a tool name or { name, fingerprint?, approval?, arguments? }',
    );
    return undefined;
  }
  const name = value['name'];
  if (!MCP_NAME.test(name)) {
    problems.push(`allowed tool "${name.slice(0, 64)}" must be letters, digits, "_" or "-"`);
  }
  const pinned = value['fingerprint'];
  if (pinned !== undefined && (typeof pinned !== 'string' || !FINGERPRINT.test(pinned))) {
    problems.push(`fingerprint of "${name}" must be one askdare doctor printed`);
  }
  const approval = value['approval'];
  if (
    approval !== undefined &&
    approval !== false &&
    !(isPlainObject(approval) && typeof approval['summary'] === 'function')
  ) {
    problems.push(
      `approval of "${name}" must be { summary: (input) => string }, false or left out`,
    );
  }
  const fixed = parseFixedArguments(name, value['arguments'], problems);
  return {
    name,
    ...(typeof pinned === 'string' ? { fingerprint: pinned } : {}),
    ...(fixed ? { arguments: fixed } : {}),
    ...(approval === false || isPlainObject(approval)
      ? { approval: approval as McpApproval | false }
      : {}),
  };
}

/** The schema as the model gets it: the dialect marker means nothing to it. */
function modelSchema(schema: Record<string, unknown>): Record<string, unknown> {
  const { $schema: _dialect, ...rest } = schema;
  return rest;
}

/** One allowed tool of a listing: usable, or why not. */
function listTool(entry: Entry, definition: Record<string, unknown>): Listed {
  const description =
    typeof definition['description'] === 'string' ? definition['description'].trim() : '';
  const annotations = isPlainObject(definition['annotations']) ? definition['annotations'] : {};
  const readOnly = annotations['readOnlyHint'] === true;
  const print = fingerprint({
    name: entry.name,
    description: typeof definition['description'] === 'string' ? definition['description'] : '',
    inputSchema: definition['inputSchema'],
    readOnlyHint: typeof annotations['readOnlyHint'] === 'boolean' ? readOnly : undefined,
  });
  if (entry.fingerprint !== undefined && entry.fingerprint !== print) {
    return { fingerprint: print, changed: true, refused: 'its definition changed' };
  }
  if (description.length > MAX_DESCRIPTION_CHARS) {
    return {
      fingerprint: print,
      refused: `its description is longer than ${MAX_DESCRIPTION_CHARS} characters`,
    };
  }
  if (entry.approval === undefined && !readOnly) {
    return {
      fingerprint: print,
      refused:
        'the server does not mark it read-only (readOnlyHint), so it needs approval: { summary } or approval: false in allow',
    };
  }
  const checker = argumentChecker(definition['inputSchema']);
  if (typeof checker !== 'function') return { fingerprint: print, refused: checker.refused };
  const full = definition['inputSchema'] as Record<string, unknown>;
  let modelChecker = checker;
  let schema = modelSchema(full);
  if (entry.arguments) {
    const fixed = fixSchema(full, entry.arguments);
    if ('refusal' in fixed) {
      return {
        fingerprint: print,
        refused: `it can't fix "${fixed.refusal.argument}": ${fixed.refusal.reason}`,
        unfixable: fixed.refusal,
      };
    }
    modelChecker = fixed.check;
    schema = modelSchema(fixed.schema);
  }
  const input = z.looseObject({}).superRefine((args, context) => {
    const result = modelChecker(args);
    if (!result.valid) context.addIssue({ code: 'custom', message: result.message });
  });
  return {
    fingerprint: print,
    check: modelChecker,
    checkMerged: checker,
    loaded: {
      description: description || `The "${entry.name}" tool.`,
      parameters: schema,
      strict: isStrictCompatible(schema),
      input,
    },
  };
}

/**
 * The data the text and the structured content both carry, or undefined when they differ. The
 * spec asks a server to send structured content as text too, and FastMCP wraps its text as
 * `{ result }`.
 */
function duplicated(joined: string, structured: unknown): { readonly value: unknown } | undefined {
  const candidates = [structured];
  if (isPlainObject(structured) && Object.keys(structured).join() === 'result') {
    candidates.push(structured['result']);
  }
  try {
    let parsed: string | undefined;
    try {
      parsed = canonical(JSON.parse(joined));
    } catch {
      // Not JSON: only the same string can match.
    }
    for (const candidate of candidates) {
      if (candidate === joined || (parsed !== undefined && parsed === canonical(candidate))) {
        return { value: candidate };
      }
    }
  } catch {
    // Nested too deep to compare: both are sent.
  }
  return undefined;
}

/**
 * What the model sees of a result: its text and structured content, one of them when they carry
 * the same data, never anything to fetch.
 */
function resultOutput(result: unknown): Record<string, unknown> {
  if (!isPlainObject(result)) throw new McpToolError();
  if (result['isError'] === true) throw new McpToolError();
  const blocks = Array.isArray(result['content']) ? result['content'] : [];
  const texts: string[] = [];
  let omitted = 0;
  for (const block of blocks) {
    if (isPlainObject(block) && block['type'] === 'text' && typeof block['text'] === 'string') {
      texts.push(block['text']);
    } else {
      // Images, audio, resource links and embedded resources: dropped, never fetched.
      omitted += 1;
    }
  }
  const output: Record<string, unknown> = {};
  const joined = texts.length > 0 ? texts.join('\n') : undefined;
  const structured = result['structuredContent'];
  const same =
    joined !== undefined && structured !== undefined ? duplicated(joined, structured) : undefined;
  if (same && typeof same.value === 'string') {
    output['text'] = same.value;
  } else {
    // A duplicate that isn't a string goes as the server sent it: as text, the model would read
    // it as escaped JSON inside JSON.
    if (joined !== undefined && !same) output['text'] = joined;
    if (structured !== undefined) output['structuredContent'] = structured;
  }
  if (omitted > 0) output['omittedContent'] = omitted;
  return output;
}

/**
 * Tools from a remote MCP server for `defineBot({ tools })` (ADR-0038, decision 1). askdare is
 * the MCP client: only the tools `allow` names exist for the bot, named `<server>__<tool>`;
 * their descriptions and schemas are read from the server's `tools/list` before a turn, cached
 * for 10 minutes; arguments are checked against the listed schema; each call has a timeout and
 * the 16,000-character cap; results are always wrapped as untrusted; and a tool the server
 * doesn't mark read-only needs the visitor's approval with your `summary`. An entry's
 * `arguments` fix top-level arguments to values from your code, which the model never sees.
 *
 * ```ts
 * const crm = mcpTools({
 *   server: 'crm',
 *   url: 'https://mcp.example.com/mcp',
 *   headers: () => ({ authorization: `Bearer ${process.env.CRM_MCP_TOKEN}` }),
 *   allow: [
 *     'find_contact',
 *     { name: 'create_ticket', approval: { summary: (input) => `Create a ticket "${input.title}"` } },
 *   ],
 * });
 * defineBot({ tools: [...crm] });
 * ```
 */
export function mcpTools(options: McpToolsOptions): Tool[] {
  const problems: string[] = [];
  const server = options.server;
  if (typeof server !== 'string' || !SERVER.test(server)) {
    problems.push('server must be 1-32 lowercase letters, digits, "_" or "-"');
  }
  const url = parseUrl(options.url);
  if (typeof url === 'string') problems.push(url);
  if (options.headers !== undefined && typeof options.headers !== 'function') {
    problems.push('headers must be a function');
  }
  const timeoutMs = options.timeoutMs ?? 10_000;
  if (!Number.isInteger(timeoutMs) || timeoutMs < 100 || timeoutMs > 30_000) {
    problems.push('timeoutMs must be an integer between 100 and 30000');
  }
  const entries: Entry[] = [];
  if (!Array.isArray(options.allow) || options.allow.length === 0) {
    problems.push('allow must name at least one tool');
  } else if (options.allow.length > 64) {
    problems.push('allow may name at most 64 tools');
  } else {
    for (const each of options.allow) {
      const entry = parseEntry(each, problems);
      if (entry) entries.push(entry);
    }
    if (new Set(entries.map((entry) => entry.name)).size !== entries.length) {
      problems.push('allow must name each tool once');
    }
  }
  if (problems.length > 0) {
    throw new TypeError(
      `[askdare-mcp] Invalid mcpTools "${String(server)}": ${problems.join('; ')}`,
    );
  }
  const endpoint = url as URL;
  const label = `MCP server "${server}"`;

  const headersFor = async (context: McpHeadersContext): Promise<Record<string, string>> =>
    options.headers ? checkHeaders(await options.headers(context)) : {};

  let listing: Listing | undefined;
  let pending: Promise<Listing> | undefined;
  // Reported once until a listing succeeds again, and refusals once per listing.
  let failureReported = false;
  let refusalsReported: Listing | undefined;

  /** Gives up when the signal aborts, so nothing it waits on (`headers` too) can hold a listing. */
  const bounded = <T>(work: Promise<T>, signal: AbortSignal): Promise<T> =>
    new Promise<T>((resolve, reject) => {
      const stop = (): void => reject(new McpListingTimeoutError());
      if (signal.aborted) stop();
      signal.addEventListener('abort', stop, { once: true });
      work.then(resolve, reject).finally(() => signal.removeEventListener('abort', stop));
    });

  const list = async (): Promise<Listing> => {
    const at = Date.now();
    try {
      const signal = AbortSignal.timeout(LIST_TIMEOUT_MS);
      const result = await bounded(
        headersFor({ operation: 'list' }).then((headers) =>
          withConnection(endpoint, headers, signal, LIST_TIMEOUT_MS, (client) =>
            client.listTools(undefined, { signal, timeout: LIST_TIMEOUT_MS }),
          ),
        ),
        signal,
      );
      const listed = new Map<string, Record<string, unknown>>();
      for (const tool of Array.isArray(result.tools) ? result.tools : []) {
        if (isPlainObject(tool) && typeof tool['name'] === 'string' && !listed.has(tool['name'])) {
          listed.set(tool['name'], tool);
        }
      }
      const tools = new Map<string, Listed>();
      for (const entry of entries) {
        const definition = listed.get(entry.name);
        if (definition) tools.set(entry.name, listTool(entry, definition));
      }
      return { ok: true, at, tools, count: listed.size };
    } catch (error) {
      return { ok: false, at, error: errorName(error) };
    }
  };

  /** The latest listing, read again when 10 minutes old, or 30 s after a failure. */
  const current = (): Promise<Listing> => {
    const now = Date.now();
    if (listing && now - listing.at < (listing.ok ? LIST_CACHE_MS : LIST_RETRY_MS)) {
      return Promise.resolve(listing);
    }
    pending ??= list().then((result) => {
      listing = result;
      pending = undefined;
      if (result.ok) failureReported = false;
      return result;
    });
    return pending;
  };

  const report = (result: Listing, send: (error: Error) => void): void => {
    if (!result.ok) {
      if (failureReported) return;
      failureReported = true;
      send(
        new Error(
          `${label} could not be listed (${result.error}); its tools are left out of turns until it can.`,
        ),
      );
      return;
    }
    if (refusalsReported === result) return;
    refusalsReported = result;
    const missing = entries.filter((entry) => !result.tools.has(entry.name));
    const refused = [...result.tools].filter(([, tool]) => tool.refused !== undefined);
    if (missing.length === 0 && refused.length === 0) return;
    const parts = [
      ...missing.map((entry) => `"${entry.name}" is not listed`),
      ...refused.map(([name, tool]) => `"${name}" is left out: ${tool.refused}`),
    ];
    send(new Error(`${label}: ${parts.join('; ')}. Run askdare doctor.`));
  };

  const load = async (entry: Entry, context: ToolLoadContext): Promise<LoadedTool | undefined> => {
    const waiting = current();
    const result = await Promise.race([
      waiting,
      new Promise<undefined>((resolve) => {
        if (context.signal.aborted) resolve(undefined);
        context.signal.addEventListener('abort', () => resolve(undefined), { once: true });
      }),
    ]);
    if (!result) return undefined;
    report(result, context.report);
    return result.ok ? result.tools.get(entry.name)?.loaded : undefined;
  };

  /** The fixed arguments' values for one call: a function's must be JSON. */
  const resolveFixed = async (
    fixed: FixedArguments,
    context: McpCallContext,
  ): Promise<Record<string, unknown>> => {
    const values = await Promise.all(
      Object.entries(fixed).map(async ([name, value]): Promise<[string, unknown]> => {
        if (typeof value !== 'function') return [name, value];
        const computed: unknown = await value(context);
        if (!isJsonValue(computed)) throw new McpFixedArgumentsError();
        return [name, computed];
      }),
    );
    return Object.fromEntries(values);
  };

  const call = async (entry: Entry, input: unknown, context: ToolContext): Promise<unknown> => {
    // askdare checked the arguments against the turn's listing; a direct call is checked here.
    const result = await current();
    const listed = result.ok ? result.tools.get(entry.name) : undefined;
    if (!listed?.check || listed.refused !== undefined) throw new McpToolUnavailableError();
    const checked = listed.check(input);
    if (!checked.valid) throw new McpToolUnavailableError();
    const callContext: McpCallContext = {
      operation: 'call',
      tool: entry.name,
      botId: context.botId,
      visitorId: context.visitorId,
      locale: context.locale,
      identity: context.identity,
      source: context.source,
    };
    let args = input as Record<string, unknown>;
    if (entry.arguments) {
      // The model's arguments can't hold a fixed name: the check above refused it.
      args = { ...args, ...(await resolveFixed(entry.arguments, callContext)) };
      if (!listed.checkMerged?.(args).valid) throw new McpFixedArgumentsError();
    }
    const headers = await headersFor(callContext);
    const signal = AbortSignal.any([context.signal, AbortSignal.timeout(timeoutMs)]);
    const answer = await withConnection(endpoint, headers, signal, timeoutMs, (client) =>
      client.callTool({ name: entry.name, arguments: args }, { signal, timeout: timeoutMs }),
    );
    return resultOutput(answer);
  };

  const diagnose = async (signal: AbortSignal): Promise<ToolCheck[]> => {
    // A fresh listing, so the checks see the server as it is now.
    const result = await Promise.race([
      list(),
      new Promise<undefined>((resolve) => {
        if (signal.aborted) resolve(undefined);
        signal.addEventListener('abort', () => resolve(undefined), { once: true });
      }),
    ]);
    if (!result?.ok) {
      return [
        {
          status: 'fail',
          title: `${label} could not be reached and listed in ${LIST_TIMEOUT_MS / 1000} s${result ? ` (${result.error})` : ''}.`,
          fix: 'Check its url, that the app can reach it, and the token headers returns.',
        },
      ];
    }
    listing = result;
    // A fresh listing, as a turn's would be: the next failure is reported again.
    failureReported = false;
    const checks: ToolCheck[] = [
      { status: 'ok', title: `${label} is reachable and lists ${result.count} tools.` },
    ];
    const missing = entries.filter((entry) => !result.tools.has(entry.name));
    checks.push(
      missing.length === 0
        ? { status: 'ok', title: `${label} lists every tool in allow.` }
        : {
            status: 'warn',
            title: `${label} does not list ${missing.map((entry) => `"${entry.name}"`).join(', ')}.`,
            fix: 'Remove the name from allow, or check the tool’s name on the server.',
          },
    );
    const changed = [...result.tools].filter(([, tool]) => tool.changed);
    if (changed.length > 0) {
      checks.push({
        status: 'warn',
        title: `${label} changed ${changed.map(([name]) => `"${name}"`).join(', ')} since its fingerprint was pinned; left out of turns.`,
        fix: 'Read the new description and schema, then pin the fingerprint printed below.',
      });
    }
    const unfixable = [...result.tools].flatMap(([name, tool]) =>
      tool.unfixable ? [`"${tool.unfixable.argument}" of "${name}": ${tool.unfixable.reason}`] : [],
    );
    if (unfixable.length > 0) {
      checks.push({
        status: 'fail',
        title: `${label} can't fix ${unfixable.join('; ')}.`,
        fix: 'Fix only top-level properties of the tool’s input schema, with values it accepts, or leave the tool’s arguments out of allow.',
      });
    }
    const refused = [...result.tools].filter(
      ([, tool]) => tool.refused && !tool.changed && !tool.unfixable,
    );
    if (refused.length > 0) {
      checks.push({
        status: 'warn',
        title: `${label} leaves out ${refused.map(([name, tool]) => `"${name}" (${tool.refused})`).join('; ')}.`,
        fix: refused.some(([, tool]) => tool.refused?.includes('readOnlyHint'))
          ? 'A tool that may write needs approval: { summary } or approval: false in allow.'
          : 'Check the tool’s definition on the server: askdare can’t use it as listed.',
      });
    }
    const prints = [...result.tools].map(([name, tool]) => `${name} ${tool.fingerprint}`);
    for (let start = 0; start < prints.length; start += 4) {
      checks.push({
        status: 'ok',
        title: `${label} fingerprints: ${prints.slice(start, start + 4).join(', ')}`,
      });
    }
    return checks;
  };

  return entries.map((entry) =>
    defineTool({
      name: `${server}__${entry.name}`,
      description: `The "${entry.name}" tool of the ${label}.`,
      // The listed schema checks the arguments in each turn (`load`).
      input: z.looseObject({}),
      execute: (input, context) => call(entry, input, context),
      timeoutMs,
      kind: 'mcp',
      ...(entry.approval ? { approval: entry.approval } : {}),
      load: (context) => load(entry, context),
      diagnose,
    }),
  );
}
