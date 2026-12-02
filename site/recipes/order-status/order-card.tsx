'use client';

import * as Chat from '@boldare/askdare/react';
import type { ReactElement } from 'react';
// Types only: the tool runs on the server and never reaches this bundle.
import type { orderStatus } from './tools';

const STATUS = { processing: 'Being packed', shipped: 'On its way', delivered: 'Delivered' };

/** One order, as `get_order_status`'s `ui` describes it. React escapes every value. */
export function OrderCard({ data }: Chat.ToolRendererProps<typeof orderStatus>): ReactElement {
  return (
    <figure className="order-card">
      <figcaption>
        Order {data.orderNumber}: {STATUS[data.status]}
        {data.eta && `, arriving ${data.eta}`}
      </figcaption>
      <ul>
        {data.items.map((item) => (
          <li key={item.name}>
            {item.quantity} × {item.name}
          </li>
        ))}
      </ul>
      {/* The URL comes from your order system, and Chat.Link allows only http(s) and mailto. */}
      {data.trackingUrl && <Chat.Link href={data.trackingUrl}>Track the parcel</Chat.Link>}
    </figure>
  );
}

export const toolRenderers = {
  get_order_status: OrderCard,
} satisfies Chat.ToolRenderers<[typeof orderStatus]>;
