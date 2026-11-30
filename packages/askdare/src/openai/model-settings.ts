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
