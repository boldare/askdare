import type { Bot, HandoffAvailabilityContext } from '../bot/define-bot';
import { AskdareError } from '../errors';
import { hookError } from './stream-turn';

/** How long `handoff.available` has (ADR-0030, decision 3), and the site's words with it (ADR-0056). */
export const AVAILABILITY_TIMEOUT_MS = 2_000;

/** Who a check is for: the visitor's language and their verified identity. */
export type AvailabilityVisitor = Pick<HandoffAvailabilityContext, 'locale' | 'identity'>;

/**
 * Whether a person can take a request now. The only caller of `handoff.available`. Never rejects:
 * a throw, a value other than `true` or more than two seconds count as nobody, and a failure
 * reaches `onError` by its class name only.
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

export function createAvailability(options: {
  readonly onError: (error: AskdareError) => void;
}): Availability {
  return async (bot, visitor) => {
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
