/**
 * Taking chats (ADR-0055, decision 6): while on, the page tells the server once a minute that this
 * tab takes chats, and the server lets a mark lapse after three. It starts off. Its state lives in
 * this module, so switching views never stops it.
 */
import { send } from './api';
import { request } from './live-request';

export interface DeskState {
  readonly taking: boolean;
  /** Whole minutes between two answered marks, when more than a mark's three passed. */
  readonly away?: number | undefined;
  /** The last mark failed. The next one goes at the next minute. */
  readonly failed: boolean;
}

const MINUTE = 60_000;
/** How long the server keeps a mark. */
const LAPSE_MS = 180_000;

let state: DeskState = { taking: false, failed: false };
let timer: ReturnType<typeof setTimeout> | undefined;
/** The page's clock at the last answered mark. */
let answeredAt: number | undefined;
/** Counts the switches, so that an answer from before one is dropped. */
let turns = 0;
const listeners = new Set<() => void>();

const set = (next: DeskState): void => {
  state = next;
  for (const listener of listeners) listener();
};

export const deskState = (): DeskState => state;

export function whenDesk(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

async function mark(): Promise<void> {
  const turn = turns;
  let again = false;
  try {
    await request('live-attend', { taking: true });
    if (turn !== turns) return;
    const now = Date.now();
    // A frozen tab or a sleeping laptop: the server let the mark lapse in between.
    again = answeredAt !== undefined && now - answeredAt > LAPSE_MS;
    set({
      taking: true,
      away:
        again && answeredAt !== undefined ? Math.round((now - answeredAt) / MINUTE) : state.away,
      failed: false,
    });
    answeredAt = now;
  } catch {
    if (turn !== turns) return;
    set({ ...state, failed: true });
  }
  timer = setTimeout(mark, again ? 0 : MINUTE);
}

const reset = (): void => {
  turns += 1;
  clearTimeout(timer);
  answeredAt = undefined;
};

/** On marks at once and then every minute. Off says so once. */
export function setTaking(on: boolean): void {
  if (on === state.taking) return;
  reset();
  set({ taking: on, failed: false });
  if (on) void mark();
  else request('live-attend', { taking: false }).catch(() => {});
}

export function dismissAway(): void {
  set({ ...state, away: undefined });
}

/**
 * Leaving the page says that this tab no longer takes chats, with `keepalive`. The stop says so
 * too, unless `quiet`, for a session that is already over.
 */
export function startDesk(): (quiet: boolean) => void {
  const leave = (): void => {
    if (state.taking) send('live-attend', { taking: false }, true).catch(() => {});
  };
  addEventListener('pagehide', leave);
  return (quiet) => {
    removeEventListener('pagehide', leave);
    if (state.taking && !quiet) request('live-attend', { taking: false }).catch(() => {});
    reset();
    set({ taking: false, failed: false });
  };
}
