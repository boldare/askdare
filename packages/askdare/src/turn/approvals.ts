import { z } from 'zod';
import type { TurnRequest } from '../gateway';
import { ApprovalSummaryError, approvalSummary, needsApproval } from '../tools/define-tool';
import { APPROVAL_OUTPUTS, FAILURES } from '../tools/outputs';
import { errorKind } from './calls';
import type { CallOutput, FunctionCall } from './port';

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
): Promise<{ readonly card?: ApprovalCard | undefined; readonly outputs: CallOutput[] }> {
  let card: ApprovalCard | undefined;
  // A card that couldn't be shown still takes the turn's one card, as the history reads it.
  let tried = carded;
  const outputs: CallOutput[] = [];
  const answer = (call: FunctionCall, output: string): void => {
    outputs.push({ callId: call.callId, output });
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
