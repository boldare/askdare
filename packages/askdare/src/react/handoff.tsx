import { type ComponentProps, type ReactElement, useEffect, useRef } from 'react';
import type { Translate } from '../chat/reducer';
import { type ChatNotice, handoffWaits, liveChat } from '../chat/state';
import { isHandoffLink, isLiveHandoff } from '../protocol/handoff';
import { shortTime } from '../times/format';
import { useChatConfig, useChatState, useMessage, useStore, useTexts } from './context';
import { useMergedRef } from './refs';
import { useTimes } from './times';

export type HandoffButtonProps = ComponentProps<'button'>;

/**
 * "Talk to a person" (ADR-0030): asks for a person for the latest answer, through the chat's own
 * endpoint, with no model call. Its text is `handoff.button` unless you pass children. Renders
 * nothing for a bot without the button, before the first answer, so every handoff belongs to a
 * conversation, while a person is asked or writing in a live chat (ADR-0044), and while the server
 * says nobody is offered (ADR-0056). For a bot that hides it then, it first shows with an answer
 * that offers a person. If it had focus when it went, the message field gets it. `aria-disabled`
 * while a turn runs, a request is under way or the handoff's form is being sent, so it keeps
 * focus. While that form is open, a press brings the visitor back to it. The outcome shows under
 * that answer (`HandoffStatus`, or the handoff's form).
 */
export function HandoffButton({
  children,
  onClick,
  disabled,
  ...props
}: HandoffButtonProps): ReactElement | null {
  const { handoff, handoffUnavailable } = useChatConfig();
  const store = useStore();
  const { actions } = store;
  const t = useTexts();
  const own = useRef<HTMLButtonElement>(null);
  // Whether there is an answer yet and a person is offered, and whether a press can go now.
  const ready = useChatState((state) => {
    const { messages, handoffOffered } = state;
    if (
      !messages.some((message) => message.role === 'assistant') ||
      liveChat(messages) ||
      handoffOffered === false ||
      (handoffUnavailable?.hidesButton && handoffOffered === undefined)
    ) {
      return undefined;
    }
    const waits = handoffWaits(messages);
    return (
      !state.busy && state.phase === 'ready' && waits !== true && waits?.state !== 'submitting'
    );
  });
  useEffect(
    () =>
      // Before the button leaves the page: an answer that offers nobody takes it away, and focus
      // would fall to the page's body.
      store.subscribe(() => {
        const button = own.current;
        if (
          store.getSnapshot().handoffOffered === false &&
          button &&
          button === button.ownerDocument.activeElement
        ) {
          actions.focus();
        }
      }),
    [store, actions],
  );
  const merged = useMergedRef(own, props.ref);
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
      ref={merged}
    >
      {children ?? t('handoff.button')}
    </button>
  );
}

export type HandoffStatusProps = ComponentProps<'p'>;

/**
 * Where a handoff for this answer stands, as plain text in the visitor's language: "Connecting
 * you…" while it runs, then its outcome (`data-state` has the state). Announced to screen readers.
 * While nobody is available (ADR-0056), the site's `handoffMessage` replaces the default text, and
 * its `handoffLink` follows as a link (part `handoff-link`) outside the announced status, opened in
 * a new tab without a referrer. A link whose URL fails the protocol's check doesn't show.
 * When the handoff has a form, the form says its outcome instead, so only the link renders then.
 * A live chat's states (ADR-0044) aren't here, under the answer that asked, but in the
 * conversation where they happened: see `MessageNotices`. Use it inside `MessageList`.
 */
export function HandoffStatus(props: HandoffStatusProps): ReactElement | null {
  const { handoff, forms, handoffMessage, handoffLink } = useMessage();
  const t = useTexts();
  if (!handoff || isLiveHandoff(handoff)) return null;
  const link = isHandoffLink(handoffLink) && (
    <a
      data-ask-part="handoff-link"
      href={handoffLink.url}
      target="_blank"
      rel="noopener noreferrer"
    >
      {handoffLink.label}
    </a>
  );
  if (forms?.some((form) => form.purpose !== 'lead')) return link || null;
  return (
    <>
      <p data-ask-part="handoff-status" data-state={handoff} role="status" {...props}>
        {handoff === 'unavailable' && handoffMessage
          ? handoffMessage
          : t(handoff === 'requested' ? 'handoff.connecting' : `handoff.${handoff}`)}
      </p>
      {link}
    </>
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
 * (`waiting`, `live`, `ended` or `missed`), and `notice-time`, on the clock of `widget.times`
 * whatever its `show` is. `Messages` announces new ones once, with the replies they come with,
 * and they never take focus. Renders nothing for a message without any. Use it inside
 * `MessageList`, after `Message`, so a line runs across the conversation.
 */
export function MessageNotices(props: MessageNoticesProps): ReactElement | null {
  const { notices } = useMessage();
  const { times, locale } = useTimes();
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
              {shortTime(notice.at, locale, times.clock)}
            </time>
          </span>
        </p>
      ))}
    </>
  );
}
