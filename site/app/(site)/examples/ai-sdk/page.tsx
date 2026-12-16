import { getChatConfig } from '@boldare/askdare/next';
import type { Metadata } from 'next';
import { connection } from 'next/server';
import { bots } from '@/askdare.config';
import { PREVIEW } from '../../preview';
import { GITHUB_URL } from '../../project-links';
import { SiteFooter, SiteHeader } from '../../site-chrome';
import { AiSdkChat } from './ai-sdk-chat';
import '@/components/ai-elements/ai-elements.css';
import './ai-sdk.css';

const title = 'AI SDK UI on askdare · askdare';
const description =
  'The Vercel AI SDK’s useChat on askdare’s backend: one transport from @boldare/askdare-ai-sdk, with answers, sources, tool cards, reply options, forms, handoff and approvals.';

export const metadata: Metadata = {
  title,
  description,
  openGraph: { type: 'website', siteName: 'askdare', title, description, images: [PREVIEW] },
  twitter: { card: 'summary_large_image', title, description, images: [PREVIEW] },
};

const SOURCE = `${GITHUB_URL}/tree/main/site/app/(site)/examples/ai-sdk`;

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
 * The `support` bot behind the AI SDK's `useChat` (0.9-i1): askdare's server decides what it always
 * does, and the page renders the chat with its own components in AI Elements' shape.
 */
export default async function AiSdkPage() {
  // The bot's settings come from the running server's environment, not the build's.
  await connection();
  const config = getChatConfig({ bots, bot: 'support' });
  return (
    <div className="demo ai-sdk-page" data-theme="aura">
      <SiteHeader
        links={[
          { href: '/#features', label: 'Features' },
          { href: '/docs/examples', label: 'Examples' },
          { href: '/docs', label: 'Docs' },
        ]}
        action={{ href: '/docs/ai-sdk', label: 'AI SDK guide' }}
      />

      <main className="section ai-sdk-main">
        <header className="ai-sdk-intro">
          <h1 id="headline">
            <strong>AI SDK UI</strong> <span>on askdare</span>
          </h1>
          <p className="lead">
            A chat built with the Vercel AI SDK’s useChat and its own components, on askdare’s
            backend. The transport sends only what a visitor sends in askdare’s own chat, and the
            answers come back as the AI SDK’s message parts: text, sources, tool cards, reply
            options, forms, handoff and approvals.
          </p>
        </header>

        <div className="ai-sdk-layout">
          <AiSdkChat config={config} />
          <aside className="ai-sdk-notes" aria-labelledby="ai-sdk-notes-title">
            <h2 id="ai-sdk-notes-title">What the page provides</h2>
            <ul>
              {NOTES.map((note) => (
                <li key={note.title}>
                  <h3>{note.title}</h3>
                  <p>{note.text}</p>
                </li>
              ))}
            </ul>
            <p className="ai-sdk-code">
              Ask for the time in Tokyo, an offer, a call on Tuesday at 10:00, or a person. The page
              is a few files of TypeScript: <a href={SOURCE}>the source on GitHub</a>, and{' '}
              <a href="/docs/ai-sdk">AI SDK UI</a> in the docs.
            </p>
          </aside>
        </div>
      </main>

      <SiteFooter />
    </div>
  );
}
