/** @jsxImportSource preact */
/**
 * A conversation as the playground and the review show it. The visitor's words are text; answers
 * go through the chat's sanitized Markdown renderer; sources, tools, handoffs and forms are text.
 */
import type { Citation, Markers } from './types';
import { formatDate, Icon, Markdown, safeUrl } from './ui';

export interface Message extends Markers {
  readonly role: 'user' | 'assistant' | 'error';
  readonly text: string;
  readonly at?: number | undefined;
  readonly citations?: readonly Citation[] | undefined;
  readonly attachments?: number | undefined;
  /** Tools the answer called, by name. */
  readonly tools?: readonly string[] | undefined;
  readonly replies?: readonly string[] | undefined;
  /** Something about the answer worth saying, such as why it stopped. */
  readonly note?: string | undefined;
  readonly pending?: boolean | undefined;
}

const HANDOFF: Readonly<Record<string, string>> = {
  requested: 'requested',
  sent: 'sent to your team',
  saved: 'saved for your team',
  unavailable: 'unavailable',
  failed: 'failed',
  limited: 'refused by a limit',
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
        {props.citations.map((citation) => {
          const href = citation.url ? safeUrl(citation.url) : '';
          return (
            <li key={citation.index} value={citation.index}>
              {href ? (
                <a href={href} target="_blank" rel="noopener noreferrer nofollow">
                  {citation.title}
                </a>
              ) : (
                citation.title
              )}
            </li>
          );
        })}
      </ol>
    </div>
  );
}

/** Tools, handoffs and forms of one answer, as small labels under it. */
function Events(props: { readonly message: Message }) {
  const { tools, handoff, forms } = props.message;
  if (!tools?.length && !handoff && !forms?.length) return null;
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
      {handoff && <li class="ac-event ac-event-handoff">Handoff {HANDOFF[handoff] ?? handoff}</li>}
    </ul>
  );
}

export function Thread(props: {
  readonly messages: readonly Message[];
  readonly label: string;
  /** Lets a suggested reply be sent with a click (the playground). */
  readonly onReply?: ((text: string) => void) | undefined;
}) {
  return (
    <ol class="ac-thread" aria-label={props.label}>
      {props.messages.map((message, index) => {
        if (message.role === 'error') {
          return (
            // biome-ignore lint/suspicious/noArrayIndexKey: a thread only ever grows or is replaced
            <li key={index} class="ac-msg ac-msg-error" role="alert">
              <Icon name="fail" />
              <span>{message.text}</span>
            </li>
          );
        }
        const user = message.role === 'user';
        return (
          // biome-ignore lint/suspicious/noArrayIndexKey: a thread only ever grows or is replaced
          <li key={index} class={`ac-msg ac-msg-${message.role}`}>
            <p class="ac-meta">
              {user ? 'Visitor' : 'Bot'}
              {message.at !== undefined && <time> · {formatDate(message.at)}</time>}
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
            <Events message={message} />
            {message.citations?.length ? <Sources citations={message.citations} /> : null}
            {message.note && <p class="ac-note">{message.note}</p>}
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
          </li>
        );
      })}
    </ol>
  );
}
