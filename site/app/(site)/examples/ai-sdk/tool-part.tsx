'use client';

import type { AskdareUIMessage } from '@boldare/askdare-ai-sdk';
import { Confirmation } from '@/components/ai-elements/confirmation';
import { Tool } from '@/components/ai-elements/tool';
import type { Translate } from './texts';

type Part = AskdareUIMessage['parts'][number];
export type ToolPart = Extract<Part, { toolCallId: string }>;

export const isToolPart = (part: Part): part is ToolPart => 'toolCallId' in part;

const toolName = (part: ToolPart): string =>
  part.type === 'dynamic-tool' ? part.toolName : part.type.slice('tool-'.length);

/** One field of a card's data as plain text, or undefined. */
const field = (data: unknown, key: string): string | undefined => {
  const value =
    typeof data === 'object' && data !== null ? (data as Record<string, unknown>)[key] : undefined;
  return typeof value === 'string' || typeof value === 'number' ? String(value) : undefined;
};

/** The site's cards by tool name (ADR-0017's rules): rows of plain text, or none. */
function cardRows(name: string, data: unknown): readonly (readonly [string, string])[] | undefined {
  if (name === 'get_current_time') {
    const zone = field(data, 'timeZone');
    const now = field(data, 'now');
    return zone && now
      ? [
          ['Time zone', zone],
          ['Now', now],
        ]
      : undefined;
  }
  if (name === 'get_exchange_rate') {
    const [base, quote, rate, date] = ['base', 'quote', 'rate', 'date'].map((key) =>
      field(data, key),
    );
    return base && quote && rate && date
      ? [
          [`1 ${base}`, `${rate} ${quote}`],
          ['Date', date],
        ]
      : undefined;
  }
  return undefined;
}

/** A tool part: an approval card, a card the site draws, or a line with the call's state. */
export function ToolPartView({
  part,
  t,
  onApprove,
}: {
  readonly part: ToolPart;
  readonly t: Translate;
  readonly onApprove: (id: string, approved: boolean) => void;
}) {
  const name = toolName(part);
  if (part.approval) {
    const { approval } = part;
    const state =
      part.state === 'approval-requested'
        ? 'pending'
        : part.state === 'approval-responded'
          ? 'answered'
          : part.state === 'output-denied'
            ? 'declined'
            : 'approved';
    const status = { approved: t('approval.approved'), declined: t('approval.declined') };
    return (
      <Tool name={name} state={part.state} card>
        <Confirmation
          summary={approval.requestReason ?? name}
          state={state}
          status={state === 'approved' || state === 'declined' ? status[state] : undefined}
          approveLabel={t('approval.approve')}
          declineLabel={t('approval.decline')}
          onAnswer={(approved) => onApprove(approval.id, approved)}
        />
      </Tool>
    );
  }
  const rows = part.state === 'output-available' ? cardRows(name, part.output) : undefined;
  if (rows) {
    return (
      <Tool name={name} state={part.state} card>
        <dl>
          {rows.map(([term, value]) => (
            <div key={term} className="ai-sdk-row">
              <dt>{term}</dt>
              <dd>{value}</dd>
            </div>
          ))}
        </dl>
      </Tool>
    );
  }
  return (
    <Tool name={name} state={part.state}>
      {part.state === 'output-error'
        ? part.errorText
        : part.state === 'output-available'
          ? `${name}: done`
          : t('status.tool', { name })}
    </Tool>
  );
}
