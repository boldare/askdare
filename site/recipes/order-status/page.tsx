// In your app: app/account/help/page.tsx, a Server Component.
import { getChatConfig } from '@boldare/askdare/next';
import { SignJWT } from 'jose';
import type { ReactElement } from 'react';
import { bots } from './bot';
import { ShopChat } from './shop-chat';

/** Your session lookup. Here: a made-up signed-in customer. */
const currentUser = async (): Promise<{ id: string; name: string; email: string } | null> => ({
  id: 'user_ana',
  name: 'Ana',
  email: 'ana@example.com',
});

/** A short-lived identity token for the bot `shop`, signed with IDENTITY_SECRET (docs/identity.md). */
const identityToken = async (user: { id: string; name: string; email: string }): Promise<string> =>
  new SignJWT({ name: user.name, email: user.email })
    .setProtectedHeader({ alg: 'HS256' })
    .setSubject(user.id)
    .setAudience('shop')
    .setIssuedAt()
    .setExpirationTime('1h')
    .sign(new TextEncoder().encode(process.env.IDENTITY_SECRET));

// The token is in the page's HTML: render the page per request, never from a shared cache.
export const dynamic = 'force-dynamic';

export default async function HelpPage(): Promise<ReactElement> {
  const user = await currentUser();
  const config = getChatConfig({ bots, bot: 'shop' });
  return <ShopChat config={config} identity={user ? await identityToken(user) : null} />;
}
