'use client';

import * as Chat from '@boldare/askdare/react';
import type { ReactElement } from 'react';
// Types only: the tool runs on the server and never reaches this bundle.
import type { findSlots } from './tools';

/** The free slots as a list, for the chat inside your page or your own page in the iframe. */
function SlotCard({ data }: Chat.ToolRendererProps<typeof findSlots>): ReactElement {
  const { actions, state } = Chat.useChat();
  return (
    <figure className="slot-card">
      <figcaption>Free consultation slots, 30 minutes</figcaption>
      <ul>
        {data.slots.map((slot) => (
          <li key={slot.time}>
            {/* A click is the visitor's own message, as if they had typed it. */}
            <button
              type="button"
              disabled={state.busy}
              onClick={() => void actions.send(slot.label)}
            >
              {slot.label}
            </button>
          </li>
        ))}
      </ul>
    </figure>
  );
}

export const toolRenderers = { find_slots: SlotCard } satisfies Chat.ToolRenderers<
  [typeof findSlots]
>;
