import * as oidc from 'openid-client';
import { sessionEmail } from './allow';
import { CALLBACK_PATH, isLoopback, type SignInSetup } from './config';
import type { CookieState } from './session';

// OpenID Connect's code flow with PKCE, state and nonce, through openid-client (a certified relying
// party). Google is discovered once per instance; a failed discovery is retried on the next sign-in.

let discovered: { readonly key: string; readonly config: Promise<oidc.Configuration> } | undefined;

function configuration(setup: SignInSetup): Promise<oidc.Configuration> {
  const key = `${setup.issuer.href} ${setup.clientId}`;
  if (discovered?.key !== key) {
    const config = oidc.discovery(
      setup.issuer,
      setup.clientId,
      { client_secret: setup.clientSecret },
      oidc.ClientSecretPost(setup.clientSecret),
      {
        execute: [
          // Checks the ID token's signature against the provider's keys too, not only TLS.
          oidc.enableNonRepudiationChecks,
          // Only a mock provider on this machine (see readSetup) is reached over plain http.
          ...(isLoopback(setup.issuer) ? [oidc.allowInsecureRequests] : []),
        ],
      },
    );
    config.catch(() => {
      if (discovered?.config === config) discovered = undefined;
    });
    discovered = { key, config };
  }
  return discovered.config;
}

/** The callback on the origin the browser used: production's or localhost's, as registered with Google. */
const redirectUri = (origin: string): string => new URL(CALLBACK_PATH, origin).href;

/** Where to send the browser to sign in, and the checks to keep for Google's answer. */
export async function startSignIn(
  setup: SignInSetup,
  origin: string,
): Promise<{ readonly url: URL; readonly flow: CookieState & { kind: 'flow' } }> {
  const config = await configuration(setup);
  const verifier = oidc.randomPKCECodeVerifier();
  const state = oidc.randomState();
  const nonce = oidc.randomNonce();
  const url = oidc.buildAuthorizationUrl(config, {
    redirect_uri: redirectUri(origin),
    // The email only: no profile, no other Google data.
    scope: 'openid email',
    code_challenge: await oidc.calculatePKCECodeChallenge(verifier),
    code_challenge_method: 'S256',
    state,
    nonce,
    // Lets someone signed in to several Google accounts pick the listed one.
    prompt: 'select_account',
  });
  return { url, flow: { kind: 'flow', state, nonce, verifier } };
}

/**
 * Google's answer at the callback: the code exchanged with the PKCE verifier, the state and nonce
 * checked, the ID token's issuer, audience, lifetime and signature verified. Returns the verified
 * email, lowercased, or `undefined` when Google doesn't vouch for it (`email_verified` not `true`).
 * Throws when the answer itself is wrong or refused.
 */
export async function finishSignIn(
  setup: SignInSetup,
  callback: URL,
  flow: CookieState & { kind: 'flow' },
): Promise<string | undefined> {
  const config = await configuration(setup);
  // Only the code and the state, on the registered callback URL, whatever else the request had.
  const current = new URL(redirectUri(callback.origin));
  for (const name of ['code', 'state', 'error', 'error_description', 'iss']) {
    const value = callback.searchParams.get(name);
    if (value !== null) current.searchParams.set(name, value);
  }
  const tokens = await oidc.authorizationCodeGrant(config, current, {
    pkceCodeVerifier: flow.verifier,
    expectedState: flow.state,
    expectedNonce: flow.nonce,
    idTokenExpected: true,
  });
  const claims = tokens.claims();
  return claims ? sessionEmail(claims) : undefined;
}
