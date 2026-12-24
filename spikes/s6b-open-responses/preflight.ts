/**
 * What to run first when a key arrives: `pnpm preflight`.
 *
 * It asks OpenRouter about the key and the models (both free), then sends one request of a few
 * tokens per model under the routing ADR-0042 recommends, through the spend guard. It prints
 * no key and no account name. Exit code 0 means the probes can run.
 */
import { join } from 'node:path';
import { createGuard } from './guard.ts';
import { reportedUsd } from './turn.ts';

/** For a mock: the same variables as s6b.ts, so mock answers never land on the real ledger. */
const OUT = process.env['PROBE_OUT_DIR'] || '.';
const mockUrl = process.env['PROBE_MOCK_URL'];
if (mockUrl && OUT === '.') throw new Error('PROBE_MOCK_URL needs PROBE_OUT_DIR: mock answers are not results.');
const BASE = mockUrl || 'https://openrouter.ai/api/v1';
const MODELS = ['anthropic/claude-haiku-5.5', 'anthropic/claude-sonnet-5.6', 'z-ai/glm-5.3'];
/** What the probes may spend on OpenRouter in all (`CAPS_USD.openrouter`). */
const NEEDED_USD = 4.5;

const key = process.env['OPENROUTER_API_KEY'];
if (!key) {
  console.error('OPENROUTER_API_KEY is not set in .env');
  process.exit(1);
}
const headers = { authorization: `Bearer ${key}`, 'content-type': 'application/json' };
const usd = (value: number | null | undefined): string =>
  typeof value === 'number' ? `${value.toFixed(6)} USD` : 'none';
let failed = false;
const report = (ok: boolean, line: string): void => {
  if (!ok) failed = true;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${line}`);
};

interface KeyInfo {
  limit?: number | null;
  limit_remaining?: number | null;
  usage?: number;
  is_free_tier?: boolean;
}
const keyResponse = await fetch(`${BASE}/key`, { headers, signal: AbortSignal.timeout(15_000) });
if (!keyResponse.ok) {
  report(false, `key: HTTP ${keyResponse.status}`);
  process.exit(1);
}
const info = ((await keyResponse.json()) as { data: KeyInfo }).data;
report(true, `key: valid, used ${usd(info.usage)}, limit ${usd(info.limit)}`);
if (typeof info.limit_remaining === 'number') {
  report(info.limit_remaining >= NEEDED_USD, `key: ${usd(info.limit_remaining)} left of its limit`);
} else {
  console.log('warn key: no credit limit; set one on openrouter.ai (Settings, Keys)');
}
if (info.is_free_tier) console.log('warn account: no credits were ever bought');

const modelsResponse = await fetch(`${BASE}/models`, { signal: AbortSignal.timeout(15_000) });
interface ModelInfo {
  id: string;
  pricing: { prompt: string; completion: string };
}
const listed = ((await modelsResponse.json()) as { data: ModelInfo[] }).data;

for (const id of MODELS) {
  const model = listed.find((one) => one.id === id);
  if (!model) {
    report(false, `${id}: not listed`);
    continue;
  }
  // The dearest input price for every kind of token: this only feeds the guard's worst case.
  const input = Number(model.pricing.prompt) * 1e6 * 1.25;
  const guard = createGuard({
    provider: 'openrouter',
    // The probes' own ledger, so one cap covers both.
    file: join(OUT, 'spend-openrouter.json'),
    prices: { [id]: { input, cached: input, write: input, output: Number(model.pricing.completion) * 1e6 } },
  });
  const started = performance.now();
  const response = await guard.fetch(`${BASE}/responses`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      model: id,
      input: 'Reply with the word: ready',
      max_output_tokens: 64,
      store: false,
      provider: { zdr: true, data_collection: 'deny' },
    }),
    signal: AbortSignal.timeout(45_000),
  });
  const body = (await response.json()) as { status?: string; error?: { message?: string }; usage?: { cost?: number } };
  const ms = Math.round(performance.now() - started);
  const cost = reportedUsd(body);
  await guard.spentUsd();
  report(
    response.ok && body.status !== 'failed',
    `${id}: HTTP ${response.status}, ${body.status ?? 'no status'}, ${ms} ms, ${usd(cost)}` +
      (body.error?.message ? `, "${body.error.message.slice(0, 160)}"` : ''),
  );
}
process.exit(failed ? 1 : 0);
