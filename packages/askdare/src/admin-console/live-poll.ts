/**
 * The poll of live chats (ADR-0055, decision 7) and the count of waiting ones: the only live code
 * in the page's own script. The Live chunk reads the list and the open chat from it, and opens,
 * shows and settles chats through it.
 */
import { send } from './api';
import type { LiveChatState, LiveEntry, LiveMessage, LivePollAnswer } from './types';

/** The chat open in the Live view, as the poll keeps it. */
export interface LiveChat {
  readonly target: string;
  readonly bot: string;
  /** The newest reference the list gave for the target, or the last one once it left the list. */
  readonly reference: string;
  readonly state: LiveChatState;
  readonly messages: readonly LiveMessage[];
  /** The cursor of the older page. */
  readonly before: string | undefined;
  /** Whether the thread has arrived. */
  readonly loaded: boolean;
  /** The messages the last answer added at the end, after the first answer. */
  readonly added: readonly LiveMessage[];
}

export interface LivePoll {
  /** The last list, as the server orders it. Undefined until the first answer. */
  chats(): readonly LiveEntry[] | undefined;
  /** The waiting chats on the last list. */
  count(): number;
  /** Whether the last request failed. The list is then the one before. */
  failed(): boolean;
  chat(): LiveChat | undefined;
  start(): void;
  /** Sends nothing more, ignores a late answer, and gives the page its title back. */
  stop(): void;
  /** Hears each answer and each failure. Returns how to stop hearing them. */
  subscribe(listener: () => void): () => void;
  /** Hears each chat that waits now and wasn't on the previous list. The first list tells none. */
  whenWaiting(hook: (chat: LiveEntry) => void): () => void;
  /**
   * Opens the chat of a target on the list, or closes the open one. `entry` opens a chat that the
   * list doesn't hold yet, such as one just joined from a review.
   */
  open(target: string | undefined, entry?: LiveEntry): void;
  /** Whether the Live view shows. The poll asks for a chat only then. */
  show(showing: boolean): void;
  /** The open chat ended or was deleted, as an action's outcome said. The poll stops asking for it. */
  settle(state: 'ended' | 'deleted'): void;
  /** Older messages of the open chat, before the ones it holds. */
  prepend(messages: readonly LiveMessage[], before: string | undefined): void;
  /** Polls at once, or right after the request under way. */
  now(): void;
}

const TITLE = 'askdare console';
/** The pace without an open chat, whatever view shows. */
const IDLE_MS = 15_000;
/** How long one request may take. */
const REQUEST_MS = 20_000;

export function createLivePoll(checkSeconds: number): LivePoll {
  let chats: readonly LiveEntry[] | undefined;
  let failed = false;
  let chat: LiveChat | undefined;
  /** Counts the chats opened, so that an answer about an earlier one is dropped. */
  let opened = 0;
  /** Whether the open chat is still asked for: not once it ended or was deleted. */
  let asking = false;
  let showing = false;
  let running = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let request: AbortController | undefined;
  let again = false;
  const listeners = new Set<() => void>();
  const hooks = new Set<(chat: LiveEntry) => void>();

  const count = (): number => chats?.filter((entry) => entry.state === 'waiting').length ?? 0;
  const title = (waiting: number): void => {
    document.title = waiting > 0 ? `(${waiting}) ${TITLE}` : TITLE;
  };
  const tell = (): void => {
    title(count());
    for (const listener of listeners) listener();
  };
  const asked = (): boolean => showing && asking && chat !== undefined;

  const receive = (answer: LivePollAnswer, generation: number | undefined): void => {
    const previous = chats;
    const list = answer.chats;
    chats = list;
    failed = false;
    const current = chat;
    if (current) {
      const entry = list.find((item) => item.target === current.target);
      let next: LiveChat = {
        ...current,
        reference: entry?.reference ?? current.reference,
        state: entry && asking ? entry.state : current.state,
        added: [],
      };
      const thread = answer.chat;
      if (thread && generation === opened) {
        const known = new Set(current.messages.map((message) => message.id));
        const fresh = thread.messages.filter((message) => !known.has(message.id));
        next = {
          ...next,
          state: thread.state,
          // From `after` on, that message included: one with an added notice replaces its copy.
          messages: thread.reset
            ? thread.messages
            : [
                ...current.messages.map(
                  (message) => thread.messages.find((item) => item.id === message.id) ?? message,
                ),
                ...fresh,
              ],
          before: thread.reset ? thread.before : current.before,
          loaded: true,
          added: current.loaded ? fresh : [],
        };
        if (thread.state === 'ended' || thread.state === 'deleted') asking = false;
      }
      chat = next;
    }
    if (previous) {
      for (const entry of list) {
        if (entry.state !== 'waiting' || previous.some((item) => item.target === entry.target)) {
          continue;
        }
        for (const hook of hooks) hook(entry);
      }
    }
    tell();
  };

  async function poll(): Promise<void> {
    timer = undefined;
    if (!running) return;
    if (request) {
      again = true;
      return;
    }
    const controller = new AbortController();
    request = controller;
    const deadline = setTimeout(() => controller.abort(), REQUEST_MS);
    const open = asked() ? chat : undefined;
    const generation = open ? opened : undefined;
    try {
      const after = open?.messages.at(-1)?.id;
      const body = open
        ? { chat: { reference: open.reference, target: open.target, ...(after ? { after } : {}) } }
        : {};
      const response = await send('live', body, false, controller.signal);
      const answer = (await response.json()) as LivePollAnswer;
      if (request === controller) receive(answer, generation);
    } catch {
      if (request === controller) {
        failed = true;
        tell();
      }
    } finally {
      clearTimeout(deadline);
      if (request === controller) {
        request = undefined;
        timer = setTimeout(poll, again ? 0 : asked() ? checkSeconds * 1000 : IDLE_MS);
        again = false;
      }
    }
  }

  const now = (): void => {
    if (!running) return;
    if (request) {
      again = true;
      return;
    }
    clearTimeout(timer);
    void poll();
  };

  return {
    chats: () => chats,
    count,
    failed: () => failed,
    chat: () => chat,
    start() {
      running = true;
      void poll();
    },
    stop() {
      running = false;
      clearTimeout(timer);
      request?.abort();
      request = undefined;
      title(0);
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    whenWaiting(hook) {
      hooks.add(hook);
      return () => hooks.delete(hook);
    },
    open(target, given) {
      opened += 1;
      const entry =
        target === undefined ? undefined : (chats?.find((item) => item.target === target) ?? given);
      chat = entry && {
        target: entry.target,
        bot: entry.bot,
        reference: entry.reference,
        state: entry.state,
        messages: [],
        before: undefined,
        loaded: false,
        added: [],
      };
      asking = chat !== undefined;
      tell();
      if (chat) now();
    },
    show(on) {
      showing = on;
      if (asked()) now();
    },
    settle(state) {
      if (!chat) return;
      chat = { ...chat, state, added: [] };
      asking = false;
      tell();
    },
    prepend(messages, before) {
      const current = chat;
      if (!current) return;
      const known = new Set(current.messages.map((message) => message.id));
      chat = {
        ...current,
        messages: [...messages.filter((message) => !known.has(message.id)), ...current.messages],
        before,
        added: [],
      };
      tell();
    },
    now,
  };
}
