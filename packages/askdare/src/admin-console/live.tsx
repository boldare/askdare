/** @jsxImportSource preact */
/**
 * The Live view (ADR-0055, decisions 3 to 7), a chunk the page loads at sign-in for a user who may
 * answer: the list of live chats and the open chat, or Settings in their place (ADR-0057).
 * `startLive` runs taking chats, renewal and alerts beside it, whatever view shows. Of the page's
 * modules it imports only `api` and `ui`, which the other chunks share. The poll and `Thread` come
 * through its props.
 */
import { useEffect, useRef, useState } from 'preact/hooks';
import { alertsState, startAlerts, turnOnAlerts, whenAlerts } from './live-alerts';
import { answerer, LiveChat } from './live-chat';
import { clockOffset, formatMinutes, formatTime, since } from './live-clock';
import { deskState, dismissAway, setTaking, startDesk, whenDesk } from './live-desk';
import { dropKey, dropped, forgetAll, next } from './live-memory';
import type { LivePoll } from './live-poll';
import { startRenewal } from './live-renewal';
import type { Thread } from './thread';
import type { LiveEntry, SessionView } from './types';
import { Empty, Icon, Lazy, lazyView, Spinner } from './ui';

/** Settings (ADR-0057, decision 2), from a chunk of its own loaded the first time they open. */
const settingsPart = lazyView<Record<string, never>>(() =>
  import('./live-settings').then((module) => module.LiveSettings),
);

// The review loads Join chat from this chunk (ADR-0055, decision 8).
export { LiveJoin, type LiveJoinProps } from './live-join';

export interface LiveStart {
  readonly poll: LivePoll;
  readonly session: SessionView;
  /** The page's clock when the sign-in answer arrived. */
  readonly startedAt: number;
  /** Shows the Live view, for a notification's click. */
  readonly show: () => void;
}

export interface LiveProps {
  readonly poll: LivePoll;
  readonly session: SessionView;
  readonly startedAt: number;
  readonly Thread: typeof Thread;
}

const STATE: Readonly<Record<LiveEntry['state'], string>> = {
  waiting: 'Waiting',
  live: 'Live',
  missed: 'Missed',
};
const MINUTE = 60_000;
/** The warning before the session's end starts this long before it. */
const WARN_MS = 10 * MINUTE;

/** Taking chats, renewal and alerts. The stop sends nothing when `quiet`. */
export function startLive(start: LiveStart): (quiet: boolean) => void {
  const { poll, session } = start;
  const endsAt = session.live?.endsAt;
  const stops = [
    startDesk(),
    startAlerts(poll, start.show),
    ...(endsAt === undefined ? [] : [startRenewal(session.expiresAt, endsAt, start.startedAt)]),
  ];
  return (quiet) => {
    for (const stop of stops) stop(quiet);
    forgetAll();
  };
}

/** Draws again each time `subscribe`'s source changes. */
function useChanges(subscribe: (listener: () => void) => () => void): void {
  const [, setTick] = useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: once per showing
  useEffect(() => subscribe(() => setTick((tick) => tick + 1)), []);
}

/** How long ago the visitor asked, on the page's clock. */
function Asked(props: { readonly at: number; readonly offset: number; readonly now: number }) {
  const waited = since(props.at, props.offset, props.now);
  return (
    <time dateTime={`PT${Math.floor(waited / MINUTE)}M`}>
      {waited < MINUTE ? 'just now' : `${formatMinutes(waited)} ago`}
    </time>
  );
}

export function Live(props: LiveProps) {
  const { poll, session } = props;
  useChanges(poll.subscribe);
  useChanges(whenDesk);
  useChanges(whenAlerts);
  const [said, setSaid] = useState<string>();
  const saidNotice = useRef<HTMLParagraphElement>(null);
  const list = useRef<HTMLUListElement>(null);
  /** The chat that was open, so that its row gets the focus back. */
  const closed = useRef<string | undefined>(undefined);
  // Settings take the place of the list and the open chat, which come back as they were when
  // Settings close. Their unsaved edits are dropped (ADR-0057: no drafts).
  const [settings, setSettings] = useState(false);
  const toggle = useRef<HTMLButtonElement>(null);
  const shown = useRef(false);
  useEffect(() => {
    // After the open chat's own focus on its heading, which runs first.
    if (shown.current && !settings) toggle.current?.focus();
    shown.current = settings;
  }, [settings]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: once per showing
  useEffect(() => {
    poll.show(true);
    // Said once the view is there, so that its live region reads it.
    if (next.said) setSaid(next.said);
    next.said = undefined;
    return () => poll.show(false);
  }, []);
  useEffect(() => {
    if (said) saidNotice.current?.focus();
  }, [said]);
  const open = poll.chat();
  useEffect(() => {
    const target = closed.current;
    if (open || target === undefined) return;
    closed.current = undefined;
    for (const row of list.current?.querySelectorAll('button') ?? []) {
      if (row.dataset['target'] === target) row.focus();
    }
  }, [open]);

  const offset = clockOffset(session.expiresAt, props.startedAt);
  const now = Date.now();
  const all = poll.chats();
  const entry = open && all?.find((chat) => chat.target === open.target);
  const chats = all?.filter(
    (chat) =>
      !dropped.has(dropKey(chat)) && !(open?.state === 'deleted' && chat.target === open.target),
  );
  const desk = deskState();
  const alerts = alertsState();
  const endsAt = session.live?.endsAt;
  const end = endsAt === undefined ? undefined : endsAt * 1000 + offset;
  const close = (): void => {
    if (open?.state === 'deleted' && entry) dropped.add(dropKey(entry));
    closed.current = open?.target;
    poll.open(undefined);
  };

  return (
    <div class="ac-live-view">
      <div class="ac-live-tools">
        <button
          type="button"
          role="switch"
          class="ac-switch"
          aria-checked={desk.taking}
          onClick={() => setTaking(!desk.taking)}
        >
          <span class="ac-switch-track" />
          Taking chats
        </button>
        <button type="button" class="ac-btn ac-ghost ac-small" onClick={turnOnAlerts}>
          {alerts === 'off'
            ? 'Turn on alerts'
            : alerts === 'on'
              ? 'Alerts on'
              : 'Alerts on, notifications blocked'}
        </button>
        {session.live?.settings && (
          <button
            ref={toggle}
            type="button"
            class="ac-btn ac-ghost ac-small"
            aria-pressed={settings}
            onClick={() => setSettings(!settings)}
          >
            <Icon name="sliders" />
            Settings
          </button>
        )}
      </div>
      <p class="ac-hint ac-live-hint">
        Taking chats tells askdare that you’re here to answer. It lapses three minutes after this
        tab stops answering. Alerts play a short tone for each new chat and, where the browser
        allows it, show a notification while this tab is hidden.
      </p>
      <div role="status" class="ac-live-notices">
        {end !== undefined && now >= end - WARN_MS && (
          <p class="ac-notice ac-live-warn">
            Your session ends at {formatTime(end)}. Signing in again reloads the page, and drafts
            are lost.
          </p>
        )}
        {poll.failed() && <p class="ac-notice ac-live-warn">Can’t reach the server. Retrying…</p>}
        {desk.away !== undefined && (
          <p class="ac-notice ac-live-warn">
            <span>
              This tab was away for {desk.away} minute{desk.away === 1 ? '' : 's'}. Visitors weren’t
              offered a person in that time.
            </span>
            <button type="button" class="ac-btn ac-ghost ac-small" onClick={dismissAway}>
              Dismiss
            </button>
          </p>
        )}
        {desk.failed && (
          <p class="ac-notice ac-live-warn">
            Couldn’t tell the server that you’re taking chats. Trying again in a minute.
          </p>
        )}
        {said && (
          <p ref={saidNotice} tabIndex={-1} class="ac-notice">
            {said}
          </p>
        )}
      </div>
      {settings ? (
        // No `.ac-live` meanwhile: the open chat's layout would hide the tools on a phone.
        <Lazy view={settingsPart} props={{}} />
      ) : (
        <div class={`ac-live${open ? ' ac-live-open' : ''}`}>
          <div class="ac-live-side">
            {!chats ? (
              <Spinner label="Loading live chats…" />
            ) : chats.length === 0 ? (
              <Empty title="Nobody is waiting" icon="person">
                <p class="ac-muted">
                  A chat shows here when a visitor of {session.live?.bots.join(', ')} asks for a
                  person.
                </p>
              </Empty>
            ) : (
              <ul ref={list} class="ac-live-list" aria-label="Live chats">
                {chats.map((chat) => (
                  <li key={chat.target}>
                    <button
                      type="button"
                      class="ac-live-row"
                      data-target={chat.target}
                      aria-current={chat.target === open?.target ? 'true' : undefined}
                      onClick={() => {
                        setSaid(undefined);
                        if (chat.target !== open?.target) poll.open(chat.target);
                      }}
                    >
                      <span class="ac-live-row-top">
                        <span class="ac-chip">{chat.bot}</span>
                        <span class={`ac-live-state ac-live-${chat.state}`}>
                          {STATE[chat.state]}
                        </span>
                      </span>
                      <span class="ac-live-row-meta">
                        Asked <Asked at={chat.openedAt} offset={offset} now={now} /> ·{' '}
                        {answerer(chat.by, chat.state)}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
          {open && (
            <LiveChat
              key={open.target}
              poll={poll}
              chat={open}
              entry={entry}
              session={session}
              Thread={props.Thread}
              onClose={close}
              onDrop={(text) => {
                if (entry) dropped.add(dropKey(entry));
                poll.open(undefined);
                setSaid(text);
              }}
            />
          )}
        </div>
      )}
    </div>
  );
}
