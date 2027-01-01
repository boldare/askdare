import { formatText } from '../i18n/format';
import type { TextKey } from '../i18n/texts';
import type { ProtocolEvent } from '../protocol/events';
import { MAX_MESSAGE_FORMS } from '../protocol/forms';
import type { HistoryMessage } from '../protocol/history';
import type { LiveResponse } from '../protocol/live';
import { MAX_TOOL_UI } from '../protocol/tool-ui';
import { type ChatMessage, type ChatNotice, liveChat, type MessageForm } from './state';

/** A text in the visitor's language, with `{name}` placeholders filled. */
export type Translate = (
  key: TextKey,
  params?: Readonly<Record<string, string | number>>,
) => string;

/** Looks texts up in a bot's dictionary; an unknown key shows as itself. */
export function translator(texts: Readonly<Record<string, string>>): Translate {
  return (key, params) => formatText(texts[key] ?? key, params);
}

/** A message of `POST /history`, which `parseHistory` built from known fields only. */
export const fromHistory = (message: HistoryMessage): ChatMessage => ({
  ...message,
  status: 'done',
  handoff: message.handoff?.state,
  handoffMessage: message.handoff?.message,
  handoffLink: message.handoff?.link,
});

/**
 * A line for a live chat's new state (ADR-0044) after the message at `index`, at the time the
 * chat learned of it.
 */
const noticed = (
  messages: readonly ChatMessage[],
  index: number,
  state: ChatNotice['state'],
  name?: string,
): readonly ChatMessage[] =>
  messages.map((message, position) =>
    position === index
      ? {
          ...message,
          notices: [
            ...(message.notices ?? []),
            { state, at: Date.now(), ...(name ? { name } : {}) },
          ],
        }
      : message,
  );

/**
 * The messages after an answer of `POST /live` (ADR-0044): the live chat's state on the message
 * that carries the latest handoff, then the person's new messages. When the chat knew of no
 * handoff (another tab opened it, or its request is on an older page), a person asked or writing
 * goes on the latest answer or reply, never on the visitor's own message, and a chat that is over
 * changes nothing. The answer has the person's
 * messages after the cursor, or all of the chat's without one, oldest first: those up to the last
 * one shown are shown already, or older than the page shown.
 *
 * A change from `waiting` or `live` (the states in which the chat reads) is a line in the
 * conversation where it happened: a person joining before their first message, an end after
 * the last one.
 *
 * `watching` is for a read while the chat knows of no live chat, for a bot whose conversations a
 * person may join though nobody asked (ADR-0055, decision 8). Then `live` goes on the latest
 * answer of the bot the chat knew, as in the history, never on the visitor's own message. The line
 * for the person joining follows the latest answer or reply. `waiting` goes there with no line, and a chat that is over changes no state.
 */
export function applyLive(
  messages: readonly ChatMessage[],
  { state, messages: replies }: LiveResponse,
  options: { readonly watching?: boolean | undefined } = {},
): readonly ChatMessage[] {
  const added = replies
    .slice(replies.findLastIndex((reply) => messages.some(({ id }) => id === reply.id)) + 1)
    // The page's clock for a reply without the store's time, until the history has one (ADR-0058).
    .map((reply) => ({ ...fromHistory(reply), at: reply.at ?? Date.now() }));
  const all = [...messages, ...added];
  if (options.watching) {
    if (state !== 'waiting' && state !== 'live') return all;
    const latest = messages.findLastIndex((message) => message.role === 'assistant');
    // Past a person's replies in an earlier chat, unless one carries that chat's state: the newest
    // state is the one that counts.
    const answered = messages.findLastIndex(
      (message) => message.role === 'assistant' && (!message.author || message.handoff),
    );
    const target =
      answered !== -1
        ? answered
        : latest !== -1
          ? latest
          : all.findLastIndex((message) => message.role === 'assistant');
    const marked = all.map((message, index) =>
      index === target ? { ...message, handoff: state } : message,
    );
    if (state === 'waiting') return marked;
    // Where the history puts it: after the answer the person joined under, before the replies.
    return noticed(marked, latest === -1 ? messages.length - 1 : latest, 'live', added[0]?.name);
  }
  const known = messages.findLast((message) => message.handoff);
  const answer =
    known ??
    (state === 'waiting' || state === 'live'
      ? all.findLast((message) => message.role === 'assistant')
      : undefined);
  // A new object only for a change, so a quiet read doesn't render the message again.
  let next: readonly ChatMessage[] = all.map((message) =>
    message === answer && message.handoff !== state ? { ...message, handoff: state } : message,
  );
  const before = known?.handoff;
  if (before === state || (before !== 'waiting' && before !== 'live')) return next;
  if (before === 'waiting' && (state === 'live' || added.length > 0)) {
    next = noticed(next, messages.length - 1, 'live', added[0]?.name);
  }
  if (state === 'ended' || state === 'missed') {
    // Who wrote last in this chat, after the answer that asked.
    const last = all.slice(all.indexOf(known as ChatMessage)).findLast((message) => message.author);
    next = noticed(next, next.length - 1, state, state === 'ended' ? last?.name : undefined);
  }
  return next;
}

/** Changes the form with this handle. */
export const changeForm = (
  messages: readonly ChatMessage[],
  handle: string,
  change: Partial<MessageForm>,
): readonly ChatMessage[] =>
  messages.map((message) =>
    message.forms?.some((form) => form.handle === handle)
      ? {
          ...message,
          forms: message.forms.map((form) =>
            form.handle === handle ? { ...form, ...change } : form,
          ),
        }
      : message,
  );

/** The messages after one protocol event of a streamed answer. */
export function applyEvent(
  messages: readonly ChatMessage[],
  event: ProtocolEvent,
): readonly ChatMessage[] {
  const update = (
    id: string,
    change: (message: ChatMessage) => ChatMessage,
  ): readonly ChatMessage[] =>
    messages.map((message) => (message.id === id ? change(message) : message));
  switch (event.type) {
    case 'message.start':
      return [
        ...messages,
        {
          id: event.messageId,
          role: 'assistant',
          text: '',
          citations: [],
          attachments: 0,
          status: 'streaming',
          at: Date.now(),
        },
      ];
    case 'text.delta':
      return update(event.messageId, (message) => ({
        ...message,
        text: message.text + event.delta,
      }));
    case 'citation':
      return update(event.messageId, (message) => ({
        ...message,
        citations: [
          ...message.citations,
          { index: event.index, title: event.title, url: event.url },
        ],
      }));
    case 'tool.ui': {
      // parseEvent checked the payload; a fifth one or a call seen before is ignored.
      const { callId, name, data } = event;
      const payload = { callId, name, data };
      return update(event.messageId, (message) => {
        const ui = message.ui ?? [];
        if (ui.length >= MAX_TOOL_UI || ui.some((item) => item.callId === callId)) return message;
        return { ...message, ui: [...ui, payload] };
      });
    }
    case 'handoff': {
      const { state, message: words, link } = event;
      const next = update(event.messageId, (message) => ({
        ...message,
        handoff: state,
        // The site's words come together (ADR-0056). A new handoff starts without them, and a
        // final state without them keeps those a message form showed.
        ...(words || link || state === 'requested'
          ? { handoffMessage: words, handoffLink: link }
          : {}),
      }));
      // A live chat opened (ADR-0044): a line after the latest message says so.
      return state === 'waiting' && !liveChat(messages)
        ? noticed(next, next.length - 1, 'waiting')
        : next;
    }
    case 'form': {
      // A call seen before, or one over the limit, is ignored.
      const { callId, name, handle, purpose } = event;
      return update(event.messageId, (message) => {
        const forms = message.forms ?? [];
        return forms.length >= MAX_MESSAGE_FORMS || forms.some((form) => form.callId === callId)
          ? message
          : { ...message, forms: [...forms, { callId, name, purpose, handle, state: 'open' }] };
      });
    }
    case 'tool.approval': {
      const { callId, name, summary, handle } = event;
      return update(event.messageId, (message) => ({
        ...message,
        approval: { callId, name, summary, handle, state: 'pending' },
      }));
    }
    case 'replies':
      return update(event.messageId, (message) => ({ ...message, replies: event.items }));
    case 'message.end':
      return update(event.messageId, (message) => ({
        ...message,
        status: 'done',
        ...(event.feedback ? { feedback: event.feedback } : {}),
        ...(event.ai ? { ai: event.ai } : {}),
      }));
    default:
      return messages;
  }
}

/** Marks the answer that was streaming when the turn failed. */
export const failStreaming = (messages: readonly ChatMessage[]): readonly ChatMessage[] =>
  messages.map((message) =>
    message.status === 'streaming' ? { ...message, status: 'error' } : message,
  );

/** What the assistant is doing right now, shown while no text streams; undefined: unchanged. */
export function activityFor(event: ProtocolEvent, t: Translate): string | null | undefined {
  if (event.type === 'reasoning') return event.state === 'started' ? t('status.thinking') : null;
  if (event.type === 'tool.status')
    return event.state === 'running'
      ? event.name === 'file_search' || event.name === 'search_knowledge'
        ? t('status.searching')
        : event.name === 'web_search'
          ? t('status.webSearch')
          : t('status.tool', { name: event.name })
      : null;
  if (event.type === 'text.delta' || event.type === 'message.end') return null;
  return undefined;
}
