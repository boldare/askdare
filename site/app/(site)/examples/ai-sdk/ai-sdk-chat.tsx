'use client';

import { useChat } from '@ai-sdk/react';
import type { ChatConfig } from '@boldare/askdare/next';
import { type AskdareUIMessage, askdareTransport } from '@boldare/askdare-ai-sdk';
import { lastAssistantMessageIsCompleteWithApprovalResponses } from 'ai';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Conversation, ConversationContent } from '@/components/ai-elements/conversation';
import { Message, MessageContent } from '@/components/ai-elements/message';
import { MessageResponse } from '@/components/ai-elements/message-response';
import { PromptInput } from '@/components/ai-elements/prompt-input';
import { Reasoning } from '@/components/ai-elements/reasoning';
import { Source, Sources } from '@/components/ai-elements/sources';
import { Suggestions } from '@/components/ai-elements/suggestions';
import { ChatForm, type FormData } from './chat-form';
import { useHumanCheck } from './human-check';
import { type Translate, translator } from './texts';
import { isToolPart, ToolPartView } from './tool-part';

type Part = AskdareUIMessage['parts'][number];
type HandoffState = Extract<Part, { type: 'data-askdare-handoff' }>['data']['state'];

const handoffText = (t: Translate, state: HandoffState): string =>
  t(state === 'requested' ? 'handoff.connecting' : `handoff.${state}`);

/** The plain text of an answer, for the live region. */
const plain = (message: AskdareUIMessage | undefined): string =>
  message?.parts.flatMap((part) => (part.type === 'text' ? [part.text] : [])).join(' ') ?? '';

/**
 * The `support` bot through `useChat` and `@boldare/askdare-ai-sdk` (ADR-0043), with the site's
 * components in AI Elements' shape. What askdare's own chat guarantees is the page's job here: the
 * AI notice, safe rendering, accessibility and the human check (decision 5).
 */
export function AiSdkChat({ config }: { readonly config: ChatConfig }) {
  const t = useMemo(() => translator(config), [config]);
  const { humanToken, challenge } = useHumanCheck(config, t('humanCheck.label'));
  const [transport] = useState(() =>
    askdareTransport({ config, ...(humanToken ? { humanToken } : {}) }),
  );
  const { messages, setMessages, sendMessage, addToolApprovalResponse, status, error } =
    useChat<AskdareUIMessage>({
      transport,
      sendAutomaticallyWhen: lastAssistantMessageIsCompleteWithApprovalResponses,
    });
  const [loaded, setLoaded] = useState(false);
  const [notice, setNotice] = useState<string>();
  const [announcement, setAnnouncement] = useState('');
  const [handoff, setHandoff] = useState<{ state?: HandoffState; form?: FormData }>({});
  const busy = !loaded || status === 'submitted' || status === 'streaming';

  // The stored conversation, shared with askdare's own chat on this origin.
  useEffect(() => {
    const controller = new AbortController();
    transport.loadHistory({ signal: controller.signal }).then(
      (page) => {
        setMessages(page.messages);
        setLoaded(true);
      },
      (failure: unknown) => {
        if (controller.signal.aborted) return;
        setNotice(failure instanceof Error ? failure.message : t('error.history'));
        setLoaded(true);
      },
    );
    return () => controller.abort();
  }, [transport, setMessages, t]);

  // Statuses and finished answers, read once by screen readers. Never the stream as it comes.
  // biome-ignore lint/correctness/useExhaustiveDependencies: announced when the status changes
  useEffect(() => {
    if (status === 'submitted') setAnnouncement(t('status.thinking'));
    else if (status === 'ready' && messages.at(-1)?.role === 'assistant') {
      setAnnouncement(plain(messages.at(-1)));
    } else if (status === 'error' && error) setAnnouncement(error.message);
  }, [status]);

  const send = useCallback((text: string) => void sendMessage({ text }), [sendMessage]);

  /** Sends a form's values. A handoff's form also settles the handoff under its answer. */
  const submit = useCallback(
    async (
      messageId: string | undefined,
      handle: string,
      values: Record<string, string | boolean>,
    ) => {
      const result = await transport.submitForm(handle, values);
      if (result.state === 'sent') setAnnouncement(t('form.done'));
      const final = result.state === 'sent' ? result.handoff : undefined;
      if (final && messageId) {
        setMessages((current) =>
          current.map((message) =>
            message.id === messageId
              ? {
                  ...message,
                  parts: message.parts.map((part) =>
                    part.type === 'data-askdare-handoff'
                      ? { ...part, data: { state: final } }
                      : part,
                  ),
                }
              : message,
          ),
        );
      }
      if (final && !messageId) setHandoff({ state: final });
      if (final) setAnnouncement(handoffText(t, final));
      return result;
    },
    [transport, setMessages, t],
  );

  const askForPerson = async (): Promise<void> => {
    setHandoff({ state: 'requested' });
    const result = await transport.handoff();
    if ('error' in result) {
      setHandoff({});
      setNotice(result.error);
      return;
    }
    setHandoff({ state: result.state, ...(result.form ? { form: result.form } : {}) });
    setAnnouncement(handoffText(t, result.state));
  };

  const latest = messages.findLastIndex((message) => message.role === 'assistant');
  const { disclosure } = config.widget;

  return (
    <Conversation label={config.widget.title} className="ai-sdk-chat" data-ready={loaded}>
      <ConversationContent follow={messages}>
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
        {messages.map((message, index) => {
          if (message.role === 'user') {
            const files = message.metadata?.askdare?.attachments;
            return (
              <Message key={message.id} from="user">
                <MessageContent>
                  {plain(message)}
                  {files ? (
                    <span className="aie-note">
                      {' '}
                      {t('message.attachments.other', { count: files })}
                    </span>
                  ) : null}
                </MessageContent>
              </Message>
            );
          }
          if (message.role !== 'assistant') return null;
          const sources = message.parts.filter(
            (part) => part.type === 'source-url' || part.type === 'source-document',
          );
          const replies = message.parts.findLast((part) => part.type === 'data-askdare-replies');
          return (
            <Message
              key={message.id}
              from="assistant"
              data-status={index === messages.length - 1 && busy ? 'streaming' : 'done'}
            >
              <MessageContent>
                {message.parts.map((part, key) => {
                  if (part.type === 'text') {
                    // biome-ignore lint/suspicious/noArrayIndexKey: parts have no ids, and only grow
                    return <MessageResponse key={key}>{part.text}</MessageResponse>;
                  }
                  if (part.type === 'reasoning') {
                    if (part.state !== 'streaming') return null;
                    // biome-ignore lint/suspicious/noArrayIndexKey: parts have no ids, and only grow
                    return <Reasoning key={key} label={t('status.thinking')} />;
                  }
                  if (isToolPart(part)) {
                    return (
                      <ToolPartView
                        key={part.toolCallId}
                        part={part}
                        t={t}
                        onApprove={(id, approved) => void addToolApprovalResponse({ id, approved })}
                      />
                    );
                  }
                  if (part.type === 'data-askdare-handoff') {
                    return (
                      <p key={part.id} className="aie-note" data-part="handoff">
                        {handoffText(t, part.data.state)}
                      </p>
                    );
                  }
                  if (part.type === 'data-askdare-form') {
                    return (
                      <ChatForm
                        key={part.id}
                        form={part.data}
                        config={config}
                        t={t}
                        submit={(handle, values) => submit(message.id, handle, values)}
                      />
                    );
                  }
                  return null;
                })}
              </MessageContent>
              {sources.length > 0 ? (
                <Sources label={t('message.sources')}>
                  {sources.map((part) =>
                    part.type === 'source-url' ? (
                      <Source key={part.sourceId} href={part.url} title={part.title ?? part.url} />
                    ) : part.type === 'source-document' ? (
                      <Source key={part.sourceId} title={part.title} />
                    ) : null,
                  )}
                </Sources>
              ) : null}
              {replies && index === latest ? (
                <Suggestions
                  label={t('message.replies')}
                  items={replies.data.items}
                  disabled={busy}
                  onPick={send}
                />
              ) : null}
            </Message>
          );
        })}
        {handoff.state ? (
          <div className="ai-sdk-handoff">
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
        {error ? <p role="alert">{error.message}</p> : null}
      </ConversationContent>
      <p role="status" className="aie-visually-hidden">
        {announcement}
      </p>
      {config.handoff ? (
        <div className="ai-sdk-actions">
          <button
            type="button"
            disabled={busy || handoff.state === 'requested' || latest < 0}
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
    </Conversation>
  );
}
