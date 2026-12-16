// Mirrors AI Elements' Tool without Tailwind or shadcn/ui.
import type { ReactNode } from 'react';

/** A tool call under an answer: a card when its tool has one, else a line with its state. */
export function Tool({
  name,
  state,
  card = false,
  children,
}: {
  readonly name: string;
  readonly state: string;
  readonly card?: boolean;
  readonly children: ReactNode;
}) {
  return (
    <div className="aie-tool" data-tool={name} data-state={state} data-card={card}>
      {children}
    </div>
  );
}
