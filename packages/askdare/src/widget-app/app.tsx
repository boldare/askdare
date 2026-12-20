import { type ReactElement, useEffect, useMemo, useState } from 'react';
import type { HostBridge, PageLook } from '../chat/host-bridge';
import type { ChatStore } from '../chat/store';
import { ChatProvider, LookContext } from '../react/context';
import { DefaultPanel } from '../react/skin';
import { switchLook } from './look';

export interface AppProps {
  readonly store: ChatStore;
  readonly bridge: HostBridge;
  /** Inside an element of the host page (data-mode="inline"): no close button. */
  readonly inline?: boolean;
}

/** The chat in its iframe: the default look as the document's main landmark (ADR-0011). */
export function App({ store, bridge, inline = false }: AppProps): ReactElement {
  // A floating chat was just opened by the visitor; an inline one only loaded with the page.
  useEffect(() => {
    if (!inline) store.actions.focus();
  }, [inline, store]);
  const onClose = useMemo(
    () =>
      bridge.embedded && !inline
        ? () => {
            store.hide();
            bridge.close();
          }
        : undefined,
    [bridge, inline, store],
  );
  // The look the page switches to in place (ADR-0041); until then, the one the page opened in.
  const [look, setLook] = useState<PageLook>({});
  useEffect(
    () => bridge.onTheme((asked) => switchLook(store.config, asked, setLook)),
    [bridge, store],
  );
  return (
    <ChatProvider store={store}>
      <LookContext.Provider value={look}>
        <DefaultPanel headingLevel={1} onClose={onClose} ownsDocument />
      </LookContext.Provider>
    </ChatProvider>
  );
}
