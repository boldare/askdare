import { getChatConfig } from '@boldare/askdare/next';
import Image from 'next/image';
import type { ReactNode } from 'react';
import { bots, DEMO_BOTS } from '@/askdare.config';
import { HeroShape } from './_shape/hero-shape';
import { ChatScript } from './chat-script';
import { VERCEL_DEPLOY_URL } from './deploy/clone-url';
import { EventsDemo } from './events-demo';
import { LoopVideo } from './loop-video';
import { ProjectLinks } from './project-links';
import { ShapeIcon } from './shape-icon';
import { SiteFooter, SiteHeader, VercelIcon } from './site-chrome';

type Search = Promise<Record<string, string | string[] | undefined>>;

const THEMES = [
  { id: 'aura', name: 'Aura', note: 'Glossy and voice-first, around an iridescent bubble.' },
  { id: 'sage', name: 'Sage', note: 'A calm companion with a face and a name.' },
  { id: 'halo', name: 'Halo', note: 'Clean and bright: a frosted orb in rings of light.' },
  { id: 'care', name: 'Care', note: 'Trust first: hyperlegible type, AAA contrast.' },
  {
    id: 'bldr',
    name: 'BLDR',
    note: "A custom theme in Boldare's style: one of the presets, adjusted with defineTheme and a few lines of CSS.",
  },
] as const;
/** Built-in presets; BLDR is the custom example. */
const PRESETS = THEMES.filter((item) => item.id !== 'bldr');
const CUSTOM = THEMES.find((item) => item.id === 'bldr');
type Theme = (typeof THEMES)[number]['id'];

/** `short` is what narrow phones show, so the dock fits on one line. */
const MODES = [
  { id: 'bubble', name: 'Bubble', short: 'Bubble' },
  { id: 'inline', name: 'In the page', short: 'Inline' },
] as const;
type Mode = (typeof MODES)[number]['id'];

const FEATURES = [
  {
    title: 'One script tag',
    text: 'Your Next.js app serves the chat. Any website, Next.js or not, embeds it with one line.',
    href: '/docs/embedding',
    more: 'Embedding the chat',
  },
  {
    title: 'Answers from your documents',
    text: 'Upload a folder once with kb sync. Every answer cites its sources as links to your pages.',
    href: '/docs/knowledge-base',
    more: 'Knowledge base',
  },
  {
    title: 'Your own tools',
    text: 'Let the assistant check an order or a price, and show the result as your own card. Zod validates the arguments.',
    href: '/docs/tools',
    more: 'Tools',
  },
  {
    title: 'Images, PDFs and voice',
    text: 'Visitors attach files or dictate. The transcript lands in the field for them to check.',
    href: '/docs/attachments',
    more: 'Attachments and voice',
  },
  {
    title: 'Inside your React pages',
    text: 'Render the chat in your own Next.js pages, ready-made or in your own markup, and show that page in the widget too.',
    href: '/docs/react',
    more: 'The chat inside your page',
  },
  {
    title: 'Answers your visitors rate',
    text: '👍 and 👎 under every answer, with a comment after 👎. Ratings and token usage go to your code.',
    href: '/docs/feedback',
    more: 'Answer ratings',
  },
  {
    title: 'Secure by default',
    text: 'Short-lived tokens, rate limits and daily budgets. Visitors never pick the model or tools.',
    href: '/docs/going-public',
    more: 'Going public',
  },
  {
    title: 'No database required',
    text: 'Conversations live in OpenAI by default. Deploy to Vercel or Heroku with two environment variables. Add Postgres or Upstash only when you want your own data or the dashboard.',
    href: '/docs/deployment',
    more: 'Deployment',
  },
] as const;

/** What the latest release added. Update it with each minor release. */
const NEW: readonly {
  readonly title: string;
  readonly text: string;
  readonly href: string;
  readonly more: string;
  /** A screenshot or video under the text, made by tools/recording. */
  readonly media?: ReactNode;
  /** Shows "Open the demo console": the public, read-only console on made-up data (0.8-e1). */
  readonly demo?: true;
}[] = [
  {
    title: 'Handoff to a person',
    text: 'Visitors ask with "Talk to a person", or the bot decides a person should take over. Each request goes to your webhook or inbox; askdare keeps none of it.',
    href: '/docs/handoff',
    more: 'Handoff',
  },
  {
    title: 'Forms and leads',
    text: 'The bot shows a form you defined under its answer. Values are checked on the server and go to your onLead, not to the model.',
    href: '/docs/forms',
    more: 'Forms and leads',
  },
  {
    title: 'An admin console',
    text: "For the site's owner, not its visitors: each bot's configuration, doctor, a playground and the conversations, behind a secret or your own sign-in. Two minutes to try locally, or open the demo: a read-only console on made-up conversations.",
    href: '/docs/admin#try-it-locally',
    more: 'Try it locally',
    demo: true,
    media: (
      <LoopVideo
        src="/admin-console.mp4"
        poster="/admin-console.jpg"
        width={1280}
        height={800}
        label="The admin console in 31 seconds: signing in, a bot's configuration, doctor checking every bot, a question in the playground, a conversation with a lead form and a handoff, and the dashboard."
      />
    ),
  },
  {
    title: 'A dashboard',
    text: 'Add @boldare/askdare-admin and the console shows you cost per bot and model, ratings, unanswered questions, leads, handoffs and the resolution rate.',
    href: '/docs/admin#4-add-the-dashboard',
    more: 'The dashboard',
    demo: true,
    media: (
      <Image
        src="/console/dashboard.png"
        width={1280}
        height={800}
        sizes="(max-width: 900px) 100vw, 560px"
        alt="The dashboard: cost, new conversations, turns, ratings, unanswered questions, leads, handoffs and the resolution rate, then a table by day."
      />
    ),
  },
  {
    title: 'Records in your database',
    text: 'Counters, ratings and, if you turn them on, transcripts, in your Postgres or Upstash. Deleted with the conversation and swept after 30 days.',
    href: '/docs/admin#1-choose-an-admin-store',
    more: 'Admin store',
  },
  {
    title: 'A greeting at the launcher',
    text: 'A short hello next to the closed launcher after a few seconds, and a badge counting the answers that arrived while the chat was closed.',
    href: '/docs/embedding#a-greeting-and-an-unread-badge',
    more: 'Greeting and badge',
  },
] as const;

const STEPS = [
  {
    title: 'Install',
    text: 'Add the library and zod to your Next.js app.',
    code: 'npm install @boldare/askdare zod',
    href: '/docs/getting-started',
    more: 'Requirements and setup',
  },
  {
    title: 'Set up',
    text: 'init writes the chat route, a bot to start from and the environment template.',
    code: 'npx @boldare/askdare init',
    href: '/docs/cli',
    more: 'What init and doctor do',
  },
  {
    title: 'Embed',
    text: 'Paste one tag on any website. The chat is served from your app.',
    code: '<script src="https://your-app.com/api/chat/widget.js?bot=support" async></script>',
    href: '/docs/embedding',
    more: 'Embedding on other sites',
  },
] as const;

/** Questions with a few clear next steps, which is when the model offers options. */
const REPLY_STARTERS = [
  'Help me choose a plan',
  'Which plan fits a team of 12?',
  'Can I try Brightloop for free?',
];

/** The options come with the end of the answer, not before: say so, or the demo looks broken. */
const REPLY_STEPS = [
  'Pick a question in the chat',
  'Options appear a moment after the answer ends',
  'Click one and watch the events',
];

const pick = <T extends string>(value: unknown, options: readonly { readonly id: T }[]): T =>
  options.find((option) => option.id === value)?.id ?? (options[0] as { id: T }).id;

/**
 * The demo and promo page: the same assistant in each theme, as a bubble or inside the page.
 * Switching reloads the page, so the chat starts with the new theme's script.
 */
export default async function Home({ searchParams }: { readonly searchParams: Search }) {
  const params = await searchParams;
  const theme: Theme = pick(params['theme'], THEMES);
  const mode: Mode = pick(params['mode'], MODES);
  const href = (change: { theme?: Theme; mode?: Mode }) =>
    `/?${new URLSearchParams({ theme, mode, ...change })}`;
  const inline = mode === 'inline';
  // The support bot is the one that lets the model suggest replies (askdare.config.ts).
  const replies = getChatConfig({ bots, bot: 'support', locale: 'en' });

  return (
    <div className="demo" data-theme={theme} data-mode={mode}>
      <SiteHeader
        links={[
          { href: '#features', label: 'Features' },
          { href: '#how', label: 'How it works' },
          { href: '#themes', label: 'Themes' },
          { href: '/docs', label: 'Docs' },
        ]}
        action={{ href: '/docs/getting-started', label: 'Get started' }}
      />

      <main>
        <section className="hero" aria-labelledby="headline">
          <div className="copy">
            <h1 id="headline">
              <span>An</span> <strong>AI assistant</strong> <span>for any website,</span>{' '}
              <strong>in one script tag</strong>
            </h1>
            <p className="lead">
              askdare is an open source Next.js library by Boldare, on the OpenAI API. It answers
              from your documents, calls your tools and fits your brand, with security built in.
            </p>
            <div className="actions">
              <a className="button" href="/deploy">
                Your chatbot in 5 minutes
              </a>
              <a className="link-button" href="/docs/getting-started">
                Add it to your app
              </a>
            </div>
            <ProjectLinks className="hero-project" label="Project" />
          </div>

          <div className="stage">
            {inline ? (
              <div id="askdare-demo" className="chat-frame" />
            ) : (
              <div className="shape-stage">
                <HeroShape theme={theme} label="Open the chat" />
                {/* A note above the shape, its hand-drawn arrow curving down onto it. */}
                <p className="hint">
                  <span className="hint-label">
                    <i aria-hidden="true" />
                    Click to chat
                  </span>
                  <svg className="hint-arrow" viewBox="0 0 64 48" aria-hidden="true">
                    {/* Drawn twice: a light outline under the line keeps it legible on the shape. */}
                    {['halo', 'line'].map((layer) => (
                      <g key={layer} className={layer}>
                        <path d="M4 6 C 22 6, 44 14, 56 38" />
                        <path d="M47.7 32.5 L56 38 L56.6 28" />
                      </g>
                    ))}
                  </svg>
                </p>
              </div>
            )}
          </div>
        </section>

        <section id="features" className="section features" aria-labelledby="features-title">
          <h2 id="features-title">
            <span>Everything a website chat needs,</span> <strong>nothing it doesn't</strong>
          </h2>
          <ul className="features-list">
            {FEATURES.map((feature) => (
              <li key={feature.title}>
                <span className="dot" aria-hidden="true" />
                <h3>{feature.title}</h3>
                <p>{feature.text}</p>
                <a className="more" href={feature.href}>
                  {feature.more} <span className="arrow">→</span>
                </a>
              </li>
            ))}
          </ul>
        </section>

        <section id="new" className="section features" aria-labelledby="new-title">
          <h2 id="new-title">
            <span>New in 0.7:</span> <strong>from answers to leads</strong>
          </h2>
          <ul className="features-list">
            {NEW.map((feature) => (
              <li key={feature.title}>
                <span className="dot" aria-hidden="true" />
                <h3>{feature.title}</h3>
                <p>{feature.text}</p>
                {feature.media && <div className="feature-media">{feature.media}</div>}
                {feature.demo && (
                  // A plain link, never prefetched: each click signs the demo's user in.
                  <a className="button small feature-demo" href="/demo-console" rel="nofollow">
                    Open the demo console
                  </a>
                )}
                <a className="more" href={feature.href}>
                  {feature.more} <span className="arrow">→</span>
                </a>
              </li>
            ))}
          </ul>
        </section>

        <section id="how" className="section how" aria-labelledby="how-title">
          <h2 id="how-title">
            <span>From zero to a working chat</span> <strong>in fifteen minutes</strong>
          </h2>
          <ol className="steps">
            {STEPS.map((step, index) => (
              <li key={step.title}>
                <span className="step">{index + 1}</span>
                <h3>{step.title}</h3>
                <p>{step.text}</p>
                <a className="more" href={step.href}>
                  {step.more} <span className="arrow">→</span>
                </a>
              </li>
            ))}
          </ol>
          <div className="how-docs">
            <a className="button" href="/docs/getting-started">
              Follow the 15-minute guide
            </a>
            <a className="link-button" href="/docs">
              All docs
            </a>
          </div>
          <div className="terminal">
            <div className="terminal-bar" aria-hidden="true">
              <i />
              <i />
              <i />
              <span>your-app</span>
            </div>
            <pre>
              {STEPS.map((step, index) => (
                <span key={step.title}>
                  <span className="terminal-comment">
                    # {index + 1}. {step.title}
                  </span>
                  {'\n'}
                  {index < 2 ? <span className="terminal-prompt">$ </span> : null}
                  {step.code}
                  {index < STEPS.length - 1 ? '\n\n' : '\n'}
                </span>
              ))}
            </pre>
          </div>
        </section>

        <section className="section deploy-band" aria-labelledby="deploy-title">
          <div className="deploy-band-inner">
            <div>
              <h2 id="deploy-title">
                <span>No app yet?</span> <strong>Your own chatbot, online in five minutes</strong>
              </h2>
              <p>
                Deploy the starter to Vercel in one click: your repository, your OpenAI key, no
                database and no code to write. Make it yours later.
              </p>
            </div>
            <div className="actions">
              <a className="button deploy-button" href={VERCEL_DEPLOY_URL}>
                <VercelIcon />
                Deploy to Vercel
              </a>
              <a className="link-button" href="/deploy">
                Step by step
              </a>
            </div>
          </div>
        </section>

        <section id="replies" className="section replies" aria-labelledby="replies-title">
          <div className="replies-intro">
            <h2 id="replies-title">
              <span>Answers your visitors</span> <strong>click instead of typing</strong>
            </h2>
            <p className="section-docs">
              The assistant offers a few next steps under its answer. A click sends one as the
              visitor's message, and your page hears it as <code>message.sent</code> with{' '}
              <code>source: 'reply'</code>, never the text. More about{' '}
              <a href="/docs/configuration#widget">reply options</a> and{' '}
              <a href="/docs/events">chat events</a> in the docs.
            </p>
            <code className="replies-config">
              <span className="replies-config-label">askdare.config.ts</span>
              {"widget: { replies: 'suggest' }"}
            </code>
          </div>
          <ol className="replies-steps" aria-label="Try it">
            {REPLY_STEPS.map((step, index) => (
              <li key={step}>
                <span className="step">{index + 1}</span>
                {step}
              </li>
            ))}
          </ol>
          <EventsDemo
            config={replies}
            className="replies-demo"
            chatClassName="replies-chat"
            greeting="Pick a question, then **click a reply** under my answer"
            starters={REPLY_STARTERS}
            lazy
          />
        </section>

        <section id="themes" className="section" aria-labelledby="themes-title">
          <h2 id="themes-title">
            <span>Four themes,</span> <strong>light and dark</strong>
            <span>, or</span> <strong>your own</strong>
          </h2>
          <p className="section-docs">
            Pick one in a line of config, adjust its tokens, or style every part with your own CSS.{' '}
            <a href="/docs/themes">Themes</a> and <a href="/docs/styling">styling</a> in the docs.
          </p>
          <ul className="themes">
            {PRESETS.map((item) => (
              <li key={item.id} className="card theme-card">
                <ShapeIcon theme={item.id} />
                <div className="theme-text">
                  <h3>{item.name}</h3>
                  <p>{item.note}</p>
                </div>
                <a
                  href={href({ theme: item.id })}
                  aria-current={item.id === theme ? 'true' : undefined}
                >
                  {item.id === theme ? (
                    'You are looking at it'
                  ) : (
                    <>
                      Try {item.name} <span className="arrow">→</span>
                    </>
                  )}
                </a>
              </li>
            ))}
            {CUSTOM && (
              <li className="card theme-card custom-card">
                <ShapeIcon theme={CUSTOM.id} />
                <div className="theme-text">
                  <h3>
                    {CUSTOM.name} <em>custom</em>
                  </h3>
                  <p>{CUSTOM.note}</p>
                </div>
                <code>{"defineTheme({ extends: 'halo', tokens: { radius: '0px', … } })"}</code>
                <a
                  href={href({ theme: CUSTOM.id })}
                  aria-current={theme === CUSTOM.id ? 'true' : undefined}
                >
                  {theme === CUSTOM.id ? (
                    'You are looking at it'
                  ) : (
                    <>
                      See your brand in it <span className="arrow">→</span>
                    </>
                  )}
                </a>
              </li>
            )}
          </ul>
        </section>
      </main>

      <SiteFooter />

      {/* The theme and mode switches, docked at the bottom of the window while you scroll. */}
      <div className="dock">
        <nav className="dock-themes" aria-label="Theme">
          {THEMES.map((item) => (
            <a
              key={item.id}
              className="dock-theme"
              href={href({ theme: item.id })}
              aria-current={item.id === theme ? 'true' : undefined}
              aria-label={item.id === 'bldr' ? `${item.name}, a custom theme` : item.name}
            >
              <ShapeIcon theme={item.id} />
              <span className="tip" aria-hidden="true">
                {item.name}
                {item.id === 'bldr' && <em> custom</em>}
              </span>
            </a>
          ))}
        </nav>
        <span className="dock-divider" aria-hidden="true" />
        <nav className="segmented small" aria-label="Show the chat">
          {MODES.map((item) => (
            <a
              key={item.id}
              href={href({ mode: item.id })}
              aria-current={item.id === mode ? 'true' : undefined}
            >
              <span className="mode-name">{item.name}</span>
              <span className="mode-short">{item.short}</span>
            </a>
          ))}
        </nav>
      </div>

      <ChatScript bot={DEMO_BOTS[theme]} {...(inline ? { target: '#askdare-demo' } : {})} />
    </div>
  );
}
