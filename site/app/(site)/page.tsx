import { getChatConfig } from '@boldare/askdare/next';
import type { ReactNode } from 'react';
import { bots, DEMO_LOOKS } from '@/askdare.config';
import { ChatScript } from './chat-script';
import { DemoShape, DemoTheme, ModeLink, ThemeLink } from './demo-theme';
import { VERCEL_DEPLOY_URL } from './deploy/clone-url';
import { EventsDemo } from './events-demo';
import { LoopVideo } from './loop-video';
import { ProjectLinks } from './project-links';
import { ShapeIcon } from './shape-icon';
import { SiteFooter, SiteHeader, VercelIcon } from './site-chrome';

type Search = Promise<Record<string, string | string[] | undefined>>;

const THEMES = [
  { id: 'aura', name: 'Aura', note: 'Glossy and voice-first, around an iridescent bubble.' },
  {
    id: 'sage',
    name: 'Sage',
    note: 'A calm companion that greets visitors with a card of its own.',
  },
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

interface Feature {
  readonly title: string;
  readonly text: string;
  readonly href: string;
  readonly more: string;
  /** A live example on this site. */
  readonly example?: { readonly href: string; readonly label: string };
  /** A screenshot or video under the text, made by tools/recording. */
  readonly media?: ReactNode;
  /** Shows "Open the demo console": the public, read-only console on made-up data (0.8-e1). */
  readonly demo?: true;
}

/**
 * What askdare does, by topic. A feature stays here for good; NEW below only points at the latest
 * ones. Keep each group at four to six cards: the docs hold the rest.
 */
const FEATURE_GROUPS: readonly {
  readonly title: string;
  readonly text: string;
  readonly features: readonly Feature[];
}[] = [
  {
    title: 'It answers and acts',
    text: 'From your documents and your systems, with the source under the answer.',
    features: [
      {
        title: 'Answers from your documents',
        text: 'Upload a folder once with kb sync. Answers cite their sources as links to your pages.',
        href: '/docs/knowledge-base',
        more: 'Knowledge base',
      },
      {
        title: 'Your own tools',
        text: 'Let the assistant check an order or a price, and show the result as your own card. A tool that writes can wait for the visitor’s approval.',
        href: '/docs/tools',
        more: 'Tools',
        example: { href: '/examples/space', label: 'See them on live data' },
      },
      {
        title: 'Tools from an MCP server',
        text: 'Connect the CRM, booking system or docs server you already run. You list the tools the bot may call.',
        href: '/docs/tools#tools-from-an-mcp-server',
        more: 'MCP tools',
      },
      {
        title: 'Images, PDFs and voice',
        text: 'Visitors attach files or dictate. The transcript lands in the field for them to check.',
        href: '/docs/attachments',
        more: 'Attachments and voice',
      },
    ],
  },
  {
    title: 'It brings in your team',
    text: 'When a visitor wants a person, an offer or a call.',
    features: [
      {
        title: 'Forms and leads',
        text: 'The bot shows a short form when the conversation calls for it, and the answers go to your code.',
        href: '/docs/forms',
        more: 'Forms and leads',
      },
      {
        title: 'Handoff to a person',
        text: 'A visitor asks for a person, or the bot suggests one. The request goes out by email, webhook or your own function.',
        href: '/docs/handoff',
        more: 'Handoff',
      },
      {
        title: 'Live chat with your team',
        text: 'Your team answers in the same chat, from Slack or the admin console. The bot stays silent until they end it.',
        href: '/docs/handoff#live-chat',
        more: 'Live chat',
      },
      {
        title: 'Tickets in HubSpot and Zendesk',
        text: 'Each request for a person becomes a ticket, and your team answers the visitor by email.',
        href: '/docs/handoff#hubspot',
        more: 'Ticket add-ons',
      },
    ],
  },
  {
    title: 'It fits your site',
    text: 'One line to embed, and as much control over the look as you want.',
    features: [
      {
        title: 'One script tag',
        text: 'Your Next.js app serves the chat. Any website, Next.js or not, embeds it with one line.',
        href: '/docs/embedding',
        more: 'Embedding the chat',
      },
      {
        title: 'Inside your React pages',
        text: 'Render the chat in your own Next.js pages, ready-made or in your own markup.',
        href: '/docs/react',
        more: 'The chat inside your page',
      },
      {
        title: 'Your AI SDK chat, our backend',
        text: 'Keep your useChat components, assistant-ui or CopilotKit, and put askdare’s backend behind them.',
        href: '/docs/ai-sdk',
        more: 'AI SDK UI',
        example: { href: '/examples/ai-sdk', label: 'See it running' },
      },
      {
        title: 'Seven languages',
        text: 'English, Czech, German, Spanish, French, Italian and Polish are built in, and you can change every text.',
        href: '/docs/texts',
        more: 'Texts and languages',
      },
    ],
  },
  {
    title: 'You stay in control',
    text: 'Of the costs, the quality and where the data lives.',
    features: [
      {
        title: 'A console for your team',
        text: 'Costs, ratings, unanswered questions, leads and conversations in one place, with a role for each person.',
        href: '/docs/admin',
        more: 'Admin console',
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
        title: 'Tests for the answers',
        text: 'Keep test cases in your repository. A change that breaks an answer fails its check before visitors see it.',
        href: '/docs/eval',
        more: 'Testing answers',
      },
      {
        title: 'Prompt versions',
        text: 'Give a share of new conversations new instructions, and compare cost, ratings and handoffs.',
        href: '/docs/prompt-versions',
        more: 'Prompt versions',
      },
      {
        title: 'Secure by default',
        text: 'Short-lived tokens, rate limits and daily budgets. Visitors never pick the model or tools.',
        href: '/docs/going-public',
        more: 'Going public',
      },
      {
        title: 'Your data, your choice',
        text: 'Start with no database: conversations live in OpenAI. Move them and your documents to your own Postgres when you want to.',
        href: '/docs/own-your-data',
        more: 'Own your data',
      },
      {
        title: 'Not only OpenAI',
        text: 'Run your bots on Claude straight from Anthropic, or on other models through OpenRouter, with conversations in your own store.',
        href: '/docs/providers',
        more: 'Model providers',
      },
    ],
  },
];

/**
 * What the latest minor release added: three or four short lines, replaced with each release. The
 * features themselves go into FEATURE_GROUPS, and the full list into docs/whats-new.md.
 */
const NEW: readonly Feature[] = [
  {
    title: 'Claude, straight from Anthropic',
    text: 'A new add-on runs your bots on Claude with your own Anthropic key.',
    href: '/docs/providers#claude-from-anthropic',
    more: 'Claude from Anthropic',
  },
  {
    title: 'Live chat without Slack',
    text: 'Your team answers visitors in the admin console, with Slack beside it or without.',
    href: '/docs/handoff#live-chat',
    more: 'Live chat',
  },
  {
    title: 'When nobody is available',
    text: 'You choose what visitors get: your own words, another form or a link.',
    href: '/docs/handoff#while-nobody-is-available',
    more: 'While nobody is available',
  },
  {
    title: 'A fallback model',
    text: 'Another model answers while the bot’s own provider is down.',
    href: '/docs/providers#a-fallback-model',
    more: 'Model providers',
  },
];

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

function FeatureList({
  features,
  heading: Heading,
}: {
  readonly features: readonly Feature[];
  readonly heading: 'h3' | 'h4';
}) {
  return (
    <ul className="features-list">
      {features.map((feature) => (
        <li key={feature.title}>
          <span className="dot" aria-hidden="true" />
          <Heading>{feature.title}</Heading>
          <p>{feature.text}</p>
          {feature.media && <div className="feature-media">{feature.media}</div>}
          {feature.demo && (
            // A plain link, never prefetched: each click signs the demo's user in.
            <a className="button small feature-demo" href="/demo-console" rel="nofollow">
              Open the demo console
            </a>
          )}
          {feature.example && (
            <a className="more" href={feature.example.href}>
              {feature.example.label} <span className="arrow">→</span>
            </a>
          )}
          <a className="more" href={feature.href}>
            {feature.more} <span className="arrow">→</span>
          </a>
        </li>
      ))}
    </ul>
  );
}

/**
 * The demo and promo page: one assistant in each theme, as a bubble or inside the page. The theme
 * switches in place, and the conversation goes on (demo-theme.tsx); `?theme=` opens the page in
 * one. Switching the mode reloads the page, since it changes the chat's script tag.
 */
export default async function Home({ searchParams }: { readonly searchParams: Search }) {
  const params = await searchParams;
  const theme: Theme = pick(params['theme'], THEMES);
  const mode: Mode = pick(params['mode'], MODES);
  const inline = mode === 'inline';
  const replies = getChatConfig({ bots, bot: 'demo', locale: 'en' });

  return (
    <DemoTheme initial={theme} mode={mode} looks={DEMO_LOOKS}>
      <SiteHeader
        links={[
          { href: '#features', label: 'Features' },
          { href: '#how', label: 'How it works' },
          { href: '#themes', label: 'Themes' },
          { href: '/examples', label: 'Examples' },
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
              askdare is an open source Next.js library by Boldare, for OpenAI and other models. It
              answers from your documents, calls your tools and hands over to your team, with
              security built in.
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
                <DemoShape label="Open the chat" />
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

        <section id="features" className="section" aria-labelledby="features-title">
          <h2 id="features-title">
            <span>Everything a website chat needs,</span> <strong>nothing it doesn't</strong>
          </h2>
          {FEATURE_GROUPS.map((group) => (
            <div key={group.title} className="features feature-group">
              <div className="feature-group-title">
                <h3>{group.title}</h3>
                <p>{group.text}</p>
              </div>
              <FeatureList features={group.features} heading="h4" />
            </div>
          ))}
        </section>

        <section id="new" className="section features" aria-labelledby="new-title">
          <div className="feature-group-title">
            <h2 id="new-title">
              <span>New in 0.10:</span> <strong>open models, and live chat without Slack</strong>
            </h2>
            <a className="link-button" href="/docs/whats-new">
              Everything new
            </a>
          </div>
          <FeatureList features={NEW} heading="h3" />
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
                <ThemeLink theme={item.id} current="You are looking at it">
                  Try {item.name} <span className="arrow">→</span>
                </ThemeLink>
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
                <ThemeLink theme={CUSTOM.id} current="You are looking at it">
                  See your brand in it <span className="arrow">→</span>
                </ThemeLink>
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
            <ThemeLink
              key={item.id}
              className="dock-theme"
              theme={item.id}
              label={item.id === 'bldr' ? `${item.name}, a custom theme` : item.name}
            >
              <ShapeIcon theme={item.id} />
              <span className="tip" aria-hidden="true">
                {item.name}
                {item.id === 'bldr' && <em> custom</em>}
              </span>
            </ThemeLink>
          ))}
        </nav>
        <span className="dock-divider" aria-hidden="true" />
        <nav className="segmented small" aria-label="Show the chat">
          {MODES.map((item) => (
            <ModeLink key={item.id} mode={item.id}>
              <span className="mode-name">{item.name}</span>
              <span className="mode-short">{item.short}</span>
            </ModeLink>
          ))}
        </nav>
      </div>

      <ChatScript
        bot="demo"
        {...DEMO_LOOKS[theme]}
        {...(inline ? { target: '#askdare-demo' } : {})}
      />
    </DemoTheme>
  );
}
