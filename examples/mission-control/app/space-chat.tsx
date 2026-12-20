'use client';

import * as Chat from '@boldare/askdare/react';
import { spaceCards } from '../space/cards';
import '../space/cards.css';

/** The chat inside the page (the React entry), with a card for each tool's result. */
export function SpaceChat({ config }: { readonly config: Chat.ChatConfig }) {
  return (
    <Chat.Root config={config} toolRenderers={spaceCards}>
      <Chat.DefaultChat className="space-chat" />
    </Chat.Root>
  );
}
