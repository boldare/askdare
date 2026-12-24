import { readdirSync } from 'node:fs';
import { z } from 'zod';
import { type BotDefinition, createBot } from '../../bot/define-bot';
import { defineTool } from '../../tools/define-tool';

/*
 * What the live run on OpenRouter (openrouter.smoke.ts) and the replay of its recording in CI
 * (openrouter.recorded.test.ts) share. The tools are the ones spike S6b recorded with.
 */

const clock = defineTool({
  name: 'get_current_time',
  description: 'Current date and time in an IANA time zone, for any question about "now".',
  input: z.object({ timeZone: z.string().describe('For example Europe/Warsaw') }),
  execute: ({ timeZone }) => ({ timeZone, time: '2026-11-21 15:05' }),
});

const rates = defineTool({
  name: 'get_exchange_rate',
  description: 'Latest reference exchange rate between two currencies (ISO 4217 codes).',
  input: z.object({ from: z.string(), to: z.string() }),
  execute: ({ from, to }) => ({ from, to, rate: 4.25 }),
});

export type OpenRouterTestBot = ReturnType<typeof createBot>;

/** A bot with two tools with fixed answers, which suggests replies. */
export function openRouterBot(
  model: string,
  definition: Partial<BotDefinition> = {},
): OpenRouterTestBot {
  return createBot({
    id: 'smoke-openrouter',
    model,
    instructions:
      'You answer travellers in one or two sentences. Use the tools for the time and for exchange rates, and never guess them. Call several tools at once when you can. After each answer, suggest replies.',
    tools: [clock, rates],
    widget: { replies: 'suggest' },
    limits: { maxOutputTokens: 1_000, maxSteps: 5 },
    ...definition,
  });
}

/** Needs both tools, which a model may call in one step. */
export const OPENROUTER_QUESTION =
  'What time is it in Warsaw, and how many PLN do I get for 1 EUR?';

const FIXTURES = new URL('./fixtures/', import.meta.url);
const LIVE = /^openrouter-live-\d+\.sse$/;

/** The file of the live recording's `n`th model call, from 1. */
export const liveFixture = (n: number): URL => new URL(`openrouter-live-${n}.sse`, FIXTURES);

/** The names of the live recording's files in order; none until someone records one. */
export function liveFixtures(): string[] {
  return readdirSync(FIXTURES)
    .filter((name) => LIVE.test(name))
    .sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
}

/** Leaves out what ties a recording to a caller or an account. */
export function redactStream(sse: string): string {
  return sse
    .replace(/"safety_identifier":\s*"[^"]*"/g, '"safety_identifier":"redacted"')
    .replace(/"prompt_cache_key":\s*"[^"]*"/g, '"prompt_cache_key":"askdare:smoke"')
    .replace(/"session_id":\s*"[^"]*"/g, '"session_id":null')
    .replace(/"user(?:_id)?":\s*"[^"]*"/g, (field) => `${field.slice(0, field.indexOf(':'))}:null`)
    .replace(/\bgen-[A-Za-z0-9-]+/g, 'gen-redacted');
}
