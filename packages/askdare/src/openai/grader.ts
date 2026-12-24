import type OpenAI from 'openai';
import type { Response } from 'openai/resources/responses/responses';
import { z } from 'zod';
import type { GradeRequest, GradeResult, GradeVerdict } from '../gateway';
import { ZERO_USAGE } from '../usage';
import { fromFailure, fromOpenAIError, streamFailure } from './errors';
import { modelSettingsParams, serviceTierParams } from './model-settings';
import { watchAttempts } from './profiles/client';
import type { ProviderProfile } from './profiles/profile';
import { tokenUsage } from './stream-mapper';

/** How long one grader attempt may take; a low effort answers in seconds (spike s11). */
export const GRADER_TIMEOUT_MS = 60_000;
/**
 * How long the grader call may take, retries included: it runs after the turns, within the eval
 * request's own time on the route.
 */
export const GRADER_DEADLINE_MS = 90_000;
/** SDK retries of a failed grader call; it has no side effects, so a retry only costs tokens. */
export const GRADER_MAX_RETRIES = 2;
/** Every grader call starts with the same prompt, so they share one cache key. */
const GRADER_CACHE_KEY = 'askdare:grader';

/**
 * The Structured Outputs schema of one grader call: one `{ id, reasoning, pass }` per criterion,
 * keyed by its ID so each appears exactly once, reasoning before the verdict (keys come out in the
 * schema's order), every field required and `additionalProperties: false`, as strict mode needs.
 * Docs checked 2026-11-30:
 * https://developers.openai.com/api/docs/guides/structured-outputs#supported-schemas
 */
export function graderSchema(criteria: readonly string[]): Record<string, unknown> {
  const verdict = (id: string) => ({
    type: 'object',
    properties: {
      id: { type: 'string', enum: [id] },
      reasoning: { type: 'string' },
      pass: { type: 'boolean' },
    },
    required: ['id', 'reasoning', 'pass'],
    additionalProperties: false,
  });
  return {
    type: 'object',
    properties: Object.fromEntries(criteria.map((id) => [id, verdict(id)])),
    required: [...criteria],
    additionalProperties: false,
  };
}

const verdictSchema = z.object({ id: z.string(), reasoning: z.string(), pass: z.boolean() });

/** The verdicts in the criteria's order, or undefined when the output doesn't match the schema. */
function readVerdicts(text: string, criteria: readonly string[]): GradeVerdict[] | undefined {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (typeof json !== 'object' || json === null) return undefined;
  const verdicts: GradeVerdict[] = [];
  for (const id of criteria) {
    const parsed = verdictSchema.safeParse((json as Record<string, unknown>)[id]);
    if (!parsed.success || parsed.data.id !== id) return undefined;
    verdicts.push({ id, reasoning: parsed.data.reasoning, pass: parsed.data.pass });
  }
  return verdicts;
}

/** What the response's message says: its text, or that the model refused. */
function readOutput(response: Response): { refused: boolean; text: string } {
  let refused = false;
  let text = '';
  for (const item of response.output) {
    if (item.type !== 'message') continue;
    for (const part of item.content) {
      if (part.type === 'refusal') refused = true;
      else if (part.type === 'output_text') text += part.text;
    }
  }
  return { refused, text };
}

/**
 * One grader call (ADR-0035, decision 3): strict Structured Outputs, `store: false` (nothing needs
 * the response later), no `temperature` (repeats handle variance), and the grader model's own
 * settings. Refusals and cut-off output are outcomes, not errors: the checks report them as not
 * graded. Docs checked 2026-11-30: Structured Outputs ("Handling edge cases": `status:
 * 'incomplete'` and `refusal` content).
 */
export async function grade(
  client: OpenAI,
  request: GradeRequest,
  profile?: ProviderProfile,
): Promise<GradeResult> {
  const { criteria } = request;
  const deadline = AbortSignal.timeout(GRADER_DEADLINE_MS);
  const signal = AbortSignal.any([request.signal, deadline]);
  const settings = modelSettingsParams(request.modelSettings);
  const attempts = profile ? watchAttempts() : undefined;
  let response: Response;
  try {
    response = await client.responses.create(
      {
        model: request.model,
        instructions: request.instructions,
        input: request.input,
        store: false,
        max_output_tokens: request.maxOutputTokens,
        ...(settings.reasoning ? { reasoning: settings.reasoning } : {}),
        text: {
          ...settings.text,
          format: {
            type: 'json_schema',
            name: 'grades',
            strict: true,
            schema: graderSchema(criteria),
          },
        },
        safety_identifier: request.safetyIdentifier,
        prompt_cache_key: GRADER_CACHE_KEY,
        // `eval.serviceTier`: the grader only ever runs for eval (ADR-0036 as built).
        ...serviceTierParams(request.serviceTier),
        ...profile?.graderFields(request.model),
      },
      { signal, timeout: GRADER_TIMEOUT_MS, maxRetries: GRADER_MAX_RETRIES, ...attempts?.options },
    );
  } catch (error) {
    // Redacted for logs, as in a turn: OpenAI's message may quote the input. The deadline is a
    // timeout; the caller's own abort is not an error.
    const late = deadline.aborted && !request.signal.aborted;
    throw fromOpenAIError(error, late, request.serviceTier, profile);
  }
  // OpenRouter can answer 200 with a generation that failed (ADR-0042, decision 5).
  if (profile && response.status === 'failed') {
    throw fromFailure(profile, streamFailure(response));
  }
  const usage = tokenUsage(response.usage);
  const model = response.model || undefined;
  // Never a part of what was charged: an attempt without an answer may have been billed too.
  const costUsd = attempts?.lost() ? undefined : profile?.costUsd(response.usage);
  const spent = {
    model,
    usage: usage ?? ZERO_USAGE,
    ...(costUsd === undefined ? {} : { costUsd }),
    ...(profile && !usage ? { usageMissing: true as const } : {}),
  };
  const { refused, text } = readOutput(response);
  if (refused) return { outcome: 'refused', verdicts: [], ...spent };
  if (response.status === 'incomplete') return { outcome: 'incomplete', verdicts: [], ...spent };
  const verdicts = readVerdicts(text, criteria);
  return verdicts
    ? { outcome: 'graded', verdicts, ...spent }
    : { outcome: 'malformed', verdicts: [], ...spent };
}
