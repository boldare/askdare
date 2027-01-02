import type OpenAI from 'openai';
import type { Response } from 'openai/resources/responses/responses';
import type { ModelSettings } from '../bot/model-settings';
import type { CheckResult } from '../gateway';
import { ZERO_USAGE } from '../usage';
import { fromFailure, fromOpenAIError, streamFailure } from './errors';
import { modelSettingsParams, serviceTierParams } from './model-settings';
import { watchAttempts } from './profiles/client';
import type { ProviderProfile } from './profiles/profile';
import { tokenUsage } from './stream-mapper';

/** One call for a structured output: the eval grader's or a check's. */
export interface StructuredRequest {
  readonly model: string;
  readonly modelSettings: ModelSettings;
  /** Core's prompt. */
  readonly instructions: string;
  /** Untrusted text inside ADR-0019's wrapper. */
  readonly input: string;
  /** The schema's name on the wire. */
  readonly name: string;
  /** A strict JSON Schema for the output. */
  readonly schema: Readonly<Record<string, unknown>>;
  readonly maxOutputTokens: number;
  readonly safetyIdentifier: string;
  readonly cacheKey: string;
  readonly serviceTier?: 'flex' | undefined;
  /** The caller's signal: its abort isn't an error. */
  readonly signal: AbortSignal;
  /** The call's own deadline, when it has one: its abort is a timeout. */
  readonly deadline?: AbortSignal | undefined;
  /** How long one attempt may take. */
  readonly timeoutMs: number;
  readonly maxRetries: number;
}

/** What a structured call spent, as a result reports it. */
export type StructuredSpend = Pick<CheckResult, 'model' | 'usage' | 'costUsd' | 'usageMissing'>;

export interface StructuredOutput {
  readonly refused: boolean;
  /** The output was cut off: the output cap, or the provider stopped it. */
  readonly incomplete: boolean;
  /** The text of the response's messages, empty when there is none. */
  readonly text: string;
  readonly spent: StructuredSpend;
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
 * One call with strict Structured Outputs (ADR-0035, decision 3, and ADR-0052, decision 4):
 * `store: false`, since nothing needs the response later, no `temperature`, no tools, and the
 * model's own settings. Refusals and cut-off output are outcomes, not errors. Errors are redacted
 * for logs as in a turn, since the provider's message may quote the input. Docs checked
 * 2026-11-30: Structured Outputs ("Handling edge cases": `status: 'incomplete'` and `refusal`
 * content).
 */
export async function structuredCall(
  client: OpenAI,
  request: StructuredRequest,
  profile?: ProviderProfile,
): Promise<StructuredOutput> {
  const { deadline } = request;
  const signal = deadline ? AbortSignal.any([request.signal, deadline]) : request.signal;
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
            name: request.name,
            strict: true,
            schema: request.schema,
          },
        },
        safety_identifier: request.safetyIdentifier,
        prompt_cache_key: request.cacheKey,
        ...serviceTierParams(request.serviceTier),
        ...profile?.graderFields(request.model),
      },
      {
        signal,
        timeout: request.timeoutMs,
        maxRetries: request.maxRetries,
        ...attempts?.options,
      },
    );
  } catch (error) {
    // The deadline is a timeout. The caller's own abort is not an error.
    const late = deadline?.aborted === true && !request.signal.aborted;
    throw fromOpenAIError(error, late, request.serviceTier, profile);
  }
  // OpenRouter can answer 200 with a generation that failed (ADR-0042, decision 5).
  if (profile && response.status === 'failed') {
    throw fromFailure(profile, streamFailure(response));
  }
  const usage = tokenUsage(response.usage);
  // Never a part of what was charged: an attempt without an answer may have been billed too.
  const costUsd = attempts?.lost() ? undefined : profile?.costUsd(response.usage);
  const spent = {
    model: response.model || undefined,
    usage: usage ?? ZERO_USAGE,
    ...(costUsd === undefined ? {} : { costUsd }),
    ...(profile && !usage ? { usageMissing: true as const } : {}),
  };
  return { ...readOutput(response), incomplete: response.status === 'incomplete', spent };
}
