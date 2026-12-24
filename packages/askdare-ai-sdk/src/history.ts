import type { HistoryApproval, HistoryMessage } from '@boldare/askdare-client';
import type { AskdareUIMessage } from './types';

type Part = AskdareUIMessage['parts'][number];
type ToolPart = Extract<Part, { readonly toolCallId: string }>;

const isToolPart = (part: Part): part is ToolPart => 'toolCallId' in part;

/** A card's part, as the live stream leaves it in each state. */
function cardPart(card: HistoryApproval, output: unknown, expired: string): ToolPart {
  const base = {
    type: `tool-${card.name}` as const,
    toolCallId: card.callId,
    input: {},
    providerExecuted: true,
  };
  // Only a pending card has a handle. The others keep the call as their approval's id.
  const id = card.handle ?? card.callId;
  switch (card.state) {
    case 'pending':
      return {
        ...base,
        state: 'approval-requested',
        approval: { id, requestReason: card.summary },
      };
    case 'approved':
      return {
        ...base,
        state: 'output-available',
        output,
        approval: { id, approved: true, requestReason: card.summary },
      };
    case 'declined':
      return {
        ...base,
        state: 'output-denied',
        approval: { id, approved: false, requestReason: card.summary },
      };
    default:
      return { ...base, state: 'output-error', errorText: expired };
  }
}

/** Adds one stored answer's parts after `parts`, as its events would have streamed them. */
function addAnswer(parts: Part[], message: HistoryMessage, expired: string): void {
  for (const ui of message.ui ?? []) {
    if (ui.callId === message.approval?.callId) continue;
    const index = parts.findIndex((part) => isToolPart(part) && part.toolCallId === ui.callId);
    const part = parts[index];
    // The run of an approved card: its card's output, in place.
    if (part && isToolPart(part) && part.state === 'output-available') {
      parts[index] = { ...part, output: ui.data };
    } else if (!part) {
      parts.push({
        type: `tool-${ui.name}`,
        toolCallId: ui.callId,
        state: 'output-available',
        input: {},
        output: ui.data,
        providerExecuted: true,
      });
    }
  }
  if (message.text) parts.push({ type: 'text', text: message.text, state: 'done' });
  for (const citation of message.citations) {
    parts.push(
      citation.url
        ? {
            type: 'source-url',
            sourceId: String(citation.index),
            url: citation.url,
            title: citation.title,
          }
        : {
            type: 'source-document',
            sourceId: String(citation.index),
            mediaType: 'application/octet-stream',
            title: citation.title,
          },
    );
  }
  if (message.handoff) {
    parts.push({
      type: 'data-askdare-handoff',
      id: `${message.id}:handoff`,
      data: { state: message.handoff.state },
    });
  }
  for (const form of message.forms ?? []) {
    parts.push({
      type: 'data-askdare-form',
      id: form.callId,
      data: {
        callId: form.callId,
        name: form.name,
        purpose: form.purpose,
        state: form.state,
        ...(form.state === 'open' && form.handle ? { handle: form.handle } : {}),
      },
    });
  }
  if (message.approval) {
    const card = message.approval;
    const ran = message.ui?.find((ui) => ui.callId === card.callId);
    parts.push(cardPart(card, ran?.data ?? null, expired));
  }
  if (message.replies) {
    parts.push({
      type: 'data-askdare-replies',
      id: `${message.id}:replies`,
      data: { items: message.replies },
    });
  }
}

/**
 * A page of `POST /history` as UI messages with the parts the live stream builds, but no reasoning
 * and no tool without a card, which the history doesn't keep. The answer that follows a card, with
 * no visitor message between, goes into the card's message, as it streamed. A person's message from a
 * live chat (ADR-0044) is one of its own.
 */
export function historyMessages(
  messages: readonly HistoryMessage[],
  expired: string,
): AskdareUIMessage[] {
  const result: AskdareUIMessage[] = [];
  /** The message an answer to its card goes on in. */
  let open: { readonly message: AskdareUIMessage; readonly parts: Part[] } | undefined;
  for (const message of messages) {
    if (message.role === 'user') {
      open = undefined;
      result.push({
        id: message.id,
        role: 'user',
        parts: message.text ? [{ type: 'text', text: message.text, state: 'done' }] : [],
        ...(message.attachments > 0
          ? { metadata: { askdare: { attachments: message.attachments } } }
          : {}),
      });
      continue;
    }
    if (message.author === 'person') {
      // A person from the team wrote it in a live chat: never a part of the bot's answer.
      open = undefined;
      const parts: Part[] = [{ type: 'step-start' }];
      addAnswer(parts, message, expired);
      const { author, name } = message;
      result.push({
        id: message.id,
        role: 'assistant',
        parts,
        metadata: { askdare: { author, ...(name ? { name } : {}) } },
      });
      continue;
    }
    let target = open;
    if (!target) {
      const parts: Part[] = [{ type: 'step-start' }];
      const answer: AskdareUIMessage = { id: message.id, role: 'assistant', parts };
      result.push(answer);
      target = { message: answer, parts };
    }
    addAnswer(target.parts, message, expired);
    // A card carries no rating handle. The answer that follows it, merged here, may.
    const { feedback, ai } = message;
    if (feedback || ai) {
      target.message.metadata = {
        askdare: {
          ...target.message.metadata?.askdare,
          ...(feedback ? { feedback } : {}),
          ...(ai ? { ai } : {}),
        },
      };
    }
    open = message.approval ? target : undefined;
  }
  return result;
}
