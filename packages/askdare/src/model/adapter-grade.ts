import { AskdareError, TurnAbortedError } from '../errors';
import { GRADER_DEADLINE_MS, graderSchema, readVerdicts } from '../eval/grader-output';
import type { GradeRequest, GradeResult } from '../gateway';
import { modelStructuredOutputs } from './adapter-call';
import { readDone, structuredAnswer, structuredCall } from './adapter-structured';
import type { CheckedAdapter } from './model-provider';

/** The ID of the one message a grader call sends. */
const GRADER_INPUT_ID = 'itm_grader_input';

/**
 * One eval grader call on an adapter (ADR-0035, decision 3, and ADR-0042, decision 8): core's
 * prompt, the grader's model and settings, no tools, and `outputSchema`. Only for a model the
 * adapter marks `structuredOutputs: true`, so no schema goes to a model that would ignore it.
 * Refusals, cut-off output and answers that miss the schema are outcomes the checks report as not
 * graded. Errors are what the adapter's `classify` makes of them, as in a turn.
 */
export async function adapterGrade(
  checked: CheckedAdapter,
  request: GradeRequest,
): Promise<GradeResult> {
  if (!modelStructuredOutputs(checked, request.model)) {
    throw new AskdareError('bot_unavailable', {
      cause: `${checked.label} doesn't mark the grader's model structuredOutputs: true.`,
    });
  }
  const deadline = new AbortController();
  const timer = setTimeout(
    () => deadline.abort(new DOMException('The grader took too long.', 'TimeoutError')),
    GRADER_DEADLINE_MS,
  );
  const signal = AbortSignal.any([request.signal, deadline.signal]);
  try {
    const call = structuredCall(
      checked,
      {
        inputId: GRADER_INPUT_ID,
        model: request.model,
        modelSettings: request.modelSettings,
        instructions: request.instructions,
        input: request.input,
        outputSchema: { name: 'grades', schema: graderSchema(request.criteria) },
        maxOutputTokens: request.maxOutputTokens,
        safetyIdentifier: request.safetyIdentifier,
      },
      signal,
    );
    const { stopped, text, spent } = structuredAnswer(checked, await readDone(checked, call));
    if (stopped !== undefined) return { outcome: stopped, verdicts: [], ...spent };
    const verdicts = text ? readVerdicts(text, request.criteria) : undefined;
    return verdicts
      ? { outcome: 'graded', verdicts, ...spent }
      : { outcome: 'malformed', verdicts: [], ...spent };
  } catch (error) {
    // The caller's own abort isn't an error. The deadline is a timeout.
    if (request.signal.aborted) {
      throw new TurnAbortedError('The grader call was aborted by the caller.', { cause: error });
    }
    if (deadline.signal.aborted) throw new AskdareError('timeout', { cause: error });
    throw error;
  } finally {
    clearTimeout(timer);
  }
}
