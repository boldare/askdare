import type Anthropic from '@anthropic-ai/sdk';
import { APIConnectionError, APIError } from '@anthropic-ai/sdk';
import type { AdapterDiagnoseRequest, ModelAdapter } from '@boldare/askdare';
import { classifyAnthropic, isOutOfCredits } from './classify';
import { MissingKeyError } from './errors';
import { SERVER_SIDE_FALLBACK_BETA } from './fallback';
import { CLAUDE_EFFORTS } from './request';

type DoctorCheck = Awaited<ReturnType<ModelAdapter['diagnose']>>[number];

/** The operator waits at a terminal, so the checks don't retry. */
const NO_RETRY = { maxRetries: 0 } as const;

/** A short request with a `system` message after the visitor's, as askdare places its notes. */
const countedRequest = (model: string): Anthropic.MessageCountTokensParams => ({
  model,
  system: 'You answer questions about this website. Be brief.',
  messages: [
    { role: 'user', content: 'Hello.' },
    { role: 'system', content: 'This app received the following while the visitor was writing.' },
  ],
});

const statusOf = (error: unknown): number | undefined =>
  error instanceof APIError && !(error instanceof APIConnectionError) ? error.status : undefined;

/** The kind and status of a failure, never its message. */
function failed(what: string, error: unknown): DoctorCheck {
  const failure = classifyAnthropic(error);
  // The SDK reports a request its fetch refused as a connection error too.
  if (failure.kind !== 'configuration' && error instanceof APIConnectionError) {
    return { status: 'fail', title: `Could not reach Anthropic to ${what}.` };
  }
  const status = statusOf(error);
  return {
    status: 'fail',
    title: `Could not ${what} (${[status && `HTTP ${status}`, failure.kind].filter(Boolean).join(', ')}).`,
    ...(failure.kind === 'configuration' ? { fix: failure.advice } : {}),
  };
}

function missingKey(error: MissingKeyError): DoctorCheck {
  return error.given
    ? {
        status: 'fail',
        title: 'The apiKey given to anthropic() is empty.',
        fix: 'Pass the key, or leave apiKey out to read ANTHROPIC_API_KEY.',
      }
    : {
        status: 'fail',
        title: 'ANTHROPIC_API_KEY is not set.',
        fix: 'Set ANTHROPIC_API_KEY where the app runs, or pass apiKey to anthropic().',
      };
}

const stopped: DoctorCheck = {
  status: 'fail',
  title: 'The checks of Anthropic stopped before they ended.',
};

/** Whether the model has a fallback after a refusal, as the beta models endpoint says. */
function fallbackCheck(model: string, info: unknown): DoctorCheck {
  const allowed =
    typeof info === 'object' && info !== null
      ? (info as { readonly allowed_fallback_models?: unknown }).allowed_fallback_models
      : undefined;
  // The models it names are never shown: only whether there are any.
  if (Array.isArray(allowed) && allowed.length > 0) {
    return {
      status: 'ok',
      title: `Anthropic can retry a refusal on ${model} on another model (beta).`,
    };
  }
  if (Array.isArray(allowed)) {
    return {
      status: 'fail',
      title: `Anthropic has no fallback after a refusal on ${model}.`,
      fix: 'Remove refusalFallback for this model in anthropic({ models }), or use a model that has one.',
    };
  }
  return {
    status: 'warn',
    title: `Anthropic didn't say whether ${model} has a fallback after a refusal.`,
    fix: "Check the model in Anthropic's docs, or remove refusalFallback for it.",
  };
}

/**
 * Free checks for `askdare doctor` (ADR-0047, decision 4): the key and the model through the
 * models endpoint, with `refusalFallback` whether the model has a fallback after a refusal, then
 * one token count with a `system` message, which finds an account without credits and a model that
 * refuses such messages. At most 3 checks, none with the key or the API's message.
 */
export async function diagnoseAnthropic(
  connect: () => Anthropic,
  request: AdapterDiagnoseRequest,
  options: { readonly refusalFallback?: boolean } = {},
): Promise<readonly DoctorCheck[]> {
  let client: Anthropic;
  try {
    client = connect();
  } catch (error) {
    if (error instanceof MissingKeyError) return [missingKey(error)];
    return [{ status: 'fail', title: 'Could not set up the Anthropic client.' }];
  }
  const { model, settings, signal } = request;
  if (signal.aborted) return [stopped];
  const checks: DoctorCheck[] = [];
  try {
    // One request either way. The beta's answer also says whether the model has a fallback.
    if (options.refusalFallback === true) {
      const info: unknown = await client.beta.models.retrieve(
        model,
        { betas: [SERVER_SIDE_FALLBACK_BETA] },
        { ...NO_RETRY, signal },
      );
      checks.push(
        { status: 'ok', title: `Anthropic has the model ${model} for this key.` },
        fallbackCheck(model, info),
      );
    } else {
      await client.models.retrieve(model, {}, { ...NO_RETRY, signal });
      checks.push({ status: 'ok', title: `Anthropic has the model ${model} for this key.` });
    }
  } catch (error) {
    if (signal.aborted) return [stopped];
    const status = statusOf(error);
    if (status === 401) {
      return [
        {
          status: 'fail',
          title: 'Anthropic refused the API key (HTTP 401).',
          fix: 'Check ANTHROPIC_API_KEY or the apiKey given to anthropic(), and that the key is active.',
        },
      ];
    }
    if (status === 404) {
      return [
        {
          status: 'fail',
          title: `Anthropic doesn't have the model ${model} (HTTP 404).`,
          fix: 'Check the model in defineBot: it takes the ID of a Claude model.',
        },
      ];
    }
    checks.push(failed('read the model', error));
  }
  if (signal.aborted) return [...checks, stopped];
  const effort = CLAUDE_EFFORTS.find((each) => each === settings.reasoningEffort);
  try {
    await client.messages.countTokens(
      { ...countedRequest(model), ...(effort === undefined ? {} : { output_config: { effort } }) },
      { ...NO_RETRY, signal },
    );
    checks.push({
      status: 'ok',
      title: `Anthropic counts a request with a system message on ${model}.`,
    });
  } catch (error) {
    if (signal.aborted) return [...checks, stopped];
    const failure = classifyAnthropic(error);
    if (failure.kind === 'configuration' && statusOf(error) === 400) {
      checks.push({
        status: 'fail',
        title: isOutOfCredits(error)
          ? 'The Anthropic account has no credits left (HTTP 400).'
          : `Anthropic refused a request with a system message on ${model} (HTTP 400).`,
        fix: failure.advice,
      });
    } else {
      checks.push(failed('count the tokens of a request', error));
    }
  }
  return checks;
}
