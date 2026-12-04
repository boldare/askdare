import { defineTool } from '@boldare/askdare';
import { z } from 'zod';
import { catalog, formatPrice, type Product, productPath } from './catalog';

/** What the model and the card may know of a product: no supplier cost. */
const publicFields = (product: Product) => ({
  sku: product.sku,
  name: product.name,
  price: formatPrice(product.price),
  summary: product.summary,
  specs: product.specs,
  inStock: product.inStock,
  path: productPath(product.sku),
});

export const getProduct = defineTool({
  name: 'get_product',
  description:
    'Details of one product by its SKU: price, specifications and stock. The page context names the SKU of the product the visitor is looking at.',
  input: z.object({
    sku: z
      .string()
      .regex(/^[A-Z0-9-]{3,32}$/)
      .describe('The SKU, for example TENT-2P-LITE'),
  }),
  execute: async ({ sku }) => {
    const product = await catalog.get(sku);
    return product ? publicFields(product) : { error: `There is no product ${sku}.` };
  },
});

export const findProducts = defineTool({
  name: 'find_products',
  description:
    'Products of a category, optionally up to a price. Use it to suggest alternatives or products that go with the one on the page.',
  input: z.object({
    category: z.enum(['tent', 'sleeping-bag', 'stove']),
    maxPriceEuros: z
      .number()
      .int()
      .positive()
      .nullable()
      .describe('Highest price in euros, or null'),
  }),
  execute: async ({ category, maxPriceEuros }) => {
    const products = await catalog.search({
      category,
      maxPrice: maxPriceEuros === null ? null : maxPriceEuros * 100,
    });
    return { products: products.slice(0, 4).map(publicFields) };
  },
  // The cards: product-cards.tsx draws one per product.
  ui: ({ products }) => ({
    products: products.map(({ sku, name, price, inStock, path }) => ({
      sku,
      name,
      price,
      inStock,
      path,
    })),
  }),
});
