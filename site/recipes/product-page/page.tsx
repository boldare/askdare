// In your app: app/products/[sku]/page.tsx, a Server Component.
import { getChatConfig } from '@boldare/askdare/next';
import { notFound } from 'next/navigation';
import type { ReactElement } from 'react';
import { bots } from './bot';
import { catalog, formatPrice } from './catalog';
import { ProductChat } from './product-chat';

export default async function ProductPage({
  params,
}: {
  params: Promise<{ sku: string }>;
}): Promise<ReactElement> {
  const product = await catalog.get(decodeURIComponent((await params).sku));
  if (!product) notFound();
  const price = formatPrice(product.price);
  return (
    <main>
      <h1>{product.name}</h1>
      <p>
        {price} · {product.summary}
      </p>
      <aside aria-label="Ask about this product">
        <ProductChat
          config={getChatConfig({ bots, bot: 'products' })}
          product={{ sku: product.sku, name: product.name, price }}
        />
      </aside>
    </main>
  );
}
