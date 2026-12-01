import { APIError } from 'openai';
import type { ResponseCreateParamsBase } from 'openai/resources/responses/responses';
import type { ModelSettings } from '../bot/model-settings';

/**
 * The request fields for a bot's model settings (ADR-0036): `reasoning.effort` and
 * `text.verbosity`, only those the bot sets. Every model call of the bot sends the same ones: a
 * change between calls misses the prompt cache (`reasoning_effort_changed`, `verbosity_changed`).
 * Docs checked 2026-11-30: https://developers.openai.com/api/docs/guides/reasoning#reasoning-effort
 * and https://developers.openai.com/api/docs/guides/deployment-checklist#set-up-textverbosity.
 */
export function modelSettingsParams(
  settings: ModelSettings,
): Pick<ResponseCreateParamsBase, 'reasoning' | 'text'> {
  return {
    ...(settings.reasoningEffort ? { reasoning: { effort: settings.reasoningEffort } } : {}),
    ...(settings.verbosity ? { text: { verbosity: settings.verbosity } } : {}),
  };
}

/** The request parameters a model may reject, by the name `defineBot` gives them. */
const SETTING_NAMES: ReadonlyMap<string, string> = new Map([
  ['reasoning.effort', 'model.reasoning.effort'],
  ['text.verbosity', 'model.verbosity'],
]);

/**
 * The `defineBot` name of the setting a model rejected, or undefined for any other error.
 * Recorded live on 2026-11-30 (`openai/testing/fixtures/model-setting-rejected.json`): HTTP 400,
 * `invalid_request_error`, `param` the request field, `code` `unsupported_value` for a value the
 * model doesn't take, `unsupported_parameter` for a model without the setting at all.
 */
export function rejectedSetting(error: unknown): string | undefined {
  if (!(error instanceof APIError) || error.status !== 400) return undefined;
  const { param } = error;
  return typeof param === 'string' ? SETTING_NAMES.get(param) : undefined;
}

/**
 * `service_tier` for an eval call that opted into Flex (`eval.serviceTier`, ADR-0036 as built):
 * nothing otherwise, so the project's default tier applies as before. Docs checked 2026-11-30:
 * https://developers.openai.com/api/docs/guides/flex-processing (Flex is in a wind-down beta, on
 * the models its pricing lists, and not on GPT-6.2 Astra or Sol).
 */
export function serviceTierParams(
  serviceTier: 'flex' | undefined,
): Pick<ResponseCreateParamsBase, 'service_tier'> {
  return serviceTier === 'flex' ? { service_tier: 'flex' } : {};
}

/**
 * 429 codes that mean the account can't pay, which no wait fixes: a run stops on them as before.
 * Docs checked 2026-11-30: https://developers.openai.com/api/docs/guides/error-codes.
 */
const BILLING_CODES: ReadonlySet<string> = new Set([
  'insufficient_quota',
  'credit_balance_exhausted',
  'organization_spend_limit_exceeded',
  'project_spend_limit_exceeded',
  'organization_usage_limit_exceeded',
]);

/**
 * Whether a Flex request was turned away for lack of capacity: OpenAI answers `429 Resource
 * Unavailable` and bills nothing (flex-processing guide, "Resource unavailable errors"). The guide
 * gives no `code` for it, so any 429 of a Flex request that isn't a billing error counts; a rate
 * limit is handled the same way, by waiting. A streamed request learns it from the stream instead,
 * as an error with the code `flex_unavailable` and no HTTP status ("Flex processing is temporarily
 * unavailable", verified live on 2026-12-01).
 */
export function flexUnavailable(error: unknown): boolean {
  if (!(error instanceof APIError)) return false;
  if (error.code === 'flex_unavailable') return true;
  if (error.status !== 429) return false;
  const { code, type } = error;
  return !((typeof code === 'string' && BILLING_CODES.has(code)) || type === 'insufficient_quota');
}

/**
 * The project doesn't allow the tier a Flex request asked for: HTTP 400, `invalid_request_error`,
 * `param: 'service_tier'` (error-codes guide, "400 - Invalid service_tier argument"). Not verified
 * live: what a model without Flex answers; the same 400 is the likely shape.
 */
export function serviceTierRejected(error: unknown): boolean {
  return error instanceof APIError && error.status === 400 && error.param === 'service_tier';
}
