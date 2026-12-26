import type { Message } from '@ag-ui/client';
import type { HistoryApproval, HistoryMessage } from '@boldare/askdare-client';
import { DECLINED, EXPIRED, type PendingCard, resultId } from './interrupt';

/** A settled card's tool result, or undefined while it waits. */
function cardResult(card: HistoryApproval, ran: unknown): string | undefined {
  switch (card.state) {
    case 'pending':
      return undefined;
    case 'approved':
      return JSON.stringify(ran ?? null);
    case 'declined':
      return DECLINED;
    default:
      return EXPIRED;
  }
}

/** askdare's fields of an answer that AG-UI's message has no place for. */
function answerMetadata(message: HistoryMessage): Record<string, unknown> | undefined {
  const askdare = {
    // A person from the team wrote it in a live chat (ADR-0044), not the bot.
    ...(message.author ? { author: message.author } : {}),
    ...(message.author && message.name ? { name: message.name } : {}),
    ...(message.citations.length > 0 ? { citations: message.citations } : {}),
    ...(message.replies ? { replies: message.replies } : {}),
    // The state only: the site's words while nobody was available (ADR-0056) don't reach the app.
    ...(message.handoff ? { handoff: { state: message.handoff.state } } : {}),
    ...(message.forms?.length
      ? {
          // Only an open form's handle is any use to the app.
          forms: message.forms.map(({ handle, ...form }) =>
            form.state === 'open' && handle ? { ...form, handle } : form,
          ),
        }
      : {}),
    ...(message.approval ? { approval: message.approval } : {}),
    ...(message.feedback ? { feedback: message.feedback } : {}),
    ...(message.ai ? { ai: message.ai } : {}),
  };
  return Object.keys(askdare).length > 0 ? { askdare } : undefined;
}

/**
 * A page of `POST /history` as AG-UI messages: each stored message its own message, an answer's
 * tool calls with one tool message per settled call, under the IDs the live run uses. The run of
 * an approved card is stored on the answer that follows it, and its data goes to the card's call.
 */
export function historyMessages(messages: readonly HistoryMessage[]): Message[] {
  const cards = new Set(messages.flatMap((message) => message.approval?.callId ?? []));
  const ran = new Map(
    messages.flatMap((message) =>
      (message.ui ?? []).flatMap((ui) => (cards.has(ui.callId) ? [[ui.callId, ui.data]] : [])),
    ),
  );
  const result: Message[] = [];
  for (const message of messages) {
    if (message.role === 'user') {
      result.push({
        id: message.id,
        role: 'user',
        content: message.text,
        ...(message.attachments > 0
          ? { metadata: { askdare: { attachments: message.attachments } } }
          : {}),
      });
      continue;
    }
    const tools: Message[] = [];
    const calls: { id: string; type: 'function'; function: { name: string; arguments: string } }[] =
      [];
    const call = (id: string, name: string, content: string | undefined): void => {
      calls.push({ id, type: 'function', function: { name, arguments: '{}' } });
      if (content !== undefined) {
        tools.push({ id: resultId(id), role: 'tool', toolCallId: id, content });
      }
    };
    for (const ui of message.ui ?? []) {
      if (!cards.has(ui.callId)) call(ui.callId, ui.name, JSON.stringify(ui.data));
    }
    const card = message.approval;
    if (card) call(card.callId, card.name, cardResult(card, ran.get(card.callId)));
    const metadata = answerMetadata(message);
    result.push(
      {
        id: message.id,
        role: 'assistant',
        content: message.text,
        ...(calls.length > 0 ? { toolCalls: calls } : {}),
        ...(metadata ? { metadata } : {}),
      },
      ...tools,
    );
  }
  return result;
}

/** The latest answer's card when it still waits, with the fresh handle the history gave it. */
export function pendingCard(messages: readonly HistoryMessage[]): PendingCard | undefined {
  const card = messages.at(-1)?.approval;
  return card?.state === 'pending' && card.handle
    ? { handle: card.handle, callId: card.callId, summary: card.summary }
    : undefined;
}
