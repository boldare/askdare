import type { ProtocolEvent } from '../../askdare/src/protocol/events';

/** A tool call whose output is known: its `tool.ui` data, or null when it sent none. */
export interface SettledTool {
  readonly callId: string;
  readonly name: string;
  readonly data: unknown;
}

/**
 * Holds each call's `tool.status` `done` until its step settles (ADR-0043, finding 2). The server
 * sends every call's status before any `tool.ui`, `form` or `tool.approval` of the step, so a
 * call's output is known only once another kind of event comes, or the answer ends.
 *
 * A bot that checks answers holds `tool.ui` back to the turn's end while reasoning and tool status
 * still stream (docs/guardrails.md), so a card can come after its call settled with null. It is
 * returned on its own then, and the adapter replaces the call's output, as askdare's own chat
 * attaches a late card.
 */
export class StepTools {
  readonly #held = new Map<string, { readonly name: string; data: unknown }>();

  /** Feeds the answer's next event. Returns the calls it settles, in the order they finished. */
  push(event: ProtocolEvent): readonly SettledTool[] {
    switch (event.type) {
      case 'tool.status':
        if (event.state === 'done') this.#held.set(event.callId, { name: event.name, data: null });
        return [];
      case 'tool.ui': {
        const held = this.#held.get(event.callId);
        if (!held) return [{ callId: event.callId, name: event.name, data: event.data }];
        held.data = event.data;
        return [];
      }
      case 'form':
      case 'tool.approval':
        return [];
      default:
        return this.flush();
    }
  }

  /** Settles every held call, as the end of an answer does. */
  flush(): readonly SettledTool[] {
    const settled = [...this.#held].map(([callId, { name, data }]) => ({ callId, name, data }));
    this.#held.clear();
    return settled;
  }
}
