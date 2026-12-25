/**
 * Spike S15 (ADR-0047, decision 9).
 *
 *   pnpm dry                       every experiment against the local fake: no key, no cost
 *   pnpm preflight                 checks the key and the models with free requests
 *   pnpm start                     the same checks, then everything, cheapest model first
 *   pnpm start --models=haiku prefix laststep
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Anthropic from '@anthropic-ai/sdk';
import { BINDING_BETA } from './adapter.ts';
import { anonymous, type Ctx, errorInfo, EXPERIMENTS, type ExperimentName } from './experiments.ts';
import { type Fake, startFake } from './fake.ts';
import { type Alias, BudgetError, createGuard, MODELS } from './guard.ts';

const args = process.argv.slice(2);
const flag = (name: string): string | undefined =>
  args.find((arg) => arg === `--${name}` || arg.startsWith(`--${name}=`))?.split('=')[1] ?? (args.includes(`--${name}`) ? '' : undefined);
const fail = (message: string): never => {
  console.error(message);
  process.exit(1);
};

const known = ['fake', 'preflight', 'models'];
const unknown = args.find((arg) => arg.startsWith('--') && !known.includes(arg.slice(2).split('=')[0]!));
if (unknown) fail(`Unknown option ${unknown}. Known: ${known.map((k) => `--${k}`).join(', ')}.`);
const names = args.filter((arg) => !arg.startsWith('--'));
const wrong = names.find((name) => !(name in EXPERIMENTS));
if (wrong) fail(`Unknown experiment "${wrong}". Known: ${Object.keys(EXPERIMENTS).join(', ')}.`);
const experiments = (names.length > 0 ? names : Object.keys(EXPERIMENTS)) as ExperimentName[];
const aliases = (flag('models')?.split(',') ?? Object.keys(MODELS)) as Alias[];
const wrongModel = aliases.find((alias) => !(alias in MODELS));
if (wrongModel !== undefined) fail(`Unknown model "${wrongModel}". Known: ${Object.keys(MODELS).join(', ')}.`);

const dry = flag('fake') !== undefined;
const fake: Fake | undefined = dry ? await startFake() : undefined;
const baseURL = fake?.url ?? 'https://api.anthropic.com';
// The fake's answers never land beside real ones, nor on their ledger.
const out = dry ? mkdtempSync(join(tmpdir(), 's15-')) : import.meta.dirname;
const apiKey = dry ? 'fake' : process.env['ANTHROPIC_API_KEY'];
if (!apiKey) fail('ANTHROPIC_API_KEY is empty. Put it in .env in this folder (see README.md).');

const guard = createGuard({ file: join(out, 'ledger.json'), baseURL });
const client = new Anthropic({
  apiKey: apiKey!,
  authToken: null,
  baseURL,
  logLevel: 'off',
  maxRetries: 2,
  fetch: guard.fetch,
});

/**
 * Free requests only: reading a model and counting tokens. Without the first nothing can run; the
 * other two are findings, which the experiments look at again.
 */
async function preflight(): Promise<boolean> {
  let ready = true;
  for (const alias of aliases) {
    const model = MODELS[alias];
    const attempts: [string, () => Promise<unknown>][] = [
      ['the key can read the model', () => client.models.retrieve(model)],
      [
        'system messages inside a conversation',
        () =>
          client.messages.countTokens({
            model,
            messages: [
              { role: 'user', content: 'Hi' },
              { role: 'system', content: 'Answer in one word.' },
            ],
          } as unknown as Anthropic.MessageCountTokensParams),
      ],
      [
        'the prefix check’s setting',
        () =>
          client.messages.countTokens(
            {
              model,
              messages: [{ role: 'user', content: 'Hi' }],
              thinking: { type: 'adaptive', block_binding: { prefix_mismatch_behavior: 'error' } },
            } as unknown as Anthropic.MessageCountTokensParams,
            { headers: { 'anthropic-beta': BINDING_BETA } },
          ),
      ],
    ];
    for (const [title, attempt] of attempts) {
      try {
        await attempt();
        console.log(`ok   ${alias}: ${title}`);
      } catch (error) {
        if (attempt === attempts[0]![1]) ready = false;
        // Without credits even token counting is refused, for every model.
        if (error instanceof Anthropic.APIError && error.message.includes('credit balance is too low')) {
          console.log(`STOP ${alias}: the key is valid, but its account has no credits. Add some in the Claude Console, under Billing.`);
          return false;
        }
        console.log(`FAIL ${alias}: ${title}: ${JSON.stringify(errorInfo(error))}`);
      }
    }
  }
  return ready;
}

const resultsFile = join(out, 'results.json');
type Results = Record<string, Record<string, unknown>>;
const load = (): Results => (existsSync(resultsFile) ? (JSON.parse(readFileSync(resultsFile, 'utf8')) as Results) : {});

async function run(): Promise<boolean> {
  mkdirSync(out, { recursive: true });
  const spend: Record<string, number> = {};
  let clean = true;
  const before = await guard.spentUsd();
  if (before > 0) console.log(`Earlier runs spent ${before.toFixed(4)} of ${guard.capUsd} USD.`);
  for (const alias of aliases) {
    for (const name of experiments) {
      const start = await guard.spentUsd();
      const ctx: Ctx = {
        client,
        guard,
        alias,
        model: MODELS[alias],
        out,
        databaseUrl: process.env['S15_DATABASE_URL'] || undefined,
        log: (line) => console.log(line),
      };
      console.log(`${alias} · ${name}`);
      let result: unknown;
      let stopped: BudgetError | undefined;
      try {
        result = await EXPERIMENTS[name](ctx);
      } catch (error) {
        clean = false;
        // The SDK wraps what its fetch throws.
        const cause = error instanceof Error ? error.cause : undefined;
        stopped = error instanceof BudgetError ? error : cause instanceof BudgetError ? cause : undefined;
        result = { error: errorInfo(stopped ?? error) };
        console.log(`    FAIL ${JSON.stringify(errorInfo(stopped ?? error)).slice(0, 600)}`);
      }
      const usd = (await guard.spentUsd()) - start;
      spend[alias] = (spend[alias] ?? 0) + usd;
      const results = load();
      results[name] = { ...results[name], [alias]: { at: new Date().toISOString(), model: MODELS[alias], usd: Number(usd.toFixed(5)), result } };
      writeFileSync(resultsFile, `${anonymous(JSON.stringify(results, null, 1))}\n`);
      console.log(`    ${usd.toFixed(4)} USD, ${(await guard.spentUsd()).toFixed(4)} in all`);
      if (stopped) return false;
    }
  }
  const total = Object.values(spend).reduce((a, b) => a + b, 0);
  console.log(`\n${dry ? 'Expected live cost (list prices, made-up answer lengths)' : 'This run cost'}: ${total.toFixed(2)} USD`);
  for (const [alias, usd] of Object.entries(spend)) console.log(`  ${alias}: ${usd.toFixed(3)} USD`);
  console.log(`${guard.requests()} paid requests on the ledger. Results: ${resultsFile}`);
  return clean;
}

let good = await preflight();
if (good && flag('preflight') === undefined) good = await run();
else if (!good) console.log('Nothing was spent.');
await fake?.close();
process.exitCode = good ? 0 : 1;
