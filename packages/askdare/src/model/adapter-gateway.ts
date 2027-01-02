import { effortOutrunsLimit, HIGH_EFFORT_MIN_OUTPUT_TOKENS } from '../bot/model-settings';
import { instructionsFor } from '../bot/versions';
import { AskdareError, plainName } from '../errors';
import type { DiagnoseRequest, ModelGateway, TurnRequest } from '../gateway';
import { knowledgeChecks } from '../knowledge/diagnose';
import type { DoctorCheck } from '../protocol/doctor';
import { guardedInstructions } from '../turn/instructions';
import type { TurnPort } from '../turn/port';
import { runTurn } from '../turn/run-turn';
import { callSettings, modelReplies } from './adapter-call';
import { adapterCheck } from './adapter-check';
import { adapterGrade } from './adapter-grade';
import { adapterTurnPort } from './adapter-port';
import { adapterTools } from './adapter-tools';
import type { CheckedAdapter } from './model-provider';

/** How long `askdare doctor` waits for an adapter's checks. */
export const ADAPTER_DIAGNOSE_TIMEOUT_MS = 20_000;
/** The most checks of an adapter's that a doctor report shows. */
const MAX_CHECKS = 8;
/** The doctor schema's limit on a title and a fix (`protocol/doctor.ts`). */
const MAX_TEXT = 500;

const STATUSES: ReadonlySet<unknown> = new Set(['ok', 'warn', 'fail']);

/** An adapter's text for the terminal: at most 500 characters, no control characters. */
const printable = (value: unknown): string | undefined =>
  (typeof value === 'string' &&
    value
      .replace(/[\p{Cc}\p{Zl}\p{Zp}]+/gu, ' ')
      .trim()
      .slice(0, MAX_TEXT)) ||
  undefined;

/** At most 8 of the adapter's checks, each in the doctor's bounds. */
function boundedChecks(returned: unknown): DoctorCheck[] {
  if (!Array.isArray(returned)) throw new TypeError('The checks are not a list.');
  return returned
    .filter(
      (check: unknown): check is DoctorCheck =>
        typeof check === 'object' &&
        check !== null &&
        STATUSES.has((check as DoctorCheck).status) &&
        typeof (check as DoctorCheck).title === 'string',
    )
    .slice(0, MAX_CHECKS)
    .map(({ status, title, fix }) => {
      const how = printable(fix);
      return {
        status,
        title: printable(title) ?? 'A check without a title.',
        ...(how === undefined ? {} : { fix: how }),
      };
    });
}

/** The adapter's checks for one bot, or one failed check that names only the error's class. */
async function adapterChecks(
  checked: CheckedAdapter,
  request: DiagnoseRequest,
): Promise<DoctorCheck[]> {
  const controller = new AbortController();
  const { signal } = controller;
  // Core stops waiting at the deadline, even for an adapter that ignores the signal.
  const deadline = new Promise<never>((_, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason), { once: true });
  });
  deadline.catch(() => undefined);
  const timer = setTimeout(
    () => controller.abort(new DOMException('The checks took too long.', 'TimeoutError')),
    ADAPTER_DIAGNOSE_TIMEOUT_MS,
  );
  try {
    const checks = new Promise<unknown>((resolve) =>
      resolve(
        checked.adapter.diagnose({
          model: request.model,
          settings: callSettings(request.modelSettings ?? {}, checked.modelSettings),
          maxOutputTokens: request.maxOutputTokens ?? 0,
          signal,
        }),
      ),
    );
    checks.catch(() => undefined);
    return boundedChecks(await Promise.race([checks, deadline]));
  } catch (error) {
    const kind = (error instanceof Error && plainName(error.name)) || 'unknown error';
    return [{ status: 'fail', title: `Could not run ${checked.label}'s checks (${kind}).` }];
  } finally {
    clearTimeout(timer);
  }
}

/**
 * The {@link ModelGateway} of an adapter (ADR-0047, decision 1): core's turn loop, the eval grader
 * and the checks through the adapter's one model call. It has no moderation, compaction or vector
 * stores, and takes no uploads or recordings: `createChatHandler` refuses bots that need them, so
 * the two methods here only guard against a request that shouldn't have come this far.
 */
export function adapterGateway(checked: CheckedAdapter): ModelGateway {
  const unavailable = async (what: string): Promise<never> => {
    throw new AskdareError('bot_unavailable', { cause: `${checked.label} takes no ${what}.` });
  };
  const turnPort = (request: TurnRequest): TurnPort => adapterTurnPort(checked, request);
  return {
    provider: checked.id,
    defaultMaxOutputTokens: checked.defaultMaxOutputTokens,
    uploadFile: () => unavailable('uploads'),
    transcribe: () => unavailable('recordings'),
    // Files from the time the app ran on OpenAI: they are out of reach here, and expire there.
    deleteFiles: async () => {},
    runTurn: async (request) => runTurn(turnPort(request), request),
    turnPort,
    grade: (request) => adapterGrade(checked, request),
    check: (request) => adapterCheck(checked, request),
    evalInputs: ({ bot, version, context }) => ({
      instructions: guardedInstructions(bot, instructionsFor(bot, version)(context)),
      tools: adapterTools(bot, modelReplies(checked, bot.model) ?? 'off'),
      model: bot.model,
      settings: callSettings(bot.modelSettings, checked.modelSettings),
      maxOutputTokens: bot.limits.maxOutputTokens,
      // Another adapter, or another version of one, sends other requests (ADR-0035).
      provider: checked.id,
      adapterVersion: checked.version,
    }),
    async diagnose(request) {
      const checks = await adapterChecks(checked, request);
      const settings = request.modelSettings ?? {};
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
    },
  };
}
