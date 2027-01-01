/**
 * `@boldare/askdare-admin`: the stage 2 dashboard (ADR-0032, decision 9). It plugs into the admin
 * console that `createChatHandler` serves: core writes the records, checks access, sets the headers
 * and serves the assets; this package holds the dashboard's browser app and its read handlers.
 */
import type { AdminDashboard } from '@boldare/askdare';
import { DASHBOARD_CSS, DASHBOARD_JS } from './generated/assets';
import {
  type AdminModelPrice,
  type AdminPrices,
  type AdminToolPrices,
  createHandlers,
  HANDLER_ROLES,
} from './handlers';

export type { AdminModelPrice, AdminPrices, AdminToolPrices } from './handlers';

/** Options of `adminDashboard()`. */
export interface AdminDashboardOptions {
  /**
   * The app's prices per million tokens, by model ID. A model without one shows its tokens and
   * "no price". askdare holds no price table: OpenAI changes prices, and they are yours to set.
   */
  readonly prices?: AdminPrices | undefined;
  /**
   * The app's prices of OpenAI's hosted tools, apart from their tokens: web search per 1,000
   * calls. Without one, the dashboard counts the searches and shows "no price" for them.
   */
  readonly toolPrices?: AdminToolPrices | undefined;
}

const isPrice = (value: unknown): boolean =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0;

function checkToolPrices(prices: AdminToolPrices): AdminToolPrices {
  const search = prices.webSearch;
  if (search === undefined) return Object.freeze({});
  if (!isPrice(search?.per1000Calls)) {
    throw new TypeError(
      'adminDashboard: toolPrices.webSearch.per1000Calls must be a number of 0 or more.',
    );
  }
  return Object.freeze({ webSearch: Object.freeze({ per1000Calls: search.per1000Calls }) });
}

function checkPrices(prices: AdminPrices): AdminPrices {
  // No prototype, so a model named `__proto__` is a price like any other.
  const checked: Record<string, AdminModelPrice> = Object.create(null);
  for (const [model, price] of Object.entries(prices)) {
    const values = [
      price.input,
      price.output,
      ...(price.cachedInput === undefined ? [] : [price.cachedInput]),
      ...(price.cacheWrite === undefined ? [] : [price.cacheWrite]),
    ];
    if (!values.every(isPrice)) {
      throw new TypeError(`adminDashboard: the price of "${model}" must be numbers of 0 or more.`);
    }
    checked[model] = { ...price };
  }
  return Object.freeze(checked);
}

/**
 * The dashboard: pass it as `createChatHandler({ admin: { console: { dashboard } } })`. After
 * signing into the console, a `viewer` sees cost per bot, day and model (web search fees
 * included, with `toolPrices`), ratings, new
 * conversations, unanswered questions (a heuristic), leads and handoffs with the resolution rate;
 * a `reviewer` and above also the most expensive conversations, the 👎 answers and their comments,
 * and stored transcripts (ADR-0034). Each user sees the bots in their scope only.
 */
export function adminDashboard(options: AdminDashboardOptions = {}): AdminDashboard {
  return {
    script: DASHBOARD_JS,
    style: DASHBOARD_CSS,
    handlers: createHandlers(
      checkPrices(options.prices ?? {}),
      checkToolPrices(options.toolPrices ?? {}),
    ),
    roles: HANDLER_ROLES,
  };
}
