/**
 * The spend guard. Every request to the Messages API goes through `guard.fetch`, SDK retries
 * included. Before a request leaves, its worst case (every input token written to the cache, every
 * output token used) is reserved in a ledger file; past the cap it is refused and nothing is sent.
 * Once the answer is read, the reservation becomes what it cost. A timeout or a crash keeps the
 * reservation, so the ledger can only overstate the spend. The cap covers all runs until the
 * ledger is deleted by hand.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';

/** USD per 1M tokens (Anthropic's pricing page, read on 2026-12-24; 5-minute cache writes). */
export interface Rate {
  input: number;
  write: number;
  read: number;
  output: number;
}
export interface Price extends Rate {
  /** What every token of a request costs once its prompt is longer than `above` tokens. */
  long?: Rate & { above: number };
}

/** Model IDs live only in this spike, never in the library. Cheapest first. */
export const MODELS = {
  haiku: 'claude-haiku-5-5',
  sonnet: 'claude-sonnet-5-6',
  opus: 'claude-opus-5-6',
} as const;
export type Alias = keyof typeof MODELS;

export const PRICES: Readonly<Record<string, Price>> = {
  [MODELS.haiku]: {
    input: 0.1,
    write: 0.125,
    read: 0.01,
    output: 0.5,
    long: { above: 100_000, input: 0.5, write: 0.625, read: 0.05, output: 2.5 },
  },
  [MODELS.sonnet]: { input: 2, write: 2.5, read: 0.1, output: 10 },
  [MODELS.opus]: { input: 4, write: 5, read: 0.2, output: 20 },
};

/** ADR-0047 expects less than 10 USD; the guard stops before that. */
export const CAP_USD = 9;
/** Bytes of request body per input token, low on purpose, so the worst case is overstated. */
const BYTES_PER_TOKEN = 2.5;

export class BudgetError extends Error {}

export interface TokenUsage {
  inputTokens: number;
  cachedInputTokens: number;
  cacheWriteTokens: number;
  outputTokens: number;
  reasoningTokens: number;
}
export const ZERO: TokenUsage = {
  inputTokens: 0,
  cachedInputTokens: 0,
  cacheWriteTokens: 0,
  outputTokens: 0,
  reasoningTokens: 0,
};
export const addUsage = (a: TokenUsage, b: TokenUsage): TokenUsage => ({
  inputTokens: a.inputTokens + b.inputTokens,
  cachedInputTokens: a.cachedInputTokens + b.cachedInputTokens,
  cacheWriteTokens: a.cacheWriteTokens + b.cacheWriteTokens,
  outputTokens: a.outputTokens + b.outputTokens,
  reasoningTokens: a.reasoningTokens + b.reasoningTokens,
});

interface WireUsage {
  input_tokens?: number | null;
  cache_read_input_tokens?: number | null;
  cache_creation_input_tokens?: number | null;
  output_tokens?: number | null;
  output_tokens_details?: { thinking_tokens?: number | null } | null;
}

/** Claude's `input_tokens` leaves out cached and written tokens; askdare's total has them (S6a). */
export function tokenUsage(u: WireUsage): TokenUsage {
  const read = u.cache_read_input_tokens ?? 0;
  const write = u.cache_creation_input_tokens ?? 0;
  return {
    inputTokens: (u.input_tokens ?? 0) + read + write,
    cachedInputTokens: read,
    cacheWriteTokens: write,
    outputTokens: u.output_tokens ?? 0,
    reasoningTokens: u.output_tokens_details?.thinking_tokens ?? 0,
  };
}

/** The list price of one request. */
export function usd(u: TokenUsage, price: Price): number {
  const rate = price.long && u.inputTokens > price.long.above ? price.long : price;
  const plain = u.inputTokens - u.cachedInputTokens - u.cacheWriteTokens;
  return (
    (plain * rate.input +
      u.cacheWriteTokens * rate.write +
      u.cachedInputTokens * rate.read +
      u.outputTokens * rate.output) /
    1e6
  );
}

/** The most a request can cost. A model without a price can't be bounded, so it is refused. */
export function worstCaseUsd(body: string): number {
  const { model, max_tokens } = JSON.parse(body) as { model?: string; max_tokens?: number };
  const price = model === undefined ? undefined : PRICES[model];
  if (!price || max_tokens === undefined) {
    throw new BudgetError(`Budget: no price or no max_tokens for "${model}". Nothing was sent.`);
  }
  const inputTokens = Buffer.byteLength(body) / BYTES_PER_TOKEN;
  const rate = price.long && inputTokens > price.long.above ? price.long : price;
  return (inputTokens * rate.write + max_tokens * rate.output) / 1e6;
}

/** What an answer cost, from its JSON body or its stream; undefined when it reports no usage. */
export function costOf(text: string, model: string): number | undefined {
  const price = PRICES[model];
  if (!price) return undefined;
  let usage: WireUsage | undefined;
  /** A stream's usage is final only in `message_delta`: one that breaks off isn't settled. */
  let final = false;
  const merge = (next: WireUsage | undefined | null): void => {
    if (!next) return;
    const known = Object.entries(next).filter(([, value]) => value !== null && value !== undefined);
    usage = { ...usage, ...Object.fromEntries(known) };
  };
  if (text.startsWith('{')) {
    merge((JSON.parse(text) as { usage?: WireUsage }).usage);
    final = true;
  } else {
    for (const line of text.split('\n')) {
      if (!line.startsWith('data:') || !line.includes('"usage"')) continue;
      const event = JSON.parse(line.slice(5)) as {
        type: string;
        message?: { usage?: WireUsage };
        usage?: WireUsage;
      };
      if (event.type === 'message_start') merge(event.message?.usage);
      if (event.type === 'message_delta') {
        merge(event.usage);
        final = true;
      }
    }
  }
  return usage && final ? usd(tokenUsage(usage), price) : undefined;
}

interface Ledger {
  capUsd: number;
  settledUsd: number;
  /** Sent requests whose cost isn't known (yet), by number. */
  reserved: Record<string, number>;
  requests: number;
}

export interface Guard {
  fetch: typeof fetch;
  /** Waits for the answers still being read, then returns the spend, open reservations included. */
  spentUsd: () => Promise<number>;
  requests: () => number;
  capUsd: number;
}

export function createGuard(options: {
  file: string;
  /** The only address requests may go to. */
  baseURL: string;
  capUsd?: number;
  fetch?: typeof fetch;
}): Guard {
  const { file, capUsd = CAP_USD, fetch: send = fetch } = options;
  const origin = new URL(options.baseURL).origin;
  const pending = new Set<Promise<void>>();

  const read = (): Ledger =>
    existsSync(file)
      ? { ...(JSON.parse(readFileSync(file, 'utf8')) as Ledger), capUsd }
      : { capUsd, settledUsd: 0, reserved: {}, requests: 0 };
  const total = (l: Ledger): number =>
    l.settledUsd + Object.values(l.reserved).reduce((a, b) => a + b, 0);
  const write = (l: Ledger): void => writeFileSync(file, `${JSON.stringify(l, null, 1)}\n`);

  /** Read, check and write without an await in between, so parallel calls can't both fit. */
  const reserve = (worst: number): string => {
    const ledger = read();
    if (total(ledger) + worst > capUsd) {
      throw new BudgetError(
        `Budget: ${total(ledger).toFixed(4)} USD spent or reserved, this request could cost ${worst.toFixed(4)}, the cap is ${capUsd}. Nothing was sent.`,
      );
    }
    ledger.requests += 1;
    const id = String(ledger.requests);
    ledger.reserved[id] = worst;
    write(ledger);
    return id;
  };
  const settle = (id: string, cost: number): void => {
    const ledger = read();
    delete ledger.reserved[id];
    ledger.settledUsd += cost;
    write(ledger);
  };

  return {
    capUsd,
    requests: () => read().requests,
    spentUsd: async () => {
      await Promise.all(pending);
      return total(read());
    },
    fetch: async (input, init) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      if (url.origin !== origin) throw new BudgetError(`Budget: ${url.origin} is not ${origin}.`);
      const request = { ...init, redirect: 'error' as const };
      const method = init?.method?.toUpperCase() ?? 'GET';
      // Reading models and counting tokens is free; nothing else is but the Messages API.
      if (method === 'GET' || url.pathname === '/v1/messages/count_tokens') return send(url, request);
      if (method !== 'POST' || url.pathname !== '/v1/messages' || typeof init?.body !== 'string') {
        throw new BudgetError(`Budget: ${method} ${url.pathname} is not a request the guard can price.`);
      }
      const { model = '' } = JSON.parse(init.body) as { model?: string };
      const id = reserve(worstCaseUsd(init.body));
      const response = await send(url, request);
      const reading = response
        .clone()
        .text()
        .then((text) => {
          // An error answered instead of a stream is a refused request, which isn't billed.
          const cost = response.ok ? costOf(text, model) : 0;
          if (cost !== undefined) settle(id, cost);
        })
        // A stream that breaks off keeps its reservation.
        .catch(() => undefined);
      pending.add(reading);
      void reading.finally(() => pending.delete(reading));
      return response;
    },
  };
}
