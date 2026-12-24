import { type BaseEvent, EventType, type RunAgentInput } from '@ag-ui/client';
import type { HistoryResponse } from '@boldare/askdare-client';
import { adoptThread, type Core, historyError, runError, settled } from './core';
import { historyMessages, pendingCard } from './history';
import { cardInterrupt } from './interrupt';

/**
 * What `connectAgent()` gets: `RUN_STARTED`, which AG-UI's verifier requires first, the latest
 * history page as `MESSAGES_SNAPSHOT`, then `RUN_FINISHED`, with the interrupt when the latest
 * answer's card waits.
 */
export async function restore(
  core: Core,
  input: RunAgentInput,
  emit: (event: BaseEvent) => void,
  signal: AbortSignal,
): Promise<void> {
  const ids = { threadId: input.threadId, runId: input.runId };
  emit({ type: EventType.RUN_STARTED, ...ids });
  if (!(await settled(core, emit, signal))) return;
  adoptThread(core, input.threadId, signal);
  let page: HistoryResponse;
  try {
    page = await core.client.loadHistory(signal);
  } catch (error) {
    if (!signal.aborted) emit(runError(historyError(core, error)));
    return;
  }
  if (signal.aborted) return;
  for (const message of page.messages) {
    if (message.role === 'user') core.sent.add(message.id);
  }
  const card = pendingCard(page.messages);
  core.card = card;
  emit({ type: EventType.MESSAGES_SNAPSHOT, messages: historyMessages(page.messages) });
  emit({
    type: EventType.RUN_FINISHED,
    ...ids,
    ...(card ? { outcome: { type: 'interrupt', interrupts: [cardInterrupt(card)] } } : {}),
  });
}
