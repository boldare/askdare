/** @jsxImportSource preact */
/**
 * An open chat's thread: the console's `Thread`, which renders the visitor's words and names as
 * text and the bot's and the team's through the chat's sanitized Markdown (ADR-0044, decision 7),
 * with the chat's lines and the bot's reason for a person under their messages.
 */
import type { ResolvedTimes } from '../times/options';
import type { Thread } from './thread';
import type { LiveMessage, LiveNotice } from './types';
import { formatClock } from './ui';

/** Why the model asked for a person (ADR-0030). */
const REASON: Readonly<Record<string, string>> = {
  visitor_asked: 'the visitor asked for one',
  cannot_help: 'it couldn’t help',
  complaint: 'a complaint',
  sensitive: 'a sensitive matter',
  sales: 'a sales question',
};

function line(notice: LiveNotice): string {
  switch (notice.state) {
    case 'waiting':
      return 'The visitor asked for a person.';
    case 'live':
      return `${notice.name ?? 'Someone from the team'} joined the chat.`;
    case 'ended':
      return 'The chat ended. The bot is back.';
    case 'missed':
      return 'Nobody joined in time.';
  }
}

function Under(props: { readonly message: LiveMessage; readonly clock: ResolvedTimes['clock'] }) {
  const { asked, notices } = props.message;
  return (
    <>
      {asked && (
        <div class="ac-live-asked">
          <p class="ac-meta">
            Why the bot asked for a person: {REASON[asked.reason] ?? asked.reason}
          </p>
          {asked.summary && <p class="ac-plain">{asked.summary}</p>}
        </div>
      )}
      {notices?.map((notice) => (
        <p key={`${notice.state} ${notice.at}`} class="ac-live-line">
          {line(notice)}{' '}
          <time dateTime={new Date(notice.at).toISOString()}>
            {formatClock(notice.at, props.clock)}
          </time>
        </p>
      ))}
    </>
  );
}

export function LiveThread(props: {
  readonly Thread: typeof Thread;
  readonly messages: readonly LiveMessage[];
  readonly label: string;
  /** Message times, as `Thread` takes them. The chat's lines keep their times either way. */
  readonly times?: ResolvedTimes | undefined;
}) {
  const { Thread: View, messages } = props;
  const byId = new Map(messages.map((message) => [message.id, message]));
  return (
    <View
      label={props.label}
      messages={messages}
      times={props.times}
      after={(message) => {
        const live = message.id === undefined ? undefined : byId.get(message.id);
        return live && (live.asked || live.notices?.length) ? (
          <Under message={live} clock={props.times?.clock ?? 'auto'} />
        ) : null;
      }}
    />
  );
}
