/**
 * The spend guard: every request of the probes goes through `guardedFetch`, SDK retries included.
 *
 * Before a request leaves, its worst case (every input token at the dearest input price, every
 * output token used) is written to the provider's ledger file. If that would pass the provider's
 * cap, the request is refused and nothing is sent. Once the answer is read, the reservation is
 * replaced by what it cost. An answer without usage, a timeout or a crash keeps the reservation,
 * so the ledger can only overstate the spend. The ledger survives restarts: a cap covers all runs
 * until the file is deleted by hand.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { listUsd, type Price, reportedUsd } from './turn.ts';

/** Per provider, in USD, across all runs. Together they stay under the task's 6 USD. */
export const CAPS_USD: Readonly<Record<string, number>> = {
  openrouter: 4.5,
  helpingio: 1.2,
  openai: 0.2,
};
const OTHER_CAP_USD = 0;

/**
 * Bytes of request body per input token, low on purpose: issue #323 measured 3.5 characters per
 * token for Claude on the overflow text.
 */
const BYTES_PER_TOKEN = 2.5;
/** What a request without `max_output_tokens` is assumed to write. */
const DEFAULT_OUTPUT_TOKENS = 16_000;

export class BudgetError extends Error {}

interface Ledger {
  capUsd: number;
  /** Charged, or list price where the endpoint reports no cost. */
  settledUsd: number;
  /** Sent requests whose cost isn't known (yet), by number. */
  reserved: Record<string, number>;
  requests: number;
}

export interface GuardOptions {
  provider: string;
  file: string;
  prices: Readonly<Record<string, Price>>;
  capUsd?: number;
  /** The least time between two requests, for a provider with a low rate limit. */
  minIntervalMs?: number;
  fetch?: typeof fetch;
}

export interface Guard {
  fetch: typeof fetch;
  pace: () => Promise<void>;
  /** Waits for the answers still being read, then returns the spend, open reservations included. */
  spentUsd: () => Promise<number>;
  capUsd: number;
  /** Set once a request was refused: what ran after it says nothing about the endpoint. */
  refused: () => BudgetError | undefined;
}

/** The most a request can cost. An unknown model gets the dearest price of the table. */
export function worstCaseUsd(body: string, prices: Readonly<Record<string, Price>>): number {
  const { model, max_output_tokens } = JSON.parse(body) as { model?: string; max_output_tokens?: number };
  const inputTokens = Buffer.byteLength(body) / BYTES_PER_TOKEN;
  const output = max_output_tokens ?? DEFAULT_OUTPUT_TOKENS;
  const known = model === undefined ? undefined : prices[model];
  const candidates = known ? [known] : Object.values(prices);
  return Math.max(
    0,
    ...candidates.map((price) => {
      const p = price.long && inputTokens > price.long.above ? price.long : price;
      return (inputTokens * Math.max(p.input, p.write) + output * p.output) / 1e6;
    }),
  );
}

interface Usage {
  input_tokens: number;
  output_tokens: number;
  input_tokens_details?: { cached_tokens?: number; cache_write_tokens?: number };
}

/** What an answer cost, from its JSON body or the terminal event of its stream. */
export function costOf(text: string, price: Price | undefined): number | undefined {
  const bodies = text.startsWith('{')
    ? [text]
    : text.split('\n').filter((line) => line.startsWith('data:') && line.includes('"usage"')).map((line) => line.slice(5));
  for (const body of bodies.reverse()) {
    let json: { response?: unknown };
    try {
      json = JSON.parse(body) as { response?: unknown };
    } catch {
      continue;
    }
    const response = (json.response ?? json) as { usage?: Usage | null };
    const reported = reportedUsd(response);
    if (reported !== undefined) return reported;
    const { usage } = response;
    if (usage && price) {
      return listUsd(
        {
          inputTokens: usage.input_tokens,
          cachedInputTokens: usage.input_tokens_details?.cached_tokens ?? 0,
          cacheWriteTokens: usage.input_tokens_details?.cache_write_tokens ?? 0,
          outputTokens: usage.output_tokens,
          reasoningTokens: 0,
          reportedCostUsd: 0,
        },
        price,
      );
    }
  }
  return undefined;
}

export function createGuard(options: GuardOptions): Guard {
  const { file, prices, minIntervalMs = 0, fetch: send = fetch } = options;
  const capUsd = options.capUsd ?? CAPS_USD[options.provider] ?? OTHER_CAP_USD;
  const pending = new Set<Promise<void>>();
  let refused: BudgetError | undefined;
  let nextAt = 0;

  const read = (): Ledger =>
    existsSync(file)
      ? { ...(JSON.parse(readFileSync(file, 'utf8')) as Ledger), capUsd }
      : { capUsd, settledUsd: 0, reserved: {}, requests: 0 };
  const total = (l: Ledger): number => l.settledUsd + Object.values(l.reserved).reduce((a, b) => a + b, 0);
  const write = (l: Ledger): void => writeFileSync(file, `${JSON.stringify(l, null, 1)}\n`);

  /** Read, check and write without an await in between, so parallel calls can't both fit. */
  const reserve = (usd: number): string => {
    const ledger = read();
    if (total(ledger) + usd > capUsd) {
      refused ??= new BudgetError(
        `Budget: ${total(ledger).toFixed(4)} USD spent or reserved, this request could cost ${usd.toFixed(4)}, the cap is ${capUsd}. Nothing was sent.`,
      );
      throw refused;
    }
    ledger.requests += 1;
    const id = String(ledger.requests);
    ledger.reserved[id] = usd;
    write(ledger);
    return id;
  };
  const settle = (id: string, usd: number): void => {
    const ledger = read();
    delete ledger.reserved[id];
    ledger.settledUsd += usd;
    write(ledger);
  };
  const waitForSlot = async (): Promise<void> => {
    const wait = nextAt - Date.now();
    if (wait > 0) await sleep(wait);
  };

  return {
    capUsd,
    pace: waitForSlot,
    refused: () => refused,
    spentUsd: async () => {
      await Promise.all(pending);
      return total(read());
    },
    fetch: async (input, init) => {
      // Only model requests cost money; GET /generation and GET /key are free.
      if (init?.method?.toUpperCase() !== 'POST') return send(input, init);
      if (typeof init.body !== 'string') throw new BudgetError('Budget: a request body the guard cannot read.');
      await waitForSlot();
      const id = reserve(worstCaseUsd(init.body, prices));
      nextAt = Date.now() + minIntervalMs;
      const response = await send(input, init);
      const { model } = JSON.parse(init.body) as { model?: string };
      const reading = response
        .clone()
        .text()
        .then((text) => {
          const usd = costOf(text, model === undefined ? undefined : prices[model]);
          // An HTTP error without usage is a refused request, which neither provider bills.
          if (usd !== undefined || !response.ok) settle(id, usd ?? 0);
        })
        // A stream that breaks off keeps its reservation.
        .catch(() => undefined);
      pending.add(reading);
      void reading.finally(() => pending.delete(reading));
      return response;
    },
  };
}
