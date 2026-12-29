import type { ConversationContext, StoredItem } from '../conversations/port';
import { AskdareError } from '../errors';
import type { TurnRequest } from '../gateway';
import type { TurnPort } from './port';

/** What the turn knows when its call failed and no recovery helped. */
export interface FailedCall {
  /** The port whose call failed. */
  readonly port: TurnPort;
  readonly error: unknown;
  readonly step: number;
  readonly context: ConversationContext;
  /** The replayed window of an item store; undefined with a provider store. */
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
  if (request.reserveCall && !(await request.reserveCall().catch(() => false))) return undefined;
  fallback.moved(failure);
  return next;
}
