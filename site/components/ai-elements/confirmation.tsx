// Mirrors AI Elements' Confirmation without Tailwind or shadcn/ui.

/** A tool call that waits for the visitor: its summary, and Approve and Decline while pending. */
export function Confirmation({
  summary,
  state,
  status,
  approveLabel,
  declineLabel,
  onAnswer,
}: {
  /** Plain text, never Markdown. */
  readonly summary: string;
  readonly state: 'pending' | 'answered' | 'approved' | 'declined' | 'expired';
  /** What happened to it, once answered. */
  readonly status?: string | undefined;
  readonly approveLabel: string;
  readonly declineLabel: string;
  readonly onAnswer: (approve: boolean) => void;
}) {
  const pending = state === 'pending';
  return (
    <fieldset className="aie-confirmation" data-state={state}>
      <legend>{summary}</legend>
      <div className="aie-confirmation-actions">
        <button type="button" disabled={!pending} onClick={() => onAnswer(true)}>
          {approveLabel}
        </button>
        <button type="button" disabled={!pending} onClick={() => onAnswer(false)}>
          {declineLabel}
        </button>
      </div>
      {status ? <p className="aie-confirmation-status">{status}</p> : null}
    </fieldset>
  );
}
