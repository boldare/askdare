'use client';

import { useEffect, useRef, useState, useTransition } from 'react';

/** The console's address; the token goes in the fragment, which never reaches a server or a log. */
const CONSOLE = '/api/chat/admin';

/**
 * Opens the console with a fresh identity token from the server action, as soon as the page shows:
 * signing in is the only step. The button is there for when that fails.
 */
export function OpenConsole({ token }: { readonly token: () => Promise<string | null> }) {
  const [pending, startTransition] = useTransition();
  const [failed, setFailed] = useState(false);
  const started = useRef(false);
  const open = () =>
    startTransition(async () => {
      setFailed(false);
      try {
        const jwt = await token();
        if (jwt) window.location.assign(`${CONSOLE}#identity=${jwt}`);
        else window.location.reload();
      } catch {
        setFailed(true);
      }
    });
  // Once: the action uses up the session, so a second call (Strict Mode's) would find none.
  // biome-ignore lint/correctness/useExhaustiveDependencies: once, when the page opens
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    open();
  }, []);
  return (
    <>
      <button type="button" className="admin-primary" onClick={open} disabled={pending}>
        {pending || !failed ? 'Opening the console…' : 'Open the console'}
      </button>
      {failed ? (
        <p className="admin-error" role="alert">
          The console didn't open. Try again.
        </p>
      ) : null}
    </>
  );
}
