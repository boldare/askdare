/** @jsxImportSource preact */
/**
 * The admin store's conversations and a review of one (ADR-0032, decisions 5 and 8). The list
 * holds sealed references, never conversation IDs; the review reads by reference, and an owner
 * deletes by reference from it (ADR-0034, decision 2).
 */
import { useEffect, useRef, useState } from 'preact/hooks';
import type { ResolvedTimes } from '../times/options';
import { call } from './api';
import type { DraftSource } from './draft-dialog';
import { type Message, Thread } from './thread';
import type { Citation, LiveEntry, Markers } from './types';
import {
  describeError,
  Empty,
  ErrorNotice,
  formatDate,
  formatNumber,
  Icon,
  Lazy,
  lazyView,
  Spinner,
} from './ui';

/** The draft of a test case, from a chunk of its own: loaded when a reviewer first opens one. */
const draftDialog = lazyView(() => import('./draft-dialog').then((module) => module.DraftDialog));
/** Join chat's field, from the Live view's chunk, which a user who may answer already loaded. */
const liveJoin = lazyView(() => import('./live').then((module) => module.LiveJoin));

interface Summary {
  readonly reference: string;
  readonly bot: string;
  /** The prompt version of its first turn (ADR-0039); absent from a store from before 0.8. */
  readonly version?: string | undefined;
  readonly firstAt: number;
  readonly lastAt: number;
  readonly turns: number;
  readonly usage: { readonly inputTokens: number; readonly outputTokens: number };
  readonly up: number;
  readonly down: number;
}
interface TranscriptTurn extends Markers {
  readonly version?: string | undefined;
  readonly input: string;
  readonly answer?: string | undefined;
  readonly at: number;
  readonly attachments?: number | undefined;
  readonly citations?: readonly Citation[] | undefined;
  readonly check?: string | undefined;
  /** The model that answered, when the store's daily totals name one (ADR-0045). */
  readonly model?: string | undefined;
  readonly reason?: string | undefined;
  readonly rated?: 'down' | undefined;
  readonly comment?: string | undefined;
  /** A live chat's messages after this answer: the team's, and the visitor's to them (ADR-0044). */
  readonly live?: readonly ((
    | { readonly author: 'person'; readonly text: string; readonly name?: string | undefined }
    | { readonly author: 'visitor'; readonly text: string }
  ) & { readonly at?: number | undefined })[];
}
interface Review {
  /** `console` for the playground's conversations, whose handoffs were never delivered. */
  readonly source?: 'chat' | 'console' | undefined;
  readonly bot?: string | undefined;
  readonly transcript?: readonly TranscriptTurn[];
  readonly messages?: readonly (Markers & {
    readonly role: 'user' | 'assistant';
    readonly text: string;
    readonly at?: number | undefined;
    readonly attachments?: number;
    readonly citations?: readonly Citation[];
    readonly rated?: 'down' | undefined;
    readonly comment?: string | undefined;
  })[];
  /** The visitor was signed in; said only for a conversation with a 👎 answer. */
  readonly signedIn?: boolean | undefined;
  /** A colleague may join the conversation though nobody asked (ADR-0055, decision 8). */
  readonly join?: true | undefined;
}
interface Filters {
  /** `''` for every bot, where the scope allows it. */
  readonly bot: string;
  readonly order: 'latest' | 'tokens';
  readonly rated: '' | 'down';
  readonly source: 'chat' | 'console' | 'all';
}

const NOTE: Readonly<Record<string, string>> = {
  replaced: 'The output check replaced this answer.',
  withheld: 'The output check withheld this answer.',
  max_steps: 'The answer stopped at the step limit.',
  max_output_tokens: 'The answer stopped at the output token limit.',
  timeout: 'The answer timed out.',
  content_filter: 'The provider’s content filter stopped the answer.',
  aborted: 'The visitor stopped the answer.',
};

/** A review as one thread, from transcript records or the conversation store's history. */
function threadOf(review: Review): Message[] {
  if (review.transcript?.length) {
    return review.transcript.flatMap((turn): Message[] => [
      { role: 'user', text: turn.input, at: turn.at, attachments: turn.attachments },
      {
        role: 'assistant',
        text: turn.answer ?? '',
        // A record has one time for its turn.
        at: turn.at,
        // Redacted answers too (ADR-0045); a withheld one has no text.
        ai: Boolean(turn.answer),
        model: turn.model,
        citations: turn.citations,
        handoff: turn.handoff,
        forms: turn.forms,
        rated: turn.rated,
        comment: turn.comment,
        note:
          (turn.check && NOTE[turn.check]) ??
          (turn.reason && NOTE[turn.reason]) ??
          (turn.answer === undefined ? 'No answer was stored.' : undefined),
      },
      ...(turn.live ?? []).map(
        (message): Message =>
          message.author === 'visitor'
            ? { role: 'user', text: message.text, author: 'visitor', at: message.at }
            : {
                role: 'assistant',
                text: message.text,
                author: 'person',
                name: message.name,
                at: message.at,
              },
      ),
    ]);
  }
  return (review.messages ?? []).map((message) => ({ ...message }));
}

/**
 * Asks before an owner deletes a conversation, saying what goes and that it can't be undone. A
 * native modal dialog: it keeps focus inside, Escape cancels, and focus returns to the button.
 */
function DeleteDialog(props: {
  readonly reference: string;
  readonly open: boolean;
  readonly onCancel: () => void;
  readonly onDeleted: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  useEffect(() => {
    const element = dialog.current;
    if (!element) return;
    if (props.open && !element.open) {
      setError(undefined);
      element.showModal();
    } else if (!props.open && element.open) {
      element.close();
    }
  }, [props.open]);
  const confirm = (): void => {
    setBusy(true);
    setError(undefined);
    call('delete-conversation', { conversation: props.reference })
      .then(
        () => props.onDeleted(),
        (failure: unknown) => setError(describeError(failure)),
      )
      .finally(() => setBusy(false));
  };
  return (
    <dialog
      ref={dialog}
      class="ac-dialog"
      aria-labelledby="ac-delete-title"
      aria-describedby="ac-delete-what"
      onCancel={(event) => {
        // Escape while the delete is on its way leaves the dialog up, to show how it ended.
        event.preventDefault();
        if (!busy) props.onCancel();
      }}
      // The browser may still close it on its own (a second Escape without a click between):
      // the review's state follows, so Delete opens it again.
      onClose={() => {
        if (props.open) props.onCancel();
      }}
    >
      <h2 id="ac-delete-title">Delete this conversation?</h2>
      <div id="ac-delete-what">
        <p>This can’t be undone. It deletes, for good:</p>
        <ul>
          <li>the conversation, with everything the visitor and the bot wrote in it;</li>
          <li>its ratings and its stored transcript;</li>
          <li>the files the visitor attached.</li>
        </ul>
        <p class="ac-muted">The daily totals keep counting it: they hold no visitor and no text.</p>
      </div>
      {error && <ErrorNotice>{error}</ErrorNotice>}
      <div class="ac-dialog-actions">
        <button type="button" class="ac-btn ac-ghost" onClick={props.onCancel} disabled={busy}>
          Cancel
        </button>
        <button type="button" class="ac-btn ac-danger" onClick={confirm} disabled={busy}>
          {busy ? <Spinner label="Deleting…" /> : 'Delete conversation'}
        </button>
      </div>
    </dialog>
  );
}

function ReviewPane(props: {
  readonly reference: string;
  readonly summary: Summary | undefined;
  readonly onClose: () => void;
  /** Set for an `owner`: the review offers to delete the conversation. */
  readonly onDeleted?: (() => void) | undefined;
  /** Each bot's language, for drafts: a `reviewer` and up may draft a test case from a 👎. */
  readonly languages?: Readonly<Record<string, string>> | undefined;
  readonly times?: ResolvedTimes | undefined;
  /** Shows the Live view, with the chat a review joined. Set for a user who may answer. */
  readonly onLive?: ((chat?: LiveEntry) => void) | undefined;
}) {
  const [review, setReview] = useState<Review>();
  /** The 👎 answer a draft is open for, by its place in the thread. */
  const [drafting, setDrafting] = useState<number>();
  const [error, setError] = useState<string>();
  const [confirming, setConfirming] = useState(false);
  const [joining, setJoining] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const deleteButton = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    let live = true;
    setReview(undefined);
    setError(undefined);
    setConfirming(false);
    setDrafting(undefined);
    setJoining(false);
    heading.current?.focus();
    call<Review>('conversation', { conversation: props.reference }).then(
      (data) => live && setReview(data),
      (failure: unknown) => live && setError(describeError(failure)),
    );
    return () => {
      live = false;
    };
  }, [props.reference]);
  const messages = review ? threadOf(review) : [];
  const { summary, languages } = props;
  const bot = review?.bot ?? summary?.bot;
  const draftFrom = (index: number): DraftSource | undefined => {
    const answer = messages[index];
    if (!languages || !bot || !answer) return undefined;
    const language = languages[bot];
    const known = language !== undefined && language !== 'auto';
    return {
      bot,
      language: known ? language : 'en',
      guessedLanguage: !known,
      // What the visitor wrote to a person never reached the bot.
      turns: messages
        .slice(0, index)
        .filter((message) => message.role === 'user' && message.author !== 'visitor')
        .map((message) => ({ text: message.text, attachments: message.attachments })),
      answer: answer.text,
      comment: answer.comment,
      signedIn: review?.signedIn === true,
    };
  };
  const draft = drafting === undefined ? undefined : draftFrom(drafting);
  const title = summary ? `Conversation with ${summary.bot}` : 'Conversation';
  // Which prompt version answered (ADR-0039): the list's, else the first stored turn's. An unnamed
  // one, `default`, goes unsaid, as in the list.
  const answered = summary?.version ?? review?.transcript?.[0]?.version;
  const version = answered === 'default' ? undefined : answered;
  return (
    // Named with aria-label, not aria-labelledby to its heading: Firefox crashes on an element
    // labelled by a heading inside it (seen with axe in CI, Playwright 1.65).
    <section class="ac-card ac-review" aria-label={title}>
      <div class="ac-card-head">
        <button type="button" class="ac-btn ac-ghost ac-small" onClick={props.onClose}>
          <Icon name="back" />
          All conversations
        </button>
        {review?.join && props.onLive && !joining && (
          <button type="button" class="ac-btn ac-ghost ac-small" onClick={() => setJoining(true)}>
            <Icon name="person" />
            Join chat
          </button>
        )}
        {props.onDeleted && (
          <button
            ref={deleteButton}
            type="button"
            class="ac-btn ac-ghost ac-small ac-danger-ghost"
            onClick={() => setConfirming(true)}
          >
            <Icon name="trash" />
            Delete
          </button>
        )}
      </div>
      <h2 ref={heading} tabIndex={-1}>
        {title}
      </h2>
      {summary && (
        <p class="ac-muted">
          Started {formatDate(summary.firstAt)} · {formatNumber(summary.turns)} turn
          {summary.turns === 1 ? '' : 's'} ·{' '}
          {formatNumber(summary.usage.inputTokens + summary.usage.outputTokens)} tokens
          {version && ` · Version ${version}`}
        </p>
      )}
      {!summary && version && <p class="ac-muted">Version {version}</p>}
      {error && <ErrorNotice>{error}</ErrorNotice>}
      {!review && !error && <Spinner label="Loading the conversation…" />}
      {review &&
        (messages.length > 0 ? (
          <Thread
            label="Transcript"
            messages={messages}
            fromConsole={review.source === 'console'}
            onDraft={languages && bot ? setDrafting : undefined}
            times={props.times}
          />
        ) : (
          <Empty title="Nothing is stored for this conversation" icon="inbox">
            <p class="ac-muted">
              Its text was never kept (admin.transcripts is off) and the conversation store no
              longer has it.
            </p>
          </Empty>
        ))}
      {joining && props.onLive && (
        <Lazy view={liveJoin} props={{ reference: props.reference, onLive: props.onLive }} />
      )}
      {draft && (
        <Lazy view={draftDialog} props={{ source: draft, onClose: () => setDrafting(undefined) }} />
      )}
      {props.onDeleted && (
        <DeleteDialog
          reference={props.reference}
          open={confirming}
          onCancel={() => {
            setConfirming(false);
            deleteButton.current?.focus();
          }}
          onDeleted={props.onDeleted}
        />
      )}
    </section>
  );
}

export function Conversations(props: {
  readonly retentionDays: number;
  /** The bots in scope, or every configured bot. */
  readonly bots: readonly string[];
  /** A scope of several bots lists one at a time (ADR-0034, decision 3): no "every bot". */
  readonly scoped: boolean;
  /** A review the dashboard asked for. */
  readonly reviewing?: string | undefined;
  /** An `owner` may delete a conversation from its review (ADR-0034, decision 2). */
  readonly canDelete?: boolean | undefined;
  /** Each bot's language: with it, a 👎 answer offers a draft test case (ADR-0035, decision 2). */
  readonly languages?: Readonly<Record<string, string>> | undefined;
  /** Where and how a review shows message times (`admin.console.times`). */
  readonly times?: ResolvedTimes | undefined;
  /** Shows the Live view, with the chat a review joined (ADR-0055, decision 8). */
  readonly onLive?: ((chat?: LiveEntry) => void) | undefined;
}) {
  const [filters, setFilters] = useState<Filters>({
    bot: props.scoped ? (props.bots[0] ?? '') : '',
    order: 'latest',
    rated: '',
    source: 'chat',
  });
  const [items, setItems] = useState<readonly Summary[]>();
  const [cursor, setCursor] = useState<string>();
  const [error, setError] = useState<string>();
  const [loadingMore, setLoadingMore] = useState(false);
  const [open, setOpen] = useState<string | undefined>(props.reviewing);
  /** Said once a conversation is deleted, where focus then lands. */
  const [deleted, setDeleted] = useState(false);
  const deletedNotice = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (deleted) deletedNotice.current?.focus();
  }, [deleted]);
  const review = (reference: string | undefined): void => {
    setDeleted(false);
    setOpen(reference);
  };
  const query = {
    ...(filters.bot ? { bot: filters.bot } : {}),
    order: filters.order,
    source: filters.source,
    ...(filters.rated ? { rated: filters.rated } : {}),
  };
  // biome-ignore lint/correctness/useExhaustiveDependencies: `query` is derived from `filters`
  useEffect(() => {
    let live = true;
    setItems(undefined);
    setError(undefined);
    setDeleted(false);
    call<{ items: Summary[]; cursor?: string }>('conversations', query).then(
      (page) => {
        if (!live) return;
        setItems(page.items);
        setCursor(page.cursor);
      },
      (failure: unknown) => live && setError(describeError(failure)),
    );
    return () => {
      live = false;
    };
  }, [filters]);
  useEffect(() => {
    if (!props.reviewing) return;
    setDeleted(false);
    setOpen(props.reviewing);
  }, [props.reviewing]);

  // The filters now, for a page that comes back after they changed.
  const latest = useRef(filters);
  latest.current = filters;
  const more = (): void => {
    if (!cursor) return;
    const asked = filters;
    setLoadingMore(true);
    call<{ items: Summary[]; cursor?: string }>('conversations', { ...query, cursor })
      .then((page) => {
        // A page of the list before the filters changed doesn't belong to this one.
        if (latest.current !== asked) return;
        setItems((current) => [...(current ?? []), ...page.items]);
        setCursor(page.cursor);
      })
      .catch((failure: unknown) => latest.current === asked && setError(describeError(failure)))
      .finally(() => setLoadingMore(false));
  };

  const select =
    <K extends keyof Filters>(key: K) =>
    (event: Event): void =>
      setFilters({ ...filters, [key]: (event.currentTarget as HTMLSelectElement).value });

  return (
    <div class={`ac-conversations${open ? ' ac-reviewing' : ''}`}>
      <div class="ac-list-pane">
        <div class="ac-toolbar">
          {props.bots.length > 1 && (
            <label class="ac-field ac-inline">
              <span>Bot</span>
              <select value={filters.bot} onChange={select('bot')}>
                {!props.scoped && <option value="">All</option>}
                {props.bots.map((bot) => (
                  <option key={bot} value={bot}>
                    {bot}
                  </option>
                ))}
              </select>
            </label>
          )}
          <label class="ac-field ac-inline">
            <span>From</span>
            <select value={filters.source} onChange={select('source')}>
              <option value="chat">Visitors</option>
              <option value="console">The playground</option>
              <option value="all">Both</option>
            </select>
          </label>
          <label class="ac-field ac-inline">
            <span>Show</span>
            <select value={filters.rated} onChange={select('rated')}>
              <option value="">All</option>
              <option value="down">Rated 👎</option>
            </select>
          </label>
          <label class="ac-field ac-inline">
            <span>Order</span>
            <select value={filters.order} onChange={select('order')}>
              <option value="latest">Latest first</option>
              <option value="tokens">Most tokens first</option>
            </select>
          </label>
        </div>
        {error && <ErrorNotice>{error}</ErrorNotice>}
        <div role="status">
          {deleted && (
            <p ref={deletedNotice} tabIndex={-1} class="ac-notice">
              <Icon name="ok" />
              The conversation was deleted, with its records and files.
            </p>
          )}
        </div>
        {!items && !error && <Spinner label="Loading conversations…" />}
        {items?.length === 0 && !cursor && (
          <Empty title="No conversations here yet" icon="inbox">
            <p class="ac-muted">
              Conversations of the last {props.retentionDays} days show here once visitors chat.
            </p>
          </Empty>
        )}
        {items && items.length > 0 && (
          <div class="ac-card ac-table-card">
            <table class="ac-table">
              <caption class="ac-sr">Conversations</caption>
              <thead>
                <tr>
                  <th scope="col">Last message</th>
                  <th scope="col">Bot</th>
                  <th scope="col" class="ac-right">
                    Turns
                  </th>
                  <th scope="col" class="ac-right">
                    Tokens
                  </th>
                  <th scope="col" class="ac-right">
                    Ratings
                  </th>
                  <th scope="col">
                    <span class="ac-sr">Review</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {items.map((item) => (
                  <tr
                    key={item.reference}
                    class={item.reference === open ? 'ac-current' : undefined}
                  >
                    <td>{formatDate(item.lastAt)}</td>
                    <td>
                      <span class="ac-chip">{item.bot}</span>
                      {item.version && item.version !== 'default' && (
                        <span class="ac-chip">{item.version}</span>
                      )}
                    </td>
                    <td class="ac-right ac-num">{formatNumber(item.turns)}</td>
                    <td class="ac-right ac-num">
                      {formatNumber(item.usage.inputTokens + item.usage.outputTokens)}
                    </td>
                    <td class="ac-right ac-num">
                      👍 {item.up} · 👎 {item.down}
                    </td>
                    <td class="ac-right">
                      <button
                        type="button"
                        class="ac-btn ac-ghost ac-small"
                        aria-current={item.reference === open ? 'true' : undefined}
                        onClick={() => review(item.reference)}
                      >
                        Review
                        <span class="ac-sr"> the conversation of {formatDate(item.lastAt)}</span>
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {cursor && items && (
          <button type="button" class="ac-btn ac-ghost" onClick={more} disabled={loadingMore}>
            {loadingMore ? (
              <Spinner label="Loading…" />
            ) : (
              <>
                <Icon name="down" />
                Load more
              </>
            )}
          </button>
        )}
      </div>
      {open && (
        <ReviewPane
          reference={open}
          summary={items?.find((item) => item.reference === open)}
          onClose={() => review(undefined)}
          languages={props.languages}
          times={props.times}
          onLive={props.onLive}
          onDeleted={
            props.canDelete
              ? () => {
                  const gone = open;
                  setItems((current) => current?.filter((item) => item.reference !== gone));
                  setOpen(undefined);
                  setDeleted(true);
                }
              : undefined
          }
        />
      )}
    </div>
  );
}
