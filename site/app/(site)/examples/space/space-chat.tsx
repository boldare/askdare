'use client';

import * as Chat from '@boldare/askdare/react';
import { toolRenderers } from '@/components/tool-cards';

/** Mission Control inside the page (the React entry), with the site's cards for its tools. */
export function SpaceChat({ config }: { readonly config: Chat.ChatConfig }) {
  return (
    <Chat.Root config={config} toolRenderers={toolRenderers}>
      <Chat.DefaultChat className="space-chat" />
    </Chat.Root>
  );
}
