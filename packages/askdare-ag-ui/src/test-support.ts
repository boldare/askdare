// Shared by the add-on's tests. Its entry never imports it.

import type { BaseEvent, Message, RunAgentParameters } from '@ag-ui/client';
import type { ChatConfig } from '@boldare/askdare/next';
import { memoryStorage, type ProtocolEvent, type SafeStorage } from '@boldare/askdare-client';
import { type FakeServer, recordedEvents, testConfig } from '@boldare/askdare-client/testing';
import { AskdareAgent } from './askdare-agent';
import type { AskdareAgentOptions } from './types';

/** A request as it left the agent. */
export interface Call {
  readonly url: string;
  readonly headers: Headers;
  readonly signal: AbortSignal | undefined;
}

export interface Setup {
  readonly agent: AskdareAgent;
  readonly server: FakeServer;
  /** Every request, in order, aborted ones included. */
  readonly calls: Call[];
  readonly storage: SafeStorage;
}

/** An agent on the fake chat route, with the test bot's config unless `change` changes it. */
export function setup(
  server: FakeServer,
  change: Partial<ChatConfig> = {},
  options: Omit<AskdareAgentOptions, 'config' | 'fetch'> = {},
): Setup {
  const calls: Call[] = [];
  const storage = options.storage ?? memoryStorage();
  const agent = new AskdareAgent({
    config: testConfig(change as Parameters<typeof testConfig>[0]),
    threadId: 'thread-1',
    ...options,
    storage,
    fetch: (input, init) => {
      const signal = init?.signal ?? undefined;
      calls.push({ url: String(input), headers: new Headers(init?.headers), signal });
      // As a browser's fetch: an aborted request never reaches the server.
      if (signal?.aborted) return Promise.reject(new DOMException('Aborted', 'AbortError'));
      return server.fetch(input, init);
    },
  });
  return { agent, server, calls, storage: storage as SafeStorage };
}

/** Waits `ms`, for what a test expects not to happen meanwhile. */
export const pause = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

export const user = (text: string, id = 'user-1'): Message => ({ id, role: 'user', content: text });

export interface Ran {
  readonly events: BaseEvent[];
  /** What `runAgent` rejected with. */
  readonly error: unknown;
  readonly result: unknown;
}

/** Runs the agent with `runAgent`, whose verifier checks every event, and collects the events. */
export async function run(
  agent: AskdareAgent,
  parameters: RunAgentParameters = {},
  mode: 'run' | 'connect' = 'run',
): Promise<Ran> {
  const events: BaseEvent[] = [];
  const subscriber = {
    onEvent: ({ event }: { event: BaseEvent }) => {
      events.push(event);
    },
  };
  try {
    const { result } =
      mode === 'run'
        ? await agent.runAgent(parameters, subscriber)
        : await agent.connectAgent(parameters, subscriber);
    return { events, error: undefined, result };
  } catch (error) {
    return { events, error, result: undefined };
  }
}

/** Sends `text` as the visitor's next message. */
export function say(
  agent: AskdareAgent,
  text: string,
  id: string,
  parameters: RunAgentParameters = {},
): Promise<Ran> {
  agent.addMessage(user(text, id));
  return run(agent, parameters);
}

export const types = (events: readonly BaseEvent[]): string[] => events.map((event) => event.type);

/**
 * A recorded stream with its answer's message ID changed: the streams number each answer
 * `msg-2`, while the server gives every answer its own ID.
 */
export const renumbered = (name: string, messageId: string): ProtocolEvent[] =>
  recordedEvents(name).map((event) =>
    'messageId' in event && event.messageId === 'msg-2' ? { ...event, messageId } : event,
  );
