'use client';

import * as Chat from '@boldare/askdare/react';
import type { ReactElement } from 'react';
import { toolRenderers } from './order-card';

/** The chat inside the account page, with the customer's identity and the order card. */
export function ShopChat({
  config,
  identity,
}: {
  readonly config: Chat.ChatConfig;
  readonly identity: string | null;
}): ReactElement {
  return (
    <Chat.Root
      config={config}
      // `null` signs the visitor out: never leave the prop out on a page a user can sign out of.
      identity={identity}
      toolRenderers={toolRenderers}
      starters={['Where is my order?', 'I want to return something']}
    >
      <Chat.DefaultChat className="shop-chat" />
    </Chat.Root>
  );
}
