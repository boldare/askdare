import { setTimeout as sleep } from 'node:timers/promises';
import type { ConversationStore } from './port';

/** Waits before the 2nd, 3rd and 4th attempt. */
const WAITS_MS = [250, 500, 1_000] as const;

/**
 * Deletes a copy whose original the visitor deleted while it was being made. Nothing finds such a
 * copy later, so a failure is tried again, and the last one names the conversation in the log.
 */
export async function removeCopy(
  store: ConversationStore,
  id: string,
  signal: AbortSignal | undefined,
): Promise<void> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      await store.delete(id, signal);
      return;
    } catch (error) {
      const wait = WAITS_MS[attempt];
      if (wait === undefined || signal?.aborted) {
        console.error(
          `[askdare] The visitor deleted conversation ${id} while it was copied, and the copy could not be deleted. Delete it in your store (${error instanceof Error ? error.name : typeof error}).`,
        );
        throw error;
      }
      await sleep(wait);
    }
  }
}
