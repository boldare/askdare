/** @jsxImportSource preact */
/**
 * Doctor from the page: the shared store checks, then each bot's, as the server finishes them.
 * Bots are checked one at a time with a few OpenAI requests each, so a run takes a while.
 */
import { useState } from 'preact/hooks';
import { ConsoleError, stream } from './api';
import type { BotView } from './types';
import {
  type CheckStatus,
  describeError,
  Empty,
  ErrorNotice,
  Icon,
  type IconName,
  Spinner,
  StatusBadge,
  TileIcon,
} from './ui';

interface Check {
  readonly status: CheckStatus;
  readonly title: string;
  readonly fix?: string | undefined;
}
interface Run {
  readonly running: boolean;
  readonly stores?: readonly Check[] | undefined;
  readonly bots: Readonly<Record<string, readonly Check[]>>;
  readonly error?: string | undefined;
}

const worst = (checks: readonly Check[]): CheckStatus =>
  checks.some((check) => check.status === 'fail')
    ? 'fail'
    : checks.some((check) => check.status === 'warn')
      ? 'warn'
      : 'ok';

function tally(checks: readonly Check[]): string {
  const of = (status: CheckStatus) => checks.filter((check) => check.status === status).length;
  const parts = [
    of('fail') && `${of('fail')} failed`,
    of('warn') && `${of('warn')} warning${of('warn') === 1 ? '' : 's'}`,
    of('ok') && `${of('ok')} OK`,
  ].filter(Boolean);
  return parts.length > 0 ? parts.join(' · ') : 'No checks';
}

function Checks(props: { readonly checks: readonly Check[] }) {
  return (
    <ul class="ac-checks">
      {props.checks.map((check, index) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: a finished list, never reordered
        <li key={index} class={`ac-check ac-check-${check.status}`}>
          <StatusBadge status={check.status} />
          <div>
            <p>{check.title}</p>
            {check.fix && <p class="ac-fix">{check.fix}</p>}
          </div>
        </li>
      ))}
    </ul>
  );
}

/** One bot's (or the stores') row: waiting, checking, or its checks, open when something's wrong. */
function Group(props: {
  readonly title: string;
  readonly icon: IconName;
  readonly subtitle?: string;
  readonly checks: readonly Check[] | undefined;
  readonly state: 'waiting' | 'checking' | 'done';
}) {
  const { checks } = props;
  if (!checks) {
    return (
      <div class={`ac-card ac-group-row ac-${props.state}`}>
        <span class="ac-section-title">
          <TileIcon name={props.icon} />
          {props.title}
        </span>
        {props.state === 'checking' ? (
          <Spinner label="Checking…" />
        ) : (
          <span class="ac-muted">Waiting</span>
        )}
      </div>
    );
  }
  const status = worst(checks);
  return (
    <details class={`ac-card ac-section ac-result-${status}`} open={status !== 'ok'}>
      <summary>
        <span class="ac-section-title">
          <TileIcon name={props.icon} />
          {props.title}
          {props.subtitle && <small class="ac-muted"> {props.subtitle}</small>}
        </span>
        <span class="ac-tally">
          <StatusBadge status={status} />
          <span class="ac-muted">{tally(checks)}</span>
        </span>
      </summary>
      <div class="ac-section-body">
        <Checks checks={checks} />
      </div>
    </details>
  );
}

export function Doctor(props: { readonly bots: readonly BotView[] }) {
  const [run, setRun] = useState<Run>();
  const start = async (): Promise<void> => {
    setRun({ running: true, bots: {} });
    try {
      await stream('doctor', { stream: true }, (event) => {
        if (event.type === 'stores') {
          setRun((current) => current && { ...current, stores: event['checks'] as Check[] });
        } else if (event.type === 'bot') {
          const id = String(event['id']);
          setRun(
            (current) =>
              current && {
                ...current,
                bots: { ...current.bots, [id]: event['checks'] as Check[] },
              },
          );
        } else if (event.type === 'error') {
          const code = String(event['code']);
          setRun(
            (current) =>
              current && {
                ...current,
                error:
                  code === 'rate_limited'
                    ? 'Doctor is already running or ran too often. Wait a moment, then run it again.'
                    : describeError(new ConsoleError({ code, message: String(event['message']) })),
              },
          );
        }
      });
    } catch (failure) {
      setRun((current) => current && { ...current, error: describeError(failure) });
    } finally {
      setRun((current) => current && { ...current, running: false });
    }
  };

  const ids = props.bots.map((bot) => bot.id);
  const done = run ? ids.filter((id) => run.bots[id]).length : 0;
  const checking = run?.running ? ids.find((id) => !run.bots[id]) : undefined;
  const all = run ? [...(run.stores ?? []), ...Object.values(run.bots).flat()] : [];
  const finished = run && !run.running && !run.error;

  return (
    <div class="ac-doctor">
      <div class="ac-toolbar">
        <button
          type="button"
          class="ac-btn ac-primary"
          onClick={() => void start()}
          disabled={run?.running}
        >
          {run?.running ? (
            <Spinner label="Running…" />
          ) : (
            <>
              {run ? <Icon name="again" /> : <Icon name="play" class="ac-play" />}
              {run ? 'Run again' : 'Run doctor'}
            </>
          )}
        </button>
        {run && (
          <div class="ac-progress-wrap">
            <progress class="ac-progress" max={ids.length} value={done} aria-label="Bots checked" />
            <span class="ac-muted" aria-live="polite">
              {run.running
                ? `Checked ${done} of ${ids.length} bots${checking ? `, now ${checking}` : ''}`
                : `Checked ${done} of ${ids.length} bots`}
            </span>
          </div>
        )}
      </div>
      {run?.error && <ErrorNotice>{run.error}</ErrorNotice>}
      {finished && (
        <p class={`ac-notice ac-summary-${worst(all)}`} role="status">
          <StatusBadge status={worst(all)} />
          <span>
            {worst(all) === 'ok' ? 'Everything checks out.' : 'Some checks need attention.'}{' '}
            {tally(all)}.
          </span>
        </p>
      )}
      {!run ? (
        <Empty title="Not run yet" icon="doctor">
          <p class="ac-muted">
            Doctor checks each bot’s model, knowledge, voice and attachments with your OpenAI key,
            and the conversation and admin stores. It makes a few OpenAI requests per bot, one bot
            at a time.
          </p>
        </Empty>
      ) : (
        <div class="ac-stack">
          {run.stores?.length !== 0 && (
            <Group
              title="Stores"
              icon="inbox"
              subtitle="shared by every bot"
              checks={run.stores}
              state={run.stores ? 'done' : run.running ? 'checking' : 'waiting'}
            />
          )}
          {ids.map((id) => (
            <Group
              key={id}
              title={id}
              icon="bots"
              checks={run.bots[id]}
              state={run.bots[id] ? 'done' : id === checking && run.stores ? 'checking' : 'waiting'}
            />
          ))}
        </div>
      )}
    </div>
  );
}
