// Mirrors AI Elements' Reasoning without Tailwind or shadcn/ui.

/** An empty reasoning part: askdare never sends reasoning, only that the model is thinking. */
export function Reasoning({ label }: { readonly label: string }) {
  return <p className="aie-reasoning">{label}</p>;
}
