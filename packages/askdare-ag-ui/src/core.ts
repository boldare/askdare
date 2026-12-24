import { type AbstractAgent, type BaseEvent, EventType } from '@ag-ui/client';
import type { ChatConfig } from '@boldare/askdare/next';
import {
  browserStorage,
  ChatClient,
  type ErrorCode,
  type ErrorEvent,
  formatText,
  isBasePath,
  SessionRefused,
} from '@boldare/askdare-client';
import type { PendingCard } from './interrupt';
import type { AskdareAgentOptions } from './types';

type Params = Readonly<Record<string, string | number>>;

/** What an agent and its clones share: one conversation, and what the agent knows of it. */
export interface Core {
  readonly config: ChatConfig;
  readonly client: ChatClient;
  texts: Readonly<Record<string, string>>;
  /** The thread the stored conversation belongs to, once a run or `connect` named one. */
  threadId: string | undefined;
  /** User messages the server has: sent from here, or read from its history. */
  readonly sent: Set<string>;
  /** The latest answer's card while it waits. */
  card: PendingCard | undefined;
  /** Runs and history loads under way: what they bring belongs to the conversation they began in. */
  readonly running: Map<AbortSignal, () => void>;
  /** The agent and its clones, each with its own `pendingInterrupts`. */
  readonly agents: Set<WeakRef<AbstractAgent>>;
  warned: boolean;
  handoffs: number;
  switches: number;
}

/** Checks the options and makes the client. Touches no browser global until it is used. */
export function createCore(options: AskdareAgentOptions): Core {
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
  const core: Core = {
    config,
    texts: config.widget.texts,
    threadId: undefined,
    sent: new Set(),
    card: undefined,
    running: new Map(),
    agents: new Set(),
    warned: false,
    handoffs: 0,
    switches: 0,
    client: new ChatClient({
      basePath: config.basePath,
      botId: config.botId,
      locale: config.widget.locale,
      storage: options.storage ?? browserStorage(),
      translate: (key, params) => translate(core, key, params),
      ...(options.fetch ? { fetch: options.fetch } : {}),
      ...(options.humanToken ? { humanToken: options.humanToken } : {}),
    }),
  };
  return core;
}

/**
 * Makes `threadId` the conversation's thread (ADR-0043, settled question 6). The first one keeps
 * the stored conversation. Any other starts a new one, as "New chat" does in the widget, and ends
 * what else is under way: its end would store the previous conversation's token again. `own` is
 * the signal of the run that names the thread.
 */
export function adoptThread(core: Core, threadId: string, own: AbortSignal): void {
  if (core.threadId !== undefined && core.threadId !== threadId) {
    for (const [signal, stop] of [...core.running]) if (signal !== own) stop();
    core.client.reset();
    core.card = undefined;
  }
  core.threadId = threadId;
}

/**
 * After an `identify` whose session request failed: opens that session first, since a request
 * begun under the previous visitor goes nowhere. Resolves to false when the run ended here.
 */
export async function settled(
  core: Core,
  emit: (event: BaseEvent) => void,
  signal: AbortSignal,
): Promise<boolean> {
  if (!core.client.unsettled) return true;
  const problem = await core.client.settle();
  if (signal.aborted) return false;
  if (problem) emit(runError(problem));
  return !problem;
}

/** The error a failed `POST /history` shows, as the widget words it. */
export function historyError(core: Core, error: unknown): ErrorEvent {
  if (error instanceof SessionRefused) return error.event;
  const status = error instanceof Error ? error.cause : undefined;
  if (status === 400) return clientError(core, 'invalid_input', 'error.history');
  if (status === 404) return clientError(core, 'not_found', 'error.conversationGone');
  return clientError(core, 'upstream_error', 'error.history');
}

function translate(core: Core, key: string, params?: Params): string | undefined {
  const text = core.texts[key];
  return text === undefined ? undefined : formatText(text, params);
}

/** The visitor's text for `key`, or the key when the bot's texts have none. */
export const textFor = (core: Core, key: string, params?: Params): string =>
  translate(core, key, params) ?? key;

/** An error of the client's own, in the visitor's language. */
export function clientError(core: Core, code: ErrorCode, key: string, params?: Params): ErrorEvent {
  return {
    type: 'error',
    code,
    message: textFor(core, key, params),
    key,
    ...(params ? { params } : {}),
  };
}

/** `RUN_ERROR` for an error: its text to show, its code, and askdare's fields it has. */
export function runError(error: ErrorEvent): BaseEvent {
  const askdare = {
    ...(error.key ? { key: error.key } : {}),
    ...(error.params ? { params: error.params } : {}),
    ...(error.retryAfterMs === undefined ? {} : { retryAfterMs: error.retryAfterMs }),
  };
  return {
    type: EventType.RUN_ERROR,
    message: error.message,
    code: error.code,
    metadata: { askdare },
  };
}
