import { type BaseEvent, EventType } from '@ag-ui/client';
import { type ProtocolEvent, type SettledTool, StepTools } from '@boldare/askdare-client';
import { cardInterrupt, type PendingCard, resultId } from './interrupt';

/** Never the server's details: the app shows its own text for a failed tool. */
const TOOL_ERROR = JSON.stringify({ status: 'error' });

/** The run this mapper's events belong to. */
export interface RunIds {
  readonly threadId: string;
  readonly runId: string;
}

/**
 * Turns one answer's protocol events into AG-UI events, as ADR-0043's AG-UI table says, and ends
 * the run at `message.end`. Errors aren't mapped here: the agent ends the run with them.
 */
export class EventMapper {
  readonly #run: RunIds;
  readonly #now: () => number;
  readonly #tools = new StepTools();
  /** Calls that have their `TOOL_CALL_START`. */
  readonly #calls = new Set<string>();
  /** Calls whose result is final: a failed call's, or a declined card's. */
  readonly #closed = new Set<string>();
  /** Calls whose result went out, and whether it held a card's data. */
  readonly #outputs = new Map<string, boolean>();
  #messageId = '';
  #text: string | undefined;
  /** Text segments of the answer so far, and whether a tool call came after the last one. */
  #segments = 0;
  #split = false;
  #reasoning: string | undefined;
  #reasonings = 0;
  #card: PendingCard | undefined;

  /**
   * `answered` is the card a resumed run answers. Its call has a tool call already. Approved, the
   * server's own status settles it. Declined, its result is final.
   */
  constructor(
    run: RunIds,
    answered?: { readonly callId: string; readonly approved: boolean },
    now: () => number = Date.now,
  ) {
    this.#run = run;
    this.#now = now;
    if (answered) this.#calls.add(answered.callId);
    if (answered && !answered.approved) this.#closed.add(answered.callId);
  }

  /** The card this answer ends with, once it came. */
  get card(): PendingCard | undefined {
    return this.#card;
  }

  /** The events for the answer's next event. `message.end` adds `RUN_FINISHED`. */
  push(event: ProtocolEvent): BaseEvent[] {
    const events: BaseEvent[] = [];
    for (const tool of this.#tools.push(event)) this.#result(events, tool);
    switch (event.type) {
      case 'message.start':
        this.#messageId = event.messageId;
        break;
      case 'reasoning':
        this.#endText(events);
        this.#endReasoning(events);
        if (event.state === 'started') {
          this.#reasonings += 1;
          this.#reasoning = `${this.#messageId}:reasoning-${this.#reasonings}`;
          events.push({ type: EventType.REASONING_START, messageId: this.#reasoning });
        }
        break;
      case 'text.delta':
        if (!this.#text) {
          this.#text = this.#textId();
          events.push({
            type: EventType.TEXT_MESSAGE_START,
            messageId: this.#text,
            role: 'assistant',
          });
        }
        events.push({
          type: EventType.TEXT_MESSAGE_CONTENT,
          messageId: this.#text,
          delta: event.delta,
        });
        break;
      case 'citation':
        // Citations annotate the text around them, so they don't end it.
        events.push(this.#custom('askdare.citation', event));
        break;
      case 'tool.status':
        if (this.#closed.has(event.callId)) break;
        this.#start(events, event.callId, event.name);
        if (event.state === 'error') {
          events.push(this.#resultEvent(event.callId, TOOL_ERROR));
          this.#closed.add(event.callId);
        }
        break;
      case 'replies':
        this.#endText(events);
        events.push(this.#custom('askdare.replies', event));
        break;
      case 'handoff':
        this.#endText(events);
        // Picked, not passed whole: `askdare.handoff` is documented as `{ messageId, state }`, and
        // the agent doesn't carry the site's words while nobody is available (ADR-0056).
        events.push({
          type: EventType.CUSTOM,
          name: 'askdare.handoff',
          value: { messageId: event.messageId, state: event.state },
        });
        break;
      case 'form':
        this.#endText(events);
        events.push(this.#custom('askdare.form', event));
        break;
      case 'tool.approval':
        this.#start(events, event.callId, event.name);
        this.#card = {
          handle: event.handle,
          callId: event.callId,
          summary: event.summary,
          issuedAt: this.#now(),
        };
        break;
      case 'message.end': {
        this.#endText(events);
        this.#endReasoning(events);
        // A call the server never settled would wait for the app as a client tool.
        for (const callId of this.#calls) {
          if (
            callId !== this.#card?.callId &&
            !this.#outputs.has(callId) &&
            !this.#closed.has(callId)
          ) {
            events.push(this.#resultEvent(callId, 'null'));
            this.#outputs.set(callId, false);
          }
        }
        const result = {
          reason: event.reason,
          ...(event.feedback ? { feedback: event.feedback } : {}),
          ...(event.ai ? { ai: event.ai } : {}),
        };
        events.push({
          type: EventType.RUN_FINISHED,
          ...this.#run,
          result,
          ...(this.#card
            ? { outcome: { type: 'interrupt', interrupts: [cardInterrupt(this.#card)] } }
            : {}),
        });
        break;
      }
      default:
        // conversation.created, user.ack, tool.ui (settled above), error (the agent's),
        // handoff.offer (the agent doesn't carry it, ADR-0056) and types a later server adds.
        break;
    }
    return events;
  }

  /**
   * The ID of the next text segment. The first is the answer's `messageId`. A segment after a tool
   * call gets its own, so AG-UI clients that key text by message ID keep it after the call.
   */
  #textId(): string {
    this.#segments += 1;
    const id =
      this.#segments === 1 || !this.#split
        ? this.#messageId
        : `${this.#messageId}:text-${this.#segments}`;
    this.#split = false;
    return id;
  }

  #custom(name: string, event: ProtocolEvent): BaseEvent {
    const { type: _type, ...value } = event;
    return { type: EventType.CUSTOM, name, value };
  }

  #endText(events: BaseEvent[]): void {
    if (!this.#text) return;
    events.push({ type: EventType.TEXT_MESSAGE_END, messageId: this.#text });
    this.#text = undefined;
  }

  #endReasoning(events: BaseEvent[]): void {
    if (!this.#reasoning) return;
    events.push({ type: EventType.REASONING_END, messageId: this.#reasoning });
    this.#reasoning = undefined;
  }

  /** The call's tool call, after the open text, unless it has one. Arguments stay on the server. */
  #start(events: BaseEvent[], toolCallId: string, toolCallName: string): void {
    if (this.#calls.has(toolCallId)) return;
    this.#calls.add(toolCallId);
    this.#endText(events);
    this.#split = true;
    events.push(
      {
        type: EventType.TOOL_CALL_START,
        toolCallId,
        toolCallName,
        parentMessageId: this.#messageId,
      },
      { type: EventType.TOOL_CALL_END, toolCallId },
    );
  }

  #resultEvent(callId: string, content: string): BaseEvent {
    return {
      type: EventType.TOOL_CALL_RESULT,
      messageId: resultId(callId),
      toolCallId: callId,
      content,
    };
  }

  /**
   * The call's result. A card that comes after its call settled with `null` replaces it: a bot
   * that checks answers sends cards at the turn's end (docs/guardrails.md).
   */
  #result(events: BaseEvent[], tool: SettledTool): void {
    const sent = this.#outputs.get(tool.callId);
    if (this.#closed.has(tool.callId) || sent === true || (sent === false && tool.data === null)) {
      return;
    }
    this.#start(events, tool.callId, tool.name);
    events.push(this.#resultEvent(tool.callId, JSON.stringify(tool.data)));
    this.#outputs.set(tool.callId, tool.data !== null);
  }
}
