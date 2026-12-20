import type { Redis } from '@upstash/redis';
import { siteRedis } from './cache';

/*
 * Mission Control's launch watchlist (0.9-d7): a demo of a tool that writes, behind the visitor's
 * approval. Each list belongs to the chat's pseudonymous `visitorId` (the tool's context, never
 * the model's arguments), holds a few launches and lasts a day from its first entry, so nothing is
 * kept longer. Nothing else about the visitor is stored, and nothing is ever sent to them.
 */

/** A launch on the list, as Launch Library 2 described it when it was added. */
export interface WatchedLaunch {
  readonly name: string;
  readonly provider: string;
  readonly net: string;
  readonly netPrecision: string | null;
}

/** A list and when it goes (milliseconds since the epoch). */
interface Stored {
  readonly launches: readonly WatchedLaunch[];
  readonly expiresAt: number;
}

/** Where lists are kept: the site's Upstash database when connected, else memory. */
export interface WatchlistBackend {
  get(visitorId: string): Promise<Stored | null>;
  /** Keeps the list until `stored.expiresAt`, and not a moment longer. */
  set(visitorId: string, stored: Stored): Promise<void>;
}

export interface AddResult {
  readonly status: 'added' | 'already_on_list' | 'full';
  /** The list after the call. */
  readonly launches: readonly WatchedLaunch[];
}

export interface Watchlist {
  list(visitorId: string): Promise<readonly WatchedLaunch[]>;
  add(visitorId: string, launch: WatchedLaunch): Promise<AddResult>;
}

/** The most launches one list holds. */
export const WATCHLIST_SIZE = 5;
/** How long a list lasts from its first entry. */
export const WATCHLIST_MS = 24 * 60 * 60 * 1000;
/** Lists one instance keeps in memory without Upstash; the oldest goes first. */
const MEMORY_LISTS = 1_000;

export function memoryBackend(now: () => number = Date.now): WatchlistBackend {
  const lists = new Map<string, Stored>();
  /** Drops every list past its day, then the oldest ones over the cap. */
  const sweep = () => {
    for (const [id, list] of lists) if (list.expiresAt <= now()) lists.delete(id);
    for (const id of lists.keys()) {
      if (lists.size <= MEMORY_LISTS) break;
      lists.delete(id);
    }
  };
  return {
    get: async (visitorId) => {
      sweep();
      return lists.get(visitorId) ?? null;
    },
    set: async (visitorId, stored) => {
      lists.delete(visitorId);
      lists.set(visitorId, stored);
      sweep();
    },
  };
}

/** Lists in the site's Upstash database, each key expiring with its list. */
export function upstashBackend(redis: Redis): WatchlistBackend {
  const prefix = 'askdare-watchlist:';
  return {
    get: (visitorId) => redis.get<Stored>(prefix + visitorId),
    set: async (visitorId, stored) => {
      await redis.set(prefix + visitorId, stored, { pxat: stored.expiresAt });
    },
  };
}

export function createWatchlist({
  backend,
  now = Date.now,
}: {
  readonly backend: WatchlistBackend;
  readonly now?: () => number;
}): Watchlist {
  const current = async (visitorId: string): Promise<Stored | null> => {
    const stored = await backend.get(visitorId);
    return stored && stored.expiresAt > now() ? stored : null;
  };
  return {
    list: async (visitorId) => (await current(visitorId))?.launches ?? [],
    add: async (visitorId, launch) => {
      const stored = await current(visitorId);
      const launches = stored?.launches ?? [];
      if (launches.some((known) => known.name === launch.name && known.net === launch.net)) {
        return { status: 'already_on_list', launches };
      }
      if (launches.length >= WATCHLIST_SIZE) return { status: 'full', launches };
      const next = {
        launches: [...launches, launch],
        // Adding never extends a list: it goes a day after it started.
        expiresAt: stored?.expiresAt ?? now() + WATCHLIST_MS,
      };
      await backend.set(visitorId, next);
      return { status: 'added', launches: next.launches };
    },
  };
}

let site: Watchlist | undefined;

/** The watchlist the space tools use, created on first use. */
export function spaceWatchlist(): Watchlist {
  if (!site) {
    const redis = siteRedis();
    site = createWatchlist({ backend: redis ? upstashBackend(redis) : memoryBackend() });
  }
  return site;
}
