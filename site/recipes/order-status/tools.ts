import { defineTool } from '@boldare/askdare';
import { z } from 'zod';
import { orders } from './orders';

/*
 * Who the customer is comes from `identity`, which askdare verified from the token your backend
 * signed (docs/identity.md). It is never an argument: the model can be talked into any user ID.
 */

const NOT_SIGNED_IN = { error: 'The visitor is not signed in. Ask them to sign in first.' };

export const myOrders = defineTool({
  name: 'get_my_orders',
  description:
    "The signed-in customer's recent orders: number, status and date. Use it when they ask about an order without giving its number.",
  input: z.object({}),
  execute: async (_input, { identity }) => {
    if (!identity) return NOT_SIGNED_IN;
    const list = await orders.forCustomer(identity.id);
    return {
      orders: list
        .slice(0, 5)
        .map(({ number, status, placedOn }) => ({ number, status, placedOn })),
    };
  },
});

export const orderStatus = defineTool({
  name: 'get_order_status',
  description:
    "Status, items and delivery date of one of the signed-in customer's orders, by its six-digit number.",
  input: z.object({
    orderNumber: z
      .string()
      .regex(/^\d{6}$/)
      .describe('Six-digit order number'),
  }),
  execute: async ({ orderNumber }, { identity }) => {
    if (!identity) return NOT_SIGNED_IN;
    // The verified identity decides whose orders are looked up, never the model's arguments.
    const order = await orders.find(orderNumber, identity.id);
    if (!order) return { error: `There is no order ${orderNumber} on this account.` };
    // The fields the model needs, not the whole record: no warehouse notes.
    return {
      orderNumber: order.number,
      status: order.status,
      placedOn: order.placedOn,
      items: order.items,
      carrier: order.carrier?.name ?? null,
      trackingUrl: order.carrier?.trackingUrl ?? null,
      eta: order.eta,
    };
  },
  // What the visitor sees as a card: order-card.tsx draws it (docs/tools.md#cards-for-the-visitor).
  ui: (order) =>
    'error' in order
      ? undefined
      : {
          orderNumber: order.orderNumber,
          status: order.status,
          eta: order.eta,
          items: order.items,
          trackingUrl: order.trackingUrl,
        },
  // Buttons under the answer. A click sends the text as the visitor's message; the model decides.
  replies: (order) => {
    if ('error' in order) return ['Talk to a person'];
    switch (order.status) {
      case 'processing':
        return ['Change the delivery address', 'Talk to a person'];
      case 'shipped':
        return ['Track the parcel', 'Talk to a person'];
      case 'delivered':
        return ['Return an item', 'Something is missing', 'Talk to a person'];
    }
  },
});
