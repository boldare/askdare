import type { AdminRole } from '@boldare/askdare';
import type { ChatHandlerAdminOptions, ChatHandlerAdminUser } from '@boldare/askdare/next';

/** The console's `admin.console.allow`: a list of users, or users with a role and bots. */
export type AdminAllow = NonNullable<NonNullable<ChatHandlerAdminOptions['console']>['allow']>;

/**
 * `ADMIN_ALLOW`, read once for the console (`chat.ts`) and for the sign-in at `/admin`, so both
 * see the same users. Comma-separated, each entry trimmed and empty ones dropped; each user
 * optionally with a role and bots (ADR-0034): `a@x.com:owner,b@x.com:reviewer:support+sage`.
 * A plain list stays a list; once any entry has a role, a user without one is a `developer` on
 * every bot, as a plain list was before roles. The library checks the role and bots on the
 * console's first request.
 */
export function readAdminAllow(value: string | undefined): AdminAllow {
  const entries = (value ?? '')
    .split(',')
    .map((entry) => entry.trim().split(':'))
    .filter(([user]) => user);
  if (entries.every((entry) => entry.length === 1)) return entries.map(([user = '']) => user);
  const allow: Record<string, ChatHandlerAdminUser> = {};
  for (const [user = '', role = 'developer', bots] of entries) {
    const scope = bots?.split('+').filter(Boolean);
    allow[user] = {
      role: role as AdminRole,
      ...(scope ? { bots: scope as unknown as readonly [string, ...string[]] } : {}),
    };
  }
  return allow;
}

/** The users `allow` lets in: what askdare matches an identity token's `sub` against, exactly. */
export function adminUsers(allow: AdminAllow): readonly string[] {
  return Array.isArray(allow) ? allow : Object.keys(allow);
}
