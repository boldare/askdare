/** @jsxImportSource preact */
/**
 * The Tests view (ADR-0035, decision 6; ADR-0016's test questions per bot): each bot's cases from
 * `eval.cases`, run one at a time or all, through the eval path, with the answer and every check's
 * verdict side by side. Runs are real turns for a `developer`; results stay in the page.
 */
import { useEffect, useRef, useState } from 'preact/hooks';
import { ConsoleError, call } from './api';
import type { BotView, Citation, VersionView } from './types';
import {
  describeError,
  Empty,
  ErrorNotice,
  formatNumber,
  Icon,
  Markdown,
  Spinner,
  StatusBadge,
} from './ui';

/** A case as `cases` lists it: the file's fields, with the language it runs in. */
interface Case {
  readonly id: string;
  readonly language: string;
  readonly tags?: readonly string[] | undefined;
  readonly turns: readonly string[];
  readonly expect: Readonly<Record<string, unknown>>;
  readonly notes?: string | undefined;
  readonly draft?: true | undefined;
}
interface Verdict {
  readonly check: string;
  readonly verdict: 'pass' | 'fail' | 'warn' | 'not_graded';
  readonly reason?: string | undefined;
}
/** One run's result, as the eval path answers it (src/protocol/eval.ts). */
interface Result {
  /** The prompt version that ran (ADR-0039). */
  readonly version?: string | undefined;
  readonly passed: boolean;
  readonly checks: readonly Verdict[];
  readonly warnings: readonly Verdict[];
  readonly outcome: 'answered' | 'blocked';
  readonly turns: number;
  readonly citations: readonly (Citation & { readonly path?: string | undefined })[];
  readonly tools: readonly string[];
  readonly usage: { readonly inputTokens: number; readonly outputTokens: number };
  readonly model: string;
  readonly durationMs: number;
  /** The grader call, when one ran (0.8-q2): its model and tokens, apart from the turns'. */
  readonly grading?:
    | {
        readonly model: string;
        readonly usage: { readonly inputTokens: number; readonly outputTokens: number };
      }
    | undefined;
  readonly answer?: string | undefined;
}
type Run =
  | { readonly state: 'running' | 'waiting' }
  | { readonly state: 'done'; readonly result: Result }
  | { readonly state: 'error'; readonly error: string };

const VERDICT: Readonly<Record<Verdict['verdict'], string>> = {
  pass: 'Passed',
  fail: 'Failed',
  warn: 'Warning',
  not_graded: 'Not graded',
};
/** A limit's wait the page sits out while running all; a longer one stops the run. */
const MAX_WAIT_MS = 60_000;

const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

function Checks(props: { readonly checks: readonly Verdict[]; readonly label: string }) {
  return (
    <table class="ac-table ac-verdicts">
      <caption class="ac-sr">{props.label}</caption>
      <thead>
        <tr>
          <th scope="col">Check</th>
          <th scope="col">Verdict</th>
          <th scope="col">Why</th>
        </tr>
      </thead>
      <tbody>
        {props.checks.map((check) => (
          <tr key={check.check} class={`ac-verdict-${check.verdict}`}>
            <td>
              <code>{check.check}</code>
            </td>
            <td>{VERDICT[check.verdict]}</td>
            <td>{check.reason ?? ''}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function Outcome(props: { readonly result: Result; readonly versioned: boolean }) {
  const { result } = props;
  return (
    <div class="ac-case-result">
      <div class="ac-case-answer">
        <p class="ac-meta">
          Answer{result.turns > 1 ? ` to turn ${result.turns}` : ''} · {result.model}
          {props.versioned && result.version && ` · version ${result.version}`}
        </p>
        <div class="ac-bubble ac-md">
          {result.outcome === 'blocked' ? (
            <span class="ac-none">A guardrail stopped this turn.</span>
          ) : result.answer ? (
            <Markdown text={result.answer} />
          ) : (
            <span class="ac-none">No answer</span>
          )}
        </div>
        {result.citations.length > 0 && (
          <div class="ac-sources">
            <p class="ac-meta">Sources</p>
            <ol>
              {result.citations.map((citation) => (
                <li key={citation.index} value={citation.index}>
                  {citation.title}
                  {citation.path && citation.path !== citation.title && (
                    <>
                      {' '}
                      <code>{citation.path}</code>
                    </>
                  )}
                </li>
              ))}
            </ol>
          </div>
        )}
        {result.tools.length > 0 && (
          <ul class="ac-events">
            {result.tools.map((name, index) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: a tool may be called twice
              <li key={index} class="ac-event">
                Tool <code>{name}</code>
              </li>
            ))}
          </ul>
        )}
        <p class="ac-muted">
          {formatNumber(result.usage.inputTokens + result.usage.outputTokens)} tokens ·{' '}
          {formatNumber(Math.round(result.durationMs / 100) / 10)} s
          {result.grading &&
            ` · graded by ${result.grading.model}, ${formatNumber(
              result.grading.usage.inputTokens + result.grading.usage.outputTokens,
            )} tokens`}
        </p>
      </div>
      <div>
        <Checks checks={result.checks} label="Checks" />
        {result.warnings.length > 0 && <Checks checks={result.warnings} label="Warnings" />}
      </div>
    </div>
  );
}

function CaseCard(props: {
  readonly item: Case;
  readonly run: Run | undefined;
  /** The bot has several prompt versions: name the one each result ran. */
  readonly versioned: boolean;
  readonly disabled: boolean;
  readonly onRun: () => void;
}) {
  const { item, run } = props;
  const expected = Object.keys(item.expect);
  return (
    <li class="ac-card ac-case">
      <div class="ac-card-head">
        <h2>
          <code>{item.id}</code>
        </h2>
        <div class="ac-case-status" role="status">
          {run?.state === 'running' && <Spinner label="Running…" />}
          {run?.state === 'waiting' && <Spinner label="Waiting for the playground’s limit…" />}
          {run?.state === 'done' && <StatusBadge status={run.result.passed ? 'ok' : 'fail'} />}
        </div>
        <button
          type="button"
          class="ac-btn ac-ghost ac-small"
          onClick={props.onRun}
          disabled={props.disabled || item.draft === true}
        >
          <Icon name={run ? 'again' : 'play'} />
          {run ? 'Run again' : 'Run'}
          <span class="ac-sr"> {item.id}</span>
        </button>
      </div>
      <ul class="ac-chips" aria-label="About this case">
        <li>{item.language}</li>
        {item.tags?.map((tag) => (
          <li key={tag}>{tag}</li>
        ))}
        {item.draft && <li class="ac-chip-warn">Draft: review it and remove "draft" to run it</li>}
      </ul>
      <ol class="ac-case-turns" aria-label="The visitor’s turns">
        {item.turns.map((turn, index) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: a case's turns never change in the page
          <li key={index}>{turn}</li>
        ))}
      </ol>
      <p class="ac-muted">
        Expects:{' '}
        {expected.length > 0 ? (
          expected.map((key, index) => (
            <span key={key}>
              {index > 0 && ', '}
              <code>{key}</code>
            </span>
          ))
        ) : (
          <>nothing yet</>
        )}
        {item.notes && <> · {item.notes}</>}
      </p>
      {run?.state === 'error' && <ErrorNotice>{run.error}</ErrorNotice>}
      {run?.state === 'done' && <Outcome result={run.result} versioned={props.versioned} />}
    </li>
  );
}

/** The bot's prompt versions by name, its own first (ADR-0039), as the playground lists them. */
const versionNames = (bot: BotView | undefined): readonly string[] =>
  Array.isArray(bot?.['versions'])
    ? (bot['versions'] as VersionView[]).map((version) => version.name)
    : [];

export function Tests(props: { readonly bots: readonly BotView[] }) {
  const [botId, setBotId] = useState(props.bots[0]?.id ?? '');
  /** The prompt version the cases run, empty for the bot's own (ADR-0039, decision 5). */
  const [version, setVersion] = useState('');
  const versions = versionNames(props.bots.find((bot) => bot.id === botId));
  const [cases, setCases] = useState<readonly Case[]>();
  const [error, setError] = useState<string>();
  const [runs, setRuns] = useState<Readonly<Record<number, Run>>>({});
  const [runningAll, setRunningAll] = useState(false);
  /** Counts bot switches and stops: a run started before one no longer owns the page. */
  const generation = useRef(0);
  const busy =
    runningAll || Object.values(runs).some((run) => run.state !== 'done' && run.state !== 'error');

  useEffect(() => {
    generation.current += 1;
    let live = true;
    setCases(undefined);
    setError(undefined);
    setRuns({});
    setRunningAll(false);
    setVersion('');
    // No configured bot in scope: nothing to list.
    if (!botId) {
      setCases([]);
      return;
    }
    call<{ cases: Case[] }>('cases', { bot: botId }).then(
      (data) => live && setCases(data.cases),
      (failure: unknown) => live && setError(describeError(failure)),
    );
    return () => {
      live = false;
    };
  }, [botId]);

  /** Runs one case; with `patient`, sits out a short rate limit and tries again. */
  const runOne = async (index: number, patient: boolean): Promise<boolean> => {
    const asked = generation.current;
    const item = cases?.[index];
    if (!item) return false;
    const set = (run: Run): void => {
      if (generation.current === asked) setRuns((current) => ({ ...current, [index]: run }));
    };
    for (;;) {
      set({ state: 'running' });
      try {
        const result = await call<Result>('run-case', {
          bot: botId,
          index,
          id: item.id,
          ...(version ? { version } : {}),
        });
        set({ state: 'done', result });
        return true;
      } catch (failure) {
        const retry = failure instanceof ConsoleError ? failure.retryAfterMs : undefined;
        if (
          patient &&
          failure instanceof ConsoleError &&
          failure.code === 'rate_limited' &&
          retry !== undefined &&
          retry <= MAX_WAIT_MS &&
          generation.current === asked
        ) {
          set({ state: 'waiting' });
          await wait(retry);
          if (generation.current !== asked) return false;
          continue;
        }
        set({ state: 'error', error: describeError(failure) });
        return false;
      }
    }
  };

  const runAll = async (): Promise<void> => {
    const asked = generation.current;
    setRunningAll(true);
    setRuns({});
    const list = cases ?? [];
    for (let index = 0; index < list.length; index += 1) {
      if (generation.current !== asked) return;
      if (list[index]?.draft) continue;
      // One at a time: each run is real turns within the playground's limits.
      await runOne(index, true);
    }
    if (generation.current === asked) setRunningAll(false);
  };

  const stop = (): void => {
    // Runs already sent finish on the server; their results are no longer shown.
    generation.current += 1;
    setRunningAll(false);
    setRuns((current) =>
      Object.fromEntries(
        Object.entries(current).filter(([, run]) => run.state === 'done' || run.state === 'error'),
      ),
    );
  };

  const finished = Object.values(runs).flatMap((run) =>
    run.state === 'done' ? [run.result.passed] : run.state === 'error' ? [false] : [],
  );
  const passed = finished.filter(Boolean).length;

  return (
    <div class="ac-tests">
      <div class="ac-toolbar">
        {props.bots.length > 1 && (
          <label class="ac-field ac-inline">
            <span>Bot</span>
            <select
              value={botId}
              onChange={(event) => setBotId((event.currentTarget as HTMLSelectElement).value)}
            >
              {props.bots.map((bot) => (
                <option key={bot.id} value={bot.id}>
                  {bot.id}
                </option>
              ))}
            </select>
          </label>
        )}
        {versions.length > 1 && (
          // Results belong to a version: another one clears them, as the playground starts over.
          <label class="ac-field ac-inline">
            <span>Version</span>
            <select
              value={version || versions[0]}
              disabled={busy}
              onChange={(event) => {
                generation.current += 1;
                setRuns({});
                const picked = (event.currentTarget as HTMLSelectElement).value;
                setVersion(picked === versions[0] ? '' : picked);
              }}
            >
              {versions.map((name, index) => (
                <option key={name} value={name}>
                  {index === 0 ? `${name} (the bot's own)` : name}
                </option>
              ))}
            </select>
          </label>
        )}
        {cases && cases.length > 0 && (
          <>
            {runningAll ? (
              <button type="button" class="ac-btn ac-ghost" onClick={stop}>
                <Icon name="fail" />
                Stop
              </button>
            ) : (
              <button
                type="button"
                class="ac-btn ac-primary"
                onClick={() => void runAll()}
                disabled={busy}
              >
                <Icon name="play" class="ac-play" />
                Run all {cases.length}
              </button>
            )}
            <p class="ac-muted" role="status">
              {finished.length > 0 &&
                `${passed} passed · ${finished.length - passed} failed · ${cases.length - finished.length} not run`}
            </p>
          </>
        )}
      </div>
      {error && <ErrorNotice>{error}</ErrorNotice>}
      {!cases && !error && <Spinner label="Loading the cases…" />}
      {cases?.length === 0 && (
        <Empty title="No test cases for this bot yet" icon="doc">
          <p class="ac-muted">
            Cases are JSON files in your repository, <code>evals/*.eval.json</code>, which{' '}
            <code>npx @boldare/askdare eval</code> runs in CI. Pass them to the handler to run them
            here too:
          </p>
          <pre class="ac-pre ac-code">
            {`import support from '@/evals/support.eval.json';

createChatHandler({ bots, eval: { cases: [support] } });`}
          </pre>
          <p class="ac-muted">
            A conversation’s 👎 answer can start one: open it under Conversations and choose “Draft
            a test case”. See docs/eval.md for the format.
          </p>
        </Empty>
      )}
      {cases && cases.length > 0 && (
        <ol class="ac-cases">
          {cases.map((item, index) => (
            <CaseCard
              // biome-ignore lint/suspicious/noArrayIndexKey: the place is the case's identity here, as in run-case; two files may share an ID
              key={`${index}:${item.id}`}
              item={item}
              run={runs[index]}
              versioned={versions.length > 1}
              disabled={busy}
              onRun={() => void runOne(index, false)}
            />
          ))}
        </ol>
      )}
    </div>
  );
}
