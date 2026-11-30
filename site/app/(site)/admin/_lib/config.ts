/** Google's OpenID Connect issuer; the only one a deployed site uses. */
export const GOOGLE_ISSUER = 'https://accounts.google.com';

/** Where Google sends the browser back to, on the site's own origin. */
export const CALLBACK_PATH = '/admin/callback';

/** The console's sign-in for the askdare team: Google's OIDC client and the site's two secrets. */
export interface SignInSetup {
  /** Google, or a mock provider on this machine (`ADMIN_OIDC_ISSUER`, below). */
  readonly issuer: URL;
  readonly clientId: string;
  readonly clientSecret: string;
  /** Encrypts the session cookie (`ADMIN_SESSION_SECRET`). */
  readonly sessionSecret: string;
  /** Signs the identity token the console checks (`IDENTITY_SECRET`, ADR-0032 decision 8). */
  readonly identitySecret: string;
}

/** Why the sign-in is off; names variables only, never their values. */
export type SetupProblem =
  | 'missing'
  | 'ADMIN_SESSION_SECRET too short'
  | 'IDENTITY_SECRET too short'
  | 'secrets not distinct'
  | 'ADMIN_OIDC_ISSUER not a loopback http URL';

const MIN_SECRET = 32;

/**
 * Reads the sign-in's environment. Without the Google client or either secret the sign-in is off
 * and `/admin` points to `ADMIN_SECRET`; a secret that is too short, or the same as another, turns
 * it off too rather than signing with it.
 *
 * `ADMIN_OIDC_ISSUER` replaces Google only with a provider on this machine (`http://127.0.0.1:…` or
 * `http://localhost:…`), which is how the e2e tests run the whole flow against a mock. A deployed
 * function can't reach one, so it can't point production's sign-in anywhere else.
 */
export function readSetup(
  env: Readonly<Record<string, string | undefined>>,
): SignInSetup | SetupProblem {
  const clientId = env['GOOGLE_CLIENT_ID']?.trim();
  const clientSecret = env['GOOGLE_CLIENT_SECRET']?.trim();
  const sessionSecret = env['ADMIN_SESSION_SECRET'];
  const identitySecret = env['IDENTITY_SECRET'];
  if (!clientId || !clientSecret || !sessionSecret || !identitySecret) return 'missing';
  if (sessionSecret.length < MIN_SECRET) return 'ADMIN_SESSION_SECRET too short';
  if (identitySecret.length < MIN_SECRET) return 'IDENTITY_SECRET too short';
  const others = [env['ADMIN_SECRET'], env['CHAT_SECRET'], clientSecret].filter(Boolean);
  if (sessionSecret === identitySecret || others.includes(sessionSecret)) {
    return 'secrets not distinct';
  }
  if (others.includes(identitySecret)) return 'secrets not distinct';

  const override = env['ADMIN_OIDC_ISSUER']?.trim();
  let issuer = new URL(GOOGLE_ISSUER);
  if (override) {
    const candidate = URL.canParse(override) ? new URL(override) : undefined;
    if (!candidate || !isLoopback(candidate)) return 'ADMIN_OIDC_ISSUER not a loopback http URL';
    issuer = candidate;
  }
  return { issuer, clientId, clientSecret, sessionSecret, identitySecret };
}

/** A plain-http issuer on this machine: the only kind that may replace Google. */
export function isLoopback(url: URL): boolean {
  return (
    url.protocol === 'http:' &&
    (url.hostname === '127.0.0.1' || url.hostname === 'localhost' || url.hostname === '[::1]')
  );
}
