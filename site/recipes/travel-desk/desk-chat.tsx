'use client';

import * as Chat from '@boldare/askdare/react';
import type { ReactElement } from 'react';
// The site's cards for get_current_time and get_exchange_rate (site/components/tool-cards.tsx).
import { toolRenderers as timeAndRateCards } from '@/components/tool-cards';
import { toolRenderers as deskCards } from './cards';

const toolRenderers = { ...timeAndRateCards, ...deskCards };

/** The travel desk inside the hotel's own page, with the weather and holiday cards. */
export function DeskChat({ config }: { readonly config: Chat.ChatConfig }): ReactElement {
  return (
    <Chat.Root
      config={config}
      toolRenderers={toolRenderers}
      starters={[
        'What will the weather be like this weekend?',
        'Is anything closed next week?',
        'Book a table for dinner tomorrow',
      ]}
    >
      <Chat.DefaultChat className="desk-chat" />
    </Chat.Root>
  );
}
