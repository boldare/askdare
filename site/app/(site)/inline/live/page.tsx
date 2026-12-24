import '../inline.css';
import { getChatConfig } from '@boldare/askdare/next';
import { notFound } from 'next/navigation';
import { connection } from 'next/server';
import { E2E_LIVE_BASE_PATH, e2eLiveBot, e2eLiveEnabled } from '@/e2e-live';
import { EventsDemo } from '../../events-demo';

/**
 * The live chat bot (site/e2e-live.ts) inside a page, for the end-to-end tests only
 * (e2e/live-chat.spec.ts). Off unless ASKDARE_E2E_LIVE is set: everywhere else it is a 404.
 */
export default async function LiveChatPage() {
  // Read at request time: the build doesn't have the variable.
  await connection();
  if (!e2eLiveEnabled()) notFound();
  const config = getChatConfig({
    bots: [e2eLiveBot],
    bot: 'live',
    basePath: E2E_LIVE_BASE_PATH,
    locale: 'en',
  });
  return (
    <main className="inline-page with-events">
      <h1>Live chat inside a page</h1>
      <EventsDemo config={config} chatClassName="inline-chat" />
    </main>
  );
}
