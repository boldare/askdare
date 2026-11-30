import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import { currentVisitor } from './_lib/current';
import { openConsoleToken } from './actions';
import { OpenConsole } from './open-console';
import './admin.css';

// The askdare team's way into the site's console (ADR-0016, ADR-0034 decision 6): the site signs
// them in with Google and passes askdare an identity token; askdare only checks who they are.
// Read on every request, so a change to ADMIN_ALLOW counts at once. A listed account goes straight
// on to the console; `/admin?signout` stays here, with Sign out.
export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
  title: 'Console sign-in · askdare',
  robots: { index: false, follow: false },
};

const ERRORS = {
  failed: "That sign-in didn't work. Try again.",
  unverified: 'This account has no access.',
} as const;

export default async function AdminPage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const visitor = await currentVisitor();
  const { error, signout } = await searchParams;
  const message = error === 'failed' || error === 'unverified' ? ERRORS[error] : undefined;

  switch (visitor.status) {
    case 'off':
      return (
        <Panel>
          <p>Sign-in with Google isn't configured on this deployment.</p>
          {process.env.ADMIN_SECRET ? (
            <p>
              Open the console with the admin secret instead:{' '}
              <a href="/api/chat/admin">the console</a>.
            </p>
          ) : (
            <p>The console isn't on here either.</p>
          )}
        </Panel>
      );
    case 'signed-out':
      return (
        <Panel>
          <p>Sign in with the Google account the askdare team listed for you.</p>
          {message ? (
            <p className="admin-error" role="alert">
              {message}
            </p>
          ) : null}
          <form method="post" action="/admin/sign-in">
            <button type="submit" className="admin-primary">
              Sign in with Google
            </button>
          </form>
        </Panel>
      );
    case 'no-access':
      return (
        <Panel>
          <p>
            Signed in as <strong>{visitor.email}</strong>.
          </p>
          <p className="admin-error" role="alert">
            This account has no access.
          </p>
          <SignOut />
        </Panel>
      );
    case 'listed':
      return (
        <Panel>
          <p>
            Signed in as <strong>{visitor.email}</strong>.
          </p>
          <OpenConsole token={openConsoleToken} auto={signout === undefined}>
            <SignOut />
          </OpenConsole>
        </Panel>
      );
  }
}

function Panel({ children }: { readonly children: ReactNode }) {
  return (
    <div className="demo admin-sign-in" data-theme="aura">
      <main className="admin-card">
        <p className="admin-product">askdare</p>
        <h1>Admin console</h1>
        {children}
      </main>
    </div>
  );
}

function SignOut() {
  return (
    <form method="post" action="/admin/sign-out">
      <button type="submit" className="admin-secondary">
        Sign out
      </button>
    </form>
  );
}
