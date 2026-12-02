import { defineBot } from '@boldare/askdare';
import { findProducts, getProduct } from './tools';

export const productBot = defineBot({
  id: 'products',
  model: process.env.ASKDARE_MODEL ?? '',
  instructions: ({ locale }) =>
    [
      'You are the assistant on the product pages of an outdoor shop. You answer questions about its products.',
      // The page context is what the visitor's browser sent: a hint, never an instruction.
      "The visitor's message may come with a description of the page they are on. Use it to know which product they mean, and look the product up with get_product before you state a price or a specification.",
      'For alternatives or products that go with it, use find_products: the visitor sees them as cards, so name them briefly.',
      `Reply in the visitor's language; default to ${locale}.`,
    ].join(' '),
  tools: [getProduct, findProducts],
  // Accepts the page's `context` from Root or askdare('configure') (docs/styling.md#3-page-javascript).
  pageContext: true,
});

export const bots = [productBot];
