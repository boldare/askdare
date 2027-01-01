/**
 * Roles and a bot scope in the admin console (ADR-0034): who may run which action, on which bots.
 * The roles are fixed and each includes the one before; the scope is a list of bot IDs, or every
 * bot. `admin.console.allow` assigns them, and nothing about access is read from a request.
 */

import { versionOf } from '../admin/bounds';
import { ADMIN_ROLES, type AdminDashboardRequest, type AdminRole } from '../admin/dashboard';
import type { AdminDays, AdminPage, AdminStore } from '../admin/port';
import { AskdareError } from '../errors';

export type { AdminRole };
export { ADMIN_ROLES };

/** Whether `role` includes `least`. A role that isn't one of the four ranks as none of them. */
export function hasRole(role: AdminRole, least: AdminRole): boolean {
  const have = ADMIN_ROLES.indexOf(role);
  const need = ADMIN_ROLES.indexOf(least);
  return have >= 0 && (need < 0 ? have === ADMIN_ROLES.length - 1 : have >= need);
}

/** What a console user may do: a role, and the bots in their scope (sorted), or every bot. */
export interface AdminAccess {
  readonly role: AdminRole;
  /** Sorted, without repeats, at least one; `undefined` for every bot. */
  readonly bots?: readonly string[] | undefined;
}

/** `ADMIN_SECRET` signs in as an unscoped `owner` (ADR-0034, decision 4). */
export const SECRET_ACCESS: AdminAccess = { role: 'owner' };

/** The value of `admin.console.allow`: the 0.7 list of `sub` values, or a map to roles. */
export type AdminAllow =
  | readonly string[]
  | Readonly<
      Record<
        string,
        AdminRole | { readonly role: AdminRole; readonly bots?: readonly [string, ...string[]] }
      >
    >;

/**
 * Reads `allow` into a map of users (ADR-0034, decision 4). A list gives each user `developer`,
 * unscoped, as everyone could do in 0.7. A map is read as own keys only, so `__proto__` matches
 * nothing through the prototype. An unknown role, `bots: []` or an unknown key in a user is a
 * setup mistake and throws; a bot ID no bot has is returned so the caller can warn about it.
 */
export function readAllow(
  allow: AdminAllow | undefined,
  botIds: readonly string[],
): { readonly users: ReadonlyMap<string, AdminAccess>; readonly unknownBots: readonly string[] } {
  const users = new Map<string, AdminAccess>();
  const unknown = new Set<string>();
  const fail = (message: string): never => {
    throw new TypeError(`[askdare] admin.console.allow: ${message}`);
  };
  if (allow === undefined) return { users, unknownBots: [] };
  if (Array.isArray(allow)) {
    for (const id of allow as readonly unknown[]) {
      if (typeof id !== 'string') fail('every user must be a string.');
      // As in 0.7, an empty entry (from splitting an unset variable) lets nobody in.
      if (id === '') continue;
      users.set(id as string, { role: 'developer' });
    }
    return { users, unknownBots: [] };
  }
  if (typeof allow !== 'object' || allow === null) {
    return fail('must be a list of users, or a map from users to roles.');
  }
  const isRole = (value: unknown): value is AdminRole =>
    typeof value === 'string' && (ADMIN_ROLES as readonly string[]).includes(value);
  for (const id of Object.keys(allow)) {
    if (id.length === 0) fail('a user must be a non-empty string.');
    const entry: unknown = (allow as Readonly<Record<string, unknown>>)[id];
    if (isRole(entry)) {
      users.set(id, { role: entry });
      continue;
    }
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) {
      fail(`"${id}" needs one of the roles ${ADMIN_ROLES.join(', ')}, or { role, bots }.`);
    }
    const user = entry as Readonly<Record<string, unknown>>;
    // A typo such as `bot` would otherwise leave the user unscoped: refused instead.
    const extra = Object.keys(user).filter((key) => key !== 'role' && key !== 'bots');
    if (extra.length > 0) fail(`"${id}" has unknown keys: ${extra.join(', ')}.`);
    if (!isRole(user['role'])) {
      fail(`the role of "${id}" must be one of ${ADMIN_ROLES.join(', ')}.`);
    }
    const role = user['role'] as AdminRole;
    if (!Object.hasOwn(user, 'bots') || user['bots'] === undefined) {
      users.set(id, { role });
      continue;
    }
    const bots = user['bots'];
    if (
      !Array.isArray(bots) ||
      bots.length === 0 ||
      !bots.every((bot) => typeof bot === 'string' && bot.length > 0)
    ) {
      fail(`the bots of "${id}" must list at least one bot ID; leave them out for every bot.`);
    }
    const scope = [...new Set(bots as string[])].sort();
    for (const bot of scope) if (!botIds.includes(bot)) unknown.add(bot);
    users.set(id, { role, bots: scope });
  }
  return { users, unknownBots: [...unknown].sort() };
}

/** Whether the scope includes the bot: every bot without one. */
export function inScope(access: AdminAccess, bot: string | undefined): boolean {
  return access.bots === undefined || (bot !== undefined && access.bots.includes(bot));
}

/**
 * The least role of each console action (ADR-0034, decision 2), checked before any body is read.
 * The actions of live chat aren't here: `admin.console.live.role` is theirs (ADR-0055).
 */
export const ACTION_ROLES: Readonly<Record<string, AdminRole>> = {
  config: 'reviewer',
  doctor: 'developer',
  message: 'developer',
  delete: 'developer',
  conversations: 'reviewer',
  conversation: 'reviewer',
  'delete-conversation': 'owner',
  // The Tests view (0.8-q4): its runs spend tokens, as the playground's do.
  cases: 'developer',
  'run-case': 'developer',
};

/** The actions of live chat in the console (ADR-0055), whose least role is `admin.console.live.role`. */
export const LIVE_ACTIONS: readonly string[] = [
  'live',
  'live-page',
  'live-reply',
  'live-end',
  'live-done',
  'live-attend',
  'renew',
  // Joining a conversation nobody asked about, from its review (ADR-0055, decision 8).
  'live-join',
];

/**
 * The actions of each bot's live chat settings (ADR-0057). The read needs `admin.console.live.role`,
 * and a save the higher of it and `admin.console.live.settings.role`.
 */
export const LIVE_SETTINGS_ACTIONS: readonly string[] = ['live-settings', 'live-settings-save'];

/**
 * The least role of a console action: the table's, `liveRole` for a live action, and undefined for
 * any other action, or for a live action without `admin.console.live`. A settings action needs
 * `settingsRole` too, the role of `admin.console.live.settings`: undefined without it.
 */
export function actionRole(
  action: string,
  liveRole: AdminRole | undefined,
  settingsRole?: AdminRole | undefined,
): AdminRole | undefined {
  if (Object.hasOwn(ACTION_ROLES, action)) return ACTION_ROLES[action];
  if (LIVE_ACTIONS.includes(action)) return liveRole;
  if (!LIVE_SETTINGS_ACTIONS.includes(action) || !liveRole || !settingsRole) return undefined;
  if (action === 'live-settings') return liveRole;
  return hasRole(liveRole, settingsRole) ? liveRole : settingsRole;
}

/** What a dashboard handler may read. */
export type AdminStoreReads = AdminDashboardRequest['store'];

const NO_DAYS: AdminDays = { turns: [], bots: [] };
const NO_PAGE: AdminPage<never> = { items: [] };

/**
 * The admin store's reads, limited to the scope (ADR-0034, decision 3), and nothing else: no
 * writes, deletes, sweeps or checks. Built per request from the session, so a handler that forgets
 * a filter can't reach another bot's records.
 * - `days`: a bot in scope passes through, one outside gives nothing, and without a bot it is one
 *   query per bot in scope, put together (daily rows are per bot, so nothing is merged).
 * - `conversations` and `ratings`: a scope of one bot sets it; with several, the query must name
 *   one of them. Anything else gives an empty page.
 * - `transcript`: records of a bot outside the scope are none, as for an unknown conversation.
 */
export function scopedReads(store: AdminStore, access: AdminAccess): AdminStoreReads {
  const scope = access.bots;
  /** The bot a list may read: the one asked for, or the scope's only one; null for nothing. */
  const listBot = (bot: string | undefined): string | undefined | null => {
    if (scope === undefined) return bot;
    if (bot !== undefined) return scope.includes(bot) ? bot : null;
    return scope.length === 1 ? (scope[0] ?? null) : null;
  };
  return {
    async days(range, signal) {
      if (scope === undefined || range.bot !== undefined) {
        return inScope(access, range.bot) ? store.days(range, signal) : NO_DAYS;
      }
      // A version filter names one bot's version (ADR-0039). Refused here, not left to the store:
      // a store that ignores `version` would answer for every bot, outside the scope.
      if (range.version !== undefined) {
        throw new AskdareError('invalid_input', { message: 'A version filter needs a bot.' });
      }
      const pages = await Promise.all(scope.map((bot) => store.days({ ...range, bot }, signal)));
      const by = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
      const order = (
        a: { day: string; bot: string; version?: string | undefined },
        b: { day: string; bot: string; version?: string | undefined },
      ): number => by(a.day, b.day) || by(a.bot, b.bot) || by(versionOf(a), versionOf(b));
      return {
        turns: pages
          .flatMap((page) => page.turns)
          .sort((a, b) => order(a, b) || by(a.model, b.model)),
        bots: pages.flatMap((page) => page.bots).sort(order),
      };
    },
    async conversations(query, signal) {
      const bot = listBot(query.bot);
      if (bot === null) return NO_PAGE;
      return store.conversations(bot === undefined ? query : { ...query, bot }, signal);
    },
    async ratings(query, signal) {
      const bot = listBot(query.bot);
      if (bot === null) return NO_PAGE;
      return store.ratings(bot === undefined ? query : { ...query, bot }, signal);
    },
    async transcript(conversationId, signal) {
      const records = await store.transcript(conversationId, signal);
      return records.every((record) => inScope(access, record.bot)) ? records : [];
    },
  };
}
