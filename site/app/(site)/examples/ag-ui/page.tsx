import { getChatConfig } from '@boldare/askdare/next';
import type { Metadata } from 'next';
import { connection } from 'next/server';
import { bots } from '@/askdare.config';
import { PREVIEW } from '../../preview';
import { GITHUB_URL } from '../../project-links';
import { SiteFooter, SiteHeader } from '../../site-chrome';
import { AgUiChat } from './ag-ui-chat';
import '@/components/ai-elements/ai-elements.css';
import './ag-ui.css';

const title = 'AG-UI on askdare · askdare';
const description =
  'assistant-ui’s AG-UI runtime on askdare’s backend: one agent from @boldare/askdare-ag-ui, with answers, sources, tool cards, reply options, forms, handoff and approvals as interrupts.';

export const metadata: Metadata = {
  title,
  description,
  openGraph: { type: 'website', siteName: 'askdare', title, description, images: [PREVIEW] },
  twitter: { card: 'summary_large_image', title, description, images: [PREVIEW] },
};

const SOURCE = `${GITHUB_URL}/tree/main/site/app/(site)/examples/ag-ui`;

/** What the page's own code provides, because a third-party UI doesn't (ADR-0043, decision 5). */
const NOTES = [
  {
    title: 'The AI notice',
    text: 'Shown above the first message from the bot’s own texts, with its privacy link when the bot has one.',
  },
  {
    title: 'Safe rendering',
    text: 'Answers are untrusted Markdown: Streamdown’s core entry escapes raw HTML, keeps only http(s) and mailto links and shows no images. Options, forms, handoff states, approvals and cards are plain text.',
  },
  {
    title: 'Accessibility',
    text: 'A labelled field, visible focus and a polite live region that reads each finished answer once.',
  },
  {
    title: 'The human check',
    text: 'For a bot with one, the page renders Turnstile and passes humanToken. This demo bot has none.',
  },
] as const;

/**
 * The `support` bot behind assistant-ui's AG-UI runtime (0.9-i2): askdare's server decides what it
 * always does, and the page draws the chat with assistant-ui's unstyled primitives.
 */
export default async function AgUiPage() {
  // The bot's settings come from the running server's environment, not the build's.
  await connection();
  const config = getChatConfig({ bots, bot: 'support' });
  return (
    <div className="demo ag-ui-page" data-theme="aura">
      <SiteHeader
        links={[
          { href: '/#features', label: 'Features' },
          { href: '/docs/examples', label: 'Examples' },
          { href: '/docs', label: 'Docs' },
        ]}
        action={{ href: '/docs/ag-ui', label: 'AG-UI guide' }}
      />

      <main className="section ag-ui-main">
        <header className="ag-ui-intro">
          <h1 id="headline">
            <strong>AG-UI</strong> <span>on askdare</span>
          </h1>
          <p className="lead">
            A chat built with assistant-ui’s AG-UI runtime and its unstyled primitives, on askdare’s
            backend. The agent runs in the browser and sends only what a visitor sends in askdare’s
            own chat. Answers come back as AG-UI events: text, sources, tool cards, reply options,
            forms, handoff, and approvals as interrupts.
          </p>
        </header>

        <div className="ag-ui-layout">
          <AgUiChat config={config} />
          <aside className="ag-ui-notes" aria-labelledby="ag-ui-notes-title">
            <h2 id="ag-ui-notes-title">What the page provides</h2>
            <ul>
              {NOTES.map((note) => (
                <li key={note.title}>
                  <h3>{note.title}</h3>
                  <p>{note.text}</p>
                </li>
              ))}
            </ul>
            <p className="ag-ui-code">
              Ask for the time in Tokyo, an offer, a call on Tuesday at 10:00, or a person. The page
              is a few files of TypeScript: <a href={SOURCE}>the source on GitHub</a>, and{' '}
              <a href="/docs/ag-ui">AG-UI</a> in the docs.
            </p>
          </aside>
        </div>
      </main>

      <SiteFooter />
    </div>
  );
}
