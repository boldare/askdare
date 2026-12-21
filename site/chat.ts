import { memoryAdminStore } from '@boldare/askdare';
import { type ChatHandlers, createChatHandler } from '@boldare/askdare/next';
import { type AdminPrices, adminDashboard } from '@boldare/askdare-admin';
import { upstashAdminStore, upstashStore, upstashTurnLog } from '@boldare/askdare-upstash';
import { adminUsers, readAdminAllow } from '@/admin-allow';
import { bots } from '@/askdare.config';
import consoleCases from '@/console-cases/support.eval.json';
import { onHandoff, onLead } from '@/demo-hooks';
import docsCases from '@/evals/docs.eval.json';
import docsPlCases from '@/evals/docs-pl.eval.json';
import { slackLiveChannel } from '@/slack';

// The demo's chat handlers, in a module of their own: a route file may export only HTTP methods,
// and the cron route (app/api/cron/sweep) needs `sweep()` too (docs/admin.md, step 5).

// Vercel runs many instances: with an Upstash database connected (the Marketplace sets
// KV_REST_API_*), they share the limits and budgets; without one, each counts on its own.
const shared = Boolean(process.env['UPSTASH_REDIS_REST_URL'] || process.env['KV_REST_API_URL']);

// The console at /api/chat/admin (ADR-0032), only once someone can sign in: with ADMIN_SECRET, or
// as a user listed in ADMIN_ALLOW with an identity token. ADMIN_ALLOW's format, with roles and
// bots (ADR-0034), is in admin-allow.ts, which /admin reads it with too.
const adminAllow = readAdminAllow(process.env.ADMIN_ALLOW);
const adminConsole = Boolean(process.env.ADMIN_SECRET) || adminUsers(adminAllow).length > 0;
// What the dashboard counts cost with: per million tokens by model ID, as JSON, e.g.
// {"gpt-…":{"input":1.25,"output":10}}. Unset, it shows tokens and "no price".
const prices: AdminPrices | undefined = process.env.ASKDARE_ADMIN_PRICES
  ? JSON.parse(process.env.ASKDARE_ADMIN_PRICES)
  : undefined;

export const chat: ChatHandlers = createChatHandler({
  bots,
  // The state gallery (/gallery) for design review and visual tests; keep it off in production.
  gallery: process.env.ASKDARE_GALLERY === '1',
  // Visitors rate answers with 👍 and 👎. askdare stores nothing: a real site saves the report
  // here. The demo only counts them in the log, without the comment or who sent it.
  onFeedback: ({ bot, rating }) =>
    console.log(`[demo] feedback for ${bot}: ${rating ?? 'taken back'}`),
  // "Talk to a person" and the lead form: to a test webhook or the log, never to a person.
  onHandoff,
  onLead,
  // With SLACK_* set, the support bot's handoffs become live chats in a Slack thread, and the other
  // bots' requests are posted there one way (slack.ts).
  ...(slackLiveChannel ? { liveChannel: slackLiveChannel } : {}),
  // All bots of the demo together, per UTC day.
  limits: { globalDailyTokens: 2_000_000, ...(shared ? { store: upstashStore() } : {}) },
  // A visitor whose connection drops resumes the answer on any instance; without Upstash, only on
  // the instance that wrote it, else the chat reloads the conversation.
  ...(shared ? { resume: { log: upstashTurnLog() } } : {}),
  // `askdare eval` runs site/evals/ against this route (docs/eval.md). Only a holder of
  // CHAT_SECRET reaches it; eval turns count toward the bots' daily budgets. The console's Tests
  // view runs `cases` for a developer: the same docs cases, and two support cases for the e2e
  // tests (site/console-cases/, outside site/evals/ so a live run doesn't read them).
  // The docs cases' graded checks need a grader model (ASKDARE_EVAL_GRADER_MODEL); without it a
  // run that reaches one stops, so pick deterministic cases with `--case`.
  // ASKDARE_EVAL_FLEX=1 runs eval turns and the grader on OpenAI's Flex tier, at half the price.
  eval: {
    cases: [docsCases, docsPlCases, consoleCases],
    ...(process.env.ASKDARE_EVAL_GRADER_MODEL
      ? { grader: { model: process.env.ASKDARE_EVAL_GRADER_MODEL } }
      : {}),
    ...(process.env.ASKDARE_EVAL_FLEX === '1' ? { serviceTier: 'flex' as const } : {}),
  },
  // Counters of every turn, rating, lead and handoff for the console's dashboard, and transcripts
  // so its conversation review has something to show (docs/privacy.md, "Admin store"). Kept for
  // the default 30 days, which the daily cron route enforces with sweep(). In memory without
  // Upstash: each instance then keeps its own, and a restart forgets them.
  ...(adminConsole
    ? {
        admin: {
          store: shared ? upstashAdminStore() : memoryAdminStore(),
          transcripts: true,
          console: { allow: adminAllow, dashboard: adminDashboard({ prices }) },
        },
      }
    : {}),
});
