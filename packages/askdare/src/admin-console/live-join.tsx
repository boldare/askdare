/** @jsxImportSource preact */
/**
 * Joining a conversation nobody asked about, from its review (ADR-0055, decision 8): the field for
 * the colleague's first message, which opens the chat. While the bot is answering, the server
 * answers `busy`, and the message goes again with the same ID every 3 seconds, for up to 3
 * minutes. It keeps its ID while its text stays the same, so a resend stores it once.
 */
import { useEffect, useId, useRef, useState } from 'preact/hooks';
import { joined, next } from './live-memory';
import { request } from './live-request';
import type { LiveEntry } from './types';
import { describeError, formatNumber, Icon, Spinner } from './ui';

/** The longest message, in UTF-16 code units, as the server counts them. */
const MAX = 4000;
/** From here on the field shows its count. */
const NEAR = 3500;
/** How often a message the bot's answer held back goes again, and for how long. */
const AGAIN_MS = 3_000;
const AGAIN_FOR_MS = 180_000;

/** 16 random bytes as hex: `crypto.randomUUID` needs a secure context, and this doesn't. */
const messageId = (): string =>
  Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) =>
    byte.toString(16).padStart(2, '0'),
  ).join('');

type Outcome =
  | { readonly outcome: 'stored'; readonly chat?: LiveEntry | undefined }
  | { readonly outcome: 'busy' | 'open' | 'deleted' };

export interface LiveJoinProps {
  /** The review's reference to the conversation. */
  readonly reference: string;
  /** Shows the Live view, with the chat the message opened when there is one. */
  readonly onLive: (chat?: LiveEntry) => void;
}

export function LiveJoin(props: LiveJoinProps) {
  const [text, setText] = useState('');
  const [error, setError] = useState<string>();
  const [status, setStatus] = useState('');
  const [sending, setSending] = useState(false);
  const [open, setOpen] = useState(false);
  const field = useRef<HTMLTextAreaElement>(null);
  /** The message's ID while its text is the one it was sent with. */
  const sent = useRef<{ readonly id: string; readonly text: string } | undefined>(undefined);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  /** False once the review closed or the session ended: nothing more goes out. */
  const here = useRef(true);
  const id = useId();
  const length = text.trim().length;

  useEffect(() => {
    field.current?.focus();
    return () => {
      here.current = false;
      clearTimeout(timer.current);
    };
  }, []);

  /** Sends the message, and again while the bot is answering, until `until`. */
  const send = async (message: string, until: number): Promise<void> => {
    setSending(true);
    const known = sent.current;
    const as = known?.text === message ? known.id : messageId();
    sent.current = { id: as, text: message };
    try {
      const answer = await request<Outcome>('live-join', {
        reference: props.reference,
        id: as,
        text: message,
      });
      if (!here.current) return;
      if (answer.outcome === 'stored') {
        // No question before this colleague's next reply, with or without a name.
        if (answer.chat) joined.add(answer.chat.target);
        else next.said = 'Your message was sent.';
        props.onLive(answer.chat);
        return;
      }
      if (answer.outcome === 'busy') {
        if (Date.now() + AGAIN_MS > until) {
          setStatus('');
          setError('Couldn’t join while the bot was answering. Send it again.');
        } else {
          setStatus('The bot is answering. Your message goes out right after the answer.');
          timer.current = setTimeout(() => void send(message, until), AGAIN_MS);
          return;
        }
      } else if (answer.outcome === 'open') {
        setStatus('Someone already answers this chat, or the visitor is waiting for a person.');
        setOpen(true);
      } else {
        setStatus('The visitor deleted this conversation.');
      }
    } catch (failure) {
      if (!here.current) return;
      setStatus('');
      setError(describeError(failure));
    }
    setSending(false);
  };

  const submit = (): void => {
    if (sending) return;
    const message = text.trim();
    if (!message) {
      setError('Write a message first.');
      return;
    }
    if (message.length > MAX) {
      setError(
        `A message can be at most ${formatNumber(MAX)} characters. This one has ${formatNumber(message.length)}.`,
      );
      return;
    }
    setError(undefined);
    setStatus('');
    setOpen(false);
    void send(message, Date.now() + AGAIN_FOR_MS);
  };

  const hint = `${id}-hint`;
  const problem = `${id}-error`;
  return (
    <form
      class="ac-field"
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
    >
      <label for={id}>Your first message to the visitor</label>
      <div class="ac-live-field">
        <textarea
          id={id}
          ref={field}
          rows={2}
          value={text}
          aria-describedby={error ? `${problem} ${hint}` : hint}
          aria-invalid={error || length > MAX ? true : undefined}
          onInput={(event) => setText(event.currentTarget.value)}
          onKeyDown={(event) => {
            // Enter while an input method composes picks its text, and sends nothing.
            if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
              event.preventDefault();
              submit();
            }
          }}
        />
        <button type="submit" class="ac-btn ac-primary" disabled={sending}>
          {sending ? (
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
        Sending it joins the chat. The bot stops answering until the chat ends. Enter sends,
        Shift+Enter adds a line.
      </p>
      {error && (
        <p id={problem} class="ac-notice ac-notice-error" role="alert">
          <Icon name="fail" />
          <span>{error}</span>
        </p>
      )}
      <div role="status">{status && <p class="ac-notice">{status}</p>}</div>
      {open && (
        <p>
          <button type="button" class="ac-btn ac-ghost ac-small" onClick={() => props.onLive()}>
            Open the Live view
          </button>
        </p>
      )}
    </form>
  );
}
