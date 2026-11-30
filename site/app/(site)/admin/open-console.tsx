'use client';

import { useEffect, useRef, useState, useTransition } from 'react';

/** The console's address; the token goes in the fragment, which never reaches a server or a log. */
const CONSOLE = '/api/chat/admin';
/** `/admin` without the automatic open, which shows whoever is signed in and Sign out. */
const STAY = '/admin?signout';

/**
 * Opens the console with a fresh identity token from the server action: at once when `auto` is
 * set, otherwise with the button, which also stays as the way to try again.
 *
 * An automatic open replaces `/admin` in the history, so Back from the console doesn't land here
 * and open it again. When the server action says no (`null`: the session ended or the account was
 * taken off ADMIN_ALLOW), the browser goes to `/admin?signout`, which shows why and opens nothing by
 * itself, so a page and an action that disagree can't bounce between each other.
 */
export function OpenConsole({
  token,
  auto = false,
}: {
  readonly token: () => Promise<string | null>;
  readonly auto?: boolean;
}) {
  const [pending, startTransition] = useTransition();
  const [failed, setFailed] = useState(false);
  const started = useRef(false);
  const open = (replace: boolean) =>
    startTransition(async () => {
      setFailed(false);
      try {
        const jwt = await token();
        if (!jwt) window.location.replace(STAY);
        else if (replace) window.location.replace(`${CONSOLE}#identity=${jwt}`);
        else window.location.assign(`${CONSOLE}#identity=${jwt}`);
      } catch {
        setFailed(true);
      }
    });
  // biome-ignore lint/correctness/useExhaustiveDependencies: once, when the page opens
  useEffect(() => {
    if (!auto || started.current) return;
    started.current = true;
    open(true);
  }, []);
  return (
    <>
      <button
        type="button"
        className="admin-primary"
        onClick={() => open(false)}
        disabled={pending}
      >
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
