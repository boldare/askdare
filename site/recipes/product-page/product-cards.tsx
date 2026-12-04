'use client';

import * as Chat from '@boldare/askdare/react';
import Link from 'next/link';
import type { ReactElement } from 'react';
// Types only: the tool runs on the server and never reaches this bundle.
import type { findProducts } from './tools';

/** Products as cards under the answer. React escapes every value. */
function ProductCards({ data }: Chat.ToolRendererProps<typeof findProducts>): ReactElement {
  const { actions, state } = Chat.useChat();
  return (
    <ul className="product-cards">
      {data.products.map((product) => (
        <li key={product.sku}>
          {/* `path` is built by the tool from your catalog (productPath), never by the model. */}
          <Link href={product.path}>{product.name}</Link>
          <p>
            {product.price}
            {product.inStock ? '' : ' · out of stock'}
          </p>
          <button
            type="button"
            disabled={state.busy}
            onClick={() => void actions.send(`How does the ${product.name} compare?`)}
          >
            Compare
          </button>
        </li>
      ))}
    </ul>
  );
}

export const toolRenderers = { find_products: ProductCards } satisfies Chat.ToolRenderers<
  [typeof findProducts]
>;
