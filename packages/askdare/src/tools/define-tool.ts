import { z } from 'zod';
import { isApprovalSummary } from '../protocol/approval';
import { normalizeReplies } from '../protocol/replies';
import { isToolUi, TOOL_NAME, type ToolUi, toToolUiData } from '../protocol/tool-ui';
import type { VisitorIdentity } from '../security/identity';

/** What a tool may know about the request. Identity here is verified, never chosen by the model. */
export interface ToolContext {
  readonly botId: string;
  /** Server-generated, pseudonymous visitor ID. */
  readonly visitorId: string;
  readonly locale: string;
  /**
   * The signed-in user, verified with IDENTITY_SECRET (ADR-0009); undefined for anonymous
   * visitors. Trust only this for who the visitor is, never the model's arguments.
   */
  readonly identity?: VisitorIdentity | undefined;
  /**
   * Who runs the turn: a visitor's `chat`, the console's playground (`console`) or `askdare eval`
   * (`eval`), so a tool with side effects can stub them outside the chat. Always set by askdare;
   * optional for tests that call `execute` themselves.
   */
  readonly source?: 'chat' | 'console' | 'eval' | undefined;
  /** Aborted when the visitor leaves, the turn deadline passes or the tool times out. */
  readonly signal: AbortSignal;
}

/**
 * A value as `JSON.parse(JSON.stringify(value))` returns it: `toJSON()` applied (a `Date` becomes
 * a string), functions, symbols and `undefined` fields gone.
 */
export type Jsonified<T> = T extends { toJSON(): infer R }
  ? Jsonified<R>
  : T extends bigint | symbol | ((...args: never[]) => unknown) | undefined
    ? never
    : T extends readonly (infer Item)[]
      ? Jsonified<Item>[]
      : T extends object
        ? { [Key in keyof T as Jsonified<T[Key]> extends never ? never : Key]: Jsonified<T[Key]> }
        : T;

/**
 * What a tool reaches when it runs. `http` and `mcp` tools call another server: each call counts
 * against `limits.remoteCallsPerTurn` and `limits.remoteCalls`, and a failure is logged by its
 * error's class only, since its message may hold a URL or data. `httpTool` sets `http`, and the
 * MCP add-on `mcp`; a `defineTool` that calls a server itself may say so too. Default `function`.
 */
export type ToolKind = 'function' | 'http' | 'mcp';

/**
 * The visitor approves each call of the tool in the chat before it runs (ADR-0038, decision 4).
 * `summary` writes, from the validated arguments, the one sentence the visitor approves, such as
 * `Book a demo on Tuesday at 10:00 for ana@example.com`: plain text, at most 200 characters,
 * never Markdown. Show the values the model chose that matter, since the visitor checks them.
 */
export interface ToolApproval<Input = unknown> {
  readonly summary: (input: Input) => string;
}

/** One finding of a tool's own `doctor` checks (`Tool.diagnose`). Never secrets or remote text. */
export interface ToolCheck {
  readonly status: 'ok' | 'warn' | 'fail';
  readonly title: string;
  /** What to do about a warning or failure. */
  readonly fix?: string | undefined;
}

/** What a tool's `load` gets before a turn. */
export interface ToolLoadContext {
  readonly botId: string;
  /** Aborted when the turn's deadline passes. */
  readonly signal: AbortSignal;
  /**
   * Reports a problem to the handler's `onError`, as an `internal_error` with this error's
   * message, which must hold no URL, header, argument or remote text.
   */
  readonly report: (error: Error) => void;
}

/**
 * A tool's definition as read at runtime for one turn (`Tool.load`): what the model sees and the
 * arguments are checked against.
 */
export interface LoadedTool {
  /** Tells the model when and how to use the tool. */
  readonly description: string;
  /** The arguments' JSON Schema, sent to the model as it is: a `type: 'object'` schema. */
  readonly parameters: Readonly<Record<string, unknown>>;
  /** Whether `parameters` fits OpenAI's strict mode; `false` sends it best effort. */
  readonly strict: boolean;
  /** Checks the arguments against `parameters` before `execute` runs. */
  readonly input: z.ZodObject;
}

export interface ToolDefinition<
  Input extends z.ZodObject,
  Output = unknown,
  Ui = unknown,
  Name extends string = string,
> {
  /** Name the model calls, 1–64 letters, digits, `_` or `-`. */
  readonly name: Name;
  /** Tells the model when and how to use the tool. */
  readonly description: string;
  /**
   * Arguments schema. OpenAI strict mode requires every field: use `.nullable()` instead of
   * `.optional()`.
   */
  readonly input: Input;
  /** Runs on the server with validated arguments. The result is sent back to the model as JSON. */
  readonly execute: (input: z.infer<Input>, context: ToolContext) => Output | PromiseLike<Output>;
  /** Default 10 s. */
  readonly timeoutMs?: number;
  /** What the tool reaches, for the limits and the usage report; see {@link ToolKind}. */
  readonly kind?: ToolKind;
  /**
   * The visitor approves each call in the chat before it runs (ADR-0038, decision 4): the chat
   * shows `summary` with Approve and Decline, and the tool runs only after Approve, with the
   * arguments the server stored. Approval is consent, not authentication: decide whose account a
   * call acts on from `context.identity`, never from the arguments. `false` or absent: no approval.
   */
  readonly approval?: ToolApproval<z.infer<Input>> | false | undefined;
  /**
   * Options the visitor can click under the answer, derived from a successful result (ADR-0015).
   * It gets the result as the model received it, parsed back from JSON (a `Date` is a string), so
   * the options come back the same after a reload. A call that failed defines none. At most 4 of
   * up to 80 characters are shown, plain text without links; the others are dropped. The visitor
   * sends a clicked option as their own message. Only the latest answer shows options; when
   * several calls of a turn define them, the last one wins.
   */
  readonly replies?: (output: Jsonified<Output>) => readonly string[] | undefined;
  /**
   * What the visitor may see of a successful result, for a component the site registers with
   * `toolRenderers` (ADR-0017). Only this reaches the browser, never the result itself, so pick
   * the fields a visitor may see. It gets the result as the model received it, parsed back from
   * JSON, and runs again on every reload, so keep it pure: the same result, the same payload.
   * Return plain JSON of at most 8 KB and 8 levels, or `undefined` or `null` for none; a payload
   * over a limit is dropped whole. An answer shows at most 4, in call order.
   */
  readonly ui?: (output: Jsonified<Output>) => Ui | null | undefined;
  /**
   * For add-ons whose tools are defined elsewhere, such as an MCP server's (ADR-0038, decision 1):
   * runs before each turn and returns the definition the model sees in it, which replaces
   * `description` and `input` for that turn. `undefined`, a rejection or a timeout (6 s) leave
   * the tool out of the turn.
   */
  readonly load?: ((context: ToolLoadContext) => Promise<LoadedTool | undefined>) | undefined;
  /**
   * The tool's own `askdare doctor` checks. Tools that share one function (an add-on's tools of
   * one server) are checked once.
   */
  readonly diagnose?: ((signal: AbortSignal) => Promise<readonly ToolCheck[]>) | undefined;
}

/**
 * A tool the bot can call. `Name` and `Ui` carry the tool's name and the type its `ui` returns,
 * so a page can type its renderers with `import type` (ADR-0017).
 */
export interface Tool<Name extends string = string, Ui = unknown> {
  readonly name: Name;
  readonly description: string;
  readonly input: z.ZodObject;
  readonly execute: (input: unknown, context: ToolContext) => unknown;
  readonly timeoutMs: number;
  /** Absent means `function`. */
  readonly kind?: ToolKind | undefined;
  /** Present when the visitor approves each call first. */
  readonly approval?: ToolApproval | undefined;
  readonly replies?: ((output: unknown) => readonly string[] | undefined) | undefined;
  readonly ui?: ((output: unknown) => Ui | null | undefined) | undefined;
  /** Present when the tool's definition is read before each turn; see `ToolDefinition.load`. */
  readonly load?: ((context: ToolLoadContext) => Promise<LoadedTool | undefined>) | undefined;
  /** The tool's own `askdare doctor` checks; see `ToolDefinition.diagnose`. */
  readonly diagnose?: ((signal: AbortSignal) => Promise<readonly ToolCheck[]>) | undefined;
}

/** Finds fields OpenAI strict mode would reject, so they fail at startup instead of mid-chat. */
function strictModeProblems(schema: z.ZodType, path: string): string[] {
  if (schema instanceof z.ZodOptional || schema instanceof z.ZodDefault) {
    return [`${path || '(root)'} is optional; use .nullable() so the field is always present`];
  }
  if (schema instanceof z.ZodNullable)
    return strictModeProblems(schema.unwrap() as z.ZodType, path);
  if (schema instanceof z.ZodArray)
    return strictModeProblems(schema.element as z.ZodType, `${path}[]`);
  if (schema instanceof z.ZodObject) {
    return Object.entries(schema.shape).flatMap(([key, value]) =>
      strictModeProblems(value as z.ZodType, path ? `${path}.${key}` : key),
    );
  }
  return [];
}

/**
 * Declares a server-side function the model may call. Arguments are validated with the schema
 * before `execute` runs; failures are reported to the model, never to the visitor.
 */
export function defineTool<
  Input extends z.ZodObject,
  Output = unknown,
  Ui = never,
  const Name extends string = string,
>(definition: ToolDefinition<Input, Output, Ui, Name>): Tool<Name, Ui> {
  const problems: string[] = [];
  if (!TOOL_NAME.test(definition.name)) {
    problems.push('name must be 1-64 letters, digits, "_" or "-"');
  }
  if (definition.description.trim() === '') problems.push('description must not be empty');
  if (!(definition.input instanceof z.ZodObject)) problems.push('input must be a z.object schema');
  else problems.push(...strictModeProblems(definition.input, ''));
  const timeoutMs = definition.timeoutMs ?? 10_000;
  if (!Number.isInteger(timeoutMs) || timeoutMs < 100 || timeoutMs > 120_000) {
    problems.push('timeoutMs must be an integer between 100 and 120000');
  }
  const kind = definition.kind ?? 'function';
  if (!['function', 'http', 'mcp'].includes(kind)) {
    problems.push('kind must be "function", "http" or "mcp"');
  }
  const approval = definition.approval;
  if (
    approval !== undefined &&
    approval !== false &&
    (typeof approval !== 'object' || approval === null || typeof approval.summary !== 'function')
  ) {
    problems.push('approval must be { summary: (input) => string }, false or left out');
  }
  if (definition.replies !== undefined && typeof definition.replies !== 'function') {
    problems.push('replies must be a function of the result');
  }
  if (definition.ui !== undefined && typeof definition.ui !== 'function') {
    problems.push('ui must be a function of the result');
  }
  if (definition.load !== undefined && typeof definition.load !== 'function') {
    problems.push('load must be a function');
  }
  if (definition.diagnose !== undefined && typeof definition.diagnose !== 'function') {
    problems.push('diagnose must be a function');
  }
  if (problems.length > 0) {
    throw new TypeError(`[askdare] Invalid tool "${definition.name}": ${problems.join('; ')}`);
  }
  return Object.freeze({
    name: definition.name,
    description: definition.description.trim(),
    input: definition.input,
    execute: definition.execute as (input: unknown, context: ToolContext) => unknown,
    timeoutMs,
    kind,
    ...(approval ? { approval: approval as ToolApproval } : {}),
    ...(definition.replies
      ? { replies: definition.replies as (output: unknown) => readonly string[] | undefined }
      : {}),
    ...(definition.ui ? { ui: definition.ui as (output: unknown) => Ui | null | undefined } : {}),
    ...(definition.load ? { load: definition.load } : {}),
    ...(definition.diagnose ? { diagnose: definition.diagnose } : {}),
  });
}

/** Whether a tool's calls wait for the visitor's approval. */
export const needsApproval = (tool: Tool | undefined): tool is Tool & { approval: ToolApproval } =>
  tool?.approval !== undefined;

/**
 * The summary a visitor approves for a call: the tool's `approval.summary` of the arguments, when
 * they fit the tool's schema and it returns plain text of 1 to 200 characters. Whitespace runs,
 * line breaks included, become one space, and control characters go, so it reads as one line.
 * Undefined otherwise; a summary that throws or breaks the rule goes to `onError`, which never
 * gets the arguments. The live turn and the history both write it here.
 */
export function approvalSummary(
  tool: Tool,
  args: string,
  onError?: (error: unknown) => void,
): string | undefined {
  if (!tool.approval) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(args);
  } catch {
    return undefined;
  }
  const input = tool.input.safeParse(parsed);
  if (!input.success) return undefined;
  try {
    const summary: unknown = tool.approval.summary(input.data);
    if (typeof summary !== 'string') throw new ApprovalSummaryError();
    // Control and format characters (bidi overrides among them) would let a summary read
    // differently from what it says.
    const text = summary
      .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (!isApprovalSummary(text)) throw new ApprovalSummaryError();
    return text;
  } catch (error) {
    onError?.(error);
    return undefined;
  }
}

/** A summary that isn't plain text of 1 to 200 characters; it says so without quoting it. */
export class ApprovalSummaryError extends Error {
  constructor() {
    super('the approval summary is not plain text of 1 to 200 characters');
    this.name = 'ApprovalSummaryError';
  }
}

/** A function call as stored: arguments and output in JSON, no output if it failed or wasn't answered. */
export interface StoredToolCall {
  /** Needed for UI payloads, which the browser tells apart by call. */
  readonly callId?: string | undefined;
  readonly name: string;
  readonly arguments: string;
  readonly output: string | undefined;
}

/** The tool's output for a call, if it ran with arguments that fit its schema and succeeded. */
function successfulOutput(tool: Tool, call: StoredToolCall): unknown {
  if (call.output === undefined) return undefined;
  let args: unknown;
  try {
    args = JSON.parse(call.arguments);
  } catch {
    // The live turn refused these arguments, so the tool never ran.
    return undefined;
  }
  return tool.input.safeParse(args).success ? JSON.parse(call.output) : undefined;
}

/**
 * The options a turn's calls define, oldest call first (ADR-0015): the last call that
 * defines any wins. The live turn and the history both pick them here, from the stored JSON, so a
 * reload shows what the turn showed. Arguments that don't fit the tool's schema mean the call
 * failed, and a tool the bot no longer has defines nothing. A `replies` function that throws
 * defines none; `onError` hears about it.
 */
export function readToolReplies(
  tools: readonly Tool[],
  calls: readonly StoredToolCall[],
  onError?: (tool: Tool, error: unknown) => void,
): readonly string[] | undefined {
  let replies: readonly string[] | undefined;
  for (const call of calls) {
    const tool = tools.find((candidate) => candidate.name === call.name);
    if (!tool?.replies) continue;
    try {
      const output = successfulOutput(tool, call);
      if (output === undefined) continue;
      const items = tool.replies(output);
      const offered = Array.isArray(items) ? normalizeReplies(items) : undefined;
      if (offered) replies = offered;
    } catch (error) {
      onError?.(tool, error);
    }
  }
  return replies;
}

/** A `ui` payload broke the limits of ADR-0017; it says so without quoting the payload. */
export class ToolUiLimitError extends Error {
  constructor() {
    super('the payload is not plain JSON of at most 8 KB and 8 levels');
    this.name = 'ToolUiLimitError';
  }
}

/**
 * The payloads a turn's calls define for the visitor, in call order (ADR-0017), as the live turn
 * and the history both send them. A call without an ID, a failed call and a tool without `ui`
 * define none. A `ui` that throws, or returns a payload over the limits, defines none either;
 * `onError` hears about it. The caller keeps at most `MAX_TOOL_UI` per answer.
 */
export function readToolUi(
  tools: readonly Tool[],
  calls: readonly StoredToolCall[],
  onError?: (tool: Tool, error: unknown) => void,
): readonly ToolUi[] {
  const payloads: ToolUi[] = [];
  for (const call of calls) {
    const tool = tools.find((candidate) => candidate.name === call.name);
    if (!tool?.ui || call.callId === undefined || call.output === undefined) continue;
    try {
      const output = successfulOutput(tool, call);
      if (output === undefined) continue;
      const value = tool.ui(output);
      if (value === undefined || value === null) continue;
      const data = toToolUiData(value);
      if (data === undefined) throw new ToolUiLimitError();
      const payload = { callId: call.callId, name: tool.name, data };
      // A call ID the protocol can't carry would be refused by every client.
      if (isToolUi(payload)) payloads.push(payload);
    } catch (error) {
      onError?.(tool, error);
    }
  }
  return payloads;
}
