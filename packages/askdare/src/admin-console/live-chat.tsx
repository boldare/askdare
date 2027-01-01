/** @jsxImportSource preact */
/**
 * An open live chat: its whole thread with older parts page by page, the reply field, End chat for
 * a waiting or live chat and Done for a missed one. A poll never moves the focus, and the thread
 * follows new messages only while the person is at its end.
 */
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { drafts } from './live-memory';
import type { LiveChat as Chat, LivePoll } from './live-poll';
import { LiveReply } from './live-reply';
import { request } from './live-request';
import { LiveThread } from './live-thread';
import type { Thread } from './thread';
import type { LiveChatState, LiveEntry, LiveMessage, SessionView } from './types';
import { describeError, ErrorNotice, Icon, Spinner } from './ui';

const STATE: Readonly<Record<LiveChatState, string>> = {
  waiting: 'Waiting for a person',
  live: 'In a live chat',
  missed: 'Missed: nobody joined in time',
  ended: 'Ended',
  deleted: 'Deleted',
};
/** Who answers a chat: someone without a name, as with the admin secret, isn't "nobody". */
export const answerer = (by: string | undefined, state: LiveChatState): string =>
  by ?? (state === 'live' ? 'Someone from the team' : 'Nobody yet');
/** How close to its end, in pixels, the thread counts as read to the end. */
const END_PX = 40;

function who(message: LiveMessage): string {
  if (message.role === 'user') return 'The visitor';
  return message.author === 'person' ? (message.name ?? 'Someone from the team') : 'The bot';
}

export function LiveChat(props: {
  readonly poll: LivePoll;
  readonly chat: Chat;
  readonly entry: LiveEntry | undefined;
  readonly session: SessionView;
  readonly Thread: typeof Thread;
  readonly onClose: () => void;
  /** Takes the chat off the list, with what to say about it. */
  readonly onDrop: (said: string) => void;
}) {
  const { poll, chat, entry } = props;
  const { state } = chat;
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [retry, setRetry] = useState(false);
  const [paging, setPaging] = useState(false);
  const [said, setSaid] = useState('');
  const heading = useRef<HTMLHeadingElement>(null);
  const scroller = useRef<HTMLElement>(null);
  const atEnd = useRef(true);
  /** The distance from the thread's end before older messages were added above. */
  const fromEnd = useRef<number | undefined>(undefined);
  /** Whether the chat was open for replies: an ended one keeps its draft in view. */
  const answerable = useRef(false);
  if (state === 'waiting' || state === 'live') answerable.current = true;

  useEffect(() => heading.current?.focus(), []);
  useEffect(() => {
    if (chat.added.length > 0) {
      setSaid(chat.added.map((message) => `${who(message)}: ${message.text}`).join('\n'));
    }
  }, [chat.added]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs each time the thread changes
  useLayoutEffect(() => {
    const element = scroller.current;
    if (!element) return;
    if (fromEnd.current !== undefined) {
      element.scrollTop = element.scrollHeight - fromEnd.current;
      fromEnd.current = undefined;
    } else if (atEnd.current) {
      element.scrollTop = element.scrollHeight;
    }
  }, [chat.messages]);
  // A taller reply field, a banner or a phone's keyboard makes the thread shorter: stay at its end.
  useEffect(() => {
    const element = scroller.current;
    if (!element) return;
    const observer = new ResizeObserver(() => {
      if (atEnd.current) element.scrollTop = element.scrollHeight;
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const act = async (action: 'live-end' | 'live-done'): Promise<void> => {
    setBusy(true);
    setError(undefined);
    setRetry(false);
    try {
      const { outcome } = await request<{ outcome: string }>(action, {
        reference: chat.reference,
        target: chat.target,
      });
      if (outcome === 'busy') {
        setError('The chat was busy, so it didn’t end.');
        setRetry(true);
      } else if (outcome === 'ended' || outcome === 'deleted') {
        poll.settle(outcome);
      } else if (outcome === 'open') {
        setError('Someone joined this chat, so it stays on the list.');
      } else {
        props.onDrop(
          outcome === 'done' ? 'Done. The chat is off the list.' : 'That chat is no longer listed.',
        );
      }
      poll.now();
    } catch (failure) {
      setError(describeError(failure));
    } finally {
      setBusy(false);
    }
  };

  const older = async (): Promise<void> => {
    if (!chat.before) return;
    setPaging(true);
    setError(undefined);
    try {
      const page = await request<{ messages: LiveMessage[]; before?: string }>('live-page', {
        reference: chat.reference,
        cursor: chat.before,
      });
      const element = scroller.current;
      if (element) fromEnd.current = element.scrollHeight - element.scrollTop;
      poll.prepend(page.messages, page.before);
    } catch (failure) {
      setError(describeError(failure));
    } finally {
      setPaging(false);
    }
  };

  return (
    <section class="ac-card ac-live-chat" aria-label={`Chat on ${chat.bot}`} data-state={state}>
      <div class="ac-card-head">
        <button
          type="button"
          class="ac-btn ac-ghost ac-small ac-live-back"
          onClick={() => {
            if (state === 'deleted') drafts.delete(chat.target);
            props.onClose();
          }}
        >
          <Icon name="back" />
          Back to the list
        </button>
        {(state === 'waiting' || state === 'live') && (
          <button
            type="button"
            class="ac-btn ac-ghost ac-small ac-danger-ghost"
            disabled={busy}
            onClick={() => void act('live-end')}
          >
            End chat
          </button>
        )}
        {state === 'missed' && (
          <button
            type="button"
            class="ac-btn ac-ghost ac-small"
            disabled={busy}
            onClick={() => void act('live-done')}
          >
            <Icon name="ok" />
            Done
          </button>
        )}
      </div>
      <div class="ac-live-head">
        <h2 ref={heading} tabIndex={-1}>
          Chat on {chat.bot}
        </h2>
        <p class="ac-muted">
          {STATE[state]}
          {entry && ` · ${answerer(entry.by, state)}`}
        </p>
      </div>
      <div role="status" class="ac-live-notices">
        {state === 'ended' && <p class="ac-notice">This chat ended. The bot is back.</p>}
        {state === 'deleted' && <p class="ac-notice">The visitor deleted this conversation.</p>}
        {state === 'missed' && (
          <p class="ac-notice">
            Nobody joined in time, and the visitor’s chat no longer looks for replies. Read the
            conversation, then mark it done.
          </p>
        )}
      </div>
      {error && (
        <ErrorNotice>
          {error}
          {retry && (
            <>
              {' '}
              <button
                type="button"
                class="ac-btn ac-ghost ac-small"
                disabled={busy}
                onClick={() => void act('live-end')}
              >
                Try again
              </button>
            </>
          )}
        </ErrorNotice>
      )}
      <section
        class="ac-chat-scroll ac-live-scroll"
        aria-label="Conversation"
        // biome-ignore lint/a11y/noNoninteractiveTabindex: a scrolling region takes the focus to scroll by keyboard
        tabIndex={0}
        ref={scroller}
        onScroll={(event) => {
          const element = event.currentTarget;
          atEnd.current = element.scrollHeight - element.scrollTop - element.clientHeight < END_PX;
        }}
      >
        {chat.before && (
          <button
            type="button"
            class="ac-btn ac-ghost ac-small ac-live-earlier"
            disabled={paging}
            onClick={() => void older()}
          >
            {paging ? <Spinner label="Loading…" /> : 'Load earlier messages'}
          </button>
        )}
        {!chat.loaded ? (
          <Spinner label="Loading the chat…" />
        ) : chat.messages.length > 0 ? (
          <LiveThread
            Thread={props.Thread}
            messages={chat.messages}
            label="Messages"
            times={props.session.times}
          />
        ) : (
          <p class="ac-muted">No messages to show.</p>
        )}
      </section>
      <p class="ac-sr" role="status">
        {said}
      </p>
      {state !== 'missed' && answerable.current && (
        <LiveReply poll={poll} chat={chat} entry={entry} session={props.session} />
      )}
    </section>
  );
}
