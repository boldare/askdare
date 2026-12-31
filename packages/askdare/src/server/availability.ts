import type { Bot, HandoffAvailabilityContext } from '../bot/define-bot';
import { AskdareError } from '../errors';
import { hookError } from './stream-turn';

/** How long `handoff.available` has (ADR-0030, decision 3), and the site's words with it (ADR-0056). */
export const AVAILABILITY_TIMEOUT_MS = 2_000;

/** Who a check is for: the visitor's language and their verified identity. */
export type AvailabilityVisitor = Pick<HandoffAvailabilityContext, 'locale' | 'identity'>;

/**
 * Whether a person can take a request now. The only caller of `handoff.available`, and for a bot
 * the admin console answers, of its desk too: both must agree. Never rejects: a throw, a value
 * other than `true` or more than two seconds count as nobody, and a failure reaches `onError` by
 * its class name only.
 */
export type Availability = (bot: Bot, visitor: AvailabilityVisitor) => Promise<boolean>;

/** Thrown into a report when a site's function runs out of time. */
export class HandoffTimeoutError extends Error {
  override readonly name = 'HandoffTimeoutError';
}

/**
 * Runs `work` for at most `ms`: its value, or the error it threw, or a `HandoffTimeoutError`.
 * A function that returns at once wins even with no time left.
 */
export async function settleWithin<T>(
  ms: number,
  work: () => T | Promise<T>,
): Promise<
  { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: unknown }
> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new HandoffTimeoutError()), Math.max(0, ms));
  });
  try {
    return { ok: true, value: await Promise.race([Promise.resolve().then(work), timeout]) };
  } catch (error) {
    return { ok: false, error };
  } finally {
    clearTimeout(timer);
  }
}

/** The most open live chats a bot of the admin console takes (ADR-0055, decision 2). */
export const MAX_OPEN_LIVE_CHATS = 200;

/** Who is at the admin console (ADR-0055, decision 6), for the bots it answers. */
export interface AvailabilityConsole {
  /** Whether the console answers the bot's new live chats (ADR-0057). */
  readonly serves: (bot: Bot) => boolean;
  /** `'open'`: a person only while someone takes chats in the console. One value, or each bot's. */
  readonly offer: 'always' | 'open' | ((bot: Bot) => 'always' | 'open');
  /** The admin store's `liveChats.desk`. */
  readonly desk: (
    bot: string,
    signal: AbortSignal,
  ) => Promise<{ readonly attended: boolean; readonly open: number }>;
}

export function createAvailability(options: {
  readonly onError: (error: AskdareError) => void;
  /** With `admin.console.live`: the bots it answers also ask its desk. */
  readonly console?: AvailabilityConsole | undefined;
  /**
   * Whether the console has paused the bot's live chat (ADR-0057). Then nobody is available, at
   * once, and neither `handoff.available` nor the desk is asked.
   */
  readonly off?: ((bot: Bot) => boolean) | undefined;
}): Availability {
  const own = async (bot: Bot, visitor: AvailabilityVisitor): Promise<boolean> => {
    const check = bot.handoff?.available;
    if (!check) return true;
    const answer = await settleWithin(AVAILABILITY_TIMEOUT_MS, () =>
      check({ bot: bot.id, locale: visitor.locale, identity: visitor.identity }),
    );
    if (answer.ok) return answer.value === true;
    // The class name only: the site's message may quote what it looked up.
    options.onError(
      new AskdareError('internal_error', {
        message: `The handoff.available hook failed: ${hookError(answer.error)}.`,
      }),
    );
    return false;
  };
  /** The console's half: fails closed when the store can't answer in time. */
  const desk = async (bot: Bot, admin: AvailabilityConsole): Promise<boolean> => {
    const controller = new AbortController();
    const answer = await settleWithin(AVAILABILITY_TIMEOUT_MS, () =>
      admin.desk(bot.id, controller.signal),
    );
    controller.abort();
    if (!answer.ok) {
      options.onError(
        new AskdareError('internal_error', {
          message: `The admin store could not say who takes live chats: ${hookError(answer.error)}.`,
        }),
      );
      return false;
    }
    if (answer.value.open >= MAX_OPEN_LIVE_CHATS) {
      options.onError(
        new AskdareError('internal_error', {
          message: `Bot "${bot.id}" has ${MAX_OPEN_LIVE_CHATS} open live chats, so nobody is offered until one ends.`,
        }),
      );
      return false;
    }
    const offer = typeof admin.offer === 'function' ? admin.offer(bot) : admin.offer;
    return offer === 'always' || answer.value.attended === true;
  };
  return async (bot, visitor) => {
    if (options.off?.(bot)) return false;
    const admin = options.console;
    if (!admin?.serves(bot)) return own(bot, visitor);
    // Side by side, so both answer within the same two seconds.
    const [person, seated] = await Promise.all([own(bot, visitor), desk(bot, admin)]);
    return person && seated;
  };
}

/** A check that started beside a turn (ADR-0056): its answer, and that answer once it came. */
export interface AvailabilityCheck {
  /** Resolves within two seconds and never rejects. */
  readonly answer: Promise<boolean>;
  /** Undefined while the check runs. */
  readonly settled: () => boolean | undefined;
}

/** Watches a check's answer, so a turn can read it without waiting. */
export function watchAvailability(answer: Promise<boolean>): AvailabilityCheck {
  let result: boolean | undefined;
  const watched = answer.then((value) => {
    result = value;
    return value;
  });
  return { answer: watched, settled: () => result };
}

/** Whether a bot asks who is available beside each turn and history read (ADR-0056). */
export const hidesOffer = (bot: Bot): boolean =>
  bot.handoff?.unavailable !== undefined && bot.handoff.unavailable.hide !== false;
