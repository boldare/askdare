import type { Bot } from '../bot/define-bot';
import type { Tool } from './define-tool';

/** What the model gets when a call fails after its arguments were valid. */
export const FAILURES = {
  timeout: { error: 'The tool timed out.' },
  failed: { error: 'The tool failed.' },
  tooLarge: { error: 'The tool returned too much data.' },
  /** A value for an `httpTool` URL was empty, `.` or `..`. */
  badValue: { error: 'A value cannot be used in the URL.' },
  /** The turn's or a day's remote calls are used up (`limits.remoteCalls`). */
  remoteLimit: {
    error: 'Too many calls to other services for now. Answer without this tool.',
  },
} as const;

/**
 * What the model gets for a call that waited for the visitor's approval (ADR-0038, decision 4),
 * when it didn't run: the visitor declined, wrote a message instead or let the card expire
 * (`not_approved`), it was a second approval call in the turn (`one_at_a_time`), or its card
 * couldn't be shown (`approval_unavailable`).
 */
export const APPROVAL_OUTPUTS = {
  declined: '{"status":"declined"}',
  notApproved: '{"status":"not_approved"}',
  oneAtATime: '{"status":"one_at_a_time"}',
  /** The card couldn't be shown (its handle couldn't be issued): the call didn't run. */
  unavailable: '{"status":"approval_unavailable"}',
} as const;

/** Ends the description of a tool that needs approval (ADR-0038, decision 4). */
export const APPROVAL_SENTENCE =
  'The visitor approves each call in the chat before it runs; the output says whether they did.';

/** Whether a stored output is one of askdare's own for a call that waited for approval. */
export function isApprovalOutput(output: string): boolean {
  return (Object.values(APPROVAL_OUTPUTS) as string[]).includes(output);
}

/** What the model gets when an `httpTool`'s server answered with anything but a `2xx` JSON body. */
export function httpFailure(status: number): {
  readonly error: 'http_error';
  readonly status: number;
} {
  return { error: 'http_error', status };
}

const FAILED_OUTPUTS: ReadonlySet<string> = new Set(
  Object.values(FAILURES).map((failure) => JSON.stringify(failure)),
);
const HTTP_FAILURE = /^\{"error":"http_error","status":\d{1,3}\}$/;

/**
 * Whether a stored output is one askdare wrote for a call that failed while running. Calls with
 * invalid arguments are recognized by their arguments instead (`readToolReplies`).
 */
export function isFailedOutput(output: string): boolean {
  return FAILED_OUTPUTS.has(output) || HTTP_FAILURE.test(output);
}

/** The key that wraps a tool's result as untrusted data (`toolResults: 'untrusted'`). */
export const UNTRUSTED = 'untrusted_tool_result';

/** Whether a tool's results are third-party data whatever `toolResults` says: an MCP server's. */
export const alwaysUntrusted = (tool: Tool | undefined): boolean => tool?.kind === 'mcp';

/**
 * A successful tool result as the model gets it. JSON-encoded inside the wrapper, so nothing in it
 * can close the wrapper early. An MCP tool's result is always wrapped (ADR-0038, decision 1).
 */
export function wrapToolOutput(bot: Bot, output: string, tool?: Tool): string {
  return bot.guardrails.toolResults === 'untrusted' || alwaysUntrusted(tool)
    ? `{"${UNTRUSTED}":${output}}`
    : output;
}

/** A stored result without its wrapper, as the tool returned it, for reading options and cards. */
export function unwrapToolOutput(output: string): string {
  if (!output.startsWith(`{"${UNTRUSTED}":`)) return output;
  try {
    const parsed: unknown = JSON.parse(output);
    if (typeof parsed === 'object' && parsed !== null && Object.keys(parsed).length === 1) {
      return JSON.stringify((parsed as Record<string, unknown>)[UNTRUSTED]);
    }
  } catch {
    // Not one of ours.
  }
  return output;
}
