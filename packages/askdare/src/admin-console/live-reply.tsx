/** @jsxImportSource preact */
/**
 * The reply field of an open chat (ADR-0055, decisions 1 and 3). Enter sends, Shift+Enter breaks
 * the line. A reply that wasn't stored stays in the field with its ID, so sending the same text
 * again stores it once. The text is never cut: one over 4,000 characters is refused here.
 */
import { useEffect, useId, useRef, useState } from 'preact/hooks';
import { drafts, joined } from './live-memory';
import type { LiveChat, LivePoll } from './live-poll';
import { request } from './live-request';
import type { LiveEntry, SessionView } from './types';
import { describeError, ErrorNotice, formatNumber, Icon, Spinner } from './ui';

/** The longest reply, in UTF-16 code units, as the server counts them. */
const MAX = 4000;
/** From here on the field shows its count. */
const NEAR = 3500;

/** 16 random bytes as hex: `crypto.randomUUID` needs a secure context, and this doesn't. */
const replyId = (): string =>
  Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) =>
    byte.toString(16).padStart(2, '0'),
  ).join('');

export function LiveReply(props: {
  readonly poll: LivePoll;
  readonly chat: LiveChat;
  readonly entry: LiveEntry | undefined;
  readonly session: SessionView;
}) {
  const { poll, chat, entry } = props;
  const { target } = chat;
  const [text, setText] = useState(() => drafts.get(target)?.text ?? '');
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const field = useRef<HTMLTextAreaElement>(null);
  const confirm = useRef<HTMLButtonElement>(null);
  const id = useId();
  const closed = chat.state === 'ended' || chat.state === 'deleted';
  const length = text.trim().length;
  useEffect(() => {
    if (confirming) confirm.current?.focus();
  }, [confirming]);

  const edit = (value: string): void => {
    setText(value);
    drafts.set(target, { ...drafts.get(target), text: value });
  };

  const submit = async (confirmed: boolean): Promise<void> => {
    if (busy || closed) return;
    const reply = text.trim();
    if (!reply) {
      setError('Write a reply first.');
      return;
    }
    if (reply.length > MAX) {
      setError(
        `A reply can be at most ${formatNumber(MAX)} characters. This one has ${formatNumber(reply.length)}.`,
      );
      return;
    }
    // Someone else answers already: ask once, and never block a colleague who left.
    const own = entry?.by !== undefined && entry.by === props.session.live?.name;
    if (!confirmed && chat.state === 'live' && !own && !joined.has(target)) {
      setConfirming(true);
      return;
    }
    if (confirmed) joined.add(target);
    setConfirming(false);
    setError(undefined);
    setBusy(true);
    const saved = drafts.get(target);
    const replyAs = saved?.id && saved.sent === reply ? saved.id : replyId();
    drafts.set(target, { text, id: replyAs, sent: reply });
    try {
      const { outcome } = await request<{ outcome: 'stored' | 'busy' | 'ended' | 'deleted' }>(
        'live-reply',
        { reference: chat.reference, target, id: replyAs, text: reply },
      );
      if (outcome === 'stored') {
        joined.add(target);
        // What was typed while the reply was on its way is the next one, so it stays.
        const typed = drafts.get(target)?.text ?? text;
        if (typed === text) {
          drafts.delete(target);
          setText('');
        } else {
          drafts.set(target, { text: typed });
        }
      } else if (outcome === 'busy') {
        setError('The chat was busy, so your reply wasn’t sent. Send it again.');
      } else {
        poll.settle(outcome);
      }
      poll.now();
    } catch (failure) {
      setError(describeError(failure));
    } finally {
      setBusy(false);
    }
  };

  const hint = `${id}-hint`;
  return (
    <form
      class="ac-composer ac-live-reply"
      onSubmit={(event) => {
        event.preventDefault();
        void submit(false);
      }}
    >
      {confirming && (
        <div class="ac-live-confirm">
          <p id={`${id}-who`}>
            {entry?.by ?? 'Someone from the team'} is already answering this chat. Send your reply
            too?
          </p>
          <div class="ac-dialog-actions">
            <button
              type="button"
              class="ac-btn ac-ghost ac-small"
              onClick={() => {
                setConfirming(false);
                field.current?.focus();
              }}
            >
              Cancel
            </button>
            <button
              ref={confirm}
              type="button"
              class="ac-btn ac-primary ac-small"
              aria-describedby={`${id}-who`}
              onClick={() => void submit(true)}
            >
              Send anyway
            </button>
          </div>
        </div>
      )}
      {error && <ErrorNotice>{error}</ErrorNotice>}
      <div class="ac-live-field">
        <label class="ac-sr" for={id}>
          Reply to the visitor
        </label>
        <textarea
          id={id}
          ref={field}
          rows={2}
          value={text}
          readOnly={closed}
          placeholder={closed ? undefined : 'Write to the visitor…'}
          aria-describedby={hint}
          aria-invalid={length > MAX ? true : undefined}
          onInput={(event) => edit(event.currentTarget.value)}
          onKeyDown={(event) => {
            // Enter while an input method composes picks its text, and sends nothing.
            if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
              event.preventDefault();
              void submit(false);
            }
          }}
        />
        <button type="submit" class="ac-btn ac-primary" disabled={busy || closed}>
          {busy ? (
            <Spinner label="Sending…" />
          ) : (
            <>
              Send
              <Icon name="send" />
            </>
          )}
        </button>
      </div>
      <p id={hint} class="ac-hint">
        {length >= NEAR ? `${formatNumber(length)} of ${formatNumber(MAX)} characters. ` : ''}
        Enter sends, Shift+Enter adds a line.
      </p>
    </form>
  );
}
