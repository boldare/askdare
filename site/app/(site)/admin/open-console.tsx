'use client';

import { useState, useTransition } from 'react';

/** The console's address; the token goes in the fragment, which never reaches a server or a log. */
const CONSOLE = '/api/chat/admin';

/** Opens the console with a fresh identity token from the server action. */
export function OpenConsole({ token }: { readonly token: () => Promise<string | null> }) {
  const [pending, startTransition] = useTransition();
  const [failed, setFailed] = useState(false);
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
  return (
    <>
      <button type="button" className="admin-primary" onClick={open} disabled={pending}>
        {pending ? 'Opening…' : 'Open the console'}
      </button>
      {failed ? (
        <p className="admin-error" role="alert">
          The console didn't open. Try again.
        </p>
      ) : null}
    </>
  );
}
