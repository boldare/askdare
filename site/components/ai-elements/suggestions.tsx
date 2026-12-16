// Mirrors AI Elements' Suggestions without Tailwind or shadcn/ui.

/** Options the visitor can click instead of typing, as plain text, never Markdown. */
export function Suggestions({
  label,
  items,
  disabled,
  onPick,
}: {
  readonly label: string;
  readonly items: readonly string[];
  readonly disabled: boolean;
  readonly onPick: (text: string) => void;
}) {
  return (
    <ul className="aie-suggestions" aria-label={label}>
      {items.map((item) => (
        <li key={item}>
          <button type="button" disabled={disabled} onClick={() => onPick(item)}>
            {item}
          </button>
        </li>
      ))}
    </ul>
  );
}
