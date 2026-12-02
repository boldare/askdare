'use client';

import * as Chat from '@boldare/askdare/react';
import type { ReactElement } from 'react';
import { toolRenderers } from './product-cards';

/** The chat beside the product, told which product the page shows. */
export function ProductChat({
  config,
  product,
}: {
  readonly config: Chat.ChatConfig;
  readonly product: { readonly sku: string; readonly name: string; readonly price: string };
}): ReactElement {
  return (
    <Chat.Root
      config={config}
      // At most 1,000 characters. It travels with the visitor's message, as part of their turn.
      context={`Product page: ${product.name} (SKU ${product.sku}), ${product.price}.`}
      greeting={`Questions about the ${product.name}?`}
      starters={['Is it good for two people?', 'What goes with it?']}
      toolRenderers={toolRenderers}
    >
      <Chat.DefaultChat className="product-chat" headingLevel={2} />
    </Chat.Root>
  );
}
