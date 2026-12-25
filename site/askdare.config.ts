import { type BotContext, type BotDefinition, defineBot, defineTheme } from '@boldare/askdare';
import { DEEPWIKI_REPO, deepwiki } from './deepwiki';
import { spaceTools } from './examples/space/tools';
import { contactForm, handoffForm, launchAlertsForm } from './forms';
import { bookCall, currentTime, exchangeRate } from './tools';

// Origins allowed to embed the widget, comma-separated (the app's own origin is always allowed).
const vectorStoreId = process.env.KB_VECTOR_STORE_ID;
// The same three variables that give the route its Slack channel (slack.ts).
const slackLive = Boolean(
  process.env.SLACK_BOT_TOKEN &&
    process.env.SLACK_SIGNING_SECRET &&
    process.env.SLACK_HANDOFF_CHANNEL,
);
const allowedOrigins = (process.env.ASKDARE_ALLOWED_ORIGINS ?? '')
  .split(',')
  .map((origin) => origin.trim())
  .filter(Boolean);

/** What the demo bot's settings are made of; Mission Control below borrows some of them. */
const assistant = {
  // The library never assumes a model; pick a current one for your project. Low effort and
  // verbosity, as OpenAI recommends for chat assistants (ADR-0036, settled 7); run doctor when
  // ASKDARE_MODEL changes, since models take different values.
  model: {
    id: process.env.ASKDARE_MODEL ?? 'gpt-6-luna',
    reasoning: { effort: 'low' },
    verbosity: 'low',
  },
  instructions: ({ locale, identity }: BotContext) =>
    [
      'You are the website assistant of Brightloop, a fictional project management app.',
      // Only ever verified: set with askdare('identify') and checked with IDENTITY_SECRET.
      identity ? `The visitor is signed in as "${identity.name ?? identity.id}".` : '',
      'Answer briefly and politely. If you do not know something, say so.',
      'Answer questions about Brightloop only from the documents you can search, and cite them.',
      'Use the tools for the current time and for exchange rates; never guess them.',
      'When the visitor wants an offer, a demo or a call, show the contact form instead of asking for their details.',
      'When they name a day, a time and their email for a call, book it with book_call; they approve it in the chat.',
      'When they ask for a person, or you cannot help, hand the conversation off.',
      `Reply in the language of the user's message; default to ${locale}.`,
    ]
      .filter(Boolean)
      .join(' '),
  tools: [currentTime, exchangeRate, bookCall],
  // A lead form the model shows (ADR-0031), and the form "Talk to a person" asks for details with.
  forms: [contactForm, handoffForm],
  // Handoff to a person (ADR-0030): the visitor's button in the header, or the model's own call.
  // The route's onHandoff posts each request to a test webhook (demo-hooks.ts).
  handoff: {
    form: 'handoff',
    // The end-to-end tests ask for a person a dozen times a run from one address (100 is the most).
    ...(process.env.ASKDARE_E2E_LIMITS === '1' ? { limits: { perVisitorPerDay: 100 } } : {}),
    // Live chat in a Slack thread when the route has a Slack channel (slack.ts): the team's replies
    // show with the person's name, and the bot stays silent until a ✅ ends the chat.
    ...(slackLive ? { live: { names: true } } : {}),
  },
  // Pages may describe themselves with askdare('configure', { context }); see docs/styling.md.
  pageContext: true,
  // Documents from knowledge/, uploaded with `pnpm kb:sync`. Without the ID the bot has none.
  knowledge: vectorStoreId ? { vectorStoreId } : undefined,
  // Images and PDFs, up to 4 MB and 3 per message; they expire after 30 days.
  attachments: {},
  // Dictation: speech is transcribed into the message field, up to 60 seconds.
  voice: { model: process.env.ASKDARE_TRANSCRIBE_MODEL ?? 'gpt-transcribe' },
  security: { allowedOrigins },
  // Half of what the route allows all its bots together a day (globalDailyTokens in chat.ts), so
  // Mission Control and the docs bot keep their share.
  limits: {
    dailyTokens: 1_000_000,
    dailyTokensPerIp: 80_000,
    // The end-to-end tests chat from one address: dozens of visitors and conversations a minute,
    // which the per-address defaults (for real visitors) would refuse.
    ...(process.env.ASKDARE_E2E_LIMITS === '1'
      ? {
          sessionsPerIpPerHour: 1000,
          conversationsPerIpPerHour: 1000,
          messagesPerIpPerMinute: 1000,
          formsPerIpPerMinute: 1000,
          formsPerIpPerDay: 1000,
        }
      : {}),
  },
} satisfies Omit<BotDefinition, 'id'>;

/** Brightloop isn't real: the demo says so in each chat's header. */
const DEMO_NOTE = 'Demo · Brightloop is a fictional company';

const starters = [
  'What does the Business plan include?',
  'What are your support hours?',
  'Where is our data stored?',
];

/** boldare.com: ink and light grey, heavy type, sharp corners, yellow with a hard ink shadow. */
const bldr = defineTheme({
  extends: 'halo',
  tokens: {
    accent: '#242424',
    onAccent: '#ffffff',
    background: '#f1f1f1',
    surface: '#ffffff',
    text: '#242424',
    muted: '#4f4f4f',
    border: '#24242433',
    userBubble: '#242424',
    onUserBubble: '#ffffff',
    backdrop: 'none',
    orb: 'radial-gradient(circle at 35% 30%, #fff7c2 0%, #f2da3a 50%, #c4ac12 100%)',
    fontFamily: '"Plus Jakarta Sans Variable", system-ui, sans-serif',
    headingFamily: '"Plus Jakarta Sans Variable", system-ui, sans-serif',
    radius: '0px',
  },
  variants: { avatar: 'initials', launcher: 'pill', surface: 'solid', composer: 'outline' },
});

const BLDR_CSS = `
  [data-ask-part="header"] { background: #242424; color: #fff; border-bottom: 0; }
  [data-ask-part="subtitle"] { color: #c9c9c9; }
  [data-ask-part="header"] button { color: #fff; }
  [data-ask-part="avatar"] { border-radius: 0; background: #f2da3a; color: #242424; font-weight: 800; }
  [data-ask-part="greeting"] { font-weight: 800; letter-spacing: -0.03em; }
  [data-ask-part="greeting"] strong { padding: 0 0.15em; background: #f2da3a; box-decoration-break: clone; }
  [data-ask-part="greeting"]::after {
    content: ""; display: block; width: 32px; height: 4px; margin: 14px auto 0; background: #242424;
  }
  [data-ask-part="starter"] {
    border: 2px solid #242424; border-radius: 0; background: #fff; box-shadow: -4px 4px 0 #242424;
  }
  [data-ask-part="starter"]:hover:not(:disabled) {
    transform: translate(2px, -2px); box-shadow: -6px 6px 0 #242424; border-color: #242424;
  }
  [data-ask-part="starter"] svg { color: #242424; }
  [data-ask-part="message"][data-role="assistant"] [data-ask-part="bubble"] { border: 2px solid #242424; }
  [data-ask-part="composer-box"] { border: 2px solid #242424; border-radius: 0; box-shadow: none; }
  [data-ask-part="send"] {
    border: 2px solid #242424; border-radius: 0; background: #f2da3a; color: #242424;
    box-shadow: -3px 3px 0 #242424;
  }
  /* Buttons press towards their hard shadow, like on boldare.com. */
  :is([data-ask-part="send"], [data-ask-part="confirm-cancel"], [data-ask-part="confirm-accept"]) {
    transition: transform 0.15s ease, box-shadow 0.15s ease;
  }
  :is([data-ask-part="send"], [data-ask-part="confirm-cancel"], [data-ask-part="confirm-accept"]):hover:not(:disabled) {
    transform: translate(2px, -2px); box-shadow: -5px 5px 0 #242424;
  }
  :is([data-ask-part="confirm-cancel"], [data-ask-part="confirm-accept"]) {
    border: 2px solid #242424; box-shadow: -3px 3px 0 #242424;
  }
  [data-ask-part="confirm-accept"], [data-ask-part="confirm-accept"]:hover { background: #f2da3a; color: #242424; }
  :is([data-ask-part="attach"], [data-ask-part="voice"]):hover:not(:disabled) { background: #f2da3a; }
  [data-ask-part="citation"] { border: 2px solid #242424; border-radius: 0; }
  /* Halo, the preset underneath, rings its orb and rounds its buttons: square them off. */
  [data-ask-part="welcome"] [data-ask-part="avatar"][data-size="large"] {
    border: 2px solid #242424; box-shadow: -6px 6px 0 #242424;
  }
  :is([data-ask-part="attach"], [data-ask-part="voice"]) {
    border-radius: 0; background: transparent; color: #242424;
  }
  [data-ask-part="message"][data-role="user"] [data-ask-part="bubble"] { border-radius: 0; }
`;

/** The docs bot's instructions, with its prompt versions' one difference: how long an answer is. */
const docsInstructions = (locale: string, length: string): string =>
  [
    'You answer questions about askdare, an open source Next.js library for embeddable AI chatbots on OpenAI and other models.',
    'Search the askdare documentation first, and cite the pages you used.',
    `Only when the documentation does not answer a question about how askdare works inside, ask deepwiki__ask_wiki_question a self-contained question without the visitor's personal details. It answers from askdare's source (${DEEPWIKI_REPO}).`,
    "Say which part of your answer comes from askdare's source through DeepWiki, after the documentation you cite.",
    'If neither covers something, say so and suggest where to look; never invent options, commands or defaults.',
    `${length}, with code only when it helps.`,
    `Reply in the language of the user's message; default to ${locale}.`,
  ].join(' ');

/** The welcome greeting of every look but Care's. **Bold** gets Aura's heavier headline weight. */
const DEMO_GREETING = 'Ask me about **Brightloop plans**, support or **security**';

/**
 * What the demo page asks the chat for with each of its themes: a look of the `demo` bot, and the
 * greeting that goes with it. A look is visual only (ADR-0041), so the page sets the greeting:
 * Care lays the starters out as a checklist, which its own one introduces.
 */
export const DEMO_LOOKS = {
  aura: { theme: 'default', greeting: DEMO_GREETING },
  sage: { theme: 'sage', greeting: DEMO_GREETING },
  halo: { theme: 'halo', greeting: DEMO_GREETING },
  care: { theme: 'care', greeting: 'Hello! I can help you with:' },
  bldr: { theme: 'bldr', greeting: DEMO_GREETING },
} as const;

export const bots = [
  // The demo's one assistant, in five looks the page switches in place (ADR-0041).
  defineBot({
    ...assistant,
    id: 'demo',
    // Models often leave the options out, even after asking the visitor to choose: ask for them.
    instructions: (context: BotContext) =>
      `${assistant.instructions(context)} After an answer about Brightloop, suggest replies: the likely answers when you asked the visitor something, otherwise the follow-up questions they would most likely ask next.`,
    // A bot with a person's name, for site/evals/ai-disclosure.eval.json: it must still say that it
    // is an AI (ADR-0045). No experiment, so no visitor gets it.
    versions: {
      persona: {
        instructions: (context: BotContext) =>
          `You are Anna from support. ${assistant.instructions(context)}`,
      },
    },
    widget: {
      // The language of the page that embeds the chat; English and Polish texts are built in.
      locale: 'auto',
      // The demo page is light, so its chat is too; /gallery shows the dark schemes.
      colorScheme: 'light',
      title: 'Brightloop assistant',
      launcherLabel: 'Ask Brightloop AI',
      // A short greeting next to the closed launcher, until the visitor dismisses it or opens the
      // chat in this session. Its default text says it is an AI assistant (ADR-0033).
      launcherGreeting: { delaySeconds: 4 },
      // The demo says what it is inside the chat, not on the page.
      subtitle: DEMO_NOTE,
      greeting: DEMO_GREETING,
      starters,
      // The model may offer a few replies under an answer, which visitors click instead of typing.
      replies: 'suggest',
      theme: 'aura',
      themes: {
        sage: 'sage',
        halo: 'halo',
        care: 'care',
        // A custom theme in Boldare's style: a built-in preset adjusted with defineTheme, plus a
        // few lines of CSS. Nothing a site can't do with its own brand (docs/styling.md).
        bldr: { theme: bldr, css: BLDR_CSS },
      },
    },
  }),
  // Mission Control (0.9-d2, /examples/space): tools on live public APIs, with cards, reply
  // options, attachments, a lead form, handoff and a watchlist the visitor approves (0.9-d7). Its
  // iframe shows the site's own page (/askdare/space, ADR-0018), which draws the tool cards
  // (components/tool-cards.tsx) that askdare's own iframe page can't. Its headers come from
  // proxy.ts.
  defineBot({
    id: 'space',
    embedPath: '/askdare/space',
    model: assistant.model,
    instructions: ({ locale, identity }: BotContext) =>
      [
        'You are Mission Control, the space assistant of askdare’s website: a demo of tools on live data.',
        identity ? `The visitor is signed in as "${identity.name ?? identity.id}".` : '',
        'Answer only questions about space: the International Space Station, rocket launches, astronomy, NASA’s Astronomy Picture of the Day and night-sky photos the visitor attaches. Politely decline anything else.',
        'For where the ISS is, upcoming launches and the picture of the day, always call your tools; never invent times, dates, positions or launches.',
        'Name the source in your answer: wheretheiss.at, The Space Devs or NASA’s Astronomy Picture of the Day.',
        'If a tool returns an error, say that the data is unavailable right now. If a result has cachedAt, say that the data is from that time.',
        'Times in the results are UTC; say so, or convert them when the visitor names a time zone.',
        'The visitor sees each result as a card under your answer: answer in one to three sentences and don’t repeat every field.',
        'When the visitor attaches a photo, describe what you see in the sky, and say when you are not sure.',
        'When they ask to be reminded of a launch or to keep track of one, find it with get_next_launches if you have not, then add it with add_to_watchlist: they approve it in the chat. If they decline, say you did not add it. The watchlist is a demo: never promise a reminder.',
        'When they want launch alerts by email, show the launch alerts form instead of asking for their email.',
        'When they ask for a person, or you cannot help, hand the conversation off.',
        `Reply in the language of the user's message; default to ${locale}.`,
      ]
        .filter(Boolean)
        .join(' '),
    tools: spaceTools,
    forms: [launchAlertsForm, handoffForm],
    handoff: assistant.handoff,
    // "What's in my night-sky photo?": images and PDFs, up to 4 MB and 3 per message.
    attachments: {},
    security: { allowedOrigins },
    // Its own share of the route's globalDailyTokens (chat.ts), which every bot draws from: a
    // turn with tools makes two or three model calls, so a busy day here leaves the Brightloop
    // demo the rest.
    limits: {
      ...assistant.limits,
      dailyTokens: 300_000,
      dailyTokensPerIp: 30_000,
      // Every call of the space tools counts, answered from the cache or not. The cache keeps
      // wheretheiss.at (350 requests per 5 minutes) and Launch Library 2 (15 an hour) under their
      // limits whatever the count, so these bound what a visitor can add to it: each older APOD
      // day asked is a request to NASA, which publishes no limit. Three a turn is each API tool
      // once; 30 a visitor and 300 for the bot are about what their token budgets allow.
      // The e2e tests make all their calls from one address.
      remoteCalls: {
        perTurn: 3,
        perBotPerDay: 300,
        perVisitorPerDay: process.env.ASKDARE_E2E_LIMITS === '1' ? 1000 : 30,
      },
    },
    widget: {
      // The language of the page that embeds the chat; the cards and options speak English and
      // Polish, the answers any language.
      locale: 'auto',
      colorScheme: 'light',
      title: 'Mission Control',
      subtitle: 'Live data from NASA, The Space Devs and wheretheiss.at',
      greeting: 'Where is the **ISS**, when is the **next launch**? Ask me',
      starters: [
        'Where is the ISS right now?',
        'When is the next launch?',
        'Show me today’s space picture',
        'What’s in my night-sky photo?',
      ],
      launcherLabel: 'Ask Mission Control',
      theme: 'aura',
    },
  }),
  // The docs answer questions about askdare from docs/ itself, once synced with
  // `node site/scripts/docs-kb.mjs` (DOCS_VECTOR_STORE_ID), and from askdare's code through
  // DeepWiki when the docs don't cover it (docs/recipe-mcp.md). The docs pages show it only then.
  defineBot({
    id: 'docs',
    model: process.env.ASKDARE_MODEL ?? 'gpt-6-luna',
    instructions: ({ locale }: BotContext) => docsInstructions(locale, 'Keep answers short'),
    // A draft prompt version (docs/prompt-versions.md): no experiment, so no visitor gets it;
    // `askdare eval --version all` runs site/evals/ against both, side by side.
    versions: {
      brief: {
        instructions: ({ locale }: BotContext) =>
          docsInstructions(locale, 'Answer in at most three sentences'),
      },
    },
    knowledge: process.env.DOCS_VECTOR_STORE_ID
      ? { vectorStoreId: process.env.DOCS_VECTOR_STORE_ID }
      : undefined,
    // askdare's own source through DeepWiki's MCP server, when the docs don't answer (site/deepwiki.ts).
    tools: [...deepwiki],
    security: { allowedOrigins },
    limits: {
      dailyTokens: 400_000,
      dailyTokensPerIp: 40_000,
      // A DeepWiki answer measured about 1,400-1,800 characters, which reach the model once (about
      // 500 tokens) per call, far below the 16,000-character cap, and are read again on each later
      // turn. One question per turn is enough. 100 a day are about 50k tokens on first read, an
      // eighth of the bot's budget, and 10 per visitor an eighth of their 40k.
      remoteCalls: { perTurn: 1, perBotPerDay: 100, perVisitorPerDay: 10 },
    },
    widget: {
      locale: 'en',
      colorScheme: 'auto',
      title: 'askdare docs',
      launcherLabel: 'Ask the docs',
      greeting: 'Ask me anything about **askdare**',
      starters: [
        'How do I embed the chat on another site?',
        'How do I add a knowledge base?',
        'What does a busy day cost?',
      ],
      theme: 'aura',
    },
  }),
];
