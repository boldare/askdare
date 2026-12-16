// Shared by the add-on's tests. Its entry never imports it.

import type { ChatConfig } from '@boldare/askdare/next';
import { memoryStorage, type SafeStorage } from '@boldare/askdare-client';
import { type FakeServer, testConfig } from '@boldare/askdare-client/testing';
import { readUIMessageStream, type UIMessageChunk } from 'ai';
import { askdareTransport } from './transport';
import type { AskdareTransport, AskdareTransportOptions, AskdareUIMessage } from './types';

/** A request as it left the transport. */
export interface Call {
  readonly url: string;
  readonly headers: Headers;
  readonly signal: AbortSignal | undefined;
}

export interface Setup {
  readonly transport: AskdareTransport;
  readonly server: FakeServer;
  /** Every request, in order, aborted ones included. */
  readonly calls: Call[];
  readonly storage: SafeStorage;
}

/** A transport on the fake chat route, with the test bot's config unless `change` changes it. */
export function setup(
  server: FakeServer,
  change: Partial<ChatConfig> = {},
  options: Pick<AskdareTransportOptions, 'humanToken'> = {},
): Setup {
  const calls: Call[] = [];
  const storage = memoryStorage();
  const transport = askdareTransport({
    config: testConfig(change as Parameters<typeof testConfig>[0]),
    storage,
    ...options,
    fetch: (input, init) => {
      const signal = init?.signal ?? undefined;
      calls.push({ url: String(input), headers: new Headers(init?.headers), signal });
      // As a browser's fetch: an aborted request never reaches the server.
      if (signal?.aborted) return Promise.reject(new DOMException('Aborted', 'AbortError'));
      return server.fetch(input, init);
    },
  });
  return { transport, server, calls, storage };
}

/** Waits `ms`, for what a test expects not to happen meanwhile. */
export const pause = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

export const user = (text: string, id = 'user-1'): AskdareUIMessage => ({
  id,
  role: 'user',
  parts: [{ type: 'text', text }],
});

/** Sends the messages as `useChat` does for a new message. */
export const send = (
  transport: AskdareTransport,
  messages: AskdareUIMessage[],
  messageId?: string,
): Promise<ReadableStream<UIMessageChunk>> =>
  transport.sendMessages({
    trigger: 'submit-message',
    chatId: 'chat-1',
    messageId,
    messages,
    abortSignal: undefined,
  });

export interface Read {
  readonly chunks: UIMessageChunk[];
  /** What the stream failed with. */
  readonly error: unknown;
}

/** Every chunk of a stream, and its error. */
export async function collect(stream: ReadableStream<UIMessageChunk>): Promise<Read> {
  const chunks: UIMessageChunk[] = [];
  const reader = stream.getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return { chunks, error: undefined };
      chunks.push(value);
    }
  } catch (error) {
    return { chunks, error };
  }
}

/** The message `readUIMessageStream` builds from the chunks, on `message` when it goes on. */
export async function build(
  chunks: readonly UIMessageChunk[],
  message?: AskdareUIMessage,
): Promise<AskdareUIMessage> {
  const stream = new ReadableStream<UIMessageChunk>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(chunk);
      controller.close();
    },
  });
  let last: AskdareUIMessage | undefined = message;
  for await (const snapshot of readUIMessageStream<AskdareUIMessage>({
    stream,
    ...(message ? { message } : {}),
    terminateOnError: true,
  })) {
    last = snapshot;
  }
  if (!last) throw new Error('No message was built.');
  return last;
}
