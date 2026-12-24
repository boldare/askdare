import type { ChatConfig } from '@boldare/askdare/next';
import {
  browserStorage,
  ChatClient,
  type ErrorEvent,
  formatText,
  isBasePath,
  type ProtocolEvent,
  parseEvent,
  parseFormFieldErrors,
  prepareFile,
  SessionRefused,
} from '@boldare/askdare-client';
import type { FileUIPart, UIMessageChunk, UITools } from 'ai';
import { AskdareError } from './askdare-error';
import { ChunkMapper } from './chunk-mapper';
import { historyMessages } from './history';
import { pickOutgoing } from './outgoing';
import type { AskdareTransport, AskdareTransportOptions, AskdareUIMessage } from './types';

type Params = Readonly<Record<string, string | number>>;

/**
 * A file part's content, only from what the page holds itself: never a URL elsewhere. A `data:` URL
 * is decoded here, since fetching one needs `data:` in the page's `connect-src`.
 */
async function readFile(url: string): Promise<Blob> {
  if (url.startsWith('blob:')) return (await fetch(url)).blob();
  const [, base64, content] = /^data:[^,]*?(;base64)?,(.*)$/s.exec(url) ?? [];
  if (content === undefined) throw new TypeError('Not a data: or blob: URL');
  const decoded = decodeURIComponent(content);
  return new Blob([base64 ? Uint8Array.from(atob(decoded), (c) => c.charCodeAt(0)) : decoded]);
}

const megabytes = (bytes: number): string => `${Math.floor(bytes / 100_000) / 10} MB`;

/**
 * askdare's backend behind `useChat` (ADR-0043): pass what `getChatConfig` returns. Each request
 * sends only the visitor's newest message or their answer to an approval card, and askdare's
 * events arrive as UI message chunks. Same origin only. Touches no browser global until used.
 */
export function askdareTransport<TOOLS extends UITools = UITools>(
  options: AskdareTransportOptions,
): AskdareTransport<TOOLS> {
  const { config } = options;
  if (!isBasePath(config.basePath)) {
    throw new TypeError(
      `[askdare] The chat's basePath must be a path on this app, like /api/chat; got "${config.basePath}".`,
    );
  }
  if (config.humanCheck && !options.humanToken) {
    throw new TypeError(
      '[askdare] This bot has a human check: pass humanToken, a function that resolves to a token from its Turnstile challenge.',
    );
  }
  let texts = config.widget.texts;
  const translate = (key: string, params?: Params): string | undefined => {
    const text = texts[key];
    return text === undefined ? undefined : formatText(text, params);
  };
  const t = (key: string, params?: Params): string => translate(key, params) ?? key;
  const client = new ChatClient({
    basePath: config.basePath,
    botId: config.botId,
    locale: config.widget.locale,
    storage: options.storage ?? browserStorage(),
    translate,
    ...(options.fetch ? { fetch: options.fetch } : {}),
    ...(options.humanToken ? { humanToken: options.humanToken } : {}),
  });
  /** Answers and history loads under way: what they bring belongs to the conversation they began in. */
  const running = new Set<AbortController>();
  const track = (signal: AbortSignal | undefined): AbortController => {
    const controller = new AbortController();
    if (signal?.aborted) controller.abort();
    signal?.addEventListener('abort', () => controller.abort(), { once: true });
    running.add(controller);
    return controller;
  };
  /** Ended here because its conversation is gone, not by the app's own signal. */
  const dropped = (controller: AbortController, signal: AbortSignal | undefined): boolean =>
    controller.signal.aborted && !signal?.aborted;
  let handoffs = 0;
  let switches = 0;
  const refuse = (key: string, params?: Params): AskdareError =>
    new AskdareError({ code: 'invalid_input', message: t(key, params), key, params });
  const lostAnswer = (): ErrorEvent => ({
    type: 'error',
    code: 'upstream_error',
    message: t('error.upstream_error'),
    key: 'error.upstream_error',
  });
  const failure = (error: unknown, key: string): AskdareError =>
    error instanceof SessionRefused
      ? new AskdareError(error.event)
      : new AskdareError({ code: 'upstream_error', message: t(key), key });

  /**
   * After an `identify` whose session request failed: opens that session first, since a request
   * begun under the previous visitor goes nowhere.
   */
  const settle = async (): Promise<void> => {
    const problem = await client.settle();
    if (problem) throw new AskdareError(problem);
  };

  /** Reads, checks and uploads the message's files, and resolves to their handles. */
  const upload = async (
    parts: readonly FileUIPart[],
    signal: AbortSignal | undefined,
  ): Promise<string[]> => {
    if (parts.length === 0) return [];
    const allowed = config.attachments;
    if (!allowed) throw refuse('attachment.unsupported');
    if (parts.length > allowed.maxPerMessage) {
      throw refuse('attachment.tooMany', { count: allowed.maxPerMessage });
    }
    const files: { readonly blob: Blob; readonly name: string }[] = [];
    for (const part of parts) {
      let prepared: Awaited<ReturnType<typeof prepareFile>>;
      try {
        const blob = await readFile(part.url);
        const name = part.filename ?? 'file';
        prepared = await prepareFile(new File([blob], name, { type: part.mediaType }), allowed);
      } catch {
        throw refuse('attachment.unsupported');
      }
      if (prepared.blob.size > allowed.maxBytes) {
        throw refuse('attachment.tooLarge', { size: megabytes(allowed.maxBytes) });
      }
      files.push(prepared);
    }
    const handles: string[] = [];
    for (const file of files) {
      const result = await client.upload(file.blob, file.name, signal);
      // useChat's Stop: an abort, which it ends quietly, not a failed upload to show.
      signal?.throwIfAborted();
      if (!result.ok) throw new AskdareError({ code: 'upstream_error', message: result.message });
      handles.push(result.file.id);
    }
    return handles;
  };

  return {
    resumeStreamIsReplay: false,

    async sendMessages({ trigger, messageId, messages, abortSignal }) {
      const outgoing = pickOutgoing(trigger, messageId, messages);
      if (!outgoing) throw refuse('error.invalid_input');
      const controller = track(abortSignal);
      let attachments: string[];
      try {
        await settle();
        attachments =
          outgoing.kind === 'message' ? await upload(outgoing.files, controller.signal) : [];
        if (dropped(controller, abortSignal)) throw controller.signal.reason;
      } catch (error) {
        running.delete(controller);
        throw error;
      }
      const mapper = new ChunkMapper(
        outgoing.kind === 'approval'
          ? { toolCallId: outgoing.toolCallId, approved: outgoing.approve }
          : undefined,
      );
      // Set once the stream is closed, failed or cancelled: its controller takes nothing more.
      let done = false;
      // Failing a stream drops the chunks it still holds, so an error waits until they are read.
      let failure: AskdareError | undefined;
      let started = false;
      let ended = false;
      /** The card after its answer was refused before anything started, as askdare's chat marks it. */
      const unanswered = (error: ErrorEvent): UIMessageChunk | undefined => {
        // Answered before: the card keeps what this visitor chose.
        if (outgoing.kind !== 'approval' || started || error.key === 'error.approvalAnswered') {
          return undefined;
        }
        const { toolCallId, handle, summary } = outgoing;
        return error.code === 'not_found'
          ? { type: 'tool-output-error', toolCallId, errorText: t('approval.expired') }
          : {
              type: 'tool-approval-request',
              toolCallId,
              approvalId: handle,
              ...(summary === undefined ? {} : { reason: summary }),
            };
      };
      return new ReadableStream<UIMessageChunk>({
        start(stream) {
          // Fails as an abort, which `useChat` ends quietly: nothing more goes into the messages the
          // app clears, and `sendAutomaticallyWhen` isn't asked.
          controller.signal.addEventListener('abort', () => {
            if (done || !dropped(controller, abortSignal)) return;
            done = true;
            stream.error(controller.signal.reason);
          });
          const finish = (error?: ErrorEvent): void => {
            if (done) return;
            done = true;
            if (!error) {
              stream.close();
              return;
            }
            const card = unanswered(error);
            if (card) stream.enqueue(card);
            failure = new AskdareError(error);
            if ((stream.desiredSize ?? 0) > 0) stream.error(failure);
          };
          const onEvent = (event: ProtocolEvent): void => {
            if (done) return;
            if (event.type === 'error') {
              finish(event);
              return;
            }
            started ||= event.type === 'message.start';
            ended ||= event.type === 'message.end';
            for (const chunk of mapper.push(event)) stream.enqueue(chunk);
          };
          void client
            .send(
              outgoing.kind === 'message'
                ? { text: outgoing.text, attachments }
                : { text: '', approval: { handle: outgoing.handle, approve: outgoing.approve } },
              onEvent,
              controller.signal,
            )
            .then((lost) => {
              running.delete(controller);
              // Never sent, as when someone else signed in meanwhile: said, not shown as an answer.
              const unsent = !ended && !controller.signal.aborted;
              finish(lost ?? (unsent ? lostAnswer() : undefined));
            });
        },
        // The stream asks for more when its queue is empty: a held error goes out then.
        pull(stream) {
          if (failure) stream.error(failure);
        },
        cancel() {
          done = true;
          controller.abort();
        },
      });
    },

    // ChatClient resumes a dropped answer inside the same stream (ADR-0027).
    async reconnectToStream() {
      return null;
    },

    async loadHistory({ before, signal } = {}) {
      const controller = track(signal);
      try {
        await settle();
        const page = await client.loadHistory(controller.signal, before);
        if (dropped(controller, signal)) throw controller.signal.reason;
        return {
          messages: historyMessages(
            page.messages,
            t('approval.expired'),
          ) as AskdareUIMessage<TOOLS>[],
          ...(page.before ? { before: page.before } : {}),
        };
      } catch (error) {
        if (dropped(controller, signal)) throw controller.signal.reason;
        if (error instanceof AskdareError) throw error;
        const status = error instanceof Error ? error.cause : undefined;
        if (status === 400) throw refuse('error.history');
        if (status === 404) {
          throw new AskdareError({
            code: 'not_found',
            message: t('error.conversationGone'),
            key: 'error.conversationGone',
          });
        }
        throw failure(error, 'error.history');
      } finally {
        running.delete(controller);
      }
    },

    rate: (handle, rating, comment) => client.rate(handle, rating, comment),

    async submitForm(handle, values) {
      const { status, body, error } = await client.post('/forms', { form: handle, values });
      const reply = body as
        | { state?: unknown; handoff?: unknown; error?: { fields?: unknown } }
        | undefined;
      if (!error && reply?.state === 'sent') {
        const handoff = parseEvent({ type: 'handoff', messageId: 'form', state: reply.handoff });
        return handoff?.type === 'handoff'
          ? { state: 'sent', handoff: handoff.state }
          : { state: 'sent' };
      }
      // Sent before (409), or a handle the server no longer takes (404).
      if (status === 409) return { state: 'sent' };
      if (status === 404) return { state: 'expired' };
      const fields = parseFormFieldErrors(reply?.error?.fields);
      return fields
        ? { state: 'open', errors: fields }
        : { state: 'open', error: error ?? t('error.upstream_error') };
    },

    async handoff() {
      const { body, error } = await client.post('/handoff');
      if (error) return { error };
      // Checked as the stream's own events would be.
      const reply = body as { state?: unknown; form?: object } | undefined;
      const final = parseEvent({ type: 'handoff', messageId: 'handoff', state: reply?.state });
      // The form has no call: an id of its own, for the app's data part.
      handoffs += 1;
      const form =
        reply?.form &&
        parseEvent({
          ...reply.form,
          type: 'form',
          messageId: 'handoff',
          callId: `handoff-${handoffs}`,
        });
      if (final?.type !== 'handoff' || (reply?.form && form?.type !== 'form')) {
        return { error: t('error.upstream_error') };
      }
      return form?.type === 'form'
        ? {
            state: final.state,
            form: {
              callId: form.callId,
              name: form.name,
              handle: form.handle,
              purpose: form.purpose,
              state: 'open',
            },
          }
        : { state: final.state };
    },

    async identify(token) {
      // What starts while the session changes already goes out as the next person.
      const previous = [...running];
      // While the session request fails, nobody knows whose conversation it is: gone, to be safe.
      const gone = (await client.identify(token)) || client.unsettled;
      if (gone) for (const controller of previous) controller.abort();
      return gone;
    },

    async setLocale(tag) {
      const switch_ = ++switches;
      const loaded = await client.fetchWidget(tag);
      // A later switch overtook this one: its language wins.
      if (!loaded || switch_ !== switches) return undefined;
      texts = loaded.widget.texts;
      client.setLocale(loaded.widget.locale);
      return {
        widget: loaded.widget as ChatConfig['widget'],
        ...(loaded.forms ? { forms: loaded.forms } : {}),
      };
    },

    deleteConversation() {
      // Before the request: an answer's end would store the conversation's token again.
      for (const controller of running) controller.abort();
      return client.deleteConversation();
    },
  };
}
