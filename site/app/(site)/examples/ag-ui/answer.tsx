'use client';

import type { ChatConfig } from '@boldare/askdare/next';
import type { ReactNode } from 'react';
import { Confirmation } from '@/components/ai-elements/confirmation';
import { MessageResponse } from '@/components/ai-elements/message-response';
import { Source, Sources } from '@/components/ai-elements/sources';
import { Tool } from '@/components/ai-elements/tool';
import { ChatForm, type FormData, type FormResult } from '../ai-sdk/chat-form';
import type { Translate } from '../ai-sdk/texts';

/** A part of an assistant-ui message, as far as this page reads it. */
export type Part =
  | { readonly type: 'text'; readonly text: string }
  | {
      readonly type: 'tool-call';
      readonly toolCallId: string;
      readonly toolName: string;
      readonly result?: unknown;
    }
  | { readonly type: 'data'; readonly name: string; readonly data: unknown }
  | { readonly type: string };

/** askdare's fields of a restored answer, in assistant-ui's `metadata.custom.askdare`. */
export type Restored = {
  readonly citations?: readonly { index: number; title: string; url?: string }[];
  readonly replies?: readonly string[];
  readonly handoff?: { readonly state: string };
  readonly forms?: readonly FormData[];
  readonly approval?: { readonly callId: string; readonly summary: string };
};

/** A waiting approval card, as `useAgUiInterrupts()` gives it. */
export type Waiting = {
  readonly id: string;
  readonly toolCallId?: string;
  readonly message?: string;
};

/** The plain text of a message's text parts. */
export const textOf = (parts: readonly Part[]): string =>
  parts.flatMap((part) => ('text' in part && part.type === 'text' ? [part.text] : [])).join(' ');

const value = (data: unknown, key: string): unknown =>
  typeof data === 'object' && data !== null ? (data as Record<string, unknown>)[key] : undefined;

/** One field of a card's data as plain text, or undefined. */
const field = (data: unknown, key: string): string | undefined => {
  const found = value(data, key);
  return typeof found === 'string' || typeof found === 'number' ? String(found) : undefined;
};

/** The site's cards by tool name (ADR-0017's rules): rows of plain text, or none. */
function cardRows(name: string, data: unknown): readonly (readonly [string, string])[] | undefined {
  if (name !== 'get_current_time') return undefined;
  const zone = field(data, 'timeZone');
  const now = field(data, 'now');
  return zone && now
    ? [
        ['Time zone', zone],
        ['Now', now],
      ]
    : undefined;
}

export const handoffText = (t: Translate, state: string): string =>
  t(state === 'requested' ? 'handoff.connecting' : `handoff.${state}`);

/**
 * One answer's parts and askdare's data: text as untrusted Markdown, tool cards by tool name,
 * approval cards from the interrupts, sources, handoff states and forms as plain text.
 */
export function Answer({
  parts,
  restored,
  config,
  t,
  waiting,
  summaries,
  handoff,
  answer,
  submit,
}: {
  readonly parts: readonly Part[];
  readonly restored: Restored | undefined;
  readonly config: ChatConfig;
  readonly t: Translate;
  readonly waiting: readonly Waiting[];
  /** Approval cards' summaries by call, kept once their interrupt is answered. */
  readonly summaries: ReadonlyMap<string, string>;
  /** A handoff state its form settled, over the answer's own. */
  readonly handoff: string | undefined;
  readonly answer: (interruptId: string, approved: boolean) => void;
  readonly submit: (
    handle: string,
    values: Record<string, string | boolean>,
  ) => Promise<FormResult>;
}): ReactNode {
  const sources: { index: number; title: string; url?: string }[] = [
    ...(restored?.citations ?? []),
  ];
  const forms: FormData[] = [...(restored?.forms ?? [])];
  let state = restored?.handoff?.state;
  const body: ReactNode[] = [];
  parts.forEach((part, key) => {
    if (part.type === 'text' && 'text' in part) {
      // biome-ignore lint/suspicious/noArrayIndexKey: parts have no ids, and only grow
      body.push(<MessageResponse key={key}>{part.text}</MessageResponse>);
    } else if (part.type === 'data' && 'name' in part) {
      if (part.name === 'askdare.citation') {
        const url = field(part.data, 'url');
        sources.push({
          index: Number(value(part.data, 'index')),
          title: field(part.data, 'title') ?? '',
          ...(url ? { url } : {}),
        });
      } else if (part.name === 'askdare.handoff') {
        state = field(part.data, 'state');
      } else if (part.name === 'askdare.form') {
        const callId = field(part.data, 'callId') ?? '';
        const handle = field(part.data, 'handle');
        forms.push({
          callId,
          name: field(part.data, 'name') ?? '',
          purpose: (field(part.data, 'purpose') ?? 'lead') as FormData['purpose'],
          state: 'open',
          ...(handle ? { handle } : {}),
        });
      }
    } else if (part.type === 'tool-call' && 'toolCallId' in part) {
      body.push(
        <ToolCall
          key={part.toolCallId}
          part={part}
          t={t}
          waiting={waiting.find((interrupt) => interrupt.toolCallId === part.toolCallId)}
          summary={
            summaries.get(part.toolCallId) ??
            (restored?.approval?.callId === part.toolCallId ? restored.approval.summary : undefined)
          }
          answer={answer}
        />,
      );
    }
  });
  const final = handoff ?? state;
  return (
    <>
      {body}
      {final ? (
        <p className="aie-note" data-part="handoff">
          {handoffText(t, final)}
        </p>
      ) : null}
      {forms.map((form) => (
        <ChatForm key={form.callId} form={form} config={config} t={t} submit={submit} />
      ))}
      {sources.length > 0 ? (
        <Sources label={t('message.sources')}>
          {sources.map((source) => (
            <Source
              key={source.index}
              title={source.title}
              {...(source.url ? { href: source.url } : {})}
            />
          ))}
        </Sources>
      ) : null}
    </>
  );
}

/** A tool call: an approval card, a card the site draws, or a line with the call's state. */
function ToolCall({
  part,
  t,
  waiting,
  summary,
  answer,
}: {
  readonly part: {
    readonly toolCallId: string;
    readonly toolName: string;
    readonly result?: unknown;
  };
  readonly t: Translate;
  readonly waiting: Waiting | undefined;
  readonly summary: string | undefined;
  readonly answer: (interruptId: string, approved: boolean) => void;
}): ReactNode {
  const name = part.toolName;
  const status = value(part.result, 'status');
  if (waiting || summary) {
    const state = waiting
      ? 'pending'
      : part.result === undefined
        ? 'answered'
        : status === 'declined'
          ? 'declined'
          : status === 'expired'
            ? 'expired'
            : 'approved';
    const text = {
      pending: undefined,
      answered: undefined,
      approved: t('approval.approved'),
      declined: t('approval.declined'),
      expired: t('approval.expired'),
    }[state];
    return (
      <Tool name={name} state={state} card>
        <Confirmation
          summary={waiting?.message ?? summary ?? name}
          state={state}
          status={text}
          approveLabel={t('approval.approve')}
          declineLabel={t('approval.decline')}
          onAnswer={(approved) => {
            if (waiting) answer(waiting.id, approved);
          }}
        />
      </Tool>
    );
  }
  const rows = cardRows(name, part.result);
  if (rows) {
    return (
      <Tool name={name} state="done" card>
        <dl>
          {rows.map(([term, text]) => (
            <div key={term} className="ag-ui-row">
              <dt>{term}</dt>
              <dd>{text}</dd>
            </div>
          ))}
        </dl>
      </Tool>
    );
  }
  return (
    <Tool name={name} state={part.result === undefined ? 'running' : 'done'}>
      {part.result === undefined ? t('status.tool', { name }) : `${name}: done`}
    </Tool>
  );
}
