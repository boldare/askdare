import type { ConversationContext, StoredItem } from '../conversations/port';
import { AskdareError } from '../errors';
import type { TurnRequest } from '../gateway';
import { callOutputTokens } from '../limits/call-output-tokens';
import type { TurnPort } from './port';

/** What the turn knows when its call failed and no recovery helped. */
export interface FailedCall {
  /** The port whose call failed. */
  readonly port: TurnPort;
  readonly error: unknown;
  readonly step: number;
  /** The calls the turn holds budget for, the failed one included. */
  readonly covered: number;
  readonly context: ConversationContext;
  /** The replayed window of an item store. Undefined with a provider store. */
  readonly window: readonly StoredItem[] | undefined;
}

/**
 * A compacted window starts from a summary that only the bot's own model family reads (ADR-0029,
 * decision 5).
 */
const isCompaction = (item: StoredItem): boolean =>
  item.type === 'native' && item.kind === 'compaction';

/**
 * The port a turn moves to after its first model call failed for a while (ADR-0047, decision 10),
 * or undefined to end the turn with that failure. Only before anything ran: a turn that answers a
 * card runs or declines a tool first, and a later step may follow a tool that acted. The
 * fallback's call holds a budget of its own, reserved last, so it is held only for a call that
 * happens. Calls `moved` once it is decided.
 */
export async function fallbackPort(
  request: TurnRequest,
  failed: FailedCall,
): Promise<TurnPort | undefined> {
  const { fallback, signal } = request;
  const { port, error, window } = failed;
  if (!fallback || failed.step !== 1 || !window || request.approval) return undefined;
  if (signal.aborted || port.temporary?.(error) !== true || window.some(isCompaction)) {
    return undefined;
  }
  const failure = port.failure(error, false);
  if (!(failure instanceof AskdareError)) return undefined;
  const next = await fallback.port();
  if (!next) return undefined;
  try {
    next.accept(failed.context);
  } catch {
    fallback.refused();
    return undefined;
  }
  // The deadline may have passed while the fallback was resolved.
  if (signal.aborted) return undefined;
  if (
    request.reserveCall &&
    !(await request
      .reserveCall(fallbackOutputTokens(request, port, next, failed.covered))
      .catch(() => false))
  ) {
    return undefined;
  }
  fallback.moved(failure);
  return next;
}

/**
 * What the fallback's one reservation holds: its own call, and the raise of each later call the
 * turn already holds on the bot's terms, since such a call may run on the fallback. Never less
 * than the fallback's own call.
 */
function fallbackOutputTokens(
  request: TurnRequest,
  port: TurnPort,
  next: TurnPort,
  covered: number,
): number {
  const out = (target: TurnPort, call: number): number =>
    callOutputTokens(request.bot, target.defaultMaxOutputTokens, call);
  let tokens = out(next, 1);
  for (let call = 2; call <= covered; call += 1) {
    tokens += Math.max(0, out(next, call) - out(port, call));
  }
  return tokens;
}
