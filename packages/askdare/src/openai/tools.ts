import { zodResponsesFunction } from 'openai/helpers/zod';
import type {
  ResponseInputItem,
  Tool as ResponseTool,
  ToolChoiceAllowed,
  ToolChoiceOptions,
} from 'openai/resources/responses/responses';
import { z } from 'zod';
import type { Bot } from '../bot/define-bot';
import { WEB_SEARCH } from '../bot/web-search';
import type { ToolCallRecord, TurnRequest } from '../gateway';
import type { Passage } from '../knowledge/port';
import {
  SEARCH_KNOWLEDGE,
  SEARCH_KNOWLEDGE_DESCRIPTION,
  SEARCH_KNOWLEDGE_PARAMETERS,
  SEARCH_TIMEOUT_MS,
  searchKnowledge,
} from '../knowledge/tool';
import type { ToolUi } from '../protocol/tool-ui';
import {
  ApprovalSummaryError,
  approvalSummary,
  needsApproval,
  readToolReplies,
  readToolUi,
  type StoredToolCall,
  type Tool,
  type ToolContext,
  ToolUiLimitError,
} from '../tools/define-tool';
import {
  HANDOFF,
  HANDOFF_DESCRIPTION,
  handoffParameters,
  LIVE_HANDOFF_DESCRIPTION,
} from '../tools/handoff';
import { HTTP_CALL, type HttpCallResult, isHttpTool } from '../tools/http-tool';
import { loadedParameters } from '../tools/load';
import { APPROVAL_OUTPUTS, FAILURES, httpFailure, wrapToolOutput } from '../tools/outputs';
import { modelForms, SHOW_FORM, showFormDescription, showFormParameters } from '../tools/show-form';
import {
  SUGGEST_REPLIES,
  SUGGEST_REPLIES_DESCRIPTION,
  SUGGEST_REPLIES_FIRST_DESCRIPTION,
  SUGGEST_REPLIES_OUTPUT,
  SUGGEST_REPLIES_PARAMETERS,
} from '../tools/suggest-replies';
import type { RepliesMode } from './profiles/profile';
import type { FunctionCall } from './stream-mapper';

/** Larger tool results are replaced by an error so one call can't flood the context. */
const MAX_OUTPUT_CHARS = 16_000;

const definitions = new WeakMap<Bot, Map<RepliesMode, ResponseTool[]>>();

/** Ends the description of a tool that needs approval (ADR-0038, decision 4). */
export const APPROVAL_SENTENCE =
  'The visitor approves each call in the chat before it runs; the output says whether they did.';

/**
 * Whether the bot's model may call `suggest_replies`: the bot asks for it, and its model on a
 * provider profile can (ADR-0026, decision 6).
 */
function suggestsReplies(bot: Bot, replies: RepliesMode): boolean {
  return bot.widget.replies === 'suggest' && replies !== 'off';
}

/**
 * The bot's tools as the Responses API expects them, converted once per bot. `replies` says how the
 * bot's model handles `suggest_replies`: `after` on OpenAI, the model map's value on a profile.
 */
export function responseTools(bot: Bot, replies: RepliesMode = 'after'): ResponseTool[] {
  const perMode = definitions.get(bot) ?? new Map<RepliesMode, ResponseTool[]>();
  definitions.set(bot, perMode);
  let tools = perMode.get(replies);
  if (!tools) {
    tools = bot.tools.map((tool): ResponseTool => {
      const description = tool.approval
        ? `${tool.description} ${APPROVAL_SENTENCE}`
        : tool.description;
      // A tool loaded for the turn (an MCP server's) sends the schema it was listed with.
      const loaded = loadedParameters(tool);
      if (loaded) {
        return {
          type: 'function',
          name: tool.name,
          description,
          parameters: { ...loaded.parameters },
          strict: loaded.strict,
        };
      }
      const converted = zodResponsesFunction({
        name: tool.name,
        description,
        parameters: tool.input,
      });
      return {
        type: 'function',
        name: converted.name,
        description: converted.description ?? null,
        parameters: converted.parameters,
        strict: true,
      };
    });
    if (suggestsReplies(bot, replies)) {
      tools.push({
        type: 'function',
        name: SUGGEST_REPLIES,
        description:
          replies === 'before' ? SUGGEST_REPLIES_FIRST_DESCRIPTION : SUGGEST_REPLIES_DESCRIPTION,
        parameters: SUGGEST_REPLIES_PARAMETERS,
        strict: true,
      });
    }
    if (bot.handoff?.model) {
      tools.push({
        type: 'function',
        name: HANDOFF,
        description: bot.handoff.live ? LIVE_HANDOFF_DESCRIPTION : HANDOFF_DESCRIPTION,
        parameters: handoffParameters(bot.handoff.content !== 'none'),
        strict: true,
      });
    }
    if (modelForms(bot.forms).length > 0) {
      tools.push({
        type: 'function',
        name: SHOW_FORM,
        description: showFormDescription(bot.forms),
        parameters: showFormParameters(bot.forms),
        strict: true,
      });
    }
    if (bot.knowledge?.index) {
      tools.push({
        type: 'function',
        name: SEARCH_KNOWLEDGE,
        description: SEARCH_KNOWLEDGE_DESCRIPTION,
        parameters: SEARCH_KNOWLEDGE_PARAMETERS,
        strict: true,
      });
    } else if (bot.knowledge) {
      tools.push({
        type: 'file_search',
        vector_store_ids: [bot.knowledge.vectorStoreId],
        max_num_results: bot.knowledge.maxResults,
      });
    }
    const web = bot.webSearch;
    if (web) {
      // The hosted tool, never `web_search_preview`, which ignores the filters and live access
      // (https://developers.openai.com/api/docs/guides/tools-web-search). The country is the
      // bot's, never the visitor's.
      tools.push({
        type: WEB_SEARCH,
        ...(web.allowedDomains.length > 0
          ? { filters: { allowed_domains: [...web.allowedDomains] } }
          : {}),
        ...(web.contextSize ? { search_context_size: web.contextSize } : {}),
        ...(web.country ? { user_location: { type: 'approximate', country: web.country } } : {}),
        external_web_access: web.liveAccess,
      });
    }
    perMode.set(replies, tools);
  }
  return tools;
}

/**
 * The reserved tools a step may still call: `suggest_replies` until the model suggested,
 * `handoff` while the conversation has handoffs left and none ran in this turn, `show_form`
 * until it showed a form (ADR-0015, ADR-0030, ADR-0031), and `web_search` while the turn may still
 * search (ADR-0038).
 */
export interface StepOffer {
  readonly suggest: boolean;
  readonly handoff: boolean;
  readonly form: boolean;
  /** Absent means not offered. */
  readonly webSearch?: boolean;
}

const EVERYTHING: StepOffer = { suggest: true, handoff: true, form: true, webSearch: true };

/** The functions the model may call on a step but the last. */
function functionNames(bot: Bot, offer: StepOffer, replies: RepliesMode): string[] {
  return [
    ...bot.tools.map((tool) => tool.name),
    ...(bot.knowledge?.index ? [SEARCH_KNOWLEDGE] : []),
    ...(offer.handoff && bot.handoff?.model ? [HANDOFF] : []),
    ...(offer.form && modelForms(bot.forms).length > 0 ? [SHOW_FORM] : []),
    ...(offer.suggest && suggestsReplies(bot, replies) ? [SUGGEST_REPLIES] : []),
  ];
}

/** Whether a step may call a function, so the call after it has to be covered too. */
export function callsFunctions(
  bot: Bot,
  offer: StepOffer,
  replies: RepliesMode = 'after',
): boolean {
  return functionNames(bot, offer, replies).length > 0;
}

/**
 * On the last step a function call could no longer be answered, so only hosted tools stay
 * available; a reserved function the turn used up is left out, and so is `web_search` on a step
 * that may not search. Restricting through `allowed_tools` keeps the tool list, and the prompt
 * cache, intact.
 */
export function toolChoice(
  bot: Bot,
  lastStep: boolean,
  offer: StepOffer,
  replies: RepliesMode = 'after',
): ToolChoiceOptions | ToolChoiceAllowed {
  const everything = functionNames(bot, EVERYTHING, replies);
  const functions = lastStep ? [] : functionNames(bot, offer, replies);
  const web = bot.webSearch !== undefined && offer.webSearch === true;
  if (functions.length === everything.length && (bot.webSearch === undefined || web)) return 'auto';
  const allowed: ToolChoiceAllowed['tools'] = [
    ...functions.map((name) => ({ type: 'function', name })),
    ...(bot.knowledge?.vectorStoreId ? [{ type: 'file_search' }] : []),
    ...(web ? [{ type: WEB_SEARCH }] : []),
  ];
  return allowed.length > 0 ? { type: 'allowed_tools', mode: 'auto', tools: allowed } : 'none';
}

/** Tells the model on the last step that the functions it sees are out of reach. */
export const LAST_STEP_RULE =
  "This is the last step of the turn: no function can be called now, so write your answer to the visitor. If they asked for something only a function does, such as handing them over to a person or showing a form, say in one sentence that it can't be done in this answer and that they can ask for it again.";

/** The stored output of a call that a provider's model made on the last step anyway: it never ran. */
export const LAST_STEP_REFUSED =
  'Not run: no function could be called on the last step of the turn.';

/** Added to `LAST_STEP_RULE` when the last step may still run a hosted search. */
export const LAST_STEP_SEARCH_RULE =
  'Search only for facts to answer with, never for a way to do what only a function does.';

/**
 * The rule that goes after the instructions on a last step that leaves out functions the model
 * could call before. `allowed_tools` restricts the calls without telling the model why: asked for
 * a person or an offer with only `file_search` left, a model searched the documents over and over
 * until `max_output_tokens` ended the turn without an answer (live smoke, 2026-12). Hosted calls
 * past `max_tool_calls` are only ignored, so a bound doesn't stop that either. Undefined on every
 * other step, which keeps their instructions, and the prompt cache, as they were.
 */
export function lastStepRule(
  bot: Bot,
  lastStep: boolean,
  offer: StepOffer,
  replies: RepliesMode = 'after',
): string | undefined {
  if (!lastStep || !callsFunctions(bot, offer, replies)) return undefined;
  const searches =
    bot.knowledge?.vectorStoreId !== undefined ||
    (bot.webSearch !== undefined && offer.webSearch === true);
  return searches ? `${LAST_STEP_RULE} ${LAST_STEP_SEARCH_RULE}` : LAST_STEP_RULE;
}

/**
 * The most hosted tool calls one response may make, for a bot with web search (ADR-0038,
 * decision 3): the searches the step may still run, plus one for `file_search` when the bot has
 * it, since `max_tool_calls` counts both. Undefined when the bot has no web search.
 */
export function maxToolCalls(bot: Bot, searches: number): number | undefined {
  if (!bot.webSearch) return undefined;
  const calls = searches + (bot.knowledge?.vectorStoreId ? 1 : 0);
  // No hosted tool is allowed then, so there is nothing to bound.
  return calls > 0 ? calls : undefined;
}

class ToolTimeoutError extends Error {}

async function withTimeout<T>(
  run: (signal: AbortSignal) => T,
  timeoutMs: number,
  parent: AbortSignal,
): Promise<Awaited<T>> {
  const controller = new AbortController();
  const onAbort = (): void => controller.abort(parent.reason);
  parent.addEventListener('abort', onAbort, { once: true });
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller.abort(new ToolTimeoutError());
      reject(new ToolTimeoutError());
    }, timeoutMs);
  });
  try {
    return await Promise.race([Promise.resolve(run(controller.signal)), timeout]);
  } finally {
    clearTimeout(timer);
    parent.removeEventListener('abort', onAbort);
  }
}

type CallOutcome = ToolCallRecord['outcome'];

interface Invoked {
  readonly output: unknown;
  readonly outcome: CallOutcome;
  /** An `httpTool`'s status code, when its server answered. */
  readonly status?: number | undefined;
}

/** Whether a tool calls another server, so its calls count as remote (ADR-0038, decision 5). */
function isRemote(tool: Tool | undefined): boolean {
  return tool?.kind === 'http' || tool?.kind === 'mcp';
}

/** What the model sees of an `httpTool` call: the shaped body, or askdare's own failure. */
function httpOutcome(tool: Tool, result: HttpCallResult): Invoked {
  switch (result.kind) {
    case 'ok':
      return { output: result.output ?? null, outcome: 'ok', status: result.status };
    case 'http_error':
      return { output: httpFailure(result.status), outcome: 'error', status: result.status };
    case 'too_large':
      return { output: FAILURES.tooLarge, outcome: 'error', status: result.status };
    case 'bad_value':
      return { output: FAILURES.badValue, outcome: 'error' };
    case 'failed':
      // The developer's `response` threw: its class only, as for any remote call.
      console.error(`[askdare] tool "${tool.name}" failed: ${errorKind(result.error)}.`);
      return { output: FAILURES.failed, outcome: 'error', status: result.status };
  }
}

async function invoke(
  tool: Tool | undefined,
  call: FunctionCall,
  request: TurnRequest,
): Promise<Invoked> {
  if (!tool) return { output: { error: `Unknown tool "${call.name}".` }, outcome: 'error' };
  let args: unknown;
  try {
    args = JSON.parse(call.arguments);
  } catch {
    return { output: { error: 'Arguments were not valid JSON.' }, outcome: 'error' };
  }
  const parsed = tool.input.safeParse(args);
  if (!parsed.success) {
    return {
      output: { error: `Invalid arguments: ${z.prettifyError(parsed.error)}` },
      outcome: 'error',
    };
  }
  // Counted as it starts, and a call that then fails stays counted.
  if (isRemote(tool) && request.remoteCall && !(await takeRemoteCall(request.remoteCall))) {
    return { output: FAILURES.remoteLimit, outcome: 'error' };
  }
  try {
    const context = (signal: AbortSignal): ToolContext => ({
      botId: request.bot.id,
      visitorId: request.visitorId,
      locale: request.context.locale,
      identity: request.context.identity,
      source: request.source ?? 'chat',
      signal,
    });
    if (isHttpTool(tool)) {
      const result = await withTimeout(
        (signal) => tool[HTTP_CALL](parsed.data, context(signal)),
        tool.timeoutMs,
        request.signal,
      );
      return httpOutcome(tool, result);
    }
    const output = await withTimeout(
      (signal) => tool.execute(parsed.data, context(signal)),
      tool.timeoutMs,
      request.signal,
    );
    return { output: output ?? null, outcome: 'ok' };
  } catch (error) {
    if (error instanceof ToolTimeoutError) {
      return { output: FAILURES.timeout, outcome: 'timeout' };
    }
    if (request.signal.aborted) throw request.signal.reason;
    // The developer needs the details; the model and the visitor only learn that it failed. A
    // remote call's error may quote its URL, headers or the server's answer: its class only.
    if (isRemote(tool)) {
      console.error(`[askdare] tool "${tool.name}" failed: ${errorKind(error)}.`);
    } else {
      console.error(`[askdare] tool "${tool.name}" failed:`, error);
    }
    return { output: FAILURES.failed, outcome: 'error' };
  }
}

/** Asks the turn for a remote call; a store that fails refuses it, so limits fail closed. */
async function takeRemoteCall(remoteCall: () => Promise<boolean>): Promise<boolean> {
  try {
    return await remoteCall();
  } catch (error) {
    console.error(`[askdare] the remote call limits could not be checked: ${errorKind(error)}.`);
    return false;
  }
}

/** An error's class and code, never its message. */
function errorKind(error: unknown): string {
  if (!(error instanceof Error)) return typeof error;
  const code = (error as { code?: unknown }).code;
  return typeof code === 'string' ? `${error.name} (${code.slice(0, 40)})` : error.name;
}

/**
 * Runs a `search_knowledge` call against the bot's index, under the same timeout and abort rules
 * as a tool. The output is always wrapped as untrusted (ADR-0025, decision 6).
 */
async function search(
  call: FunctionCall,
  request: TurnRequest,
  onPassages: ((passages: readonly Passage[]) => void) | undefined,
): Promise<{ readonly output: string; readonly outcome: CallOutcome }> {
  const knowledge = request.bot.knowledge;
  if (!knowledge?.index) return { output: JSON.stringify(FAILURES.failed), outcome: 'error' };
  const { index, maxResults } = knowledge;
  try {
    const result = await withTimeout(
      (signal) => searchKnowledge(index, call.arguments, { maxResults, signal }),
      SEARCH_TIMEOUT_MS,
      request.signal,
    );
    if (result.outcome === 'ok') onPassages?.(result.passages);
    return result;
  } catch (error) {
    if (error instanceof ToolTimeoutError) {
      return { output: JSON.stringify(FAILURES.timeout), outcome: 'timeout' };
    }
    if (request.signal.aborted) throw request.signal.reason;
    // Database and embedding errors may quote the query: only the kind of error is logged.
    console.error(`[askdare] search_knowledge failed: ${errorKind(error)}.`);
    return { output: JSON.stringify(FAILURES.failed), outcome: 'error' };
  }
}

/** The developer's `ui` failed or broke a limit: name the tool, never the payload or the result. */
function uiError(tool: Tool, error: unknown): void {
  if (error instanceof ToolUiLimitError) {
    console.error(`[askdare] ui of tool "${tool.name}" was dropped: ${error.message}.`);
  } else {
    console.error(`[askdare] ui of tool "${tool.name}" failed:`, error);
  }
}

/**
 * Runs every function call of a step in parallel and returns the outputs to send back. Every call
 * gets an output, even on failure: a call left without one breaks the conversation (spike S1, E5).
 * When a successful call's tool defines reply options, the last such call's go to `onReplies`.
 * The successful calls' UI payloads go to `onUi` in call order once all are done (ADR-0017).
 */
export async function executeCalls(
  calls: readonly FunctionCall[],
  request: TurnRequest,
  handlers: {
    readonly onReplies?: (replies: readonly string[]) => void;
    readonly onUi?: (ui: ToolUi) => void;
    /** The passages a `search_knowledge` call returned to the model, for its citations. */
    readonly onPassages?: (passages: readonly Passage[]) => void;
  } = {},
): Promise<ResponseInputItem[]> {
  const tools = new Map(request.bot.tools.map((tool) => [tool.name, tool]));
  for (const call of calls) {
    request.emit({
      type: 'tool.status',
      messageId: request.messageId,
      callId: call.callId,
      name: call.name.slice(0, 64),
      state: 'running',
    });
  }
  const succeeded: (StoredToolCall | undefined)[] = [];
  const outputs = await Promise.all(
    calls.map(async (call, index) => {
      const startedAt = Date.now();
      let output: string;
      let outcome: CallOutcome;
      let status: number | undefined;
      // Search results are wrapped, and fit, before they get here; they never define cards.
      let searched = false;
      if (call.name === SEARCH_KNOWLEDGE && request.bot.knowledge?.index) {
        ({ output, outcome } = await search(call, request, handlers.onPassages));
        searched = outcome === 'ok';
      } else {
        const result = await invoke(tools.get(call.name), call, request);
        output = JSON.stringify(result.output);
        outcome = result.outcome;
        status = result.status;
        if (output.length > MAX_OUTPUT_CHARS) {
          output = JSON.stringify(FAILURES.tooLarge);
          outcome = 'error';
        }
      }
      const tool = tools.get(call.name);
      request.onToolCall?.({
        name: call.name.slice(0, 64),
        startedAt,
        durationMs: Date.now() - startedAt,
        outcome,
        kind: tool?.kind ?? 'function',
        ...(status === undefined ? {} : { status }),
      });
      request.emit({
        type: 'tool.status',
        messageId: request.messageId,
        callId: call.callId,
        name: call.name.slice(0, 64),
        state: outcome === 'ok' ? 'done' : 'error',
      });
      if (outcome === 'ok' && !searched) {
        succeeded[index] = {
          callId: call.callId,
          name: call.name,
          arguments: call.arguments,
          output,
        };
      }
      return {
        type: 'function_call_output',
        call_id: call.callId,
        // Failures are askdare's own text; only what the tool returned can be untrusted.
        output: outcome === 'ok' && !searched ? wrapToolOutput(request.bot, output, tool) : output,
      } as const;
    }),
  );
  const stored = succeeded.filter((call) => call !== undefined);
  // In call order once the step's calls are done, so the live turn and a reload agree.
  if (handlers.onUi) {
    for (const ui of readToolUi(request.bot.tools, stored, uiError)) handlers.onUi(ui);
  }
  // Picked from the outputs as stored, as the history does after a reload (openai/history.ts).
  const replies = readToolReplies(request.bot.tools, stored, (tool, error) =>
    console.error(`[askdare] replies of tool "${tool.name}" failed:`, error),
  );
  if (replies) handlers.onReplies?.(replies);
  return outputs;
}

/** A card the turn shows: the call that waits, and what the visitor approves. */
export interface ApprovalCard {
  readonly callId: string;
  readonly name: string;
  readonly summary: string;
  readonly handle: string;
}

/**
 * Triages a step's calls of tools that need approval (ADR-0038, decision 4): none of them runs.
 * The first whose arguments fit and whose summary can be written is the turn's card, when the turn
 * has none yet: it stays without output until the visitor answers, or gets `approval_unavailable`
 * when its handle can't be issued. Every other one is answered now: an argument error or a failure
 * before it, `one_at_a_time` after it. The live turn and the history pick the card the same way
 * (`approvalSummary`).
 */
export async function triageApprovals(
  calls: readonly FunctionCall[],
  request: TurnRequest,
  carded: boolean,
): Promise<{ readonly card?: ApprovalCard | undefined; readonly outputs: ResponseInputItem[] }> {
  let card: ApprovalCard | undefined;
  // A card that couldn't be shown still takes the turn's one card, as the history reads it.
  let tried = carded;
  const outputs: ResponseInputItem[] = [];
  const answer = (call: FunctionCall, output: string): void => {
    outputs.push({ type: 'function_call_output', call_id: call.callId, output });
  };
  for (const call of calls) {
    const tool = request.bot.tools.find((each) => each.name === call.name);
    if (!tool || !needsApproval(tool)) continue;
    if (tried) {
      answer(call, APPROVAL_OUTPUTS.oneAtATime);
      continue;
    }
    let args: unknown;
    try {
      args = JSON.parse(call.arguments);
    } catch {
      answer(call, JSON.stringify({ error: 'Arguments were not valid JSON.' }));
      continue;
    }
    const parsed = tool.input.safeParse(args);
    if (!parsed.success) {
      answer(
        call,
        JSON.stringify({ error: `Invalid arguments: ${z.prettifyError(parsed.error)}` }),
      );
      continue;
    }
    const summary = approvalSummary(tool, call.arguments, (error) => {
      // The developer's function: its class only, since its message may quote the arguments.
      console.error(
        error instanceof ApprovalSummaryError
          ? `[askdare] approval summary of tool "${tool.name}" was refused: ${error.message}.`
          : `[askdare] approval summary of tool "${tool.name}" failed: ${errorKind(error)}.`,
      );
    });
    const handle =
      summary === undefined
        ? undefined
        : await request
            .requestApproval?.({ callId: call.callId, name: call.name, arguments: call.arguments })
            .catch((error: unknown) => {
              console.error(`[askdare] could not issue an approval handle: ${errorKind(error)}.`);
              return undefined;
            });
    if (summary === undefined) {
      answer(call, JSON.stringify(FAILURES.failed));
      continue;
    }
    tried = true;
    if (handle === undefined) {
      answer(call, APPROVAL_OUTPUTS.unavailable);
      continue;
    }
    card = { callId: call.callId, name: call.name, summary, handle };
  }
  return { card, outputs };
}

/**
 * Answers `suggest_replies` calls with the fixed output. No bot code runs, and the visitor sees no
 * tool status: the options themselves are the result.
 */
export function answerSuggestions(calls: readonly FunctionCall[]): ResponseInputItem[] {
  return calls.map((call) => ({
    type: 'function_call_output',
    call_id: call.callId,
    output: SUGGEST_REPLIES_OUTPUT,
  }));
}

const DANGLING_CALL = /No tool output found for function call ([A-Za-z0-9_-]+)/;

/** The call ID from a 400 caused by a call left without output in an earlier, aborted turn. */
export function danglingCallId(error: unknown): string | undefined {
  if (!(error instanceof Error)) return undefined;
  return DANGLING_CALL.exec(error.message)?.[1];
}
