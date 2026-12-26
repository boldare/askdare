import { type ProtocolEvent, type SettledTool, StepTools } from '@boldare/askdare-client';
import type { FinishReason, UIMessageChunk } from 'ai';

/** Never the server's details: the app shows its own text for a failed tool. */
const TOOL_ERROR = 'The tool failed.';

const FINISH_REASONS: Readonly<Record<string, FinishReason>> = {
  completed: 'stop',
  max_output_tokens: 'length',
  content_filter: 'content-filter',
};

/** The card an approval answers, which the answer continues (ADR-0043, finding 1). */
export interface AnsweredCard {
  readonly toolCallId: string;
  readonly approved: boolean;
}

/**
 * Turns one answer's protocol events into UI message chunks, as ADR-0043's AI SDK table says.
 * Errors aren't chunks: the transport fails the stream with them.
 */
export class ChunkMapper {
  readonly #card: AnsweredCard | undefined;
  readonly #tools = new StepTools();
  /** Calls that have a tool part. */
  readonly #calls = new Set<string>();
  /** Calls whose part is final: a declined card's output and a failed call's never come. */
  readonly #closed = new Set<string>();
  /** Calls whose output went out, and whether it held a card's data. */
  readonly #outputs = new Map<string, boolean>();
  #messageId = '';
  #parts = 0;
  #step = false;
  #text: string | undefined;
  #reasoning: string | undefined;

  constructor(card?: AnsweredCard) {
    this.#card = card;
    if (card) this.#calls.add(card.toolCallId);
  }

  /** The chunks for the answer's next event. */
  push(event: ProtocolEvent): UIMessageChunk[] {
    const chunks: UIMessageChunk[] = [];
    for (const tool of this.#tools.push(event)) this.#output(chunks, tool);
    switch (event.type) {
      case 'message.start':
        this.#messageId = event.messageId;
        if (this.#card) {
          if (!this.#card.approved) {
            chunks.push({ type: 'tool-output-denied', toolCallId: this.#card.toolCallId });
            this.#closed.add(this.#card.toolCallId);
          }
          chunks.push({ type: 'start' });
        } else {
          chunks.push({ type: 'start', messageId: event.messageId }, { type: 'start-step' });
          this.#step = true;
        }
        break;
      case 'reasoning':
        if (event.state === 'started') {
          this.#endText(chunks);
          this.#endReasoning(chunks);
          this.#reasoning = this.#id('reasoning');
          chunks.push({ type: 'reasoning-start', id: this.#reasoning });
        } else {
          this.#endReasoning(chunks);
        }
        break;
      case 'text.delta':
        if (!this.#text) {
          this.#text = this.#id('text');
          chunks.push({ type: 'text-start', id: this.#text });
        }
        chunks.push({ type: 'text-delta', id: this.#text, delta: event.delta });
        break;
      case 'citation':
        // Sources annotate the text around them, so they don't split it into parts.
        chunks.push(
          event.url
            ? {
                type: 'source-url',
                sourceId: String(event.index),
                url: event.url,
                title: event.title,
              }
            : {
                type: 'source-document',
                sourceId: String(event.index),
                mediaType: 'application/octet-stream',
                title: event.title,
              },
        );
        break;
      case 'tool.status':
        if (this.#closed.has(event.callId)) break;
        this.#input(chunks, event.callId, event.name);
        if (event.state === 'error') {
          chunks.push({
            type: 'tool-output-error',
            toolCallId: event.callId,
            errorText: TOOL_ERROR,
          });
          this.#closed.add(event.callId);
        }
        break;
      case 'replies':
        this.#endText(chunks);
        chunks.push({
          type: 'data-askdare-replies',
          id: `${this.#messageId}:replies`,
          data: { items: event.items },
        });
        break;
      case 'handoff':
        this.#endText(chunks);
        chunks.push({
          type: 'data-askdare-handoff',
          id: `${this.#messageId}:handoff`,
          data: { state: event.state },
        });
        break;
      case 'form':
        this.#endText(chunks);
        chunks.push({
          type: 'data-askdare-form',
          id: event.callId,
          data: {
            callId: event.callId,
            name: event.name,
            handle: event.handle,
            purpose: event.purpose,
            state: 'open',
          },
        });
        break;
      case 'tool.approval':
        this.#input(chunks, event.callId, event.name);
        chunks.push({
          type: 'tool-approval-request',
          toolCallId: event.callId,
          approvalId: event.handle,
          reason: event.summary,
        });
        break;
      case 'message.end':
        this.#endText(chunks);
        this.#endReasoning(chunks);
        this.#settleCard(chunks);
        if (this.#step) chunks.push({ type: 'finish-step' });
        chunks.push({
          type: 'finish',
          finishReason: FINISH_REASONS[event.reason] ?? 'other',
          messageMetadata: {
            askdare: {
              reason: event.reason,
              ...(event.feedback ? { feedback: event.feedback } : {}),
              ...(event.ai ? { ai: event.ai } : {}),
            },
          },
        });
        break;
      default:
        // conversation.created, user.ack, tool.ui (settled above), handoff.offer (the transport
        // doesn't carry it, ADR-0056) and types a later server adds.
        break;
    }
    return chunks;
  }

  #id(kind: string): string {
    this.#parts += 1;
    return `${this.#messageId}:${kind}-${this.#parts}`;
  }

  #endText(chunks: UIMessageChunk[]): void {
    if (!this.#text) return;
    chunks.push({ type: 'text-end', id: this.#text });
    this.#text = undefined;
  }

  #endReasoning(chunks: UIMessageChunk[]): void {
    if (!this.#reasoning) return;
    chunks.push({ type: 'reasoning-end', id: this.#reasoning });
    this.#reasoning = undefined;
  }

  /**
   * An approved card whose call never reported back settles with no data. Left as answered,
   * `sendAutomaticallyWhen` would send the same approval again after every answer.
   */
  #settleCard(chunks: UIMessageChunk[]): void {
    const id = this.#card?.toolCallId;
    if (id === undefined || this.#closed.has(id) || this.#outputs.has(id)) return;
    chunks.push({ type: 'tool-output-available', toolCallId: id, output: null });
  }

  /**
   * The call's tool part after the open text, unless it has one. `providerExecuted`, since the
   * server runs every tool: `useChat` never calls the app's `onToolCall` for it.
   */
  #input(chunks: UIMessageChunk[], toolCallId: string, toolName: string): void {
    if (this.#calls.has(toolCallId)) return;
    this.#calls.add(toolCallId);
    this.#endText(chunks);
    chunks.push({
      type: 'tool-input-available',
      toolCallId,
      toolName,
      input: {},
      providerExecuted: true,
    });
  }

  /**
   * The call's output. A card that comes after its call settled with `null` replaces it in the same
   * part: a bot that checks answers sends cards at the turn's end, after reasoning and other tools'
   * status went out (docs/guardrails.md).
   */
  #output(chunks: UIMessageChunk[], tool: SettledTool): void {
    const sent = this.#outputs.get(tool.callId);
    if (this.#closed.has(tool.callId) || sent === true || (sent === false && tool.data === null)) {
      return;
    }
    this.#input(chunks, tool.callId, tool.name);
    chunks.push({ type: 'tool-output-available', toolCallId: tool.callId, output: tool.data });
    this.#outputs.set(tool.callId, tool.data !== null);
  }
}
