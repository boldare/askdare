import type { Metadata } from 'next';
import { PREVIEW } from '../preview';
import { GITHUB_URL } from '../project-links';
import { SiteFooter, SiteHeader } from '../site-chrome';
import './examples.css';

const title = 'Examples · askdare';
const description =
  'Live askdare bots to try, and recipes with code: order status, bookings, product pages, Slack and a CRM, analytics, MCP and a travel desk.';

export const metadata: Metadata = {
  title,
  description,
  openGraph: { type: 'website', siteName: 'askdare', title, description, images: [PREVIEW] },
  twitter: { card: 'summary_large_image', title, description, images: [PREVIEW] },
};

interface Example {
  readonly title: string;
  readonly text: string;
  readonly href: string;
  readonly more: string;
  /** The code or the guide, beside the main link. */
  readonly source?: { readonly href: string; readonly label: string };
  /** Signs the demo's user in on each click, so crawlers stay out. */
  readonly nofollow?: true;
}

/** Bots and pages this site serves. */
const LIVE: readonly Example[] = [
  {
    title: 'Mission Control',
    text: 'Tools on live data: where the ISS is, the next rocket launches and NASA’s picture of the day, as cards. One tool waits for your approval.',
    href: '/examples/space',
    more: 'Ask Mission Control',
    source: { href: `${GITHUB_URL}/tree/main/examples/mission-control`, label: 'Clone the app' },
  },
  {
    title: 'Admin console',
    text: 'A read-only console on made-up conversations: costs, ratings, leads, handoffs and the transcripts behind them.',
    href: '/demo-console',
    more: 'Open the demo console',
    source: { href: '/docs/admin', label: 'Guide' },
    nofollow: true,
  },
  {
    title: 'The chat in a page',
    text: 'The chat as React components inside a page, with a panel that lists every event it reports.',
    href: '/inline',
    more: 'See it in a page',
    source: { href: '/docs/react', label: 'Guide' },
  },
  {
    title: 'AI SDK UI',
    text: 'The demo bot behind the Vercel AI SDK’s useChat, with components in AI Elements’ shape.',
    href: '/examples/ai-sdk',
    more: 'Try the AI SDK chat',
    source: { href: '/docs/ai-sdk', label: 'Guide' },
  },
  {
    title: 'AG-UI',
    text: 'The demo bot behind assistant-ui’s AG-UI runtime, drawn with its unstyled primitives.',
    href: '/examples/ag-ui',
    more: 'Try the AG-UI chat',
    source: { href: '/docs/ag-ui', label: 'Guide' },
  },
];

/** The guides in docs/recipe-*.md, in the order of docs/examples.md. */
const RECIPES: readonly Example[] = [
  {
    title: 'Order status',
    text: 'For shops: a signed-in customer asks where their order is and gets a card with the next steps.',
    href: '/docs/recipe-order-status',
    more: 'Order status recipe',
  },
  {
    title: 'Booking a consultation',
    text: 'For services and agencies: free times as buttons, and a form that books the slot.',
    href: '/docs/recipe-booking',
    more: 'Booking recipe',
  },
  {
    title: 'Product page assistant',
    text: 'For shops and pricing pages: a chat that knows which product the page shows.',
    href: '/docs/recipe-product-page',
    more: 'Product page recipe',
  },
  {
    title: 'Slack and a CRM',
    text: 'For support and sales: requests for a person go to Slack, leads go to the CRM.',
    href: '/docs/recipe-slack-crm',
    more: 'Slack and CRM recipe',
  },
  {
    title: 'Chat events in analytics',
    text: 'For marketing: what happens in the chat, in GA4 or Plausible.',
    href: '/docs/recipe-analytics',
    more: 'Analytics recipe',
  },
  {
    title: 'Answers from your code',
    text: 'For teams with an MCP server: one allowed tool, checked before every call.',
    href: '/docs/recipe-mcp',
    more: 'MCP recipe',
  },
  {
    title: 'Travel desk',
    text: 'For hotels and venues: weather, public holidays, exchange rates and a table booking.',
    href: '/docs/recipe-travel-desk',
    more: 'Travel desk recipe',
  },
  {
    title: 'Keeping data in the EU',
    text: 'For sites that must keep chat data in the EU: the setup, what each part covers and what was tested.',
    href: '/docs/recipe-eu',
    more: 'EU recipe',
  },
];

function ExampleList({ examples }: { readonly examples: readonly Example[] }) {
  return (
    <ul className="examples-list">
      {examples.map((example) => (
        <li key={example.title} className="card">
          <h3>{example.title}</h3>
          <p>{example.text}</p>
          <div className="examples-links">
            <a className="more" href={example.href} rel={example.nofollow && 'nofollow'}>
              {example.more} <span className="arrow">→</span>
            </a>
            {example.source && (
              <a
                className="more"
                href={example.source.href}
                aria-label={`${example.source.label}: ${example.title}`}
              >
                {example.source.label} <span className="arrow">→</span>
              </a>
            )}
          </div>
        </li>
      ))}
    </ul>
  );
}

/** Everything there is to try or copy, in one place. docs/examples.md is its longer version. */
export default function ExamplesPage() {
  return (
    <div className="demo examples-page" data-theme="aura">
      <SiteHeader
        links={[
          { href: '/#features', label: 'Features' },
          { href: '/examples', label: 'Examples' },
          { href: '/docs', label: 'Docs' },
        ]}
        action={{ href: '/docs/getting-started', label: 'Get started' }}
      />

      <main>
        <section className="section" aria-labelledby="headline">
          <h1 id="headline">
            <strong>Examples</strong> <span>to try and to copy</span>
          </h1>
          <p className="lead">
            Live bots on this site, and recipes that put several features together for one use case,
            with their code.
          </p>
          <h2>
            <span>Try them</span> <strong>live</strong>
          </h2>
          <ExampleList examples={LIVE} />
        </section>

        <section className="section" aria-labelledby="recipes">
          <h2 id="recipes">
            <span>Recipes</span> <strong>with code</strong>
          </h2>
          <ExampleList examples={RECIPES} />
          <p className="examples-more">
            <a className="link-button" href="/docs/examples">
              What each recipe combines
            </a>
          </p>
        </section>
      </main>

      <SiteFooter />
    </div>
  );
}
