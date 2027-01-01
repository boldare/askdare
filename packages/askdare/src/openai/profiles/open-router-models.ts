import type { RefusedModel } from '../../model/provider-checks';

/*
 * What an OpenRouter model ID can carry besides the model
 * (https://openrouter.ai/docs/guides/routing/model-variants/overview, read 2026-12-24). A suffix or
 * a prefix can add a plugin, or bring a routing of its own, and no field askdare sends takes that
 * back, so only the forms below that change nothing but the order of upstreams are let through.
 */

/** Suffixes that only sort the upstreams the routing already allows. */
const SORTING: ReadonlySet<string> = new Set(['nitro', 'floor', 'exacto']);

/** A listed model of its own, free and with its own endpoints, under the same routing. */
const FREE = 'free';

/** Why a bot or the grader may not use this ID, or undefined when it may. */
export function refusedOpenRouterModel(id: string): RefusedModel | undefined {
  if (id.includes('@')) {
    return {
      problem: 'names a preset, which can bring its own instructions, tools and routing',
      fix: "Use the model's own ID, and set the rest in defineBot and openRouter().",
    };
  }
  if (/^~?openrouter\//i.test(id)) {
    return {
      problem: 'is a router, which picks another model for each request',
      fix: 'Use the ID of one model, which you have tested with the bot.',
    };
  }
  const variants = id.split(':').slice(1);
  if (variants.includes('online')) {
    return {
      problem:
        "turns on OpenRouter's web search, which sends what visitors write to a search company, past routing and askdare's limits on searches",
      fix: 'Remove :online.',
    };
  }
  const unknown = variants.find((variant) => variant !== FREE && !SORTING.has(variant));
  if (unknown !== undefined) {
    return {
      problem: `ends in :${unknown}, which askdare doesn't take`,
      fix: "Use the model's own ID; it may end in :free, :nitro, :floor or :exacto.",
    };
  }
  return undefined;
}

/** The ID under which the model is listed: sorting suffixes aren't part of it, `:free` is. */
export function listedOpenRouterModel(id: string): string {
  const [model, ...variants] = id.split(':');
  return [model, ...variants.filter((variant) => !SORTING.has(variant))].join(':');
}

/** Whether an entry of `GET /models` is a router: most have no price, which is listed as `-1`. */
export function isOpenRouterRouter(entry: unknown): boolean {
  const { pricing } = (entry ?? {}) as { pricing?: { prompt?: unknown } | null };
  return Number(pricing?.prompt) < 0;
}
