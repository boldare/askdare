import type OpenAI from 'openai';
import type { CheckRequest, CheckResult } from '../gateway';
import type { ProviderProfile } from './profiles/profile';
import { structuredCall } from './structured-call';

/** The check's whole deadline is 5 seconds (ADR-0052, decision 4): no attempt needs longer. */
const CHECK_TIMEOUT_MS = 5_000;
/** One retry at most: the caller's deadline bounds it too. */
const CHECK_MAX_RETRIES = 1;

/** The output parsed as JSON, or undefined when it isn't JSON. */
function parsed(text: string): { readonly output: unknown } | undefined {
  if (text === '') return undefined;
  try {
    return { output: JSON.parse(text) };
  } catch {
    return undefined;
  }
}

/**
 * One check call (ADR-0052, decision 4), on the grader's code: strict Structured Outputs and
 * `store: false`, with no tools, conversation or service tier. A visitor is waiting, so it never
 * runs at Flex. Each check has its own prompt, so each gets its own cache key.
 */
export async function check(
  client: OpenAI,
  request: CheckRequest,
  profile?: ProviderProfile,
): Promise<CheckResult> {
  const { refused, incomplete, text, spent } = await structuredCall(
    client,
    {
      model: request.model,
      modelSettings: request.modelSettings,
      instructions: request.instructions,
      input: request.input,
      name: request.name,
      schema: request.schema,
      maxOutputTokens: request.maxOutputTokens,
      safetyIdentifier: request.safetyIdentifier,
      cacheKey: `askdare:check:${request.name}`,
      signal: request.signal,
      timeoutMs: CHECK_TIMEOUT_MS,
      maxRetries: CHECK_MAX_RETRIES,
    },
    profile,
  );
  if (refused) return { outcome: 'refused', ...spent };
  if (incomplete) return { outcome: 'incomplete', ...spent };
  const json = parsed(text);
  return json
    ? { outcome: 'ok', output: json.output, ...spent }
    : { outcome: 'malformed', ...spent };
}
