import { AskdareError, TurnAbortedError } from '../errors';
import type { CheckRequest, CheckResult } from '../gateway';
import { modelStructuredOutputs } from './adapter-call';
import { readDone, structuredAnswer, structuredCall } from './adapter-structured';
import type { CheckedAdapter } from './model-provider';

/** The ID of the one message a check call sends. */
const CHECK_INPUT_ID = 'itm_check_input';

/** The output parsed as JSON, or undefined when there is none or it isn't JSON. */
function parsed(text: string | undefined): { readonly output: unknown } | undefined {
  if (!text) return undefined;
  try {
    return { output: JSON.parse(text) };
  } catch {
    return undefined;
  }
}

/**
 * One check call on an adapter (ADR-0052, decision 4): core's prompt, the check's model and
 * settings, no tools, and `outputSchema`. Only for a model the adapter marks
 * `structuredOutputs: true`, as for the grader. An answer that holds no JSON is `malformed`. Errors
 * are what the adapter's `classify` makes of them. The caller's signal carries the deadline, so
 * any abort throws {@link TurnAbortedError}.
 */
export async function adapterCheck(
  checked: CheckedAdapter,
  request: CheckRequest,
): Promise<CheckResult> {
  if (!modelStructuredOutputs(checked, request.model)) {
    throw new AskdareError('bot_unavailable', {
      cause: `${checked.label} doesn't mark the check's model structuredOutputs: true.`,
    });
  }
  const { signal } = request;
  try {
    const call = structuredCall(
      checked,
      {
        inputId: CHECK_INPUT_ID,
        model: request.model,
        modelSettings: request.modelSettings,
        instructions: request.instructions,
        input: request.input,
        outputSchema: { name: request.name, schema: request.schema },
        maxOutputTokens: request.maxOutputTokens,
        safetyIdentifier: request.safetyIdentifier,
      },
      signal,
    );
    const { stopped, text, spent } = structuredAnswer(checked, await readDone(checked, call));
    if (stopped !== undefined) return { outcome: stopped, ...spent };
    const json = parsed(text);
    return json
      ? { outcome: 'ok', output: json.output, ...spent }
      : { outcome: 'malformed', ...spent };
  } catch (error) {
    if (signal.aborted) {
      throw new TurnAbortedError('The check call was aborted.', { cause: error });
    }
    throw error;
  }
}
