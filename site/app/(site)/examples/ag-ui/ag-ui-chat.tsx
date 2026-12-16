'use client';

import {
  AssistantRuntimeProvider,
  MessagePrimitive,
  type ThreadHistoryAdapter,
  ThreadPrimitive,
  useAuiState,
} from '@assistant-ui/react';
import {
  type AgUiAssistantRuntime,
  useAgUiInterrupts,
  useAgUiRuntime,
  useAgUiSteerAway,
  useAgUiSubmitInterruptResponses,
} from '@assistant-ui/react-ag-ui';
import type { ChatConfig } from '@boldare/askdare/next';
import { AskdareAgent } from '@boldare/askdare-ag-ui';
import { type ReactElement, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { PromptInput } from '@/components/ai-elements/prompt-input';
import { Suggestions } from '@/components/ai-elements/suggestions';
import { ChatForm, type FormData } from '../ai-sdk/chat-form';
import { useHumanCheck } from '../ai-sdk/human-check';
import { type Translate, translator } from '../ai-sdk/texts';
import { Answer, handoffText, type Part, type Restored, textOf } from './answer';

/**
 * Restores the thread after a reload: no messages of its own, and `unstable_resume` makes
 * assistant-ui call `connectAgent()`, which loads the stored conversation and a waiting card.
 */
const HISTORY: ThreadHistoryAdapter = {
  load: async () => ({ messages: [], unstable_resume: true }),
  append: async () => {},
};

type Custom = { readonly custom?: { readonly askdare?: Restored & { attachments?: number } } };

/**
 * The `support` bot through assistant-ui's AG-UI runtime and `@boldare/askdare-ag-ui` (ADR-0043).
 * What askdare's own chat guarantees is the page's job here: the AI notice, safe rendering,
 * accessibility and the human check (decision 5).
 */
export function AgUiChat({ config }: { readonly config: ChatConfig }) {
  const t = useMemo(() => translator(config), [config]);
  const { humanToken, challenge } = useHumanCheck(config, t('humanCheck.label'));
  // Set once the first run, connectAgent() restoring the thread, has ended.
  const [restored, setRestored] = useState(false);
  // One agent for the page's life: it holds the conversation's session.
  const [agent] = useState(() => {
    const created = new AskdareAgent({ config, ...(humanToken ? { humanToken } : {}) });
    created.subscribe({ onRunFinalized: () => setRestored(true) });
    return created;
  });
  const [notice, setNotice] = useState<string>();
  const runtime = useAgUiRuntime({
    agent,
    adapters: { history: HISTORY },
    onError: (error) => setNotice(error.message),
  });
  return (
    <AssistantRuntimeProvider runtime={runtime}>
      <Thread
        agent={agent}
        runtime={runtime}
        config={config}
        t={t}
        challenge={challenge}
        notice={notice}
        setNotice={setNotice}
        restored={restored}
      />
    </AssistantRuntimeProvider>
  );
}

function Thread({
  agent,
  runtime,
  config,
  t,
  challenge,
  notice,
  setNotice,
  restored,
}: {
  readonly agent: AskdareAgent;
  readonly runtime: AgUiAssistantRuntime;
  readonly config: ChatConfig;
  readonly t: Translate;
  readonly challenge: ReactElement | null;
  readonly notice: string | undefined;
  readonly setNotice: (notice: string | undefined) => void;
  readonly restored: boolean;
}) {
  const loading = useAuiState((state) => state.thread.isLoading);
  const running = useAuiState((state) => state.thread.isRunning);
  const messages = useAuiState((state) => state.thread.messages);
  const interrupts = useAgUiInterrupts();
  const respond = useAgUiSubmitInterruptResponses();
  const steerAway = useAgUiSteerAway();
  const [announcement, setAnnouncement] = useState('');
  const [handoffs, setHandoffs] = useState<ReadonlyMap<string, string>>(new Map());
  const [handoff, setHandoff] = useState<{ state?: string; form?: FormData }>({});
  // An answered card keeps its summary: the interrupt that carried it is gone.
  const summaries = useRef(new Map<string, string>());
  for (const interrupt of interrupts) {
    if (interrupt.toolCallId && interrupt.message) {
      summaries.current.set(interrupt.toolCallId, interrupt.message);
    }
  }
  const busy = !restored || loading || running;
  const shown = messages.filter(
    (message) =>
      message.role !== 'assistant' ||
      message.content.length > 0 ||
      message.status?.type === 'running',
  );
  const latest = shown.findLast((message) => message.role === 'assistant');

  // A finished answer, read once by screen readers. Never the stream as it comes.
  const was = useRef(running);
  useEffect(() => {
    if (running && !was.current) setAnnouncement(t('status.thinking'));
    if (!running && was.current && latest) {
      setAnnouncement(textOf(latest.content as readonly Part[]));
    }
    was.current = running;
  }, [running, latest, t]);

  /** A new visitor message: while a card waits, it cancels the card, as askdare's own chat does. */
  const send = useCallback(
    (text: string) => {
      setNotice(undefined);
      if (interrupts.length > 0) void steerAway(text);
      else void runtime.thread.append({ role: 'user', content: [{ type: 'text', text }] });
    },
    [interrupts.length, runtime, steerAway, setNotice],
  );

  const answer = (interruptId: string, approved: boolean): void => {
    void respond([{ interruptId, status: 'resolved', payload: { approved } }]);
  };

  /** Sends a form's values. A handoff's form also settles the handoff above it. */
  const submit = async (
    messageId: string | undefined,
    handle: string,
    values: Record<string, string | boolean>,
  ) => {
    const result = await agent.submitForm(handle, values);
    if (result.state === 'sent') setAnnouncement(t('form.done'));
    const final = result.state === 'sent' ? result.handoff : undefined;
    if (final && messageId) setHandoffs((current) => new Map(current).set(messageId, final));
    if (final && !messageId) setHandoff({ state: final });
    if (final) setAnnouncement(handoffText(t, final));
    return result;
  };

  const askForPerson = async (): Promise<void> => {
    setHandoff({ state: 'requested' });
    const result = await agent.handoff();
    if ('error' in result) {
      setHandoff({});
      setNotice(result.error);
      return;
    }
    setHandoff({ state: result.state, ...(result.form ? { form: result.form } : {}) });
    setAnnouncement(handoffText(t, result.state));
  };

  const { disclosure } = config.widget;
  const replies = (() => {
    if (!latest) return undefined;
    const part = (latest.content as readonly Part[]).findLast(
      (candidate) =>
        candidate.type === 'data' && 'name' in candidate && candidate.name === 'askdare.replies',
    );
    const items = part && 'data' in part ? (part.data as { items?: unknown }).items : undefined;
    return Array.isArray(items)
      ? items.filter((item): item is string => typeof item === 'string')
      : (latest.metadata as Custom).custom?.askdare?.replies;
  })();

  return (
    <ThreadPrimitive.Root asChild>
      <section
        aria-label={config.widget.title}
        className="aie-conversation ag-ui-chat"
        data-ready={restored && !loading}
      >
        <ThreadPrimitive.Viewport className="aie-conversation-content">
          {disclosure === false ? null : (
            <p className="aie-notice aie-note" data-part="notice">
              {t('disclosure.text')}
              {disclosure.privacyUrl ? (
                <>
                  {' '}
                  <a href={disclosure.privacyUrl}>{t('disclosure.privacy')}</a>
                </>
              ) : null}
            </p>
          )}
          <ThreadPrimitive.Messages>
            {({ message }) => {
              const custom = (message.metadata as Custom).custom?.askdare;
              if (message.role === 'user') {
                const files = custom?.attachments;
                return (
                  <MessagePrimitive.Root className="aie-message" data-from="user">
                    <div className="aie-message-content">
                      {textOf(message.content as readonly Part[])}
                      {files ? (
                        <span className="aie-note">
                          {' '}
                          {t('message.attachments.other', { count: files })}
                        </span>
                      ) : null}
                    </div>
                  </MessagePrimitive.Root>
                );
              }
              if (message.role !== 'assistant' || !shown.includes(message)) return null;
              return (
                <MessagePrimitive.Root
                  className="aie-message"
                  data-from="assistant"
                  data-status={message.status?.type === 'running' ? 'streaming' : 'done'}
                >
                  <div className="aie-message-content">
                    <Answer
                      parts={message.content as readonly Part[]}
                      restored={custom}
                      config={config}
                      t={t}
                      waiting={interrupts}
                      summaries={summaries.current}
                      handoff={handoffs.get(message.id)}
                      answer={answer}
                      submit={(handle, values) => submit(message.id, handle, values)}
                    />
                  </div>
                  {replies && message.id === latest?.id ? (
                    <Suggestions
                      label={t('message.replies')}
                      items={replies}
                      disabled={busy}
                      onPick={send}
                    />
                  ) : null}
                </MessagePrimitive.Root>
              );
            }}
          </ThreadPrimitive.Messages>
          {handoff.state ? (
            <div className="ag-ui-handoff">
              <p className="aie-note" data-part="handoff">
                {handoffText(t, handoff.state)}
              </p>
              {handoff.form && handoff.state === 'requested' ? (
                <ChatForm
                  form={handoff.form}
                  config={config}
                  t={t}
                  submit={(handle, values) => submit(undefined, handle, values)}
                />
              ) : null}
            </div>
          ) : null}
          {challenge}
          {notice ? <p role="alert">{notice}</p> : null}
        </ThreadPrimitive.Viewport>
        <p role="status" className="aie-visually-hidden">
          {announcement}
        </p>
        {config.handoff ? (
          <div className="ag-ui-actions">
            <button
              type="button"
              disabled={busy || handoff.state === 'requested' || !latest}
              onClick={() => void askForPerson()}
            >
              {t('handoff.button')}
            </button>
          </div>
        ) : null}
        <PromptInput
          label={t('composer.placeholder')}
          placeholder={config.widget.placeholder}
          sendLabel={t('composer.send')}
          disabled={busy}
          onSend={send}
        />
      </section>
    </ThreadPrimitive.Root>
  );
}
