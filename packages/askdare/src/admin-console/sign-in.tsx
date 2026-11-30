/** @jsxImportSource preact */
/**
 * Sign-in with ADMIN_SECRET, or with the identity token the app's admin page links with
 * (ADR-0032, decision 8). The secret is cleared from the field once sent and never stored.
 */
import { useEffect, useState } from 'preact/hooks';
import { ConsoleError, call, setToken } from './api';
import { BoldareLogo, Orb } from './marks';
import type { SessionView } from './types';
import { describeError, ErrorNotice, Icon, Spinner } from './ui';

/** The identity token the app's admin page links with, taken off the address bar at once. */
function takeIdentity(): string | undefined {
  const match = /(?:^#|&)identity=([^&]+)/.exec(location.hash);
  if (!match?.[1]) return undefined;
  history.replaceState(null, '', location.pathname + location.search);
  return decodeURIComponent(match[1]);
}

/** Why a sign-in failed, without saying which part of a credential was wrong. */
function signInError(error: unknown, withLink: boolean): string {
  if (error instanceof ConsoleError && error.code === 'unauthorized') {
    return withLink
      ? 'This sign-in link didn’t work. It may have expired, or your account isn’t allowed in. Open the console again from your app.'
      : 'That secret didn’t work. Check ADMIN_SECRET in your app’s environment and try again.';
  }
  if (error instanceof ConsoleError && error.code === 'rate_limited') {
    return 'Too many sign-in attempts. Wait a minute, then try again.';
  }
  return describeError(error);
}

export function SignIn(props: {
  readonly onSignedIn: (session: SessionView) => void;
  /** Why the person is back here, such as an ended session. */
  readonly notice?: string | undefined;
}) {
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [shown, setShown] = useState(false);
  const signIn = async (body: { secret: string } | { identity: string }): Promise<void> => {
    setBusy(true);
    setError(undefined);
    try {
      const session = await call<SessionView & { token: string }>('session', body);
      setToken(session.token);
      props.onSignedIn(session);
    } catch (failure) {
      setError(signInError(failure, 'identity' in body));
      setBusy(false);
    }
  };
  // biome-ignore lint/correctness/useExhaustiveDependencies: once, when the page opens
  useEffect(() => {
    const identity = takeIdentity();
    if (identity) void signIn({ identity });
  }, []);
  return (
    <main class="ac-signin-page">
      {/*
        No aria-labelledby: <main> is the landmark already, and a form labelled by the heading
        inside it crashes Firefox (seen with axe in CI's Firefox, Playwright 1.65).
      */}
      <form
        class="ac-card ac-signin"
        onSubmit={(event) => {
          event.preventDefault();
          const input = (event.currentTarget as HTMLFormElement).elements.namedItem(
            'secret',
          ) as HTMLInputElement;
          const secret = input.value;
          input.value = '';
          setShown(false);
          if (secret) void signIn({ secret });
        }}
      >
        <Orb size={44} />
        <h1 id="ac-signin-title">
          askdare <span class="ac-gradient-text">Admin console</span>
        </h1>
        <p class="ac-muted">Sign in to see your bots, run checks and review conversations.</p>
        {props.notice && !error && <p class="ac-notice">{props.notice}</p>}
        <div class="ac-field">
          <label for="ac-secret">Admin secret</label>
          <div class="ac-secret">
            <input
              id="ac-secret"
              name="secret"
              // Preact's types tie `type` to the other attributes; both are fine for these.
              type={(shown ? 'text' : 'password') as 'password'}
              autocomplete="off"
              spellcheck={false}
              required
              aria-describedby="ac-secret-hint"
              aria-invalid={error ? true : undefined}
            />
            {/* One name, its state in aria-pressed: "Show secret, pressed" while it shows. */}
            <button
              type="button"
              class="ac-reveal"
              aria-label="Show secret"
              title={shown ? 'Hide secret' : 'Show secret'}
              aria-pressed={shown}
              onClick={() => setShown(!shown)}
            >
              <Icon name={shown ? 'eyeOff' : 'eye'} />
            </button>
          </div>
          <p id="ac-secret-hint" class="ac-hint">
            The <code>ADMIN_SECRET</code> from your app’s environment. It stays in this tab only.
          </p>
        </div>
        {error && <ErrorNotice>{error}</ErrorNotice>}
        <button type="submit" class="ac-btn ac-primary" disabled={busy}>
          {busy ? (
            <Spinner label="Signing in…" />
          ) : (
            <>
              Sign in
              <Icon name="send" />
            </>
          )}
        </button>
      </form>
      <p class="ac-signin-foot">
        <BoldareLogo />
        <span>askdare is open source, by Boldare</span>
      </p>
    </main>
  );
}
