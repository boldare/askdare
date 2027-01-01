/**
 * The dashboard's views. Everything the store returns is rendered as text nodes, never as HTML:
 * transcripts and comments are visitors' and the model's words (ADR-0004).
 */
import type { ComponentChildren } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import type {
  WireConversation,
  WireDays,
  WirePage,
  WireRating,
  WireTokens,
  WireTranscript,
  WireVersions,
  WireWebSearch,
} from '../wire';
import {
  daysBetween,
  formatCost,
  formatDecimal,
  formatInteger,
  formatRate,
  formatShare,
  formatTime,
  lastDays,
} from './format';
import type { DashboardHost } from './host';

type View = 'overview' | 'versions' | 'conversations' | 'ratings';
interface Filter {
  readonly from: string;
  readonly to: string;
  readonly bot?: string;
  readonly version?: string;
}
interface Props {
  readonly host: DashboardHost;
}

const RANGES = [7, 30, 90] as const;

/**
 * The admin's choices, in memory while the page lives: the console's own review unmounts the
 * dashboard, and coming back returns to the same view, range, bot, version and order.
 */
const remembered: {
  days: number;
  bot: string;
  version: string;
  view: View;
  order: 'tokens' | 'latest';
} = {
  days: 30,
  bot: '',
  version: '',
  view: 'overview',
  order: 'tokens',
};

/** Loads `action` with `input` whenever `key` changes; nothing while `input` is undefined. */
function useQuery<T>(host: DashboardHost, action: string, input: unknown, key: string) {
  const [state, setState] = useState<{ data?: T; error?: string }>({});
  useEffect(() => {
    let live = true;
    setState({});
    if (input === undefined) return;
    host.call(action, input).then(
      (data) => live && setState({ data: data as T }),
      (error: unknown) =>
        live && setState({ error: error instanceof Error ? error.message : 'internal_error' }),
    );
    return () => {
      live = false;
    };
  }, [key]);
  return state;
}

const tokenSum = (tokens: WireTokens): number => tokens.input + tokens.output;

export function App({ host }: Props) {
  const [days, setDays] = useState<number>(remembered.days);
  // A bot chosen before, by someone else in this tab, may be outside this user's scope.
  const [bot, setBot] = useState<string>(
    host.bots && !host.bots.includes(remembered.bot) ? '' : remembered.bot,
  );
  // Version names are per bot (ADR-0039): the filter needs one, the chosen bot or the scope's
  // only one, and forgets its version with it.
  const oneBot = bot || (host.bots?.length === 1 ? (host.bots[0] ?? '') : '');
  const [version, setVersion] = useState<string>(oneBot ? remembered.version : '');
  // A viewer reads the daily totals only (ADR-0034): no lists, comments or transcripts.
  const lists = host.role !== 'viewer';
  const [chosen, setView] = useState<View>(remembered.view);
  const view = lists || chosen === 'versions' ? chosen : 'overview';
  remembered.days = days;
  remembered.bot = bot;
  remembered.version = version;
  remembered.view = view;
  const [review, setReview] = useState<string | undefined>();
  const range = lastDays(days);
  const filter: Filter = {
    ...range,
    ...(bot ? { bot } : {}),
    ...(oneBot && version ? { bot: oneBot, version } : {}),
  };
  const overview = useQuery<WireDays>(host, 'days', filter, JSON.stringify(filter));
  // Every version of the bot in the range: the filter's choices and the Versions table.
  const versionsInput = oneBot ? { ...range, bot: oneBot } : undefined;
  const versions = useQuery<WireVersions>(
    host,
    'versions',
    versionsInput,
    versionsInput ? JSON.stringify(versionsInput) : '',
  );
  const bots = host.bots ?? overview.data?.bots ?? [];
  // A scope of several bots lists one at a time (ADR-0034, decision 3); totals sum the scope.
  // Versions are compared within one bot.
  const pickBot = view === 'versions' ? !oneBot : !bot && view !== 'overview' && !!host.bots?.[1];

  return (
    <div class="askdare-dashboard">
      <header class="ad-bar">
        <nav class="ad-tabs" aria-label="Dashboard views">
          {(
            [
              ['overview', 'Overview'],
              ['versions', 'Versions'],
              ['conversations', 'Conversations'],
              ['ratings', '👎 answers'],
            ] as const
          )
            .filter(([id]) => lists || id === 'overview' || id === 'versions')
            .map(([id, label]) => (
              <button
                key={id}
                type="button"
                aria-pressed={view === id && review === undefined}
                onClick={() => {
                  setView(id);
                  setReview(undefined);
                }}
              >
                {label}
              </button>
            ))}
        </nav>
        <div class="ad-filters">
          <label>
            Days{' '}
            <select value={days} onChange={(event) => setDays(Number(event.currentTarget.value))}>
              {RANGES.map((count) => (
                <option key={count} value={count}>
                  Last {count}
                </option>
              ))}
            </select>
          </label>
          <label>
            Bot{' '}
            <select
              value={bot}
              onChange={(event) => {
                setBot(event.currentTarget.value);
                setVersion('');
              }}
            >
              <option value="">All bots</option>
              {[...new Set([...bots, ...(bot ? [bot] : [])])].map((name) => (
                <option key={name} value={name}>
                  {name}
                </option>
              ))}
            </select>
          </label>
          {oneBot ? (
            <label>
              Version{' '}
              <select value={version} onChange={(event) => setVersion(event.currentTarget.value)}>
                <option value="">All versions</option>
                {[
                  ...new Set([
                    ...(versions.data?.versions.map((row) => row.version) ?? []),
                    ...(version ? [version] : []),
                  ]),
                ].map((name) => (
                  <option key={name} value={name}>
                    {name}
                  </option>
                ))}
              </select>
            </label>
          ) : null}
        </div>
      </header>
      {review !== undefined ? (
        <Review host={host} reference={review} onBack={() => setReview(undefined)} />
      ) : pickBot ? (
        <p class="ad-muted">
          {view === 'versions'
            ? 'Pick a bot to compare its prompt versions.'
            : `Pick a bot to list its ${view === 'ratings' ? 'answers' : 'conversations'}.`}
        </p>
      ) : view === 'overview' ? (
        <Overview state={overview} />
      ) : view === 'versions' ? (
        <Versions state={versions} />
      ) : view === 'conversations' ? (
        <Conversations host={host} filter={filter} onReview={setReview} />
      ) : (
        <Ratings host={host} filter={filter} onReview={setReview} />
      )}
    </div>
  );
}

function Status({ error }: { readonly error?: string | undefined }) {
  return error === undefined ? (
    <p class="ad-muted">Loading…</p>
  ) : (
    <p class="ad-error" role="alert">
      Couldn't load this ({error}).
    </p>
  );
}

/**
 * A wide table's box, scrolled sideways on a narrow screen: a named region a keyboard can focus,
 * so it can scroll it with the arrow keys (WCAG 2.1.1).
 */
function Scroll({ label, children }: { label: string; children: ComponentChildren }) {
  return (
    // biome-ignore lint/a11y/noNoninteractiveTabindex: a scrolled region must be focusable.
    <section class="ad-scroll" aria-label={label} tabIndex={0}>
      {children}
    </section>
  );
}

function Tile({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div class="ad-tile">
      <span class="ad-muted">{label}</span>
      <strong>{value}</strong>
      {hint ? <small class="ad-muted">{hint}</small> : null}
    </div>
  );
}

function Overview({ state }: { readonly state: { data?: WireDays; error?: string } }) {
  const data = state.data;
  if (!data) return <Status error={state.error} />;
  const { totals } = data;
  const perDay = daysBetween(data.from, data.to).map((day) => {
    const models = data.models.filter((row) => row.day === day);
    const bots = data.days.filter((row) => row.day === day);
    const sum = <T,>(rows: readonly T[], of: (row: T) => number) =>
      rows.reduce((t, r) => t + of(r), 0);
    const conversations = sum(bots, (r) => r.conversations);
    const handoffs = sum(bots, (r) => r.handoffs);
    return {
      day,
      turns: sum(models, (r) => r.turns),
      cost: sum(models, (r) => (r.cost ?? 0) + (r.webSearchCost ?? 0)),
      atLeast: models.some((r) => r.costAtLeast),
      unanswered: sum(models, (r) => r.unanswered),
      conversations,
      up: sum(bots, (r) => r.up),
      down: sum(bots, (r) => r.down),
      leads: sum(bots, (r) => r.leads),
      handoffs,
      resolution:
        conversations === 0 ? null : Math.min(1, Math.max(0, 1 - handoffs / conversations)),
    };
  });
  const maxCost = Math.max(...perDay.map((row) => row.cost), 0);
  const byModel = new Map<
    string,
    {
      bot: string;
      model: string;
      turns: number;
      tokens: WireTokens;
      cost: number | null;
      atLeast: boolean;
      webSearch: WireWebSearch;
    }
  >();
  for (const row of data.models) {
    const id = `${row.bot}\u0000${row.model}`;
    const into = byModel.get(id);
    if (into) {
      into.turns += row.turns;
      into.tokens = {
        input: into.tokens.input + row.tokens.input,
        cachedInput: into.tokens.cachedInput + row.tokens.cachedInput,
        cacheWrite: into.tokens.cacheWrite + row.tokens.cacheWrite,
        output: into.tokens.output + row.tokens.output,
      };
      into.cost = into.cost === null || row.cost === null ? null : into.cost + row.cost;
      into.atLeast ||= row.costAtLeast === true;
      into.webSearch = {
        calls: into.webSearch.calls + row.webSearchCalls,
        cost:
          into.webSearch.cost === null || row.webSearchCost === null
            ? null
            : into.webSearch.cost + row.webSearchCost,
      };
    } else {
      byModel.set(id, {
        bot: row.bot,
        model: row.model,
        turns: row.turns,
        tokens: row.tokens,
        cost: row.cost,
        atLeast: row.costAtLeast === true,
        webSearch: { calls: row.webSearchCalls, cost: row.webSearchCost },
      });
    }
  }
  const unpriced = [...totals.unpriced, ...(totals.webSearch.cost === null ? ['web search'] : [])];

  return (
    <section>
      <div class="ad-tiles">
        <Tile
          label="Cost"
          value={formatCost(totals.cost, totals.costAtLeast)}
          {...(unpriced.length > 0 ? { hint: `no price: ${unpriced.join(', ')}` } : {})}
        />
        {totals.webSearch.calls > 0 ? (
          <Tile
            label="Web search"
            value={formatCost(totals.webSearch.cost)}
            hint={`${formatInteger(totals.webSearch.calls)} searches`}
          />
        ) : null}
        <Tile label="New conversations" value={formatInteger(totals.conversations)} />
        <Tile
          label="Turns"
          value={formatInteger(totals.turns)}
          hint={`${formatInteger(totals.failed)} failed${
            totals.fallbackTurns > 0
              ? ` · ${formatInteger(totals.fallbackTurns)} moved to a fallback model`
              : ''
          }`}
        />
        <Tile
          label="Ratings"
          value={`👍 ${formatInteger(totals.up)} · 👎 ${formatInteger(totals.down)}`}
        />
        <Tile
          label="Unanswered questions"
          value={formatInteger(totals.unanswered)}
          hint="Heuristic: no sources, withheld or failed"
        />
        <Tile label="Leads" value={formatInteger(totals.leads)} />
        <Tile label="Handoffs" value={formatInteger(totals.handoffs)} />
        <Tile
          label="Resolution rate"
          value={formatRate(totals.resolution)}
          hint="New conversations without a handoff"
        />
      </div>

      <h2>By day</h2>
      <Scroll label="By day">
        <table>
          <thead>
            <tr>
              <th scope="col">Day</th>
              <th scope="col">Cost</th>
              <th scope="col">Conversations</th>
              <th scope="col">Turns</th>
              <th scope="col">👍</th>
              <th scope="col">👎</th>
              <th scope="col">Unanswered</th>
              <th scope="col">Leads</th>
              <th scope="col">Handoffs</th>
              <th scope="col">Resolution</th>
            </tr>
          </thead>
          <tbody>
            {perDay
              .slice()
              .reverse()
              .map((row) => (
                <tr key={row.day}>
                  <th scope="row">{row.day}</th>
                  <td>
                    <span class="ad-bar-cell">
                      <span
                        class="ad-bar-fill"
                        style={{ width: `${maxCost > 0 ? (row.cost / maxCost) * 100 : 0}%` }}
                      />
                      <span>{formatCost(row.cost, row.atLeast)}</span>
                    </span>
                  </td>
                  <td>{formatInteger(row.conversations)}</td>
                  <td>{formatInteger(row.turns)}</td>
                  <td>{formatInteger(row.up)}</td>
                  <td>{formatInteger(row.down)}</td>
                  <td>{formatInteger(row.unanswered)}</td>
                  <td>{formatInteger(row.leads)}</td>
                  <td>{formatInteger(row.handoffs)}</td>
                  <td>{formatRate(row.resolution)}</td>
                </tr>
              ))}
          </tbody>
        </table>
      </Scroll>

      <h2>By bot and model</h2>
      <Scroll label="By bot and model">
        <table>
          <thead>
            <tr>
              <th scope="col">Bot</th>
              <th scope="col">Model</th>
              <th scope="col">Turns</th>
              <th scope="col">Input tokens</th>
              <th scope="col">Cached</th>
              <th scope="col">Cache writes</th>
              <th scope="col">Output tokens</th>
              <th scope="col">Cost</th>
              <th scope="col">Web search</th>
            </tr>
          </thead>
          <tbody>
            {[...byModel.values()].map((row) => (
              <tr key={`${row.bot}\u0000${row.model}`}>
                <td>{row.bot}</td>
                <td>{row.model}</td>
                <td>{formatInteger(row.turns)}</td>
                <td>{formatInteger(row.tokens.input)}</td>
                <td>{formatInteger(row.tokens.cachedInput)}</td>
                <td>{formatInteger(row.tokens.cacheWrite)}</td>
                <td>{formatInteger(row.tokens.output)}</td>
                <td>{formatCost(row.cost, row.atLeast)}</td>
                <td>
                  <WebSearch search={row.webSearch} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </Scroll>
    </section>
  );
}

/** Web searches' fee with their count, or a dash without any. */
function WebSearch({ search }: { readonly search: WireWebSearch }) {
  if (search.calls === 0) return <>–</>;
  return (
    <>
      {formatCost(search.cost)} <small class="ad-muted">n={formatInteger(search.calls)}</small>
    </>
  );
}

/** A rate with the count it is a share of. */
function Rate({ rate }: { readonly rate: { rate: number | null; n: number } }) {
  return (
    <>
      {formatShare(rate.rate)} <small class="ad-muted">n={formatInteger(rate.n)}</small>
    </>
  );
}

/**
 * One bot's prompt versions side by side (ADR-0039, decision 4): numbers and their n, no verdicts.
 * How to read a difference is in the docs.
 */
function Versions({ state }: { readonly state: { data?: WireVersions; error?: string } }) {
  const data = state.data;
  if (!data) return <Status error={state.error} />;
  if (data.versions.length === 0) return <p class="ad-muted">No turns in this range.</p>;
  return (
    <section>
      <p class="ad-muted">
        Read each rate with its n, over days after the split last changed. Handoffs are a daily
        ratio.
      </p>
      <Scroll label="Versions">
        <table>
          <thead>
            <tr>
              <th scope="col">Version</th>
              <th scope="col">First day</th>
              <th scope="col">Conversations</th>
              <th scope="col">Turns</th>
              <th scope="col">Failed</th>
              <th scope="col">Cost</th>
              <th scope="col">Per conversation</th>
              <th scope="col">Web search</th>
              <th scope="col">👍</th>
              <th scope="col">👎</th>
              <th scope="col">👎 share</th>
              <th scope="col">Unanswered</th>
              <th scope="col">Handoff rate</th>
              <th scope="col">Leads / 100</th>
            </tr>
          </thead>
          <tbody>
            {data.versions.map((row) => (
              <tr key={row.version}>
                <th scope="row">{row.version}</th>
                <td>{row.firstDay ?? '–'}</td>
                <td>{formatInteger(row.conversations)}</td>
                <td>{formatInteger(row.turns)}</td>
                <td>{formatInteger(row.failed)}</td>
                <td>{row.turns === 0 ? '–' : formatCost(row.cost, row.costAtLeast)}</td>
                <td>
                  {row.costPerConversation === null
                    ? '–'
                    : formatCost(row.costPerConversation, row.costAtLeast)}
                </td>
                <td>
                  <WebSearch search={row.webSearch} />
                </td>
                <td>{formatInteger(row.up)}</td>
                <td>{formatInteger(row.down)}</td>
                <td>
                  <Rate rate={row.downShare} />
                </td>
                <td>
                  <Rate rate={row.unanswered} />
                </td>
                <td>
                  <Rate rate={row.handoffs} />
                </td>
                <td>{formatDecimal(row.leadsPer100)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </Scroll>
    </section>
  );
}

/** A list the store pages through: the first page loads with the filter, "More" appends. */
function usePaged<T>(host: DashboardHost, action: string, input: Record<string, unknown>) {
  const key = JSON.stringify(input);
  const first = useQuery<WirePage<T>>(host, action, input, key);
  const [more, setMore] = useState<{
    items: readonly T[];
    cursor?: string | undefined;
    key: string;
  }>();
  const [error, setError] = useState<string>();
  const current = more?.key === key ? more : undefined;
  const items = [...(first.data?.items ?? []), ...(current?.items ?? [])];
  const cursor = current ? current.cursor : first.data?.cursor;
  const loadMore = () =>
    host.call(action, { ...input, cursor }).then(
      (data) => {
        const page = data as WirePage<T>;
        setMore({ items: [...(current?.items ?? []), ...page.items], cursor: page.cursor, key });
      },
      (reason: unknown) => setError(reason instanceof Error ? reason.message : 'internal_error'),
    );
  return { loaded: first.data !== undefined, error: first.error ?? error, items, cursor, loadMore };
}

interface ListProps {
  readonly host: DashboardHost;
  readonly filter: Filter;
  readonly onReview: (ref: string) => void;
}

function Conversations({ host, filter, onReview }: ListProps) {
  const [order, setOrder] = useState<'tokens' | 'latest'>(remembered.order);
  remembered.order = order;
  const list = usePaged<WireConversation>(host, 'conversations', { ...filter, order });
  return (
    <section>
      <label>
        Order{' '}
        <select
          value={order}
          onChange={(event) => setOrder(event.currentTarget.value as 'tokens' | 'latest')}
        >
          <option value="tokens">Most expensive first</option>
          <option value="latest">Latest first</option>
        </select>
      </label>
      {!list.loaded ? (
        <Status error={list.error} />
      ) : list.items.length === 0 ? (
        <p class="ad-muted">No conversations started in this range.</p>
      ) : (
        <Scroll label="Conversations">
          <table>
            <thead>
              <tr>
                <th scope="col">Started</th>
                <th scope="col">Bot</th>
                <th scope="col">Turns</th>
                <th scope="col">Tokens</th>
                <th scope="col">Cost</th>
                <th scope="col">👍 / 👎</th>
                <th scope="col">
                  <span class="ad-hidden">Review</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {list.items.map((item) => (
                <tr key={item.ref}>
                  <td>{formatTime(item.firstAt)}</td>
                  <td>{item.bot}</td>
                  <td>{formatInteger(item.turns)}</td>
                  <td>{formatInteger(tokenSum(item.tokens))}</td>
                  <td>{item.cost === null ? 'no price' : `≈ ${formatCost(item.cost)}`}</td>
                  <td>
                    {formatInteger(item.up)} / {formatInteger(item.down)}
                  </td>
                  <td>
                    <ReviewButton host={host} item={item} onReview={onReview} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </Scroll>
      )}
      <More list={list} />
    </section>
  );
}

function ReviewButton({
  host,
  item,
  onReview,
}: {
  host: DashboardHost;
  item: { ref: string; transcript?: boolean };
  onReview: (ref: string) => void;
}) {
  if (item.transcript === false && !host.review) return null;
  // The console's own review, when it has one: answers rendered as the chat shows them, with
  // where a handoff or a form happened. This one is the fallback.
  return (
    <button
      type="button"
      onClick={() => (host.review ? host.review(item.ref) : onReview(item.ref))}
    >
      Review
    </button>
  );
}

function More({
  list,
}: {
  list: {
    cursor?: string | undefined;
    error?: string | undefined;
    loadMore: () => void;
    loaded: boolean;
  };
}) {
  return (
    <>
      {list.loaded && list.error ? <Status error={list.error} /> : null}
      {list.loaded && list.cursor ? (
        <button type="button" class="ad-more" onClick={list.loadMore}>
          More
        </button>
      ) : null}
    </>
  );
}

function Ratings({ host, filter, onReview }: ListProps) {
  const list = usePaged<WireRating>(host, 'ratings', { ...filter, rating: 'down' });
  return (
    <section>
      {!list.loaded ? (
        <Status error={list.error} />
      ) : list.items.length === 0 ? (
        <p class="ad-muted">No 👎 answers in this range.</p>
      ) : (
        <ul class="ad-list">
          {list.items.map((item) => (
            <li key={`${item.ref}${item.at}`}>
              <div class="ad-row">
                <span class="ad-muted">
                  {formatTime(item.at)} · {item.bot}
                </span>
                <ReviewButton host={host} item={item} onReview={onReview} />
              </div>
              <p class="ad-text">{item.comment ?? <span class="ad-muted">No comment</span>}</p>
            </li>
          ))}
        </ul>
      )}
      <More list={list} />
    </section>
  );
}

function Review({
  host,
  reference,
  onBack,
}: {
  host: DashboardHost;
  reference: string;
  onBack: () => void;
}) {
  const state = useQuery<WireTranscript>(host, 'transcript', { ref: reference }, reference);
  return (
    <section>
      <button type="button" onClick={onBack}>
        ← Back
      </button>
      {!state.data ? (
        <Status error={state.error} />
      ) : state.data.turns.length === 0 ? (
        <p class="ad-muted">
          No transcript is stored for this conversation.{' '}
          {host.review ? (
            <button type="button" onClick={() => host.review?.(reference)}>
              Open it from the conversation store
            </button>
          ) : null}
        </p>
      ) : (
        <ol class="ad-list">
          {state.data.turns.map((turn) => (
            <li key={turn.at}>
              <p class="ad-muted">{formatTime(turn.at)}</p>
              <p class="ad-text ad-visitor">
                {turn.input}
                {turn.attachments > 0 ? (
                  <small class="ad-muted"> ({turn.attachments} attached)</small>
                ) : null}
              </p>
              <p class="ad-text">
                {turn.answer ?? <span class="ad-muted">No answer ({turn.reason})</span>}
              </p>
              {turn.ai || turn.model ? (
                <p class="ad-muted">
                  {[turn.ai && 'AI-generated', turn.model].filter(Boolean).join(' · ')}
                </p>
              ) : null}
              {turn.check && turn.check !== 'allowed' ? (
                <p class="ad-muted">Output check: {turn.check}</p>
              ) : null}
              {turn.citations.length > 0 ? (
                <ul class="ad-sources">
                  {turn.citations.map((citation) => (
                    <li key={citation.index}>
                      [{citation.index}] {citation.title}
                      {citation.url ? <span class="ad-muted"> {citation.url}</span> : null}
                    </li>
                  ))}
                </ul>
              ) : null}
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
