import { checkLimit, checkLiveChat, checkUntil } from './bounds';
import type { AdminLiveChat, AdminLiveChats } from './port';

/** How long a mark refuses a late `put` (ADR-0055). */
const MARK_MS = 3_600_000;
/** The most missed chats a bot keeps. A write that leaves more deletes the oldest. */
const MAX_MISSED = 200;
/** The order a chat's state moves in, and never back. */
const STATES: readonly AdminLiveChat['state'][] = ['waiting', 'live', 'missed'];

interface Attend {
  readonly bots: readonly string[] | undefined;
  readonly until: number;
}

/** The memory store's list of live chats, with what `deleteConversation` and `sweep` need of it. */
export interface MemoryLiveChats {
  readonly liveChats: AdminLiveChats;
  /** Deletes the conversation's entry and marks the conversation for an hour. */
  forget(conversationId: string, signal?: AbortSignal): Promise<void>;
  /**
   * Deletes up to `limit` entries with activity before `before`, expired marks and expired attends.
   * Returns how many it deleted.
   */
  sweep(before: number, limit: number, signal?: AbortSignal): number;
}

/** SHA-256 of `parts` as JSON, hex: a mark never holds an ID or a target in clear. */
async function markOf(...parts: readonly string[]): Promise<string> {
  const data = new TextEncoder().encode(JSON.stringify(parts));
  const digest = await crypto.subtle.digest('SHA-256', data);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

/** A copy with only the port's fields, so nobody changes a stored entry behind the store's back. */
const entryOf = (chat: AdminLiveChat): AdminLiveChat => ({
  bot: chat.bot,
  conversationId: chat.conversationId,
  target: chat.target,
  state: chat.state,
  openedAt: chat.openedAt,
  activityAt: chat.activityAt,
  ...(chat.by === undefined ? {} : { by: chat.by }),
});

/** The stored entry with a later write of the same chat merged in (ADR-0055). */
const merge = (stored: AdminLiveChat, put: AdminLiveChat): AdminLiveChat => {
  const newer = put.activityAt >= stored.activityAt;
  return entryOf({
    ...stored,
    state: STATES.indexOf(put.state) > STATES.indexOf(stored.state) ? put.state : stored.state,
    activityAt: Math.max(stored.activityAt, put.activityAt),
    by: put.by !== undefined && newer ? put.by : stored.by,
  });
};

const isOpen = (chat: AdminLiveChat): boolean => chat.state !== 'missed';

/** Open chats first, the oldest at the top, then missed ones, the newest first. */
const listOrder = (a: AdminLiveChat, b: AdminLiveChat): number =>
  Number(!isOpen(a)) - Number(!isOpen(b)) ||
  (isOpen(a) ? a.openedAt - b.openedAt : b.openedAt - a.openedAt);

/** The list of live chats in this process's memory, for `memoryAdminStore()`. */
export function memoryLiveChats(): MemoryLiveChats {
  const entries = new Map<string, AdminLiveChat>();
  /** Mark hashes and when they expire. */
  const marks = new Map<string, number>();
  const attends = new Map<string, Attend>();

  const isMarked = (hash: string, now: number): boolean => (marks.get(hash) ?? 0) > now;
  const mark = (hash: string): void => {
    marks.set(hash, Math.max(marks.get(hash) ?? 0, Date.now() + MARK_MS));
  };
  const trimMissed = (bot: string): void => {
    const missed = [...entries.values()].filter((chat) => chat.bot === bot && !isOpen(chat));
    if (missed.length <= MAX_MISSED) return;
    missed.sort((a, b) => b.openedAt - a.openedAt);
    for (const chat of missed.slice(MAX_MISSED)) entries.delete(chat.conversationId);
  };

  const liveChats: AdminLiveChats = {
    async put(chat, options) {
      options?.signal?.throwIfAborted();
      checkLiveChat(chat);
      const [conversation, pair] = await Promise.all([
        markOf(chat.conversationId),
        markOf(chat.conversationId, chat.target),
      ]);
      options?.signal?.throwIfAborted();
      const now = Date.now();
      if (isMarked(conversation, now) || isMarked(pair, now)) return;
      const stored = entries.get(chat.conversationId);
      let next: AdminLiveChat;
      if (!stored) next = entryOf(chat);
      else if (stored.target === chat.target) next = merge(stored, chat);
      else if (chat.openedAt > stored.openedAt) next = entryOf(chat);
      else return;
      entries.set(chat.conversationId, next);
      if (!isOpen(next)) trimMissed(next.bot);
    },

    async remove(conversationId, target, signal) {
      signal?.throwIfAborted();
      const pair = await markOf(conversationId, target);
      signal?.throwIfAborted();
      if (entries.get(conversationId)?.target === target) entries.delete(conversationId);
      mark(pair);
    },

    async list(query, signal) {
      signal?.throwIfAborted();
      const limit = checkLimit(query.limit);
      const bots = query.bots === undefined ? undefined : new Set(query.bots);
      return [...entries.values()]
        .filter((chat) => bots === undefined || bots.has(chat.bot))
        .sort(listOrder)
        .slice(0, limit)
        .map(entryOf);
    },

    async attend(who, bots, until, signal) {
      signal?.throwIfAborted();
      checkUntil(until);
      const now = Date.now();
      for (const [other, attend] of attends) {
        if (attend.until <= now) attends.delete(other);
      }
      if (until > now)
        attends.set(who, { bots: bots === undefined ? undefined : [...bots], until });
      else attends.delete(who);
    },

    async desk(bot, signal) {
      signal?.throwIfAborted();
      const now = Date.now();
      let open = 0;
      for (const chat of entries.values()) {
        if (chat.bot === bot && isOpen(chat)) open += 1;
      }
      const attended = [...attends.values()].some(
        (attend) => attend.until > now && (attend.bots === undefined || attend.bots.includes(bot)),
      );
      return { attended, open };
    },
  };

  return {
    liveChats,

    async forget(conversationId, signal) {
      const conversation = await markOf(conversationId);
      signal?.throwIfAborted();
      entries.delete(conversationId);
      mark(conversation);
    },

    sweep(before, limit, signal) {
      const now = Date.now();
      let deleted = 0;
      const gone = <T>(map: Map<string, T>, expired: (value: T) => boolean): void => {
        for (const [key, value] of map) {
          if (deleted >= limit) return;
          signal?.throwIfAborted();
          if (!expired(value)) continue;
          map.delete(key);
          deleted += 1;
        }
      };
      gone(entries, (chat) => chat.activityAt < before);
      gone(marks, (until) => until <= now);
      gone(attends, (attend) => attend.until <= now);
      return deleted;
    },
  };
}
