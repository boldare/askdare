import { z } from 'zod';

/** The reserved name of the hosted web search tool (ADR-0038, decision 3). */
export const WEB_SEARCH = 'web_search';

/**
 * Input tokens reserved for each search a turn may still run: OpenAI bills the search content as
 * a fixed block of 8,000 input tokens for its small models, and it is a fair estimate for the rest
 * (ADR-0038, decision 3). Real usage replaces it when the turn ends.
 */
export const WEB_SEARCH_TOKENS = 8_000;

/** How many web searches are allowed (ADR-0038, decision 3). */
export interface WebSearchLimits {
  /** Searches in one turn. Default 2. */
  readonly perTurn?: number | undefined;
  /** Searches per visitor or signed-in user per UTC day, and the same per IP. Default 10. */
  readonly perVisitorPerDay?: number | undefined;
  /** Searches for the whole bot per UTC day; `onError` hears once when it runs out. Default 200. */
  readonly perBotPerDay?: number | undefined;
}

/**
 * Web search with OpenAI's hosted tool (ADR-0038, decision 3). Each search costs a call fee and
 * input tokens, and sends the visitor's question, as the model rewrites it, to a search provider.
 */
export interface WebSearchConfig {
  /**
   * When the model may search the web:
   * - `fallback` (the default): only after the bot's documents found nothing. Enforced with the
   *   bot's own index (`knowledge.index`); a rule in the instructions, so a request to the model,
   *   with a vector store. Needs `knowledge`.
   * - `always`: whenever the model decides to.
   */
  readonly when?: 'fallback' | 'always' | undefined;
  /** Searches only these sites and their subdomains, such as `gov.pl`: at most 100, no `https://`. */
  readonly allowedDomains?: readonly string[] | undefined;
  /** How much of the results the model reads: `low`, `medium` or `high`. OpenAI's default when unset. */
  readonly contextSize?: 'low' | 'medium' | 'high' | undefined;
  /** `false` reads only OpenAI's cached and indexed pages, never live ones. Default `true`. */
  readonly liveAccess?: boolean | undefined;
  /**
   * The two-letter country code (ISO 3166-1) that results are localised for, such as `PL`. Set by
   * the bot, never taken from the visitor.
   */
  readonly country?: string | undefined;
  readonly limits?: WebSearchLimits | undefined;
}

/** A bot's web search settings, resolved. Internal. */
export interface ResolvedWebSearch {
  readonly when: 'fallback' | 'always';
  readonly allowedDomains: readonly string[];
  readonly contextSize: 'low' | 'medium' | 'high' | undefined;
  readonly liveAccess: boolean;
  readonly country: string | undefined;
  readonly limits: {
    readonly perTurn: number;
    readonly perVisitorPerDay: number;
    readonly perBotPerDay: number;
  };
}

/** A host name such as `gov.pl` or `www.example.com`: no scheme, path or port. */
const DOMAIN = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,62}$/;

export const webSearchSchema: z.ZodType<WebSearchConfig> = z
  .object({
    when: z.enum(['fallback', 'always']).optional(),
    allowedDomains: z
      .array(
        z
          .string()
          .trim()
          .toLowerCase()
          .regex(DOMAIN, 'must be domains like gov.pl, without https://'),
      )
      .min(1)
      .max(100)
      .optional(),
    contextSize: z.enum(['low', 'medium', 'high']).optional(),
    liveAccess: z.boolean().optional(),
    country: z
      .string()
      .regex(/^[A-Za-z]{2}$/, 'must be a two-letter country code like PL')
      .optional(),
    limits: z
      .object({
        perTurn: z.number().int().min(1).max(10).optional(),
        perVisitorPerDay: z.number().int().min(1).max(1_000).optional(),
        perBotPerDay: z.number().int().min(1).max(1_000_000).optional(),
      })
      .strict()
      .optional(),
  })
  .strict();

/** The message when `when: 'fallback'` has no documents to fall back from. */
export const FALLBACK_WITHOUT_KNOWLEDGE =
  "must be 'always' without knowledge: 'fallback' searches the web only after the documents found nothing";

export function resolveWebSearch(
  config: WebSearchConfig | undefined,
): ResolvedWebSearch | undefined {
  if (!config) return undefined;
  return Object.freeze({
    when: config.when ?? 'fallback',
    allowedDomains: Object.freeze([
      ...new Set((config.allowedDomains ?? []).map((domain) => domain.trim().toLowerCase())),
    ]),
    contextSize: config.contextSize,
    liveAccess: config.liveAccess ?? true,
    country: config.country?.toUpperCase(),
    limits: Object.freeze({
      perTurn: config.limits?.perTurn ?? 2,
      perVisitorPerDay: config.limits?.perVisitorPerDay ?? 10,
      perBotPerDay: config.limits?.perBotPerDay ?? 200,
    }),
  });
}

/** What a model provider offers besides function calls (ADR-0026, decision 2: its profile). */
export interface HostedTools {
  readonly webSearch: boolean;
}

/**
 * Refuses, at startup, bots that turn on a hosted tool the provider doesn't have. Every bot runs
 * on OpenAI today, which has web search; ADR-0026's provider profiles pass their own capabilities.
 */
export function checkHostedTools(
  bots: readonly { readonly id: string; readonly webSearch: ResolvedWebSearch | undefined }[],
  hosted: HostedTools,
): void {
  if (hosted.webSearch) return;
  const bot = bots.find((each) => each.webSearch !== undefined);
  if (bot) {
    throw new TypeError(
      `[askdare] Bot "${bot.id}" turns webSearch on, but its model provider has no hosted web search. Remove webSearch.`,
    );
  }
}
