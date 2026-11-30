import { type ComponentProps, type ReactElement, useId } from 'react';
import { useChatState, useMessage, useStore, useTexts } from './context';

export type ToolApprovalProps = ComponentProps<'div'>;

/**
 * A tool call this answer asks the visitor to approve before it runs (ADR-0038): a group
 * (`tool-approval`, its `data-state` the card's state) labelled by the summary, which shows as
 * plain text, never Markdown, with Approve (`approve`) and Decline (`decline`). The buttons are
 * disabled while a turn runs and once the card is answered; then the outcome shows under the
 * summary, announced to screen readers. Approving or declining starts the bot's next answer. Use
 * it inside `MessageList`; renders nothing on a message without a card.
 */
export function ToolApproval(props: ToolApprovalProps): ReactElement | null {
  const { approval } = useMessage();
  const { actions } = useStore();
  const t = useTexts();
  const id = useId();
  const busy = useChatState((state) => state.busy || state.phase !== 'ready');
  if (!approval) return null;
  const { state, handle } = approval;
  const answer = (approve: boolean) => (
    <button
      type="button"
      data-ask-part={approve ? 'approve' : 'decline'}
      disabled={state !== 'pending' || busy}
      onClick={() => handle && void actions.approve(handle, approve)}
    >
      {t(approve ? 'approval.approve' : 'approval.decline')}
    </button>
  );
  return (
    // biome-ignore lint/a11y/useSemanticElements: a group of buttons that answer, not a form's fieldset
    <div
      data-ask-part="tool-approval"
      data-state={state}
      role="group"
      aria-labelledby={id}
      {...props}
    >
      <p id={id}>{approval.summary}</p>
      {answer(true)}
      {answer(false)}
      {state !== 'pending' && <p role="status">{t(`approval.${state}`)}</p>}
    </div>
  );
}
