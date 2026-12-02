/*
 * A made-up outdoor shop's catalog, in memory: the recipe "A product page assistant"
 * (docs/recipe-product-page.md). Replace `catalog` with your product API, search or database.
 */

export interface Product {
  readonly sku: string;
  readonly name: string;
  readonly category: 'tent' | 'sleeping-bag' | 'stove';
  /** In euro cents. */
  readonly price: number;
  readonly summary: string;
  readonly specs: Readonly<Record<string, string>>;
  readonly inStock: boolean;
  /** What your supplier charges: the model and the visitor never need it. */
  readonly cost: number;
}

const PRODUCTS: readonly Product[] = [
  {
    sku: 'TENT-2P-LITE',
    name: 'Ridge 2 tent',
    category: 'tent',
    price: 34900,
    summary: 'A two-person backpacking tent, 1.4 kg, pitches in five minutes.',
    specs: { weight: '1.4 kg', seasons: '3', sleeps: '2', packed: '45 × 15 cm' },
    inStock: true,
    cost: 16000,
  },
  {
    sku: 'TENT-3P-FAMILY',
    name: 'Meadow 3 tent',
    category: 'tent',
    price: 27900,
    summary: 'A roomy three-person tent with a porch, for campsites rather than trails.',
    specs: { weight: '3.9 kg', seasons: '3', sleeps: '3', packed: '60 × 22 cm' },
    inStock: true,
    cost: 12000,
  },
  {
    sku: 'TENT-2P-WINTER',
    name: 'Summit 2 tent',
    category: 'tent',
    price: 59900,
    summary: 'A two-person four-season tent for snow and wind.',
    specs: { weight: '2.6 kg', seasons: '4', sleeps: '2', packed: '50 × 18 cm' },
    inStock: false,
    cost: 31000,
  },
  {
    sku: 'BAG-DOWN-0',
    name: 'Ember 0° sleeping bag',
    category: 'sleeping-bag',
    price: 31900,
    summary: 'A down sleeping bag, comfortable to 0 °C, 900 g.',
    specs: { weight: '900 g', comfort: '0 °C', fill: 'duck down 90/10' },
    inStock: true,
    cost: 14000,
  },
  {
    sku: 'STOVE-GAS-MINI',
    name: 'Spark gas stove',
    category: 'stove',
    price: 4900,
    summary: 'A 75 g canister stove that boils a litre in four minutes.',
    specs: { weight: '75 g', fuel: 'screw-on gas canister' },
    inStock: true,
    cost: 1800,
  },
];

export const catalog = {
  get: async (sku: string): Promise<Product | undefined> =>
    PRODUCTS.find((product) => product.sku === sku),
  search: async (options: {
    category: Product['category'];
    maxPrice: number | null;
  }): Promise<readonly Product[]> =>
    PRODUCTS.filter(
      (product) =>
        product.category === options.category &&
        (options.maxPrice === null || product.price <= options.maxPrice),
    ),
};

/** The product's page on your site, built from the catalog, never from what the model wrote. */
export const productPath = (sku: string): string => `/products/${encodeURIComponent(sku)}`;

export const formatPrice = (cents: number): string =>
  new Intl.NumberFormat('en-IE', { style: 'currency', currency: 'EUR' }).format(cents / 100);
