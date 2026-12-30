import { isBillingCode } from '../billing';
import { type Bot, offersForms } from '../bot/define-bot';
import {
  type BotModel,
  botModelSchema,
  type ModelSettings,
  modelId,
  modelSettings,
} from '../bot/model-settings';
import { hasVersion, instructionsFor, versionNames } from '../bot/versions';
import { AskdareError, TurnAbortedError, toAskdareError } from '../errors';
import { gradeTurn, type ObservedCitation } from '../eval/checks';
import { type EvalFile, evalFileSchema, issuePath } from '../eval/format';
import {
  GRADER_MAX_OUTPUT_TOKENS,
  gradedChecks,
  graderCriteria,
  graderInput,
  graderInstructions,
  hasGradedChecks,
  type NotGradedReason,
} from '../eval/grader';
import type { CitedSource, GradeResult, ModelGateway, TokenUsage, TurnObserver } from '../gateway';
import { canonicalLocale } from '../i18n/texts';
import { callOutputTokens } from '../limits/call-output-tokens';
import type { EvalTurnLimitKeys, TurnReservation } from '../limits/limits';
import {
  EVAL_GRADER_VERSION,
  EVAL_PROTOCOL,
  type EvalCheckVerdict,
  type EvalRequest,
  type EvalResult,
  type EvalVersionsRequest,
  type EvalVersionsResult,
  evalRequestSchema,
  evalVersionsRequestSchema,
  OUT_OF_CREDIT,
} from '../protocol/eval';
import type { ErrorCode, MessageEndReason, ProtocolEvent } from '../protocol/events';
import { addUsage, ZERO_USAGE } from '../usage';
import { evalFingerprints } from './eval-fingerprint';
import type { HandlerConfig } from './handler';
import { bearerToken, errorResponse, jsonResponse, MAX_BODY_BYTES, readBytes } from './http';
import { hookError, streamTurn } from './stream-turn';
import { type ChatUsageReport, providerField } from './usage-report';

/**
 * `createChatHandler({ eval })` (ADR-0035): turns on `POST <basePath>/eval` for `askdare eval`.
 * Even `eval: {}` turns it on; without it, `/eval` answers 404 like any unknown path.
 */
export interface EvalOptions {
  /**
   * The model that grades `reference`, `declines`, `rubric` and `answerLanguage`, with the
   * settings a bot's model takes (ADR-0036): `{ model: '<model ID>' }` or
   * `{ model: { id: '<model ID>', reasoning: { effort: 'low' } } }`. One grader call per run of a
   * case; its tokens count toward the bot's `dailyTokens` and reach `onUsage` with
   * `source: 'eval'`. The library names no model and has no default: without a grader,
   * deterministic cases still run, and a case with graded checks is refused. See docs/eval.md.
   */
  readonly grader?: { readonly model: string | BotModel } | undefined;
  /**
   * Case files the console's Tests view runs (0.8-q4), as the app imports them
   * (`import support from '@/evals/support.eval.json'`): Next bundles them at build time, so the
   * library reads no files. Validated on the first eval request, as secrets are.
   */
  readonly cases?: readonly unknown[] | undefined;
  /**
   * `'flex'` runs eval turns and the grader on OpenAI's Flex tier: half the Standard price per
   * token, slower, and turned away when Flex has no capacity. Then the CLI waits and tries again,
   * and reports the case as not run (exit code 2): it never resends at Standard prices. Only eval
   * runs use it (the CLI's and the console's Tests view), never a visitor's turn. Flex is in a
   * wind-down beta at OpenAI and only some models take it. Default: the project's own tier. See
   * docs/eval.md.
   */
  readonly serviceTier?: 'flex' | undefined;
}

/** Eval requests one instance runs at once; more answer `rate_limited` (ADR-0035, decision 4). */
export const MAX_EVAL_RUNS = 8;
/** Runs under way per handler, shared by `/eval` and the console's Tests view (0.8-q4). */
const runningByConfig = new WeakMap<object, { count: number }>();
/** Bounds deleting a run's conversation, which outlives the request. */
const DELETE_TIMEOUT_MS = 60_000;
/** What a form shown in an eval turn gets in place of a handle: nobody can send it. */
const EVAL_FORM_HANDLE = 'eval';
/**
 * The handle of an eval turn's approval card: nobody answers it. The turn ends at the card like a
 * chat turn, and nothing is approved for the run (ADR-0035 and ADR-0038, "As built").
 */
const EVAL_APPROVAL_HANDLE = 'eval';
/** Errors that end an eval turn as a result the checks look at, not as a failed request. */
const ANSWER_ERRORS: ReadonlySet<ErrorCode> = new Set(['content_blocked']);

/**
 * Reserves one turn of a run: by default the eval path's own (the bot's daily budgets only); the
 * console's Tests view passes the playground's, so its runs count against the admin's own limits.
 */
export type EvalReserve = (bot: Bot, keys: EvalTurnLimitKeys) => Promise<TurnReservation>;

/** `POST <basePath>/eval`, and the same run for the console's Tests view (0.8-q4). */
export type EvalRoute = ((
  request: Request,
  findBot: (botId: string) => Bot | undefined,
) => Promise<Response>) & {
  /**
   * One run of one case, for a caller that already checked who asks (the console checks the
   * admin's role and scope): the option checked and an eval slot held, as `/eval` does.
   */
  readonly run: (
    request: Request,
    bot: Bot,
    body: EvalRequest,
    reserve: EvalReserve,
  ) => Promise<Response>;
};

export interface EvalRouteDependencies {
  readonly config: HandlerConfig;
  readonly options: EvalOptions;
  readonly report: (error: AskdareError) => void;
  /** Deletes a conversation and its files, as `DELETE /conversation` does once ownership is known. */
  readonly deleteConversation: (conversationId: string, signal: AbortSignal) => Promise<void>;
}

/** The validated `eval` option, for the grader and the console (0.8-q4). */
export interface ResolvedEvalOptions {
  readonly grader: { readonly model: string; readonly settings: ModelSettings } | undefined;
  readonly cases: readonly EvalFile[];
  readonly serviceTier: 'flex' | undefined;
}

/** Checks the `eval` option; throws a `TypeError` naming the setting, like a missing secret. */
export function resolveEvalOptions(options: EvalOptions): ResolvedEvalOptions {
  const { grader, cases, serviceTier } = options;
  if (serviceTier !== undefined && serviceTier !== 'flex') {
    throw new TypeError(
      `[askdare] eval.serviceTier must be 'flex', or left out for the project's default tier.`,
    );
  }
  if (grader !== undefined) {
    if (typeof grader !== 'object' || grader === null || !('model' in grader)) {
      throw new TypeError('[askdare] eval.grader needs a model, such as { model: "<model ID>" }.');
    }
    // Settings go inside `model`, as in defineBot: one beside it would be silently ignored.
    const extra = Object.keys(grader).find((key) => key !== 'model');
    if (extra !== undefined) {
      throw new TypeError(
        `[askdare] eval.grader.${extra} is not a setting: put the model's settings in model, as { model: { id, reasoning: { effort }, verbosity } }.`,
      );
    }
    const issue = botModelSchema.safeParse(grader.model).error?.issues[0];
    if (issue) {
      throw new TypeError(
        `[askdare] eval.grader.${issuePath(['model', ...issue.path])} ${issue.message}: give a model ID, or { id, reasoning?, verbosity? } as defineBot's model takes.`,
      );
    }
  }
  if (cases !== undefined && !Array.isArray(cases)) {
    throw new TypeError('[askdare] eval.cases must be an array of imported case files.');
  }
  const files = (cases ?? []).map((file, index) => {
    const parsed = evalFileSchema.safeParse(file);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      throw new TypeError(
        `[askdare] eval.cases[${index}] is not a valid case file: ${issue ? `${issuePath(issue.path) || '(file)'}: ${issue.message}` : 'invalid'}.`,
      );
    }
    return parsed.data;
  });
  return {
    grader: grader
      ? { model: modelId(grader.model), settings: modelSettings(grader.model) }
      : undefined,
    cases: files,
    serviceTier,
  };
}

/** What one turn of a run did, from its events and the gateway's observer. */
interface TurnRecord {
  text: string;
  readonly citations: { index: number; title: string }[];
  readonly cited: CitedSource[];
  dropped: number;
  handoff: boolean;
  readonly forms: string[];
  /** The tools whose call waited for approval: requested, so the `tools` check counts them. */
  readonly approvals: string[];
  end: MessageEndReason | undefined;
  error:
    | {
        readonly code: ErrorCode;
        readonly retryAfterMs: number | undefined;
        readonly message: string;
        readonly params: Readonly<Record<string, string | number>> | undefined;
      }
    | undefined;
  report: ChatUsageReport | undefined;
}

const newTurn = (): TurnRecord => ({
  text: '',
  citations: [],
  cited: [],
  dropped: 0,
  handoff: false,
  forms: [],
  approvals: [],
  end: undefined,
  error: undefined,
  report: undefined,
});

/** The tools a turn called: those that ran, then a call that waited for approval (ADR-0038). */
const evalTools = (turn: TurnRecord): string[] => [
  ...(turn.report?.tools.map((tool) => tool.name) ?? []),
  ...turn.approvals,
];

const invalid = (message: string): AskdareError => new AskdareError('invalid_input', { message });

/**
 * An error answer of a run, with the tokens its model calls already spent as
 * `params.spentTokens`, so the CLI's budget counts a failed run too (a later turn, or the grader,
 * can fail after earlier calls were billed). An account that can't pay is named as the reason, so
 * the CLI doesn't take it for an outage.
 */
function runError(
  code: ErrorCode,
  options: {
    readonly cause?: unknown;
    readonly retryAfterMs?: number | undefined;
    readonly message?: string | undefined;
    readonly params?: Readonly<Record<string, string | number>> | undefined;
  },
  spent: TokenUsage,
): Response {
  const spentTokens = spent.inputTokens + spent.outputTokens;
  const { cause } = options;
  const unpaid =
    typeof cause === 'object' && cause !== null && 'code' in cause && isBillingCode(cause.code);
  const params = {
    ...(unpaid ? { reason: OUT_OF_CREDIT } : {}),
    ...options.params,
    ...(spentTokens > 0 ? { spentTokens } : {}),
  };
  return errorResponse(
    new AskdareError(code, {
      ...(options.retryAfterMs === undefined ? {} : { retryAfterMs: options.retryAfterMs }),
      ...(options.message === undefined ? {} : { message: options.message }),
      ...(Object.keys(params).length > 0 ? { params } : {}),
    }),
  );
}

/** Hands a usage report to `onUsage`; a failing hook is logged, never the run's failure. */
async function reportUsage(config: HandlerConfig, usageReport: ChatUsageReport): Promise<void> {
  try {
    await config.onUsage?.(usageReport);
  } catch (error) {
    console.error(`[askdare] the onUsage hook failed: ${hookError(error)}`);
  }
}

/** Reads the request: a protocol it doesn't know answers `not_found`, so the CLI says to update. */
async function readEvalRequest(request: Request): Promise<EvalRequest | EvalVersionsRequest> {
  const contentType = request.headers.get('content-type') ?? '';
  if (!contentType.toLowerCase().startsWith('application/json')) {
    throw invalid('Expected an application/json body.');
  }
  let json: unknown;
  try {
    json = JSON.parse(new TextDecoder().decode(await readBytes(request, MAX_BODY_BYTES)));
  } catch (error) {
    if (error instanceof AskdareError) throw error;
    throw invalid('Malformed JSON.');
  }
  if (
    typeof json !== 'object' ||
    json === null ||
    (json as { protocol?: unknown }).protocol !== EVAL_PROTOCOL
  ) {
    throw new AskdareError('not_found');
  }
  const parsed =
    (json as { kind?: unknown }).kind === 'versions'
      ? evalVersionsRequestSchema.safeParse(json)
      : evalRequestSchema.safeParse(json);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    // Field names and the rule only: the values are the team's own case text, never echoed.
    throw invalid(
      issue
        ? `Invalid request: ${issuePath(issue.path) || '(body)'}: ${issue.message}`
        : 'Invalid request.',
    );
  }
  return parsed.data;
}

/**
 * `POST <basePath>/eval`: one run of one case through the chat's turn path, off the visitor path
 * (ADR-0035, decision 4). Only an eval token reaches it. It skips the human check, bot protection,
 * the origin check, per-IP and per-visitor limits, `onTranscript`, `onFeedback` and admin records;
 * the bot's daily budget and `onUsage` (with `source: 'eval'`) count it. Handoffs and forms are
 * recorded for the checks and never delivered. The conversation is deleted when the run ends.
 */
export function createEvalRoute(dependencies: EvalRouteDependencies): EvalRoute {
  const { config, report } = dependencies;
  /** The option, checked on the first request as secrets are. */
  let resolved: ResolvedEvalOptions | undefined;
  let running = runningByConfig.get(config);
  if (!running) {
    running = { count: 0 };
    runningByConfig.set(config, running);
  }
  const slots = running;

  const run = async (
    request: Request,
    bot: Bot,
    body: EvalRequest,
    options: ResolvedEvalOptions,
    reserve: EvalReserve = (target, keys) => config.limits.beginEvalTurn(target, keys),
  ): Promise<Response> => {
    const { grader, serviceTier } = options;
    const testCase = body.case;
    // The holder of the eval token picks the version, never a visitor (ADR-0039, "How this fits
    // askdare eval"); an unknown name stops the CLI before any further case.
    const version = body.version ?? bot.version;
    if (!hasVersion(bot, version)) {
      throw invalid(`Unknown version "${version}". This bot has: ${versionNames(bot).join(', ')}.`);
    }
    const instructions = instructionsFor(bot, version);
    const locale = canonicalLocale(testCase.language ?? body.language);
    if (locale === undefined) throw invalid('language must be a BCP 47 tag.');
    if (testCase.draft) {
      throw invalid(`The case "${testCase.id}" is a draft: review it and remove "draft" first.`);
    }
    const turns = testCase.turns.map((turn) => turn.trim());
    // A visitor's conversation ends at `maxTurns`: a longer case would test one that can't happen.
    if (turns.length > bot.limits.maxTurns) {
      throw invalid(`This bot's conversations have at most ${bot.limits.maxTurns} turns.`);
    }
    if (turns.some((turn) => turn.length > bot.limits.maxInputChars)) {
      throw invalid(`Each turn must be at most ${bot.limits.maxInputChars} characters.`);
    }
    const tokens = await config.tokens();
    const gateway = await config.gateway(bot);
    // Refused before any turn runs, so a run never spends tokens it can't grade (ADR-0035,
    // decision 3); the CLI exits 2 naming the setting.
    const graded = hasGradedChecks(testCase.expect);
    if (graded && grader === undefined) {
      throw new AskdareError('invalid_input', {
        message:
          'This app sets no eval.grader, which cases with reference, declines, rubric or answerLanguage need. See docs/eval.md.',
        params: { setting: 'eval.grader' },
      });
    }
    if (graded && gateway.grade === undefined) {
      throw invalid('This app’s model provider path cannot grade answers.');
    }
    // A pseudonymous visitor and owner per run: no visitor can resume the conversation, and two
    // runs never share one (ADR-0035, decision 4).
    const mac = await tokens.pseudonym(`eval:${crypto.randomUUID()}`);
    const visitorId = `v_${mac.slice(0, 32)}`;
    const owner = `eval:${mac}`;
    const context = { locale };
    const startedAt = Date.now();
    /** Sources any search of the run returned: a citation of one of them is not invented. */
    const searched = new Map<string, string[]>();
    let conversationId: string | undefined;
    let handedOff = false;
    let usage: TokenUsage = ZERO_USAGE;
    let last = newTurn();
    let ran = 0;
    try {
      for (const text of turns) {
        // The CLI went away: nobody reads the answer, so nothing is reported either.
        if (request.signal.aborted) return errorResponse(new AskdareError('timeout'));
        const turn = newTurn();
        let cause: unknown;
        last = turn;
        ran += 1;
        const reservation = await reserve(bot, {
          conversationId,
          inputChars: text.length + instructions(context).length,
          maxOutputTokens: callOutputTokens(bot, gateway.defaultMaxOutputTokens, 1),
        });
        const observe: TurnObserver = {
          searched: (source) => {
            searched.set(source.key, [...(searched.get(source.key) ?? []), source.text]);
          },
          cited: (citation) => turn.cited.push(citation),
          dropped: (count) => {
            turn.dropped += count;
          },
        };
        let work: Promise<unknown> | undefined;
        const continued = conversationId;
        const stream = streamTurn({
          gateway,
          conversations: config.conversations,
          owner,
          owns: continued
            ? (info) => info !== undefined && info.botId === bot.id && info.owner === owner
            : undefined,
          pseudonym: (value) => tokens.pseudonym(value),
          bot,
          source: 'eval',
          serviceTier,
          text,
          attachments: [],
          context,
          // The requested version, else the bot's own, with no assignment (ADR-0039).
          version,
          visitorId,
          conversationId: continued,
          signal: request.signal,
          // Nobody holds a handle to the run's conversation: the route keeps its ID.
          issueResumeToken: async (id) => {
            conversationId = id;
            return '';
          },
          settle: (used, id, history) => {
            reservation
              .settle(used, id, history)
              .catch((error: unknown) => report(toAskdareError(error)));
          },
          report: async (usageReport) => {
            turn.report = usageReport;
            await config.onUsage?.(usageReport);
          },
          onEvent: (event: ProtocolEvent) => {
            switch (event.type) {
              case 'text.delta':
                turn.text += event.delta;
                return;
              case 'citation':
                turn.citations.push({ index: event.index, title: event.title });
                return;
              case 'handoff':
                turn.handoff = true;
                return;
              case 'form':
                if (event.purpose === 'lead') turn.forms.push(event.name);
                return;
              case 'tool.approval':
                turn.approvals.push(event.name);
                return;
              case 'message.end':
                turn.end = event.reason;
                return;
              case 'error':
                turn.error = {
                  code: event.code,
                  retryAfterMs: event.retryAfterMs,
                  message: event.message,
                  params: event.params,
                };
                return;
              default:
                return;
            }
          },
          observe,
          // Recorded for the checks, never delivered: no onHandoff, onLead or transports, and the
          // model hears what a saved handoff tells it (ADR-0035, decision 4).
          actions:
            bot.handoff?.model || offersForms(bot) || bot.tools.some((tool) => tool.approval)
              ? async () => ({
                  handoff: bot.handoff?.model
                    ? {
                        offered: !handedOff,
                        run: async () => {
                          handedOff = true;
                          return { state: 'saved' as const };
                        },
                      }
                    : undefined,
                  showForm: offersForms(bot)
                    ? async () => ({ handle: EVAL_FORM_HANDLE })
                    : undefined,
                  requestApproval: async () => EVAL_APPROVAL_HANDLE,
                })
              : undefined,
          reserveCall: (maxOutputTokens) => reservation.extend(maxOutputTokens),
          // Only the bot's daily searches: an eval run has no visitor or IP (ADR-0035, decision 4).
          webSearch: bot.webSearch ? config.limits.webSearches(bot, {}) : undefined,
          reserveCompaction: (inputTokens) => reservation.compaction(inputTokens),
          // No visitor or IP to count for (ADR-0035, decision 4): the bot's daily count only.
          takeRemoteCall: () => config.limits.takeRemoteCall(bot, {}),
          onError: (error) => {
            // The event names the failure; only the error holds what the provider answered.
            if (error.code === 'upstream_error') cause = error.cause;
            report(error);
          },
          heartbeatIntervalMs: config.heartbeatIntervalMs,
          waitUntil: (promise) => {
            work = promise;
            config.waitUntil?.(promise);
          },
        });
        // Nobody reads the stream: the events arrive through `onEvent`, and the turn's work,
        // reports included, is awaited instead.
        void stream.cancel();
        await work;
        // A compaction after the turn is spend of the run too.
        usage = addUsage(
          addUsage(usage, turn.report?.usage ?? ZERO_USAGE),
          turn.report?.compaction?.usage ?? ZERO_USAGE,
        );
        if (turn.error) {
          if (ANSWER_ERRORS.has(turn.error.code)) break;
          // Already reported by the turn: answered as it is, not reported again. With its
          // message and params: `reason: 'flex_unavailable'` tells the CLI to wait, not to stop.
          return runError(turn.error.code, { ...turn.error, cause }, usage);
        }
        // Only a run whose CLI went away ends a turn without an answer or an error.
        if (turn.end === undefined) return errorResponse(new AskdareError('timeout'));
      }
    } finally {
      const id = conversationId;
      if (id !== undefined) {
        // Best effort, as the playground's: retention catches the rest.
        await dependencies
          .deleteConversation(id, AbortSignal.timeout(DELETE_TIMEOUT_MS))
          .catch((error: unknown) => {
            console.error(`[askdare] could not delete an eval conversation: ${hookError(error)}`);
          });
      }
    }

    // The sources of the citations the answer showed: output checks may have withheld the rest.
    const citations: ObservedCitation[] = last.citations.flatMap(({ index, title }) => {
      const sources = last.cited.filter((source) => source.index === index);
      if (sources.length === 0) return [{ index, title, invented: false }];
      return sources.map(
        (source): ObservedCitation => ({
          index,
          title,
          path: source.path,
          // A file an earlier turn searched has no text in this turn's registry: the run has it.
          text: source.text ?? searched.get(source.key)?.join('\n'),
          invented: source.kind !== 'web' && !searched.has(source.key),
        }),
      );
    });
    const blocked = last.error !== undefined;
    const deterministic = gradeTurn(testCase.expect, {
      answer: blocked ? '' : last.text,
      citations,
      droppedMarkers: last.dropped,
      handoff: last.handoff,
      forms: last.forms,
      tools: evalTools(last),
    });

    // One grader call per run, only when the deterministic checks passed (ADR-0035, decision 1).
    let gradedResults: EvalCheckVerdict[] = [];
    let grading: EvalResult['grading'];
    if (graded && grader !== undefined && gateway.grade !== undefined) {
      const criteria = graderCriteria(testCase.expect, locale);
      const skipped: NotGradedReason | undefined = !deterministic.passed
        ? 'deterministic'
        : blocked
          ? 'blocked'
          : undefined;
      if (skipped !== undefined) {
        gradedResults = gradedChecks(criteria, { skipped });
      } else {
        const instructions = graderInstructions({ turns }, locale, criteria);
        const input = graderInput(last.text, citations);
        const reservation = await config.limits.beginEvalGrade(bot, {
          inputChars: instructions.length + input.length,
          maxOutputTokens: GRADER_MAX_OUTPUT_TOKENS,
        });
        const gradeStartedAt = Date.now();
        const visitor = await tokens.pseudonym(visitorId);
        let outcome: GradeResult | undefined;
        let failure: AskdareError | undefined;
        try {
          outcome = await gateway.grade({
            model: grader.model,
            modelSettings: grader.settings,
            instructions,
            input,
            criteria: criteria.map((criterion) => criterion.id),
            maxOutputTokens: GRADER_MAX_OUTPUT_TOKENS,
            safetyIdentifier: visitor,
            ...(serviceTier ? { serviceTier } : {}),
            signal: request.signal,
          });
        } catch (error) {
          failure = toAskdareError(
            error instanceof TurnAbortedError ? new AskdareError('timeout') : error,
          );
        }
        // The CLI went away: nobody reads the result, but the call may have been billed.
        const stopped = request.signal.aborted;
        const used = outcome?.usage ?? ZERO_USAGE;
        // Without usage the reservation stays, as a turn's does.
        if (outcome && !outcome.usageMissing) {
          await reservation.settle(used).catch((error: unknown) => report(toAskdareError(error)));
        }
        const model = outcome?.model ?? grader.model;
        // The grader's own report: no conversation, the run's visitor, the grader's model.
        await reportUsage(config, {
          bot: bot.id,
          // The version of the run it graded, as the turns report it. The grader's own prompt has
          // its version in the result.
          version,
          source: 'eval',
          model,
          conversation: undefined,
          visitor,
          startedAt: gradeStartedAt,
          durationMs: Date.now() - gradeStartedAt,
          outcome: stopped ? 'stopped' : failure ? 'failed' : 'completed',
          ...(failure && !stopped ? { errorCode: failure.code } : {}),
          usage: used,
          steps: 1,
          tools: [],
          ...(outcome?.costUsd === undefined ? {} : { costUsd: outcome.costUsd }),
          ...providerField(gateway),
        });
        if (stopped) return errorResponse(new AskdareError('timeout'));
        if (failure) {
          // A credit or quota error ends the run as a turn's does: the CLI stops cleanly.
          if (failure.status >= 500) report(failure);
          return runError(failure.code, failure, usage);
        }
        if (outcome) {
          grading = { model, usage: used };
          gradedResults = gradedChecks(criteria, { result: outcome });
        }
      }
    }

    const result: EvalResult = {
      protocol: EVAL_PROTOCOL,
      id: testCase.id,
      bot: bot.id,
      version,
      grader: EVAL_GRADER_VERSION,
      passed: deterministic.passed,
      checks: [...deterministic.checks, ...gradedResults],
      warnings: [...deterministic.warnings],
      outcome: blocked ? 'blocked' : 'answered',
      ...(last.end ? { finishReason: last.end } : {}),
      turns: ran,
      citations: last.citations.map(({ index, title }) => {
        const path = citations.find((citation) => citation.index === index)?.path;
        return path === undefined ? { index, title } : { index, title, path };
      }),
      tools: evalTools(last),
      usage,
      model: last.report?.model ?? bot.model,
      ...(grading ? { grading } : {}),
      durationMs: Date.now() - startedAt,
      ...(body.answer ? { answer: blocked ? '' : last.text } : {}),
    };
    return jsonResponse(result);
  };

  /** Checks the option once and holds one of the handler's eval slots around `work`. */
  const inSlot = async (
    work: (options: ResolvedEvalOptions) => Promise<Response>,
  ): Promise<Response> => {
    // A misconfigured option fails every run with its setting named, as a missing secret does.
    resolved ??= resolveEvalOptions(dependencies.options);
    const options = resolved;
    if (slots.count >= MAX_EVAL_RUNS) {
      throw new AskdareError('rate_limited', { retryAfterMs: 1_000 });
    }
    slots.count += 1;
    try {
      return await work(options);
    } finally {
      slots.count -= 1;
    }
  };

  const route = async (
    request: Request,
    findBot: (botId: string) => Bot | undefined,
  ): Promise<Response> => {
    const tokens = await config.tokens();
    await tokens.verifyEval(bearerToken(request));
    return inSlot(async (options) => {
      const body = await readEvalRequest(request);
      if ('kind' in body) {
        const bots = [...new Set(body.bots)].flatMap((id) => {
          const bot = findBot(id);
          return bot ? [bot] : [];
        });
        // The first entry of a bot named twice, so its answer stays within the result's limits.
        const asked = new Map<string, readonly string[]>();
        for (const entry of body.languages ?? []) {
          if (!asked.has(entry.bot)) asked.set(entry.bot, entry.languages);
        }
        let fingerprints: Awaited<ReturnType<typeof evalFingerprints>> | undefined;
        try {
          const named: { bot: Bot; languages: readonly string[]; gateway: ModelGateway }[] = [];
          for (const bot of body.languages ? bots : []) {
            const languages = asked.get(bot.id);
            // Each bot's own provider and key, one bot at a time.
            if (languages) named.push({ bot, languages, gateway: await config.gateway(bot) });
          }
          fingerprints = body.languages
            ? await evalFingerprints({
                bots: named,
                grader: options.grader,
                signal: request.signal,
                report,
              })
            : undefined;
        } catch (error) {
          // The CLI went away: nobody reads the answer, so nothing is reported either.
          if (request.signal.aborted) return errorResponse(new AskdareError('timeout'));
          throw error;
        }
        const listed: EvalVersionsResult = {
          protocol: EVAL_PROTOCOL,
          bots: bots.map((bot) => {
            const own = fingerprints?.get(bot.id);
            const versions = versionNames(bot);
            return own ? { bot: bot.id, versions, fingerprints: own } : { bot: bot.id, versions };
          }),
        };
        return jsonResponse(listed);
      }
      const botId = body.case.bot ?? body.bot;
      const bot = findBot(botId);
      if (!bot) throw invalid('This app has no bot with that ID.');
      return run(request, bot, body, options);
    });
  };
  return Object.assign(route, {
    run: (request: Request, bot: Bot, body: EvalRequest, reserve: EvalReserve) =>
      inSlot((options) => run(request, bot, body, options, reserve)),
  });
}
