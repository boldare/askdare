/*
 * A made-up shop's orders, in memory: the recipe "Order status for a signed-in customer"
 * (docs/recipe-order-status.md). Replace `orders` with your own order API or database.
 */

export type OrderStatus = 'processing' | 'shipped' | 'delivered';

export interface Order {
  readonly number: string;
  /** Your user ID: the `sub` your backend signs into the identity token. */
  readonly customerId: string;
  readonly status: OrderStatus;
  readonly placedOn: string;
  readonly items: readonly { readonly name: string; readonly quantity: number }[];
  readonly carrier: { readonly name: string; readonly trackingUrl: string } | null;
  readonly eta: string | null;
  /** Something the visitor must never see, and the model doesn't need. */
  readonly warehouseNote: string;
}

const ORDERS: readonly Order[] = [
  {
    number: '104233',
    customerId: 'user_ana',
    status: 'shipped',
    placedOn: '2026-11-28',
    items: [{ name: 'Linen shirt, sand, M', quantity: 1 }],
    carrier: { name: 'DHL', trackingUrl: 'https://tracking.example.com/DHL/JD014600003' },
    eta: '2026-12-04',
    warehouseNote: 'Packed by station 4.',
  },
  {
    number: '104237',
    customerId: 'user_ana',
    status: 'processing',
    placedOn: '2026-12-01',
    items: [
      { name: 'Wool socks, grey', quantity: 3 },
      { name: 'Canvas tote', quantity: 1 },
    ],
    carrier: null,
    eta: null,
    warehouseNote: 'Waiting for the socks.',
  },
  {
    number: '104240',
    customerId: 'user_ben',
    status: 'delivered',
    placedOn: '2026-11-20',
    items: [{ name: 'Rain jacket, navy, L', quantity: 1 }],
    carrier: { name: 'UPS', trackingUrl: 'https://tracking.example.com/UPS/1Z999AA10123456784' },
    eta: null,
    warehouseNote: '',
  },
];

export const orders = {
  /** The customer's orders, newest first. */
  forCustomer: async (customerId: string): Promise<readonly Order[]> =>
    ORDERS.filter((order) => order.customerId === customerId).toSorted((a, b) =>
      b.placedOn.localeCompare(a.placedOn),
    ),
  /** One order, only if it is this customer's: someone else's is "not found", not "forbidden". */
  find: async (number: string, customerId: string): Promise<Order | undefined> =>
    ORDERS.find((order) => order.number === number && order.customerId === customerId),
};
