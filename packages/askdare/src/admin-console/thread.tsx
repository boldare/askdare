/** @jsxImportSource preact */
/**
 * A conversation as the playground, the review and the Live view show it. The visitor's words are
 * text; answers go through the chat's sanitized Markdown renderer; sources, tools, handoffs and forms are text.
 */
import type { ComponentChildren } from 'preact';
import { useEffect, useId, useRef } from 'preact/hooks';
import { dismissFullTimes } from '../react/skin/dismiss';
import { dayLabel, fullTime } from '../times/format';
import type { ResolvedTimes } from '../times/options';
import { placeTimes, type TimePlace } from '../times/place';
import type { Citation, FormSpec, HandoffPreview, LiveNotice, Markers } from './types';
import { formatClock, Icon, Markdown, SourceLink } from './ui';

export interface Message extends Markers {
  /** The stored message's ID, where the thread can grow at both ends (the Live view). */
  readonly id?: string | undefined;
  readonly role: 'user' | 'assistant' | 'error';
  readonly text: string;
  /** When the store wrote it, in epoch milliseconds (ADR-0058). */
  readonly at?: number | undefined;
  /** What happened in a live chat right after it: its lines end a group of times. */
  readonly notices?: readonly LiveNotice[] | undefined;
  /** A review's answer that the model wrote (ADR-0045), with the model when it is known. */
  readonly ai?: boolean | undefined;
  readonly model?: string | undefined;
  readonly citations?: readonly Citation[] | undefined;
  readonly attachments?: number | undefined;
  /** Tools the answer called, by name. */
  readonly tools?: readonly string[] | undefined;
  /** A call that waits for the visitor's approval (ADR-0038): its tool and summary. */
  readonly approval?: { readonly name: string; readonly summary: string } | undefined;
  readonly replies?: readonly string[] | undefined;
  /** Something about the answer worth saying, such as why it stopped. */
  readonly note?: string | undefined;
  readonly pending?: boolean | undefined;
  /** The playground's stand-in for a handoff's delivery: what `onHandoff` would have got. */
  readonly preview?: HandoffPreview | undefined;
  /** A review's answer the visitor rated 👎, with their comment. */
  readonly rated?: 'down' | undefined;
  readonly comment?: string | undefined;
}

/** The playground's bot, for its forms' fields; absent in the review. */
export interface PlaygroundForms {
  readonly forms: Readonly<Record<string, FormSpec>>;
}

const HANDOFF: Readonly<Record<string, string>> = {
  requested: 'requested',
  sent: 'sent to your team',
  saved: 'saved for your team',
  unavailable: 'unavailable',
  failed: 'failed',
  limited: 'refused by a limit',
  waiting: 'in live chat, waiting for a person',
  live: 'in live chat with a person',
  ended: 'live chat ended',
  missed: 'missed: nobody joined the live chat',
};
const PURPOSE: Readonly<Record<string, string>> = {
  lead: 'Lead form',
  handoff: 'Contact form for a handoff',
  message: 'Message form',
};
const FORM_STATE: Readonly<Record<string, string>> = {
  open: 'not sent',
  sent: 'sent',
  expired: 'expired',
};

function Sources(props: { readonly citations: readonly Citation[] }) {
  return (
    <div class="ac-sources">
      <p class="ac-meta">Sources</p>
      <ol>
        {props.citations.map((citation) => (
          <li key={citation.index} value={citation.index}>
            <SourceLink title={citation.title} url={citation.url} />
          </li>
        ))}
      </ol>
    </div>
  );
}

/** A form as the playground shows it: its fields, read-only, since it is sent from the chat. */
function ReadOnlyForm(props: {
  readonly name: string;
  readonly purpose: string;
  readonly spec: FormSpec | undefined;
}) {
  const fields = Object.entries(props.spec?.fields ?? {});
  const id = useId();
  return (
    <fieldset class="ac-pg-form" disabled>
      <legend>
        {PURPOSE[props.purpose] ?? 'Form'} <code>{props.name}</code>
      </legend>
      {fields.map(([name, field]) => {
        const control = `${id}-${name}`;
        return (
          <div key={name} class={field.type === 'consent' ? 'ac-field ac-pg-consent' : 'ac-field'}>
            <label for={control}>
              <code>{name}</code> {field.type}
              {field.required ? ', required' : ''}
              {field.toModel ? ', to the model' : ''}
            </label>
            {field.type === 'textarea' ? (
              <textarea id={control} rows={2} />
            ) : field.type === 'select' ? (
              <select id={control} />
            ) : field.type === 'consent' ? (
              <input id={control} type="checkbox" />
            ) : (
              <input id={control} type="text" />
            )}
          </div>
        );
      })}
      <p class="ac-note">
        Read-only: forms are filled in and sent from the chat, where they reach onLead or onHandoff.
        Nothing is sent from the playground.
      </p>
    </fieldset>
  );
}

/** What `onHandoff` would have got, in place of delivering it. */
function Preview(props: { readonly preview: HandoffPreview }) {
  const { preview } = props;
  return (
    <div class="ac-pg-preview">
      <p class="ac-meta">What onHandoff would get</p>
      <dl>
        <dt>Trigger</dt>
        <dd>{preview.trigger}</dd>
        <dt>Reason</dt>
        <dd>
          <code>{preview.reason}</code>
        </dd>
        <dt>Available</dt>
        <dd>{preview.available ? 'yes' : 'no'}</dd>
        {preview.contact && (
          <>
            <dt>Contact</dt>
            <dd>{preview.contact.join(', ')}</dd>
          </>
        )}
        {preview.summary && (
          <>
            <dt>Summary</dt>
            <dd>{preview.summary}</dd>
          </>
        )}
        {preview.transcript !== undefined && (
          <>
            <dt>Transcript</dt>
            <dd>
              {preview.transcript} message{preview.transcript === 1 ? '' : 's'}
            </dd>
          </>
        )}
      </dl>
      <p class="ac-note">Not delivered: the playground never calls onHandoff.</p>
    </div>
  );
}

/** Tools, handoffs and forms of one answer, as small labels under it. */
function Events(props: { readonly message: Message; readonly playground: boolean }) {
  const { tools, handoff, forms, approval } = props.message;
  if (!tools?.length && !handoff && !forms?.length && !approval) return null;
  return (
    <ul class="ac-events">
      {tools?.map((name) => (
        <li key={`tool-${name}`} class="ac-event">
          Tool <code>{name}</code>
        </li>
      ))}
      {forms?.map((form) => (
        <li key={`form-${form.name}`} class="ac-event ac-event-form">
          {PURPOSE[form.purpose] ?? 'Form'} <code>{form.name}</code>
          {FORM_STATE[form.state] ? ` · ${FORM_STATE[form.state]}` : ''}
        </li>
      ))}
      {approval && (
        // Read-only, like forms: a visitor approves in the chat, where the tool then runs.
        <li class="ac-event ac-event-form">
          Waits for the visitor's approval: <code>{approval.name}</code> · {approval.summary}
        </li>
      )}
      {handoff && (
        <li class="ac-event ac-event-handoff">
          Handoff{' '}
          {props.playground && handoff === 'sent'
            ? 'ready to send (not delivered)'
            : (HANDOFF[handoff] ?? handoff)}
        </li>
      )}
    </ul>
  );
}

/**
 * A message's time: the short time for the eye, and the full date and time inside the same
 * `<time>` for screen readers, which shows on hover, focus or a tap, until Escape.
 */
function MessageTime(props: { readonly at: number; readonly times: ResolvedTimes }) {
  const { at, times } = props;
  return (
    <p class={times.messages === 'hover' ? 'ac-msg-time ac-msg-time-hover' : 'ac-msg-time'}>
      <time
        dateTime={new Date(at).toISOString()}
        // biome-ignore lint/a11y/noNoninteractiveTabindex: focus and a tap show the full date and time
        tabIndex={0}
      >
        <span aria-hidden="true">{formatClock(at, times.clock)}</span>
        <span class="ac-sr ac-msg-full">{fullTime(at, 'en', times.clock)}</span>
      </time>
    </p>
  );
}

/** Where times go: by author, with a person's and the visitor's messages in the live chat. */
function placesOf(messages: readonly Message[], times: ResolvedTimes, now: number): TimePlace[] {
  return placeTimes(
    messages.map((message) => ({
      at: message.role === 'error' ? undefined : message.at,
      author:
        message.role === 'user'
          ? 'visitor'
          : message.author === 'person'
            ? `person:${message.name ?? ''}`
            : 'bot',
      live: message.author === 'person' || message.author === 'visitor',
      notices: message.notices,
    })),
    times,
    { now },
  );
}

export function Thread(props: {
  readonly messages: readonly Message[];
  readonly label: string;
  /** Where and how message times show (`admin.console.times`). Without it, none do. */
  readonly times?: ResolvedTimes | undefined;
  /** Lets a suggested reply be sent with a click (the playground). */
  readonly onReply?: ((text: string) => void) | undefined;
  /** The playground's bot: its forms show read-only, and a handoff as what would be sent. */
  readonly playground?: PlaygroundForms | undefined;
  /** A review of a playground conversation: its handoffs were previews, never delivered. */
  readonly fromConsole?: boolean | undefined;
  /** Offers a draft test case from a 👎 answer, by its place in `messages` (`reviewer` and up). */
  readonly onDraft?: ((index: number) => void) | undefined;
  /** What shows under a message, after everything the thread shows of it. */
  readonly after?: ((message: Message) => ComponentChildren) | undefined;
}) {
  const { playground, times } = props;
  const now = Date.now();
  const places = times && placesOf(props.messages, times, now);
  const thread = useRef<HTMLOListElement>(null);
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape' && dismissFullTimes(thread.current, '.ac-msg-time time')) {
        event.preventDefault();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  return (
    <ol ref={thread} class="ac-thread" aria-label={props.label}>
      {/* A thread without IDs, as the playground's and a review's, only grows or is replaced. */}
      {props.messages.map((message, index) => {
        if (message.role === 'error') {
          return (
            <li key={message.id ?? index} class="ac-msg ac-msg-error" role="alert">
              <Icon name="fail" />
              <span>{message.text}</span>
            </li>
          );
        }
        const user = message.role === 'user';
        const place = places?.[index];
        const day = place?.day;
        return (
          <li
            key={message.id ?? index}
            class={`ac-msg ac-msg-${message.role}${day === undefined ? '' : ' ac-msg-day'}`}
          >
            {day !== undefined && (
              <p class="ac-day">
                <span class="ac-day-label">{dayLabel(day, now, 'en')}</span>
              </p>
            )}
            <p class="ac-meta">
              {user
                ? 'Visitor'
                : message.author === 'person'
                  ? `Team${message.name ? ` · ${message.name}` : ''}`
                  : 'Bot'}
              {message.ai && ' · AI-generated'}
              {message.model && ` · ${message.model}`}
            </p>
            {user ? (
              <div class="ac-bubble">{message.text}</div>
            ) : (
              <div class="ac-bubble ac-md" aria-busy={message.pending ? true : undefined}>
                {message.text ? (
                  <Markdown text={message.text} />
                ) : message.pending ? (
                  <span class="ac-typing" role="status" aria-label="Writing">
                    <span />
                    <span />
                    <span />
                  </span>
                ) : (
                  <span class="ac-none">No answer</span>
                )}
              </div>
            )}
            {message.attachments ? (
              <p class="ac-meta">
                {message.attachments} file{message.attachments === 1 ? '' : 's'} attached
              </p>
            ) : null}
            {times && place?.time && message.at !== undefined && (
              <MessageTime at={message.at} times={times} />
            )}
            <Events
              message={message}
              playground={playground !== undefined || props.fromConsole === true}
            />
            {playground &&
              message.forms?.map((form) => (
                <ReadOnlyForm
                  key={`form-${form.name}`}
                  name={form.name}
                  purpose={form.purpose}
                  spec={playground.forms[form.name]}
                />
              ))}
            {message.preview && <Preview preview={message.preview} />}
            {message.citations?.length ? <Sources citations={message.citations} /> : null}
            {message.note && <p class="ac-note">{message.note}</p>}
            {message.rated && (
              <div class="ac-rated">
                <p class="ac-meta">Rated 👎 by the visitor</p>
                {message.comment && <blockquote>{message.comment}</blockquote>}
                {props.onDraft && (
                  <button
                    type="button"
                    class="ac-btn ac-ghost ac-small"
                    onClick={() => props.onDraft?.(index)}
                  >
                    <Icon name="doc" />
                    Draft a test case
                  </button>
                )}
              </div>
            )}
            {message.replies?.length && props.onReply ? (
              <ul class="ac-replies" aria-label="Suggested replies">
                {message.replies.map((reply) => (
                  <li key={reply}>
                    <button
                      type="button"
                      class="ac-btn ac-ghost ac-small"
                      onClick={() => props.onReply?.(reply)}
                    >
                      {reply}
                    </button>
                  </li>
                ))}
              </ul>
            ) : null}
            {props.after?.(message)}
          </li>
        );
      })}
    </ol>
  );
}
