/** Signs visitors in (the host page) and console users (e2e/admin.spec.ts), as the site's backend would. */
export const IDENTITY_SECRET = 'e2e-identity-secret-shared-with-the-host-page';
/** Signs in to the admin console (ADR-0032): different from CHAT_SECRET and IDENTITY_SECRET. */
export const ADMIN_SECRET = 'e2e-admin-secret-different-from-the-others';
/** A user an identity token may sign in to the console as (`admin.console.allow`): a developer. */
export const ADMIN_USER = 'e2e-admin';
/** A `reviewer` limited to the `sage` bot (ADR-0034). */
export const REVIEWER_USER = 'e2e-reviewer';
/** Vercel Cron's bearer token for the site's sweep route (site/app/api/cron/sweep). */
export const CRON_SECRET = 'e2e-cron-secret-different-from-the-others';

/** The console's Google sign-in on /admin, against e2e/servers/mock-oidc.mjs instead of Google. */
export const MOCK_OIDC_PORT = 4130;
export const MOCK_OIDC_ISSUER = `http://127.0.0.1:${MOCK_OIDC_PORT}`;
export const GOOGLE_CLIENT_ID = 'e2e-client.apps.googleusercontent.com';
export const GOOGLE_CLIENT_SECRET = 'e2e-google-client-secret';
/** Encrypts the /admin session cookie; different from every other secret. */
export const ADMIN_SESSION_SECRET = 'e2e-admin-session-secret-different-from-the-others';
/** On ADMIN_ALLOW. The mock provider sends it with capitals, which the site lowercases. */
export const LISTED_EMAIL = 'console@example.test';
/** The accounts the mock provider offers, by the button the test presses. */
export const MOCK_ACCOUNTS = {
  Listed: { sub: '1001', email: 'Console@Example.test', email_verified: true },
  Stranger: { sub: '1002', email: 'stranger@example.test', email_verified: true },
  Unverified: { sub: '1003', email: LISTED_EMAIL, email_verified: false },
} as const;
