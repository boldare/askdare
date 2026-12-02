import type {
  AdminHandoffState,
  AdminStore,
  AdminTranscriptCitation,
  AdminTurnRecord,
} from '@boldare/askdare';
import { DEMO_MODEL } from './bots';

/*
 * The demo console's records (0.8-e1): 30 days of made-up conversations of the demo bots, written
 * through the admin store's own methods, as core would write them. Nothing here comes from a real
 * visitor. The same every time, from a fixed seed: only the days move with the date, so the
 * dashboard shows the same totals whenever it is opened (and its visual baselines hold).
 */

const DAY_MS = 86_400_000;
const DAYS = 30;

/** Sources the support bot cites: Brightloop's help pages, which don't exist either. */
const DOCS = {
  plans: { title: 'Plans and pricing', url: 'https://brightloop.example/help/plans' },
  import: { title: 'Importing from other tools', url: 'https://brightloop.example/help/import' },
  security: { title: 'Security and data residency', url: 'https://brightloop.example/security' },
  account: { title: 'Account and sign-in', url: 'https://brightloop.example/help/account' },
  api: { title: 'API overview', url: 'https://brightloop.example/developers' },
  support: { title: 'Support', url: 'https://brightloop.example/help/support' },
  guests: { title: 'Guests and permissions', url: 'https://brightloop.example/help/guests' },
  integrations: { title: 'Integrations', url: 'https://brightloop.example/help/integrations' },
  billing: { title: 'Billing and invoices', url: 'https://brightloop.example/help/billing' },
  mobile: { title: 'Aplikacje mobilne', url: 'https://brightloop.example/pl/pomoc/aplikacje' },
  team: { title: 'Zespół i zaproszenia', url: 'https://brightloop.example/pl/pomoc/zespol' },
  invoices: { title: 'Płatności i faktury', url: 'https://brightloop.example/pl/pomoc/faktury' },
} as const satisfies Record<string, { title: string; url: string }>;

type Doc = keyof typeof DOCS;

/** One question and the answer the visitor saw. */
interface Exchange {
  readonly input: string;
  readonly answer: string;
  readonly cites?: readonly Doc[];
  readonly tools?: readonly string[];
  /** The bot showed the contact form, and the visitor sent it. */
  readonly lead?: true;
  /** The bot handed the conversation to a person. */
  readonly handoff?: true;
  /** What a visitor who rated this answer 👎 wrote. */
  readonly down?: string;
  /** What a visitor who rated this answer 👍 wrote. */
  readonly up?: string;
}

type Script = readonly Exchange[];

const SUPPORT: readonly Script[] = [
  [
    {
      input: 'What does the Business plan include?',
      answer:
        'The **Business** plan includes everything in Team, plus:\n\n- unlimited projects and guests\n- SSO with SAML and SCIM\n- audit log and data export\n- priority support with a 4-hour response time\n\nIt costs €19 per user a month, billed yearly.',
      cites: ['plans'],
      up: 'Clear and quick, thanks!',
    },
    {
      input: 'Is SSO available on Team too?',
      answer:
        'No, SSO is part of **Business** and **Enterprise** only. On Team, people sign in with email or Google.',
      cites: ['plans', 'account'],
    },
  ],
  [
    {
      input: 'Can I import my projects from Trello?',
      answer:
        'Yes. Go to **Settings → Import**, choose Trello and sign in. Boards become projects, lists become columns, and cards keep their comments, labels and due dates.',
      cites: ['import'],
    },
    {
      input: 'And attachments?',
      answer:
        'Attachments up to 25 MB each come along. Larger files stay in Trello, linked from the card.',
      cites: ['import'],
      down: 'It didn’t say how long the import takes for 40 boards.',
    },
  ],
  [
    {
      input: 'Where is our data stored?',
      answer:
        'In the EU by default, in Frankfurt, with backups in Amsterdam. Business and Enterprise workspaces can choose the US region (Virginia) instead when the workspace is created.',
      cites: ['security'],
    },
  ],
  [
    {
      input: 'How do I reset my password?',
      answer:
        'On the sign-in page, choose **Forgot password?** and enter your email. The link is valid for 30 minutes. If your workspace uses SSO, reset the password with your identity provider instead.',
      cites: ['account'],
    },
  ],
  [
    {
      input: 'Do you have an API?',
      answer:
        'Yes: a REST API for projects, tasks, comments and time entries, and webhooks for changes. Create a token in **Settings → Developers**. The limit is 120 requests a minute per token.',
      cites: ['api'],
    },
    {
      input: 'Is there a GraphQL API?',
      answer: 'Not at the moment. The REST API and webhooks are all Brightloop offers today.',
      cites: ['api'],
    },
  ],
  [
    {
      input: 'What are your support hours?',
      answer:
        'Monday to Friday, 8:00 to 18:00 CET, by chat and email. Business plans get answers within 4 hours in those hours; Enterprise has a 24/7 line for outages.',
      cites: ['support'],
    },
  ],
  [
    {
      input: 'Can guests see private projects?',
      answer:
        'No. Guests see only the projects they were invited to, and never private ones unless an admin adds them to that project.',
      cites: ['guests'],
    },
  ],
  [
    {
      input: 'Does Brightloop work with Slack?',
      answer:
        'Yes. Connect Slack in **Settings → Integrations** to get task updates in a channel and to create tasks from a message with the **…** menu.',
      cites: ['integrations'],
    },
  ],
  [
    {
      input: 'Is there an offline mode?',
      answer:
        'I couldn’t find anything about an offline mode in Brightloop’s documentation, so I can’t say for sure. Would you like me to pass the question to the team?',
      down: 'Expected a yes or no.',
    },
  ],
  [
    {
      input: 'What time is it in Tokyo? Our team there starts soon.',
      answer: 'It’s 17:42 on Tuesday in Tokyo (Asia/Tokyo), so their working day is nearly over.',
      tools: ['get_current_time'],
    },
  ],
  [
    {
      input: 'How much is the Business plan in złoty for 10 people?',
      answer:
        'Business is €19 per user a month, so €190 for 10 people. At today’s ECB rate of 4.27 that is about **811 zł** a month, billed in euros.',
      cites: ['plans'],
      tools: ['get_exchange_rate'],
    },
  ],
  [
    {
      input: 'I was charged twice this month.',
      answer:
        'I’m sorry about that. Billing questions need a person: I’ve passed your request to the Brightloop team, and they’ll write to you at the address you gave.',
      handoff: true,
    },
  ],
  [
    {
      input: 'Can I export everything to CSV?',
      answer:
        'Yes, on Business and Enterprise: **Settings → Data → Export** gives a ZIP with a CSV per project and the attachments.',
      cites: ['plans'],
      down: 'We are on Team, so no export for us?',
    },
  ],
];

const SALES: readonly Script[] = [
  [
    {
      input: 'Which plan fits a team of 12?',
      answer:
        '**Team** fits most teams of 12: unlimited projects, timelines and integrations for €9 per user a month. If you need SSO or an audit log, look at **Business**.',
      cites: ['plans'],
      up: 'Exactly what I needed.',
    },
    {
      input: 'Can we get a call with someone?',
      answer: 'Of course. Leave your details in the form and the sales team will get in touch.',
      lead: true,
    },
  ],
  [
    {
      input: 'Can I try Brightloop for free?',
      answer:
        'Yes, every plan has a **14-day trial**, no card needed. At the end you choose a plan or the workspace becomes read-only.',
      cites: ['plans'],
    },
  ],
  [
    {
      input: 'Do you have discounts for non-profits?',
      answer:
        'Registered non-profits get 50% off Team and Business. Send your details with the form and the team will confirm it.',
      cites: ['plans'],
      lead: true,
    },
  ],
  [
    {
      input: 'I’d like a demo for my team next week.',
      answer: 'Happy to arrange it. Fill in the form, choose **A demo**, and we’ll propose a time.',
      lead: true,
    },
  ],
  [
    {
      input: 'Can we pay by invoice?',
      answer:
        'Yes, with yearly billing on Business and Enterprise. Invoices are due in 30 days, in euros or US dollars.',
      cites: ['billing'],
    },
    {
      input: 'And in złoty?',
      answer: 'Not at the moment: invoices are in euros or US dollars only.',
      cites: ['billing'],
      down: 'A Polish company really needs PLN invoices.',
    },
  ],
  [
    {
      input: 'How is Brightloop different from Asana?',
      answer:
        'I can only speak for Brightloop: it puts timelines, workload and time tracking in one plan, with EU data residency by default. For a side-by-side look, the sales team can walk you through it.',
    },
    {
      input: 'I want to talk to a person.',
      answer: 'Sure, I’ve asked someone from the sales team to take over.',
      handoff: true,
      down: 'I wanted a person, not a form.',
    },
  ],
];

const POMOC: readonly Script[] = [
  [
    {
      input: 'Jak zaprosić kogoś do zespołu?',
      answer:
        'Wejdź w **Ustawienia → Zespół** i wybierz **Zaproś**. Wpisz adres e-mail i rolę; zaproszenie jest ważne przez 7 dni.',
      cites: ['team'],
      up: 'Dzięki, działa.',
    },
  ],
  [
    {
      input: 'Czy mogę zmienić plan w trakcie miesiąca?',
      answer:
        'Tak. Przy zmianie na wyższy plan dopłacasz proporcjonalnie za resztę okresu, a przy zmianie na niższy różnica trafia na kolejną fakturę.',
      cites: ['invoices'],
    },
  ],
  [
    {
      input: 'Gdzie znajdę fakturę?',
      answer:
        'W **Ustawieniach → Płatności → Faktury**. Każdą możesz pobrać jako PDF; administratorzy dostają je też e-mailem.',
      cites: ['invoices'],
    },
    {
      input: 'A fakturę z NIP-em?',
      answer: 'Dodaj NIP w **Płatności → Dane do faktury**: kolejne faktury będą go zawierać.',
      cites: ['invoices'],
    },
  ],
  [
    {
      input: 'Czy Brightloop działa na telefonie?',
      answer:
        'Tak, są aplikacje na iOS i Androida. Zalogujesz się tym samym kontem co w przeglądarce.',
      cites: ['mobile'],
    },
  ],
  [
    {
      input: 'Chcę porozmawiać z konsultantem.',
      answer: 'Jasne, przekazałem rozmowę zespołowi Brightloop. Odezwą się na podany adres.',
      handoff: true,
    },
  ],
];

const SCRIPTS: Readonly<Record<string, readonly Script[]>> = {
  support: SUPPORT,
  sales: SALES,
  pomoc: POMOC,
};

/** Conversations a day per bot, before the day's own swing. */
const VOLUME: Readonly<Record<string, number>> = { support: 7, sales: 3, pomoc: 2 };

/** A small seeded generator (mulberry32): the same records on every instance and every run. */
function random(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

/** What `seedDemoStore` wrote, for the tests. */
export interface DemoSeedSummary {
  readonly conversations: number;
  readonly turns: number;
}

/**
 * Writes 30 days of made-up records, up to `now`, into an empty admin store: turns with their
 * transcripts, ratings with comments, leads and handoffs.
 */
export async function seedDemoStore(store: AdminStore, now: number): Promise<DemoSeedSummary> {
  const next = random(0x0b1d4e);
  const between = (low: number, high: number) => low + Math.floor(next() * (high - low + 1));
  const today = now - (now % DAY_MS);
  let conversations = 0;
  let turns = 0;
  let item = 0;

  for (let back = DAYS - 1; back >= 0; back -= 1) {
    const dayStart = today - back * DAY_MS;
    // Today only up to now: its conversations are spread over the hours already past.
    const dayLength = back === 0 ? Math.max(1, now - dayStart) : DAY_MS;
    // A weekly swing and slow growth, by the day's distance from today, never its weekday, so
    // the totals don't change with the date.
    const swing = [1, 1.1, 1.15, 1, 0.9, 0.45, 0.4][back % 7] ?? 1;
    const growth = 1 + (DAYS - back) / (DAYS * 2);
    for (const [bot, scripts] of Object.entries(SCRIPTS)) {
      const count = Math.max(
        back === 0 ? 1 : 0,
        Math.round((VOLUME[bot] ?? 1) * swing * growth * (0.7 + next() * 0.6)),
      );
      for (let index = 0; index < count; index += 1) {
        const script = scripts[between(0, scripts.length - 1)] ?? [];
        // Never in the future: the first turn somewhere in the day, the rest a minute or two apart.
        const start = dayStart + Math.floor(next() * dayLength * 0.85);
        const conversationId = `demo_${bot}_${back}_${index}`;
        const visitor = Array.from({ length: 32 }, () => between(0, 15).toString(16)).join('');
        conversations += 1;
        let at = start;
        let context = between(1400, 2600);
        // Some visitors leave after the first answer.
        const length = next() < 0.3 ? 1 : script.length;
        for (const [position, exchange] of script.slice(0, length).entries()) {
          // Strictly later than the turn before, even when clamped to now: a turn at the same
          // time as another of its conversation would be taken for a repeat and not counted.
          if (position > 0) at = Math.max(at + 1, Math.min(now, at + between(25_000, 140_000)));
          const failed = next() < 0.015;
          const output = between(90, 420);
          const usage = {
            inputTokens: context,
            cachedInputTokens: position === 0 ? 0 : Math.floor(context * 0.6),
            cacheWriteTokens: 0,
            outputTokens: failed ? 0 : output,
            reasoningTokens: failed ? 0 : Math.floor(output * next() * 0.3),
          };
          context += output + between(30, 120);
          const citations: AdminTranscriptCitation[] = (exchange.cites ?? []).map(
            (doc, citation) => ({ index: citation + 1, ...DOCS[doc] }),
          );
          // The demo's bots name no prompt version, so every record is the default one (ADR-0039).
          const key = {
            bot,
            version: 'default',
            conversationId,
            visitor,
            at,
            source: 'chat' as const,
          };
          const record: AdminTurnRecord = {
            ...key,
            model: DEMO_MODEL,
            durationMs: between(1600, 7400),
            outcome: failed ? 'failed' : 'completed',
            finishReason: failed ? undefined : 'completed',
            errorCode: failed ? 'upstream_error' : undefined,
            usage,
            steps: 1 + (exchange.tools?.length ?? 0),
            tools: (exchange.tools ?? []).map((name) => ({ name, outcome: 'ok' })),
            citations: failed ? 0 : citations.length,
            newConversation: position === 0,
            // As core decides it: a bot with knowledge answering without a source, or a failure.
            unanswered: failed || citations.length === 0,
          };
          await store.recordTurn(record);
          item += 1;
          const itemId = `msg_demo_${item}`;
          await store.recordTranscript({
            ...key,
            itemId,
            input: exchange.input,
            attachments: 0,
            answer: failed ? undefined : exchange.answer,
            citations: failed ? [] : citations,
            reason: failed ? 'aborted' : 'completed',
          });
          turns += 1;
          if (failed) break;
          // Visitors rate few answers: more often the ones they had something to say about.
          const roll = next();
          const rating =
            exchange.down && roll < 0.22
              ? 'down'
              : roll > (exchange.up ? 0.55 : 0.8)
                ? 'up'
                : roll > 0.78 && roll < 0.8
                  ? 'down'
                  : undefined;
          if (rating) {
            const comment = rating === 'down' ? exchange.down : exchange.up;
            await store.recordRating({
              ...key,
              at: Math.min(now, at + between(5_000, 60_000)),
              itemId,
              rating,
              ...(comment && next() < 0.8 ? { comment } : {}),
            });
          }
          if (exchange.lead) {
            await store.count({ kind: 'lead', bot, version: 'default', at, source: 'chat' });
          }
          if (exchange.handoff) {
            const state: AdminHandoffState = next() < 0.8 ? 'sent' : 'unavailable';
            await store.count({
              kind: 'handoff',
              bot,
              version: 'default',
              at,
              source: 'chat',
              state,
            });
          }
        }
      }
    }
  }
  return { conversations, turns };
}
