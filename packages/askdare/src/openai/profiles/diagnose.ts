import type OpenAI from 'openai';
import { APIConnectionError, APIError } from 'openai';
import {
  describeModelSettings,
  effortOutrunsLimit,
  HIGH_EFFORT_MIN_OUTPUT_TOKENS,
} from '../../bot/model-settings';
import { plainName } from '../../errors';
import type { DiagnoseRequest } from '../../gateway';
import { knowledgeChecks } from '../../knowledge/diagnose';
import type { DoctorCheck } from '../../protocol/doctor';
import { failureOf } from '../errors';
import { modelSettingsParams } from '../model-settings';
import type { ProviderProfile } from './profile';

/** Doctor requests fail fast instead of retrying: the operator is waiting at a terminal. */
const OPTIONS = { timeout: 20_000, maxRetries: 0 } as const;

/** Only the status, the type and askdare's own advice leave: a message may quote anything. */
function failed(profile: ProviderProfile, what: string, error: unknown): DoctorCheck {
  if (error instanceof APIConnectionError) {
    return { status: 'fail', title: `Could not reach ${profile.label} to ${what}.` };
  }
  if (!(error instanceof APIError)) {
    return { status: 'fail', title: `Could not ${what} (unknown error).` };
  }
  const failure = failureOf(error);
  const classified = profile.classify(failure);
  const detail = [failure.status && `HTTP ${failure.status}`, plainName(failure.type)].filter(
    Boolean,
  );
  return {
    status: 'fail',
    title: `Could not ${what} (${detail.join(', ') || 'unknown error'}).`,
    ...(classified.kind === 'configuration' ? { fix: classified.advice } : {}),
  };
}

/** What `GET /key` says about the key. `limit` null: no credit limit of its own. */
interface KeyInfo {
  readonly limit?: unknown;
  readonly limit_remaining?: unknown;
}

const usd = (value: number): string => `${value.toFixed(2)} USD`;

/** What the doctor calls the key: its variable, or the option it was given as. */
function keyName(profile: ProviderProfile, givenKey: boolean): string {
  return givenKey ? `The apiKey given to ${profile.factory}()` : profile.keyVariable;
}

function keyCheck(profile: ProviderProfile, info: KeyInfo, key: string): DoctorCheck {
  const { limit, limit_remaining: remaining } = info;
  if (typeof limit !== 'number') {
    return {
      status: 'warn',
      title: `${key} is valid, but it has no credit limit.`,
      fix: `Give the key a credit limit at ${profile.label}, so a leaked key or a runaway loop can't spend the whole balance.`,
    };
  }
  if (typeof remaining !== 'number') {
    return { status: 'ok', title: `${key} is valid, with a credit limit.` };
  }
  return remaining > 0
    ? {
        status: 'ok',
        title: `${key} is valid, with ${usd(remaining)} of its ${usd(limit)} limit left.`,
      }
    : {
        status: 'fail',
        title: `${key} has used up its ${usd(limit)} credit limit.`,
        fix: `Raise the key's limit at ${profile.label}, or wait for it to reset.`,
      };
}

/** Whether the provider lists the model. Its list is public and free to read. */
async function modelCheck(
  client: OpenAI,
  profile: ProviderProfile,
  model: string,
): Promise<DoctorCheck> {
  try {
    const list = await client.get<{ data?: readonly { readonly id?: unknown }[] }>(
      '/models',
      OPTIONS,
    );
    const id = profile.listedModel(model);
    const entry = list.data?.find((each) => each.id === model || each.id === id);
    if (!entry) {
      return {
        status: 'fail',
        title: `${profile.label} doesn't list the model ${model}.`,
        fix: 'Check model in defineBot: it takes the provider’s own model ID.',
      };
    }
    return profile.isRouter(entry)
      ? {
          status: 'warn',
          title: `${model} looks like a router at ${profile.label}: it has no price of its own.`,
          fix: 'A router picks another model for each request. Use the ID of one model.',
        }
      : { status: 'ok', title: `${profile.label} has the model ${model}.` };
  } catch (error) {
    return failed(profile, 'list the models', error);
  }
}

/**
 * Live checks for `askdare doctor` on a provider profile (ADR-0042, decision 5): the key and its
 * limit, and the model, both free, then one 16-token response with a turn's own fields, which
 * shows that an upstream meets the routing. `givenKey`: the app gave the key to the factory, so the
 * checks don't name the environment variable.
 */
export async function diagnoseProfile(
  client: OpenAI,
  profile: ProviderProfile,
  request: DiagnoseRequest,
  givenKey = false,
): Promise<readonly DoctorCheck[]> {
  const checks: DoctorCheck[] = [];
  try {
    const { data } = await client.get<{ data?: KeyInfo }>('/key', OPTIONS);
    checks.push(keyCheck(profile, data ?? {}, keyName(profile, givenKey)));
  } catch (error) {
    const check = failed(profile, 'check the API key', error);
    // Every other request would fail the same way.
    if (error instanceof APIError && error.status === 401) {
      return [
        givenKey
          ? {
              ...check,
              fix: `Check the key the app passes to ${profile.factory}() for this bot, and that it is not disabled or expired.`,
            }
          : check,
      ];
    }
    checks.push(check);
  }
  const model = await modelCheck(client, profile, request.model);
  checks.push(model);
  if (!profile.configures(request.model)) {
    checks.push({
      status: 'warn',
      title: `The provider's models don't configure ${request.model}, so it runs with the defaults.`,
      fix: 'Copy its entry from the verified list in the docs on model providers.',
    });
  }
  const settings = request.modelSettings ?? {};
  if (model.status !== 'fail') {
    const named = describeModelSettings(settings);
    const what = `create responses with ${request.model}`;
    try {
      const response = await client.responses.create(
        {
          model: request.model,
          input: 'Reply with OK.',
          max_output_tokens: 16,
          store: false,
          ...modelSettingsParams(settings),
          ...profile.turnFields(request.model),
        },
        OPTIONS,
      );
      checks.push(
        response.status === 'failed'
          ? { status: 'fail', title: `Could not ${what}: the response failed.` }
          : {
              status: 'ok',
              title: `The key can ${what}${named ? ` (${named})` : ''}, under the provider's routing.`,
            },
      );
    } catch (error) {
      checks.push(failed(profile, what, error));
    }
  }
  if (
    request.maxOutputTokens !== undefined &&
    effortOutrunsLimit(settings, request.maxOutputTokens)
  ) {
    checks.push({
      status: 'warn',
      title: `Reasoning effort ${String(settings.reasoningEffort)} with limits.maxOutputTokens ${request.maxOutputTokens}: the model may spend them all on reasoning and answer nothing.`,
      fix: `Raise limits.maxOutputTokens to at least ${HIGH_EFFORT_MIN_OUTPUT_TOKENS}, or lower model.reasoning.effort.`,
    });
  }
  if (request.knowledgeIndex !== undefined) {
    checks.push(...(await knowledgeChecks(request.knowledgeIndex)));
  }
  return checks;
}
