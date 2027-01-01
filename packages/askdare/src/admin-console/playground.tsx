/** @jsxImportSource preact */
/**
 * Real turns with a bot, as a test visitor (ADR-0032, decision 7). The browser holds a sealed
 * reference to the conversation, never its ID, and deletes it when the page closes.
 */
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { send, stream } from './api';
import { type Message, Thread } from './thread';
import type { BotView, Citation, FormSpec, HandoffPreview, VersionView } from './types';
import { describeError, Icon } from './ui';

const STOPPED: Readonly<Record<string, string>> = {
  max_steps: 'The answer stopped at the bot’s step limit (limits.maxSteps).',
  max_output_tokens: 'The answer stopped at the output token limit (limits.maxOutputTokens).',
  timeout: 'The answer timed out (limits.turnTimeoutMs).',
  content_filter: 'The provider’s content filter stopped the answer.',
  aborted: 'The answer was stopped.',
};

const widgetOf = (bot: BotView | undefined): Record<string, unknown> =>
  (bot?.['widget'] as Record<string, unknown> | undefined) ?? {};

/** The bot's prompt versions by name, its own first (ADR-0039). */
const versionNames = (bot: BotView | undefined): readonly string[] =>
  Array.isArray(bot?.['versions'])
    ? (bot['versions'] as VersionView[]).map((version) => version.name)
    : [];

export function Playground(props: { readonly bots: readonly BotView[] }) {
  const [botId, setBotId] = useState(props.bots[0]?.id ?? '');
  /** The prompt version to run, empty for the bot's own. A conversation keeps its first. */
  const [version, setVersion] = useState('');
  const [messages, setMessages] = useState<readonly Message[]>([]);
  const [busy, setBusy] = useState(false);
  const conversation = useRef<string | undefined>(undefined);
  /** Counts forgotten conversations: a turn started before a forget no longer owns the thread. */
  const generation = useRef(0);
  const thread = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const bot = props.bots.find((candidate) => candidate.id === botId);
  const widget = widgetOf(bot);
  const starters = Array.isArray(widget['starters']) ? (widget['starters'] as string[]) : [];
  const greeting = typeof widget['greeting'] === 'string' ? widget['greeting'] : '';
  const forms = (bot?.['forms'] as Record<string, FormSpec> | null | undefined) ?? {};
  const versions = versionNames(bot);

  const forget = (keepalive = false): void => {
    const reference = conversation.current;
    conversation.current = undefined;
    generation.current += 1;
    // Best effort: retention removes what this misses.
    if (reference) void send('delete', { conversation: reference }, keepalive).catch(() => {});
  };
  // biome-ignore lint/correctness/useExhaustiveDependencies: `forget` reads a ref, never stale
  useEffect(() => {
    const leave = (): void => forget(true);
    addEventListener('pagehide', leave);
    return () => {
      removeEventListener('pagehide', leave);
      // Leaving the view ends the test conversation too.
      forget(true);
    };
  }, []);

  // Follows the answer as it streams, unless the reader scrolled up.
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs on each change of the thread
  useLayoutEffect(() => {
    const element = thread.current;
    if (element && element.scrollHeight - element.scrollTop - element.clientHeight < 160) {
      element.scrollTop = element.scrollHeight;
    }
  }, [messages]);

  const restart = (): void => {
    forget();
    setMessages([]);
    input.current?.focus();
  };

  const ask = async (text: string): Promise<void> => {
    const asked = generation.current;
    setBusy(true);
    setMessages((current) => [
      ...current.map((message) => (message.replies ? { ...message, replies: undefined } : message)),
      { role: 'user', text },
      { role: 'assistant', text: '', pending: true },
    ]);
    /** Changes the answer being written: always the last assistant message. */
    const patch = (change: (message: Message) => Message): void =>
      setMessages((current) => {
        const index = current.findLastIndex((message) => message.role === 'assistant');
        const answer = current[index];
        if (!answer) return current;
        return [...current.slice(0, index), change(answer), ...current.slice(index + 1)];
      });
    try {
      await stream(
        'message',
        {
          botId,
          text,
          ...(version ? { version } : {}),
          ...(conversation.current ? { conversation: conversation.current } : {}),
        },
        (event) => {
          if (generation.current !== asked) {
            // The view was left or restarted mid-answer: delete the conversation this turn made,
            // and keep its events out of the next one.
            const reference = event['resumeToken'];
            if (event.type === 'message.end' && typeof reference === 'string') {
              void send('delete', { conversation: reference }, true).catch(() => {});
            }
            return;
          }
          switch (event.type) {
            case 'text.delta':
              patch((m) => ({ ...m, text: m.text + String(event['delta']) }));
              break;
            case 'citation': {
              const citation = event as unknown as Citation;
              patch((m) => ({
                ...m,
                citations: [
                  ...(m.citations ?? []),
                  { index: citation.index, title: citation.title, url: citation.url },
                ],
              }));
              break;
            }
            case 'tool.status':
              if (event['state'] === 'running') {
                const name = String(event['name']);
                patch((m) =>
                  m.tools?.includes(name) ? m : { ...m, tools: [...(m.tools ?? []), name] },
                );
              }
              break;
            case 'replies':
              patch((m) => ({ ...m, replies: event['items'] as string[] }));
              break;
            case 'handoff':
              patch((m) => ({ ...m, handoff: String(event['state']) }));
              break;
            case 'console.handoff': {
              const { type: _type, ...preview } = event;
              patch((m) => ({ ...m, preview: preview as unknown as HandoffPreview }));
              break;
            }
            case 'tool.approval':
              patch((m) => ({
                ...m,
                approval: { name: String(event['name']), summary: String(event['summary']) },
              }));
              break;
            case 'form': {
              const form = {
                name: String(event['name']),
                purpose: String(event['purpose']),
                state: 'open',
              };
              patch((m) => ({ ...m, forms: [...(m.forms ?? []), form] }));
              break;
            }
            case 'conversation.created':
            case 'message.end': {
              const reference = event['resumeToken'];
              if (typeof reference === 'string') conversation.current = reference;
              if (event.type === 'message.end') {
                const note = STOPPED[String(event['reason'])];
                patch((m) => ({ ...m, pending: false, ...(note ? { note } : {}) }));
              }
              break;
            }
            case 'error':
              setMessages((current) => [
                ...current,
                { role: 'error', text: String(event['message']) },
              ]);
              break;
          }
        },
      );
    } catch (failure) {
      if (generation.current === asked) {
        setMessages((current) => [...current, { role: 'error', text: describeError(failure) }]);
      }
    } finally {
      if (generation.current === asked) patch((m) => (m.pending ? { ...m, pending: false } : m));
      setBusy(false);
    }
  };

  const submit = (): void => {
    const field = input.current;
    const text = field?.value.trim() ?? '';
    if (!field || !text || busy) return;
    field.value = '';
    void ask(text);
  };

  return (
    <div class="ac-playground">
      <div class="ac-toolbar">
        <label class="ac-field ac-inline">
          <span>Bot</span>
          <select
            value={botId}
            disabled={busy}
            onChange={(event) => {
              forget();
              setMessages([]);
              setVersion('');
              setBotId((event.currentTarget as HTMLSelectElement).value);
            }}
          >
            {props.bots.map((item) => (
              <option key={item.id} value={item.id}>
                {item.id}
              </option>
            ))}
          </select>
        </label>
        {versions.length > 1 && (
          // Another version starts another conversation: a conversation keeps its version.
          <label class="ac-field ac-inline">
            <span>Version</span>
            <select
              value={version || versions[0]}
              disabled={busy}
              onChange={(event) => {
                forget();
                setMessages([]);
                const picked = (event.currentTarget as HTMLSelectElement).value;
                setVersion(picked === versions[0] ? '' : picked);
              }}
            >
              {versions.map((name, index) => (
                <option key={name} value={name}>
                  {index === 0 ? `${name} (the bot's own)` : name}
                </option>
              ))}
            </select>
          </label>
        )}
        <button
          type="button"
          class="ac-btn ac-ghost"
          onClick={restart}
          disabled={busy || messages.length === 0}
        >
          <Icon name="plus" />
          New conversation
        </button>
      </div>
      <div class="ac-card ac-chat">
        <div class="ac-chat-scroll" ref={thread}>
          {messages.length === 0 ? (
            <div class="ac-chat-start">
              {greeting && (
                <Thread label="Greeting" messages={[{ role: 'assistant', text: greeting }]} />
              )}
              {starters.length > 0 ? (
                <ul class="ac-replies" aria-label="Conversation starters">
                  {starters.map((starter) => (
                    <li key={starter}>
                      <button
                        type="button"
                        class="ac-btn ac-ghost ac-small"
                        onClick={() => void ask(starter)}
                      >
                        {starter}
                      </button>
                    </li>
                  ))}
                </ul>
              ) : (
                !greeting && <p class="ac-muted">Ask something, as a visitor would.</p>
              )}
            </div>
          ) : (
            <Thread
              label={`Conversation with ${botId}`}
              messages={messages}
              onReply={busy ? undefined : (reply) => void ask(reply)}
              playground={{ forms }}
            />
          )}
        </div>
        <form
          class="ac-composer"
          onSubmit={(event) => {
            event.preventDefault();
            submit();
          }}
        >
          <label class="ac-sr" for="ac-message">
            Message to {botId}
          </label>
          <textarea
            id="ac-message"
            ref={input}
            name="text"
            rows={1}
            placeholder="Ask as a test visitor…"
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
                event.preventDefault();
                submit();
              }
            }}
          />
          <button type="submit" class="ac-btn ac-primary" disabled={busy}>
            Send
            <Icon name="send" />
          </button>
        </form>
      </div>
      <p class="ac-hint">
        Enter sends, Shift+Enter adds a line. Each conversation is deleted when you start a new one
        or leave.
      </p>
    </div>
  );
}
