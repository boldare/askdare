'use client';

import * as Chat from '@boldare/askdare/react';
import type { ReactElement } from 'react';
import { sendChatEvent } from './send';

/** The chat inside your page, sending its events to GA4 and Plausible. */
export function AnalyticsChat({ config }: { readonly config: Chat.ChatConfig }): ReactElement {
  // `ChatEvent` fits `sendChatEvent`. A new function on each render wouldn't restart the chat.
  return (
    <Chat.Root config={config} onEvent={sendChatEvent}>
      <Chat.DefaultChat className="help-chat" />
    </Chat.Root>
  );
}
