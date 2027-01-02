import type { ModelSettings } from '../bot/model-settings';
import { AskdareError, plainName } from '../errors';
import type { CheckResult, ModelGateway, TokenUsage } from '../gateway';
import type { CompactionReservation, TurnReservation } from '../limits/limits';
import { CHECK_DEADLINE_MS, CHECK_MAX_OUTPUT_TOKENS } from './bounds';
import { type CheckSource, cutSources } from './sources';
import { untrustedInput } from './untrusted';

/** Why a check couldn't give a verdict. */
export type CheckFailure = 'budget' | 'timeout' | 'aborted' | 'error' | 'unsupported';

interface CheckRunFields {
  /** Whether the gateway was called. */
  readonly called: boolean;
  /** The model that checked, as the provider reported it. */
  readonly model: string | undefined;
  /** What the call used. Undefined when no call was made or the provider reported none. */
  readonly usage: TokenUsage | undefined;
  /** What the provider says it charged, in US dollars, when it says. */
  readonly costUsd?: number | undefined;
  /** From the start of the run. */
  readonly durationMs: number;
}

/** What one check ended with (ADR-0052, decision 4). */
export type CheckRun<Verdict> = CheckRunFields &
  (
    | { readonly outcome: 'ok'; readonly verdict: Verdict }
    | { readonly outcome: Exclude<CheckResult['outcome'], 'ok'> }
    | { readonly outcome: 'failed'; readonly reason: CheckFailure }
  );

export interface CheckRunRequest<Verdict> {
  /** The check's name, such as `commitments`. */
  readonly name: string;
  /** The bot's own gateway: a check never goes to another provider. */
  readonly gateway: ModelGateway;
  /** The model the app named for the check. */
  readonly model: string;
  readonly modelSettings: ModelSettings;
  /** Core's prompt: trusted. */
  readonly instructions: string;
  /** The turn's untrusted fields, such as the visitor's message and the answer. */
  readonly fields: Readonly<Record<string, unknown>>;
  /** What the turn read, cited sources first. Cut to 40,000 characters of text here. */
  readonly sources?: readonly CheckSource[] | undefined;
  /** A strict JSON Schema for the output. */
  readonly schema: Readonly<Record<string, unknown>>;
  /** The verdict in the output, or undefined when it doesn't match. */
  readonly read: (output: unknown) => Verdict | undefined;
  readonly safetyIdentifier: string;
  /** Holds the check on the turn's budgets: `TurnReservation.check`. */
  readonly reserve: TurnReservation['check'];
  /** Gets each failure that isn't the caller's abort, by the check's name and the error's. */
  readonly onError?: ((error: AskdareError) => void) | undefined;
  readonly signal: AbortSignal;
}

/** A failure for `onError`: the check's name and the error's, never its message or the text. */
function checkError(
  name: string,
  error: unknown,
  what: string,
  code: AskdareError['code'] = error instanceof AskdareError ? error.code : 'internal_error',
): AskdareError {
  const kind = (error instanceof Error && plainName(error.name)) || 'unknown error';
  return new AskdareError(code, { message: `The ${name} check ${what} (${kind}).` });
}

/**
 * Runs one check (ADR-0052, decision 4): reserves it on the turn's budgets, then asks the check's
 * model through the bot's own gateway, within 1,000 output tokens and 5 seconds. Never throws.
 * A call that was cut off keeps its estimate, since it may have been billed.
 */
export async function runCheck<Verdict>(
  request: CheckRunRequest<Verdict>,
): Promise<CheckRun<Verdict>> {
  const started = Date.now();
  const { name, gateway, signal } = request;
  const report = (error: AskdareError): void => {
    try {
      request.onError?.(error);
    } catch {
      // A hook that throws loses its report, never the check's result.
    }
  };
  const failed = (reason: CheckFailure, called: boolean): CheckRun<Verdict> => ({
    outcome: 'failed',
    reason,
    called,
    model: undefined,
    usage: undefined,
    durationMs: Date.now() - started,
  });

  const check = gateway.check?.bind(gateway);
  if (!check) return failed('unsupported', false);
  if (signal.aborted) return failed('aborted', false);

  const sources = cutSources(request.sources ?? []).map(({ marker, path, text }) => ({
    ...(marker === undefined ? {} : { marker }),
    ...(path === undefined ? {} : { path }),
    text,
  }));
  const input = untrustedInput(
    sources.length > 0 ? { ...request.fields, sources } : request.fields,
  );

  let held: CompactionReservation | undefined;
  try {
    held = await request.reserve({
      inputChars: request.instructions.length + input.length,
      maxOutputTokens: CHECK_MAX_OUTPUT_TOKENS,
    });
  } catch (error) {
    report(checkError(name, error, 'failed'));
    return failed('error', false);
  }
  if (held === undefined) return failed('budget', false);
  // The caller left while the budget was held: no call, and the estimate stays, as after an abort.
  if (signal.aborted) return failed('aborted', false);

  const deadline = new AbortController();
  const timer = setTimeout(
    () => deadline.abort(new DOMException('The check took too long.', 'TimeoutError')),
    CHECK_DEADLINE_MS,
  );
  const callSignal = AbortSignal.any([signal, deadline.signal]);
  // Core stops waiting at the deadline, even for a gateway that ignores the signal.
  const stopped = new Promise<never>((_, reject) => {
    callSignal.addEventListener('abort', () => reject(callSignal.reason), { once: true });
  });
  stopped.catch(() => undefined);
  let result: CheckResult;
  try {
    const pending = Promise.resolve(
      check({
        name,
        model: request.model,
        modelSettings: request.modelSettings,
        instructions: request.instructions,
        input,
        schema: request.schema,
        maxOutputTokens: CHECK_MAX_OUTPUT_TOKENS,
        safetyIdentifier: request.safetyIdentifier,
        signal: callSignal,
      }),
    );
    pending.catch(() => undefined);
    result = await Promise.race([pending, stopped]);
  } catch (error) {
    // Nothing is settled: a call that was cut off may have been billed.
    if (signal.aborted) return failed('aborted', true);
    if (deadline.signal.aborted) {
      // What a gateway throws at the deadline is the abort it caused: the deadline names it.
      report(checkError(name, deadline.signal.reason, 'failed', 'timeout'));
      return failed('timeout', true);
    }
    report(checkError(name, error, 'failed'));
    return failed('error', true);
  } finally {
    clearTimeout(timer);
  }

  const usage = result.usageMissing ? undefined : result.usage;
  if (usage !== undefined) {
    try {
      await held.settle(usage);
    } catch (error) {
      report(checkError(name, error, 'could not settle its budget'));
    }
  }
  const fields: Omit<CheckRunFields, 'durationMs'> = {
    called: true,
    model: result.model,
    usage,
    ...(result.costUsd === undefined ? {} : { costUsd: result.costUsd }),
  };
  const ended = () => Date.now() - started;
  if (result.outcome !== 'ok') return { outcome: result.outcome, ...fields, durationMs: ended() };
  let verdict: Verdict | undefined;
  try {
    verdict = request.read(result.output);
  } catch {
    verdict = undefined;
  }
  return verdict === undefined
    ? { outcome: 'malformed', ...fields, durationMs: ended() }
    : { outcome: 'ok', verdict, ...fields, durationMs: ended() };
}
