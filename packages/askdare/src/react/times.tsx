import {
  type ComponentProps,
  createContext,
  type ReactElement,
  type ReactNode,
  useContext,
  useRef,
} from 'react';
import type { ChatMessage } from '../chat/state';
import { calendarDay } from '../times/calendar-day';
import { dayLabel, fullTime, shortTime } from '../times/format';
import { CHAT_TIMES, type ResolvedTimes } from '../times/options';
import { placeTimes, type TimedMessage, type TimePlace } from '../times/place';
import { useChatConfig, useMessage } from './context';

/** Visually hidden, but read by screen readers. */
export const visuallyHidden = {
  position: 'absolute',
  width: 1,
  height: 1,
  overflow: 'hidden',
  clipPath: 'inset(50%)',
  whiteSpace: 'nowrap',
} as const;

/** Where times go around one message, with the instant the placement took as now. */
interface Place extends TimePlace {
  readonly now: number;
}

const PlaceContext = createContext<Place | null>(null);

/** Provides one message's place to `MessageTime` and `Day`, beside `MessageProvider`. */
export function PlaceProvider({
  place,
  children,
}: {
  readonly place: Place | undefined;
  readonly children?: ReactNode;
}): ReactElement {
  return <PlaceContext.Provider value={place ?? null}>{children}</PlaceContext.Provider>;
}

function usePlace(): Place | null {
  // Inside `MessageList` only, as every message primitive.
  useMessage();
  return useContext(PlaceContext);
}

/** The chat's times: the bot's `widget.times`, or the defaults for a config without them. */
export function useTimes(): { readonly times: ResolvedTimes; readonly locale: string } {
  const { widget } = useChatConfig();
  return { times: widget.times ?? CHAT_TIMES, locale: widget.locale };
}

/** A message as the placement reads it, the way the console reads its threads. */
const timed = (message: ChatMessage): TimedMessage => ({
  at: message.at,
  author:
    message.role === 'user'
      ? 'visitor'
      : message.author === 'person'
        ? `person:${message.name ?? ''}`
        : 'bot',
  // History doesn't mark the visitor's messages to a person, so the notices decide for them.
  live: message.author === 'person',
  notices: message.notices,
});

/** Whether two versions of a message place alike: a streamed delta changes nothing placed. */
const placedAlike = (one: ChatMessage, other: ChatMessage | undefined): boolean =>
  one === other ||
  (other !== undefined &&
    one.id === other.id &&
    one.at === other.at &&
    one.role === other.role &&
    one.author === other.author &&
    one.name === other.name &&
    one.notices === other.notices);

interface Placement {
  readonly messages: readonly ChatMessage[];
  readonly times: ResolvedTimes;
  readonly today: number;
  readonly places: readonly Place[];
  readonly byId: ReadonlyMap<string, Place>;
}

const NO_PLACES: readonly Place[] = [];

/**
 * Where times and day separators go over the messages shown (ADR-0058), now and in the reader's
 * time zone. Placed again only when something it reads changes, or the day does, and a message
 * whose place stays keeps the same object, so a streaming answer doesn't render earlier messages
 * again. With no messages it never reads the clock: a server renders the chat that way, and Next.js
 * with `cacheComponents` refuses to prerender a page whose Client Component reads it.
 */
export function usePlaces(messages: readonly ChatMessage[]): readonly Place[] {
  const { times } = useTimes();
  const memo = useRef<Placement>(undefined);
  if (messages.length === 0) return NO_PLACES;
  const now = Date.now();
  const today = calendarDay(now);
  const last = memo.current;
  if (
    last &&
    last.times === times &&
    last.today === today &&
    last.messages.length === messages.length &&
    messages.every((message, index) => placedAlike(message, last.messages[index]))
  ) {
    return last.places;
  }
  const byId = new Map<string, Place>();
  const places = placeTimes(messages.map(timed), times, { now }).map((place, index): Place => {
    const id = messages[index]?.id ?? '';
    const before = last?.byId.get(id);
    const kept =
      before &&
      before.time === place.time &&
      before.day === place.day &&
      (place.day === undefined || last?.today === today);
    const value = kept ? before : { ...place, now };
    byId.set(id, value);
    return value;
  });
  memo.current = { messages, times, today, places, byId };
  return places;
}

export type MessageTimeProps = Omit<ComponentProps<'time'>, 'children'> & {
  /**
   * What the eye sees in place of the short time, from the message's time in epoch milliseconds,
   * such as "5 minutes ago". The full date and time stay inside the `<time>` for screen readers.
   */
  readonly children?: ((at: number) => ReactNode) | undefined;
};

/**
 * When the message was written (ADR-0058), where `widget.times` puts a time: a `<time>`, part
 * `message-time`, with `data-hover` for `messages: 'hover'`. It shows the short time in the
 * visitor's language and clock, and holds the full date and time for screen readers, hidden from
 * the eye by an inline style, and in `data-full` for a tooltip. It takes the focus, so the default
 * look shows the full date on hover, focus or a tap. Never announced. Renders nothing elsewhere.
 * Use it inside `MessageList`, outside the bubble.
 */
export function MessageTime({ children, ...props }: MessageTimeProps): ReactElement | null {
  const { at } = useMessage();
  const place = usePlace();
  const { times, locale } = useTimes();
  if (!place?.time || at === undefined) return null;
  const full = fullTime(at, locale, times.clock);
  return (
    <time
      data-ask-part="message-time"
      data-hover={times.messages === 'hover' ? '' : undefined}
      data-full={full}
      dateTime={new Date(at).toISOString()}
      // biome-ignore lint/a11y/noNoninteractiveTabindex: focus and a tap show the full date and time
      tabIndex={0}
      {...props}
    >
      <span aria-hidden="true">{children ? children(at) : shortTime(at, locale, times.clock)}</span>
      <span style={visuallyHidden}>{full}</span>
    </time>
  );
}

export type DayProps = Omit<ComponentProps<'p'>, 'children'> & {
  /** The label in place of "Today", "Yesterday" or the date, from the day's first message's time. */
  readonly children?: ((at: number) => ReactNode) | undefined;
};

/**
 * A separator above the first message of a day (ADR-0058), where `widget.times` puts one: part
 * `day`, with the label in part `day-label`, "Today", "Yesterday" or the date in the visitor's
 * language, from the browser. Renders nothing elsewhere. Use it inside `MessageList`, before
 * `Message`, so it runs across the conversation.
 */
export function Day({ children, ...props }: DayProps): ReactElement | null {
  const place = usePlace();
  const { locale } = useTimes();
  const day = place?.day;
  if (!place || day === undefined) return null;
  return (
    <p data-ask-part="day" {...props}>
      <span data-ask-part="day-label">
        {children ? children(day) : dayLabel(day, place.now, locale)}
      </span>
    </p>
  );
}
