import type OpenAI from 'openai';
import { GRADER_DEADLINE_MS, graderSchema, readVerdicts } from '../eval/grader-output';
import type { GradeRequest, GradeResult } from '../gateway';
import type { ProviderProfile } from './profiles/profile';
import { structuredCall } from './structured-call';

/** How long one grader attempt may take; a low effort answers in seconds (spike s11). */
export const GRADER_TIMEOUT_MS = 60_000;
/** SDK retries of a failed grader call; it has no side effects, so a retry only costs tokens. */
export const GRADER_MAX_RETRIES = 2;
/** Every grader call starts with the same prompt, so they share one cache key. */
const GRADER_CACHE_KEY = 'askdare:grader';

/**
 * One grader call (ADR-0035, decision 3): strict Structured Outputs, `store: false` (nothing needs
 * the response later), no `temperature` (repeats handle variance), and the grader model's own
 * settings. Refusals and cut-off output are outcomes, not errors: the checks report them as not
 * graded.
 */
export async function grade(
  client: OpenAI,
  request: GradeRequest,
  profile?: ProviderProfile,
): Promise<GradeResult> {
  const { criteria } = request;
  const { refused, incomplete, text, spent } = await structuredCall(
    client,
    {
      model: request.model,
      modelSettings: request.modelSettings,
      instructions: request.instructions,
      input: request.input,
      name: 'grades',
      schema: graderSchema(criteria),
      maxOutputTokens: request.maxOutputTokens,
      safetyIdentifier: request.safetyIdentifier,
      cacheKey: GRADER_CACHE_KEY,
      // `eval.serviceTier`: the grader only ever runs for eval (ADR-0036 as built).
      serviceTier: request.serviceTier,
      signal: request.signal,
      deadline: AbortSignal.timeout(GRADER_DEADLINE_MS),
      timeoutMs: GRADER_TIMEOUT_MS,
      maxRetries: GRADER_MAX_RETRIES,
    },
    profile,
  );
  if (refused) return { outcome: 'refused', verdicts: [], ...spent };
  if (incomplete) return { outcome: 'incomplete', verdicts: [], ...spent };
  const verdicts = readVerdicts(text, criteria);
  return verdicts
    ? { outcome: 'graded', verdicts, ...spent }
    : { outcome: 'malformed', verdicts: [], ...spent };
}
