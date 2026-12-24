import type { ComponentProps, ReactElement } from 'react';
import type { Translate } from '../chat/reducer';
import { type ChatNotice, liveChat } from '../chat/state';
import { isLiveHandoff } from '../protocol/handoff';
import { useChatConfig, useChatState, useMessage, useStore, useTexts } from './context';

export type HandoffButtonProps = ComponentProps<'button'>;

/**
 * "Talk to a person" (ADR-0030): asks for a person for the latest answer, through the chat's own
 * endpoint, with no model call. Its text is `handoff.button` unless you pass children. Renders
 * nothing for a bot without the button, before the first answer, so every handoff belongs to a
 * conversation, and while a person is asked or writing in a live chat (ADR-0044). `aria-disabled`
 * while a turn runs and while a handoff is under way, so it keeps focus; the outcome shows under
 * that answer (`HandoffStatus`, or the handoff's form).
 */
export function HandoffButton({
  children,
  onClick,
  disabled,
  ...props
}: HandoffButtonProps): ReactElement | null {
  const { handoff } = useChatConfig();
  const { actions } = useStore();
  const t = useTexts();
  // Whether there is an answer yet, and whether it can take a handoff now.
  const ready = useChatState((state) => {
    const answer = state.messages.findLast((message) => message.role === 'assistant');
    if (!answer || liveChat(state.messages)) return undefined;
    return !state.busy && state.phase === 'ready' && answer.handoff !== 'requested';
  });
  if (!handoff || ready === undefined) return null;
  return (
    <button
      type="button"
      data-ask-part="handoff"
      disabled={disabled}
      // Not `disabled`: the button keeps focus while the request runs.
      aria-disabled={!ready || undefined}
      onClick={(event) => {
        onClick?.(event);
        if (ready && !event.defaultPrevented) void actions.handoff();
      }}
      {...props}
    >
      {children ?? t('handoff.button')}
    </button>
  );
}

export type HandoffStatusProps = ComponentProps<'p'>;

/**
 * Where a handoff for this answer stands, as plain text in the visitor's language: "Connecting
 * you…" while it runs, then its outcome (`data-state` has the state). Announced to screen readers.
 * When the handoff has a form, the form says its outcome instead, so this renders nothing then.
 * A live chat's states (ADR-0044) aren't here, under the answer that asked, but in the
 * conversation where they happened: see `MessageNotices`. Use it inside `MessageList`.
 */
export function HandoffStatus(props: HandoffStatusProps): ReactElement | null {
  const { handoff, forms } = useMessage();
  const t = useTexts();
  if (!handoff || isLiveHandoff(handoff) || forms?.some((form) => form.purpose !== 'lead')) {
    return null;
  }
  return (
    <p data-ask-part="handoff-status" data-state={handoff} role="status" {...props}>
      {t(handoff === 'requested' ? 'handoff.connecting' : `handoff.${handoff}`)}
    </p>
  );
}

/** A notice's words in the visitor's language: who joined, or how the chat ended. */
export const noticeText = (t: Translate, { state, name }: ChatNotice): string =>
  state === 'live'
    ? name
      ? t('handoff.joinedName', { name })
      : t('handoff.joined')
    : state === 'ended'
      ? name
        ? t('handoff.endedName', { name })
        : t('handoff.ended')
      : t(state === 'waiting' ? 'handoff.asked' : 'handoff.missed');

export type MessageNoticesProps = Omit<ComponentProps<'p'>, 'children'>;

/**
 * What happened in a live chat (ADR-0044) right after this message, each a line of plain text with
 * its time, as chat apps show it: the request reaching the team, a person joining (with their name
 * when the bot shows names), the chat ending or nobody joining. Part `notice`, with `data-state`
 * (`waiting`, `live`, `ended` or `missed`), and `notice-time`. `Messages` announces new ones once,
 * with the replies they come with; they never take focus. Renders nothing for a message without
 * any. Use it inside `MessageList`, after `Message`, so a line runs across the conversation.
 */
export function MessageNotices(props: MessageNoticesProps): ReactElement | null {
  const { notices } = useMessage();
  const { locale } = useChatConfig().widget;
  const t = useTexts();
  if (!notices) return null;
  return (
    <>
      {notices.map((notice) => (
        <p
          key={notice.state + notice.at}
          data-ask-part="notice"
          data-state={notice.state}
          {...props}
        >
          {/* One flex item between the hairlines, so the time follows the text when it wraps. */}
          <span>
            {noticeText(t, notice)}{' '}
            <time data-ask-part="notice-time" dateTime={new Date(notice.at).toISOString()}>
              {new Date(notice.at).toLocaleTimeString(locale, { timeStyle: 'short' })}
            </time>
          </span>
        </p>
      ))}
    </>
  );
}
