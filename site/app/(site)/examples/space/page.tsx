import { getChatConfig } from '@boldare/askdare/next';
import type { Metadata } from 'next';
import { bots } from '@/askdare.config';
import { PREVIEW } from '../../preview';
import { GITHUB_URL } from '../../project-links';
import { SiteFooter, SiteHeader } from '../../site-chrome';
import { SpaceChat } from './space-chat';
import './space.css';

const title = 'Mission Control: tools on live data · askdare';
const description =
  'An askdare bot on public APIs: where the ISS is, the next rocket launches and NASA’s picture of the day, as cards under its answers.';

export const metadata: Metadata = {
  title,
  description,
  openGraph: { type: 'website', siteName: 'askdare', title, description, images: [PREVIEW] },
  twitter: { card: 'summary_large_image', title, description, images: [PREVIEW] },
};

const SOURCE = `${GITHUB_URL}/tree/main/site/examples/space`;
/** The same bot as an app to clone (examples/mission-control). */
const EXAMPLE = `${GITHUB_URL}/tree/main/examples/mission-control`;

type Search = Promise<Record<string, string | string[] | undefined>>;

/** What each card shows, and the askdare feature behind it. */
const CARDS = [
  {
    title: 'Where the ISS is',
    text: 'get_iss_position asks wheretheiss.at. Its ui picks the position, and the card draws it as a dot on a world map in inline SVG.',
    feature: 'A tool and its card',
    href: '/docs/tools#cards-for-the-visitor',
  },
  {
    title: 'The next launches',
    text: 'get_next_launches reads The Space Devs’ Launch Library 2, once every ten minutes for the whole site, and filters that list by provider or pad. The card counts down in your browser.',
    feature: 'Reply options from a tool',
    href: '/docs/reply-options',
  },
  {
    title: 'NASA’s picture of the day',
    text: 'get_space_picture reads NASA’s APOD feed. The card shows the title and credit and links to NASA’s page: APOD can’t say which pictures are free to show here.',
    feature: 'Tools',
    href: '/docs/tools',
  },
  {
    title: 'A launch watchlist',
    text: 'Ask to be reminded of a launch: add_to_watchlist waits for you to approve it in the chat before it writes anything. It’s a demo: no reminder is ever sent, and the list holds five launches for a day under your chat’s pseudonymous id, with nothing else about you.',
    feature: 'Approving a call',
    href: '/docs/tools#approving-a-call',
  },
  {
    title: 'Your own night sky',
    text: 'Attach a photo and ask what’s in it. Ask for launch alerts and the bot shows a form; ask for a person and it hands the chat off. Both go to the site’s log here, never to anyone.',
    feature: 'Attachments, forms and handoff',
    href: '/docs/forms',
  },
] as const;

/**
 * Mission Control (0.9-d2): the chat inside the page, beside what each of its cards shows. The page
 * is English; `?lang=pl` shows the chat, its cards and options in Polish.
 */
export default async function SpacePage({ searchParams }: { readonly searchParams: Search }) {
  const locale = (await searchParams).lang === 'pl' ? 'pl' : 'en';
  const config = getChatConfig({ bots, bot: 'space', locale });
  return (
    <div className="demo space-page" data-theme="aura">
      <SiteHeader
        links={[
          { href: '/#features', label: 'Features' },
          { href: '/docs/examples', label: 'Examples' },
          { href: '/docs', label: 'Docs' },
        ]}
        action={{ href: '/docs/getting-started', label: 'Get started' }}
      />

      <main className="section space-main">
        <header className="space-intro">
          <h1 id="headline">
            <strong>Mission Control</strong> <span>on live data</span>
          </h1>
          <p className="lead">
            Ask where the ISS is, when the next rocket launches, or for today’s space picture. The
            answers come from three public APIs through the bot’s own tools, and each result shows
            as a card under the answer, with options to click next.
          </p>
        </header>

        <div className="space-layout">
          <SpaceChat config={config} />
          <aside className="space-notes" aria-labelledby="space-notes-title">
            <h2 id="space-notes-title">What you’re looking at</h2>
            <ul>
              {CARDS.map((card) => (
                <li key={card.title}>
                  <h3>{card.title}</h3>
                  <p>{card.text}</p>
                  <a className="more" href={card.href}>
                    {card.feature} <span className="arrow">→</span>
                  </a>
                </li>
              ))}
            </ul>
            <p className="space-code">
              The tools, the cache and the cards are a few files of TypeScript:{' '}
              <a href={SOURCE}>the source on GitHub</a>, and <a href="/docs/tools">Tools</a> in the
              docs. To run it on your machine with your own OpenAI key, clone{' '}
              <a href={EXAMPLE}>the Mission Control example</a>.
            </p>
            <p className="space-credits">
              Data: <a href="https://wheretheiss.at/">wheretheiss.at</a>,{' '}
              <a href="https://thespacedevs.com/llapi">The Space Devs</a> and{' '}
              <a href="https://apod.nasa.gov/apod/">NASA’s Astronomy Picture of the Day</a>, cached
              on the server. None of them is connected to askdare or Boldare, or endorses them.
            </p>
          </aside>
        </div>
      </main>

      <SiteFooter />
    </div>
  );
}
